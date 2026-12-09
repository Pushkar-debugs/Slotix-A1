/**
 * Pure analytics helpers for the manager Reports & Analytics dashboard.
 *
 * Everything here operates on rows already read from PostgreSQL, so the numbers
 * shown in charts are always derived from real bookings, parking sessions,
 * payments and feedback — never from sample data.
 */

export interface AnalyticsBookingRow {
  id: number;
  locationId: number;
  status: string;
  createdAt: Date;
  startTime: Date;
  endTime: Date;
  totalAmountCents: number;
}

export interface AnalyticsSessionRow {
  id: number;
  locationId: number;
  slotId: number;
  entryTime: Date;
  expectedExitTime: Date;
  exitTime: Date | null;
  status: string;
  finalChargeCents: number;
  extendedMinutes: number;
}

export interface AnalyticsSlotRow {
  id: number;
  locationId: number;
  operationalStatus: string;
}

export interface AnalyticsPaymentRow {
  locationId: number;
  amountCents: number;
  status: string;
  createdAt: Date;
}

export interface AnalyticsFeedbackRow {
  locationId: number;
  rating: number;
  createdAt: Date;
}

export const OVERSTAY_GRACE_MINUTES = 15;

export function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0)
  );
}

export function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

export function startOfUtcWeek(date: Date): Date {
  const day = startOfUtcDay(date);
  const weekday = day.getUTCDay(); // 0 = Sunday
  return addUtcDays(day, -weekday);
}

export function startOfUtcMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function isoDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Minutes a session has run past its permitted exit time, ignoring a grace window. */
export function overstayMinutes(
  expectedExitTime: Date,
  referenceTime: Date,
  graceMinutes = OVERSTAY_GRACE_MINUTES
): number {
  const diffMinutes = Math.floor((referenceTime.getTime() - expectedExitTime.getTime()) / 60000);
  return Math.max(0, diffMinutes - graceMinutes);
}

export interface OverstayRow {
  sessionId: number;
  locationId: number;
  slotId: number;
  entryTime: Date;
  expectedExitTime: Date;
  overstayMinutes: number;
}

/** Active sessions whose elapsed time now exceeds their permitted duration. */
export function detectOverstays(
  sessions: AnalyticsSessionRow[],
  referenceTime: Date,
  graceMinutes = OVERSTAY_GRACE_MINUTES
): OverstayRow[] {
  return sessions
    .filter((session) => session.status === 'active' && !session.exitTime)
    .map((session) => ({
      sessionId: session.id,
      locationId: session.locationId,
      slotId: session.slotId,
      entryTime: session.entryTime,
      expectedExitTime: session.expectedExitTime,
      overstayMinutes: overstayMinutes(session.expectedExitTime, referenceTime, graceMinutes),
    }))
    .filter((row) => row.overstayMinutes > 0)
    .sort((a, b) => b.overstayMinutes - a.overstayMinutes);
}

interface DayBucket {
  key: string;
  label: string;
  bookings: number;
  entries: number;
  exits: number;
  revenueCents: number;
  overstays: number;
}

function emptyBucket(key: string, label: string): DayBucket {
  return { key, label, bookings: 0, entries: 0, exits: 0, revenueCents: 0, overstays: 0 };
}

/**
 * Daily activity series: bookings created per day, physical entries/exits,
 * verified revenue and overstay occurrences (sessions that exited late).
 */
export function buildDailySeries(params: {
  from: Date;
  to: Date;
  bookings: AnalyticsBookingRow[];
  sessions: AnalyticsSessionRow[];
  payments: AnalyticsPaymentRow[];
}): DayBucket[] {
  const buckets = new Map<string, DayBucket>();
  const first = startOfUtcDay(params.from);
  const last = startOfUtcDay(params.to);
  for (let cursor = first; cursor <= last; cursor = addUtcDays(cursor, 1)) {
    const key = isoDateKey(cursor);
    buckets.set(key, emptyBucket(key, key));
  }

  const ensure = (date: Date): DayBucket | null => {
    const key = isoDateKey(date);
    if (!buckets.has(key)) return null;
    return buckets.get(key)!;
  };

  for (const booking of params.bookings) {
    const bucket = ensure(booking.createdAt);
    if (bucket) bucket.bookings += 1;
  }
  for (const session of params.sessions) {
    const entryBucket = ensure(session.entryTime);
    if (entryBucket) entryBucket.entries += 1;
    if (session.exitTime) {
      const exitBucket = ensure(session.exitTime);
      if (exitBucket) {
        exitBucket.exits += 1;
        if (session.exitTime.getTime() > session.expectedExitTime.getTime()) {
          exitBucket.overstays += 1;
        }
      }
    }
  }
  for (const payment of params.payments) {
    if (payment.status !== 'verified') continue;
    const bucket = ensure(payment.createdAt);
    if (bucket) bucket.revenueCents += payment.amountCents;
  }

  return Array.from(buckets.values()).sort((a, b) => a.key.localeCompare(b.key));
}

export interface PeriodBucket {
  key: string;
  label: string;
  bookings: number;
  entries: number;
  exits: number;
  revenueCents: number;
}

