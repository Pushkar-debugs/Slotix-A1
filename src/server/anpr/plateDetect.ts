import {
  binarize,
  clearBorder,
  contrastStretch,
  connectedComponents,
  cropToGray,
  decodeFrame,
  encodeGrayJpeg,
  invert,
  otsuThreshold,
  projectionVariance,
  rotateGray,
  toGrayScaled,
  unsharpMask,
  verticalEdgeDensity,
  type DecodedFrame,
  type GrayImage,
  type Rect,
} from './imageOps';

/**
 * Classical number-plate region proposals.
 *
 * A plate is a compact, bright, high-contrast rectangle with a regular column
 * of dark characters. Instead of sending the entire 960x540 frame to Tesseract
 * we locate those rectangles, crop them, and OCR only the crop. This is the
 * single biggest accuracy and speed win available without a CNN detector.
 */
export interface PlateBox {
  /** Coordinates in the *original* frame. */
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  edgeDensity: number;
  fillRatio: number;
  aspect: number;
  mask: 'bright' | 'contrast';
}

export interface CropVariant {
  label: string;
  jpeg: Buffer;
  w: number;
  h: number;
}

export interface DetectOptions {
  workingWidth?: number;
  maxBoxes?: number;
  minEdgeDensity?: number;
}

const DEFAULT_OPTS: Required<DetectOptions> = {
  workingWidth: 720,
  // Generous proposal count: a cheap character-line check re-ranks them anyway.
  maxBoxes: 10,
  minEdgeDensity: 0.045,
};

/**
 * Returns ranked plate candidates in original-frame coordinates.
 * The ranking is edge density (characters) weighted with aspect ratio and
 * rectangle solidity — never with any prior about a particular registration.
 */
export function detectPlateBoxes(
  frame: DecodedFrame,
  options: DetectOptions = {}
): PlateBox[] {
  const opts = { ...DEFAULT_OPTS, ...options };
  const work = scaleToWorkingWidth(frame, opts.workingWidth);
  const scale = frame.width / work.w;

  const fromBright = collectCandidates(work, opts, 'bright');
  const fromContrast = collectCandidates(work, opts, 'contrast');

  // Bright rectangles are the strong signal; the contrast pass only contributes
  // boxes the bright pass missed (dark or backlit plates).
  const merged = [...fromBright];
  for (const candidate of fromContrast) {
    const overlaps = merged.some((existing) => overlapRatio(existing, candidate) > 0.5);
    if (!overlaps) merged.push(candidate);
  }

  return merged
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.maxBoxes)
    .map((box) => ({
      x: Math.max(0, Math.round(box.x * scale)),
      y: Math.max(0, Math.round(box.y * scale)),
      w: Math.max(1, Math.round(box.w * scale)),
      h: Math.max(1, Math.round(box.h * scale)),
      score: box.score,
      edgeDensity: box.edgeDensity,
      fillRatio: box.fillRatio,
      aspect: box.aspect,
      mask: box.mask,
    }));
}

function scaleToWorkingWidth(frame: DecodedFrame, targetWidth: number): GrayImage {
  return toGrayScaled(frame, targetWidth);
}

