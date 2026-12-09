import 'dotenv/config';
import { Client } from 'pg';

const c = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
});

const q = async (label, sql) => {
  try {
    const r = await c.query(sql);
    console.log(`\n== ${label} ==`);
    console.table(r.rows);
  } catch (e) {
    console.log(`\n== ${label} == ERROR: ${e.message}`);
  }
};

await c.connect();

await q('profiles', `select id, email, role, full_name from profiles order by id`);
await q('manager assignments', `select * from manager_location_assignments order by id`);
await q('tables counts', `
  select 'feedback' t, count(*) n from feedback
  union all select 'support_reports', count(*) from support_reports
  union all select 'support_messages', count(*) from support_messages
  union all select 'booking_disputes', count(*) from booking_disputes
  union all select 'booking_modification_requests', count(*) from booking_modification_requests
  union all select 'parking_extensions', count(*) from parking_extensions
  union all select 'backup_records', count(*) from backup_records
  union all select 'notifications', count(*) from notifications
  union all select 'bookings', count(*) from bookings
  union all select 'parking_sessions', count(*) from parking_sessions
  union all select 'payments', count(*) from payments
  union all select 'parking_locations', count(*) from parking_locations
  union all select 'cameras', count(*) from cameras`);
await q('recent bookings', `
  select id, booking_ref, user_profile_id, location_id, slot_id, status, payment_status, created_at, start_time
  from bookings order by id desc limit 12`);
await q('recent payments', `
  select id, booking_id, user_profile_id, amount_cents, currency, provider, status,
         left(coalesce(gateway_order_id,''),18) gateway_order, left(coalesce(gateway_payment_id,''),18) gateway_payment, created_at
  from payments order by id desc limit 12`);
await q('booking statuses', `select status, payment_status, count(*) n from bookings group by 1,2 order by 1`);
await q('feedback rows', `select * from feedback order by id desc limit 10`);
await q('support reports', `select id, report_ref, user_profile_id, location_id, status, category, subject from support_reports order by id desc limit 10`);
await q('notification settings', `select key, value from system_settings where key like '%notif%' order by key`);
await q('cameras', `select id, name, location_id, direction, stream_url from cameras order by id`);

await c.end();
