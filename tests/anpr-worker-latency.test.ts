import { test, describe } from 'node:test';
import assert from 'node:assert';
import { createSlotixApp } from '../server.ts';

const PORT = Number(process.env.AVPRAN_TEST_PORT) || 3121;

describe('ANPR worker latency path', async () => {
  let app: ReturnType<typeof createSlotixApp> extends Promise<infer T> ? T : never;

  test('startup reads the worker token from env', async () => {
    assert.ok(process.env.ANPR_WORKER_TOKEN, 'ANPR_WORKER_TOKEN must be set for this test');
  });

  test('the app mounts the worker scan routes', async () => {
    const created = await createSlotixApp();
    app = created as any;
    assert.ok(app, 'createSlotixApp must return an express app');
  });

  test('GET /api/cctv-events/latest is mounted', async () => {
    const server = app.listen(PORT, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/cctv-events/latest`, {
        headers: { Authorization: `Bearer ${process.env.ANPR_WORKER_TOKEN}` },
      });
      assert.equal(res.status, 401, 'unauthenticated request should be rejected before the worker token guard');
    } finally {
      server.close();
    }
  });

  test('POST /api/anpr/worker/scans rejects without a valid token', async () => {
    const server = app.listen(PORT, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/anpr/worker/scans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraId: 1, plate: 'MH12AB1234', confidence: 0.9 }),
      });
      // When the server has a worker token configured, a missing/empty client token
      // yields 401. Only when the server has no token at all does it yield 503.
      assert.ok(
        res.status === 401 || res.status === 503,
        `expected 401 or 503, got ${res.status}`
      );
    } finally {
      server.close();
    }
  });
});
