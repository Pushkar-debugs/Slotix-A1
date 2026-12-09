import 'dotenv/config';
import {
  captureFrameFromVideo,
  cleanupFrame,
  probeVideoDuration,
} from '../src/server/anpr/frameCapture.ts';
import { processFrameForPlate } from '../src/server/anpr/plateRecognizer.ts';
import { aggregateObservations } from '../src/server/anpr/plate.ts';
import { assignTrack, resetTracks } from '../src/server/anpr/tracker.ts';
import { shutdownOcr } from '../src/server/anpr/ocr.ts';

/**
 * Answers one question: can several reads of the SAME tracked vehicle agree on
 * this video? Samples a contiguous window at the production interval, groups
 * reads by track, and prints the aggregate decision per track.
 *
 * Usage: npx tsx scripts/anpr-track-diag.ts [startSeconds] [seconds] [stepMs]
 */
const VIDEO = 'uploads/camera-videos/1796754221317-1796753167656-Traffic_Signal.mp4';
const start = Number(process.argv[2] ?? 90);
const span = Number(process.argv[3] ?? 10);
const stepMs = Number(process.argv[4] ?? 200);
const CAMERA_ID = 6;

async function main(): Promise<void> {
  const duration = await probeVideoDuration(VIDEO);
  resetTracks(CAMERA_ID);
  const buffer = new Map<string, Array<{ plate: string; confidence: number; timestamp: number }>>();

  for (let t = start; t < Math.min(start + span, duration); t += stepMs / 1000) {
    const captured = await captureFrameFromVideo(VIDEO, t);
    if ('error' in captured) {
      console.log(`t=${t.toFixed(1)} capture failed: ${captured.error}`);
      continue;
    }
    try {
      const detection = await processFrameForPlate(captured.framePath, CAMERA_ID);
      if (!detection) {
        console.log(`t=${t.toFixed(1)}  no detection`);
        continue;
      }
      const track = detection.box
        ? assignTrack(CAMERA_ID, detection.box)
        : { trackId: `${CAMERA_ID}-untracked`, hits: 1 };
      const key = track.trackId;
      if (detection.valid && detection.plate) {
        const list = buffer.get(key) ?? [];
        list.push({
          plate: detection.plate,
          confidence: detection.confidence,
          timestamp: detection.timestamp.getTime(),
        });
        buffer.set(key, list);
      }
      console.log(
        `t=${t.toFixed(1)}  track=${key} hits=${track.hits} valid=${detection.valid} ` +
          `read="${detection.plate}" raw="${detection.rawText.slice(0, 16)}" ` +
          `conf=${detection.confidence.toFixed(2)} box=${detection.box ? `${Math.round(detection.box.x)},${Math.round(detection.box.y)},${Math.round(detection.box.w)}x${Math.round(detection.box.h)}` : 'none'}`
      );
    } finally {
      await cleanupFrame(captured.framePath);
    }
  }

  console.log('\n== per-track aggregates ==');
  for (const [trackId, reads] of buffer) {
    const result = aggregateObservations(reads, { isVideo: true });
    console.log(
      `${trackId}: ${result.status} plate="${result.plate}" votes=${result.votes}/${reads.length} ` +
        `repeatability=${result.repeatability.toFixed(2)} conf=${result.confidence.toFixed(2)} — ${result.reason}`
    );
    console.log(`  reads: ${reads.map((r) => r.plate).join(', ')}`);
  }
  console.log(`\ntracks=${buffer.size} totalValidReads=${[...buffer.values()].reduce((n, r) => n + r.length, 0)}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await shutdownOcr();
  });
