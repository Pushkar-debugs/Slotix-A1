# Slotix AI — Supabase Database Integration Audit (Phase 11A)

**Audit Scope:** Complete read-only codebase and schema audit for migrating Slotix AI's primary PostgreSQL database from Cloud SQL configuration to the user's **existing Supabase PostgreSQL project**, while preserving React 19 + Vite, Express, Drizzle ORM (`drizzle-orm/node-postgres`), and Firebase Authentication.

**Live Connection Status:** **NOT CONNECTED / NOT VERIFIED IN WORKSPACE.**  
No `.env` file or live Supabase PostgreSQL credentials exist in the workspace (`Test-Path .env` returned `False`), so live introspection against the user's remote Supabase instance was not executed. Every finding below is grounded in direct inspection of the codebase and SQL migration files.

---

## 1. Summary Matrix

| Category | What Already Exists | Compatible As-Is? | Needs Modification / Migration |
| :--- | :--- | :--- | :--- |
| **ORM & Driver** | `drizzle-orm` `^0.45.4` (`drizzle-orm/node-postgres`), `pg` `^8.23.1`, `drizzle-kit` `^0.31.11` | **Yes** — standard PostgreSQL wire protocol (`node-postgres`) works directly with Supabase PostgreSQL | Add `DATABASE_URL` URI support + configurable pool/SSL handling for Supabase |
| **Connection Layer** | `src/db/index.ts`, `src/db/drizzle.config.ts`, `src/server/secrets.ts` | **Partial** — discrete `SQL_*` fields work if mapped manually, `SQL_SSL="true"` already exists | Support `DATABASE_URL` / `SUPABASE_DB_URL` alongside `SQL_*`, enforce TLS defaults (`SQL_SSL`), make `max` pool size configurable, update `secrets.ts` & error hints |
| **Authentication & RBAC** | Firebase Client Auth (`src/lib/firebase.ts`) + Firebase Admin (`src/lib/firebase-admin.ts`) + `requireAuth` (`src/middleware/auth.ts`) + `profiles` table | **Yes** — **keep Firebase Auth**; Express owns all auth & RBAC | Ensure Supabase `anon`/`authenticated` PostgREST roles cannot bypass Express RBAC, and ensure Express connects as a `BYPASSRLS`/owner role (e.g. `postgres.<project-ref>` on Pooler) |
| **Active Schema (`src/db/schema.ts`)** | 17 Drizzle `pgTable` definitions (`SERIAL` PKs) matching `database/migrations/001` + `002` | **Yes on clean `public` schema**; **CONFLICTS if legacy `supabase/migrations/001` tables already exist** | See [SUPABASE_SCHEMA_COMPATIBILITY.md](file:///c:/Users/Asus/Downloads/Slotix-A1/SUPABASE_SCHEMA_COMPATIBILITY.md) — **critical** UUID vs `SERIAL` & column naming differences if legacy Supabase tables already exist |
| **Startup Verification** | `verifyAndSyncDatabaseSchema()` in `src/db/schemaVerify.ts` & `/api/health` in `src/server/routes/publicRoutes.ts` | **Partial** — runs `SELECT 1` and checks `information_schema` (`public`) | Update `server.ts` / error messages referencing Cloud SQL; ensure `drizzle-kit` & `schemaVerify` respect non-destructive safety if legacy tables exist |
| **Transactions & Row Locks** | `db.transaction(...)` + `tx.execute(sql\`... FOR UPDATE\`)` across booking, QR, payment, and manager routes | **Yes** — standard PostgreSQL `FOR UPDATE` row locking | Compatible with Direct (`:5432`) and Session Pooler (`:5432`); safe for Transaction Pooler (`:6543`) if kept short |
| **Unused Legacy Supabase SDK** | `"@supabase/supabase-js": "^2.120.0"` in `package.json`; `VITE_SUPABASE_*` / `SUPABASE_SERVICE_ROLE_KEY` in `.env.example` | **Unused** — 0 imports in `src/` or `server.ts` | Leave unused or clarify in docs that backend connects via PostgreSQL (`pg` + Drizzle), not browser Supabase REST |

---

## 2. Complete Database Connection Implementation Audit

### 2.1 Active Runtime Pool ([src/db/index.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/index.ts))
- **Driver:** `Pool` from `pg` wrapped with `drizzle(pool, { schema })` (`drizzle-orm/node-postgres`).
- **Configuration check (`isDatabaseConfigured()`):** Currently requires **all four** discrete environment variables:
  - `SQL_HOST`
  - `SQL_DB_NAME`
  - `SQL_USER`
  - `SQL_PASSWORD`
  - **Gap:** Does **not** accept a standard `DATABASE_URL` or `SUPABASE_DB_URL` PostgreSQL connection URI (which Supabase provides directly in **Project Settings → Database → Connect**).
- **Pool settings (lines 20–36):**
  - `port: Number(process.env.SQL_PORT || 5432)`
  - `ssl: process.env.SQL_SSL === 'true' ? { rejectUnauthorized: process.env.SQL_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined`
  - `max: 10` (hardcoded)
  - `idleTimeoutMillis: 30000`
  - `connectionTimeoutMillis: 15000`
- **Health check (`verifyDatabaseConnection()`):** Executes `await db.execute(sql\`SELECT 1\`)`.
- **Cloud SQL specifics found:** None at the protocol level! Slotix does **not** use `@google-cloud/cloud-sql-connector` or Cloud SQL Unix sockets (`/cloudsql/...`). Everything in `src/db/index.ts` is standard TCP PostgreSQL, which is why migrating to Supabase PostgreSQL requires **zero ORM rewrites**.

### 2.2 Drizzle Kit CLI Config ([src/db/drizzle.config.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/drizzle.config.ts))
- Reads `SQL_HOST`, `SQL_PORT` (`5432`), `SQL_DB_NAME`, `SQL_ADMIN_USER || SQL_USER`, `SQL_ADMIN_PASSWORD || SQL_PASSWORD`, `SQL_SSL`, `SQL_SSL_REJECT_UNAUTHORIZED`.
- Throws immediately if any of `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`/`SQL_ADMIN_USER`, or `SQL_PASSWORD`/`SQL_ADMIN_PASSWORD` are unset.
- Sets `schemaFilter: ['public']`, `dialect: 'postgresql'`, `schema: './src/db/schema.ts'`, `out: './drizzle'`.
- **Supabase compatibility note:** `drizzle-kit` DDL inspection/push (`push` / `introspect`) requires **Direct (`:5432`)** or **Session Pooler (`:5432`)** — it should **not** be pointed at PgBouncer Transaction Pooler (`:6543`). Adding `DATABASE_URL` / `DIRECT_DATABASE_URL` support in Phase 11B will make `drizzle-kit` work cleanly with Supabase.

### 2.3 Startup Schema Verification ([src/db/schemaVerify.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/schemaVerify.ts))
- Checks `information_schema.tables` (`table_schema = 'public'`) for **15 core tables** (`REQUIRED_CORE_TABLES`) and **2 Phase-7 tables** (`payment_webhook_events`, `qr_gate_events`), plus **4 `payments` columns** (`gateway_order_id`, `gateway_payment_id`, `gateway_refund_id`, `gateway_mode`).
- **Additive auto-DDL behavior (lines 92–171):** Only runs when `missingCoreTables.length === 0`. If all 15 core table **names** already exist, it runs `ALTER TABLE payments ADD COLUMN IF NOT EXISTS ...`, creates two partial unique indexes (`payments_gateway_order_id_uidx`, `payments_gateway_payment_id_uidx`), and runs `CREATE TABLE IF NOT EXISTS payment_webhook_events` and `CREATE TABLE IF NOT EXISTS qr_gate_events`.
- **CRITICAL RISK TO EXISTING SUPABASE DATA:** If the user's existing Supabase project already contains legacy tables from [supabase/migrations/001_slotix_schema_and_rls.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/supabase/migrations/001_slotix_schema_and_rls.sql), all 15 `REQUIRED_CORE_TABLES` names **already exist**, so `missingCoreTables.length === 0` would evaluate to `true`, and `verifyAndSyncDatabaseSchema()` would attempt:
  ```sql
  booking_id INTEGER REFERENCES bookings(id)
  ```
  inside `CREATE TABLE IF NOT EXISTS payment_webhook_events` and `qr_gate_events`! On a legacy Supabase schema where `bookings.id` is `UUID`, **that `INTEGER` foreign key DDL would fail with PostgreSQL error `42804` (foreign key constraint cannot be implemented — incompatible types `integer` and `uuid`)!**  
  Even worse, if non-Slotix or mismatched tables exist in `public`, startup checks must detect schema type mismatches **before** running any DDL.

### 2.4 Secrets Audit & Error Mapping
- **[src/server/secrets.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/secrets.ts):** Lines 179–184 & 231–252 check `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`. If `DATABASE_URL` / `SUPABASE_DB_URL` is added in Phase 11B, `secrets.ts` must recognize it so `REQUIRE_ALL_SECRETS=true` passes.
- **[src/server/dbErrors.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/dbErrors.ts):** Handles PostgreSQL SQLSTATE codes (`23505`, `23503`, `22P02`, `23502`, `23514`, `40P01`, `40001`, `57P01–03`, `08001`, `08006`) and connection errors (`ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`, `connection terminated`, `timeout exceeded when trying to connect`) cleanly without leaking credentials. Completely compatible with Supabase PostgreSQL.
- **[server.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/server.ts):** Logs reference `database/migrations/001_cloud_sql_core_schema.sql` and `002_phase7_security_and_payments.sql` (line 38). Functional behavior is standard PostgreSQL; log text should be updated in Phase 11B.

---

## 3. Codebase Query & PostgreSQL Feature Compatibility Audit

Search across `src/`, `server.ts`, `services/`, and `docker-compose.yml` confirmed:

1. **Zero Cloud SQL-specific SQL syntax or SDK calls:** No Cloud SQL IAM auth, no Cloud SQL Connector, no AlloyDB/Cloud SQL proprietary extensions.
2. **Zero session-stateful PostgreSQL features:** No `pg_advisory_lock`, no `LISTEN` / `NOTIFY`, no `SET LOCAL` custom session GUCs, no `TEMP TABLE` usage across queries.
3. **All row locking uses standard transactional `SELECT ... FOR UPDATE` inside `db.transaction(async (tx) => ...)`:**
   - **Booking engine** ([src/server/routes/userRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/userRoutes.ts#L451-L452), [#L743-L766](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/userRoutes.ts#L743-L766), [#L918-L919](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/userRoutes.ts#L918-L919), [#L1064-L1083](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/userRoutes.ts#L1064-L1083)): Locks `parking_slots`, `bookings`, and `parking_sessions` during booking creation, modification, cancellation, and session extension.
   - **QR Entry/Exit** ([src/server/routes/qrRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/qrRoutes.ts#L182), [#L227-L228](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/qrRoutes.ts#L227-L228), [#L285-L286](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/qrRoutes.ts#L285-L286), [#L380-L381](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/qrRoutes.ts#L380-L381), [#L420](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/qrRoutes.ts#L420)): Locks `bookings`, `parking_slots`, `parking_sessions`, and inserts `qr_gate_events`.
   - **Razorpay Payments & Webhooks** ([src/server/routes/paymentRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/paymentRoutes.ts#L495-L518), [#L776](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/paymentRoutes.ts#L776), [#L1054](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/paymentRoutes.ts#L1054), [#L1124-L1136](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/paymentRoutes.ts#L1124-L1136)): Locks `bookings` and `payments`, records idempotency in `payment_webhook_events`.
   - **Manager operations** ([src/server/routes/managerRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/managerRoutes.ts#L363), [#L404-L405](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/managerRoutes.ts#L404-L405), [#L481-L502](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/managerRoutes.ts#L481-L502)): Locks `bookings`, `parking_sessions`, and `parking_slots`.
   - **Admin, OpenNVR, Vehicles, Discovery & Lifecycle:** Standard Drizzle queries across `parking_locations`, `parking_zones`, `parking_slots`, `vehicles`, `cameras`, `cctv_events`, `operational_reports`, `support_reports`, `system_settings`, `audit_logs`, and `bookingLifecycle.ts`.
   - **Python FastAPI OpenNVR Adapter** (`services/integration-api/main.py` & [docker-compose.yml](file:///c:/Users/Asus/Downloads/Slotix-A1/docker-compose.yml)): Does **not** connect directly to PostgreSQL; communicates exclusively via HTTP to Express (`SLOTIX_API_BASE_URL`).

---

## 4. Supabase PostgreSQL Connection Methods Compatibility

| Supabase Connection Mode | Host / Port Pattern | Network / IPv4 | Express + Drizzle (`pg`) Compatibility | `drizzle-kit` / Migrations | Recommendation |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Session Pooler** (Supavisor) | `aws-0-<region>.pooler.supabase.com:5432` | **IPv4 + IPv6** | **Full compatibility** — supports persistent pools, `FOR UPDATE` transactions, `drizzle-orm/node-postgres`, and `verifyAndSyncDatabaseSchema()` | **Compatible** (session mode) | **RECOMMENDED for Express Server Runtime** (works everywhere over IPv4 without needing Supabase IPv4 add-on) |
| **Direct Connection** | `db.<project-ref>.supabase.co:5432` | **IPv6 default** (IPv4 requires paid add-on) | **Full compatibility** if host resolves & routes IPv6 | **Preferred** for `psql` / `drizzle-kit` when IPv6 is available | Use if runtime host supports IPv6 or IPv4 add-on is enabled |
| **Transaction Pooler** (Supavisor) | `aws-0-<region>.pooler.supabase.com:6543` | **IPv4 + IPv6** | **Compatible with caveats** — `pg` (`node-postgres`) sends unnamed parameterized queries by default unless `name` is supplied, so basic queries & short `db.transaction()` work. Incompatible with session state (`LISTEN/NOTIFY`, advisory locks, prepared-statement caching) | **NOT Recommended** for `drizzle-kit` / DDL migrations | Use only for serverless / ephemeral workers or high-concurrency short API bursts, never for `drizzle-kit` |

### Required SSL & Pool Configuration
1. **SSL/TLS Mandatory:** Supabase enforces SSL on external connections. `SQL_SSL="true"` must be set (currently `.env.example` defaults to `SQL_SSL="false"`).
2. **Certificate Verification (`SQL_SSL_REJECT_UNAUTHORIZED`):**
   - `src/db/index.ts` defaults `rejectUnauthorized` to `true` when `SQL_SSL="true"`.
   - **Known Issue to Test in Phase 11B:** In some Node.js environments connecting to Supabase Session/Transaction Pooler or Direct endpoints, Node's built-in root CA store may throw `SELF_SIGNED_CERT_IN_CHAIN` if the Supabase Root CA is not provided. Rather than blindly setting `rejectUnauthorized: false` in production, Phase 11B should optionally support `SQL_SSL_CA` / `PGSSLROOTCERT` (pointing to Supabase's downloadable CA certificate `.crt`) while keeping `rejectUnauthorized: true` by default.
3. **Pool Size (`max`):**
   - `src/db/index.ts` currently hardcodes `max: 10`.
   - On Supabase Free / Starter plans, total direct/pooler slots per project are bounded (typically 15–60 depending on compute tier and pooler mode). Making `SQL_POOL_MAX` configurable (e.g. defaulting to `10` or `5`–`10` per Node process) prevents connection exhaustion when running multiple containers/workers.

---

## 5. Authentication & Role-Management Dependencies

- **Decision Preserved:** **Do NOT replace Firebase Authentication with Supabase Auth.**
- **How Auth Currently Works ([src/middleware/auth.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/middleware/auth.ts)):**
  1. Browser signs in with Firebase Authentication (`src/lib/firebase.ts`) and sends `Authorization: Bearer <Firebase ID Token>`.
  2. Express `requireAuth` validates the token via `adminAuth.verifyIdToken(token, checkRevoked)` ([src/lib/firebase-admin.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/lib/firebase-admin.ts)).
  3. `getOrCreateProfile(decoded)` looks up `profiles` by `uid` (`decoded.uid`) or verified `email`, creating/updating the PostgreSQL row automatically (auto-promoting verified emails in `ADMIN_EMAILS` / `hvjadhav19@gmail.com`).
  4. Express computes `effectiveRole` (`resolveEffectiveRole` — only `admin` can preview roles via `x-slotix-role-view`) and loads `assignedLocationIds` from `manager_location_assignments`.
- **Supabase Interaction Risk (RLS + Legacy `auth.uid()`):**
  - The legacy migration [supabase/migrations/001_slotix_schema_and_rls.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/supabase/migrations/001_slotix_schema_and_rls.sql) enabled **Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`)** on 15 tables with policies checking `auth.uid()::text` (Supabase Auth JWTs, NOT Firebase Auth).
  - Because Slotix uses **Express + Firebase Admin + server-side PostgreSQL (`pg`)**, `auth.uid()` is always `NULL` on server connections!
  - **Requirement:**
    1. Express must connect using a PostgreSQL role that owns the tables or has `BYPASSRLS` (such as Supabase's standard `postgres` / `postgres.<project-ref>` pooler user).
    2. Do **not** expose Supabase PostgREST (`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`) to the browser, and keep RLS enabled (or revoke `anon`/`authenticated` table privileges) so external anonymous REST requests using Supabase's project URL are denied by default while Express handles all authorization.

---

## 6. Environment Variable Audit & Changes Required

| Variable | Current Usage | Required Change for Phase 11B |
| :--- | :--- | :--- |
| `DATABASE_URL` *(new)* / `SUPABASE_DB_URL` *(new)* | Not supported in `src/db/index.ts`, `drizzle.config.ts`, or `secrets.ts` | Support standard PostgreSQL connection URI (from Supabase Dashboard) as primary or alongside discrete `SQL_*` vars |
| `SQL_HOST`, `SQL_PORT`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD` | Required separately for Cloud SQL | Keep supported as fallback; Note: for Supabase Session Pooler, `SQL_USER` uses `postgres.<project-ref>` and `SQL_DB_NAME` is `postgres` |
| `SQL_SSL` | Defaults to `"false"` in `.env.example` | Must default/set to `"true"` for Supabase PostgreSQL |
| `SQL_SSL_REJECT_UNAUTHORIZED`, `SQL_SSL_CA` *(optional)* | Only `SQL_SSL_REJECT_UNAUTHORIZED` exists | Keep `true` by default; optionally support `SQL_SSL_CA` path/PEM for verified Supabase pooler TLS |
| `SQL_POOL_MAX` *(new)* | Hardcoded `max: 10` in `src/db/index.ts` | Make configurable via env (default `10`) to match Supabase tier limits |
| `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` / `DIRECT_DATABASE_URL` | Used in `drizzle.config.ts` | Support direct/session URL for migrations when runtime uses pooler |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Unused legacy placeholders in `.env.example` | Clarify they are **not required** for Drizzle runtime (keep empty / never expose `SERVICE_ROLE_KEY` to `VITE_*`) |

---

## 7. Exact Configuration Required from User (Before Phase 11B Execution)

To proceed safely into Phase 11B without guessing or risking existing Supabase data, the user must provide/confirm:

1. **Read-only inspection output of the existing Supabase `public` schema** (run the SQL inspection queries in [SUPABASE_SCHEMA_COMPATIBILITY.md](file:///c:/Users/Asus/Downloads/Slotix-A1/SUPABASE_SCHEMA_COMPATIBILITY.md) inside Supabase SQL Editor and share the table list / PK types / row counts).
2. **Decision on any existing data** in Supabase (if legacy `UUID` tables or production rows exist — retain & migrate vs confirm empty/unused).
3. **Supabase PostgreSQL Connection Credentials** (placed locally in `.env` — never committed to Git or pasted publicly):
   - **Session Pooler URI or fields** (`aws-0-<region>.pooler.supabase.com:5432`, user `postgres.<project-ref>`, db `postgres`, password, `SQL_SSL="true"`), **and/or** **Direct Connection** (`db.<project-ref>.supabase.co:5432`) if IPv6/IPv4 add-on is enabled.
4. **Supabase CA Certificate check decision:** Confirm whether standard TLS verification succeeds against the pooler or provide Supabase's Root CA certificate path.
5. **Existing Firebase, Razorpay Test Mode, Google Maps, and OpenNVR variables** in `.env` (unchanged from Phase 10).
