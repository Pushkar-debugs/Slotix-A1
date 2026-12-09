import { Router } from 'express';
import { eq, desc, and, inArray, like, gte, lte, sql } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { db } from '../../db/index.ts';
import { cctvEvents, cameras, parkingLocations } from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { getCameraDirection, resolveEventTypeForDirection } from '../anpr/direction.ts';
import { hasValidStateCode, validateIndianPlate } from '../anpr/plate.ts';

export const cctvEventsRouter = Router();

cctvEventsRouter.use(requireAuth, requireRole('parking_manager', 'admin'));

const EVIDENCE_DIR = resolve(process.cwd(), 'uploads', 'anpr');

function managerLocationIds(req: AuthRequest): number[] | null {
  if (req.effectiveRole === 'admin') return null;
  return req.assignedLocationIds ?? [];
}

function parseId(raw: string): number | null {
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** GET /api/cctv-events — paginated ANPR activity feed scoped to the manager's assigned facilities. */
cctvEventsRouter.get('/', async (req: AuthRequest, res) => {
  try {
    const locationIds = managerLocationIds(req);
    if (locationIds !== null && locationIds.length === 0) {
      return res.json({ events: [], hasMore: false, total: 0 });
    }

    const cameraFilter = req.query.cameraId ? parseId(String(req.query.cameraId)) : null;
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const eventType = String(req.query.eventType || '').trim();
    const reviewStatus = String(req.query.reviewStatus || '').trim();
    const plate = String(req.query.plate || '').trim().toUpperCase();
    const since = req.query.since ? new Date(String(req.query.since)) : null;
    const until = req.query.until ? new Date(String(req.query.until)) : null;

    const filters = [];
    if (locationIds !== null) filters.push(inArray(cctvEvents.locationId, locationIds));
    if (cameraFilter) filters.push(eq(cctvEvents.sourceCameraId, String(cameraFilter)));
    if (eventType) filters.push(eq(cctvEvents.eventType, eventType));
    if (reviewStatus) filters.push(eq(cctvEvents.reviewStatus, reviewStatus));
    if (plate) filters.push(like(cctvEvents.plateText, `%${plate}%`));
    if (since && !Number.isNaN(since.getTime())) filters.push(gte(cctvEvents.eventTimestamp, since));
    if (until && !Number.isNaN(until.getTime())) filters.push(lte(cctvEvents.eventTimestamp, until));

    const where = filters.length > 0 ? and(...filters) : undefined;

    const rows = await db
      .select({
        id: cctvEvents.id,
        sourceSystem: cctvEvents.sourceSystem,
        sourceCameraId: cctvEvents.sourceCameraId,
        locationId: cctvEvents.locationId,
        sourceEventId: cctvEvents.sourceEventId,
        eventType: cctvEvents.eventType,
        eventTimestamp: cctvEvents.eventTimestamp,
        confidence: cctvEvents.confidence,
        plateText: cctvEvents.plateText,
        matchedBookingRef: cctvEvents.matchedBookingRef,
        reviewStatus: cctvEvents.reviewStatus,
        reviewNotes: cctvEvents.reviewNotes,
        evidenceReference: cctvEvents.evidenceReference,
        vehicleImageRef: cctvEvents.vehicleImageRef,
        plateImageRef: cctvEvents.plateImageRef,
        matchStatus: cctvEvents.matchStatus,
        sessionId: cctvEvents.sessionId,
        createdAt: cctvEvents.createdAt,
        locationName: parkingLocations.name,
        locationCode: parkingLocations.code,
        cameraName: cameras.name,
        cameraDirection: cameras.direction,
      })
      .from(cctvEvents)
      .innerJoin(parkingLocations, eq(cctvEvents.locationId, parkingLocations.id))
      .leftJoin(
        cameras,
        sql`${cameras.id}::text = ${cctvEvents.sourceCameraId} OR ${cameras.sourceCameraId} = ${cctvEvents.sourceCameraId}`
      )
      .where(where)
      .orderBy(desc(cctvEvents.eventTimestamp))
      .limit(limit + 1)
      .offset(offset);

    const hasMore = rows.length > limit;
    const events = hasMore ? rows.slice(0, limit) : rows;

    const totalRows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(cctvEvents)
      .where(where);

    res.json({
      events: events.map((event) => ({
        ...event,
        cameraName: event.cameraName || `Camera ${event.sourceCameraId}`,
        direction: event.cameraDirection || 'both',
        confidenceLabel: `${Math.round((event.confidence ?? 0) * 100)}%`,
        engine:
          event.sourceSystem === 'fast-alpr'
            ? 'fast-alpr'
            : event.sourceSystem === 'rtsp-anpr'
              ? 'local'
              : event.sourceSystem,
        requiresReview:
          event.reviewStatus === 'pending' || (event.confidence ?? 0) < 0.85,
      })),
      hasMore,
      total: totalRows[0]?.count ?? events.length,
    });
  } catch (error) {
    console.error('[CCTV Events API] List events failed:', error);
    res.status(500).json({ error: 'Unable to list CCTV events.' });
  }
});

/** GET /api/cctv-events/latest — small tail of newest events for the 400 ms poll fallback. */
cctvEventsRouter.get('/latest', async (req: AuthRequest, res) => {
  try {
    const locationIds = managerLocationIds(req);
    if (locationIds !== null && locationIds.length === 0) {
      return res.json({ events: [], total: 0 });
    }

    const rows = await db
      .select({
        id: cctvEvents.id,
        sourceSystem: cctvEvents.sourceSystem,
        sourceCameraId: cctvEvents.sourceCameraId,
        locationId: cctvEvents.locationId,
        sourceEventId: cctvEvents.sourceEventId,
        eventType: cctvEvents.eventType,
        eventTimestamp: cctvEvents.eventTimestamp,
        confidence: cctvEvents.confidence,
        plateText: cctvEvents.plateText,
        matchStatus: cctvEvents.matchStatus,
        reviewStatus: cctvEvents.reviewStatus,
        evidenceReference: cctvEvents.evidenceReference,
        vehicleImageRef: cctvEvents.vehicleImageRef,
        plateImageRef: cctvEvents.plateImageRef,
        locationName: parkingLocations.name,
      })
      .from(cctvEvents)
      .innerJoin(parkingLocations, eq(cctvEvents.locationId, parkingLocations.id))
      .where(inArray(cctvEvents.locationId, locationIds ?? []))
      .orderBy(cctvEvents.eventTimestamp)
      .limit(30);

    res.json({
      events: rows.map((row) => ({
        ...row,
        cameraName: `Camera ${row.sourceCameraId}`,
        direction: 'both',
        confidenceLabel: `${Math.round((row.confidence ?? 0) * 100)}%`,
        engine:
          row.sourceSystem === 'fast-alpr'
            ? 'fast-alpr'
            : row.sourceSystem === 'rtsp-anpr'
              ? 'local'
              : row.sourceSystem,
        requiresReview:
          row.reviewStatus === 'pending' || (row.confidence ?? 0) < 0.85,
      })),
      total: rows.length,
    });
  } catch (error) {
    console.error('[CCTV Events API] Latest failed:', error);
    res.status(500).json({ error: 'Unable to load recent CCTV events.' });
  }
});

/** GET /api/cctv-events/:id/evidence/:kind — serves the stored frame or plate crop for an event. */
cctvEventsRouter.get('/:id/evidence/:kind', async (req: AuthRequest, res) => {
  const eventId = parseId(req.params.id);
  const kind = req.params.kind === 'plate' ? 'plate' : 'vehicle';
  if (!eventId) return res.status(400).json({ error: 'Invalid event ID.' });

  try {
    const rows = await db
      .select({
        locationId: cctvEvents.locationId,
        vehicleImageRef: cctvEvents.vehicleImageRef,
        plateImageRef: cctvEvents.plateImageRef,
        evidenceReference: cctvEvents.evidenceReference,
      })
      .from(cctvEvents)
      .where(eq(cctvEvents.id, eventId))
      .limit(1);

    const event = rows[0];
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    const locationIds = managerLocationIds(req);
    if (locationIds !== null && !locationIds.includes(event.locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const rawRef = kind === 'plate' ? event.plateImageRef : event.vehicleImageRef || event.evidenceReference;
    if (!rawRef) return res.status(404).json({ error: 'No evidence image stored for this event.' });

    const filePath = join(EVIDENCE_DIR, basename(rawRef));
    if (!filePath.startsWith(EVIDENCE_DIR) || !existsSync(filePath)) {
      return res.status(404).json({ error: 'Evidence image is no longer available.' });
    }

    res.setHeader('Cache-Control', 'private, max-age=600');
    res.sendFile(filePath);
  } catch (error) {
    console.error('[CCTV Events API] Evidence read failed:', error);
    res.status(500).json({ error: 'Unable to read evidence image.' });
  }
});

/** PATCH /api/cctv-events/:id/review — managers may only review events in their assigned facilities. */
async function reviewEvent(req: AuthRequest, res: import('express').Response) {
  const eventId = parseId(req.params.id);
  if (!eventId) return res.status(400).json({ error: 'Invalid event ID.' });

  const { reviewStatus, reviewNotes } = req.body;
  if (!reviewStatus || !['confirmed', 'dismissed', 'escalated'].includes(reviewStatus)) {
    return res
      .status(400)
      .json({ error: 'Invalid review status. Must be confirmed, dismissed, or escalated.' });
  }

  try {
    const rows = await db
      .select({ locationId: cctvEvents.locationId })
      .from(cctvEvents)
      .where(eq(cctvEvents.id, eventId))
      .limit(1);
    if (rows.length === 0) return res.status(404).json({ error: 'Event not found.' });

    const locationIds = managerLocationIds(req);
    if (locationIds !== null && !locationIds.includes(rows[0].locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const updated = await db
      .update(cctvEvents)
      .set({
        reviewStatus,
        reviewNotes: typeof reviewNotes === 'string' ? reviewNotes.slice(0, 500) : '',
        reviewedByProfileId: req.profile?.id ?? null,
      })
      .where(eq(cctvEvents.id, eventId))
      .returning();

    if (updated.length === 0) return res.status(404).json({ error: 'Event not found.' });
    res.json({ event: updated[0] });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Failed to review event.');
    console.error('[CCTV Events API] Review failed:', mapped.pgCode || mapped.message);
    res.status(mapped.status).json({ error: mapped.message });
  }
}

cctvEventsRouter.patch('/:id/review', reviewEvent);
cctvEventsRouter.patch('/events/:id/review', reviewEvent);

/** PATCH /api/cctv-events/:id/plate — manual correction of a misread plate. */
cctvEventsRouter.patch('/:id/plate', async (req: AuthRequest, res) => {
  const eventId = parseId(req.params.id);
  if (!eventId) return res.status(400).json({ error: 'Invalid event ID.' });

  const validation = validateIndianPlate(String(req.body?.plateText ?? ''));
  if (!validation.valid || !hasValidStateCode(validation.normalized)) {
    return res.status(400).json({
      error: 'Enter a valid Indian plate, for example MH12AB1234.',
      normalized: validation.normalized,
    });
  }

  try {
    const rows = await db
      .select({ locationId: cctvEvents.locationId, plateText: cctvEvents.plateText })
      .from(cctvEvents)
      .where(eq(cctvEvents.id, eventId))
      .limit(1);
    if (rows.length === 0) return res.status(404).json({ error: 'Event not found.' });

    const locationIds = managerLocationIds(req);
    if (locationIds !== null && !locationIds.includes(rows[0].locationId)) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const updated = await db
      .update(cctvEvents)
      .set({
        plateText: validation.normalized,
        reviewStatus: 'confirmed',
        reviewedByProfileId: req.profile?.id ?? null,
        reviewNotes: `Plate corrected by manager (was ${rows[0].plateText || 'empty'})`,
      })
      .where(eq(cctvEvents.id, eventId))
      .returning();

    res.json({ event: updated[0] });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Failed to correct the plate.');
    console.error('[CCTV Events API] Plate correction failed:', mapped.pgCode || mapped.message);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

/** POST /api/cctv-events — ingest an externally produced detection (server-side integrations only). */
cctvEventsRouter.post('/', async (req: AuthRequest, res) => {
  try {
    const { cameraId, plate, confidence, timestamp, locationId, sourceCameraId } = req.body;

    const numericCameraId = Number(cameraId);
    if (!numericCameraId || !plate || typeof confidence !== 'number' || !locationId) {
      return res.status(400).json({
        error: 'Invalid event payload. Required: cameraId, plate, confidence, locationId.',
      });
    }

    const locationIds = managerLocationIds(req);
    if (locationIds !== null && !locationIds.includes(Number(locationId))) {
      return res.status(403).json({ error: 'Access denied for unassigned parking facility.' });
    }

    const validation = validateIndianPlate(String(plate));
    const cameraRows = await db
      .select({ id: cameras.id, name: cameras.name, direction: cameras.direction, locationId: cameras.locationId })
      .from(cameras)
      .where(eq(cameras.id, numericCameraId))
      .limit(1);
    const camera = cameraRows[0];
    if (!camera) return res.status(404).json({ error: 'Camera not found.' });
    if (camera.locationId !== Number(locationId)) {
      return res.status(400).json({ error: 'Camera does not belong to the supplied location.' });
    }

    const direction = (camera.direction as 'entry' | 'exit' | 'both') || getCameraDirection(camera);
    const eventTimestamp = timestamp ? new Date(timestamp) : new Date();
    const sourceEventId = `${camera.id}:${validation.normalized}:${eventTimestamp.getTime()}`;

    const inserted = await db
      .insert(cctvEvents)
      .values({
        sourceSystem: 'rtsp-anpr',
        sourceCameraId: sourceCameraId || String(camera.id),
        locationId: camera.locationId,
        sourceEventId,
        eventType: validation.valid ? 'plate_read' : 'mismatch_alert',
        eventTimestamp,
        confidence,
        plateText: validation.normalized,
        reviewStatus: validation.valid && confidence >= 0.85 ? 'confirmed' : 'pending',
        matchStatus: 'unmatched',
      })
      .onConflictDoNothing({ target: cctvEvents.sourceEventId })
      .returning();

    if (inserted.length === 0) {
      return res.status(200).json({ deduplicated: true, message: 'Duplicate event ignored.' });
    }

    res.status(201).json({
      event: inserted[0],
      plateValid: validation.valid,
      expectedEventType: resolveEventTypeForDirection(direction).eventType,
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to create CCTV event.');
    console.error('[CCTV Events API] Create event failed:', mapped.pgCode || mapped.message);
    res.status(mapped.status).json({ error: mapped.message });
  }
});