function collectCandidates(
  work: GrayImage,
  opts: Required<DetectOptions>,
  mask: 'bright' | 'contrast'
): PlateBox[] {
  const otsu = otsuThreshold(work);
  const threshold = mask === 'bright' ? Math.max(150, otsu) : Math.max(70, otsu - 10);

  const bits = new Uint8Array(work.data.length);
  for (let i = 0; i < bits.length; i++) bits[i] = work.data[i] > threshold ? 1 : 0;

  const blobs = connectedComponents(bits, work.w, work.h);
  const minW = Math.max(18, Math.round(work.w * 0.022));
  const maxW = Math.round(work.w * 0.55);
  const results: PlateBox[] = [];

  for (const blob of blobs) {
    const w = blob.x1 - blob.x0 + 1;
    const h = blob.y1 - blob.y0 + 1;
    if (w < minW || w > maxW) continue;
    if (h < 7 || h > work.h * 0.45) continue;

    const aspect = w / h;
    if (aspect < 1.6 || aspect > 6.5) continue;

    const fillRatio = blob.area / (w * h);
    if (fillRatio < 0.45) continue;

    const rect: Rect = { x: blob.x0, y: blob.y0, w, h };
    const edgeDensity = verticalEdgeDensity(work, rect);
    if (edgeDensity < opts.minEdgeDensity) continue;

    const aspectFit = Math.max(0, 1 - Math.abs(aspect - 3.4) / 3.4);
    const edgeScore = Math.min(1, edgeDensity / 0.18);
    const score = 0.55 * edgeScore + 0.3 * aspectFit + 0.15 * Math.min(1, fillRatio);

    results.push({
      x: blob.x0,
      y: blob.y0,
      w,
      h,
      score,
      edgeDensity,
      fillRatio,
      aspect,
      mask,
    });
  }
  return results;
}

function overlapRatio(a: PlateBox, b: PlateBox): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  const intersection = (x1 - x0) * (y1 - y0);
  const smaller = Math.min(a.w * a.h, b.w * b.h);
  return smaller === 0 ? 0 : intersection / smaller;
}

/** Best small rotation for a binary plate line, searched in 1.5 degree steps. */
function estimateDeskew(binary: GrayImage): number {
  let bestAngle = 0;
  let bestVariance = -1;
  for (let angle = -6; angle <= 6; angle += 1.5) {
    const rotated = rotateGray(binary, angle);
    const variance = projectionVariance(rotated);
    if (variance > bestVariance) {
      bestVariance = variance;
      bestAngle = angle;
    }
  }
  return bestAngle;
}

/**
 * Builds the OCR inputs for one candidate: the raw upscaled crop plus
 * contrast-stretched, sharpened, binarised and deskewed variants.
 */
export async function buildCropVariants(
  frame: DecodedFrame,
  box: PlateBox
): Promise<{ rect: Rect; variants: CropVariant[]; preview: Buffer }> {
  const padX = Math.round(box.w * 0.06);
  const padY = Math.round(box.h * 0.14);
  const rect: Rect = {
    x: Math.max(0, box.x - padX),
    y: Math.max(0, box.y - padY),
    w: 0,
    h: 0,
  };
  rect.w = Math.min(frame.width - rect.x, box.w + padX * 2);
  rect.h = Math.min(frame.height - rect.y, box.h + padY * 2);

  // Aim for a ~96 px tall line of text: large enough for the LSTM model,
  // small enough that OCR stays fast on a CPU.
  const targetHeight = 96;
  const scale = Math.min(8, Math.max(1.5, targetHeight / rect.h));
  const outW = Math.min(1000, Math.max(40, Math.round(rect.w * scale)));
  const outH = Math.max(24, Math.round(rect.h * scale));

  const rawCrop = cropToGray(frame, rect, outW, outH);
  if (rawCrop.w < 16 || rawCrop.h < 8) return { rect, variants: [], preview: Buffer.alloc(0) };

  const preview = await encodeGrayJpeg(rawCrop, 92);
  const stretched = contrastStretch(rawCrop, 2, 98);
  const sharpened = unsharpMask(stretched, 0.9);
  // Clamp the threshold: a crop that is mostly white plate can push Otsu so
  // high that the binarised image comes out solid black.
  const threshold = Math.min(190, Math.max(90, otsuThreshold(sharpened)));
  const binary = clearBorder(binarize(sharpened, threshold), 2, 255);
  const inverted = invert(binary);

  const angle = estimateDeskew(binary);
  const variants: CropVariant[] = [];

  const push = async (label: string, image: GrayImage, deskew = true) => {
    const rotated = deskew && angle !== 0 ? rotateGray(image, angle) : image;
    variants.push({
      label,
      jpeg: await encodeGrayJpeg(rotated, 92),
      w: rotated.w,
      h: rotated.h,
    });
  };

  // Order matters: the unmodified upscaled crop is usually the most faithful
  // input, then the contrast-stretched greyscale, then the hard binarisation.
  // The earlier order binarised first and lost the leading characters.
  await push('raw', rawCrop, false);
  await push('gray', sharpened, false);
  await push('binary', binary);
  // White-on-black plates are common on commercial vehicles; only spend an OCR
  // pass on the inverted variant when the crop is dark overall.
  if (meanValue(rawCrop) < 110) await push('inverted', inverted);

  return { rect, variants, preview };
}

