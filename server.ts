import 'dotenv/config';
import path from 'path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { verifyAndSyncDatabaseSchema } from './src/db/schemaVerify.ts';
import { publicRouter } from './src/server/routes/publicRoutes.ts';
import { localAuthRouter } from './src/server/routes/localAuthRoutes.ts';
import { userRouter } from './src/server/routes/userRoutes.ts';
import { managerRouter } from './src/server/routes/managerRoutes.ts';
import { adminRouter } from './src/server/routes/adminRoutes.ts';
import { integrationRouter } from './src/server/routes/integrationRoutes.ts';

import { qrRouter } from './src/server/routes/qrRoutes.ts';
import { paymentUserRouter, paymentWebhookRouter } from './src/server/routes/paymentRoutes.ts';
import { userExtrasRouter } from './src/server/routes/userExtrasRoutes.ts';
import { managerOpsRouter } from './src/server/routes/managerOpsRoutes.ts';
import { adminConfigRouter } from './src/server/routes/adminConfigRoutes.ts';
import { cameraRouter } from './src/server/routes/cameraRoutes.ts';
import { startAllEnabledCameras } from './src/server/anpr/rtspScanner.ts';
import { cctvEventsRouter } from './src/server/routes/cctvEventsRoutes.ts';
import { anprRouter } from './src/server/routes/anprRoutes.ts';
import { anprWorkerRouter } from './src/server/routes/anprWorkerRoutes.ts';
import { ensureFeatureSchema } from './src/server/featureSchema.ts';
import { validateStartupSecrets } from './src/server/secrets.ts';
import {
  isAnprWorkerAutostartEnabled,
  startAnprWorkerSupervisor,
  stopAnprWorkerSupervisor,
} from './src/server/anpr/workerSupervisor.ts';

/** True when the app runs as a Vercel serverless function. */
function isServerlessRuntime() {
  return process.env.VERCEL === '1';
}

