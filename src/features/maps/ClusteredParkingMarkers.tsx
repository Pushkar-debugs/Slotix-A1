import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AdvancedMarker, useMap, useMapsLibrary } from '@vis.gl/react-google-maps';
import { MarkerClusterer, type Marker } from '@googlemaps/markerclusterer';
import { ParkingLocation } from '../../types/slotix';

interface ClusteredParkingMarkersProps {
  locations: ParkingLocation[];
  selectedLocationId: number | null;
  onSelectLocation: (location: ParkingLocation) => void;
}

function getMarkerPalette(loc: ParkingLocation, isSelected: boolean) {
  if (isSelected) {
    return {
      bg: 'bg-[#1CD4C6]',
      border: 'border-white',
      countText: 'text-[#0B1215]',
      rateText: 'text-[#0B1215]',
      accentBar: 'bg-[#0B1215]/30',
      pointer: 'bg-[#1CD4C6]',
      ring: 'ring-4 ring-[#1CD4C6]/35 shadow-[0_0_24px_rgba(34,211,238,0.45)]',
    };
  }
  switch (loc.availabilityState) {
    case 'available':
      return {
        bg: 'bg-[#111A1E]/96',
        border: 'border-emerald-400/90',
        countText: 'text-emerald-300',
        rateText: 'text-[#F2F6F8]',
        accentBar: 'bg-emerald-400',
        pointer: 'bg-emerald-400',
        ring: 'shadow-[0_6px_18px_rgba(0,0,0,0.55)]',
      };
    case 'limited':
      return {
        bg: 'bg-[#19150E]/96',
        border: 'border-amber-400/90',
        countText: 'text-amber-300',
        rateText: 'text-[#F2F6F8]',
        accentBar: 'bg-amber-400',
        pointer: 'bg-amber-400',
        ring: 'shadow-[0_6px_18px_rgba(0,0,0,0.55)]',
      };
    case 'full':
      return {
        bg: 'bg-[#1C1116]/96',
        border: 'border-rose-500/90',
        countText: 'text-rose-300',
        rateText: 'text-[#DCE6E9]',
        accentBar: 'bg-rose-500',
        pointer: 'bg-rose-500',
        ring: 'shadow-[0_6px_18px_rgba(0,0,0,0.55)]',
      };
    default:
      return {
        bg: 'bg-[#151A23]/96',
        border: 'border-[#5C6D75]/80',
        countText: 'text-[#8B9BA3]',
        rateText: 'text-[#8B9BA3]',
        accentBar: 'bg-[#5C6D75]',
        pointer: 'bg-[#5C6D75]',
        ring: 'shadow-[0_6px_18px_rgba(0,0,0,0.5)]',
      };
  }
}

export function ClusteredParkingMarkers({
  locations,
  selectedLocationId,
  onSelectLocation,
}: ClusteredParkingMarkersProps) {
  const map = useMap();
  const markerLib = useMapsLibrary('marker');
  const markersRef = useRef<Record<number, Marker>>({});

  const clusterer = useMemo(() => {
    if (!map) return null;
    const AdvMarker =
      markerLib?.AdvancedMarkerElement || google?.maps?.marker?.AdvancedMarkerElement;
    return new MarkerClusterer({
      map,
      renderer: {
        render: ({ count, position }) => {
          const el = document.createElement('div');
          el.className =
            'flex items-center justify-center w-11 h-11 rounded-full bg-[#111A1E] text-[#1CD4C6] font-mono font-bold text-xs border-2 border-[#1CD4C6] ring-4 ring-[#1CD4C6]/20 shadow-xl cursor-pointer';
          el.textContent = String(count);
          if (AdvMarker) {
            return new AdvMarker({
              position,
              content: el,
              zIndex: 500 + count,
            });
          }
          return new google.maps.Marker({
            position,
            label: { text: String(count), color: '#67e8f9', fontWeight: 'bold' },
            zIndex: 500 + count,
          });
        },
      },
    });
  }, [map, markerLib]);

  const syncClusterer = useCallback(() => {
    if (!clusterer) return;
    clusterer.clearMarkers();
    clusterer.addMarkers(Object.values(markersRef.current));
  }, [clusterer]);

  // Store marker refs without re-clustering on every single ref callback; batch sync in useEffect below.
  const setMarkerRef = useCallback((marker: Marker | null, id: number) => {
    if (marker) {
      markersRef.current[id] = marker;
    } else {
      delete markersRef.current[id];
    }
  }, []);

  useEffect(() => {
    syncClusterer();
  }, [locations, syncClusterer]);

  useEffect(() => {
    return () => {
      clusterer?.clearMarkers();
    };
  }, [clusterer]);

  return (
    <>
      {locations.map((loc) => {
        const isSelected = loc.id === selectedLocationId;
        const palette = getMarkerPalette(loc, isSelected);
        const rateLabel = `₹${(loc.hourlyRateCents / 100).toFixed(2)}`;
        const statusShort =
          loc.availabilityState === 'unavailable'
            ? 'MAINT'
            : loc.availabilityState === 'full'
              ? 'FULL'
              : `${loc.availableSlots} free`;

        return (
          <AdvancedMarker
            key={loc.id}
            position={{ lat: loc.latitude, lng: loc.longitude }}
            title={`${loc.name} — ${statusShort} (${rateLabel}/hr)`}
            zIndex={isSelected ? 1000 : 100}
            ref={(marker) => setMarkerRef(marker, loc.id)}
            onClick={() => onSelectLocation(loc)}
          >
            <div
              className={`flex flex-col items-center cursor-pointer transition-transform duration-150 ${
                isSelected ? 'scale-110' : 'hover:scale-105'
              }`}
            >
              <div
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 ${palette.bg} ${palette.border} ${palette.ring}`}
              >
                <span className={`w-1.5 h-3 rounded-full shrink-0 ${palette.accentBar}`} />
                <span className={`font-mono text-[11px] font-bold tabular-nums ${palette.countText}`}>
                  {statusShort}
                </span>
                <span
                  className={`text-[10px] font-mono font-semibold tabular-nums ${palette.rateText}`}
                >
                  {rateLabel}
                </span>
              </div>
              <div className={`w-2 h-2 rotate-45 -mt-1 ${palette.pointer}`} />
            </div>
          </AdvancedMarker>
        );
      })}
    </>
  );
}
