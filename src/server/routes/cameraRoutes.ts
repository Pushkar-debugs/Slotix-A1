import { Router } from 'express';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { stat, unlink } from 'node:fs/promises';
import { extname, isAbsolute, join } from 'node:path';
import multer from 'multer';
import { eq, inArray, and } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { cameras, parkingLocations, parkingZones } from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { updateCameraScanState, stopCameraScan } from '../anpr/rtspScanner.ts';
import {
  buildAuthenticatedStreamUrl,
  captureFrameBuffer,
  getFfmpegStatus,
  isLocalVideoPath,
  isWebcamIndex,
  normalizeStreamUrl,
  redactStreamUrl,
} from '../anpr/frameCapture.ts';
import { getCameraDirection } from '../anpr/direction.ts';
import { resolveFfmpegPath, resolveFfprobePath } from '../toolPaths.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const cameraRouter = Router();

/**
 * Short-lived, camera-bound tickets for the MJPEG stream.
 *
 * A browser <img> cannot send an Authorization header, so the authenticated
 * client first exchanges its session for a one-camera ticket. The ticket is not
 * a session token: it only unlocks this single camera's stream and expires.
 */
const STREAM_TICKET_TTL_MS = 120_000;
const streamTickets = new Map<string, { cameraId: number; profileId: number; expiresAt: number }>();
/** Live ffmpeg pipes per camera, capped so a camera is never overloaded. */
const activeStreams = new Map<number, number>();
const MAX_STREAMS_PER_CAMERA = 3;

function pruneStreamTickets(): void {
  const now = Date.now();
  for (const [ticket, entry] of streamTickets) {
    if (entry.expiresAt <= now) streamTickets.delete(ticket);
  }
}

function streamFrameRate(): number {
  const configured = Number(process.env.CAMERA_STREAM_FPS);
  const fps = Number.isFinite(configured) && configured > 0 ? configured : 25;
  return Math.min(30, Math.max(1, Math.round(fps)));
}

/**
 * GET /api/cameras/:id/stream?ticket=… — continuous MJPEG from ONE RTSP session.
 *
 * This replaces per-frame snapshot polling for live viewing: a single ffmpeg
 * process stays connected to the camera (so the camera shows one stable client)
 * and streams JPEG frames at CAMERA_STREAM_FPS. Registered before the session
 * guard because <img> cannot carry an Authorization header; the ticket is the
 * credential and is bound to this camera only.
 */
cameraRouter.get('/:id/stream', async (req, res) => {
  const ticket = String(req.query.ticket || '').trim();
  const cameraId = parseCameraId(req.params.id);
  pruneStreamTickets();
  const entry = ticket ? streamTickets.get(ticket) : undefined;

  if (!cameraId || !entry || entry.expiresAt <= Date.now() || entry.cameraId !== cameraId) {
    return res.status(401).json({ error: 'Stream ticket is invalid or expired. Reopen the camera preview.' });
  }
  if ((activeStreams.get(cameraId) ?? 0) >= MAX_STREAMS_PER_CAMERA) {
    return res.status(429).json({ error: 'Too many live viewers for this camera. Close another preview and retry.' });
  }

  const camera = await loadCamera(cameraId);
  if (!camera) {
    return res.status(404).json({ error: 'Camera not found.' });
  }

  const ffmpeg = await getFfmpegStatus();
  if (!ffmpeg.available) {
    return res.status(503).json({ error: 'FFmpeg is not available to the server, so live frames are unavailable.' });
  }

  const fps = streamFrameRate();

  if (hasUploadedVideo(camera)) {
    // Continuous MJPEG from a local video file — loops the file, reads at
    // CAMERA_STREAM_FPS without spawning a process per frame.
    const fc = await import('../anpr/frameCapture.ts');
    const videoFile = camera.videoPath as string;
    await fc.probeVideoDuration(resolveVideoFilePath(videoFile));

    const videoProc = spawn(
      resolveFfmpegPath(),
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-re',
        '-stream_loop',
        '-1',
        '-i',
        resolveVideoFilePath(videoFile),
        '-an',
        '-vf',
        `scale=w='min(1280,iw)':h=-2,fps=${fps}`,
        '-q:v',
        '6',
        '-f',
        'mpjpeg',
        '-',
      ],
      { windowsHide: true }
    );

    activeStreams.set(cameraId, (activeStreams.get(cameraId) ?? 0) + 1);
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=ffmpeg',
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      Pragma: 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Stream-Fps': String(fps),
      'X-Stream-Type': 'video',
    });

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const remaining = (activeStreams.get(cameraId) ?? 1) - 1;
      if (remaining <= 0) activeStreams.delete(cameraId);
      else activeStreams.set(cameraId, remaining);
    };

    let sawFrame = false;
    videoProc.stdout.on('data', (chunk: Buffer) => {
      if (sawFrame) return;
      sawFrame = true;
      db.update(cameras)
        .set({ status: 'online', lastSeenAt: new Date() })
        .where(eq(cameras.id, cameraId))
        .catch(() => undefined);
    });

    videoProc.stdout.pipe(res);
    videoProc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString().trim();
      if (text) console.error(`[Camera Stream ${cameraId}] ${text.slice(0, 300)}`);
    });
    videoProc.on('error', (error) => {
      console.error(`[Camera Stream ${cameraId}] ffmpeg failed to start: ${error.message}`);
      release();
      if (!res.writableEnded) res.end();
    });
    videoProc.on('close', () => {
      release();
      if (!res.writableEnded) res.end();
    });

    req.on('close', () => {
      release();
      if (!videoProc.killed) videoProc.kill('SIGTERM');
    });

    return;
  }

  const targetUrl = buildAuthenticatedStreamUrl(camera.rtspUrl!, {
    username: camera.username,
    password: camera.password,
  });
  activeStreams.set(cameraId, (activeStreams.get(cameraId) ?? 0) + 1);
  res.writeHead(200, {
    'Content-Type': 'multipart/x-mixed-replace; boundary=ffmpeg',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Stream-Fps': String(fps),
  });

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const remaining = (activeStreams.get(cameraId) ?? 1) - 1;
    if (remaining <= 0) activeStreams.delete(cameraId);
    else activeStreams.set(cameraId, remaining);
  };

  let proc: ReturnType<typeof spawn> | null = null;
  let transport: 'tcp' | 'udp' = 'tcp';
  let sawFrame = false;
  let closed = false;

  /** Starts ffmpeg. TCP first, then UDP if the camera refused TCP. */
  const launch = () => {
    const streamProc = spawn(
      resolveFfmpegPath(),
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        transport,
        '-timeout',
        '10000000',
        '-probesize',
        '1000000',
        '-analyzeduration',
        '1000000',
        '-i',
        targetUrl,
        '-an',
        '-vf',
        "scale='min(1280,iw)':-2",
        '-q:v',
        '6',
        '-r',
        String(fps),
        '-f',
        'mpjpeg',
        '-',
      ],
      { windowsHide: true }
    );
    proc = streamProc;

    streamProc.stdout.on('data', () => {
      if (sawFrame) return;
      sawFrame = true;
      db.update(cameras)
        .set({ status: 'online', lastSeenAt: new Date() })
        .where(eq(cameras.id, cameraId))
        .catch(() => undefined);
    });

    streamProc.stdout.pipe(res);
    streamProc.stderr.on('data', (chunk: Buffer) => {
      const text = redactStreamUrl(chunk.toString()).trim();
      if (text) console.error(`[Camera Stream ${cameraId}] ${text.slice(0, 300)}`);
    });
    streamProc.on('error', (error) => {
      console.error(`[Camera Stream ${cameraId}] ffmpeg failed to start: ${error.message}`);
      release();
      if (!res.writableEnded) res.end();
    });
    streamProc.on('close', () => {
      if (closed) return;
      if (!sawFrame && transport === 'tcp') {
        transport = 'udp';
        console.warn(
          `[Camera Stream ${cameraId}] TCP delivered no frames; retrying over UDP.`
        );
        launch();
        return;
      }
      release();
      if (!res.writableEnded) res.end();
    });
  };

  launch();

  req.on('close', () => {
    closed = true;
    release();
    try {
      proc?.kill('SIGKILL');
    } catch {
      // Already exited.
    }
  });
});

