import { Router } from 'express';
import { and, desc, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  bookings,
  managerLocationAssignments,
  parkingCategories,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  parkingZones,
  payments,
  profiles,
  supportReports,
  vehicles,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import {
  calculateDurationChargeCents,
  canTransitionBookingStatus,
  expireStalePendingBookings,
} from '../bookingLifecycle.ts';
import { extractPgCode, mapDatabaseError } from '../dbErrors.ts';
import {
  generateBookingRef,
  generateProviderReference,
  generateReportRef,
} from '../paymentCrypto.ts';
import { createRazorpayOrder } from '../razorpay.ts';
import { getSecretReadiness, SecretConfigurationError } from '../secrets.ts';
import { executeQrGateVerification } from './qrRoutes.ts';
import { checkOperatingWindow } from '../operatingHours.ts';

export const userRouter = Router();
userRouter.use(requireAuth);

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone: z.string().trim().max(30).optional().default(''),
});

const createVehicleSchema = z.object({
  plateNumber: z
    .string()
    .trim()
    .min(3)
    .max(20)
    .transform((v) => v.toUpperCase()),
  vehicleType: z.enum(['car', 'suv', 'motorcycle']),
  make: z.string().trim().min(1).max(60),
  model: z.string().trim().min(1).max(60),
  color: z.string().trim().min(1).max(40).default('Black'),
  isDefault: z.boolean().optional().default(false),
});

const createBookingSchema = z.object({
  locationId: z.number().int().positive(),
  slotId: z.number().int().positive(),
  vehicleId: z.number().int().positive(),
  bookingType: z.enum(['instant', 'advance']),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
});

const qrActionSchema = z.object({
  qrToken: z.string().min(20).max(2048),
});

const modifyBookingSchema = z.object({
  slotId: z.number().int().positive().optional(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
});

const cancelBookingSchema = z.object({
  reason: z.string().trim().max(300).optional().default('Cancelled by customer'),
});

const extendSessionSchema = z.object({
  additionalMinutes: z.number().int().min(30).max(480),
});

const createSupportReportSchema = z.object({
  locationId: z.number().int().positive().nullable().optional(),
  bookingId: z.number().int().positive().nullable().optional(),
  category: z.enum(['booking_issue', 'payment_issue', 'facility_issue', 'entry_exit', 'other']),
  priority: z.enum(['low', 'medium', 'high']).default('medium'),
  subject: z.string().trim().min(4).max(140),
  description: z.string().trim().min(10).max(2000),
});

// Current authenticated profile & role boundaries
userRouter.get('/me', async (req: AuthRequest, res) => {
  try {
    const profile = req.profile!;

    // If the signed-in user is the platform admin and has no manager assignments yet,
    // assign the first 2 demo locations so they can evaluate the Parking Manager role boundary too.
    if (profile.role === 'admin') {
      const existingAssignments = await db
        .select()
        .from(managerLocationAssignments)
        .where(eq(managerLocationAssignments.managerProfileId, profile.id));

      if (existingAssignments.length === 0) {
        const demoLocs = await db
          .select({ id: parkingLocations.id })
          .from(parkingLocations)
          .limit(2);
        for (const loc of demoLocs) {
          await db
            .insert(managerLocationAssignments)
            .values({
              managerProfileId: profile.id,
              locationId: loc.id,
              active: true,
            })
            .onConflictDoNothing();
        }
      }
    }

    // Only load location assignments for actual managers or admin role-preview
    const assignedRows =
      profile.role === 'admin' || profile.role === 'parking_manager'
        ? await db
            .select({
              locationId: managerLocationAssignments.locationId,
              name: parkingLocations.name,
              code: parkingLocations.code,
            })
            .from(managerLocationAssignments)
            .innerJoin(parkingLocations, eq(managerLocationAssignments.locationId, parkingLocations.id))
            .where(
              and(
                eq(managerLocationAssignments.managerProfileId, profile.id),
                eq(managerLocationAssignments.active, true)
              )
            )
        : [];

    res.json({
      profile,
      effectiveRole: req.effectiveRole,
      assignedLocations: assignedRows,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    console.error('GET /api/me failed:', error);
    res.status(500).json({ error: 'Failed to load user profile.' });
  }
});

userRouter.patch('/me', async (req: AuthRequest, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid profile details.', details: parsed.error.flatten() });
  }

  try {
    const updated = await db
      .update(profiles)
      .set({
        fullName: parsed.data.fullName,
        phone: parsed.data.phone,
        updatedAt: new Date(),
      })
      .where(eq(profiles.id, req.profile!.id))
      .returning();

    res.json({ profile: updated[0] });
  } catch (error) {
    console.error('PATCH /api/me failed:', error);
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});

// Vehicles CRUD (own vehicles only)
userRouter.get('/vehicles', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(vehicles)
      .where(eq(vehicles.ownerProfileId, req.profile!.id))
      .orderBy(desc(vehicles.isDefault), desc(vehicles.createdAt));

    res.json({ vehicles: rows });
  } catch (error) {
    console.error('GET /api/vehicles failed:', error);
    res.status(500).json({ error: 'Unable to load your registered vehicles.' });
  }
});

userRouter.post('/vehicles', async (req: AuthRequest, res) => {
  const parsed = createVehicleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid vehicle details.', details: parsed.error.flatten() });
  }

  try {
    const ownerId = req.profile!.id;
    const inserted = await db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(eq(vehicles.ownerProfileId, ownerId));

      const makeDefault = parsed.data.isDefault || existing.length === 0;

      if (makeDefault) {
        await tx
          .update(vehicles)
          .set({ isDefault: false })
          .where(eq(vehicles.ownerProfileId, ownerId));
      }

      const rows = await tx
        .insert(vehicles)
        .values({
          ownerProfileId: ownerId,
          plateNumber: parsed.data.plateNumber,
          vehicleType: parsed.data.vehicleType,
          make: parsed.data.make,
          model: parsed.data.model,
          color: parsed.data.color,
          isDefault: makeDefault,
        })
        .returning();

      return rows[0];
    });

    res.status(201).json({ vehicle: inserted });
  } catch (error: unknown) {
    const mapped = mapDatabaseError(error, 'Failed to register vehicle.', {
      uniqueConflictMessage: 'A vehicle with that registration plate is already saved on your account.',
    });
    if (mapped.status !== 409) {
      console.error('POST /api/vehicles failed:', mapped.pgCode || error);
    }
    res.status(mapped.status).json({ error: mapped.message });
  }
});

