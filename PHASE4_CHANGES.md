# Phase 4: QR Entry, Exit and Parking Session Management — Changes & Verification

**Date:** 2026-12-05  
**Scope:** Existing Slotix AI QR pass signing/verification, parking session lifecycle, manager gate QR console, and automated gate/session verification.

---

## 1. Key Audit Findings Addressed

1. **Strict Claims & Boundary Validation (`src/server/qrToken.ts`):**
   - `verifyQrPassToken` now enforces `claims.exp > claims.iat` alongside positive integer checks for `userProfileId`, `locationId`, and `slotId`, returning `INVALID_CLAIMS` on degenerate or malformed claims.
2. **Rejection Audit Trail, Slot Locks & Duration Tracking (`src/server/routes/qrRoutes.ts`):**
   - Added `qr_verification_rejected` entries in `auditLogs` for invalid/expired tokens, purpose/booking/location/slot mismatches, and in-transaction gate denials (`TOKEN_REPLAYED`, `UNAUTHORIZED_GATE_ACTOR`, `PAYMENT_REQUIRED`, `BOOKING_CANCELLED`, `SLOT_IN_MAINTENANCE`, etc.).
   - Acquired `FOR UPDATE` row locks on `parking_slots` during QR entry (rejecting maintenance slots with `409 SLOT_IN_MAINTENANCE`) and QR exit.
   - Computed server-side `actualDurationMinutes` (`Math.max(1, Math.ceil((exitTime - entryTime) / 60000))`) on exit, logged it in `auditLogs`, and returned it in `POST /api/qr/verify` and `POST /api/sessions/:id/exit` (`src/server/routes/userRoutes.ts`).
3. **Manager Direct Gate Parity (`src/server/routes/managerRoutes.ts`) & Gate QR UI (`src/features/manager/ManagerWorkspace.tsx`):**
   - Added `FOR UPDATE` slot locks and maintenance-status guards to `POST /api/manager/bookings/:id/verify-entry` and `POST /api/manager/sessions/:id/verify-exit`, returning `actualDurationMinutes` on exit and recording it in `auditLogs`.
   - Added a **Gate QR Pass Verification** bar (`handleVerifyQrPass` -> `POST /api/qr/verify`) in `ManagerWorkspace.tsx` (Bookings & Vehicles tab) supporting automatic, entry-only, and exit-only gate verification for assigned facilities.

---

## 2. Modified & Added Files

- [`src/server/qrToken.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/qrToken.ts)
- [`src/server/routes/qrRoutes.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/qrRoutes.ts)
- [`src/server/routes/managerRoutes.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/managerRoutes.ts)
- [`src/server/routes/userRoutes.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/userRoutes.ts)
- [`src/features/manager/ManagerWorkspace.tsx`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/manager/ManagerWorkspace.tsx)
- [`tests/qr-session.test.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/tests/qr-session.test.ts)

---

## 3. Automated Test Coverage (`tests/qr-session.test.ts`)

Tests run against Express via `createSlotixApp()` with mocked Firebase Auth (`adminAuth.verifyIdToken`) and mocked Drizzle/PostgreSQL executor:
- Signed `SLXQR1` issuance (`GET /api/bookings/:id/qr-pass`) and rejection of client-crafted JSON (`401 MALFORMED_TOKEN`), tampered signatures (`401 INVALID_SIGNATURE`), and expired passes (`401 EXPIRED_TOKEN`).
- Anti-IDOR & facility scoping (`404` on other driver's QR pass, `403 UNAUTHORIZED_GATE_ACTOR` on another driver or unassigned manager, `403 LOCATION_MISMATCH`).
- Pre-entry gating (`409 PAYMENT_REQUIRED`, `409 BOOKING_CANCELLED`, `409 SLOT_IN_MAINTENANCE`).
- Full lifecycle: QR entry (`201`, slot -> `occupied`, `qrGateEvents` + `auditLogs`) -> QR replay block (`409 TOKEN_REPLAYED`) -> duplicate entry pass guard (`409`) -> extension overlap rejection (`409`) -> valid extension (`200`) -> QR exit (`200`, `actualDurationMinutes`, `overstayChargeCents`, slot -> `available`, booking -> `completed`) -> exit replay block (`409 TOKEN_REPLAYED`).
