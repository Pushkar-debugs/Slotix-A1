# Slotix AI — Supabase Schema Compatibility Report (Phase 11A)

**Comparison Baseline:**
1. **Active Application Schema (Target Contract):** [src/db/schema.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/schema.ts) (17 Drizzle `pgTable` definitions), matching:
   - [database/migrations/001_cloud_sql_core_schema.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/database/migrations/001_cloud_sql_core_schema.sql) (15 core tables)
   - [database/migrations/002_phase7_security_and_payments.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/database/migrations/002_phase7_security_and_payments.sql) (Phase 7 `payments.gateway_*` columns + `payment_webhook_events` + `qr_gate_events`)
2. **Legacy Supabase Migration File on Disk:** [supabase/migrations/001_slotix_schema_and_rls.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/supabase/migrations/001_slotix_schema_and_rls.sql) (15 tables + RLS + triggers + booking RPC)

> [!IMPORTANT]
> **Live Database Not Inspected:** No `.env` or Supabase database credentials exist in the workspace, so the user's remote Supabase instance could not be introspected directly. Use the read-only inspection SQL in **Section 5** inside the Supabase SQL Editor to verify whether your live database is empty, matches the legacy `supabase/migrations/001_slotix_schema_and_rls.sql` schema, or contains custom tables.

---

## 1. Critical Structural Incompatibilities (Legacy `supabase/migrations/001` vs Active `src/db/schema.ts`)

Every backend route, Drizzle query, Zod validation (`Number(id)` / integer IDs), and TypeScript interface in Slotix AI targets **`src/db/schema.ts`**, NOT `supabase/migrations/001_slotix_schema_and_rls.sql`. There are **5 major breaking structural incompatibilities** if the live Supabase project already ran `supabase/migrations/001_slotix_schema_and_rls.sql`:

