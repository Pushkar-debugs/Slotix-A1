import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import type { Server } from 'node:http';
import { createSlotixApp } from '../server.ts';
import { db, pool } from '../src/db/index.ts';
import {
  managerLocationAssignments,
  parkingLocations,
  parkingSlots,
  profiles,
} from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { resolveEffectiveRole } from '../src/middleware/auth.ts';

interface MockProfileRow {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  phone: string;
  role: 'normal_user' | 'parking_manager' | 'admin';
  status: string;
}

const USERS_BY_UID: Record<string, MockProfileRow> = {
  'uid-normal-1': {
    id: 101,
    uid: 'uid-normal-1',
    email: 'driver1@slotix.test',
    fullName: 'Driver One',
    phone: '',
    role: 'normal_user',
    status: 'active',
  },
  'uid-normal-2': {
    id: 102,
    uid: 'uid-normal-2',
    email: 'driver2@slotix.test',
    fullName: 'Driver Two',
    phone: '',
    role: 'normal_user',
    status: 'active',
  },
  'uid-manager-1': {
    id: 201,
    uid: 'uid-manager-1',
    email: 'manager1@slotix.test',
    fullName: 'Manager One',
    phone: '',
    role: 'parking_manager',
    status: 'active',
  },
  'uid-admin-1': {
    id: 301,
    uid: 'uid-admin-1',
    email: 'admin@slotix.test',
    fullName: 'Platform Admin',
    phone: '',
    role: 'admin',
    status: 'active',
  },
  'uid-suspended-1': {
    id: 401,
    uid: 'uid-suspended-1',
    email: 'suspended@slotix.test',
    fullName: 'Suspended User',
    phone: '',
    role: 'normal_user',
    status: 'suspended',
  },
};

function makeChain(resultRows: unknown[]) {
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve(resultRows),
    then: (resolve: (val: unknown[]) => void, reject?: (err: unknown) => void) =>
      Promise.resolve(resultRows).then(resolve, reject),
  };
  return chain;
}

