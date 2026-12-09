import { Router } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  bookings,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  parkingZones,
  payments,
  qrGateEvents,
  vehicles,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { createNotification } from '../notify.ts';
import { generateProviderReference } from '../paymentCrypto.ts';
import { issueQrPassToken, verifyQrPassToken } from '../qrToken.ts';
import { SecretConfigurationError } from '../secrets.ts';

export const qrRouter = Router();
qrRouter.use(requireAuth);

const verifyQrSchema = z.object({
  token: z.string().min(20).max(2048),
  expectedLocationId: z.number().int().positive().optional(),
  expectedSlotId: z.number().int().positive().optional(),
  expectedPurpose: z.enum(['entry', 'exit']).optional(),
});

function isAuthorizedGateActor(
  req: AuthRequest,
  bookingOwnerId: number,
  bookingLocationId: number
): { authorized: boolean; actorType: 'customer_owner' | 'assigned_manager' | 'admin' | 'none' } {
  const profile = req.profile;
  if (!profile) return { authorized: false, actorType: 'none' };

  if (req.effectiveRole === 'admin' && profile.role === 'admin') {
    return { authorized: true, actorType: 'admin' };
  }
  if (
    req.effectiveRole === 'parking_manager' &&
    (req.assignedLocationIds || []).includes(bookingLocationId)
  ) {
    return { authorized: true, actorType: 'assigned_manager' };
  }
  if (profile.id === bookingOwnerId) {
    return { authorized: true, actorType: 'customer_owner' };
  }
  return { authorized: false, actorType: 'none' };
}

/**
 * Shared server-side QR gate verification & atomic state transition.
 * Used by POST /api/qr/verify as well as POST /api/bookings/:id/entry and POST /api/sessions/:id/exit.
 */
