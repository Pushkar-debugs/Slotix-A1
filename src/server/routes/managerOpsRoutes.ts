import { Router } from 'express';
import { and, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  bookingDisputes,
  bookingModificationRequests,
  bookings,
  cctvEvents,
  feedback,
  managerLocationAssignments,
  occupancyVerifications,
  operatingHours,
  parkingCategories,
  parkingExtensions,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  parkingZones,
  payments,
  profiles,
  slotConflictResolutions,
  supportMessages,
  supportReports,
  vehicles,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { attachAssignedLocationScope } from '../locationScope.ts';
import { calculateDurationChargeCents } from '../bookingLifecycle.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { createNotification } from '../notify.ts';
import { checkOperatingWindow } from '../operatingHours.ts';
import {
  addUtcDays,
  buildDailySeries,
  buildMonthlySeries,
  buildPeakHourHistogram,
  buildUtilization,
  buildWeeklySeries,
  compareTotals,
  detectOverstays,
  isoDateKey,
  overstayMinutes,
  startOfUtcDay,
  summarizeRange,
  type AnalyticsBookingRow,
  type AnalyticsFeedbackRow,
  type AnalyticsPaymentRow,
  type AnalyticsSessionRow,
  type AnalyticsSlotRow,
} from '../analytics.ts';

export const managerOpsRouter = Router();
managerOpsRouter.use(requireAuth, requireRole('parking_manager', 'admin'));
managerOpsRouter.use(attachAssignedLocationScope);

const verifyOccupancySchema = z.object({
  slotId: z.number().int().positive(),
  sessionId: z.number().int().positive().nullable().optional(),
  observedPlate: z.string().trim().max(24).optional().default(''),
  status: z.enum(['matches', 'mismatch', 'corrected']),
  notes: z.string().trim().max(500).optional().default(''),
  applySlotStatus: z.enum(['available', 'occupied', 'maintenance']).nullable().optional(),
});

const resolveConflictSchema = z.object({
  slotId: z.number().int().positive(),
  bookingIdA: z.number().int().positive(),
  bookingIdB: z.number().int().positive(),
  resolutionNotes: z.string().trim().min(5).max(1000),
  cancelBookingId: z.number().int().positive().nullable().optional(),
});

const updateDisputeSchema = z.object({
  status: z.enum(['open', 'investigating', 'resolved', 'rejected']),
  resolutionNotes: z.string().trim().max(1500).optional().default(''),
});

const reviewModificationSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reviewNotes: z.string().trim().max(1000).optional().default(''),
});

const addSlotsSchema = z.object({
  zoneId: z.number().int().positive(),
  vehicleType: z.enum(['car', 'suv', 'motorcycle']).default('car'),
  categoryId: z.number().int().positive().nullable().optional(),
  count: z.number().int().min(1).max(20).default(1),
  prefix: z.string().trim().min(1).max(8).optional(),
});

const supportMessageSchema = z.object({
  body: z.string().trim().min(2).max(2000),
});

const updateTicketSchema = z.object({
  status: z.enum(['open', 'in_review', 'resolved', 'closed']),
  resolutionNotes: z.string().trim().max(1500).optional().default(''),
});

function assigned(req: AuthRequest): number[] {
  return req.assignedLocationIds || [];
}

function parseDateParam(value: unknown, fallbackMsAgoDays: number): Date {
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(Date.now() - fallbackMsAgoDays * 24 * 60 * 60 * 1000);
}

async function managerRecipientsForLocation(
  locationId: number,
  req: AuthRequest
): Promise<number[]> {
  if (req.profile?.role === 'admin' && req.effectiveRole === 'admin') {
    return [req.profile.id];
  }
  const rows = await db
    .select({ profileId: managerLocationAssignments.managerProfileId })
    .from(managerLocationAssignments)
    .where(
      and(
        eq(managerLocationAssignments.locationId, locationId),
        eq(managerLocationAssignments.active, true)
      )
    );
  return rows.map((row) => row.profileId);
}

// ---------------------------------------------------------------------------
// Overstaying vehicles
// ---------------------------------------------------------------------------

managerOpsRouter.get('/overstay', async (req: AuthRequest, res) => {
  const ids = assigned(req);
  if (ids.length === 0) {
    return res.json({ overstays: [], summary: { count: 0, totalMinutes: 0 }, graceMinutes: 15 });
  }

  try {
    const rows = await db
      .select({
        session: parkingSessions,
        bookingRef: bookings.bookingRef,
        bookingEndTime: bookings.endTime,
        locationName: parkingLocations.name,
        slotCode: parkingSlots.slotCode,
        zoneName: parkingZones.name,
        floor: parkingZones.floor,
        plateNumber: vehicles.plateNumber,
        vehicleLabel: vehicles.make,
        vehicleModel: vehicles.model,
        customerName: profiles.fullName,
        customerEmail: profiles.email,
        customerId: profiles.id,
      })
      .from(parkingSessions)
      .innerJoin(bookings, eq(parkingSessions.bookingId, bookings.id))
      .innerJoin(parkingLocations, eq(parkingSessions.locationId, parkingLocations.id))
      .innerJoin(parkingSlots, eq(parkingSessions.slotId, parkingSlots.id))
      .innerJoin(parkingZones, eq(parkingSlots.zoneId, parkingZones.id))
      .innerJoin(vehicles, eq(parkingSessions.vehicleId, vehicles.id))
      .innerJoin(profiles, eq(parkingSessions.userProfileId, profiles.id))
      .where(
        and(inArray(parkingSessions.locationId, ids), eq(parkingSessions.status, 'active'))
      )
      .orderBy(parkingSessions.expectedExitTime);

    const now = new Date();
    const overstays = rows
      .map((row) => {
        const minutes = overstayMinutes(row.session.expectedExitTime, now);
        return {
          ...row.session,
          bookingRef: row.bookingRef,
          bookingEndTime: row.bookingEndTime,
          locationName: row.locationName,
          slotCode: row.slotCode,
          zoneName: row.zoneName,
          floor: row.floor,
          plateNumber: row.plateNumber,
          vehicleLabel: `${row.vehicleLabel} ${row.vehicleModel}`,
          customerName: row.customerName,
          customerEmail: row.customerEmail,
          customerId: row.customerId,
          overstayMinutes: minutes,
        };
      })
      .filter((row) => row.overstayMinutes > 0)
      .sort((a, b) => b.overstayMinutes - a.overstayMinutes);

    // Notify the responsible managers once per overstaying session.
    for (const row of overstays) {
      const recipients = await managerRecipientsForLocation(row.locationId, req);
      for (const recipient of recipients) {
        await createNotification({
          recipientProfileId: recipient,
          category: 'overstay',
          title: `Overstay · ${row.plateNumber} on slot ${row.slotCode}`,
          body: `${row.overstayMinutes} minutes past the permitted exit at ${row.locationName}.`,
          entityType: 'parking_session',
          entityId: row.id,
          dedupe: true,
        });
      }
    }

    res.json({
      overstays,
      graceMinutes: 15,
      summary: {
        count: overstays.length,
        totalMinutes: overstays.reduce((sum, row) => sum + row.overstayMinutes, 0),
        worstMinutes: overstays[0]?.overstayMinutes ?? 0,
        // Live operational context for the overstay console.
        activeSessions: rows.length,
        facilityCount: ids.length,
      },
      serverTime: now.toISOString(),
    });
  } catch (error) {
    console.error('GET /api/manager/ops/overstay failed:', error);
    res.status(500).json({ error: 'Unable to load overstay monitoring data.' });
  }
});

