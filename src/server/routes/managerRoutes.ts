import crypto from 'crypto';
import { Router, type NextFunction, type Response } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  bookings,
  cameras,
  cctvEvents,
  operationalReports,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  parkingZones,
  payments,
  profiles,
  systemSettings,
  vehicles,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { generateProviderReference } from '../paymentCrypto.ts';
import { calculateOverstayChargeCents } from '../parkingSettlement.ts';

export const managerRouter = Router();
// Admins may open the manager workspace without giving up their admin session.
managerRouter.use(requireAuth, requireRole('parking_manager', 'admin'));
// A full admin session sees every facility, while an admin previewing the
// manager role (x-slotix-role-view) keeps that manager's own assignments.
managerRouter.use(async (req: AuthRequest, _res: Response, next: NextFunction) => {
  if (req.profile?.role === 'admin' && req.effectiveRole === 'admin') {
    try {
      const rows = await db.select({ id: parkingLocations.id }).from(parkingLocations);
      req.assignedLocationIds = rows.map((row) => row.id);
    } catch (error) {
      return next(error);
    }
  }
  return next();
});

const updateSlotSchema = z.object({
  operationalStatus: z.enum(['available', 'occupied', 'reserved', 'maintenance']),
  overrideReason: z.string().trim().max(240).optional().default(''),
});

const reviewCctvEventSchema = z.object({
  reviewStatus: z.enum(['confirmed', 'dismissed', 'escalated']),
  reviewNotes: z.string().trim().max(500).optional().default(''),
});

const testCctvEventSchema = z.object({
  cameraId: z.number().int().positive(),
  eventType: z.enum([
    'vehicle_entry',
    'vehicle_exit',
    'plate_read',
    'occupancy_change',
    'mismatch_alert',
  ]),
  confidence: z.number().min(0.1).max(0.99),
  plateText: z.string().trim().max(24).optional().default(''),
  customEventId: z.string().trim().max(120).optional(),
});

const createOperationalReportSchema = z.object({
  locationId: z.number().int().positive(),
  reportType: z.enum(['shift_handover', 'daily_summary', 'occupancy_audit']),
  title: z.string().trim().min(4).max(160),
  summary: z.string().trim().min(10).max(2000),
});

function getAssignedIds(req: AuthRequest): number[] {
  return req.assignedLocationIds || [];
}

function assertAssigned(req: AuthRequest, locationId: number): boolean {
  return getAssignedIds(req).includes(locationId);
}