/** True when the camera has a local video file attached (upload or path). */
function hasUploadedVideo(camera: CameraRow): boolean {
  return camera.sourceType === 'video' && Boolean((camera.videoPath ?? '').trim());
}

/** Absolute path for a stored video path, relative paths resolve from the app folder. */
function resolveVideoFilePath(videoPath: string): string {
  const cleaned = videoPath.trim();
  return isAbsolute(cleaned) ? cleaned : join(process.cwd(), cleaned);
}

/**
 * GET /api/cameras/:id/video-file?ticket=… — the uploaded video file itself.
 *
 * A browser <video> element cannot send an Authorization header, so it uses the
 * same short-lived camera ticket as the MJPEG stream. Range requests are
 * honoured, so the browser can loop and seek the file smoothly.
 */
cameraRouter.get('/:id/video-file', async (req, res) => {
  const ticket = String(req.query.ticket || '').trim();
  const cameraId = parseCameraId(req.params.id);
  pruneStreamTickets();
  const entry = ticket ? streamTickets.get(ticket) : undefined;

  if (!cameraId || !entry || entry.expiresAt <= Date.now() || entry.cameraId !== cameraId) {
    return res.status(401).json({ error: 'Video ticket is invalid or expired. Reopen the camera preview.' });
  }

  try {
    const camera = await loadCamera(cameraId);
    if (!camera || !hasUploadedVideo(camera)) {
      return res.status(404).json({ error: 'This camera has no uploaded video.' });
    }

    const filePath = resolveVideoFilePath(camera.videoPath as string);
    let fileSize = 0;
    try {
      fileSize = (await stat(filePath)).size;
    } catch {
      return res.status(404).json({
        error: 'The uploaded video file is missing from the uploads folder. Upload it again.',
      });
    }
    if (fileSize === 0) {
      return res.status(404).json({ error: 'The uploaded video file is empty.' });
    }

    const ext = extname(filePath).toLowerCase();
    const contentType =
      ext === '.webm'
        ? 'video/webm'
        : ext === '.mov'
          ? 'video/quicktime'
          : ext === '.mkv'
            ? 'video/x-matroska'
            : ext === '.avi'
              ? 'video/x-msvideo'
              : 'video/mp4';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (match) {
        const start = match[1] ? Number.parseInt(match[1], 10) : 0;
        const end = match[2] ? Number.parseInt(match[2], 10) : fileSize - 1;
        if (Number.isFinite(start) && start <= end && start < fileSize) {
          const safeEnd = Math.min(end, fileSize - 1);
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${safeEnd}/${fileSize}`);
          res.setHeader('Content-Length', String(safeEnd - start + 1));
          const stream = createReadStream(filePath, { start, end: safeEnd });
          stream.on('error', () => {
            if (!res.writableEnded) res.end();
          });
          stream.pipe(res);
          req.on('close', () => stream.destroy());
          return;
        }
      }
      res.status(416);
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      return res.end();
    }

    res.setHeader('Content-Length', String(fileSize));
    const stream = createReadStream(filePath);
    stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    stream.pipe(res);
    req.on('close', () => stream.destroy());
    return;
  } catch (error) {
    console.error('[Camera API] Video file failed:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Unable to read the uploaded video.' });
    return;
  }
});

// All camera routes below require manager or admin auth.
cameraRouter.use(requireAuth, requireRole('parking_manager', 'admin'));

/**
 * The camera source may be a live stream URL, a local video file or a webcam
 * index. Whitespace is trimmed so a pasted URL with a trailing space or newline
 * still works.
 */
const rtspUrlSchema = z
  .string()
  .trim()
  .min(3, 'Stream source is too short.')
  .refine(
    (value) =>
      /^(rtsp|rtmp|http|https):\/\//i.test(value) ||
      isWebcamIndex(value) ||
      isLocalVideoPath(value),
    {
      message:
        'Enter an rtsp:// URL, a local video file path (for example C:\\videos\\gate.mp4) or a webcam index (0).',
    }
  );

/** True when the entered source is a file path or webcam index, not a stream. */
function isLocalSource(value: string | undefined | null): boolean {
  const cleaned = (value ?? '').trim();
  if (!cleaned) return false;
  return isWebcamIndex(cleaned) || isLocalVideoPath(cleaned);
}

const createCameraSchema = z.object({
  name: z.string().trim().min(2).max(100),
  sourceType: z.enum(['rtsp', 'video']).default('rtsp'),
  rtspUrl: rtspUrlSchema.optional(),
  username: z.string().trim().max(120).optional(),
  password: z.string().max(200).optional(),
  locationId: z.number().int().positive(),
  zoneId: z.number().int().positive().nullable().optional(),
  direction: z.enum(['entry', 'exit', 'both']).default('both'),
  enabled: z.boolean().default(true),
}).refine((v) => v.sourceType !== 'rtsp' || Boolean(v.rtspUrl), {
  message: 'rtspUrl is required for RTSP cameras',
  path: ['rtspUrl'],
});

const updateCameraSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  sourceType: z.enum(['rtsp', 'video']).optional(),
  rtspUrl: rtspUrlSchema.optional(),
  username: z.string().trim().max(120).optional(),
  password: z.string().max(200).optional(),
  clearCredentials: z.boolean().optional(),
  locationId: z.number().int().positive().optional(),
  zoneId: z.number().int().positive().nullable().optional(),
  direction: z.enum(['entry', 'exit', 'both']).optional(),
  enabled: z.boolean().optional(),
});

/** Facility ids a manager may touch; admins see everything. */
function assignedLocationIds(req: AuthRequest): number[] {
  if (req.effectiveRole === 'admin') return [];
  return req.assignedLocationIds ?? [];
}

function assertCameraAccess(req: AuthRequest, locationId: number): boolean {
  if (req.effectiveRole === 'admin') return true;
  return assignedLocationIds(req).includes(locationId);
}

interface CameraRow {
  id: number;
  sourceCameraId: string;
  locationId: number;
  zoneId: number | null;
  name: string;
  rtspUrl: string | null;
  sourceType?: string | null;
  videoPath?: string | null;
  videoOriginalName?: string | null;
  username?: string | null;
  password?: string | null;
  protocol: string;
  direction: string;
  enabled: boolean;
  status: string;
  lastSeenAt: Date | null;
  createdAt: Date;
}

async function loadCamera(cameraId: number): Promise<CameraRow | null> {
  const rows = await db.select().from(cameras).where(eq(cameras.id, cameraId)).limit(1);
  return (rows[0] as CameraRow | undefined) ?? null;
}

function parseCameraId(raw: string): number | null {
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * Splits `rtsp://user:pass@host/path` into a clean URL plus credentials, so the
 * password can live in its own column and never be echoed back to a client.
 * Returns null when the URL carries no inline credentials.
 */
function extractInlineCredentials(
  raw: string
): { url: string; username: string; password: string } | null {
  try {
    const parsed = new URL(raw);
    if (!parsed.username && !parsed.password) return null;
    const username = decodeURIComponent(parsed.username);
    const password = decodeURIComponent(parsed.password);
    parsed.username = '';
    parsed.password = '';
    let url = parsed.toString();
    if (url.endsWith('/') && !raw.endsWith('/')) url = url.slice(0, -1);
    return { url, username, password };
  } catch {
    return null;
  }
}

/** Strips the stored password and reports whether the camera has a sign-in. */
function toPublicCamera<
  T extends { password?: string | null; username?: string | null }
>(row: T): Omit<T, 'password'> & { username: string | null; hasCredentials: boolean } {
  const { password, ...rest } = row;
  const username = (row.username ?? '').trim();
  return { ...rest, username: username || null, hasCredentials: Boolean(username || password) };
}

/** GET /api/cameras — flattened camera registry scoped to the caller's facilities. */
cameraRouter.get('/', async (req: AuthRequest, res) => {
  try {
    const ids = assignedLocationIds(req);
    if (req.effectiveRole !== 'admin' && ids.length === 0) {
      return res.json({ cameras: [] });
    }

    const rows = await db
      .select({
        id: cameras.id,
        sourceCameraId: cameras.sourceCameraId,
        locationId: cameras.locationId,
        zoneId: cameras.zoneId,
        name: cameras.name,
        rtspUrl: cameras.rtspUrl,
        sourceType: cameras.sourceType,
        videoPath: cameras.videoPath,
        videoOriginalName: cameras.videoOriginalName,
        username: cameras.username,
        password: cameras.password,
        protocol: cameras.protocol,
        direction: cameras.direction,
        enabled: cameras.enabled,
        status: cameras.status,
        lastSeenAt: cameras.lastSeenAt,
        createdAt: cameras.createdAt,
        locationName: parkingLocations.name,
        locationCode: parkingLocations.code,
        zoneName: parkingZones.name,
        floor: parkingZones.floor,
      })
      .from(cameras)
      .innerJoin(parkingLocations, eq(cameras.locationId, parkingLocations.id))
      .leftJoin(parkingZones, eq(cameras.zoneId, parkingZones.id))
      .where(req.effectiveRole === 'admin' ? undefined : inArray(cameras.locationId, ids))
      .orderBy(cameras.id);

    res.json({
      cameras: rows.map((row) =>
        toPublicCamera({
          ...row,
          hasVideo: Boolean(row.videoPath),
          direction: row.direction || getCameraDirection(row),
        })
      ),
    });
  } catch (error) {
    console.error('[Camera API] List cameras failed:', error);
    res.status(500).json({ error: 'Unable to list cameras.' });
  }
});

/** POST /api/cameras — register a camera and start its ANPR scan loop. */
cameraRouter.post('/', async (req: AuthRequest, res) => {
  try {
    const validated = createCameraSchema.parse(req.body);

    if (!assertCameraAccess(req, validated.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const location = await db
      .select({ id: parkingLocations.id })
      .from(parkingLocations)
      .where(eq(parkingLocations.id, validated.locationId))
      .limit(1);

    if (location.length === 0) {
      return res.status(400).json({ error: 'Location not found.' });
    }

    if (validated.zoneId) {
      const zone = await db
        .select({ id: parkingZones.id })
        .from(parkingZones)
        .where(
          and(eq(parkingZones.id, validated.zoneId), eq(parkingZones.locationId, validated.locationId))
        )
        .limit(1);
      if (zone.length === 0) {
        return res.status(400).json({ error: 'Zone not found in this location.' });
      }
    }

    const rawSource = (validated.rtspUrl ?? '').trim();
    const localSource = isLocalSource(rawSource);
    // A file path or webcam index is a video source, whatever the form said.
    const sourceType = localSource ? 'video' : validated.sourceType;
    const inline = !localSource && rawSource ? extractInlineCredentials(rawSource) : null;

    const [camera] = await db
      .insert(cameras)
      .values({
        sourceCameraId: `rtsp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        locationId: validated.locationId,
        zoneId: validated.zoneId ?? null,
        name: validated.name,
        rtspUrl: localSource ? '' : inline?.url ?? normalizeStreamUrl(rawSource),
        sourceType,
        videoPath: localSource ? rawSource : '',
        videoOriginalName: localSource && !isWebcamIndex(rawSource) ? rawSource.split(/[\\/]/).pop() ?? '' : '',
        username: localSource ? '' : inline?.username ?? (validated.username?.trim() || ''),
        password: localSource ? '' : inline?.password ?? (validated.password ?? ''),
        protocol: sourceType === 'video' ? 'VIDEO' : 'RTSP',
        direction: validated.direction,
        status: validated.enabled ? 'enabled' : 'disabled',
        enabled: validated.enabled,
        lastSeenAt: null,
      })
      .returning();

    if (validated.enabled) {
      let zoneName: string | null = null;
      if (camera.zoneId) {
        const zoneRows = await db
          .select({ name: parkingZones.name })
          .from(parkingZones)
          .where(eq(parkingZones.id, camera.zoneId))
          .limit(1);
        zoneName = zoneRows[0]?.name ?? null;
      }
      await updateCameraScanState({
        id: camera.id,
        name: camera.name,
        rtspUrl: camera.rtspUrl,
        sourceType: camera.sourceType,
        videoPath: camera.videoPath,
        username: camera.username,
        password: camera.password,
        zone: zoneName,
        locationId: camera.locationId,
        enabled: true,
        direction: camera.direction,
      });
    }

    res.status(201).json({ camera: toPublicCamera(camera) });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input: ' + error.issues.map((e) => e.message).join(', ') });
    }
    const mapped = mapDatabaseError(error, 'Could not create camera.');
    console.error('[Camera API] Create camera failed:', mapped.pgCode || mapped.message);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

/** GET /api/cameras/:id — single camera with facility metadata. */
cameraRouter.get('/:id', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const camera = await loadCamera(cameraId);
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, camera.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    let zoneName: string | null = null;
    if (camera.zoneId) {
      const zone = await db
        .select({ name: parkingZones.name })
        .from(parkingZones)
        .where(eq(parkingZones.id, camera.zoneId))
        .limit(1);
      zoneName = zone[0]?.name ?? null;
    }

    res.json({
      camera: toPublicCamera({
        ...camera,
        zoneName,
        direction: camera.direction || getCameraDirection(camera),
      }),
    });
  } catch (error) {
    console.error('[Camera API] Get camera failed:', error);
    res.status(500).json({ error: 'Unable to get camera details.' });
  }
});

/** PATCH /api/cameras/:id — update camera settings / scan state. */
cameraRouter.patch('/:id', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const validated = updateCameraSchema.parse(req.body);
    const existing = await loadCamera(cameraId);
    if (!existing) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, existing.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const nextLocationId = validated.locationId ?? existing.locationId;
    if (validated.locationId && !assertCameraAccess(req, validated.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    if (validated.locationId && validated.locationId !== existing.locationId) {
      const location = await db
        .select({ id: parkingLocations.id })
        .from(parkingLocations)
        .where(eq(parkingLocations.id, validated.locationId))
        .limit(1);
      if (location.length === 0) {
        return res.status(400).json({ error: 'Location not found.' });
      }
    }

    const updates: Record<string, unknown> = {};
    if (validated.name !== undefined) updates.name = validated.name;
    if (validated.sourceType !== undefined) updates.sourceType = validated.sourceType;
    if (validated.rtspUrl !== undefined) {
      const rawSource = validated.rtspUrl.trim();
      if (isLocalSource(rawSource)) {
        updates.rtspUrl = '';
        updates.videoPath = rawSource;
        updates.videoOriginalName = isWebcamIndex(rawSource)
          ? `Webcam ${rawSource}`
          : rawSource.split(/[\\/]/).pop() ?? '';
        updates.sourceType = 'video';
        updates.protocol = 'VIDEO';
        updates.username = '';
        updates.password = '';
      } else {
        const inline = extractInlineCredentials(rawSource);
        updates.rtspUrl = inline?.url ?? normalizeStreamUrl(rawSource);
        updates.sourceType = updates.sourceType ?? 'rtsp';
        updates.protocol = 'RTSP';
        if (inline) {
          updates.username = inline.username;
          updates.password = inline.password;
        }
      }
    }
    if (validated.username !== undefined) updates.username = validated.username.trim();
    if (validated.password !== undefined) updates.password = validated.password;
    if (validated.clearCredentials) {
      updates.username = '';
      updates.password = '';
    }
    if (validated.locationId !== undefined) updates.locationId = validated.locationId;
    if (validated.zoneId !== undefined) updates.zoneId = validated.zoneId;
    if (validated.direction !== undefined) updates.direction = validated.direction;
    if (validated.enabled !== undefined) {
      updates.enabled = validated.enabled;
      updates.status = validated.enabled ? 'enabled' : 'disabled';
    }

    const [updated] = await db
      .update(cameras)
      .set(updates)
      .where(eq(cameras.id, cameraId))
      .returning();

    const zoneId = (updated.zoneId ?? null) as number | null;
    const zoneName = zoneId
      ? (
          await db
            .select({ name: parkingZones.name })
            .from(parkingZones)
            .where(eq(parkingZones.id, zoneId))
            .limit(1)
        )[0]?.name ?? null
      : null;

    await updateCameraScanState({
      id: updated.id,
      name: updated.name,
      rtspUrl: updated.rtspUrl,
      sourceType: updated.sourceType,
      videoPath: updated.videoPath,
      username: updated.username,
      password: updated.password,
      zone: zoneName,
      locationId: updated.locationId ?? nextLocationId,
      enabled: updated.enabled,
      direction: updated.direction,
    });

    res.json({
      camera: toPublicCamera({
        ...updated,
        zoneName,
        direction: updated.direction || getCameraDirection(updated),
      }),
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input: ' + error.issues.map((e) => e.message).join(', ') });
    }
    const mapped = mapDatabaseError(error, 'Could not update camera.');
    console.error('[Camera API] Update camera failed:', mapped.pgCode || mapped.message);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

/** DELETE /api/cameras/:id — stop scanning and remove the registry entry. */
cameraRouter.delete('/:id', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const existing = await loadCamera(cameraId);
    if (!existing) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, existing.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    stopCameraScan(cameraId);
    if (existing.videoPath) {
      await unlink(existing.videoPath).catch(() => undefined);
    }
    const deleted = await db.delete(cameras).where(eq(cameras.id, cameraId)).returning();
    if (deleted.length === 0) return res.status(404).json({ error: 'Camera not found.' });

    res.json({ success: true, message: 'Camera deleted.' });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Could not delete camera.');
    console.error('[Camera API] Delete camera failed:', mapped.pgCode || mapped.message);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

const videoUploadDir = join(process.cwd(), 'uploads', 'camera-videos');
const videoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      void import('node:fs/promises').then(({ mkdir }) => mkdir(videoUploadDir, { recursive: true }).then(() => cb(null, videoUploadDir))).catch((err) => cb(err, videoUploadDir));
    },
    filename: (_req, file, cb) => {
      const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
      cb(null, `${Date.now()}-${safe}`);
    },
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok =
      file.mimetype.startsWith('video/') ||
      file.mimetype === 'application/octet-stream' ||
      /\.(mp4|mov|mkv|avi|webm|m4v)$/i.test(file.originalname);
    if (ok) cb(null, true);
    else cb(new Error('Only video files are allowed.'));
  },
});

/**
 * POST /api/cameras/:id/video — attach an uploaded ANPR video to a camera.
 *
 * Uploaded videos are treated as user content. An existing video is never deleted
 * or replaced by a plain upload; the operator must use Replace/Remove explicitly.
 */
cameraRouter.post('/:id/video', videoUpload.single('video'), async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const existing = await loadCamera(cameraId);
    if (!existing) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, existing.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }
    if (!req.file) return res.status(400).json({ error: 'No video file uploaded.' });

    if (existing.videoPath && existing.videoPath.length > 0) {
      return res.status(409).json({
        error: 'This camera already has an uploaded video attached. Use Replace Video to swap it, or Remove Video to detach it.',
        existingVideoOriginalName: existing.videoOriginalName || null,
      });
    }

    const [updated] = await db
      .update(cameras)
      .set({
        sourceType: 'video',
        videoPath: req.file.path,
        videoOriginalName: req.file.originalname,
        rtspUrl: existing.rtspUrl,
        protocol: existing.rtspUrl ? 'RTSP' : 'VIDEO',
        status: 'enabled',
        enabled: true,
      })
      .where(eq(cameras.id, cameraId))
      .returning();

    await updateCameraScanState({
      id: updated.id,
      name: updated.name,
      rtspUrl: updated.rtspUrl,
      sourceType: updated.sourceType,
      videoPath: updated.videoPath,
      username: updated.username,
      password: updated.password,
      zone: null,
      locationId: updated.locationId,
      enabled: updated.enabled,
      direction: updated.direction,
    });

    res.json({
      camera: toPublicCamera({ ...updated, direction: updated.direction || getCameraDirection(updated) }),
      message: 'Uploaded ANPR video attached. ANPR scanning will use this video.',
    });
  } catch (error) {
    console.error('[Camera API] Video upload failed:', error);
    res.status(500).json({ error: 'Unable to attach the video file.' });
  }
});

/**
 * DELETE /api/cameras/:id/video — detach the uploaded video and revert to RTSP.
 *
 * This is the only path that removes an uploaded video file. It is intentionally
 * separate from the upload route so an uploaded video is never removed by accident
 * during a plain re-upload.
 */
cameraRouter.delete('/:id/video', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });
  try {
    const existing = await loadCamera(cameraId);
    if (!existing) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, existing.locationId)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    if (!existing.videoPath || existing.videoPath.length === 0) {
      return res.status(400).json({ error: 'This camera has no uploaded video to remove.' });
    }
    await unlink(existing.videoPath).catch(() => undefined);
    stopCameraScan(cameraId);
    const [updated] = await db
      .update(cameras)
      .set({ sourceType: 'rtsp', videoPath: '', videoOriginalName: '', protocol: 'RTSP' })
      .where(eq(cameras.id, cameraId))
      .returning();
    res.json({ camera: toPublicCamera({ ...updated, direction: updated.direction || getCameraDirection(updated) }), message: 'Uploaded video removed.' });
  } catch (error) {
    console.error('[Camera API] Video detach failed:', error);
    res.status(500).json({ error: 'Unable to remove the video.' });
  }
});

/**
 * POST /api/cameras/:id/stream-ticket — exchanges the session for a stream URL.
 * The returned URL can be used directly as an <img src> for MJPEG playback.
 */
cameraRouter.post('/:id/stream-ticket', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const camera = await loadCamera(cameraId);
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, camera.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }
    const videoAttached = hasUploadedVideo(camera);
    if (!camera.rtspUrl && !videoAttached) {
      return res.status(400).json({ error: 'Camera has no RTSP URL or video configured.' });
    }

    // An uploaded video is served as a plain file, so it needs no ffmpeg.
    const ffmpeg = await getFfmpegStatus();
    if (!ffmpeg.available && !videoAttached) {
      return res.status(503).json({
        error: 'FFmpeg is not available to the server, so live frames are unavailable.',
        ffmpegAvailable: false,
      });
    }

    pruneStreamTickets();
    const ticket = randomUUID();
    streamTickets.set(ticket, {
      cameraId,
      profileId: req.profile?.id ?? 0,
      expiresAt: Date.now() + STREAM_TICKET_TTL_MS,
    });

    res.json({
      streamUrl: `/api/cameras/${cameraId}/stream?ticket=${ticket}`,
      videoUrl: videoAttached ? `/api/cameras/${cameraId}/video-file?ticket=${ticket}` : null,
      hasVideo: videoAttached,
      fps: streamFrameRate(),
      expiresInMs: STREAM_TICKET_TTL_MS,
    });
  } catch (error) {
    console.error('[Camera API] Stream ticket failed:', error);
    res.status(500).json({ error: 'Unable to open a live stream for this camera.' });
  }
});

/**
 * POST /api/cameras/:id/test — real connectivity probe.
 * Captures one frame through ffmpeg and reports the measured latency. A camera
 * that cannot deliver a frame is reported as unreachable, never as online.
 */
cameraRouter.post('/:id/test', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const camera = await loadCamera(cameraId);
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, camera.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }
    const isVideo = camera.sourceType === 'video' && Boolean(camera.videoPath);
    if (!isVideo && !camera.rtspUrl) {
      return res.status(400).json({ error: 'Camera has no RTSP URL configured.' });
    }

    const ffmpeg = await getFfmpegStatus();
    if (!ffmpeg.available) {
      return res.status(503).json({
        error:
          'FFmpeg is not available to the server, so frames cannot be captured. Install FFmpeg or set FFMPEG_PATH to its executable, then restart the server.',
        ffmpegAvailable: false,
      });
    }

    let capture;
    if (isVideo) {
      const { captureFrameFromVideo, probeVideoDuration } = await import('../anpr/frameCapture.ts');
      const duration = await probeVideoDuration(camera.videoPath as string);
      const offset = (Date.now() / 1000) % duration;
      const result = await captureFrameFromVideo(camera.videoPath as string, offset);
      if ('error' in result) {
        capture = { error: result.error } as { error: string };
      } else {
        const frame = await (await import('../anpr/frameCapture.ts')).readAndCleanupFrame(result.framePath);
        capture = frame ? { buffer: frame.buffer, latencyMs: 0 } : { error: 'Empty frame.' };
      }
    } else {
      capture = await captureFrameBuffer(camera.rtspUrl as string, {
        username: camera.username,
        password: camera.password,
      });
    }
    if ('error' in capture) {
      await db
        .update(cameras)
        .set({ status: 'offline', lastSeenAt: new Date() })
        .where(eq(cameras.id, cameraId));
      return res.status(503).json({
        error: capture.error,
        ffmpegAvailable: true,
        credentialsConfigured: Boolean(camera.username),
      });
    }

    await db
      .update(cameras)
      .set({ status: camera.enabled ? 'online' : camera.status, lastSeenAt: new Date() })
      .where(eq(cameras.id, cameraId));

    res.json({
      success: true,
      message: isVideo ? 'Frame captured from the uploaded ANPR video.' : 'Frame captured from the RTSP stream.',
      frameCaptured: true,
      latencyMs: capture.latencyMs,
      bytes: capture.buffer.length,
      ffmpegAvailable: true,
      ffmpegVersion: ffmpeg.version,
    });
  } catch (error) {
    console.error('[Camera API] Test stream failed:', error);
    res.status(500).json({ error: 'Failed to test RTSP stream.' });
  }
});

/**
 * GET /api/cameras/:id/snapshot — one authenticated JPEG frame.
 * The console polls this for a genuine live preview when the worker is idle.
 */
cameraRouter.get('/:id/snapshot', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const camera = await loadCamera(cameraId);
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, camera.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }
    const isVideo = camera.sourceType === 'video' && Boolean(camera.videoPath);
    if (!isVideo && !camera.rtspUrl) return res.status(400).json({ error: 'Camera has no RTSP URL or video configured.' });

    const ffmpeg = await getFfmpegStatus();
    if (!ffmpeg.available) {
      return res.status(503).json({
        error: 'FFmpeg is not available to the server, so live frames are unavailable.',
        ffmpegAvailable: false,
      });
    }

    let capture: { buffer: Buffer; latencyMs: number } | { error: string };
    if (isVideo) {
      const fc = await import('../anpr/frameCapture.ts');
      const duration = await fc.probeVideoDuration(camera.videoPath as string);
      const offset = (Date.now() / 1000) % duration;
      const result = await fc.captureFrameFromVideo(camera.videoPath as string, offset);
      if ('error' in result) {
        capture = { error: result.error };
      } else {
        const frame = await fc.readAndCleanupFrame(result.framePath);
        capture = frame ? { buffer: frame.buffer, latencyMs: 0 } : { error: 'Empty frame.' };
      }
    } else {
      capture = await captureFrameBuffer(camera.rtspUrl as string, {
        username: camera.username,
        password: camera.password,
      });
    }
    if ('error' in capture) {
      return res.status(503).json({
        error: capture.error,
        ffmpegAvailable: true,
        credentialsConfigured: Boolean(camera.username),
      });
    }

    await db
      .update(cameras)
      .set({ status: camera.enabled ? 'online' : camera.status, lastSeenAt: new Date() })
      .where(eq(cameras.id, cameraId));

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Capture-Latency-Ms', String(capture.latencyMs));
    res.send(capture.buffer);
  } catch (error) {
    console.error('[Camera API] Snapshot failed:', error);
    res.status(500).json({ error: 'Unable to capture a camera frame.' });
  }
});

/**
 * GET /api/cameras/:id/worker-frame — latest frame pushed by the local Python
 * ANPR worker (OpenCV). This is the manager "Latest Frame Preview" when the
 * fast-alpr worker is the active pipeline.
 */
cameraRouter.get('/:id/worker-frame', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const camera = await loadCamera(cameraId);
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, camera.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const filePath = join(process.cwd(), 'uploads', 'anpr', 'live', `cam-${cameraId}.jpg`);
    if (!existsSync(filePath)) {
      return res.status(404).json({
        error: 'The ANPR worker has not sent a frame for this camera yet. Start anpr_worker.py and check its log.',
      });
    }

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(filePath);
  } catch (error) {
    console.error('[Camera API] Worker frame failed:', error);
    res.status(500).json({ error: 'Unable to read the latest worker frame.' });
  }
});

interface VideoMetadata {
  width: number;
  height: number;
  fps: number;
}

/** Probe results per file path, so the UI does not re-run ffprobe on every open. */
const videoMetadataCache = new Map<string, VideoMetadata>();

/** Reads an ffprobe rate such as "30000/1001" or "25" as a decimal number. */
function parseFrameRate(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (!text || text === '0/0') return 0;
  const [num, den] = text.split('/').map(Number);
  if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return num / den;
  const plain = Number(text);
  return Number.isFinite(plain) ? plain : 0;
}

/** ffmpeg prints the video line on stderr even when it exits with an error code. */
async function readFfmpegInfo(videoPath: string): Promise<string> {
  try {
    const result = await execFileAsync(
      resolveFfmpegPath(),
      ['-hide_banner', '-i', videoPath],
      { timeout: 15_000, windowsHide: true }
    );
    return result.stderr ?? '';
  } catch (err) {
    return typeof err === 'object' && err !== null && 'stderr' in err
      ? String((err as { stderr?: unknown }).stderr ?? '')
      : '';
  }
}

/**
 * Real resolution and source frame rate of an uploaded video.
 *
 * ffprobe JSON is tried first. If ffprobe is missing or fails, ffmpeg's own
 * "Video: … 1920x1080, 25 fps" line is parsed, so the UI never shows "? x ?".
 */
async function probeVideoMetadata(videoPath: string): Promise<VideoMetadata> {
  const cached = videoMetadataCache.get(videoPath);
  if (cached) return cached;

  let width = 0;
  let height = 0;
  let fps = 0;

  try {
    const { stdout } = await execFileAsync(
      resolveFfprobePath(),
      ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', videoPath],
      { timeout: 10_000, windowsHide: true }
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        r_frame_rate?: string;
      }>;
    };
    const stream = parsed.streams?.[0];
    if (stream) {
      width = Number(stream.width) || 0;
      height = Number(stream.height) || 0;
      fps = parseFrameRate(stream.avg_frame_rate) || parseFrameRate(stream.r_frame_rate);
    }
  } catch {
    // ffprobe missing or unreadable — fall back to ffmpeg below.
  }

  if (!width || !height || !fps) {
    const info = await readFfmpegInfo(videoPath);
    const size = /(\d{2,5})x(\d{2,5})/.exec(info);
    if (size) {
      width = width || Number.parseInt(size[1], 10);
      height = height || Number.parseInt(size[2], 10);
    }
    const rate = /([\d.]+)\s*fps\b/.exec(info);
    if (rate) fps = fps || Number.parseFloat(rate[1]);
  }

  const meta: VideoMetadata = {
    width,
    height,
    fps: Math.round(fps * 100) / 100,
  };
  if (meta.width && meta.height && meta.fps) videoMetadataCache.set(videoPath, meta);
  return meta;
}

/**
 * GET /api/cameras/:id/video-info — video metadata for attached demo videos.
 * Returns duration, resolution, source FPS and file size. Null for RTSP cameras.
 */
cameraRouter.get('/:id/video-info', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const camera = await loadCamera(cameraId);
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, camera.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    if (camera.sourceType !== 'video' || !camera.videoPath) {
      return res.json({ video: null });
    }

    const fc = await import('../anpr/frameCapture.ts');
    const filePath = resolveVideoFilePath(camera.videoPath);
    const duration = await fc.probeVideoDuration(filePath);
    const meta = await probeVideoMetadata(filePath);
    const { width, height, fps } = meta;

    let fileSize = 0;
    try {
      const info = await stat(filePath);
      fileSize = info.size;
    } catch {
      // ignore
    }

    res.json({
      video: {
        originalName: camera.videoOriginalName || null,
        filePath,
        durationSeconds: duration,
        width,
        height,
        sourceFps: fps,
        fileSizeBytes: fileSize,
        playbackFps: streamFrameRate(),
      },
    });
  } catch (error) {
    console.error('[Camera API] Video info failed:', error);
    res.status(500).json({ error: 'Unable to read video metadata.' });
  }
});

/**
 * GET /api/cameras/:id/live — playback capability for the browser.
 * RTSP cannot play in a browser, so the console streams frames through this
 * server: the ANPR worker's latest frame, or an authenticated ffmpeg snapshot.
 */
cameraRouter.get('/:id/live', async (req: AuthRequest, res) => {
  const cameraId = parseCameraId(req.params.id);
  if (!cameraId) return res.status(400).json({ error: 'Invalid camera ID.' });

  try {
    const camera = await loadCamera(cameraId);
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (!assertCameraAccess(req, camera.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const ffmpeg = await getFfmpegStatus();
    // When the Python fast-alpr worker is active it pushes the newest OpenCV
    // frame, so the preview falls back to that frame instead of a new capture.
    const workerMode = (process.env.ANPR_WORKER_ENABLED || '').trim().toLowerCase() === 'true';


    res.json({
      cameraId: camera.id,
      enabled: camera.enabled,
      status: camera.status,
      lastSeenAt: camera.lastSeenAt,
      rtspConfigured: Boolean(camera.rtspUrl),
      videoConfigured: camera.sourceType === 'video' && Boolean(camera.videoPath),
      hasVideo: Boolean(camera.videoPath),
      credentialsConfigured: Boolean(camera.username),
      direction: camera.direction || getCameraDirection(camera),
      ffmpegAvailable: ffmpeg.available,
      ffmpegVersion: ffmpeg.version,
      mode: ffmpeg.available || workerMode ? 'snapshot' : 'unavailable',
      snapshotUrl: workerMode
        ? `/api/cameras/${cameraId}/worker-frame`
        : ffmpeg.available
          ? `/api/cameras/${cameraId}/snapshot`
          : null,
      workerFrameUrl: workerMode ? `/api/cameras/${cameraId}/worker-frame` : null,
      setup: workerMode
        ? 'Start the ANPR worker (it starts with the server) so it can publish frames for this camera.'
        : 'Install ffmpeg, or start the ANPR worker, to enable the live preview.',
    });
  } catch (error) {
    console.error('[Camera API] Live capability failed:', error);
    res.status(500).json({ error: 'Unable to read camera streaming capability.' });
  }
});