export async function executeQrGateVerification(params: {
  req: AuthRequest;
  token: string;
  expectedBookingId?: number;
  expectedSessionId?: number;
  expectedLocationId?: number;
  expectedSlotId?: number;
  expectedPurpose?: 'entry' | 'exit';
}) {
  const { req, token } = params;
  const userProfile = req.profile!;

  const verified = verifyQrPassToken(token);
  if (!verified.ok) {
    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'qr_verification_rejected',
      entityType: 'booking',
      entityId: params.expectedBookingId ?? 'unknown',
      metadata: {
        code: verified.code,
        reason: verified.error,
        expectedPurpose: params.expectedPurpose ?? null,
      },
    });
    return {
      status: 401 as const,
      code: verified.code,
      error: verified.error,
    };
  }

  const { claims } = verified;

  if (params.expectedPurpose && claims.purpose !== params.expectedPurpose) {
    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'qr_verification_rejected',
      entityType: 'booking',
      entityId: claims.bookingId,
      metadata: {
        code: 'PURPOSE_MISMATCH',
        jti: claims.jti,
        tokenPurpose: claims.purpose,
        expectedPurpose: params.expectedPurpose,
      },
    });
    return {
      status: 409 as const,
      code: 'PURPOSE_MISMATCH',
      error: `QR pass is issued for '${claims.purpose}' and cannot be used for '${params.expectedPurpose}'.`,
    };
  }
  if (params.expectedBookingId && claims.bookingId !== params.expectedBookingId) {
    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'qr_verification_rejected',
      entityType: 'booking',
      entityId: params.expectedBookingId,
      metadata: {
        code: 'BOOKING_MISMATCH',
        jti: claims.jti,
        claimsBookingId: claims.bookingId,
      },
    });
    return {
      status: 403 as const,
      code: 'BOOKING_MISMATCH',
      error: 'QR pass does not match the requested booking.',
    };
  }
  if (params.expectedLocationId && claims.locationId !== params.expectedLocationId) {
    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'qr_verification_rejected',
      entityType: 'booking',
      entityId: claims.bookingId,
      metadata: {
        code: 'LOCATION_MISMATCH',
        jti: claims.jti,
        claimsLocationId: claims.locationId,
        expectedLocationId: params.expectedLocationId,
      },
    });
    return {
      status: 403 as const,
      code: 'LOCATION_MISMATCH',
      error: 'QR pass belongs to a different parking facility.',
    };
  }
  if (params.expectedSlotId && claims.slotId !== params.expectedSlotId) {
    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'qr_verification_rejected',
      entityType: 'booking',
      entityId: claims.bookingId,
      metadata: {
        code: 'SLOT_MISMATCH',
        jti: claims.jti,
        claimsSlotId: claims.slotId,
        expectedSlotId: params.expectedSlotId,
      },
    });
    return {
      status: 403 as const,
      code: 'SLOT_MISMATCH',
      error: 'QR pass belongs to a different parking slot.',
    };
  }

  const txResult = await db.transaction(async (tx) => {
    // 1. Lock the booking row to prevent concurrent entry/exit race conditions
    await tx.execute(sql`SELECT id FROM bookings WHERE id = ${claims.bookingId} FOR UPDATE`);

    const bookingRows = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, claims.bookingId))
      .limit(1);

    if (bookingRows.length === 0) {
      return { status: 404 as const, code: 'BOOKING_NOT_FOUND', error: 'Booking not found.' };
    }

    const booking = bookingRows[0];

    // 2. Authorization check (owner, assigned facility manager, or platform admin)
    const authz = isAuthorizedGateActor(req, booking.userProfileId, booking.locationId);
    if (!authz.authorized) {
      return {
        status: 403 as const,
        code: 'UNAUTHORIZED_GATE_ACTOR',
        error: 'You are not authorized to verify gate access for this reservation.',
      };
    }

    // 3. Verify immutable booking/facility/slot bindings against live DB record
    if (
      booking.bookingRef !== claims.bookingRef ||
      booking.userProfileId !== claims.userProfileId ||
      booking.locationId !== claims.locationId ||
      booking.slotId !== claims.slotId
    ) {
      return {
        status: 403 as const,
        code: 'CLAIMS_MISMATCH',
        error: 'QR pass details no longer match the authoritative reservation record.',
      };
    }

    // 4. Prevent QR token replay using unique token_jti in qr_gate_events + audit_logs fallback
    const [gateReplay, auditReplay] = await Promise.all([
      tx
        .select({ id: qrGateEvents.id })
        .from(qrGateEvents)
        .where(eq(qrGateEvents.tokenJti, claims.jti))
        .limit(1),
      tx.execute(
        sql`SELECT id FROM audit_logs
            WHERE action IN ('qr_entry_verified', 'qr_exit_verified')
              AND entity_id = ${String(booking.id)}
              AND metadata_json LIKE ${`%"jti":"${claims.jti}"%`}
            LIMIT 1`
      ),
    ]);
    if (gateReplay.length > 0 || auditReplay.rows.length > 0) {
      return {
        status: 409 as const,
        code: 'TOKEN_REPLAYED',
        error: 'This QR pass token has already been used and cannot be replayed.',
      };
    }

    const now = new Date();

    if (claims.purpose === 'entry') {
      // Reject cancelled, unpaid, or non-confirmed bookings
      if (booking.status === 'cancelled') {
        return {
          status: 409 as const,
          code: 'BOOKING_CANCELLED',
          error: 'Cancelled bookings cannot be used for parking gate entry.',
        };
      }
      if (booking.paymentStatus !== 'paid') {
        return {
          status: 409 as const,
          code: 'PAYMENT_REQUIRED',
          error: 'Verified payment is required before gate entry can be granted.',
        };
      }
      if (booking.status !== 'confirmed') {
        return {
          status: 409 as const,
          code: 'DUPLICATE_OR_INVALID_ENTRY',
          error: `Entry cannot be recorded for booking with status '${booking.status}'.`,
        };
      }

      // Check that no session already exists for this booking (duplicate entry guard)
      const existingSession = await tx
        .select({ id: parkingSessions.id })
        .from(parkingSessions)
        .where(eq(parkingSessions.bookingId, booking.id))
        .limit(1);

      if (existingSession.length > 0) {
        return {
          status: 409 as const,
          code: 'DUPLICATE_ENTRY',
          error: 'Entry has already been recorded for this booking.',
        };
      }

      // Lock slot row before marking occupied & ensure slot is not under maintenance
      const lockedSlotRes = await tx.execute(
        sql`SELECT id, operational_status FROM parking_slots WHERE id = ${booking.slotId} FOR UPDATE`
      );
      const lockedSlot = lockedSlotRes.rows[0] as
        | { id: number; operational_status: string }
        | undefined;
      if (lockedSlot?.operational_status === 'maintenance') {
        return {
          status: 409 as const,
          code: 'SLOT_IN_MAINTENANCE',
          error: 'Assigned parking slot is currently under maintenance. Please contact facility operations.',
        };
      }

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
          entryMethod: authz.actorType === 'assigned_manager' ? 'manager_verify' : 'qr_pass',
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

      await tx.insert(qrGateEvents).values({
        tokenJti: claims.jti,
        purpose: 'entry',
        bookingId: booking.id,
        sessionId: sessionRows[0].id,
        locationId: booking.locationId,
        slotId: booking.slotId,
        verifiedByProfileId: userProfile.id,
        actorRole: req.effectiveRole || userProfile.role,
        issuedAt: new Date(claims.iat * 1000),
        expiresAt: new Date(claims.exp * 1000),
        verifiedAt: now,
      });

      await tx.insert(auditLogs).values({
        actorProfileId: userProfile.id,
        actorEmail: userProfile.email,
        actorRole: req.effectiveRole || userProfile.role,
        action: 'qr_entry_verified',
        entityType: 'booking',
        entityId: String(booking.id),
        metadataJson: JSON.stringify({
          jti: claims.jti,
          bookingRef: booking.bookingRef,
          sessionId: sessionRows[0].id,
          locationId: booking.locationId,
          slotId: booking.slotId,
          actorType: authz.actorType,
          entryTime: now.toISOString(),
        }),
      });

      return {
        status: 201 as const,
        action: 'entry' as const,
        booking: updatedBooking[0],
        session: sessionRows[0],
        actualDurationMinutes: 0,
        overstayChargeCents: 0,
      };
    }

    // EXIT VERIFICATION
    if (booking.status !== 'active') {
      return {
        status: 409 as const,
        code: 'INVALID_EXIT_STATE',
        error: `Exit requires an active parking session (current booking status: '${booking.status}').`,
      };
    }

    await tx.execute(
      sql`SELECT id FROM parking_sessions WHERE booking_id = ${booking.id} FOR UPDATE`
    );

    const sessionRows = await tx
      .select()
      .from(parkingSessions)
      .where(eq(parkingSessions.bookingId, booking.id))
      .limit(1);

    if (sessionRows.length === 0) {
      return {
        status: 404 as const,
        code: 'SESSION_NOT_FOUND',
        error: 'Active parking session not found for this booking.',
      };
    }

    const sess = sessionRows[0];
    if (params.expectedSessionId && sess.id !== params.expectedSessionId) {
      return {
        status: 403 as const,
        code: 'SESSION_MISMATCH',
        error: 'QR exit pass does not match the specified parking session.',
      };
    }
    if (sess.status !== 'active' || sess.exitTime !== null) {
      return {
        status: 409 as const,
        code: 'DUPLICATE_EXIT',
        error: 'Exit has already been recorded for this parking session.',
      };
    }

    const locRows = await tx
      .select()
      .from(parkingLocations)
      .where(eq(parkingLocations.id, sess.locationId))
      .limit(1);

    await tx.execute(sql`SELECT id FROM parking_slots WHERE id = ${sess.slotId} FOR UPDATE`);

    const actualDurationMinutes = Math.max(
      1,
      Math.ceil((now.getTime() - sess.entryTime.getTime()) / 60000)
    );
    const overstayMinutes = Math.max(
      0,
      Math.ceil((now.getTime() - sess.expectedExitTime.getTime()) / 60000) - 15
    );
    const overstayChargeCents =
      overstayMinutes > 0
        ? Math.round((Math.ceil(overstayMinutes / 30) * locRows[0].hourlyRateCents) / 2)
        : 0;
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

    const updatedBooking = await tx
      .update(bookings)
      .set({
        status: 'completed',
        totalAmountCents: finalChargeCents,
        updatedAt: now,
      })
      .where(eq(bookings.id, booking.id))
      .returning();

    await tx
      .update(parkingSlots)
      .set({ operationalStatus: 'available', updatedAt: now })
      .where(eq(parkingSlots.id, sess.slotId));

    // Record any overstay charge honestly as 'pending' until settled by payment gateway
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
        paymentMethodLabel: 'Overstay Balance Due (Pending Gateway Settlement)',
        status: 'pending',
      });
    }

    await tx.insert(qrGateEvents).values({
      tokenJti: claims.jti,
      purpose: 'exit',
      bookingId: booking.id,
      sessionId: sess.id,
      locationId: booking.locationId,
      slotId: booking.slotId,
      verifiedByProfileId: userProfile.id,
      actorRole: req.effectiveRole || userProfile.role,
      issuedAt: new Date(claims.iat * 1000),
      expiresAt: new Date(claims.exp * 1000),
      verifiedAt: now,
    });

    await tx.insert(auditLogs).values({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'qr_exit_verified',
      entityType: 'booking',
      entityId: String(booking.id),
      metadataJson: JSON.stringify({
        jti: claims.jti,
        bookingRef: booking.bookingRef,
        sessionId: sess.id,
        locationId: booking.locationId,
        slotId: booking.slotId,
        actorType: authz.actorType,
        exitTime: now.toISOString(),
        actualDurationMinutes,
        overstayChargeCents,
        finalChargeCents,
      }),
    });

    return {
      status: 200 as const,
      action: 'exit' as const,
      booking: updatedBooking[0],
      session: updatedSess[0],
      actualDurationMinutes,
      overstayChargeCents,
    };
  });

  // Entry/exit notifications to the booking owner, gated by the admin's
  // notification switches (category entry/exit) so those toggles are real.
  if ('action' in txResult && (txResult.action === 'entry' || txResult.action === 'exit')) {
    const isEntry = txResult.action === 'entry';
    await createNotification({
      recipientProfileId: txResult.booking.userProfileId,
      category: isEntry ? 'entry' : 'exit',
      title: isEntry
        ? `Entry recorded · ${txResult.booking.bookingRef}`
        : `Exit recorded · ${txResult.booking.bookingRef}`,
      body: isEntry
        ? 'Your parking session has started. Present your exit pass before leaving.'
        : `Your parking session has ended.${
            txResult.overstayChargeCents > 0
              ? ` An overstay balance of ${(txResult.overstayChargeCents / 100).toFixed(2)} applies.`
              : ''
          }`,
      entityType: 'booking',
      entityId: txResult.booking.id,
      dedupe: true,
    });
  }

  if ('error' in txResult) {
    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'qr_verification_rejected',
      entityType: 'booking',
      entityId: claims.bookingId,
      metadata: {
        code: txResult.code,
        reason: txResult.error,
        jti: claims.jti,
        purpose: claims.purpose,
      },
    });
  }

  return txResult;
}

