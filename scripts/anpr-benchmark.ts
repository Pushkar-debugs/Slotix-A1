import 'dotenv/config';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import {
  captureFrameFromVideo,
  cleanupFrame,
  probeVideoDuration,
} from '../src/server/anpr/frameCapture.ts';
import { recognizePlatesInFrame } from '../src/server/anpr/plateRecognizer.ts';
import {
  createLocalWorker,
  describeOcrModel,
  probeCloudPlateRecognizer,
  shutdownOcr,
} from '../src/server/anpr/ocr.ts';
import { anprMetrics } from '../src/server/anpr/metrics.ts';

/**
 * Real, reproducible benchmark for the ANPR pipeline.
 *
 * Runs the same production modules the server uses against the operator's own
 * uploaded video, and writes a contact sheet per timestamp (frame with the
 * detected plate box + the actual crop beside the recognized text) so every
 * reported result can be inspected.
 *
 * Usage: npx tsx scripts/anpr-benchmark.ts [videoPath] [sampleCount]
 */
const DEFAULT_VIDEO = 'uploads/camera-videos/1796754221317-1796753167656-Traffic_Signal.mp4';

interface SampleRow {
  index: number;
  offsetSeconds: number;
  candidates: number;
  plate: string;
  confidence: number;
  valid: boolean;
  rawText: string;
  engine: string;
  note: string;
  ms: number;
  box: { x: number; y: number; w: number; h: number } | null;
  evidencePath: string;
}

function fmt(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
}

/**
 * Proves which traineddata file the worker actually consumes: the same call is
 * made against an empty directory (must fail) and against the project file
 * (must succeed).
 */
async function proveLocalModel(): Promise<void> {
  const model = describeOcrModel();
  console.log('== OCR model ==');
  console.log(`  file:   ${model.file ?? '(not found)'}`);
  console.log(`  bytes:  ${model.bytes}`);
  console.log(`  exists: ${model.exists}`);

  const emptyDir = join(tmpdir(), `slotix-empty-${Date.now()}`);
  await mkdir(emptyDir, { recursive: true });

  const attempt = async (label: string, langPath: string): Promise<boolean> => {
    try {
      const worker = await Promise.race([
        createLocalWorker({ langPath, gzip: false, cacheMethod: 'none' }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('timed out after 45s')), 45_000)
        ),
      ]);
      await worker.terminate();
      console.log(`  ${label}: worker initialised`);
      return true;
    } catch (error) {
      console.log(
        `  ${label}: FAILED — ${error instanceof Error ? error.message.split('\n')[0] : 'unknown'}`
      );
      return false;
    } finally {
      await rm(emptyDir, { recursive: true, force: true });
    }
  };

  const withoutModel = await attempt('empty language directory', emptyDir);
  const withModel = await attempt('project eng.traineddata', model.directory);
  console.log(
    withoutModel
      ? '  RESULT: inconclusive — worker started without local data (a cached model is being used)'
      : withModel
        ? '  RESULT: local eng.traineddata is the file actually loaded'
        : '  RESULT: local model could not be loaded'
  );
  console.log('');
}

function drawRect(
  ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>,
  box: { x: number; y: number; w: number; h: number },
  scale: number,
  color: string
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.strokeRect(box.x * scale, box.y * scale, box.w * scale, box.h * scale);
}

async function buildContactSheet(
  frameBuffer: Buffer,
  cropBuffer: Buffer | null,
  row: SampleRow,
  outPath: string
): Promise<void> {
  const frame = await loadImage(frameBuffer);
  const width = 1000;
  const frameH = Math.round((frame.height / frame.width) * width);
  const stripH = 150;
  const canvas = createCanvas(width, frameH + stripH);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(frame as never, 0, 0, width, frameH);

  const scale = width / frame.width;
  if (row.box) drawRect(ctx, row.box, scale, row.valid ? '#22c55e' : '#f97316');
  if (cropBuffer) {
    const crop = await loadImage(cropBuffer);
    const cropH = stripH - 30;
    const cropW = Math.min(420, Math.round((crop.width / crop.height) * cropH));
    ctx.drawImage(crop as never, 20, frameH + 15, cropW, cropH);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.strokeRect(20, frameH + 15, cropW, cropH);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText(row.plate || 'NO VALID PLATE', 470, frameH + 50);
    ctx.font = '20px sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(
      `t=${fmt(row.offsetSeconds, 1)}s  conf=${fmt(row.confidence * 100, 0)}%  engine=${row.engine}`,
      470,
      frameH + 85
    );
    ctx.fillText(`candidates=${row.candidates}  ${fmt(row.ms, 0)}ms  ${row.note}`, 470, frameH + 115);
  } else {
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText(`t=${fmt(row.offsetSeconds, 1)}s — no plate region detected`, 20, frameH + 60);
  }

  await writeFile(outPath, await canvas.encode('jpeg', 90));
}

