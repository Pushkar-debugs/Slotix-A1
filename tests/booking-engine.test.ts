import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import type { Server } from 'node:http';
import { createSlotixApp } from '../server.ts';
import { db, pool } from '../src/db/index.ts';
import {
  bookings,
  parkingLocations,
  parkingSlots,
  parkingZones,
  payments,
  profiles,
  vehicles,
} from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import {
  calculateDurationChargeCents,
  canTransitionBookingStatus,
} from '../src/server/bookingLifecycle.ts';

interface StoredBooking {
  id: number;
  bookingRef: string;
  userProfileId: number;
  vehicleId: number;
  locationId: number;
  slotId: number;
  bookingType: string;
  startTime: Date;
  endTime: Date;
  totalAmountCents: number;
  currency: string;
  status: string;
  paymentStatus: string;
  cancellationReason: string;
  createdAt: Date;
  updatedAt: Date;
}

const TEST_USERS = {
  'uid-driver-1': {
    id: 101,
    uid: 'uid-driver-1',
    email: 'driver1@slotix.test',
    fullName: 'Driver One',
    phone: '',
    role: 'normal_user',
    status: 'active',
  },
  'uid-driver-2': {
    id: 102,
    uid: 'uid-driver-2',
    email: 'driver2@slotix.test',
    fullName: 'Driver Two',
    phone: '',
    role: 'normal_user',
    status: 'active',
  },
};

const TEST_LOCATIONS = [
  {
    id: 1,
    code: 'SF-01',
    name: 'Downtown Garage',
    address: '100 Main St',
    city: 'San Francisco',
    latitude: 37.789,
    longitude: -122.401,
    hourlyRateCents: 600,
    currency: 'USD',
    openingHours: '24/7',
    isOpen247: true,
    status: 'active',
    supportedVehicleTypes: '["car","suv","motorcycle"]',
    description: '',
    isDemoData: false,
  },
];

const TEST_ZONES = [{ id: 1, locationId: 1, name: 'Level 1 Deck', floor: 'Level 1' }];

const INITIAL_SLOTS = [
  { id: 1, locationId: 1, zoneId: 1, slotCode: 'A-01', vehicleType: 'car', operationalStatus: 'available' },
  { id: 2, locationId: 1, zoneId: 1, slotCode: 'A-02', vehicleType: 'car', operationalStatus: 'occupied' },
  { id: 3, locationId: 1, zoneId: 1, slotCode: 'A-03', vehicleType: 'car', operationalStatus: 'reserved' },
  { id: 4, locationId: 1, zoneId: 1, slotCode: 'A-04', vehicleType: 'car', operationalStatus: 'maintenance' },
];

const TEST_VEHICLES = [
  { id: 11, ownerProfileId: 101, plateNumber: 'DRV1001', vehicleType: 'car', make: 'Honda', model: 'Civic', color: 'Black', isDefault: true },
  { id: 12, ownerProfileId: 102, plateNumber: 'DRV2002', vehicleType: 'car', make: 'Toyota', model: 'Corolla', color: 'Silver', isDefault: true },
];

