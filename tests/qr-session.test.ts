import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import type { Server } from 'node:http';
import { createSlotixApp } from '../server.ts';
import { db, pool } from '../src/db/index.ts';
import {
  auditLogs,
  bookings,
  managerLocationAssignments,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  parkingZones,
  payments,
  profiles,
  qrGateEvents,
  vehicles,
} from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { issueQrPassToken, verifyQrPassToken } from '../src/server/qrToken.ts';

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

interface StoredSession {
  id: number;
  bookingId: number;
  userProfileId: number;
  vehicleId: number;
  locationId: number;
  slotId: number;
  entryTime: Date;
  expectedExitTime: Date;
  exitTime: Date | null;
  extendedMinutes: number;
  additionalChargeCents: number;
  finalChargeCents: number;
  status: string;
  entryMethod: string;
  exitMethod: string | null;
}

interface StoredQrEvent {
  id: number;
  tokenJti: string;
  purpose: string;
  bookingId: number;
  sessionId: number | null;
  locationId: number;
  slotId: number;
  verifiedByProfileId: number;
  actorRole: string;
  issuedAt: Date;
  expiresAt: Date;
  verifiedAt: Date;
}

interface StoredAuditLog {
  id: number;
  actorProfileId: number | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  metadataJson: string;
  createdAt: Date;
}

const TEST_QR_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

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
  'uid-mgr-1': {
    id: 201,
    uid: 'uid-mgr-1',
    email: 'mgr1@slotix.test',
    fullName: 'Manager One',
    phone: '',
    role: 'parking_manager',
    status: 'active',
  },
  'uid-mgr-2': {
    id: 202,
    uid: 'uid-mgr-2',
    email: 'mgr2@slotix.test',
    fullName: 'Manager Two',
    phone: '',
    role: 'parking_manager',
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
    supportedVehicleTypes: '["car","suv"]',
    description: '',
    isDemoData: false,
  },
  {
    id: 2,
    code: 'SF-02',
    name: 'Airport Plaza',
    address: '200 Bayshore',
    city: 'San Francisco',
    latitude: 37.621,
    longitude: -122.379,
    hourlyRateCents: 800,
    currency: 'USD',
    openingHours: '24/7',
    isOpen247: true,
    status: 'active',
    supportedVehicleTypes: '["car","suv"]',
    description: '',
    isDemoData: false,
  },
];

const TEST_ZONES = [
  { id: 1, locationId: 1, name: 'Level 1', floor: 'L1' },
  { id: 2, locationId: 2, name: 'Terminal A', floor: 'L1' },
];

const TEST_VEHICLES = [
  { id: 11, ownerProfileId: 101, plateNumber: 'DRV1001', vehicleType: 'car', make: 'Honda', model: 'Civic', color: 'Black', isDefault: true },
  { id: 12, ownerProfileId: 102, plateNumber: 'DRV2002', vehicleType: 'car', make: 'Toyota', model: 'Corolla', color: 'Silver', isDefault: true },
];

const TEST_ASSIGNMENTS = [
  { id: 1, managerProfileId: 201, locationId: 1 },
  { id: 2, managerProfileId: 202, locationId: 2 },
];