async function main(): Promise<void> {
  const videoPath = process.argv[2] ?? DEFAULT_VIDEO;
  const sampleCount = Number(process.argv[3] ?? 12);
  const outDir = join(process.cwd(), 'uploads', 'anpr', 'bench');
  await mkdir(outDir, { recursive: true });

  console.log('== Slotix AI ANPR benchmark ==');
  console.log(`video:   ${videoPath}`);
  console.log(`samples: ${sampleCount}`);
  console.log('');

  await proveLocalModel();

  const cloud = await probeCloudPlateRecognizer();
  console.log('== Cloud Plate Recognizer ==');
  console.log(`  configured: ${cloud.configured}`);
  console.log(`  message:    ${cloud.message}`);
  console.log('');

  const duration = await probeVideoDuration(videoPath);
  console.log(`== Video ==\n  duration: ${fmt(duration, 2)}s\n`);

  const before = anprMetrics.snapshot();
  const rows: SampleRow[] = [];

  for (let i = 0; i < sampleCount; i++) {
    const offset = (duration * (i + 0.5)) / sampleCount;
    const captured = await captureFrameFromVideo(videoPath, offset);
    if ('error' in captured) {
      console.log(`  #${i} t=${fmt(offset, 1)}s — capture failed: ${captured.error}`);
      continue;
    }

    const frameBuffer = await readFile(captured.framePath);
    const started = Date.now();
    const result = await recognizePlatesInFrame(frameBuffer, 0);
    const ms = Date.now() - started;

    const row: SampleRow = {
      index: i,
      offsetSeconds: offset,
      candidates: result.candidatesDetected,
      plate: result.plate,
      confidence: result.confidence,
      valid: result.valid && Boolean(result.plate),
      rawText: result.rawText,
      engine: result.engine,
      note: result.note,
      ms,
      box: result.box,
      evidencePath: join(
        outDir,
        `bench-${String(i).padStart(2, '0')}-${fmt(offset, 1).replace('.', '_')}s.jpg`
      ),
    };

    await buildContactSheet(frameBuffer, result.cropJpeg, row, row.evidencePath);
    rows.push(row);
    await cleanupFrame(captured.framePath);

    console.log(
      `  #${String(i).padStart(2, '0')} t=${fmt(offset, 5)}s  candidates=${row.candidates}  ` +
        `read="${row.rawText.replace(/\s+/g, ' ').slice(0, 14)}"  ` +
        `plate=${row.plate || '-'}  conf=${fmt(row.confidence * 100, 0)}%  ${fmt(ms, 0)}ms`
    );
  }

  const after = anprMetrics.snapshot();
  const ocrReads = after.localReads - before.localReads;

  const valid = rows.filter((row) => row.valid).length;
  const invalid = rows.length - valid;
  const noCandidate = rows.filter((row) => row.candidates === 0).length;
  const totalMs = rows.reduce((sum, row) => sum + row.ms, 0);
  const avgMs = rows.length ? totalMs / rows.length : 0;

  console.log('\n== Results ==');
  console.log(`  frames analysed:        ${rows.length}`);
  console.log(`  plate region found:     ${rows.length - noCandidate}`);
  console.log(`  no candidate:           ${noCandidate}`);
  console.log(`  validated reads:        ${valid}`);
  console.log(`  rejected / invalid:     ${invalid}`);
  console.log(`  avg frame time:         ${fmt(avgMs, 0)} ms`);
  console.log(`  pipeline throughput:    ${fmt(avgMs > 0 ? 1000 / avgMs : 0, 2)} frames/s`);
  console.log(`  local OCR reads:        ${ocrReads}`);
  console.log(
    `  avg OCR time per read:  ${fmt(after.averageOcrMs, 0)} ms  (${fmt(
      after.averageOcrMs > 0 ? 1000 / after.averageOcrMs : 0,
      2
    )} OCR/s ceiling)`
  );
  console.log(`  recognized (metrics):   ${after.recognizedPlates - before.recognizedPlates}`);
  console.log(`  low confidence (metrics): ${after.lowConfidence - before.lowConfidence}`);
  console.log(`  cloud calls:            ${after.cloudCalls - before.cloudCalls}`);
  console.log('');
  console.log('  Evidence sheets (frame + actual crop + text):');
  for (const row of rows) console.log(`   ${row.evidencePath}`);

  await shutdownOcr();
}

main().catch(async (error) => {
  console.error('Benchmark failed:', error instanceof Error ? error.message : error);
  await shutdownOcr();
  process.exit(1);
});
