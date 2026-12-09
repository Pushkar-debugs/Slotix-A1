import { sql } from 'drizzle-orm';
import { db, verifyDatabaseConnection } from './index.ts';

const REQUIRED_CORE_TABLES = [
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
] as const;

const PHASE7_TABLES = ['payment_webhook_events', 'qr_gate_events'] as const;

const REQUIRED_PAYMENT_PHASE7_COLUMNS = [
  'gateway_order_id',
  'gateway_payment_id',
  'gateway_refund_id',
  'gateway_mode',
] as const;

/** Camera mapping columns (legacy mapping support removed) */
const REQUIRED_CAMERA_MAPPING_COLUMNS: string[] = [];

export interface SchemaVerificationReport {
  databaseConfigured: boolean;
  databaseConnected: boolean;
  databaseConfigSource: 'DATABASE_URL' | 'SQL_*' | 'none';
  schemaReady: boolean;
  missingCoreTables: string[];
  missingPhase7Tables: string[];
  missingPaymentColumns: string[];
  missingCameraMappingColumns: string[];
  /** Tables whose `id` column is UUID while the Drizzle schema expects integer SERIAL. */
  uuidPrimaryKeys: string[];
  appliedAdditiveUpgrade: boolean;
  appliedCameraMappingUpgrade: boolean;
  error?: string;
}

/**
 * Verifies PostgreSQL connectivity and applies only additive, non-destructive
 * schema changes:
 * - Phase 7 payment columns + webhook/QR ledger tables.
 *
 * It never drops, recreates or rewrites an existing table or row, and it never
 * converts primary key types.
 */
export async function verifyAndSyncDatabaseSchema(): Promise<SchemaVerificationReport> {
  const conn = await verifyDatabaseConnection();
  if (!conn.configured || !conn.connected) {
    return {
      databaseConfigured: conn.configured,
      databaseConnected: false,
      databaseConfigSource: conn.configSource,
      schemaReady: false,
      missingCoreTables: [...REQUIRED_CORE_TABLES],
      missingPhase7Tables: [...PHASE7_TABLES],
      missingPaymentColumns: [...REQUIRED_PAYMENT_PHASE7_COLUMNS],
      missingCameraMappingColumns: [],
      uuidPrimaryKeys: [],
      appliedAdditiveUpgrade: false,
      appliedCameraMappingUpgrade: false,
      error: conn.error,
    };
  }

  try {
    const tablesRes = await db.execute(sql`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
    `);
    const existingTables = new Set(
      (tablesRes.rows as Array<{ table_name: string }>).map((r) => r.table_name)
    );

    const missingCoreTables = REQUIRED_CORE_TABLES.filter((t) => !existingTables.has(t));
    let missingPhase7Tables = PHASE7_TABLES.filter((t) => !existingTables.has(t));

    let missingPaymentColumns: string[] = [];
    if (existingTables.has('payments')) {
      const colsRes = await db.execute(sql`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'payments'
      `);
      const existingCols = new Set(
        (colsRes.rows as Array<{ column_name: string }>).map((r) => r.column_name)
      );
      missingPaymentColumns = REQUIRED_PAYMENT_PHASE7_COLUMNS.filter((c) => !existingCols.has(c));
    } else {
      missingPaymentColumns = [...REQUIRED_PAYMENT_PHASE7_COLUMNS];
    }

    // Camera mapping columns (legacy mapping support removed)

    // Detect UUID primary keys, which are incompatible with the integer SERIAL ids
    // used by the Drizzle schema. Reported, never auto-converted.
    const idColsRes = await db.execute(sql`
      SELECT table_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'id'
    `);
    const coreTableSet = new Set<string>(REQUIRED_CORE_TABLES);
    const uuidPrimaryKeys = (idColsRes.rows as Array<{ table_name: string; data_type: string }>)
      .filter((row) => row.data_type === 'uuid' && coreTableSet.has(row.table_name))
      .map((row) => row.table_name);

    // Camera mapping upgrade (legacy mapping support removed)

    let appliedAdditiveUpgrade = false;

    // Apply non-destructive Phase 7 additive DDL only when core dependency tables exist
    if (
      missingCoreTables.length === 0 &&
      (missingPaymentColumns.length > 0 || missingPhase7Tables.length > 0)
    ) {
      await db.execute(sql`
        ALTER TABLE payments
          ADD COLUMN IF NOT EXISTS gateway_order_id TEXT,
          ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT,
          ADD COLUMN IF NOT EXISTS gateway_refund_id TEXT,
          ADD COLUMN IF NOT EXISTS gateway_mode TEXT NOT NULL DEFAULT 'test'
      `);

      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_order_id_uidx
          ON payments (gateway_order_id)
          WHERE gateway_order_id IS NOT NULL
      `);

      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_payment_id_uidx
          ON payments (gateway_payment_id)
          WHERE gateway_payment_id IS NOT NULL
      `);

      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS payment_webhook_events (
          id SERIAL PRIMARY KEY,
          provider TEXT NOT NULL DEFAULT 'razorpay',
          event_id TEXT NOT NULL UNIQUE,
          event_type TEXT NOT NULL,
          gateway_order_id TEXT,
          gateway_payment_id TEXT,
          booking_id INTEGER REFERENCES bookings(id) ON DELETE SET NULL,
          processing_status TEXT NOT NULL DEFAULT 'processed',
          payload_hash TEXT NOT NULL,
          received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS payment_webhook_events_booking_idx
          ON payment_webhook_events (booking_id)
      `);

      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS payment_webhook_events_order_idx
          ON payment_webhook_events (gateway_order_id)
      `);

      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS qr_gate_events (
          id SERIAL PRIMARY KEY,
          token_jti TEXT NOT NULL UNIQUE,
          purpose TEXT NOT NULL CHECK (purpose IN ('entry', 'exit')),
          booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
          session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL,
          location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
          slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE CASCADE,
          verified_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
          actor_role TEXT NOT NULL,
          issued_at TIMESTAMPTZ NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS qr_gate_events_booking_idx
          ON qr_gate_events (booking_id)
      `);

      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS qr_gate_events_location_time_idx
          ON qr_gate_events (location_id, verified_at DESC)
      `);

      appliedAdditiveUpgrade = true;
      missingPhase7Tables = [];
      missingPaymentColumns = [];
    }

    const schemaReady =
      missingCoreTables.length === 0 &&
      missingPhase7Tables.length === 0 &&
      missingPaymentColumns.length === 0;

    return {
      databaseConfigured: true,
      databaseConnected: true,
      databaseConfigSource: conn.configSource,
      schemaReady,
      missingCoreTables,
      missingPhase7Tables,
      missingPaymentColumns,
      missingCameraMappingColumns: [],
      uuidPrimaryKeys,
      appliedAdditiveUpgrade,
      appliedCameraMappingUpgrade: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Schema verification query failed';
    return {
      databaseConfigured: true,
      databaseConnected: true,
      databaseConfigSource: conn.configSource,
      schemaReady: false,
      missingCoreTables: [],
      missingPhase7Tables: [],
      missingPaymentColumns: [],
      missingCameraMappingColumns: [],
      uuidPrimaryKeys: [],
      appliedAdditiveUpgrade: false,
      appliedCameraMappingUpgrade: false,
      error: message,
    };
  }
}
