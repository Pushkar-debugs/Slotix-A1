import React from 'react';
import { ScanLine, Check, Pencil } from 'lucide-react';
import { apiBlob, apiRequest } from '../../services/api';
import { useToast } from '../../components/Toast';
import { PlateBadge } from '../../components/PlateBadge';

export interface RoiDetection {
  id: string | number;
  plateText: string;
  /** Confidence on either the 0–1 or 0–100 scale. */
  confidence: number;
  timestamp: string;
  cameraName?: string | null;
  /** CCTV event id, used for the real plate crop and quick-correct API. */
  cropEventId?: number | null;
}

type Tier = 'high' | 'medium' | 'low';

interface PlateGroup {
  key: string;
  /** Newest read in the run: its crop, confidence and time are shown. */
  latest: RoiDetection;
  count: number;
  cropEventId: number | null;
}

/**
 * Collapses consecutive reads of the same plate into one card. A stationary
 * vehicle produces a read every few seconds; the card shows the newest crop
 * and confidence plus a ×N read count.
 */
function groupDetections(rows: RoiDetection[]): PlateGroup[] {
  const groups: PlateGroup[] = [];
  for (const row of rows) {
    const key = (row.plateText || '—').trim().toUpperCase();
    const current = groups[groups.length - 1];
    if (current && current.key === key) {
      current.count += 1;
      if (current.cropEventId === null && row.cropEventId) {
        current.cropEventId = row.cropEventId;
      }
      continue;
    }
    groups.push({ key, latest: row, count: 1, cropEventId: row.cropEventId ?? null });
  }
  return groups;
}

function pctOf(confidence: number): number {
  return Math.round(confidence <= 1 ? confidence * 100 : confidence);
}

function tierOf(confidence: number): Tier {
  const pct = pctOf(confidence);
  if (pct >= 90) return 'high';
  if (pct >= 75) return 'medium';
  return 'low';
}

const TIER_STYLES: Record<Tier, { pill: string; bar: string; label: string }> = {
  high: {
    pill: 'border-[#1CD4C6]/30 bg-[#1CD4C6]/10 text-[#1CD4C6]',
    bar: 'bg-[#1CD4C6]',
    label: 'Auto-accepted',
  },
  medium: {
    pill: 'border-[#F59E0B]/30 bg-[#F59E0B]/10 text-[#F59E0B]',
    bar: 'bg-[#F59E0B]',
    label: 'Verify plate',
  },
  low: {
    pill: 'border-[#EF4444]/30 bg-[#EF4444]/10 text-[#EF4444]',
    bar: 'bg-[#EF4444]',
    label: 'Review',
  },
};

/** High-contrast plate render used when no real crop exists. */
function PlateSurface({ text }: { text: string }) {
  return (
    <span className="flex h-full w-full items-center justify-center rounded-[3px] border border-black/20 bg-[#E9EEF1] px-1">
      <span className="truncate font-mono text-[10px] font-bold tracking-[0.06em] text-[#0B1215]">
        {text || '—'}
      </span>
    </span>
  );
}

