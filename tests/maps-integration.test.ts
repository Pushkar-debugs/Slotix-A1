import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import type { Server } from 'node:http';
import { createSlotixApp } from '../server.ts';
import { db, pool } from '../src/db/index.ts';
import { bookings, parkingLocations, parkingSlots } from '../src/db/schema.ts';

const TEST_LOCATIONS = [
  {
    id: 1,
    code: 'SF-FIN',
    name: 'Financial District Garage',
    address: '300 Montgomery St',
    city: 'San Francisco',
    latitude: 37.792,
    longitude: -122.403,
    hourlyRateCents: 700,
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
    code: 'SF-SOMA',
    name: 'SoMa Transit Lot',
    address: '800 Howard St',
    city: 'San Francisco',
    latitude: 37.783,
    longitude: -122.402,
    hourlyRateCents: 500,
    currency: 'USD',
    openingHours: '06:00-23:00',
    isOpen247: false,
    status: 'active',
    supportedVehicleTypes: '["car","motorcycle"]',
    description: '',
    isDemoData: false,
  },
];

const TEST_SLOTS = [
  { id: 1, locationId: 1, zoneId: 1, slotCode: 'A-01', vehicleType: 'car', operationalStatus: 'available' },
  { id: 2, locationId: 1, zoneId: 1, slotCode: 'A-02', vehicleType: 'car', operationalStatus: 'occupied' },
  { id: 3, locationId: 2, zoneId: 2, slotCode: 'B-01', vehicleType: 'car', operationalStatus: 'available' },
];

describe('Phase 6: Google Maps Geocoding Security & Real Discovery Backend', () => {
  let server: Server | undefined;
  let baseUrl = '';
  const originalFetch = globalThis.fetch;
  let mockGeocodePayload: Record<string, unknown> = {};
  let mockGeocodeStatus = 200;

  const savedEnv: Record<string, string | undefined> = {};
  const KEYS = [
    'NODE_ENV',
    'GOOGLE_MAPS_SERVER_API_KEY',
    'VITE_GOOGLE_MAPS_API_KEY',
  ];

  before(async () => {
    for (const k of KEYS) savedEnv[k] = process.env[k];
    process.env.NODE_ENV = 'production';
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    delete process.env.VITE_GOOGLE_MAPS_API_KEY;

    mock.method(pool, 'query', async () => ({ rows: [{ ok: 1 }] }));
    mock.method(db, 'select', () => {
      let targetTable: unknown = null;
      const chain: Record<string, unknown> = {
        from: (t: unknown) => {
          targetTable = t;
          return chain;
        },
        where: () => chain,
        limit: () => Promise.resolve(resolve()),
        then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
          Promise.resolve(resolve()).then(res, rej),
      };
      function resolve(): unknown[] {
        if (targetTable === parkingLocations) return TEST_LOCATIONS;
        if (targetTable === parkingSlots) return TEST_SLOTS;
        if (targetTable === bookings) return [];
        return [];
      }
      return chain;
    });
    mock.method(db, 'update', () => ({
      set: () => ({
        where: () => ({
          returning: async () => [],
          then: (res: (v: unknown[]) => void, rej?: (e: unknown) => void) =>
            Promise.resolve([]).then(res, rej),
        }),
      }),
    }));

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://maps.googleapis.com/maps/api/geocode/json')) {
        return new Response(JSON.stringify(mockGeocodePayload), {
          status: mockGeocodeStatus,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input);
    }) as typeof fetch;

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
    globalThis.fetch = originalFetch;
    mock.restoreAll();
    for (const k of KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  beforeEach(() => {
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    delete process.env.VITE_GOOGLE_MAPS_API_KEY;
    mockGeocodeStatus = 200;
    mockGeocodePayload = {};
  });

  it('requires GOOGLE_MAPS_SERVER_API_KEY and never misuses browser VITE_GOOGLE_MAPS_API_KEY on /api/geocode', async () => {
    process.env.VITE_GOOGLE_MAPS_API_KEY = 'AIzaSyBrowserReferrerOnlyKey123';

    const unconfigured = await originalFetch(
      `${baseUrl}/api/geocode?address=${encodeURIComponent('Moscone Center SF')}`
    );
    assert.equal(unconfigured.status, 503);

    const tooShort = await originalFetch(`${baseUrl}/api/geocode?address=a`);
    assert.equal(tooShort.status, 400);
  });

  it('handles Google Geocoding statuses (REQUEST_DENIED -> 502, OVER_QUERY_LIMIT -> 429, ZERO_RESULTS -> 404, OK -> 200)', async () => {
    process.env.GOOGLE_MAPS_SERVER_API_KEY = 'AIzaSyServerIpRestrictedKey456';

    mockGeocodePayload = {
      status: 'REQUEST_DENIED',
      error_message: 'API key restriction violation',
    };
    const denied = await originalFetch(
      `${baseUrl}/api/geocode?address=${encodeURIComponent('Union Square SF')}`
    );
    assert.equal(denied.status, 502);

    mockGeocodePayload = { status: 'OVER_QUERY_LIMIT' };
    const quota = await originalFetch(
      `${baseUrl}/api/geocode?address=${encodeURIComponent('Union Square SF')}`
    );
    assert.equal(quota.status, 429);

    mockGeocodePayload = { status: 'ZERO_RESULTS', results: [] };
    const missing = await originalFetch(
      `${baseUrl}/api/geocode?address=${encodeURIComponent('NoSuchPlace99999')}`
    );
    assert.equal(missing.status, 404);

    mockGeocodePayload = {
      status: 'OK',
      results: [
        {
          formatted_address: 'Union Square, San Francisco, CA 94108, USA',
          geometry: { location: { lat: 37.78799, lng: -122.40743 } },
        },
      ],
    };
    const ok = await originalFetch(
      `${baseUrl}/api/geocode?address=${encodeURIComponent('Union Square SF')}`
    );
    assert.equal(ok.status, 200);
    const data = (await ok.json()) as { formattedAddress: string; lat: number; lng: number };
    assert.equal(data.formattedAddress, 'Union Square, San Francisco, CA 94108, USA');
    assert.equal(data.lat, 37.78799);
    assert.equal(data.lng, -122.40743);
  });

  it('returns real backend parking locations sorted by distance with accurate availability counts', async () => {
    // Query near SF-SOMA (37.783, -122.402)
    const res = await originalFetch(
      `${baseUrl}/api/locations?lat=37.783&lng=-122.402`
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      locations: Array<{ code: string; availableSlots: number; totalSlots: number; distanceKm: number }>;
    };
    assert.equal(body.locations.length, 2);
    assert.equal(body.locations[0].code, 'SF-SOMA');
    assert.equal(body.locations[0].availableSlots, 1);
    assert.equal(body.locations[0].totalSlots, 1);
    assert.equal(body.locations[1].code, 'SF-FIN');
    assert.equal(body.locations[1].availableSlots, 1);
    assert.equal(body.locations[1].totalSlots, 2);
  });
});
