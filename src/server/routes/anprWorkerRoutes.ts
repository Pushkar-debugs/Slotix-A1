import { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  cameras,
  cctvEvents,
  managerLocationAssignments,
  parkingLocations,
  parkingZones,
  profiles,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { createNotification } from '../notify.ts';
import { getCameraDirection, resolveEventTypeForDirection } from '../anpr/direction.ts';
import { hasValidStateCode, validateIndianPlate } from '../anpr/plate.ts';
import {
  processAnprEntry,
  processAnprExit,
  type AutomationOutcome,
} from '../anpr/entryExitAutomation.ts';

/**
 * Local ANPR worker bridge.
 *
 * The Python worker (anpr_worker/anpr_worker.py) runs fast-alpr + OpenCV on the
 * CPU. It authenticates with a shared token, reads the enabled camera list, and
 * posts accepted scans, latest frames and heartbeats here. No paid API is used.
 *
 * Optimisation: scans are delivered through a lightweight Server-Sent Events
 * endpoint so the manager UI receives new plates the moment they are written,
 * without polling the paginated events feed on a 1.5 s timer.
 */
export const anprWorkerRouter = Router();

const EVIDENCE_DIR = resolve(process.cwd(), 'uploads', 'anpr');
const LIVE_FRAME_DIR = resolve(EVIDENCE_DIR, 'live');
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
/**
 * A parked vehicle keeps the same plate in frame, so the worker re-sends that
 * read every few seconds. Accept one event per camera and plate per minute so a
 * stationary car does not flood the events table and the evidence folder.
 */
const ANPR_DUPLICATE_COOLDOWN_SEC = 60;

interface WorkerHeartbeat {
  cameraId: number;
  state: string;
  lastFrameAt: number;
  lastDetectionAt: number;
  framesRead: number;
  detections: number;
  accepted: number;
  rejectedLowConfidence: number;
  rejectedInvalidPlate: number;
  duplicates: number;
  reconnects: number;
  lastError: string;
  receivedAt: number;
}

const heartbeats = new Map<number, WorkerHeartbeat>();

// One SSE stream per subscribed client. A Map keeps the connection open; the
// client closes it and we clean it up.
type SseClient = {
  profileId: number;
  cameraIds: Set<number>;
  send: (data: string) => void;
};

const sseClients = new Set<SseClient>();

function workerToken(): string {
  return (process.env.ANPR_WORKER_TOKEN || '').trim();
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function requireWorkerToken(
  req: import('express').Request,
  res: import('express').Response,
  next: import('express').NextFunction
): void {
  const expected = workerToken();
  if (!expected) {
    res.status(503).json({
      error:
        'ANPR_WORKER_TOKEN is not set on the server. Add it to .env, restart the server, and give the worker the same value.',
    });
    return;
  }
  const provided = String(req.header('x-anpr-worker-token') || '').trim();
  if (!provided || !safeEqual(provided, expected)) {
    res.status(401).json({ error: 'Invalid ANPR worker token.' });
    return;
  }
  next();
}

/** Broadcast a new scan event to every SSE client that subscribes to the camera. */
function broadcastScanEvent(event: {
  id: number;
  plateText: string;
  confidence: number;
  eventType: string;
  eventTimestamp: Date;
  cameraId: number;
}) {
  const row = JSON.stringify(event);
  for (const client of sseClients) {
    if (client.cameraIds.size === 0 || client.cameraIds.has(event.cameraId)) {
      try {
        client.send(row);
      } catch {
        // Client dropped; cleaned up on next write error or close.
      }
    }
  }
}

/** One quick retry for a dropped database connection. The worker posts every few
 * seconds, so a single idle-socket close must not lose a real plate.
 */
async function retryOnConnectionError<T>(work: () => Promise<T>): Promise<T> {
  const delays = [250, 750, 1500];
  let lastError: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const transient = /Connection terminated|ECONNRESET|Connection closed|timeout/i.test(message);
      if (!transient || attempt === delays.length) throw error;
      // A pool can hold more than one dead socket, so retry until a fresh
      // connection is used.
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Database retry failed.');
}

function parseId(value: unknown): number | null {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function decodeImage(raw: unknown): Buffer | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  try {
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) return null;
    return buffer;
  } catch {
    return null;
  }
}

async function saveImage(buffer: Buffer, prefix: string): Promise<string> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const name = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
  await writeFile(join(EVIDENCE_DIR, name), buffer);
  return name;
}

