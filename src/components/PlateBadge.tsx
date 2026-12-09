import React from 'react';
import { Check, Copy } from 'lucide-react';

export type ConfidenceTier = 'high' | 'medium' | 'low';

/** Confidence band used by ANPR surfaces: >= 90 high, 70–89 medium, < 70 low. */
export function confidenceTier(confidence?: number | null): ConfidenceTier {
  if (confidence === undefined || confidence === null || !Number.isFinite(confidence)) return 'low';
  // Accept both 0–1 and 0–100 confidence scales.
  const pct = confidence <= 1 ? confidence * 100 : confidence;
  if (pct >= 90) return 'high';
  if (pct >= 70) return 'medium';
  return 'low';
}

const TIER_CLASSES: Record<ConfidenceTier, string> = {
  high: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  low: 'border-white/[0.07] bg-[#162228] text-[#8B9BA3]',
};

/**
 * Stamped Indian licence plate: a nested well, a thin IND accent bar, tabular
 * monospace characters and a one-click copy control.
 */
export function PlateBadge({
  plate,
  confidence,
  meta,
  fresh = false,
  showCopy = true,
  size = 'md',
  className = '',
}: {
  plate: string;
  confidence?: number | null;
  meta?: React.ReactNode;
  fresh?: boolean;
  showCopy?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<number | null>(null);

  React.useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  const copy = async (event: React.MouseEvent) => {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(plate);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard access can be blocked; the plate stays selectable.
    }
  };

  const tier = confidenceTier(confidence);
  const pct =
    confidence === undefined || confidence === null || !Number.isFinite(confidence)
      ? null
      : Math.round(confidence <= 1 ? confidence * 100 : confidence);

  return (
    <span
      className={`obs-plate-tag ${fresh ? 'ring-1 ring-[#1CD4C6]/40' : ''} ${className}`}
      data-tier={tier}
    >
      <span className="obs-plate-tag__bar" aria-hidden="true" />
      <span className={`obs-plate-tag__body ${size === 'sm' ? 'py-[2px]' : 'py-[3px]'}`}>
        <span
          className={`obs-plate text-[#F2F6F8] ${size === 'sm' ? 'text-[10.5px]' : 'text-[12px]'}`}
        >
          {plate}
        </span>
        {pct !== null && (
          <span
            className={`rounded border px-1 py-[1px] text-[9px] font-semibold tabular-nums ${TIER_CLASSES[tier]}`}
            title={`ANPR confidence ${pct}%`}
          >
            {pct}%
          </span>
        )}
        {meta && <span className="text-[10px] text-[#5C6D75] tabular-nums">{meta}</span>}
        {showCopy && (
          <button
            type="button"
            onClick={copy}
            aria-label={copied ? 'Plate copied' : `Copy plate ${plate}`}
            title={copied ? 'Copied' : 'Copy plate'}
            className="obs-plate-tag__copy cursor-pointer"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        )}
      </span>
    </span>
  );
}

export default PlateBadge;
