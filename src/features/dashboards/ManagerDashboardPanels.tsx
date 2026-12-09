import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  Building2,
  Camera,
  Car,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  GitMerge,
  LifeBuoy,
  MapPin,
  TrendingUp,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ActionButton,
  ChartTooltip,
  EmptyState,
  MetricCard,
  MiniStat,
  PanelCard,
  StatusPill,
  UsageMeter,
  chartAxisProps,
} from '../../components/ui/SlotixUI';
import { BookingRecord, CctvEventRecord, LocationSummary } from '../../types/slotix';
import { PlateBadge } from '../../components/PlateBadge';
import { AnprActivityPanel } from '../manager/AnprActivityPanel';
import { RoiPlateStrip } from '../manager/RoiPlateStrip';
import { useDemoSimulation } from '../../context/DemoSimulationContext';
import {
  formatCurrency,
  formatCurrencyCompact,
  formatDateTime,
  formatRelativeTime,
} from '../../utils/format';

export interface ManagerOverstayRow {
  id: number;
  expectedExitTime: string;
  plateNumber: string;
  slotCode: string;
  locationName: string;
  customerName?: string;
  overstayMinutes: number;
}

export interface ManagerConflictRow {
  slotCode: string;
  locationName: string;
  bookingRefA: string;
  bookingRefB: string;
  plateA: string;
  plateB: string;
}

export interface ManagerOpsSnapshot {
  overstays: ManagerOverstayRow[];
  conflicts: ManagerConflictRow[];
  disputes: number;
  modifications: number;
  extensions: number;
}

export interface ManagerAnalyticsSnapshot {
  daily: Array<{
    key: string;
    label: string;
    bookings: number;
    entries: number;
    exits: number;
    revenueCents: number;
    overstays: number;
  }>;
  totals: {
    bookings: number;
    entries: number;
    exits: number;
    revenueCents: number;
    activeSessions: number;
    averageDurationMinutes: number;
    overstaySessions: number;
    peakHour: string | null;
    averageRating: number | null;
  };
  comparison: {
    bookingsPercent: number | null;
    entriesPercent: number | null;
    revenuePercent: number | null;
  };
  utilization: Array<{
    locationId: number;
    totalSlots: number;
    occupiedNow: number;
    sessions: number;
    utilizationPercent: number;
  }>;
}

interface ManagerDashboardPanelsProps {
  summary: {
    totalLocations: number;
    totalSlots: number;
    availableSlots: number;
    occupiedSlots: number;
    reservedSlots: number;
    maintenanceSlots: number;
    activeSessions: number;
    todayRevenueCents: number;
    totalVerifiedRevenueCents: number;
    pendingCctvReviews: number;
  };
  locations: LocationSummary[];
  bookings: BookingRecord[];
  ops: ManagerOpsSnapshot | null;
  analytics: ManagerAnalyticsSnapshot | null;
  camerasCount: number;
  /** Live plate reads from the 2-second poll, so counters move without a reload. */
  liveEvents?: CctvEventRecord[];
  onSelectSection: (
    section: 'overstay' | 'conflicts' | 'requests' | 'bookings' | 'finance' | 'cctv'
  ) => void;
}

const SLOT_COLORS = ['#34d399', '#1cd4c6', '#5cc9de', '#fbbf24'];

function trendLabel(percent: number | null, suffix = 'vs prev. 30d'): string | undefined {
  if (percent === null || !Number.isFinite(percent)) return undefined;
  const sign = percent > 0 ? '+' : '';
  return `${sign}${percent.toFixed(1)}% ${suffix}`;
}