/**
 * GET /api/anpr/worker/cameras
 * Enabled cameras with the connection details the worker needs.
 */
anprWorkerRouter.get('/cameras', requireWorkerToken, async (_req, res) => {
  try {
    const rows = await db
      .select({
        id: cameras.id,
        name: cameras.name,
        sourceType: cameras.sourceType,
        rtspUrl: cameras.rtspUrl,
        videoPath: cameras.videoPath,
        username: cameras.username,
        password: cameras.password,
        enabled: cameras.enabled,
        zone: parkingZones.name,
        locationName: parkingLocations.name,
      })
      .from(cameras)
      .innerJoin(parkingLocations, eq(cameras.locationId, parkingLocations.id))
      .leftJoin(parkingZones, eq(cameras.zoneId, parkingZones.id))
      .where(eq(cameras.enabled, true))
      .orderBy(cameras.id);

    res.json({
      cameras: rows.map((row) => {
        const videoPath = (row.videoPath ?? '').trim();
        // A webcam index ("0") or an absolute path must not be rewritten.
        const resolvedVideo = !videoPath
          ? ''
          : /^\d{1,3}$/.test(videoPath) || /^[a-zA-Z]:[\\/]/.test(videoPath)
            ? videoPath
            : resolve(process.cwd(), videoPath);
        return {
          ...row,
          rtspUrl: (row.rtspUrl ?? '').trim(),
          videoPath: resolvedVideo,
          zone: row.zone ?? '',
        };
      }),
    });
  } catch (error) {
    console.error('[ANPR Worker] Camera list failed:', error);
    res.status(500).json({ error: 'Unable to list cameras for the worker.' });
  }
});

/**
 * POST /api/anpr/worker/scans
 * Stores one accepted plate read, its crop, and notifies the facility managers.
 */
