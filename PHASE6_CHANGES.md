# Phase 6: Google Maps Integration — Changes & Verification

**Date:** 2026-12-05  
**Scope:** Google Maps JS (`@vis.gl/react-google-maps`), Places Autocomplete (New), Geocoding key separation, Browser Geolocation permission/errors, `@googlemaps/markerclusterer` batching, Routes API visualization & ETA, configurable Map ID, and runtime auth/quota handling.

---

## 1. Key Inspection Findings & Fixes

1. **Secure API Key Separation & Referrer Protection ([publicRoutes.ts](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/publicRoutes.ts), [DestinationSearchInput.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/maps/DestinationSearchInput.tsx), [.env.example](file:///c:/Users/Asus/Downloads/Slotix-A1/.env.example)):**
   - Removed the fallback from `GET /api/geocode` to `VITE_GOOGLE_MAPS_API_KEY`: server REST geocoding now strictly requires an IP-restricted `GOOGLE_MAPS_SERVER_API_KEY` (`503` when unset, `502` on `REQUEST_DENIED`, `429` on `OVER_QUERY_LIMIT`, `404` on `ZERO_RESULTS`), preventing HTTP-referrer-restricted browser keys from failing server requests.
   - Added `useMapsLibrary('geocoding')` (`Geocoder`) in `DestinationSearchInput.tsx` so manual address submissions execute in the browser using the HTTP-referrer-restricted `VITE_GOOGLE_MAPS_API_KEY`, falling back to `/api/geocode` only if client Geocoder is unavailable.

2. **Batched Marker Clustering ([ClusteredParkingMarkers.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/maps/ClusteredParkingMarkers.tsx)):**
   - Removed per-marker `syncClusterer()` calls from `setMarkerRef` so cluster updates run once per `locations` change via `useEffect`, and loaded `useMapsLibrary('marker')` so cluster `AdvancedMarkerElement` pins render reliably.

3. **Configurable Map ID, Runtime Error/Quota Handling & Viewport Fit ([ParkingDiscoveryView.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/maps/ParkingDiscoveryView.tsx), [ParkingFloorVisualPanel.tsx](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/bookings/ParkingFloorVisualPanel.tsx)):**
   - Added `VITE_GOOGLE_MAPS_MAP_ID` support (defaulting to `'DEMO_MAP_ID'`) on both `<GoogleMap>` viewports.
   - Wired `<APIProvider onError>`, `window.gm_authFailure`, and `gmp-quota-exceeded` event listeners to surface a dismissible Maps alert banner without breaking backend facility discovery.
   - Added auto-fit viewport centering on initial non-empty backend facility load (capping zoom at `15` for single-facility results) and a `Retry` button on facility fetch errors (`loadError`).

---

## 2. Modified & Added Files

- [`src/server/routes/publicRoutes.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/server/routes/publicRoutes.ts)
- [`src/features/maps/DestinationSearchInput.tsx`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/maps/DestinationSearchInput.tsx)
- [`src/features/maps/ClusteredParkingMarkers.tsx`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/maps/ClusteredParkingMarkers.tsx)
- [`src/features/maps/ParkingDiscoveryView.tsx`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/maps/ParkingDiscoveryView.tsx)
- [`src/features/bookings/ParkingFloorVisualPanel.tsx`](file:///c:/Users/Asus/Downloads/Slotix-A1/src/features/bookings/ParkingFloorVisualPanel.tsx)
- [`.env.example`](file:///c:/Users/Asus/Downloads/Slotix-A1/.env.example)
- [`tests/maps-integration.test.ts`](file:///c:/Users/Asus/Downloads/Slotix-A1/tests/maps-integration.test.ts)