// 1. Location Dashboard — strictly scoped to manager's assigned locations
managerRouter.get('/dashboard', async (req: AuthRequest, res) => {
  const assignedIds = getAssignedIds(req);
  if (assignedIds.length === 0) {
    return res.json({
      locations: [],
      summary: {
        totalLocations: 0,
        totalSlots: 0,
        availableSlots: 0,
        occupiedSlots: 0,
        reservedSlots: 0,
        maintenanceSlots: 0,
        activeSessions: 0,
        todayRevenueCents: 0,
        totalVerifiedRevenueCents: 0,
        pendingCctvReviews: 0,
      },
    });
  }

  try {
    const [locs, slots, activeSessionsRows, verifiedPayments, pendingEvents] =
      await Promise.all([
        db.select().from(parkingLocations).where(inArray(parkingLocations.id, assignedIds)),
        db.select().from(parkingSlots).where(inArray(parkingSlots.locationId, assignedIds)),
        db
          .select()
          .from(parkingSessions)
          .where(
            and(
              inArray(parkingSessions.locationId, assignedIds),
              eq(parkingSessions.status, 'active')
            )
          ),
        db
          .select()
          .from(payments)
          .where(
            and(
              inArray(payments.locationId, assignedIds),
              eq(payments.status, 'verified')
            )
          ),
        db
          .select({ id: cctvEvents.id, locationId: cctvEvents.locationId })
          .from(cctvEvents)
          .where(
            and(
              inArray(cctvEvents.locationId, assignedIds),
              eq(cctvEvents.reviewStatus, 'pending')
            )
          ),
      ]);

    const now = new Date();
    const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    let todayRevenueCents = 0;
    let totalVerifiedRevenueCents = 0;
    for (const p of verifiedPayments) {
      totalVerifiedRevenueCents += p.amountCents;
      if (p.createdAt >= startOfDay) {
        todayRevenueCents += p.amountCents;
      }
    }

    const enrichedLocations = locs.map((loc) => {
      const locSlots = slots.filter((s) => s.locationId === loc.id);
      const locRevenue = verifiedPayments
        .filter((p) => p.locationId === loc.id)
        .reduce((acc, item) => acc + item.amountCents, 0);
      return {
        ...loc,
        totalSlots: locSlots.length,
        availableSlots: locSlots.filter((s) => s.operationalStatus === 'available').length,
        occupiedSlots: locSlots.filter((s) => s.operationalStatus === 'occupied').length,
        reservedSlots: locSlots.filter((s) => s.operationalStatus === 'reserved').length,
        maintenanceSlots: locSlots.filter((s) => s.operationalStatus === 'maintenance').length,
        activeSessions: activeSessionsRows.filter((s) => s.locationId === loc.id).length,
        verifiedRevenueCents: locRevenue,
        pendingCctvReviews: pendingEvents.filter((e) => e.locationId === loc.id).length,
      };
    });

    res.json({
      locations: enrichedLocations,
      summary: {
        totalLocations: locs.length,
        totalSlots: slots.length,
        availableSlots: slots.filter((s) => s.operationalStatus === 'available').length,
        occupiedSlots: slots.filter((s) => s.operationalStatus === 'occupied').length,
        reservedSlots: slots.filter((s) => s.operationalStatus === 'reserved').length,
        maintenanceSlots: slots.filter((s) => s.operationalStatus === 'maintenance').length,
        activeSessions: activeSessionsRows.length,
        todayRevenueCents,
        totalVerifiedRevenueCents,
        pendingCctvReviews: pendingEvents.length,
      },
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to load manager dashboard.');
    console.error('GET /api/manager/dashboard failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// 2. Slot & Parking Management (assigned locations only)
managerRouter.get('/locations/:id/slots', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }
  if (!assertAssigned(req, locationId)) {
    return res.status(403).json({
      error: 'Access denied: you are not assigned to this parking location.',
    });
  }

  try {
    const zones = await db
      .select()
      .from(parkingZones)
      .where(eq(parkingZones.locationId, locationId));

    const slots = await db
      .select()
      .from(parkingSlots)
      .where(eq(parkingSlots.locationId, locationId));

    res.json({ zones, slots });
  } catch (error) {
    console.error('GET /api/manager/locations/:id/slots failed:', error);
    res.status(500).json({ error: 'Unable to load facility slots.' });
  }
});

managerRouter.patch('/slots/:slotId', async (req: AuthRequest, res) => {
  const slotId = Number(req.params.slotId);
  if (!Number.isInteger(slotId) || slotId <= 0) {
    return res.status(400).json({ error: 'Invalid slot ID.' });
  }

  const parsed = updateSlotSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid slot update payload.' });
  }

  try {
    const slotRows = await db
      .select()
      .from(parkingSlots)
      .where(eq(parkingSlots.id, slotId))
      .limit(1);

    if (slotRows.length === 0) {
      return res.status(404).json({ error: 'Slot not found.' });
    }

    const slot = slotRows[0];
    if (!assertAssigned(req, slot.locationId)) {
      return res.status(403).json({
        error: 'Access denied: you cannot modify slots at an unassigned parking facility.',
      });
    }

    const updated = await db
      .update(parkingSlots)
      .set({
        operationalStatus: parsed.data.operationalStatus,
        overrideReason: parsed.data.overrideReason,
      })
      .where(eq(parkingSlots.id, slotId))
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'manager_slot_status_override',
      entityType: 'parking_slot',
      entityId: slotId,
      metadata: {
        locationId: slot.locationId,
        slotCode: slot.slotCode,
        previousStatus: slot.operationalStatus,
        newStatus: parsed.data.operationalStatus,
        overrideReason: parsed.data.overrideReason,
      },
    });

    res.json({ slot: updated[0] });
  } catch (error) {
    console.error('PATCH /api/manager/slots/:slotId failed:', error);
    res.status(500).json({ error: 'Unable to update slot operational status.' });
  }
});

// 2b. Manual gate override. No barrier hardware is wired in this build, so the
// operator action is recorded as an audited event with the facility scope.
const gateOverrideSchema = z.object({
  locationId: z.number().int().positive(),
  reason: z.string().trim().max(240).optional().default(''),
});

managerRouter.post('/gates/:action', async (req: AuthRequest, res) => {
  const action = String(req.params.action || '').toLowerCase();
  if (action !== 'entry' && action !== 'exit') {
    return res.status(400).json({ error: "Gate action must be 'entry' or 'exit'." });
  }

  const parsed = gateOverrideSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid gate override payload.' });
  }

  const { locationId, reason } = parsed.data;
  if (!assertAssigned(req, locationId)) {
    return res.status(403).json({
      error: 'Access denied: you cannot open gates at an unassigned parking facility.',
    });
  }

  try {
    const locationRows = await db
      .select({ id: parkingLocations.id, code: parkingLocations.code, name: parkingLocations.name })
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);

    if (locationRows.length === 0) {
      return res.status(404).json({ error: 'Parking facility not found.' });
    }

    const location = locationRows[0];
    const requestedAt = new Date();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'manager_gate_override',
      entityType: 'parking_location',
      entityId: locationId,
      metadata: {
        gate: action,
        locationCode: location.code,
        locationName: location.name,
        reason: reason || 'Manual override',
        requestedAt: requestedAt.toISOString(),
      },
    });

    return res.json({
      ok: true,
      gate: action,
      locationId,
      locationName: location.name,
      requestedAt: requestedAt.toISOString(),
      message: `${action === 'entry' ? 'Entry' : 'Exit'} gate override logged.`,
    });
  } catch (error) {
    console.error('POST /api/manager/gates/:action failed:', error);
    return res.status(500).json({ error: 'Unable to record the gate override.' });
  }
});

