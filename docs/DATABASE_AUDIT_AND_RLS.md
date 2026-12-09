# Slotix AI — Database Audit, Security and Performance (Phase 8)

Audit of the live Supabase `public` schema as used by the application, plus the
non-destructive hardening migration. **Nothing in this document has been executed
against the database**; the SQL is provided for manual review and execution.

## 1. How the application connects

- The Express backend connects through `DATABASE_URL` with a Postgres role
  (`src/db/index.ts`). That role owns the tables and **bypasses RLS** — enforcing
  authorization in the API is therefore still mandatory, and it is done per route.
- The browser never receives `DATABASE_URL`, the service-role key, or any direct
  database credential. All data access goes through `/api/*` with a Firebase ID
  token. `@supabase/supabase-js` is used client-side only for optional features and
  must only ever use the anon key.
- Because of that, the `UNRESTRICTED` badge in the Supabase Table Editor does **not**
  mean the app is unprotected: it means the **anon/authenticated** PostgREST keys
  can read the table directly. That is what `003_rls_policies_and_indexes.sql` fixes.

## 2. Table inventory (31 tables, all in `public`)

### Core domain (migration 001 + `src/db/schema.ts`)

| Table | Purpose | Owner column |
| --- | --- | --- |
| `profiles` | Every account (role, status) | `uid` = auth uid |
| `parking_locations` | Facilities | public catalogue |
| `manager_location_assignments` | Manager ↔ facility scope | `manager_profile_id` |
| `parking_zones` | Floors/zones | public catalogue |
| `parking_slots` | Individual slots + status | public catalogue |
| `vehicles` | Customer vehicles | `owner_profile_id` |
| `bookings` | Reservations + payment state | `user_profile_id` |
| `parking_sessions` | Entry-to-exit lifecycle | `user_profile_id` |
| `payments` | Payment records | via `booking_id` |
| `support_reports` | Customer support tickets | `user_profile_id` |
| `cameras` | RTSP registry + direction | `location_id` |
| `cctv_events` | ANPR/detection events | `location_id` |
| `operational_reports` | Shift handover reports | `location_id` |
| `system_settings` | Admin configuration | admin only |
| `audit_logs` | Security audit trail | admin only |

### Operational tables (additive DDL in `src/server/featureSchema.ts`)

`parking_categories`, `operating_hours`, `facility_closures`, `parking_extensions`,
`feedback`, `emergency_contacts`, `support_messages`, `booking_disputes`,
`booking_modification_requests`, `occupancy_verifications`,
`slot_conflict_resolutions`, `notifications`, `backup_records`.

### Payment/gate tables (migration 002)

`payment_webhook_events`, `qr_gate_events`.

## 3. Findings

1. **No RLS anywhere.** Every table was readable with the Supabase anon key,
   including `profiles`, `payments`, `cameras`, `cctv_events` and `audit_logs`.
   → Fixed by migration 003.
2. **Duplicate responsibilities (kept, not dropped):**
   - `support_reports` (ticket root) vs `support_messages` (thread) — correct 1:N,
     keep both.
   - `booking_disputes` vs `booking_modification_requests` — different workflows
     (refund/issue vs time change). Keep separate.
   - `parking_extensions` vs `booking_modification_requests` — extensions record
     approved session time changes, modifications record pending customer asks.
     Keep separate; the extension row is the audit trail for a completed change.
   - `feedback` (per completed booking) vs `support_reports` (issues) — different
     purposes, keep both.
   - `occupancy_verifications` and `slot_conflict_resolutions` are operational
     evidence tables, not duplicate bookings.
   No table was identified as safe to delete without losing audit history.
3. **Denormalised but valid:** `cctv_events.source_camera_id` is text so external
   detectors can post a stable id. Queries resolve it with
   `cameras.id::text = source_camera_id OR cameras.source_camera_id = source_camera_id`.
4. **Missing indexes** on hot paths: bookings by user/date, sessions by
   status+location, pending review events, plate lookups, audit log recency.
   → Added in migration 003.
5. **`cctv_events` duplication bug (fixed in code):** the events API joined
   `cameras` on `location_id`, producing one row per camera in a facility and
   reporting a camera name as the facility name. It now joins
   `parking_locations` once and resolves the camera by id.
6. **Camera authorization gap (fixed in code):** list/detail/update/delete/test
   did not verify facility assignment. All camera routes now scope managers to
   `assignedLocationIds`; admin retains full access.

## 4. Migration package

- `database/migrations/003_rls_policies_and_indexes.sql` — RLS enablement,
  policies for owner / manager-scope / admin, profile privilege-escalation guard,
  helper functions (`slotix_current_profile_id`, `slotix_is_admin`,
  `slotix_is_manager`, `slotix_manages_location`) and additive indexes.
- `database/migrations/003_rollback_rls_and_indexes.sql` — reverses 003 only.

### How to apply

1. Back up first (Admin → Notifications & Backups, or `pg_dump`).
2. Supabase SQL Editor → paste 003 → run.
3. Verify: Table Editor shows RLS enabled; sign in as a customer and confirm only
   their bookings are readable with the anon key.
4. To revert, run the rollback file.

### Rollback risks

Disabling RLS restores the previous (unrestricted) behaviour; it does not delete
data. Dropping the added indexes only affects performance.

## 5. RLS behaviour notes

- Policies use `auth.uid()::text = profiles.uid`, matching how Firebase uid is
  stored. If you later migrate to Supabase Auth, `profiles.uid` (or a new
  `auth_user_id` column) must equal `auth.uid()`.
- Manager access is derived from `manager_location_assignments.active = true`;
  deactivating an assignment removes access immediately.
- `audit_logs`, `system_settings` and `backup_records` are admin-read only.
- `notifications` are readable by their recipient or an admin.

## 6. Verification performed

- `bun run lint` (tsc) — pass.
- `bun test` — 35 pass (includes new plate/aggregation and overstay settlement
  tests). Run the suite with the dev server stopped: the Supabase pool is small
  enough that two long-lived processes plus the suite can exhaust connections,
  which surfaces as intermittent DDL failures.
- The SQL in migration 003 has **not** been executed against your database; it is
  syntax-reviewed only.
