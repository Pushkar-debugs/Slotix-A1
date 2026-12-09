# SLOTIX AI — Phase 11B: Real Supabase + OpenNVR Backend Integration

Status: **backend implementation complete, live credential-dependent verification blocked**

Phase 11A audit findings were used as the technical baseline. No frontend screen, layout or
component was redesigned, and no OpenNVR write operation (PTZ, camera mutation, gate action)
was enabled. Razorpay live payments remain blocked exactly as before.

---

## 1. Safety and rollback

| Item | Result |
| --- | --- |
| Git repository | Was **not** initialised. `git init` performed. |
| Baseline commit | `dc17a6f chore: baseline snapshot before Phase 11B OpenNVR/Supabase integration` |
| Secrets staged/committed | None. `.gitignore` already excludes `.env*` (`.env.example` excepted); no `.env` exists in the project. |
| Existing functionality deleted | None. Frontend untouched; existing routes, webhooks, audit logging and RBAC preserved. |
| Second OpenNVR installation | None created. The running Docker installation at `http://127.0.0.1:8000` is used directly. The unused `opennvr` compose *profile* is untouched and is not started. |
| Destructive SQL | None. Only `ADD COLUMN IF NOT EXISTS` / `CREATE ... IF NOT EXISTS` additive DDL plus `SELECT` introspection. |

---

## 2. Files created and modified

### Created

| File | Purpose |
| --- | --- |
| `src/server/opennvr/config.ts` | Server-side OpenNVR configuration (base URL, credentials presence, timeouts, cache TTL, snapshot size cap). |
| `src/server/opennvr/client.ts` | Reusable authenticated OpenNVR client (typed errors, timeout, single renewal retry, connection status probe). |
| `src/server/opennvr/normalize.ts` | Response whitelisting/redaction; `live_online` is the only liveness source; RTSP URLs and credentials stripped. |
| `src/server/opennvr/sync.ts` | OpenNVR integer id ↔ Slotix camera mapping + truthful `cameras.status` / `last_seen_at` synchronisation. |
| `src/server/routes/opennvrRoutes.ts` | Authenticated, facility-scoped, read-only integration routes. |
| `scripts/opennvr-selfcheck.ts` | Read-only OpenNVR credential/connectivity self-check (never prints secrets). |
| `scripts/inspect-database-schema.ts` | Read-only Supabase/PostgreSQL schema inspection (tables, id types, UUID detection). |
| `PHASE11B_CHANGES.md` | This document. |

### Modified

| File | Change |
| --- | --- |
| `src/db/index.ts` | `DATABASE_URL` support with precedence over `SQL_*`; TLS resolution; `configSource` in the connection report. |
| `src/db/drizzle.config.ts` | Uses `DATABASE_URL` when set; `SQL_*` (admin overrides honoured) remains the fallback. |
| `src/db/schema.ts` | Additive `cameras.opennvr_camera_id INTEGER` + partial unique index. |
| `src/db/schemaVerify.ts` | Additive `opennvr_camera_id` upgrade, UUID primary-key detection, extended report. |
| `src/server/secrets.ts` | `DATABASE_URL` counts as a configured database; updated warnings. |
| `src/server/routes/integrationRoutes.ts` | Status probe replaced by the honest client probe (re-exported under the old name); public `GET /opennvr/status` removed; webhook unchanged. |
| `src/server/routes/adminRoutes.ts` | Admin camera create/update accept `opennvrCameraId`; duplicate mapping returns HTTP 409. |
| `server.ts` | Mounts `opennvrRouter`; extended DB diagnostics and route log. |
| `.env.example` | `DATABASE_URL`/`DATABASE_SSL`, `OPENNVR_USERNAME`/`PASSWORD`, timeout/cache/size variables, no-duplicate-NVR note. |
| `package.json` | Added the missing `test` script (`node --test`), which did not exist before. |
| `tests/opennvr-integration.test.ts` | Probe now mocks `GET /api/v1/auth/me`; added `unauthorized` state assertions and integration-route auth/RBAC/scoping tests. |

---

## 3. Database connection architecture

Resolution order in `src/db/index.ts`:

1. `DATABASE_URL` (Supabase PostgreSQL connection URI) — preferred.
2. `SQL_HOST` + `SQL_DB_NAME` + `SQL_USER` + `SQL_PASSWORD` — unchanged legacy fallback.