// 3. Booking & Vehicle Management (strictly assigned locations; NO dispute handling)
managerRouter.get('/bookings', async (req: AuthRequest, res) => {
  const assignedIds = getAssignedIds(req);
  if (assignedIds.length === 0) {
    return res.json({ bookings: [], serverTime: new Date().toISOString() });
  }

  let locationFilter: number | null = null;
  if (req.query.locationId !== undefined && req.query.locationId !== '') {
    locationFilter = Number(req.query.locationId);
    if (!Number.isInteger(locationFilter) || locationFilter <= 0) {
      return res.status(400).json({ error: 'Invalid locationId query filter.' });
    }
    if (!assertAssigned(req, locationFilter)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking location.' });
    }
  }

  const targetIds = locationFilter ? [locationFilter] : assignedIds;

  try {
    const rows = await db
      .select({
        booking: bookings,
        locationName: parkingLocations.name,
        slotCode: parkingSlots.slotCode,
        plateNumber: vehicles.plateNumber,
        vehicleMake: vehicles.make,
        vehicleModel: vehicles.model,
        vehicleType: vehicles.vehicleType,
        customerName: profiles.fullName,
        customerEmail: profiles.email,
      })
      .from(bookings)
      .innerJoin(parkingLocations, eq(bookings.locationId, parkingLocations.id))
      .innerJoin(parkingSlots, eq(bookings.slotId, parkingSlots.id))
      .innerJoin(vehicles, eq(bookings.vehicleId, vehicles.id))
      .innerJoin(profiles, eq(bookings.userProfileId, profiles.id))
      .where(inArray(bookings.locationId, targetIds))
      .orderBy(desc(bookings.createdAt))
      .limit(100);

    const sessionsRows = await db
      .select()
      .from(parkingSessions)
      .where(inArray(parkingSessions.locationId, targetIds));

    const sessionByBooking: Record<number, (typeof sessionsRows)[number]> = {};
    for (const s of sessionsRows) {
      sessionByBooking[s.bookingId] = s;
    }

    res.json({
      bookings: rows.map((r) => ({
        ...r.booking,
        locationName: r.locationName,
        slotCode: r.slotCode,
        plateNumber: r.plateNumber,
        vehicleLabel: `${r.vehicleMake} ${r.vehicleModel}`,
        vehicleType: r.vehicleType,
        customerName: r.customerName,
        customerEmail: r.customerEmail,
        session: sessionByBooking[r.booking.id] || null,
      })),
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    console.error('GET /api/manager/bookings failed:', error);
    res.status(500).json({ error: 'Unable to load facility bookings.' });
  }
});

// Manager-verified gate entry
managerRouter.post('/bookings/:id/verify-entry', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM bookings WHERE id = ${bookingId} FOR UPDATE`);
      const found = await tx
        .select()
        .from(bookings)
        .where(eq(bookings.id, bookingId))
        .limit(1);

      if (found.length === 0) {
        return { status: 404 as const, error: 'Booking not found.' };
      }

      const booking = found[0];
      if (!assertAssigned(req, booking.locationId)) {
        return { status: 403 as const, error: 'Access denied for unassigned location.' };
      }
      if (booking.status === 'cancelled') {
        return { status: 409 as const, error: 'Cancelled bookings cannot enter the facility.' };
      }
      if (booking.paymentStatus !== 'paid') {
        return {
          status: 409 as const,
          error: 'Unpaid bookings cannot bypass verified payment rules.',
        };
      }
      if (booking.status !== 'confirmed') {
        return {
          status: 409 as const,
          error: `Entry verification requires a confirmed booking (current: ${booking.status}).`,
        };
      }

      const existingSession = await tx
        .select({ id: parkingSessions.id })
        .from(parkingSessions)
        .where(eq(parkingSessions.bookingId, booking.id))
        .limit(1);

      if (existingSession.length > 0) {
        return { status: 409 as const, error: 'Entry has already been recorded for this booking.' };
      }

      const lockedSlotRes = await tx.execute(
        sql`SELECT id, operational_status FROM parking_slots WHERE id = ${booking.slotId} FOR UPDATE`
      );
      const lockedSlot = lockedSlotRes.rows[0] as
        | { id: number; operational_status: string }
        | undefined;
      if (lockedSlot?.operational_status === 'maintenance') {
        return {
          status: 409 as const,
          error: 'Assigned parking slot is currently under maintenance.',
        };
      }

      const now = new Date();
      const expectedExit =
        booking.endTime > now ? booking.endTime : new Date(now.getTime() + 60 * 60 * 1000);

      const sessionRows = await tx
        .insert(parkingSessions)
        .values({
          bookingId: booking.id,
          userProfileId: booking.userProfileId,
          vehicleId: booking.vehicleId,
          locationId: booking.locationId,
          slotId: booking.slotId,
          entryTime: now,
          expectedExitTime: expectedExit,
          finalChargeCents: booking.totalAmountCents,
          status: 'active',
          entryMethod: 'manager_verify',
        })
        .returning();

      const updatedBooking = await tx
        .update(bookings)
        .set({ status: 'active', updatedAt: now })
        .where(eq(bookings.id, booking.id))
        .returning();

      await tx
        .update(parkingSlots)
        .set({ operationalStatus: 'occupied', updatedAt: now })
        .where(eq(parkingSlots.id, booking.slotId));

      return { status: 201 as const, session: sessionRows[0], booking: updatedBooking[0] };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'manager_verified_entry',
      entityType: 'parking_session',
      entityId: result.session.id,
      metadata: { bookingId, locationId: result.booking.locationId },
    });

    res.status(201).json({ session: result.session, booking: result.booking });
  } catch (error) {
    console.error('POST /api/manager/bookings/:id/verify-entry failed:', error);
    res.status(500).json({ error: 'Unable to verify vehicle entry.' });
  }
});

// Manager-verified gate exit
managerRouter.post('/sessions/:id/verify-exit', async (req: AuthRequest, res) => {
  const sessionId = Number(req.params.id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) {
    return res.status(400).json({ error: 'Invalid session ID.' });
  }

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM parking_sessions WHERE id = ${sessionId} FOR UPDATE`);
      const found = await tx
        .select()
        .from(parkingSessions)
        .where(eq(parkingSessions.id, sessionId))
        .limit(1);

      if (found.length === 0) {
        return { status: 404 as const, error: 'Parking session not found.' };
      }

      const sess = found[0];
      if (!assertAssigned(req, sess.locationId)) {
        return { status: 403 as const, error: 'Access denied for unassigned location.' };
      }
      if (sess.status !== 'active' || sess.exitTime !== null) {
        return { status: 409 as const, error: 'Parking session is already completed.' };
      }

      const now = new Date();
      await tx.execute(sql`SELECT id FROM bookings WHERE id = ${sess.bookingId} FOR UPDATE`);
      await tx.execute(sql`SELECT id FROM parking_slots WHERE id = ${sess.slotId} FOR UPDATE`);

      const locRows = await tx
        .select()
        .from(parkingLocations)
        .where(eq(parkingLocations.id, sess.locationId))
        .limit(1);

      const actualDurationMinutes = Math.max(
        1,
        Math.ceil((now.getTime() - sess.entryTime.getTime()) / 60000)
      );
      // Shared settlement rule (also used by automatic ANPR exits).
      const { overstayMinutes, overstayChargeCents } = calculateOverstayChargeCents(
        now,
        sess.expectedExitTime,
        locRows[0].hourlyRateCents
      );
      const finalChargeCents = sess.finalChargeCents + overstayChargeCents;

      const updatedSess = await tx
        .update(parkingSessions)
        .set({
          exitTime: now,
          additionalChargeCents: sess.additionalChargeCents + overstayChargeCents,
          finalChargeCents,
          status: 'completed',
        })
        .where(eq(parkingSessions.id, sess.id))
        .returning();

      await tx
        .update(bookings)
        .set({
          status: 'completed',
          totalAmountCents: finalChargeCents,
          updatedAt: now,
        })
        .where(eq(bookings.id, sess.bookingId));

      await tx
        .update(parkingSlots)
        .set({ operationalStatus: 'available', updatedAt: now })
        .where(eq(parkingSlots.id, sess.slotId));

      if (overstayChargeCents > 0) {
        await tx.insert(payments).values({
          bookingId: sess.bookingId,
          sessionId: sess.id,
          userProfileId: sess.userProfileId,
          locationId: sess.locationId,
          amountCents: overstayChargeCents,
          currency: locRows[0].currency,
          provider: 'razorpay_test',
          providerReference: generateProviderReference(),
          paymentMethodLabel: 'Gate Exit Overstay Due (Pending Gateway Settlement)',
          status: 'pending',
        });
      }

      return {
        status: 200 as const,
        session: updatedSess[0],
        actualDurationMinutes,
        overstayChargeCents,
      };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'manager_verified_exit',
      entityType: 'parking_session',
      entityId: sessionId,
      metadata: {
        locationId: result.session.locationId,
        actualDurationMinutes: result.actualDurationMinutes,
        overstayChargeCents: result.overstayChargeCents,
        finalChargeCents: result.session.finalChargeCents,
      },
    });

    res.json({
      session: result.session,
      actualDurationMinutes: result.actualDurationMinutes,
      overstayChargeCents: result.overstayChargeCents,
    });
  } catch (error) {
    console.error('POST /api/manager/sessions/:id/verify-exit failed:', error);
    res.status(500).json({ error: 'Unable to complete vehicle exit.' });
  }
});