userRouter.patch('/vehicles/:id/default', async (req: AuthRequest, res) => {
  const vehicleId = Number(req.params.id);
  if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
    return res.status(400).json({ error: 'Invalid vehicle ID.' });
  }

  try {
    const ownerId = req.profile!.id;
    const updatedVehicle = await db.transaction(async (tx) => {
      const found = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(and(eq(vehicles.id, vehicleId), eq(vehicles.ownerProfileId, ownerId)))
        .limit(1);

      if (found.length === 0) {
        return null;
      }

      await tx.update(vehicles).set({ isDefault: false }).where(eq(vehicles.ownerProfileId, ownerId));
      const updated = await tx
        .update(vehicles)
        .set({ isDefault: true })
        .where(and(eq(vehicles.id, vehicleId), eq(vehicles.ownerProfileId, ownerId)))
        .returning();
      return updated[0];
    });

    if (!updatedVehicle) {
      return res.status(404).json({ error: 'Vehicle not found.' });
    }

    res.json({ vehicle: updatedVehicle });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Failed to update default vehicle.');
    console.error('PATCH /api/vehicles/:id/default failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

userRouter.delete('/vehicles/:id', async (req: AuthRequest, res) => {
  const vehicleId = Number(req.params.id);
  if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
    return res.status(400).json({ error: 'Invalid vehicle ID.' });
  }

  try {
    const ownerId = req.profile!.id;
    const activeBookings = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(
        and(
          eq(bookings.vehicleId, vehicleId),
          eq(bookings.userProfileId, ownerId),
          inArray(bookings.status, ['pending_payment', 'confirmed', 'active'])
        )
      )
      .limit(1);

    if (activeBookings.length > 0) {
      return res
        .status(409)
        .json({ error: 'Cannot remove a vehicle linked to an active or upcoming booking.' });
    }

    const deleted = await db
      .delete(vehicles)
      .where(and(eq(vehicles.id, vehicleId), eq(vehicles.ownerProfileId, ownerId)))
      .returning();

    if (deleted.length === 0) {
      return res.status(404).json({ error: 'Vehicle not found.' });
    }

    res.json({ deletedId: vehicleId });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Cannot remove vehicle linked to historical booking records.', {
      foreignKeyMessage: 'Cannot remove vehicle linked to historical booking records.',
    });
    console.error('DELETE /api/vehicles/:id failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Own Bookings list
userRouter.get('/bookings', async (req: AuthRequest, res) => {
  try {
    const userId = req.profile!.id;
    const rows = await db
      .select({
        booking: bookings,
        locationName: parkingLocations.name,
        locationAddress: parkingLocations.address,
        locationLat: parkingLocations.latitude,
        locationLng: parkingLocations.longitude,
        hourlyRateCents: parkingLocations.hourlyRateCents,
        slotCode: parkingSlots.slotCode,
        zoneName: parkingZones.name,
        floor: parkingZones.floor,
        plateNumber: vehicles.plateNumber,
        vehicleMake: vehicles.make,
        vehicleModel: vehicles.model,
        vehicleType: vehicles.vehicleType,
      })
      .from(bookings)
      .innerJoin(parkingLocations, eq(bookings.locationId, parkingLocations.id))
      .innerJoin(parkingSlots, eq(bookings.slotId, parkingSlots.id))
      .innerJoin(parkingZones, eq(parkingSlots.zoneId, parkingZones.id))
      .innerJoin(vehicles, eq(bookings.vehicleId, vehicles.id))
      .where(eq(bookings.userProfileId, userId))
      .orderBy(desc(bookings.createdAt));

    const userSessions = await db
      .select()
      .from(parkingSessions)
      .where(eq(parkingSessions.userProfileId, userId));

    const sessionByBooking: Record<number, (typeof userSessions)[number]> = {};
    for (const sess of userSessions) {
      sessionByBooking[sess.bookingId] = sess;
    }

    const result = rows.map((r) => ({
      ...r.booking,
      locationName: r.locationName,
      locationAddress: r.locationAddress,
      locationLat: r.locationLat,
      locationLng: r.locationLng,
      hourlyRateCents: r.hourlyRateCents,
      slotCode: r.slotCode,
      zoneName: r.zoneName,
      floor: r.floor,
      plateNumber: r.plateNumber,
      vehicleLabel: `${r.vehicleMake} ${r.vehicleModel}`,
      vehicleType: r.vehicleType,
      session: sessionByBooking[r.booking.id] || null,
    }));

    res.json({ bookings: result, serverTime: new Date().toISOString() });
  } catch (error) {
    console.error('GET /api/bookings failed:', error);
    res.status(500).json({ error: 'Unable to load bookings.' });
  }
});

// Strict single-booking ownership check (never discloses existence of another user's booking)
userRouter.get('/bookings/:id', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(404).json({ error: 'Booking not found.' });
  }

  try {
    const found = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.id, bookingId), eq(bookings.userProfileId, req.profile!.id)))
      .limit(1);

    if (found.length === 0) {
      return res.status(404).json({ error: 'Booking not found.' });
    }
    res.json({ booking: found[0] });
  } catch (error) {
    console.error('GET /api/bookings/:id failed:', error);
    res.status(500).json({ error: 'Unable to retrieve booking.' });
  }
});

