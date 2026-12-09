# Slotix AI — Complete Technical Audit

**Audit Date:** 2026-12-05  
**Repository:** `c:\Users\Asus\Downloads\Slotix-A1`  
**Node.js Runtime Tested:** `v24.16.0`  
**Audit Scope:** Full static code inspection across frontend, backend, auth, PostgreSQL/Drizzle, legacy Supabase SQL, booking/session lifecycle, QR verification, Razorpay payments/webhooks, Google Maps, OpenNVR/Python adapter, environment/security configuration, and build/lint/syntax checks. No application code or UI was modified during this audit.

---

## 1. Executive Summary & Automated Check Results

| Check | Command | Result | Details |
|---|---|---|---|
| **Dependency Install** | `npm install` | **FAILED** (`ERESOLVE`) | `vite@8.4.1` declares `peerOptional esbuild@"^0.27.0 \|\| ^0.28.0"`, conflicting with `esbuild@"^0.25.0"` in `package.json` and `esbuild@"^0.25.4"` from `drizzle-kit@0.31.11`. Installing with `--legacy-peer-deps --no-package-lock` succeeded (462 packages). |
| **TypeScript Lint** | `npm run lint` (`tsc --noEmit`) | **PASSED** (exit `0`) | Zero TypeScript errors across `src/` and `server.ts`. |
| **Production Build** | `npm run build` (`vite build`) | **FAILED** (exit `1`) | Rolldown failed to resolve `"react-is"` imported by `node_modules/recharts/es6/util/ReactUtils.js`. Also emits bundle-size warning (`1,090.53 kB` JS chunk) and `__dirname` deprecation warning in `vite.config.ts:22`. |
| **Node Production Start** | `node -e "import('./src/middleware/auth.ts')"` (simulating `"start": "node server.ts"`) | **FAILED** (`ERR_IMPORT_ATTRIBUTE_MISSING`) | `src/lib/firebase-admin.ts:3` imports `../../firebase-applet-config.json` without `with { type: 'json' }`. |
| **Python Syntax Check** | `python --version; python -m py_compile services\integration-api\main.py` | **NOT EXECUTABLE** | No Python interpreter installed on host (`python.exe` / `python3.exe` resolve only to Microsoft Store `WindowsApps` stub). Manual inspection of `services/integration-api/main.py` (187 lines) performed instead. |
| **Live Runtime / DB / E2E** | — | **NOT TESTED** | No `.env` file exists in repository root (`.env.example` only); PostgreSQL, Razorpay, Google Maps, and OpenNVR are not connected locally. |

---

## 2. Detailed Inspection by System Area

### 2.1 Complete React Frontend Architecture
- **Entry & Shell:** `src/main.tsx`, `src/App.tsx`, `src/components/AppShell.tsx`, `src/components/AuthModal.tsx`, `src/components/Toast.tsx`, `src/components/ui/SlotixUI.tsx`.
  - Hash-based routing (`#book`, `#discover`, `#my-parking`, `#reservations`, `#vehicles`, `#payments`, `#profile`, `#manager*`, `#admin*`, `#settings`) with browser `hashchange`/`popstate` sync and strict role-guard fallbacks in `App.tsx:152-160`.
  - Responsive collapsible desktop/tablet sidebar, mobile drawer, and bottom mobile navigation bar in `AppShell.tsx`.
  - Global `gm_authFailure` and `OverQuotaMapError`/`QuotaExceededError` listeners in `src/main.tsx:6-17` feeding a top quota banner in `AppShell.tsx:669-684`.
- **Booking Dashboard & Floor Visuals:** `src/features/bookings/ParkingBookingDashboard.tsx` (1,512 lines), `src/features/bookings/ParkingFloorVisualPanel.tsx` (506 lines), `src/features/bookings/BookingModal.tsx` (838 lines).
  - `ParkingBookingDashboard.tsx` implements full facility switching, floor tabs, live slot grid, date/duration/hourly timeslot picker, quick vehicle registration, transactional slot lock, Razorpay checkout modal, and server-signed QR display.
  - `ParkingFloorVisualPanel.tsx` provides an interactive SVG architectural floor schematic (with animated entry-to-bay path) and a Google Map tab.
  - **Dead Code:** `src/features/bookings/BookingModal.tsx` is never imported anywhere in `src/`.