1. **Primary & Foreign Key Types (`SERIAL`/`INTEGER` vs `UUID`/`TEXT`):**
   - **Active (`src/db/schema.ts`):** All 17 tables use `id SERIAL PRIMARY KEY` (`INTEGER`), and `profiles` uses `id SERIAL PRIMARY KEY` + `uid TEXT NOT NULL UNIQUE` (Firebase UID). All route handlers (`req.params.id`) parse numeric integer IDs.
   - **Legacy (`supabase/migrations/001`):** `profiles.id` is `TEXT PRIMARY KEY` (intended for Supabase `auth.uid()::text`), and the other 14 tables use `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, while `system_settings` uses `key TEXT PRIMARY KEY` with **no `id` column**.
2. **Renamed Foreign-Key and Business Columns:** Several columns expected by Drizzle queries have different names in `supabase/migrations/001`:
   - `profiles`: missing `uid`; legacy has `account_status` instead of `status`
   - `manager_location_assignments`: legacy `manager_id TEXT` vs active `manager_profile_id INTEGER`
   - `vehicles`: legacy `user_id TEXT` vs active `owner_profile_id INTEGER`
   - `bookings`, `parking_sessions`, `payments`, `support_reports`: legacy `user_id TEXT` vs active `user_profile_id INTEGER`
   - `cctv_events`: legacy `reviewed_by TEXT` vs active `reviewed_by_profile_id INTEGER`
   - `operational_reports`: legacy `created_by TEXT`, `metrics JSONB` vs active `created_by_profile_id INTEGER`, `metrics_json TEXT`
   - `system_settings`: legacy `updated_by TEXT`, no `id` vs active `id SERIAL`, `updated_by_profile_id INTEGER`
   - `audit_logs`: legacy `actor_id TEXT`, `metadata JSONB` vs active `actor_profile_id INTEGER`, `metadata_json TEXT`
3. **Missing Phase 7 Tables & Payment Columns in Legacy Migration:**
   - `payment_webhook_events` table does **not** exist in `supabase/migrations/001`.
   - `qr_gate_events` table does **not** exist in `supabase/migrations/001`.
   - `payments` in `supabase/migrations/001` is missing `gateway_order_id`, `gateway_payment_id`, `gateway_refund_id`, and `gateway_mode`.
   - Even worse: [src/db/schemaVerify.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/schemaVerify.ts) only checks table **names**, so on legacy UUID tables it will attempt to run `CREATE TABLE IF NOT EXISTS qr_gate_events (... booking_id INTEGER REFERENCES bookings(id) ...)` and fail because `INTEGER` cannot reference `UUID`!
4. **Column Data Types (`TEXT` vs `JSONB`):**
   - `parking_locations.supported_vehicle_types`: active `TEXT` (`JSON.parse(...)` in [publicRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/publicRoutes.ts#L30)) vs legacy `JSONB`.
   - `operational_reports.metrics_json` and `audit_logs.metadata_json`: active `TEXT` vs legacy `metrics JSONB` / `metadata JSONB`.
5. **RLS Policies Bound to `auth.uid()` (`supabase/migrations/001`):**
   - Legacy RLS uses `auth.uid()::text`, `current_slotix_role()`, and `is_assigned_manager(UUID)`. With Express + Firebase Auth, `auth.uid()` is `NULL`. Queries succeed **only** if Express connects with a role having `BYPASSRLS` / table ownership (like `postgres`), whereas `anon`/`authenticated` Supabase clients would fail or be blocked.

---

## 2. Complete Table-by-Table Compatibility Matrix

| # | Table (`public.*`) | Active (`src/db/schema.ts` + `001`/`002`) | Legacy (`supabase/migrations/001`) | Compatibility Status & Differences |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `profiles` | `id SERIAL PK`, `uid TEXT UNIQUE`, `email`, `full_name`, `phone`, `role`, `status`, timestamps; `profiles_role_idx` | `id TEXT PK`, no `uid`, `account_status` (CHECK), `CHECK` on `role`, trigger `trg_profiles_updated_at` | **Incompatible if legacy exists:** PK type (`SERIAL` vs `TEXT`), missing `uid`, `status` vs `account_status` |
| 2 | `parking_locations` | `id SERIAL PK`, `is_demo_data DEFAULT true`, `supported_vehicle_types TEXT`, `parking_locations_status_idx`, `parking_locations_coords_idx` | `id UUID PK`, `is_demo_data DEFAULT false`, `supported_vehicle_types JSONB`, CHECKs, `idx_locations_geo`, `trg_locations_updated_at` | **Incompatible if legacy exists:** `id` type (`SERIAL` vs `UUID`), `supported_vehicle_types` (`TEXT` vs `JSONB`) |
| 3 | `manager_location_assignments` | `id SERIAL PK`, `manager_profile_id INTEGER`, `location_id INTEGER`, `manager_location_unique_idx` | `id UUID PK`, `manager_id TEXT`, `location_id UUID`, `UNIQUE(manager_id, location_id)` | **Incompatible if legacy exists:** Column name (`manager_profile_id` vs `manager_id`), `id` & FK types |
| 4 | `parking_zones` | `id SERIAL PK`, `location_id INTEGER`, `parking_zones_location_idx` | `id UUID PK`, `location_id UUID` (no standalone location index) | **Incompatible if legacy exists:** `id` & `location_id` types (`SERIAL`/`INT` vs `UUID`) |
| 5 | `parking_slots` | `id SERIAL PK`, `location_id INTEGER`, `zone_id INTEGER`, `parking_slots_location_code_idx`, `parking_slots_location_status_idx` | `id UUID PK`, `location_id UUID`, `zone_id UUID`, CHECKs on `vehicle_type` & `operational_status`, `trg_slots_updated_at`, `idx_slots_location_status` | **Incompatible if legacy exists:** `id` & FK types (`SERIAL`/`INT` vs `UUID`) |
| 6 | `vehicles` | `id SERIAL PK`, `owner_profile_id INTEGER`, `vehicles_owner_idx`, `vehicles_owner_plate_idx` | `id UUID PK`, `user_id TEXT`, CHECK on `vehicle_type`, `UNIQUE(user_id, plate_number)` | **Incompatible if legacy exists:** Column name (`owner_profile_id` vs `user_id`), `id` & FK types |
| 7 | `bookings` | `id SERIAL PK`, `user_profile_id INTEGER`, `vehicle_id/location_id/slot_id INTEGER`, `payment_status DEFAULT 'unpaid'`, 3 indexes | `id UUID PK`, `user_id TEXT`, UUID FKs, `payment_status DEFAULT 'pending'`, CHECKs, **`EXCLUDE USING gist` (`bookings_no_slot_overlap`)**, `trg_bookings_updated_at` | **Incompatible if legacy exists:** `id` & FK types, `user_profile_id` vs `user_id`, `payment_status` default |
| 8 | `parking_sessions` | `id SERIAL PK`, `booking_id/vehicle_id/location_id/slot_id INTEGER`, `user_profile_id INTEGER`, `entry_time` no default | `id UUID PK`, `user_id TEXT`, UUID FKs, `entry_time DEFAULT now()`, CHECKs, `idx_sessions_location_status` | **Incompatible if legacy exists:** `id` & FK types, `user_profile_id` vs `user_id` |
| 9 | `payments` | `id SERIAL PK`, `user_profile_id INTEGER`, **`gateway_order_id`**, **`gateway_payment_id`**, **`gateway_refund_id`**, **`gateway_mode DEFAULT 'test'`**, 2 partial unique indexes | `id UUID PK`, `user_id TEXT`, UUID FKs, **MISSING 4 `gateway_*` columns & 2 partial unique indexes**, CHECK on `status` lacks `'refund_pending'` | **Incompatible if legacy exists + Missing Phase 7 columns:** Legacy lacks `gateway_*` columns, partial unique indexes, and uses UUID/`user_id`; also check `status` (`refund_pending` used in code comment) |
| 10 | `payment_webhook_events` | **Active Phase 7 table** (`id SERIAL PK`, `event_id UNIQUE`, `booking_id INTEGER FK`, `payload_hash`, 2 indexes) | **MISSING** | **Needs creation** (requires `bookings.id` to be `INTEGER` to satisfy Drizzle schema, or `UUID` if legacy kept) |
| 11 | `qr_gate_events` | **Active Phase 7 table** (`id SERIAL PK`, `token_jti UNIQUE`, `purpose CHECK ('entry','exit')`, integer FKs, 2 indexes) | **MISSING** | **Needs creation** (requires `bookings.id`/`location_id`/`slot_id`/`profiles.id` to match integer PKs) |
| 12 | `support_reports` | `id SERIAL PK`, `user_profile_id INTEGER`, `location_id/booking_id INTEGER` | `id UUID PK`, `user_id TEXT`, `location_id/booking_id UUID`, CHECKs, `trg_support_updated_at` | **Incompatible if legacy exists:** `user_profile_id` vs `user_id`, `id` & FK types |
| 13 | `cameras` | `id SERIAL PK`, `location_id/zone_id INTEGER` | `id UUID PK`, `location_id/zone_id UUID`, CHECK on `status` | **Incompatible if legacy exists:** `id` & FK types |
| 14 | `cctv_events` | `id SERIAL PK`, `location_id INTEGER`, `reviewed_by_profile_id INTEGER` | `id UUID PK`, `location_id UUID`, `reviewed_by TEXT`, `event_timestamp DEFAULT now()`, CHECK on `review_status` | **Incompatible if legacy exists:** `reviewed_by_profile_id` vs `reviewed_by`, `id` & FK types |
| 15 | `operational_reports` | `id SERIAL PK`, `location_id INTEGER`, `created_by_profile_id INTEGER`, `metrics_json TEXT` | `id UUID PK`, `location_id UUID`, `created_by TEXT`, `metrics JSONB` | **Incompatible if legacy exists:** `created_by_profile_id` vs `created_by`, `metrics_json` vs `metrics`, `id` & FK types |
| 16 | `system_settings` | `id SERIAL PK`, `key UNIQUE`, `updated_by_profile_id INTEGER` | **No `id` column** (`key TEXT PK`), `updated_by TEXT`, `trg_settings_updated_at` | **Incompatible if legacy exists:** Missing `id` column, `updated_by_profile_id` vs `updated_by` |
| 17 | `audit_logs` | `id SERIAL PK`, `actor_profile_id INTEGER`, `metadata_json TEXT` | `id UUID PK`, `actor_id TEXT`, `metadata JSONB` | **Incompatible if legacy exists:** `actor_profile_id` vs `actor_id`, `metadata_json` vs `metadata`, `id` type |

---

## 3. PostgreSQL Extensions, Constraints, Triggers & Functions Audit

| Database Object | Active Codebase (`src/db` + `001`/`002`) | Legacy (`supabase/migrations/001`) | Assessment for Supabase Target |
| :--- | :--- | :--- | :--- |
| **`pgcrypto` extension** | Not explicitly created in `001`/`002` | `CREATE EXTENSION IF NOT EXISTS pgcrypto;` | Pre-installed / safe in Supabase (`extensions` or `public` schema). Harmless to keep. |
| **`btree_gist` extension** | Not explicitly created in `001`/`002` | `CREATE EXTENSION IF NOT EXISTS btree_gist;` | **Beneficial enhancement:** Required only if adding DB-level `EXCLUDE USING gist` overlap constraint. Available on Supabase. |
| **`bookings_no_slot_overlap` (`EXCLUDE USING gist`)** | Enforced in app transaction (`FOR UPDATE` + range check), not in `001_cloud_sql` DDL | Present on `bookings` (`slot_id WITH =, tstzrange(start_time, end_time, '[)') WITH && WHERE status IN ('pending_payment', 'confirmed', 'active')`) | **Compatible & Recommended:** Can be added safely on `bookings` with `integer` `slot_id` + `btree_gist` (`23P01` exclusion_violation — verify `dbErrors.ts` handles `23P01` as HTTP 409 in Phase 11B!). |
| **`set_updated_at()` Triggers** | `updated_at` set in Drizzle `.set({ updatedAt: new Date() })` | Triggers on `profiles`, `parking_locations`, `parking_slots`, `bookings`, `support_reports`, `system_settings` | **Compatible & Safe:** Keeping `set_updated_at()` triggers on Supabase ensures `updated_at` stays accurate even on direct SQL updates. |
| **`CREATE POLICY` / RLS** | None (Express enforces RBAC) | Enabled on all 15 legacy tables using `auth.uid()::text` | **Keep RLS enabled with no `anon`/`authenticated` access** so PostgREST stays locked down; Express connects as owner/`BYPASSRLS` (`postgres.<ref>`). |
| **`create_slot_booking_safe()` RPC** | Not called by Express (`userRoutes.ts` uses Drizzle transactions) | Present (`UUID` signature) | Unused by Express; only drop/ignore after confirming no external client calls it. |
| **`CHECK` Constraints** | Enforced by Zod/TypeScript on Express routes; only `qr_gate_events.purpose` has SQL `CHECK` in `002` | SQL `CHECK` constraints across roles, statuses, rates, vehicle types | Compatible if matching active Express values (note `payments.status` in code comments mentions `'refund_pending'`, whereas legacy CHECK only allows `'pending', 'verified', 'failed', 'refunded'`). |

---

## 4. Risks to Existing Data

1. **Silent Schema Collision:** Because both schemas use identical table names (`profiles`, `bookings`, `payments`, etc.), connecting Express to an existing Supabase database that previously ran `supabase/migrations/001` will **crash queries at runtime** (`column "uid" does not exist`, `column "user_profile_id" does not exist`, `invalid input syntax for type uuid: "1"`).
2. **Startup Auto-DDL Failure (`verifyAndSyncDatabaseSchema()`):** Running `server.ts` against a legacy UUID `bookings` table causes `verifyAndSyncDatabaseSchema()` to execute `CREATE TABLE IF NOT EXISTS qr_gate_events (... booking_id INTEGER REFERENCES bookings(id) ...)` and fail with PostgreSQL type mismatch.
3. **Existing Non-Slotix Tables or Live User Data:** If the existing Supabase project hosts tables from another app or production Slotix rows in legacy UUID format, running `001_cloud_sql_core_schema.sql` directly will leave legacy tables intact (`CREATE TABLE IF NOT EXISTS` won't alter existing columns) while runtime queries fail — OR running destructive `DROP` statements would permanently lose data (**strictly forbidden**).
4. **Exposed Supabase PostgREST Endpoint:** Even with Firebase Auth on Express, Supabase automatically enables the Data API (PostgREST) on `public` tables unless RLS is enabled or schema privileges are restricted. Any new tables created in `public` (`database/migrations/001` & `002`) **must** have RLS enabled (with zero `anon`/`authenticated` permissive policies) or `REVOKE ALL ON ... FROM anon, authenticated;` so browser callers cannot read PII (`profiles`, `bookings`, `payments`, `audit_logs`) directly via Supabase's public URL.

---

## 5. Read-Only Live Supabase Inspection Queries (Run Before Phase 11B)

Because no live database credentials exist in the workspace, please run this **100% read-only** SQL block in **Supabase Dashboard → SQL Editor** and share the output before Phase 11B:

```sql
-- 1. List existing tables in public schema and approximate row counts
SELECT
  schemaname,
  relname AS table_name,
  n_live_tup AS approx_rows
FROM pg_stat_user_tables
WHERE schemaname = 'public'
ORDER BY relname;

-- 2. Inspect primary key and key column data types (checks SERIAL/int4 vs UUID vs TEXT)
SELECT
  table_name,
  column_name,
  data_type,
  udt_name,
  is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN (
    'profiles', 'parking_locations', 'parking_slots', 'vehicles',
    'bookings', 'parking_sessions', 'payments', 'payment_webhook_events',
    'qr_gate_events', 'system_settings', 'audit_logs'
  )
  AND column_name IN (
    'id', 'uid', 'status', 'account_status', 'user_id', 'user_profile_id',
    'owner_profile_id', 'gateway_order_id', 'supported_vehicle_types'
  )
ORDER BY table_name, ordinal_position;

-- 3. Check installed extensions and RLS status on public tables
SELECT extname, extversion FROM pg_extension WHERE extname IN ('pgcrypto', 'btree_gist');

SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename;
```
