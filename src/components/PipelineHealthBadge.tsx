import React from 'react';
import { Activity } from 'lucide-react';

export type PipelineSyncState = 'synced' | 'degraded' | 'offline';

const SYNC_META: Record<PipelineSyncState, { label: string; dot: string; text: string }> = {
  synced: { label: 'Backend synced', dot: 'bg-[#1CD4C6]', text: 'text-[#1CD4C6]' },
  degraded: { label: 'Sync delayed', dot: 'bg-amber-400', text: 'text-amber-300' },
  offline: { label: 'Backend offline', dot: 'bg-[#5C6D75]', text: 'text-[#8B9BA3]' },
};

/**
 * Live OpenCV pipeline telemetry: capture FPS, inference latency and the
 * backend synchronisation state, in one compact monospace pill.
 */
export function PipelineHealthBadge({
  fps,
  latencyMs,
  sync,
  mode = 'live',
  className = '',
}: {
  fps: number | null;
  latencyMs: number | null;
  sync: PipelineSyncState;
  mode?: 'live' | 'demo';
  className?: string;
}) {
  const meta = SYNC_META[sync];
  const fpsLabel = fps === null || !Number.isFinite(fps) ? '—' : String(Math.round(fps));
  const latencyLabel =
    latencyMs === null || !Number.isFinite(latencyMs) ? '—' : String(Math.round(latencyMs));

  return (
    <div
      className={`inline-flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#0B1215]/80 px-2 py-1 backdrop-blur ${className}`}
      title={`${meta.label} · ${mode === 'demo' ? 'demo simulation' : 'live pipeline'}`}
    >
      <Activity className="h-3 w-3 text-[#5C6D75]" aria-hidden="true" />
      <span className="obs-mono text-[9px] tabular-nums text-[#DCE6E9]">
        {fpsLabel} <span className="text-[#5C6D75]">FPS</span>
      </span>
      <span className="h-2.5 w-px bg-white/[0.08]" aria-hidden="true" />
      <span className="obs-mono text-[9px] tabular-nums text-[#DCE6E9]">
        {latencyLabel} <span className="text-[#5C6D75]">ms</span>
      </span>
      <span className="h-2.5 w-px bg-white/[0.08]" aria-hidden="true" />
      <span className="inline-flex items-center gap-1">
        <span
          className={`h-1.5 w-1.5 rounded-full ${meta.dot} ${
            sync === 'synced' ? 'slotix-live-dot' : ''
          }`}
          aria-hidden="true"
        />
        <span className={`text-[9px] font-semibold ${meta.text}`}>
          {mode === 'demo' ? 'Demo' : meta.label}
        </span>
      </span>
    </div>
  );
}

export default PipelineHealthBadge;
