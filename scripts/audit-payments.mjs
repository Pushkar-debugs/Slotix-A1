import 'dotenv/config';
import { Client } from 'pg';

const c = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
});
await c.connect();
const r = await c.query(
  `select id, created_at, action, entity_type, entity_id, actor_email, left(metadata_json, 260) meta
   from audit_logs order by id desc limit 40`
);
console.table(r.rows);
const p = await c.query(`select id, booking_id, status, payment_method_label, gateway_order_id, gateway_payment_id from payments order by id`);
console.table(p.rows);
const b = await c.query(`select id, booking_ref, status, payment_status, cancellation_reason from bookings order by id`);
console.table(b.rows);
const cc = await c.query(`select column_name from information_schema.columns where table_name='cameras' order by ordinal_position`);
console.log('camera cols:', cc.rows.map((x) => x.column_name).join(', '));
const holders = await c.query(`select id, email, role from profiles`);
console.log(holders.rows);
await c.end();
