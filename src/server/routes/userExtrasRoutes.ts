import { Router } from 'express';
import { and, desc, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import crypto from 'node:crypto';
import { db } from '../../db/index.ts';
import {
  bookings,
  emergencyContacts,
  facilityClosures,
  feedback,
  managerLocationAssignments,
  notifications,
  operatingHours,
  parkingExtensions,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  payments,
  profiles,
  supportMessages,
  supportReports,
  vehicles,
  parkingZones,
  bookingDisputes,
  bookingModificationRequests,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { generateProviderReference } from '../paymentCrypto.ts';
import { createNotification } from '../notify.ts';
import { overstayMinutes } from '../analytics.ts';
import { checkOperatingWindow } from '../operatingHours.ts';

export const userExtrasRouter = Router();
userExtrasRouter.use(requireAuth);

const emergencyContactSchema = z.object({
  contactName: z.string().trim().min(2).max(120),
  relationship: z.string().trim().min(2).max(60).default('Family'),
  phone: z.string().trim().min(4).max(30),
  alternatePhone: z.string().trim().max(30).optional().default(''),
  notes: z.string().trim().max(300).optional().default(''),
});

const feedbackSchema = z.object({
  bookingId: z.number().int().positive(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).optional().default(''),
});

const supportMessageSchema = z.object({
  body: z.string().trim().min(2).max(2000),
});

const extensionRequestSchema = z.object({
  additionalMinutes: z.number().int().min(30).max(480),
});

const disputeSchema = z.object({
  category: z.enum([
    'charge_disagreement',
    'wrong_slot',
    'entry_exit_issue',
    'facility_issue',
    'other',
  ]),
  description: z.string().trim().min(10).max(2000),
});

const modificationRequestSchema = z.object({
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  slotId: z.number().int().positive().optional(),
  reason: z.string().trim().max(500).optional().default(''),
});

function parseLocationId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

userExtrasRouter.get('/notifications', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientProfileId, req.profile!.id))
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    res.json({
      notifications: rows,
      unreadCount: rows.filter((row) => !row.isRead).length,
    });
  } catch (error) {
    console.error('GET /api/notifications failed:', error);
    res.status(500).json({ error: 'Unable to load notifications.' });
  }
});

userExtrasRouter.post('/notifications/read-all', async (req: AuthRequest, res) => {
  try {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.recipientProfileId, req.profile!.id));
    res.json({ ok: true });
  } catch (error) {
    console.error('POST /api/notifications/read-all failed:', error);
    res.status(500).json({ error: 'Unable to mark notifications as read.' });
  }
});

userExtrasRouter.post('/notifications/:id/read', async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid notification ID.' });
  }
  try {
    const updated = await db
      .update(notifications)
      .set({ isRead: true })
      .where(
        and(eq(notifications.id, id), eq(notifications.recipientProfileId, req.profile!.id))
      )
      .returning();
    if (updated.length === 0) return res.status(404).json({ error: 'Notification not found.' });
    res.json({ notification: updated[0] });
  } catch (error) {
    console.error('POST /api/notifications/:id/read failed:', error);
    res.status(500).json({ error: 'Unable to update notification.' });
  }
});

// ---------------------------------------------------------------------------
// Emergency contact
// ---------------------------------------------------------------------------

userExtrasRouter.get('/me/emergency-contact', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(emergencyContacts)
      .where(eq(emergencyContacts.userProfileId, req.profile!.id))
      .limit(1);
    res.json({ contact: rows[0] ?? null });
  } catch (error) {
    console.error('GET /api/me/emergency-contact failed:', error);
    res.status(500).json({ error: 'Unable to load emergency contact.' });
  }
});