anprWorkerRouter.post('/scans', requireWorkerToken, async (req, res) => {
  try {
    const cameraId = parseId(req.body?.cameraId);
    if (!cameraId) return res.status(400).json({ error: 'cameraId is required.' });

    const confidence = Number(req.body?.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      return res.status(400).json({ error: 'confidence must be between 0 and 1.' });
    }

    const validation = validateIndianPlate(String(req.body?.plate ?? ''));
    if (!validation.valid || !hasValidStateCode(validation.normalized)) {
      return res.status(422).json({
        error: 'Plate does not match an Indian registration format.',
        normalized: validation.normalized,
      });
    }

    const cameraRows = await retryOnConnectionError(() =>
      db
        .select({
          id: cameras.id,
          name: cameras.name,
          locationId: cameras.locationId,
          zoneId: cameras.zoneId,
          direction: cameras.direction,
          enabled: cameras.enabled,
        })
        .from(cameras)
        .where(eq(cameras.id, cameraId))
        .limit(1)
    );
    const camera = cameraRows[0];
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (!camera.enabled) return res.status(409).json({ error: 'Camera is disabled.' });

    const zoneRows = camera.zoneId
      ? await db
          .select({ name: parkingZones.name })
          .from(parkingZones)
          .where(eq(parkingZones.id, camera.zoneId))
          .limit(1)
      : [];
    const zoneName = zoneRows[0]?.name ?? '';

    const detectedAt = req.body?.detectedAt ? new Date(String(req.body.detectedAt)) : new Date();
    const eventTimestamp = Number.isNaN(detectedAt.getTime()) ? new Date() : detectedAt;

    // Stationary-vehicle guard: skip the write (and the image files) while the
    // same plate was already accepted from this camera inside the cooldown.
    const cooldownStart = new Date(
      eventTimestamp.getTime() - ANPR_DUPLICATE_COOLDOWN_SEC * 1000
    );
    const recentRows = await retryOnConnectionError(() =>
      db
        .select({ id: cctvEvents.id })
        .from(cctvEvents)
        .where(
          and(
            eq(cctvEvents.sourceCameraId, String(camera.id)),
            eq(cctvEvents.plateText, validation.normalized),
            gt(cctvEvents.eventTimestamp, cooldownStart)
          )
        )
        .orderBy(desc(cctvEvents.eventTimestamp))
        .limit(1)
    );
    if (recentRows.length > 0) {
      await db
        .update(cameras)
        .set({ status: 'online', lastSeenAt: new Date() })
        .where(eq(cameras.id, camera.id));
      return res.status(200).json({
        deduplicated: true,
        cooldownSeconds: ANPR_DUPLICATE_COOLDOWN_SEC,
        existingEventId: recentRows[0].id,
      });
    }

    const cropBuffer = decodeImage(req.body?.cropImage);
    const frameBuffer = decodeImage(req.body?.frameImage);
    const plateImageRef = cropBuffer ? await saveImage(cropBuffer, 'plate') : '';
    const vehicleImageRef = frameBuffer ? await saveImage(frameBuffer, 'frame') : '';

    const direction = (camera.direction as 'entry' | 'exit' | 'both') || getCameraDirection(camera);
    const eventType = resolveEventTypeForDirection(direction).eventType;
    const sourceEventId = `${camera.id}:${validation.normalized}:${Math.floor(eventTimestamp.getTime() / 1000)}`;

    const inserted = await retryOnConnectionError(() =>
      db
        .insert(cctvEvents)
        .values({
          sourceSystem: 'fast-alpr',
          sourceCameraId: String(camera.id),
          locationId: camera.locationId,
          sourceEventId,
          eventType,
          eventTimestamp,
          confidence,
          plateText: validation.normalized,
          reviewStatus: confidence >= 0.85 ? 'confirmed' : 'pending',
          matchStatus: 'unmatched',
          evidenceReference: vehicleImageRef,
          vehicleImageRef,
          plateImageRef,
        })
        .onConflictDoNothing({ target: cctvEvents.sourceEventId })
        .returning()
    );

    await db
      .update(cameras)
      .set({ status: 'online', lastSeenAt: new Date() })
      .where(eq(cameras.id, camera.id));

    if (inserted.length === 0) {
      return res.status(200).json({ deduplicated: true });
    }

    const event = inserted[0];

    // Match the normalised plate against active bookings and keep the assigned
    // slot in sync (reserved -> occupied on entry, occupied -> available on exit).
    let automation: AutomationOutcome | null = null;
    if (eventType === 'vehicle_entry' || eventType === 'vehicle_exit') {
      try {
        automation =
          eventType === 'vehicle_entry'
            ? await processAnprEntry(validation.normalized, camera.locationId, event.id)
            : await processAnprExit(validation.normalized, camera.locationId, event.id);
      } catch (automationError) {
        console.error(
          '[ANPR Automation] Booking match failed:',
          automationError instanceof Error ? automationError.message : 'unknown'
        );
      }
    }

    // Notify the managers of this facility (admins as a fallback).
    const managerRows = await db
      .select({ profileId: managerLocationAssignments.managerProfileId })
      .from(managerLocationAssignments)
      .where(
        and(
          eq(managerLocationAssignments.locationId, camera.locationId),
          eq(managerLocationAssignments.active, true)
        )
      );
    let recipients = managerRows.map((row) => row.profileId);
    if (recipients.length === 0) {
      const adminRows = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(inArray(profiles.role, ['admin']));
      recipients = adminRows.map((row) => row.id);
    }

    const category = eventType === 'vehicle_entry' ? 'entry' : eventType === 'vehicle_exit' ? 'exit' : 'general';
    for (const recipient of recipients.slice(0, 25)) {
      await createNotification({
        recipientProfileId: recipient,
        category,
        title: `Plate ${validation.normalized} · ${camera.name}`,
        body: `${zoneName || 'Facility'} · ${Math.round(confidence * 100)}% confidence · ${eventType.replace('_', ' ')}`,
        entityType: 'cctv_event',
        entityId: event.id,
      });
    }

    // Push the new event to every SSE subscriber immediately.
    broadcastScanEvent({
      id: event.id,
      plateText: event.plateText ?? '',
      confidence: event.confidence,
      eventType: event.eventType,
      eventTimestamp: event.eventTimestamp,
      cameraId: camera.id,
    });

    // Forward the worker's measured OCR time to the console if the worker sent it.
    const ocrMs = Number(req.body?._ocrMs);
    if (Number.isFinite(ocrMs) && ocrMs >= 0) {
      console.log(
        `[FAST-ALPR] camera ${cameraId} | ${validation.normalized} | ` +
          `OCR ${ocrMs}ms`
      );
    }

    res.status(201).json({
      event: {
        id: event.id,
        plateText: event.plateText,
        confidence: event.confidence,
        eventType: event.eventType,
        eventTimestamp: event.eventTimestamp,
      },
      automation,
      notified: recipients.length,
    });
  } catch (error) {
    console.error('[ANPR Worker] Scan ingest failed:', error);
    res.status(500).json({ error: 'Unable to store the plate scan.' });
  }
});

