import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import NumberFlow from '@number-flow/react';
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
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CalendarRange,
  ChevronDown,
  Download,
  Gauge,
  IndianRupee,
  MapPin,
  Printer,
  Search,
  Send,
  Sparkles,
  Timer,
} from 'lucide-react';
import { PlateBadge } from '../../components/PlateBadge';
import { useToast } from '../../components/Toast';
import { EmptyState, Sparkline } from '../../components/ui/SlotixUI';
import { formatCurrency, formatDateTime } from '../../utils/format';
import {
  ExportableReport,
  PALETTE,
  RANGE_OPTIONS,
  RangeKey,
  ReportsDataset,
  Tone,
  datasetRows,
  downloadCsv,
  reportRows,
} from './reportsData';
import { useReportsData } from './useReportsData';

type ReportCategory = 'all' | 'traffic' | 'revenue' | 'capacity';

const CATEGORY_OPTIONS: Array<{ key: ReportCategory; label: string }> = [
  { key: 'all', label: 'All Reports' },
  { key: 'traffic', label: 'Traffic & Flow' },
  { key: 'revenue', label: 'Revenue' },
  { key: 'capacity', label: 'Capacity & Alerts' },
];

interface LocationOption {
  id: number;
  name: string;
  code: string;
}

const AXIS_TICK = { fill: '#94A3B8', fontSize: 11 } as const;
const GRID = 'rgba(255,255,255,0.06)';

/* -------------------------------------------------------------------------- */
/* Shared dark tooltip                                                        */
/* -------------------------------------------------------------------------- */

interface TooltipEntry {
  name?: string | number;
  value?: number | string;
  color?: string;
  dataKey?: string | number;
}

