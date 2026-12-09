# Slotix AI – Phase 7 Security, QR Gate & Payment Architecture

## 1. Preserved Production Stack
Slotix AI runs on:
- **Frontend:** React + Vite SPA (`src/`)
- **Backend:** Express.js API (`server.ts`, `src/server/`)
- **Database:** Google Cloud SQL PostgreSQL + Drizzle ORM (`src/db/schema.ts`)
- **Authentication:** Firebase Authentication + `firebase-admin` server-side token verification (`src/middleware/auth.ts`)

Supabase is **not** connected to the running application.

---

## 2. Persistent Secret Management & Key Rotation (`src/server/secrets.ts`)

All ephemeral in-memory signing fallbacks have been removed. Required persistent secrets are read exclusively from server `process.env` and validated at startup (`validateStartupSecrets()`):

| Environment Variable | Required For | Minimum Length / Format | Rotation Variable |
|---|---|---|---|
| `QR_SIGNING_SECRET` | Server-signed QR entry/exit passes | ≥ 32 chars (recommend `openssl rand -hex 32`) | `QR_SIGNING_SECRET_PREVIOUS` |
| `PAYMENT_WEBHOOK_SECRET` | Internal server payload signing | ≥ 32 chars | `PAYMENT_WEBHOOK_SECRET_PREVIOUS` |
| `RAZORPAY_KEY_ID` | Razorpay Test Mode checkout & API | Must start with `rzp_test_` (live `rzp_live_*` blocked unless `ALLOW_LIVE_PAYMENTS=true`) | — |
| `RAZORPAY_KEY_SECRET` | Razorpay order creation & checkout HMAC | ≥ 12 chars (server-only) | — |
| `RAZORPAY_WEBHOOK_SECRET` | `POST /api/webhooks/razorpay` HMAC | ≥ 16 chars (server-only) | `RAZORPAY_WEBHOOK_SECRET_PREVIOUS` |
| `OPENNVR_BASE_URL` / `OPENNVR_API_TOKEN` / `OPENNVR_WEBHOOK_SECRET` | Optional OpenNVR/ANPR ingestion | Optional (fails closed `503` when unset) | — |

### Fail-Closed Behavior
- Secret values are never logged or sent to the browser.
- When any required secret is missing, affected endpoints return **HTTP 503** (`SECRET_NOT_CONFIGURED`) rather than silently running with ephemeral keys.
- Set `REQUIRE_ALL_SECRETS=true` in production environments to prevent server startup if any required persistent secret is absent.

### Zero-Downtime Key Rotation Procedure
1. Copy the current `QR_SIGNING_SECRET` into `QR_SIGNING_SECRET_PREVIOUS`.
2. Generate a new 64-character hex key (`openssl rand -hex 32`) and set it as `QR_SIGNING_SECRET`.
3. Restart the server. Newly issued passes sign with the primary key; previously issued passes remain valid until expiry via the previous key.
4. Once existing short-lived passes expire (> 15 minutes), clear `QR_SIGNING_SECRET_PREVIOUS`.

---

## 3. Secure Server-Generated QR Entry & Exit System (`src/server/qrToken.ts`, `src/server/routes/qrRoutes.ts`)

Unsigned client-generated JSON QR codes have been replaced with server-signed HMAC-SHA256 tokens:
```text
SLXQR1.<base64url(claimsJson)>.<base64url(hmacSha256)>
```

### Signed Claims
- `ver`: `1`
- `jti`: 24-hex-character unique cryptographic nonce (used for replay detection)
- `purpose`: `'entry'` or `'exit'`
- `bookingId`, `bookingRef`, `userProfileId`
- `locationId`, `locationCode`, `slotId`, `slotCode`, `plateNumber`
- `iat`: issued-at Unix timestamp (seconds)
- `exp`: short-lived expiry timestamp (default 15 minutes)

### Server Verification Rules (`POST /api/qr/verify`, `POST /api/bookings/:id/entry`, `POST /api/sessions/:id/exit`)
1. Cryptographic signature verified in constant time (`crypto.timingSafeEqual`) using server-side `QR_SIGNING_SECRET` (plus rotation key if set).
2. Expired tokens (`now > exp`) and tampered payloads are rejected with `401`.
3. Booking row is locked inside a PostgreSQL transaction (`SELECT ... FOR UPDATE`).
4. Caller authorization is verified: must be the booking owner, an assigned facility manager for `booking.locationId`, or a verified admin.
5. Facility, slot, and booking reference claims are re-verified against the live Cloud SQL booking record.
6. Replay protection checks `audit_logs` for prior consumption of `jti` and checks `parking_sessions` to prevent duplicate entry or duplicate exit (`409`).
7. Unpaid (`payment_status !== 'paid'`) and cancelled bookings are rejected (`409`).
8. Entry/exit transitions are recorded atomically across `bookings`, `parking_sessions`, `parking_slots`, and `audit_logs`.

> Note: No physical barrier or scanner hardware is connected in this environment; verification is exposed through the authenticated server API (`POST /api/qr/verify`).

---

## 4. Razorpay Test Mode Payment Integration (`src/server/razorpay.ts`, `src/server/routes/paymentRoutes.ts`)

The insecure client-returned HMAC payment workflow has been removed.

### Payment Flow
1. **Booking Creation (`POST /api/bookings`):** Locks the parking slot `FOR UPDATE`, validates vehicle/overlap constraints, calculates authoritative pricing on the server, creates a `pending_payment` booking, and creates a Razorpay Test Mode order (`POST https://api.razorpay.com/v1/orders`) if `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` are configured. Only public order details (`razorpayOrderId`, public `rzp_test_*` key ID, amount, currency) are returned to the client.
2. **Idempotent Order Retrieval (`POST /api/payments/razorpay/order`):** Creates or reuses the Razorpay order for an owned pending booking.
3. **Server Checkout Verification (`POST /api/payments/razorpay/verify` and `POST /api/payments/verify`):**
   - Verifies official Razorpay signature: `HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)`.
   - Fetches authoritative payment status directly from Razorpay (`GET /v1/payments/:id`) and confirms `order_id`, `amount`, `currency`, and `status` (`captured` or `authorized`).
   - Enforces booking ownership, prevents attaching a Razorpay payment ID to a second booking, handles duplicate calls idempotently, and records gateway IDs in `payments` and `audit_logs`.
4. **Server-to-Server Webhook (`POST /api/webhooks/razorpay`):**
   - Verifies `X-Razorpay-Signature` over the exact raw HTTP request body using `RAZORPAY_WEBHOOK_SECRET`.
   - Deduplicates retried deliveries using `x-razorpay-event-id` and row-level locking.
   - Handles `payment.captured`, `order.paid`, `payment.failed`, `refund.created`, and `refund.processed`.

---

## 5. Authentication & Role Boundaries (`src/middleware/auth.ts`)
- Every protected route verifies the Firebase ID token server-side (`adminAuth.verifyIdToken(token, true)` with revocation checking).
- Roles (`normal_user`, `parking_manager`, `admin`) come exclusively from Cloud SQL `profiles.role`; clients cannot self-elevate.
- Manager endpoints enforce `requireRole('parking_manager')` and verify `manager_location_assignments` for every facility, slot, camera, and booking mutation.
- Admin endpoints enforce `requireRole('admin')`.

---

## 6. Manual Database Upgrade Proposal
See `database/migrations/002_phase7_security_and_payments.sql` for the additive, non-destructive SQL migration adding dedicated `gateway_*` payment columns, `payment_webhook_events`, and `qr_gate_events`. Apply manually with `psql` after DBA review; no existing tables or records are dropped or modified destructively.
