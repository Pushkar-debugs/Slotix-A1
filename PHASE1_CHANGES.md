# Slotix AI — Phase 1: Backend & Database Stabilization Changes

**Date:** 2026-12-05  
**Scope:** Backend startup reliability, Express route & error hardening, Drizzle ORM & PostgreSQL schema/migration alignment, environment validation, and build/lint stabilization while preserving Firebase Authentication and Cloud SQL PostgreSQL.

---

## Summary of Changes Made

### 1. Server Startup & Build Dependencies
- **[package.json](file:///c:/Users/Asus/Downloads/Slotix-A1/package.json)**
  - Added `"react-is": "^19.0.1"` to `dependencies` to resolve the missing `react-is` import in `recharts@3.11.3` during `vite build`.
  - Updated `"esbuild": "^0.28.0"` in `devDependencies` to eliminate the `ERESOLVE` peer conflict with `vite@8.4.1`, allowing clean `npm install`.
- **[vite.config.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/vite.config.ts)**
  - Replaced `__dirname` with `import.meta.dirname`, resolving Vite 8's `configLoader: 'native'` deprecation warning.
- **[src/lib/firebase-admin.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/lib/firebase-admin.ts)**
  - Replaced the static JSON import (`import firebaseConfig from '../../firebase-applet-config.json'`) with `fs.readFileSync` (with `FIREBASE_PROJECT_ID` / `GOOGLE_CLOUD_PROJECT` fallback) so `node server.ts` (`npm start`) boots cleanly on Node.js v24 without `ERR_IMPORT_ATTRIBUTE_MISSING`.
- **Node Native TypeScript `import type` Compatibility**
  - Updated type-only imports (`AuthRequest`, `Request`, `Response`, `NextFunction`, `DecodedIdToken`) across `server.ts`, `src/middleware/auth.ts`, and `src/server/routes/*.ts` to use `type` modifiers.

### 2. PostgreSQL, Drizzle ORM, & Migrations
- **[src/db/drizzle.config.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/drizzle.config.ts)**
  - Fixed credential lookup to accept `SQL_USER` / `SQL_PASSWORD` (as documented in `.env.example` and used by `src/db/index.ts`), with fallback to `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD`.
  - Added `SQL_PORT` and optional `SQL_SSL` configuration support.
- **[src/db/index.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/index.ts)**
  - Added `SQL_PORT` and optional `SQL_SSL` / `SQL_SSL_REJECT_UNAUTHORIZED` support to `pg.Pool`.
  - Added `isDatabaseConfigured()` and `verifyDatabaseConnection()` helpers.
- **[src/db/schema.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/schema.ts)**
  - Aligned Drizzle schema with `database/migrations/002_phase7_security_and_payments.sql`:
    - Added `gatewayOrderId`, `gatewayPaymentId`, `gatewayRefundId`, and `gatewayMode` columns to `payments`.
    - Added `paymentWebhookEvents` (`payment_webhook_events`) and `qrGateEvents` (`qr_gate_events`) tables.
- **[database/migrations/001_cloud_sql_core_schema.sql](file:///c:/Users/Asus/Downloads/Slotix-A1/database/migrations/001_cloud_sql_core_schema.sql)** *(New)*
  - Added an idempotent, non-destructive (`CREATE TABLE IF NOT EXISTS`) SQL DDL script matching the 15 core Drizzle tables in `src/db/schema.ts` for provisioning fresh Cloud SQL PostgreSQL instances prior to applying `002_phase7_security_and_payments.sql`.
- **[src/db/schemaVerify.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/db/schemaVerify.ts)** *(New)*
  - Added `verifyAndSyncDatabaseSchema()` to check `information_schema.tables` and `information_schema.columns` at startup and non-destructively apply missing Phase 7 additive columns/tables (`IF NOT EXISTS`) when the 15-table core schema is present.

### 3. Express Backend, Transactions, Error Handling & Security
- **[src/server/dbErrors.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/dbErrors.ts)** *(New)*
  - Added `mapDatabaseError()` and `extractPgCode()` to translate PostgreSQL/Drizzle errors (`23505` -> `409`, `23503` -> `409`, `22P02`/`23502`/`23514` -> `400`, `40P01`/`40001` -> `409`, connection failures -> `503`) into clean HTTP responses without leaking SQL or credentials.
- **[server.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/server.ts)**
  - Exported `createSlotixApp()` with direct-run guard (`isDirectRun`), allowing non-listening verification and clean startup.
  - Added startup DB/schema verification (`verifyAndSyncDatabaseSchema()`), optional `REQUIRE_DB_ON_STARTUP=true` strict guard, mounted API route group logging, `X-Frame-Options: DENY` header, and a global Express error middleware returning `400` on malformed JSON payloads.
- **[src/server/secrets.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/secrets.ts)**
  - Updated `databaseConfigured` check to verify `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, and `SQL_PASSWORD`.
  - Removed unused `PAYMENT_WEBHOOK_SECRET` from `missingRequiredForProduction` (retaining `paymentWebhookSecretConfigured` in `SecretReadinessReport` for backward compatibility) and added warning logs when `GOOGLE_MAPS_SERVER_API_KEY` is missing while `VITE_GOOGLE_MAPS_API_KEY` is set.
- **[src/middleware/auth.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/middleware/auth.ts)**
  - Required `decoded.email_verified === true` before auto-assigning admin role via `OWNER_ADMIN_EMAILS` / `ADMIN_EMAILS`, handled email conflict UID updates cleanly, and introduced `ProfileSyncError` so database outages return `503` instead of misleading `401`.
- **[src/server/routes/publicRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/publicRoutes.ts)**
  - Enhanced `GET /api/health` with non-sensitive `database: 'connected' | 'unconfigured' | 'unreachable'` status.
  - Updated `GET /api/locations` to subtract active/confirmed/pending_payment bookings overlapping the current 15-minute window from `availableSlots`.
  - Applied `mapDatabaseError()` across route catch blocks.
- **[src/server/routes/userRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/userRoutes.ts)**
  - Wrapped `POST /api/vehicles` and `PATCH /api/vehicles/:id/default` in `db.transaction()`.
  - Normalized `PATCH /api/bookings/:id` lock order (`parking_slots` before `bookings`) to avoid deadlocks with concurrent `POST /api/bookings`.
  - Added `locationId` existence check in `POST /api/support-reports`, persisted `gatewayOrderId` / `gatewayMode` on booking order creation, and applied `mapDatabaseError()`.
- **[src/server/routes/paymentRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/paymentRoutes.ts)**
  - Fixed live-mode order reuse (`razorpay_test` and `razorpay_live`), stored `gatewayOrderId`, `gatewayPaymentId`, `gatewayRefundId`, and `gatewayMode`, switched webhook deduplication to `payment_webhook_events` and replay/refund lookups to `gateway_payment_id` (with legacy fallback), and guarded `payment.captured` webhooks against cancelled bookings (`captured_after_cancel` / `refund_pending`).
- **[src/server/routes/qrRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/qrRoutes.ts)**
  - Recorded consumed QR nonces (`jti`) in `qr_gate_events` alongside `audit_logs`, checking both for replay protection, and applied `mapDatabaseError()`.
- **[src/server/routes/managerRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/managerRoutes.ts) & [src/server/routes/adminRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/adminRoutes.ts)**
  - Fixed `managerRoutes.ts` audit logs to record `req.effectiveRole || req.profile!.role` instead of hardcoding `'parking_manager'`, and applied `mapDatabaseError()`.
- **[src/server/routes/integrationRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/integrationRoutes.ts)**
  - Fixed OpenNVR HMAC verification to use exact `req.rawBody`, accept `X-OpenNVR-Signature` (`sha256=`-prefixed or raw hex) and `Authorization: Bearer` alongside existing `x-slotix-*` headers, support both snake_case and camelCase (`services/integration-api/main.py`) payloads, and handle `camera_health` heartbeats cleanly.

---

## Verification Results (After Final Edits)

- `npm install --no-package-lock`: **PASSED** (exit `0`, no `ERESOLVE` conflicts).
- `npm run lint` (`tsc --noEmit`): **PASSED** (exit `0`).
- `npm run build` (`vite build`): **PASSED** (exit `0`, produced `dist/index.html`, CSS, and JS bundle with zero Vite config warnings).
- Express Production Smoke Test (`NODE_ENV=production node ... createSlotixApp()`): **PASSED** — server booted cleanly on Node `v24.16.0`, verified security headers (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`), fail-closed `401`/`503` route responses, `400` malformed JSON handling, and `200` SPA serving at `/`.
- `drizzle.config.ts` Load Check: **PASSED** with `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`.
- Frontend Bundle Secret Check: Verified zero server secret values or `process.env` reads in `dist/assets/*.js` (only UI admin-help strings naming env var keys).
