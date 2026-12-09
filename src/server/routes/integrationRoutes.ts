import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { cctvEvents } from '../../db/schema.ts';

export const integrationRouter = Router();

// RTSP Camera ANPR Event Receiver (consumed by internal RTSP scanner)
integrationRouter.post('/rtsp/anpr', async (req, res) => {
  const { cameraId, plate, confidence, timestamp, locationId } = req.body;

  if (!cameraId || !plate || typeof confidence !== 'number') {
    return res.status(400).json({ error: 'Invalid event payload.' });
  }

  const sourceEventId = `${cameraId}:${plate}:${timestamp?.getTime() || Date.now()}`;

  try {
    const inserted = await db
      .insert(cctvEvents)
      .values({
        sourceSystem: 'rtsp-anpr',
        sourceCameraId: String(cameraId),
        locationId,
        sourceEventId,
        eventType: 'plate_read',
        eventTimestamp: timestamp ? new Date(timestamp) : new Date(),
        confidence,
        plateText: plate,
        reviewStatus: 'pending',
      })
      .onConflictDoNothing({ target: cctvEvents.sourceEventId })
      .returning();

    if (inserted.length === 0) {
      return res.status(200).json({ deduplicated: true, message: 'Duplicate event ignored.' });
    }

    return res.status(201).json({ event: inserted[0] });
  } catch (error) {
    console.error('[Slotix ANPR] Event ingestion error:', error);
    return res.status(500).json({ error: 'Failed to ingest ANPR event.' });
  }
});
