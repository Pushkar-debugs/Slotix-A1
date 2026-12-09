# Slotix AI — Phase 2: Authentication & Role-Based Access Control Changes

**Date:** 2026-12-05  
**Scope:** Firebase Authentication verification, backend RBAC & IDOR enforcement, frontend session expiration/logout/role-routing hardening, and independent verification across all three roles (`normal_user`, `parking_manager`, `admin`).

---

## Summary of Changes Made

### 1. Backend Authentication & RBAC Enforcement
- **[src/middleware/auth.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/middleware/auth.ts)**
  - Extracted and exported `resolveEffectiveRole(dbRole, requestedPreviewHeader)` so only verified database `'admin'` accounts can use `x-slotix-role-view` preview headers (`'normal_user' | 'parking_manager' | 'admin'`); all other roles remain strictly locked to their database role.
  - Scoped `req.assignedLocationIds` strictly to `'parking_manager'` accounts or `'admin'` accounts actively previewing `'parking_manager'`.
  - Added optional `FIREBASE_CHECK_REVOKED === 'true'` support on `adminAuth.verifyIdToken(token, checkRevoked)` while preserving standard signature/issuer/audience/expiration checks.
  - Enforced `decoded.email_verified === true` on `OWNER_ADMIN_EMAILS` / `ADMIN_EMAILS` elevation and mapped DB sync failures to `ProfileSyncError` (`503`).
- **[src/server/routes/adminRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/adminRoutes.ts)**
  - Updated `PATCH /api/admin/users/:id` inside a transaction to deactivate `manager_location_assignments` (`active = false`) whenever a user is demoted to `'normal_user'`.
  - Updated `POST /api/admin/managers/assignments` to validate that the target user exists and holds `'parking_manager'` or `'admin'` role (`409` if `'normal_user'`) and that the target facility exists (`404`).
- **[src/server/routes/managerRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/managerRoutes.ts)**
  - Added explicit `400` validation for invalid `locationId` query filters on `GET /api/manager/bookings` alongside `assertAssigned()` (`403`).
- **[src/server/routes/userRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/userRoutes.ts)**
  - Scoped `GET /api/me` location assignment queries to `'admin'` and `'parking_manager'` roles.

### 2. Frontend Session Expiration, Logout, & Route Protection
- **[src/services/api.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/services/api.ts)**
  - Added `setAuthSessionHandlers({ forceRefreshToken, onSessionExpired })` and `getRolePreviewHeader()`.
  - On `401` for authenticated requests, `apiRequest()` force-refreshes the Firebase ID token once and retries; if still `401`, invokes `onSessionExpired()` so stale/revoked sessions are signed out cleanly.
- **[src/context/AuthContext.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/context/AuthContext.tsx)**
  - Added `registeringRef` to prevent `onIdTokenChanged` from racing with `updateProfile()` + `PATCH /api/me` during email/password registration.
  - Updated `fetchServerProfile()` to clear `profile`, `effectiveRole`, `assignedLocations`, and `rolePreviewHeader` and sign out Firebase on `401`/`403` responses (e.g., suspended or revoked accounts).
  - Updated `switchAdminRolePreview()` to roll back `rolePreviewHeader` if `/api/me` sync fails and return `Promise<boolean>`.
  - Updated `logout()` to clear `authError` alongside all cached auth/role state.
- **[src/App.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/App.tsx)**
  - Fixed hash-route protection (`useEffect`) to wait until `!loading` before redirecting protected `#admin*`, `#manager*`, or user workspace routes, preventing premature redirects during session restoration.
  - Added a `"Verifying Session"` state while `loading` is true on protected routes and checked `switchAdminRolePreview()` return value before navigating/notifying.
  - Reset `bookingLocationId` and incremented `refreshTrigger` on logout.

### 3. Automated Multi-Role Verification Suite
- **[tests/rbac.test.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/tests/rbac.test.ts)** *(new)*
  - Independently tests `resolveEffectiveRole`, missing/expired/revoked/invalid tokens (`401`), suspended accounts (`403`), **Normal User** ownership/IDOR protection (`404` on unowned bookings/QR/gate history, `403` on manager/admin & header spoofing), **Parking Manager** assigned-location scoping (`200` on assigned location `1`, `403` on unassigned location `2` slots/bookings/reports and admin routes), and **Admin** native access + `parking_manager` / `normal_user` role-preview boundary enforcement (`403` on self-inaccessible routes during preview, `400` on self-demotion).

---

## Verification Results (Post-Edit)

- `node --test tests/rbac.test.ts`: **PASSED** (`5/5` tests passed, `0` failed; uses mocked `adminAuth.verifyIdToken` and `db.select` in-process because live Firebase/PostgreSQL are not configured locally).
- `npm run lint` (`tsc --noEmit`): **PASSED** (exit `0`).
- `npm run build` (`vite build`): **PASSED** (exit `0`).