userExtrasRouter.put('/me/emergency-contact', async (req: AuthRequest, res) => {
  const parsed = emergencyContactSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please provide a valid emergency contact.' });
  }
  try {
    const rows = await db
      .insert(emergencyContacts)
      .values({ ...parsed.data, userProfileId: req.profile!.id })
      .onConflictDoUpdate({
        target: emergencyContacts.userProfileId,
        set: { ...parsed.data, updatedAt: new Date() },
      })
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'emergency_contact_updated',
      entityType: 'emergency_contact',
      entityId: rows[0].id,
      metadata: { relationship: parsed.data.relationship },
    });

    res.json({ contact: rows[0] });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to save emergency contact.');
    console.error('PUT /api/me/emergency-contact failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// ---------------------------------------------------------------------------
// Feedback & ratings
// ---------------------------------------------------------------------------

userExtrasRouter.get('/me/feedback', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        feedback: feedback,
        locationName: parkingLocations.name,
        bookingRef: bookings.bookingRef,
      })
      .from(feedback)
      .innerJoin(parkingLocations, eq(feedback.locationId, parkingLocations.id))
      .innerJoin(bookings, eq(feedback.bookingId, bookings.id))
      .where(eq(feedback.userProfileId, req.profile!.id))
      .orderBy(desc(feedback.createdAt));

    res.json({
      feedback: rows.map((row) => ({
        ...row.feedback,
        locationName: row.locationName,
        bookingRef: row.bookingRef,
      })),
    });
  } catch (error) {
    console.error('GET /api/me/feedback failed:', error);
    res.status(500).json({ error: 'Unable to load your feedback.' });
  }
});

userExtrasRouter.get('/feedback/eligible', async (req: AuthRequest, res) => {
  try {
    const reviewed = await db
      .select({ bookingId: feedback.bookingId })
      .from(feedback)
      .where(eq(feedback.userProfileId, req.profile!.id));
    const reviewedIds = new Set(reviewed.map((row) => row.bookingId));

    const rows = await db
      .select({
        booking: bookings,
        locationName: parkingLocations.name,
        slotCode: parkingSlots.slotCode,
        plateNumber: vehicles.plateNumber,
      })
      .from(bookings)
      .innerJoin(parkingLocations, eq(bookings.locationId, parkingLocations.id))
      .innerJoin(parkingSlots, eq(bookings.slotId, parkingSlots.id))
      .innerJoin(vehicles, eq(bookings.vehicleId, vehicles.id))
      .where(and(eq(bookings.userProfileId, req.profile!.id), eq(bookings.status, 'completed')))
      .orderBy(desc(bookings.endTime))
      .limit(50);

    res.json({
      eligible: rows
        .filter((row) => !reviewedIds.has(row.booking.id))
        .map((row) => ({
          bookingId: row.booking.id,
          bookingRef: row.booking.bookingRef,
          locationName: row.locationName,
          slotCode: row.slotCode,
          plateNumber: row.plateNumber,
          endTime: row.booking.endTime,
        })),
    });
  } catch (error) {
    console.error('GET /api/feedback/eligible failed:', error);
    res.status(500).json({ error: 'Unable to load completed sessions.' });
  }
});

userExtrasRouter.post('/feedback', async (req: AuthRequest, res) => {
  const parsed = feedbackSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide a booking and a rating between 1 and 5.' });
  }

  try {
    const bookingRows = await db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.id, parsed.data.bookingId),
          eq(bookings.userProfileId, req.profile!.id)
        )
      )
      .limit(1);

    if (bookingRows.length === 0) return res.status(404).json({ error: 'Booking not found.' });
    const booking = bookingRows[0];
    if (booking.status !== 'completed') {
      return res
        .status(409)
        .json({ error: 'Feedback can be submitted after the parking session is completed.' });
    }

    const sessionRows = await db
      .select({ id: parkingSessions.id })
      .from(parkingSessions)
      .where(eq(parkingSessions.bookingId, booking.id))
      .limit(1);

    const inserted = await db
      .insert(feedback)
      .values({
        bookingId: booking.id,
        sessionId: sessionRows[0]?.id ?? null,
        userProfileId: req.profile!.id,
        locationId: booking.locationId,
        rating: parsed.data.rating,
        comment: parsed.data.comment,
      })
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'feedback_submitted',
      entityType: 'feedback',
      entityId: inserted[0].id,
      metadata: { bookingId: booking.id, rating: parsed.data.rating },
    });

    res.status(201).json({ feedback: inserted[0] });
  } catch (error: unknown) {
    const pgCode = (error as { code?: string; cause?: { code?: string } })?.code ||
      (error as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return res.status(409).json({ error: 'Feedback has already been submitted for this booking.' });
    }
    console.error('POST /api/feedback failed:', error);
    res.status(500).json({ error: 'Unable to submit feedback.' });
  }
});

