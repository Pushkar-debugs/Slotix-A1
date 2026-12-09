/**
 * Persistent server-side secret management and startup validation.
 *
 * Security guarantees:
 * - No ephemeral in-memory random secret fallbacks.
 * - Never exposes or logs raw secret values.
 * - Supports zero-downtime key rotation via *_PREVIOUS environment variables.
 * - Fails closed when required persistent secrets are missing or too weak.
 */

export const MIN_HMAC_SECRET_LENGTH = 32;

export class SecretConfigurationError extends Error {
  public readonly code = 'SECRET_NOT_CONFIGURED';
  public readonly missingVars: string[];

  constructor(message: string, missingVars: string[]) {
    super(message);
    this.name = 'SecretConfigurationError';
    this.missingVars = missingVars;
  }
}

function readSecret(name: string, minLength = 1): string | null {
  const raw = process.env[name]?.trim();
  if (!raw || raw.length < minLength) {
    return null;
  }
  return raw;
}

export interface KeyRing {
  primary: string;
  previous: string | null;
  all: string[];
}

export function getQrSigningKeyRing(): KeyRing {
  const primary = readSecret('QR_SIGNING_SECRET', MIN_HMAC_SECRET_LENGTH);
  if (!primary) {
    throw new SecretConfigurationError(
      `QR pass signing is disabled until persistent QR_SIGNING_SECRET (minimum ${MIN_HMAC_SECRET_LENGTH} characters) is configured on the server.`,
      ['QR_SIGNING_SECRET']
    );
  }
  const previous = readSecret('QR_SIGNING_SECRET_PREVIOUS', MIN_HMAC_SECRET_LENGTH);
  return {
    primary,
    previous,
    all: previous && previous !== primary ? [primary, previous] : [primary],
  };
}

export function getPaymentWebhookKeyRing(): KeyRing {
  const primary = readSecret('PAYMENT_WEBHOOK_SECRET', MIN_HMAC_SECRET_LENGTH);
  if (!primary) {
    throw new SecretConfigurationError(
      `Payment webhook signing is disabled until persistent PAYMENT_WEBHOOK_SECRET (minimum ${MIN_HMAC_SECRET_LENGTH} characters) is configured on the server.`,
      ['PAYMENT_WEBHOOK_SECRET']
    );
  }
  const previous = readSecret('PAYMENT_WEBHOOK_SECRET_PREVIOUS', MIN_HMAC_SECRET_LENGTH);
  return {
    primary,
    previous,
    all: previous && previous !== primary ? [primary, previous] : [primary],
  };
}

export interface RazorpayRuntimeSecrets {
  keyId: string;
  keySecret: string;
  webhookSecret: string | null;
  mode: 'test' | 'live';
}

export function getRazorpayOrderSecrets(): RazorpayRuntimeSecrets {
  const keyId = readSecret('RAZORPAY_KEY_ID', 10);
  const keySecret = readSecret('RAZORPAY_KEY_SECRET', 12);
  const missing: string[] = [];
  if (!keyId) missing.push('RAZORPAY_KEY_ID');
  if (!keySecret) missing.push('RAZORPAY_KEY_SECRET');

  if (missing.length > 0 || !keyId || !keySecret) {
    throw new SecretConfigurationError(
      'Razorpay checkout is unavailable until RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET (Test Mode) are configured on the server.',
      missing
    );
  }

  const isLiveKey = keyId.startsWith('rzp_live_');
  const isTestKey = keyId.startsWith('rzp_test_');
  const liveAllowed = process.env.ALLOW_LIVE_PAYMENTS === 'true';

  if (isLiveKey && !liveAllowed) {
    throw new SecretConfigurationError(
      'Live Razorpay keys (rzp_live_*) are blocked in test mode. Configure a Razorpay Test Mode key (rzp_test_*) to avoid charging real customers.',
      ['RAZORPAY_KEY_ID']
    );
  }

  if (!isTestKey && !isLiveKey) {
    throw new SecretConfigurationError(
      'RAZORPAY_KEY_ID must be a valid Razorpay key identifier starting with rzp_test_.',
      ['RAZORPAY_KEY_ID']
    );
  }

  const webhookSecret = readSecret('RAZORPAY_WEBHOOK_SECRET', 16);

  return {
    keyId,
    keySecret,
    webhookSecret,
    mode: isLiveKey ? 'live' : 'test',
  };
}

export function getRazorpayWebhookKeyRing(): KeyRing {
  const primary = readSecret('RAZORPAY_WEBHOOK_SECRET', 16);
  if (!primary) {
    throw new SecretConfigurationError(
      'Razorpay webhook receiver is disabled until RAZORPAY_WEBHOOK_SECRET is configured on the server.',
      ['RAZORPAY_WEBHOOK_SECRET']
    );
  }
  const previous = readSecret('RAZORPAY_WEBHOOK_SECRET_PREVIOUS', 16);
  return {
    primary,
    previous,
    all: previous && previous !== primary ? [primary, previous] : [primary],
  };
}

export interface SecretReadinessReport {
  qrSigningConfigured: boolean;
  qrRotationConfigured: boolean;
  paymentWebhookSecretConfigured: boolean;
  paymentWebhookRotationConfigured: boolean;
  razorpayConfigured: boolean;
  razorpayMode: 'test' | 'live_blocked' | 'live' | 'unconfigured';
  razorpayWebhookConfigured: boolean;
  googleMapsConfigured: boolean;
  databaseConfigured: boolean;
  missingRequiredForProduction: string[];
}

