# Slotix AI — Non-Destructive Supabase Migration Plan (Phase 11A)

**Goal:** Safely switch Slotix AI's primary PostgreSQL database from Cloud SQL variables to the user's **existing Supabase PostgreSQL database** in Phase 11B, **without** deleting/resetting existing data, **without** removing Firebase Auth or Express RBAC, and **without** breaking Drizzle ORM transactions (`SELECT ... FOR UPDATE`).

> [!CAUTION]
> **Phase 11A Hard Stop:** This document is the **plan only**. Do NOT execute SQL migrations or modify `src/db/*` until the user supplies the read-only live inspection results and database credentials required in Section 6.

---

## 1. Pre-Migration Safety & Assessment Gate (Before Any Code or SQL Changes)

1. **Read-Only Live Introspection (Zero Writes):**
   - Run the read-only `SELECT` queries in [SUPABASE_SCHEMA_COMPATIBILITY.md](file:///c:/Users/Asus/Downloads/Slotix-A1/SUPABASE_SCHEMA_COMPATIBILITY.md#L5-read-only-live-supabase-inspection-queries-run-before-phase-11b) in Supabase SQL Editor (or via read-only `psql` once credentials are supplied locally in `.env`).
   - Classify the live `public` schema into one of **three exact states**:
     - **State A — Clean / Empty `public` schema** (0 Slotix tables exist yet).
     - **State B — Active 15- or 17-table `SERIAL`/`INTEGER` schema already present** (matches `src/db/schema.ts`).
     - **State C — Legacy `UUID`/`TEXT` schema present** (from `supabase/migrations/001_slotix_schema_and_rls.sql`) **or** shared non-Slotix tables in `public`.
2. **Pre-Migration Backup (Mandatory before any DDL in States B or C):**
   - Create a Supabase dashboard manual backup / PITR snapshot OR export `pg_dump --schema-only` and `pg_dump --data-only` locally to an untracked backup location outside the repo (never commit dumps or credentials).

---

## 2. Phase 11B Application Connection & Configuration Plan (Zero Functional Removal)

Once live state is verified, update the database connection layer (preserving `drizzle-orm/node-postgres` and `pg.Pool`):

1. **Update [src/db/index.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/index.ts):**
   - Accept **`DATABASE_URL`** (or **`SUPABASE_DB_URL`**) **in addition to** existing `SQL_HOST`, `SQL_PORT`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD` so either format works seamlessly.
   - Parse SSL cleanly for Supabase:
     - Enable TLS automatically when `SQL_SSL === 'true'`, or when connection host ends with `.supabase.co` / `.supabase.com` / URI includes `sslmode=require`.
     - Default `rejectUnauthorized: process.env.SQL_SSL_REJECT_UNAUTHORIZED !== 'false'`.
     - Add optional `SQL_SSL_CA` support (reads PEM file / string if Supabase Pooler intermediate CA requires pinning instead of relaxing `rejectUnauthorized`).
   - Make pool size configurable via `SQL_POOL_MAX` (default `10`; recommended `5`–`10` for Session Pooler on free/starter compute).
2. **Update [src/db/drizzle.config.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/drizzle.config.ts):**
   - Prefer `DIRECT_DATABASE_URL || DATABASE_URL || SUPABASE_DB_URL` (for Session/Direct `:5432` migrations) with fallback to `SQL_*` fields.
3. **Update [src/db/schemaVerify.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/schemaVerify.ts):**
   - Add a **non-destructive schema compatibility pre-check** before running Phase 7 additive DDL: verify `bookings.id` `data_type` is `integer` (`int4`) before attempting `CREATE TABLE IF NOT EXISTS qr_gate_events (... booking_id INTEGER ...)` so a legacy `UUID` schema never gets a cryptic DDL error, and instead logs a clear diagnostic warning + `schemaReady: false`.
   - Ensure any newly created tables have PostgREST `anon`/`authenticated` protection verified.
4. **Update [src/server/secrets.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/secrets.ts), [src/server/dbErrors.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/dbErrors.ts), and [server.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/server.ts):**
   - Update `databaseConfigured` check in `secrets.ts` to accept `DATABASE_URL` / `SUPABASE_DB_URL` OR complete `SQL_*` vars.
   - Add PostgreSQL exclusion constraint SQLSTATE **`23P01`** (`exclusion_violation`) to `mapDatabaseError()` as HTTP `409` if `bookings_no_slot_overlap` is enabled.
   - Update startup log instructions in `server.ts` from Cloud SQL-only wording to Supabase / PostgreSQL migration instructions.
5. **Update `.env.example`, `ENVIRONMENT_SETUP_CHECKLIST.md`, and `DEPLOYMENT_GUIDE.md`:**
   - Document Supabase **Session Pooler (`:5432`)** as the recommended IPv4-compatible runtime connection (`SQL_SSL="true"`).
   - Document **Direct Connection (`:5432`)** vs **Transaction Pooler (`:6543`)** behavior.
   - Clearly label `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` as **unused by Slotix runtime** (Firebase Auth + Drizzle `pg` is authoritative).

---

## 3. Non-Destructive Database Migration Paths by Live State

### Path A: Live Supabase `public` Schema Has No Slotix Tables (Empty Project)
1. **Apply Core 15-Table Schema:** Execute [database/migrations/001_cloud_sql_core_schema.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/database/migrations/001_cloud_sql_core_schema.sql) inside a transaction (`CREATE TABLE IF NOT EXISTS` in `public`, `SERIAL` PKs matching `src/db/schema.ts` 1:1).
2. **Apply Phase 7 Security & Payments Migration:** Execute [database/migrations/002_phase7_security_and_payments.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/database/migrations/002_phase7_security_and_payments.sql) (`payments.gateway_*`, `payment_webhook_events`, `qr_gate_events`).
3. **Apply Supabase Hardening & Optional Safety Enhancements (Non-Destructive Additive SQL in Phase 11B):**
   - Enable `btree_gist` and optionally add `bookings_no_slot_overlap` (`EXCLUDE USING gist`) as defense-in-depth alongside `SELECT ... FOR UPDATE`.
   - Enable `set_updated_at()` triggers on tables with `updated_at`.
   - **Critical PostgREST Security Lock:** Enable Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY;`) on all **17 tables** without adding `anon` or `authenticated` permissive policies (or explicitly `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;`). Because Express connects as `postgres` / table owner (`BYPASSRLS`), all backend API queries continue working while direct browser calls to Supabase PostgREST are blocked.

