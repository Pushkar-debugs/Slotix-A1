import crypto from 'crypto';
import { getRazorpayOrderSecrets, getRazorpayWebhookKeyRing } from './secrets.ts';

/**
 * Official Razorpay Payment Gateway integration (Test Mode enforced by default).
 *
 * Security guarantees:
 * - Private RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET stay strictly on the server.
 * - Live keys (rzp_live_*) are rejected unless ALLOW_LIVE_PAYMENTS="true".
 * - Checkout verification follows Razorpay's official HMAC-SHA256(order_id + "|" + payment_id, key_secret).
 * - Server-side payment fetch verifies payment status, order_id, and amount directly with Razorpay API.
 * - Webhook verification uses constant-time HMAC-SHA256 over the exact raw HTTP request body.
 */

const RAZORPAY_API_BASE = 'https://api.razorpay.com/v1';

export interface RazorpayOrderResponse {
  id: string;
  entity: 'order';
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt: string;
  status: string;
  notes?: Record<string, string>;
}

export interface RazorpayPaymentResponse {
  id: string;
  entity: 'payment';
  amount: number;
  currency: string;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  order_id: string | null;
  method?: string;
  captured?: boolean;
  error_code?: string | null;
  error_description?: string | null;
}

function buildBasicAuthHeader(keyId: string, keySecret: string): string {
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`, 'utf8').toString('base64')}`;
}

export async function createRazorpayOrder(params: {
  amountSubunits: number;
  currency: string;
  receipt: string;
  notes: Record<string, string>;
}): Promise<{ order: RazorpayOrderResponse; publicKeyId: string; mode: 'test' | 'live' }> {
  const { keyId, keySecret, mode } = getRazorpayOrderSecrets();

  const response = await fetch(`${RAZORPAY_API_BASE}/orders`, {
    method: 'POST',
    headers: {
      Authorization: buildBasicAuthHeader(keyId, keySecret),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: params.amountSubunits,
      currency: params.currency.toUpperCase(),
      receipt: params.receipt.slice(0, 40),
      notes: params.notes,
    }),
  });

  const payload = (await response.json().catch(() => ({}))) as {
    error?: { description?: string; code?: string };
  } & Partial<RazorpayOrderResponse>;

  if (!response.ok || !payload.id) {
    const desc = payload.error?.description || `Razorpay order creation failed (${response.status}).`;
    throw new Error(desc);
  }

  return {
    order: payload as RazorpayOrderResponse,
    publicKeyId: keyId,
    mode,
  };
}

export async function fetchRazorpayPayment(
  razorpayPaymentId: string
): Promise<RazorpayPaymentResponse> {
  const { keyId, keySecret } = getRazorpayOrderSecrets();

  if (!/^pay_[A-Za-z0-9]+$/.test(razorpayPaymentId)) {
    throw new Error('Invalid Razorpay payment identifier format.');
  }

  const response = await fetch(
    `${RAZORPAY_API_BASE}/payments/${encodeURIComponent(razorpayPaymentId)}`,
    {
      method: 'GET',
      headers: {
        Authorization: buildBasicAuthHeader(keyId, keySecret),
      },
    }
  );

  const payload = (await response.json().catch(() => ({}))) as {
    error?: { description?: string };
  } & Partial<RazorpayPaymentResponse>;

  if (!response.ok || !payload.id) {
    const desc =
      payload.error?.description || `Failed to verify payment with Razorpay (${response.status}).`;
    throw new Error(desc);
  }

  return payload as RazorpayPaymentResponse;
}

export async function captureRazorpayPayment(params: {
  razorpayPaymentId: string;
  amountSubunits: number;
  currency: string;
}): Promise<RazorpayPaymentResponse> {
  const { keyId, keySecret } = getRazorpayOrderSecrets();

  if (!/^pay_[A-Za-z0-9]+$/.test(params.razorpayPaymentId)) {
    throw new Error('Invalid Razorpay payment identifier format.');
  }

  const response = await fetch(
    `${RAZORPAY_API_BASE}/payments/${encodeURIComponent(params.razorpayPaymentId)}/capture`,
    {
      method: 'POST',
      headers: {
        Authorization: buildBasicAuthHeader(keyId, keySecret),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: params.amountSubunits,
        currency: params.currency.toUpperCase(),
      }),
    }
  );

  const payload = (await response.json().catch(() => ({}))) as {
    error?: { description?: string };
  } & Partial<RazorpayPaymentResponse>;

  if (!response.ok || !payload.id) {
    const desc =
      payload.error?.description || `Failed to capture Razorpay payment (${response.status}).`;
    throw new Error(desc);
  }

  return payload as RazorpayPaymentResponse;
}

/**
 * Official Razorpay Checkout Signature Verification:
 * expected = HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)
 */
export function verifyRazorpayCheckoutSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}): boolean {
  const { keySecret } = getRazorpayOrderSecrets();
  if (
    !params.razorpayOrderId ||
    !params.razorpayPaymentId ||
    !params.razorpaySignature ||
    typeof params.razorpaySignature !== 'string'
  ) {
    return false;
  }

  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${params.razorpayOrderId}|${params.razorpayPaymentId}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(params.razorpaySignature.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Official Razorpay Webhook Signature Verification:
 * expected = HMAC_SHA256(rawRequestBody, RAZORPAY_WEBHOOK_SECRET)
 * Supports key rotation via RAZORPAY_WEBHOOK_SECRET_PREVIOUS.
 */
export function verifyRazorpayWebhookSignature(
  rawBody: Buffer | string,
  providedSignature: string
): boolean {
  if (!providedSignature || typeof providedSignature !== 'string') {
    return false;
  }
  const { all } = getRazorpayWebhookKeyRing();
  const providedBuf = Buffer.from(providedSignature.trim(), 'utf8');

  for (const secret of all) {
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      expectedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      return true;
    }
  }
  return false;
}