TLS resolution (`DATABASE_SSL` override → URI `sslmode` → `SQL_SSL` → host default): remote
hosts default to TLS; `localhost`/`127.0.0.1` default to plaintext. `ssl` is only assigned to
the `pg` pool when resolved, so a `sslmode` inside `DATABASE_URL` is never clobbered.

`drizzle.config.ts` mirrors the same precedence, so `drizzle-kit` operates on the same database
as the runtime.

Schema handling stays additive and non-destructive:

- Missing tables are **reported**, never dropped or recreated.
- Phase 7 payment columns/tables (existing behaviour) are created only when all core tables exist.
- Phase 11B adds `cameras.opennvr_camera_id` and its partial unique index when `cameras` exists.
- UUID primary keys on core tables are detected and reported at startup
  (`[Slotix DB] UUID primary keys detected on: ...`). **No automatic type conversion is performed.**

> **Blocked:** without `DATABASE_URL` the actual Supabase column types, constraints and
> UUID-vs-SERIAL state could not be inspected. `scripts/inspect-database-schema.ts` performs that
> inspection read-only once the URI is configured.

---

## 4. OpenNVR authentication

Verified against the live installation (`OpenNVR 0.1.12`, `GET /openapi.json`):

- Every `/api/v1/*` route requires `Authorization: Bearer <token>` (HTTPBearer).
- `GET /api/v1/auth/me` proves the credential; `/health` is unauthenticated and therefore **not**
  used as proof of connection any more (Phase 11A defect: `/health` returned 200 with a bogus token).
- Optional login fallback (`POST /api/v1/auth/login-json`, `POST /api/v1/auth/refresh`) is
  implemented but only used when `OPENNVR_USERNAME`/`OPENNVR_PASSWORD` are set and no API token is.

Implementation guarantees:

- Bearer token added server-side only; never sent to the browser.
- Request timeout on every call (`OPENNVR_REQUEST_TIMEOUT_MS`, default 8000 ms, clamped 1–30 s).
- One renewal retry for login-based sessions; API-token 401 is reported immediately.
- 401 → `opennvr_auth_failed`, 403 → `opennvr_forbidden`, 404 → `opennvr_not_found`,
  timeout → `opennvr_timeout`, unreachable → `opennvr_unreachable` (HTTP 502/504/503 as appropriate).
- Error bodies are truncated and redacted; tokens, RTSP URLs and camera usernames/passwords are
  never returned or logged.
- `OPENNVR_API_TOKEN` (OpenNVR-issued) and `OPENNVR_WEBHOOK_SECRET` (inbound HMAC) remain separate.

---

## 5. Implemented API routes

All routes require Firebase authentication plus `admin` or `parking_manager` (managers are
restricted to their assigned facilities; admins see all). Responses are `Cache-Control: private, no-store`.

| Method | Route | Notes |
| --- | --- | --- |
| GET | `/api/integrations/opennvr/status` | Honest probe via `GET /api/v1/auth/me`; reports `connected`, `authenticated`, `reachable`, `status`, `errorCode`, latency. |
| GET | `/api/integrations/opennvr/cameras` | Whitelisted camera inventory + Slotix mapping; triggers `live_online`-based status sync. |
| GET | `/api/integrations/opennvr/cameras/:id` | Single camera (+ sanitised stats). 403 when not mapped to an assigned facility. |
| GET | `/api/integrations/opennvr/cameras/:id/snapshot` | Image bytes only (`image/*`, size-capped, `no-store`); access audited. |
| GET | `/api/integrations/opennvr/events` | Validated filters; managers are restricted to their mapped camera ids (no unscoped upstream reads). |
| GET | `/api/integrations/opennvr/plates/sessions` | Requires `plate`; manager `in_cameras`/`out_cameras` forced into the mapped set (403 on out-of-scope ids). |
| GET | `/api/integrations/opennvr/occupancy/gate` | `hours` 1–720; same gate-camera scoping. |

Mount order in `server.ts`: webhook router first (`POST /api/integrations/opennvr/events` is
unchanged), then the authenticated router for everything else.

Not exposed by design: stream URLs, recording playback, PTZ, camera writes, gate actions.

---

## 6. Camera mapping and status

- `cameras.opennvr_camera_id` is the authoritative mapping (nullable, unique when set).
- Resolution: explicit `opennvr_camera_id`, then a purely numeric legacy `source_camera_id`
  (e.g. `"14"`). `CAM-SF01-ENTRY-01` can never match an OpenNVR integer id.