// 4. CCTV Monitoring (assigned cameras + event verification)
managerRouter.get('/cctv', async (req: AuthRequest, res) => {
  const assignedIds = getAssignedIds(req);

  if (assignedIds.length === 0) {
    return res.json({
      confidenceThreshold: 0.85,
      cameras: [],
      events: [],
    });
  }

  try {
    const camRows = await db
      .select({
        camera: cameras,
        locationName: parkingLocations.name,
      })
      .from(cameras)
      .innerJoin(parkingLocations, eq(cameras.locationId, parkingLocations.id))
      .where(inArray(cameras.locationId, assignedIds));

    const eventRows = await db
      .select({
        event: cctvEvents,
        locationName: parkingLocations.name,
      })
      .from(cctvEvents)
      .innerJoin(parkingLocations, eq(cctvEvents.locationId, parkingLocations.id))
      .where(inArray(cctvEvents.locationId, assignedIds))
      .orderBy(desc(cctvEvents.eventTimestamp))
      .limit(60);

    const thresholdRow = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, 'ai_anpr_confidence_threshold'))
      .limit(1);

    const confidenceThreshold = thresholdRow[0] ? Number(thresholdRow[0].value) : 0.85;
    const mappedEvents = eventRows.map((e) => ({
      ...e.event,
      locationName: e.locationName,
    }));

    res.json({
      confidenceThreshold,
      cameras: camRows.map((c) => ({
        ...c.camera,
        locationName: c.locationName,
      })),
      events: mappedEvents,
    });
  } catch (error) {
    console.error('GET /api/manager/cctv failed:', error);
    res.status(500).json({ error: 'Unable to load CCTV monitoring state.' });
  }
});

