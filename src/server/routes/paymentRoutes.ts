import crypto from 'crypto';
import { type Request, type Response, Router } from 'express';
import { and, eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  bookings,
  parkingSlots,
  payments,
  paymentWebhookEvents,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import {
  captureRazorpayPayment,
  createRazorpayOrder,
  fetchRazorpayPayment,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
} from '../razorpay.ts';
import {
  getRazorpayOrderSecrets,
  getSecretReadiness,
  SecretConfigurationError,
} from '../secrets.ts';

export const paymentUserRouter = Router();
paymentUserRouter.use(requireAuth);

export const paymentWebhookRouter = Router();

const createOrderSchema = z.object({
  bookingId: z.number().int().positive(),
  paymentId: z.number().int().positive().optional(),
});

const verifyRazorpaySchema = z.object({
  bookingId: z.number().int().positive(),
  razorpayOrderId: z.string().trim().regex(/^order_[A-Za-z0-9]+$/, 'Invalid Razorpay order ID.'),
  razorpayPaymentId: z
    .string()
    .trim()
    .regex(/^pay_[A-Za-z0-9]+$/, 'Invalid Razorpay payment ID.'),
  razorpaySignature: z.string().trim().min(32).max(128),
});

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

// 1. Public gateway readiness metadata (returns public rzp_* Key ID only; NEVER secrets)
paymentUserRouter.get('/config', (_req: AuthRequest, res) => {
  const readiness = getSecretReadiness();
  let publicKeyId: string | null = null;
  if (readiness.razorpayConfigured) {
    try {
      publicKeyId = getRazorpayOrderSecrets().keyId;
    } catch {
      publicKeyId = null;
    }
  }

  return res.json({
    gateway: 'razorpay',
    configured: readiness.razorpayConfigured,
    mode: readiness.razorpayMode,
    webhookConfigured: readiness.razorpayWebhookConfigured,
    publicKeyId,
    missingConfig: readiness.missingRequiredForProduction.filter((v) =>
      v.startsWith('RAZORPAY_')
    ),
  });
});

// 2. Create (or retrieve idempotently) a Razorpay Test Mode order for an owned pending payment
paymentUserRouter.post('/razorpay/order', async (req: AuthRequest, res) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid bookingId is required.' });
  }

  const userProfile = req.profile!;
  const { bookingId, paymentId } = parsed.data;

  try {
    // Enforce Test Mode / configured server secrets up front (fails closed with HTTP 503 if unconfigured)
    const secrets = getRazorpayOrderSecrets();

    // Load the booking first, then resolve its payment rows. A booking and the
    // payment row that settles it can legitimately belong to different profiles
    // (for example the driver pays a reservation booked by the account owner),
    // so ownership is authorised explicitly below instead of filtering both
    // tables by the current profile — which used to surface a false
    // "Booking not found." for valid payments.
    const bookingRows = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .limit(1);

    if (bookingRows.length === 0) {
      return res.status(404).json({
        code: 'BOOKING_NOT_FOUND',
        error: 'We could not find that reservation. Please refresh your bookings and try again.',
      });
    }
    const booking = bookingRows[0];

    const existingPayments = await db
      .select()
      .from(payments)
      .where(eq(payments.bookingId, booking.id))
      .limit(20);

    if (existingPayments.length === 0) {
      return res.status(404).json({
        code: 'PAYMENT_NOT_FOUND',
        error: 'No payment is pending for this reservation.',
      });
    }

    const payment =
      (paymentId ? existingPayments.find((p) => p.id === paymentId) : undefined) ??
      existingPayments.find((p) => p.sessionId === null && p.status !== 'verified') ??
      existingPayments.find((p) => p.status === 'pending' || p.status === 'failed') ??
      existingPayments[0];

    if (!payment) {
      return res.status(404).json({
        code: 'PAYMENT_NOT_FOUND',
        error: 'No payment is pending for this reservation.',
      });
    }

    const ownsBooking = booking.userProfileId === userProfile.id;
    const ownsPayment = payment.userProfileId === userProfile.id;
    if (!ownsBooking && !ownsPayment) {
      return res.status(403).json({
        code: 'NOT_AUTHORIZED',
        error: 'This reservation does not belong to your account.',
      });
    }

    if (payment.status === 'verified' || payment.status === 'refunded' || payment.status === 'refund_pending') {
      return res.status(409).json({
        error: `Payment has already reached terminal state '${payment.status}'.`,
      });
    }

    if (!payment.sessionId) {
      if (booking.status !== 'pending_payment' || booking.paymentStatus === 'paid') {
        return res.status(409).json({
          code: 'BOOKING_NOT_PAYABLE',
          error: `This reservation is no longer awaiting payment. Current status: ${booking.status}.`,
        });
      }
    } else if (booking.status === 'cancelled') {
      return res.status(409).json({
        error: `Cannot settle balance for cancelled booking ${booking.bookingRef}.`,
      });
    }

    // Reuse existing Razorpay order ID idempotently only if still pending in the same gateway mode
    const existingOrderId =
      payment.gatewayOrderId ||
      (payment.providerReference.startsWith('order_') ? payment.providerReference : null);
    if (
      payment.status === 'pending' &&
      payment.provider === (secrets.mode === 'live' ? 'razorpay_live' : 'razorpay_test') &&
      existingOrderId
    ) {
      return res.json({
        reused: true,
        order: {
          bookingId: booking.id,
          bookingRef: booking.bookingRef,
          paymentId: payment.id,
          razorpayOrderId: existingOrderId,
          razorpayKeyId: secrets.keyId,
          amountCents: payment.amountCents,
          currency: payment.currency,
          mode: secrets.mode,
        },
      });
    }

    // Create authoritative order with Razorpay API using DB-calculated payment.amountCents
    const { order, publicKeyId, mode } = await createRazorpayOrder({
      amountSubunits: payment.amountCents,
      currency: payment.currency,
      receipt: payment.sessionId ? `${booking.bookingRef}-BAL-${payment.id}` : booking.bookingRef,
      notes: {
        bookingId: String(booking.id),
        bookingRef: booking.bookingRef,
        paymentId: String(payment.id),
        userProfileId: String(userProfile.id),
        locationId: String(booking.locationId),
      },
    });

    await db.transaction(async (tx) => {
      await tx
        .update(payments)
        .set({
          provider: mode === 'live' ? 'razorpay_live' : 'razorpay_test',
          providerReference: order.id,
          gatewayOrderId: order.id,
          gatewayMode: mode,
          status: 'pending',
          paymentMethodLabel: `Razorpay Order (${mode === 'live' ? 'Live' : 'Test Mode'})`,
        })
        .where(eq(payments.id, payment.id));

      if (!payment.sessionId && booking.status === 'pending_payment' && booking.paymentStatus === 'failed') {
        await tx
          .update(bookings)
          .set({ paymentStatus: 'pending', updatedAt: new Date() })
          .where(eq(bookings.id, booking.id));
      }
    });

    await writeAuditLog({
      actorProfileId: userProfile.id,
      actorEmail: userProfile.email,
      actorRole: req.effectiveRole || userProfile.role,
      action: 'razorpay_order_created',
      entityType: 'payment',
      entityId: payment.id,
      metadata: {
        bookingId: booking.id,
        bookingRef: booking.bookingRef,
        paymentId: payment.id,
        razorpayOrderId: order.id,
        amountCents: payment.amountCents,
        currency: payment.currency,
        mode,
      },
    });

    return res.status(201).json({
      reused: false,
      order: {
        bookingId: booking.id,
        bookingRef: booking.bookingRef,
        paymentId: payment.id,
        razorpayOrderId: order.id,
        razorpayKeyId: publicKeyId,
        amountCents: payment.amountCents,
        currency: payment.currency,
        mode,
      },
    });
  } catch (error) {
    if (error instanceof SecretConfigurationError) {
      return res.status(503).json({
        error: error.message,
        code: error.code,
        missingConfig: error.missingVars,
      });
    }
    console.error('POST /api/payments/razorpay/order failed:', error);
    return res.status(502).json({
      error:
        error instanceof Error ? error.message : 'Unable to create Razorpay payment order.',
    });
  }
});