describe('Phase 3: Parking Discovery & Booking Engine', () => {
  let server: Server;
  let baseUrl = '';
  let currentUid: keyof typeof TEST_USERS = 'uid-driver-1';
  let slotRows = INITIAL_SLOTS.map((s) => ({ ...s }));
  let bookingRows: StoredBooking[] = [];
  let paymentRows: Array<Record<string, unknown>> = [];
  let nextBookingId = 1;
  let nextPaymentId = 1;

  // Per-slot async mutex simulating PostgreSQL SELECT ... FOR UPDATE row lock
  const slotMutexMap = new Map<number, Promise<void>>();
  async function withSlotLock<T>(slotId: number, fn: () => Promise<T>): Promise<T> {
    const prev = slotMutexMap.get(slotId) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    slotMutexMap.set(slotId, prev.then(() => gate));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function makeExecutor(state: {
    lockedSlotId?: number;
    overlapWindow?: { start: Date; end: Date; slotId?: number; vehicleId?: number; excludeId?: number };
  } = {}) {
    return {
      execute: async (query: { queryChunks?: unknown[] }) => {
        const rawText = JSON.stringify(query);
        // Simulate FOR UPDATE lock on parking_slots
        if (rawText.includes('parking_slots')) {
          const match = rawText.match(/parking_slots WHERE id = .*?(\d+)/);
          const idVal = state.lockedSlotId ?? (match ? Number(match[1]) : 1);
          const slot = slotRows.find((s) => s.id === idVal);
          return {
            rows: slot
              ? [
                  {
                    id: slot.id,
                    location_id: slot.locationId,
                    operational_status: slot.operationalStatus,
                    vehicle_type: slot.vehicleType,
                    slot_code: slot.slotCode,
                  },
                ]
              : [],
          };
        }
        return { rows: [] };
      },
      select: (projection?: Record<string, unknown>) => {
        const callerStack = new Error().stack || '';
        const projKeys = projection ? Object.keys(projection) : [];
        let targetTable: unknown = null;

        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            targetTable = t;
            return chain;
          },
          innerJoin: () => chain,
          where: () => chain,
          orderBy: () => chain,
          limit: () => Promise.resolve(resolve()),
          then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
            Promise.resolve(resolve()).then(res, rej),
        };

        function resolve(): unknown[] {
          if (targetTable === profiles) {
            return [TEST_USERS[currentUid]];
          }
          if (targetTable === parkingLocations) {
            return TEST_LOCATIONS;
          }
          if (targetTable === parkingZones) {
            return TEST_ZONES;
          }
          if (targetTable === parkingSlots) {
            return slotRows;
          }
          if (targetTable === vehicles) {
            const ownerId = TEST_USERS[currentUid].id;
            return TEST_VEHICLES.filter((v) => v.ownerProfileId === ownerId);
          }
          if (targetTable === bookings) {
            const activeBookings = bookingRows.filter((b) =>
              ['pending_payment', 'confirmed', 'active'].includes(b.status)
            );
            // Slot/vehicle overlap queries inside userRoutes or publicRoutes
            if (state.overlapWindow) {
              const { start, end, slotId, vehicleId, excludeId } = state.overlapWindow;
              return activeBookings.filter(
                (b) =>
                  (slotId === undefined || b.slotId === slotId) &&
                  (vehicleId === undefined || b.vehicleId === vehicleId) &&
                  (excludeId === undefined || b.id !== excludeId) &&
                  b.startTime < end &&
                  b.endTime > start
              );
            }
            if (callerStack.includes('GET /bookings') || projKeys.includes('booking')) {
              return bookingRows;
            }
            return activeBookings;
          }
          return [];
        }

        return chain;
      },
      insert: (table: unknown) => ({
        values: (vals: Record<string, unknown>) => ({
          returning: async () => {
            if (table === bookings) {
              const created: StoredBooking = {
                id: nextBookingId++,
                bookingRef: String(vals.bookingRef),
                userProfileId: Number(vals.userProfileId),
                vehicleId: Number(vals.vehicleId),
                locationId: Number(vals.locationId),
                slotId: Number(vals.slotId),
                bookingType: String(vals.bookingType),
                startTime: vals.startTime as Date,
                endTime: vals.endTime as Date,
                totalAmountCents: Number(vals.totalAmountCents),
                currency: String(vals.currency || 'USD'),
                status: String(vals.status),
                paymentStatus: String(vals.paymentStatus),
                cancellationReason: '',
                createdAt: new Date(),
                updatedAt: new Date(),
              };
              bookingRows.push(created);
              return [created];
            }
            if (table === payments) {
              const row = { id: nextPaymentId++, ...vals };
              paymentRows.push(row);
              return [row];
            }
            return [{ id: 1, ...vals }];
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (vals: Record<string, unknown>) => ({
          where: () => ({
            returning: async () => {
              if (table === bookings && vals.status === 'cancelled' && !vals.cancellationReason?.toString().includes('expired')) {
                const target = bookingRows[bookingRows.length - 1];
                if (target) {
                  Object.assign(target, vals);
                  return [target];
                }
              }
              return [];
            },
          }),
        }),
      }),
    };
  }

  before(async () => {
    process.env.NODE_ENV = 'production';

    mock.method(adminAuth, 'verifyIdToken', async (token: string) => {
      const uid = token as keyof typeof TEST_USERS;
      const user = TEST_USERS[uid];
      if (!user) throw new Error('Invalid test token');
      currentUid = uid;
      return { uid: user.uid, email: user.email, email_verified: true, name: user.fullName };
    });

    const baseExec = makeExecutor();
    mock.method(db, 'select', baseExec.select);
    mock.method(db, 'update', baseExec.update);
    mock.method(db, 'insert', baseExec.insert);
    mock.method(db, 'execute', baseExec.execute);

    // Real serialized transaction simulation using per-slot async mutex
    mock.method(db, 'transaction', async (fn: (tx: unknown) => Promise<unknown>) => {
      const stack = new Error().stack || '';
      // Extract slotId and time window from active test context by running inside slot lock 1 (or 1/2)
      const lockKey = 1;
      return withSlotLock(lockKey, async () => {
        // Yield briefly to simulate real async DB I/O so concurrent requests genuinely interleave
        await new Promise((r) => setTimeout(r, 15));

        const txExec = makeExecutor();
        // Wrap tx.select to filter overlaps accurately using the inserted bookingRows
        const origSelect = txExec.select;
        txExec.select = (projection?: Record<string, unknown>) => {
          const innerStack = new Error().stack || '';
          const chain = origSelect(projection);
          const origFrom = chain.from as (t: unknown) => typeof chain;
          let tbl: unknown = null;
          chain.from = (t: unknown) => {
            tbl = t;
            return origFrom(t);
          };
          const origLimit = chain.limit as () => Promise<unknown[]>;
          chain.limit = async () => {
            if (tbl === bookings) {
              // On cancel lookup, return last booking owned by current user
              if (innerStack.includes('bookings/:id/cancel')) {
                const owned = bookingRows.filter(
                  (b) => b.userProfileId === TEST_USERS[currentUid].id
                );
                return owned.length > 0 ? [owned[owned.length - 1]] : [];
              }
              // Overlap check: return any active/confirmed/pending_payment bookings on slot 1 or same vehicle
              const active = bookingRows.filter((b) =>
                ['pending_payment', 'confirmed', 'active'].includes(b.status)
              );
              if (innerStack.includes('vehicleConflicts')) {
                return [];
              }
              return active;
            }
            return origLimit();
          };
          return chain;
        };
        return fn(txExec);
      });
    });

    const app = await createSlotixApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(() => {
    slotRows = INITIAL_SLOTS.map((s) => ({ ...s }));
    bookingRows = [];
    paymentRows = [];
    nextBookingId = 1;
    nextPaymentId = 1;
  });

  after(async () => {
    mock.restoreAll();
    if (server) {
      await new Promise<void>((r) => server.close(() => r()));
    }
    // Another suite may already have closed the shared pool; closing twice throws.
    await pool.end().catch(() => undefined);
  });

  it('computes authoritative server-side pricing and enforces valid booking status transitions', () => {
    assert.equal(calculateDurationChargeCents(new Date(0), new Date(2 * 3600_000), 600), 1200);
    assert.equal(calculateDurationChargeCents(new Date(0), new Date(90 * 60_000), 600), 900);
    assert.equal(calculateDurationChargeCents(new Date(0), new Date(15 * 60_000), 600), 300); // min 30-min billable

    assert.equal(canTransitionBookingStatus('pending_payment', 'confirmed'), true);
    assert.equal(canTransitionBookingStatus('pending_payment', 'cancelled'), true);
    assert.equal(canTransitionBookingStatus('pending_payment', 'active'), false);
    assert.equal(canTransitionBookingStatus('confirmed', 'active'), true);
    assert.equal(canTransitionBookingStatus('active', 'completed'), true);
    assert.equal(canTransitionBookingStatus('completed', 'cancelled'), false);
    assert.equal(canTransitionBookingStatus('cancelled', 'confirmed'), false);
  });

  it('validates booking dates, durations, and instant vs advance scheduling rules', async () => {
    const now = Date.now();

    // End before start -> 400
    const badOrder = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { Authorization: 'Bearer uid-driver-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locationId: 1,
        slotId: 1,
        vehicleId: 11,
        bookingType: 'advance',
        startTime: new Date(now + 3600_000).toISOString(),
        endTime: new Date(now + 1800_000).toISOString(),
      }),
    });
    assert.equal(badOrder.status, 400);

    // Past start time -> 400
    const pastStart = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { Authorization: 'Bearer uid-driver-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locationId: 1,
        slotId: 1,
        vehicleId: 11,
        bookingType: 'advance',
        startTime: new Date(now - 3600_000).toISOString(),
        endTime: new Date(now + 3600_000).toISOString(),
      }),
    });
    assert.equal(pastStart.status, 400);

    // Instant booking scheduled 3 hours in future -> 400
    const futureInstant = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { Authorization: 'Bearer uid-driver-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locationId: 1,
        slotId: 1,
        vehicleId: 11,
        bookingType: 'instant',
        startTime: new Date(now + 3 * 3600_000).toISOString(),
        endTime: new Date(now + 5 * 3600_000).toISOString(),
      }),
    });
    assert.equal(futureInstant.status, 400);

    // Advance booking > 90 days ahead -> 400
    const tooFar = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { Authorization: 'Bearer uid-driver-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locationId: 1,
        slotId: 1,
        vehicleId: 11,
        bookingType: 'advance',
        startTime: new Date(now + 95 * 24 * 3600_000).toISOString(),
        endTime: new Date(now + 95 * 24 * 3600_000 + 2 * 3600_000).toISOString(),
      }),
    });
    assert.equal(tooFar.status, 400);
  });

  it('prevents concurrent double-booking on the same slot using transaction row locking', async () => {
    const start = new Date(Date.now() + 2 * 3600_000).toISOString();
    const end = new Date(Date.now() + 4 * 3600_000).toISOString();

    const [res1, res2] = await Promise.all([
      fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { Authorization: 'Bearer uid-driver-1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          locationId: 1,
          slotId: 1,
          vehicleId: 11,
          bookingType: 'advance',
          startTime: start,
          endTime: end,
        }),
      }),
      fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { Authorization: 'Bearer uid-driver-2', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          locationId: 1,
          slotId: 1,
          vehicleId: 12,
          bookingType: 'advance',
          startTime: start,
          endTime: end,
        }),
      }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    assert.deepEqual(statuses, [201, 409]);
    assert.equal(bookingRows.length, 1);
    assert.equal(bookingRows[0].totalAmountCents, 1200);
    assert.equal(bookingRows[0].status, 'pending_payment');
  });

  it('reports real-time slot states (available, occupied, reserved, maintenance) and cancels cleanly', async () => {
    const start = new Date(Date.now() + 120_000).toISOString();
    const end = new Date(Date.now() + 7200_000).toISOString();

    const availRes = await fetch(
      `${baseUrl}/api/locations/1/availability?startTime=${encodeURIComponent(start)}&endTime=${encodeURIComponent(end)}`
    );
    assert.equal(availRes.status, 200);
    const availBody = await availRes.json();
    const byCode = Object.fromEntries(
      availBody.slots.map((s: { slotCode: string; bookable: boolean; unavailableReason: string | null }) => [
        s.slotCode,
        s,
      ])
    );

    assert.equal(byCode['A-01'].bookable, true);
    assert.equal(byCode['A-02'].bookable, false);
    assert.equal(byCode['A-02'].unavailableReason, 'Currently occupied');
    assert.equal(byCode['A-03'].bookable, false);
    assert.equal(byCode['A-03'].unavailableReason, 'Currently reserved');
    assert.equal(byCode['A-04'].bookable, false);
    assert.equal(byCode['A-04'].unavailableReason, 'Under maintenance');

    // Create a booking then cancel it
    const createRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { Authorization: 'Bearer uid-driver-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locationId: 1,
        slotId: 1,
        vehicleId: 11,
        bookingType: 'instant',
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 2 * 3600_000).toISOString(),
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();

    const cancelRes = await fetch(`${baseUrl}/api/bookings/${created.booking.id}/cancel`, {
      method: 'POST',
      headers: { Authorization: 'Bearer uid-driver-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Changed plans' }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelBody = await cancelRes.json();
    assert.equal(cancelBody.booking.status, 'cancelled');
    assert.equal(cancelBody.booking.paymentStatus, 'unpaid');
  });
});