// Test event adapter for verifying deduplication and manual review.
managerRouter.post('/cctv/test-event', async (req: AuthRequest, res) => {
  const parsed = testCctvEventSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid test adapter event payload.' });
  }

  try {
    const camRows = await db
      .select()
      .from(cameras)
      .where(eq(cameras.id, parsed.data.cameraId))
      .limit(1);

    if (camRows.length === 0) {
      return res.status(404).json({ error: 'Camera not found.' });
    }

    const cam = camRows[0];
    if (!assertAssigned(req, cam.locationId)) {
      return res.status(403).json({ error: 'Access denied: camera belongs to an unassigned location.' });
    }

    const sourceEventId =
      parsed.data.customEventId && parsed.data.customEventId.length > 0
        ? parsed.data.customEventId
        : `TEST-ADAPTER-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const inserted = await db
      .insert(cctvEvents)
      .values({
        sourceSystem: 'rtsp-test-adapter',
        sourceCameraId: cam.sourceCameraId,
        locationId: cam.locationId,
        sourceEventId,
        eventType: parsed.data.eventType,
        eventTimestamp: new Date(),
        confidence: parsed.data.confidence,
        plateText: parsed.data.plateText.toUpperCase(),
        reviewStatus: 'pending',
        evidenceReference: `test-adapter://frame/${sourceEventId}`,
      })
      .onConflictDoNothing({ target: cctvEvents.sourceEventId })
      .returning();

    if (inserted.length === 0) {
      return res.status(200).json({
        deduplicated: true,
        sourceEventId,
        message: 'Duplicate event_id detected and ignored idempotently.',
      });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'cctv_test_adapter_event_emitted',
      entityType: 'cctv_event',
      entityId: inserted[0].id,
      metadata: {
        sourceEventId,
        cameraId: cam.sourceCameraId,
        confidence: parsed.data.confidence,
      },
    });

    res.status(201).json({ deduplicated: false, event: inserted[0] });
  } catch (error) {
    console.error('POST /api/manager/cctv/test-event failed:', error);
    res.status(500).json({ error: 'Unable to record test adapter CCTV event.' });
  }
});

