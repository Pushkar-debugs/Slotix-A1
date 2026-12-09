import { Client } from "pg";

const DATABASE_URL =
  "postgresql://postgres.sixbakjydvxqiawgqiem:s%2CJrXQ336B)h2q*@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres";

const client = new Client({ connectionString: DATABASE_URL });

async function run(sql, params) {
  console.log("RUN:", sql.split("\n")[0].slice(0, 96));
  await client.query(sql, params);
}

function redact(url) {
  const u = new URL(url);
  return u.host + u.pathname;
}

async function main() {
  await client.connect();
  console.log("Connected:", redact(DATABASE_URL));

  // --- 0. Capture the backup row info we need for local_credentials ---
  const backupRow = await client.query(
    "SELECT id, uid, email, full_name, phone, role, status, created_at, updated_at FROM _profiles_backup LIMIT 1"
  );
  if (backupRow.rowCount === 0) {
    throw new Error("No row in _profiles_backup — can't restore profiles");
  }
  const b = backupRow.rows[0];
  console.log("Backup row email:", b.email, "role:", b.role);

  // --- 1. Create profiles (SERIAL PK, exactly as 001 expects) ---
  console.log("\n#1 Creating profiles (SERIAL)...");
  await run(`
    CREATE TABLE public.profiles (
      id SERIAL PRIMARY KEY,
      uid TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      phone TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'normal_user',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS profiles_role_idx ON public.profiles (role);
  `);

  // --- 2. Restore the profiles row from backup (by uid/email uniqueness) ---
  console.log("\n#2 Restoring profiles row from _profiles_backup...");
  await run(`
    INSERT INTO profiles (uid, email, full_name, phone, role, status, created_at, updated_at)
    SELECT uid, email, full_name, phone, role, status, created_at, updated_at
    FROM _profiles_backup
    ON CONFLICT (email) DO NOTHING
  `);
  const prof = await client.query("SELECT id, email, role, uid FROM profiles");
  console.log("Restored profiles row:", prof.rows.length, prof.rows.map((r) => r.id + " / " + r.email + " / " + r.role).join(", "));
  const restoredProfileId = prof.rows[0]?.id;

  // --- 3. Create the rest of 001 core tables ---
  console.log("\n#3 Creating 001 core tables...");
  await run(`
    CREATE TABLE public.parking_locations (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      city TEXT NOT NULL,
      latitude DOUBLE PRECISION NOT NULL,
      longitude DOUBLE PRECISION NOT NULL,
      hourly_rate_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      opening_hours TEXT NOT NULL DEFAULT '24/7',
      is_open_247 BOOLEAN NOT NULL DEFAULT true,
      status TEXT NOT NULL DEFAULT 'active',
      supported_vehicle_types TEXT NOT NULL DEFAULT '["car","suv","motorcycle"]',
      description TEXT DEFAULT '',
      is_demo_data BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS parking_locations_status_idx ON public.parking_locations (status);
    CREATE INDEX IF NOT EXISTS parking_locations_coords_idx ON public.parking_locations (latitude, longitude);
  `);
  await run(`
    CREATE TABLE public.manager_location_assignments (
      id SERIAL PRIMARY KEY,
      manager_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
      active BOOLEAN NOT NULL DEFAULT true,
      assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS manager_location_unique_idx
      ON public.manager_location_assignments (manager_profile_id, location_id);
  `);
  await run(`
    CREATE TABLE public.parking_zones (
      id SERIAL PRIMARY KEY,
      location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      floor TEXT NOT NULL DEFAULT 'Level 1',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS parking_zones_location_idx ON public.parking_zones (location_id);
  `);
  await run(`
    CREATE TABLE public.parking_slots (
      id SERIAL PRIMARY KEY,
      location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
      zone_id INTEGER NOT NULL REFERENCES public.parking_zones(id) ON DELETE CASCADE,
      slot_code TEXT NOT NULL,
      vehicle_type TEXT NOT NULL DEFAULT 'car',
      operational_status TEXT NOT NULL DEFAULT 'available',
      override_reason TEXT DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS parking_slots_location_code_idx
      ON public.parking_slots (location_id, slot_code);
    CREATE INDEX IF NOT EXISTS parking_slots_location_status_idx
      ON public.parking_slots (location_id, operational_status);
  `);
  await run(`
    CREATE TABLE public.vehicles (
      id SERIAL PRIMARY KEY,
      owner_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      plate_number TEXT NOT NULL,
      vehicle_type TEXT NOT NULL DEFAULT 'car',
      make TEXT NOT NULL,
      model TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT 'Silver',
      is_default BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vehicles_owner_idx ON public.vehicles (owner_profile_id);
    CREATE UNIQUE INDEX IF NOT EXISTS vehicles_owner_plate_idx
      ON public.vehicles (owner_profile_id, plate_number);
  `);
  await run(`
    CREATE TABLE public.bookings (
      id SERIAL PRIMARY KEY,
      booking_ref TEXT NOT NULL UNIQUE,
      user_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      vehicle_id INTEGER NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
      location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE RESTRICT,
      slot_id INTEGER NOT NULL REFERENCES public.parking_slots(id) ON DELETE RESTRICT,
      booking_type TEXT NOT NULL DEFAULT 'instant',
      start_time TIMESTAMPTZ NOT NULL,
      end_time TIMESTAMPTZ NOT NULL,
      total_amount_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      status TEXT NOT NULL DEFAULT 'pending_payment',
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      cancellation_reason TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS bookings_user_idx ON public.bookings (user_profile_id);
    CREATE INDEX IF NOT EXISTS bookings_slot_window_idx ON public.bookings (slot_id, start_time, end_time);
    CREATE INDEX IF NOT EXISTS bookings_location_idx ON public.bookings (location_id);
  `);
  await run(`
    CREATE TABLE public.parking_sessions (
      id SERIAL PRIMARY KEY,
      booking_id INTEGER NOT NULL UNIQUE REFERENCES public.bookings(id) ON DELETE CASCADE,
      user_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      vehicle_id INTEGER NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
      location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE RESTRICT,
      slot_id INTEGER NOT NULL REFERENCES public.parking_slots(id) ON DELETE RESTRICT,
      entry_time TIMESTAMPTZ NOT NULL,
      expected_exit_time TIMESTAMPTZ NOT NULL,
      exit_time TIMESTAMPTZ,
      extended_minutes INTEGER NOT NULL DEFAULT 0,
      additional_charge_cents INTEGER NOT NULL DEFAULT 0,
      final_charge_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      entry_method TEXT NOT NULL DEFAULT 'qr_pass',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS parking_sessions_user_idx ON public.parking_sessions (user_profile_id);
    CREATE INDEX IF NOT EXISTS parking_sessions_location_idx ON public.parking_sessions (location_id);
  `);
  await run(`
    CREATE TABLE public.payments (
      id SERIAL PRIMARY KEY,
      booking_id INTEGER NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
      session_id INTEGER REFERENCES public.parking_sessions(id) ON DELETE SET NULL,
      user_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      provider TEXT NOT NULL DEFAULT 'slotix_hosted_checkout',
      provider_reference TEXT NOT NULL UNIQUE,
      payment_method_label TEXT NOT NULL DEFAULT 'Hosted Tokenized Checkout',
      status TEXT NOT NULL DEFAULT 'pending',
      verified_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS payments_user_idx ON public.payments (user_profile_id);
    CREATE INDEX IF NOT EXISTS payments_location_idx ON public.payments (location_id);
  `);
  await run(`
    CREATE TABLE public.support_reports (
      id SERIAL PRIMARY KEY,
      report_ref TEXT NOT NULL UNIQUE,
      user_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      location_id INTEGER REFERENCES public.parking_locations(id) ON DELETE SET NULL,
      booking_id INTEGER REFERENCES public.bookings(id) ON DELETE SET NULL,
      category TEXT NOT NULL DEFAULT 'booking_issue',
      priority TEXT NOT NULL DEFAULT 'medium',
      subject TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      resolution_notes TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS support_reports_user_idx ON public.support_reports (user_profile_id);
  `);
  await run(`
    CREATE TABLE public.cameras (
      id SERIAL PRIMARY KEY,
      source_camera_id TEXT NOT NULL UNIQUE,
      location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
      zone_id INTEGER REFERENCES public.parking_zones(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      protocol TEXT NOT NULL DEFAULT 'ONVIF',
      status TEXT NOT NULL DEFAULT 'unconfigured',
      last_seen_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS cameras_location_idx ON public.cameras (location_id);
  `);
  await run(`
    CREATE TABLE public.cctv_events (
      id SERIAL PRIMARY KEY,
      source_system TEXT NOT NULL DEFAULT 'opennvr-test-adapter',
      source_camera_id TEXT NOT NULL,
      location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
      source_event_id TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      event_timestamp TIMESTAMPTZ NOT NULL,
      confidence DOUBLE PRECISION NOT NULL,
      plate_text TEXT DEFAULT '',
      matched_booking_ref TEXT DEFAULT '',
      review_status TEXT NOT NULL DEFAULT 'pending',
      reviewed_by_profile_id INTEGER REFERENCES public.profiles(id) ON DELETE SET NULL,
      review_notes TEXT DEFAULT '',
      evidence_reference TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS cctv_events_location_idx ON public.cctv_events (location_id);
    CREATE INDEX IF NOT EXISTS cctv_events_review_idx ON public.cctv_events (review_status);
  `);
  await run(`
    CREATE TABLE public.operational_reports (
      id SERIAL PRIMARY KEY,
      location_id INTEGER REFERENCES public.parking_locations(id) ON DELETE CASCADE,
      created_by_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      report_type TEXT NOT NULL DEFAULT 'shift_handover',
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      metrics_json TEXT NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS operational_reports_location_idx ON public.operational_reports (location_id);
  `);
  await run(`
    CREATE TABLE public.system_settings (
      id SERIAL PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'security',
      description TEXT NOT NULL DEFAULT '',
      updated_by_profile_id INTEGER REFERENCES public.profiles(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await run(`
    CREATE TABLE public.audit_logs (
      id SERIAL PRIMARY KEY,
      actor_profile_id INTEGER REFERENCES public.profiles(id) ON DELETE SET NULL,
      actor_email TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON public.audit_logs (created_at);
  `);

  // --- 4. Apply 002 (Phase 7 additive) ---
  console.log("\n#4 Applying 002 Phase 7 additive...");
  await run(`
    ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS gateway_order_id TEXT,
      ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT,
      ADD COLUMN IF NOT EXISTS gateway_refund_id TEXT,
      ADD COLUMN IF NOT EXISTS gateway_mode TEXT NOT NULL DEFAULT 'test';
    CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_order_id_uidx
      ON payments (gateway_order_id)
      WHERE gateway_order_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_payment_id_uidx
      ON payments (gateway_payment_id)
      WHERE gateway_payment_id IS NOT NULL;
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
    );
    CREATE INDEX IF NOT EXISTS payment_webhook_events_booking_idx
      ON payment_webhook_events (booking_id);
    CREATE INDEX IF NOT EXISTS payment_webhook_events_order_idx
      ON payment_webhook_events (gateway_order_id);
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
    );
    CREATE INDEX IF NOT EXISTS qr_gate_events_booking_idx
      ON qr_gate_events (booking_id);
    CREATE INDEX IF NOT EXISTS qr_gate_events_location_time_idx
      ON qr_gate_events (location_id, verified_at DESC);
  `);

  // --- 5. Apply Phase 12 feature schema (exact featureSchema.ts DDL) ---
  console.log("\n#5 Applying Phase 12 feature schema...");
  await run(`CREATE TABLE IF NOT EXISTS parking_categories (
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
   )`);
  await run(`CREATE INDEX IF NOT EXISTS parking_categories_active_idx ON parking_categories (is_active)`);
  await run(`ALTER TABLE parking_slots ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES parking_categories(id) ON DELETE SET NULL`);
  await run(`CREATE TABLE IF NOT EXISTS operating_hours (
     id SERIAL PRIMARY KEY,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     day_of_week INTEGER NOT NULL,
     open_time TEXT NOT NULL DEFAULT '00:00',
     close_time TEXT NOT NULL DEFAULT '23:59',
     is_closed BOOLEAN NOT NULL DEFAULT FALSE,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT operating_hours_day_check CHECK (day_of_week BETWEEN 0 AND 6)
   )`);
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS operating_hours_location_day_idx ON operating_hours (location_id, day_of_week)`);
  await run(`CREATE TABLE IF NOT EXISTS facility_closures (
     id SERIAL PRIMARY KEY,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     starts_at TIMESTAMPTZ NOT NULL,
     ends_at TIMESTAMPTZ NOT NULL,
     reason TEXT NOT NULL DEFAULT '',
     created_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`);
  await run(`CREATE INDEX IF NOT EXISTS facility_closures_location_idx ON facility_closures (location_id, starts_at)`);
  await run(`CREATE TABLE IF NOT EXISTS parking_extensions (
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
   )`);
  await run(`CREATE INDEX IF NOT EXISTS parking_extensions_session_idx ON parking_extensions (session_id)`);
  await run(`CREATE INDEX IF NOT EXISTS parking_extensions_location_idx ON parking_extensions (location_id, created_at)`);
  await run(`CREATE TABLE IF NOT EXISTS feedback (
     id SERIAL PRIMARY KEY,
     booking_id INTEGER NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE CASCADE,
     session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL,
     user_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
     comment TEXT DEFAULT '',
     admin_notes TEXT DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`);
  await run(`CREATE INDEX IF NOT EXISTS feedback_location_idx ON feedback (location_id)`);
  await run(`CREATE INDEX IF NOT EXISTS feedback_user_idx ON feedback (user_profile_id)`);
  await run(`CREATE TABLE IF NOT EXISTS emergency_contacts (
     id SERIAL PRIMARY KEY,
     user_profile_id INTEGER NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
     contact_name TEXT NOT NULL,
     relationship TEXT NOT NULL DEFAULT 'Family',
     phone TEXT NOT NULL,
     alternate_phone TEXT DEFAULT '',
     notes TEXT DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`);
  await run(`CREATE TABLE IF NOT EXISTS support_messages (
     id SERIAL PRIMARY KEY,
     report_id INTEGER NOT NULL REFERENCES support_reports(id) ON DELETE CASCADE,
     author_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     author_role TEXT NOT NULL,
     body TEXT NOT NULL,
     is_internal BOOLEAN NOT NULL DEFAULT FALSE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`);
  await run(`CREATE INDEX IF NOT EXISTS support_messages_report_idx ON support_messages (report_id, created_at)`);
  await run(`CREATE TABLE IF NOT EXISTS booking_disputes (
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
   )`);
  await run(`CREATE INDEX IF NOT EXISTS booking_disputes_location_idx ON booking_disputes (location_id, status)`);
  await run(`CREATE TABLE IF NOT EXISTS booking_modification_requests (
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
   )`);
  await run(`CREATE INDEX IF NOT EXISTS booking_mod_requests_location_idx ON booking_modification_requests (location_id, status)`);
  await run(`CREATE TABLE IF NOT EXISTS occupancy_verifications (
     id SERIAL PRIMARY KEY,
     session_id INTEGER REFERENCES parking_sessions(id) ON DELETE CASCADE,
     slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE CASCADE,
     location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
     observed_plate TEXT DEFAULT '',
     status TEXT NOT NULL DEFAULT 'mismatch',
     notes TEXT DEFAULT '',
     verified_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`);
  await run(`CREATE INDEX IF NOT EXISTS occupancy_verifications_location_idx ON occupancy_verifications (location_id, created_at)`);
  await run(`CREATE TABLE IF NOT EXISTS slot_conflict_resolutions (
     id SERIAL PRIMARY KEY,
     slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE CASCADE,
     booking_id_a INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
     booking_id_b INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
     status TEXT NOT NULL DEFAULT 'resolved',
     resolution_notes TEXT NOT NULL,
     resolved_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`);
  await run(`CREATE INDEX IF NOT EXISTS slot_conflict_resolutions_slot_idx ON slot_conflict_resolutions (slot_id)`);
  await run(`CREATE TABLE IF NOT EXISTS notifications (
     id SERIAL PRIMARY KEY,
     recipient_profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
     category TEXT NOT NULL DEFAULT 'general',
     title TEXT NOT NULL,
     body TEXT NOT NULL DEFAULT '',
     entity_type TEXT DEFAULT '',
     entity_id TEXT DEFAULT '',
     is_read BOOLEAN NOT NULL DEFAULT FALSE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`);
  await run(`CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications (recipient_profile_id, is_read)`);
  await run(`CREATE TABLE IF NOT EXISTS backup_records (
     id SERIAL PRIMARY KEY,
     requested_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
     status TEXT NOT NULL DEFAULT 'running',
     file_name TEXT DEFAULT '',
     size_bytes INTEGER DEFAULT 0,
     error_message TEXT DEFAULT '',
     started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     completed_at TIMESTAMPTZ
   )`);
  await run(`INSERT INTO system_settings (key, value, category, description) VALUES
     ('notify_booking_enabled', 'true', 'notifications', 'Booking confirmation notifications'),
     ('notify_entry_enabled', 'true', 'notifications', 'Vehicle entry confirmation notifications'),
     ('notify_exit_enabled', 'true', 'notifications', 'Vehicle exit confirmation notifications'),
     ('notify_overstay_enabled', 'true', 'notifications', 'Overstay alerts and extension decisions'),
     ('notify_support_enabled', 'true', 'notifications', 'Support ticket reply notifications')
   ON CONFLICT (key) DO NOTHING`);
  await run(`ALTER TABLE cameras ADD COLUMN IF NOT EXISTS rtsp_url TEXT`);
  await run(`ALTER TABLE cameras ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT FALSE`);
  await run(`ALTER TABLE cameras ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ`);
  await run(`ALTER TABLE cameras DROP COLUMN IF EXISTS opennvr_camera_id`);
  await run(`DROP INDEX IF EXISTS cameras_opennvr_camera_id_uidx`);
  await run(`ALTER TABLE cameras ALTER COLUMN protocol SET DEFAULT 'RTSP'`);
  await run(`ALTER TABLE cameras ALTER COLUMN status SET DEFAULT 'disabled'`);
  await run(`ALTER TABLE cctv_events ALTER COLUMN source_system SET DEFAULT 'rtsp-anpr'`);
  await run(`ALTER TABLE cctv_events ALTER COLUMN source_system TYPE TEXT`);

  // --- 6. Rebuild local_credentials to match ensureLocalCredentialTable() ---
  //    (SERIAL id + INTEGER profile_id REFERENCES profiles(id))
  console.log("\n#6 Rebuilding local_credentials (SERIAL id + INTEGER profile_id)...");
  await run(`DROP TABLE IF EXISTS local_credentials CASCADE`);
  await run(`DROP INDEX IF EXISTS local_credentials_profile_idx CASCADE`);
  await run(`DROP INDEX IF EXISTS local_credentials_email_idx`);
  await run(`DROP INDEX IF EXISTS local_credentials_uid_idx`);
  await run(`DROP INDEX IF EXISTS local_credentials_username_idx`);

  await run(`
    CREATE TABLE public.local_credentials (
      id SERIAL PRIMARY KEY,
      profile_id INTEGER NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
      email TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_login_at TIMESTAMPTZ
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS local_credentials_profile_idx ON public.local_credentials (profile_id)`);
  await run(`ALTER TABLE local_credentials ADD COLUMN IF NOT EXISTS username TEXT NOT NULL DEFAULT ''`);

  // Re-create the admin credential row, pointed at the restored SERIAL profile id.
  console.log("\n#7 Re-creating admin local_credentials row...");
  const knownCred = {
    email: "hvjadhav19@gmail.com",
    username: "Jadhav",
    password_hash: "scrypt$cf11c7a4a3ccf1ddeba193c1afee4e29$3c3036ed7f3b3ea461b2f3fbaf40024854c67dcf5a976b6e6579ea80ba581b9cbee610508248628a5a64219331b8bf3e8da49f55e2292657ffe9c84053ade2d2",
  };
  await run(
    `INSERT INTO local_credentials (profile_id, email, username, password_hash, created_at, updated_at)
     SELECT $1, $2, $3, $4, NOW(), NOW()
     WHERE NOT EXISTS (SELECT 1 FROM local_credentials WHERE email = $2)`,
    [restoredProfileId, knownCred.email, knownCred.username, knownCred.password_hash]
  );
  console.log("local_credentials row count:", (await client.query("SELECT COUNT(*) AS n FROM local_credentials")).rows[0].n);

  // --- 8. Clean up backup temp table ---
  console.log("\n#8 Cleaning up _profiles_backup...");
  await run(`DROP TABLE IF EXISTS _profiles_backup CASCADE`);

  // --- 9. Verify id types on ALL tables ---
  console.log("\n#9 Verify id column types on every table:");
  const allTables = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`);
  for (const r of allTables.rows) {
    const t = r.table_name;
    const idType = await client.query(
      `SELECT data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='${t}' AND column_name='id'`
    );
    console.log("  ", t.padEnd(30), "=> id:", idType.rows[0] ? idType.rows[0].data_type : "NO ID COLUMN");
  }

  // --- 10. FK sanity checks ---
  console.log("\n#10 FK sanity checks:");
  const checks = [
    ["vehicles.owner_profile_id -> profiles.id", `SELECT COUNT(*) AS n FROM vehicles v JOIN profiles p ON v.owner_profile_id = p.id`],
    ["bookings.user_profile_id -> profiles.id", `SELECT COUNT(*) AS n FROM bookings b JOIN profiles p ON b.user_profile_id = p.id`],
    ["payments.user_profile_id -> profiles.id", `SELECT COUNT(*) AS n FROM payments p JOIN profiles pr ON p.user_profile_id = pr.id`],
    ["local_credentials.profile_id -> profiles.id", `SELECT COUNT(*) AS n FROM local_credentials lc JOIN profiles p ON lc.profile_id = p.id`],
    ["support_reports.user_profile_id -> profiles.id", `SELECT COUNT(*) AS n FROM support_reports sr JOIN profiles p ON sr.user_profile_id = p.id`],
    ["parking_sessions.user_profile_id -> profiles.id", `SELECT COUNT(*) AS n FROM parking_sessions ps JOIN profiles p ON ps.user_profile_id = p.id`],
    ["notifications.recipient_profile_id -> profiles.id", `SELECT COUNT(*) AS n FROM notifications n JOIN profiles p ON n.recipient_profile_id = p.id`],
  ];
  for (const [label, sql] of checks) {
    const r = await client.query(sql);
    console.log("  ", label.padEnd(48), "=> joined rows:", r.rows[0].n);
  }

  await client.end();
  console.log("\nDone. DB now matches schema.ts + featureSchema.ts + localAuth.ts expectations.");
}

main().catch((e) => {
  console.error("FATAL:", e);
  (async () => { try { await client.end(); } catch {} })();
  process.exit(1);
});