// ---------------------------------------------------------------------------
// Support ticket conversation (customer side)
// ---------------------------------------------------------------------------

userExtrasRouter.get('/support-reports/:id/messages', async (req: AuthRequest, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ error: 'Invalid support ticket ID.' });
  }
  try {
    const owned = await db
      .select({ id: supportReports.id })
      .from(supportReports)
      .where(
        and(eq(supportReports.id, reportId), eq(supportReports.userProfileId, req.profile!.id))
      )
      .limit(1);
    if (owned.length === 0) return res.status(404).json({ error: 'Support ticket not found.' });

    const rows = await db
      .select({
        message: supportMessages,
        authorName: profiles.fullName,
      })
      .from(supportMessages)
      .innerJoin(profiles, eq(supportMessages.authorProfileId, profiles.id))
      .where(and(eq(supportMessages.reportId, reportId), eq(supportMessages.isInternal, false)))
      .orderBy(supportMessages.createdAt);

    res.json({
      messages: rows.map((row) => ({ ...row.message, authorName: row.authorName })),
    });
  } catch (error) {
    console.error('GET /api/support-reports/:id/messages failed:', error);
    res.status(500).json({ error: 'Unable to load support conversation.' });
  }
});

userExtrasRouter.post('/support-reports/:id/messages', async (req: AuthRequest, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ error: 'Invalid support ticket ID.' });
  }
  const parsed = supportMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Write a message between 2 and 2000 characters.' });
  }
  try {
    const owned = await db
      .select()
      .from(supportReports)
      .where(
        and(eq(supportReports.id, reportId), eq(supportReports.userProfileId, req.profile!.id))
      )
      .limit(1);
    if (owned.length === 0) return res.status(404).json({ error: 'Support ticket not found.' });
    if (owned[0].status === 'closed') {
      return res.status(409).json({ error: 'This support ticket is closed. Open a new ticket instead.' });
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

    await db
      .update(supportReports)
      .set({
        status: owned[0].status === 'resolved' ? 'open' : owned[0].status,
        updatedAt: new Date(),
      })
      .where(eq(supportReports.id, reportId));

    res.status(201).json({ message: inserted[0] });
  } catch (error) {
    console.error('POST /api/support-reports/:id/messages failed:', error);
    res.status(500).json({ error: 'Unable to add message to support ticket.' });
  }
});

// ---------------------------------------------------------------------------
// Parking extensions (validated approval, never a blind time increase)
// ---------------------------------------------------------------------------

userExtrasRouter.get('/me/extensions', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        extension: parkingExtensions,
        locationName: parkingLocations.name,
      })
      .from(parkingExtensions)
      .innerJoin(parkingLocations, eq(parkingExtensions.locationId, parkingLocations.id))
      .where(eq(parkingExtensions.userProfileId, req.profile!.id))
      .orderBy(desc(parkingExtensions.createdAt))
      .limit(50);
    res.json({
      extensions: rows.map((row) => ({ ...row.extension, locationName: row.locationName })),
    });
  } catch (error) {
    console.error('GET /api/me/extensions failed:', error);
    res.status(500).json({ error: 'Unable to load extension history.' });
  }
});

