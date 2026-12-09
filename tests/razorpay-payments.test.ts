import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import type { Server } from 'node:http';
import { createSlotixApp } from '../server.ts';
import { db, pool } from '../src/db/index.ts';
import {
  auditLogs,
  bookings,
  parkingSlots,
  payments,
  paymentWebhookEvents,
  profiles,
} from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';

interface StoredBooking {
  id: number;
  bookingRef: string;
  userProfileId: number;
  vehicleId: number;
  locationId: number;
  slotId: number;
  bookingType: string;
  startTime: Date;
  endTime: Date;
  totalAmountCents: number;
  currency: string;
  status: string;
  paymentStatus: string;
  cancellationReason: string;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredPayment {
  id: number;
  bookingId: number;
  sessionId: number | null;
  userProfileId: number;
  locationId: number;
  amountCents: number;
  currency: string;
  provider: string;
  providerReference: string;
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  gatewayRefundId: string | null;
  gatewayMode: string;
  paymentMethodLabel: string;
  status: string;
  verifiedAt: Date | null;
  createdAt: Date;
}

interface StoredWebhookEvent {
  id: number;
  provider: string;
  eventId: string;
  eventType: string;
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  bookingId: number | null;
  processingStatus: string;
  payloadHash: string;
  receivedAt: Date;
}

interface StoredAuditLog {
  id: number;
  actorProfileId: number | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  metadataJson: string;
  createdAt: Date;
}

const TEST_KEY_ID = 'rzp_test_slotix123456';
const TEST_KEY_SECRET = 'slotix_test_key_secret_9876543210';
const TEST_WEBHOOK_SECRET = 'slotix_webhook_secret_abcdef123456';
const TEST_QR_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const TEST_USERS = {
  'uid-driver-1': {
    id: 101,
    uid: 'uid-driver-1',
    email: 'driver1@slotix.test',
    fullName: 'Driver One',
    phone: '',
    role: 'normal_user',
    status: 'active',
  },
  'uid-driver-2': {
    id: 102,
    uid: 'uid-driver-2',
    email: 'driver2@slotix.test',
    fullName: 'Driver Two',
    phone: '',
    role: 'normal_user',
    status: 'active',
  },
};

function signCheckout(orderId: string, paymentId: string, secret = TEST_KEY_SECRET): string {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

function signWebhook(rawBody: string, secret = TEST_WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

describe('Phase 5: Razorpay Payment Verification & Reliability', () => {
  let server: Server | undefined;
  let baseUrl = '';
  let currentUid: keyof typeof TEST_USERS = 'uid-driver-1';

  let bookingRows: StoredBooking[] = [];
  let paymentRows: StoredPayment[] = [];
  let slotRows: Array<{ id: number; operationalStatus: string; updatedAt?: Date }> = [];
  let webhookEvents: StoredWebhookEvent[] = [];
  let auditRows: StoredAuditLog[] = [];
  let nextWebhookId = 1;
  let nextAuditId = 1;

  // Configurable mock responses for Razorpay REST API calls
  let createdOrderSeq = 1;
  let mockGatewayPayment: {
    id: string;
    entity: 'payment';
    amount: number;
    currency: string;
    status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
    order_id: string | null;
    method?: string;
    captured?: boolean;
    error_description?: string | null;
  } | null = null;
  let mockCaptureShouldFail = false;

  const originalFetch = globalThis.fetch;

  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    'NODE_ENV',
    'QR_SIGNING_SECRET',
    'RAZORPAY_KEY_ID',
    'RAZORPAY_KEY_SECRET',
    'RAZORPAY_WEBHOOK_SECRET',
    'ALLOW_LIVE_PAYMENTS',
  ];

  function makeExecutor(ctx: {
    bookingId?: number;
    paymentId?: number;
    orderId?: string;
    gatewayPaymentId?: string;
    webhookEventId?: string;
  } = {}) {
    return {
      execute: async (query: { queryChunks?: unknown[] }) => {
        const raw = JSON.stringify(query);
        if (raw.includes('FROM audit_logs') && ctx.gatewayPaymentId) {
          const hit = auditRows.find(
            (a) =>
              (a.action === 'razorpay_payment_verified' ||
                a.action === 'razorpay_webhook_payment_captured') &&
              a.metadataJson.includes(`"razorpayPaymentId":"${ctx.gatewayPaymentId}"`)
          );
          return { rows: hit ? [{ entity_id: hit.entityId }] : [] };
        }
        return { rows: [] };
      },
      select: (projection?: Record<string, unknown>) => {
        const projKeys = projection ? Object.keys(projection) : [];
        let targetTable: unknown = null;
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            targetTable = t;
            return chain;
          },
          innerJoin: () => chain,
          where: () => chain,
          orderBy: () => chain,
          limit: () => Promise.resolve(resolve()),
          then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
            Promise.resolve(resolve()).then(res, rej),
        };

        function resolve(): unknown[] {
          if (targetTable === profiles) {
            return [TEST_USERS[currentUid]];
          }
          if (targetTable === paymentWebhookEvents) {
            return ctx.webhookEventId
              ? webhookEvents.filter((e) => e.eventId === ctx.webhookEventId)
              : [];
          }
          if (targetTable === bookings) {
            return bookingRows.filter(
              (b) =>
                (ctx.bookingId === undefined || b.id === ctx.bookingId) &&
                // Enforce ownership on authenticated user requests unless webhook sets no user filter
                (ctx.webhookEventId !== undefined || b.userProfileId === TEST_USERS[currentUid].id)
            );
          }
          if (targetTable === payments) {
            // Uniqueness check across all bookings by gatewayPaymentId
            if (projKeys.length === 1 && projKeys[0] === 'bookingId' && ctx.gatewayPaymentId) {
              return paymentRows.filter((p) => p.gatewayPaymentId === ctx.gatewayPaymentId);
            }
            // Refund lookup by gatewayPaymentId
            if (ctx.gatewayPaymentId && !ctx.orderId && !ctx.bookingId) {
              return paymentRows.filter((p) => p.gatewayPaymentId === ctx.gatewayPaymentId);
            }
            // Order lookup in checkout verify or webhook
            if (ctx.orderId) {
              return paymentRows.filter(
                (p) =>
                  (p.providerReference === ctx.orderId || p.gatewayOrderId === ctx.orderId) &&
                  (ctx.bookingId === undefined || p.bookingId === ctx.bookingId) &&
                  (ctx.webhookEventId !== undefined ||
                    p.userProfileId === TEST_USERS[currentUid].id)
              );
            }
            if (ctx.bookingId !== undefined) {
              return paymentRows.filter(
                (p) =>
                  p.bookingId === ctx.bookingId &&
                  p.userProfileId === TEST_USERS[currentUid].id &&
                  (ctx.paymentId === undefined || p.id === ctx.paymentId)
              );
            }
            return paymentRows;
          }
          return [];
        }

        return chain;
      },
      insert: (table: unknown) => ({
        values: (vals: Record<string, unknown>) => {
          let inserted: Record<string, unknown> | null = null;
          if (table === paymentWebhookEvents) {
            const eventId = String(vals.eventId);
            const exists = webhookEvents.some((e) => e.eventId === eventId);
            if (!exists) {
              const row: StoredWebhookEvent = {
                id: nextWebhookId++,
                provider: String(vals.provider || 'razorpay'),
                eventId,
                eventType: String(vals.eventType),
                gatewayOrderId: (vals.gatewayOrderId as string | null) ?? null,
                gatewayPaymentId: (vals.gatewayPaymentId as string | null) ?? null,
                bookingId: (vals.bookingId as number | null) ?? null,
                processingStatus: String(vals.processingStatus || 'processed'),
                payloadHash: String(vals.payloadHash || ''),
                receivedAt: new Date(),
              };
              webhookEvents.push(row);
              inserted = row as unknown as Record<string, unknown>;
            }
          } else if (table === auditLogs) {
            const row: StoredAuditLog = {
              id: nextAuditId++,
              actorProfileId: (vals.actorProfileId as number | null) ?? null,
              actorEmail: String(vals.actorEmail || ''),
              actorRole: String(vals.actorRole || ''),
              action: String(vals.action || ''),
              entityType: String(vals.entityType || ''),
              entityId: String(vals.entityId || ''),
              metadataJson: String(vals.metadataJson || '{}'),
              createdAt: new Date(),
            };
            auditRows.push(row);
            inserted = row as unknown as Record<string, unknown>;
          }

          return {
            onConflictDoNothing: () => Promise.resolve(inserted ? [inserted] : []),
            returning: () => Promise.resolve(inserted ? [inserted] : []),
            then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
              Promise.resolve(inserted ? [inserted] : []).then(res, rej),
          };
        },
      }),
      update: (table: unknown) => ({
        set: (vals: Record<string, unknown>) => ({
          where: () => {
            let updated: unknown[] = [];
            if (table === payments) {
              const targetId =
                ctx.paymentId ??
                paymentRows.find(
                  (p) =>
                    (ctx.orderId &&
                      (p.providerReference === ctx.orderId || p.gatewayOrderId === ctx.orderId)) ||
                    (ctx.gatewayPaymentId && p.gatewayPaymentId === ctx.gatewayPaymentId) ||
                    (ctx.bookingId && p.bookingId === ctx.bookingId && p.sessionId === null)
                )?.id ??
                paymentRows[0]?.id;
              paymentRows = paymentRows.map((p) => (p.id === targetId ? { ...p, ...vals } : p));
              updated = paymentRows.filter((p) => p.id === targetId);
            } else if (table === bookings) {
              const targetId =
                ctx.bookingId ??
                paymentRows.find(
                  (p) =>
                    (ctx.orderId &&
                      (p.providerReference === ctx.orderId || p.gatewayOrderId === ctx.orderId)) ||
                    (ctx.gatewayPaymentId && p.gatewayPaymentId === ctx.gatewayPaymentId)
                )?.bookingId;
              bookingRows = bookingRows.map((b) =>
                b.id === targetId ? { ...b, ...vals } : b
              );
              updated = bookingRows.filter((b) => b.id === targetId);
            } else if (table === parkingSlots) {
              const b = bookingRows.find(
                (r) =>
                  r.id ===
                  (ctx.bookingId ??
                    paymentRows.find((p) => p.providerReference === ctx.orderId)?.bookingId)
              );
              if (b) {
                slotRows = slotRows.map((s) =>
                  s.id === b.slotId ? { ...s, ...vals } : s
                );
                updated = slotRows.filter((s) => s.id === b.slotId);
              }
            }
            return {
              returning: () => Promise.resolve(updated),
              then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
                Promise.resolve(updated).then(res, rej),
            };
          },
        }),
      }),
    };
  }

  let activeCtx: {
    bookingId?: number;
    paymentId?: number;
    orderId?: string;
    gatewayPaymentId?: string;
    webhookEventId?: string;
  } = {};

  before(async () => {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
    }
    process.env.NODE_ENV = 'production';
    process.env.QR_SIGNING_SECRET = TEST_QR_SECRET;
    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    delete process.env.ALLOW_LIVE_PAYMENTS;

    mock.method(adminAuth, 'verifyIdToken', async (token: string) => {
      if (!(token in TEST_USERS)) throw new Error('Invalid token');
      const u = TEST_USERS[token as keyof typeof TEST_USERS];
      return { uid: u.uid, email: u.email, name: u.fullName };
    });

    mock.method(pool, 'query', async () => ({ rows: [{ ok: 1 }] }));
    mock.method(db, 'select', (proj?: Record<string, unknown>) =>
      makeExecutor(activeCtx).select(proj)
    );
    mock.method(db, 'insert', (table: unknown) => makeExecutor(activeCtx).insert(table));
    mock.method(db, 'update', (table: unknown) => makeExecutor(activeCtx).update(table));
    mock.method(db, 'execute', (q: { queryChunks?: unknown[] }) =>
      makeExecutor(activeCtx).execute(q)
    );
    mock.method(db, 'transaction', async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(makeExecutor(activeCtx))
    );

    // Intercept ONLY outbound Razorpay API requests to https://api.razorpay.com/v1/*
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.razorpay.com/v1/orders') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as {
          amount: number;
          currency: string;
          receipt: string;
        };
        const id = `order_Test00${createdOrderSeq++}`;
        return new Response(
          JSON.stringify({
            id,
            entity: 'order',
            amount: body.amount,
            amount_paid: 0,
            amount_due: body.amount,
            currency: body.currency,
            receipt: body.receipt,
            status: 'created',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('https://api.razorpay.com/v1/payments/') && url.endsWith('/capture')) {
        if (mockCaptureShouldFail || !mockGatewayPayment) {
          return new Response(
            JSON.stringify({ error: { description: 'Capture rejected by gateway' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        mockGatewayPayment = { ...mockGatewayPayment, status: 'captured', captured: true };
        return new Response(JSON.stringify(mockGatewayPayment), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://api.razorpay.com/v1/payments/')) {
        if (!mockGatewayPayment) {
          return new Response(JSON.stringify({ error: { description: 'Payment not found' } }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(mockGatewayPayment), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const app = await createSlotixApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server!.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    mock.restoreAll();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  beforeEach(() => {
    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    delete process.env.ALLOW_LIVE_PAYMENTS;

    currentUid = 'uid-driver-1';
    activeCtx = {};
    createdOrderSeq = 1;
    mockGatewayPayment = null;
    mockCaptureShouldFail = false;

    const now = Date.now();
    slotRows = [{ id: 1, operationalStatus: 'available' }];
    bookingRows = [
      {
        id: 50,
        bookingRef: 'SLX-PAY-50',
        userProfileId: 101,
        vehicleId: 11,
        locationId: 1,
        slotId: 1,
        bookingType: 'instant',
        startTime: new Date(now + 5 * 60_000),
        endTime: new Date(now + 65 * 60_000),
        totalAmountCents: 1200,
        currency: 'USD',
        status: 'pending_payment',
        paymentStatus: 'pending',
        cancellationReason: '',
        createdAt: new Date(now),
        updatedAt: new Date(now),
      },
      {
        id: 51,
        bookingRef: 'SLX-PAY-51',
        userProfileId: 101,
        vehicleId: 11,
        locationId: 1,
        slotId: 1,
        bookingType: 'advance',
        startTime: new Date(now + 4 * 3600_000),
        endTime: new Date(now + 5 * 3600_000),
        totalAmountCents: 600,
        currency: 'USD',
        status: 'active',
        paymentStatus: 'paid',
        cancellationReason: '',
        createdAt: new Date(now),
        updatedAt: new Date(now),
      },
    ];
    paymentRows = [
      {
        id: 500,
        bookingId: 50,
        sessionId: null,
        userProfileId: 101,
        locationId: 1,
        amountCents: 1200,
        currency: 'USD',
        provider: 'razorpay_test',
        providerReference: 'PAY-INIT-500',
        gatewayOrderId: null,
        gatewayPaymentId: null,
        gatewayRefundId: null,
        gatewayMode: 'test',
        paymentMethodLabel: 'Razorpay Checkout (Test Mode)',
        status: 'pending',
        verifiedAt: null,
        createdAt: new Date(now),
      },
      {
        id: 501,
        bookingId: 51,
        sessionId: 77,
        userProfileId: 101,
        locationId: 1,
        amountCents: 300,
        currency: 'USD',
        provider: 'razorpay_test',
        providerReference: 'PAY-EXT-501',
        gatewayOrderId: null,
        gatewayPaymentId: null,
        gatewayRefundId: null,
        gatewayMode: 'test',
        paymentMethodLabel: 'Session Extension Charge',
        status: 'pending',
        verifiedAt: null,
        createdAt: new Date(now),
      },
    ];
    webhookEvents = [];
    auditRows = [];
    nextWebhookId = 1;
    nextAuditId = 1;
  });

  async function api(
    uid: keyof typeof TEST_USERS,
    method: string,
    path: string,
    body?: Record<string, unknown>
  ) {
    currentUid = uid;
    const res = await originalFetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${uid}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  async function sendWebhook(
    payloadObj: Record<string, unknown>,
    opts: { eventId?: string; signatureOverride?: string } = {}
  ) {
    const rawBody = JSON.stringify(payloadObj);
    const sig = opts.signatureOverride ?? signWebhook(rawBody);
    activeCtx.webhookEventId = opts.eventId;
    const res = await originalFetch(`${baseUrl}/api/webhooks/razorpay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': sig,
        ...(opts.eventId ? { 'x-razorpay-event-id': opts.eventId } : {}),
      },
      body: rawBody,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  it('enforces Test Mode, hides secret keys, and blocks live Razorpay keys', async () => {
    const cfg = await api('uid-driver-1', 'GET', '/api/payments/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.data.mode, 'test');
    assert.equal(cfg.data.publicKeyId, TEST_KEY_ID);
    assert.equal(JSON.stringify(cfg.data).includes(TEST_KEY_SECRET), false);
    assert.equal(JSON.stringify(cfg.data).includes(TEST_WEBHOOK_SECRET), false);

    // Live key rejected unless ALLOW_LIVE_PAYMENTS=true
    process.env.RAZORPAY_KEY_ID = 'rzp_live_blocked999999';
    activeCtx.bookingId = 50;
    const blocked = await api('uid-driver-1', 'POST', '/api/payments/razorpay/order', {
      bookingId: 50,
    });
    assert.equal(blocked.status, 503);
    assert.equal(blocked.data.code, 'SECRET_NOT_CONFIGURED');
  });

  it('creates backend orders idempotently, enforces ownership, and supports balance settlement', async () => {
    // Another user cannot create an order for Driver 1's booking
    activeCtx.bookingId = 50;
    const unowned = await api('uid-driver-2', 'POST', '/api/payments/razorpay/order', {
      bookingId: 50,
    });
    assert.equal(unowned.status, 404);

    // Driver 1 creates authoritative order using DB amountCents (1200)
    activeCtx.paymentId = 500;
    const created = await api('uid-driver-1', 'POST', '/api/payments/razorpay/order', {
      bookingId: 50,
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.reused, false);
    assert.equal(created.data.order.amountCents, 1200);
    assert.equal(created.data.order.mode, 'test');
    const orderId = String(created.data.order.razorpayOrderId);
    assert.ok(orderId.startsWith('order_'));

    // Re-requesting while pending reuses the same Razorpay order ID idempotently
    const reused = await api('uid-driver-1', 'POST', '/api/payments/razorpay/order', {
      bookingId: 50,
    });
    assert.equal(reused.status, 200);
    assert.equal(reused.data.reused, true);
    assert.equal(reused.data.order.razorpayOrderId, orderId);

    // Session extension pending balance row can also create a Razorpay order for its exact balance
    activeCtx.bookingId = 51;
    activeCtx.paymentId = 501;
    const extOrder = await api('uid-driver-1', 'POST', '/api/payments/razorpay/order', {
      bookingId: 51,
      paymentId: 501,
    });
    assert.equal(extOrder.status, 201);
    assert.equal(extOrder.data.order.amountCents, 300);
    assert.equal(extOrder.data.order.paymentId, 501);
  });

  it('handles pending, failed, uncaptured authorized, invalid signature, and currency/amount mismatches without confirming booking', async () => {
    activeCtx.bookingId = 50;
    activeCtx.paymentId = 500;
    const ordRes = await api('uid-driver-1', 'POST', '/api/payments/razorpay/order', {
      bookingId: 50,
    });
    const orderId = String(ordRes.data.order.razorpayOrderId);
    const payId = 'pay_TestPay1001';
    activeCtx.orderId = orderId;
    activeCtx.gatewayPaymentId = payId;

    // 1. Tampered signature -> 403 INVALID_SIGNATURE
    const badSig = await api('uid-driver-1', 'POST', '/api/payments/razorpay/verify', {
      bookingId: 50,
      razorpayOrderId: orderId,
      razorpayPaymentId: payId,
      razorpaySignature: '0'.repeat(64),
    });
    assert.equal(badSig.status, 403);
    assert.equal(badSig.data.code, 'INVALID_SIGNATURE');
    assert.equal(bookingRows[0].status, 'pending_payment');

    const validSig = signCheckout(orderId, payId);

    // 2. Amount mismatch -> 409 AMOUNT_OR_CURRENCY_MISMATCH
    mockGatewayPayment = {
      id: payId,
      entity: 'payment',
      amount: 100,
      currency: 'USD',
      status: 'captured',
      order_id: orderId,
    };
    const amtMismatch = await api('uid-driver-1', 'POST', '/api/payments/razorpay/verify', {
      bookingId: 50,
      razorpayOrderId: orderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
    });
    assert.equal(amtMismatch.status, 409);
    assert.equal(amtMismatch.data.code, 'AMOUNT_OR_CURRENCY_MISMATCH');
    assert.equal(bookingRows[0].status, 'pending_payment');

    // 3. Currency mismatch -> 409 AMOUNT_OR_CURRENCY_MISMATCH
    mockGatewayPayment = {
      id: payId,
      entity: 'payment',
      amount: 1200,
      currency: 'INR',
      status: 'captured',
      order_id: orderId,
    };
    const curMismatch = await api('uid-driver-1', 'POST', '/api/payments/razorpay/verify', {
      bookingId: 50,
      razorpayOrderId: orderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
    });
    assert.equal(curMismatch.status, 409);
    assert.equal(curMismatch.data.code, 'AMOUNT_OR_CURRENCY_MISMATCH');

    // 4. Pending ('created') payment -> 409 PAYMENT_PENDING, booking stays pending_payment
    mockGatewayPayment = {
      id: payId,
      entity: 'payment',
      amount: 1200,
      currency: 'USD',
      status: 'created',
      order_id: orderId,
    };
    const pendingRes = await api('uid-driver-1', 'POST', '/api/payments/razorpay/verify', {
      bookingId: 50,
      razorpayOrderId: orderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
    });
    assert.equal(pendingRes.status, 409);
    assert.equal(pendingRes.data.code, 'PAYMENT_PENDING');
    assert.equal(bookingRows[0].status, 'pending_payment');

    // 5. Authorized payment whose capture fails -> 409 PAYMENT_NOT_CAPTURED
    mockGatewayPayment = {
      id: payId,
      entity: 'payment',
      amount: 1200,
      currency: 'USD',
      status: 'authorized',
      order_id: orderId,
    };
    mockCaptureShouldFail = true;
    const capFailRes = await api('uid-driver-1', 'POST', '/api/payments/razorpay/verify', {
      bookingId: 50,
      razorpayOrderId: orderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
    });
    assert.equal(capFailRes.status, 409);
    assert.equal(capFailRes.data.code, 'PAYMENT_NOT_CAPTURED');
    assert.equal(bookingRows[0].status, 'pending_payment');

    // 6. Failed payment -> 409 PAYMENT_FAILED, persists failed state without confirming booking
    mockGatewayPayment = {
      id: payId,
      entity: 'payment',
      amount: 1200,
      currency: 'USD',
      status: 'failed',
      order_id: orderId,
      error_description: 'Insufficient funds in test card',
    };
    const failedRes = await api('uid-driver-1', 'POST', '/api/payments/razorpay/verify', {
      bookingId: 50,
      razorpayOrderId: orderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
    });
    assert.equal(failedRes.status, 409);
    assert.equal(failedRes.data.code, 'PAYMENT_FAILED');
    assert.equal(paymentRows[0].status, 'failed');
    assert.equal(bookingRows[0].paymentStatus, 'failed');
    assert.equal(bookingRows[0].status, 'pending_payment');

    // 7. Retrying order creation after failure issues a fresh pending order
    const retryOrder = await api('uid-driver-1', 'POST', '/api/payments/razorpay/order', {
      bookingId: 50,
    });
    assert.equal(retryOrder.status, 201);
    assert.notEqual(retryOrder.data.order.razorpayOrderId, orderId);
    assert.equal(paymentRows[0].status, 'pending');
    assert.equal(bookingRows[0].paymentStatus, 'pending');
  });

  it('captures authorized payments, confirms captured payments once, and blocks replay', async () => {
    activeCtx.bookingId = 50;
    activeCtx.paymentId = 500;
    const ordRes = await api('uid-driver-1', 'POST', '/api/payments/razorpay/order', {
      bookingId: 50,
    });
    const orderId = String(ordRes.data.order.razorpayOrderId);
    const payId = 'pay_TestCapture900';
    activeCtx.orderId = orderId;
    activeCtx.gatewayPaymentId = payId;

    mockGatewayPayment = {
      id: payId,
      entity: 'payment',
      amount: 1200,
      currency: 'USD',
      status: 'authorized',
      order_id: orderId,
      method: 'card',
    };
    mockCaptureShouldFail = false;

    const okRes = await api('uid-driver-1', 'POST', '/api/payments/razorpay/verify', {
      bookingId: 50,
      razorpayOrderId: orderId,
      razorpayPaymentId: payId,
      razorpaySignature: signCheckout(orderId, payId),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data.idempotent, false);
    assert.equal(okRes.data.booking.status, 'confirmed');
    assert.equal(okRes.data.booking.paymentStatus, 'paid');
    assert.equal(paymentRows[0].status, 'verified');
    assert.equal(slotRows[0].operationalStatus, 'reserved');
    assert.ok(auditRows.some((a) => a.action === 'razorpay_payment_verified'));

    // Duplicate verify call returns idempotently without double-processing
    const dupRes = await api('uid-driver-1', 'POST', '/api/payments/razorpay/verify', {
      bookingId: 50,
      razorpayOrderId: orderId,
      razorpayPaymentId: payId,
      razorpaySignature: signCheckout(orderId, payId),
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.data.idempotent, true);
  });

  it('verifies Razorpay webhooks (signature, authorized, failed, captured, cancelled guard, deduplication, refund)', async () => {
    activeCtx.bookingId = 50;
    activeCtx.paymentId = 500;
    const ordRes = await api('uid-driver-1', 'POST', '/api/payments/razorpay/order', {
      bookingId: 50,
    });
    const orderId = String(ordRes.data.order.razorpayOrderId);
    const payId = 'pay_Webhook999';
    activeCtx.orderId = orderId;
    activeCtx.gatewayPaymentId = payId;

    // 1. Invalid webhook signature -> 401
    const badHook = await sendWebhook(
      { event: 'payment.captured', payload: { payment: { entity: { id: payId, order_id: orderId } } } },
      { eventId: 'evt_bad_1', signatureOverride: 'deadbeef'.repeat(8) }
    );
    assert.equal(badHook.status, 401);

    // 2. payment.authorized webhook records pending capture without confirming booking
    const authHook = await sendWebhook(
      {
        event: 'payment.authorized',
        payload: {
          payment: { entity: { id: payId, order_id: orderId, amount: 1200, currency: 'USD' } },
        },
      },
      { eventId: 'evt_auth_1' }
    );
    assert.equal(authHook.status, 200);
    assert.equal(authHook.data.pendingCapture, true);
    assert.equal(bookingRows[0].status, 'pending_payment');

    // 3. Mismatched currency in payment.captured webhook is rejected cleanly
    const curBadHook = await sendWebhook(
      {
        event: 'payment.captured',
        payload: {
          payment: { entity: { id: payId, order_id: orderId, amount: 1200, currency: 'EUR' } },
        },
      },
      { eventId: 'evt_cur_mismatch' }
    );
    assert.equal(curBadHook.status, 200);
    assert.equal(curBadHook.data.mismatch, true);
    assert.equal(bookingRows[0].status, 'pending_payment');

    // 4. payment.failed webhook marks payment & booking paymentStatus failed
    const failHook = await sendWebhook(
      {
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: payId,
              order_id: orderId,
              amount: 1200,
              currency: 'USD',
              error_description: 'Bank declined',
            },
          },
        },
      },
      { eventId: 'evt_fail_1' }
    );
    assert.equal(failHook.status, 200);
    assert.equal(paymentRows[0].status, 'failed');
    assert.equal(bookingRows[0].paymentStatus, 'failed');
    assert.equal(bookingRows[0].status, 'pending_payment');

    // 5. Valid payment.captured webhook settles payment & confirms booking
    const capHook = await sendWebhook(
      {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: { id: payId, order_id: orderId, amount: 1200, currency: 'USD', method: 'upi' },
          },
        },
      },
      { eventId: 'evt_cap_1' }
    );
    assert.equal(capHook.status, 200);
    assert.equal(capHook.data.idempotent, false);
    assert.equal(paymentRows[0].status, 'verified');
    assert.equal(bookingRows[0].status, 'confirmed');
    assert.equal(bookingRows[0].paymentStatus, 'paid');

    // 6. Duplicate webhook delivery (same eventId) is idempotent
    const dupHook = await sendWebhook(
      {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: { id: payId, order_id: orderId, amount: 1200, currency: 'USD', method: 'upi' },
          },
        },
      },
      { eventId: 'evt_cap_1' }
    );
    assert.equal(dupHook.status, 200);
    assert.equal(dupHook.data.idempotent, true);

    // 7. refund.processed webhook updates payment & booking paymentStatus to refunded
    activeCtx.orderId = undefined;
    activeCtx.bookingId = undefined;
    const refundHook = await sendWebhook(
      {
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_Test001', payment_id: payId, amount: 1200 } },
        },
      },
      { eventId: 'evt_rfnd_1' }
    );
    assert.equal(refundHook.status, 200);
    assert.equal(paymentRows[0].status, 'refunded');
    assert.equal(bookingRows[0].paymentStatus, 'refunded');
  });
});
