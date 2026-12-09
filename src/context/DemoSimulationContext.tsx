import React from 'react';
import { useToast } from '../components/Toast';

/**
 * Offline-safe demo simulation.
 *
 * When enabled, a deterministic client-side engine emits realistic Indian
 * plate reads every 4–6 seconds, keeps OpenCV pipeline metrics alive and flips
 * demo slot states. It never writes to the database, so a live demo cannot
 * corrupt real facility data.
 */

export interface DemoDetection {
  id: string;
  plateText: string;
  /** 0–100 confidence. */
  confidence: number;
  timestamp: string;
  cameraName: string;
  direction: 'entry' | 'exit';
}

export interface DemoPipelineMetrics {
  fps: number;
  latencyMs: number;
  sync: 'synced' | 'degraded' | 'offline';
}

type SlotStatus = 'available' | 'occupied';

interface DemoSimulationValue {
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  toggle: () => void;
  detections: DemoDetection[];
  latest: DemoDetection | null;
  metrics: DemoPipelineMetrics;
  slotOverrides: Record<string, SlotStatus>;
  registerSlotCodes: (codes: string[]) => void;
}

const STORAGE_KEY = 'slotix.demoSimulation';

const DEMO_PLATES = [
  { plate: 'MH 48 AB 1234', confidence: 96 },
  { plate: 'MH 04 CD 7890', confidence: 82 },
  { plate: 'MH 02 EF 4512', confidence: 94 },
  { plate: 'MH 01 QP 3321', confidence: 77 },
  { plate: 'MH 12 XY 9087', confidence: 68 },
];

function readStoredPreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

const DemoSimulationContext = React.createContext<DemoSimulationValue | null>(null);

export function DemoSimulationProvider({ children }: { children: React.ReactNode }) {
  const { notify } = useToast();
  const [enabled, setEnabledState] = React.useState<boolean>(readStoredPreference);
  const [detections, setDetections] = React.useState<DemoDetection[]>([]);
  const [metrics, setMetrics] = React.useState<DemoPipelineMetrics>({
    fps: 0,
    latencyMs: 0,
    sync: 'offline',
  });
  const [slotOverrides, setSlotOverrides] = React.useState<Record<string, SlotStatus>>({});
  const slotCodesRef = React.useRef<string[]>([]);

  const setEnabled = React.useCallback((next: boolean) => {
    setEnabledState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Private mode can block storage; the session still works.
    }
    if (!next) {
      setDetections([]);
      setSlotOverrides({});
      setMetrics({ fps: 0, latencyMs: 0, sync: 'offline' });
    }
  }, []);

  const toggle = React.useCallback(() => {
    setEnabledState((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      if (!next) {
        setDetections([]);
        setSlotOverrides({});
        setMetrics({ fps: 0, latencyMs: 0, sync: 'offline' });
      }
      return next;
    });
  }, []);

  const registerSlotCodes = React.useCallback((codes: string[]) => {
    slotCodesRef.current = codes.filter(Boolean);
  }, []);

  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer = 0;
    let sequence = 0;

    const tick = () => {
      if (cancelled) return;
      sequence += 1;
      const base = DEMO_PLATES[Math.floor(Math.random() * DEMO_PLATES.length)];
      const confidence = Math.max(
        55,
        Math.min(99, base.confidence + Math.round(Math.random() * 4 - 2))
      );
      const direction: DemoDetection['direction'] = sequence % 2 === 0 ? 'exit' : 'entry';
      const detection: DemoDetection = {
        id: `demo-${Date.now()}-${sequence}`,
        plateText: base.plate,
        confidence,
        timestamp: new Date().toISOString(),
        cameraName: direction === 'entry' ? 'Gate Entry ANPR' : 'Gate Exit ANPR',
        direction,
      };

      setDetections((prev) => [detection, ...prev].slice(0, 14));
      setMetrics({
        fps: 22 + Math.round(Math.random() * 4),
        latencyMs: 15 + Math.round(Math.random() * 9),
        sync: 'synced',
      });

      const codes = slotCodesRef.current;
      const slotCode = codes.length > 0 ? codes[Math.floor(Math.random() * codes.length)] : null;
      if (slotCode) {
        setSlotOverrides((prev) => ({
          ...prev,
          [slotCode]: direction === 'entry' ? 'occupied' : 'available',
        }));
      }

      notify(
        slotCode
          ? `Demo ${direction}: ${detection.plateText} (${confidence}%) · Slot ${slotCode} → ${
              direction === 'entry' ? 'occupied' : 'available'
            }`
          : `Demo ${direction}: ${detection.plateText} (${confidence}%)`,
        direction === 'entry' ? 'success' : 'info'
      );

      timer = window.setTimeout(tick, 4_000 + Math.random() * 2_000);
    };

    timer = window.setTimeout(tick, 900);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, notify]);

  const value = React.useMemo<DemoSimulationValue>(
    () => ({
      enabled,
      setEnabled,
      toggle,
      detections,
      latest: detections[0] ?? null,
      metrics,
      slotOverrides,
      registerSlotCodes,
    }),
    [enabled, setEnabled, toggle, detections, metrics, slotOverrides, registerSlotCodes]
  );

  return (
    <DemoSimulationContext.Provider value={value}>{children}</DemoSimulationContext.Provider>
  );
}

export function useDemoSimulation(): DemoSimulationValue {
  const context = React.useContext(DemoSimulationContext);
  if (!context) {
    throw new Error('useDemoSimulation must be used inside DemoSimulationProvider.');
  }
  return context;
}