- Mapping is set by an admin through the existing camera create/update endpoints
  (`opennvrCameraId`); no camera rows are invented.
- `syncMappedCameraStatuses()` updates `status`/`lastSeenAt` **only** from `live_online`:
  `true → online`, `false → offline`, `null → unknown` (no write, no guess). A camera absent
  from a *complete* inventory page is `offline` (OpenNVR no longer reports it); if the page was
  truncated it stays `unknown` instead of being guessed.
- Per-camera payloads expose `online` (from `live_online`), the raw `status` string, recording
  state and mapping info — never `rtsp_url`, `substream_url`, `username` or `password`.

---

## 7. Environment variables

```dotenv
# Supabase PostgreSQL (preferred)
DATABASE_URL="postgresql://postgres.<ref>:<password>@<host>:<port>/postgres"
DATABASE_SSL=""                                 # "", "true", "false", "no-verify"
DATABASE_SSL_REJECT_UNAUTHORIZED="true"

# Legacy fallback (unchanged)
SQL_HOST="" SQL_PORT="5432" SQL_DB_NAME="" SQL_USER="" SQL_PASSWORD="" SQL_SSL="false"

# OpenNVR (server-side only)
OPENNVR_BASE_URL="http://127.0.0.1:8000"
OPENNVR_API_TOKEN=""                            # real OpenNVR-issued token
OPENNVR_USERNAME="" OPENNVR_PASSWORD=""         # optional login fallback
OPENNVR_WEBHOOK_SECRET=""                       # inbound HMAC, separate from the API token
OPENNVR_REQUEST_TIMEOUT_MS="8000"
OPENNVR_MAX_SNAPSHOT_BYTES="8388608"
```

`.env` is git-ignored. Never paste real values into chat, logs, source or `.env.example`.

---

## 8. Test results (actually executed)

| Check | Command | Result |
| --- | --- | --- |
| Typecheck / lint | `npm run lint` (`tsc --noEmit`) | **Pass**, 0 errors. |
| Unit/integration suite | `npm test` | **Pass**, 30 tests / 8 suites, 0 failures. |
| Production build | `npm run build` | **Pass** (`dist/assets/index-*.js`, 1.10 MB). |
| Frontend secret scan | `grep -rIlE "OPENNVR_API_TOKEN\|DATABASE_URL\|OPENNVR_PASSWORD\|service_role" dist/` | One hit: a pre-existing UI guidance string naming the *variables* (`ManagerWorkspace.tsx`: "OPENNVR_BASE_URL, OPENNVR_API_TOKEN"). **No secret values** in the bundle. |
| Live OpenNVR auth enforcement | unauthenticated `GET http://127.0.0.1:8000/api/v1/auth/me` | **401** — authentication is enforced upstream. |
| Live invalid-token handling | selfcheck with a deliberately invalid token | `status: unauthorized`, `httpStatus: 401`, `errorCode: opennvr_unauthorized`, token absent from output. |
| Server route wiring | local boot on port 3011 | anon `GET /api/integrations/opennvr/status` → **401**, anon `GET .../cameras` → **401**, `POST .../events` unconfigured → **503** (webhook preserved), `GET /api/health` → 503 `database: unconfigured` (pre-existing behaviour). |
| Supabase connectivity | `npx tsx scripts/inspect-database-schema.ts` | **Blocked** — no `DATABASE_URL`/`SQL_*` configured (`configuration source: none`). |
| OpenNVR authenticated camera listing | `npx tsx scripts/opennvr-selfcheck.ts` | **Blocked** — `OPENNVR_API_TOKEN` not configured, so `/auth/me`, camera inventory and event listing could not be verified with a real credential. |

**Not verified:** real camera counts, `live_online` values, ANPR/plate sessions, gate occupancy and
snapshot bytes against the live installation. These require the real token and the database.

> Note: Docker Desktop was not running during the review pass, so the two live OpenNVR rows above could
> not be repeated. The client correctly reported `unreachable` with a safe message (no credential leak),
> which is the expected behaviour for a stopped server.

---

## 9. Remaining issues and blockers

1. **`DATABASE_URL` is not set.** No `.env` exists, so the backend cannot start against Supabase and
   no live SQL check was possible.