function aggregatePeriods(
  daily: DayBucket[],
  keyFor: (date: Date) => Date,
  labelFor: (date: Date) => string
): PeriodBucket[] {
  const map = new Map<string, PeriodBucket>();
  for (const day of daily) {
    const date = new Date(`${day.key}T00:00:00.000Z`);
    const key = isoDateKey(keyFor(date));
    const existing = map.get(key);
    if (existing) {
      existing.bookings += day.bookings;
      existing.entries += day.entries;
      existing.exits += day.exits;
      existing.revenueCents += day.revenueCents;
    } else {
      map.set(key, {
        key,
        label: labelFor(date),
        bookings: day.bookings,
        entries: day.entries,
        exits: day.exits,
        revenueCents: day.revenueCents,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.key.localeCompare(b.key));
}

export function buildWeeklySeries(daily: DayBucket[]): PeriodBucket[] {
  return aggregatePeriods(
    daily,
    (date) => startOfUtcWeek(date),
    (date) => `Week of ${isoDateKey(startOfUtcWeek(date))}`
  );
}

export function buildMonthlySeries(daily: DayBucket[]): PeriodBucket[] {
  return aggregatePeriods(
    daily,
    (date) => startOfUtcMonth(date),
    (date) => {
      const month = startOfUtcMonth(date);
      return month.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    }
  );
}

export interface PeakHourBucket {
  hour: number;
  label: string;
  sessions: number;
}

/** Entry-hour histogram (0–23) built from real session entry timestamps. */
export function buildPeakHourHistogram(sessions: AnalyticsSessionRow[]): PeakHourBucket[] {
  const counts = Array.from({ length: 24 }, () => 0);
  for (const session of sessions) {
    const hour = session.entryTime.getUTCHours();
    counts[hour] += 1;
  }
  return counts.map((sessionsCount, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    sessions: sessionsCount,
  }));
}

export interface UtilizationRow {
  locationId: number;
  totalSlots: number;
  occupiedNow: number;
  sessions: number;
  utilizationPercent: number;
}

/**
 * Slot utilization per facility: occupied slot-hours divided by available
 * slot-hours across the selected window (capped at 100%).
 */
export function buildUtilization(params: {
  from: Date;
  to: Date;
  slots: AnalyticsSlotRow[];
  sessions: AnalyticsSessionRow[];
  now: Date;
}): UtilizationRow[] {
  const rangeStart = params.from.getTime();
  const rangeEnd = params.to.getTime();
  const rangeHours = Math.max(1, (rangeEnd - rangeStart) / (60 * 60 * 1000));

  const locationIds = Array.from(new Set(params.slots.map((slot) => slot.locationId)));
  return locationIds.map((locationId) => {
    const locationSlots = params.slots.filter((slot) => slot.locationId === locationId);
    let occupiedHours = 0;
    for (const session of params.sessions) {
      if (session.locationId !== locationId) continue;
      const start = Math.max(session.entryTime.getTime(), rangeStart);
      const end = Math.min(
        (session.exitTime ?? params.now).getTime(),
        rangeEnd
      );
      if (end > start) occupiedHours += (end - start) / (60 * 60 * 1000);
    }
    const capacityHours = Math.max(1, locationSlots.length) * rangeHours;
    return {
      locationId,
      totalSlots: locationSlots.length,
      occupiedNow: locationSlots.filter((slot) => slot.operationalStatus === 'occupied').length,
      sessions: params.sessions.filter((session) => session.locationId === locationId).length,
      utilizationPercent: Math.min(
        100,
        Math.round((occupiedHours / capacityHours) * 1000) / 10
      ),
    };
  });
}

export interface RangeTotals {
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

export function summarizeRange(params: {
  bookings: AnalyticsBookingRow[];
  sessions: AnalyticsSessionRow[];
  payments: AnalyticsPaymentRow[];
  feedback: AnalyticsFeedbackRow[];
  now: Date;
}): RangeTotals {
  const completed = params.sessions.filter((session) => session.exitTime);
  const durations = completed.map(
    (session) =>
      (session.exitTime!.getTime() - session.entryTime.getTime()) / (60 * 1000)
  );
  const overdueSessions = completed.filter(
    (session) => session.exitTime!.getTime() > session.expectedExitTime.getTime()
  );
  const peak = buildPeakHourHistogram(params.sessions).reduce(
    (best, bucket) => (bucket.sessions > best.sessions ? bucket : best),
    { hour: 0, label: '', sessions: 0 }
  );
  const revenueCents = params.payments
    .filter((payment) => payment.status === 'verified')
    .reduce((sum, payment) => sum + payment.amountCents, 0);
  const ratings = params.feedback.map((row) => row.rating);

  return {
    bookings: params.bookings.length,
    entries: params.sessions.length,
    exits: completed.length,
    completedSessions: completed.length,
    activeSessions: params.sessions.filter(
      (session) => session.status === 'active' && !session.exitTime
    ).length,
    revenueCents,
    averageDurationMinutes:
      durations.length > 0
        ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
        : 0,
    averageRating:
      ratings.length > 0
        ? Math.round((ratings.reduce((sum, value) => sum + value, 0) / ratings.length) * 10) / 10
        : null,
    feedbackCount: ratings.length,
    overstaySessions: overdueSessions.length,
    overstayMinutesTotal: overdueSessions.reduce(
      (sum, session) =>
        sum +
        Math.max(
          0,
          Math.floor(
            (session.exitTime!.getTime() - session.expectedExitTime.getTime()) / (60 * 1000)
          )
        ),
      0
    ),
    peakHour: peak.sessions > 0 ? peak.label : null,
  };
}

export interface CompareDelta {
  bookingsPercent: number | null;
  entriesPercent: number | null;
  revenuePercent: number | null;
}

export function compareTotals(current: RangeTotals, previous: RangeTotals): CompareDelta {
  const pct = (now: number, before: number): number | null => {
    if (before <= 0) return now > 0 ? 100 : null;
    return Math.round(((now - before) / before) * 1000) / 10;
  };
  return {
    bookingsPercent: pct(current.bookings, previous.bookings),
    entriesPercent: pct(current.entries, previous.entries),
    revenuePercent: pct(current.revenueCents, previous.revenueCents),
  };
}