// Manual verification of CCTV detection event
managerRouter.patch('/cctv/events/:id/review', async (req: AuthRequest, res) => {
  const eventId = Number(req.params.id);
  if (!Number.isInteger(eventId) || eventId <= 0) {
    return res.status(400).json({ error: 'Invalid CCTV event ID.' });
  }

  const parsed = reviewCctvEventSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid review decision.' });
  }

  try {
    const found = await db
      .select()
      .from(cctvEvents)
      .where(eq(cctvEvents.id, eventId))
      .limit(1);

    if (found.length === 0) {
      return res.status(404).json({ error: 'CCTV event not found.' });
    }

    if (!assertAssigned(req, found[0].locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned facility event.' });
    }

    const updated = await db
      .update(cctvEvents)
      .set({
        reviewStatus: parsed.data.reviewStatus,
        reviewNotes: parsed.data.reviewNotes,
        reviewedByProfileId: req.profile!.id,
      })
      .where(eq(cctvEvents.id, eventId))
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'cctv_event_reviewed',
      entityType: 'cctv_event',
      entityId: eventId,
      metadata: {
        reviewStatus: parsed.data.reviewStatus,
        locationId: found[0].locationId,
      },
    });

    res.json({ event: updated[0] });
  } catch (error) {
    console.error('PATCH /api/manager/cctv/events/:id/review failed:', error);
    res.status(500).json({ error: 'Unable to update CCTV event review status.' });
  }
});

