import { and, eq, inArray, lt } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { bookings, parkingSlots, payments } from '../db/schema.ts';

export type BookingStatus =
  | 'pending_payment'
  | 'confirmed'
  | 'active'
  | 'completed'
  | 'cancelled';

export const ALLOWED_BOOKING_TRANSITIONS: Record<BookingStatus, ReadonlySet<BookingStatus>> = {
  pending_payment: new Set(['confirmed', 'cancelled']),
  confirmed: new Set(['active', 'cancelled']),
  active: new Set(['completed']),
  completed: new Set(),
  cancelled: new Set(),
};

export function canTransitionBookingStatus(from: string, to: BookingStatus): boolean {
  const allowed = ALLOWED_BOOKING_TRANSITIONS[from as BookingStatus];
  return Boolean(allowed && allowed.has(to));
}

/**
 * Authoritative server-side pricing calculation in 30-minute billable increments.
 */
export function calculateDurationChargeCents(
  startTime: Date,
  endTime: Date,
  hourlyRateCents: number
): number {
  const durationMinutes = Math.max(30, Math.ceil((endTime.getTime() - startTime.getTime()) / 60000));
  const billableHalfHours = Math.ceil(durationMinutes / 30);
  return Math.round((billableHalfHours * hourlyRateCents) / 2);
}

const DEFAULT_PENDING_HOLD_TTL_MINUTES = 30;

/**
 * Expires abandoned unpaid `pending_payment` holds older than PENDING_HOLD_TTL_MINUTES
 * so slots are not blocked indefinitely if checkout is abandoned.
 */
export async function expireStalePendingBookings(
  executor: Pick<typeof db, 'select' | 'update'> = db
): Promise<number> {
  const ttlMinutes = Math.max(
    5,
    Number(process.env.PENDING_HOLD_TTL_MINUTES || DEFAULT_PENDING_HOLD_TTL_MINUTES) ||
      DEFAULT_PENDING_HOLD_TTL_MINUTES
  );
  const cutoff = new Date(Date.now() - ttlMinutes * 60_000);
  const now = new Date();

  const expiredRows = await executor
    .update(bookings)
    .set({
      status: 'cancelled',
      paymentStatus: 'failed',
      cancellationReason: 'Unpaid reservation hold expired automatically',
      updatedAt: now,
    })
    .where(
      and(
        eq(bookings.status, 'pending_payment'),
        inArray(bookings.paymentStatus, ['pending', 'unpaid', 'failed']),
        lt(bookings.createdAt, cutoff)
      )
    )
    .returning({ id: bookings.id, slotId: bookings.slotId });

  if (expiredRows.length === 0) {
    return 0;
  }

  const expiredBookingIds = expiredRows.map((r) => r.id);
  await executor
    .update(payments)
    .set({ status: 'failed' })
    .where(and(inArray(payments.bookingId, expiredBookingIds), eq(payments.status, 'pending')));

  const slotIds = Array.from(new Set(expiredRows.map((r) => r.slotId)));
  if (slotIds.length > 0) {
    await executor
      .update(parkingSlots)
      .set({ operationalStatus: 'available', updatedAt: now })
      .where(and(inArray(parkingSlots.id, slotIds), eq(parkingSlots.operationalStatus, 'reserved')));
  }

  return expiredRows.length;
}