function meanValue(gray: GrayImage): number {
  let sum = 0;
  for (let i = 0; i < gray.data.length; i++) sum += gray.data[i];
  return sum / gray.data.length;
}

/** A proposal plus the score of how much it actually looks like a plate line. */
export interface ScoredPlateBox extends PlateBox {
  charScore: number;
  combined: number;
}

/**
 * Scores a crop by how much it looks like a single line of characters.
 *
 * This is what separates a number plate from a bright tree or sky patch: a
 * plate yields 6-12 dark blobs of similar height, vertically aligned, inside a
 * solid light rectangle. Leaves yield blobs of wildly varying size.
 */
export function characterLineScore(crop: GrayImage): number {
  if (crop.w < 20 || crop.h < 10) return 0;
  const threshold = Math.min(otsuThreshold(crop), 200);

  const bits = new Uint8Array(crop.data.length);
  for (let i = 0; i < bits.length; i++) bits[i] = crop.data[i] < threshold ? 1 : 0;

  const blobs = connectedComponents(bits, crop.w, crop.h, 600);
  const characters = blobs.filter((blob) => {
    const w = blob.x1 - blob.x0 + 1;
    const h = blob.y1 - blob.y0 + 1;
    // Discard the plate's own frame: it is a thin component hugging the border.
    if (w > crop.w * 0.9 || h > crop.h * 0.9) return false;
    if (blob.x0 <= 1 || blob.y0 <= 1) return false;
    if (blob.x1 >= crop.w - 2 || blob.y1 >= crop.h - 2) return false;
    if (h < crop.h * 0.25 || h > crop.h * 0.92) return false;
    if (w > crop.w * 0.28 || w < 1) return false;
    return blob.area >= 5;
  });

  const count = characters.length;
  if (count < 4) return 0;
  if (count > 14) return Math.max(0, 0.35 - (count - 14) * 0.05);

  const heights = characters.map((blob) => blob.y1 - blob.y0 + 1);
  const meanHeight = heights.reduce((sum, value) => sum + value, 0) / count;
  const heightCv =
    Math.sqrt(heights.reduce((sum, value) => sum + (value - meanHeight) ** 2, 0) / count) /
    Math.max(1, meanHeight);

  const centers = characters.map((blob) => (blob.y0 + blob.y1) / 2);
  const meanCenter = centers.reduce((sum, value) => sum + value, 0) / count;
  const centerSpread =
    Math.sqrt(centers.reduce((sum, value) => sum + (value - meanCenter) ** 2, 0) / count) / crop.h;

  const ink = characters.reduce((sum, blob) => sum + blob.area, 0) / (crop.w * crop.h);
  const inkFit = ink < 0.05 ? ink / 0.05 : ink > 0.5 ? Math.max(0, 1 - (ink - 0.5) / 0.4) : 1;
  const countFit = count >= 6 && count <= 12 ? 1 : count >= 5 || count === 13 ? 0.7 : 0.4;

  return (
    0.35 * Math.max(0, 1 - heightCv / 0.35) +
    0.3 * Math.max(0, 1 - centerSpread / 0.18) +
    0.2 * inkFit +
    0.15 * countFit
  );
}

/**
 * Trims a loose proposal down to the band of text inside it.
 *
 * A bright component often includes the bumper or body panel around the plate,
 * which drags the crop to a ~2.3 aspect ratio and makes Tesseract read the panel
 * as characters. Projecting the ink profile recovers the real plate rectangle.
 */