// 5. Financial Operations (assigned locations only)
managerRouter.get('/finance', async (req: AuthRequest, res) => {
  const assignedIds = getAssignedIds(req);
  if (assignedIds.length === 0) {
    return res.json({ transactions: [], summary: { grossCents: 0, refundedCents: 0, verifiedCount: 0 } });
  }

  try {
    const [allLocAmounts, rows] = await Promise.all([
      db
        .select({ status: payments.status, amountCents: payments.amountCents })
        .from(payments)
        .where(inArray(payments.locationId, assignedIds)),
      db
        .select({
          payment: payments,
          bookingRef: bookings.bookingRef,
          locationName: parkingLocations.name,
          customerEmail: profiles.email,
        })
        .from(payments)
        .innerJoin(bookings, eq(payments.bookingId, bookings.id))
        .innerJoin(parkingLocations, eq(payments.locationId, parkingLocations.id))
        .innerJoin(profiles, eq(payments.userProfileId, profiles.id))
        .where(inArray(payments.locationId, assignedIds))
        .orderBy(desc(payments.createdAt))
        .limit(100),
    ]);

    let grossCents = 0;
    let refundedCents = 0;
    let verifiedCount = 0;
    for (const r of allLocAmounts) {
      if (r.status === 'verified') {
        grossCents += r.amountCents;
        verifiedCount += 1;
      } else if (r.status === 'refunded') {
        refundedCents += r.amountCents;
      }
    }

    res.json({
      transactions: rows.map((r) => ({
        ...r.payment,
        bookingRef: r.bookingRef,
        locationName: r.locationName,
        customerEmail: r.customerEmail,
      })),
      summary: { grossCents, refundedCents, verifiedCount },
    });
  } catch (error) {
    console.error('GET /api/manager/finance failed:', error);
    res.status(500).json({ error: 'Unable to load financial operations.' });
  }
});

// 6. Reports & Analytics (assigned locations only)
managerRouter.get('/reports', async (req: AuthRequest, res) => {
  const assignedIds = getAssignedIds(req);
  if (assignedIds.length === 0) {
    return res.json({ reports: [] });
  }

  try {
    const rows = await db
      .select({
        report: operationalReports,
        locationName: parkingLocations.name,
        authorName: profiles.fullName,
      })
      .from(operationalReports)
      .innerJoin(parkingLocations, eq(operationalReports.locationId, parkingLocations.id))
      .innerJoin(profiles, eq(operationalReports.createdByProfileId, profiles.id))
      .where(inArray(operationalReports.locationId, assignedIds))
      .orderBy(desc(operationalReports.createdAt))
      .limit(50);

    res.json({
      reports: rows.map((r) => ({
        ...r.report,
        locationName: r.locationName,
        authorName: r.authorName,
      })),
    });
  } catch (error) {
    console.error('GET /api/manager/reports failed:', error);
    res.status(500).json({ error: 'Unable to load operational reports.' });
  }
});

