import crypto from 'crypto';
import { getPaymentWebhookKeyRing } from './secrets.ts';

/**
 * Cryptographic reference generators and server-side webhook HMAC helpers.
 *
 * NOTE: Ephemeral in-memory signing key fallbacks have been removed.
 * Server-side webhook verification requires a persistent PAYMENT_WEBHOOK_SECRET
 * (with optional PAYMENT_WEBHOOK_SECRET_PREVIOUS for zero-downtime key rotation).
 */

export function generateBookingRef(): string {
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SLX-${new Date().getUTCFullYear()}-${suffix}`;
}

export function generateProviderReference(): string {
  return `PAY-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function generateReportRef(): string {
  return `SUP-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function signServerPayload(canonicalPayload: string): string {
  const { primary } = getPaymentWebhookKeyRing();
  return crypto.createHmac('sha256', primary).update(canonicalPayload).digest('hex');
}

export function verifyServerPayloadSignature(
  canonicalPayload: string,
  providedSignature: string
): boolean {
  if (!providedSignature || typeof providedSignature !== 'string') {
    return false;
  }
  const { all } = getPaymentWebhookKeyRing();
  const providedBuf = Buffer.from(providedSignature, 'utf8');

  for (const secret of all) {
    const expected = crypto.createHmac('sha256', secret).update(canonicalPayload).digest('hex');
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
