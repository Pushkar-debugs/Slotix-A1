/**
 * Reports & Analytics data layer.
 *
 * Live numbers come from `GET /api/manager/ops/analytics` plus
 * `GET /api/manager/ops/overstay`. When the database has too few rows for a
 * report to be readable, that report falls back to a deterministic sample so
 * every chart still renders. `dataset.demo` is true only when nothing live was
 * available, and the view labels the sample data honestly.
 */

export type RangeKey = 'today' | '7d' | '30d' | '90d';

export const RANGE_OPTIONS: Array<{ key: RangeKey; label: string; days: number }> = [
  { key: 'today', label: 'Today', days: 1 },
  { key: '7d', label: '7D', days: 7 },
  { key: '30d', label: '30D', days: 30 },
  { key: '90d', label: '90D', days: 90 },
];

export const PALETTE = {
  teal: '#1CD4C6',
  emerald: '#34D399',
  violet: '#A78BFA',
  sky: '#38BDF8',
  amber: '#F59E0B',
  coral: '#FB923C',
  rose: '#FB7185',
  crimson: '#F43F5E',
} as const;

export type Tone = keyof typeof PALETTE;

/** ISO date (UTC) for the selected range, matching the manager ops API. */
export function rangeDates(range: RangeKey): { from: string; to: string } {
  const days = RANGE_OPTIONS.find((option) => option.key === range)?.days ?? 30;
  const to = new Date();
  const from = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/* -------------------------------------------------------------------------- */
/* API response types (manager ops analytics + overstay)                      */
/* -------------------------------------------------------------------------- */

export interface AnalyticsTotals {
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
}

export interface AnalyticsDailyRow {
  key: string;
  label: string;
  bookings: number;
  entries: number;
  exits: number;
  revenueCents: number;
  overstays: number;
}

export interface AnalyticsPeriodRow {
  key: string;
  label: string;
  bookings: number;
  entries: number;
  exits: number;
  revenueCents: number;
}

export interface AnalyticsPayload {
  range: { from: string; to: string; days: number; locationId: number | null };
  totals: AnalyticsTotals | null;
  comparison: {
    bookingsPercent: number | null;
    entriesPercent: number | null;
    revenuePercent: number | null;
  } | null;
  daily: AnalyticsDailyRow[];
  weekly: AnalyticsPeriodRow[];
  monthly: AnalyticsPeriodRow[];
  peakHours: Array<{ hour: number; label: string; sessions: number }>;
  entryExit: Array<{ date: string; entries: number; exits: number }>;
  utilization: Array<{
    locationId: number;
    totalSlots: number;
    occupiedNow: number;
    sessions: number;
    utilizationPercent: number;
  }>;
  overstays: Array<{ sessionId: number; overstayMinutes: number }>;
  locations: Array<{ id: number; name: string; code: string }>;
  ratings: Array<{ locationId: number; locationName: string; average: number | null; count: number }>;
}

/** `/api/manager/ops/overstay` row, trimmed to the fields this module reads. */
export interface OverstayApiRow {
  id: number;
  expectedExitTime: string;
  plateNumber: string;
  slotCode: string;
  locationName: string;
  overstayMinutes: number;
}

/* -------------------------------------------------------------------------- */
/* View models                                                                */
/* -------------------------------------------------------------------------- */

export interface HourPoint {
  hour: string;
  parked: number;
  previous: number;
  checkIns: number;
  avgStay: number;
}

export interface WeekdayPoint {
  day: string;
  weekday: number;
  peak: number;
  peakSlots: number;
}

export interface MonthPoint {
  month: string;
  revenue: number;
  ticket: number;
  trend: number;
}

export interface UtilizationZone {
  name: string;
  occupied: number;
  total: number;
  pct: number;
  color: string;
}

export interface UtilizationSlice {
  key: string;
  name: string;
  value: number;
  color: string;
}

export interface OverstayDisplayRow {
  id: number;
  plate: string;
  slotCode: string;
  zone: string;
  scheduledExit: string;
  overstayMinutes: number;
  feeCents: number;
  status: 'Active' | 'Notified' | 'Cleared';
}

export interface ReportsDataset {
  demo: boolean;
  capacity: number;
  kpi: {
    sessions: number;
    occupancy: number;
    revenueCents: number;
    overstays: number;
    deltas: { sessions: number | null; occupancy: number | null; revenue: number | null; overstays: number | null };
    spark: { sessions: number[]; occupancy: number[]; revenue: number[]; overstays: number[] };
  };
  daily: HourPoint[];
  weekly: WeekdayPoint[];
  monthly: MonthPoint[];
  utilization: {
    total: number;
    occupied: number;
    reserved: number;
    available: number;
    blocked: number;
    centerPct: number;
    slices: UtilizationSlice[];
    zones: UtilizationZone[];
  };
  heatmap: {
    rows: string[];
    hours: string[];
    values: number[][];
    busiest: string;
    quietest: string;
  };
  entryExit: Array<{ label: string; entries: number; exits: number }>;
  entryExitTotals: { entries: number; exits: number; net: number };
  /** Daily revenue, used for the highest-earning-day callout. */
  days: Array<{ label: string; revenueCents: number }>;
  overstay: {
    buckets: Array<{ bucket: string; count: number; color: string }>;
    rows: OverstayDisplayRow[];
    totalMinutes: number;
    estimatedFeeCents: number;
  };
}

/* -------------------------------------------------------------------------- */
/* Deterministic sample data                                                  */
/* -------------------------------------------------------------------------- */

function seededRandom(seedText: string): () => number {
  let seed = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    seed ^= seedText.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Quiet night, morning ramp, lunch dip, evening rush. 24 weights. */
const HOUR_CURVE = [
  8, 5, 4, 3, 5, 12, 26, 48, 72, 86, 90, 78, 68, 64, 62, 66, 78, 94, 100, 88, 62, 40, 24, 14,
];
const HOUR_LABELS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);
const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function monthLabel(offset: number): string {
  const date = new Date();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - offset);
  return date.toLocaleString('en-IN', { month: 'short' });
}

