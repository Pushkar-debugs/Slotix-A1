import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import type { Server } from 'node:http';
import { createSlotixApp } from '../server.ts';
import { db, pool } from '../src/db/index.ts';
import {
  auditLogs,
  bookings,
  cameras,
  cctvEvents,
  managerLocationAssignments,
  operationalReports,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  parkingZones,
  payments,
  profiles,
  supportReports,
  systemSettings,
  vehicles,
} from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';

const TEST_USERS = {
  'uid-admin-1': {
    id: 301,
    uid: 'uid-admin-1',
    email: 'admin@slotix.test',
    fullName: 'Platform Admin',
    phone: '',
    role: 'admin',
    status: 'active',
    createdAt: new Date(),
  },
  'uid-mgr-1': {
    id: 201,
    uid: 'uid-mgr-1',
    email: 'mgr1@slotix.test',
    fullName: 'Manager One',
    phone: '',
    role: 'parking_manager',
    status: 'active',
    createdAt: new Date(),
  },
  'uid-driver-1': {
    id: 101,
    uid: 'uid-driver-1',
    email: 'driver1@slotix.test',
    fullName: 'Driver One',
    phone: '',
    role: 'normal_user',
    status: 'active',
    createdAt: new Date(),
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
    supportedVehicleTypes: '["car"]',
    description: '',
    isDemoData: false,
  },
];

const TEST_ZONES = [
  { id: 1, locationId: 1, name: 'Level 1', floor: 'Level 1' },
  { id: 2, locationId: 2, name: 'Terminal Deck', floor: 'Level 1' },
];

const TEST_SLOTS = [
  { id: 1, locationId: 1, zoneId: 1, slotCode: 'A-01', vehicleType: 'car', operationalStatus: 'available', overrideReason: '' },
  { id: 2, locationId: 1, zoneId: 1, slotCode: 'A-02', vehicleType: 'car', operationalStatus: 'occupied', overrideReason: '' },
  { id: 3, locationId: 2, zoneId: 2, slotCode: 'B-01', vehicleType: 'car', operationalStatus: 'available', overrideReason: '' },
];

const TEST_PAYMENTS = [
  {
    id: 1,
    bookingId: 10,
    sessionId: null,
    userProfileId: 101,
    locationId: 1,
    amountCents: 1200,
    currency: 'USD',
    provider: 'razorpay_test',
    providerReference: 'order_10',
    paymentMethodLabel: 'Razorpay Test',
    status: 'verified',
    createdAt: new Date(),
  },
  {
    id: 2,
    bookingId: 11,
    sessionId: null,
    userProfileId: 101,
    locationId: 2,
    amountCents: 1600,
    currency: 'USD',
    provider: 'razorpay_test',
    providerReference: 'order_11',
    paymentMethodLabel: 'Razorpay Test',
    status: 'verified',
    createdAt: new Date(),
  },
  {
    id: 3,
    bookingId: 12,
    sessionId: null,
    userProfileId: 101,
    locationId: 1,
    amountCents: 500,
    currency: 'USD',
    provider: 'razorpay_test',
    providerReference: 'order_12',
    paymentMethodLabel: 'Razorpay Test',
    status: 'refunded',
    createdAt: new Date(),
  },
];

