import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  bookings,
  cctvEvents,
  managerLocationAssignments,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  profiles,
  vehicles,
} from '../../db/schema.ts';
import { createNotification } from '../notify.ts';
import {
  OVERSTAY_GRACE_MINUTES,
  calculateActualDurationMinutes,
  calculateOverstayChargeCents,
} from '../parkingSettlement.ts';

export { OVERSTAY_GRACE_MINUTES, calculateActualDurationMinutes, calculateOverstayChargeCents };

export type AutomationStatus =
  | 'session_opened'
  | 'session_closed'
  | 'already_active'
  | 'no_booking'
  | 'no_vehicle'
  | 'unpaid_booking'
  | 'slot_unavailable'
  | 'no_active_session';

export interface AutomationOutcome {
  status: AutomationStatus;
  message: string;
  sessionId?: number;
  bookingId?: number;
  bookingRef?: string;
  chargeCents?: number;
  overstayMinutes?: number;
}

async function notifyFacilityManagers(
  locationId: number,
  title: string,
  body: string,
  entityId: string,
  category: 'entry' | 'exit' = 'entry'
): Promise<void> {
  try {
    const managers = await db
      .select({ profileId: managerLocationAssignments.managerProfileId })
      .from(managerLocationAssignments)
      .where(
        and(
          eq(managerLocationAssignments.locationId, locationId),
          eq(managerLocationAssignments.active, true)
        )
      );
    const admins = await db.select({ profileId: profiles.id }).from(profiles).where(eq(profiles.role, 'admin'));
    const recipients = new Set([...managers.map((m) => m.profileId), ...admins.map((a) => a.profileId)]);
    for (const profileId of recipients) {
      await createNotification({
        recipientProfileId: profileId,
        category,
        title,
        body,
        entityType: 'anpr_automation',
        entityId,
      });
    }
  } catch (error) {
    console.error('[ANPR] Facility notification failed:', error instanceof Error ? error.message : 'unknown');
  }
}

/**
 * Automatic entry from a confirmed ANPR read.
 *
 * Guard rails: only paid, confirmed bookings for a registered vehicle at the
 * camera's facility qualify; the booking must be within its entry window; and
 * an existing session can never be duplicated.
 */
export async function processAnprEntry(
  plate: string,
  locationId: number,
  eventId: number
): Promise<AutomationOutcome> {
  const now = new Date();

  return db.transaction(async (tx) => {
    const vehicleRows = await tx
      .select({ id: vehicles.id, ownerProfileId: vehicles.ownerProfileId })
      .from(vehicles)
      .where(sql`regexp_replace(upper(${vehicles.plateNumber}), '[^A-Z0-9]', '', 'g') = ${plate}`)
      .limit(1);

    const vehicle = vehicleRows[0];
    if (!vehicle) {
      return { status: 'no_vehicle' as const, message: 'No registered vehicle matches this plate.' };
    }

    const bookingRows = await tx
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.vehicleId, vehicle.id),
          eq(bookings.locationId, locationId),
          eq(bookings.status, 'confirmed'),
          sql`${bookings.startTime} <= ${now.toISOString()}::timestamptz + interval '60 minutes'`,
          sql`${bookings.endTime} >= ${now.toISOString()}::timestamptz - interval '15 minutes'`
        )
      )
      .orderBy(bookings.startTime)
      .limit(1);

    const booking = bookingRows[0];
    if (!booking) {
      return { status: 'no_booking' as const, message: 'No confirmed booking matches this vehicle at this facility.' };
    }
    if (booking.paymentStatus !== 'paid') {
      return {
        status: 'unpaid_booking' as const,
        message: 'Matching booking is not paid, so entry was not automated.',
        bookingId: booking.id,
        bookingRef: booking.bookingRef,
      };
    }

    await tx.execute(sql`SELECT id FROM parking_sessions WHERE booking_id = ${booking.id} FOR UPDATE`);
    const existing = await tx
      .select({ id: parkingSessions.id })
      .from(parkingSessions)
      .where(eq(parkingSessions.bookingId, booking.id))
      .limit(1);
    if (existing.length > 0) {
      return {
        status: 'already_active' as const,
        message: 'A parking session already exists for this booking.',
        sessionId: existing[0].id,
        bookingId: booking.id,
        bookingRef: booking.bookingRef,
      };
    }

    const slotRows = await tx
      .select({ id: parkingSlots.id, operationalStatus: parkingSlots.operationalStatus })
      .from(parkingSlots)
      .where(eq(parkingSlots.id, booking.slotId))
      .for('update')
      .limit(1);
    const slot = slotRows[0];
    if (!slot || slot.operationalStatus === 'maintenance') {
      return {
        status: 'slot_unavailable' as const,
        message: 'The booked slot is not available for entry.',
        bookingId: booking.id,
        bookingRef: booking.bookingRef,
      };
    }

    const [session] = await tx
      .insert(parkingSessions)
      .values({
        bookingId: booking.id,
        userProfileId: booking.userProfileId,
        vehicleId: booking.vehicleId,
        locationId: booking.locationId,
        slotId: booking.slotId,
        entryTime: now,
        expectedExitTime: booking.endTime,
        status: 'active',
        entryMethod: 'anpr',
      })
      .returning();

    await tx
      .update(bookings)
      .set({ status: 'active', updatedAt: now })
      .where(eq(bookings.id, booking.id));

    await tx
      .update(parkingSlots)
      .set({ operationalStatus: 'occupied', updatedAt: now })
      .where(eq(parkingSlots.id, booking.slotId));

    await tx
      .update(cctvEvents)
      .set({ matchStatus: 'session_open', sessionId: session.id, matchedBookingRef: booking.bookingRef })
      .where(eq(cctvEvents.id, eventId));

    await notifyFacilityManagers(
      locationId,
      `Entry detected: ${plate}`,
      `ANPR opened session #${session.id} for booking ${booking.bookingRef}.`,
      String(session.id),
      'entry'
    );

    return {
      status: 'session_opened' as const,
      message: 'Entry recorded and parking session opened automatically.',
      sessionId: session.id,
      bookingId: booking.id,
      bookingRef: booking.bookingRef,
    };
  });
}

