import { Client } from "pg";
const c = new Client({ connectionString: "postgresql://postgres.sixbakjydvxqiawgqiem:s%2CJrXQ336B)h2q*@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres" });
await c.connect();
const tables = ["profiles","parking_locations","manager_location_assignments","parking_zones","parking_slots","vehicles","bookings","parking_sessions","payments","local_credentials"];
for (const t of tables) {
  const r = await c.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name='id'", [t]);
  console.log(t, "=> id type:", r.rows[0] ? r.rows[0].data_type : "NO TABLE/COLUMN");
}
await c.end();
