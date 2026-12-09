import { and, eq, gt, lt } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { facilityClosures, operatingHours } from '../db/schema.ts';

type Executor = Pick<typeof db, 'select'>;

function minutesOfDay(time: string): number {
  const [hours, minutes] = time.split(':').map((value) => Number(value));
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return 0;
  return hours * 60 + minutes;
}

/**
 * Validates a booking window against the facility's configured opening hours
 * and temporary closures. Returns a human-readable rejection message, or null
 * when the window is allowed.
 *
 * A facility without operating_hours rows keeps its previous behaviour (always
 * bookable), so existing deployments are not blocked by this check.
 */
export async function checkOperatingWindow(
  executor: Executor,
  locationId: number,
  startTime: Date,
  endTime: Date
): Promise<string | null> {
  const closures = await executor
    .select()
    .from(facilityClosures)
    .where(
      and(
        eq(facilityClosures.locationId, locationId),
        lt(facilityClosures.startsAt, endTime),
        gt(facilityClosures.endsAt, startTime)
      )
    )
    .limit(1);

  if (closures.length > 0) {
    return `This facility is temporarily closed during the selected window${
      closures[0].reason ? `: ${closures[0].reason}` : '.'
    }`;
  }

  const hours = await executor
    .select()
    .from(operatingHours)
    .where(eq(operatingHours.locationId, locationId));

  if (hours.length === 0) return null;
  const byDay = new Map(hours.map((row) => [row.dayOfWeek, row]));

  const dayStart = Date.UTC(
    startTime.getUTCFullYear(),
    startTime.getUTCMonth(),
    startTime.getUTCDate()
  );
  const dayMs = 24 * 60 * 60 * 1000;

  for (
    let cursor = dayStart;
    cursor <= startOfUtcDay(endTime).getTime() || cursor === dayStart;
    cursor += dayMs
  ) {
    const day = new Date(cursor);
    const segmentStart = Math.max(startTime.getTime(), cursor);
    const segmentEnd = Math.min(endTime.getTime(), cursor + dayMs);
    if (segmentEnd <= segmentStart) continue;

    const config = byDay.get(day.getUTCDay());
    if (!config) continue;

    const openMinutes = minutesOfDay(config.openTime);
    const closeMinutes = minutesOfDay(config.closeTime);
    const startMinutes = Math.round((segmentStart - cursor) / 60000);
    const endMinutes = Math.round((segmentEnd - cursor) / 60000);

    if (config.isClosed) {
      return `The facility is closed on ${day.toISOString().slice(0, 10)}. Choose another date.`;
    }
    if (startMinutes < openMinutes || endMinutes > closeMinutes) {
      return `Bookings at this facility are only allowed between ${config.openTime} and ${config.closeTime} on ${day.toLocaleDateString(
        'en-US',
        { weekday: 'long', timeZone: 'UTC' }
      )}.`;
    }
  }

  return null;
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}