export async function createSlotixApp() {
  // 1. Validate persistent server secrets at startup (redacted log output only)
  validateStartupSecrets();

  // 2. Verify PostgreSQL connectivity and Phase 7 additive schema alignment (non-destructive)
  const schemaReport = await verifyAndSyncDatabaseSchema();
  if (!schemaReport.databaseConfigured) {
    console.warn(`[Slotix DB] ${schemaReport.error}`);
  } else if (!schemaReport.databaseConnected) {
    console.error(`[Slotix DB] PostgreSQL connection check failed: ${schemaReport.error}`);
    if (process.env.REQUIRE_DB_ON_STARTUP === 'true') {
      throw new Error(`Strict startup blocked: database unreachable (${schemaReport.error}).`);
    }
  } else {
    console.log('[Slotix DB] PostgreSQL connection verified via Drizzle ORM:', {
      configSource: schemaReport.databaseConfigSource,
      schemaReady: schemaReport.schemaReady,
      appliedAdditiveUpgrade: schemaReport.appliedAdditiveUpgrade,
      appliedCameraMappingUpgrade: schemaReport.appliedCameraMappingUpgrade,
      missingCoreTables: schemaReport.missingCoreTables,
      missingPhase7Tables: schemaReport.missingPhase7Tables,
      missingPaymentColumns: schemaReport.missingPaymentColumns,
      missingCameraMappingColumns: schemaReport.missingCameraMappingColumns,
      uuidPrimaryKeys: schemaReport.uuidPrimaryKeys,
    });
    if (schemaReport.uuidPrimaryKeys.length > 0) {
      console.warn(
        `[Slotix DB] UUID primary keys detected on: ${schemaReport.uuidPrimaryKeys.join(', ')}. ` +
          'The Drizzle schema expects integer SERIAL ids, so these tables are incompatible until aligned. No schema was changed automatically.'
      );
    }
    if (!schemaReport.schemaReady && schemaReport.missingCoreTables.length > 0) {
      console.warn(
        `[Slotix DB] Missing core tables: ${schemaReport.missingCoreTables.join(', ')}. ` +
          'Run database/migrations/001_cloud_sql_core_schema.sql and 002_phase7_security_and_payments.sql (or drizzle-kit push).'
      );
    }
  }

  // 3. Apply the additive Phase 12 operational schema (idempotent, never destructive)
  const featureSchema = await ensureFeatureSchema();
  if (featureSchema.configured && !featureSchema.applied) {
    console.warn('[Slotix DB] Phase 12 operational schema is incomplete:', featureSchema.error);
  } else if (featureSchema.applied) {
    console.log('[Slotix DB] Phase 12 operational schema verified (categories, hours, extensions, feedback, disputes, notifications, backups).');
  }

  const app = express();
  app.set('trust proxy', 1);

  // Preserve exact raw body buffer for webhook signature verification (Razorpay)
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  // Basic security response headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  // Mount API route modules (order matters: specific prefixes before catch-all '/api' routers)
  app.use('/api/auth/local', localAuthRouter);
  app.use('/api', publicRouter);
  app.use('/api/webhooks', paymentWebhookRouter);
  // Inbound webhook receiver for external integrations.
  app.use('/api/integrations', integrationRouter);
  app.use('/api/payments', paymentUserRouter);
  app.use('/api/manager/ops', managerOpsRouter);
  app.use('/api/manager', managerRouter);
  app.use('/api/cameras', cameraRouter);
  app.use('/api/cctv-events', cctvEventsRouter);
  app.use('/api/anpr/worker', anprWorkerRouter);
  app.use('/api/anpr', anprRouter);
  app.use('/api/admin/config', adminConfigRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api', qrRouter);
  app.use('/api', userExtrasRouter);
  app.use('/api', userRouter);

  // Unknown API route handler
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global Express error handler (handles malformed JSON payloads cleanly without leaking stack traces)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    const syntaxErr = err as { type?: string; status?: number; message?: string };
    if (syntaxErr?.type === 'entity.parse.failed' || syntaxErr?.status === 400) {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
    console.error(`[Slotix API] Unhandled error on ${req.method} ${req.originalUrl}:`, err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  // Vite middleware in development, static dist build in production.
  // On Vercel, the static site is served by the platform, so the function
  // must not mount Vite or read dist/ from the filesystem.
  if (isServerlessRuntime()) {
    // Serve only the API from this handler.
  } else if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

let slotixAppPromise: Promise<Express> | null = null;

/**
 * Returns the configured Express app, built once and reused.
 * Use this from a serverless handler; it never binds a port.
 */
export function getSlotixApp(): Promise<Express> {
  if (!slotixAppPromise) {
    slotixAppPromise = createSlotixApp();
  }
  return slotixAppPromise;
}

async function startServer() {
  const app = await createSlotixApp();
  // Treat a missing or non-positive PORT (e.g. the literal "0" some runners inject)
  // as "use 3000" instead of silently binding an ephemeral port.
  const configuredPort = Number(process.env.PORT);
  const PORT = Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : 3000;
  // Bind loopback for local preview/dev (HOST=127.0.0.1); containers still get 0.0.0.0.
  const HOST = process.env.HOST?.trim() || '0.0.0.0';

  console.log('[Slotix Server] Mounted API route groups:', [
    'GET  /api/health, /api/locations*, /api/geocode',
    'ALL  /api/auth/local/status|register|login (local password sign-in)',
    'POST /api/webhooks/razorpay',
    'ALL  /api/payments/*',
    'ALL  /api/manager/ops/* (overstay, occupancy, conflicts, review queues, analytics)',
    'ALL  /api/manager/*',
    'ALL  /api/admin/config/* (categories, hours, zones, users, notifications, backups)',
    'ALL  /api/admin/*',
    'ALL  /api/notifications*, /api/feedback*, /api/sessions/:id/extensions',
    'ALL  /api/qr/verify, /api/bookings/:id/qr-pass, /api/bookings/:id/gate-history',
    'ALL  /api/me, /api/vehicles*, /api/bookings*, /api/sessions*, /api/support-reports*',
    'ALL  /api/cameras/* (RTSP camera CRUD + ANPR plate scanning)',
  ]);

  app.listen(PORT, HOST, () => {
    console.log(`Slotix AI server listening on http://${HOST}:${PORT}`);
    void startAllEnabledCameras();

    // Keep the local Python fast-alpr worker running, and restart it if it
    // exits. Set ANPR_WORKER_AUTOSTART=false to manage it by hand.
    // Serverless hosts cannot spawn local executables, so skip it there.
    if (isServerlessRuntime()) {
      console.log('[ANPR Worker] Skipped on Vercel: the local Python worker cannot run serverless.');
    } else if (isAnprWorkerAutostartEnabled()) {
      startAnprWorkerSupervisor();
    } else if ((process.env.ANPR_WORKER_ENABLED || '').trim().toLowerCase() === 'true') {
      console.log(
        '[ANPR Worker] Autostart is off (ANPR_WORKER_AUTOSTART=false). Start the worker yourself.'
      );
    }
  });

  const shutdown = () => {
    stopAnprWorkerSupervisor();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.once('exit', shutdown);
}

// Allow importing createSlotixApp() in verification scripts without binding a port automatically
const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start Slotix AI server:', err);
    process.exit(1);
  });
}