export function ManagerDashboardPanels({
  summary,
  locations,
  bookings,
  ops,
  analytics,
  camerasCount,
  liveEvents,
  onSelectSection,
}: ManagerDashboardPanelsProps) {
  const livePlateReads = React.useMemo(
    () => (liveEvents ?? []).filter((event) => Boolean(event.plateText)),
    [liveEvents]
  );
  const livePendingReviews = livePlateReads.filter(
    (event) => event.reviewStatus === 'pending'
  ).length;
  const demo = useDemoSimulation();
  const roiDetections = React.useMemo(
    () => [
      ...demo.detections.map((row) => ({
        id: row.id,
        plateText: row.plateText,
        confidence: row.confidence,
        timestamp: row.timestamp,
        cameraName: row.cameraName,
        cropEventId: null,
      })),
      ...livePlateReads.slice(0, 12).map((event) => ({
        id: `event-${event.id}`,
        plateText: event.plateText ?? '',
        confidence: event.confidence ?? 0,
        timestamp: event.eventTimestamp,
        cameraName: event.cameraName ?? null,
        cropEventId: event.id,
      })),
    ],
    [demo.detections, livePlateReads]
  );
  // The server snapshot is a page-load figure; the polled events are newer.
  const pendingReviews = Math.max(summary.pendingCctvReviews, livePendingReviews);
  const occupancyPercent =
    summary.totalSlots > 0
      ? Math.round(((summary.occupiedSlots + summary.reservedSlots) / summary.totalSlots) * 100)
      : 0;

  const slotComposition = [
    { name: 'Available', value: summary.availableSlots },
    { name: 'Occupied', value: summary.occupiedSlots },
    { name: 'Reserved', value: summary.reservedSlots },
    { name: 'Maintenance', value: summary.maintenanceSlots },
  ].filter((row) => row.value > 0);

  const dailySeries = React.useMemo(() => {
    const rows = analytics?.daily ?? [];
    return rows.slice(-14).map((row) => ({
      label: new Date(`${row.key}T00:00:00Z`).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }),
      Revenue: Math.round(row.revenueCents / 100),
      Bookings: row.bookings,
      Entries: row.entries,
    }));
  }, [analytics]);

  const recentBookings = React.useMemo(
    () =>
      bookings
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 5),
    [bookings]
  );

  const requestsTotal = ops ? ops.disputes + ops.modifications + ops.extensions : 0;
  const overstayRows = ops?.overstays.slice(0, 4) ?? [];
  const conflictRows = ops?.conflicts.slice(0, 3) ?? [];

  const utilization = (analytics?.utilization ?? [])
    .map((row) => ({
      ...row,
      name: locations.find((l) => l.id === row.locationId)?.name || `Facility #${row.locationId}`,
      code: locations.find((l) => l.id === row.locationId)?.code || '',
    }))
    .sort((a, b) => b.utilizationPercent - a.utilizationPercent);

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Hero */}
      <section className="slotix-hero p-5 sm:p-6 lg:p-7">
        <div className="relative z-10 grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="slotix-live-pill">Live facility feed</span>
              <StatusPill>
                {summary.totalLocations} assigned facilit{summary.totalLocations === 1 ? 'y' : 'ies'}
              </StatusPill>
              {ops && ops.overstays.length > 0 && (
                <StatusPill tone="rose">{ops.overstays.length} overstay alert{ops.overstays.length === 1 ? '' : 's'}</StatusPill>
              )}
            </div>
            <h2 className="text-2xl sm:text-[28px] font-extrabold leading-tight">
              Facility operations <span className="slotix-text-gradient">at a glance</span>
            </h2>
            <p className="max-w-2xl text-xs sm:text-[13px] leading-relaxed text-[#8B9BA3]">
              {summary.totalSlots > 0
                ? `${summary.availableSlots} of ${summary.totalSlots} slots are free right now, ${summary.activeSessions} vehicles are parked and ${pendingReviews} ANPR event${pendingReviews === 1 ? '' : 's'} await review. All figures are scoped to your assigned facilities.`
                : 'No parking slots are registered for your assigned facilities yet. Add slots from Slots & Operations to start tracking occupancy.'}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <ActionButton onClick={() => onSelectSection('bookings')}>
                <Car className="w-3.5 h-3.5" /> Bookings &amp; vehicles
              </ActionButton>
              <ActionButton variant="secondary" onClick={() => onSelectSection('finance')}>
                <CircleDollarSign className="w-3.5 h-3.5" /> Financial operations
              </ActionButton>
              <ActionButton variant="secondary" onClick={() => onSelectSection('conflicts')}>
                <GitMerge className="w-3.5 h-3.5" /> Conflicts
              </ActionButton>
            </div>
            {locations.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {locations.map((loc) => (
                  <span key={loc.id} className="slotix-chip">
                    <MapPin className="w-2.5 h-2.5" /> {loc.code}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 lg:w-[260px]">
            <MiniStat
              label="Occupied"
              value={summary.occupiedSlots}
              tone="rose"
              hint={`of ${summary.totalSlots} slots`}
            />
            <MiniStat
              label="Available"
              value={summary.availableSlots}
              tone="emerald"
              hint="ready to book"
            />
            <MiniStat label="Reserved" value={summary.reservedSlots} tone="accent" hint="upcoming" />
            <MiniStat
              label="ANPR reads"
              value={livePlateReads.length || camerasCount}
              tone={livePlateReads.length > 0 ? 'accent' : 'default'}
              hint={livePlateReads.length > 0 ? 'plate reads loaded' : 'cameras registered'}
            />
          </div>
        </div>
      </section>

      {/* KPIs */}
      <div className="slotix-stagger grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <MetricCard
          label="Live occupancy"
          icon={Activity}
          numericValue={occupancyPercent / 100}
          numberFormat={{ style: 'percent', maximumFractionDigits: 0 }}
          accent="turquoise"
          sublabel={`${summary.occupiedSlots + summary.reservedSlots} of ${summary.totalSlots} slots engaged`}
          footer={
            <div className="slotix-meter">
              <span style={{ width: `${occupancyPercent}%` }} />
            </div>
          }
        />
        <MetricCard
          label="Active sessions"
          icon={Car}
          numericValue={summary.activeSessions}
          numberFormat={{ maximumFractionDigits: 0 }}
          accent="emerald"
          sublabel={`${summary.totalLocations} facilit${summary.totalLocations === 1 ? 'y' : 'ies'} under management`}
        />
        <MetricCard
          label="Revenue today"
          icon={CircleDollarSign}
          numericValue={summary.todayRevenueCents / 100}
          numberFormat={{ style: 'currency', currency: 'INR', maximumFractionDigits: 0 }}
          accent="cyan"
          sublabel={`Verified lifetime ${formatCurrency(summary.totalVerifiedRevenueCents)}`}
        />
        <MetricCard
          label="Overstay alerts"
          icon={AlertTriangle}
          numericValue={ops?.overstays.length ?? 0}
          numberFormat={{ maximumFractionDigits: 0 }}
          accent={ops && ops.overstays.length > 0 ? 'rose' : 'violet'}
          sublabel={
            ops && ops.overstays.length > 0
              ? `Worst: ${Math.max(...ops.overstays.map((row) => row.overstayMinutes))} min past permitted exit`
              : 'Every active session is within its window'
          }
        />
      </div>

      {/* Live ANPR plate reads — refreshed by the 2 s poll */}
      <PanelCard
        title="Live ANPR plate reads"
        subtitle="Newest reads from your cameras · refreshes every 2 seconds"
        icon={Camera}
        action={
          <div className="flex items-center gap-2">
            <span className="slotix-live-pill">Live</span>
            <StatusPill tone={pendingReviews > 0 ? 'amber' : 'emerald'}>
              {pendingReviews} pending
            </StatusPill>
          </div>
        }
      >
        {livePlateReads.length === 0 ? (
          <EmptyState
            icon={Camera}
            title="No plate reads yet"
            message="Start a camera from RTSP Cameras & ANPR. New reads appear here without a page reload."
          />
        ) : (
          <ul className="obs-scroll flex max-h-[188px] flex-wrap gap-2 overflow-y-auto pr-1">
            <AnimatePresence initial={false}>
              {livePlateReads.slice(0, 8).map((event) => {
                const isFresh =
                  Date.now() - new Date(event.eventTimestamp).getTime() < 30_000;
                return (
                  <motion.li
                    key={`${event.id}-${event.plateText}`}
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                    className="flex items-center gap-2"
                  >
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        isFresh ? 'animate-pulse bg-[#1CD4C6]' : 'bg-[#5C6D75]'
                      }`}
                    />
                    <PlateBadge
                      plate={event.plateText ?? ''}
                      confidence={event.confidence}
                      fresh={isFresh}
                      size="sm"
                      meta={
                        <>
                          <span className="max-w-[104px] truncate">
                            {event.cameraName || `CAM ${event.sourceCameraId}`}
                          </span>
                          <span className="mx-1 text-[#3C4A50]">·</span>
                          {formatRelativeTime(event.eventTimestamp)}
                        </>
                      }
                    />
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        )}
      </PanelCard>

      {/* Composition + trend */}
      <div className="grid gap-4 lg:grid-cols-3">
        <PanelCard
          title="Slot composition"
          subtitle="Live operational status"
          icon={Building2}
          action={
            <StatusPill tone={occupancyPercent >= 90 ? 'rose' : occupancyPercent >= 70 ? 'amber' : 'emerald'}>
              {occupancyPercent}% engaged
            </StatusPill>
          }
        >
          {summary.totalSlots === 0 ? (
            <EmptyState
              icon={Building2}
              title="No slots registered"
              message="Add zones and slots from Slots & Operations to populate this breakdown."
            />
          ) : (
            <div className="space-y-4">
              <div className="relative mx-auto h-[168px] w-full max-w-[220px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={slotComposition}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={54}
                      outerRadius={76}
                      paddingAngle={2}
                      stroke="none"
                      isAnimationActive
                    >
                      {slotComposition.map((entry, index) => (
                        <Cell key={entry.name} fill={SLOT_COLORS[index % SLOT_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      content={
                        <ChartTooltip
                          valueFormatter={(value) => `${value} slots`}
                        />
                      }
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="font-mono text-2xl font-bold text-[#F2F6F8] tabular-nums">
                    {summary.totalSlots}
                  </span>
                  <span className="text-[10px] uppercase tracking-[0.12em] text-[#5C6D75]">slots</span>
                </div>
              </div>
              <ul className="grid grid-cols-2 gap-2">
                {slotComposition.map((row, index) => (
                  <li key={row.name} className="flex items-center gap-2 text-[11px]">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: SLOT_COLORS[index % SLOT_COLORS.length] }}
                    />
                    <span className="text-[#8B9BA3] truncate">{row.name}</span>
                    <span className="ml-auto font-mono text-[#F2F6F8] tabular-nums">{row.value}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </PanelCard>

        <PanelCard
          className="lg:col-span-2"
          title="Revenue & demand trend"
          subtitle="Verified revenue and bookings created · last 14 days"
          icon={TrendingUp}
          action={
            analytics?.comparison.revenuePercent !== undefined && analytics ? (
              <StatusPill tone={(analytics.comparison.revenuePercent ?? 0) >= 0 ? 'emerald' : 'rose'}>
                {trendLabel(analytics.comparison.revenuePercent) ?? 'No prior data'}
              </StatusPill>
            ) : null
          }
        >
          {dailySeries.length === 0 ? (
            <EmptyState
              icon={TrendingUp}
              title="No activity in this window"
              message="Revenue and booking trends appear once bookings are created for your facilities."
            />
          ) : (
            <>
              <div className="mb-3 grid grid-cols-3 gap-2">
                <MiniStat
                  label="30-day revenue"
                  value={formatCurrency(analytics?.totals.revenueCents ?? 0)}
                  tone="emerald"
                />
                <MiniStat label="Bookings" value={analytics?.totals.bookings ?? 0} />
                <MiniStat
                  label="Avg. rating"
                  value={analytics?.totals.averageRating !== null && analytics?.totals.averageRating !== undefined ? analytics.totals.averageRating.toFixed(1) : '—'}
                  tone="amber"
                  hint={`${analytics?.totals.peakHour ? `Peak ${analytics.totals.peakHour}` : 'No peak yet'}`}
                />
              </div>
              <div className="slotix-chart-frame h-[230px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={dailySeries} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <defs>
                      <linearGradient id="managerRevenue" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#1cd4c6" stopOpacity={0.42} />
                        <stop offset="100%" stopColor="#1cd4c6" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#202427" vertical={false} />
                    <XAxis dataKey="label" {...chartAxisProps} interval="preserveStartEnd" />
                    <YAxis
                      yAxisId="revenue"
                      {...chartAxisProps}
                      width={56}
                      tickFormatter={(value: number) => formatCurrencyCompact(value * 100)}
                    />
                    <YAxis yAxisId="count" orientation="right" {...chartAxisProps} width={28} allowDecimals={false} />
                    <Tooltip
                      content={
                        <ChartTooltip
                          valueFormatter={(value, name) =>
                            name === 'Revenue' ? formatCurrency(Math.round(value * 100)) : String(value)
                          }
                        />
                      }
                    />
                    <Area
                      yAxisId="revenue"
                      type="monotone"
                      dataKey="Revenue"
                      stroke="#1cd4c6"
                      strokeWidth={2}
                      fill="url(#managerRevenue)"
                      animationDuration={700}
                    />
                    <Line
                      yAxisId="count"
                      type="monotone"
                      dataKey="Bookings"
                      stroke="#5cc9de"
                      strokeWidth={1.6}
                      dot={false}
                      strokeDasharray="4 3"
                      animationDuration={700}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </PanelCard>
      </div>

      {/* Alerts + queues */}
      <div className="grid gap-4 lg:grid-cols-3">
        <PanelCard
          className="lg:col-span-2"
          title="Overstay alerts"
          subtitle="Active sessions past their permitted exit (15 min grace)"
          icon={AlertTriangle}
          action={
            <button
              type="button"
              onClick={() => onSelectSection('overstay')}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4] cursor-pointer"
            >
              Monitor <ChevronRight className="w-3 h-3" />
            </button>
          }
        >
          {overstayRows.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="No overstays right now"
              message="Every active session is within its permitted parking window."
            />
          ) : (
            <ul className="divide-y divide-[#222A2E]/80">
              {overstayRows.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[#F2F6F8]">{row.plateNumber}</span>
                      <StatusPill tone="rose">+{row.overstayMinutes} min</StatusPill>
                    </div>
                    <div className="truncate text-[11px] text-[#5C6D75]">
                      {row.locationName} · Slot {row.slotCode}
                      {row.customerName ? ` · ${row.customerName}` : ''}
                    </div>
                  </div>
                  <div className="text-right text-[10.5px] text-[#5C6D75]">
                    Due {formatDateTime(row.expectedExitTime)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PanelCard>

        <PanelCard title="Conflicts & requests" subtitle="Queues awaiting operator action" icon={LifeBuoy}>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <MiniStat
                label="Slot conflicts"
                value={ops?.conflicts.length ?? 0}
                tone={ops && ops.conflicts.length > 0 ? 'rose' : 'emerald'}
                hint="overlapping bookings"
              />
              <MiniStat
                label="Open requests"
                value={requestsTotal}
                tone={requestsTotal > 0 ? 'amber' : 'default'}
                hint={`${ops?.disputes ?? 0} disputes · ${ops?.modifications ?? 0} changes`}
              />
            </div>

            {conflictRows.length === 0 ? (
              <EmptyState
                icon={CheckCircle2}
                title="No occupancy conflicts"
                message="No overlapping bookings share a slot in your facilities."
              />
            ) : (
              <ul className="space-y-2">
                {conflictRows.map((row, index) => (
                  <li
                    key={`${row.bookingRefA}-${row.bookingRefB}-${index}`}
                    className="rounded-lg border border-rose-500/25 bg-rose-500/[0.07] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="font-mono text-rose-300">Slot {row.slotCode}</span>
                      <span className="truncate text-[#8B9BA3]">{row.locationName}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[#B7C4C9]">
                      {row.bookingRefA} ({row.plateA}) ↔ {row.bookingRefB} ({row.plateB})
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="grid grid-cols-2 gap-2 pt-1">
              <ActionButton size="sm" variant="secondary" onClick={() => onSelectSection('conflicts')}>
                <GitMerge className="w-3.5 h-3.5" /> Conflicts
              </ActionButton>
              <ActionButton size="sm" variant="secondary" onClick={() => onSelectSection('requests')}>
                <LifeBuoy className="w-3.5 h-3.5" /> Requests
              </ActionButton>
            </div>
          </div>
        </PanelCard>
      </div>

      {/* Facility performance + live activity */}
      <div className="grid gap-4 lg:grid-cols-3">
        <PanelCard
          className="lg:col-span-2"
          title="Facility performance"
          subtitle="Occupancy by facility right now and 30-day utilisation"
          icon={Building2}
        >
          {locations.length === 0 ? (
            <EmptyState
              icon={Building2}
              title="No facilities assigned"
              message="Ask a platform administrator to assign a parking facility to your manager profile."
            />
          ) : (
            <div className="space-y-4">
              {locations.map((loc) => {
                const util = utilization.find((u) => u.locationId === loc.id);
                const engaged = loc.occupiedSlots + loc.reservedSlots;
                return (
                  <div key={loc.id} className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs font-semibold text-[#F2F6F8]">
                          <span className="font-mono text-[10px] text-[#1CD4C6]">{loc.code}</span>
                          <span className="truncate">{loc.name}</span>
                        </div>
                        <div className="truncate text-[10.5px] text-[#5C6D75]">{loc.address}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusPill tone={loc.status === 'active' ? 'emerald' : 'amber'}>
                          {loc.status}
                        </StatusPill>
                        <span className="font-mono text-[11px] text-[#B7C4C9] tabular-nums">
                          {engaged}/{loc.totalSlots}
                        </span>
                      </div>
                    </div>
                    <UsageMeter
                      label="Live occupancy"
                      value={engaged}
                      total={loc.totalSlots}
                      tone={engaged / Math.max(1, loc.totalSlots) >= 0.9 ? 'rose' : 'turquoise'}
                      hint={`${loc.availableSlots} free · ${loc.activeSessions} active sessions${
                        util ? ` · ${util.utilizationPercent}% 30-day utilisation` : ''
                      }`}
                    />
                  </div>
                );
              })}
              <div className="border-t border-[#222A2E] pt-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#B7C4C9]">Verified revenue by facility</span>
                  <span className="font-mono text-[11px] text-[#1CD4C6] tabular-nums">
                    {formatCurrency(summary.totalVerifiedRevenueCents)}
                  </span>
                </div>
                <div className="h-[140px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={locations.map((loc) => ({
                        name: loc.code,
                        Revenue: Math.round(loc.verifiedRevenueCents / 100),
                      }))}
                      margin={{ top: 4, right: 4, left: -18, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#202427" vertical={false} />
                      <XAxis dataKey="name" {...chartAxisProps} />
                      <YAxis
                        {...chartAxisProps}
                        width={52}
                        tickFormatter={(value: number) => formatCurrencyCompact(value * 100)}
                      />
                      <Tooltip
                        content={
                          <ChartTooltip
                            valueFormatter={(value) => formatCurrency(Math.round(value * 100))}
                          />
                        }
                      />
                      <Bar dataKey="Revenue" fill="#1cd4c6" radius={[5, 5, 0, 0]} maxBarSize={48} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          )}
        </PanelCard>

        <PanelCard
          title="Live parking activity"
          subtitle="Newest bookings across your facilities"
          icon={Activity}
          action={
            <span className="slotix-live-pill">Live</span>
          }
        >
          {recentBookings.length === 0 ? (
            <EmptyState
              icon={Car}
              title="No bookings yet"
              message="Bookings from customers will stream into this feed."
            />
          ) : (
            <ul className="space-y-2.5">
              {recentBookings.map((booking) => (
                <li key={booking.id} className="rounded-lg border border-[#222A2E] bg-[#162228]/70 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10.5px] text-[#1CD4C6]">{booking.bookingRef}</span>
                    <StatusPill
                      tone={
                        booking.status === 'active'
                          ? 'emerald'
                          : booking.status === 'confirmed'
                            ? 'accent'
                            : booking.status === 'cancelled'
                              ? 'rose'
                              : 'neutral'
                      }
                    >
                      {booking.status.replace('_', ' ')}
                    </StatusPill>
                  </div>
                  <div className="mt-1 truncate text-[11px] font-medium text-[#DCE6E9]">
                    {booking.locationName} · {booking.slotCode}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10px] text-[#5C6D75]">
                    <span className="truncate">{booking.plateNumber}</span>
                    <span className="shrink-0">{formatRelativeTime(booking.createdAt)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PanelCard>
      </div>

      <RoiPlateStrip detections={roiDetections} />

      <AnprActivityPanel onOpenSection={() => onSelectSection('cctv')} />
    </div>
  );
}