describe('Phase 4: QR Entry, Exit & Parking Session Lifecycle', () => {
  let server: Server | undefined;
  let baseUrl = '';
  let prevQrSecret: string | undefined;
  let prevNodeEnv: string | undefined;
  let currentUid: keyof typeof TEST_USERS = 'uid-driver-1';

  let slotRows: Array<{
    id: number;
    locationId: number;
    zoneId: number;
    slotCode: string;
    vehicleType: string;
    operationalStatus: string;
    updatedAt?: Date;
  }> = [];
  let bookingRows: StoredBooking[] = [];
  let sessionRows: StoredSession[] = [];
  let paymentRows: Array<Record<string, unknown>> = [];
  let qrEventRows: StoredQrEvent[] = [];
  let auditRows: StoredAuditLog[] = [];
  let nextSessionId = 1;
  let nextPaymentId = 1;
  let nextQrEventId = 1;
  let nextAuditId = 1;

  function makeExecutor(context: {
    requestedBookingId?: number;
    requestedSessionId?: number;
    requestedJti?: string;
    extensionProposedEnd?: Date;
    extensionCurrentEnd?: Date;
    extensionSlotId?: number;
    extensionBookingId?: number;
  } = {}) {
    return {
      execute: async (query: { queryChunks?: unknown[] }) => {
        const raw = JSON.stringify(query);
        if (raw.includes('FROM parking_slots')) {
          const slot = slotRows.find((s) =>
            context.extensionSlotId
              ? s.id === context.extensionSlotId
              : bookingRows.some(
                  (b) => b.id === context.requestedBookingId && b.slotId === s.id
                )
          ) ?? slotRows[0];
          return {
            rows: slot
              ? [
                  {
                    id: slot.id,
                    location_id: slot.locationId,
                    operational_status: slot.operationalStatus,
                  },
                ]
              : [],
          };
        }
        if (raw.includes('FROM audit_logs') && context.requestedJti) {
          const hit = auditRows.find(
            (a) =>
              (a.action === 'qr_entry_verified' || a.action === 'qr_exit_verified') &&
              a.metadataJson.includes(`"jti":"${context.requestedJti}"`)
          );
          return { rows: hit ? [{ id: hit.id }] : [] };
        }
        return { rows: [] };
      },
      select: (projection?: Record<string, unknown>) => {
        let targetTable: unknown = null;
        const projKeys = projection ? Object.keys(projection) : [];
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
          if (targetTable === managerLocationAssignments) {
            const mgr = TEST_USERS[currentUid];
            return TEST_ASSIGNMENTS.filter((a) => a.managerProfileId === mgr.id);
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
            return TEST_VEHICLES;
          }
          if (targetTable === qrGateEvents) {
            if (context.requestedJti) {
              return qrEventRows.filter((q) => q.tokenJti === context.requestedJti);
            }
            if (context.requestedBookingId) {
              return qrEventRows.filter((q) => q.bookingId === context.requestedBookingId);
            }
            return qrEventRows;
          }
          if (targetTable === auditLogs) {
            return auditRows;
          }
          if (targetTable === bookings) {
            // GET /api/bookings/:id/qr-pass joined query
            if (projKeys.includes('locationCode')) {
              const b = bookingRows.find(
                (r) =>
                  r.id === context.requestedBookingId &&
                  r.userProfileId === TEST_USERS[currentUid].id
              );
              if (!b) return [];
              const loc = TEST_LOCATIONS.find((l) => l.id === b.locationId)!;
              const slot = slotRows.find((s) => s.id === b.slotId)!;
              const zone = TEST_ZONES.find((z) => z.id === slot.zoneId);
              const veh = TEST_VEHICLES.find((v) => v.id === b.vehicleId)!;
              return [
                {
                  booking: b,
                  locationCode: loc.code,
                  locationName: loc.name,
                  slotCode: slot.slotCode,
                  floor: zone?.floor ?? 'L1',
                  plateNumber: veh.plateNumber,
                },
              ];
            }
            // POST /sessions/:id/extend parent booking status check
            if (
              projKeys.length === 1 &&
              projKeys[0] === 'status' &&
              context.extensionBookingId !== undefined
            ) {
              return bookingRows.filter((b) => b.id === context.extensionBookingId);
            }
            // POST /sessions/:id/extend future conflict query
            if (
              projKeys.length === 1 &&
              projKeys[0] === 'id' &&
              context.extensionProposedEnd &&
              context.extensionCurrentEnd &&
              context.extensionSlotId
            ) {
              return bookingRows.filter(
                (b) =>
                  b.slotId === context.extensionSlotId &&
                  b.id !== context.extensionBookingId &&
                  ['pending_payment', 'confirmed', 'active'].includes(b.status) &&
                  b.startTime < context.extensionProposedEnd! &&
                  b.endTime > context.extensionCurrentEnd!
              );
            }
            if (context.requestedBookingId !== undefined) {
              return bookingRows.filter((b) => b.id === context.requestedBookingId);
            }
            return bookingRows;
          }
          if (targetTable === parkingSessions) {
            if (
              context.requestedSessionId !== undefined &&
              context.requestedBookingId === undefined
            ) {
              const userId = TEST_USERS[currentUid].id;
              return sessionRows.filter(
                (s) => s.id === context.requestedSessionId && s.userProfileId === userId
              );
            }
            if (context.requestedBookingId !== undefined) {
              return sessionRows.filter((s) => s.bookingId === context.requestedBookingId);
            }
            return sessionRows;
          }
          return [];
        }

        return chain;
      },
      insert: (table: unknown) => ({
        values: (vals: Record<string, unknown>) => {
          let inserted: Record<string, unknown> | null = null;
          if (table === parkingSessions) {
            const row: StoredSession = {
              id: nextSessionId++,
              bookingId: Number(vals.bookingId),
              userProfileId: Number(vals.userProfileId),
              vehicleId: Number(vals.vehicleId),
              locationId: Number(vals.locationId),
              slotId: Number(vals.slotId),
              entryTime: vals.entryTime as Date,
              expectedExitTime: vals.expectedExitTime as Date,
              exitTime: null,
              extendedMinutes: 0,
              additionalChargeCents: 0,
              finalChargeCents: Number(vals.finalChargeCents),
              status: String(vals.status || 'active'),
              entryMethod: String(vals.entryMethod || 'qr_pass'),
              exitMethod: null,
            };
            sessionRows.push(row);
            inserted = row as unknown as Record<string, unknown>;
          } else if (table === qrGateEvents) {
            const row: StoredQrEvent = {
              id: nextQrEventId++,
              tokenJti: String(vals.tokenJti),
              purpose: String(vals.purpose),
              bookingId: Number(vals.bookingId),
              sessionId: vals.sessionId ? Number(vals.sessionId) : null,
              locationId: Number(vals.locationId),
              slotId: Number(vals.slotId),
              verifiedByProfileId: Number(vals.verifiedByProfileId),
              actorRole: String(vals.actorRole),
              issuedAt: vals.issuedAt as Date,
              expiresAt: vals.expiresAt as Date,
              verifiedAt: vals.verifiedAt as Date,
            };
            qrEventRows.push(row);
            inserted = row as unknown as Record<string, unknown>;
          } else if (table === auditLogs) {
            const row: StoredAuditLog = {
              id: nextAuditId++,
              actorProfileId: (vals.actorProfileId as number | null) ?? null,
              actorEmail: String(vals.actorEmail || ''),
              actorRole: String(vals.actorRole || ''),
              action: String(vals.action || ''),
              entityType: String(vals.entityType || ''),
              entityId: String(vals.entityId || ''),
              metadataJson: String(vals.metadataJson || '{}'),
              createdAt: new Date(),
            };
            auditRows.push(row);
            inserted = row as unknown as Record<string, unknown>;
          } else if (table === payments) {
            const row = { id: nextPaymentId++, ...vals };
            paymentRows.push(row);
            inserted = row;
          }

          return {
            returning: () => Promise.resolve(inserted ? [inserted] : []),
            then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
              Promise.resolve(inserted ? [inserted] : []).then(res, rej),
          };
        },
      }),
      update: (table: unknown) => ({
        set: (vals: Record<string, unknown>) => ({
          where: () => {
            let updated: unknown[] = [];
            if (table === bookings && context.requestedBookingId !== undefined) {
              bookingRows = bookingRows.map((b) =>
                b.id === context.requestedBookingId ? { ...b, ...vals } : b
              );
              updated = bookingRows.filter((b) => b.id === context.requestedBookingId);
            } else if (table === parkingSessions) {
              const targetId =
                context.requestedSessionId ??
                sessionRows.find((s) => s.bookingId === context.requestedBookingId)?.id;
              sessionRows = sessionRows.map((s) =>
                s.id === targetId ? { ...s, ...vals } : s
              );
              updated = sessionRows.filter((s) => s.id === targetId);
            } else if (table === parkingSlots) {
              const targetSlotId =
                context.extensionSlotId ??
                bookingRows.find((b) => b.id === context.requestedBookingId)?.slotId;
              slotRows = slotRows.map((s) =>
                s.id === targetSlotId ? { ...s, ...vals } : s
              );
              updated = slotRows.filter((s) => s.id === targetSlotId);
            }
            return {
              returning: () => Promise.resolve(updated),
              then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
                Promise.resolve(updated).then(res, rej),
            };
          },
        }),
      }),
    };
  }

  let activeContext: {
    requestedBookingId?: number;
    requestedSessionId?: number;
    requestedJti?: string;
    extensionProposedEnd?: Date;
    extensionCurrentEnd?: Date;
    extensionSlotId?: number;
    extensionBookingId?: number;
  } = {};

  before(async () => {
    prevQrSecret = process.env.QR_SIGNING_SECRET;
    prevNodeEnv = process.env.NODE_ENV;
    process.env.QR_SIGNING_SECRET = TEST_QR_SECRET;
    process.env.NODE_ENV = 'production';

    mock.method(adminAuth, 'verifyIdToken', async (token: string) => {
      if (!(token in TEST_USERS)) {
        throw new Error('Invalid test token');
      }
      const u = TEST_USERS[token as keyof typeof TEST_USERS];
      return { uid: u.uid, email: u.email, name: u.fullName };
    });

    mock.method(pool, 'query', async () => ({ rows: [{ ok: 1 }] }));

    mock.method(db, 'select', (proj?: Record<string, unknown>) =>
      makeExecutor(activeContext).select(proj)
    );
    mock.method(db, 'insert', (table: unknown) => makeExecutor(activeContext).insert(table));
    mock.method(db, 'update', (table: unknown) => makeExecutor(activeContext).update(table));
    mock.method(db, 'execute', (q: { queryChunks?: unknown[] }) =>
      makeExecutor(activeContext).execute(q)
    );
    mock.method(db, 'transaction', async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(makeExecutor(activeContext))
    );

    const app = await createSlotixApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server!.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    mock.restoreAll();
    if (prevQrSecret === undefined) {
      delete process.env.QR_SIGNING_SECRET;
    } else {
      process.env.QR_SIGNING_SECRET = prevQrSecret;
    }
    if (prevNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prevNodeEnv;
    }
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  beforeEach(() => {
    currentUid = 'uid-driver-1';
    activeContext = {};
    const now = Date.now();
    slotRows = [
      { id: 1, locationId: 1, zoneId: 1, slotCode: 'A-01', vehicleType: 'car', operationalStatus: 'reserved' },
      { id: 2, locationId: 1, zoneId: 1, slotCode: 'A-02', vehicleType: 'car', operationalStatus: 'maintenance' },
      { id: 3, locationId: 2, zoneId: 2, slotCode: 'B-01', vehicleType: 'car', operationalStatus: 'reserved' },
    ];
    bookingRows = [
      {
        id: 10,
        bookingRef: 'SLX-PAID-10',
        userProfileId: 101,
        vehicleId: 11,
        locationId: 1,
        slotId: 1,
        bookingType: 'instant',
        startTime: new Date(now - 5 * 60_000),
        endTime: new Date(now + 55 * 60_000),
        totalAmountCents: 600,
        currency: 'USD',
        status: 'confirmed',
        paymentStatus: 'paid',
        cancellationReason: '',
        createdAt: new Date(now - 10 * 60_000),
        updatedAt: new Date(now - 10 * 60_000),
      },
      {
        id: 11,
        bookingRef: 'SLX-UNPAID-11',
        userProfileId: 101,
        vehicleId: 11,
        locationId: 1,
        slotId: 1,
        bookingType: 'advance',
        startTime: new Date(now + 2 * 3600_000),
        endTime: new Date(now + 3 * 3600_000),
        totalAmountCents: 600,
        currency: 'USD',
        status: 'confirmed',
        paymentStatus: 'pending',
        cancellationReason: '',
        createdAt: new Date(now - 10 * 60_000),
        updatedAt: new Date(now - 10 * 60_000),
      },
      {
        id: 12,
        bookingRef: 'SLX-CANCEL-12',
        userProfileId: 101,
        vehicleId: 11,
        locationId: 1,
        slotId: 1,
        bookingType: 'instant',
        startTime: new Date(now - 5 * 60_000),
        endTime: new Date(now + 55 * 60_000),
        totalAmountCents: 600,
        currency: 'USD',
        status: 'cancelled',
        paymentStatus: 'paid',
        cancellationReason: 'Changed plans',
        createdAt: new Date(now - 10 * 60_000),
        updatedAt: new Date(now - 5 * 60_000),
      },
      {
        id: 13,
        bookingRef: 'SLX-MAINT-13',
        userProfileId: 101,
        vehicleId: 11,
        locationId: 1,
        slotId: 2,
        bookingType: 'instant',
        startTime: new Date(now - 5 * 60_000),
        endTime: new Date(now + 55 * 60_000),
        totalAmountCents: 600,
        currency: 'USD',
        status: 'confirmed',
        paymentStatus: 'paid',
        cancellationReason: '',
        createdAt: new Date(now - 10 * 60_000),
        updatedAt: new Date(now - 10 * 60_000),
      },
    ];
    sessionRows = [];
    paymentRows = [];
    qrEventRows = [];
    auditRows = [];
    nextSessionId = 1;
    nextPaymentId = 1;
    nextQrEventId = 1;
    nextAuditId = 1;
  });

  async function api(
    uid: keyof typeof TEST_USERS,
    method: string,
    path: string,
    body?: Record<string, unknown>
  ) {
    currentUid = uid;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${uid}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  it('rejects forged, tampered, expired, and malformed client-crafted QR payloads', async () => {
    const valid = issueQrPassToken({
      purpose: 'entry',
      bookingId: 10,
      bookingRef: 'SLX-PAID-10',
      userProfileId: 101,
      locationId: 1,
      locationCode: 'SF-01',
      slotId: 1,
      slotCode: 'A-01',
      plateNumber: 'DRV1001',
      ttlSeconds: 300,
    });
    assert.equal(valid.token.startsWith('SLXQR1.'), true);

    const parsedValid = verifyQrPassToken(valid.token);
    assert.equal(parsedValid.ok, true);

    // 1. Client-crafted raw JSON payload rejected
    const forgedRes = await api('uid-driver-1', 'POST', '/api/qr/verify', {
      token: JSON.stringify({ bookingId: 10, purpose: 'entry', userProfileId: 101 }),
    });
    assert.equal(forgedRes.status, 401);
    assert.equal(forgedRes.data.code, 'MALFORMED_TOKEN');

    // 2. Tampered signature rejected
    const parts = valid.token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.tampered_sig_0000`;
    const tamperedRes = await api('uid-driver-1', 'POST', '/api/qr/verify', { token: tampered });
    assert.equal(tamperedRes.status, 401);
    assert.equal(tamperedRes.data.code, 'INVALID_SIGNATURE');

    // 3. Expired QR token rejected and audited
    const expired = issueQrPassToken({
      purpose: 'entry',
      bookingId: 10,
      bookingRef: 'SLX-PAID-10',
      userProfileId: 101,
      locationId: 1,
      locationCode: 'SF-01',
      slotId: 1,
      slotCode: 'A-01',
      plateNumber: 'DRV1001',
      ttlSeconds: 60,
      nowMs: Date.now() - 3600_000,
    });
    const expiredRes = await api('uid-driver-1', 'POST', '/api/qr/verify', {
      token: expired.token,
    });
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.data.code, 'EXPIRED_TOKEN');
    assert.ok(auditRows.some((a) => a.action === 'qr_verification_rejected'));
  });

  it('blocks unauthorized users/managers and facility mismatches (anti-IDOR & RBAC)', async () => {
    activeContext.requestedBookingId = 10;
    const passRes = await api('uid-driver-1', 'GET', '/api/bookings/10/qr-pass?purpose=entry');
    assert.equal(passRes.status, 200);
    const entryToken = String(passRes.data.token);
    const verified = verifyQrPassToken(entryToken);
    assert.equal(verified.ok, true);
    if (!verified.ok) return;
    activeContext.requestedJti = verified.claims.jti;

    // 1. Another normal user cannot request pass or verify someone else's booking
    const otherUserPass = await api('uid-driver-2', 'GET', '/api/bookings/10/qr-pass?purpose=entry');
    assert.equal(otherUserPass.status, 404);

    const unauthDriverVerify = await api('uid-driver-2', 'POST', '/api/qr/verify', {
      token: entryToken,
    });
    assert.equal(unauthDriverVerify.status, 403);
    assert.equal(unauthDriverVerify.data.code, 'UNAUTHORIZED_GATE_ACTOR');

    // 2. Unassigned parking manager (assigned to location 2, booking is at location 1) is rejected
    const unassignedMgrVerify = await api('uid-mgr-2', 'POST', '/api/qr/verify', {
      token: entryToken,
    });
    assert.equal(unassignedMgrVerify.status, 403);
    assert.equal(unassignedMgrVerify.data.code, 'UNAUTHORIZED_GATE_ACTOR');

    // 3. Expected location mismatch check
    const wrongFacility = await api('uid-mgr-1', 'POST', '/api/qr/verify', {
      token: entryToken,
      expectedLocationId: 2,
    });
    assert.equal(wrongFacility.status, 403);
    assert.equal(wrongFacility.data.code, 'LOCATION_MISMATCH');
  });

  it('rejects unpaid, cancelled, and maintenance-slot bookings before gate entry', async () => {
    // Unpaid booking
    activeContext.requestedBookingId = 11;
    const unpaidPassRes = await api('uid-driver-1', 'GET', '/api/bookings/11/qr-pass?purpose=entry');
    assert.equal(unpaidPassRes.status, 409);

    const syntheticUnpaid = issueQrPassToken({
      purpose: 'entry',
      bookingId: 11,
      bookingRef: 'SLX-UNPAID-11',
      userProfileId: 101,
      locationId: 1,
      locationCode: 'SF-01',
      slotId: 1,
      slotCode: 'A-01',
      plateNumber: 'DRV1001',
      ttlSeconds: 300,
    });
    activeContext.requestedJti = syntheticUnpaid.claims.jti;
    const unpaidVerify = await api('uid-mgr-1', 'POST', '/api/qr/verify', {
      token: syntheticUnpaid.token,
    });
    assert.equal(unpaidVerify.status, 409);
    assert.equal(unpaidVerify.data.code, 'PAYMENT_REQUIRED');

    // Cancelled booking
    activeContext.requestedBookingId = 12;
    const syntheticCancel = issueQrPassToken({
      purpose: 'entry',
      bookingId: 12,
      bookingRef: 'SLX-CANCEL-12',
      userProfileId: 101,
      locationId: 1,
      locationCode: 'SF-01',
      slotId: 1,
      slotCode: 'A-01',
      plateNumber: 'DRV1001',
      ttlSeconds: 300,
    });
    activeContext.requestedJti = syntheticCancel.claims.jti;
    const cancelVerify = await api('uid-mgr-1', 'POST', '/api/qr/verify', {
      token: syntheticCancel.token,
    });
    assert.equal(cancelVerify.status, 409);
    assert.equal(cancelVerify.data.code, 'BOOKING_CANCELLED');

    // Maintenance slot
    activeContext.requestedBookingId = 13;
    const syntheticMaint = issueQrPassToken({
      purpose: 'entry',
      bookingId: 13,
      bookingRef: 'SLX-MAINT-13',
      userProfileId: 101,
      locationId: 1,
      locationCode: 'SF-01',
      slotId: 2,
      slotCode: 'A-02',
      plateNumber: 'DRV1001',
      ttlSeconds: 300,
    });
    activeContext.requestedJti = syntheticMaint.claims.jti;
    const maintVerify = await api('uid-mgr-1', 'POST', '/api/qr/verify', {
      token: syntheticMaint.token,
    });
    assert.equal(maintVerify.status, 409);
    assert.equal(maintVerify.data.code, 'SLOT_IN_MAINTENANCE');
  });

  it('enforces full lifecycle: QR entry -> replay/duplicate guard -> extension conflict/success -> exit with duration & overstay', async () => {
    // 1. Issue signed entry QR pass
    activeContext.requestedBookingId = 10;
    const entryPassRes = await api('uid-driver-1', 'GET', '/api/bookings/10/qr-pass?purpose=entry');
    assert.equal(entryPassRes.status, 200);
    const entryToken = String(entryPassRes.data.token);
    const parsedEntry = verifyQrPassToken(entryToken);
    assert.equal(parsedEntry.ok, true);
    if (!parsedEntry.ok) return;

    // 2. Assigned manager verifies entry QR
    activeContext.requestedJti = parsedEntry.claims.jti;
    const entryVerify = await api('uid-mgr-1', 'POST', '/api/qr/verify', {
      token: entryToken,
      expectedLocationId: 1,
      expectedPurpose: 'entry',
    });
    assert.equal(entryVerify.status, 201);
    assert.equal(entryVerify.data.verified, true);
    assert.equal(entryVerify.data.action, 'entry');
    assert.equal(sessionRows.length, 1);
    assert.equal(slotRows.find((s) => s.id === 1)?.operationalStatus, 'occupied');
    assert.equal(bookingRows.find((b) => b.id === 10)?.status, 'active');
    assert.equal(qrEventRows.length, 1);

    // 3. Replaying the exact same entry QR token fails with 409 TOKEN_REPLAYED
    const replayEntry = await api('uid-mgr-1', 'POST', '/api/qr/verify', { token: entryToken });
    assert.equal(replayEntry.status, 409);
    assert.equal(replayEntry.data.code, 'TOKEN_REPLAYED');

    // 4. Issuing another entry QR pass for an already active booking fails
    const secondEntryPass = await api('uid-driver-1', 'GET', '/api/bookings/10/qr-pass?purpose=entry');
    assert.equal(secondEntryPass.status, 409);

    // 5. Session extension checks future conflicting reservation
    const sess = sessionRows[0];
    const conflictingBooking: StoredBooking = {
      id: 99,
      bookingRef: 'SLX-NEXT-99',
      userProfileId: 102,
      vehicleId: 12,
      locationId: 1,
      slotId: 1,
      bookingType: 'advance',
      startTime: new Date(sess.expectedExitTime.getTime() + 15 * 60_000),
      endTime: new Date(sess.expectedExitTime.getTime() + 75 * 60_000),
      totalAmountCents: 600,
      currency: 'USD',
      status: 'confirmed',
      paymentStatus: 'paid',
      cancellationReason: '',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    bookingRows.push(conflictingBooking);

    activeContext.requestedSessionId = sess.id;
    activeContext.extensionSlotId = sess.slotId;
    activeContext.extensionBookingId = sess.bookingId;
    activeContext.extensionCurrentEnd = sess.expectedExitTime;
    activeContext.extensionProposedEnd = new Date(sess.expectedExitTime.getTime() + 30 * 60_000);

    const conflictExt = await api('uid-driver-1', 'POST', `/api/sessions/${sess.id}/extend`, {
      additionalMinutes: 30,
    });
    assert.equal(conflictExt.status, 409);

    // Remove the conflicting reservation -> extension now succeeds
    bookingRows = bookingRows.filter((b) => b.id !== 99);
    const okExt = await api('uid-driver-1', 'POST', `/api/sessions/${sess.id}/extend`, {
      additionalMinutes: 60,
    });
    assert.equal(okExt.status, 200);
    assert.equal(okExt.data.addedChargeCents, 600);
    assert.equal(sessionRows[0].extendedMinutes, 60);

    // 6. Simulate elapsed overstay (entered 90m ago, expected exit 30m ago -> 15m after 15m grace)
    sessionRows[0].entryTime = new Date(Date.now() - 90 * 60_000);
    sessionRows[0].expectedExitTime = new Date(Date.now() - 30 * 60_000);

    // Issue exit QR pass & verify exit
    activeContext.requestedBookingId = 10;
    const exitPassRes = await api('uid-driver-1', 'GET', '/api/bookings/10/qr-pass?purpose=exit');
    assert.equal(exitPassRes.status, 200);
    const exitToken = String(exitPassRes.data.token);
    const parsedExit = verifyQrPassToken(exitToken);
    assert.equal(parsedExit.ok, true);
    if (!parsedExit.ok) return;

    activeContext.requestedJti = parsedExit.claims.jti;
    const exitRes = await api('uid-driver-1', 'POST', `/api/sessions/${sess.id}/exit`, {
      qrToken: exitToken,
    });
    assert.equal(exitRes.status, 200);
    assert.ok(exitRes.data.actualDurationMinutes >= 89);
    assert.ok(exitRes.data.overstayChargeCents > 0);
    assert.equal(sessionRows[0].status, 'completed');
    assert.ok(sessionRows[0].exitTime instanceof Date);
    assert.equal(slotRows.find((s) => s.id === 1)?.operationalStatus, 'available');
    assert.equal(bookingRows.find((b) => b.id === 10)?.status, 'completed');
    assert.ok(auditRows.some((a) => a.action === 'qr_exit_verified'));

    // 7. Replaying exit QR fails
    const replayExit = await api('uid-driver-1', 'POST', `/api/sessions/${sess.id}/exit`, {
      qrToken: exitToken,
    });
    assert.equal(replayExit.status, 409);
    assert.equal(replayExit.data.code, 'TOKEN_REPLAYED');
  });
});
