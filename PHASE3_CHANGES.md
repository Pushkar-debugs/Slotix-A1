# Slotix AI — Phase 3: Parking Discovery & Booking Engine Changes

**Date:** 2026-12-05  
**Scope:** Real PostgreSQL parking discovery, real-time slot availability (`available`, `occupied`, `reserved`, `maintenance`), instant & advance booking, server-side pricing, transactional double-booking prevention, date/time validation, booking history/cancellation/payment resumption, and concurrent booking tests.

---

## Summary of Changes Made

### 1. Shared Booking Lifecycle & Pricing Engine
- **[src/server/bookingLifecycle.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/bookingLifecycle.ts)** *(new)*
  - Extracted authoritative `calculateDurationChargeCents()` (30-minute billable increments, minimum 30 minutes).
  - Defined `ALLOWED_BOOKING_TRANSITIONS` and `canTransitionBookingStatus()` (`pending_payment -> confirmed | cancelled`, `confirmed -> active | cancelled`, `active -> completed`).
  - Added `expireStalePendingBookings()` to automatically expire abandoned `pending_payment` holds older than `PENDING_HOLD_TTL_MINUTES` (default 30 minutes) and release any `reserved` slots.

### 2. Backend Discovery, Availability & Booking Routes
- **[src/server/routes/publicRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/publicRoutes.ts)**
  - Synchronized `GET /api/locations` and `GET /api/locations/:id` so both expire stale unpaid holds and subtract active/confirmed/pending_payment bookings overlapping the current 15-minute window from `availableSlots`.
  - Updated `GET /api/locations/:id/availability` to distinguish `'Currently reserved'` vs `'Currently occupied'` vs `'Under maintenance'` vs `'Reserved for selected time window'`.
  - Synchronized `GET /api/locations/:id/timeslots` past-slot cutoff (`nowMs - 4 min`) with `POST /api/bookings` (`nowMs - 5 min`) so every selectable `'available'` timeslot passes backend creation validation.
- **[src/server/routes/userRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/userRoutes.ts)**
  - `POST /api/bookings`: Enforced instant-mode start window (`<= 15 min` ahead), max advance horizon (`<= 90 days`), and stale unpaid-hold expiration inside the `FOR UPDATE` slot-locking transaction before overlap/price/creation.
  - `PATCH /api/bookings/:id`: Added 90-day advance limit and live `occupied`/`reserved` check when modifying into the immediate 15-minute window or switching slots.
  - `POST /api/bookings/:id/cancel`: Enforced `canTransitionBookingStatus(existing.status, 'cancelled')`.
  - `POST /api/sessions/:id/extend`: Locked parent booking row and verified `booking.status === 'active'` and max 72-hour total session cap.

### 3. Frontend Discovery, Booking & History Sync
- **[src/features/maps/ParkingDiscoveryView.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/maps/ParkingDiscoveryView.tsx)**
  - Added a live refresh trigger on the `Live Grid` header so users can pull updated PostgreSQL slot counts directly from the discovery sidebar.
- **[src/features/bookings/BookingModal.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/bookings/BookingModal.tsx)**
  - Fixed `'instant'` reservation submission to compute a fresh `new Date()` at click time, added `Cancel Hold` in checkout Step 2, and notified parent availability refresh immediately upon slot hold creation.
- **[src/features/bookings/ParkingBookingDashboard.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/bookings/ParkingBookingDashboard.tsx)**
  - Updated `todayStr` / `tomorrowStr` memoization to refresh with `refreshTrigger` across midnight rollovers.
- **[src/features/user/UserWorkspace.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/user/UserWorkspace.tsx)**
  - Added `Complete Payment` action for `pending_payment` bookings in `Bookings & History` wired to `/api/payments/razorpay/order`, `openRazorpayTestCheckout()`, and `/api/payments/razorpay/verify`.
  - Added client-side start/end time sanity validation in the Modify Booking modal.

### 4. Automated Concurrency & Lifecycle Tests
- **[tests/booking-engine.test.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/tests/booking-engine.test.ts)** *(new)*
  - Verified server-side pricing & status transitions, date/duration/instant-vs-advance validations (`400`), concurrent double-booking prevention via async `FOR UPDATE` slot mutex (`201` + `409`), real-time `available`/`occupied`/`reserved`/`maintenance` states, and cancellation state transition.

---

## Verification Results (Post-Edit)

- `node --test tests/rbac.test.ts tests/booking-engine.test.ts`: **PASSED** (`9/9` tests passed, `0` failed; uses in-process mocked DB/Firebase because live PostgreSQL is not configured locally).
- `npm run lint` (`tsc --noEmit`): **PASSED** (exit `0`).
- `npm run build` (`vite build`): **PASSED** (exit `0`).
