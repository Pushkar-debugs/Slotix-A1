import { sql } from 'drizzle-orm';
import { db, isDatabaseConfigured } from '../db/index.ts';

/**
 * Phase 12 additive schema for parking operations, configuration and analytics.
 *
 * Every statement is idempotent (CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT
 * EXISTS) and strictly additive: nothing is dropped, rewritten or backfilled
 * destructively. It runs once per server start after the core schema check.
 */
const DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS parking_categories (
     id SERIAL PRIMARY KEY,
     code TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     vehicle_type TEXT NOT NULL DEFAULT 'car',
     hourly_rate_cents INTEGER NOT NULL,
     capacity INTEGER NOT NULL DEFAULT 0,
     description TEXT DEFAULT '',
     is_active BOOLEAN NOT NULL DEFAULT TRUE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS parking_categories_active_idx ON parking_categories (is_active)`,
  `ALTER TABLE parking_slots ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES parking_categories(id) ON DELETE SET NULL`,
  `CREATE TABLE IF NOT EXISTS operating_hours (
     id SERIAL PRIMARY KEY,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     day_of_week INTEGER NOT NULL,
     open_time TEXT NOT NULL DEFAULT '00:00',
     close_time TEXT NOT NULL DEFAULT '23:59',
     is_closed BOOLEAN NOT NULL DEFAULT FALSE,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT operating_hours_day_check CHECK (day_of_week BETWEEN 0 AND 6)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS operating_hours_location_day_idx ON operating_hours (location_id, day_of_week)`,
  `CREATE TABLE IF NOT EXISTS facility_closures (
     id SERIAL PRIMARY KEY,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     starts_at TIMESTAMPTZ NOT NULL,
     ends_at TIMESTAMPTZ NOT NULL,
     reason TEXT NOT NULL DEFAULT '',
     created_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS facility_closures_location_idx ON facility_closures (location_id, starts_at)`,
  `CREATE TABLE IF NOT EXISTS parking_extensions (
     id SERIAL PRIMARY KEY,
     session_id INTEGER NOT NULL REFERENCES parking_sessions(id) ON DELETE CASCADE,
     booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
     user_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     additional_minutes INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'approved',
     previous_expected_exit_time TIMESTAMPTZ NOT NULL,
     new_expected_exit_time TIMESTAMPTZ NOT NULL,
     additional_charge_cents INTEGER NOT NULL DEFAULT 0,
     decision_reason TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS parking_extensions_session_idx ON parking_extensions (session_id)`,
  `CREATE INDEX IF NOT EXISTS parking_extensions_location_idx ON parking_extensions (location_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS feedback (
     id SERIAL PRIMARY KEY,
     booking_id INTEGER NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE CASCADE,
     session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL,
     user_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
     comment TEXT DEFAULT '',
     admin_notes TEXT DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS feedback_location_idx ON feedback (location_id)`,
  `CREATE INDEX IF NOT EXISTS feedback_user_idx ON feedback (user_profile_id)`,
  `CREATE TABLE IF NOT EXISTS emergency_contacts (
     id SERIAL PRIMARY KEY,
     user_profile_id INTEGER NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
     contact_name TEXT NOT NULL,
     relationship TEXT NOT NULL DEFAULT 'Family',
     phone TEXT NOT NULL,
     alternate_phone TEXT DEFAULT '',
     notes TEXT DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS support_messages (
     id SERIAL PRIMARY KEY,
     report_id INTEGER NOT NULL REFERENCES support_reports(id) ON DELETE CASCADE,
     author_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     author_role TEXT NOT NULL,
     body TEXT NOT NULL,
     is_internal BOOLEAN NOT NULL DEFAULT FALSE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS support_messages_report_idx ON support_messages (report_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS booking_disputes (
     id SERIAL PRIMARY KEY,
     dispute_ref TEXT NOT NULL UNIQUE,
     booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
     raised_by_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     category TEXT NOT NULL DEFAULT 'charge_disagreement',
     description TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'open',
     resolution_notes TEXT DEFAULT '',
     resolved_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS booking_disputes_location_idx ON booking_disputes (location_id, status)`,
  `CREATE TABLE IF NOT EXISTS booking_modification_requests (
     id SERIAL PRIMARY KEY,
     booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
     user_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     requested_start_time TIMESTAMPTZ NOT NULL,
     requested_end_time TIMESTAMPTZ NOT NULL,
     requested_slot_id INTEGER REFERENCES parking_slots(id) ON DELETE SET NULL,
     reason TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'pending',
     reviewed_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     review_notes TEXT DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS booking_mod_requests_location_idx ON booking_modification_requests (location_id, status)`,
  `CREATE TABLE IF NOT EXISTS occupancy_verifications (
     id SERIAL PRIMARY KEY,
     session_id INTEGER REFERENCES parking_sessions(id) ON DELETE CASCADE,
     slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE CASCADE,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     observed_plate TEXT DEFAULT '',
     status TEXT NOT NULL DEFAULT 'mismatch',
     notes TEXT DEFAULT '',
     verified_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS occupancy_verifications_location_idx ON occupancy_verifications (location_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS slot_conflict_resolutions (
     id SERIAL PRIMARY KEY,
     slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE CASCADE,
     booking_id_a INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
     booking_id_b INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
     status TEXT NOT NULL DEFAULT 'resolved',
     resolution_notes TEXT NOT NULL,
     resolved_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS slot_conflict_resolutions_slot_idx ON slot_conflict_resolutions (slot_id)`,
  `CREATE TABLE IF NOT EXISTS notifications (
     id SERIAL PRIMARY KEY,
     recipient_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     category TEXT NOT NULL DEFAULT 'general',
     title TEXT NOT NULL,
     body TEXT NOT NULL DEFAULT '',
     entity_type TEXT DEFAULT '',
     entity_id TEXT DEFAULT '',
     is_read BOOLEAN NOT NULL DEFAULT FALSE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications (recipient_profile_id, is_read)`,
  `CREATE TABLE IF NOT EXISTS backup_records (
     id SERIAL PRIMARY KEY,
     requested_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     status TEXT NOT NULL DEFAULT 'running',
     file_name TEXT DEFAULT '',
     size_bytes INTEGER DEFAULT 0,
     error_message TEXT DEFAULT '',
     started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     completed_at TIMESTAMPTZ
   )`,
  // System-wide notification preferences live in the existing system_settings table.
  `INSERT INTO system_settings (key, value, category, description) VALUES
     ('notify_booking_enabled', 'true', 'notifications', 'Booking confirmation notifications'),
     ('notify_entry_enabled', 'true', 'notifications', 'Vehicle entry confirmation notifications'),
     ('notify_exit_enabled', 'true', 'notifications', 'Vehicle exit confirmation notifications'),
     ('notify_overstay_enabled', 'true', 'notifications', 'Overstay alerts and extension decisions'),
     ('notify_support_enabled', 'true', 'notifications', 'Support ticket reply notifications')
   ON CONFLICT (key) DO NOTHING`,

  // Phase 13 RTSP Camera & ANPR: Update cameras table for RTSP-based scanning.
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS rtsp_url TEXT`,
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT FALSE`,
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ`,
  `ALTER TABLE cameras ALTER COLUMN protocol SET DEFAULT 'RTSP'`,
  `ALTER TABLE cameras ALTER COLUMN status SET DEFAULT 'disabled'`,
  `ALTER TABLE cctv_events ALTER COLUMN source_system SET DEFAULT 'rtsp-anpr'`,
  `ALTER TABLE cctv_events ALTER COLUMN source_system TYPE TEXT`,

  // Phase 14 ANPR: camera entry/exit designation + evidence + session matching.
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS direction TEXT NOT NULL DEFAULT 'both'`,
  // Phase 15: camera sign-in for credential-protected RTSP servers.
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS username TEXT DEFAULT ''`,
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS password TEXT DEFAULT ''`,
  // Phase 16: demo traffic video source for ANPR testing.
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'rtsp'`,
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS video_path TEXT DEFAULT ''`,
  `ALTER TABLE cameras ADD COLUMN IF NOT EXISTS video_original_name TEXT DEFAULT ''`,
  `ALTER TABLE cctv_events ADD COLUMN IF NOT EXISTS vehicle_image_ref TEXT DEFAULT ''`,
  `ALTER TABLE cctv_events ADD COLUMN IF NOT EXISTS plate_image_ref TEXT DEFAULT ''`,
  `ALTER TABLE cctv_events ADD COLUMN IF NOT EXISTS match_status TEXT DEFAULT 'unmatched'`,
  `ALTER TABLE cctv_events ADD COLUMN IF NOT EXISTS session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL`,
  `CREATE INDEX IF NOT EXISTS cctv_events_location_time_idx ON cctv_events (location_id, event_timestamp DESC)`,
  `CREATE INDEX IF NOT EXISTS cctv_events_plate_idx ON cctv_events (plate_text)`,
  `CREATE INDEX IF NOT EXISTS cameras_location_enabled_idx ON cameras (location_id, enabled)`,
];

export interface FeatureSchemaReport {
  configured: boolean;
  applied: boolean;
  error?: string;
}

export async function ensureFeatureSchema(): Promise<FeatureSchemaReport> {
  if (!isDatabaseConfigured()) {
    return { configured: false, applied: false };
  }
  try {
    for (const statement of DDL) {
      await db.execute(sql.raw(statement));
    }
    return { configured: true, applied: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown feature schema error';
    console.error('[Slotix DB] Phase 12 schema application failed:', message);
    return { configured: true, applied: false, error: message };
  }
}
