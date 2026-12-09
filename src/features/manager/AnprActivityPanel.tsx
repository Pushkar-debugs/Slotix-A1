import React from 'react';
import { ArrowDownLeft, ArrowUpRight, Camera, Check, Pencil, RefreshCw, ScanLine, X } from 'lucide-react';
import { apiBlob, apiRequest } from '../../services/api';
import { EmptyState, PanelCard, StatusPill } from '../../components/ui/SlotixUI';
import { formatRelativeTime } from '../../utils/format';
import { useToast } from '../../components/Toast';

interface AnprEvent {
  id: number;
  plateText: string;
  eventType: string;
  confidence: number;
  eventTimestamp: string;
  cameraName: string;
  locationName: string;
  cameraDirection: string | null;
  matchStatus: string | null;
  reviewStatus: string;
  sessionId: number | null;
  matchedBookingRef: string | null;
  requiresReview: boolean;
  vehicleImageRef: string | null;
  plateImageRef: string | null;
  confidenceLabel: string | null;
  engine?: string | null;
}

/**
 * Dashboard metrics computed only from real ANPR events returned by the API.
 * No fabricated counts are shown.
 */
function EventMetrics({ events }: { events: AnprEvent[] }) {
  const plates = events.filter((e) => e.plateText && e.plateText.trim().length > 0);
  const entries = events.filter((e) => e.eventType === 'vehicle_entry').length;
  const exits = events.filter((e) => e.eventType === 'vehicle_exit').length;
  const plateDrives = events.filter((e) => e.eventType === 'plate_read').length;
  const lowConfidence = plates.filter((e) => (e.confidence ?? 0) < 0.85).length;
  return { entries, exits, plateDrives, lowConfidence, plates: plates.length, totalEvents: events.length };
}

const REFRESH_MS = 1_500;
const SSE_POLL_MS = 400;

function MatchBadge({ status }: { status: string | null }) {
  const map: Record<string, { label: string; tone: 'emerald' | 'amber' | 'rose' | 'neutral' | 'accent' }> = {
    session_open: { label: 'Session opened', tone: 'emerald' },
    session_closed: { label: 'Session closed', tone: 'emerald' },
    booking_matched: { label: 'Booking matched', tone: 'accent' },
    needs_direction: { label: 'Set camera direction', tone: 'amber' },
    unmatched: { label: 'Unmatched', tone: 'neutral' },
  };
  const entry = map[status || 'unmatched'] ?? map.unmatched;
  return <StatusPill tone={entry.tone}>{entry.label}</StatusPill>;
}