// Transaction-Safe Booking Creation (locks slot row FOR UPDATE to prevent double booking)
userRouter.post('/bookings', async (req: AuthRequest, res) => {
  const parsed = createBookingSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid booking request.', details: parsed.error.flatten() });
  }

  const { locationId, slotId, vehicleId, bookingType } = parsed.data;
  const startTime = new Date(parsed.data.startTime);
  const endTime = new Date(parsed.data.endTime);
  const nowMs = Date.now();

  if (endTime <= startTime) {
    return res.status(400).json({ error: 'End time must be after start time.' });
  }
  if (startTime.getTime() < nowMs - 5 * 60 * 1000) {
    return res.status(400).json({ error: 'Selected start time has already passed. Please choose an upcoming timeslot.' });
  }
  if (bookingType === 'instant' && startTime.getTime() > nowMs + 15 * 60 * 1000) {
    return res.status(400).json({
      error: 'Instant bookings must start immediately (within 15 minutes). Use Advance Reserve for future times.',
    });
  }
  if (startTime.getTime() > nowMs + 90 * 24 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Advance bookings cannot be scheduled more than 90 days ahead.' });
  }
  const durationHours = (endTime.getTime() - startTime.getTime()) / (60 * 60 * 1000);
  if (durationHours < 0.5 || durationHours > 72) {
    return res.status(400).json({ error: 'Booking duration must be between 30 minutes and 72 hours.' });
  }

  const userProfile = req.profile!;

  try {
    const txResult = await db.transaction(async (tx) => {
      // 1. Lock the target slot row to serialize concurrent booking attempts
      const lockedSlotRes = await tx.execute(
        sql`SELECT id, location_id, operational_status, vehicle_type, slot_code, category_id FROM parking_slots WHERE id = ${slotId} FOR UPDATE`
      );
      const lockedSlot = lockedSlotRes.rows[0] as
        | {
            id: number;
            location_id: number;
            operational_status: string;
            vehicle_type: string;
            slot_code: string;
            category_id: number | null;
          }
        | undefined;

      if (!lockedSlot || lockedSlot.location_id !== locationId) {
        return { error: 'Selected parking slot does not exist at this facility.', status: 404 as const };
      }

      // Release stale abandoned unpaid holds before evaluating occupancy & overlap
      await expireStalePendingBookings(tx);

      if (lockedSlot.operational_status === 'maintenance') {
        return { error: 'Selected slot is currently closed for maintenance.', status: 409 as const };
      }

      const locRows = await tx
        .select()
        .from(parkingLocations)
        .where(eq(parkingLocations.id, locationId))
        .limit(1);

      if (locRows.length === 0 || locRows[0].status !== 'active') {
        return { error: 'Parking facility is currently unavailable for reservations.', status: 409 as const };
      }
      const location = locRows[0];

      // Admin-configured opening hours, closed days and temporary closures are
      // enforced server-side before any reservation is created.
      const windowError = await checkOperatingWindow(tx, locationId, startTime, endTime);
      if (windowError) {
        return { error: windowError, status: 409 as const };
      }

      // 2. Verify vehicle ownership and slot-vehicle compatibility
      const vehicleRows = await tx
        .select()
        .from(vehicles)
        .where(and(eq(vehicles.id, vehicleId), eq(vehicles.ownerProfileId, userProfile.id)))
        .limit(1);

      if (vehicleRows.length === 0) {
        return { error: 'Selected vehicle was not found on your account.', status: 404 as const };
      }
      const vehicle = vehicleRows[0];
      if (lockedSlot.vehicle_type !== vehicle.vehicleType) {
        return {
          error: `Slot ${lockedSlot.slot_code} is designated for ${lockedSlot.vehicle_type} vehicles and cannot be booked for your ${vehicle.vehicleType} (${vehicle.plateNumber}).`,
          status: 409 as const,
        };
      }

      // Admin-managed category capacity limits apply to the requested window.
      if (lockedSlot.category_id) {
        const categoryRows = await tx
          .select()
          .from(parkingCategories)
          .where(eq(parkingCategories.id, lockedSlot.category_id))
          .limit(1);
        const category = categoryRows[0];
        if (category && !category.isActive) {
          return {
            error: `Parking category ${category.name} is currently deactivated.`,
            status: 409 as const,
          };
        }
        if (category && category.capacity > 0) {
          const categorySlots = await tx
            .select({ id: parkingSlots.id })
            .from(parkingSlots)
            .where(eq(parkingSlots.categoryId, category.id));
          const categorySlotIds = categorySlots.map((row) => row.id);
          if (categorySlotIds.length > 0) {
            const categoryBookings = await tx
              .select({ id: bookings.id })
              .from(bookings)
              .where(
                and(
                  inArray(bookings.slotId, categorySlotIds),
                  inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
                  lt(bookings.startTime, endTime),
                  gt(bookings.endTime, startTime)
                )
              );
            if (categoryBookings.length >= category.capacity) {
              return {
                error: `Category ${category.name} has reached its configured capacity of ${category.capacity} vehicles for this time window.`,
                status: 409 as const,
              };
            }
          }
        }
      }

      // 3. Check immediate occupancy for instant bookings or bookings starting within 15 minutes
      const isImmediateWindow =
        bookingType === 'instant' || startTime.getTime() - Date.now() < 15 * 60 * 1000;
      if (
        isImmediateWindow &&
        (lockedSlot.operational_status === 'occupied' || lockedSlot.operational_status === 'reserved')
      ) {
        return {
          error: `Slot ${lockedSlot.slot_code} is currently ${lockedSlot.operational_status}. Please choose another available slot.`,
          status: 409 as const,
        };
      }

      // 4. Authoritative overlap check against existing bookings for this slot
      const conflicts = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(
            eq(bookings.slotId, slotId),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, endTime),
            gt(bookings.endTime, startTime)
          )
        )
        .limit(1);

      if (conflicts.length > 0) {
        return {
          error: `Slot ${lockedSlot.slot_code} already has an overlapping reservation during the selected time window.`,
          status: 409 as const,
        };
      }

      // 5. Prevent duplicate overlapping reservations for the same vehicle
      const vehicleConflicts = await tx
        .select({ id: bookings.id, bookingRef: bookings.bookingRef })
        .from(bookings)
        .where(
          and(
            eq(bookings.vehicleId, vehicleId),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, endTime),
            gt(bookings.endTime, startTime)
          )
        )
        .limit(1);

      if (vehicleConflicts.length > 0) {
        return {
          error: `Vehicle ${vehicle.plateNumber} already has an active or upcoming reservation (${vehicleConflicts[0].bookingRef}) during this time window.`,
          status: 409 as const,
        };
      }

      // 5. Compute authoritative price on the server
      const totalAmountCents = calculateDurationChargeCents(
        startTime,
        endTime,
        location.hourlyRateCents
      );
      const bookingRef = generateBookingRef();
      const providerReference = generateProviderReference();

      const insertedBooking = await tx
        .insert(bookings)
        .values({
          bookingRef,
          userProfileId: userProfile.id,
          vehicleId,
          locationId,
          slotId,
          bookingType,
          startTime,
          endTime,
          totalAmountCents,
          currency: location.currency,
          status: 'pending_payment',
          paymentStatus: 'pending',
        })
        .returning();

      const createdBooking = insertedBooking[0];

      const insertedPayment = await tx
        .insert(payments)
        .values({
          bookingId: createdBooking.id,
          userProfileId: userProfile.id,
          locationId,
          amountCents: totalAmountCents,
          currency: location.currency,
          provider: 'razorpay_test',
          providerReference,
          paymentMethodLabel: 'Razorpay Checkout (Test Mode · Awaiting Order)',
          status: 'pending',
        })
        .returning();

      return {
        status: 201 as const,
        booking: createdBooking,
        payment: insertedPayment[0],
        currency: location.currency,
      };
    });

    if ('error' in txResult) {
      return res.status(txResult.status).json({ error: txResult.error });
    }

    // Attempt official Razorpay Test Mode order creation if server keys are configured.
    // Never returns private secrets or client-reusable verification signatures.
    const readiness = getSecretReadiness();
    let razorpayOrderId: string | null = null;
    let razorpayKeyId: string | null = null;
    let gatewayError: string | null = null;

    if (readiness.razorpayConfigured) {
      try {
        const { order, publicKeyId, mode } = await createRazorpayOrder({
          amountSubunits: txResult.booking.totalAmountCents,
          currency: txResult.currency,
          receipt: txResult.booking.bookingRef,
          notes: {
            bookingId: String(txResult.booking.id),
            bookingRef: txResult.booking.bookingRef,
            userProfileId: String(userProfile.id),
            locationId: String(locationId),
          },
        });
        razorpayOrderId = order.id;
        razorpayKeyId = publicKeyId;
        await db
          .update(payments)
          .set({
            provider: mode === 'live' ? 'razorpay_live' : 'razorpay_test',
            providerReference: order.id,
            gatewayOrderId: order.id,
            gatewayMode: mode,
            paymentMethodLabel: `Razorpay Order (${mode === 'live' ? 'Live' : 'Test Mode'})`,
          })
          .where(eq(payments.id, txResult.payment.id));
      } catch (gwErr) {
        gatewayError =
          gwErr instanceof Error ? gwErr.message : 'Unable to initialize Razorpay order.';
      }
    }

    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'booking_created',
      entityType: 'booking',
      entityId: txResult.booking.id,
      metadata: {
        bookingRef: txResult.booking.bookingRef,
        locationId,
        slotId,
        bookingType,
        totalAmountCents: txResult.booking.totalAmountCents,
        razorpayOrderId,
      },
    });

    return res.status(201).json({
      booking: txResult.booking,
      paymentOrder: {
        paymentId: txResult.payment.id,
        bookingId: txResult.booking.id,
        bookingRef: txResult.booking.bookingRef,
        amountCents: txResult.booking.totalAmountCents,
        currency: txResult.currency,
        gateway: 'razorpay',
        mode: readiness.razorpayMode,
        gatewayConfigured: readiness.razorpayConfigured,
        razorpayOrderId,
        razorpayKeyId,
        gatewayError,
        missingConfig: readiness.missingRequiredForProduction.filter((v) =>
          v.startsWith('RAZORPAY_')
        ),
      },
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to create booking at this time.');
    console.error('POST /api/bookings transaction failed:', mapped.pgCode || error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// NOTE: Payment verification is handled exclusively by paymentUserRouter (/api/payments/razorpay/verify & /api/payments/verify)
// using official Razorpay signature + server-side payment status verification.

// Booking Modification (revalidates overlap inside transaction)
userRouter.patch('/bookings/:id', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }

  const parsed = modifyBookingSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid modification request.' });
  }

  const newStart = new Date(parsed.data.startTime);
  const newEnd = new Date(parsed.data.endTime);
  if (newEnd <= newStart) {
    return res.status(400).json({ error: 'End time must be after start time.' });
  }
  if (newStart.getTime() < Date.now() - 5 * 60 * 1000) {
    return res.status(400).json({ error: 'New start time cannot be in the past.' });
  }
  if (newStart.getTime() > Date.now() + 90 * 24 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Booking cannot be scheduled more than 90 days ahead.' });
  }
  const modDurationHours = (newEnd.getTime() - newStart.getTime()) / (60 * 60 * 1000);
  if (modDurationHours < 0.5 || modDurationHours > 72) {
    return res.status(400).json({ error: 'Booking duration must be between 30 minutes and 72 hours.' });
  }

  const userProfile = req.profile!;

  try {
    const result = await db.transaction(async (tx) => {
      // Read slotId first so we can consistently acquire parking_slots lock before bookings lock (avoids deadlocks with POST /bookings)
      const preRows = await tx
        .select({ id: bookings.id, slotId: bookings.slotId })
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.userProfileId, userProfile.id)))
        .limit(1);

      if (preRows.length === 0) {
        return { status: 404 as const, error: 'Booking not found.' };
      }

      const targetSlotId = parsed.data.slotId || preRows[0].slotId;
      await tx.execute(sql`SELECT id FROM parking_slots WHERE id = ${targetSlotId} FOR UPDATE`);

      await tx.execute(
        sql`SELECT id FROM bookings WHERE id = ${bookingId} AND user_profile_id = ${userProfile.id} FOR UPDATE`
      );
      const existingRows = await tx
        .select()
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.userProfileId, userProfile.id)))
        .limit(1);

      if (existingRows.length === 0) {
        return { status: 404 as const, error: 'Booking not found.' };
      }
      const existing = existingRows[0];
      if (!['pending_payment', 'confirmed'].includes(existing.status)) {
        return {
          status: 409 as const,
          error: 'Only upcoming or confirmed bookings can be modified.',
        };
      }

      if (!parsed.data.slotId && existing.slotId !== targetSlotId) {
        await tx.execute(sql`SELECT id FROM parking_slots WHERE id = ${existing.slotId} FOR UPDATE`);
      }

      const slotRows = await tx
        .select()
        .from(parkingSlots)
        .where(and(eq(parkingSlots.id, targetSlotId), eq(parkingSlots.locationId, existing.locationId)))
        .limit(1);

      if (slotRows.length === 0 || slotRows[0].operationalStatus === 'maintenance') {
        return { status: 409 as const, error: 'Target slot is not available.' };
      }

      const isImmediateWindow = newStart.getTime() - Date.now() < 15 * 60 * 1000;
      if (
        isImmediateWindow &&
        (targetSlotId !== existing.slotId || existing.status === 'pending_payment') &&
        (slotRows[0].operationalStatus === 'occupied' || slotRows[0].operationalStatus === 'reserved')
      ) {
        return {
          status: 409 as const,
          error: `Target slot ${slotRows[0].slotCode} is currently ${slotRows[0].operationalStatus}.`,
        };
      }

      // Verify slot vehicle-type compatibility with the booked vehicle
      const vehRows = await tx
        .select({ vehicleType: vehicles.vehicleType, plateNumber: vehicles.plateNumber })
        .from(vehicles)
        .where(eq(vehicles.id, existing.vehicleId))
        .limit(1);
      if (vehRows.length > 0 && slotRows[0].vehicleType !== vehRows[0].vehicleType) {
        return {
          status: 409 as const,
          error: `Slot ${slotRows[0].slotCode} is designated for ${slotRows[0].vehicleType} vehicles.`,
        };
      }

      const conflicts = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(
            eq(bookings.slotId, targetSlotId),
            ne(bookings.id, existing.id),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, newEnd),
            gt(bookings.endTime, newStart)
          )
        )
        .limit(1);

      if (conflicts.length > 0) {
        return {
          status: 409 as const,
          error: 'Requested time window conflicts with another reservation. Your original booking remains unchanged.',
        };
      }

      // Prevent overlapping bookings for the same vehicle
      const vehicleConflicts = await tx
        .select({ id: bookings.id, bookingRef: bookings.bookingRef })
        .from(bookings)
        .where(
          and(
            eq(bookings.vehicleId, existing.vehicleId),
            ne(bookings.id, existing.id),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, newEnd),
            gt(bookings.endTime, newStart)
          )
        )
        .limit(1);

      if (vehicleConflicts.length > 0) {
        return {
          status: 409 as const,
          error: `This vehicle already has another reservation (${vehicleConflicts[0].bookingRef}) during the requested time window.`,
        };
      }

      const locRows = await tx
        .select()
        .from(parkingLocations)
        .where(eq(parkingLocations.id, existing.locationId))
        .limit(1);

      const modificationWindowError = await checkOperatingWindow(
        tx,
        existing.locationId,
        newStart,
        newEnd
      );
      if (modificationWindowError) {
        return { status: 409 as const, error: modificationWindowError };
      }

      const recalculatedCents = calculateDurationChargeCents(
        newStart,
        newEnd,
        locRows[0].hourlyRateCents
      );

      // Block unbilled duration expansion on already-paid reservations
      if (existing.paymentStatus === 'paid' && recalculatedCents > existing.totalAmountCents) {
        return {
          status: 409 as const,
          error:
            'Increasing duration on a paid reservation requires an additional payment. Cancel and rebook or extend once your session begins.',
        };
      }

      const updated = await tx
        .update(bookings)
        .set({
          slotId: targetSlotId,
          startTime: newStart,
          endTime: newEnd,
          totalAmountCents:
            existing.paymentStatus === 'paid' ? existing.totalAmountCents : recalculatedCents,
          updatedAt: new Date(),
        })
        .where(eq(bookings.id, existing.id))
        .returning();

      return { status: 200 as const, booking: updated[0] };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'booking_modified',
      entityType: 'booking',
      entityId: bookingId,
      metadata: { startTime: newStart.toISOString(), endTime: newEnd.toISOString() },
    });

    return res.json({ booking: result.booking });
  } catch (error) {
    console.error('PATCH /api/bookings/:id failed:', error);
    return res.status(500).json({ error: 'Unable to modify booking.' });
  }
});