function CropThumb({
  eventId,
  plate,
  confidence,
}: {
  eventId?: number | null;
  plate: string;
  confidence: number;
}) {
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const tier = tierOf(confidence);

  React.useEffect(() => {
    if (!eventId) return;
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);
    setUrl(null);
    void apiBlob(`/api/cctv-events/${eventId}/evidence/plate`)
      .then((blob) => {
        if (!active || !blob) {
          if (active) setFailed(true);
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [eventId]);

  return (
    <div
      className={`relative h-10 w-full overflow-hidden rounded-[4px] border ${
        tier === 'low' ? 'border-[#EF4444]/40' : 'border-white/[0.08]'
      } bg-[#0B1215]`}
    >
      {url && !failed ? (
        <img src={url} alt={`Plate crop ${plate}`} className="h-full w-full object-cover" />
      ) : eventId && !failed ? (
        <span className="flex h-full w-full animate-pulse bg-[#162228]" aria-hidden="true" />
      ) : (
        <PlateSurface text={plate} />
      )}
      <span className={`absolute inset-y-0 left-0 w-[2px] ${TIER_STYLES[tier].bar}`} aria-hidden="true" />
    </div>
  );
}

/**
 * Live ROI crops from FastALPR, newest first.
 *
 * - >= 90%: cyan, auto-accepted.
 * - 75–89%: amber, with an inline correction input (Enter commits).
 * - < 75%: coral, flagged for review.
 */
export function RoiPlateStrip({
  detections,
  title = 'Live ROI plate crops',
  className = '',
}: {
  detections: RoiDetection[];
  title?: string;
  className?: string;
}) {
  const { notify } = useToast();
  const [editingId, setEditingId] = React.useState<string | number | null>(null);
  const [draft, setDraft] = React.useState('');
  const [busyId, setBusyId] = React.useState<string | number | null>(null);
  const [edits, setEdits] = React.useState<Record<string, string>>({});
  const groups = React.useMemo(() => groupDetections(detections), [detections]);

  const commit = async (row: RoiDetection) => {
    const next = draft.trim().toUpperCase();
    if (!next) return;
    setBusyId(row.id);
    try {
      if (row.cropEventId) {
        const res = await apiRequest<{ event: { plateText: string } }>(
          `/api/cctv-events/${row.cropEventId}/plate`,
          { method: 'PATCH', body: { plateText: next } }
        );
        setEdits((prev) => ({ ...prev, [String(row.id)]: res.event.plateText }));
      } else {
        setEdits((prev) => ({ ...prev, [String(row.id)]: next }));
      }
      setEditingId(null);
      setDraft('');
      notify(`Plate corrected to ${next}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to correct this plate.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      className={`rounded-xl border border-white/[0.07] bg-[#111A1E] px-3 py-3 sm:px-4 ${className}`}
      aria-label={title}
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ScanLine className="h-3.5 w-3.5 text-[#1CD4C6]" aria-hidden="true" />
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#8B9BA3]">
            {title}
          </h3>
          <span className="obs-mono rounded border border-white/[0.07] bg-[#162228] px-1.5 py-0.5 text-[9px] tabular-nums text-[#8B9BA3]">
            {detections.length}
          </span>
        </div>
        <div className="flex items-center gap-2.5 text-[9px] text-[#5C6D75]">
          <span className="inline-flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#1CD4C6]" aria-hidden="true" /> ≥90%
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" aria-hidden="true" /> 75–89%
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#EF4444]" aria-hidden="true" /> &lt;75%
          </span>
        </div>
      </div>

      {detections.length === 0 ? (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-white/[0.07] py-5 text-[11px] text-[#5C6D75]">
          <ScanLine className="h-3.5 w-3.5" aria-hidden="true" />
          ROI crops appear here as soon as the pipeline reads a plate.
        </div>
      ) : (
        <div className="obs-scroll flex gap-2 overflow-x-auto pb-1">
          {groups.map((group) => {
            const row = group.latest;
            const tier = tierOf(row.confidence);
            const styles = TIER_STYLES[tier];
            const plateText = edits[String(row.id)] ?? row.plateText;
            const pct = pctOf(row.confidence);
            const editing = editingId === row.id;
            const time = new Date(row.timestamp);
            const timeLabel = Number.isNaN(time.getTime())
              ? '—'
              : time.toLocaleTimeString('en-IN', { hour12: false });

            return (
              <div
                key={row.id}
                className="w-[172px] shrink-0 overflow-hidden rounded-lg border border-white/[0.05] bg-[#162228]/60 p-2"
              >
                <CropThumb
                  eventId={group.cropEventId}
                  plate={plateText}
                  confidence={row.confidence}
                />

                <div className="mt-1.5 flex items-center justify-between gap-1">
                  <span className="flex min-w-0 items-center gap-1">
                    <PlateBadge plate={plateText || '—'} size="sm" showCopy={false} />
                    {group.count > 1 && (
                      <span
                        className="obs-mono shrink-0 rounded border border-white/[0.08] bg-[#0B1215] px-1 py-0.5 text-[9px] font-semibold tabular-nums text-[#8B9BA3]"
                        title={`${group.count} reads of this plate in a row`}
                      >
                        ×{group.count}
                      </span>
                    )}
                  </span>
                  <span className="obs-mono shrink-0 text-[9px] tabular-nums text-[#5C6D75]">
                    {timeLabel}
                  </span>
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-1">
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-semibold tabular-nums ${styles.pill}`}
                    title={styles.label}
                  >
                    <span className={`h-1 w-1 rounded-full ${styles.bar}`} aria-hidden="true" />
                    {pct}%
                  </span>
                  <div className="flex min-w-0 items-center gap-1">
                    {row.cameraName && (
                      <span
                        className="max-w-[74px] truncate text-[9px] text-[#5C6D75]"
                        title={row.cameraName}
                      >
                        {row.cameraName}
                      </span>
                    )}
                    {tier === 'medium' && !editing && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(row.id);
                          setDraft(plateText);
                        }}
                        aria-label={`Correct plate ${plateText}`}
                        title="Quick correct"
                        className="rounded border border-[#F59E0B]/30 bg-[#F59E0B]/10 p-1 text-[#F59E0B] hover:bg-[#F59E0B]/20 cursor-pointer"
                      >
                        <Pencil className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                </div>

                {tier === 'low' && (
                  <div className="mt-1.5 text-[9px] font-semibold uppercase tracking-[0.08em] text-[#EF4444]">
                    Flagged for review
                  </div>
                )}

                {editing && (
                  <form
                    className="mt-1.5 flex items-center gap-1"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void commit(row);
                    }}
                  >
                    <input
                      autoFocus
                      value={draft}
                      onChange={(event) => setDraft(event.target.value.toUpperCase())}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          setEditingId(null);
                          setDraft('');
                        }
                      }}
                      aria-label="Corrected plate text"
                      className="obs-mono h-6 w-full min-w-0 rounded border border-[#F59E0B]/40 bg-[#0B1215] px-1.5 text-[10px] text-[#F2F6F8] focus:outline-none focus:border-[#1CD4C6]"
                    />
                    <button
                      type="submit"
                      disabled={busyId === row.id}
                      aria-label="Commit correction"
                      className="shrink-0 rounded border border-[#1CD4C6]/40 bg-[#1CD4C6]/10 p-1 text-[#1CD4C6] disabled:opacity-50 cursor-pointer"
                    >
                      <Check className="h-3 w-3" />
                    </button>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default RoiPlateStrip;
