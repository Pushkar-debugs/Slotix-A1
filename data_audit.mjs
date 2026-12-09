import { Client } from "pg";

const DATABASE_URL =
  "postgresql://postgres.sixbakjydvxqiawgqiem:s%2CJrXQ336B)h2q*@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres";

const client = new Client({ connectionString: DATABASE_URL });

async function main() {
  await client.connect();
  console.log("DATABASE:", new URL(DATABASE_URL).host + new URL(DATABASE_URL).pathname);
  console.log("Audit time:", new Date().toISOString());
  console.log("");

  const tables = [
    "profiles",
    "local_credentials",
    "parking_locations",
    "parking_zones",
    "parking_slots",
    "manager_location_assignments",
    "vehicles",
    "bookings",
    "parking_sessions",
    "payments",
    "support_reports",
    "cameras",
    "cctv_events",
    "audit_logs",
    "system_settings",
    "emergency_contacts",
    "notifications",
    "operational_reports",
    "parking_categories",
    "operating_hours",
    "facility_closures",
    "parking_extensions",
    "feedback",
    "support_messages",
    "booking_disputes",
    "booking_modification_requests",
    "occupancy_verifications",
    "slot_conflict_resolutions",
    "backup_records",
    "payment_webhook_events",
    "qr_gate_events",
  ];

  console.log("=== ROW COUNTS ===");
  let totalRows = 0;
  for (const t of tables) {
    const r = await client.query("SELECT COUNT(*) AS n FROM public." + t);
    totalRows += r.rows[0].n;
    const flag = r.rows[0].n > 0 ? "CONTAINS DATA" : "empty";
    console.log(`  ${t.padEnd(32)} ${String(r.rows[0].n).padStart(6)}  ${flag}`);
  }
  console.log("\nTotal rows across all tables:", totalRows);

  console.log("\n=== CONTENTS OF TABLES WITH DATA ===");
  for (const t of tables) {
    const r = await client.query("SELECT COUNT(*) AS n FROM public." + t);
    if (r.rows[0].n === 0) continue;
    console.log("\n--- " + t + " (" + r.rows[0].n + " rows) ---");
    const cols = await client.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
      [t]
    );
    const colList = cols.rows.map((c) => c.column_name).join(", ");
    console.log("  columns:", colList);
    const rows = await client.query("SELECT * FROM public." + t);
    for (const row of rows.rows) {
      console.log("  ", JSON.stringify(row));
    }
  }

  console.log("\n=== LOCAL CREDENTIALS DETAIL (admin account) ===");
  const credRows = await client.query(
    "SELECT id, profile_id, email, username, password_hash, created_at, last_login_at FROM public.local_credentials ORDER BY id"
  );
  for (const row of credRows.rows) {
    const pwd = row.password_hash || "(none)";
    console.log("  id:", row.id);
    console.log("  profile_id:", row.profile_id);
    console.log("  email:", row.email);
    console.log("  username:", row.username);
    console.log("  password_hash:", pwd.length > 80 ? pwd.slice(0, 80) + "..." : pwd);
    console.log("  created_at:", row.created_at);
    console.log("  last_login_at:", row.last_login_at);
    console.log("");
  }

  console.log("=== PROFILES DETAIL ===");
  const profRows = await client.query(
    "SELECT id, uid, email, full_name, phone, role, status, created_at, updated_at FROM public.profiles ORDER BY id"
  );
  for (const row of profRows.rows) {
    console.log("  ", JSON.stringify(row));
  }

  await client.end();
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
