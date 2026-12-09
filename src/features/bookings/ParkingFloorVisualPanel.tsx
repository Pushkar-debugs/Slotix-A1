import { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { AdvancedMarker, APIProvider, Map as GoogleMap } from '@vis.gl/react-google-maps';
import {
  ArrowRight,
  Compass,
  ExternalLink,
  Layers,
  Map as MapIcon,
  MapPin,
  Navigation,
} from 'lucide-react';
import { EvaluatedSlot, ParkingLocation } from '../../types/slotix';
import { buildGoogleMapsNavigationUrl } from '../../utils/format';

interface ParkingFloorVisualPanelProps {
  location: ParkingLocation;
  activeFloor: string;
  floorSlots: EvaluatedSlot[];
  selectedSlot: EvaluatedSlot | null;
  onSelectSlot: (slotId: number) => void;
}

/**
 * Section C — Immersive Parking Visualization Panel.
 * Offers two honest, database-grounded visual modes:
 * 1. Architectural Floor Schematic (clearly labeled as a schematic, never a live camera feed)
 *    with dynamic lane routing from the facility entry gate to the selected parking bay.
 * 2. Live Facility Map powered by Google Maps Platform centered on the real facility coordinates.
 */
export function ParkingFloorVisualPanel({
  location,
  activeFloor,
  floorSlots,
  selectedSlot,
  onSelectSlot,
}: ParkingFloorVisualPanelProps) {
  const apiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';
  const [visualMode, setVisualMode] = useState<'schematic' | 'map'>('schematic');

  // Split active floor slots into upper bay row and lower bay row for an authentic garage floor layout
  const { topRow, bottomRow, selectedBayCoords } = useMemo<{
    topRow: EvaluatedSlot[];
    bottomRow: EvaluatedSlot[];
    selectedBayCoords: { x: number; y: number; isTop: boolean } | null;
  }>(() => {
    const midpoint = Math.ceil(floorSlots.length / 2);
    const top = floorSlots.slice(0, midpoint);
    const bottom = floorSlots.slice(midpoint);

    let target: { x: number; y: number; isTop: boolean } | null = null;
    const svgWidth = 560;
    const marginX = 56;
    const usableW = svgWidth - marginX * 2;

    for (let idx = 0; idx < top.length; idx++) {
      if (selectedSlot && top[idx].id === selectedSlot.id) {
        const step = top.length > 1 ? usableW / top.length : usableW;
        target = {
          x: marginX + idx * step + step / 2,
          y: 120,
          isTop: true,
        };
      }
    }

    for (let idx = 0; idx < bottom.length; idx++) {
      if (selectedSlot && bottom[idx].id === selectedSlot.id) {
        const step = bottom.length > 1 ? usableW / bottom.length : usableW;
        target = {
          x: marginX + idx * step + step / 2,
          y: 258,
          isTop: false,
        };
      }
    }

    return { topRow: top, bottomRow: bottom, selectedBayCoords: target };
  }, [floorSlots, selectedSlot]);

  const floorCounts = useMemo(() => {
    let available = 0;
    let occupied = 0;
    let reserved = 0;
    let maintenance = 0;
    for (const s of floorSlots) {
      if (s.operationalStatus === 'maintenance') maintenance += 1;
      else if (s.bookable) available += 1;
      else if (
        s.operationalStatus === 'reserved' ||
        (s.unavailableReason && s.unavailableReason.toLowerCase().includes('reserved'))
      ) {
        reserved += 1;
      } else {
        occupied += 1;
      }
    }
    return { available, occupied, reserved, maintenance };
  }, [floorSlots]);

  const getBayFillAndStroke = (slot: EvaluatedSlot) => {
    const isSelected = selectedSlot?.id === slot.id;
    if (isSelected) {
      return {
        fill: 'rgba(28, 212, 198, 0.22)',
        stroke: '#1CD4C6',
        label: '#1CD4C6',
      };
    }
    if (slot.operationalStatus === 'maintenance') {
      return {
        fill: '#111A1E',
        stroke: '#1C2A31',
        label: '#6D7477',
      };
    }
    if (!slot.bookable) {
      const isRes =
        slot.operationalStatus === 'reserved' ||
        (slot.unavailableReason && slot.unavailableReason.toLowerCase().includes('reserved'));
      if (isRes) {
        return {
          fill: 'rgba(245, 158, 11, 0.12)',
          stroke: 'rgba(245, 158, 11, 0.55)',
          label: '#FBBF24',
        };
      }
      return {
        fill: 'rgba(244, 63, 94, 0.1)',
        stroke: 'rgba(244, 63, 94, 0.42)',
        label: '#FDA4AF',
      };
    }
    return {
      fill: '#111A1E',
      stroke: 'rgba(28, 212, 198, 0.32)',
      label: '#F2F6F8',
    };
  };

  // Compute clean polyline path from Entry Gate -> center driving aisle -> selected bay
  const guidancePath = useMemo(() => {
    if (!selectedBayCoords) return null;
    const laneY = 188;
    const bayTargetY = selectedBayCoords.isTop ? 140 : 238;
    return `M 28 ${laneY} L ${selectedBayCoords.x} ${laneY} L ${selectedBayCoords.x} ${bayTargetY}`;
  }, [selectedBayCoords]);

  const renderBayRow = (rowSlots: EvaluatedSlot[], yTop: number) => {
    const svgWidth = 560;
    const marginX = 56;
    const usableW = svgWidth - marginX * 2;
    const count = Math.max(rowSlots.length, 1);
    const cellW = usableW / count;
    const bayW = Math.min(82, Math.max(44, cellW - 10));
    const bayH = 84;

    return rowSlots.map((slot, idx) => {
      const cx = marginX + idx * cellW + cellW / 2;
      const x = cx - bayW / 2;
      const style = getBayFillAndStroke(slot);
      const isSelected = selectedSlot?.id === slot.id;
      const isUnavailable = !slot.bookable;

      return (
        <g
          key={slot.id}
          onClick={() => {
            if (slot.bookable) onSelectSlot(slot.id);
          }}
          style={{ cursor: slot.bookable ? 'pointer' : 'not-allowed' }}
        >
          <rect
            x={x}
            y={yTop}
            width={bayW}
            height={bayH}
            rx={10}
            fill={style.fill}
            stroke={style.stroke}
            strokeWidth={isSelected ? 2.2 : 1.2}
          />
          {/* Subtle top-down car silhouette inside selected or occupied bays */}
          {(isSelected || (isUnavailable && slot.operationalStatus !== 'maintenance')) && (
            <g opacity={isSelected ? 0.95 : 0.42}>
              <rect
                x={cx - 12}
                y={yTop + 14}
                width={24}
                height={38}
                rx={7}
                fill={isSelected ? '#1CD4C6' : '#8B9BA3'}
              />
              <rect
                x={cx - 8}
                y={yTop + 21}
                width={16}
                height={10}
                rx={3}
                fill="#0B1215"
                opacity={0.75}
              />
              <rect
                x={cx - 8}
                y={yTop + 37}
                width={16}
                height={7}
                rx={2.5}
                fill="#0B1215"
                opacity={0.55}
              />
            </g>
          )}
          <text
            x={cx}
            y={yTop + bayH - 12}
            textAnchor="middle"
            fill={style.label}
            fontSize="11"
            fontFamily="JetBrains Mono, monospace"
            fontWeight="700"
          >
            {slot.slotCode}
          </text>
        </g>
      );
    });
  };

  return (
    <div className="h-full flex flex-col rounded-2xl bg-[#111A1E] border border-[#222A2E] overflow-hidden shadow-[0_18px_48px_-24px_rgba(0,0,0,0.85)]">
      {/* Top Overlay Control Bar */}
      <div className="px-5 py-3.5 border-b border-[#222A2E] bg-[#111A1E]/75 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[#F2F6F8] flex items-center gap-2">
            <Layers className="w-3.5 h-3.5 text-[#1CD4C6] shrink-0" />
            <span className="truncate">
              {visualMode === 'schematic'
                ? `${activeFloor} — Architectural Deck Schematic`
                : `${location.name} — Facility Location Map`}
            </span>
          </div>
          <p className="text-[11px] text-[#8B9BA3] mt-0.5">
            {visualMode === 'schematic'
              ? 'Abstract architectural visualization from live PostgreSQL slot status · Not a live camera feed'
              : `Verified facility coordinates · ${location.address}`}
          </p>
        </div>

        {/* Mode Toggle */}
        <div className="flex items-center gap-1 p-1 rounded-xl bg-[#0B1215] border border-[#222A2E]">
          <button
            type="button"
            onClick={() => setVisualMode('schematic')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold slotix-transition cursor-pointer whitespace-nowrap ${
              visualMode === 'schematic'
                ? 'bg-[#1CD4C6] text-[#0B1215]'
                : 'text-[#8B9BA3] hover:text-[#F2F6F8]'
            }`}
          >
            <Compass className="w-3.5 h-3.5" />
            Floor Schematic
          </button>
          <button
            type="button"
            onClick={() => setVisualMode('map')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold slotix-transition cursor-pointer whitespace-nowrap ${
              visualMode === 'map'
                ? 'bg-[#1CD4C6] text-[#0B1215]'
                : 'text-[#8B9BA3] hover:text-[#F2F6F8]'
            }`}
          >
            <MapIcon className="w-3.5 h-3.5" />
            Facility Map
          </button>
        </div>
      </div>

      {/* Main Immersive Canvas */}
      <div className="relative flex-1 min-h-[300px] sm:min-h-[340px] bg-[#0B1215] flex flex-col">
        {visualMode === 'schematic' ? (
          <div className="relative flex-1 flex flex-col sm:items-center sm:justify-center gap-3 p-3 sm:p-4 lg:p-6 overflow-hidden">
            {/* Subtle Architectural Grid Backdrop */}
            <div
              className="absolute inset-0 opacity-25 pointer-events-none"
              style={{
                backgroundImage:
                  'linear-gradient(to right, #23272B 1px, transparent 1px), linear-gradient(to bottom, #23272B 1px, transparent 1px)',
                backgroundSize: '28px 28px',
              }}
            />

            {/* Deck Info Strip (stacked cleanly on mobile so it never obscures SVG bays; overlaid on sm+) */}
            <div className="relative sm:absolute sm:top-4 sm:left-4 z-10 rounded-xl bg-[#111A1E]/92 backdrop-blur-md border border-[#222A2E] px-3.5 py-2.5 text-xs space-y-0.5 self-start">
              <div className="text-[#8B9BA3]">Selected Deck</div>
              <div className="font-semibold text-[#F2F6F8]">
                {activeFloor}
                {selectedSlot ? ` · ${selectedSlot.zoneName}` : ''}
              </div>
              <div className="font-mono text-[11px] text-[#1CD4C6] tabular-nums">
                {floorCounts.available} open · {floorCounts.reserved} reserved ·{' '}
                {floorCounts.occupied} occupied
              </div>
            </div>

            {/* Interactive SVG Architectural Parking Floor */}
            <svg
              viewBox="0 0 560 376"
              className="relative z-10 w-full max-w-[600px] h-auto select-none"
              role="img"
              aria-label={`Architectural floor schematic for ${activeFloor} at ${location.name}`}
            >
              {/* Outer concrete deck frame */}
              <rect
                x="14"
                y="26"
                width="532"
                height="324"
                rx="20"
                fill="#121417"
                stroke="#222A2E"
                strokeWidth="1.5"
              />

              {/* Center Driving Lane */}
              <rect x="20" y="150" width="520" height="76" fill="#181B1F" />
              <line
                x1="34"
                y1="188"
                x2="526"
                y2="188"
                stroke="#2E3439"
                strokeWidth="1.5"
                strokeDasharray="10 10"
              />

              {/* Entry & Exit Gate Labels */}
              <g>
                <rect
                  x="18"
                  y="168"
                  width="32"
                  height="40"
                  rx="6"
                  fill="rgba(28, 212, 198, 0.14)"
                  stroke="#1CD4C6"
                  strokeWidth="1"
                />
                <text
                  x="34"
                  y="192"
                  textAnchor="middle"
                  fill="#1CD4C6"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="700"
                >
                  IN
                </text>
              </g>

              <g>
                <rect
                  x="510"
                  y="168"
                  width="32"
                  height="40"
                  rx="6"
                  fill="#111A1E"
                  stroke="#3A3F44"
                  strokeWidth="1"
                />
                <text
                  x="526"
                  y="192"
                  textAnchor="middle"
                  fill="#8B9BA3"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="600"
                >
                  OUT
                </text>
              </g>

              {/* Top & Bottom Parking Bay Rows */}
              {renderBayRow(topRow, 52)}
              {renderBayRow(bottomRow, 240)}

              {/* Dynamic Animated Navigation Path from Entry Gate to Selected Slot */}
              {guidancePath && selectedBayCoords && (
                <g key={selectedSlot?.id ?? 'path'}>
                  <motion.path
                    d={guidancePath}
                    fill="none"
                    stroke="#1CD4C6"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="7 6"
                    initial={{ pathLength: 0, opacity: 0.45 }}
                    animate={{ pathLength: 1, opacity: 1 }}
                    transition={{ duration: 0.34, ease: [0.16, 1, 0.3, 1] }}
                  />
                  <circle cx="34" cy="188" r="4.5" fill="#1CD4C6" />
                  <motion.circle
                    cx={selectedBayCoords.x}
                    cy={selectedBayCoords.isTop ? 140 : 238}
                    r="5"
                    fill="#1CD4C6"
                    initial={{ scale: 0.5, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ duration: 0.22, delay: 0.14 }}
                  />
                </g>
              )}
            </svg>
          </div>
        ) : apiKey ? (
          <div className="relative flex-1 min-h-[340px]">
            <APIProvider apiKey={apiKey} language="en" region="US">
              <GoogleMap
                center={{ lat: location.latitude, lng: location.longitude }}
                defaultZoom={16}
                mapId={
                  (import.meta.env.VITE_GOOGLE_MAPS_MAP_ID as string | undefined)?.trim() ||
                  'DEMO_MAP_ID'
                }
                colorScheme="DARK"
                gestureHandling="greedy"
                disableDefaultUI={true}
                internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                className="w-full h-full min-h-[340px]"
              >
                <AdvancedMarker
                  position={{ lat: location.latitude, lng: location.longitude }}
                  title={location.name}
                >
                  <div className="flex flex-col items-center">
                    <div className="rounded-xl bg-[#1CD4C6] text-[#0B1215] px-3 py-1.5 text-xs font-bold shadow-xl border-2 border-white flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5" />
                      <span>{location.code}</span>
                    </div>
                    <div className="w-2.5 h-2.5 rotate-45 -mt-1.5 bg-[#1CD4C6]" />
                  </div>
                </AdvancedMarker>
              </GoogleMap>
            </APIProvider>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center p-6 text-xs text-[#8B9BA3]">
            Google Maps API key not configured. Switch to Floor Schematic view above.
          </div>
        )}
      </div>

      {/* Bottom Bay Navigation Guidance & Facility Handoff */}
      <div className="p-5 border-t border-[#222A2E] bg-[#111A1E] space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-semibold text-[#F2F6F8] flex items-center gap-2">
              <Navigation className="w-3.5 h-3.5 text-[#1CD4C6]" />
              {selectedSlot
                ? `Bay Guidance for Slot ${selectedSlot.slotCode}`
                : 'Select an Available Slot for Guidance'}
            </div>
            {selectedSlot ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#8B9BA3]">
                <span>Enter main gate</span>
                <ArrowRight className="w-3 h-3 text-[#1CD4C6]" />
                <span>
                  {selectedSlot.floor} ({selectedSlot.zoneName})
                </span>
                <ArrowRight className="w-3 h-3 text-[#1CD4C6]" />
                <span className="font-mono font-semibold text-[#1CD4C6]">
                  Bay {selectedSlot.slotCode}
                </span>
                <span aria-hidden="true">·</span>
                <span className="uppercase">{selectedSlot.vehicleType}</span>
              </div>
            ) : (
              <p className="text-xs text-[#8B9BA3]">
                Choose any open parking bay on the left deck to highlight your lane entry path.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#222A2E] text-xs">
          <div className="text-[#8B9BA3] min-w-0 truncate">
            <span className="text-[#F2F6F8] font-medium">{location.name}</span> · {location.address}
          </div>
          <a
            href={buildGoogleMapsNavigationUrl({
              destinationLat: location.latitude,
              destinationLng: location.longitude,
            })}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#162228] hover:bg-[#1C2A31] border border-[#32383B] hover:border-[#1CD4C6]/50 px-3 py-1.5 text-xs font-semibold text-[#1CD4C6] slotix-transition whitespace-nowrap shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Navigate in Google Maps
          </a>
        </div>
      </div>
    </div>
  );
}
