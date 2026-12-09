import 'dotenv/config';
import { Client } from 'pg';

const c = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
});
await c.connect();

const before = await c.query(
  `select manager_profile_id, count(*)::int n from manager_location_assignments where active group by 1 order by 1`
);
console.log('before:', before.rows);

const inserted = await c.query(
  `insert into manager_location_assignments (manager_profile_id, location_id, active)
   select p.id, l.id, true
   from profiles p
   cross join parking_locations l
   where p.role = 'parking_manager'
     and not exists (
       select 1 from manager_location_assignments a
       where a.manager_profile_id = p.id and a.location_id = l.id
     )
   returning manager_profile_id, location_id`
);
console.log('inserted:', inserted.rowCount);

const after = await c.query(
  `select a.manager_profile_id, p.email, count(*)::int n
   from manager_location_assignments a join profiles p on p.id = a.manager_profile_id
   where a.active group by 1,2 order by 1`
);
console.log('after:', after.rows);

await c.end();