// Booking Cancellation (tracks payment/refund status separately per GL-005 / SOP-NU-04)
userRouter.post('/bookings/:id/cancel', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }

  const parsed = cancelBookingSchema.safeParse(req.body || {});
  const reason = parsed.success ? parsed.data.reason : 'Cancelled by customer';
  const userProfile = req.profile!;

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM bookings WHERE id = ${bookingId} AND user_profile_id = ${userProfile.id} FOR UPDATE`
      );
      const existingRows = await tx
        .select()
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.userProfileId, userProfile.id)))
        .limit(1);

      if (existingRows.length === 0) {
        return { status: 404 as const, error: 'Booking not found.' };
      }

      const existing = existingRows[0];
      if (!canTransitionBookingStatus(existing.status, 'cancelled')) {
        return {
          status: 409 as const,
          error: `Cannot cancel a booking with status '${existing.status}'.`,
        };
      }

      const wasPaid = existing.paymentStatus === 'paid';
      const now = new Date();

      // Paid bookings enter 'refund_pending' until gateway webhook confirms refund settlement
      const nextPaymentStatus = wasPaid ? 'refund_pending' : 'unpaid';

      const updatedBooking = await tx
        .update(bookings)
        .set({
          status: 'cancelled',
          paymentStatus: nextPaymentStatus,
          cancellationReason: reason,
          updatedAt: now,
        })
        .where(eq(bookings.id, existing.id))
        .returning();

      if (wasPaid) {
        await tx
          .update(payments)
          .set({ status: 'refund_pending' })
          .where(and(eq(payments.bookingId, existing.id), eq(payments.status, 'verified')));
      } else {
        await tx
          .update(payments)
          .set({ status: 'failed' })
          .where(and(eq(payments.bookingId, existing.id), eq(payments.status, 'pending')));
      }

      // Release reserved slot if not occupied
      await tx
        .update(parkingSlots)
        .set({ operationalStatus: 'available', updatedAt: now })
        .where(and(eq(parkingSlots.id, existing.slotId), eq(parkingSlots.operationalStatus, 'reserved')));

      return { status: 200 as const, booking: updatedBooking[0], refunded: false, refundPending: wasPaid };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'booking_cancelled',
      entityType: 'booking',
      entityId: bookingId,
      metadata: { reason, refundPending: result.refundPending },
    });

    return res.json({
      booking: result.booking,
      refunded: result.refunded,
      refundPending: result.refundPending,
    });
  } catch (error) {
    console.error('POST /api/bookings/:id/cancel failed:', error);
    return res.status(500).json({ error: 'Unable to cancel booking.' });
  }
});

// Entry Confirmation — requires server-signed QR entry pass verification (no self-mark bypass)
userRouter.post('/bookings/:id/entry', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }

  const parsed = qrActionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error:
        'A valid server-signed QR entry pass token (qrToken) is required to confirm parking entry.',
    });
  }

  try {
    const result = await executeQrGateVerification({
      req,
      token: parsed.data.qrToken,
      expectedBookingId: bookingId,
      expectedPurpose: 'entry',
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error, code: result.code });
    }

    return res.status(201).json({
      session: result.session,
      booking: result.booking,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    if (error instanceof SecretConfigurationError) {
      return res.status(503).json({
        error: error.message,
        code: error.code,
        missingConfig: error.missingVars,
      });
    }
    console.error('POST /api/bookings/:id/entry failed:', error);
    return res.status(500).json({ error: 'Unable to confirm parking entry.' });
  }
});

// Extend Active Parking Session (checks subsequent bookings on the same slot inside transaction!)
userRouter.post('/sessions/:id/extend', async (req: AuthRequest, res) => {
  const sessionId = Number(req.params.id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) {
    return res.status(400).json({ error: 'Invalid session ID.' });
  }

  const parsed = extendSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Extension must be between 30 and 480 minutes.' });
  }

  const { additionalMinutes } = parsed.data;
  const userProfile = req.profile!;

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM parking_sessions WHERE id = ${sessionId} AND user_profile_id = ${userProfile.id} FOR UPDATE`
      );
      const sessRows = await tx
        .select()
        .from(parkingSessions)
        .where(and(eq(parkingSessions.id, sessionId), eq(parkingSessions.userProfileId, userProfile.id)))
        .limit(1);

      if (sessRows.length === 0) {
        return { status: 404 as const, error: 'Active parking session not found.' };
      }

      const sess = sessRows[0];
      if (sess.status !== 'active') {
        return { status: 409 as const, error: 'Cannot extend a completed parking session.' };
      }

      await tx.execute(sql`SELECT id FROM parking_slots WHERE id = ${sess.slotId} FOR UPDATE`);
      await tx.execute(sql`SELECT id FROM bookings WHERE id = ${sess.bookingId} FOR UPDATE`);

      const bookingRows = await tx
        .select({ status: bookings.status })
        .from(bookings)
        .where(eq(bookings.id, sess.bookingId))
        .limit(1);

      if (bookingRows.length === 0 || bookingRows[0].status !== 'active') {
        return { status: 409 as const, error: 'Parent booking must be active to extend session.' };
      }

      const proposedEnd = new Date(sess.expectedExitTime.getTime() + additionalMinutes * 60000);
      if (proposedEnd.getTime() - sess.entryTime.getTime() > 72 * 60 * 60 * 1000) {
        return { status: 409 as const, error: 'Total active session duration cannot exceed 72 hours.' };
      }

      // Revalidate against any subsequent reservations on this slot
      const futureConflict = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(
            eq(bookings.slotId, sess.slotId),
            ne(bookings.id, sess.bookingId),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, proposedEnd),
            gt(bookings.endTime, sess.expectedExitTime)
          )
        )
        .limit(1);

      if (futureConflict.length > 0) {
        return {
          status: 409 as const,
          error: 'Extension unavailable because another reservation begins on this slot during the requested extension.',
        };
      }

      const locRows = await tx
        .select()
        .from(parkingLocations)
        .where(eq(parkingLocations.id, sess.locationId))
        .limit(1);

      const addedChargeCents = Math.round((additionalMinutes / 60) * locRows[0].hourlyRateCents);
      const updatedSess = await tx
        .update(parkingSessions)
        .set({
          expectedExitTime: proposedEnd,
          extendedMinutes: sess.extendedMinutes + additionalMinutes,
          additionalChargeCents: sess.additionalChargeCents + addedChargeCents,
          finalChargeCents: sess.finalChargeCents + addedChargeCents,
        })
        .where(eq(parkingSessions.id, sess.id))
        .returning();

      await tx
        .update(bookings)
        .set({
          endTime: proposedEnd,
          totalAmountCents: sess.finalChargeCents + addedChargeCents,
          updatedAt: new Date(),
        })
        .where(eq(bookings.id, sess.bookingId));

      await tx.insert(payments).values({
        bookingId: sess.bookingId,
        sessionId: sess.id,
        userProfileId: userProfile.id,
        locationId: sess.locationId,
        amountCents: addedChargeCents,
        currency: locRows[0].currency,
        provider: 'razorpay_test',
        providerReference: generateProviderReference(),
        paymentMethodLabel: 'Session Extension Charge (Pending Gateway Settlement)',
        status: 'pending',
      });

      return { status: 200 as const, session: updatedSess[0], addedChargeCents };
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }

    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'session_extended',
      entityType: 'parking_session',
      entityId: sessionId,
      metadata: { additionalMinutes, addedChargeCents: result.addedChargeCents },
    });

    return res.json({ session: result.session, addedChargeCents: result.addedChargeCents });
  } catch (error) {
    console.error('POST /api/sessions/:id/extend failed:', error);
    return res.status(500).json({ error: 'Unable to extend parking session.' });
  }
});