managerRouter.post('/reports', async (req: AuthRequest, res) => {
  const parsed = createOperationalReportSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please complete all report fields.' });
  }

  if (!assertAssigned(req, parsed.data.locationId)) {
    return res.status(403).json({ error: 'Access denied for unassigned parking location.' });
  }

  try {
    const [locSlots, activeLocSessions, locVerifiedPayments] = await Promise.all([
      db.select().from(parkingSlots).where(eq(parkingSlots.locationId, parsed.data.locationId)),
      db
        .select({ id: parkingSessions.id })
        .from(parkingSessions)
        .where(
          and(
            eq(parkingSessions.locationId, parsed.data.locationId),
            eq(parkingSessions.status, 'active')
          )
        ),
      db
        .select({ amountCents: payments.amountCents })
        .from(payments)
        .where(
          and(
            eq(payments.locationId, parsed.data.locationId),
            eq(payments.status, 'verified')
          )
        ),
    ]);

    const metrics = {
      totalSlots: locSlots.length,
      availableSlots: locSlots.filter((s) => s.operationalStatus === 'available').length,
      occupiedSlots: locSlots.filter((s) => s.operationalStatus === 'occupied').length,
      reservedSlots: locSlots.filter((s) => s.operationalStatus === 'reserved').length,
      maintenanceSlots: locSlots.filter((s) => s.operationalStatus === 'maintenance').length,
      activeSessions: activeLocSessions.length,
      verifiedRevenueCents: locVerifiedPayments.reduce((s, p) => s + p.amountCents, 0),
      recordedAt: new Date().toISOString(),
    };

    const inserted = await db
      .insert(operationalReports)
      .values({
        locationId: parsed.data.locationId,
        createdByProfileId: req.profile!.id,
        reportType: parsed.data.reportType,
        title: parsed.data.title,
        summary: parsed.data.summary,
        metricsJson: JSON.stringify(metrics),
      })
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'manager_report_created',
      entityType: 'operational_report',
      entityId: inserted[0].id,
      metadata: {
        locationId: parsed.data.locationId,
        reportType: parsed.data.reportType,
      },
    });

    res.status(201).json({ report: inserted[0] });
  } catch (error) {
    console.error('POST /api/manager/reports failed:', error);
    res.status(500).json({ error: 'Unable to save operational report.' });
  }
});

// 7. Auditable Gate Entry/Exit History (strictly scoped to manager's assigned locations)
managerRouter.get('/gate-history', async (req: AuthRequest, res) => {
  const assignedIds = getAssignedIds(req);
  if (assignedIds.length === 0) {
    return res.json({ sessions: [], events: [] });
  }

  try {
    const [sessionsRows, recentAudit] = await Promise.all([
      db
        .select({
          session: parkingSessions,
          bookingRef: bookings.bookingRef,
          locationName: parkingLocations.name,
          slotCode: parkingSlots.slotCode,
          plateNumber: vehicles.plateNumber,
        })
        .from(parkingSessions)
        .innerJoin(bookings, eq(parkingSessions.bookingId, bookings.id))
        .innerJoin(parkingLocations, eq(parkingSessions.locationId, parkingLocations.id))
        .innerJoin(parkingSlots, eq(parkingSessions.slotId, parkingSlots.id))
        .innerJoin(vehicles, eq(parkingSessions.vehicleId, vehicles.id))
        .where(inArray(parkingSessions.locationId, assignedIds))
        .orderBy(desc(parkingSessions.entryTime))
        .limit(80),
      db
        .select()
        .from(auditLogs)
        .where(
          inArray(auditLogs.action, [
            'qr_entry_verified',
            'qr_exit_verified',
            'manager_verified_entry',
            'manager_verified_exit',
          ])
        )
        .orderBy(desc(auditLogs.createdAt))
        .limit(100),
    ]);

    const assignedSet = new Set(assignedIds);
    const scopedEvents = recentAudit.filter((ev) => {
      try {
        const meta = JSON.parse(ev.metadataJson) as { locationId?: number };
        return typeof meta.locationId === 'number' && assignedSet.has(meta.locationId);
      } catch {
        return false;
      }
    });

    res.json({
      sessions: sessionsRows.map((r) => ({
        ...r.session,
        bookingRef: r.bookingRef,
        locationName: r.locationName,
        slotCode: r.slotCode,
        plateNumber: r.plateNumber,
      })),
      events: scopedEvents,
    });
  } catch (error) {
    console.error('GET /api/manager/gate-history failed:', error);
    res.status(500).json({ error: 'Unable to load gate entry/exit history.' });
  }
});

/** GET /api/manager/notifications/subscribe — SSE setup info for the browser. */
managerRouter.get('/notifications/subscribe', requireAuth, requireRole('parking_manager', 'admin'), (req: AuthRequest, res) => {
  const assigned = req.assignedLocationIds ?? [];
  const adminAll = req.profile?.role === 'admin';
  res.json({
    subscribeUrl: '/api/anpr/worker/scans/stream',
    cameraIds: adminAll ? [] : assigned,
    note: adminAll
      ? 'Admins subscribe without a camera filter and receive every new plate.'
      : 'Managers subscribe scoped to their assigned facilities.',
  });
});