// ---------------------------------------------------------------------------
// Incorrectly occupied slots
// ---------------------------------------------------------------------------

managerOpsRouter.get('/occupancy', async (req: AuthRequest, res) => {
  const ids = assigned(req);
  if (ids.length === 0) {
    return res.json({ mismatches: [], history: [] });
  }

  try {
    const [slotRows, sessionRows, historyRows] = await Promise.all([
      db
        .select({
          slot: parkingSlots,
          locationName: parkingLocations.name,
          zoneName: parkingZones.name,
          floor: parkingZones.floor,
        })
        .from(parkingSlots)
        .innerJoin(parkingLocations, eq(parkingSlots.locationId, parkingLocations.id))
        .innerJoin(parkingZones, eq(parkingSlots.zoneId, parkingZones.id))
        .where(inArray(parkingSlots.locationId, ids)),
      db
        .select({
          session: parkingSessions,
          bookingRef: bookings.bookingRef,
          plateNumber: vehicles.plateNumber,
          customerName: profiles.fullName,
          customerEmail: profiles.email,
        })
        .from(parkingSessions)
        .innerJoin(bookings, eq(parkingSessions.bookingId, bookings.id))
        .innerJoin(vehicles, eq(parkingSessions.vehicleId, vehicles.id))
        .innerJoin(profiles, eq(parkingSessions.userProfileId, profiles.id))
        .where(
          and(inArray(parkingSessions.locationId, ids), eq(parkingSessions.status, 'active'))
        ),
      db
        .select({
          verification: occupancyVerifications,
          slotCode: parkingSlots.slotCode,
          verifierName: profiles.fullName,
        })
        .from(occupancyVerifications)
        .innerJoin(parkingSlots, eq(occupancyVerifications.slotId, parkingSlots.id))
        .leftJoin(profiles, eq(occupancyVerifications.verifiedByProfileId, profiles.id))
        .where(inArray(occupancyVerifications.locationId, ids))
        .orderBy(desc(occupancyVerifications.createdAt))
        .limit(30),
    ]);

    const activeBySlot = new Map<number, (typeof sessionRows)[number]>();
    for (const row of sessionRows) activeBySlot.set(row.session.slotId, row);

    const mismatches: Array<Record<string, unknown>> = [];

    for (const row of slotRows) {
      const activeSession = activeBySlot.get(row.slot.id);
      if (activeSession && row.slot.operationalStatus !== 'occupied') {
        mismatches.push({
          type: 'session_without_occupied_slot',
          slotId: row.slot.id,
          slotCode: row.slot.slotCode,
          locationId: row.slot.locationId,
          locationName: row.locationName,
          zoneName: row.zoneName,
          floor: row.floor,
          slotStatus: row.slot.operationalStatus,
          sessionId: activeSession.session.id,
          bookingRef: activeSession.bookingRef,
          plateNumber: activeSession.plateNumber,
          customerName: activeSession.customerName,
          customerEmail: activeSession.customerEmail,
          entryTime: activeSession.session.entryTime,
          detail: `An active session is parked in ${row.slot.slotCode}, but the slot is recorded as ${row.slot.operationalStatus}.`,
        });
      } else if (!activeSession && row.slot.operationalStatus === 'occupied') {
        mismatches.push({
          type: 'occupied_without_session',
          slotId: row.slot.id,
          slotCode: row.slot.slotCode,
          locationId: row.slot.locationId,
          locationName: row.locationName,
          zoneName: row.zoneName,
          floor: row.floor,
          slotStatus: row.slot.operationalStatus,
          sessionId: null,
          bookingRef: null,
          plateNumber: null,
          customerName: null,
          customerEmail: null,
          entryTime: null,
          detail: `${row.slot.slotCode} is recorded as occupied but no active parking session holds it.`,
        });
      }
    }

    res.json({
      mismatches,
      history: historyRows.map((row) => ({
        ...row.verification,
        slotCode: row.slotCode,
        verifierName: row.verifierName,
      })),
    });
  } catch (error) {
    console.error('GET /api/manager/ops/occupancy failed:', error);
    res.status(500).json({ error: 'Unable to load occupancy verification data.' });
  }
});

