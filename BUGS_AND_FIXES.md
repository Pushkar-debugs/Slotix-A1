# Slotix AI — Bugs & Fixes Catalog

All bugs below were directly observed during the technical audit of `c:\Users\Asus\Downloads\Slotix-A1`. No fixes have been applied yet.

---

## Critical / Blocker Issues

### BUG-01: `npm install` Fails with `ERESOLVE` Peer Dependency Conflict
- **Files:** `package.json` (lines 24, 36, 44)
- **Observed Error:**
  - `vite@8.4.1` requires `peerOptional esbuild@"^0.27.0 || ^0.28.0"`.
  - `package.json` pins `"esbuild": "^0.25.0"` and `"drizzle-kit": "^0.31.11"` pulls `esbuild@"^0.25.4"`.
  - Standard `npm install` aborts with `npm error code ERESOLVE`.
- **Planned Fix:** Align `vite` / `esbuild` versions (or use compatible Vite 6/7 or `overrides`/peer resolution) so `npm install` succeeds cleanly without `--legacy-peer-deps`.

### BUG-02: `npm run build` (`vite build`) Fails Due to Missing `react-is`
- **Files:** `package.json` (line 35: `recharts`), `node_modules/recharts/es6/util/ReactUtils.js`
- **Observed Error:** `Error: [vite]: Rolldown failed to resolve import "react-is" from ".../node_modules/recharts/es6/util/ReactUtils.js".`
- **Planned Fix:** Add `"react-is": "^19.0.0"` (matching `react@19.0.1`) to `dependencies` in `package.json`.

### BUG-03: `npm start` (`node server.ts`) Crashes on Node 24 Due to JSON Import Attribute
- **Files:** `package.json` (line 8), `src/lib/firebase-admin.ts` (line 3), `src/lib/firebase.ts` (line 3)
- **Observed Error:** `ERR_IMPORT_ATTRIBUTE_MISSING: Module ".../firebase-applet-config.json" needs an import attribute of "type: json"`.
- **Planned Fix:** Either load `firebase-applet-config.json` via `fs.readFileSync` / `createRequire` in `src/lib/firebase-admin.ts` (keeping browser Vite JSON import in `src/lib/firebase.ts`) or update `"start"` to use `tsx server.ts` / compiled output, and convert type-only imports (`import type { ... }`) for Node native TS compatibility.

### BUG-04: OpenNVR Python Adapter ↔ Express Receiver Contract Completely Broken
- **Files:**
  - `services/integration-api/main.py` (lines 143–169)
  - `src/server/routes/integrationRoutes.ts` (lines 11–67)
- **Root Causes:**
  1. **Auth Header Mismatch:** `main.py` sends `X-OpenNVR-Signature: sha256=<hex>` or `Authorization: Bearer <token>`, while `integrationRoutes.ts` only checks `x-slotix-webhook-signature` (raw hex without `sha256=`) or `x-slotix-integration-token`.
  2. **HMAC Body Mismatch:** `integrationRoutes.ts:56` hashes `JSON.stringify(req.body || {})` instead of `req.rawBody` (which `server.ts:27` already captures), whereas `main.py:156` hashes compact JSON `separators=(",", ":")`.
  3. **Payload Schema Mismatch:** `main.py` sends camelCase (`sourceEventId`, `cameraExternalId`, `eventType`, `detectedPlate`, `capturedAt`, `metadata`) and `eventType` values (`plate_detected`, `slot_occupied`, `slot_vacated`, `camera_health`), whereas `integrationRoutes.ts` requires snake_case (`event_id`, `source_camera_id`, `event_type`, `plate_text`, `event_timestamp`) and different `event_type` enums (`vehicle_entry`, `vehicle_exit`, `plate_read`, `occupancy_change`, `mismatch_alert`), plus non-null `confidence`.
- **Planned Fix:** Standardize the normalized payload & HMAC headers (`X-OpenNVR-Signature` / `Authorization` + `req.rawBody` verification) between `main.py` and `integrationRoutes.ts`, and map `plate_detected` -> `plate_read`, `slot_occupied`/`slot_vacated` -> `occupancy_change`, and handle `camera_health` heartbeats cleanly.

### BUG-05: Missing `Dockerfile` Referenced by `docker-compose.yml`
- **Files:** `docker-compose.yml` (lines 3–5), `services/integration-api/`
- **Root Cause:** `docker-compose.yml` specifies `dockerfile: Dockerfile` under `./services/integration-api`, but only `main.py` and `requirements.txt` exist in that directory.
- **Planned Fix:** Add `services/integration-api/Dockerfile` (`python:3.12-slim`, `pip install -r requirements.txt`, `uvicorn main:app --host 0.0.0.0 --port 8000`).