userExtrasRouter.post('/sessions/:id/extensions', async (req: AuthRequest, res) => {
  const sessionId = Number(req.params.id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) {
    return res.status(400).json({ error: 'Invalid session ID.' });
  }
  const parsed = extensionRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Extension must be between 30 and 480 minutes.' });
  }

  const additionalMinutes = parsed.data.additionalMinutes;
  const userProfile = req.profile!;

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM parking_sessions WHERE id = ${sessionId} AND user_profile_id = ${userProfile.id} FOR UPDATE`
      );
      const sessionRows = await tx
        .select()
        .from(parkingSessions)
        .where(
          and(eq(parkingSessions.id, sessionId), eq(parkingSessions.userProfileId, userProfile.id))
        )
        .limit(1);

      if (sessionRows.length === 0) {
        return { status: 404 as const, error: 'Active parking session not found.' };
      }
      const session = sessionRows[0];
      if (session.status !== 'active') {
        return { status: 409 as const, error: 'Completed sessions cannot be extended.' };
      }

      const previousExit = session.expectedExitTime;
      const proposedExit = new Date(previousExit.getTime() + additionalMinutes * 60000);

      const reject = async (reason: string) => {
        const inserted = await tx
          .insert(parkingExtensions)
          .values({
            sessionId: session.id,
            bookingId: session.bookingId,
            userProfileId: userProfile.id,
            locationId: session.locationId,
            additionalMinutes,
            status: 'rejected',
            previousExpectedExitTime: previousExit,
            newExpectedExitTime: previousExit,
            additionalChargeCents: 0,
            decisionReason: reason,
          })
          .returning();
        return inserted[0];
      };

      if (proposedExit.getTime() - session.entryTime.getTime() > 72 * 60 * 60 * 1000) {
        const extension = await reject('Total active session duration cannot exceed 72 hours.');
        return { status: 200 as const, extension, approved: false };
      }

      // Closure check for the requested extra time
      const closures = await tx
        .select()
        .from(facilityClosures)
        .where(
          and(
            eq(facilityClosures.locationId, session.locationId),
            lt(facilityClosures.startsAt, proposedExit),
            gt(facilityClosures.endsAt, previousExit)
          )
        )
        .limit(1);
      if (closures.length > 0) {
        const extension = await reject(
          `The facility is temporarily closed (${closures[0].reason || 'operator closure'}) during the requested extension.`
        );
        return { status: 200 as const, extension, approved: false };
      }

      // Operating-hours check: the extended stay must end while the facility allows parking
      const hours = await tx
        .select()
        .from(operatingHours)
        .where(
          and(
            eq(operatingHours.locationId, session.locationId),
            eq(operatingHours.dayOfWeek, proposedExit.getUTCDay())
          )
        )
        .limit(1);
      if (hours.length > 0) {
        if (hours[0].isClosed) {
          const extension = await reject('The facility is closed on the day the extension would end.');
          return { status: 200 as const, extension, approved: false };
        }
        const closeMinutes = Number(hours[0].closeTime.split(':')[0]) * 60 +
          Number(hours[0].closeTime.split(':')[1] || 0);
        const exitMinutes =
          proposedExit.getUTCHours() * 60 + proposedExit.getUTCMinutes();
        if (closeMinutes > 0 && closeMinutes < 24 * 60 && exitMinutes > closeMinutes) {
          const extension = await reject(
            `The facility closes at ${hours[0].closeTime}; an extension ending later cannot be approved.`
          );
          return { status: 200 as const, extension, approved: false };
        }
      }

      await tx.execute(sql`SELECT id FROM parking_slots WHERE id = ${session.slotId} FOR UPDATE`);
      await tx.execute(sql`SELECT id FROM bookings WHERE id = ${session.bookingId} FOR UPDATE`);

      const bookingRows = await tx
        .select({ status: bookings.status })
        .from(bookings)
        .where(eq(bookings.id, session.bookingId))
        .limit(1);
      if (bookingRows.length === 0 || bookingRows[0].status !== 'active') {
        return { status: 409 as const, error: 'Parent booking is no longer active.' };
      }

      const futureConflict = await tx
        .select({ id: bookings.id, bookingRef: bookings.bookingRef })
        .from(bookings)
        .where(
          and(
            eq(bookings.slotId, session.slotId),
            ne(bookings.id, session.bookingId),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, proposedExit),
            gt(bookings.endTime, previousExit)
          )
        )
        .limit(1);

      if (futureConflict.length > 0) {
        const extension = await reject(
          `Another reservation (${futureConflict[0].bookingRef}) begins on slot ${session.slotId} during the requested extension.`
        );
        return { status: 200 as const, extension, approved: false };
      }

      const locationRows = await tx
        .select()
        .from(parkingLocations)
        .where(eq(parkingLocations.id, session.locationId))
        .limit(1);
      const hourlyRateCents = locationRows[0].hourlyRateCents;
      const additionalChargeCents = Math.round((additionalMinutes / 60) * hourlyRateCents);

      const updatedSession = await tx
        .update(parkingSessions)
        .set({
          expectedExitTime: proposedExit,
          extendedMinutes: session.extendedMinutes + additionalMinutes,
          additionalChargeCents: session.additionalChargeCents + additionalChargeCents,
          finalChargeCents: session.finalChargeCents + additionalChargeCents,
        })
        .where(eq(parkingSessions.id, session.id))
        .returning();

      await tx
        .update(bookings)
        .set({
          endTime: proposedExit,
          totalAmountCents: updatedSession[0].finalChargeCents,
          updatedAt: new Date(),
        })
        .where(eq(bookings.id, session.bookingId));

      const inserted = await tx
        .insert(parkingExtensions)
        .values({
          sessionId: session.id,
          bookingId: session.bookingId,
          userProfileId: userProfile.id,
          locationId: session.locationId,
          additionalMinutes,
          status: 'approved',
          previousExpectedExitTime: previousExit,
          newExpectedExitTime: proposedExit,
          additionalChargeCents,
          decisionReason:
            'Slot availability, operating hours and booking conflicts all validated at approval time.',
        })
        .returning();

      await tx.insert(payments).values({
        bookingId: session.bookingId,
        sessionId: session.id,
        userProfileId: userProfile.id,
        locationId: session.locationId,
        amountCents: additionalChargeCents,
        currency: locationRows[0].currency,
        provider: 'slotix_hosted_checkout',
        providerReference: generateProviderReference(),
        paymentMethodLabel: 'Parking Extension Charge (Recorded · Awaiting Settlement)',
        status: 'pending',
      });

      return {
        status: 200 as const,
        extension: inserted[0],
        approved: true,
        session: updatedSession[0],
      };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    const extension = result.extension;
    const approved = result.approved;

    await createNotification({
      recipientProfileId: userProfile.id,
      category: 'overstay',
      title: approved ? 'Parking extension approved' : 'Parking extension rejected',
      body: approved
        ? `Your session was extended by ${additionalMinutes} minutes. New expected exit: ${extension.newExpectedExitTime.toISOString()}.`
        : extension.decisionReason,
      entityType: 'parking_extension',
      entityId: extension.id,
    });

    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: approved ? 'parking_extension_approved' : 'parking_extension_rejected',
      entityType: 'parking_extension',
      entityId: extension.id,
      metadata: {
        sessionId,
        additionalMinutes,
        additionalChargeCents: extension.additionalChargeCents,
        reason: extension.decisionReason,
      },
    });

    return res.status(201).json({
      approved,
      extension,
      session: result.approved ? result.session : undefined,
      message: approved
        ? `Extension approved: +${additionalMinutes} minutes.`
        : extension.decisionReason,
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to process the extension request.');
    console.error('POST /api/sessions/:id/extensions failed:', mapped.pgCode || error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// ---------------------------------------------------------------------------
// Extend an upcoming reservation (before check-in)
// ---------------------------------------------------------------------------

userExtrasRouter.post('/bookings/:id/extend', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }
  const parsed = extensionRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Extension must be between 30 and 480 minutes.' });
  }
  const additionalMinutes = parsed.data.additionalMinutes;
  const userProfile = req.profile!;

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM bookings WHERE id = ${bookingId} AND user_profile_id = ${userProfile.id} FOR UPDATE`
      );
      const rows = await tx
        .select()
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.userProfileId, userProfile.id)))
        .limit(1);

      if (rows.length === 0) {
        return { status: 404 as const, error: 'Booking not found.' };
      }
      const booking = rows[0];
      if (booking.status !== 'confirmed' && booking.status !== 'pending_payment') {
        return {
          status: 409 as const,
          error:
            booking.status === 'active'
              ? 'Active parking sessions are extended from the active session card.'
              : 'Only upcoming reservations can be extended.',
        };
      }

      const proposedEnd = new Date(booking.endTime.getTime() + additionalMinutes * 60000);
      if (proposedEnd.getTime() - booking.startTime.getTime() > 72 * 60 * 60 * 1000) {
        return { status: 409 as const, error: 'Total reservation duration cannot exceed 72 hours.' };
      }

      const windowError = await checkOperatingWindow(tx, booking.locationId, booking.startTime, proposedEnd);
      if (windowError) {
        return { status: 409 as const, error: windowError };
      }

      await tx.execute(sql`SELECT id FROM parking_slots WHERE id = ${booking.slotId} FOR UPDATE`);
      const conflict = await tx
        .select({ bookingRef: bookings.bookingRef })
        .from(bookings)
        .where(
          and(
            eq(bookings.slotId, booking.slotId),
            ne(bookings.id, booking.id),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, proposedEnd),
            gt(bookings.endTime, booking.endTime)
          )
        )
        .limit(1);

      if (conflict.length > 0) {
        return {
          status: 409 as const,
          error: `Slot ${booking.slotId} is already reserved (${conflict[0].bookingRef}) during the requested extension.`,
        };
      }

      const locationRows = await tx
        .select()
        .from(parkingLocations)
        .where(eq(parkingLocations.id, booking.locationId))
        .limit(1);
      if (locationRows.length === 0) {
        return { status: 404 as const, error: 'Parking facility not found.' };
      }

      const additionalChargeCents = Math.round(
        (additionalMinutes / 60) * locationRows[0].hourlyRateCents
      );
      const updatedBooking = await tx
        .update(bookings)
        .set({
          endTime: proposedEnd,
          totalAmountCents: booking.totalAmountCents + additionalChargeCents,
          updatedAt: new Date(),
        })
        .where(eq(bookings.id, booking.id))
        .returning();

      let paymentId: number | null = null;
      if (additionalChargeCents > 0) {
        const insertedPayment = await tx
          .insert(payments)
          .values({
            bookingId: booking.id,
            userProfileId: userProfile.id,
            locationId: booking.locationId,
            amountCents: additionalChargeCents,
            currency: locationRows[0].currency,
            provider: 'slotix_hosted_checkout',
            providerReference: generateProviderReference(),
            paymentMethodLabel: 'Reservation Extension Top-up (Awaiting Settlement)',
            status: 'pending',
          })
          .returning();
        paymentId = insertedPayment[0].id;
      }

      return {
        status: 200 as const,
        booking: updatedBooking[0],
        additionalChargeCents,
        paymentId,
        previousEnd: booking.endTime,
      };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    await createNotification({
      recipientProfileId: userProfile.id,
      category: 'booking',
      title: 'Reservation extended',
      body: `${result.booking.bookingRef} now runs until ${result.booking.endTime.toISOString()}. Additional charge recorded: ${result.additionalChargeCents} ${result.booking.currency} paise.`,
      entityType: 'booking',
      entityId: result.booking.id,
    });

    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'booking_extended',
      entityType: 'booking',
      entityId: result.booking.id,
      metadata: {
        additionalMinutes,
        previousEnd: result.previousEnd.toISOString(),
        newEnd: result.booking.endTime.toISOString(),
        additionalChargeCents: result.additionalChargeCents,
      },
    });

    return res.status(200).json({
      booking: result.booking,
      addedMinutes: additionalMinutes,
      additionalChargeCents: result.additionalChargeCents,
      paymentId: result.paymentId,
      message:
        result.additionalChargeCents > 0
          ? `Extended by ${additionalMinutes} minutes. An additional charge of ${result.additionalChargeCents} paise is recorded in Payments.`
          : `Extended by ${additionalMinutes} minutes.`,
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to extend this reservation.');
    console.error('POST /api/bookings/:id/extend failed:', mapped.pgCode || error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// ---------------------------------------------------------------------------
// Booking disputes
// ---------------------------------------------------------------------------

userExtrasRouter.get('/me/disputes', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        dispute: bookingDisputes,
        bookingRef: bookings.bookingRef,
        locationName: parkingLocations.name,
      })
      .from(bookingDisputes)
      .innerJoin(bookings, eq(bookingDisputes.bookingId, bookings.id))
      .innerJoin(parkingLocations, eq(bookingDisputes.locationId, parkingLocations.id))
      .where(eq(bookingDisputes.raisedByProfileId, req.profile!.id))
      .orderBy(desc(bookingDisputes.createdAt));
    res.json({
      disputes: rows.map((row) => ({
        ...row.dispute,
        bookingRef: row.bookingRef,
        locationName: row.locationName,
      })),
    });
  } catch (error) {
    console.error('GET /api/me/disputes failed:', error);
    res.status(500).json({ error: 'Unable to load disputes.' });
  }
});

