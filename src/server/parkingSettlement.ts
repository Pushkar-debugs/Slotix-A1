/**
 * Shared parking settlement rules used by both the manager gate-exit flow and
 * the automatic ANPR exit flow, so billing can never diverge between them.
 */

/** Grace period before overstay billing starts. */
export const OVERSTAY_GRACE_MINUTES = 15;

export function calculateActualDurationMinutes(entryTime: Date, exitTime: Date): number {
  return Math.max(1, Math.ceil((exitTime.getTime() - entryTime.getTime()) / 60000));
}

/**
 * Overstay charge in minor units: each started 30-minute block bills half the
 * location's hourly rate, after the grace window.
 */
export function calculateOverstayChargeCents(
  exitTime: Date,
  expectedExitTime: Date,
  hourlyRateCents: number,
  graceMinutes: number = OVERSTAY_GRACE_MINUTES
): { overstayMinutes: number; overstayChargeCents: number } {
  const overstayMinutes = Math.max(
    0,
    Math.ceil((exitTime.getTime() - expectedExitTime.getTime()) / 60000) - graceMinutes
  );
  const overstayChargeCents =
    overstayMinutes > 0
      ? Math.round((Math.ceil(overstayMinutes / 30) * hourlyRateCents) / 2)
      : 0;
  return { overstayMinutes, overstayChargeCents };
}