### BUG-06: `drizzle.config.ts` Uses Wrong Env Var Names (`SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD`)
- **Files:** `src/db/drizzle.config.ts` (lines 8–9), `.env.example` (lines 51–52), `src/db/index.ts` (lines 13–14)
- **Root Cause:** `drizzle.config.ts` throws unless `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD` are set, whereas `.env.example` and `src/db/index.ts` use `SQL_USER` and `SQL_PASSWORD`.
- **Planned Fix:** Fall back to `process.env.SQL_ADMIN_USER || process.env.SQL_USER` and `process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD`, and pass `port: Number(process.env.SQL_PORT || 5432)` in both `drizzle.config.ts` and `src/db/index.ts`.

---

## High-Severity Functional & Security Bugs

### BUG-07: Session Extension & Overstay Payments Have No Settlement Path
- **Files:**
  - `src/server/routes/userRoutes.ts` (lines 1075–1086)
  - `src/server/routes/qrRoutes.ts` (lines 353–366)
  - `src/server/routes/managerRoutes.ts` (lines 521–534)
  - `src/server/routes/paymentRoutes.ts` (lines 82–101)
  - `src/features/user/UserWorkspace.tsx` (lines 697–740, 869–924)
- **Root Cause:** Extending a session or exiting with overstay creates a `pending` row in `payments`, but `POST /api/payments/razorpay/order` rejects any booking not in `pending_payment` (`booking.status !== 'pending_payment' || booking.paymentStatus === 'paid'`) and always reads `.limit(1)` payment row (the original verified payment). There is also no UI button to pay `pending` extension/overstay or `pending_payment` ("Pay Later") balances.
- **Planned Fix:** Support `paymentId` (in addition to `bookingId`) on Razorpay order creation & verification for `pending` balance-due payments, and add a "Complete Payment" button in `UserWorkspace.tsx` for `pending_payment` bookings and `pending` payment rows.

### BUG-08: Cancelled Paid Bookings Never Trigger Razorpay Refund API
- **Files:** `src/server/routes/userRoutes.ts` (lines 882–900), `src/server/razorpay.ts`
- **Root Cause:** `POST /api/bookings/:id/cancel` sets `paymentStatus = 'refund_pending'` and `payments.status = 'refund_pending'`, but `razorpay.ts` has no `createRazorpayRefund` function, so refunds remain stuck unless manually issued in the Razorpay Dashboard.
- **Planned Fix:** Implement Razorpay Refund API call (`POST /v1/payments/:id/refund`) when cancelling a paid Razorpay booking (storing `gateway_payment_id` / `gateway_refund_id`) and transition to `refund_pending` -> `refunded` on webhook/API confirmation.

### BUG-09: Razorpay Checkout Accepts `'authorized'` Status Without Capturing & Live-Mode Order Reuse Fails
- **Files:** `src/server/routes/paymentRoutes.ts` (lines 104, 239, 527–548, 626–630)
- **Root Causes:**
  1. Line 104 checks `payment.provider === 'razorpay_test'`, failing to reuse orders when `ALLOW_LIVE_PAYMENTS="true"` (`razorpay_live`).
  2. Line 239 accepts `gatewayPayment.status === 'authorized'` as `paid`/`verified` without calling Razorpay capture.
  3. Lines 527–548 (`payment.captured` webhook) mark `payments.status = 'verified'` even if `booking.status === 'cancelled'`.
  4. Line 628 (`refund.processed` webhook) matches payments via `WHERE payment_method_label LIKE '%pay_id%'` instead of a dedicated `gateway_payment_id` column.
- **Planned Fix:** Capture authorized payments server-side (or require `captured`), guard webhook capture against cancelled bookings (triggering refund or flagging discrepancy), and adopt the `002_phase7_security_and_payments.sql` schema columns (`gateway_order_id`, `gateway_payment_id`, `gateway_refund_id`, `payment_webhook_events`).

### BUG-10: No Manager QR Scanner UI & Unbounded QR Entry Time Window
- **Files:** `src/features/manager/ManagerWorkspace.tsx`, `src/server/routes/qrRoutes.ts` (lines 168–212)
- **Root Causes:**
  1. `POST /api/qr/verify` and `GET /api/manager/gate-history` exist on the backend, but `ManagerWorkspace.tsx` has no UI to scan/verify `SLXQR1...` tokens or view gate history.
  2. `executeQrGateVerification` (`qrRoutes.ts:168-212`) does not validate that `now` is within the booking's entry window (allowing an advance booking for next week to check in immediately).
- **Planned Fix:** Add a Gate QR Verification panel + Gate History tab to `ManagerWorkspace.tsx`, and enforce a configurable early-entry grace window (e.g., `booking.startTime - 30 min` to `booking.endTime`) on entry.

