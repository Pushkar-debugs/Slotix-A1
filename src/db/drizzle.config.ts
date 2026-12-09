import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const databaseUrl = process.env.DATABASE_URL?.trim();

function buildSqlCredentials() {
  const sqlHost = process.env.SQL_HOST?.trim();
  const sqlPort = Number(process.env.SQL_PORT || 5432);
  const sqlDbName = process.env.SQL_DB_NAME?.trim();
  const user = (process.env.SQL_ADMIN_USER || process.env.SQL_USER)?.trim();
  const password = (process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD)?.trim();
  const sslEnabled = process.env.SQL_SSL === 'true';

  if (!sqlHost) {
    throw new Error('SQL_HOST must be set in environment variables (or set DATABASE_URL).');
  }
  if (!sqlDbName) {
    throw new Error('SQL_DB_NAME must be set in environment variables (or set DATABASE_URL).');
  }
  if (!user) {
    throw new Error('SQL_USER (or SQL_ADMIN_USER) must be set in environment variables (or set DATABASE_URL).');
  }
  if (!password) {
    throw new Error('SQL_PASSWORD (or SQL_ADMIN_PASSWORD) must be set in environment variables (or set DATABASE_URL).');
  }

  return {
    host: sqlHost,
    port: Number.isFinite(sqlPort) ? sqlPort : 5432,
    user,
    password,
    database: sqlDbName,
    ssl: sslEnabled
      ? { rejectUnauthorized: process.env.SQL_SSL_REJECT_UNAUTHORIZED !== 'false' }
      : false,
  };
}

const configOptions = (
  databaseUrl
    ? {
        schema: './src/db/schema.ts',
        out: './drizzle',
        dialect: 'postgresql' as const,
        schemaFilter: ['public'],
        dbCredentials: { url: databaseUrl },
        verbose: true,
      }
    : {
        schema: './src/db/schema.ts',
        out: './drizzle',
        dialect: 'postgresql' as const,
        schemaFilter: ['public'],
        dbCredentials: buildSqlCredentials(),
        verbose: true,
      }
) as Parameters<typeof defineConfig>[0];

export default defineConfig(configOptions);
