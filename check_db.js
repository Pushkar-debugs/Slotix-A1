const { Client } = require("pg");
const c = new Client({ connectionString: "postgresql://postgres.sixbakjydvxqiawgqiem:s%2CJrXQ336B)h2q*@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres" });
c.connect().then(async () => {
  const tables = await c.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name");
  console.log("TABLES IN PUBLIC:");
  tables.rows.forEach(r => console.log("  ", r.table_name));
  console.log("\n--- Column check for key tables ---");
  for (const t of ["profiles","vehicles","payments","parking_locations","bookings","local_credentials","manager_location_assignments","audit_logs","support_reports","notifications","cameras","cctv_events","emergency_contacts"]) {
    try {
      const cols = await c.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [t]);
      console.log(t + " columns:", cols.rows.map(r=>r.column_name).join(", "));
    } catch(e) {
      console.log(t + " -> ERROR:", e.message.slice(0,120));
    }
  }
  process.exit(0);
}).catch(e => { console.error(e); process.exit(1); });
