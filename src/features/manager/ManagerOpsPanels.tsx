import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  GitMerge,
  LifeBuoy,
  RefreshCw,
  ShieldAlert,
  Star,
  SlidersHorizontal,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useToast } from '../../components/Toast';
import { ActionButton, SectionHeader, SurfaceCard, StatTile, MiniStat } from '../../components/ui/SlotixUI';
import { LiveOperationsClock } from '../dashboards/LiveOperationsClock';
import { formatDateTime } from '../../utils/format';

export interface ManagerLocationOption {
  id: number;
  code: string;
  name: string;
}

const inputClass =
  'w-full rounded-lg border border-[#32383B] bg-[#111A1E] px-3 py-2 text-xs text-[#F2F6F8] outline-none focus:border-[#1CD4C6]';

const STATUS_STYLES: Record<string, string> = {
  open: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  in_review: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  investigating: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  resolved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  approved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  closed: 'bg-[#162228] text-[#8B9BA3] border-[#32383B]',
  rejected: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
};

function StatusChip({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold capitalize ${
        STATUS_STYLES[status] || STATUS_STYLES.closed
      }`}
    >
      {status.replace('_', ' ')}
    </span>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-[#222A2E] bg-[#111A1E] p-5 text-xs text-[#8B9BA3]">
      {text}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Overstay monitoring
// ---------------------------------------------------------------------------

interface OverstayRow {
  id: number;
  locationId: number;
  locationName: string;
  slotCode: string;
  zoneName: string;
  floor: string;
  plateNumber: string;
  vehicleLabel: string;
  customerName: string;
  customerEmail: string;
  entryTime: string;
  expectedExitTime: string;
  overstayMinutes: number;
}

export function ManagerOverstayPanel(_props: { locations: ManagerLocationOption[] }) {
  const { notify } = useToast();
  const [rows, setRows] = useState<OverstayRow[]>([]);
  const [context, setContext] = useState({ activeSessions: 0, facilityCount: 0, graceMinutes: 15 });
  const [loading, setLoading] = useState(true);
  const [locationFilter, setLocationFilter] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const liveRef = useRef<number | null>(null);

  // Live summary derived from the ticking clock. The per-row overstay column,
  // the summary tiles, and the overstaying-vehicles count all reflect the
  // current live time rather than staying frozen at the server snapshot.
  const liveSummary = (() => {
    let count = 0;
    let totalSec = 0;
    let worstSec = 0;
    for (const row of rows) {
      const diffSec = Math.floor((now - new Date(row.expectedExitTime).getTime()) / 1000);
      const overstaySec = Math.max(0, diffSec - 15 * 60);
      if (overstaySec > 0) {
        count += 1;
        totalSec += overstaySec;
        if (overstaySec > worstSec) worstSec = overstaySec;
      }
    }
    return { count, totalSec, worstSec };
  })();

  // Single shared one-second interval for the clock and every derived figure.
  // It is cleared on unmount, and re-syncs immediately when the tab becomes
  // visible again so a backgrounded tab never shows a stale clock.
  useEffect(() => {
    liveRef.current = window.setInterval(() => setNow(Date.now()), 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (liveRef.current) {
        window.clearInterval(liveRef.current);
        liveRef.current = null;
      }
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{
        overstays: OverstayRow[];
        graceMinutes?: number;
        summary?: { activeSessions?: number; facilityCount?: number };
      }>('/api/manager/ops/overstay');
      setRows(res.overstays);
      setContext({
        activeSessions: res.summary?.activeSessions ?? res.overstays.length,
        facilityCount: res.summary?.facilityCount ?? 0,
        graceMinutes: res.graceMinutes ?? 15,
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load overstay data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const worstLive =
    liveSummary.worstSec > 0
      ? liveSummary.worstSec % 60 > 0
        ? `${Math.floor(liveSummary.worstSec / 60)}m ${liveSummary.worstSec % 60}s`
        : `${Math.floor(liveSummary.worstSec / 60)} min`
      : '0 min';
  const totalLive =
    liveSummary.totalSec > 0
      ? liveSummary.totalSec % 60 > 0
        ? `${Math.floor(liveSummary.totalSec / 3600)}h ${Math.floor((liveSummary.totalSec % 3600) / 60)}m ${liveSummary.totalSec % 60}s`
        : liveSummary.totalSec >= 3600
          ? `${Math.floor(liveSummary.totalSec / 3600)}h ${Math.floor((liveSummary.totalSec % 3600) / 60)}m`
          : `${Math.floor(liveSummary.totalSec / 60)} min`
      : '0 min';

  const locations = Array.from(
    new Map(rows.map((row) => [row.locationId, row.locationName])).entries()
  );
  const visible = locationFilter
    ? rows.filter((row) => String(row.locationId) === locationFilter)
    : rows;

  return (
    <div className="space-y-4">
      <SectionHeader
        subtitle="Active sessions whose elapsed time exceeds their permitted parking duration (15 minute grace)."
        action={
          <ActionButton size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </ActionButton>
        }
      />

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <LiveOperationsClock
            nowMs={now}
            overstayCount={liveSummary.count}
            activeSessions={context.activeSessions}
            facilityCount={context.facilityCount}
            graceMinutes={context.graceMinutes}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <StatTile label="Overstaying vehicles" value={liveSummary.count} accent="rose" />
          <StatTile label="Worst overstay" value={worstLive} accent="amber" />
          <StatTile label="Total overstay time" value={totalLive} />
          <StatTile
            label="Active sessions"
            value={context.activeSessions}
            sublabel={`${context.facilityCount} facilit${context.facilityCount === 1 ? 'y' : 'ies'} in scope`}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MiniStat
          label="Overstay rate"
          value={
            context.activeSessions > 0
              ? `${Math.round((liveSummary.count / context.activeSessions) * 100)}%`
              : '0%'
          }
          tone={liveSummary.count > 0 ? 'rose' : 'emerald'}
          hint="of active sessions"
        />
        <MiniStat
          label="Within grace"
          value={Math.max(0, context.activeSessions - liveSummary.count)}
          tone="emerald"
          hint="vehicles still compliant"
        />
        <MiniStat
          label="Facilities"
          value={context.facilityCount}
          hint="assigned to you"
        />
        <MiniStat
          label="Grace window"
          value={`${context.graceMinutes} min`}
          hint="configured tolerance"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SlidersHorizontal className="w-4 h-4 text-[#8B9BA3]" />
        <select
          className={`${inputClass} max-w-xs`}
          value={locationFilter}
          onChange={(e) => setLocationFilter(e.target.value)}
        >
          <option value="">All assigned facilities</option>
          {locations.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </div>

      {visible.length === 0 ? (
        <EmptyState
          text={
            loading
              ? 'Loading active parking sessions…'
              : 'No vehicles are overstaying right now. This list updates automatically from live session timestamps.'
          }
        />
      ) : (
        <SurfaceCard className="slotix-panel overflow-x-auto">
          <table className="w-full text-xs min-w-[860px]">
            <thead className="text-[#8B9BA3] border-b border-[#222A2E]">
              <tr>
                <th className="text-left p-3 font-medium">Vehicle</th>
                <th className="text-left p-3 font-medium">Slot</th>
                <th className="text-left p-3 font-medium">Facility</th>
                <th className="text-left p-3 font-medium">Entry</th>
                <th className="text-left p-3 font-medium">Permitted exit</th>
                <th className="text-right p-3 font-medium">Overstay</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr
                  key={row.id}
                  className="border-b border-[#162228] bg-rose-500/[0.04] hover:bg-rose-500/[0.08]"
                >
                  <td className="p-3">
                    <div className="font-mono font-semibold text-[#F2F6F8]">{row.plateNumber}</div>
                    <div className="text-[11px] text-[#8B9BA3]">
                      {row.vehicleLabel} · {row.customerName}
                    </div>
                  </td>
                  <td className="p-3 text-[#DCE6E9]">
                    {row.slotCode}
                    <div className="text-[11px] text-[#8B9BA3]">
                      {row.zoneName} · {row.floor}
                    </div>
                  </td>
                  <td className="p-3 text-[#DCE6E9]">{row.locationName}</td>
                  <td className="p-3 text-[#8B9BA3]">{formatDateTime(row.entryTime)}</td>
                  <td className="p-3 text-amber-300">{formatDateTime(row.expectedExitTime)}</td>
                  <td className="p-3 text-right">
                    <span className="inline-flex items-center gap-1 font-mono font-bold text-rose-300">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {formatOverstay(row, now)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </SurfaceCard>
      )}

    </div>
  );
}

function formatOverstay(row: OverstayRow, nowMs: number): string {
  const now = new Date(nowMs);
  const expectedExitTime = new Date(row.expectedExitTime);
  const diffSeconds = Math.floor((now.getTime() - expectedExitTime.getTime()) / 1000);
  const liveSecondsPastGrace = Math.max(0, diffSeconds - 15 * 60);
  if (liveSecondsPastGrace === 0) return '0 min';
  const m = Math.floor(liveSecondsPastGrace / 60);
  const s = liveSecondsPastGrace % 60;
  return s > 0 ? `${m}m ${s}s` : `${m} min`;
}

// ---------------------------------------------------------------------------
// Occupancy mismatches & slot conflicts
// ---------------------------------------------------------------------------

interface MismatchRow {
  type: 'session_without_occupied_slot' | 'occupied_without_session';
  slotId: number;
  slotCode: string;
  locationId: number;
  locationName: string;
  zoneName: string;
  floor: string;
  slotStatus: string;
  sessionId: number | null;
  bookingRef: string | null;
  plateNumber: string | null;
  customerName: string | null;
  entryTime: string | null;
  detail: string;
}

interface VerificationRow {
  id: number;
  slotCode: string;
  observedPlate: string | null;
  status: string;
  notes: string | null;
  verifierName: string | null;
  createdAt: string;
}

interface ConflictRow {
  slotId: number;
  slotCode: string;
  locationName: string;
  bookingIdA: number;
  bookingIdB: number;
  bookingRefA: string;
  bookingRefB: string;
  plateA: string;
  plateB: string;
  customerA: string;
  customerB: string;
  startA: string;
  endA: string;
  startB: string;
  endB: string;
  statusA: string;
  statusB: string;
  overlapMinutes: number;
}

interface ConflictHistoryRow {
  id: number;
  slotCode: string;
  resolutionNotes: string;
  resolverName: string | null;
  resolvedAt: string;
}

export function ManagerConflictsPanel(_props: { locations: ManagerLocationOption[] }) {
  const { notify } = useToast();
  const [mismatches, setMismatches] = useState<MismatchRow[]>([]);
  const [verifications, setVerifications] = useState<VerificationRow[]>([]);
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);
  const [history, setHistory] = useState<ConflictHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [cancelTarget, setCancelTarget] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [occupancyRes, conflictRes] = await Promise.all([
        apiRequest<{ mismatches: MismatchRow[]; history: VerificationRow[] }>(
          '/api/manager/ops/occupancy'
        ),
        apiRequest<{ conflicts: ConflictRow[]; history: ConflictHistoryRow[] }>(
          '/api/manager/ops/conflicts'
        ),
      ]);
      setMismatches(occupancyRes.mismatches);
      setVerifications(occupancyRes.history);
      setConflicts(conflictRes.conflicts);
      setHistory(conflictRes.history);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load conflict data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const verify = async (
    row: MismatchRow,
    status: 'matches' | 'mismatch' | 'corrected',
    applySlotStatus: 'available' | 'occupied' | 'maintenance' | null
  ) => {
    setBusy(`verify-${row.slotId}-${status}`);
    try {
      await apiRequest('/api/manager/ops/occupancy/verify', {
        method: 'POST',
        body: {
          slotId: row.slotId,
          sessionId: row.sessionId,
          observedPlate: row.plateNumber || '',
          status,
          notes: notes[`${row.slotId}-${status}`] || row.detail,
          applySlotStatus,
        },
      });
      notify(`Occupancy for ${row.slotCode} marked ${status}.`, 'success');
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to record verification.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const resolveConflict = async (row: ConflictRow) => {
    const key = `${row.slotId}-${row.bookingIdA}-${row.bookingIdB}`;
    const resolutionNotes = notes[key];
    if (!resolutionNotes || resolutionNotes.trim().length < 5) {
      notify('Add resolution notes (at least 5 characters).', 'error');
      return;
    }
    setBusy(`resolve-${key}`);
    const cancelValue = cancelTarget[key];
    try {
      await apiRequest('/api/manager/ops/conflicts/resolve', {
        method: 'POST',
        body: {
          slotId: row.slotId,
          bookingIdA: row.bookingIdA,
          bookingIdB: row.bookingIdB,
          resolutionNotes,
          cancelBookingId: cancelValue ? Number(cancelValue) : null,
        },
      });
      notify('Conflict resolved and recorded in history.', 'success');
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to resolve conflict.', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <SectionHeader
        subtitle="Mismatches between assigned slots and actual sessions, plus overlapping reservations."
        action={
          <ActionButton size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </ActionButton>
        }
      />

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <ShieldAlert className="w-4 h-4 text-amber-400" />
          Incorrectly occupied slots ({mismatches.length})
        </h2>
        {mismatches.length === 0 ? (
          <EmptyState
            text={
              loading
                ? 'Checking slot occupancy against active sessions…'
                : 'Every recorded slot status matches its active parking session.'
            }
          />
        ) : (
          <div className="grid gap-3">
            {mismatches.map((row) => {
              const key = `${row.slotId}-${row.type}`;
              return (
                <SurfaceCard key={key} className="slotix-panel p-4 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-[#F2F6F8]">{row.slotCode}</span>
                    <span className="text-xs text-[#8B9BA3]">
                      {row.locationName} · {row.zoneName} · {row.floor}
                    </span>
                    <span className="ml-auto rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300">
                      recorded {row.slotStatus}
                    </span>
                  </div>
                  <p className="text-xs text-[#DCE6E9]">{row.detail}</p>
                  {row.plateNumber && (
                    <p className="text-[11px] text-[#8B9BA3]">
                      {row.plateNumber} · {row.customerName} · entered{' '}
                      {formatDateTime(row.entryTime)}
                    </p>
                  )}
                  <input
                    className={inputClass}
                    placeholder="Investigation note"
                    value={notes[key] || ''}
                    onChange={(e) => setNotes({ ...notes, [key]: e.target.value })}
                  />
                  <div className="flex flex-wrap gap-2">
                    <ActionButton
                      size="sm"
                      disabled={busy === `verify-${row.slotId}-corrected`}
                      onClick={() =>
                        void verify(
                          row,
                          'corrected',
                          row.type === 'session_without_occupied_slot' ? 'occupied' : 'available'
                        )
                      }
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Correct slot record
                    </ActionButton>
                    <ActionButton
                      size="sm"
                      variant="secondary"
                      disabled={busy === `verify-${row.slotId}-mismatch`}
                      onClick={() => void verify(row, 'mismatch', null)}
                    >
                      Log as mismatch
                    </ActionButton>
                  </div>
                </SurfaceCard>
              );
            })}
          </div>
        )}
        {verifications.length > 0 && (
          <SurfaceCard className="slotix-panel p-4">
            <h3 className="text-xs font-semibold text-[#DCE6E9] mb-2">Verification activity history</h3>
            <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
              {verifications.map((row) => (
                <li key={row.id} className="text-[11px] text-[#8B9BA3]">
                  <span className="font-mono text-[#1CD4C6]">{row.slotCode}</span> · {row.status} ·
                  observed {row.observedPlate || '—'} · {row.verifierName || 'system'} ·{' '}
                  {formatDateTime(row.createdAt)}
                </li>
              ))}
            </ul>
          </SurfaceCard>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <GitMerge className="w-4 h-4 text-rose-400" />
          Duplicate / overlapping slot assignments ({conflicts.length})
        </h2>
        {conflicts.length === 0 ? (
          <EmptyState
            text={
              loading
                ? 'Scanning reservations for overlaps…'
                : 'No overlapping active reservations were found on the same slot.'
            }
          />
        ) : (
          conflicts.map((row) => {
            const key = `${row.slotId}-${row.bookingIdA}-${row.bookingIdB}`;
            return (
              <SurfaceCard key={key} className="slotix-panel p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-bold text-[#F2F6F8]">{row.slotCode}</span>
                  <span className="text-xs text-[#8B9BA3]">{row.locationName}</span>
                  <span className="ml-auto rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-300">
                    {row.overlapMinutes} min overlap
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2 text-xs">
                  <div className="rounded-lg border border-[#222A2E] bg-[#111A1E] p-2">
                    <div className="font-mono text-[#1CD4C6]">{row.bookingRefA}</div>
                    <div className="text-[#8B9BA3]">
                      {row.plateA} · {row.customerA}
                    </div>
                    <div className="text-[#8B9BA3]">
                      {formatDateTime(row.startA)} → {formatDateTime(row.endA)} · {row.statusA}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[#222A2E] bg-[#111A1E] p-2">
                    <div className="font-mono text-[#1CD4C6]">{row.bookingRefB}</div>
                    <div className="text-[#8B9BA3]">
                      {row.plateB} · {row.customerB}
                    </div>
                    <div className="text-[#8B9BA3]">
                      {formatDateTime(row.startB)} → {formatDateTime(row.endB)} · {row.statusB}
                    </div>
                  </div>
                </div>
                <textarea
                  className={inputClass}
                  rows={2}
                  placeholder="Resolution notes (required)"
                  value={notes[key] || ''}
                  onChange={(e) => setNotes({ ...notes, [key]: e.target.value })}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    className={`${inputClass} max-w-xs`}
                    value={cancelTarget[key] || ''}
                    onChange={(e) => setCancelTarget({ ...cancelTarget, [key]: e.target.value })}
                  >
                    <option value="">Keep both bookings</option>
                    <option value={row.bookingIdA}>Cancel {row.bookingRefA}</option>
                    <option value={row.bookingIdB}>Cancel {row.bookingRefB}</option>
                  </select>
                  <ActionButton
                    size="sm"
                    disabled={busy === `resolve-${key}`}
                    onClick={() => void resolveConflict(row)}
                  >
                    Resolve conflict
                  </ActionButton>
                </div>
              </SurfaceCard>
            );
          })
        )}
        {history.length > 0 && (
          <SurfaceCard className="slotix-panel p-4">
            <h3 className="text-xs font-semibold text-[#DCE6E9] mb-2">Conflict resolution history</h3>
            <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
              {history.map((row) => (
                <li key={row.id} className="text-[11px] text-[#8B9BA3]">
                  <span className="font-mono text-[#1CD4C6]">{row.slotCode}</span> ·{' '}
                  {row.resolutionNotes} · {row.resolverName || 'system'} ·{' '}
                  {formatDateTime(row.resolvedAt)}
                </li>
              ))}
            </ul>
          </SurfaceCard>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Review queues: disputes, modification requests, extensions, support
// ---------------------------------------------------------------------------

interface DisputeQueueRow {
  id: number;
  disputeRef: string;
  bookingRef: string;
  category: string;
  description: string;
  status: string;
  resolutionNotes: string | null;
  customerName: string;
  customerEmail: string;
  locationName: string;
  createdAt: string;
}

interface ModificationQueueRow {
  id: number;
  bookingRef: string;
  status: string;
  requestedStartTime: string;
  requestedEndTime: string;
  currentStart: string;
  currentEnd: string;
  reason: string | null;
  reviewNotes: string | null;
  customerName: string;
  locationName: string;
  createdAt: string;
}

interface ExtensionQueueRow {
  id: number;
  bookingRef: string;
  slotCode: string;
  plateNumber: string;
  additionalMinutes: number;
  status: string;
  previousExpectedExitTime: string;
  newExpectedExitTime: string;
  additionalChargeCents: number;
  decisionReason: string;
  customerName: string;
  locationName: string;
  createdAt: string;
}

interface TicketRow {
  id: number;
  reportRef: string;
  subject: string;
  description: string;
  category: string;
  priority: string;
  status: string;
  resolutionNotes: string | null;
  customerName: string;
  customerEmail: string;
  locationName: string | null;
  bookingRef: string | null;
  createdAt: string;
}

interface TicketMessageRow {
  id: number;
  body: string;
  authorRole: string;
  authorName: string;
  createdAt: string;
}

interface FeedbackQueueRow {
  id: number;
  rating: number;
  comment: string | null;
  adminNotes?: string | null;
  createdAt: string;
  bookingRef?: string;
  customerName?: string;
  locationName?: string;
}

export function ManagerRequestsPanel(_props: { locations: ManagerLocationOption[] }) {
  const { notify } = useToast();
  const [disputes, setDisputes] = useState<DisputeQueueRow[]>([]);
  const [modifications, setModifications] = useState<ModificationQueueRow[]>([]);
  const [extensions, setExtensions] = useState<ExtensionQueueRow[]>([]);
  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [openTicketId, setOpenTicketId] = useState<number | null>(null);
  const [messages, setMessages] = useState<TicketMessageRow[]>([]);
  const [reply, setReply] = useState('');
  const [feedback, setFeedback] = useState<FeedbackQueueRow[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [queueRes, ticketRes, fbRes] = await Promise.all([
        apiRequest<{
          disputes: DisputeQueueRow[];
          modifications: ModificationQueueRow[];
          extensions: ExtensionQueueRow[];
        }>('/api/manager/ops/requests'),
        apiRequest<{ tickets: TicketRow[] }>('/api/manager/ops/support-tickets'),
        apiRequest<{ feedback: FeedbackQueueRow[] }>('/api/manager/ops/feedback'),
      ]);
      setDisputes(queueRes.disputes);
      setModifications(queueRes.modifications);
      setExtensions(queueRes.extensions);
      setTickets(ticketRes.tickets);
      setFeedback(fbRes.feedback || []);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to load review queues.';
      setError(message);
      notify(message, 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateDispute = async (row: DisputeQueueRow, status: string) => {
    setBusy(`dispute-${row.id}`);
    try {
      await apiRequest(`/api/manager/ops/disputes/${row.id}`, {
        method: 'PATCH',
        body: { status, resolutionNotes: notes[`dispute-${row.id}`] || '' },
      });
      notify(`Dispute ${row.disputeRef} updated to ${status}.`, 'success');
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to update dispute.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const reviewModification = async (row: ModificationQueueRow, decision: 'approved' | 'rejected') => {
    setBusy(`mod-${row.id}`);
    try {
      await apiRequest(`/api/manager/ops/modification-requests/${row.id}`, {
        method: 'PATCH',
        body: { decision, reviewNotes: notes[`mod-${row.id}`] || '' },
      });
      notify(`Modification request ${decision}.`, 'success');
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to review request.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const openTicket = async (ticketId: number) => {
    setOpenTicketId(ticketId);
    setMessages([]);
    try {
      const res = await apiRequest<{ messages: TicketMessageRow[] }>(
        `/api/manager/ops/support-tickets/${ticketId}/messages`
      );
      setMessages(res.messages);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load conversation.', 'error');
    }
  };

  const sendReply = async (ticketId: number) => {
    if (reply.trim().length < 2) return;
    setBusy(`ticket-reply-${ticketId}`);
    try {
      await apiRequest(`/api/manager/ops/support-tickets/${ticketId}/messages`, {
        method: 'POST',
        body: { body: reply },
      });
      setReply('');
      await openTicket(ticketId);
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to reply.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const respondFeedback = async (row: FeedbackQueueRow) => {
    setBusy(`feedback-${row.id}`);
    try {
      await apiRequest(`/api/manager/ops/feedback/${row.id}`, {
        method: 'PATCH',
        body: { response: notes[`feedback-${row.id}`] || '' },
      });
      notify('Response saved and the customer was notified.', 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save feedback response.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const updateTicket = async (ticketId: number, status: string) => {
    setBusy(`ticket-${ticketId}`);
    try {
      await apiRequest(`/api/manager/ops/support-tickets/${ticketId}`, {
        method: 'PATCH',
        body: { status, resolutionNotes: notes[`ticket-${ticketId}`] || '' },
      });
      notify(`Ticket marked ${status}.`, 'success');
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to update ticket.', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Booking & support requests"
        subtitle="Disputes, eligible booking modifications, extension decisions and customer support tickets."
        action={
          <ActionButton size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </ActionButton>
        }
      />

      {error && (
        <SurfaceCard className="slotix-panel p-4 border-rose-500/40 space-y-2">
          <p className="text-xs text-rose-200">
            These queues could not be loaded: {error}
          </p>
          <ActionButton size="sm" variant="secondary" onClick={() => void load()}>
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </ActionButton>
        </SurfaceCard>
      )}

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <ShieldAlert className="w-4 h-4 text-amber-400" /> Booking disputes
        </h2>
        {disputes.length === 0 ? (
          <EmptyState text={loading ? 'Loading disputes…' : 'No disputes raised at your facilities.'} />
        ) : (
          disputes.map((row) => (
            <SurfaceCard key={row.id} className="slotix-panel p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] text-[#1CD4C6]">{row.disputeRef}</span>
                <span className="text-xs text-[#DCE6E9]">
                  {row.bookingRef} · {row.locationName}
                </span>
                <StatusChip status={row.status} />
                <span className="ml-auto text-[11px] text-[#8B9BA3]">
                  {formatDateTime(row.createdAt)}
                </span>
              </div>
              <p className="text-xs text-[#8B9BA3]">
                {row.customerName} ({row.customerEmail}) · {row.category.replace(/_/g, ' ')}
              </p>
              <p className="text-xs text-[#DCE6E9]">{row.description}</p>
              {row.resolutionNotes && (
                <p className="text-xs text-emerald-300">Current notes: {row.resolutionNotes}</p>
              )}
              <textarea
                className={inputClass}
                rows={2}
                placeholder="Investigation / resolution notes"
                value={notes[`dispute-${row.id}`] || ''}
                onChange={(e) => setNotes({ ...notes, [`dispute-${row.id}`]: e.target.value })}
              />
              <div className="flex flex-wrap gap-2">
                {['investigating', 'resolved', 'rejected'].map((status) => (
                  <ActionButton
                    key={status}
                    size="sm"
                    variant={status === 'resolved' ? 'primary' : 'secondary'}
                    disabled={busy === `dispute-${row.id}`}
                    onClick={() => void updateDispute(row, status)}
                  >
                    {status === 'investigating' ? 'Mark investigating' : `Mark ${status}`}
                  </ActionButton>
                ))}
              </div>
            </SurfaceCard>
          ))
        )}
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <Clock className="w-4 h-4 text-[#1CD4C6]" /> Booking modification requests
        </h2>
        {modifications.length === 0 ? (
          <EmptyState
            text={loading ? 'Loading requests…' : 'No booking modification requests are waiting.'}
          />
        ) : (
          modifications.map((row) => (
            <SurfaceCard key={row.id} className="slotix-panel p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] text-[#1CD4C6]">{row.bookingRef}</span>
                <span className="text-xs text-[#DCE6E9]">{row.customerName}</span>
                <StatusChip status={row.status} />
                <span className="ml-auto text-[11px] text-[#8B9BA3]">
                  requested {formatDateTime(row.createdAt)}
                </span>
              </div>
              <p className="text-xs text-[#8B9BA3]">
                Current: {formatDateTime(row.currentStart)} → {formatDateTime(row.currentEnd)}
              </p>
              <p className="text-xs text-[#1CD4C6]">
                Requested: {formatDateTime(row.requestedStartTime)} →{' '}
                {formatDateTime(row.requestedEndTime)}
              </p>
              {row.reason && <p className="text-xs text-[#DCE6E9]">Reason: {row.reason}</p>}
              {row.status === 'pending' ? (
                <>
                  <textarea
                    className={inputClass}
                    rows={2}
                    placeholder="Review notes (shared with the customer)"
                    value={notes[`mod-${row.id}`] || ''}
                    onChange={(e) => setNotes({ ...notes, [`mod-${row.id}`]: e.target.value })}
                  />
                  <div className="flex gap-2">
                    <ActionButton
                      size="sm"
                      disabled={busy === `mod-${row.id}`}
                      onClick={() => void reviewModification(row, 'approved')}
                    >
                      Approve & apply
                    </ActionButton>
                    <ActionButton
                      size="sm"
                      variant="danger"
                      disabled={busy === `mod-${row.id}`}
                      onClick={() => void reviewModification(row, 'rejected')}
                    >
                      Reject
                    </ActionButton>
                  </div>
                </>
              ) : (
                row.reviewNotes && (
                  <p className="text-xs text-[#8B9BA3]">Review: {row.reviewNotes}</p>
                )
              )}
            </SurfaceCard>
          ))
        )}
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <AlertTriangle className="w-4 h-4 text-amber-400" /> Extension decisions
        </h2>
        {extensions.length === 0 ? (
          <EmptyState text={loading ? 'Loading extensions…' : 'No extension requests recorded.'} />
        ) : (
          <SurfaceCard className="slotix-panel overflow-x-auto">
            <table className="w-full text-xs min-w-[760px]">
              <thead className="text-[#8B9BA3] border-b border-[#222A2E]">
                <tr>
                  <th className="text-left p-3 font-medium">Booking</th>
                  <th className="text-left p-3 font-medium">Vehicle / slot</th>
                  <th className="text-left p-3 font-medium">Requested</th>
                  <th className="text-left p-3 font-medium">Decision</th>
                  <th className="text-left p-3 font-medium">Reason</th>
                </tr>
              </thead>
              <tbody>
                {extensions.map((row) => (
                  <tr key={row.id} className="border-b border-[#162228]">
                    <td className="p-3 font-mono text-[#1CD4C6]">{row.bookingRef}</td>
                    <td className="p-3 text-[#DCE6E9]">
                      {row.plateNumber}
                      <div className="text-[11px] text-[#8B9BA3]">
                        {row.slotCode} · {row.customerName}
                      </div>
                    </td>
                    <td className="p-3 text-[#DCE6E9]">+{row.additionalMinutes} min</td>
                    <td className="p-3">
                      <StatusChip status={row.status} />
                    </td>
                    <td className="p-3 text-[#8B9BA3] max-w-[280px]">{row.decisionReason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </SurfaceCard>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <LifeBuoy className="w-4 h-4 text-[#1CD4C6]" /> Support tickets ({tickets.length})
        </h2>
        {tickets.length === 0 ? (
          <EmptyState text={loading ? 'Loading tickets…' : 'No support tickets for your facilities.'} />
        ) : (
          tickets.map((ticket) => (
            <SurfaceCard key={ticket.id} className="slotix-panel p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] text-[#1CD4C6]">{ticket.reportRef}</span>
                <span className="text-xs font-medium text-[#F2F6F8]">{ticket.subject}</span>
                <StatusChip status={ticket.status} />
                <span className="ml-auto text-[11px] text-[#8B9BA3]">
                  {formatDateTime(ticket.createdAt)}
                </span>
              </div>
              <p className="text-[11px] text-[#8B9BA3]">
                {ticket.customerName} ({ticket.customerEmail}) · {ticket.category.replace(/_/g, ' ')}{' '}
                · {ticket.priority} priority
                {ticket.bookingRef ? ` · ${ticket.bookingRef}` : ''}
              </p>
              <p className="text-xs text-[#DCE6E9]">{ticket.description}</p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className={`${inputClass} flex-1 min-w-[220px]`}
                  placeholder="Resolution notes"
                  value={notes[`ticket-${ticket.id}`] || ''}
                  onChange={(e) => setNotes({ ...notes, [`ticket-${ticket.id}`]: e.target.value })}
                />
                {['in_review', 'resolved', 'closed'].map((status) => (
                  <ActionButton
                    key={status}
                    size="sm"
                    variant={status === 'resolved' ? 'primary' : 'secondary'}
                    disabled={busy === `ticket-${ticket.id}`}
                    onClick={() => void updateTicket(ticket.id, status)}
                  >
                    {status.replace('_', ' ')}
                  </ActionButton>
                ))}
              </div>
              <button
                type="button"
                onClick={() =>
                  openTicketId === ticket.id ? setOpenTicketId(null) : void openTicket(ticket.id)
                }
                className="text-[11px] text-[#1CD4C6] cursor-pointer"
              >
                {openTicketId === ticket.id ? 'Hide conversation' : 'View conversation'}
              </button>
              {openTicketId === ticket.id && (
                <div className="space-y-2 border-t border-[#222A2E] pt-2">
                  {messages.length === 0 ? (
                    <p className="text-[11px] text-[#8B9BA3]">No messages yet.</p>
                  ) : (
                    messages.map((message) => (
                      <div key={message.id} className="text-xs">
                        <span className="text-[#1CD4C6] font-medium">{message.authorName}</span>
                        <span className="text-[#8B9BA3]">
                          {' '}
                          ({message.authorRole.replace('_', ' ')}) ·{' '}
                          {formatDateTime(message.createdAt)}
                        </span>
                        <p className="text-[#DCE6E9]">{message.body}</p>
                      </div>
                    ))
                  )}
                  {ticket.status !== 'closed' && (
                    <div className="flex gap-2">
                      <input
                        className={inputClass}
                        placeholder="Reply to the customer…"
                        value={reply}
                        onChange={(e) => setReply(e.target.value)}
                      />
                      <ActionButton
                        size="sm"
                        disabled={busy === `ticket-reply-${ticket.id}`}
                        onClick={() => void sendReply(ticket.id)}
                      >
                        Send
                      </ActionButton>
                    </div>
                  )}
                </div>
              )}
            </SurfaceCard>
          ))
        )}
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <Star className="w-4 h-4 text-amber-400" /> Session feedback
        </h2>
        {feedback.length === 0 ? (
          <EmptyState text={loading ? 'Loading feedback…' : 'No session feedback at your facilities yet.'} />
        ) : (
          feedback.map((f) => (
            <SurfaceCard key={f.id} className="slotix-panel p-4 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] text-[#1CD4C6]">
                  {'★'.repeat(f.rating)}
                  {'☆'.repeat(5 - f.rating)}
                </span>
                <span className="text-xs text-[#DCE6E9]">{f.customerName}</span>
                <span className="text-xs text-[#8B9BA3]">
                  {f.bookingRef} · {f.locationName}
                </span>
                <span className="ml-auto text-[11px] text-[#8B9BA3]">
                  {formatDateTime(f.createdAt)}
                </span>
              </div>
              {f.comment && <p className="text-xs text-[#DCE6E9]">{f.comment}</p>}
              {f.adminNotes && (
                <p className="text-xs text-emerald-300">Response sent: {f.adminNotes}</p>
              )}
              <textarea
                className={inputClass}
                rows={2}
                placeholder="Reply to the customer (visible in their profile)"
                value={notes[`feedback-${f.id}`] || ''}
                onChange={(e) => setNotes({ ...notes, [`feedback-${f.id}`]: e.target.value })}
              />
              <ActionButton
                size="sm"
                variant="secondary"
                disabled={busy === `feedback-${f.id}`}
                onClick={() => void respondFeedback(f)}
              >
                {busy === `feedback-${f.id}` ? 'Saving…' : 'Save response'}
              </ActionButton>
            </SurfaceCard>
          ))
        )}
      </section>
    </div>
  );
}
