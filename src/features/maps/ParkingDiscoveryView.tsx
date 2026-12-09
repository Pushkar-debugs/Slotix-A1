import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  APIProvider,
  Map as GoogleMap,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  Bike,
  Car,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  Crosshair,
  ExternalLink,
  Footprints,
  LocateFixed,
  MapPin,
  Minus,
  Navigation,
  Plus,
  RefreshCw,
  Route as RouteIcon,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import {
  ParkingLocation,
  RouteAlternativeSummary,
  RouteTravelMode,
} from '../../types/slotix';
import {
  buildGoogleMapsNavigationUrl,
  formatCurrency,
  formatDistance,
  formatDurationMillis,
} from '../../utils/format';
import { ClusteredParkingMarkers } from './ClusteredParkingMarkers';
import { DestinationSearchInput } from './DestinationSearchInput';
import { RouteLayer } from './RouteLayer';

interface ParkingDiscoveryViewProps {
  onBookLocation: (location: ParkingLocation) => void;
  refreshTrigger: number;
}

const DEFAULT_SF_CENTER = { lat: 37.7885, lng: -122.4045 };

function MapViewportController({
  targetCenter,
  targetZoom,
  fitLocations,
}: {
  targetCenter: { lat: number; lng: number } | null;
  targetZoom?: number;
  fitLocations: ParkingLocation[] | null;
}) {
  const map = useMap();

  useEffect(() => {
    if (!map || !targetCenter) return;
    map.panTo(targetCenter);
    if (targetZoom) {
      map.setZoom(targetZoom);
    }
  }, [map, targetCenter, targetZoom]);

  useEffect(() => {
    if (!map || !fitLocations || fitLocations.length === 0) return;
    if (fitLocations.length === 1) {
      map.panTo({ lat: fitLocations[0].latitude, lng: fitLocations[0].longitude });
      map.setZoom(15);
      return;
    }
    const bounds = new google.maps.LatLngBounds();
    fitLocations.forEach((loc) => bounds.extend({ lat: loc.latitude, lng: loc.longitude }));
    map.fitBounds(bounds, 64);
  }, [map, fitLocations]);

  return null;
}