- **Customer Workspace:** `src/features/user/UserWorkspace.tsx` (1,216 lines).
  - Manages active sessions (live 1-second server-clock-synced timer), session extension (`+30m`, `+1h`, `+2h`), entry/exit confirmation, booking modification/cancellation, vehicles CRUD, payment history, profile updates, and support reports.
  - **Gaps:** No "Pay Now" action for `pending_payment` bookings (if user clicked "Pay Later") and no UI to settle pending extension or overstay charges. Entry/exit buttons fetch a QR token and immediately submit it from the customer's own browser (`UserWorkspace.tsx:177-241`).
- **Manager Workspace:** `src/features/manager/ManagerWorkspace.tsx` (1,066 lines).
  - Scoped to `assignedLocations`: KPI summary, slot status overrides, bookings table with direct `Verify Entry`/`Verify Exit`, OpenNVR integration status + test adapter + CCTV review queue, finance summary, and operational reports + Recharts bar chart.
  - **Gaps:** Does not expose a QR pass scanner/verification UI calling `POST /api/qr/verify`, and does not consume `GET /api/manager/gate-history`.
- **Admin Workspace:** `src/features/admin/AdminWorkspace.tsx` (1,765 lines).
  - Full platform KPIs + runtime integration readiness strip, Recharts facility capacity chart, user role/status management, manager-location assignment CRUD, facility creation/editing/zone/slot/camera configuration, platform finance, system policy settings + audit log viewer, and support report resolution.
- **API Client & Types:** `src/services/api.ts`, `src/types/slotix.ts`, `src/utils/format.ts`.
  - Clean `fetch` wrapper attaching Firebase ID token and optional `x-slotix-role-view` header.
  - Legacy unused interface `PaymentIntentData` in `src/types/slotix.ts:145-152`.