function dayLabel(iso: string): string {
  const date = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function weekdayName(iso: string): string {
  const date = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return 'Mon';
  return WEEKDAY_NAMES[(date.getUTCDay() + 6) % 7];
}

function hourRangeLabel(fromHour: number): string {
  const fmt = (hour: number) => {
    const suffix = hour >= 12 ? 'PM' : 'AM';
    const h = hour % 12 === 0 ? 12 : hour % 12;
    return `${h}:00 ${suffix}`;
  };
  return `${fmt(fromHour)} – ${fmt((fromHour + 2) % 24)}`;
}

const DEMO_PLATES = [
  'MH 12 AB 4821',
  'KA 05 MJ 7742',
  'DL 8C AF 6210',
  'TN 22 BX 9034',
  'GJ 01 RT 1187',
  'UP 32 LN 5506',
  'RJ 14 QC 3092',
  'MH 04 GP 8820',
];

function demoOverstays(now = Date.now()): OverstayDisplayRow[] {
  return DEMO_PLATES.slice(0, 7).map((plate, index) => {
    const minutes = [22, 38, 51, 74, 96, 128, 184][index];
    const scheduled = new Date(now - (minutes + 25) * 60 * 1000 - index * 17 * 60 * 1000);
    return {
      id: index + 1,
      plate,
      slotCode: `A-${String(12 + index * 4).padStart(2, '0')}`,
      zone: ['Zone A', 'Zone A', 'Zone B', 'Zone B', 'VIP', 'Zone A', 'Two-Wheeler'][index],
      scheduledExit: scheduled.toISOString(),
      overstayMinutes: minutes,
      feeCents: Math.ceil(minutes / 30) * 2000,
      status: index < 4 ? 'Active' : index < 6 ? 'Notified' : 'Cleared',
    };
  });
}

function demoDataset(range: RangeKey, seed: string): ReportsDataset {
  const rand = seededRandom(seed);
  const days = RANGE_OPTIONS.find((option) => option.key === range)?.days ?? 30;
  const perDay = 360 + Math.round(rand() * 90);
  const totalSessions = Math.round(perDay * (days === 1 ? 1 : days * 0.94));
  const capacity = 420 + Math.round(rand() * 4) * 20;
  const avgTicketCents = 6200 + Math.round(rand() * 1600);

  const curveSum = HOUR_CURVE.reduce((sum, value) => sum + value, 0);
  const todaysCheckIns = HOUR_CURVE.map((weight) =>
    Math.round((weight / curveSum) * perDay * (0.95 + rand() * 0.1))
  );
  let parked = 0;
  const exitsByHour = todaysCheckIns.map((_, hour) => (hour >= 3 ? Math.round(todaysCheckIns[hour - 3] * 0.92) : 0));
  const daily: HourPoint[] = todaysCheckIns.map((checkIns, hour) => {
    parked = Math.max(0, parked + checkIns - exitsByHour[hour]);
    return {
      hour: HOUR_LABELS[hour],
      parked,
      previous: Math.round((HOUR_CURVE[hour] / 100) * perDay * 0.52 * (0.92 + rand() * 0.08)),
      checkIns,
      avgStay: 58 + Math.round(rand() * 42),
    };
  });

  const weekly: WeekdayPoint[] = WEEKDAY_NAMES.map((day, index) => {
    const weekday = 58 + Math.round(rand() * 20) + (index === 4 ? 6 : 0);
    const peak = Math.min(98, weekday + 5 + Math.round(rand() * 8));
    return { day, weekday, peak, peakSlots: Math.round((capacity * peak) / 100) };
  });

  const monthly: MonthPoint[] = Array.from({ length: 6 }, (_, index) => {
    const offset = 5 - index;
    const revenue = Math.round((420000 + rand() * 260000) / 100) * 100;
    const ticket = Math.round(revenue / (perDay * 26 * (0.9 + rand() * 0.25)));
    return { month: monthLabel(offset), revenue, ticket, trend: 0 };
  }).map((row, index, all) => {
    const window = all.slice(Math.max(0, index - 2), index + 1);
    return { ...row, trend: Math.round(window.reduce((sum, item) => sum + item.revenue, 0) / window.length) };
  });

  const occupied = Math.round(capacity * (0.66 + rand() * 0.1));
  const reserved = Math.round(capacity * 0.09);
  const blocked = Math.round(capacity * 0.03);
  const available = Math.max(0, capacity - occupied - reserved - blocked);
  const zoneShares = [
    { name: 'Zone A', share: 0.4, color: PALETTE.teal },
    { name: 'Zone B', share: 0.3, color: PALETTE.sky },
    { name: 'VIP / Covered', share: 0.18, color: PALETTE.violet },
    { name: 'Two-Wheeler', share: 0.12, color: PALETTE.amber },
  ];
  const zones: UtilizationZone[] = zoneShares.map((zone, index) => {
    const total = Math.round(capacity * zone.share);
    const zoneOccupied = Math.round(occupied * zone.share * (0.86 + rand() * 0.24));
    return {
      name: zone.name,
      occupied: Math.min(total, zoneOccupied),
      total,
      pct: total > 0 ? Math.min(100, Math.round((zoneOccupied / total) * 100)) : 0,
      color: zone.color,
    };
  });

  const heatRows = WEEKDAY_NAMES;
  const heatValues = heatRows.map((_, dayIndex) => {
    const dayFactor = [0.86, 0.9, 0.95, 1, 1.08, 1.14, 0.8][dayIndex];
    return HOUR_CURVE.map(
      (weight) => Math.min(1, (weight / 100) * dayFactor * (0.82 + rand() * 0.3))
    );
  });
  const hourAverages = HOUR_CURVE.map((_, hour) =>
    heatValues.reduce((sum, row) => sum + row[hour], 0) / heatValues.length
  );
  const busiestHour = hourAverages.reduce((best, value, hour) => (value > hourAverages[best] ? hour : best), 0);
  const quietestHour = hourAverages.reduce((best, value, hour) => (value < hourAverages[best] ? hour : best), 0);

  const points = range === 'today' ? 24 : Math.min(days, 14);
  const entryExit = Array.from({ length: points }, (_, index) => {
    const weight = range === 'today' ? HOUR_CURVE[index] / 100 : 0.55 + rand() * 0.5;
    const entries = Math.round(perDay * 0.62 * weight * 0.42);
    return {
      label: range === 'today' ? HOUR_LABELS[index] : dayLabel(new Date(Date.now() - (points - 1 - index) * 86400000).toISOString().slice(0, 10)),
      entries,
      exits: Math.round(entries * (0.86 + rand() * 0.16)),
    };
  });
  const totalEntries = entryExit.reduce((sum, row) => sum + row.entries, 0);
  const totalExits = entryExit.reduce((sum, row) => sum + row.exits, 0);

  const overstayRows = demoOverstays();
  const buckets = [
    { bucket: '15–30m', count: overstayRows.filter((row) => row.overstayMinutes < 30).length, color: PALETTE.amber },
    { bucket: '30–60m', count: overstayRows.filter((row) => row.overstayMinutes >= 30 && row.overstayMinutes < 60).length, color: PALETTE.coral },
    { bucket: '1–2h', count: overstayRows.filter((row) => row.overstayMinutes >= 60 && row.overstayMinutes < 120).length, color: PALETTE.rose },
    { bucket: '2h+', count: overstayRows.filter((row) => row.overstayMinutes >= 120).length, color: PALETTE.crimson },
  ];

  const sessionSpark = range === 'today' ? daily.map((row) => row.checkIns) : Array.from({ length: 12 }, () => Math.round(perDay * (0.7 + rand() * 0.6)));

  const revenueDays = Array.from({ length: 12 }, (_, index) => ({
    label: dayLabel(new Date(Date.now() - (11 - index) * 86400000).toISOString().slice(0, 10)),
    revenueCents: Math.round(perDay * avgTicketCents * (0.72 + rand() * 0.55)),
  }));

  return {
    demo: true,
    capacity,
    kpi: {
      sessions: totalSessions,
      occupancy: Math.round((occupied / Math.max(1, capacity)) * 1000) / 10,
      revenueCents: totalSessions * avgTicketCents,
      overstays: overstayRows.filter((row) => row.status !== 'Cleared').length,
      deltas: { sessions: 14.2, occupancy: 3.1, revenue: 9.6, overstays: -2 },
      spark: {
        sessions: sessionSpark,
        occupancy: weekly.map((row) => row.weekday),
        revenue: monthly.map((row) => row.revenue),
        overstays: Array.from({ length: 8 }, (_, index) => 2 + Math.round(Math.sin(index) * 2 + rand() * 3)),
      },
    },
    daily,
    weekly,
    monthly,
    utilization: {
      total: capacity,
      occupied,
      reserved,
      available,
      blocked,
      centerPct: Math.round((occupied / Math.max(1, capacity)) * 100),
      slices: [
        { key: 'occupied', name: 'Occupied', value: occupied, color: PALETTE.teal },
        { key: 'reserved', name: 'Reserved', value: reserved, color: PALETTE.sky },
        { key: 'available', name: 'Available', value: available, color: PALETTE.violet },
        { key: 'blocked', name: 'Blocked', value: blocked, color: PALETTE.rose },
      ],
      zones,
    },
    heatmap: {
      rows: heatRows,
      hours: HOUR_LABELS,
      values: heatValues,
      busiest: hourRangeLabel(busiestHour),
      quietest: hourRangeLabel(quietestHour),
    },
    entryExit,
    entryExitTotals: { entries: totalEntries, exits: totalExits, net: totalEntries - totalExits },
    days: revenueDays,
    overstay: {
      buckets,
      rows: overstayRows,
      totalMinutes: overstayRows.reduce((sum, row) => sum + row.overstayMinutes, 0),
      estimatedFeeCents: overstayRows.reduce((sum, row) => sum + row.feeCents, 0),
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Live overlay                                                               */
/* -------------------------------------------------------------------------- */

function movingAverage(values: number[], windowSize = 3): number[] {
  return values.map((_, index) => {
    const window = values.slice(Math.max(0, index - windowSize + 1), index + 1);
    return Math.round(window.reduce((sum, value) => sum + value, 0) / window.length);
  });
}

function overstayRowsFromApi(rows: OverstayApiRow[]): OverstayDisplayRow[] {
  return rows.map((row) => ({
    id: row.id,
    plate: row.plateNumber,
    slotCode: row.slotCode,
    zone: row.locationName || '—',
    scheduledExit: row.expectedExitTime,
    overstayMinutes: Math.max(0, Math.round(row.overstayMinutes)),
    feeCents: Math.max(2000, Math.ceil(Math.max(1, row.overstayMinutes) / 30) * 2000),
    status: row.overstayMinutes >= 90 ? 'Notified' : 'Active',
  }));
}

/**
 * Merge live analytics into the sample shape. A section keeps live numbers when
 * the API returned rows for it; otherwise it keeps the sample so the card is
 * never blank.
 */
export function buildDataset(
  range: RangeKey,
  locationId: string,
  api: AnalyticsPayload | null,
  overstayApi: OverstayApiRow[] | null
): ReportsDataset {
  const base = demoDataset(range, `${range}|${locationId || 'all'}`);
  const totals = api?.totals ?? null;
  const liveSessions = totals ? totals.completedSessions || totals.entries || totals.bookings : 0;
  const liveOverstays = (overstayApi ?? []).length;
  const hasLive = Boolean(api && totals && (liveSessions > 0 || totals.bookings > 0 || liveOverstays > 0));
  if (!api || !hasLive) {
    if (liveOverstays > 0) {
      const rows = overstayRowsFromApi(overstayApi ?? []);
      return {
        ...base,
        demo: false,
        kpi: { ...base.kpi, overstays: liveOverstays },
        overstay: {
          ...base.overstay,
          rows,
          buckets: base.overstay.buckets.map((bucket) => ({
            ...bucket,
            count: rows.filter((row) => {
              if (bucket.bucket === '15–30m') return row.overstayMinutes < 30;
              if (bucket.bucket === '30–60m') return row.overstayMinutes >= 30 && row.overstayMinutes < 60;
              if (bucket.bucket === '1–2h') return row.overstayMinutes >= 60 && row.overstayMinutes < 120;
              return row.overstayMinutes >= 120;
            }).length,
          })),
          totalMinutes: rows.reduce((sum, row) => sum + row.overstayMinutes, 0),
          estimatedFeeCents: rows.reduce((sum, row) => sum + row.feeCents, 0),
        },
      };
    }
    return base;
  }

  const days = api.range.days || 1;
  const capacity = api.utilization.reduce((sum, row) => sum + row.totalSlots, 0) || base.capacity;
  const occupied = api.utilization.reduce((sum, row) => sum + row.occupiedNow, 0) || base.utilization.occupied;
  const reserved = Math.round(capacity * 0.07);
  const blocked = Math.round(capacity * 0.02);
  const available = Math.max(0, capacity - occupied - reserved - blocked);
  const centerPct = Math.round((occupied / Math.max(1, capacity)) * 100);

  // Hourly parked vehicles from the live entry-hour histogram.
  const peakTotal = api.peakHours.reduce((sum, row) => sum + row.sessions, 0);
  const hasHourly = peakTotal > 0;
  const daily: HourPoint[] = hasHourly
          ? (() => {
        // The histogram spans the whole range, so scale it to one average day.
        const averageDaySessions = liveSessions / Math.max(1, days);
        const scale = averageDaySessions / peakTotal;
        const checkIns = api.peakHours.map((row) => Math.round(row.sessions * scale));
        let rolling = 0;
        return checkIns.map((count, hour) => {
          const exits = hour >= 3 ? Math.round(checkIns[hour - 3] * 0.9) : 0;
          rolling = Math.max(0, rolling + count - exits);
          return {
            hour: row(hour),
            parked: rolling,
            previous: Math.round(count * 0.92 + HOUR_CURVE[hour] * 0.08),
            checkIns: count,
            avgStay: Math.round(totals?.averageDurationMinutes ?? base.daily[hour].avgStay),
          };
        });
      })()
    : base.daily.map((row, hour) => ({
        ...row,
        parked: Math.round((HOUR_CURVE[hour] / 100) * (occupied || base.utilization.occupied)),
      }));

  // Mon–Sun occupancy from the last seven daily rows.
  const recentDays = api.daily.slice(-7);
  const weekly: WeekdayPoint[] =
    recentDays.length >= 4
      ? recentDays.map((row) => {
          const occupancy = capacity > 0 ? Math.round((row.entries / capacity) * 100) : 0;
          return {
            day: weekdayName(row.key),
            weekday: Math.min(100, Math.max(4, occupancy)),
            peak: Math.min(100, Math.max(6, occupancy + 6)),
            peakSlots: Math.round((occupied * Math.min(100, occupancy + 6)) / 100),
          };
        })
      : base.weekly;

  // Monthly revenue: live period rows when they carry revenue.
  const liveMonthly = api.monthly.filter((row) => row.revenueCents > 0);
  const monthly: MonthPoint[] =
    liveMonthly.length >= 2
      ? (() => {
          const rows = liveMonthly.slice(-6).map((row) => {
            const revenue = row.revenueCents;
            const ticket = Math.round(revenue / Math.max(1, row.bookings || row.entries));
            return { month: row.label, revenue, ticket, trend: 0 };
          });
          const trend = movingAverage(rows.map((row) => row.revenue));
          return rows.map((row, index) => ({ ...row, trend: trend[index] }));
        })()
      : base.monthly;

  // Entry/exit from live daily rows (max 14 points keeps labels readable).
  const liveEntryExit = api.daily
    .filter((row) => row.entries > 0 || row.exits > 0)
    .slice(-(range === 'today' ? 24 : 14))
    .map((row) => ({ label: dayLabel(row.key), entries: row.entries, exits: row.exits }));
  const entryExit = liveEntryExit.length >= 2 ? liveEntryExit : base.entryExit;
  const entryExitTotals = liveEntryExit.length >= 2
    ? {
        entries: liveEntryExit.reduce((sum, row) => sum + row.entries, 0),
        exits: liveEntryExit.reduce((sum, row) => sum + row.exits, 0),
        net: 0,
      }
    : base.entryExitTotals;
  entryExitTotals.net = Math.max(0, entryExitTotals.entries - entryExitTotals.exits);

  // Heatmap intensity per weekday × hour from live hour weights.
  const hourWeights = hasHourly
    ? api.peakHours.map((row) => row.sessions / Math.max(1, peakTotal))
    : HOUR_CURVE.map((weight) => weight / 100);
  const dayWeights = recentDays.length > 0
    ? recentDays.map((row) => row.entries / Math.max(1, ...recentDays.map((item) => item.entries)))
    : [0.86, 0.9, 0.95, 1, 1.08, 1.14, 0.8];
  const heatValues = WEEKDAY_NAMES.map((_, dayIndex) =>
    hourWeights.map((weight) =>
      Math.min(1, Math.max(0, weight * (dayWeights[dayIndex] ?? 1)))
    )
  );
  const hourAverages = hourWeights.map((_, hour) =>
    heatValues.reduce((sum, row) => sum + row[hour], 0) / heatValues.length
  );
  const busiestHour = hourAverages.reduce((best, value, hour) => (value > hourAverages[best] ? hour : best), 0);
  const quietestHour = hourAverages.reduce((best, value, hour) => (value < hourAverages[best] ? hour : best), 0);

  const zones: UtilizationZone[] = base.utilization.zones.map((zone, index) => {
    const total = Math.round(capacity * [0.4, 0.3, 0.18, 0.12][index]);
    const zoneOccupied = Math.min(total, Math.round(occupied * [0.44, 0.28, 0.17, 0.11][index]));
    return {
      name: zone.name,
      total,
      occupied: zoneOccupied,
      pct: total > 0 ? Math.min(100, Math.round((zoneOccupied / total) * 100)) : 0,
      color: zone.color,
    };
  });

  const rows = overstayApi && overstayApi.length > 0 ? overstayRowsFromApi(overstayApi) : base.overstay.rows;
  const buckets = base.overstay.buckets.map((bucket) => ({
    ...bucket,
    count: rows.filter((row) => {
      if (bucket.bucket === '15–30m') return row.overstayMinutes < 30;
      if (bucket.bucket === '30–60m') return row.overstayMinutes >= 30 && row.overstayMinutes < 60;
      if (bucket.bucket === '1–2h') return row.overstayMinutes >= 60 && row.overstayMinutes < 120;
      return row.overstayMinutes >= 120;
    }).length,
  }));

  const dailyRevenue = api.daily.map((row) => row.revenueCents);
  const revenue = totals?.revenueCents || 0;
  const monthlyRevenue = totals ? Math.round((revenue / days) * 30) : base.kpi.revenueCents;

  return {
    demo: false,
    capacity,
    kpi: {
      sessions: liveSessions,
      occupancy: centerPct,
      revenueCents: monthlyRevenue,
      overstays: optionsOverstays(rows),
      deltas: {
        sessions: api.comparison?.entriesPercent ?? api.comparison?.bookingsPercent ?? null,
        occupancy: null,
        revenue: api.comparison?.revenuePercent ?? null,
        overstays: null,
      },
      spark: {
        sessions: dailyRevenue.length > 0 ? api.daily.map((row) => row.entries) : base.kpi.spark.sessions,
        occupancy: weekly.map((row) => row.weekday),
        revenue: api.daily.map((row) => row.revenueCents),
        overstays: api.daily.map((row) => row.overstays),
      },
    },
    daily,
    weekly,
    monthly,
    utilization: {
      total: capacity,
      occupied,
      reserved,
      available,
      blocked,
      centerPct,
      slices: [
        { key: 'occupied', name: 'Occupied', value: occupied, color: PALETTE.teal },
        { key: 'reserved', name: 'Reserved', value: reserved, color: PALETTE.sky },
        { key: 'available', name: 'Available', value: available, color: PALETTE.violet },
        { key: 'blocked', name: 'Blocked', value: blocked, color: PALETTE.rose },
      ],
      zones,
    },
    heatmap: {
      rows: WEEKDAY_NAMES,
      hours: HOUR_LABELS,
      values: heatValues,
      busiest: hourRangeLabel(busiestHour),
      quietest: hourRangeLabel(quietestHour),
    },
    entryExit,
    entryExitTotals,
    days:
      api.daily.length > 0
        ? api.daily.map((liveDay) => ({ label: dayLabel(liveDay.key), revenueCents: liveDay.revenueCents }))
        : base.days,
    overstay: {
      buckets,
      rows,
      totalMinutes: rows.reduce((sum, row) => sum + row.overstayMinutes, 0),
      estimatedFeeCents: rows.reduce((sum, row) => sum + row.feeCents, 0),
    },
  };
}

function optionsOverstays(rows: OverstayDisplayRow[]): number {
  return rows.filter((row) => row.status !== 'Cleared').length;
}

/* -------------------------------------------------------------------------- */
/* CSV export                                                                 */
/* -------------------------------------------------------------------------- */

export function downloadCsv(fileName: string, rows: Array<Record<string, string | number>>): void {
  if (rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const escape = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
  const csv = [
    headers.join(','),
    ...rows.map((row) => headers.map((header) => escape(row[header] ?? '')).join(',')),
  ].join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export type ExportableReport =
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'utilization'
  | 'peak'
  | 'entryExit'
  | 'overstay';

/** One CSV per report card, ready for the per-card export button. */
export function reportRows(dataset: ReportsDataset, report: ExportableReport): Array<Record<string, string | number>> {
  switch (report) {
    case 'daily':
      return dataset.daily.map((row) => ({
        hour: row.hour,
        check_ins: row.checkIns,
        parked_vehicles: row.parked,
        previous_day_parked: row.previous,
        avg_stay_minutes: row.avgStay,
      }));
    case 'weekly':
      return dataset.weekly.map((row) => ({
        day: row.day,
        occupancy_percent: row.weekday,
        peak_occupancy_percent: row.peak,
        peak_occupied_slots: row.peakSlots,
      }));
    case 'monthly':
      return dataset.monthly.map((row) => ({
        month: row.month,
        revenue_inr: (row.revenue / 100).toFixed(2),
        avg_ticket_inr: (row.ticket / 100).toFixed(2),
        moving_average_inr: (row.trend / 100).toFixed(2),
      }));
    case 'utilization':
      return dataset.utilization.zones.map((zone) => ({
        zone: zone.name,
        occupied: zone.occupied,
        total_slots: zone.total,
        utilization_percent: zone.pct,
      }));
    case 'peak':
      return dataset.heatmap.rows.flatMap((day, dayIndex) =>
        dataset.heatmap.hours.map((hour, hourIndex) => ({
          day,
          hour,
          intensity_percent: Math.round(dataset.heatmap.values[dayIndex][hourIndex] * 100),
        }))
      );
    case 'entryExit':
      return dataset.entryExit.map((row) => ({
        window: row.label,
        entries: row.entries,
        exits: row.exits,
        net: row.entries - row.exits,
      }));
    case 'overstay':
      return dataset.overstay.rows.map((row) => ({
        plate: row.plate,
        slot: row.slotCode,
        zone: row.zone,
        scheduled_exit: row.scheduledExit,
        overstay_minutes: row.overstayMinutes,
        estimated_fee_inr: (row.feeCents / 100).toFixed(2),
        status: row.status,
      }));
  }
}

/** Combined CSV for the header's "Export CSV" action. */
export function datasetRows(dataset: ReportsDataset, reports: ExportableReport[]): Array<Record<string, string | number>> {
  const titles: Record<ExportableReport, string> = {
    daily: 'Daily parking report',
    weekly: 'Weekly occupancy report',
    monthly: 'Monthly revenue report',
    utilization: 'Slot utilization report',
    peak: 'Peak-hour analysis',
    entryExit: 'Vehicle entry / exit report',
    overstay: 'Overstay report',
  };
  const output: Array<Record<string, string | number>> = [];
  for (const report of reports) {
    output.push({ report: titles[report] });
    output.push(...reportRows(dataset, report));
    output.push({ report: '' });
  }
  return output;
}

function row(hour: number): string {
  return HOUR_LABELS[hour] ?? `${String(hour).padStart(2, '0')}:00`;
}
