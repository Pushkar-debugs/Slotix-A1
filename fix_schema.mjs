import { Client } from "pg";

const DATABASE_URL = "postgresql://postgres.sixbakjydvxqiawgqiem:s%2CJrXQ336B)h2q*@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres";

const client = new Client({ connectionString: DATABASE_URL });

async function run(sql) {
  console.log("RUN:", sql.split("\n")[0].slice(0, 90));
  await client.query(sql);
}

async function renameIfExists(table, from, to) {
  // Supabase/PostgreSQL: ALTER TABLE ... RENAME COLUMN old TO new.
  // IF EXISTS is supported in PG 15+ as RENAME COLUMN IF EXISTS.
  await run(`ALTER TABLE ${table} RENAME COLUMN IF EXISTS ${from} TO ${to}`);
}

async function main() {
  await client.connect();
  console.log("Connected to Supabase PostgreSQL.");

  // 1. Create things that other steps depend on FIRST.
  await run(`
    CREATE TABLE IF NOT EXISTS parking_sessions (
      id SERIAL PRIMARY KEY,
      booking_id INTEGER NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE CASCADE,
      user_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
      location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE RESTRICT,
      slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE RESTRICT,
      entry_time TIMESTAMPTZ NOT NULL,
      expected_exit_time TIMESTAMPTZ NOT NULL,
      exit_time TIMESTAMPTZ,
      extended_minutes INTEGER NOT NULL DEFAULT 0,
      additional_charge_cents INTEGER NOT NULL DEFAULT 0,
      final_charge_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      entry_method TEXT NOT NULL DEFAULT 'qr_pass',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS parking_sessions_user_idx ON parking_sessions (user_profile_id)`);
  await run(`CREATE INDEX IF NOT EXISTS parking_sessions_location_idx ON parking_sessions (location_id)`);

  // 2. Rename user_id -> *_profile_id where the code expects that naming.
  //    Safe to run even if the column is already named correctly.
  try {
    await renameIfExists("vehicles", "user_id", "owner_profile_id");
    await renameIfExists("payments", "user_id", "user_profile_id");
    await renameIfExists("bookings", "user_id", "user_profile_id");
    console.log("Renamed user_id -> *_profile_id where present.");
  } catch (e) {
    console.error("Rename step error:", e.message);
  }

  // 3. Add missing columns to existing core tables.
  await run(`
    ALTER TABLE parking_locations
      ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '',
      ADD COLUMN IF NOT EXISTS is_demo_data BOOLEAN NOT NULL DEFAULT true
  `);
  await run(`
    ALTER TABLE parking_slots
      ADD COLUMN IF NOT EXISTS override_reason TEXT DEFAULT ''
  `);
  await run(`
    ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS gateway_order_id TEXT,
      ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT,
      ADD COLUMN IF NOT EXISTS gateway_refund_id TEXT,
      ADD COLUMN IF NOT EXISTS gateway_mode TEXT NOT NULL DEFAULT 'test',
      ADD COLUMN IF NOT EXISTS payment_method_label TEXT NOT NULL DEFAULT 'Hosted Tokenized Checkout'
  `);
  await run(`
    CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_order_id_uidx
      ON payments (gateway_order_id)
      WHERE gateway_order_id IS NOT NULL
  `);
  await run(`
    CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_payment_id_uidx
      ON payments (gateway_payment_id)
      WHERE gateway_payment_id IS NOT NULL
  `);

  // 4. Missing tables.
  await run(`
    CREATE TABLE IF NOT EXISTS support_reports (
      id SERIAL PRIMARY KEY,
      report_ref TEXT NOT NULL UNIQUE,
      user_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      location_id INTEGER REFERENCES parking_locations(id) ON DELETE SET NULL,
      booking_id INTEGER REFERENCES bookings(id) ON DELETE SET NULL,
      category TEXT NOT NULL DEFAULT 'booking_issue',
      priority TEXT NOT NULL DEFAULT 'medium',
      subject TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      resolution_notes TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS support_reports_user_idx ON support_reports (user_profile_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS cameras (
      id SERIAL PRIMARY KEY,
      source_camera_id TEXT NOT NULL UNIQUE,
      location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
      zone_id INTEGER REFERENCES parking_zones(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      rtsp_url TEXT DEFAULT '',
      protocol TEXT NOT NULL DEFAULT 'RTSP',
      enabled BOOLEAN NOT NULL DEFAULT false,
      status TEXT NOT NULL DEFAULT 'disabled',
      last_seen_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS cameras_location_idx ON cameras (location_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS cctv_events (
      id SERIAL PRIMARY KEY,
      source_system TEXT NOT NULL DEFAULT 'rtsp-anpr',
      source_camera_id TEXT NOT NULL,
      location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
      source_event_id TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      event_timestamp TIMESTAMPTZ NOT NULL,
      confidence DOUBLE PRECISION NOT NULL,
      plate_text TEXT DEFAULT '',
      matched_booking_ref TEXT DEFAULT '',
      review_status TEXT NOT NULL DEFAULT 'pending',
      reviewed_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
      review_notes TEXT DEFAULT '',
      evidence_reference TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS cctv_events_location_idx ON cctv_events (location_id)`);
  await run(`CREATE INDEX IF NOT EXISTS cctv_events_review_idx ON cctv_events (review_status)`);

  await run(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      actor_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
      actor_email TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at)`);

  await run(`
    CREATE TABLE IF NOT EXISTS system_settings (
      id SERIAL PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'security',
      description TEXT NOT NULL DEFAULT '',
      updated_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS emergency_contacts (
      id SERIAL PRIMARY KEY,
      user_profile_id INTEGER NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
      contact_name TEXT NOT NULL,
      relationship TEXT NOT NULL DEFAULT 'Family',
      phone TEXT NOT NULL,
      alternate_phone TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      recipient_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      category TEXT NOT NULL DEFAULT 'general',
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      entity_type TEXT DEFAULT '',
      entity_id TEXT DEFAULT '',
      is_read BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications (recipient_profile_id, is_read)`);

  await run(`
    CREATE TABLE IF NOT EXISTS manager_location_assignments (
      id SERIAL PRIMARY KEY,
      manager_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
      active BOOLEAN NOT NULL DEFAULT true,
      assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS manager_location_unique_idx ON manager_location_assignments (manager_profile_id, location_id)`);

  await run(`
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
  await run(`CREATE INDEX IF NOT EXISTS payment_webhook_events_booking_idx ON payment_webhook_events (booking_id)`);
  await run(`CREATE INDEX IF NOT EXISTS payment_webhook_events_order_idx ON payment_webhook_events (gateway_order_id)`);

  await run(`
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
  await run(`CREATE INDEX IF NOT EXISTS qr_gate_events_booking_idx ON qr_gate_events (booking_id)`);
  await run(`CREATE INDEX IF NOT EXISTS qr_gate_events_location_time_idx ON qr_gate_events (location_id, verified_at DESC)`);

  // 5. Phase 12 feature tables (matches featureSchema.ts).
  await run(`
    CREATE TABLE IF NOT EXISTS parking_categories (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      vehicle_type TEXT NOT NULL DEFAULT 'car',
      hourly_rate_cents INTEGER NOT NULL,
      capacity INTEGER NOT NULL DEFAULT 0,
      description TEXT DEFAULT '',
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS parking_categories_active_idx ON parking_categories (is_active)`);

  await run(`
    ALTER TABLE parking_slots
      ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES parking_categories(id) ON DELETE SET NULL
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS operating_hours (
      id SERIAL PRIMARY KEY,
      location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
      day_of_week INTEGER NOT NULL,
      open_time TEXT NOT NULL DEFAULT '00:00',
      close_time TEXT NOT NULL DEFAULT '23:59',
      is_closed BOOLEAN NOT NULL DEFAULT false,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT operating_hours_day_check CHECK (day_of_week BETWEEN 0 AND 6)
    )
  `);
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS operating_hours_location_day_idx ON operating_hours (location_id, day_of_week)`);

  await run(`
    CREATE TABLE IF NOT EXISTS facility_closures (
      id SERIAL PRIMARY KEY,
      location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS facility_closures_location_idx ON facility_closures (location_id, starts_at)`);

  await run(`
    CREATE TABLE IF NOT EXISTS parking_extensions (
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
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS parking_extensions_session_idx ON parking_extensions (session_id)`);
  await run(`CREATE INDEX IF NOT EXISTS parking_extensions_location_idx ON parking_extensions (location_id, created_at)`);

  await run(`
    CREATE TABLE IF NOT EXISTS feedback (
      id SERIAL PRIMARY KEY,
      booking_id INTEGER NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE CASCADE,
      session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL,
      user_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment TEXT DEFAULT '',
      admin_notes TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS feedback_location_idx ON feedback (location_id)`);
  await run(`CREATE INDEX IF NOT EXISTS feedback_user_idx ON feedback (user_profile_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS support_messages (
      id SERIAL PRIMARY KEY,
      report_id INTEGER NOT NULL REFERENCES support_reports(id) ON DELETE CASCADE,
      author_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      author_role TEXT NOT NULL,
      body TEXT NOT NULL,
      is_internal BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS support_messages_report_idx ON support_messages (report_id, created_at)`);

  await run(`
    CREATE TABLE IF NOT EXISTS booking_disputes (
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
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS booking_disputes_location_idx ON booking_disputes (location_id, status)`);

  await run(`
    CREATE TABLE IF NOT EXISTS booking_modification_requests (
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
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS booking_mod_requests_location_idx ON booking_modification_requests (location_id, status)`);

  await run(`
    CREATE TABLE IF NOT EXISTS occupancy_verifications (
      id SERIAL PRIMARY KEY,
      session_id INTEGER REFERENCES parking_sessions(id) ON DELETE CASCADE,
      slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE CASCADE,
      location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
      observed_plate TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'mismatch',
      notes TEXT DEFAULT '',
      verified_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS occupancy_verifications_location_idx ON occupancy_verifications (location_id, created_at)`);

  await run(`
    CREATE TABLE IF NOT EXISTS slot_conflict_resolutions (
      id SERIAL PRIMARY KEY,
      slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE CASCADE,
      booking_id_a INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      booking_id_b INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'resolved',
      resolution_notes TEXT NOT NULL,
      resolved_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS slot_conflict_resolutions_slot_idx ON slot_conflict_resolutions (slot_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS backup_records (
      id SERIAL PRIMARY KEY,
      requested_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'running',
      file_name TEXT DEFAULT '',
      size_bytes INTEGER DEFAULT 0,
      error_message TEXT DEFAULT '',
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    )
  `);

  console.log("Schema sync complete.");
  await client.end();
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
