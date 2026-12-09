import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, Download, RefreshCw } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useToast } from '../../components/Toast';
import { ActionButton, SectionHeader, SurfaceCard, StatTile } from '../../components/ui/SlotixUI';
import { formatCurrency } from '../../utils/format';
import type { ManagerLocationOption } from './ManagerOpsPanels';

interface DailyRow {
  key: string;
  label: string;
  bookings: number;
  entries: number;
  exits: number;
  revenueCents: number;
  overstays: number;
}

interface PeriodRow {
  key: string;
  label: string;
  bookings: number;
  entries: number;
  exits: number;
  revenueCents: number;
}

interface UtilRow {
  locationId: number;
  totalSlots: number;
  occupiedNow: number;
  sessions: number;
  utilizationPercent: number;
}

interface PeakRow {
  hour: number;
  label: string;
  sessions: number;
}

interface AnalyticsResponse {
  range: { from: string; to: string; days: number; locationId: number | null };
  totals: {
    bookings: number;
    entries: number;
    exits: number;
    completedSessions: number;
    activeSessions: number;
    revenueCents: number;
    averageDurationMinutes: number;
    averageRating: number | null;
    feedbackCount: number;
    overstaySessions: number;
    overstayMinutesTotal: number;
    peakHour: string | null;
  } | null;
  comparison: {
    bookingsPercent: number | null;
    entriesPercent: number | null;
    revenuePercent: number | null;
  } | null;
  daily: DailyRow[];
  weekly: PeriodRow[];
  monthly: PeriodRow[];
  peakHours: PeakRow[];
  entryExit: Array<{ date: string; entries: number; exits: number }>;
  utilization: UtilRow[];
  overstays: Array<{ sessionId: number; overstayMinutes: number }>;
  locations: Array<{ id: number; name: string; code: string }>;
  ratings: Array<{ locationId: number; locationName: string; average: number | null; count: number }>;
}

const CHART_COLORS = ['#1CD4C6', '#5CC9DE', '#15B8AB', '#F5B942', '#F26D6D', '#8C7BFF'];

function isoToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function percentLabel(value: number | null): string {
  if (value === null || Number.isNaN(value)) return '—';
  return `${value > 0 ? '+' : ''}${value}%`;
}