/**
 * Automatic exit from a confirmed ANPR read: closes the active session,
 * calculates the final charge with the shared pricing rule and frees the slot.
 */
export async function processAnprExit(
  plate: string,
  locationId: number,
  eventId: number
): Promise<AutomationOutcome> {
  const now = new Date();

  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        sessionId: parkingSessions.id,
        bookingId: parkingSessions.bookingId,
        slotId: parkingSessions.slotId,
        entryTime: parkingSessions.entryTime,
        expectedExitTime: parkingSessions.expectedExitTime,
        finalChargeCents: parkingSessions.finalChargeCents,
        additionalChargeCents: parkingSessions.additionalChargeCents,
        bookingRef: bookings.bookingRef,
        hourlyRateCents: parkingLocations.hourlyRateCents,
      })
      .from(parkingSessions)
      .innerJoin(bookings, eq(parkingSessions.bookingId, bookings.id))
      .innerJoin(vehicles, eq(parkingSessions.vehicleId, vehicles.id))
      .innerJoin(parkingLocations, eq(parkingSessions.locationId, parkingLocations.id))
      .where(
        and(
          eq(parkingSessions.locationId, locationId),
          eq(parkingSessions.status, 'active'),
          sql`${parkingSessions.exitTime} IS NULL`,
          sql`regexp_replace(upper(${vehicles.plateNumber}), '[^A-Z0-9]', '', 'g') = ${plate}`
        )
      )
      .for('update')
      .limit(1);

    const row = rows[0];
    if (!row) {
      return { status: 'no_active_session' as const, message: 'No active parking session matches this plate.' };
    }

    const { overstayMinutes, overstayChargeCents } = calculateOverstayChargeCents(
      now,
      row.expectedExitTime,
      row.hourlyRateCents
    );
    const finalChargeCents = row.finalChargeCents + overstayChargeCents;

    await tx
      .update(parkingSessions)
      .set({
        exitTime: now,
        finalChargeCents,
        additionalChargeCents: row.additionalChargeCents + overstayChargeCents,
        status: 'completed',
      })
      .where(eq(parkingSessions.id, row.sessionId));

    await tx
      .update(bookings)
      .set({ status: 'completed', updatedAt: now })
      .where(eq(bookings.id, row.bookingId));

    await tx
      .update(parkingSlots)
      .set({ operationalStatus: 'available', updatedAt: now })
      .where(eq(parkingSlots.id, row.slotId));

    await tx
      .update(cctvEvents)
      .set({ matchStatus: 'session_closed', sessionId: row.sessionId, matchedBookingRef: row.bookingRef })
      .where(eq(cctvEvents.id, eventId));

    await notifyFacilityManagers(
      locationId,
      `Exit detected: ${plate}`,
      overstayChargeCents > 0
        ? `Session #${row.sessionId} closed with ₹${(finalChargeCents / 100).toFixed(2)} total (₹${(
            overstayChargeCents / 100
          ).toFixed(2)} overstay).`
        : `Session #${row.sessionId} closed with ₹${(finalChargeCents / 100).toFixed(2)} total.`,
      String(row.sessionId),
      'exit'
    );

    return {
      status: 'session_closed' as const,
      message: 'Exit recorded, session closed and slot released.',
      sessionId: row.sessionId,
      bookingId: row.bookingId,
      bookingRef: row.bookingRef,
      chargeCents: finalChargeCents,
      overstayMinutes,
    };
  });
}