describe('Phase 2: Authentication, RBAC & IDOR Verification', () => {
  let server: Server;
  let baseUrl = '';
  let activeUid = 'uid-normal-1';

  before(async () => {
    process.env.NODE_ENV = 'production';

    mock.method(adminAuth, 'verifyIdToken', async (token: string) => {
      if (token === 'expired-token') {
        const err = new Error('Token expired') as Error & { code: string };
        err.code = 'auth/id-token-expired';
        throw err;
      }
      if (token === 'revoked-token') {
        const err = new Error('Token revoked') as Error & { code: string };
        err.code = 'auth/id-token-revoked';
        throw err;
      }
      if (token === 'invalid-token') {
        throw new Error('Malformed JWT');
      }
      const user = USERS_BY_UID[token];
      if (!user) {
        throw new Error('Unknown test token');
      }
      activeUid = user.uid;
      return {
        uid: user.uid,
        email: user.email,
        email_verified: true,
        name: user.fullName,
      };
    });

    // Stateful lightweight DB stub keyed by Drizzle table reference
    mock.method(db, 'select', (projection?: Record<string, unknown>) => {
      const user = USERS_BY_UID[activeUid];
      const keys = projection ? Object.keys(projection) : [];
      const selectStack = new Error().stack || '';
      let selectedTable: unknown = null;

      const chain: Record<string, unknown> = {
        from: (table: unknown) => {
          selectedTable = table;
          return chain;
        },
        innerJoin: () => chain,
        leftJoin: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: () => Promise.resolve(resolveRows()),
        then: (resolve: (val: unknown[]) => void, reject?: (err: unknown) => void) =>
          Promise.resolve(resolveRows()).then(resolve, reject),
      };

      function resolveRows(): unknown[] {
        if (selectedTable === profiles) {
          // Admin listing /users vs single profile lookup in getOrCreateProfile
          if (keys.length === 0) {
            return [user];
          }
          return [user];
        }
        if (selectedTable === managerLocationAssignments) {
          if (user.role === 'parking_manager' || user.role === 'admin') {
            return [{ locationId: 1, name: 'Downtown Garage', code: 'SF-01' }];
          }
          return [];
        }
        if (selectedTable === parkingSlots) {
          // PATCH /slots/:slotId test targets slot 20 which belongs to unassigned
          // location 2. The lookup in the slot patch handler is the only
          // parkingSlots select issued from that source line, so keep it in sync
          // when managerRoutes.ts shifts.
          const slotPatchLookup = [232, 233, 234, 235, 236, 237, 238].some((line) =>
            selectStack.includes(`managerRoutes.ts:${line}`)
          );
          if (slotPatchLookup) {
            return [
              {
                id: 20,
                locationId: 2,
                zoneId: 2,
                slotCode: 'B-20',
                vehicleType: 'car',
                operationalStatus: 'available',
              },
            ];
          }
          return [
            {
              id: 1,
              locationId: 1,
              zoneId: 1,
              slotCode: 'A-01',
              vehicleType: 'car',
              operationalStatus: 'available',
            },
          ];
        }
        if (selectedTable === parkingLocations) {
          return [
            {
              id: 1,
              code: 'SF-01',
              name: 'Downtown Garage',
              address: '100 Main St',
              status: 'active',
            },
          ];
        }
        return [];
      }

      return chain;
    });

    const app = await createSlotixApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    mock.restoreAll();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    // Another suite may already have closed the shared pool; closing twice throws.
    await pool.end().catch(() => undefined);
  });

  it('enforces resolveEffectiveRole strictly (never trusts non-admin preview headers)', () => {
    assert.equal(resolveEffectiveRole('normal_user', 'admin'), 'normal_user');
    assert.equal(resolveEffectiveRole('normal_user', 'parking_manager'), 'normal_user');
    assert.equal(resolveEffectiveRole('parking_manager', 'admin'), 'parking_manager');
    assert.equal(resolveEffectiveRole('admin', 'parking_manager'), 'parking_manager');
    assert.equal(resolveEffectiveRole('admin', 'normal_user'), 'normal_user');
    assert.equal(resolveEffectiveRole('admin', 'superadmin'), 'admin');
  });

  it('rejects missing, expired, revoked, invalid tokens and suspended accounts', async () => {
    const noToken = await fetch(`${baseUrl}/api/me`);
    assert.equal(noToken.status, 401);

    const expired = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer expired-token' },
    });
    assert.equal(expired.status, 401);
    assert.match((await expired.json()).error, /expired/i);

    const revoked = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer revoked-token' },
    });
    assert.equal(revoked.status, 401);
    assert.match((await revoked.json()).error, /revoked/i);

    const invalid = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer invalid-token' },
    });
    assert.equal(invalid.status, 401);

    const suspended = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer uid-suspended-1' },
    });
    assert.equal(suspended.status, 403);
    assert.match((await suspended.json()).error, /suspended/i);
  });

  it('Role 1 (Normal User): accesses own endpoints, blocked from manager/admin, prevents IDOR & header spoofing', async () => {
    const me = await fetch(`${baseUrl}/api/me`, {
      headers: {
        Authorization: 'Bearer uid-normal-1',
        'x-slotix-role-view': 'admin',
      },
    });
    assert.equal(me.status, 200);
    const meBody = await me.json();
    assert.equal(meBody.profile.role, 'normal_user');
    assert.equal(meBody.effectiveRole, 'normal_user');
    assert.deepEqual(meBody.assignedLocations, []);

    const mgrAttempt = await fetch(`${baseUrl}/api/manager/dashboard`, {
      headers: {
        Authorization: 'Bearer uid-normal-1',
        'x-slotix-role-view': 'parking_manager',
      },
    });
    assert.equal(mgrAttempt.status, 403);

    const adminAttempt = await fetch(`${baseUrl}/api/admin/dashboard`, {
      headers: {
        Authorization: 'Bearer uid-normal-1',
        'x-slotix-role-view': 'admin',
      },
    });
    assert.equal(adminAttempt.status, 403);

    // IDOR: accessing another user's booking returns 404 without disclosure
    const idorBooking = await fetch(`${baseUrl}/api/bookings/999`, {
      headers: { Authorization: 'Bearer uid-normal-1' },
    });
    assert.equal(idorBooking.status, 404);

    const idorGate = await fetch(`${baseUrl}/api/bookings/999/gate-history`, {
      headers: { Authorization: 'Bearer uid-normal-1' },
    });
    assert.equal(idorGate.status, 404);

    const idorQr = await fetch(`${baseUrl}/api/bookings/999/qr-pass`, {
      headers: { Authorization: 'Bearer uid-normal-1' },
    });
    assert.equal(idorQr.status, 404);
  });

  it('Role 2 (Parking Manager): scoped to assigned locations only and blocked from admin routes', async () => {
    const assignedDash = await fetch(`${baseUrl}/api/manager/dashboard`, {
      headers: { Authorization: 'Bearer uid-manager-1' },
    });
    assert.equal(assignedDash.status, 200);

    const assignedSlots = await fetch(`${baseUrl}/api/manager/locations/1/slots`, {
      headers: { Authorization: 'Bearer uid-manager-1' },
    });
    assert.equal(assignedSlots.status, 200);

    // Unassigned location access must fail closed with 403
    const unassignedSlots = await fetch(`${baseUrl}/api/manager/locations/2/slots`, {
      headers: { Authorization: 'Bearer uid-manager-1' },
    });
    assert.equal(unassignedSlots.status, 403);

    const unassignedBookings = await fetch(`${baseUrl}/api/manager/bookings?locationId=2`, {
      headers: { Authorization: 'Bearer uid-manager-1' },
    });
    assert.equal(unassignedBookings.status, 403);

    const unassignedSlotPatch = await fetch(`${baseUrl}/api/manager/slots/20`, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer uid-manager-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ operationalStatus: 'maintenance' }),
    });
    assert.equal(unassignedSlotPatch.status, 403);

    const unassignedReport = await fetch(`${baseUrl}/api/manager/reports`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer uid-manager-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        locationId: 2,
        reportType: 'shift_handover',
        title: 'Unauthorized report',
        summary: 'Attempting to file report for unassigned facility.',
      }),
    });
    assert.equal(unassignedReport.status, 403);

    // Manager cannot access Admin or spoof admin header
    const adminAttempt = await fetch(`${baseUrl}/api/admin/users`, {
      headers: {
        Authorization: 'Bearer uid-manager-1',
        'x-slotix-role-view': 'admin',
      },
    });
    assert.equal(adminAttempt.status, 403);
  });

  it('Role 3 (Admin) & Admin Role-Preview Switching: enforces previewed role boundaries', async () => {
    // Native Admin accesses admin routes, blocked from manager-only routes without preview
    const adminUsers = await fetch(`${baseUrl}/api/admin/users`, {
      headers: { Authorization: 'Bearer uid-admin-1' },
    });
    assert.equal(adminUsers.status, 200);

    const selfDemote = await fetch(`${baseUrl}/api/admin/users/301`, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer uid-admin-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: 'normal_user' }),
    });
    assert.equal(selfDemote.status, 400);

    // An admin may open the manager workspace without a preview header: the
    // admin keeps admin routes and sees every facility through manager routes.
    const mgrWithoutPreview = await fetch(`${baseUrl}/api/manager/dashboard`, {
      headers: { Authorization: 'Bearer uid-admin-1' },
    });
    assert.equal(mgrWithoutPreview.status, 200);
    const mgrNoPreviewBody = await mgrWithoutPreview.json();
    assert.ok(mgrNoPreviewBody.summary.totalLocations >= 1);

    // Admin previewing Parking Manager: manager routes work, admin routes blocked
    const mgrWithPreview = await fetch(`${baseUrl}/api/manager/dashboard`, {
      headers: {
        Authorization: 'Bearer uid-admin-1',
        'x-slotix-role-view': 'parking_manager',
      },
    });
    assert.equal(mgrWithPreview.status, 200);

    const adminWhilePreviewingMgr = await fetch(`${baseUrl}/api/admin/users`, {
      headers: {
        Authorization: 'Bearer uid-admin-1',
        'x-slotix-role-view': 'parking_manager',
      },
    });
    assert.equal(adminWhilePreviewingMgr.status, 403);

    // Admin previewing Normal User: both admin & manager routes blocked
    const adminWhilePreviewingUser = await fetch(`${baseUrl}/api/admin/users`, {
      headers: {
        Authorization: 'Bearer uid-admin-1',
        'x-slotix-role-view': 'normal_user',
      },
    });
    assert.equal(adminWhilePreviewingUser.status, 403);

    const mgrWhilePreviewingUser = await fetch(`${baseUrl}/api/manager/dashboard`, {
      headers: {
        Authorization: 'Bearer uid-admin-1',
        'x-slotix-role-view': 'normal_user',
      },
    });
    assert.equal(mgrWhilePreviewingUser.status, 403);
  });
});
