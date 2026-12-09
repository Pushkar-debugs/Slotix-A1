# Phase 7: OpenNVR and AI-Based Parking Monitoring — Changes & Verification

**Date:** 2026-12-05  
**Scope:** OpenNVR FastAPI adapter, Dockerfile & container packaging, real OpenNVR connectivity probing, webhook auth & audit logging, OCR confidence & plate normalization, camera-to-location mapping, event deduplication, and honest Manager CCTV connectivity & ANPR review UI.

---

## 1. Audit Summary & Key Fixes

1. **Docker Packaging & FastAPI Adapter Hardening ([Dockerfile](file:///c:/Users/Asus/Downloads/Slotix-A1/services/integration-api/Dockerfile), [main.py](file:///c:/Users/Asus/Downloads/Slotix-A1/services/integration-api/main.py)):**
   - Added missing `services/integration-api/Dockerfile` referenced by [docker-compose.yml](file:///c:/Users/Asus/Downloads/Slotix-A1/docker-compose.yml).
   - Updated `main.py` to read `OPENNVR_*` configuration cleanly per request, standardize `"not_connected"` status when `OPENNVR_BASE_URL` is unset, enforce non-empty plate + numeric OCR confidence (`0.0..1.0`) on `plate_detected` events, and safely parse upstream Express responses.

2. **Real OpenNVR Connectivity Verification & Hardened Event Receiver ([integrationRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/integrationRoutes.ts), [managerRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/managerRoutes.ts)):**
   - Added `probeOpenNvrConnectivity()` and `GET /api/integrations/opennvr/status` to actually probe `${OPENNVR_BASE_URL}/health` when configured (`connected` vs `unreachable`), returning `not_connected` when unconfigured.
   - Updated `GET /api/manager/cctv` to return live connectivity probe status plus `realEventCount` (excluding `opennvr-test-adapter` events).
   - Hardened `POST /api/integrations/opennvr/events`:
     - Logs `opennvr_auth_rejected` in `auditLogs` on failed `Bearer` token or `X-OpenNVR-Signature` (`401`).
     - Strips non-alphanumeric characters (preserving hyphens) and uppercases license plate text.
     - Removes the unsafe `1.0` default confidence fallback: rejects `plate_read`/`plate_detected` events missing plate or numeric OCR confidence (`400`), rejects non-plate events with plate text missing confidence (`400`), and defaults sensor-only triggers without plate text to `0` (`requiresHumanReview: true`).
     - Preserves camera-to-location mapping (`cameras.sourceCameraId`), updates camera `online` heartbeat & `lastSeenAt`, deduplicates idempotently by `sourceEventId`, returns `ocrValidated` and `confidenceThreshold`, and writes `opennvr_event_ingested` audit records.

3. **Honest Manager Connectivity & Event Status UI ([ManagerWorkspace.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/manager/ManagerWorkspace.tsx)):**
   - Displays explicit **`OpenNVR Not Connected (Not Configured)`** or **`OpenNVR Configured — Not Connected`** banners when OpenNVR is unset or unreachable, shows **`Awaiting Live Camera Events (ANPR Unconfirmed)`** if `realEventCount === 0` even when connected, adds a `Verify Connection` button, labels unmapped/offline cameras as `Not Connected` instead of implying live feeds, and distinguishes `[LIVE OPENNVR]` vs `[TEST ADAPTER]` events.
   - Fixed double `JSON.stringify` in `handleVerifyQrPass` inside [ManagerWorkspace.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/manager/ManagerWorkspace.tsx).

---

## 2. Modified & Added Files

- [`services/integration-api/Dockerfile`](file:///c:/Users/Asus/Downloads/Slotix-A1/services/integration-api/Dockerfile)
- [`services/integration-api/main.py`](file:///c:/Users/Asus/Downloads/Slotix-A1/services/integration-api/main.py)
- [`src/server/routes/integrationRoutes.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/integrationRoutes.ts)
- [`src/server/routes/managerRoutes.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/managerRoutes.ts)
- [`src/features/manager/ManagerWorkspace.tsx`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/manager/ManagerWorkspace.tsx)
- [`tests/opennvr-integration.test.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/tests/opennvr-integration.test.ts)