function CustomMapControls({
  onLocateUser,
  locating,
  onResetBounds,
}: {
  onLocateUser: () => void;
  locating: boolean;
  onResetBounds: () => void;
}) {
  const map = useMap();

  const zoomBy = (delta: number) => {
    if (!map) return;
    const current = map.getZoom() ?? 14;
    map.setZoom(Math.min(20, Math.max(4, current + delta)));
  };

  return (
    <div className="absolute right-3 sm:right-4 top-20 lg:top-4 z-20 flex flex-col gap-2">
      <button
        type="button"
        onClick={onLocateUser}
        disabled={locating}
        title="Use my current location"
        aria-label="Use my current location"
        className="w-10 h-10 rounded-xl bg-[#111A1E]/95 border border-[#222A2E] text-[#F2F6F8] hover:border-[#1CD4C6] hover:text-[#1CD4C6] flex items-center justify-center shadow-lg slotix-transition slotix-press cursor-pointer disabled:opacity-50"
      >
        {locating ? (
          <RefreshCw className="w-4 h-4 animate-spin text-[#1CD4C6]" />
        ) : (
          <LocateFixed className="w-4 h-4" />
        )}
      </button>
      <button
        type="button"
        onClick={onResetBounds}
        title="Show all parking facilities"
        aria-label="Show all parking facilities"
        className="w-10 h-10 rounded-xl bg-[#111A1E]/95 border border-[#222A2E] text-[#F2F6F8] hover:border-[#1CD4C6] hover:text-[#1CD4C6] flex items-center justify-center shadow-lg slotix-transition slotix-press cursor-pointer"
      >
        <Compass className="w-4 h-4" />
      </button>
      <div className="flex flex-col rounded-xl bg-[#111A1E]/95 border border-[#222A2E] overflow-hidden shadow-lg">
        <button
          type="button"
          onClick={() => zoomBy(1)}
          title="Zoom in"
          aria-label="Zoom in"
          className="w-10 h-10 flex items-center justify-center text-[#F2F6F8] hover:bg-[#162228] hover:text-[#1CD4C6] border-b border-[#222A2E] slotix-transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => zoomBy(-1)}
          title="Zoom out"
          aria-label="Zoom out"
          className="w-10 h-10 flex items-center justify-center text-[#F2F6F8] hover:bg-[#162228] hover:text-[#1CD4C6] slotix-transition cursor-pointer"
        >
          <Minus className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

function getCapacityBarColor(loc: ParkingLocation) {
  if (loc.availabilityState === 'available') return 'bg-emerald-400';
  if (loc.availabilityState === 'limited') return 'bg-amber-400';
  if (loc.availabilityState === 'full') return 'bg-rose-500';
  return 'bg-[#5C6D75]';
}

export function ParkingDiscoveryView({
  onBookLocation,
  refreshTrigger,
}: ParkingDiscoveryViewProps) {
  const apiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';
  const mapId =
    (import.meta.env.VITE_GOOGLE_MAPS_MAP_ID as string | undefined)?.trim() || 'DEMO_MAP_ID';

  const [locations, setLocations] = useState<ParkingLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mapsRuntimeError, setMapsRuntimeError] = useState<string | null>(null);
  const initialFitDoneRef = useRef(false);

  // Filters
  const [searchText, setSearchText] = useState('');
  const [availabilityFilter, setAvailabilityFilter] = useState<string>('all');
  const [vehicleFilter, setVehicleFilter] = useState<string>('all');
  const [maxRateDollars, setMaxRateDollars] = useState<string>('');
  const [radiusKm, setRadiusKm] = useState<string>('');
  const [open247Only, setOpen247Only] = useState(false);
  const [showFilters, setShowFilters] = useState(false);

  // Geospatial & selection state
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoNotice, setGeoNotice] = useState<string | null>(null);
  const [destinationPin, setDestinationPin] = useState<{
    label: string;
    lat: number;
    lng: number;
  } | null>(null);
  const [selectedLocation, setSelectedLocation] = useState<ParkingLocation | null>(null);
  const [panTarget, setPanTarget] = useState<{
    center: { lat: number; lng: number };
    zoom?: number;
  } | null>(null);
  const [fitTrigger, setFitTrigger] = useState<ParkingLocation[] | null>(null);

  // Routing state (Routes API)
  const [directionsActive, setDirectionsActive] = useState(false);
  const [travelMode, setTravelMode] = useState<RouteTravelMode>('DRIVING');
  const [routeAlternatives, setRouteAlternatives] = useState<RouteAlternativeSummary[]>([]);
  const [selectedRouteIndex, setSelectedRouteIndex] = useState(0);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Mobile bottom sheet state
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);

  const referenceCoords = destinationPin
    ? { lat: destinationPin.lat, lng: destinationPin.lng }
    : userLocation;

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (availabilityFilter !== 'all') count += 1;
    if (vehicleFilter !== 'all') count += 1;
    if (maxRateDollars) count += 1;
    if (radiusKm) count += 1;
    if (open247Only) count += 1;
    return count;
  }, [availabilityFilter, vehicleFilter, maxRateDollars, radiusKm, open247Only]);

  const fetchLocations = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams();
      if (searchText.trim() && !destinationPin) params.set('q', searchText.trim());
      if (availabilityFilter !== 'all') params.set('availability', availabilityFilter);
      if (vehicleFilter !== 'all') params.set('vehicleType', vehicleFilter);
      if (maxRateDollars && Number(maxRateDollars) > 0) {
        params.set('maxHourlyCents', String(Math.round(Number(maxRateDollars) * 100)));
      }
      if (open247Only) params.set('open247', 'true');
      if (referenceCoords) {
        params.set('lat', String(referenceCoords.lat));
        params.set('lng', String(referenceCoords.lng));
        if (radiusKm && Number(radiusKm) > 0) {
          params.set('radiusKm', radiusKm);
        }
      }

      const data = await apiRequest<{ locations: ParkingLocation[] }>(
        `/api/locations?${params.toString()}`,
        { auth: false }
      );
      setLocations(data.locations);
      if (!initialFitDoneRef.current && data.locations.length > 0 && !referenceCoords) {
        initialFitDoneRef.current = true;
        setFitTrigger(data.locations);
      }
      setSelectedLocation((prev) => {
        if (!prev) return data.locations[0] || null;
        return data.locations.find((l) => l.id === prev.id) || data.locations[0] || null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load parking locations.');
    } finally {
      setLoading(false);
    }
  }, [
    searchText,
    destinationPin,
    availabilityFilter,
    vehicleFilter,
    maxRateDollars,
    open247Only,
    referenceCoords?.lat,
    referenceCoords?.lng,
    radiusKm,
  ]);

  useEffect(() => {
    void fetchLocations();
  }, [fetchLocations, refreshTrigger]);

  // Listen for Google Maps runtime quota or auth-restriction failures cleanly
  useEffect(() => {
    const win = window as Window & { gm_authFailure?: () => void };
    const previousAuthFailure = win.gm_authFailure;

    win.gm_authFailure = () => {
      setMapsRuntimeError(
        'Google Maps authentication failed. Verify VITE_GOOGLE_MAPS_API_KEY HTTP referrer restrictions and enabled APIs (Maps JS, Places New, Routes, Geocoding).'
      );
      if (typeof previousAuthFailure === 'function') {
        previousAuthFailure();
      }
    };

    const handleQuotaExceeded = () => {
      setMapsRuntimeError(
        'Google Maps API quota exceeded. Facility listings remain live from the backend while routing/autocomplete recover.'
      );
    };
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);

    return () => {
      window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
      win.gm_authFailure = previousAuthFailure;
    };
  }, []);

  const handleRequestGeolocation = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setGeoNotice(
        'Browser geolocation is unavailable on this device. Search an address or destination above instead.'
      );
      return;
    }

    setLocating(true);
    setGeoNotice(null);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setUserLocation(coords);
        setDestinationPin(null);
        setPanTarget({ center: coords, zoom: 14 });
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoNotice(
            'Location access was denied. Use the destination search bar above to discover parking around any address.'
          );
        } else if (err.code === err.TIMEOUT) {
          setGeoNotice(
            'Location request timed out. Try again or enter an address manually in the search bar.'
          );
        } else {
          setGeoNotice(
            'Current location is currently unavailable. Enter an address manually to search nearby parking.'
          );
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  }, []);

  const handleSelectFacility = useCallback((loc: ParkingLocation, openRoutes = false) => {
    setSelectedLocation(loc);
    setPanTarget({ center: { lat: loc.latitude, lng: loc.longitude }, zoom: 15 });
    setDirectionsActive(openRoutes);
    if (!openRoutes) {
      setRouteAlternatives([]);
      setRouteError(null);
    }
    setMobileSheetOpen(false);
  }, []);

  const handleStartDirections = useCallback(() => {
    if (!selectedLocation) return;
    setDirectionsActive((v) => !v);
    setRouteError(null);
  }, [selectedLocation]);

  // Genuine routing origin: granted geolocation OR destination search pin
  const routeOrigin = useMemo(() => {
    if (!directionsActive) return null;
    if (userLocation) return userLocation;
    if (destinationPin) return { lat: destinationPin.lat, lng: destinationPin.lng };
    return null;
  }, [directionsActive, userLocation, destinationPin]);

  const routeDestination = useMemo(() => {
    if (!directionsActive || !selectedLocation) return null;
    return { lat: selectedLocation.latitude, lng: selectedLocation.longitude };
  }, [directionsActive, selectedLocation]);

  const activeRouteSummary = routeAlternatives[selectedRouteIndex] || null;

  const availabilityText = (loc: ParkingLocation) => {
    if (loc.availabilityState === 'unavailable') return 'Maintenance';
    if (loc.availabilityState === 'full') return 'Full';
    if (loc.availabilityState === 'limited') return `${loc.availableSlots}/${loc.totalSlots} limited`;
    return `${loc.availableSlots}/${loc.totalSlots} free`;
  };

  const availabilityColorClass = (loc: ParkingLocation) => {
    if (loc.availabilityState === 'available') return 'text-emerald-400';
    if (loc.availabilityState === 'limited') return 'text-amber-400';
    if (loc.availabilityState === 'full') return 'text-rose-400';
    return 'text-[#8B9BA3]';
  };

  const totalOpenSlots = useMemo(
    () => locations.reduce((sum, l) => sum + l.availableSlots, 0),
    [locations]
  );

  if (!apiKey) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-[#111A1E]">
        <div className="max-w-lg rounded-xl border border-rose-500/40 bg-[#111A1E] p-6 space-y-3">
          <div className="flex items-center gap-2.5 text-rose-400">
            <AlertTriangle className="w-5 h-5" />
            <h2 className="text-lg font-semibold text-white">Google Maps API Key Not Configured</h2>
          </div>
          <p className="text-sm text-[#B7C4C9] leading-relaxed">
            Slotix AI requires a configured{' '}
            <code className="font-mono text-[#1CD4C6]">VITE_GOOGLE_MAPS_API_KEY</code> environment
            variable with Maps JavaScript API, Places API (New), and Routes API enabled. Static map
            fallbacks are intentionally disabled to preserve coordinate and routing accuracy.
          </p>
        </div>
      </div>
    );
  }

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#111A1E]">
      {/* Search & Quick Actions Header */}
      <div className="p-4 border-b border-[#222A2E] space-y-3">
        <DestinationSearchInput
          origin={userLocation}
          value={searchText}
          onChange={(val) => {
            setSearchText(val);
            if (!val) setDestinationPin(null);
          }}
          onDestinationResolved={(dest) => {
            setDestinationPin(dest);
            setPanTarget({ center: { lat: dest.lat, lng: dest.lng }, zoom: 14 });
          }}
          onClearDestination={() => setDestinationPin(null)}
        />

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleRequestGeolocation}
            disabled={locating}
            className="min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl bg-[#111A1E] hover:border-[#1CD4C6]/70 border border-[#222A2E] px-3 py-2 text-xs font-medium text-[#1CD4C6] slotix-transition slotix-press cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            {locating ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Crosshair className="w-3.5 h-3.5" />
            )}
            <span>{locating ? 'Locating...' : 'Near Me'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium border slotix-transition slotix-press cursor-pointer whitespace-nowrap ${
              showFilters || activeFilterCount > 0
                ? 'bg-[#1CD4C6]/14 border-[#1CD4C6]/60 text-[#1CD4C6]'
                : 'bg-[#111A1E] border-[#222A2E] text-[#F2F6F8] hover:border-[#3A3F44]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{activeFilterCount > 0 ? `Filters (${activeFilterCount})` : 'Filters'}</span>
          </button>
        </div>

        {geoNotice && (
          <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            <span>{geoNotice}</span>
          </div>
        )}

        {destinationPin && (
          <div className="flex items-center justify-between rounded-lg bg-[#15B8AB]/10 border border-[#15B8AB]/30 px-3 py-2 text-xs text-[#1CD4C6]">
            <span className="truncate">Near: {destinationPin.label}</span>
            <button
              type="button"
              onClick={() => {
                setDestinationPin(null);
                setSearchText('');
              }}
              className="text-[#1CD4C6] hover:text-white ml-2 shrink-0 cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}

        {showFilters && (
          <div className="pt-3 border-t border-[#222A2E]/80 grid grid-cols-2 gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="text-[#8B9BA3]">Availability</span>
              <select
                value={availabilityFilter}
                onChange={(e) => setAvailabilityFilter(e.target.value)}
                className="w-full rounded-md bg-[#111A1E] border border-[#32383B] px-2.5 py-1.5 text-[#F2F6F8]"
              >
                <option value="all">All statuses</option>
                <option value="available_only">Available now</option>
                <option value="limited">Limited</option>
                <option value="full">Full</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[#8B9BA3]">Vehicle type</span>
              <select
                value={vehicleFilter}
                onChange={(e) => setVehicleFilter(e.target.value)}
                className="w-full rounded-md bg-[#111A1E] border border-[#32383B] px-2.5 py-1.5 text-[#F2F6F8]"
              >
                <option value="all">All vehicles</option>
                <option value="car">Car / Sedan</option>
                <option value="suv">SUV / Crossover</option>
                <option value="motorcycle">Motorcycle</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[#8B9BA3]">Max ₹/hr</span>
              <input
                type="number"
                min="1"
                step="0.5"
                value={maxRateDollars}
                onChange={(e) => setMaxRateDollars(e.target.value)}
                placeholder="Any"
                className="w-full rounded-md bg-[#111A1E] border border-[#32383B] px-2.5 py-1.5 text-[#F2F6F8]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[#8B9BA3]">Radius (km)</span>
              <select
                value={radiusKm}
                onChange={(e) => setRadiusKm(e.target.value)}
                disabled={!referenceCoords}
                className="w-full rounded-md bg-[#111A1E] border border-[#32383B] px-2.5 py-1.5 text-[#F2F6F8] disabled:opacity-45"
              >
                <option value="">Any distance</option>
                <option value="1">Within 1 km</option>
                <option value="3">Within 3 km</option>
                <option value="10">Within 10 km</option>
                <option value="25">Within 25 km</option>
              </select>
            </label>

            <div className="col-span-2 flex items-center justify-between pt-1">
              <label className="flex items-center gap-2 text-[#B7C4C9] cursor-pointer">
                <input
                  type="checkbox"
                  checked={open247Only}
                  onChange={(e) => setOpen247Only(e.target.checked)}
                  className="rounded border-[#3C4A50] bg-[#222A2E] text-[#15B8AB]"
                />
                <span>Open 24/7 only</span>
              </label>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setAvailabilityFilter('all');
                    setVehicleFilter('all');
                    setMaxRateDollars('');
                    setRadiusKm('');
                    setOpen247Only(false);
                  }}
                  className="text-[#1CD4C6] hover:text-[#1CD4C6] cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Results Summary Strip */}
      <div className="px-4 py-2.5 border-b border-[#222A2E] flex items-center justify-between text-xs text-[#8B9BA3]">
        <span className="tabular-nums font-medium text-[#F2F6F8]">
          {loading
            ? 'Loading facilities...'
            : `${locations.length} facilities · ${totalOpenSlots} open slots`}
        </span>
        <button
          type="button"
          onClick={() => void fetchLocations()}
          disabled={loading}
          title="Refresh live slot availability"
          className="inline-flex items-center gap-1.5 text-[#8B9BA3] hover:text-[#1CD4C6] transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin text-[#1CD4C6]' : ''}`} />
          <span>Live Grid</span>
        </button>
      </div>

      {/* Results List */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#222A2E]/75">
        {loadError && (
          <div className="p-4 text-xs text-rose-300 bg-rose-500/10 m-3 rounded-xl border border-rose-500/30 flex items-center justify-between gap-3">
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void fetchLocations()}
              className="shrink-0 rounded-md border border-rose-400/40 bg-rose-500/15 px-2.5 py-1 font-medium text-rose-200 hover:bg-rose-500/25 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {loading && locations.length === 0 && (
          <div className="p-4 space-y-3" aria-label="Loading parking facilities">
            {[1, 2, 3, 4].map((idx) => (
              <div key={idx} className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="h-3.5 w-36 rounded slotix-skeleton" />
                  <div className="h-3.5 w-14 rounded slotix-skeleton" />
                </div>
                <div className="h-2.5 w-48 rounded slotix-skeleton" />
                <div className="h-1.5 w-full rounded-full slotix-skeleton" />
              </div>
            ))}
          </div>
        )}

        {!loading && locations.length === 0 && !loadError && (
          <div className="p-8 text-center space-y-2">
            <MapPin className="w-6 h-6 text-[#8B9BA3] mx-auto" />
            <p className="text-sm text-[#F2F6F8] font-medium">No matching facilities found</p>
            <p className="text-xs text-[#8B9BA3]">
              Adjust your search radius, vehicle type, or availability filters.
            </p>
          </div>
        )}

        {locations.map((loc) => {
          const isSelected = selectedLocation?.id === loc.id;
          const freeRatio = loc.totalSlots > 0 ? Math.round((loc.availableSlots / loc.totalSlots) * 100) : 0;

          return (
            <div
              key={loc.id}
              onClick={() => handleSelectFacility(loc)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleSelectFacility(loc);
                }
              }}
              className={`p-4 transition-colors cursor-pointer ${
                isSelected
                  ? 'bg-[#111A1E] ring-1 ring-inset ring-[#15B8AB]/40'
                  : 'hover:bg-[#111A1E]'
              }`}
            >
              <div className="flex items-start justify-between gap-2.5">
                <div className="min-w-0">
                  <h3
                    className={`text-sm font-semibold truncate ${
                      isSelected ? 'text-[#1CD4C6]' : 'text-[#F2F6F8]'
                    }`}
                  >
                    {loc.name}
                  </h3>
                  <p className="text-xs text-[#8B9BA3] truncate mt-0.5">{loc.address}</p>
                </div>
                <span className="font-mono text-sm font-bold text-white tabular-nums shrink-0">
                  {formatCurrency(loc.hourlyRateCents, loc.currency)}
                  <span className="text-[11px] font-normal text-[#8B9BA3]">/hr</span>
                </span>
              </div>

              {/* Clean Occupancy Capacity Bar */}
              <div className="mt-2.5 space-y-1.5">
                <div className="h-1.5 w-full rounded-full bg-[#222A2E]/90 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${getCapacityBarColor(
                      loc
                    )}`}
                    style={{ width: `${Math.max(freeRatio, loc.availableSlots > 0 ? 8 : 0)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`font-medium tabular-nums ${availabilityColorClass(loc)}`}>
                      {availabilityText(loc)}
                    </span>
                    <span className="text-[#5C6D75]" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#8B9BA3] truncate">{loc.openingHours}</span>
                  </div>
                  {loc.distanceKm !== null && (
                    <span className="font-mono text-[11px] text-[#B7C4C9] tabular-nums shrink-0">
                      {loc.distanceKm} km
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-1.5 text-[11px] text-[#5C6D75]">
                {loc.supportedVehicleTypes.map((v) => v.toUpperCase()).join(' / ')}
                {loc.isDemoData ? ' · Demo Dataset' : ''}
              </div>

              {/* Inline Quick Actions for Selected Card */}
              {isSelected && (
                <div className="mt-3 pt-3 border-t border-[#222A2E]/80 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelectFacility(loc, true);
                    }}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-[#32383B] bg-[#0F141E] hover:border-[#1CD4C6]/70 hover:text-[#1CD4C6] py-2 px-2.5 text-xs font-semibold text-[#DCE6E9] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    Directions
                  </button>
                  <button
                    type="button"
                    disabled={loc.status !== 'active'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onBookLocation(loc);
                    }}
                    className="rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] disabled:bg-[#222A2E] disabled:text-[#8B9BA3] py-2 px-2.5 text-xs font-bold text-[#0B1215] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {loc.status === 'active' ? 'Book Slot' : 'Unavailable'}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <APIProvider
      apiKey={apiKey}
      language="en"
      region="US"
      onError={(err) => {
        console.error('Google Maps APIProvider load error:', err);
        setMapsRuntimeError(
          'Unable to load Google Maps JavaScript API. Check network connectivity and VITE_GOOGLE_MAPS_API_KEY referrer restrictions.'
        );
      }}
    >
      <div className="relative flex-1 flex flex-col lg:flex-row h-[calc(100dvh-108px)] md:h-[calc(100dvh-57px)] overflow-hidden bg-[#0B1215]">
        {/* Desktop Left Panel */}
        <aside className="hidden lg:flex lg:w-[360px] xl:w-[390px] shrink-0 border-r border-[#222A2E] flex-col h-full">
          {sidebarContent}
        </aside>

        {/* Mobile Floating Search Header */}
        <div className="lg:hidden absolute top-3 left-3 right-3 z-30 bg-[#111A1E]/95 backdrop-blur-md rounded-xl border border-[#222A2E] p-2.5 shadow-xl">
          <DestinationSearchInput
            origin={userLocation}
            value={searchText}
            onChange={(val) => {
              setSearchText(val);
              if (!val) setDestinationPin(null);
            }}
            onDestinationResolved={(dest) => {
              setDestinationPin(dest);
              setPanTarget({ center: { lat: dest.lat, lng: dest.lng }, zoom: 14 });
            }}
            onClearDestination={() => setDestinationPin(null)}
          />
        </div>

        {/* Main Interactive Google Map Viewport */}
        <div className="relative flex-1 w-full h-full min-h-[360px]">
          <GoogleMap
            defaultCenter={DEFAULT_SF_CENTER}
            defaultZoom={14}
            mapId={mapId}
            colorScheme="DARK"
            gestureHandling="greedy"
            disableDefaultUI={true}
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            className="w-full h-full"
          >
            <MapViewportController
              targetCenter={panTarget?.center || null}
              targetZoom={panTarget?.zoom}
              fitLocations={fitTrigger}
            />

            <ClusteredParkingMarkers
              locations={locations}
              selectedLocationId={selectedLocation?.id ?? null}
              onSelectLocation={(loc) => handleSelectFacility(loc)}
            />

            {/* User Current Location Marker */}
            {userLocation && (
              <AdvancedMarker position={userLocation} title="Your current location" zIndex={1200}>
                <div className="w-4 h-4 rounded-full bg-[#1CD4C6] border-2 border-white shadow-[0_0_16px_rgba(34,211,238,0.9)]" />
              </AdvancedMarker>
            )}

            {/* Destination Search Pin */}
            {destinationPin && (
              <AdvancedMarker
                position={{ lat: destinationPin.lat, lng: destinationPin.lng }}
                title={destinationPin.label}
                zIndex={1150}
              >
                <div className="rounded-md bg-white text-[#0B1215] px-2.5 py-1 text-xs font-semibold shadow-lg border border-[#15B8AB]">
                  Destination
                </div>
              </AdvancedMarker>
            )}

            <RouteLayer
              origin={routeOrigin}
              destination={routeDestination}
              travelMode={travelMode}
              selectedRouteIndex={selectedRouteIndex}
              onRoutesComputed={(routes, err) => {
                setRouteAlternatives(routes);
                setRouteError(err);
              }}
              onRouteLoadingChange={setRouteLoading}
              onSelectRouteIndex={setSelectedRouteIndex}
            />

            <CustomMapControls
              onLocateUser={handleRequestGeolocation}
              locating={locating}
              onResetBounds={() => setFitTrigger([...locations])}
            />
          </GoogleMap>

          {/* Compact Top-Left Map Availability Legend */}
          <div className="hidden md:flex items-center gap-4 absolute top-4 left-4 z-20 rounded-lg bg-[#0E131D]/92 backdrop-blur-md border border-[#222A2E]/90 px-3.5 py-2 text-xs text-[#B7C4C9] shadow-lg">
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              Available
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-amber-400" />
              Limited
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-rose-500" />
              Full
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#5C6D75]" />
              Maintenance
            </span>
          </div>

          {mapsRuntimeError && (
            <div className="absolute top-16 lg:top-14 left-4 right-16 max-w-md z-30 rounded-xl bg-rose-950/90 backdrop-blur-md border border-rose-500/45 px-3.5 py-2.5 text-xs text-rose-100 shadow-xl flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1">{mapsRuntimeError}</div>
              <button
                type="button"
                onClick={() => setMapsRuntimeError(null)}
                className="text-rose-300 hover:text-white shrink-0 cursor-pointer"
                aria-label="Dismiss Google Maps alert"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Selected Parking Facility Details & Routing Panel */}
          {selectedLocation && (
            <div className="absolute left-3 right-3 bottom-14 lg:left-auto lg:right-4 lg:bottom-4 lg:w-[400px] z-30 rounded-2xl bg-[#111A1E]/96 backdrop-blur-md border border-[#222A2E] shadow-2xl overflow-hidden max-h-[68vh] lg:max-h-[75vh] flex flex-col">
              <div className="p-4 border-b border-[#222A2E] flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] text-[#1CD4C6] font-mono">
                    {selectedLocation.code} · {selectedLocation.isDemoData ? 'Demo Facility' : 'Verified'}
                  </div>
                  <h3 className="text-base font-bold text-white mt-0.5 leading-snug truncate">
                    {selectedLocation.name}
                  </h3>
                  <p className="text-xs text-[#8B9BA3] truncate mt-0.5">{selectedLocation.address}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedLocation(null);
                    setDirectionsActive(false);
                  }}
                  className="p-1.5 rounded-md text-[#8B9BA3] hover:text-white hover:bg-[#222A2E] transition-colors cursor-pointer"
                  aria-label="Close facility panel"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 space-y-4 overflow-y-auto">
                {/* Key Stats Row */}
                <div className="grid grid-cols-3 gap-2.5 text-center">
                  <div className="rounded-lg bg-[#111A1E] border border-[#222A2E] p-2.5">
                    <div
                      className={`font-mono text-lg font-bold tabular-nums ${availabilityColorClass(
                        selectedLocation
                      )}`}
                    >
                      {selectedLocation.availableSlots}
                      <span className="text-xs text-[#5C6D75]">/{selectedLocation.totalSlots}</span>
                    </div>
                    <div className="text-[11px] text-[#8B9BA3] mt-0.5">Slots Free</div>
                  </div>
                  <div className="rounded-lg bg-[#111A1E] border border-[#222A2E] p-2.5">
                    <div className="font-mono text-lg font-bold text-white tabular-nums">
                      {formatCurrency(selectedLocation.hourlyRateCents, selectedLocation.currency)}
                    </div>
                    <div className="text-[11px] text-[#8B9BA3] mt-0.5">Per Hour</div>
                  </div>
                  <div className="rounded-lg bg-[#111A1E] border border-[#222A2E] p-2.5">
                    <div className="font-mono text-sm font-semibold text-[#F2F6F8] tabular-nums mt-1">
                      {activeRouteSummary
                        ? formatDistance(activeRouteSummary.distanceMeters)
                        : selectedLocation.distanceKm !== null
                          ? `${selectedLocation.distanceKm} km`
                          : '—'}
                    </div>
                    <div className="text-[11px] text-[#8B9BA3] mt-1">
                      {activeRouteSummary
                        ? formatDurationMillis(activeRouteSummary.durationMillis)
                        : 'Distance'}
                    </div>
                  </div>
                </div>

                {/* Compact Facility Details */}
                <div className="flex items-center justify-between text-xs text-[#B7C4C9] border-t border-[#222A2E]/80 pt-3">
                  <span className="text-[#8B9BA3] flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#5C6D75]" />
                    {selectedLocation.openingHours}
                  </span>
                  <span className="text-[#8B9BA3]">
                    {selectedLocation.supportedVehicleTypes.map((v) => v.toUpperCase()).join(' · ')}
                  </span>
                </div>

                {/* Directions / Routes API Drawer */}
                {directionsActive && (
                  <div className="rounded-lg bg-[#131925] border border-[#222A2E] p-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#1CD4C6] flex items-center gap-1.5">
                        <RouteIcon className="w-3.5 h-3.5" />
                        Route Preview (Google Routes API)
                      </span>
                      <button
                        type="button"
                        onClick={() => setDirectionsActive(false)}
                        className="text-[11px] text-[#8B9BA3] hover:text-white cursor-pointer"
                      >
                        Hide
                      </button>
                    </div>

                    {/* Travel Mode Selector */}
                    <div className="grid grid-cols-4 gap-1 bg-[#111A1E] p-1 rounded-lg">
                      {(
                        [
                          { id: 'DRIVING', label: 'Drive', icon: Car },
                          { id: 'WALKING', label: 'Walk', icon: Footprints },
                          { id: 'BICYCLING', label: 'Cycle', icon: Bike },
                          { id: 'TWO_WHEELER', label: '2-Wheel', icon: Navigation },
                        ] as const
                      ).map((mode) => {
                        const Icon = mode.icon;
                        const active = travelMode === mode.id;
                        return (
                          <button
                            key={mode.id}
                            type="button"
                            onClick={() => setTravelMode(mode.id)}
                            className={`flex items-center justify-center gap-1 py-1.5 px-1 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                              active
                                ? 'bg-[#15B8AB] text-[#0B1215] font-semibold'
                                : 'text-[#8B9BA3] hover:text-white'
                            }`}
                          >
                            <Icon className="w-3 h-3" />
                            <span>{mode.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {!routeOrigin && (
                      <div className="rounded-md bg-amber-500/10 border border-amber-500/30 p-2.5 text-xs text-amber-200 space-y-2">
                        <p>
                          Origin coordinates are needed to calculate a live route. Grant location
                          access or search a starting address above.
                        </p>
                        <button
                          type="button"
                          onClick={handleRequestGeolocation}
                          className="rounded bg-amber-400/20 hover:bg-amber-400/30 border border-amber-400/40 px-2.5 py-1 text-amber-100 font-medium cursor-pointer"
                        >
                          Share Current Location
                        </button>
                      </div>
                    )}

                    {routeLoading && (
                      <div className="text-xs text-[#1CD4C6] py-1">Calculating route options...</div>
                    )}

                    {routeError && (
                      <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-md p-2">
                        {routeError}
                      </div>
                    )}

                    {routeAlternatives.length > 0 && (
                      <div className="space-y-1.5">
                        {routeAlternatives.map((alt) => (
                          <button
                            key={alt.index}
                            type="button"
                            onClick={() => setSelectedRouteIndex(alt.index)}
                            className={`w-full flex items-center justify-between rounded-md px-2.5 py-2 text-xs border transition-colors cursor-pointer ${
                              selectedRouteIndex === alt.index
                                ? 'bg-[#15B8AB]/15 border-[#15B8AB]/60 text-white'
                                : 'bg-[#0F131B] border-[#222A2E] text-[#B7C4C9] hover:border-[#32383B]'
                            }`}
                          >
                            <span className="font-medium">{alt.label}</span>
                            <span className="font-mono tabular-nums text-[#1CD4C6]">
                              {formatDurationMillis(alt.durationMillis)} ·{' '}
                              {formatDistance(alt.distanceMeters)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="pt-1 border-t border-[#222A2E]/80 space-y-1.5">
                      <a
                        href={buildGoogleMapsNavigationUrl({
                          destinationLat: selectedLocation.latitude,
                          destinationLng: selectedLocation.longitude,
                          originLat: routeOrigin?.lat,
                          originLng: routeOrigin?.lng,
                          travelMode,
                        })}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full flex items-center justify-center gap-2 rounded-lg bg-[#1A2333] hover:bg-[#222E42] border border-[#32383B] px-3 py-2 text-xs font-medium text-[#1CD4C6] transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Open Turn-by-Turn Navigation in Google Maps
                      </a>
                    </div>
                  </div>
                )}

                {/* Primary Actions */}
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={handleStartDirections}
                    className={`min-h-[42px] flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold slotix-transition slotix-press cursor-pointer whitespace-nowrap ${
                      directionsActive
                        ? 'bg-[#1CD4C6]/15 border-[#1CD4C6] text-[#1CD4C6]'
                        : 'border-[#32383B] bg-[#162228] hover:border-[#1CD4C6]/60 hover:text-[#1CD4C6] text-[#F2F6F8]'
                    }`}
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    {directionsActive ? 'Hide Route' : 'Route Preview'}
                  </button>
                  <button
                    type="button"
                    disabled={selectedLocation.status !== 'active'}
                    onClick={() => onBookLocation(selectedLocation)}
                    className="min-h-[42px] flex items-center justify-center gap-1.5 rounded-xl bg-[#1CD4C6] hover:bg-[#15B8AB] disabled:bg-[#162228] disabled:text-[#8B9BA3] px-3 py-2.5 text-xs font-bold text-[#0B1215] slotix-transition slotix-press cursor-pointer whitespace-nowrap"
                  >
                    {selectedLocation.status === 'active' ? 'Book Parking' : 'Unavailable'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Mobile & Tablet Expandable Results Bottom Sheet (clears mobile bottom bar cleanly) */}
          <div className="lg:hidden fixed inset-x-0 bottom-14 md:bottom-0 z-20 bg-[#111A1E] border-t border-[#222A2E] rounded-t-2xl shadow-2xl">
            <button
              type="button"
              onClick={() => setMobileSheetOpen((v) => !v)}
              className="w-full min-h-[44px] flex items-center justify-between px-4 py-3 text-xs font-semibold text-[#F2F6F8] cursor-pointer"
            >
              <span>
                {locations.length} Facilities · {totalOpenSlots} Open Slots
              </span>
              {mobileSheetOpen ? (
                <ChevronDown className="w-4 h-4 text-[#1CD4C6]" />
              ) : (
                <ChevronUp className="w-4 h-4 text-[#1CD4C6]" />
              )}
            </button>
            {mobileSheetOpen && <div className="h-[52vh] overflow-y-auto">{sidebarContent}</div>}
          </div>
        </div>
      </div>
    </APIProvider>
  );
}
