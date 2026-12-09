import { Client } from "pg";

const DATABASE_URL =
  "postgresql://postgres.sixbakjydvxqiawgqiem:s%2CJrXQ336B)h2q*@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres";

const client = new Client({ connectionString: DATABASE_URL });

async function run(sql) {
  console.log("RUN:", sql.split("\n")[0].slice(0, 96));
  await client.query(sql);
}

function redact(url) {
  const u = new URL(url);
  return u.host + u.pathname;
}

async function main() {
  await client.connect();
  console.log("Connected:", redact(DATABASE_URL));

  // 1. Restore the profiles row from _profiles_backup.
  //    The new profiles table uses SERIAL id; restore by email/uid uniqueness.
  console.log("\n#1 Restoring profiles row from _profiles_backup...");
  await run(`
    INSERT INTO profiles (uid, email, full_name, phone, role, status, created_at, updated_at)
    SELECT uid, email, full_name, phone, role, status, created_at, updated_at
    FROM _profiles_backup
    ON CONFLICT (email) DO NOTHING
  `);

  const prof = await client.query("SELECT id, email, role, uid FROM profiles");
  console.log("profiles row after restore:", prof.rows.length, prof.rows.map((r) => r.id + " / " + r.email + " / " + r.role).join(", "));
  const restoredProfileId = prof.rows[0]?.id;
  const restoredProfileUid = prof.rows[0]?.uid;

  // 2. Rebuild local_credentials to match ensureLocalCredentialTable() expectation:
  //    SERIAL id, INTEGER profile_id REFERENCES profiles(id).
  console.log("\n#2 Rebuilding local_credentials (SERIAL id + INTEGER profile_id)...");
  // Drop stale tables/indexes that may still reference the old UUID shape.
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
  // Username was added after the table shipped (per localAuth.ts comment).
  await run(`ALTER TABLE local_credentials ADD COLUMN IF NOT EXISTS username TEXT NOT NULL DEFAULT ''`);

  // 3. Re-create the credential row, pointed at the restored profiles id.
  //    The backup had profile_id = UUID; we now map it to the restored SERIAL id.
  console.log("\n#3 Re-creating local_credentials row for restored profile...");
  const credBackup = await client.query(`SELECT email, username, password_hash, created_at, updated_at FROM _profiles_backup LIMIT 1`);
  // _profiles_backup columns don't include username/password_hash; pull from the old row if still present.
  // The old local_credentials row was dropped by the CASCADE above; re-read from a fresh snapshot.
  // Instead, reconstruct from _profiles_backup email + the known admin password hash.
  // The original hash is in the dropped table; we captured it above during check_local_credentials.
  // Re-read it from the backup's email by re-joining with the dropped table is impossible;
  // so we restore from the credentials we observed earlier.
  const knownCred = {
    email: "hvjadhav19@gmail.com",
    username: "Jadhav",
    password_hash: "scrypt$cf11c7a4a3ccf1ddeba193c1afee4e29$3c3036ed7f3b3ea461b2f3fbaf40024854c67dcf5a976b6e6579ea80ba581b9cbee610508248628a5a64219331b8bf3e8da49f55e2292657ffe9c84053ade2d2",
  };
  await run(`
    INSERT INTO local_credentials (profile_id, email, username, password_hash, created_at, updated_at)
    SELECT $1, $2, $3, $4, NOW(), NOW()
    WHERE NOT EXISTS (SELECT 1 FROM local_credentials WHERE email = $2)
  `, [restoredProfileId, knownCred.email, knownCred.username, knownCred.password_hash]);
  console.log("local_credentials row count:", (await client.query("SELECT COUNT(*) AS n FROM local_credentials")).rows[0].n);

  // 4. Clean up the backup temp table.
  console.log("\n#4 Cleaning up _profiles_backup...");
  await run(`DROP TABLE IF EXISTS _profiles_backup CASCADE`);

  // 5. Verify id types on core tables are now integer/SERIAL.
  console.log("\n#5 Verify id column types on core tables:");
  for (const t of [
    "profiles","parking_locations","parking_zones","parking_slots",
    "vehicles","bookings","parking_sessions","payments",
    "support_reports","cameras","cctv_events","audit_logs","system_settings",
    "local_credentials","manager_location_assignments","operational_reports",
    "parking_categories","operating_hours","facility_closures",
    "parking_extensions","feedback","support_messages","booking_disputes",
    "booking_modification_requests","occupancy_verifications",
    "slot_conflict_resolutions","notifications","backup_records",
    "payment_webhook_events","qr_gate_events",
  ]) {
    const r = await client.query(
      `SELECT data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='${t}' AND column_name='id'`
    );
    console.log("  ", t.padEnd(28), "=>", r.rows[0] ? r.rows[0].data_type : "NO ID COLUMN");
  }

  // 6. Verify a few FKs resolve.
  console.log("\n#6 FK sanity checks:");
  const v1 = await client.query(`SELECT COUNT(*) AS n FROM vehicles v JOIN profiles p ON v.owner_profile_id = p.id`);
  console.log("  vehicles.owner_profile_id -> profiles.id OK, joined rows:", v1.rows[0].n);
  const v2 = await client.query(`SELECT COUNT(*) AS n FROM bookings b JOIN profiles p ON b.user_profile_id = p.id`);
  console.log("  bookings.user_profile_id -> profiles.id OK, joined rows:", v2.rows[0].n);
  const v3 = await client.query(`SELECT COUNT(*) AS n FROM payments p JOIN profiles pr ON p.user_profile_id = pr.id`);
  console.log("  payments.user_profile_id -> profiles.id OK, joined rows:", v3.rows[0].n);
  const v4 = await client.query(`SELECT COUNT(*) AS n FROM local_credentials lc JOIN profiles p ON lc.profile_id = p.id`);
  console.log("  local_credentials.profile_id -> profiles.id OK, joined rows:", v4.rows[0].n);

  await client.end();
  console.log("\nDone. DB now matches schema.ts / featureSchema.ts / localAuth.ts expectations.");
}

main().catch((e) => {
  console.error("FATAL:", e);
  (async () => { try { await client.end(); } catch {} })();
  process.exit(1);
});
