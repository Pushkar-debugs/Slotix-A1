# Phase 5: Razorpay Payment Verification and Reliability — Changes & Verification

**Date:** 2026-12-05  
**Scope:** Existing Razorpay Test Mode order creation, checkout signature + gateway status verification, capture safety, webhook deduplication, failed/pending/settled payment state tracking, and balance settlement UI.

---

## 1. Audit Summary & Key Fixes

1. **Test Mode Enforcement (`src/server/secrets.ts`, `src/server/routes/paymentRoutes.ts`):**
   - Live keys (`rzp_live_*`) remain blocked (`503 SECRET_NOT_CONFIGURED`) unless `ALLOW_LIVE_PAYMENTS="true"`.
   - `GET /api/payments/config` exposes only public metadata (`publicKeyId` `rzp_test_*`, `mode`, `configured`, `webhookConfigured`), never `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET`.
   - Order creation (`POST /api/payments/razorpay/order`) now validates secrets up front, supports optional `paymentId` for pending session extension/overstay balances, reuses an existing `pending` order only in the matching gateway mode, and resets `failed` attempts cleanly to `pending` when generating a retry order.

2. **Server-Side Payment Verification & Explicit Capture (`src/server/razorpay.ts`, `src/server/routes/paymentRoutes.ts`):**
   - Added `captureRazorpayPayment()` (`POST /v1/payments/:id/capture`) in `src/server/razorpay.ts`.
   - `handleRazorpayCheckoutVerify` (`POST /api/payments/razorpay/verify` and `/api/payments/verify`) now:
     - Verifies HMAC-SHA256 signature (`order_id + "|" + payment_id`, `RAZORPAY_KEY_SECRET`), rejecting tampering with `403 INVALID_SIGNATURE`.
     - Verifies booking & payment ownership (`userProfile.id`), `gatewayPayment.order_id === razorpayOrderId` (`403 ORDER_MISMATCH`), and authoritative **amount + currency** (`409 AMOUNT_OR_CURRENCY_MISMATCH`) *before* any capture or confirmation.
     - Persists `failed` status on `payments` and `bookings.paymentStatus` (keeping `bookings.status = 'pending_payment'`) plus `razorpay_payment_failed` audit logs when Razorpay reports `'failed'`.
     - Rejects `'created'` (`409 PAYMENT_PENDING`) and `'refunded'` (`409 PAYMENT_REFUNDED`) without confirming booking.
     - Explicitly calls `captureRazorpayPayment()` if Razorpay reports `'authorized'`, failing closed (`409 PAYMENT_NOT_CAPTURED`) if capture fails, and confirms the booking (`confirmed` / `paid`) only after `'captured'` is verified inside a locked `FOR UPDATE` transaction with cross-booking `gatewayPaymentId` replay protection.

3. **Webhook Verification, Mismatch Guard & State Transitions (`POST /api/webhooks/razorpay`):**
   - Constant-time `X-Razorpay-Signature` verification over raw request bytes (`401` on invalid signature).
   - Deduplicates deliveries by `x-razorpay-event-id` via `payment_webhook_events`, prevents cross-booking `gatewayPaymentId` reuse, validates both `amount` and `currency` on `payment.captured` / `order.paid`, handles `payment.authorized` without prematurely marking paid, preserves cancelled-booking protection (`refund_pending`), updates `payment.failed` without downgrading verified payments, and processes `refund.processed` / `refund.created`.

4. **Customer Balance Settlement UI (`src/features/user/UserWorkspace.tsx`):**
   - Added `Pay Now` settlement action in the `Payments & Finance` ledger for `pending` / `failed` balances (e.g., extension or overstay dues or retries) using `/api/payments/razorpay/order` (`{ bookingId, paymentId }`) -> Razorpay Test Mode Checkout -> `/api/payments/razorpay/verify`.

---

## 2. Modified & Added Files

- [`src/server/razorpay.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/razorpay.ts)
- [`src/server/routes/paymentRoutes.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/paymentRoutes.ts)
- [`src/features/user/UserWorkspace.tsx`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/user/UserWorkspace.tsx)
- [`tests/razorpay-payments.test.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/tests/razorpay-payments.test.ts)

---

## 3. Payment States Tested (`tests/razorpay-payments.test.ts`)

Verified in-process against mocked DB, Firebase Auth, and intercepted `https://api.razorpay.com/v1/*` HTTP responses (live mode blocked; genuine HMAC signatures used):
- **Test Mode / Secret Safety:** Public config hides secrets; `rzp_live_*` key blocked with HTTP `503`.
- **Order Creation / Reuse / Retry:** Authoritative DB amount order creation (`201`), idempotent reuse (`200 reused: true`), `404` ownership check, session balance order creation, and fresh order generation after `failed`.
- **Tamper / Mismatch / Non-Captured States:** Invalid signature (`403`), amount mismatch (`409`), currency mismatch (`409`), `'created'` pending (`409 PAYMENT_PENDING`), uncaptured `'authorized'` failing capture (`409 PAYMENT_NOT_CAPTURED`), `'failed'` (`409 PAYMENT_FAILED` persisted), all keeping booking in `pending_payment`.
- **Success & Replay:** `'authorized'` -> explicit capture -> `'captured'` (`200`, booking `confirmed`, `paid`, slot `reserved`), duplicate verify (`200 idempotent: true`).
- **Webhooks:** Invalid signature (`401`), `payment.authorized` (`200 pendingCapture: true`), currency mismatch (`mismatch: true`), `payment.failed` (`200`), `payment.captured` (`200` + duplicate event idempotent), and `refund.processed` (`200 refunded`).