userExtrasRouter.post('/bookings/:id/disputes', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }
  const parsed = disputeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Choose a dispute category and describe the issue (at least 10 characters).',
    });
  }

  try {
    const bookingRows = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.id, bookingId), eq(bookings.userProfileId, req.profile!.id)))
      .limit(1);
    if (bookingRows.length === 0) return res.status(404).json({ error: 'Booking not found.' });
    const booking = bookingRows[0];

    const existing = await db
      .select({ id: bookingDisputes.id })
      .from(bookingDisputes)
      .where(
        and(
          eq(bookingDisputes.bookingId, bookingId),
          inArray(bookingDisputes.status, ['open', 'investigating'])
        )
      )
      .limit(1);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'An open dispute already exists for this booking.' });
    }

    const disputeRef = `DSP-${Date.now().toString(36).toUpperCase()}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}`;

    const inserted = await db
      .insert(bookingDisputes)
      .values({
        disputeRef,
        bookingId,
        raisedByProfileId: req.profile!.id,
        locationId: booking.locationId,
        category: parsed.data.category,
        description: parsed.data.description,
      })
      .returning();

    const managers = await db
      .select({ profileId: managerLocationAssignments.managerProfileId })
      .from(managerLocationAssignments)
      .where(
        and(
          eq(managerLocationAssignments.locationId, booking.locationId),
          eq(managerLocationAssignments.active, true)
        )
      );
    for (const manager of managers) {
      await createNotification({
        recipientProfileId: manager.profileId,
        category: 'support',
        title: `New booking dispute ${disputeRef}`,
        body: parsed.data.description.slice(0, 300),
        entityType: 'booking_dispute',
        entityId: inserted[0].id,
      });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'booking_dispute_raised',
      entityType: 'booking_dispute',
      entityId: inserted[0].id,
      metadata: { bookingId, category: parsed.data.category, disputeRef },
    });

    res.status(201).json({ dispute: inserted[0] });
  } catch (error) {
    console.error('POST /api/bookings/:id/disputes failed:', error);
    res.status(500).json({ error: 'Unable to raise dispute.' });
  }
});