describe('Phase 8: Admin & Parking Manager Workspace Verification', () => {
  let server: Server | undefined;
  let baseUrl = '';
  let currentUid: keyof typeof TEST_USERS = 'uid-admin-1';

  let reportRows: Array<Record<string, unknown>> = [];
  let auditRows: Array<Record<string, unknown>> = [];
  let settingsRows = [
    {
      id: 1,
      key: 'ai_anpr_confidence_threshold',
      value: '0.85',
      category: 'ai_cctv',
      description: 'Minimum ANPR confidence before human review',
      updatedAt: new Date(),
    },
  ];
  let supportRows = [
    {
      id: 1,
      reportRef: 'SUP-2026-001',
      userProfileId: 101,
      locationId: 1,
      bookingId: 10,
      category: 'gate_issue',
      priority: 'high',
      subject: 'Scanner delay at exit',
      description: 'Took 2 tries to scan exit pass.',
      status: 'open',
      resolutionNotes: '',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];
  let slotRows = TEST_SLOTS.map((s) => ({ ...s }));
  let nextReportId = 1;
  let nextAuditId = 1;
  let prevNodeEnv: string | undefined;

  function makeExecutor(ctx: { locationId?: number; slotId?: number; settingKey?: string; supportId?: number } = {}) {
    return {
      select: (projection?: Record<string, unknown>) => {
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
          const currentUser = TEST_USERS[currentUid];
          if (targetTable === profiles) {
            if (projKeys.length === 0 && currentUser.role === 'admin' && ctx.locationId === undefined) {
              return Object.values(TEST_USERS);
            }
            return [currentUser];
          }
          if (targetTable === managerLocationAssignments) {
            return currentUser.role === 'parking_manager'
              ? [{ id: 1, managerProfileId: 201, locationId: 1, active: true }]
              : [];
          }
          if (targetTable === parkingLocations) {
            return currentUser.role === 'parking_manager'
              ? TEST_LOCATIONS.filter((l) => l.id === 1)
              : TEST_LOCATIONS;
          }
          if (targetTable === parkingZones) {
            return ctx.locationId
              ? TEST_ZONES.filter((z) => z.locationId === ctx.locationId)
              : TEST_ZONES;
          }
          if (targetTable === parkingSlots) {
            if (ctx.slotId) return slotRows.filter((s) => s.id === ctx.slotId);
            if (ctx.locationId) return slotRows.filter((s) => s.locationId === ctx.locationId);
            return currentUser.role === 'parking_manager'
              ? slotRows.filter((s) => s.locationId === 1)
              : slotRows;
          }
          if (targetTable === bookings) {
            return [
              { id: 10, locationId: 1, bookingRef: 'SLX-10' },
              { id: 11, locationId: 2, bookingRef: 'SLX-11' },
            ];
          }
          if (targetTable === parkingSessions) {
            if (projKeys.includes('session')) {
              return [
                {
                  session: { id: 1, bookingId: 10, locationId: 1, slotId: 2, entryTime: new Date(), status: 'active' },
                  bookingRef: 'SLX-10',
                  locationName: 'Downtown Garage',
                  slotCode: 'A-02',
                  plateNumber: 'DRV1001',
                },
              ];
            }
            return currentUser.role === 'parking_manager'
              ? [{ id: 1, locationId: 1, status: 'active' }]
              : [
                  { id: 1, locationId: 1, status: 'active' },
                  { id: 2, locationId: 2, status: 'active' },
                ];
          }
          if (targetTable === payments) {
            const scoped =
              currentUser.role === 'parking_manager'
                ? TEST_PAYMENTS.filter((p) => p.locationId === 1)
                : TEST_PAYMENTS;
            if (projKeys.includes('payment')) {
              return scoped.map((payment) => ({
                payment,
                bookingRef: `SLX-${payment.bookingId}`,
                locationName: payment.locationId === 1 ? 'Downtown Garage' : 'Airport Plaza',
                customerEmail: 'driver1@slotix.test',
              }));
            }
            if (currentUser.role === 'parking_manager' && !projKeys.includes('status')) {
              return scoped.filter((p) => p.status === 'verified');
            }
            return scoped;
          }
          if (targetTable === supportReports) {
            if (projKeys.includes('report')) {
              return supportRows.map((report) => ({
                report,
                customerName: 'Driver One',
                customerEmail: 'driver1@slotix.test',
              }));
            }
            return supportRows;
          }
          if (targetTable === cctvEvents) {
            return [];
          }
          if (targetTable === cameras) {
            return [];
          }
          if (targetTable === systemSettings) {
            return settingsRows;
          }
          if (targetTable === operationalReports) {
            return reportRows;
          }
          if (targetTable === auditLogs) {
            const combined = [
              ...auditRows,
              {
                id: 901,
                actorEmail: 'mgr1@slotix.test',
                actorRole: 'parking_manager',
                action: 'qr_entry_verified',
                entityType: 'booking',
                entityId: '10',
                metadataJson: JSON.stringify({ locationId: 1 }),
                createdAt: new Date(),
              },
              {
                id: 902,
                actorEmail: 'mgr2@slotix.test',
                actorRole: 'parking_manager',
                action: 'qr_entry_verified',
                entityType: 'booking',
                entityId: '11',
                metadataJson: JSON.stringify({ locationId: 2 }),
                createdAt: new Date(),
              },
            ];
            return currentUser.role === 'parking_manager'
              ? combined.filter((ev) =>
                  [
                    'qr_entry_verified',
                    'qr_exit_verified',
                    'manager_verified_entry',
                    'manager_verified_exit',
                  ].includes(String(ev.action))
                )
              : combined;
          }
          return [];
        }

        return chain;
      },
      insert: (table: unknown) => ({
        values: (vals: Record<string, unknown>) => {
          let row: Record<string, unknown> = { id: 1, ...vals };
          if (table === operationalReports) {
            row = { id: nextReportId++, ...vals, createdAt: new Date() };
            reportRows.push(row);
          } else if (table === auditLogs) {
            row = { id: nextAuditId++, ...vals, createdAt: new Date() };
            auditRows.push(row);
          }
          return {
            returning: () => Promise.resolve([row]),
            then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
              Promise.resolve([row]).then(res, rej),
          };
        },
      }),
      update: (table: unknown) => ({
        set: (vals: Record<string, unknown>) => ({
          where: () => {
            let updated: unknown[] = [];
            if (table === parkingSlots && ctx.slotId) {
              slotRows = slotRows.map((s) => (s.id === ctx.slotId ? { ...s, ...vals } : s));
              updated = slotRows.filter((s) => s.id === ctx.slotId);
            } else if (table === systemSettings && ctx.settingKey) {
              settingsRows = settingsRows.map((s) =>
                s.key === ctx.settingKey ? { ...s, ...vals } : s
              );
              updated = settingsRows.filter((s) => s.key === ctx.settingKey);
            } else if (table === supportReports && ctx.supportId) {
              supportRows = supportRows.map((r) =>
                r.id === ctx.supportId ? { ...r, ...vals } : r
              );
              updated = supportRows.filter((r) => r.id === ctx.supportId);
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

  let activeCtx: {
    locationId?: number;
    slotId?: number;
    settingKey?: string;
    supportId?: number;
  } = {};

  before(async () => {
    prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    delete process.env.OPENNVR_BASE_URL;

    mock.method(adminAuth, 'verifyIdToken', async (token: string) => {
      if (!(token in TEST_USERS)) throw new Error('Invalid token');
      const u = TEST_USERS[token as keyof typeof TEST_USERS];
      return { uid: u.uid, email: u.email, name: u.fullName };
    });
    mock.method(pool, 'query', async () => ({ rows: [{ ok: 1 }] }));
    mock.method(db, 'select', (proj?: Record<string, unknown>) =>
      makeExecutor(activeCtx).select(proj)
    );
    mock.method(db, 'insert', (table: unknown) => makeExecutor(activeCtx).insert(table));
    mock.method(db, 'update', (table: unknown) => makeExecutor(activeCtx).update(table));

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
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  beforeEach(() => {
    currentUid = 'uid-admin-1';
    activeCtx = {};
    reportRows = [];
    auditRows = [];
    nextReportId = 1;
    nextAuditId = 1;
    slotRows = TEST_SLOTS.map((s) => ({ ...s }));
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

  it('returns real backend KPIs, finance totals, security policies, and support handling for Admin with RBAC enforcement', async () => {
    // Non-admins blocked from Admin APIs
    assert.equal((await api('uid-driver-1', 'GET', '/api/admin/dashboard')).status, 403);
    assert.equal((await api('uid-mgr-1', 'GET', '/api/admin/dashboard')).status, 403);
    assert.equal((await api('uid-mgr-1', 'GET', '/api/admin/finance')).status, 403);

    // Admin dashboard aggregates real data and truthful OpenNVR status
    const dash = await api('uid-admin-1', 'GET', '/api/admin/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(dash.data.kpis.totalLocations, 2);
    assert.equal(dash.data.kpis.totalSlots, 3);
    assert.equal(dash.data.kpis.availableSlots, 2);
    assert.equal(dash.data.kpis.verifiedRevenueCents, 2800);
    assert.equal(dash.data.kpis.openSupportReports, 1);

    // Admin finance totals match verified & refunded rows
    const fin = await api('uid-admin-1', 'GET', '/api/admin/finance');
    assert.equal(fin.status, 200);
    assert.equal(fin.data.summary.verifiedGrossCents, 2800);
    assert.equal(fin.data.summary.refundedCents, 500);
    assert.equal(fin.data.summary.totalTransactions, 3);

    // Security setting & support report updates persist & audit
    activeCtx.settingKey = 'ai_anpr_confidence_threshold';
    const setRes = await api('uid-admin-1', 'PATCH', '/api/admin/settings/ai_anpr_confidence_threshold', {
      value: '0.90',
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.data.setting.value, '0.90');

    activeCtx.supportId = 1;
    const supRes = await api('uid-admin-1', 'PATCH', '/api/admin/support-reports/1', {
      status: 'resolved',
      resolutionNotes: 'Recalibrated exit gate tablet',
    });
    assert.equal(supRes.status, 200);
    assert.equal(supRes.data.report.status, 'resolved');

    // Self-demotion prevented
    const selfDemote = await api('uid-admin-1', 'PATCH', '/api/admin/users/301', {
      role: 'normal_user',
    });
    assert.equal(selfDemote.status, 400);
  });

  it('scopes Manager dashboard, slot overrides, finance, shift handover reports, and gate history strictly to assigned locations', async () => {
    // Normal user blocked from Manager APIs
    assert.equal((await api('uid-driver-1', 'GET', '/api/manager/dashboard')).status, 403);

    // Manager 1 sees ONLY location 1 metrics (1200 verified revenue, 2 slots, not location 2's 1600)
    const dash = await api('uid-mgr-1', 'GET', '/api/manager/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(dash.data.locations.length, 1);
    assert.equal(dash.data.locations[0].code, 'SF-01');
    assert.equal(dash.data.summary.totalSlots, 2);
    assert.equal(dash.data.summary.availableSlots, 1);
    assert.equal(dash.data.summary.totalVerifiedRevenueCents, 1200);

    // Unassigned location 2 slot access & override blocked with 403
    assert.equal((await api('uid-mgr-1', 'GET', '/api/manager/locations/2/slots')).status, 403);
    activeCtx.slotId = 3; // slot 3 belongs to location 2
    assert.equal(
      (
        await api('uid-mgr-1', 'PATCH', '/api/manager/slots/3', {
          operationalStatus: 'maintenance',
        })
      ).status,
      403
    );

    // Assigned slot 1 override succeeds & audits
    activeCtx.slotId = 1;
    const slotPatch = await api('uid-mgr-1', 'PATCH', '/api/manager/slots/1', {
      operationalStatus: 'maintenance',
      overrideReason: 'Barrier sensor calibration',
    });
    assert.equal(slotPatch.status, 200);
    assert.equal(slotPatch.data.slot.operationalStatus, 'maintenance');

    // Location-level finance strictly excludes unassigned location 2
    const fin = await api('uid-mgr-1', 'GET', '/api/manager/finance');
    assert.equal(fin.status, 200);
    assert.equal(fin.data.summary.grossCents, 1200);
    assert.equal(fin.data.summary.refundedCents, 500);
    assert.equal(fin.data.summary.verifiedCount, 1);

    // Shift handover report logs real slot/session/revenue snapshot inside metricsJson
    activeCtx.slotId = undefined;
    activeCtx.locationId = 1;
    const reportRes = await api('uid-mgr-1', 'POST', '/api/manager/reports', {
      locationId: 1,
      reportType: 'shift_handover',
      title: 'Evening Handover SF-01',
      summary: 'Completed gate check; Slot A-01 placed in maintenance for sensor calibration.',
    });
    assert.equal(reportRes.status, 201);
    const snap = JSON.parse(String(reportRes.data.report.metricsJson));
    assert.equal(snap.totalSlots, 2);
    assert.equal(snap.maintenanceSlots, 1);
    assert.equal(snap.verifiedRevenueCents, 1200);
    assert.ok(auditRows.some((a) => a.action === 'manager_report_created'));

    // Gate history returns ONLY location 1 audit events (filters out location 2 event #902)
    const gateRes = await api('uid-mgr-1', 'GET', '/api/manager/gate-history');
    assert.equal(gateRes.status, 200);
    assert.equal(gateRes.data.events.length, 1);
    assert.equal(gateRes.data.events[0].id, 901);
  });
});