// Exit Confirmation — requires server-signed QR exit pass verification (no self-mark bypass)
userRouter.post('/sessions/:id/exit', async (req: AuthRequest, res) => {
  const sessionId = Number(req.params.id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) {
    return res.status(400).json({ error: 'Invalid session ID.' });
  }

  const parsed = qrActionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error:
        'A valid server-signed QR exit pass token (qrToken) is required to complete parking exit.',
    });
  }

  try {
    const result = await executeQrGateVerification({
      req,
      token: parsed.data.qrToken,
      expectedSessionId: sessionId,
      expectedPurpose: 'exit',
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error, code: result.code });
    }

    return res.json({
      session: result.session,
      booking: result.booking,
      actualDurationMinutes: result.actualDurationMinutes,
      overstayChargeCents: result.overstayChargeCents,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    if (error instanceof SecretConfigurationError) {
      return res.status(503).json({
        error: error.message,
        code: error.code,
        missingConfig: error.missingVars,
      });
    }
    console.error('POST /api/sessions/:id/exit failed:', error);
    return res.status(500).json({ error: 'Unable to complete parking exit.' });
  }
});

// Own Payment History
userRouter.get('/payments', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        payment: payments,
        bookingRef: bookings.bookingRef,
        locationName: parkingLocations.name,
      })
      .from(payments)
      .innerJoin(bookings, eq(payments.bookingId, bookings.id))
      .innerJoin(parkingLocations, eq(payments.locationId, parkingLocations.id))
      .where(eq(payments.userProfileId, req.profile!.id))
      .orderBy(desc(payments.createdAt));

    res.json({
      payments: rows.map((r) => ({
        ...r.payment,
        bookingRef: r.bookingRef,
        locationName: r.locationName,
      })),
    });
  } catch (error) {
    console.error('GET /api/payments failed:', error);
    res.status(500).json({ error: 'Unable to load payment records.' });
  }
});