// ---------------------------------------------------------------------------
// Booking modification requests (manager-reviewed)
// ---------------------------------------------------------------------------

userExtrasRouter.get('/me/modification-requests', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        request: bookingModificationRequests,
        bookingRef: bookings.bookingRef,
        locationName: parkingLocations.name,
      })
      .from(bookingModificationRequests)
      .innerJoin(bookings, eq(bookingModificationRequests.bookingId, bookings.id))
      .innerJoin(parkingLocations, eq(bookingModificationRequests.locationId, parkingLocations.id))
      .where(eq(bookingModificationRequests.userProfileId, req.profile!.id))
      .orderBy(desc(bookingModificationRequests.createdAt));
    res.json({
      requests: rows.map((row) => ({
        ...row.request,
        bookingRef: row.bookingRef,
        locationName: row.locationName,
      })),
    });
  } catch (error) {
    console.error('GET /api/me/modification-requests failed:', error);
    res.status(500).json({ error: 'Unable to load modification requests.' });
  }
});

userExtrasRouter.post('/bookings/:id/modification-requests', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }
  const parsed = modificationRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide valid requested start and end times.' });
  }

  const requestedStart = new Date(parsed.data.startTime);
  const requestedEnd = new Date(parsed.data.endTime);
  if (requestedEnd <= requestedStart) {
    return res.status(400).json({ error: 'Requested end time must be after start time.' });
  }
  if (requestedStart.getTime() < Date.now() - 5 * 60 * 1000) {
    return res.status(400).json({ error: 'Requested start time cannot be in the past.' });
  }
  const durationHours = (requestedEnd.getTime() - requestedStart.getTime()) / (60 * 60 * 1000);
  if (durationHours < 0.5 || durationHours > 72) {
    return res.status(400).json({ error: 'Requested duration must be between 30 minutes and 72 hours.' });
  }
  if (requestedStart.getTime() > Date.now() + 90 * 24 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Booking changes cannot be requested more than 90 days ahead.' });
  }

  try {
    const bookingRows = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.id, bookingId), eq(bookings.userProfileId, req.profile!.id)))
      .limit(1);
    if (bookingRows.length === 0) return res.status(404).json({ error: 'Booking not found.' });
    const booking = bookingRows[0];
    if (!['pending_payment', 'confirmed'].includes(booking.status)) {
      return res
        .status(409)
        .json({ error: 'Only upcoming or confirmed bookings are eligible for modification requests.' });
    }

    if (parsed.data.slotId) {
      const slotRows = await db
        .select({ id: parkingSlots.id, locationId: parkingSlots.locationId })
        .from(parkingSlots)
        .where(eq(parkingSlots.id, parsed.data.slotId))
        .limit(1);
      if (slotRows.length === 0 || slotRows[0].locationId !== booking.locationId) {
        return res.status(400).json({ error: 'Requested slot does not belong to this facility.' });
      }
    }

    const pending = await db
      .select({ id: bookingModificationRequests.id })
      .from(bookingModificationRequests)
      .where(
        and(
          eq(bookingModificationRequests.bookingId, bookingId),
          eq(bookingModificationRequests.status, 'pending')
        )
      )
      .limit(1);
    if (pending.length > 0) {
      return res.status(409).json({ error: 'This booking already has a pending modification request.' });
    }

    const inserted = await db
      .insert(bookingModificationRequests)
      .values({
        bookingId,
        userProfileId: req.profile!.id,
        locationId: booking.locationId,
        requestedStartTime: requestedStart,
        requestedEndTime: requestedEnd,
        requestedSlotId: parsed.data.slotId ?? null,
        reason: parsed.data.reason,
      })
      .returning();

    const managers = await db
      .select({ profileId: managerLocationAssignments.managerProfileId })
      .from(managerLocationAssignments)
      .where(
        and(
          eq(managerLocationAssignments.locationId, booking.locationId),
          eq(managerLocationAssignments.active, true)
        )
      );
    for (const manager of managers) {
      await createNotification({
        recipientProfileId: manager.profileId,
        category: 'booking',
        title: `Booking modification requested · ${booking.bookingRef}`,
        body: parsed.data.reason || 'Customer requested a date/time change.',
        entityType: 'booking_modification',
        entityId: inserted[0].id,
      });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'booking_modification_requested',
      entityType: 'booking_modification_request',
      entityId: inserted[0].id,
      metadata: { bookingId, requestedStart: requestedStart.toISOString() },
    });

    res.status(201).json({ request: inserted[0] });
  } catch (error) {
    console.error('POST /api/bookings/:id/modification-requests failed:', error);
    res.status(500).json({ error: 'Unable to submit modification request.' });
  }
});