### Path B: Live Supabase `public` Schema Already Matches `SERIAL` Schema (`001`)
1. Confirm all 15 core tables have `integer`/`int4` `id` columns and exact column names (`uid`, `user_profile_id`, `owner_profile_id`, etc.).
2. Execute only [database/migrations/002_phase7_security_and_payments.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/database/migrations/002_phase7_security_and_payments.sql) (`IF NOT EXISTS` — preserves all existing rows).
3. Verify RLS / PostgREST access restrictions as in Path A Step 3.

### Path C: Live Supabase Contains Legacy `UUID`/`TEXT` Tables (`supabase/migrations/001_slotix_schema_and_rls.sql`)
**Do NOT drop or overwrite existing tables or data.** Handle in two safe options based on user's inspection results:
- **Option C1 — Legacy Tables Have 0 User/Business Rows (confirmed empty via SQL inspection):**
  - Rename legacy unused tables/functions into a `legacy_v1` archive schema (e.g., `CREATE SCHEMA IF NOT EXISTS legacy_archive; ALTER TABLE public.<name> SET SCHEMA legacy_archive;`) rather than deleting them, then apply **Path A** cleanly in `public`. Data remains 100% recoverable in `legacy_archive`.
- **Option C2 — Legacy Tables Contain Real Production/User Data:**
  - Either:
    1. Keep the legacy tables in `legacy_archive` and run an explicit **ETL backfill script** mapping `UUID` PKs → `SERIAL` `id` lookup tables + splitting Supabase `profiles.id` into `profiles.uid` + `profiles.id` (`SERIAL`), converting `JSONB` → `TEXT`, and preserving every booking/payment/vehicle relationship with sequence reset (`setval`), **OR**
    2. Use a dedicated PostgreSQL schema (e.g., `slotix`) instead of `public` if unrelated existing app tables must stay untouched in `public` (note: this would also require updating `schemaFilter` / `search_path` in Drizzle).
  - Exact choice depends on the inspection output from [SUPABASE_SCHEMA_COMPATIBILITY.md](file:///c:/Users/Asus/Downloads/Slotix-A1/SUPABASE_SCHEMA_COMPATIBILITY.md).

---

## 4. Verification & Post-Migration Test Plan (Phase 11B)

After applying the chosen migration path and configuring `.env`:
1. **Static & Build Checks:** `npm run lint`, `npm run build`, `node --test` (all 8 test suites).
2. **Real Connection & Schema Check:** Start Express (`npm run dev` / `npm start`) and verify `[Slotix DB] PostgreSQL connection verified via Drizzle ORM` with `schemaReady: true` and `GET /api/health` returning `{"status":"ok","database":"connected"}`.
3. **End-to-End Functional Verification Against Live Supabase:**
   - Firebase login → `profiles` auto-provisioning (`uid`, `role`, `status`)
   - Admin facility/zone/slot creation → `parking_locations`, `parking_zones`, `parking_slots`
   - Vehicle registration → `vehicles`
   - Concurrent booking & `FOR UPDATE` overlap rejection → `bookings`
   - Razorpay test order + payment verification / webhook idempotency → `payments`, `payment_webhook_events`
   - QR entry / extension / exit → `parking_sessions`, `qr_gate_events`, `audit_logs`
   - Manager handover & OpenNVR webhook event → `operational_reports`, `cameras`, `cctv_events`
   - Verify Supabase Data API (`anon` key) **cannot** read `profiles`, `bookings`, `payments`, or `audit_logs` directly.

---

## 5. Rollback Strategy

- **Application Rollback:** Keep `SQL_HOST`/`SQL_*` compatibility intact so switching `.env` back to Cloud SQL (or any PostgreSQL host) requires zero code rollback.
- **Database Rollback:**
  - Path A / B migrations use non-destructive `ADD COLUMN IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS` wrapped in transactions.
  - Under Option C1/C2, legacy tables are moved to `legacy_archive` rather than dropped, making instant schema restoration trivial if needed.

---

## 6. Exact Actions & Configuration Required from User Next

1. **Run the Read-Only Inspection SQL** from [SUPABASE_SCHEMA_COMPATIBILITY.md](file:///c:/Users/Asus/Downloads/Slotix-A1/SUPABASE_SCHEMA_COMPATIBILITY.md#L5-read-only-live-supabase-inspection-queries-run-before-phase-11b) in your Supabase SQL Editor and share the table list, column types (`integer` vs `uuid`), and row counts.
2. **Select your Supabase Connection String (Session Pooler `:5432` recommended)** from **Supabase Dashboard → Connect → Method: Session pooler** and configure `.env` locally (never share passwords in chat/logs if running locally, or supply via secure local `.env` setup):
   - `DATABASE_URL` (or `SQL_HOST`, `SQL_PORT="5432"`, `SQL_DB_NAME="postgres"`, `SQL_USER="postgres.<project-ref>"`, `SQL_PASSWORD`)
   - `SQL_SSL="true"`
   - `SQL_SSL_REJECT_UNAUTHORIZED="true"` (plus Supabase CA cert if required in your host environment)
3. **Confirm whether any existing rows in Supabase `public` tables need preservation/backfill** before Phase 11B begins.