export function refinePlateBox(frame: DecodedFrame, box: PlateBox): Rect {
  const outH = 64;
  const outW = Math.max(40, Math.min(420, Math.round((box.w / box.h) * outH)));
  const crop = cropToGray(frame, { x: box.x, y: box.y, w: box.w, h: box.h }, outW, outH);
  const threshold = Math.min(200, otsuThreshold(crop));

  const rowInk = new Float32Array(crop.h);
  const colInk = new Float32Array(crop.w);
  for (let y = 0; y < crop.h; y++) {
    for (let x = 0; x < crop.w; x++) {
      if (crop.data[y * crop.w + x] < threshold) {
        rowInk[y]++;
        colInk[x]++;
      }
    }
  }

  const band = (profile: Float32Array, minShare: number) => {
    let max = 0;
    for (let i = 0; i < profile.length; i++) if (profile[i] > max) max = profile[i];
    if (max <= 0) return null;
    const cutoff = max * minShare;
    let start = -1;
    let end = -1;
    for (let i = 0; i < profile.length; i++) {
      if (profile[i] >= cutoff) {
        if (start < 0) start = i;
        end = i;
      }
    }
    return start >= 0 && end > start ? { start, end } : null;
  };

  const rows = band(rowInk, 0.3);
  const cols = band(colInk, 0.15);

  const scaleX = box.w / crop.w;
  const scaleY = box.h / crop.h;

  let x0 = box.x;
  let y0 = box.y;
  let w = box.w;
  let h = box.h;

  if (rows) {
    const bandHeight = (rows.end - rows.start + 1) * scaleY;
    // Only trust the trim when it leaves a plate-like band, not a sliver.
    if (bandHeight >= box.h * 0.3 && bandHeight <= box.h * 0.98) {
      const pad = bandHeight * 0.12;
      y0 = Math.max(0, box.y + rows.start * scaleY - pad);
      h = Math.min(frame.height - y0, bandHeight + pad * 2);
    }
  }
  if (cols) {
    const bandWidth = (cols.end - cols.start + 1) * scaleX;
    if (bandWidth >= box.w * 0.5 && bandWidth <= box.w * 0.99) {
      const pad = bandWidth * 0.02;
      x0 = Math.max(0, box.x + cols.start * scaleX - pad);
      w = Math.min(frame.width - x0, bandWidth + pad * 2);
    }
  }

  const aspect = w / Math.max(1, h);
  if (aspect < 1.8 || aspect > 6) return { x: box.x, y: box.y, w: box.w, h: box.h };
  return { x: Math.round(x0), y: Math.round(y0), w: Math.round(w), h: Math.round(h) };
}

/**
 * Re-ranks plate proposals by how plate-like the pixels actually are.
 * Cheap: each candidate is examined at ~48 px height, not at OCR resolution.
 */
export function rankPlateCandidates(
  frame: DecodedFrame,
  boxes: PlateBox[]
): ScoredPlateBox[] {
  const scored: ScoredPlateBox[] = [];
  for (const box of boxes) {
    const refined = refinePlateBox(frame, box);
    const outH = 48;
    const outW = Math.max(40, Math.min(320, Math.round((refined.w / refined.h) * outH)));
    const crop = cropToGray(frame, refined, outW, outH);
    const charScore = characterLineScore(crop);
    scored.push({
      ...box,
      x: refined.x,
      y: refined.y,
      w: refined.w,
      h: refined.h,
      aspect: refined.w / Math.max(1, refined.h),
      charScore,
      combined: 0.75 * charScore + 0.25 * box.score,
    });
  }
  return scored.sort((a, b) => b.combined - a.combined);
}

/** Convenience wrapper used by benchmarks and ad-hoc diagnostics. */
export async function detectFromJpeg(
  buffer: Buffer,
  options: DetectOptions = {}
): Promise<{ frame: DecodedFrame; boxes: PlateBox[] }> {
  const frame = await decodeFrame(buffer);
  return { frame, boxes: detectPlateBoxes(frame, options) };
}
