/**
 * Read-only database schema inspection (Phase 11B).
 *
 * Usage:  npx tsx scripts/inspect-database-schema.ts
 *
 * Performs SELECT-only queries against information_schema. It never creates,
 * alters or deletes anything, and never prints the connection string or password.
 */

import 'dotenv/config';
import { sql } from 'drizzle-orm';
import { db, getDatabaseConfigSource, verifyDatabaseConnection } from '../src/db/index.ts';

const REQUIRED_TABLES = [
  'profiles',
  'parking_locations',
  'manager_location_assignments',
  'parking_zones',
  'parking_slots',
  'vehicles',
  'bookings',
  'parking_sessions',
  'payments',
  'support_reports',
  'cameras',
  'cctv_events',
  'operational_reports',
  'system_settings',
  'audit_logs',
  'payment_webhook_events',
  'qr_gate_events',
];

const EXPECTED_TYPES: Record<string, Record<string, string>> = {
  cameras: {
    id: 'integer',
    source_camera_id: 'text',
    location_id: 'integer',
    status: 'text',
    opennvr_camera_id: 'integer',
  },
  cctv_events: {
    id: 'integer',
    source_camera_id: 'text',
    location_id: 'integer',
    confidence: 'double precision',
  },
};

async function main() {
  const source = getDatabaseConfigSource();
  console.log('[db] configuration source:', source);

  if (source === 'none') {
    console.log(
      '[db] BLOCKED: no DATABASE_URL (or SQL_* fallback) configured. Add DATABASE_URL to .env (never commit .env) and rerun.'
    );
    return;
  }

  const connection = await verifyDatabaseConnection();
  console.log('[db] connection:', {
    configured: connection.configured,
    connected: connection.connected,
    configSource: connection.configSource,
    error: connection.error ? connection.error.replace(/password=\S+/gi, 'password=[redacted]') : null,
  });

  if (!connection.connected) {
    process.exitCode = 1;
    return;
  }

  const tablesRes = await db.execute(sql`
    SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
  `);
  const existing = new Set(
    (tablesRes.rows as Array<{ table_name: string }>).map((row) => row.table_name)
  );

  console.log('\n[db] required tables:');
  for (const table of REQUIRED_TABLES) {
    console.log(`  ${existing.has(table) ? 'OK     ' : 'MISSING'} ${table}`);
  }

  const idRes = await db.execute(sql`
    SELECT table_name, data_type, udt_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'id'
    ORDER BY table_name
  `);
  const idRows = idRes.rows as Array<{ table_name: string; data_type: string; udt_name: string }>;

  console.log('\n[db] id column types (Drizzle schema expects integer/SERIAL):');
  const uuidTables: string[] = [];
  for (const row of idRows) {
    if (!existing.has(row.table_name)) continue;
    const flag = row.data_type === 'uuid' ? 'INCOMPATIBLE (uuid)' : row.data_type;
    if (row.data_type === 'uuid') uuidTables.push(row.table_name);
    console.log(`  ${row.table_name}: ${flag}`);
  }
  if (uuidTables.length > 0) {
    console.log(
      `\n[db] WARNING: UUID primary keys on ${uuidTables.join(', ')}. The Slotix Drizzle schema uses integer ids; ` +
        'these tables need an explicit alignment migration (no automatic conversion was attempted).'
    );
  }

  const cameraColsRes = await db.execute(sql`
    SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'cameras'
    ORDER BY ordinal_position
  `);
  const cameraCols = cameraColsRes.rows as Array<{ column_name: string; data_type: string }>;
  console.log('\n[db] cameras columns:');
  for (const column of cameraCols) {
    console.log(`  ${column.column_name}: ${column.data_type}`);
  }
  if (!cameraCols.some((column) => column.column_name === 'opennvr_camera_id')) {
    console.log(
      '  MISSING opennvr_camera_id — the server adds it additively (ALTER TABLE ... ADD COLUMN IF NOT EXISTS) on startup.'
    );
  }

  console.log('\n[db] expected-type spot checks:');
  for (const [table, columns] of Object.entries(EXPECTED_TYPES)) {
    for (const [column, expected] of Object.entries(columns)) {
      const res = await db.execute(sql`
        SELECT data_type FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}
      `);
      const found = (res.rows as Array<{ data_type: string }>)[0]?.data_type ?? null;
      const verdict = found === null ? 'MISSING' : found === expected ? 'OK' : `MISMATCH (expected ${expected})`;
      console.log(`  ${table}.${column}: ${found ?? 'missing'} -> ${verdict}`);
    }
  }
}

main()
  .catch((error) => {
    console.error('[db] inspection failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    // Allow the process to exit without terminating the shared pool abruptly.
    const { pool } = await import('../src/db/index.ts');
    await pool.end().catch(() => undefined);
  });