### BUG-11: Abandoned `pending_payment` Bookings Hold Slots Indefinitely & `GET /api/locations` Overcounts Live Availability
- **Files:** `src/server/routes/userRoutes.ts`, `src/server/routes/publicRoutes.ts` (lines 79–85)
- **Root Causes:**
  1. Clicking "Book Parking" then "Pay Later" leaves a `pending_payment` booking blocking the slot window indefinitely.
  2. `GET /api/locations` counts `parking_slots.operational_status === 'available'` without accounting for `confirmed`/`active`/`pending_payment` bookings overlapping `NOW()` (when an advance booking wasn't within 20 min at payment time).
- **Planned Fix:** Add an unpaid-hold expiry check/sweep (e.g., 15-minute payment TTL) and subtract currently overlapping active/confirmed bookings in `GET /api/locations`.

---

## Medium & Low Severity Bugs / Code Quality Issues

### BUG-12: `database/migrations/002_phase7_security_and_payments.sql` Not Synced with `src/db/schema.ts`
- **Files:** `database/migrations/002_phase7_security_and_payments.sql`, `src/db/schema.ts`, `src/server/routes/paymentRoutes.ts`, `src/server/routes/qrRoutes.ts`
- **Root Cause:** `paymentRoutes.ts` and `qrRoutes.ts` scan `audit_logs.metadata_json` via SQL `LIKE` instead of using the indexed `qr_gate_events`, `payment_webhook_events`, and `payments.gateway_*` columns defined in migration `002`. Also, no initial DDL migration or seed script exists in `drizzle/`.
- **Planned Fix:** Add `002` tables/columns to `src/db/schema.ts`, add an idempotent startup/CLI seed & migration script, and switch replay/idempotency queries to indexed lookups.

### BUG-13: Hardcoded `OWNER_ADMIN_EMAILS` Without `email_verified` Check & Profile Email Conflict 500
- **Files:** `src/middleware/auth.ts` (lines 27, 32, 63–66), `src/server/routes/managerRoutes.ts` (lines 260, 437, 546, 697, 755)
- **Root Causes:**
  1. `auth.ts:32` grants `'admin'` based on email string without checking `decoded.email_verified`.
  2. `auth.ts:63` only handles conflict on `profiles.uid`, throwing HTTP 500 if the same email is re-registered with a new Firebase UID.
  3. `managerRoutes.ts` hardcodes `actorRole: 'parking_manager'` in `writeAuditLog` even when an `admin` previews the manager role.
- **Planned Fix:** Require `decoded.email_verified === true` for auto-admin elevation, handle email conflict gracefully, and use `req.effectiveRole || req.profile!.role` in `managerRoutes.ts` audit logs.

### BUG-14: Google Maps `DEMO_MAP_ID`, Dual `<APIProvider>`, and Geocode Referrer Key Fallback
- **Files:** `src/features/maps/ParkingDiscoveryView.tsx` (lines 682, 711), `src/features/bookings/ParkingFloorVisualPanel.tsx` (lines 421, 425), `src/features/maps/ClusteredParkingMarkers.tsx` (lines 102–120), `src/server/routes/publicRoutes.ts` (lines 452–455)
- **Root Causes:**
  1. Both map views use `mapId="DEMO_MAP_ID"` instead of a configurable `VITE_GOOGLE_MAPS_MAP_ID`.
  2. `/api/geocode` falls back to `VITE_GOOGLE_MAPS_API_KEY`, which fails if the browser key is HTTP-referrer-restricted.
  3. `ClusteredParkingMarkers.tsx` calls `syncClusterer()` for each marker ref callback and mixes React `<AdvancedMarker>` map management with `MarkerClusterer`.
- **Planned Fix:** Support `VITE_GOOGLE_MAPS_MAP_ID`, avoid calling server `/api/geocode` with a referrer-restricted browser key without warning, and batch `MarkerClusterer` updates in a `useEffect`.

### BUG-15: Unused Legacy Files, Dead Secrets, & Vite Config Warnings
- **Files:**
  - `src/features/bookings/BookingModal.tsx` (unused component)
  - `src/types/slotix.ts:145` (`PaymentIntentData` unused)
  - `src/server/paymentCrypto.ts:25-51` (`signServerPayload`, `verifyServerPayloadSignature` unused)
  - `src/server/secrets.ts:54,183` (`PAYMENT_WEBHOOK_SECRET` flagged required despite no caller)
  - `package.json` (`@google/genai`, `@supabase/supabase-js` unused; `"clean": "rm -rf dist server.js"` fails on Windows)
  - `vite.config.ts:22` (`__dirname` deprecation warning under Vite 8)
  - `src/server/routes/integrationRoutes.ts:113` (`payload.confidence < threshold ? 'pending' : 'pending'`)
  - `src/server/routes/userRoutes.ts:425` & `697` (inconsistent lock acquisition order `parking_slots -> bookings` vs `bookings -> parking_slots` could deadlock under concurrent `POST` + `PATCH` on the same slot).
- **Planned Fix:** Clean up dead references after confirming no external callers, replace `__dirname` with `import.meta.dirname` in `vite.config.ts`, standardize lock order (`parking_slots` before `bookings`), and remove `PAYMENT_WEBHOOK_SECRET` from `missingRequiredForProduction` if unused.