### 2.2 Express Backend & All API Routes
- **Bootstrap (`server.ts`):** Express 4 server with `trust proxy`, `express.json({ limit: '1mb', verify })` preserving `req.rawBody`, security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`), Vite middleware in dev, static `dist/` SPA fallback in production, and startup secret audit (`validateStartupSecrets()`).
- **Route Modules:**
  - `src/server/routes/publicRoutes.ts`: `GET /api/health`, `GET /api/locations`, `GET /api/locations/:id`, `GET /api/locations/:id/availability`, `GET /api/locations/:id/timeslots`, `GET /api/geocode`.
  - `src/server/routes/userRoutes.ts`: `GET/PATCH /api/me`, `GET/POST/PATCH/DELETE /api/vehicles`, `GET/POST/PATCH /api/bookings`, `POST /api/bookings/:id/cancel`, `POST /api/bookings/:id/entry`, `POST /api/sessions/:id/extend`, `POST /api/sessions/:id/exit`, `GET /api/payments`, `GET/POST /api/support-reports`.
  - `src/server/routes/paymentRoutes.ts`: `GET /api/payments/config`, `POST /api/payments/razorpay/order`, `POST /api/payments/razorpay/verify`, `POST /api/payments/verify`, `POST /api/webhooks/razorpay`.
  - `src/server/routes/qrRoutes.ts`: `GET /api/bookings/:id/qr-pass`, `POST /api/qr/verify`, `GET /api/bookings/:id/gate-history`.
  - `src/server/routes/managerRoutes.ts`: `GET /api/manager/dashboard`, `GET /api/manager/locations/:id/slots`, `PATCH /api/manager/slots/:slotId`, `GET /api/manager/bookings`, `POST /api/manager/bookings/:id/verify-entry`, `POST /api/manager/sessions/:id/verify-exit`, `GET /api/manager/cctv`, `POST /api/manager/cctv/test-event`, `PATCH /api/manager/cctv/events/:id/review`, `GET /api/manager/finance`, `GET/POST /api/manager/reports`, `GET /api/manager/gate-history`.
  - `src/server/routes/adminRoutes.ts`: `GET /api/admin/dashboard`, `GET/PATCH /api/admin/users`, `GET/POST/DELETE /api/admin/managers*`, `GET/POST/PATCH /api/admin/locations*`, `POST /api/admin/locations/:id/zones|slots|cameras`, `PATCH /api/admin/cameras/:cameraId`, `GET /api/admin/finance`, `GET /api/admin/security`, `PATCH /api/admin/settings/:key`, `GET/PATCH /api/admin/support-reports`.
  - `src/server/routes/integrationRoutes.ts`: `POST /api/integrations/opennvr/events`.

### 2.3 Firebase Authentication & Role-Based Authorization
- **Client (`src/lib/firebase.ts`, `src/context/AuthContext.tsx`):** Uses `firebase-applet-config.json` (`projectId: "eco-command-j8phd"`). Supports Google popup sign-in and email/password registration & sign-in, syncing via `onIdTokenChanged` -> `GET /api/me`.
- **Server (`src/lib/firebase-admin.ts`, `src/middleware/auth.ts`):**
  - Verifies Firebase ID token via `adminAuth.verifyIdToken(token)` (signature, issuer, audience, expiry—note: revocation flag `true` is *not* passed despite `docs/SECURITY_AND_PAYMENT_ARCHITECTURE.md:89` stating it is).
  - Auto-provisions `profiles` row on first login; hardcodes `OWNER_ADMIN_EMAILS = new Set(['hvjadhav19@gmail.com'])` without checking `decoded.email_verified`.
  - Role comes from DB (`profiles.role`). Only DB `admin` can use `x-slotix-role-view` preview header (`normal_user`, `parking_manager`, `admin`).
  - `requireRole(...)` enforces RBAC; `managerRoutes.ts` enforces `assignedLocationIds` on every facility, slot, booking, CCTV, and report operation.

### 2.4 PostgreSQL & Drizzle Schema
- **Connection (`src/db/index.ts`):** Creates a singleton `pg.Pool` from `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`. **Bug:** ignores `SQL_PORT` from `.env.example` and has no SSL configuration option.
- **Drizzle Config (`src/db/drizzle.config.ts`):** **Bug:** requires `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD` instead of `SQL_USER` and `SQL_PASSWORD`. Points `out: './drizzle'`, which does not exist in the repo.
- **Schema (`src/db/schema.ts`):** Defines 15 tables (`profiles`, `parking_locations`, `manager_location_assignments`, `parking_zones`, `parking_slots`, `vehicles`, `bookings`, `parking_sessions`, `payments`, `support_reports`, `cameras`, `cctv_events`, `operational_reports`, `system_settings`, `audit_logs`) using `SERIAL` integer primary keys.
- **Phase 7 SQL Migration (`database/migrations/002_phase7_security_and_payments.sql`):** Proposes additive columns (`payments.gateway_order_id`, `gateway_payment_id`, `gateway_refund_id`, `gateway_mode`) and tables (`payment_webhook_events`, `qr_gate_events`), **none of which are reflected in `src/db/schema.ts` or used by Express routes**.
- **Missing Seed / DDL:** No Drizzle migration SQL files or seed script exist in the repository; a blank database will have empty tables or no schema unless pushed externally.

### 2.5 Relationship Between Supabase Migrations & Running Application
- `supabase/migrations/001_slotix_schema_and_rls.sql` (535 lines) is a **disconnected legacy artifact** and is **not connected** to the running Cloud SQL + Drizzle + Express backend (confirmed in `.env.example:64-68` and `docs/SECURITY_AND_PAYMENT_ARCHITECTURE.md:10`).
- **Structural Incompatibilities:**
  - Supabase SQL uses `UUID` primary keys (`gen_random_uuid()`) and `TEXT` `profiles.id` (`auth.uid()`), whereas Drizzle uses `SERIAL` integer IDs and `profiles.uid`.
  - Column names and types diverge (`account_status` vs `status`, `user_id` vs `user_profile_id`, `JSONB` vs `TEXT` `*_json`, `btree_gist` exclusion constraint `bookings_no_slot_overlap` + `create_slot_booking_safe` RPC present in Supabase SQL but absent in Cloud SQL/Drizzle).
  - `package.json` still retains unused `"@supabase/supabase-js": "^2.120.0"`.

### 2.6 Booking & Parking Session Lifecycle
- **Creation & Overlap Prevention:** `POST /api/bookings` locks `parking_slots` row `FOR UPDATE`, validates facility/vehicle compatibility, immediate occupancy, slot window overlap, and same-vehicle overlap, calculates authoritative server pricing (30-min increments), creates `pending_payment` booking + `pending` payment, and attempts Razorpay order creation.
- **Lifecycle Gaps Identified:**
  1. No TTL/expiration cleanup for abandoned `pending_payment` bookings (holds block the slot window indefinitely until manually cancelled).
  2. No "Pay Now" flow in `UserWorkspace.tsx` to resume payment for `pending_payment` bookings.
  3. Session extensions (`POST /api/sessions/:id/extend`) and exit overstay fees (`qrRoutes.ts:353`, `managerRoutes.ts:521`) create `pending` rows in `payments`, **but there is no backend order/verify endpoint or frontend UI to pay them** (`POST /api/payments/razorpay/order` rejects any booking not in `pending_payment`).
  4. Cancelling a paid booking (`POST /api/bookings/:id/cancel`) sets `refund_pending` locally without calling Razorpay's Refunds API.
  5. `GET /api/locations` computes `availableSlots` solely from `parking_slots.operational_status`, without subtracting active/confirmed advance bookings overlapping `NOW()`.

### 2.7 QR Entry & Exit Verification
- **Token Cryptography (`src/server/qrToken.ts`):** Issues `SLXQR1.<base64url(claims)>.<base64url(hmacSha256)>` tokens with 15-min default TTL, 24-hex `jti` nonce, `timingSafeEqual`, and `QR_SIGNING_SECRET_PREVIOUS` rotation support. Rejects unsigned client JSON passes.
- **Gate Execution (`src/server/routes/qrRoutes.ts`):** Verifies signature, expiry, purpose, claims against DB under `FOR UPDATE` lock, actor authorization (`customer_owner`, `assigned_manager`, `admin`), and replay (`jti` lookup in `audit_logs`).
- **Gaps:**
  - Requires `QR_SIGNING_SECRET` (currently unconfigured -> HTTP 503).
  - No entry time-window validation (a confirmed booking scheduled days in the future can be checked in immediately).
  - Replay check does a `LIKE '%"jti":"..."%'` scan on `audit_logs.metadata_json` instead of using `qr_gate_events`.
  - No manager-facing QR scanner/token-verifier UI in `ManagerWorkspace.tsx`.

### 2.8 Razorpay Payment & Webhook Implementation
- **Gateway Client (`src/server/razorpay.ts`):** Calls Razorpay REST API (`/v1/orders`, `/v1/payments/:id`) via `fetch`, enforces Test Mode (`rzp_test_*`) unless `ALLOW_LIVE_PAYMENTS="true"`, verifies checkout HMAC (`order_id|payment_id`) and raw-body webhook HMAC (`X-Razorpay-Signature`).
- **Bugs & Gaps:**
  - `POST /api/payments/razorpay/order` (`paymentRoutes.ts:104`) checks `payment.provider === 'razorpay_test'` for order reuse, failing to reuse orders in live mode.
  - `handleRazorpayCheckoutVerify` (`paymentRoutes.ts:239`) treats `status === 'authorized'` as fully settled (`paid`/`verified`) without capturing the payment.
  - `payment.captured` webhook (`paymentRoutes.ts:527-548`) marks `payments.status = 'verified'` even if the booking was already `cancelled`.
  - `refund.processed` webhook (`paymentRoutes.ts:628`) matches payments using `WHERE payment_method_label LIKE '%pay_id%'` instead of a dedicated `gateway_payment_id` column.
  - Payment replay and webhook event idempotency (`paymentRoutes.ts:264,471`) scan `audit_logs.metadata_json` with `LIKE`.
  - No Razorpay refund API integration (`POST /v1/payments/:id/refund`).

### 2.9 Google Maps Integration
- **Libraries:** `@vis.gl/react-google-maps`, `@googlemaps/markerclusterer`, Places API (New) (`AutocompleteSuggestion`, `Place.fetchFields`), Routes API (`Route.computeRoutes`), and server `/api/geocode` proxy.
- **Issues:**
  - Hardcoded `mapId="DEMO_MAP_ID"` in `ParkingDiscoveryView.tsx:711` and `ParkingFloorVisualPanel.tsx:425`.
  - Two separate `<APIProvider>` wrappers across `ParkingDiscoveryView.tsx` and `ParkingFloorVisualPanel.tsx`.
  - `ClusteredParkingMarkers.tsx` mixes React-controlled `<AdvancedMarker>` mounting with imperative `MarkerClusterer` (`syncClusterer()` runs on every marker ref assignment).
  - `/api/geocode` (`publicRoutes.ts:453`) falls back to `VITE_GOOGLE_MAPS_API_KEY` if `GOOGLE_MAPS_SERVER_API_KEY` is unset; an HTTP-referrer-restricted browser key will fail server-side Geocoding calls.
  - Currently **Not Configured** locally (`VITE_GOOGLE_MAPS_API_KEY` unset).

### 2.10 OpenNVR & Python Integration API
- **Python Adapter (`services/integration-api/main.py`):** FastAPI service receiving `/webhooks/opennvr`, validating `X-OpenNVR-Signature` or `Authorization: Bearer`, normalizing plate text, and forwarding to `${SLOTIX_API_BASE_URL}/api/integrations/opennvr/events`.
- **Critical Mismatches (End-to-End Integration Broken):**
  1. `docker-compose.yml:5` references `./services/integration-api/Dockerfile`, which **does not exist**.
  2. **Auth Header Mismatch:** `main.py:158-162` sends `X-OpenNVR-Signature: sha256=<hex>` or `Authorization: Bearer <token>`, whereas `integrationRoutes.ts:42-63` requires `x-slotix-webhook-signature` (raw hex without `sha256=`) or `x-slotix-integration-token`, and computes HMAC over `JSON.stringify(req.body)` instead of `req.rawBody`.
  3. **Payload Schema Mismatch:** `main.py:143-154` sends camelCase (`sourceEventId`, `cameraExternalId`, `eventType`, `detectedPlate`, `capturedAt`) with `eventType` enums (`plate_detected`, `slot_occupied`, `slot_vacated`, `camera_health`), whereas `integrationRoutes.ts:11-27` expects snake_case (`event_id`, `source_camera_id`, `event_type`, `plate_text`, `event_timestamp`) with enums (`vehicle_entry`, `vehicle_exit`, `plate_read`, `occupancy_change`, `mismatch_alert`) and non-null `confidence`.
  4. `integrationRoutes.ts:113` has a no-op ternary (`payload.confidence < threshold ? 'pending' : 'pending'`).

### 2.11 Environment Variables & Security Configuration
- `.env` is absent locally; only `.env.example` is present.
- `PAYMENT_WEBHOOK_SECRET` is enforced as a required production secret in `secrets.ts:183`, though `signServerPayload`/`verifyServerPayloadSignature` in `paymentCrypto.ts` are unused.
- `GEMINI_API_KEY` (`.env.example:69`, `README.md:18`), `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API` (`metadata.json:5`), and `@google/genai` (`package.json:15`) are unused leftovers.
- `server.ts` lacks rate limiting on sensitive endpoints (`/api/webhooks/*`, `/api/qr/verify`, `/api/payments/*`) and CORS / CSP / `X-Frame-Options` headers.
- `package.json:11` `"clean": "rm -rf dist server.js"` is POSIX-only (fails on Windows PowerShell/CMD).