2. **Supabase schema may be incomplete/incompatible.** The project was reported to contain only
   `bookings`, `parking_locations`, `parking_slots`, `parking_zones`, `payments`, `profiles`,
   `vehicles`; the application requires 17 tables (plus `cameras`, `cctv_events`, `parking_sessions`,
   `audit_logs`, `system_settings`, `operational_reports`, `manager_location_assignments`,
   `support_reports`, `payment_webhook_events`, `qr_gate_events`). Missing tables are reported, not
   created silently.
3. **UUID vs SERIAL is unresolved until inspected.** If those tables use UUID primary keys, the
   integer-keyed Drizzle queries will fail; an explicit alignment migration (not run here) is needed.
   The legacy `supabase/migrations/001_slotix_schema_and_rls.sql` must not be executed against the
   existing project.
4. **`OPENNVR_API_TOKEN` is not set**, so live camera/ANPR behaviour and the snapshot pipeline remain
   unverified. The previous shared webhook secret must not be reused as the API token.
5. **No camera is mapped yet.** Until `cameras.opennvr_camera_id` is populated, the integration routes
   intentionally return an empty camera list for managers (no fake cameras, no guessed online state).
6. **`docker-compose.yml` still publishes `8000:8000`** for `slotix-integration-api`, which collides
   with `opennvr_core`. Left unchanged (out of Phase 11B scope) — do not start that service on this PC.
7. Frontend does not consume the new endpoints yet; the CCTV tab still reads the existing
   `/api/manager/cctv` payload. Wiring the UI is part of the next phase.

---

## 10. Next steps

1. Create `.env` from `.env.example` and set `DATABASE_URL` plus the real `OPENNVR_API_TOKEN`
   (never share the values in chat).
2. Run `npx tsx scripts/inspect-database-schema.ts` and send back the table/type report (types only,
   no connection string) so UUID/SERIAL incompatibilities and missing tables can be planned.
3. Run `npx tsx scripts/opennvr-selfcheck.ts`; expect `connected: true`, a camera inventory with
   `live_online` values and an event page count.
4. Map cameras: `PATCH /api/admin/cameras/:cameraId` with `{ "opennvrCameraId": <id> }`, then
   `GET /api/integrations/opennvr/cameras` to confirm synced `online`/`offline` states.
5. After approval, start the premium UI phase and wire the CCTV dashboard to these routes.

---

## 11. Post-implementation review pass

Reviewed the Phase 11B diff and simplified it without changing the intended behaviour:

- **Removed unused code**: `getOpenNvrConfigurationSummary`, `OPENNVR_MAX_CAMERAS_PER_PAGE`,
  `extractEventCameraId`, `loadMappingsOrThrow`, the unused `OpenNvrClient` `configuration` getter and
  `isConfigured()`, and a dead `missing.push(...)` ternary.
- **Removed the camera-list cache** (`OPENNVR_CACHE_TTL_MS`): the sync path always bypassed it, so it never
  served a single request. `/cameras` now performs exactly one upstream inventory read and reuses it for the
  response instead of fetching the same list twice.
- **`/cameras` no longer makes a separate `/auth/me` probe**; the inventory read is the proof of connection and
  its typed error maps straight to the honest 503/502 response. `/status` still probes `/auth/me`.
- **Collapsed duplicated gate scoping** from `/plates/sessions` and `/occupancy/gate` into `resolveGateScope()`.
  Malformed `in_cameras`/`out_cameras` values now return HTTP 400 instead of being silently ignored.
- **Removed the event de-duplication set.** Managers are queried per mapped camera and the id list is already
  de-duplicated, so the key (`id|camera|timestamp`) could only merge two genuinely distinct events that had no
  `id` and shared the same millisecond timestamp.
- **Status sync writes only on change** (and refreshes `last_seen_at` at most once a minute) instead of
  rewriting every online camera on every read.
- **Truthfulness fixes**: `is_active` is now `null` when OpenNVR omits it (it was assumed `true`), and a camera
  missing from a *complete* OpenNVR inventory page is marked `offline` instead of staying `online` forever.
- **Consistent payloads**: the "no mapped cameras" response now carries the same `mapping` keys as a success.
- **Regression test added** for gate scoping (400 malformed, 403 foreign camera, 200 scoped): the suite is now
  30 tests.
- `getStreamUrls()` stays on the client (verified endpoint, needed by the UI phase) but is still exposed by no
  route.
