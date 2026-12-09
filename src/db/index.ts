import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

/**
 * Preferred connection: a single Supabase PostgreSQL connection URI.
 * Legacy SQL_* variables remain fully supported as a fallback.
 */
export function getDatabaseUrl(): string | null {
  const raw = process.env.DATABASE_URL?.trim();
  return raw ? raw : null;
}

export type DatabaseConfigSource = 'DATABASE_URL' | 'SQL_*' | 'none';

export function getDatabaseConfigSource(): DatabaseConfigSource {
  if (getDatabaseUrl()) return 'DATABASE_URL';
  const hasSqlConfig = Boolean(
    process.env.SQL_HOST?.trim() &&
      process.env.SQL_DB_NAME?.trim() &&
      process.env.SQL_USER?.trim() &&
      process.env.SQL_PASSWORD !== undefined
  );
  return hasSqlConfig ? 'SQL_*' : 'none';
}

export function isDatabaseConfigured(): boolean {
  return getDatabaseConfigSource() !== 'none';
}

function readUrlHost(connectionString: string): string | null {
  try {
    return new URL(connectionString).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function readSslMode(connectionString: string): string | null {
  try {
    return new URL(connectionString).searchParams.get('sslmode');
  } catch {
    return null;
  }
}

function isLocalHost(host: string | null): boolean {
  if (!host) return false;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]'
  );
}

/**
 * Resolves TLS for the pool.
 *
 * Precedence: DATABASE_SSL explicit override > sslmode in the URI > SQL_SSL > host default.
 * Supabase requires TLS, and its pooler certificate is publicly trusted, so a
 * remote host without an explicit sslmode defaults to TLS with verification
 * relaxed only when the environment asks for it.
 */
function resolveDatabaseSsl(connectionString: string | null): PoolConfig['ssl'] {
  const explicit = (process.env.DATABASE_SSL || '').trim().toLowerCase();
  if (explicit === 'false' || explicit === 'disable') return undefined;
  if (explicit === 'no-verify' || explicit === 'require' || explicit === 'relaxed') {
    return { rejectUnauthorized: false };
  }
  if (explicit === 'true' || explicit === 'verify-full' || explicit === 'strict') {
    return {
      rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
    };
  }

  if (!connectionString) {
    return process.env.SQL_SSL === 'true'
      ? { rejectUnauthorized: process.env.SQL_SSL_REJECT_UNAUTHORIZED !== 'false' }
      : undefined;
  }

  const sslMode = (readSslMode(connectionString) || '').toLowerCase();
  if (sslMode === 'disable') return undefined;
  if (sslMode === 'verify-ca' || sslMode === 'verify-full') return { rejectUnauthorized: true };
  if (sslMode === 'require' || sslMode === 'prefer' || sslMode === 'allow') {
    return { rejectUnauthorized: false };
  }

  const host = readUrlHost(connectionString);
  return isLocalHost(host) ? undefined : { rejectUnauthorized: false };
}

export const createPool = () => {
  if (!global._postgresPool) {
    const connectionString = getDatabaseUrl();
    let poolConfig: PoolConfig;

    if (connectionString) {
      poolConfig = {
        connectionString,
        application_name: 'slotix-ai',
        max: 10,
        // Drop idle clients well before a hosted pooler closes them, so a
        // closed socket is never handed to a new query.
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 15000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 5_000,
      };
    } else {
      const port = Number(process.env.SQL_PORT || 5432);
      poolConfig = {
        host: process.env.SQL_HOST?.trim(),
        port: Number.isFinite(port) && port > 0 ? port : 5432,
        user: process.env.SQL_USER?.trim(),
        password: process.env.SQL_PASSWORD,
        database: process.env.SQL_DB_NAME?.trim(),
        application_name: 'slotix-ai',
        max: 10,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 15000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 5_000,
      };
    }

    // Only assign `ssl` when resolved, so a connectionString `sslmode` is not clobbered.
    const ssl = resolveDatabaseSsl(connectionString);
    if (ssl !== undefined) {
      poolConfig.ssl = ssl;
    }

    global._postgresPool = new Pool(poolConfig);

    global._postgresPool.on('error', (err) => {
      console.error('[Slotix DB] Unexpected error on idle SQL pool client:', err.message);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });

export async function verifyDatabaseConnection(): Promise<{
  configured: boolean;
  connected: boolean;
  configSource: DatabaseConfigSource;
  error?: string;
}> {
  const configSource = getDatabaseConfigSource();
  if (configSource === 'none') {
    return {
      configured: false,
      connected: false,
      configSource,
      error:
        'Database is not configured. Set DATABASE_URL (Supabase PostgreSQL connection URI) or SQL_HOST, SQL_DB_NAME, SQL_USER and SQL_PASSWORD.',
    };
  }

  try {
    await db.execute(sql`SELECT 1`);
    return { configured: true, connected: true, configSource };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown database connection error';
    return { configured: true, connected: false, configSource, error: message };
  }
}
