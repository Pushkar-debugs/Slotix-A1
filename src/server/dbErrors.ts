/**
 * Normalized PostgreSQL / Drizzle database error classification.
 * Ensures meaningful HTTP status codes without leaking internal SQL or connection secrets.
 */

export interface MappedDbError {
  status: number;
  message: string;
  pgCode?: string;
}

export function extractPgCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const err = error as { code?: unknown; cause?: { code?: unknown } };
  if (typeof err.code === 'string') return err.code;
  if (err.cause && typeof err.cause.code === 'string') return err.cause.code;
  return undefined;
}

export function mapDatabaseError(
  error: unknown,
  fallbackMessage: string,
  options: {
    uniqueConflictMessage?: string;
    foreignKeyMessage?: string;
  } = {}
): MappedDbError {
  const code = extractPgCode(error);

  switch (code) {
    case '23505': // unique_violation
      return {
        status: 409,
        message: options.uniqueConflictMessage || 'A conflicting record already exists.',
        pgCode: code,
      };
    case '23503': // foreign_key_violation
      return {
        status: 409,
        message:
          options.foreignKeyMessage ||
          'Operation blocked because a referenced record does not exist or is still in use.',
        pgCode: code,
      };
    case '22P02': // invalid_text_representation
    case '23502': // not_null_violation
    case '23514': // check_violation
      return {
        status: 400,
        message: 'Invalid data format or missing required field.',
        pgCode: code,
      };
    case '40P01': // deadlock_detected
    case '40001': // serialization_failure
      return {
        status: 409,
        message: 'Concurrent update conflict detected. Please retry your request.',
        pgCode: code,
      };
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
    case 'ETIMEDOUT':
    case '57P01':
    case '57P02':
    case '57P03':
    case '08001':
    case '08006':
      return {
        status: 503,
        message: 'Database service is temporarily unavailable. Please try again shortly.',
        pgCode: code,
      };
    default: {
      const msg = error instanceof Error ? error.message.toLowerCase() : '';
      if (
        msg.includes('connect econnrefused') ||
        msg.includes('connection terminated') ||
        msg.includes('timeout exceeded when trying to connect')
      ) {
        return {
          status: 503,
          message: 'Database service is temporarily unavailable. Please try again shortly.',
        };
      }
      return {
        status: 500,
        message: fallbackMessage,
        pgCode: code,
      };
    }
  }
}
