import { useEffect, useRef } from 'react';
import { useMap, useMapsLibrary } from '@vis.gl/react-google-maps';
import { RouteAlternativeSummary, RouteTravelMode } from '../../types/slotix';

interface RouteLayerProps {
  origin: google.maps.LatLngLiteral | null;
  destination: google.maps.LatLngLiteral | null;
  travelMode: RouteTravelMode;
  selectedRouteIndex: number;
  onRoutesComputed: (routes: RouteAlternativeSummary[], error: string | null) => void;
  onRouteLoadingChange: (loading: boolean) => void;
  onSelectRouteIndex: (index: number) => void;
}

function checkRouteQuotaError(err: unknown) {
  const msg = String(err instanceof Error ? err.message : err);
  if (
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('QuotaExceededError') ||
    msg.includes('429')
  ) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
}

/**
 * Modern Google Maps Routes API layer using useMapsLibrary('routes') and Route.computeRoutes().
 * Never uses deprecated DirectionsService / DirectionsRenderer.
 */
export function RouteLayer({
  origin,
  destination,
  travelMode,
  selectedRouteIndex,
  onRoutesComputed,
  onRouteLoadingChange,
  onSelectRouteIndex,
}: RouteLayerProps) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');

  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const routesDataRef = useRef<google.maps.routes.Route[]>([]);
  const lastKeyRef = useRef<string | null>(null);

  const onRoutesComputedRef = useRef(onRoutesComputed);
  const onRouteLoadingChangeRef = useRef(onRouteLoadingChange);
  const onSelectRouteIndexRef = useRef(onSelectRouteIndex);

  useEffect(() => {
    onRoutesComputedRef.current = onRoutesComputed;
    onRouteLoadingChangeRef.current = onRouteLoadingChange;
    onSelectRouteIndexRef.current = onSelectRouteIndex;
  });

  const clearPolylines = () => {
    polylinesRef.current.forEach((p) => {
      google.maps.event.clearInstanceListeners(p);
      p.setMap(null);
    });
    polylinesRef.current = [];
  };

  const renderRoutesOnMap = (
    routes: google.maps.routes.Route[],
    activeIndex: number,
    fitToViewport: boolean
  ) => {
    if (!map) return;
    clearPolylines();

    const safeIndex = activeIndex >= 0 && activeIndex < routes.length ? activeIndex : 0;

    // Render non-active alternatives first so the selected route sits cleanly on top
    routes.forEach((route, idx) => {
      if (idx === safeIndex) return;
      const lines = route.createPolylines();
      lines.forEach((line: google.maps.Polyline) => {
        line.setOptions({
          strokeColor: '#64748b',
          strokeOpacity: 0.55,
          strokeWeight: 5,
          zIndex: 10,
          clickable: true,
        });
        line.addListener('click', () => {
          onSelectRouteIndexRef.current(idx);
        });
        line.setMap(map);
      });
      polylinesRef.current.push(...lines);
    });

    const activeRoute = routes[safeIndex];
    if (activeRoute) {
      const primaryLines = activeRoute.createPolylines();
      primaryLines.forEach((line: google.maps.Polyline) => {
        line.setOptions({
          strokeColor: '#1CD4C6',
          strokeOpacity: 0.95,
          strokeWeight: 6,
          zIndex: 30,
        });
        line.setMap(map);
      });
      polylinesRef.current.push(...primaryLines);

      if (fitToViewport && activeRoute.viewport) {
        map.fitBounds(activeRoute.viewport, 72);
      }
    }
  };

  const originKey = origin ? `${origin.lat.toFixed(6)},${origin.lng.toFixed(6)}` : '';
  const destKey = destination ? `${destination.lat.toFixed(6)},${destination.lng.toFixed(6)}` : '';

  // Compute routes whenever origin, destination, or travelMode changes
  useEffect(() => {
    if (!originKey || !destKey) {
      clearPolylines();
      routesDataRef.current = [];
      lastKeyRef.current = null;
      onRouteLoadingChangeRef.current(false);
      onRoutesComputedRef.current([], null);
      return;
    }

    if (!map || !routesLib || !origin || !destination) return;

    const requestKey = `${originKey}->${destKey}:${travelMode}`;
    if (lastKeyRef.current === requestKey && routesDataRef.current.length > 0) {
      return;
    }

    let cancelled = false;
    onRouteLoadingChangeRef.current(true);
    clearPolylines();

    const request: google.maps.routes.ComputeRoutesRequest = {
      origin,
      destination,
      travelMode: travelMode as unknown as google.maps.TravelMode,
      computeAlternativeRoutes: true,
      fields: ['path', 'distanceMeters', 'durationMillis', 'viewport', 'routeLabels'],
    };

    routesLib.Route.computeRoutes(request)
      .then(({ routes }) => {
        if (cancelled) return;
        lastKeyRef.current = requestKey;
        onRouteLoadingChangeRef.current(false);

        if (!routes || routes.length === 0) {
          routesDataRef.current = [];
          onRoutesComputedRef.current([], 'No drivable route found between these coordinates.');
          return;
        }

        routesDataRef.current = routes;
        const summaries: RouteAlternativeSummary[] = routes.map((r, idx) => {
          const isDefault =
            idx === 0 ||
            Boolean(r.routeLabels?.some((lbl) => String(lbl).includes('DEFAULT_ROUTE')));
          return {
            index: idx,
            distanceMeters: r.distanceMeters ?? 0,
            durationMillis: r.durationMillis ?? 0,
            isDefault,
            label: isDefault ? 'Fastest route' : `Alternative ${idx}`,
          };
        });

        renderRoutesOnMap(routes, 0, true);
        onSelectRouteIndexRef.current(0);
        onRoutesComputedRef.current(summaries, null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        lastKeyRef.current = requestKey;
        onRouteLoadingChangeRef.current(false);
        routesDataRef.current = [];
        checkRouteQuotaError(err);
        console.error('Routes API computeRoutes error:', err);

        const friendlyMsg =
          travelMode === 'TWO_WHEELER' || travelMode === 'BICYCLING'
            ? `${travelMode.replace('_', ' ')} routing is not supported in this region. Switch to Driving or Walking.`
            : 'Unable to calculate route for this destination. Verify coordinates or try another travel mode.';
        onRoutesComputedRef.current([], friendlyMsg);
      });

    return () => {
      cancelled = true;
    };
  }, [map, routesLib, originKey, destKey, travelMode]);

  // Re-style polylines when the user switches between alternative routes
  useEffect(() => {
    if (routesDataRef.current.length > 0) {
      renderRoutesOnMap(routesDataRef.current, selectedRouteIndex, false);
    }
  }, [selectedRouteIndex]);

  useEffect(() => {
    return () => {
      clearPolylines();
    };
  }, []);

  return null;
}