// 3. Official Razorpay checkout verification (signature + server-side Razorpay payment fetch & capture)
export async function handleRazorpayCheckoutVerify(req: AuthRequest, res: Response) {
  const parsed = verifyRazorpaySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error:
        'Valid Razorpay verification fields (bookingId, razorpayOrderId, razorpayPaymentId, razorpaySignature) are required. Legacy client HMAC payloads are not accepted.',
      details: parsed.error.flatten(),
    });
  }

  const { bookingId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = parsed.data;
  const userProfile = req.profile!;

  try {
    const { mode } = getRazorpayOrderSecrets();

    // 1. Verify official Razorpay checkout signature first (fails closed with 503 if unconfigured)
    const sigValid = verifyRazorpayCheckoutSignature({
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    });

    if (!sigValid) {
      await writeAuditLog({
        actorProfileId: userProfile.id,
        actorEmail: userProfile.email,
        actorRole: req.effectiveRole || userProfile.role,
        action: 'razorpay_signature_rejected',
        entityType: 'booking',
        entityId: bookingId,
        metadata: { razorpayOrderId, razorpayPaymentId },
      });
      return res.status(403).json({
        code: 'INVALID_SIGNATURE',
        error: 'Razorpay payment signature verification failed.',
      });
    }

    // 2. Verify ownership & matching DB payment/booking BEFORE modifying gateway state.
    // The booking owner and the payer can differ; either relationship authorises
    // settlement, but an unrelated profile can never confirm someone else's order.
    const ownedBookings = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .limit(1);

    if (ownedBookings.length === 0) {
      return res.status(404).json({
        code: 'BOOKING_NOT_FOUND',
        error: 'We could not find that reservation. Please refresh your bookings and try again.',
      });
    }
    const ownedBooking = ownedBookings[0];

    const matchingPayments = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.bookingId, ownedBooking.id),
          or(
            eq(payments.providerReference, razorpayOrderId),
            eq(payments.gatewayOrderId, razorpayOrderId)
          )
        )
      )
      .limit(1);

    if (matchingPayments.length === 0) {
      return res.status(404).json({
        error: 'No matching Razorpay order exists for this booking on your account.',
      });
    }
    const targetPayment = matchingPayments[0];

    if (
      ownedBooking.userProfileId !== userProfile.id &&
      targetPayment.userProfileId !== userProfile.id
    ) {
      return res.status(403).json({
        code: 'NOT_AUTHORIZED',
        error: 'This reservation does not belong to your account.',
      });
    }

    // Idempotent shortcut if already verified
    if (targetPayment.status === 'verified') {
      return res.json({
        booking: ownedBooking,
        payment: targetPayment,
        idempotent: true,
        gateway: {
          provider: mode === 'live' ? 'razorpay_live' : 'razorpay_test',
          mode,
          razorpayOrderId,
          razorpayPaymentId: targetPayment.gatewayPaymentId || razorpayPaymentId,
        },
      });
    }

    if (!targetPayment.sessionId && ownedBooking.status !== 'pending_payment') {
      return res.status(409).json({
        error: `Cannot confirm payment for a booking with status '${ownedBooking.status}'.`,
      });
    }

    // 3. Verify authoritative payment status directly with Razorpay server API
    let gatewayPayment = await fetchRazorpayPayment(razorpayPaymentId);
    if (gatewayPayment.order_id !== razorpayOrderId) {
      await writeAuditLog({
        actorProfileId: userProfile.id,
        actorEmail: userProfile.email,
        actorRole: req.effectiveRole || userProfile.role,
        action: 'razorpay_order_mismatch',
        entityType: 'booking',
        entityId: ownedBooking.id,
        metadata: {
          expectedOrderId: razorpayOrderId,
          gatewayOrderId: gatewayPayment.order_id,
          razorpayPaymentId,
        },
      });
      return res.status(403).json({
        code: 'ORDER_MISMATCH',
        error: 'Razorpay payment does not belong to the specified order.',
      });
    }

    // Amount & currency match check against authoritative DB amount BEFORE capturing/confirming
    if (
      gatewayPayment.amount !== targetPayment.amountCents ||
      gatewayPayment.currency.toUpperCase() !== targetPayment.currency.toUpperCase()
    ) {
      await writeAuditLog({
        actorProfileId: userProfile.id,
        actorEmail: userProfile.email,
        actorRole: req.effectiveRole || userProfile.role,
        action: 'razorpay_amount_currency_mismatch',
        entityType: 'booking',
        entityId: ownedBooking.id,
        metadata: {
          expectedAmountCents: targetPayment.amountCents,
          gatewayAmountCents: gatewayPayment.amount,
          expectedCurrency: targetPayment.currency,
          gatewayCurrency: gatewayPayment.currency,
          razorpayPaymentId,
        },
      });
      return res.status(409).json({
        code: 'AMOUNT_OR_CURRENCY_MISMATCH',
        error: 'Gateway payment amount or currency does not match the booking total.',
      });
    }

    // Handle failed / pending / authorized / captured statuses truthfully
    if (gatewayPayment.status === 'failed') {
      await db.transaction(async (tx) => {
        await tx
          .update(payments)
          .set({
            status: 'failed',
            gatewayOrderId: razorpayOrderId,
            gatewayPaymentId: razorpayPaymentId,
            gatewayMode: mode,
            paymentMethodLabel: `Razorpay Failed · ${razorpayPaymentId}`,
          })
          .where(eq(payments.id, targetPayment.id));

        if (!targetPayment.sessionId && ownedBooking.status === 'pending_payment') {
          await tx
            .update(bookings)
            .set({ paymentStatus: 'failed', updatedAt: new Date() })
            .where(eq(bookings.id, ownedBooking.id));
        }

        await tx.insert(auditLogs).values({
          actorProfileId: userProfile.id,
          actorEmail: userProfile.email,
          actorRole: req.effectiveRole || userProfile.role,
          action: 'razorpay_payment_failed',
          entityType: 'booking',
          entityId: String(ownedBooking.id),
          metadataJson: JSON.stringify({
            paymentId: targetPayment.id,
            razorpayOrderId,
            razorpayPaymentId,
            reason: gatewayPayment.error_description || gatewayPayment.error_code || 'payment_failed',
          }),
        });
      });

      return res.status(409).json({
        code: 'PAYMENT_FAILED',
        paymentStatus: 'failed',
        error:
          gatewayPayment.error_description ||
          'Razorpay reports that this payment failed. Reservation remains unconfirmed.',
      });
    }

    if (gatewayPayment.status === 'created') {
      return res.status(409).json({
        code: 'PAYMENT_PENDING',
        paymentStatus: 'pending',
        error: 'Razorpay payment is still pending completion and has not been settled.',
      });
    }

    if (gatewayPayment.status === 'refunded') {
      return res.status(409).json({
        code: 'PAYMENT_REFUNDED',
        paymentStatus: 'refunded',
        error: 'Razorpay reports this payment has already been refunded.',
      });
    }

    if (gatewayPayment.status === 'authorized') {
      try {
        gatewayPayment = await captureRazorpayPayment({
          razorpayPaymentId,
          amountSubunits: targetPayment.amountCents,
          currency: targetPayment.currency,
        });
      } catch (capErr) {
        await writeAuditLog({
          actorProfileId: userProfile.id,
          actorEmail: userProfile.email,
          actorRole: req.effectiveRole || userProfile.role,
          action: 'razorpay_capture_failed',
          entityType: 'booking',
          entityId: ownedBooking.id,
          metadata: {
            paymentId: targetPayment.id,
            razorpayOrderId,
            razorpayPaymentId,
            reason: capErr instanceof Error ? capErr.message : 'capture_failed',
          },
        });
        return res.status(409).json({
          code: 'PAYMENT_NOT_CAPTURED',
          paymentStatus: 'pending',
          error:
            capErr instanceof Error
              ? capErr.message
              : 'Razorpay authorized payment could not be captured.',
        });
      }
    }

    if (gatewayPayment.status !== 'captured') {
      return res.status(409).json({
        code: 'PAYMENT_NOT_CAPTURED',
        paymentStatus: 'pending',
        error: `Razorpay reports payment status '${gatewayPayment.status}'. Payment is not captured.`,
      });
    }

    // 4. Transactionally confirm payment & booking with row locks and replay/duplicate guards
    const txResult = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM bookings WHERE id = ${bookingId} FOR UPDATE`
      );

      const bookingRows = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);

      if (bookingRows.length === 0) {
        return {
          status: 404 as const,
          error: 'We could not find that reservation. Please refresh your bookings and try again.',
        };
      }
      const booking = bookingRows[0];

      // Ensure this Razorpay payment ID has not already been bound to a different booking
      const [existingByGatewayId, reusedPayAudit] = await Promise.all([
        tx
          .select({ bookingId: payments.bookingId })
          .from(payments)
          .where(eq(payments.gatewayPaymentId, razorpayPaymentId))
          .limit(1),
        tx.execute(
          sql`SELECT entity_id FROM audit_logs
              WHERE action IN ('razorpay_payment_verified', 'razorpay_webhook_payment_captured')
                AND metadata_json LIKE ${`%"razorpayPaymentId":"${razorpayPaymentId}"%`}
              LIMIT 1`
        ),
      ]);
      if (
        (existingByGatewayId.length > 0 && existingByGatewayId[0].bookingId !== booking.id) ||
        (reusedPayAudit.rows.length > 0 &&
          String((reusedPayAudit.rows[0] as { entity_id: string }).entity_id) !== String(booking.id))
      ) {
        return {
          status: 409 as const,
          error: 'This Razorpay payment ID is already associated with another reservation.',
        };
      }

      const paymentRows = await tx
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.bookingId, booking.id),
            or(
              eq(payments.providerReference, razorpayOrderId),
              eq(payments.gatewayOrderId, razorpayOrderId)
            )
          )
        )
        .limit(1);

      if (paymentRows.length === 0) {
        return {
          status: 404 as const,
          error: 'No matching Razorpay order exists for this booking on your account.',
        };
      }

      const payment = paymentRows[0];

      // Idempotent duplicate verification handling
      if (payment.status === 'verified') {
        return { status: 200 as const, idempotent: true, booking, payment };
      }

      if (!payment.sessionId && booking.status !== 'pending_payment') {
        return {
          status: 409 as const,
          error: `Cannot confirm payment for a booking with status '${booking.status}'.`,
        };
      }

      // Amount & currency match re-check inside lock
      if (
        gatewayPayment.amount !== payment.amountCents ||
        gatewayPayment.currency.toUpperCase() !== payment.currency.toUpperCase()
      ) {
        return {
          status: 409 as const,
          error: 'Gateway payment amount or currency does not match the booking total.',
        };
      }

      const now = new Date();
      const modeLabel = mode === 'live' ? 'Live' : 'Test';
      const methodSummary = gatewayPayment.method
        ? `Razorpay ${modeLabel} (${gatewayPayment.method.toUpperCase()}) · ${razorpayPaymentId}`
        : `Razorpay ${modeLabel} · ${razorpayPaymentId}`;

      const updatedPayment = await tx
        .update(payments)
        .set({
          status: 'verified',
          gatewayOrderId: razorpayOrderId,
          gatewayPaymentId: razorpayPaymentId,
          gatewayMode: mode,
          paymentMethodLabel: methodSummary,
          verifiedAt: now,
        })
        .where(eq(payments.id, payment.id))
        .returning();

      let finalBooking = booking;
      if (!payment.sessionId) {
        const updatedBooking = await tx
          .update(bookings)
          .set({
            status: 'confirmed',
            paymentStatus: 'paid',
            updatedAt: now,
          })
          .where(eq(bookings.id, booking.id))
          .returning();
        finalBooking = updatedBooking[0] ?? booking;

        if (booking.startTime.getTime() - now.getTime() <= 20 * 60 * 1000) {
          await tx
            .update(parkingSlots)
            .set({ operationalStatus: 'reserved', updatedAt: now })
            .where(eq(parkingSlots.id, booking.slotId));
        }
      }

      await tx.insert(auditLogs).values({
        actorProfileId: userProfile.id,
        actorEmail: userProfile.email,
        actorRole: req.effectiveRole || userProfile.role,
        action: 'razorpay_payment_verified',
        entityType: 'booking',
        entityId: String(booking.id),
        metadataJson: JSON.stringify({
          paymentId: payment.id,
          bookingRef: booking.bookingRef,
          razorpayOrderId,
          razorpayPaymentId,
          gatewayStatus: gatewayPayment.status,
          amountCents: payment.amountCents,
          currency: payment.currency,
          mode,
        }),
      });

      return {
        status: 200 as const,
        idempotent: false,
        booking: finalBooking,
        payment: updatedPayment[0],
      };
    });

    if ('error' in txResult) {
      return res.status(txResult.status).json({ error: txResult.error });
    }

    return res.json({
      booking: txResult.booking,
      payment: txResult.payment,
      idempotent: txResult.idempotent,
      gateway: {
        provider: mode === 'live' ? 'razorpay_live' : 'razorpay_test',
        mode,
        razorpayOrderId,
        razorpayPaymentId,
      },
    });
  } catch (error) {
    if (error instanceof SecretConfigurationError) {
      return res.status(503).json({
        error: error.message,
        code: error.code,
        missingConfig: error.missingVars,
      });
    }
    console.error('POST /api/payments/razorpay/verify failed:', error);
    return res.status(502).json({
      error: error instanceof Error ? error.message : 'Razorpay payment verification failed.',
    });
  }
}

paymentUserRouter.post('/razorpay/verify', handleRazorpayCheckoutVerify);
paymentUserRouter.post('/verify', handleRazorpayCheckoutVerify);

// 4. Official Razorpay Server-to-Server Webhook Receiver (verified by X-Razorpay-Signature over raw body)
paymentWebhookRouter.post('/razorpay', async (req: RawBodyRequest, res) => {
  const providedSignature = String(req.headers['x-razorpay-signature'] || '').trim();
  const eventId = String(req.headers['x-razorpay-event-id'] || '').trim();

  if (!req.rawBody || req.rawBody.length === 0) {
    return res.status(400).json({ error: 'Empty webhook payload.' });
  }

  try {
    const valid = verifyRazorpayWebhookSignature(req.rawBody, providedSignature);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid Razorpay webhook signature.' });
    }
  } catch (error) {
    if (error instanceof SecretConfigurationError) {
      return res.status(503).json({
        error: error.message,
        code: error.code,
        missingConfig: error.missingVars,
      });
    }
    return res.status(500).json({ error: 'Webhook verification error.' });
  }

  const body = req.body as {
    event?: string;
    payload?: {
      payment?: {
        entity?: {
          id?: string;
          order_id?: string;
          amount?: number;
          currency?: string;
          status?: string;
          method?: string;
          error_description?: string;
        };
      };
      refund?: {
        entity?: {
          id?: string;
          payment_id?: string;
          amount?: number;
          status?: string;
        };
      };
    };
  };

  const eventType = String(body?.event || '');
  const paymentEntity = body?.payload?.payment?.entity;
  const refundEntity = body?.payload?.refund?.entity;
  const payloadHash = crypto.createHash('sha256').update(req.rawBody).digest('hex');

  try {
    // Idempotency check by x-razorpay-event-id header using indexed payment_webhook_events table
    if (eventId) {
      const priorEvent = await db
        .select({ id: paymentWebhookEvents.id })
        .from(paymentWebhookEvents)
        .where(eq(paymentWebhookEvents.eventId, eventId))
        .limit(1);
      if (priorEvent.length > 0) {
        return res.status(200).json({
          received: true,
          idempotent: true,
          eventId,
          eventType,
        });
      }
    }

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const orderId = paymentEntity?.order_id;
      const razorpayPaymentId = paymentEntity?.id;
      if (!orderId || !razorpayPaymentId) {
        return res.status(200).json({ received: true, ignored: true, reason: 'missing_order_id' });
      }

      const result = await db.transaction(async (tx) => {
        const payRows = await tx
          .select()
          .from(payments)
          .where(
            or(eq(payments.providerReference, orderId), eq(payments.gatewayOrderId, orderId))
          )
          .limit(1);

        if (payRows.length === 0) {
          return { found: false as const };
        }
        const payment = payRows[0];

        await tx.execute(sql`SELECT id FROM bookings WHERE id = ${payment.bookingId} FOR UPDATE`);
        const bkRows = await tx
          .select()
          .from(bookings)
          .where(eq(bookings.id, payment.bookingId))
          .limit(1);
        const booking = bkRows[0];

        // Prevent the same Razorpay payment ID from being applied to another booking
        const existingGatewayRows = await tx
          .select({ bookingId: payments.bookingId })
          .from(payments)
          .where(eq(payments.gatewayPaymentId, razorpayPaymentId))
          .limit(1);
        if (
          existingGatewayRows.length > 0 &&
          existingGatewayRows[0].bookingId !== payment.bookingId
        ) {
          return {
            found: true as const,
            duplicateGatewayPayment: true as const,
            bookingId: payment.bookingId,
          };
        }

        // Idempotent: already verified
        if (payment.status === 'verified') {
          if (eventId) {
            await tx
              .insert(paymentWebhookEvents)
              .values({
                provider: 'razorpay',
                eventId,
                eventType,
                gatewayOrderId: orderId,
                gatewayPaymentId: razorpayPaymentId,
                bookingId: payment.bookingId,
                processingStatus: 'duplicate_ignored',
                payloadHash,
              })
              .onConflictDoNothing({ target: paymentWebhookEvents.eventId });
          }
          return { found: true as const, idempotent: true as const, bookingId: payment.bookingId };
        }

        // Amount & currency match validation
        const amountMismatch =
          typeof paymentEntity?.amount === 'number' && paymentEntity.amount !== payment.amountCents;
        const currencyMismatch =
          typeof paymentEntity?.currency === 'string' &&
          paymentEntity.currency.toUpperCase() !== payment.currency.toUpperCase();
        if (amountMismatch || currencyMismatch) {
          if (eventId) {
            await tx
              .insert(paymentWebhookEvents)
              .values({
                provider: 'razorpay',
                eventId,
                eventType,
                gatewayOrderId: orderId,
                gatewayPaymentId: razorpayPaymentId,
                bookingId: payment.bookingId,
                processingStatus: 'mismatch_rejected',
                payloadHash,
              })
              .onConflictDoNothing({ target: paymentWebhookEvents.eventId });
          }
          await tx.insert(auditLogs).values({
            actorEmail: 'webhook:razorpay',
            actorRole: 'integration',
            action: 'razorpay_webhook_mismatch',
            entityType: 'booking',
            entityId: String(payment.bookingId),
            metadataJson: JSON.stringify({
              webhookEventId: eventId || null,
              razorpayOrderId: orderId,
              razorpayPaymentId,
              expectedAmountCents: payment.amountCents,
              webhookAmount: paymentEntity?.amount ?? null,
              expectedCurrency: payment.currency,
              webhookCurrency: paymentEntity?.currency ?? null,
            }),
          });
          return { found: true as const, mismatch: true as const, bookingId: payment.bookingId };
        }

        const now = new Date();

        // Guard against capturing a booking that was already cancelled
        if (booking && booking.status === 'cancelled') {
          await tx
            .update(payments)
            .set({
              status: 'refund_pending',
              gatewayOrderId: orderId,
              gatewayPaymentId: razorpayPaymentId,
              paymentMethodLabel: `Razorpay Captured After Cancel · ${razorpayPaymentId}`,
            })
            .where(eq(payments.id, payment.id));

          await tx
            .update(bookings)
            .set({ paymentStatus: 'refund_pending', updatedAt: now })
            .where(eq(bookings.id, booking.id));

          if (eventId) {
            await tx
              .insert(paymentWebhookEvents)
              .values({
                provider: 'razorpay',
                eventId,
                eventType,
                gatewayOrderId: orderId,
                gatewayPaymentId: razorpayPaymentId,
                bookingId: payment.bookingId,
                processingStatus: 'captured_after_cancel',
                payloadHash,
              })
              .onConflictDoNothing({ target: paymentWebhookEvents.eventId });
          }

          await tx.insert(auditLogs).values({
            actorEmail: 'webhook:razorpay',
            actorRole: 'integration',
            action: 'razorpay_webhook_captured_after_cancel',
            entityType: 'booking',
            entityId: String(payment.bookingId),
            metadataJson: JSON.stringify({
              webhookEventId: eventId || null,
              eventType,
              razorpayOrderId: orderId,
              razorpayPaymentId,
              amountCents: payment.amountCents,
            }),
          });

          return {
            found: true as const,
            idempotent: false as const,
            capturedAfterCancel: true as const,
            bookingId: payment.bookingId,
          };
        }

        await tx
          .update(payments)
          .set({
            status: 'verified',
            gatewayOrderId: orderId,
            gatewayPaymentId: razorpayPaymentId,
            paymentMethodLabel: `Razorpay Webhook (${(paymentEntity?.method || 'card').toUpperCase()}) · ${razorpayPaymentId}`,
            verifiedAt: now,
          })
          .where(eq(payments.id, payment.id));

        if (!payment.sessionId && booking && booking.status === 'pending_payment') {
          await tx
            .update(bookings)
            .set({ status: 'confirmed', paymentStatus: 'paid', updatedAt: now })
            .where(eq(bookings.id, booking.id));

          if (booking.startTime.getTime() - now.getTime() <= 20 * 60 * 1000) {
            await tx
              .update(parkingSlots)
              .set({ operationalStatus: 'reserved', updatedAt: now })
              .where(eq(parkingSlots.id, booking.slotId));
          }
        }

        if (eventId) {
          await tx
            .insert(paymentWebhookEvents)
            .values({
              provider: 'razorpay',
              eventId,
              eventType,
              gatewayOrderId: orderId,
              gatewayPaymentId: razorpayPaymentId,
              bookingId: payment.bookingId,
              processingStatus: 'processed',
              payloadHash,
            })
            .onConflictDoNothing({ target: paymentWebhookEvents.eventId });
        }

        await tx.insert(auditLogs).values({
          actorEmail: 'webhook:razorpay',
          actorRole: 'integration',
          action: 'razorpay_webhook_payment_captured',
          entityType: 'booking',
          entityId: String(payment.bookingId),
          metadataJson: JSON.stringify({
            webhookEventId: eventId || null,
            eventType,
            razorpayOrderId: orderId,
            razorpayPaymentId,
            amountCents: payment.amountCents,
          }),
        });

        return { found: true as const, idempotent: false as const, bookingId: payment.bookingId };
      });

      return res.status(200).json({ received: true, eventType, ...result });
    }

    if (eventType === 'payment.authorized') {
      const orderId = paymentEntity?.order_id;
      const razorpayPaymentId = paymentEntity?.id;
      if (orderId) {
        await db.transaction(async (tx) => {
          const payRows = await tx
            .select({ bookingId: payments.bookingId })
            .from(payments)
            .where(
              or(eq(payments.providerReference, orderId), eq(payments.gatewayOrderId, orderId))
            )
            .limit(1);
          const matchingBookingId = payRows[0]?.bookingId ?? null;

          if (eventId) {
            await tx
              .insert(paymentWebhookEvents)
              .values({
                provider: 'razorpay',
                eventId,
                eventType,
                gatewayOrderId: orderId,
                gatewayPaymentId: razorpayPaymentId || null,
                bookingId: matchingBookingId,
                processingStatus: 'authorized_pending_capture',
                payloadHash,
              })
              .onConflictDoNothing({ target: paymentWebhookEvents.eventId });
          }

          await tx.insert(auditLogs).values({
            actorEmail: 'webhook:razorpay',
            actorRole: 'integration',
            action: 'razorpay_webhook_payment_authorized',
            entityType: 'booking',
            entityId: matchingBookingId ? String(matchingBookingId) : orderId,
            metadataJson: JSON.stringify({
              webhookEventId: eventId || null,
              razorpayOrderId: orderId,
              razorpayPaymentId: razorpayPaymentId || null,
            }),
          });
        });
      }

      return res.status(200).json({
        received: true,
        eventType,
        pendingCapture: true,
      });
    }

    if (eventType === 'payment.failed') {
      const orderId = paymentEntity?.order_id;
      const razorpayPaymentId = paymentEntity?.id;
      if (!orderId) {
        return res.status(200).json({ received: true, ignored: true });
      }

      await db.transaction(async (tx) => {
        const payRows = await tx
          .select()
          .from(payments)
          .where(
            or(eq(payments.providerReference, orderId), eq(payments.gatewayOrderId, orderId))
          )
          .limit(1);

        if (payRows.length === 0) return;
        const payment = payRows[0];
        if (payment.status === 'verified') return; // Never downgrade an already verified payment

        await tx.execute(sql`SELECT id FROM bookings WHERE id = ${payment.bookingId} FOR UPDATE`);
        await tx
          .update(payments)
          .set({
            status: 'failed',
            gatewayOrderId: orderId,
            gatewayPaymentId: razorpayPaymentId || payment.gatewayPaymentId,
          })
          .where(eq(payments.id, payment.id));

        if (!payment.sessionId) {
          await tx
            .update(bookings)
            .set({ paymentStatus: 'failed', updatedAt: new Date() })
            .where(and(eq(bookings.id, payment.bookingId), eq(bookings.status, 'pending_payment')));
        }

        if (eventId) {
          await tx
            .insert(paymentWebhookEvents)
            .values({
              provider: 'razorpay',
              eventId,
              eventType,
              gatewayOrderId: orderId,
              gatewayPaymentId: razorpayPaymentId || null,
              bookingId: payment.bookingId,
              processingStatus: 'processed',
              payloadHash,
            })
            .onConflictDoNothing({ target: paymentWebhookEvents.eventId });
        }

        await tx.insert(auditLogs).values({
          actorEmail: 'webhook:razorpay',
          actorRole: 'integration',
          action: 'razorpay_webhook_payment_failed',
          entityType: 'booking',
          entityId: String(payment.bookingId),
          metadataJson: JSON.stringify({
            webhookEventId: eventId || null,
            razorpayOrderId: orderId,
            razorpayPaymentId: razorpayPaymentId || null,
            reason: paymentEntity?.error_description || 'payment_failed',
          }),
        });
      });

      return res.status(200).json({ received: true, eventType });
    }

    if (eventType === 'refund.processed' || eventType === 'refund.created') {
      const razorpayPaymentId = refundEntity?.payment_id;
      const refundId = refundEntity?.id;
      if (!razorpayPaymentId) {
        return res.status(200).json({ received: true, ignored: true });
      }

      await db.transaction(async (tx) => {
        const directRows = await tx
          .select({ id: payments.id, bookingId: payments.bookingId, status: payments.status })
          .from(payments)
          .where(eq(payments.gatewayPaymentId, razorpayPaymentId))
          .limit(1);

        let payRow: { id: number; booking_id: number; status: string } | undefined = directRows[0]
          ? { id: directRows[0].id, booking_id: directRows[0].bookingId, status: directRows[0].status }
          : undefined;

        if (!payRow) {
          const fallbackRows = await tx.execute(
            sql`SELECT id, booking_id, status FROM payments
                WHERE payment_method_label LIKE ${`%${razorpayPaymentId}%`}
                LIMIT 1`
          );
          if (fallbackRows.rows.length > 0) {
            payRow = fallbackRows.rows[0] as { id: number; booking_id: number; status: string };
          }
        }

        if (!payRow || payRow.status === 'refunded') return;

        await tx.execute(sql`SELECT id FROM bookings WHERE id = ${payRow.booking_id} FOR UPDATE`);
        const nextStatus = eventType === 'refund.processed' ? 'refunded' : 'refund_pending';

        await tx
          .update(payments)
          .set({
            status: nextStatus,
            gatewayPaymentId: razorpayPaymentId,
            gatewayRefundId: refundId || null,
          })
          .where(eq(payments.id, payRow.id));

        await tx
          .update(bookings)
          .set({ paymentStatus: nextStatus, updatedAt: new Date() })
          .where(eq(bookings.id, payRow.booking_id));

        if (eventId) {
          await tx
            .insert(paymentWebhookEvents)
            .values({
              provider: 'razorpay',
              eventId,
              eventType,
              gatewayPaymentId: razorpayPaymentId,
              bookingId: payRow.booking_id,
              processingStatus: 'processed',
              payloadHash,
            })
            .onConflictDoNothing({ target: paymentWebhookEvents.eventId });
        }

        await tx.insert(auditLogs).values({
          actorEmail: 'webhook:razorpay',
          actorRole: 'integration',
          action: 'razorpay_webhook_refund_updated',
          entityType: 'booking',
          entityId: String(payRow.booking_id),
          metadataJson: JSON.stringify({
            webhookEventId: eventId || null,
            eventType,
            refundId: refundId || null,
            razorpayPaymentId,
            status: nextStatus,
          }),
        });
      });

      return res.status(200).json({ received: true, eventType });
    }

    return res.status(200).json({ received: true, ignored: true, eventType });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Webhook processing failed.');
    console.error('POST /api/webhooks/razorpay error:', mapped.pgCode || error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});
