import crypto from 'crypto';
import { getQrSigningKeyRing } from './secrets.ts';

/**
 * Cryptographically signed server-generated QR pass tokens for parking gate entry & exit.
 *
 * Token format: SLXQR1.<base64url(payloadJson)>.<base64url(hmacSha256)>
 * - Generated exclusively on the Express backend using persistent QR_SIGNING_SECRET.
 * - Supports zero-downtime key rotation via QR_SIGNING_SECRET_PREVIOUS.
 * - Includes issued-at (iat), expiry (exp), unique nonce (jti), purpose (entry|exit),
 *   booking identity, facility ID/code, and slot ID/code.
 * - Never exposes signing secrets to the client.
 */

export const QR_TOKEN_PREFIX = 'SLXQR1';
const MAX_CLOCK_SKEW_SECONDS = 60;

export type QrPassPurpose = 'entry' | 'exit';

export interface QrPassClaims {
  ver: 1;
  jti: string;
  purpose: QrPassPurpose;
  bookingId: number;
  bookingRef: string;
  userProfileId: number;
  locationId: number;
  locationCode: string;
  slotId: number;
  slotCode: string;
  plateNumber: string;
  iat: number; // Unix timestamp in seconds
  exp: number; // Unix timestamp in seconds
}

export interface IssueQrPassInput {
  purpose: QrPassPurpose;
  bookingId: number;
  bookingRef: string;
  userProfileId: number;
  locationId: number;
  locationCode: string;
  slotId: number;
  slotCode: string;
  plateNumber: string;
  /** Expiry duration in seconds (default 900s = 15 minutes, capped at 7200s = 2 hours) */
  ttlSeconds?: number;
  /** Optional explicit issued-at override (used only in deterministic tests) */
  nowMs?: number;
}

export interface IssuedQrPass {
  token: string;
  claims: QrPassClaims;
  issuedAt: string;
  expiresAt: string;
}

export type QrVerifyResult =
  | { ok: true; claims: QrPassClaims; matchedKeyIndex: number }
  | {
      ok: false;
      code: 'MALFORMED_TOKEN' | 'INVALID_SIGNATURE' | 'EXPIRED_TOKEN' | 'INVALID_CLAIMS';
      error: string;
    };

function computeTokenSignature(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${QR_TOKEN_PREFIX}.${encodedPayload}`)
    .digest('base64url');
}

export function issueQrPassToken(input: IssueQrPassInput): IssuedQrPass {
  const { primary } = getQrSigningKeyRing();
  const nowMs = input.nowMs ?? Date.now();
  const iat = Math.floor(nowMs / 1000);
  const clampedTtl = Math.max(60, Math.min(7200, Math.floor(input.ttlSeconds ?? 900)));
  const exp = iat + clampedTtl;

  const claims: QrPassClaims = {
    ver: 1,
    jti: crypto.randomBytes(12).toString('hex'),
    purpose: input.purpose,
    bookingId: input.bookingId,
    bookingRef: input.bookingRef,
    userProfileId: input.userProfileId,
    locationId: input.locationId,
    locationCode: input.locationCode,
    slotId: input.slotId,
    slotCode: input.slotCode,
    plateNumber: input.plateNumber,
    iat,
    exp,
  };

  const encodedPayload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signature = computeTokenSignature(encodedPayload, primary);
  const token = `${QR_TOKEN_PREFIX}.${encodedPayload}.${signature}`;

  return {
    token,
    claims,
    issuedAt: new Date(iat * 1000).toISOString(),
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifyQrPassToken(token: string, nowMs = Date.now()): QrVerifyResult {
  if (!token || typeof token !== 'string' || token.length > 2048) {
    return { ok: false, code: 'MALFORMED_TOKEN', error: 'QR pass token is missing or malformed.' };
  }

  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== QR_TOKEN_PREFIX || !parts[1] || !parts[2]) {
    return {
      ok: false,
      code: 'MALFORMED_TOKEN',
      error: 'Unsupported or malformed QR pass token format. Unsigned client JSON passes are rejected.',
    };
  }

  const [, encodedPayload, providedSignature] = parts;
  const { all } = getQrSigningKeyRing();
  const providedBuf = Buffer.from(providedSignature, 'utf8');

  let matchedKeyIndex = -1;
  for (let i = 0; i < all.length; i++) {
    const expected = computeTokenSignature(encodedPayload, all[i]);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      expectedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      matchedKeyIndex = i;
      break;
    }
  }

  if (matchedKeyIndex === -1) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE',
      error: 'QR pass cryptographic signature verification failed.',
    };
  }

  let parsed: unknown;
  try {
    const decodedJson = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    parsed = JSON.parse(decodedJson);
  } catch {
    return { ok: false, code: 'MALFORMED_TOKEN', error: 'QR pass payload could not be decoded.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, code: 'INVALID_CLAIMS', error: 'QR pass claims are invalid.' };
  }

  const c = parsed as Partial<QrPassClaims>;
  if (
    c.ver !== 1 ||
    typeof c.jti !== 'string' ||
    c.jti.length < 16 ||
    (c.purpose !== 'entry' && c.purpose !== 'exit') ||
    typeof c.bookingId !== 'number' ||
    !Number.isInteger(c.bookingId) ||
    c.bookingId <= 0 ||
    typeof c.bookingRef !== 'string' ||
    c.bookingRef.length < 4 ||
    typeof c.userProfileId !== 'number' ||
    !Number.isInteger(c.userProfileId) ||
    c.userProfileId <= 0 ||
    typeof c.locationId !== 'number' ||
    !Number.isInteger(c.locationId) ||
    c.locationId <= 0 ||
    typeof c.locationCode !== 'string' ||
    typeof c.slotId !== 'number' ||
    !Number.isInteger(c.slotId) ||
    c.slotId <= 0 ||
    typeof c.slotCode !== 'string' ||
    typeof c.plateNumber !== 'string' ||
    typeof c.iat !== 'number' ||
    !Number.isFinite(c.iat) ||
    typeof c.exp !== 'number' ||
    !Number.isFinite(c.exp) ||
    c.exp <= c.iat
  ) {
    return { ok: false, code: 'INVALID_CLAIMS', error: 'QR pass claims failed schema validation.' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (c.iat > nowSec + MAX_CLOCK_SKEW_SECONDS) {
    return { ok: false, code: 'INVALID_CLAIMS', error: 'QR pass issued-at timestamp is invalid.' };
  }
  if (nowSec > c.exp) {
    return {
      ok: false,
      code: 'EXPIRED_TOKEN',
      error: 'QR pass token has expired. Please refresh your pass to obtain a newly signed token.',
    };
  }

  return { ok: true, claims: c as QrPassClaims, matchedKeyIndex };
}
