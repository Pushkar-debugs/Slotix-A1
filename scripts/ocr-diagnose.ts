import 'dotenv/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  captureFrameFromVideo,
  cleanupFrame,
} from '../src/server/anpr/frameCapture.ts';
import { decodeFrame } from '../src/server/anpr/imageOps.ts';
import {
  binarize,
  contrastStretch,
  cropToGray,
  encodeGrayJpeg,
  otsuThreshold,
  rotateGray,
  toGrayScaled,
  unsharpMask,
  verticalEdgeDensity,
} from '../src/server/anpr/imageOps.ts';
import { detectPlateBoxes } from '../src/server/anpr/plateDetect.ts';
import { recognizeCrop, shutdownOcr } from '../src/server/anpr/ocr.ts';

/**
 * Diagnostic: shows every proposed region for one timestamp and the OCR result
 * for each preprocessing variant. Used to tune ranking and preprocessing with
 * real measurements instead of guesses.
 */
const VIDEO = 'uploads/camera-videos/1796754221317-1796753167656-Traffic_Signal.mp4';

async function main(): Promise<void> {
  const offset = Number(process.argv[2] ?? 94.72);
  const outDir = join(process.cwd(), 'uploads', 'anpr', 'diagnose');
  await mkdir(outDir, { recursive: true });

  const captured = await captureFrameFromVideo(VIDEO, offset);
  if ('error' in captured) throw new Error(captured.error);
  const buffer = await readFile(captured.framePath);
  await cleanupFrame(captured.framePath);

  const frame = await decodeFrame(buffer);
  const work = toGrayScaled(frame, 720);
  const scale = frame.width / work.w;
  const boxes = detectPlateBoxes(frame, { maxBoxes: 12 });

  console.log(`frame ${frame.width}x${frame.height}, working ${work.w}x${work.h}, proposals=${boxes.length}\n`);

  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    const padX = Math.round(box.w * 0.06);
    const padY = Math.round(box.h * 0.14);
    const rect = {
      x: Math.max(0, box.x - padX),
      y: Math.max(0, box.y - padY),
      w: Math.min(frame.width - Math.max(0, box.x - padX), box.w + padX * 2),
      h: Math.min(frame.height - Math.max(0, box.y - padY), box.h + padY * 2),
    };
    const targetH = 96;
    const upscale = Math.min(8, Math.max(1.5, targetH / rect.h));
    const outW = Math.min(1000, Math.max(40, Math.round(rect.w * upscale)));
    const outH = Math.max(24, Math.round(rect.h * upscale));
    const crop = cropToGray(frame, rect, outW, outH);

    const stretched = contrastStretch(crop, 2, 98);
    const sharp = unsharpMask(stretched, 0.9);
    const bin = binarize(sharp, otsuThreshold(sharp));
    const angle = 0;

    const variants: Array<[string, typeof crop]> = [
      ['raw', crop],
      ['sharp', sharp],
      ['binary', bin],
      ['binary-rot', rotateGray(bin, angle)],
    ];

    console.log(
      `#${i} box=${box.x},${box.y} ${box.w}x${box.h} aspect=${box.aspect.toFixed(2)} ` +
        `fill=${box.fillRatio.toFixed(2)} edge=${box.edgeDensity.toFixed(3)} score=${box.score.toFixed(3)} ` +
        `-> crop ${outW}x${outH}`
    );

    const base = join(outDir, `p${String(i).padStart(2, '0')}-${Math.round(box.x)}x${Math.round(box.y)}`);
    await writeFile(`${base}-raw.jpg`, await encodeGrayJpeg(crop, 95));
    await writeFile(`${base}-bin.jpg`, await encodeGrayJpeg(bin, 95));

    for (const [label, image] of variants) {
      const jpeg = await encodeGrayJpeg(image, 95);
      const started = Date.now();
      const read7 = await recognizeCrop(jpeg, '7');
      const read8 = await recognizeCrop(jpeg, '8');
      console.log(
        `    ${label.padEnd(11)} psm7="${read7?.token ?? ''}" conf=${((read7?.confidence ?? 0) * 100).toFixed(0)}%` +
          `  psm8="${read8?.token ?? ''}" conf=${((read8?.confidence ?? 0) * 100).toFixed(0)}%` +
          `  ${Date.now() - started}ms`
      );
    }
    console.log('');
  }

  const edge = verticalEdgeDensity(work, { x: 0, y: 0, w: work.w, h: work.h });
  console.log(`whole-frame edge density reference: ${edge.toFixed(3)}`);
  await shutdownOcr();
}

main().catch(async (error) => {
  console.error('diagnose failed:', error instanceof Error ? error.message : error);
  await shutdownOcr();
  process.exit(1);
});