function EvidenceThumb({ eventId, alt, plate }: { eventId: number; alt: string; plate?: boolean }) {
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    const kind = plate ? 'plate' : 'vehicle';
    void apiBlob(`/api/cctv-events/${eventId}/evidence/${kind}`).then((blob) => {
      if (!active || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [eventId, plate]);

  if (failed) {
    return (
      <div className="flex h-11 w-16 shrink-0 items-center justify-center rounded-md border border-rose-500/25 bg-rose-500/5">
        <X className="h-4 w-4 text-rose-300/70" />
      </div>
    );
  }
  if (!url) {
    return (
      <div className="flex h-11 w-16 shrink-0 items-center justify-center rounded-md border border-[#222A2E] bg-[#111518]">
        <ScanLine className="h-4 w-4 text-[#32383B]" />
      </div>
    );
  }
  return (
    <img
      src={url}
      alt={alt}
      className="h-11 w-16 shrink-0 rounded-md border border-[#222A2E] object-cover"
    />
  );
}

/** A single SSE push of a new plate read. */
interface SseEvent {
  id: number;
  plateText: string;
  confidence: number;
  eventType: string;
  eventTimestamp: string;
  cameraId: number;
}

/** A bare event enough to prepend to the list. */
function minimalEventFromSse(raw: SseEvent, name: string, location: string): AnprEvent {
  return {
    id: raw.id,
    plateText: raw.plateText,
    eventType: raw.eventType,
    confidence: raw.confidence,
    eventTimestamp: raw.eventTimestamp,
    cameraName: name,
    locationName: location,
    cameraDirection: null,
    matchStatus: 'unmatched',
    reviewStatus: raw.confidence >= 0.85 ? 'confirmed' : 'pending',
    sessionId: null,
    matchedBookingRef: null,
    requiresReview: raw.confidence < 0.85,
    vehicleImageRef: null,
    plateImageRef: null,
    confidenceLabel: `${Math.round(raw.confidence * 100)}%`,
    engine: 'fast-alpr',
  };
}

/**
 * Real-time ANPR activity for the manager's assigned facilities.
 * Refreshes automatically (and immediately when the tab becomes visible), with
 * no manual reload required. Events are scoped server-side by facility.
 */
export function AnprActivityPanel({ onOpenSection }: { onOpenSection?: () => void }) {
  const { notify } = useToast();
  const [events, setEvents] = React.useState<AnprEvent[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [busyId, setBusyId] = React.useState<number | null>(null);
  const [editingId, setEditingId] = React.useState<number | null>(null);
  const [editValue, setEditValue] = React.useState('');
  const [lastUpdated, setLastUpdated] = React.useState<number | null>(null);
  const [search, setSearch] = React.useState('');
  const [dateFilter, setDateFilter] = React.useState('all');
  const [activeCameras, setActiveCameras] = React.useState(0);
  const seenIds = React.useRef<Set<number>>(new Set());
  const [freshIds, setFreshIds] = React.useState<number[]>([]);
  const [sseMode, setSseMode] = React.useState<'none' | 'connecting' | 'open'>('none');
  const sseCleanupRef = React.useRef<(() => void) | null>(null);

  const load = React.useCallback(async () => {
    let eventsRes: { events: AnprEvent[] } | null = null;
    let camerasRes: { cameras: Array<{ id: number; enabled: boolean; status: string; name: string; locationName: string }> } | null = null;
    try {
      eventsRes = await apiRequest<{ events: AnprEvent[] }>('/api/cctv-events?limit=40');
      camerasRes = await apiRequest<{ cameras: Array<{ id: number; enabled: boolean; status: string; name: string; locationName: string }> }>('/api/cameras?limit=100');
    } catch (err) {
      // Keep showing events if one request fails; never fabricate camera counts.
      if (!eventsRes) setError(err instanceof Error ? err.message : 'Unable to load ANPR activity.');
    }

    const incoming = eventsRes?.events ?? [];
    if (incoming.length > 0) {
      const firstLoad = seenIds.current.size === 0;
      const added = incoming.filter((event) => !seenIds.current.has(event.id));
      for (const event of incoming) seenIds.current.add(event.id);
      if (!firstLoad && added.length > 0) {
        setFreshIds(added.map((event) => event.id));
        const newest = added[0];
        if (newest.matchStatus === 'session_open') {
          notify(
            `${newest.plateText || 'Vehicle'} matched booking ${newest.matchedBookingRef ?? ''}. Slot marked occupied.`.trim(),
            'success'
          );
        } else if (newest.matchStatus === 'session_closed') {
          notify(
            `${newest.plateText || 'Vehicle'} exit matched. Session closed and slot released.`,
            'success'
          );
        } else {
          notify(`New plate detected: ${newest.plateText || 'unknown'}`, 'success');
        }
        window.setTimeout(() => setFreshIds([]), 3_000);
      }
    }

    setEvents(incoming);
    setActiveCameras((camerasRes?.cameras ?? []).filter((c) => c.enabled && (c.status === 'online' || c.status === 'enabled')).length);
    setError('');
    setLastUpdated(Date.now());
    setLoading(false);
  }, [notify]);

  /** Subscribe to the live plate feed once the base data is in place. */
  const startSse = React.useCallback(() => {
    if (sseMode !== 'none') return;
    setSseMode('connecting');
    let cancelled = false;

    // Build a once-off subscription on the window so the stream can be closed
    // cleanly when the panel unmounts.
    const source = new globalThis.EventSource('/api/anpr/worker/scans/stream');
    source.onopen = () => {
      if (!cancelled) setSseMode('open');
    };
    source.onmessage = (event) => {
      if (cancelled) return;
      try {
        const raw: SseEvent = JSON.parse(event.data);
        const cameraName = camerasRes?.cameras.find((c) => c.id === raw.cameraId)?.name ?? `Camera ${raw.cameraId}`;
        const locationName = camerasRes?.cameras.find((c) => c.id === raw.cameraId)?.locationName ?? 'Facility';
        const added = minimalEventFromSse(raw, cameraName, locationName);
        if (!seenIds.current.has(added.id)) {
          seenIds.current.add(added.id);
          setEvents((prev) => [added, ...prev].slice(0, 100));
          setFreshIds((prev) => (prev.includes(added.id) ? prev : [added.id]));
          notify(`New plate detected: ${added.plateText || 'unknown'}`, 'success');
          window.setTimeout(() => setFreshIds([]), 3_000);
        }
      } catch {
        // ignore malformed pushes
      }
    };
    source.onerror = () => {
      if (!cancelled) {
        setSseMode('none');
        source.close();
      }
    };

    // Keep a reference so the poll fallback can reuse camera names.
    let camerasRes: { cameras: Array<{ id: number; enabled: boolean; status: string; name: string; locationName: string }> } | null = null;
    void apiRequest<{ cameras: Array<{ id: number; enabled: boolean; status: string; name: string; locationName: string }> }>('/api/cameras?limit=100')
      .then((res) => { camerasRes = res; })
      .catch(() => undefined);

    const cleanup = () => {
      cancelled = true;
      try { source.close(); } catch { /* already closed */ }
      setSseMode('none');
    };
    sseCleanupRef.current = cleanup;
    return cleanup;
  }, [sseMode]);

  React.useEffect(() => {
    void load();

    const sse = startSse();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && sseMode === 'none') void load();
    }, sseMode === 'none' ? REFRESH_MS : REFRESH_MS);

    // When SSE is unavailable, poll the lightweight tail endpoint quickly so
    // new plates show up within a few hundred milliseconds instead of 1.5 s.
    const sseTimer = sseMode === 'none'
      ? window.setInterval(() => {
          if (document.visibilityState !== 'visible') return;
          void load();
        }, SSE_POLL_MS)
      : null;

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        if (sseMode === 'none') void load();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      if (sseTimer) window.clearInterval(sseTimer);
      document.removeEventListener('visibilitychange', onVisible);
      if (sseCleanupRef.current) sseCleanupRef.current();
    };
  }, [load, startSse, sseMode]);

  const review = async (id: number, status: 'confirmed' | 'dismissed') => {
    setBusyId(id);
    try {
      await apiRequest(`/api/cctv-events/${id}/review`, {
        method: 'PATCH',
        body: { reviewStatus: status, reviewNotes: `Manager ${status} from dashboard` },
      });
      setEvents((prev) =>
        prev.map((event) =>
          event.id === id ? { ...event, reviewStatus: status, requiresReview: false } : event
        )
      );
      notify(`Detection ${status}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to review detection.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const savePlate = async (id: number) => {
    setBusyId(id);
    try {
      const result = await apiRequest<{ event: { plateText: string } }>(
        `/api/cctv-events/${id}/plate`,
        { method: 'PATCH', body: { plateText: editValue } }
      );
      setEvents((prev) =>
        prev.map((event) =>
          event.id === id
            ? { ...event, plateText: result.event.plateText, reviewStatus: 'confirmed', requiresReview: false }
            : event
        )
      );
      setEditingId(null);
      setEditValue('');
      notify('Plate corrected.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to correct the plate.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const filtered = search.trim()
    ? events.filter((e) => e.plateText.toUpperCase().includes(search.trim().toUpperCase()))
    : events;
  const metrics = EventMetrics({ events: filtered });
  const plates = filtered.filter((e) => e.plateText && e.plateText.trim().length > 0).length;
  const pending = events.filter((event) => event.requiresReview).length;
  const entries = metrics.entries;
  const exits = metrics.exits;

  return (
    <PanelCard
      title="ANPR activity"
      subtitle={sseMode === 'open' ? 'Live feed open' : 'Live plate detections across your assigned facilities'}
      icon={Camera}
      action={
        <div className="flex items-center gap-2">
          <span className="slotix-live-pill">{sseMode === 'open' ? 'SSE live' : 'Auto-refresh'}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-md border border-[#32383B] bg-[#111A1E] px-2 py-1 text-[10px] font-semibold text-[#DCE6E9] hover:border-[#1CD4C6]"
          >
            <RefreshCw className="h-2.5 w-2.5" /> Refresh
          </button>
        </div>
      }
    >
      <div className="mb-3 grid grid-cols-4 gap-2">
        <div className="rounded-lg border border-[#222A2E] bg-[#162228]/70 px-2.5 py-2">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.1em] text-[#5C6D75]">Active Cameras</div>
          <div className="mt-0.5 font-mono text-base font-bold text-[#F2F6F8]">{activeCameras}</div>
        </div>
        <div className="rounded-lg border border-[#222A2E] bg-[#162228]/70 px-2.5 py-2">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.1em] text-[#5C6D75]">Vehicles Detected</div>
          <div className="mt-0.5 font-mono text-base font-bold text-emerald-300">{metrics.plateDrives}</div>
        </div>
        <div className="rounded-lg border border-[#222A2E] bg-[#162228]/70 px-2.5 py-2">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.1em] text-[#5C6D75]">Recognized Plates</div>
          <div className="mt-0.5 font-mono text-base font-bold text-sky-300">{metrics.plates}</div>
        </div>
        <div className="rounded-lg border border-[#222A2E] bg-[#162228]/70 px-2.5 py-2">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.1em] text-[#5C6D75]">Low Confidence</div>
          <div className={`mt-0.5 font-mono text-base font-bold ${metrics.lowConfidence > 0 ? 'text-amber-300' : 'text-[#F2F6F8]'}`}>
            {metrics.lowConfidence}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-14 animate-pulse rounded-lg bg-[#162228]" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 text-[11px] text-amber-200/90">
          {error}
        </div>
      ) : events.length === 0 ? (
        <EmptyState
          icon={ScanLine}
          title="No detections yet"
          message="Plate reads appear here automatically once an RTSP camera is scanning. Add a camera in the RTSP Cameras panel to start detection."
        />
      ) : (
        <ul className="divide-y divide-[#222A2E]/80">
          {events.map((event) => (
            <li key={event.id} className={`flex items-center gap-3 py-2.5 first:pt-0 last:pb-0 ${freshIds.includes(event.id) ? 'rounded-md bg-emerald-500/10 pl-1.5' : ''}`}>
              {event.vehicleImageRef ? (
                <EvidenceThumb eventId={event.id} alt={`Vehicle for ${event.plateText}`} />
              ) : (
                <div className="flex h-11 w-16 shrink-0 items-center justify-center rounded-md border border-[#222A2E] bg-[#111518]">
                  <ScanLine className="h-4 w-4 text-[#32383B]" />
                </div>
              )}
              {event.plateImageRef && (
                <EvidenceThumb eventId={event.id} alt={`Plate crop for ${event.plateText}`} plate />
              )}

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs font-bold tracking-wide text-[#F2F6F8]">
                    {event.plateText || '—'}
                  </span>
                  {event.eventType === 'vehicle_entry' ? (
                    <span className="inline-flex items-center gap-0.5 text-[9.5px] font-semibold text-emerald-300">
                      <ArrowDownLeft className="h-2.5 w-2.5" /> ENTRY
                    </span>
                  ) : event.eventType === 'vehicle_exit' ? (
                    <span className="inline-flex items-center gap-0.5 text-[9.5px] font-semibold text-sky-300">
                      <ArrowUpRight className="h-2.5 w-2.5" /> EXIT
                    </span>
                  ) : (
                    <span className="text-[9.5px] font-semibold text-[#8B9BA3]">PLATE</span>
                  )}
                  <MatchBadge status={event.matchStatus} />
                  {event.engine ? (
                    <span className="inline-flex items-center gap-0.5 rounded-full border border-[#222A2E] bg-[#111A1E] px-1.5 py-0.5 text-[8.5px] font-semibold uppercase tracking-wider text-[#5C6D75]">
                      {event.engine === 'fast-alpr' ? 'fast-alpr' : 'local'}
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[#5C6D75]">
                  {event.confidenceLabel ? event.confidenceLabel + ' · ' : ''}
                  {event.cameraName} · {event.locationName} · {event.cameraDirection || 'both'} · {formatRelativeTime(event.eventTimestamp)}
                  {event.engine ? ' · ' + (event.engine === 'fast-alpr' ? 'fast-alpr' : 'local') : ''}
                </div>
                {editingId === event.id && (
                  <div className="mt-1 flex items-center gap-1">
                    <input
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value.toUpperCase())}
                      placeholder="MH12AB1234"
                      className="h-6 w-32 rounded border border-[#32383B] bg-[#0B1215] px-1.5 font-mono text-[10px] text-[#F2F6F8]"
                    />
                    <button
                      type="button"
                      onClick={() => void savePlate(event.id)}
                      disabled={busyId === event.id}
                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300 disabled:opacity-50"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => { setEditingId(null); setEditValue(''); }}
                      className="rounded border border-[#32383B] bg-[#111A1E] px-1.5 py-0.5 text-[9px] text-[#B7C4C9]"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => { setEditingId(event.id); setEditValue(event.plateText || ''); }}
                title="Correct the plate"
                className="shrink-0 rounded border border-[#32383B] bg-[#111A1E] p-1 text-[#B7C4C9] hover:border-[#1CD4C6]"
              >
                <Pencil className="h-3 w-3" />
              </button>

              {event.requiresReview ? (
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={() => void review(event.id, 'confirmed')}
                    disabled={busyId === event.id}
                    title="Confirm detection"
                    className="rounded border border-emerald-500/30 bg-emerald-500/10 p-1 text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    <Check className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void review(event.id, 'dismissed')}
                    disabled={busyId === event.id}
                    title="Dismiss detection"
                    className="rounded border border-[#32383B] bg-[#111A1E] p-1 text-[#B7C4C9] hover:bg-[#222A2E] disabled:opacity-50"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <span className="shrink-0 text-[9.5px] font-semibold capitalize text-[#5C6D75]">
                  {event.reviewStatus}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#222A2E] pt-2.5">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[9.5px] text-[#5C6D75]">
            {lastUpdated ? `updated ${formatRelativeTime(new Date(lastUpdated).toISOString())}` : 'waiting for data'}
          </span>
          {events.length > 0 ? (
            <span className="text-[9.5px] text-[#5C6D75]">{events.length} total</span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search plate…"
            className="h-7 w-28 rounded-md border border-[#32383B] bg-[#0B1215] px-2 text-[10px] text-[#F2F6F8] placeholder:text-[#5C6D75]"
          />
          <select
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="h-7 rounded-md border border-[#32383B] bg-[#0B1215] px-2 text-[10px] text-[#F2F6F8]"
          >
            <option value="all">All dates</option>
            <option value="today">Today</option>
            <option value="24h">Last 24h</option>
          </select>
          {onOpenSection && (
            <button
              type="button"
              onClick={onOpenSection}
              className="text-[10.5px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4]"
            >
              Open camera console →
            </button>
          )}
        </div>
      </div>
    </PanelCard>
  );
}
