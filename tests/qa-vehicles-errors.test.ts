import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import type { Server } from 'node:http';
import { createSlotixApp } from '../server.ts';
import { db, pool } from '../src/db/index.ts';
import { bookings, profiles, vehicles } from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';

interface StoredVehicle {
  id: number;
  ownerProfileId: number;
  plateNumber: string;
  vehicleType: string;
  make: string;
  model: string;
  color: string;
  isDefault: boolean;
  createdAt: Date;
}

describe('Phase 9 QA: User Sync, Vehicle Registration & Global Error Handling', () => {
  let server: Server | undefined;
  let baseUrl = '';
  let prevNodeEnv: string | undefined;

  let profileRow = {
    id: 101,
    uid: 'uid-driver-qa',
    email: 'qa-driver@slotix.test',
    fullName: 'QA Driver',
    phone: '',
    role: 'normal_user',
    status: 'active',
  };
  let vehicleRows: StoredVehicle[] = [];
  let activeBookingVehicleIds = new Set<number>();
  let nextVehicleId = 1;

  let activeCtx: { vehicleId?: number } = {};

  function makeExecutor(ctx: typeof activeCtx) {
    return {
      select: (projection?: Record<string, unknown>) => {
        const projKeys = projection ? Object.keys(projection) : [];
        let targetTable: unknown = null;
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            targetTable = t;
            return chain;
          },
          where: () => chain,
          orderBy: () => chain,
          limit: () => Promise.resolve(resolve()),
          then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
            Promise.resolve(resolve()).then(res, rej),
        };
        function resolve(): unknown[] {
          if (targetTable === profiles) return [profileRow];
          if (targetTable === vehicles) {
            if (ctx.vehicleId !== undefined && projKeys.length === 1 && projKeys[0] === 'id') {
              return vehicleRows.filter((v) => v.id === ctx.vehicleId);
            }
            return vehicleRows;
          }
          if (targetTable === bookings) {
            return ctx.vehicleId && activeBookingVehicleIds.has(ctx.vehicleId)
              ? [{ id: 99 }]
              : [];
          }
          return [];
        }
        return chain;
      },
      insert: (table: unknown) => ({
        values: (vals: Record<string, unknown>) => {
          let row: Record<string, unknown> = { id: 1, ...vals };
          if (table === vehicles) {
            const v: StoredVehicle = {
              id: nextVehicleId++,
              ownerProfileId: Number(vals.ownerProfileId),
              plateNumber: String(vals.plateNumber),
              vehicleType: String(vals.vehicleType),
              make: String(vals.make || ''),
              model: String(vals.model || ''),
              color: String(vals.color || ''),
              isDefault: Boolean(vals.isDefault),
              createdAt: new Date(),
            };
            vehicleRows.push(v);
            row = v as unknown as Record<string, unknown>;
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
            if (table === profiles) {
              profileRow = { ...profileRow, ...vals };
              updated = [profileRow];
            } else if (table === vehicles) {
              if (vals.isDefault === false) {
                vehicleRows = vehicleRows.map((v) => ({ ...v, isDefault: false }));
                updated = vehicleRows;
              } else if (ctx.vehicleId !== undefined) {
                vehicleRows = vehicleRows.map((v) =>
                  v.id === ctx.vehicleId ? { ...v, ...vals } : v
                );
                updated = vehicleRows.filter((v) => v.id === ctx.vehicleId);
              }
            }
            return {
              returning: () => Promise.resolve(updated),
              then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
                Promise.resolve(updated).then(res, rej),
            };
          },
        }),
      }),
      delete: (table: unknown) => ({
        where: () => {
          let deleted: unknown[] = [];
          if (table === vehicles && ctx.vehicleId !== undefined) {
            deleted = vehicleRows.filter((v) => v.id === ctx.vehicleId);
            vehicleRows = vehicleRows.filter((v) => v.id !== ctx.vehicleId);
          }
          return {
            returning: () => Promise.resolve(deleted),
            then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
              Promise.resolve(deleted).then(res, rej),
          };
        },
      }),
    };
  }

  before(async () => {
    prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    mock.method(adminAuth, 'verifyIdToken', async () => ({
      uid: profileRow.uid,
      email: profileRow.email,
      name: profileRow.fullName,
    }));
    mock.method(pool, 'query', async () => ({ rows: [{ ok: 1 }] }));
    mock.method(db, 'select', (proj?: Record<string, unknown>) =>
      makeExecutor(activeCtx).select(proj)
    );
    mock.method(db, 'insert', (table: unknown) => makeExecutor(activeCtx).insert(table));
    mock.method(db, 'update', (table: unknown) => makeExecutor(activeCtx).update(table));
    mock.method(db, 'delete', (table: unknown) => makeExecutor(activeCtx).delete(table));
    mock.method(db, 'transaction', async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(makeExecutor(activeCtx))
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
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  beforeEach(() => {
    activeCtx = {};
    vehicleRows = [];
    activeBookingVehicleIds = new Set();
    nextVehicleId = 1;
  });

  it('supports profile sync, vehicle registration/default/deletion lifecycle, and active-booking guard', async () => {
    const meRes = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer qa-token' },
    });
    assert.equal(meRes.status, 200);
    const meData = (await meRes.json()) as { profile: { role: string }; effectiveRole: string };
    assert.equal(meData.profile.role, 'normal_user');
    assert.equal(meData.effectiveRole, 'normal_user');

    // Register first vehicle -> auto-becomes default
    const v1Res = await fetch(`${baseUrl}/api/vehicles`, {
      method: 'POST',
      headers: { Authorization: 'Bearer qa-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plateNumber: '7qa2026',
        vehicleType: 'car',
        make: 'Tesla',
        model: 'Model 3',
        color: 'Gray',
      }),
    });
    assert.equal(v1Res.status, 201);
    const v1 = (await v1Res.json()) as { vehicle: StoredVehicle };
    assert.equal(v1.vehicle.plateNumber, '7QA2026');
    assert.equal(v1.vehicle.isDefault, true);

    // Register second vehicle as new default
    const v2Res = await fetch(`${baseUrl}/api/vehicles`, {
      method: 'POST',
      headers: { Authorization: 'Bearer qa-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plateNumber: '8qa9999',
        vehicleType: 'suv',
        make: 'Rivian',
        model: 'R1S',
        color: 'Black',
        isDefault: true,
      }),
    });
    assert.equal(v2Res.status, 201);
    assert.equal(vehicleRows[0].isDefault, false);
    assert.equal(vehicleRows[1].isDefault, true);

    // Active booking prevents deleting vehicle 1
    activeCtx.vehicleId = 1;
    activeBookingVehicleIds.add(1);
    const blockedDel = await fetch(`${baseUrl}/api/vehicles/1`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer qa-token' },
    });
    assert.equal(blockedDel.status, 409);

    // Once unlinked from active bookings, deletion succeeds
    activeBookingVehicleIds.delete(1);
    const okDel = await fetch(`${baseUrl}/api/vehicles/1`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer qa-token' },
    });
    assert.equal(okDel.status, 200);
    assert.equal(vehicleRows.length, 1);
  });

  it('handles malformed JSON, unknown API routes, and unconfigured DB health cleanly without leaking stacks', async () => {
    const badJson = await fetch(`${baseUrl}/api/vehicles`, {
      method: 'POST',
      headers: { Authorization: 'Bearer qa-token', 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = (await badJson.json()) as { error: string };
    assert.equal(badJsonBody.error, 'Invalid JSON request body.');

    const unauthUnknown = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(unauthUnknown.status, 401);

    const notFound = await fetch(`${baseUrl}/api/does-not-exist`, {
      headers: { Authorization: 'Bearer qa-token' },
    });
    assert.equal(notFound.status, 404);

    // This case asserts the unconfigured-DB contract, so it must not inherit a
    // DATABASE_URL/SQL_* value from an ambient .env; restore them afterwards.
    const dbEnvKeys = ['DATABASE_URL', 'SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD'];
    const savedDbEnv = new Map(dbEnvKeys.map((key) => [key, process.env[key]]));
    for (const key of dbEnvKeys) delete process.env[key];
    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 503);
      const healthData = (await healthRes.json()) as { status: string; database: string };
      assert.equal(healthData.status, 'degraded');
      assert.equal(healthData.database, 'unconfigured');
    } finally {
      for (const [key, value] of savedDbEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