managerOpsRouter.post('/occupancy/verify', async (req: AuthRequest, res) => {
  const parsed = verifyOccupancySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid occupancy verification payload.' });
  }

  try {
    const slotRows = await db
      .select()
      .from(parkingSlots)
      .where(eq(parkingSlots.id, parsed.data.slotId))
      .limit(1);
    if (slotRows.length === 0) return res.status(404).json({ error: 'Slot not found.' });
    const slot = slotRows[0];
    if (!assigned(req).includes(slot.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const result = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(occupancyVerifications)
        .values({
          sessionId: parsed.data.sessionId ?? null,
          slotId: slot.id,
          locationId: slot.locationId,
          observedPlate: parsed.data.observedPlate.toUpperCase(),
          status: parsed.data.status,
          notes: parsed.data.notes,
          verifiedByProfileId: req.profile!.id,
        })
        .returning();

      if (parsed.data.applySlotStatus) {
        await tx
          .update(parkingSlots)
          .set({
            operationalStatus: parsed.data.applySlotStatus,
            overrideReason: `Occupancy verified ${parsed.data.status} by manager`,
            updatedAt: new Date(),
          })
          .where(eq(parkingSlots.id, slot.id));
      }

      return inserted[0];
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'manager_occupancy_verified',
      entityType: 'occupancy_verification',
      entityId: result.id,
      metadata: {
        slotId: slot.id,
        status: parsed.data.status,
        appliedSlotStatus: parsed.data.applySlotStatus ?? null,
      },
    });

    res.status(201).json({ verification: result });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to record occupancy verification.');
    console.error('POST /api/manager/ops/occupancy/verify failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// ---------------------------------------------------------------------------
// Slot allocation conflicts
// ---------------------------------------------------------------------------

managerOpsRouter.get('/conflicts', async (req: AuthRequest, res) => {
  const ids = assigned(req);
  if (ids.length === 0) return res.json({ conflicts: [], history: [] });

  try {
    const activeBookings = await db
      .select({
        booking: bookings,
        slotCode: parkingSlots.slotCode,
        locationName: parkingLocations.name,
        plateNumber: vehicles.plateNumber,
        customerName: profiles.fullName,
      })
      .from(bookings)
      .innerJoin(parkingSlots, eq(bookings.slotId, parkingSlots.id))
      .innerJoin(parkingLocations, eq(bookings.locationId, parkingLocations.id))
      .innerJoin(vehicles, eq(bookings.vehicleId, vehicles.id))
      .innerJoin(profiles, eq(bookings.userProfileId, profiles.id))
      .where(
        and(
          inArray(bookings.locationId, ids),
          inArray(bookings.status, ['pending_payment', 'confirmed', 'active'])
        )
      )
      .orderBy(bookings.slotId, bookings.startTime);

    const bySlot = new Map<
      number,
      Array<{
        booking: typeof activeBookings[number]['booking'];
        slotCode: string;
        locationName: string;
        plateNumber: string;
        customerName: string;
      }>
    >();
    for (const row of activeBookings) {
      const list = bySlot.get(row.booking.slotId) ?? [];
      list.push(row);
      bySlot.set(row.booking.slotId, list);
    }

    const conflicts: Array<Record<string, unknown>> = [];
    for (const [slotId, list] of bySlot.entries()) {
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          const a = list[i];
          const b = list[j];
          const overlaps =
            a.booking.startTime < b.booking.endTime && a.booking.endTime > b.booking.startTime;
          if (!overlaps) continue;
          conflicts.push({
            slotId,
            slotCode: a.slotCode,
            locationName: a.locationName,
            bookingIdA: a.booking.id,
            bookingIdB: b.booking.id,
            bookingRefA: a.booking.bookingRef,
            bookingRefB: b.booking.bookingRef,
            plateA: a.plateNumber,
            plateB: b.plateNumber,
            customerA: a.customerName,
            customerB: b.customerName,
            startA: a.booking.startTime,
            endA: a.booking.endTime,
            startB: b.booking.startTime,
            endB: b.booking.endTime,
            statusA: a.booking.status,
            statusB: b.booking.status,
            overlapMinutes: Math.round(
              (Math.min(a.booking.endTime.getTime(), b.booking.endTime.getTime()) -
                Math.max(a.booking.startTime.getTime(), b.booking.startTime.getTime())) /
                60000
            ),
          });
        }
      }
    }

    const historyRows = await db
      .select({
        resolution: slotConflictResolutions,
        slotCode: parkingSlots.slotCode,
        resolverName: profiles.fullName,
      })
      .from(slotConflictResolutions)
      .innerJoin(parkingSlots, eq(slotConflictResolutions.slotId, parkingSlots.id))
      .leftJoin(profiles, eq(slotConflictResolutions.resolvedByProfileId, profiles.id))
      .where(inArray(parkingSlots.locationId, ids))
      .orderBy(desc(slotConflictResolutions.createdAt))
      .limit(30);

    res.json({
      conflicts,
      history: historyRows.map((row) => ({
        ...row.resolution,
        slotCode: row.slotCode,
        resolverName: row.resolverName,
      })),
    });
  } catch (error) {
    console.error('GET /api/manager/ops/conflicts failed:', error);
    res.status(500).json({ error: 'Unable to load slot conflict data.' });
  }
});

managerOpsRouter.post('/conflicts/resolve', async (req: AuthRequest, res) => {
  const parsed = resolveConflictSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide both bookings and resolution notes.' });
  }
  const { slotId, bookingIdA, bookingIdB, cancelBookingId } = parsed.data;
  if (cancelBookingId && cancelBookingId !== bookingIdA && cancelBookingId !== bookingIdB) {
    return res.status(400).json({ error: 'Cancelled booking must be one of the conflicting bookings.' });
  }

  try {
    const slotRows = await db
      .select()
      .from(parkingSlots)
      .where(eq(parkingSlots.id, slotId))
      .limit(1);
    if (slotRows.length === 0) return res.status(404).json({ error: 'Slot not found.' });
    if (!assigned(req).includes(slotRows[0].locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const result = await db.transaction(async (tx) => {
      const bookingRows = await tx
        .select()
        .from(bookings)
        .where(and(inArray(bookings.id, [bookingIdA, bookingIdB]), eq(bookings.slotId, slotId)));

      if (bookingRows.length !== 2) {
        return { status: 409 as const, error: 'Both conflicting bookings must exist on this slot.' };
      }

      let cancelledBookingRef: string | null = null;
      if (cancelBookingId) {
        const target = bookingRows.find((row) => row.id === cancelBookingId);
        if (!target) {
          return { status: 404 as const, error: 'Booking to cancel was not found.' };
        }
        if (!['pending_payment', 'confirmed'].includes(target.status)) {
          return {
            status: 409 as const,
            error: `Only upcoming bookings can be cancelled to resolve a conflict (current: ${target.status}).`,
          };
        }
        await tx
          .update(bookings)
          .set({
            status: 'cancelled',
            cancellationReason: `Cancelled by manager to resolve slot conflict: ${parsed.data.resolutionNotes}`,
            updatedAt: new Date(),
          })
          .where(eq(bookings.id, target.id));
        cancelledBookingRef = target.bookingRef;

        const remaining = bookingRows.find((row) => row.id !== target.id);
        if (remaining) {
          await tx
            .update(parkingSlots)
            .set({
              operationalStatus: 'reserved',
              updatedAt: new Date(),
            })
            .where(eq(parkingSlots.id, slotId));
        }
      }

      const inserted = await tx
        .insert(slotConflictResolutions)
        .values({
          slotId,
          bookingIdA,
          bookingIdB,
          status: 'resolved',
          resolutionNotes: parsed.data.resolutionNotes,
          resolvedByProfileId: req.profile!.id,
        })
        .returning();

      return { status: 201 as const, resolution: inserted[0], cancelledBookingRef };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'slot_conflict_resolved',
      entityType: 'slot_conflict_resolution',
      entityId: result.resolution.id,
      metadata: {
        slotId,
        bookingIdA,
        bookingIdB,
        cancelBookingId: cancelBookingId ?? null,
        notes: parsed.data.resolutionNotes,
      },
    });

    res.status(201).json(result);
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to resolve slot conflict.');
    console.error('POST /api/manager/ops/conflicts/resolve failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// ---------------------------------------------------------------------------
// Disputes, modification requests, extensions (review queues)
// ---------------------------------------------------------------------------

managerOpsRouter.get('/requests', async (req: AuthRequest, res) => {
  const ids = assigned(req);
  if (ids.length === 0) {
    return res.json({ disputes: [], modifications: [], extensions: [] });
  }

  try {
    const [disputeRows, modificationRows, extensionRows] = await Promise.all([
      db
        .select({
          dispute: bookingDisputes,
          bookingRef: bookings.bookingRef,
          customerName: profiles.fullName,
          customerEmail: profiles.email,
          locationName: parkingLocations.name,
        })
        .from(bookingDisputes)
        .innerJoin(bookings, eq(bookingDisputes.bookingId, bookings.id))
        .innerJoin(profiles, eq(bookingDisputes.raisedByProfileId, profiles.id))
        .innerJoin(parkingLocations, eq(bookingDisputes.locationId, parkingLocations.id))
        .where(inArray(bookingDisputes.locationId, ids))
        .orderBy(desc(bookingDisputes.createdAt))
        .limit(80),
      db
        .select({
          request: bookingModificationRequests,
          bookingRef: bookings.bookingRef,
          currentStart: bookings.startTime,
          currentEnd: bookings.endTime,
          currentSlotId: bookings.slotId,
          customerName: profiles.fullName,
          customerEmail: profiles.email,
          locationName: parkingLocations.name,
        })
        .from(bookingModificationRequests)
        .innerJoin(bookings, eq(bookingModificationRequests.bookingId, bookings.id))
        .innerJoin(profiles, eq(bookingModificationRequests.userProfileId, profiles.id))
        .innerJoin(parkingLocations, eq(bookingModificationRequests.locationId, parkingLocations.id))
        .where(inArray(bookingModificationRequests.locationId, ids))
        .orderBy(desc(bookingModificationRequests.createdAt))
        .limit(80),
      db
        .select({
          extension: parkingExtensions,
          bookingRef: bookings.bookingRef,
          slotCode: parkingSlots.slotCode,
          plateNumber: vehicles.plateNumber,
          customerName: profiles.fullName,
          customerEmail: profiles.email,
          locationName: parkingLocations.name,
        })
        .from(parkingExtensions)
        .innerJoin(bookings, eq(parkingExtensions.bookingId, bookings.id))
        .innerJoin(parkingSessions, eq(parkingExtensions.sessionId, parkingSessions.id))
        .innerJoin(parkingSlots, eq(parkingSessions.slotId, parkingSlots.id))
        .innerJoin(vehicles, eq(parkingSessions.vehicleId, vehicles.id))
        .innerJoin(profiles, eq(parkingExtensions.userProfileId, profiles.id))
        .innerJoin(parkingLocations, eq(parkingExtensions.locationId, parkingLocations.id))
        .where(inArray(parkingExtensions.locationId, ids))
        .orderBy(desc(parkingExtensions.createdAt))
        .limit(80),
    ]);

    res.json({
      disputes: disputeRows.map((row) => ({
        ...row.dispute,
        bookingRef: row.bookingRef,
        customerName: row.customerName,
        customerEmail: row.customerEmail,
        locationName: row.locationName,
      })),
      modifications: modificationRows.map((row) => ({
        ...row.request,
        bookingRef: row.bookingRef,
        currentStart: row.currentStart,
        currentEnd: row.currentEnd,
        currentSlotId: row.currentSlotId,
        customerName: row.customerName,
        customerEmail: row.customerEmail,
        locationName: row.locationName,
      })),
      extensions: extensionRows.map((row) => ({
        ...row.extension,
        bookingRef: row.bookingRef,
        slotCode: row.slotCode,
        plateNumber: row.plateNumber,
        customerName: row.customerName,
        customerEmail: row.customerEmail,
        locationName: row.locationName,
      })),
    });
  } catch (error) {
    console.error('GET /api/manager/ops/requests failed:', error);
    res.status(500).json({ error: 'Unable to load review queues.' });
  }
});

managerOpsRouter.get('/feedback', async (req: AuthRequest, res) => {
  const ids = assigned(req);
  if (ids.length === 0) return res.json({ feedback: [] });
  try {
    const rows = await db
      .select({
        feedback: feedback,
        bookingRef: bookings.bookingRef,
        customerName: profiles.fullName,
        customerEmail: profiles.email,
        locationName: parkingLocations.name,
      })
      .from(feedback)
      .innerJoin(bookings, eq(feedback.bookingId, bookings.id))
      .innerJoin(profiles, eq(feedback.userProfileId, profiles.id))
      .innerJoin(parkingLocations, eq(feedback.locationId, parkingLocations.id))
      .where(inArray(feedback.locationId, ids))
      .orderBy(desc(feedback.createdAt))
      .limit(100);
    res.json({
      feedback: rows.map((row) => ({
        ...row.feedback,
        bookingRef: row.bookingRef,
        customerName: row.customerName,
        customerEmail: row.customerEmail,
        locationName: row.locationName,
      })),
    });
  } catch (error) {
    console.error('GET /api/manager/ops/feedback failed:', error);
    res.status(500).json({ error: 'Unable to load feedback.' });
  }
});

const feedbackResponseSchema = z.object({
  response: z.string().trim().max(1000).optional().default(''),
});

// Record a facility response to customer session feedback. The response is
// stored on the feedback row and the customer is notified.
managerOpsRouter.patch('/feedback/:id', async (req: AuthRequest, res) => {
  const feedbackId = Number(req.params.id);
  if (!Number.isInteger(feedbackId) || feedbackId <= 0) {
    return res.status(400).json({ error: 'Invalid feedback ID.' });
  }
  const parsed = feedbackResponseSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid feedback response.' });
  }

  try {
    const rows = await db.select().from(feedback).where(eq(feedback.id, feedbackId)).limit(1);
    if (rows.length === 0) return res.status(404).json({ error: 'Feedback not found.' });
    if (!assigned(req).includes(rows[0].locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const updated = await db
      .update(feedback)
      .set({ adminNotes: parsed.data.response })
      .where(eq(feedback.id, feedbackId))
      .returning();

    await createNotification({
      recipientProfileId: rows[0].userProfileId,
      category: 'support',
      title: 'Facility responded to your feedback',
      body: parsed.data.response || 'Your feedback was reviewed by the facility team.',
      entityType: 'feedback',
      entityId: feedbackId,
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'feedback_response_recorded',
      entityType: 'feedback',
      entityId: feedbackId,
      metadata: { rating: rows[0].rating },
    });

    res.json({ feedback: updated[0] });
  } catch (error) {
    console.error('PATCH /api/manager/ops/feedback/:id failed:', error);
    res.status(500).json({ error: 'Unable to save feedback response.' });
  }
});

managerOpsRouter.patch('/disputes/:id', async (req: AuthRequest, res) => {
  const disputeId = Number(req.params.id);
  if (!Number.isInteger(disputeId) || disputeId <= 0) {
    return res.status(400).json({ error: 'Invalid dispute ID.' });
  }
  const parsed = updateDisputeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid dispute update.' });

  try {
    const rows = await db
      .select()
      .from(bookingDisputes)
      .where(eq(bookingDisputes.id, disputeId))
      .limit(1);
    if (rows.length === 0) return res.status(404).json({ error: 'Dispute not found.' });
    if (!assigned(req).includes(rows[0].locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const resolved = ['resolved', 'rejected'].includes(parsed.data.status);
    const updated = await db
      .update(bookingDisputes)
      .set({
        status: parsed.data.status,
        resolutionNotes: parsed.data.resolutionNotes,
        resolvedByProfileId: resolved ? req.profile!.id : null,
        updatedAt: new Date(),
      })
      .where(eq(bookingDisputes.id, disputeId))
      .returning();

    await createNotification({
      recipientProfileId: rows[0].raisedByProfileId,
      category: 'support',
      title: `Dispute ${rows[0].disputeRef} updated to ${parsed.data.status.replace('_', ' ')}`,
      body: parsed.data.resolutionNotes || 'A manager updated your booking dispute.',
      entityType: 'booking_dispute',
      entityId: disputeId,
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'dispute_status_updated',
      entityType: 'booking_dispute',
      entityId: disputeId,
      metadata: { status: parsed.data.status },
    });

    res.json({ dispute: updated[0] });
  } catch (error) {
    console.error('PATCH /api/manager/ops/disputes/:id failed:', error);
    res.status(500).json({ error: 'Unable to update dispute.' });
  }
});

managerOpsRouter.patch('/modification-requests/:id', async (req: AuthRequest, res) => {
  const requestId = Number(req.params.id);
  if (!Number.isInteger(requestId) || requestId <= 0) {
    return res.status(400).json({ error: 'Invalid modification request ID.' });
  }
  const parsed = reviewModificationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid review decision.' });

  try {
    const result = await db.transaction(async (tx) => {
      const requestRows = await tx
        .select()
        .from(bookingModificationRequests)
        .where(eq(bookingModificationRequests.id, requestId))
        .limit(1);
      if (requestRows.length === 0) {
        return { status: 404 as const, error: 'Modification request not found.' };
      }
      const request = requestRows[0];
      if (!assigned(req).includes(request.locationId)) {
        return { status: 403 as const, error: 'Access denied for unassigned parking facility.' };
      }
      if (request.status !== 'pending') {
        return { status: 409 as const, error: 'This request has already been reviewed.' };
      }

      if (parsed.data.decision === 'rejected') {
        const updated = await tx
          .update(bookingModificationRequests)
          .set({
            status: 'rejected',
            reviewedByProfileId: req.profile!.id,
            reviewNotes: parsed.data.reviewNotes,
            updatedAt: new Date(),
          })
          .where(eq(bookingModificationRequests.id, requestId))
          .returning();
        return { status: 200 as const, request: updated[0] };
      }

      await tx.execute(sql`SELECT id FROM bookings WHERE id = ${request.bookingId} FOR UPDATE`);
      const bookingRows = await tx
        .select()
        .from(bookings)
        .where(eq(bookings.id, request.bookingId))
        .limit(1);
      if (bookingRows.length === 0) {
        return { status: 404 as const, error: 'Booking not found.' };
      }
      const booking = bookingRows[0];
      if (!['pending_payment', 'confirmed'].includes(booking.status)) {
        return {
          status: 409 as const,
          error: `Only upcoming bookings can be modified (current: ${booking.status}).`,
        };
      }

      const targetSlotId = request.requestedSlotId ?? booking.slotId;
      await tx.execute(sql`SELECT id FROM parking_slots WHERE id = ${targetSlotId} FOR UPDATE`);
      const slotRows = await tx
        .select()
        .from(parkingSlots)
        .where(and(eq(parkingSlots.id, targetSlotId), eq(parkingSlots.locationId, booking.locationId)))
        .limit(1);
      if (slotRows.length === 0 || slotRows[0].operationalStatus === 'maintenance') {
        return { status: 409 as const, error: 'Requested slot is unavailable.' };
      }

      const vehicleRows = await tx
        .select({ vehicleType: vehicles.vehicleType })
        .from(vehicles)
        .where(eq(vehicles.id, booking.vehicleId))
        .limit(1);
      if (vehicleRows.length > 0 && slotRows[0].vehicleType !== vehicleRows[0].vehicleType) {
        return {
          status: 409 as const,
          error: `Slot ${slotRows[0].slotCode} is designated for ${slotRows[0].vehicleType} vehicles.`,
        };
      }

      const conflicts = await tx
        .select({ id: bookings.id, bookingRef: bookings.bookingRef })
        .from(bookings)
        .where(
          and(
            eq(bookings.slotId, targetSlotId),
            ne(bookings.id, booking.id),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, request.requestedEndTime),
            gt(bookings.endTime, request.requestedStartTime)
          )
        )
        .limit(1);
      if (conflicts.length > 0) {
        return {
          status: 409 as const,
          error: `Requested window conflicts with booking ${conflicts[0].bookingRef} on the same slot.`,
        };
      }

      const hoursError = await checkOperatingWindow(
        tx,
        booking.locationId,
        request.requestedStartTime,
        request.requestedEndTime
      );
      if (hoursError) {
        return { status: 409 as const, error: hoursError };
      }

      const locationRows = await tx
        .select()
        .from(parkingLocations)
        .where(eq(parkingLocations.id, booking.locationId))
        .limit(1);
      const recalculatedCents = calculateDurationChargeCents(
        request.requestedStartTime,
        request.requestedEndTime,
        locationRows[0].hourlyRateCents
      );
      if (booking.paymentStatus === 'paid' && recalculatedCents > booking.totalAmountCents) {
        return {
          status: 409 as const,
          error: 'Increasing duration on a paid booking needs an additional payment; reject and ask the customer to rebook.',
        };
      }

      await tx
        .update(bookings)
        .set({
          slotId: targetSlotId,
          startTime: request.requestedStartTime,
          endTime: request.requestedEndTime,
          totalAmountCents:
            booking.paymentStatus === 'paid' ? booking.totalAmountCents : recalculatedCents,
          updatedAt: new Date(),
        })
        .where(eq(bookings.id, booking.id));

      const updated = await tx
        .update(bookingModificationRequests)
        .set({
          status: 'approved',
          reviewedByProfileId: req.profile!.id,
          reviewNotes: parsed.data.reviewNotes,
          updatedAt: new Date(),
        })
        .where(eq(bookingModificationRequests.id, requestId))
        .returning();

      return { status: 200 as const, request: updated[0] };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    await createNotification({
      recipientProfileId: result.request.userProfileId,
      category: 'booking',
      title: `Booking modification ${result.request.status}`,
      body:
        result.request.status === 'approved'
          ? `Your booking now starts ${result.request.requestedStartTime.toISOString()} and ends ${result.request.requestedEndTime.toISOString()}.`
          : parsed.data.reviewNotes || 'Your booking change request was rejected.',
      entityType: 'booking_modification',
      entityId: requestId,
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: `booking_modification_${result.request.status}`,
      entityType: 'booking_modification_request',
      entityId: requestId,
      metadata: { bookingId: result.request.bookingId },
    });

    res.json({ request: result.request });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to review modification request.');
    console.error('PATCH /api/manager/ops/modification-requests/:id failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// ---------------------------------------------------------------------------
// Support tickets (manager side)
// ---------------------------------------------------------------------------

managerOpsRouter.get('/support-tickets', async (req: AuthRequest, res) => {
  const ids = assigned(req);
  if (ids.length === 0) return res.json({ tickets: [] });

  try {
    const rows = await db
      .select({
        report: supportReports,
        customerName: profiles.fullName,
        customerEmail: profiles.email,
        locationName: parkingLocations.name,
        bookingRef: bookings.bookingRef,
      })
      .from(supportReports)
      .innerJoin(profiles, eq(supportReports.userProfileId, profiles.id))
      .leftJoin(parkingLocations, eq(supportReports.locationId, parkingLocations.id))
      .leftJoin(bookings, eq(supportReports.bookingId, bookings.id))
      // Facility-assigned tickets plus facility-agnostic tickets (no location),
      // which would otherwise be invisible to every manager.
      .where(
        or(
          inArray(supportReports.locationId, ids),
          isNull(supportReports.locationId)
        )
      )
      .orderBy(desc(supportReports.createdAt))
      .limit(100);

    res.json({
      tickets: rows.map((row) => ({
        ...row.report,
        customerName: row.customerName,
        customerEmail: row.customerEmail,
        locationName: row.locationName,
        bookingRef: row.bookingRef,
      })),
    });
  } catch (error) {
    console.error('GET /api/manager/ops/support-tickets failed:', error);
    res.status(500).json({ error: 'Unable to load support tickets.' });
  }
});

managerOpsRouter.get('/support-tickets/:id/messages', async (req: AuthRequest, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ error: 'Invalid support ticket ID.' });
  }
  try {
    const rows = await db
      .select({ message: supportMessages, authorName: profiles.fullName })
      .from(supportMessages)
      .innerJoin(profiles, eq(supportMessages.authorProfileId, profiles.id))
      .where(eq(supportMessages.reportId, reportId))
      .orderBy(supportMessages.createdAt);
    res.json({ messages: rows.map((row) => ({ ...row.message, authorName: row.authorName })) });
  } catch (error) {
    console.error('GET /api/manager/ops/support-tickets/:id/messages failed:', error);
    res.status(500).json({ error: 'Unable to load ticket conversation.' });
  }
});

managerOpsRouter.post('/support-tickets/:id/messages', async (req: AuthRequest, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ error: 'Invalid support ticket ID.' });
  }
  const parsed = supportMessageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Write a message between 2 and 2000 characters.' });

  try {
    const rows = await db
      .select()
      .from(supportReports)
      .where(eq(supportReports.id, reportId))
      .limit(1);
    if (rows.length === 0) return res.status(404).json({ error: 'Support ticket not found.' });
    if (rows[0].locationId && !assigned(req).includes(rows[0].locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const inserted = await db
      .insert(supportMessages)
      .values({
        reportId,
        authorProfileId: req.profile!.id,
        authorRole: req.effectiveRole || req.profile!.role,
        body: parsed.data.body,
      })
      .returning();

    if (rows[0].status === 'open') {
      await db
        .update(supportReports)
        .set({ status: 'in_review', updatedAt: new Date() })
        .where(eq(supportReports.id, reportId));
    }

    await createNotification({
      recipientProfileId: rows[0].userProfileId,
      category: 'support',
      title: `Reply on support ticket ${rows[0].reportRef}`,
      body: parsed.data.body.slice(0, 300),
      entityType: 'support_report',
      entityId: reportId,
    });

    res.status(201).json({ message: inserted[0] });
  } catch (error) {
    console.error('POST /api/manager/ops/support-tickets/:id/messages failed:', error);
    res.status(500).json({ error: 'Unable to reply to support ticket.' });
  }
});

managerOpsRouter.patch('/support-tickets/:id', async (req: AuthRequest, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ error: 'Invalid support ticket ID.' });
  }
  const parsed = updateTicketSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid ticket update.' });

  try {
    const rows = await db
      .select()
      .from(supportReports)
      .where(eq(supportReports.id, reportId))
      .limit(1);
    if (rows.length === 0) return res.status(404).json({ error: 'Support ticket not found.' });
    if (rows[0].locationId && !assigned(req).includes(rows[0].locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const updated = await db
      .update(supportReports)
      .set({
        status: parsed.data.status,
        resolutionNotes: parsed.data.resolutionNotes,
        updatedAt: new Date(),
      })
      .where(eq(supportReports.id, reportId))
      .returning();

    await createNotification({
      recipientProfileId: rows[0].userProfileId,
      category: 'support',
      title: `Support ticket ${rows[0].reportRef} is now ${parsed.data.status.replace('_', ' ')}`,
      body: parsed.data.resolutionNotes || 'A manager updated your support ticket.',
      entityType: 'support_report',
      entityId: reportId,
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'support_ticket_updated',
      entityType: 'support_report',
      entityId: reportId,
      metadata: { status: parsed.data.status },
    });

    res.json({ ticket: updated[0] });
  } catch (error) {
    console.error('PATCH /api/manager/ops/support-tickets/:id failed:', error);
    res.status(500).json({ error: 'Unable to update support ticket.' });
  }
});

// ---------------------------------------------------------------------------
// Add extra parking slots
// ---------------------------------------------------------------------------

managerOpsRouter.post('/slots', async (req: AuthRequest, res) => {
  const parsed = addSlotsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid slot creation payload.' });

  try {
    const zoneRows = await db
      .select()
      .from(parkingZones)
      .where(eq(parkingZones.id, parsed.data.zoneId))
      .limit(1);
    if (zoneRows.length === 0) return res.status(404).json({ error: 'Parking zone not found.' });
    const zone = zoneRows[0];
    if (!assigned(req).includes(zone.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    if (parsed.data.categoryId) {
      const categoryRows = await db
        .select()
        .from(parkingCategories)
        .where(eq(parkingCategories.id, parsed.data.categoryId))
        .limit(1);
      if (categoryRows.length === 0 || !categoryRows[0].isActive) {
        return res.status(409).json({ error: 'Selected parking category is not active.' });
      }
    }

    const existing = await db
      .select({ slotCode: parkingSlots.slotCode })
      .from(parkingSlots)
      .where(eq(parkingSlots.locationId, zone.locationId));
    const taken = new Set(existing.map((row) => row.slotCode));
    const prefix =
      parsed.data.prefix?.toUpperCase() ||
      `${zone.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'SL'}-`;

    const created: string[] = [];
    let counter = 1;
    while (created.length < parsed.data.count) {
      const code = `${prefix}${String(counter).padStart(2, '0')}`;
      counter += 1;
      if (taken.has(code)) continue;
      taken.add(code);
      created.push(code);
    }

    const inserted = await db
      .insert(parkingSlots)
      .values(
        created.map((slotCode) => ({
          locationId: zone.locationId,
          zoneId: zone.id,
          slotCode,
          vehicleType: parsed.data.vehicleType,
          categoryId: parsed.data.categoryId ?? null,
          operationalStatus: 'available',
        }))
      )
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'manager_slots_created',
      entityType: 'parking_slot',
      entityId: inserted.map((row) => row.id).join(','),
      metadata: {
        locationId: zone.locationId,
        zoneId: zone.id,
        slotCodes: created,
        vehicleType: parsed.data.vehicleType,
        categoryId: parsed.data.categoryId ?? null,
      },
    });

    res.status(201).json({ slots: inserted });
  } catch (error: unknown) {
    const pgCode = (error as { code?: string; cause?: { code?: string } })?.code ||
      (error as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return res.status(409).json({ error: 'A generated slot identifier already exists. Retry with a different prefix.' });
    }
    console.error('POST /api/manager/ops/slots failed:', error);
    res.status(500).json({ error: 'Unable to add parking slots.' });
  }
});

// ---------------------------------------------------------------------------
// Reports & analytics (real database rows only)
// ---------------------------------------------------------------------------

managerOpsRouter.get('/analytics', async (req: AuthRequest, res) => {
  const ids = assigned(req);
  const from = parseDateParam(req.query.from, 30);
  const to = parseDateParam(req.query.to, 0);
  const rangeStart = startOfUtcDay(from);
  const rangeEndCandidate = new Date(to);
  if (rangeEndCandidate <= rangeStart) {
    return res.status(400).json({ error: 'The report end date must be after the start date.' });
  }
  if (rangeEndCandidate.getTime() - rangeStart.getTime() > 366 * 24 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Report ranges are limited to 366 days.' });
  }
  const rangeEnd = new Date(
    Date.UTC(
      rangeEndCandidate.getUTCFullYear(),
      rangeEndCandidate.getUTCMonth(),
      rangeEndCandidate.getUTCDate(),
      23,
      59,
      59,
      999
    )
  );

  let locationFilter = ids;
  const requestedLocation = Number(req.query.locationId);
  if (Number.isInteger(requestedLocation) && requestedLocation > 0) {
    if (!ids.includes(requestedLocation)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }
    locationFilter = [requestedLocation];
  }

  if (locationFilter.length === 0) {
    return res.json({
      range: { from: rangeStart.toISOString(), to: rangeEnd.toISOString(), days: 0 },
      totals: null,
      comparison: null,
      daily: [],
      weekly: [],
      monthly: [],
      peakHours: [],
      entryExit: [],
      utilization: [],
      overstays: [],
      locations: [],
      ratings: [],
    });
  }

  try {
    const previousStart = new Date(
      rangeStart.getTime() - (rangeEnd.getTime() - rangeStart.getTime())
    );

    const [bookingRows, sessionRows, slotRows, paymentRows, feedbackRows, locationRows] =
      await Promise.all([
        db
          .select()
          .from(bookings)
          .where(
            and(
              inArray(bookings.locationId, locationFilter),
              gt(bookings.createdAt, previousStart),
              lt(bookings.createdAt, rangeEnd)
            )
          ),
        db
          .select()
          .from(parkingSessions)
          .where(
            and(
              inArray(parkingSessions.locationId, locationFilter),
              lt(parkingSessions.entryTime, rangeEnd),
              // include still-active sessions that started before the range end
              sql`(${parkingSessions.exitTime} IS NULL OR ${parkingSessions.exitTime} >= ${previousStart.toISOString()})`
            )
          ),
        db
          .select({
            id: parkingSlots.id,
            locationId: parkingSlots.locationId,
            operationalStatus: parkingSlots.operationalStatus,
          })
          .from(parkingSlots)
          .where(inArray(parkingSlots.locationId, locationFilter)),
        db
          .select()
          .from(payments)
          .where(
            and(
              inArray(payments.locationId, locationFilter),
              gt(payments.createdAt, previousStart),
              lt(payments.createdAt, rangeEnd)
            )
          ),
        db
          .select()
          .from(feedback)
          .where(
            and(
              inArray(feedback.locationId, locationFilter),
              gt(feedback.createdAt, previousStart),
              lt(feedback.createdAt, rangeEnd)
            )
          ),
        db.select().from(parkingLocations).where(inArray(parkingLocations.id, locationFilter)),
      ]);

    const toBookingRow = (row: typeof bookings.$inferSelect): AnalyticsBookingRow => ({
      id: row.id,
      locationId: row.locationId,
      status: row.status,
      createdAt: row.createdAt,
      startTime: row.startTime,
      endTime: row.endTime,
      totalAmountCents: row.totalAmountCents,
    });
    const toSessionRow = (row: typeof parkingSessions.$inferSelect): AnalyticsSessionRow => ({
      id: row.id,
      locationId: row.locationId,
      slotId: row.slotId,
      entryTime: row.entryTime,
      expectedExitTime: row.expectedExitTime,
      exitTime: row.exitTime,
      status: row.status,
      finalChargeCents: row.finalChargeCents,
      extendedMinutes: row.extendedMinutes,
    });
    const toPaymentRow = (row: typeof payments.$inferSelect): AnalyticsPaymentRow => ({
      locationId: row.locationId,
      amountCents: row.amountCents,
      status: row.status,
      createdAt: row.createdAt,
    });

    const inRange = <T extends { createdAt: Date } | { entryTime: Date }>(
      rows: T[],
      dateOf: (row: T) => Date
    ) => rows.filter((row) => dateOf(row) >= rangeStart && dateOf(row) <= rangeEnd && dateOf(row) === dateOf(row));

    const currentBookings = inRange(bookingRows.map(toBookingRow), (row) => row.createdAt);
    const previousBookings = bookingRows
      .map(toBookingRow)
      .filter((row) => row.createdAt >= previousStart && row.createdAt < rangeStart);

    const allSessions = sessionRows.map(toSessionRow);
    const currentSessions = allSessions.filter(
      (row) => row.entryTime >= rangeStart && row.entryTime <= rangeEnd
    );
    const previousSessions = allSessions.filter(
      (row) => row.entryTime >= previousStart && row.entryTime < rangeStart
    );

    const allPayments = paymentRows.map(toPaymentRow);
    const currentPayments = allPayments.filter(
      (row) => row.createdAt >= rangeStart && row.createdAt <= rangeEnd
    );
    const previousPayments = allPayments.filter(
      (row) => row.createdAt >= previousStart && row.createdAt < rangeStart
    );

    const allFeedbackRows = feedbackRows.map(
      (row): AnalyticsFeedbackRow => ({
        locationId: row.locationId,
        rating: row.rating,
        createdAt: row.createdAt,
      })
    );
    const currentFeedback = allFeedbackRows.filter(
      (row) => row.createdAt >= rangeStart && row.createdAt <= rangeEnd
    );

    const slotView: AnalyticsSlotRow[] = slotRows.map((row) => ({
      id: row.id,
      locationId: row.locationId,
      operationalStatus: row.operationalStatus,
    }));

    const daily = buildDailySeries({
      from: rangeStart,
      to: rangeEnd,
      bookings: currentBookings,
      sessions: currentSessions,
      payments: currentPayments,
    });

    const totals = summarizeRange({
      bookings: currentBookings,
      sessions: currentSessions,
      payments: currentPayments,
      feedback: currentFeedback,
      now: new Date(),
    });
    const previousTotals = summarizeRange({
      bookings: previousBookings,
      sessions: previousSessions,
      payments: previousPayments,
      feedback: [],
      now: new Date(),
    });

    const now = new Date();
    const activeOverstays = detectOverstays(allSessions, now);

    const ratingsByLocation = locationRows.map((location) => {
      const rows = currentFeedback.filter((row) => row.locationId === location.id);
      const average =
        rows.length > 0
          ? Math.round((rows.reduce((sum, row) => sum + row.rating, 0) / rows.length) * 10) / 10
          : null;
      return { locationId: location.id, locationName: location.name, average, count: rows.length };
    });

    res.json({
      range: {
        from: rangeStart.toISOString(),
        to: rangeEnd.toISOString(),
        days: Math.round((rangeEnd.getTime() - rangeStart.getTime()) / (24 * 60 * 60 * 1000)),
        locationId: locationFilter.length === 1 ? locationFilter[0] : null,
      },
      totals,
      comparison: compareTotals(totals, previousTotals),
      previousTotals,
      daily,
      weekly: buildWeeklySeries(daily),
      monthly: buildMonthlySeries(daily),
      peakHours: buildPeakHourHistogram(currentSessions),
      entryExit: daily.map((day) => ({
        date: day.key,
        entries: day.entries,
        exits: day.exits,
      })),
      utilization: buildUtilization({
        from: rangeStart,
        to: rangeEnd,
        slots: slotView,
        sessions: currentSessions,
        now,
      }),
      overstays: activeOverstays,
      locations: locationRows.map((row) => ({ id: row.id, name: row.name, code: row.code })),
      ratings: ratingsByLocation,
      recentCctvEvents: (
        await db
          .select({ id: cctvEvents.id, eventType: cctvEvents.eventType })
          .from(cctvEvents)
          .where(inArray(cctvEvents.locationId, locationFilter))
          .orderBy(desc(cctvEvents.eventTimestamp))
          .limit(1)
      ).length,
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to build the reports dataset.');
    console.error('GET /api/manager/ops/analytics failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Facility operating hours are visible to managers so they can explain closures.
managerOpsRouter.get('/operating-hours', async (req: AuthRequest, res) => {
  const ids = assigned(req);
  if (ids.length === 0) return res.json({ hours: [] });
  try {
    const rows = await db
      .select()
      .from(operatingHours)
      .where(inArray(operatingHours.locationId, ids));
    res.json({
      hours: rows.map((row) => ({ ...row, day: isoDateKey(row.updatedAt) })),
    });
  } catch (error) {
    console.error('GET /api/manager/ops/operating-hours failed:', error);
    res.status(500).json({ error: 'Unable to load operating hours.' });
  }
});

// Keeps addUtcDays referenced for future report windows without changing exports.
export const __analyticsWindowHelper = { addUtcDays, isoDateKey };