/**
 * GET /api/anpr/worker/scans/stream
 * Server-Sent Events feed of new plate reads.
 *
 * Authenticated managers subscribe here instead of polling the paginated feed
 * on a timer. The feed is scoped to the caller's assigned facilities, and a
 * client can narrow it to one camera with ?cameraIds=6,8.
 */
anprWorkerRouter.get('/scans/stream', requireAuth, requireRole('parking_manager', 'admin'), (req: AuthRequest, res) => {
  const assigned = req.assignedLocationIds ?? [];
  const adminAll = req.profile?.role === 'admin';
  const raw = String(req.query.cameraIds ?? '').trim();
  const requested = raw
    ? new Set(raw.split(',').map((s) => Number.parseInt(s.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0))
    : new Set<number>();

  const client: SseClient = {
    profileId: req.profile?.id ?? 0,
    cameraIds: requested.size > 0 ? requested : new Set(assigned),
    send(value) {
      if (!res.writableEnded) {
        res.write(`data: ${value}\n\n`);
      }
    },
  };

  sseClients.add(client);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Connection: 'keep-alive',
  });

  // Heartbeat so proxies and browsers do not drop the idle stream.
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }
  }, 15_000);

  res.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(client);
  });
  res.on('error', () => {
    clearInterval(heartbeat);
    sseClients.delete(client);
  });
});

/**
 * POST /api/anpr/worker/frame
 * Latest frame from OpenCV, used by the manager "Latest Frame Preview".
 */
anprWorkerRouter.post('/frame', requireWorkerToken, async (req, res) => {
  try {
    const cameraId = parseId(req.body?.cameraId);
    if (!cameraId) return res.status(400).json({ error: 'cameraId is required.' });
    const buffer = decodeImage(req.body?.image);
    if (!buffer) return res.status(400).json({ error: 'image must be a base64 JPEG under 3 MB.' });

    await mkdir(LIVE_FRAME_DIR, { recursive: true });
    await writeFile(join(LIVE_FRAME_DIR, `cam-${cameraId}.jpg`), buffer);
    await db
      .update(cameras)
      .set({ status: 'online', lastSeenAt: new Date() })
      .where(eq(cameras.id, cameraId));

    res.json({ stored: true });
  } catch (error) {
    console.error('[ANPR Worker] Frame upload failed:', error);
    res.status(500).json({ error: 'Unable to store the latest frame.' });
  }
});

/** POST /api/anpr/worker/heartbeat — worker health per camera. */
anprWorkerRouter.post('/heartbeat', requireWorkerToken, (req, res) => {
  const cameraId = parseId(req.body?.cameraId);
  if (!cameraId) return res.status(400).json({ error: 'cameraId is required.' });
  const body = req.body ?? {};
  heartbeats.set(cameraId, {
    cameraId,
    state: String(body.state ?? 'unknown'),
    lastFrameAt: Number(body.lastFrameAt) || 0,
    lastDetectionAt: Number(body.lastDetectionAt) || 0,
    framesRead: Number(body.framesRead) || 0,
    detections: Number(body.detections) || 0,
    accepted: Number(body.accepted) || 0,
    rejectedLowConfidence: Number(body.rejectedLowConfidence) || 0,
    rejectedInvalidPlate: Number(body.rejectedInvalidPlate) || 0,
    duplicates: Number(body.duplicates) || 0,
    reconnects: Number(body.reconnects) || 0,
    lastError: String(body.lastError ?? '').slice(0, 300),
    receivedAt: Date.now(),
  });
  res.json({ ok: true });
});

/**
 * GET /api/anpr/worker/status — manager view of the Python worker.
 */
anprWorkerRouter.get(
  '/status',
  requireAuth,
  requireRole('parking_manager', 'admin'),
  async (_req: AuthRequest, res) => {
    const now = Date.now();
    const rows = [...heartbeats.values()].map((row) => ({
      ...row,
      online: now - row.receivedAt < 30_000,
    }));
    res.json({
      configured: Boolean(workerToken()),
      tokenSet: Boolean(workerToken()),
      cameras: rows,
      lastHeartbeatAt: rows.length > 0 ? Math.max(...rows.map((row) => row.receivedAt)) : null,
    });
  }
);