// 1. Issue a server-signed QR pass for an eligible owned booking
qrRouter.get('/bookings/:id/qr-pass', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }

  const rawPurpose = String(req.query.purpose || 'entry').trim().toLowerCase();
  if (rawPurpose !== 'entry' && rawPurpose !== 'exit') {
    return res.status(400).json({ error: "QR pass purpose must be 'entry' or 'exit'." });
  }

  try {
    const rows = await db
      .select({
        booking: bookings,
        locationCode: parkingLocations.code,
        locationName: parkingLocations.name,
        slotCode: parkingSlots.slotCode,
        floor: parkingZones.floor,
        plateNumber: vehicles.plateNumber,
      })
      .from(bookings)
      .innerJoin(parkingLocations, eq(bookings.locationId, parkingLocations.id))
      .innerJoin(parkingSlots, eq(bookings.slotId, parkingSlots.id))
      .innerJoin(parkingZones, eq(parkingSlots.zoneId, parkingZones.id))
      .innerJoin(vehicles, eq(bookings.vehicleId, vehicles.id))
      .where(and(eq(bookings.id, bookingId), eq(bookings.userProfileId, req.profile!.id)))
      .limit(1);

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    const row = rows[0];
    const booking = row.booking;

    if (rawPurpose === 'entry') {
      if (booking.status === 'cancelled') {
        return res.status(409).json({ error: 'Cancelled bookings cannot generate an entry pass.' });
      }
      if (booking.paymentStatus !== 'paid') {
        return res
          .status(409)
          .json({ error: 'Complete verified payment before generating a gate entry pass.' });
      }
      if (booking.status !== 'confirmed') {
        return res.status(409).json({
          error: `Entry QR pass is only available for confirmed reservations (current status: ${booking.status}).`,
        });
      }
    } else {
      if (booking.status !== 'active') {
        return res.status(409).json({
          error: `Exit QR pass is only available during an active parking session (current status: ${booking.status}).`,
        });
      }
    }

    // Short-lived signed token (15 minutes TTL) so stale screenshots cannot be reused indefinitely
    const issued = issueQrPassToken({
      purpose: rawPurpose,
      bookingId: booking.id,
      bookingRef: booking.bookingRef,
      userProfileId: booking.userProfileId,
      locationId: booking.locationId,
      locationCode: row.locationCode,
      slotId: booking.slotId,
      slotCode: row.slotCode,
      plateNumber: row.plateNumber,
      ttlSeconds: 900,
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.effectiveRole || req.profile!.role,
      action: 'qr_pass_issued',
      entityType: 'booking',
      entityId: booking.id,
      metadata: {
        jti: issued.claims.jti,
        purpose: rawPurpose,
        bookingRef: booking.bookingRef,
        expiresAt: issued.expiresAt,
      },
    });

    return res.json({
      token: issued.token,
      purpose: rawPurpose,
      issuedAt: issued.issuedAt,
      expiresAt: issued.expiresAt,
      bookingRef: booking.bookingRef,
      locationName: row.locationName,
      locationCode: row.locationCode,
      slotCode: row.slotCode,
      floor: row.floor,
      plateNumber: row.plateNumber,
      verificationNote:
        'Server-signed HMAC-SHA256 gate token. Present at entry/exit scanner or verify via Slotix gate API.',
    });
  } catch (error) {
    if (error instanceof SecretConfigurationError) {
      return res.status(503).json({
        error: error.message,
        code: error.code,
        missingConfig: error.missingVars,
      });
    }
    const mapped = mapDatabaseError(error, 'Unable to issue signed QR pass.');
    console.error('GET /api/bookings/:id/qr-pass failed:', mapped.pgCode || error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// 2. Server-side QR token verification & entry/exit execution
qrRouter.post('/qr/verify', async (req: AuthRequest, res) => {
  const parsed = verifyQrSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid QR verification request payload.' });
  }

  try {
    const result = await executeQrGateVerification({
      req,
      token: parsed.data.token,
      expectedLocationId: parsed.data.expectedLocationId,
      expectedSlotId: parsed.data.expectedSlotId,
      expectedPurpose: parsed.data.expectedPurpose,
    });

    if ('error' in result) {
      return res.status(result.status).json({ error: result.error, code: result.code });
    }

    return res.status(result.status).json({
      verified: true,
      action: result.action,
      booking: result.booking,
      session: result.session,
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
    const mapped = mapDatabaseError(error, 'Unable to verify QR gate pass.');
    console.error('POST /api/qr/verify failed:', mapped.pgCode || error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// 3. Auditable entry/exit history for a booking (owner, assigned manager, or admin)
qrRouter.get('/bookings/:id/gate-history', async (req: AuthRequest, res) => {
  const bookingId = Number(req.params.id);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ error: 'Invalid booking ID.' });
  }

  try {
    const found = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .limit(1);

    if (found.length === 0) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    const booking = found[0];
    const authz = isAuthorizedGateActor(req, booking.userProfileId, booking.locationId);
    if (!authz.authorized) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    const [sessionRows, events] = await Promise.all([
      db
        .select()
        .from(parkingSessions)
        .where(eq(parkingSessions.bookingId, booking.id))
        .limit(1),
      db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entityType, 'booking'),
            eq(auditLogs.entityId, String(booking.id)),
            inArray(auditLogs.action, [
              'qr_pass_issued',
              'qr_entry_verified',
              'qr_exit_verified',
            ])
          )
        )
        .orderBy(desc(auditLogs.createdAt))
        .limit(50),
    ]);

    return res.json({
      bookingId: booking.id,
      bookingRef: booking.bookingRef,
      session: sessionRows[0] || null,
      events,
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to load gate entry/exit history.');
    console.error('GET /api/bookings/:id/gate-history failed:', mapped.pgCode || error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});