// Own Support & Help Reports
userRouter.get('/support-reports', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(supportReports)
      .where(eq(supportReports.userProfileId, req.profile!.id))
      .orderBy(desc(supportReports.createdAt));

    res.json({ reports: rows });
  } catch (error) {
    console.error('GET /api/support-reports failed:', error);
    res.status(500).json({ error: 'Unable to load your support reports.' });
  }
});

userRouter.post('/support-reports', async (req: AuthRequest, res) => {
  const parsed = createSupportReportSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please complete all required support fields.' });
  }

  const userProfile = req.profile!;

  try {
    let verifiedBookingId: number | null = null;
    let bookingLocationId: number | null = null;
    if (parsed.data.bookingId) {
      const owned = await db
        .select({ id: bookings.id, locationId: bookings.locationId })
        .from(bookings)
        .where(and(eq(bookings.id, parsed.data.bookingId), eq(bookings.userProfileId, userProfile.id)))
        .limit(1);
      if (owned.length === 0) {
        return res.status(404).json({ error: 'Referenced booking was not found on your account.' });
      }
      verifiedBookingId = owned[0].id;
      bookingLocationId = owned[0].locationId;
    }

    let verifiedLocationId: number | null = null;
    if (parsed.data.locationId) {
      const locExists = await db
        .select({ id: parkingLocations.id })
        .from(parkingLocations)
        .where(eq(parkingLocations.id, parsed.data.locationId))
        .limit(1);
      if (locExists.length === 0) {
        return res.status(404).json({ error: 'Referenced parking location was not found.' });
      }
      verifiedLocationId = locExists[0].id;
    }

    // A ticket tied to a booking inherits that booking's facility, so the right
    // manager team sees it even when the customer did not pick a facility.
    const resolvedLocationId = verifiedLocationId ?? bookingLocationId;

    const inserted = await db
      .insert(supportReports)
      .values({
        reportRef: generateReportRef(),
        userProfileId: userProfile.id,
        locationId: resolvedLocationId,
        bookingId: verifiedBookingId,
        category: parsed.data.category,
        priority: parsed.data.priority,
        subject: parsed.data.subject,
        description: parsed.data.description,
        status: 'open',
      })
      .returning();

    res.status(201).json({ report: inserted[0] });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Failed to submit support report.', {
      foreignKeyMessage: 'Referenced booking or parking facility was not found.',
    });
    console.error('POST /api/support-reports failed:', extractPgCode(error) || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});