function downloadCsv(fileName: string, rows: Array<Record<string, string | number>>): void {
  if (rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const escape = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
  const csv = [
    headers.join(','),
    ...rows.map((row) => headers.map((header) => escape(row[header] ?? '')).join(',')),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function ManagerAnalyticsPanel({ locations }: { locations: ManagerLocationOption[] }) {
  const { notify } = useToast();
  const [from, setFrom] = useState(isoDaysAgo(29));
  const [to, setTo] = useState(isoToday());
  const [locationId, setLocationId] = useState('');
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams({ from, to });
      if (locationId) query.set('locationId', locationId);
      const res = await apiRequest<AnalyticsResponse>(
        `/api/manager/ops/analytics?${query.toString()}`
      );
      setData(res);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load analytics.', 'error');
    } finally {
      setLoading(false);
    }
  }, [from, to, locationId, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = data?.totals;
  const busyPeak = useMemo(
    () => (data?.peakHours || []).filter((row) => row.sessions > 0),
    [data]
  );
  const overstayByDay = useMemo(
    () => (data?.daily || []).map((row) => ({ date: row.key, overstays: row.overstays })),
    [data]
  );

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Reports & analytics"
        subtitle="Daily, weekly, monthly, peak-hour, entry/exit, utilization and overstay reports from live database records."
        action={
          <ActionButton size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </ActionButton>
        }
      />

      <SurfaceCard className="slotix-panel p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-[11px] text-[#8B9BA3]">
            From
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1 block rounded-lg border border-[#32383B] bg-[#111A1E] px-3 py-2 text-xs text-[#F2F6F8]"
            />
          </label>
          <label className="text-[11px] text-[#8B9BA3]">
            To
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="mt-1 block rounded-lg border border-[#32383B] bg-[#111A1E] px-3 py-2 text-xs text-[#F2F6F8]"
            />
          </label>
          <label className="text-[11px] text-[#8B9BA3]">
            Facility
            <select
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className="mt-1 block rounded-lg border border-[#32383B] bg-[#111A1E] px-3 py-2 text-xs text-[#F2F6F8] min-w-[200px]"
            >
              <option value="">All assigned facilities</option>
              {locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name} ({location.code})
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2 ml-auto">
            {[
              { label: 'Last 7 days', days: 7 },
              { label: 'Last 30 days', days: 30 },
              { label: 'Last 90 days', days: 90 },
            ].map((preset) => (
              <button
                key={preset.days}
                type="button"
                onClick={() => {
                  setFrom(isoDaysAgo(preset.days - 1));
                  setTo(isoToday());
                }}
                className="rounded-lg border border-[#32383B] bg-[#111A1E] px-3 py-2 text-[11px] text-[#B7C4C9] hover:border-[#1CD4C6]/50 cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </SurfaceCard>

      {!totals ? (
        <SurfaceCard className="slotix-panel p-6 text-xs text-[#8B9BA3]">
          {loading ? 'Building report from live parking records…' : 'No analytics data available for this selection.'}
        </SurfaceCard>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatTile
              label="Bookings"
              value={totals.bookings}
              sublabel={`vs previous period ${percentLabel(data?.comparison?.bookingsPercent ?? null)}`}
              accent="turquoise"
            />
            <StatTile
              label="Vehicle entries"
              value={totals.entries}
              sublabel={`vs previous period ${percentLabel(data?.comparison?.entriesPercent ?? null)}`}
            />
            <StatTile
              label="Verified revenue"
              value={formatCurrency(totals.revenueCents)}
              sublabel={`vs previous period ${percentLabel(data?.comparison?.revenuePercent ?? null)}`}
              accent="turquoise"
            />
            <StatTile
              label="Avg. parking duration"
              value={`${Math.floor(totals.averageDurationMinutes / 60)}h ${totals.averageDurationMinutes % 60}m`}
              sublabel={`${totals.completedSessions} completed sessions`}
            />
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatTile
              label="Overstays"
              value={totals.overstaySessions}
              sublabel={`${totals.overstayMinutesTotal} total minutes`}
              accent="amber"
            />
            <StatTile
              label="Peak entry hour"
              value={totals.peakHour || '—'}
              sublabel="Busiest check-in hour"
            />
            <StatTile
              label="Average rating"
              value={totals.averageRating === null ? '—' : `${totals.averageRating} / 5`}
              sublabel={`${totals.feedbackCount} reviews`}
            />
            <StatTile
              label="Active sessions now"
              value={totals.activeSessions}
              sublabel={`Window: ${data?.range.days ?? 0} days`}
            />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <SurfaceCard className="slotix-panel p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F2F6F8]">
                  <BarChart3 className="w-4 h-4 text-[#1CD4C6]" /> Daily parking activity
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      `slotix-daily-report-${from}-to-${to}.csv`,
                      (data?.daily || []).map((row) => ({
                        date: row.key,
                        bookings: row.bookings,
                        entries: row.entries,
                        exits: row.exits,
                        revenue: (row.revenueCents / 100).toFixed(2),
                        overstays: row.overstays,
                      }))
                    )
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-[#1CD4C6] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data?.daily || []}>
                    <CartesianGrid stroke="#222A2E" strokeDasharray="3 3" />
                    <XAxis dataKey="key" tick={{ fill: '#8B9BA3', fontSize: 10 }} />
                    <YAxis tick={{ fill: '#8B9BA3', fontSize: 10 }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        background: '#111A1E',
                        border: '1px solid #32383B',
                        borderRadius: 12,
                        fontSize: 12,
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="bookings" name="Bookings" fill="#1CD4C6" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="entries" name="Entries" fill="#5CC9DE" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </SurfaceCard>

            <SurfaceCard className="slotix-panel p-4">
              <h2 className="text-sm font-semibold text-[#F2F6F8] mb-3">Weekly parking trend</h2>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data?.weekly || []}>
                    <CartesianGrid stroke="#222A2E" strokeDasharray="3 3" />
                    <XAxis dataKey="label" tick={{ fill: '#8B9BA3', fontSize: 10 }} />
                    <YAxis tick={{ fill: '#8B9BA3', fontSize: 10 }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        background: '#111A1E',
                        border: '1px solid #32383B',
                        borderRadius: 12,
                        fontSize: 12,
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Line
                      type="monotone"
                      dataKey="bookings"
                      name="Bookings"
                      stroke="#1CD4C6"
                      strokeWidth={2}
                      dot={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="entries"
                      name="Entries"
                      stroke="#F5B942"
                      strokeWidth={2}
                      dot={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </SurfaceCard>

            <SurfaceCard className="slotix-panel p-4">
              <h2 className="text-sm font-semibold text-[#F2F6F8] mb-3">Monthly parking trend</h2>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data?.monthly || []}>
                    <defs>
                      <linearGradient id="monthlyFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#1CD4C6" stopOpacity={0.5} />
                        <stop offset="100%" stopColor="#1CD4C6" stopOpacity={0.05} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="#222A2E" strokeDasharray="3 3" />
                    <XAxis dataKey="label" tick={{ fill: '#8B9BA3', fontSize: 10 }} />
                    <YAxis tick={{ fill: '#8B9BA3', fontSize: 10 }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        background: '#111A1E',
                        border: '1px solid #32383B',
                        borderRadius: 12,
                        fontSize: 12,
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="bookings"
                      name="Bookings"
                      stroke="#1CD4C6"
                      fill="url(#monthlyFill)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </SurfaceCard>

            <SurfaceCard className="slotix-panel p-4">
              <h2 className="text-sm font-semibold text-[#F2F6F8] mb-3">Peak-hour analysis</h2>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={busyPeak}>
                    <CartesianGrid stroke="#222A2E" strokeDasharray="3 3" />
                    <XAxis dataKey="label" tick={{ fill: '#8B9BA3', fontSize: 9 }} interval={1} />
                    <YAxis tick={{ fill: '#8B9BA3', fontSize: 10 }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        background: '#111A1E',
                        border: '1px solid #32383B',
                        borderRadius: 12,
                        fontSize: 12,
                      }}
                    />
                    <Bar dataKey="sessions" name="Entries" fill="#5CC9DE" radius={[4, 4, 0, 0]}>
                      {busyPeak.map((row) => (
                        <Cell
                          key={row.hour}
                          fill={row.hour === busyPeak.reduce((best, item) => (item.sessions > best.sessions ? item : best), busyPeak[0]).hour ? '#1CD4C6' : '#5CC9DE'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </SurfaceCard>

            <SurfaceCard className="slotix-panel p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-semibold text-[#F2F6F8]">
                  Vehicle entry / exit comparison
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      `slotix-entry-exit-${from}-to-${to}.csv`,
                      (data?.entryExit || []).map((row) => ({
                        date: row.date,
                        entries: row.entries,
                        exits: row.exits,
                      }))
                    )
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-[#1CD4C6] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data?.entryExit || []}>
                    <CartesianGrid stroke="#222A2E" strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fill: '#8B9BA3', fontSize: 9 }} />
                    <YAxis tick={{ fill: '#8B9BA3', fontSize: 10 }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        background: '#111A1E',
                        border: '1px solid #32383B',
                        borderRadius: 12,
                        fontSize: 12,
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="entries" name="Entries" fill="#1CD4C6" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="exits" name="Exits" fill="#F5B942" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </SurfaceCard>

            <SurfaceCard className="slotix-panel p-4">
              <h2 className="text-sm font-semibold text-[#F2F6F8] mb-3">Slot utilization</h2>
              <div className="h-64">
                {data && data.utilization.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={data.utilization}
                        dataKey="utilizationPercent"
                        nameKey="locationId"
                        innerRadius={50}
                        outerRadius={85}
                        paddingAngle={3}
                        label={({ value }) => `${value}%`}
                      >
                        {data.utilization.map((row, index) => (
                          <Cell key={row.locationId} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{
                          background: '#111A1E',
                          border: '1px solid #32383B',
                          borderRadius: 12,
                          fontSize: 12,
                        }}
                        formatter={(value) => [`${value ?? 0}%`, 'Utilization']}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                    </PieChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="text-xs text-[#8B9BA3]">No slot utilization data in this range.</p>
                )}
              </div>
              <ul className="mt-2 space-y-1">
                {(data?.utilization || []).map((row) => {
                  const location = data?.locations.find((item) => item.id === row.locationId);
                  return (
                    <li key={row.locationId} className="flex justify-between text-[11px] text-[#8B9BA3]">
                      <span>{location?.name || `Facility ${row.locationId}`}</span>
                      <span className="font-mono text-[#DCE6E9]">
                        {row.utilizationPercent}% · {row.occupiedNow}/{row.totalSlots} occupied now
                      </span>
                    </li>
                  );
                })}
              </ul>
            </SurfaceCard>

            <SurfaceCard className="slotix-panel p-4">
              <h2 className="text-sm font-semibold text-[#F2F6F8] mb-3">Overstay report</h2>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={overstayByDay}>
                    <CartesianGrid stroke="#222A2E" strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fill: '#8B9BA3', fontSize: 9 }} />
                    <YAxis tick={{ fill: '#8B9BA3', fontSize: 10 }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        background: '#111A1E',
                        border: '1px solid #32383B',
                        borderRadius: 12,
                        fontSize: 12,
                      }}
                    />
                    <Bar dataKey="overstays" name="Sessions exited late" fill="#F26D6D" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="text-[11px] text-[#8B9BA3] mt-2">
                {data?.overstays.length ?? 0} vehicle(s) currently overstaying.{' '}
                {totals.overstaySessions} late exits completed in this range.
              </p>
            </SurfaceCard>

            <SurfaceCard className="slotix-panel p-4">
              <h2 className="text-sm font-semibold text-[#F2F6F8] mb-3">Facility ratings</h2>
              {data && data.ratings.some((row) => row.count > 0) ? (
                <ul className="space-y-2">
                  {data.ratings.map((row) => (
                    <li key={row.locationId} className="flex items-center justify-between text-xs">
                      <span className="text-[#DCE6E9]">{row.locationName}</span>
                      <span className="text-[#8B9BA3]">
                        {row.average === null ? 'No reviews' : `${row.average} / 5`} · {row.count} review(s)
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-[#8B9BA3]">
                  No customer feedback has been submitted for these facilities yet.
                </p>
              )}
            </SurfaceCard>
          </div>
        </>
      )}
    </div>
  );
}