// ---------------------------------------------------------------------------
// Active session detail (slot + vehicle + permitted duration)
// ---------------------------------------------------------------------------

userExtrasRouter.get('/sessions/active', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        session: parkingSessions,
        bookingRef: bookings.bookingRef,
        locationName: parkingLocations.name,
        slotCode: parkingSlots.slotCode,
        zoneName: parkingZones.name,
        floor: parkingZones.floor,
        plateNumber: vehicles.plateNumber,
        vehicleLabel: vehicles.make,
        vehicleModel: vehicles.model,
      })
      .from(parkingSessions)
      .innerJoin(bookings, eq(parkingSessions.bookingId, bookings.id))
      .innerJoin(parkingLocations, eq(parkingSessions.locationId, parkingLocations.id))
      .innerJoin(parkingSlots, eq(parkingSessions.slotId, parkingSlots.id))
      .innerJoin(parkingZones, eq(parkingSlots.zoneId, parkingZones.id))
      .innerJoin(vehicles, eq(parkingSessions.vehicleId, vehicles.id))
      .where(
        and(
          eq(parkingSessions.userProfileId, req.profile!.id),
          eq(parkingSessions.status, 'active')
        )
      )
      .orderBy(desc(parkingSessions.entryTime));

    const now = new Date();
    res.json({
      sessions: rows.map((row) => ({
        ...row.session,
        bookingRef: row.bookingRef,
        locationName: row.locationName,
        slotCode: row.slotCode,
        zoneName: row.zoneName,
        floor: row.floor,
        plateNumber: row.plateNumber,
        vehicleLabel: `${row.vehicleLabel} ${row.vehicleModel}`,
        overstayMinutes: overstayMinutes(row.session.expectedExitTime, now),
      })),
      serverTime: now.toISOString(),
    });
  } catch (error) {
    console.error('GET /api/sessions/active failed:', error);
    res.status(500).json({ error: 'Unable to load active parking sessions.' });
  }
});

// Unused export guard so tree-shaking keeps the location parser reusable for tests.
export const __parseLocationIdForTests = parseLocationId;