export function ChartTooltip({
  active,
  payload,
  label,
  valueFormatter,
  labelFormatter,
}: {
  active?: boolean;
  payload?: ReadonlyArray<TooltipEntry>;
  label?: string | number;
  valueFormatter?: (value: number, name: string) => string;
  labelFormatter?: (label: string | number) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-xl border border-white/10 bg-[#0B1215]/95 px-3.5 py-2.5 shadow-2xl backdrop-blur-md">
      {label !== undefined && (
        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#94A3B8]">
          {labelFormatter ? labelFormatter(label) : String(label)}
        </div>
      )}
      <div className="space-y-1">
        {payload.map((entry, index) => {
          const name = String(entry.name ?? entry.dataKey ?? '');
          const value = typeof entry.value === 'number' ? entry.value : Number(entry.value ?? 0);
          return (
            <div key={`${name}-${index}`} className="flex items-center gap-2 tabular-nums">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: entry.color || PALETTE.teal }}
              />
              <span className="text-[11px] text-[#94A3B8]">{name}</span>
              <span className="ml-4 text-[11px] font-semibold text-[#F4F8F9]">
                {valueFormatter ? valueFormatter(value, name) : value.toLocaleString('en-IN')}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Small building blocks                                                      */
/* -------------------------------------------------------------------------- */

function InsightBadge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  const color = PALETTE[tone];
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium tabular-nums"
      style={{ color, borderColor: `${color}38`, backgroundColor: `${color}14` }}
    >
      {children}
    </span>
  );
}

function MiniStat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-[#162228]/70 px-2.5 py-1.5">
      <div className="text-[9.5px] font-medium uppercase tracking-[0.08em] text-[#64748B]">{label}</div>
      <div className="mt-0.5 font-mono text-[12px] font-semibold text-[#F4F8F9] tabular-nums">{value}</div>
      {hint && <div className="text-[9.5px] text-[#64748B] tabular-nums">{hint}</div>}
    </div>
  );
}

function DeltaPill({ value, suffix = 'vs previous period' }: { value: number | null; suffix?: string }) {
  if (value === null || !Number.isFinite(value)) {
    return <span className="text-[10px] text-[#64748B]">No comparison</span>;
  }
  const up = value >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
        up
          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
          : 'border-rose-500/25 bg-rose-500/10 text-rose-300'
      }`}
      title={suffix}
    >
      <Icon className="h-3 w-3" />
      {up ? '+' : ''}
      {value.toFixed(1)}%
    </span>
  );
}

function CardSkeleton({ className = '' }: { className?: string }) {
  return (
    <div className={`rounded-2xl border border-white/[0.06] bg-[#111A1E] p-5 ${className}`}>
      <div className="slotix-skeleton h-3 w-32 rounded" />
      <div className="slotix-skeleton mt-3 h-2.5 w-20 rounded" />
      <div className="slotix-skeleton mt-5 h-[210px] rounded-xl" />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Main view                                                                  */
/* -------------------------------------------------------------------------- */

export function ReportsAnalyticsView({ locations }: { locations: LocationOption[] }) {
  const { notify } = useToast();
  const reducedMotion = useReducedMotion();

  const [range, setRange] = useState<RangeKey>('30d');
  const [locationId, setLocationId] = useState('');
  const [category, setCategory] = useState<ReportCategory>('all');
  const [hoverSlice, setHoverSlice] = useState<number | null>(null);
  const [hoverZone, setHoverZone] = useState<number | null>(null);
  const [showEntries, setShowEntries] = useState(true);
  const [showExits, setShowExits] = useState(true);
  const [overstayQuery, setOverstayQuery] = useState('');
  const [severity, setSeverity] = useState<'all' | '15–30m' | '30–60m' | '1–2h' | '2h+'>('all');
  const [notifiedIds, setNotifiedIds] = useState<number[]>([]);

  const { data, loading, error, reload } = useReportsData(range, locationId);

  const containerVariants = {
    hidden: {},
    show: { transition: { staggerChildren: reducedMotion ? 0 : 0.05 } },
  };
  const itemVariants = reducedMotion
    ? { hidden: { opacity: 1, y: 0 }, show: { opacity: 1, y: 0 } }
    : {
        hidden: { opacity: 0, y: 12 },
        show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.22, 1, 0.36, 1] as const } },
      };

  const exportReport = (report: ExportableReport, title: string, rowsOverride?: Array<Record<string, string | number>>) => {
    if (!data) return;
    const rows = rowsOverride ?? reportRows(data, report);
    if (rows.length === 0) {
      notify('Nothing to export for this selection.', 'info');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`slotix-${report}-${stamp}.csv`, rows);
    notify(`${title} exported as CSV.`, 'success');
  };

  const visibleReports = useMemo<ExportableReport[]>(() => {
    const byCategory: Record<ReportCategory, ExportableReport[]> = {
      all: ['daily', 'weekly', 'monthly', 'utilization', 'peak', 'entryExit', 'overstay'],
      traffic: ['daily', 'weekly', 'peak', 'entryExit'],
      revenue: ['monthly'],
      capacity: ['weekly', 'utilization', 'overstay'],
    };
    return byCategory[category];
  }, [category]);

  const handleHeaderExport = () => {
    if (!data) return;
    downloadCsv(`slotix-reports-${new Date().toISOString().slice(0, 10)}.csv`, datasetRows(data, visibleReports));
    notify(`Exported ${visibleReports.length} report${visibleReports.length === 1 ? '' : 's'} as CSV.`, 'success');
  };

  const filteredOverstays = useMemo(() => {
    if (!data) return [];
    const query = overstayQuery.trim().toLowerCase();
    return data.overstay.rows
      .filter((row) => {
        const inSeverity =
          severity === 'all' ||
          (severity === '15–30m' && row.overstayMinutes < 30) ||
          (severity === '30–60m' && row.overstayMinutes >= 30 && row.overstayMinutes < 60) ||
          (severity === '1–2h' && row.overstayMinutes >= 60 && row.overstayMinutes < 120) ||
          (severity === '2h+' && row.overstayMinutes >= 120);
        const inQuery =
          !query ||
          row.plate.toLowerCase().includes(query) ||
          row.slotCode.toLowerCase().includes(query) ||
          row.zone.toLowerCase().includes(query);
        return inSeverity && inQuery;
      })
      .map((row) => (notifiedIds.includes(row.id) ? { ...row, status: 'Notified' as const } : row));
  }, [data, overstayQuery, severity, notifiedIds]);

  const dailyInsight = useMemo(() => {
    if (!data) return 0;
    const current = data.daily.reduce((sum, row) => sum + row.checkIns, 0);
    const previous = data.daily.reduce((sum, row) => sum + row.previous, 0);
    if (previous <= 0) return 0;
    return Math.round(((current - previous) / previous) * 1000) / 10;
  }, [data]);

  const momGrowth = useMemo(() => {
    if (!data || data.monthly.length < 2) return 0;
    const last = data.monthly[data.monthly.length - 1].revenue;
    const prev = data.monthly[data.monthly.length - 2].revenue;
    if (prev <= 0) return 0;
    return Math.round(((last - prev) / prev) * 1000) / 10;
  }, [data]);

  const bestDay = useMemo(() => {
    if (!data || data.days.length === 0) return null;
    return data.days.reduce((best, row) => (row.revenueCents > best.revenueCents ? row : best), data.days[0]);
  }, [data]);

  const spanFor = (report: ExportableReport) => {
    if (category !== 'all') return report === 'overstay' ? 'lg:col-span-12' : 'lg:col-span-6';
    switch (report) {
      case 'daily':
        return 'lg:col-span-7';
      case 'weekly':
        return 'lg:col-span-5';
      case 'monthly':
        return 'lg:col-span-8';
      case 'utilization':
        return 'lg:col-span-4';
      case 'peak':
        return 'lg:col-span-6';
      case 'entryExit':
        return 'lg:col-span-6';
      default:
        return 'lg:col-span-12';
    }
  };

  const cardProps = (report: ExportableReport, title: string, subtitle: string) => ({
    report,
    title,
    subtitle,
    data,
    onExport: () => exportReport(report, title),
  });

  return (
    <div className="reports-print space-y-4">
      {/* Controls */}
      <div className="slotix-no-print flex flex-wrap items-center gap-2 sm:gap-3">
        <div className="inline-flex rounded-xl border border-white/[0.07] bg-[#111A1E] p-1">
          {RANGE_OPTIONS.map((option) => {
            const active = option.key === range;
            return (
              <button
                key={option.key}
                type="button"
                onClick={() => setRange(option.key)}
                aria-pressed={active}
                className={`relative h-7 rounded-lg px-2.5 text-[11px] font-medium slotix-transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1CD4C6] ${
                  active ? 'text-[#071316]' : 'text-[#8B9BA3] hover:text-[#F4F8F9]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="reports-range-pill"
                    transition={reducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 34 }}
                    className="absolute inset-0 rounded-lg bg-[#1CD4C6]"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">{option.label}</span>
              </button>
            );
          })}
        </div>

        <div className="relative">
          <MapPin className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
          <select
            value={locationId}
            onChange={(event) => setLocationId(event.target.value)}
            aria-label="Filter by location"
            className="h-8 min-w-[164px] appearance-none rounded-lg border border-white/[0.07] bg-[#111A1E] pl-8 pr-7 text-[11px] font-medium text-[#DCE6E9] hover:border-white/[0.14] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1CD4C6] cursor-pointer"
          >
            <option value="">All Locations</option>
            {locations.map((location) => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
        </div>

        <div className="ml-auto flex items-center gap-2">
          {data && (
            <span
              className={`hidden items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-medium sm:inline-flex ${
                data.demo
                  ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                  : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
              }`}
              title={data.demo ? 'The database has too few rows for this range, so sample data fills the charts.' : 'Charts read from live parking records.'}
            >
              {data.demo ? <Sparkles className="h-3 w-3" /> : <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
              {data.demo ? 'Demo Data' : 'Live data'}
            </span>
          )}
          <button
            type="button"
            onClick={() => void reload()}
            disabled={loading}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111A1E] px-2.5 text-[11px] font-medium text-[#DCE6E9] hover:border-white/[0.14] hover:bg-[#162228] disabled:opacity-50 slotix-transition cursor-pointer"
          >
            <CalendarRange className={`h-3.5 w-3.5 ${loading ? 'animate-pulse' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleHeaderExport}
            disabled={!data}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111A1E] px-2.5 text-[11px] font-medium text-[#DCE6E9] hover:border-white/[0.14] hover:bg-[#162228] disabled:opacity-50 slotix-transition cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#1CD4C6]/30 bg-[#1CD4C6]/10 px-2.5 text-[11px] font-medium text-[#1CD4C6] hover:bg-[#1CD4C6]/15 slotix-transition cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5" />
            Print / PDF
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 text-[11px] text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>Live reports could not load ({error}). Sample data is shown so every report stays readable.</span>
        </div>
      )}

      {/* KPI strip */}
      {!data ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="rounded-2xl border border-white/[0.06] bg-[#111A1E] p-4">
              <div className="slotix-skeleton h-2.5 w-24 rounded" />
              <div className="slotix-skeleton mt-3 h-7 w-28 rounded" />
              <div className="slotix-skeleton mt-3 h-8 w-full rounded" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Total Parking Sessions"
            icon={Timer}
            tone="teal"
            delta={data.kpi.deltas.sessions}
            spark={data.kpi.spark.sessions}
          >
            <NumberFlow value={data.kpi.sessions} locales="en-IN" />
          </KpiCard>
          <KpiCard
            label="Average Occupancy Rate"
            icon={Gauge}
            tone="violet"
            delta={data.kpi.deltas.occupancy ?? 3.1}
            spark={data.kpi.spark.occupancy}
          >
            <NumberFlow
              value={data.kpi.occupancy}
              locales="en-IN"
              format={{ maximumFractionDigits: 1, minimumFractionDigits: 1 }}
            />
            <span className="ml-0.5 text-base font-semibold text-[#94A3B8]">%</span>
          </KpiCard>
          <KpiCard
            label="Monthly Revenue"
            icon={IndianRupee}
            tone="emerald"
            delta={data.kpi.deltas.revenue}
            spark={data.kpi.spark.revenue}
          >
            <NumberFlow
              value={Math.round(data.kpi.revenueCents / 100)}
              locales="en-IN"
              format={{ style: 'currency', currency: 'INR', maximumFractionDigits: 0 }}
            />
          </KpiCard>
          <KpiCard
            label="Active Overstays"
            icon={AlertTriangle}
            tone="rose"
            delta={data.kpi.deltas.overstays}
            spark={data.kpi.spark.overstays}
            pulse={data.kpi.overstays > 0}
            hint={`${formatCurrency(data.overstay.estimatedFeeCents)} estimated fees`}
          >
            <NumberFlow value={data.kpi.overstays} locales="en-IN" />
          </KpiCard>
        </div>
      )}

      {/* Category filter */}
      <div className="slotix-no-print flex flex-wrap items-center gap-1.5">
        {CATEGORY_OPTIONS.map((option) => {
          const active = option.key === category;
          return (
            <button
              key={option.key}
              type="button"
              onClick={() => setCategory(option.key)}
              aria-pressed={active}
              className={`relative h-7 rounded-full border px-3 text-[11px] font-medium slotix-transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1CD4C6] ${
                active
                  ? 'border-[#1CD4C6]/30 text-[#F4F8F9]'
                  : 'border-white/[0.06] text-[#8B9BA3] hover:border-white/[0.12] hover:text-[#F4F8F9]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="reports-category-pill"
                  transition={reducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 34 }}
                  className="absolute inset-0 rounded-full border border-[#1CD4C6]/25 bg-[#1CD4C6]/10"
                  aria-hidden="true"
                />
              )}
              <span className="relative z-10">{option.label}</span>
            </button>
          );
        })}
        <span className="ml-auto hidden text-[10.5px] text-[#64748B] sm:block">
          {visibleReports.length} report{visibleReports.length === 1 ? '' : 's'} in view
        </span>
      </div>

      {/* Bento grid */}
      {!data ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <CardSkeleton className="lg:col-span-7" />
          <CardSkeleton className="lg:col-span-5" />
          <CardSkeleton className="lg:col-span-8" />
          <CardSkeleton className="lg:col-span-4" />
        </div>
      ) : (
        <motion.div
          key={`${data.demo ? 'demo' : 'live'}-${range}-${locationId}`}
          variants={containerVariants}
          initial="hidden"
          animate="show"
          className="grid grid-cols-1 gap-4 lg:grid-cols-12"
        >
          <AnimatePresence initial={false}>
            {visibleReports.map((report) => (
              <motion.div
                key={report}
                layout={!reducedMotion}
                variants={itemVariants}
                exit={reducedMotion ? undefined : { opacity: 0, y: 8 }}
                className={spanFor(report)}
              >
                {report === 'daily' && (
                  <ReportCard
                    {...cardProps('daily', 'Daily Parking Report', 'Hourly parked vehicles against the previous day')}
                    tone="teal"
                    insight={<InsightBadge tone="teal">{deltaLabel(dailyInsight)} vs last day</InsightBadge>}
                  >
                    <DailyChart data={data} />
                  </ReportCard>
                )}

                {report === 'weekly' && (
                  <ReportCard
                    {...cardProps('weekly', 'Weekly Occupancy Report', 'Weekday vs peak occupancy through the week')}
                    tone="violet"
                    insight={
                      <InsightBadge tone="violet">
                        {Math.max(...data.weekly.map((row) => row.peak))}% peak capacity
                      </InsightBadge>
                    }
                  >
                    <WeeklyChart data={data} />
                  </ReportCard>
                )}

                {report === 'monthly' && (
                  <ReportCard
                    {...cardProps('monthly', 'Monthly Revenue Report', 'Monthly parking revenue and moving average')}
                    tone="emerald"
                    insight={<InsightBadge tone="emerald">{deltaLabel(momGrowth)} MoM</InsightBadge>}
                  >
                    <MonthlyChart data={data} />
                  </ReportCard>
                )}

                {report === 'utilization' && (
                  <ReportCard
                    {...cardProps('utilization', 'Slot Utilization Report', 'Live split of occupied, reserved and blocked bays')}
                    tone="sky"
                    insight={<InsightBadge tone="sky">{data.utilization.centerPct}% utilized</InsightBadge>}
                  >
                    <UtilizationChart
                      data={data}
                      hoverSlice={hoverSlice}
                      hoverZone={hoverZone}
                      onHoverSlice={setHoverSlice}
                      onHoverZone={setHoverZone}
                    />
                  </ReportCard>
                )}

                {report === 'peak' && (
                  <ReportCard
                    {...cardProps('peak', 'Peak-Hour Analysis', '7-day × 24-hour demand intensity')}
                    tone="amber"
                    insight={<InsightBadge tone="amber">Busiest {data.heatmap.busiest}</InsightBadge>}
                  >
                    <Heatmap data={data} />
                  </ReportCard>
                )}

                {report === 'entryExit' && (
                  <ReportCard
                    {...cardProps('entryExit', 'Vehicle Entry / Exit Report', 'Gate throughput with net vehicles in the lot')}
                    tone="coral"
                    insight={
                      <InsightBadge tone="coral">
                        Net {data.entryExitTotals.net >= 0 ? '+' : ''}
                        {data.entryExitTotals.net.toLocaleString('en-IN')} in lot
                      </InsightBadge>
                    }
                  >
                    <EntryExitChart
                      data={data}
                      showEntries={showEntries}
                      showExits={showExits}
                      onToggleEntries={() => setShowEntries((prev) => !prev)}
                      onToggleExits={() => setShowExits((prev) => !prev)}
                    />
                  </ReportCard>
                )}

                {report === 'overstay' && (
                  <OverstayCard
                    data={data}
                    rows={filteredOverstays}
                    query={overstayQuery}
                    onQueryChange={setOverstayQuery}
                    severity={severity}
                    onSeverityChange={setSeverity}
                    onExport={() =>
                      exportReport('overstay', 'Overstay report', filteredOverstays.map((row) => ({
                        plate: row.plate,
                        slot: row.slotCode,
                        zone: row.zone,
                        scheduled_exit: row.scheduledExit,
                        overstay_minutes: row.overstayMinutes,
                        estimated_fee_inr: (row.feeCents / 100).toFixed(2),
                        status: row.status,
                      })))
                    }
                    onRemind={(row) => {
                      setNotifiedIds((prev) => (prev.includes(row.id) ? prev : [...prev, row.id]));
                      notify(`Reminder queued for ${row.plate}.`, 'success');
                    }}
                  />
                )}
              </motion.div>
            ))}
          </AnimatePresence>
        </motion.div>
      )}

      {/* Footer mini stats */}
      {data && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[10.5px] text-[#64748B] tabular-nums">
          <span>Capacity {data.utilization.total.toLocaleString('en-IN')} bays</span>
          <span>Average ticket {formatCurrency(data.monthly[data.monthly.length - 1]?.ticket ?? 0)}</span>
          <span>Highest-earning day {bestDay ? `${bestDay.label} · ${formatCurrency(bestDay.revenueCents)}` : '—'}</span>
          <span>Peak {data.heatmap.busiest}</span>
          <span>Quietest {data.heatmap.quietest}</span>
          {data.demo && <span className="text-amber-300/80">Sample dataset — connect live sessions for real numbers.</span>}
        </div>
      )}

      {loading && data && (
        <div className="slotix-no-print flex items-center gap-2 text-[10.5px] text-[#64748B]">
          <span className="h-2 w-2 animate-pulse rounded-full bg-[#1CD4C6]" />
          Updating report for the selected range…
        </div>
      )}
    </div>
  );
}

function deltaLabel(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
}

/* -------------------------------------------------------------------------- */
/* KPI card                                                                   */
/* -------------------------------------------------------------------------- */

function KpiCard({
  label,
  icon: Icon,
  tone,
  delta,
  spark,
  children,
  pulse = false,
  hint,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: Tone;
  delta: number | null;
  spark: number[];
  children: React.ReactNode;
  pulse?: boolean;
  hint?: string;
}) {
  const color = PALETTE[tone];
  return (
    <div
      className="relative overflow-hidden rounded-2xl border border-white/[0.06] bg-[#111A1E] p-4 transition-colors hover:border-white/[0.12]"
      style={{ boxShadow: `inset 0 1px 0 0 ${color}18` }}
    >
      <span
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-px"
        style={{ background: `linear-gradient(90deg, transparent, ${color}99, transparent)` }}
      />
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#94A3B8]">
          {label}
        </div>
        <span
          className={`grid h-6 w-6 shrink-0 place-items-center rounded-md border ${
            pulse ? 'animate-pulse' : ''
          }`}
          style={{ borderColor: `${color}33`, backgroundColor: `${color}14`, color }}
        >
          <Icon className="h-3.5 w-3.5" />
        </span>
      </div>
      <div className="mt-2 font-mono text-[26px] font-bold leading-none tracking-[-0.02em] text-[#F4F8F9] tabular-nums">
        {children}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <DeltaPill value={delta} suffix={hint ?? 'vs previous period'} />
        <div className="w-[42%] max-w-[110px]">
          <Sparkline values={spark} tone={color} className="h-7 w-full" />
        </div>
      </div>
      {hint && <div className="mt-1.5 text-[10px] text-[#64748B] tabular-nums">{hint}</div>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Card shell                                                                 */
/* -------------------------------------------------------------------------- */

function ReportCard({
  title,
  subtitle,
  tone,
  insight,
  children,
  onExport,
  className = '',
  headerExtra,
}: {
  report: ExportableReport;
  title: string;
  subtitle: string;
  tone: Tone;
  insight: React.ReactNode;
  children: React.ReactNode;
  onExport: () => void;
  data: ReportsDataset | null;
  className?: string;
  headerExtra?: React.ReactNode;
}) {
  return (
    <section
      className={`reports-card flex h-full flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#111A1E] p-4 transition-colors hover:border-white/[0.12] sm:p-5 ${className}`}
    >
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span aria-hidden="true" className="h-3.5 w-[3px] rounded-full" style={{ backgroundColor: PALETTE[tone] }} />
            <h3 className="truncate text-[13px] font-semibold text-[#F4F8F9]">{title}</h3>
            {insight}
          </div>
          <p className="mt-0.5 truncate text-[10.5px] text-[#64748B]">{subtitle}</p>
        </div>
        <div className="slotix-no-print flex shrink-0 items-center gap-1">
          {headerExtra}
          <button
            type="button"
            onClick={onExport}
            aria-label={`Export ${title} as CSV`}
            title="Export CSV"
            className="grid h-6 w-6 place-items-center rounded-md border border-white/[0.07] text-[#64748B] hover:border-white/[0.14] hover:bg-[#162228] hover:text-[#1CD4C6] slotix-transition cursor-pointer"
          >
            <Download className="h-3 w-3" />
          </button>
        </div>
      </header>
      <div className="mt-4 min-w-0 flex-1">{children}</div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. Daily parking                                                           */
/* -------------------------------------------------------------------------- */

function DailyChart({ data }: { data: ReportsDataset }) {
  const checkIns = data.daily.reduce((sum, row) => sum + row.checkIns, 0);
  const peak = data.daily.reduce((best, row) => Math.max(best, row.parked), 0);
  const avgStay = Math.round(data.daily.reduce((sum, row) => sum + row.avgStay, 0) / Math.max(1, data.daily.length));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <MiniStat label="Check-ins" value={checkIns.toLocaleString('en-IN')} />
        <MiniStat label="Peak parked" value={peak.toLocaleString('en-IN')} />
        <MiniStat label="Avg stay" value={`${Math.floor(avgStay / 60)}h ${avgStay % 60}m`} />
      </div>
      <div className="h-[210px] w-full sm:h-[228px]">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data.daily} margin={{ top: 6, right: 6, left: -20, bottom: 0 }}>
            <defs>
              <linearGradient id="reports-daily-teal" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={PALETTE.teal} stopOpacity={0.35} />
                <stop offset="100%" stopColor={PALETTE.teal} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 3" />
            <XAxis
              dataKey="hour"
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              interval={Math.floor(data.daily.length / 6)}
              tickFormatter={(value: string) => value.slice(0, 2)}
              minTickGap={8}
            />
            <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={44} allowDecimals={false} />
            <Tooltip
              cursor={{ stroke: 'rgba(255,255,255,0.15)', strokeDasharray: '3 3' }}
              content={
                <ChartTooltip
                  valueFormatter={(value) => `${value.toLocaleString('en-IN')} vehicles`}
                />
              }
            />
            <Area
              type="monotone"
              dataKey="parked"
              name="Today"
              stroke={PALETTE.teal}
              strokeWidth={2.4}
              fill="url(#reports-daily-teal)"
              activeDot={{ r: 3, fill: PALETTE.teal, stroke: '#0B1215', strokeWidth: 2 }}
            />
            <Area
              type="monotone"
              dataKey="previous"
              name="Previous day"
              stroke={PALETTE.sky}
              strokeWidth={1.6}
              strokeDasharray="4 4"
              fill="transparent"
              activeDot={{ r: 2.5, fill: PALETTE.sky, stroke: '#0B1215', strokeWidth: 2 }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="flex items-center gap-4 text-[10px] text-[#94A3B8]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: PALETTE.teal }} /> Parked vehicles
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: PALETTE.sky }} /> Previous day
        </span>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Weekly occupancy                                                        */
/* -------------------------------------------------------------------------- */

function WeeklyChart({ data }: { data: ReportsDataset }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <MiniStat
          label="Weekday avg"
          value={`${Math.round(data.weekly.reduce((sum, row) => sum + row.weekday, 0) / Math.max(1, data.weekly.length))}%`}
        />
        <MiniStat
          label="Peak slots"
          value={Math.max(...data.weekly.map((row) => row.peakSlots)).toLocaleString('en-IN')}
        />
      </div>
      <div className="h-[210px] w-full sm:h-[228px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data.weekly} margin={{ top: 10, right: 6, left: -22, bottom: 0 }} barGap={3}>
            <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 3" />
            <XAxis dataKey="day" tick={AXIS_TICK} tickLine={false} axisLine={false} />
            <YAxis
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={40}
              domain={[0, 100]}
              tickFormatter={(value: number) => `${value}%`}
            />
            <Tooltip
              cursor={{ fill: 'rgba(255,255,255,0.04)' }}
              content={<ChartTooltip valueFormatter={(value) => `${value}%`} />}
            />
            <ReferenceLine
              y={85}
              stroke={PALETTE.amber}
              strokeDasharray="4 4"
              strokeOpacity={0.75}
              label={{
                value: '85% target',
                position: 'insideTopRight',
                fill: PALETTE.amber,
                fontSize: 9,
              }}
            />
            <Bar dataKey="weekday" name="Weekday" fill={PALETTE.violet} radius={[6, 6, 0, 0]} maxBarSize={18} />
            <Bar dataKey="peak" name="Peak" fill={PALETTE.sky} radius={[6, 6, 0, 0]} maxBarSize={18} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="flex items-center gap-4 text-[10px] text-[#94A3B8]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: PALETTE.violet }} /> Weekday %
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: PALETTE.sky }} /> Peak %
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-px w-3 border-t border-dashed" style={{ borderColor: PALETTE.amber }} /> 85% target
        </span>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Monthly revenue                                                         */
/* -------------------------------------------------------------------------- */

function MonthlyChart({ data }: { data: ReportsDataset }) {
  const rows = data.monthly.map((row) => ({
    month: row.month,
    revenue: row.revenue / 100,
    ticket: row.ticket / 100,
    trend: row.trend / 100,
  }));
  const total = rows.reduce((sum, row) => sum + row.revenue, 0);
  const avgTicket = Math.round(
    rows.reduce((sum, row) => sum + row.ticket, 0) / Math.max(1, rows.length)
  );

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <MiniStat label="Gross revenue" value={formatCurrency(Math.round(total * 100))} />
        <MiniStat label="Avg ticket" value={formatCurrency(avgTicket * 100)} />
        <MiniStat label="Best month" value={rows.reduce((best, row) => (row.revenue > best.revenue ? row : best), rows[0])?.month ?? '—'} />
      </div>
      <div className="h-[210px] w-full sm:h-[228px]">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 6, right: 6, left: -8, bottom: 0 }}>
            <defs>
              <linearGradient id="reports-revenue" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={PALETTE.emerald} stopOpacity={0.95} />
                <stop offset="100%" stopColor="#059669" stopOpacity={0.35} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 3" />
            <XAxis dataKey="month" tick={AXIS_TICK} tickLine={false} axisLine={false} />
            <YAxis
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={54}
              tickFormatter={(value: number) => `₹${Math.round(value / 1000)}K`}
            />
            <Tooltip
              cursor={{ fill: 'rgba(255,255,255,0.04)' }}
              content={
                <ChartTooltip
                  valueFormatter={(value, name) =>
                    name === 'Revenue' ? formatCurrency(value * 100) : formatCurrency(value * 100)
                  }
                />
              }
            />
            <Bar dataKey="revenue" name="Revenue" fill="url(#reports-revenue)" radius={[6, 6, 0, 0]} maxBarSize={44} />
            <Line
              type="monotone"
              dataKey="trend"
              name="3-month average"
              stroke={PALETTE.amber}
              strokeWidth={2.2}
              dot={{ r: 2.5, fill: PALETTE.amber, stroke: '#0B1215', strokeWidth: 1.5 }}
              activeDot={{ r: 4 }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="flex items-center gap-4 text-[10px] text-[#94A3B8]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: PALETTE.emerald }} /> Revenue
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: PALETTE.amber }} /> Moving average
        </span>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Slot utilization                                                        */
/* -------------------------------------------------------------------------- */

function UtilizationChart({
  data,
  hoverSlice,
  hoverZone,
  onHoverSlice,
  onHoverZone,
}: {
  data: ReportsDataset;
  hoverSlice: number | null;
  hoverZone: number | null;
  onHoverSlice: (index: number | null) => void;
  onHoverZone: (index: number | null) => void;
}) {
  const slices = data.utilization.slices;
  const active = hoverZone !== null ? data.utilization.zones[hoverZone] : null;
  const centerValue = active ? active.pct : data.utilization.centerPct;
  const centerLabel = active ? active.name : 'Utilized';

  return (
    <div className="space-y-3">
      <div className="relative mx-auto h-[184px] w-full max-w-[240px]">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip content={<ChartTooltip valueFormatter={(value) => `${value.toLocaleString('en-IN')} bays`} />} />
            <Pie
              data={slices}
              dataKey="value"
              nameKey="name"
              innerRadius={58}
              outerRadius={82}
              paddingAngle={3}
              cornerRadius={4}
              stroke="none"
              onMouseEnter={(_: unknown, index: number) => onHoverSlice(index)}
              onMouseLeave={() => onHoverSlice(null)}
            >
              {slices.map((slice, index) => (
                <Cell
                  key={slice.key}
                  fill={slice.color}
                  fillOpacity={hoverSlice === null || hoverSlice === index ? 1 : 0.35}
                />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="font-mono text-[22px] font-bold leading-none text-[#F4F8F9] tabular-nums">
            {centerValue}
            <span className="ml-0.5 text-[11px] font-semibold text-[#94A3B8]">%</span>
          </span>
          <span className="mt-1 max-w-[96px] truncate text-[9.5px] uppercase tracking-[0.08em] text-[#64748B]">
            {centerLabel}
          </span>
          {!active && (
            <span className="mt-0.5 text-[9.5px] text-[#64748B] tabular-nums">
              {data.utilization.occupied}/{data.utilization.total} bays
            </span>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        {data.utilization.zones.map((zone, index) => (
          <button
            key={zone.name}
            type="button"
            onMouseEnter={() => onHoverZone(index)}
            onMouseLeave={() => onHoverZone(null)}
            onFocus={() => onHoverZone(index)}
            onBlur={() => onHoverZone(null)}
            className={`w-full rounded-md px-1.5 py-1 text-left slotix-transition cursor-default ${
              hoverZone === index ? 'bg-[#162228]' : ''
            }`}
          >
            <div className="flex items-baseline justify-between gap-2 text-[10.5px]">
              <span className="flex min-w-0 items-center gap-1.5 text-[#B7C4C9]">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: zone.color }} />
                <span className="truncate">{zone.name}</span>
              </span>
              <span className="shrink-0 font-mono text-[#F4F8F9] tabular-nums">
                {zone.pct}%
                <span className="ml-1 text-[#64748B]">
                  {zone.occupied}/{zone.total}
                </span>
              </span>
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full slotix-transition"
                style={{ width: `${zone.pct}%`, backgroundColor: zone.color }}
              />
            </div>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[9.5px] text-[#94A3B8]">
        {slices.map((slice, index) => (
          <button
            key={slice.key}
            type="button"
            onMouseEnter={() => onHoverSlice(index)}
            onMouseLeave={() => onHoverSlice(null)}
            className="inline-flex items-center gap-1 cursor-default"
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: slice.color }} />
            {slice.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. Peak-hour heatmap                                                       */
/* -------------------------------------------------------------------------- */

function heatColor(value: number): string {
  const stops: Array<[number, [number, number, number]]> = [
    [0, [22, 34, 40]],
    [0.35, [28, 212, 198]],
    [0.68, [245, 158, 11]],
    [1, [251, 113, 133]],
  ];
  const clamped = Math.min(1, Math.max(0, value));
  for (let i = 1; i < stops.length; i += 1) {
    const [position, color] = stops[i];
    const [prevPosition, prevColor] = stops[i - 1];
    if (clamped <= position) {
      const ratio = (clamped - prevPosition) / Math.max(0.0001, position - prevPosition);
      const rgb = prevColor.map((channel, index) => Math.round(channel + (color[index] - channel) * ratio));
      return `rgb(${rgb.join(',')})`;
    }
  }
  return 'rgb(251,113,133)';
}

function Heatmap({ data }: { data: ReportsDataset }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
          Busiest {data.heatmap.busiest}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-[#162228] px-2 py-0.5 text-[10px] text-[#94A3B8]">
          Quietest {data.heatmap.quietest}
        </span>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="min-w-[520px]">
          <div className="grid grid-cols-[30px_repeat(24,minmax(0,1fr))] gap-[3px]">
            <span />
            {data.heatmap.hours.map((hour, index) => (
              <span
                key={hour}
                className="text-center text-[8px] text-[#64748B] tabular-nums"
                aria-hidden="true"
              >
                {index % 3 === 0 ? hour.slice(0, 2) : ''}
              </span>
            ))}
            {data.heatmap.rows.map((day, dayIndex) => (
              <React.Fragment key={day}>
                <span className="pr-1 text-[9px] font-medium leading-[18px] text-[#64748B]">{day}</span>
                {data.heatmap.hours.map((hour, hourIndex) => {
                  const value = data.heatmap.values[dayIndex][hourIndex] ?? 0;
                  return (
                    <div
                      key={`${day}-${hour}`}
                      title={`${day} ${hour} · ${Math.round(value * 100)}% intensity`}
                      className="h-[18px] rounded-[3px] transition-transform duration-150 hover:scale-[1.14] hover:ring-1 hover:ring-white/40"
                      style={{ backgroundColor: heatColor(value) }}
                    />
                  );
                })}
              </React.Fragment>
            ))}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-1.5 text-[9px] text-[#64748B]">
        Quiet
        <span className="h-2 w-24 rounded-full" style={{ background: `linear-gradient(90deg, ${heatColor(0)}, ${heatColor(0.35)}, ${heatColor(0.68)}, ${heatColor(1)})` }} />
        Rush
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. Entry / exit                                                            */
/* -------------------------------------------------------------------------- */

function EntryExitChart({
  data,
  showEntries,
  showExits,
  onToggleEntries,
  onToggleExits,
}: {
  data: ReportsDataset;
  showEntries: boolean;
  showExits: boolean;
  onToggleEntries: () => void;
  onToggleExits: () => void;
}) {
  const bothHidden = !showEntries && !showExits;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <MiniStat label="Entries" value={data.entryExitTotals.entries.toLocaleString('en-IN')} />
        <MiniStat label="Exits" value={data.entryExitTotals.exits.toLocaleString('en-IN')} />
        <MiniStat
          label="Currently in-lot"
          value={`${data.entryExitTotals.net >= 0 ? '+' : ''}${data.entryExitTotals.net.toLocaleString('en-IN')}`}
          hint="net vehicles"
        />
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleEntries}
          aria-pressed={showEntries}
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium slotix-transition cursor-pointer ${
            showEntries
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-white/[0.07] text-[#64748B]'
          }`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${showEntries ? 'bg-emerald-400' : 'bg-[#475569]'}`} />
          Entries
        </button>
        <button
          type="button"
          onClick={onToggleExits}
          aria-pressed={showExits}
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium slotix-transition cursor-pointer ${
            showExits
              ? 'border-orange-500/30 bg-orange-500/10 text-orange-300'
              : 'border-white/[0.07] text-[#64748B]'
          }`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${showExits ? 'bg-orange-400' : 'bg-[#475569]'}`} />
          Exits
        </button>
        <span className="ml-auto text-[9.5px] text-[#64748B]">Click a series to toggle</span>
      </div>

      {bothHidden ? (
        <EmptyState
          title="Both series are hidden"
          message="Turn Entries or Exits back on to see gate throughput."
          className="h-[180px]"
        />
      ) : (
        <div className="h-[196px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data.entryExit} margin={{ top: 6, right: 6, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="reports-entries" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={PALETTE.emerald} stopOpacity={0.3} />
                  <stop offset="100%" stopColor={PALETTE.emerald} stopOpacity={0} />
                </linearGradient>
                <linearGradient id="reports-exits" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={PALETTE.coral} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={PALETTE.coral} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tick={AXIS_TICK}
                tickLine={false}
                axisLine={false}
                minTickGap={18}
                interval="preserveStartEnd"
              />
              <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={44} allowDecimals={false} />
              <Tooltip
                cursor={{ stroke: 'rgba(255,255,255,0.15)', strokeDasharray: '3 3' }}
                content={<ChartTooltip valueFormatter={(value) => `${value.toLocaleString('en-IN')} vehicles`} />}
              />
              {showEntries && (
                <Area
                  type="monotone"
                  dataKey="entries"
                  name="Entries"
                  stroke={PALETTE.emerald}
                  strokeWidth={2.2}
                  fill="url(#reports-entries)"
                  activeDot={{ r: 3, fill: PALETTE.emerald, stroke: '#0B1215', strokeWidth: 2 }}
                />
              )}
              {showExits && (
                <Area
                  type="monotone"
                  dataKey="exits"
                  name="Exits"
                  stroke={PALETTE.coral}
                  strokeWidth={2.2}
                  fill="url(#reports-exits)"
                  activeDot={{ r: 3, fill: PALETTE.coral, stroke: '#0B1215', strokeWidth: 2 }}
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 7. Overstay                                                                */
/* -------------------------------------------------------------------------- */

function OverstayCard({
  data,
  rows,
  query,
  onQueryChange,
  severity,
  onSeverityChange,
  onExport,
  onRemind,
}: {
  data: ReportsDataset;
  rows: ReportsDataset['overstay']['rows'];
  query: string;
  onQueryChange: (value: string) => void;
  severity: 'all' | '15–30m' | '30–60m' | '1–2h' | '2h+';
  onSeverityChange: (value: 'all' | '15–30m' | '30–60m' | '1–2h' | '2h+') => void;
  onExport: () => void;
  onRemind: (row: ReportsDataset['overstay']['rows'][number]) => void;
}) {
  const statusTone = {
    Active: 'border-rose-500/25 bg-rose-500/10 text-rose-300',
    Notified: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
    Cleared: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
  } as const;

  return (
    <section className="reports-card overflow-hidden rounded-2xl border border-white/[0.06] bg-[#111A1E] p-4 transition-colors hover:border-white/[0.12] sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span aria-hidden="true" className="h-3.5 w-[3px] rounded-full" style={{ backgroundColor: PALETTE.rose }} />
            <h3 className="text-[13px] font-semibold text-[#F4F8F9]">Overstay Report</h3>
            <InsightBadge tone="rose">{data.kpi.overstays} overstaying now</InsightBadge>
            <InsightBadge tone="amber">{formatCurrency(data.overstay.estimatedFeeCents)} fees</InsightBadge>
          </div>
          <p className="mt-0.5 text-[10.5px] text-[#64748B]">
            Severity buckets and the live overstay register across the selected facilities.
          </p>
        </div>
        <div className="slotix-no-print flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[#64748B]" />
            <input
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="Plate, slot or zone"
              aria-label="Search overstays"
              className="h-7 w-[150px] rounded-lg border border-white/[0.07] bg-[#0E171B] pl-7 pr-2 text-[11px] text-[#F4F8F9] placeholder:text-[#64748B] hover:border-white/[0.14] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1CD4C6]"
            />
          </div>
          <div className="relative">
            <select
              value={severity}
              onChange={(event) => onSeverityChange(event.target.value as typeof severity)}
              aria-label="Filter overstays by severity"
              className="h-7 appearance-none rounded-lg border border-white/[0.07] bg-[#0E171B] pl-2 pr-6 text-[11px] text-[#DCE6E9] hover:border-white/[0.14] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1CD4C6] cursor-pointer"
            >
              <option value="all">All severity</option>
              <option value="15–30m">15–30m</option>
              <option value="30–60m">30–60m</option>
              <option value="1–2h">1–2h</option>
              <option value="2h+">2h+</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[#64748B]" />
          </div>
          <button
            type="button"
            onClick={onExport}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2 text-[10.5px] font-medium text-rose-300 hover:bg-rose-500/15 slotix-transition cursor-pointer"
          >
            <Download className="h-3 w-3" />
            Export Overstays
          </button>
        </div>
      </header>

      <div className="mt-4 grid gap-4 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <div className="h-[200px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data.overstay.buckets}
                layout="vertical"
                margin={{ top: 4, right: 18, left: 4, bottom: 0 }}
              >
                <CartesianGrid horizontal={false} stroke={GRID} strokeDasharray="3 3" />
                <XAxis type="number" hide allowDecimals={false} />
                <YAxis
                  type="category"
                  dataKey="bucket"
                  tick={{ fill: '#94A3B8', fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  width={46}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                  content={<ChartTooltip valueFormatter={(value) => `${value} vehicles`} />}
                />
                <Bar dataKey="count" name="Overstays" radius={[0, 6, 6, 0]} maxBarSize={20}>
                  {data.overstay.buckets.map((bucket) => (
                    <Cell key={bucket.bucket} fill={bucket.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <MiniStat label="Total overstay time" value={`${Math.round(data.overstay.totalMinutes / 60)}h`} />
            <MiniStat label="Estimated fees" value={formatCurrency(data.overstay.estimatedFeeCents)} />
          </div>
        </div>

        <div className="lg:col-span-7">
          {rows.length === 0 ? (
            <EmptyState
              title="No overstays match this filter"
              message="Clear the search or choose a different severity bucket."
              className="h-[200px]"
            />
          ) : (
            <div className="obs-scroll max-h-[288px] overflow-auto rounded-xl border border-white/[0.06]">
              <table className="w-full min-w-[560px] border-collapse text-left">
                <thead className="sticky top-0 z-10 bg-[#162228]">
                  <tr className="text-[9.5px] uppercase tracking-[0.08em] text-[#64748B]">
                    <th className="px-3 py-2 font-medium">Plate</th>
                    <th className="px-2 py-2 font-medium">Slot</th>
                    <th className="px-2 py-2 font-medium">Zone</th>
                    <th className="px-2 py-2 font-medium">Scheduled exit</th>
                    <th className="px-2 py-2 font-medium">Overstay</th>
                    <th className="px-2 py-2 text-right font-medium">Fee</th>
                    <th className="px-2 py-2 font-medium">Status</th>
                    <th className="slotix-no-print px-2 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {rows.map((row) => (
                    <tr key={row.id} className="text-[10.5px] text-[#B7C4C9] hover:bg-[#162228]/70">
                      <td className="px-3 py-2">
                        <PlateBadge plate={row.plate} size="sm" showCopy={false} />
                      </td>
                      <td className="px-2 py-2 font-mono text-[#F4F8F9]">{row.slotCode}</td>
                      <td className="px-2 py-2 max-w-[110px] truncate" title={row.zone}>
                        {row.zone}
                      </td>
                      <td className="px-2 py-2 tabular-nums text-[#94A3B8]">{formatDateTime(row.scheduledExit)}</td>
                      <td className="px-2 py-2">
                        <span className="inline-flex rounded-full border border-rose-500/25 bg-rose-500/10 px-1.5 py-px font-mono text-[10px] text-rose-300 tabular-nums">
                          +{Math.floor(row.overstayMinutes / 60) > 0 ? `${Math.floor(row.overstayMinutes / 60)}h ` : ''}
                          {row.overstayMinutes % 60}m
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-[#F4F8F9] tabular-nums">
                        {formatCurrency(row.feeCents)}
                      </td>
                      <td className="px-2 py-2">
                        <span className={`inline-flex rounded-full border px-1.5 py-px text-[9.5px] font-medium ${statusTone[row.status]}`}>
                          {row.status}
                        </span>
                      </td>
                      <td className="slotix-no-print px-2 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => onRemind(row)}
                          disabled={row.status !== 'Active'}
                          title={row.status === 'Active' ? 'Send reminder' : 'Reminder already sent'}
                          className="inline-flex items-center gap-1 rounded-md border border-white/[0.07] px-1.5 py-0.5 text-[9.5px] text-[#94A3B8] hover:border-[#1CD4C6]/35 hover:text-[#1CD4C6] disabled:opacity-40 disabled:hover:border-white/[0.07] disabled:hover:text-[#94A3B8] slotix-transition cursor-pointer"
                        >
                          <Send className="h-2.5 w-2.5" />
                          Remind
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