export function getSecretReadiness(): SecretReadinessReport {
  const qrPrimary = Boolean(readSecret('QR_SIGNING_SECRET', MIN_HMAC_SECRET_LENGTH));
  const qrPrev = Boolean(readSecret('QR_SIGNING_SECRET_PREVIOUS', MIN_HMAC_SECRET_LENGTH));
  const payHookPrimary = Boolean(readSecret('PAYMENT_WEBHOOK_SECRET', MIN_HMAC_SECRET_LENGTH));
  const payHookPrev = Boolean(readSecret('PAYMENT_WEBHOOK_SECRET_PREVIOUS', MIN_HMAC_SECRET_LENGTH));

  const rzpKeyId = readSecret('RAZORPAY_KEY_ID', 10);
  const rzpKeySecret = readSecret('RAZORPAY_KEY_SECRET', 12);
  const rzpWebhook = Boolean(readSecret('RAZORPAY_WEBHOOK_SECRET', 16));
  const liveAllowed = process.env.ALLOW_LIVE_PAYMENTS === 'true';

  let razorpayMode: SecretReadinessReport['razorpayMode'] = 'unconfigured';
  let razorpayConfigured = false;
  if (rzpKeyId && rzpKeySecret) {
    if (rzpKeyId.startsWith('rzp_test_')) {
      razorpayMode = 'test';
      razorpayConfigured = true;
    } else if (rzpKeyId.startsWith('rzp_live_')) {
      razorpayMode = liveAllowed ? 'live' : 'live_blocked';
      razorpayConfigured = liveAllowed;
    }
  }

  const googleMapsConfigured = Boolean(
    readSecret('VITE_GOOGLE_MAPS_API_KEY', 10) || readSecret('GOOGLE_MAPS_SERVER_API_KEY', 10)
  );
  const databaseConfigured = Boolean(
    readSecret('DATABASE_URL', 10) ||
      (readSecret('SQL_HOST', 1) &&
        readSecret('SQL_DB_NAME', 1) &&
        readSecret('SQL_USER', 1) &&
        process.env.SQL_PASSWORD !== undefined)
  );

  const missingRequiredForProduction: string[] = [];
  if (!qrPrimary) missingRequiredForProduction.push('QR_SIGNING_SECRET');
  if (!rzpKeyId) missingRequiredForProduction.push('RAZORPAY_KEY_ID');
  if (!rzpKeySecret) missingRequiredForProduction.push('RAZORPAY_KEY_SECRET');
  if (!rzpWebhook) missingRequiredForProduction.push('RAZORPAY_WEBHOOK_SECRET');

  return {
    qrSigningConfigured: qrPrimary,
    qrRotationConfigured: qrPrev,
    paymentWebhookSecretConfigured: payHookPrimary,
    paymentWebhookRotationConfigured: payHookPrev,
    razorpayConfigured,
    razorpayMode,
    razorpayWebhookConfigured: rzpWebhook,
    googleMapsConfigured,
    databaseConfigured,
    missingRequiredForProduction,
  };
}

/**
 * Logs non-sensitive secret configuration status during startup.
 * In strict production mode (REQUIRE_ALL_SECRETS=true), prevents startup when
 * required payment or QR signing secrets are absent.
 */
export function validateStartupSecrets(): SecretReadinessReport {
  const status = getSecretReadiness();
  const googleMapsServerKeyConfigured = Boolean(readSecret('GOOGLE_MAPS_SERVER_API_KEY', 10));
  const googleMapsBrowserKeyConfigured = Boolean(readSecret('VITE_GOOGLE_MAPS_API_KEY', 10));

  console.log('[Slotix Security] Startup secret configuration audit (values redacted):', {
    databaseConfigured: status.databaseConfigured,
    qrSigningConfigured: status.qrSigningConfigured,
    qrRotationConfigured: status.qrRotationConfigured,
    paymentWebhookSecretConfigured: status.paymentWebhookSecretConfigured,
    razorpayConfigured: status.razorpayConfigured,
    razorpayMode: status.razorpayMode,
    razorpayWebhookConfigured: status.razorpayWebhookConfigured,
    googleMapsBrowserKeyConfigured,
    googleMapsServerKeyConfigured,
    missingCount: status.missingRequiredForProduction.length,
  });

  if (!status.databaseConfigured) {
    console.warn(
      '[Slotix DB] Database is not configured. Set DATABASE_URL (Supabase PostgreSQL URI) or the SQL_HOST/SQL_DB_NAME/SQL_USER/SQL_PASSWORD fallback.'
    );
  }
  if (!googleMapsServerKeyConfigured && googleMapsBrowserKeyConfigured) {
    console.warn(
      '[Slotix Maps] GOOGLE_MAPS_SERVER_API_KEY is unset; browser manual geocoding uses Google Maps Geocoding JS and /api/geocode returns HTTP 503 until an IP-restricted server key is set.'
    );
  }

  if (status.missingRequiredForProduction.length > 0) {
    console.warn(
      `[Slotix Security] Missing persistent server secrets: ${status.missingRequiredForProduction.join(', ')}. ` +
        'Payment checkout, webhook verification, and QR pass signing will fail closed (HTTP 503) until configured.'
    );
    if (process.env.REQUIRE_ALL_SECRETS === 'true') {
      const missingAll = [...status.missingRequiredForProduction];
      if (!status.databaseConfigured) missingAll.push('DATABASE_URL (or SQL_HOST/SQL_DB_NAME/SQL_USER/SQL_PASSWORD)');
      throw new SecretConfigurationError(
        `Strict startup blocked: missing required persistent configuration (${missingAll.join(', ')}).`,
        missingAll
      );
    }
  }

  return status;
}
