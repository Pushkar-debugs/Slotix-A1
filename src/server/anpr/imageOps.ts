import { createCanvas, loadImage } from '@napi-rs/canvas';

/**
 * Pixel-level helpers for the ANPR pipeline.
 *
 * Everything here runs in pure JavaScript on top of @napi-rs/canvas so the
 * pipeline works on a CPU-only machine without OpenCV, Python or a GPU. All
 * functions operate on 8-bit grayscale buffers; there is no hidden resampling
 * or fabricated data.
 */
export interface GrayImage {
  w: number;
  h: number;
  data: Uint8Array;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DecodedFrame {
  image: Awaited<ReturnType<typeof loadImage>>;
  width: number;
  height: number;
}

/** Decodes a JPEG buffer once; the decoded image is reused for every crop. */
export async function decodeFrame(buffer: Buffer): Promise<DecodedFrame> {
  const image = await loadImage(buffer);
  return { image, width: image.width, height: image.height };
}

function toGrayFromImageData(pixels: Uint8ClampedArray): Uint8Array {
  const count = pixels.length / 4;
  const gray = new Uint8Array(count);
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    gray[i] = (pixels[p] * 299 + pixels[p + 1] * 587 + pixels[p + 2] * 114) / 1000;
  }
  return gray;
}

/** Scales the full frame down to `targetWidth` and returns grayscale pixels. */
export function toGrayScaled(frame: DecodedFrame, targetWidth: number): GrayImage {
  const scale = Math.min(1, targetWidth / frame.width);
  const w = Math.max(1, Math.round(frame.width * scale));
  const h = Math.max(1, Math.round(frame.height * scale));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(frame.image as never, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  return { w, h, data: toGrayFromImageData(pixels) };
}

/** Draws one region at an explicit output size and returns grayscale pixels. */
export function cropToGray(
  frame: DecodedFrame,
  rect: Rect,
  outWidth: number,
  outHeight: number
): GrayImage {
  const w = Math.max(1, Math.round(outWidth));
  const h = Math.max(1, Math.round(outHeight));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    frame.image as never,
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    0,
    0,
    w,
    h
  );
  const pixels = ctx.getImageData(0, 0, w, h).data;
  return { w, h, data: toGrayFromImageData(pixels) };
}

/** Encodes a grayscale buffer as a JPEG the operator can actually inspect. */
export async function encodeGrayJpeg(gray: GrayImage, quality = 92): Promise<Buffer> {
  const canvas = createCanvas(gray.w, gray.h);
  const ctx = canvas.getContext('2d');
  const imageData = ctx.createImageData(gray.w, gray.h);
  for (let i = 0, p = 0; i < gray.data.length; i++, p += 4) {
    const value = gray.data[i];
    imageData.data[p] = value;
    imageData.data[p + 1] = value;
    imageData.data[p + 2] = value;
    imageData.data[p + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas.encode('jpeg', quality);
}

/** Otsu's method: the threshold that maximises between-class variance. */
export function otsuThreshold(gray: GrayImage): number {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < gray.data.length; i++) histogram[gray.data[i]]++;

  const total = gray.data.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * histogram[i];

  let sumBackground = 0;
  let weightBackground = 0;
  let best = 0;
  let bestVariance = -1;

  for (let t = 0; t < 256; t++) {
    weightBackground += histogram[t];
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;

    sumBackground += t * histogram[t];
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const variance =
      weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;

    if (variance > bestVariance) {
      bestVariance = variance;
      best = t;
    }
  }
  return best;
}

/** Separable 3x3 box blur, used as the low-pass stage of the unsharp mask. */
export function boxBlur(gray: GrayImage): GrayImage {
  const { w, h, data } = gray;
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x < w - 1 ? x + 1 : w - 1;
      tmp[row + x] = (data[row + x0] + data[row + x] + data[row + x1]) / 3;
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y < h - 1 ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      out[y * w + x] = (tmp[y0 * w + x] + tmp[y * w + x] + tmp[y1 * w + x]) / 3;
    }
  }
  return { w, h, data: out };
}

/** Unsharp mask: recovers character edges in a small, soft plate crop. */
export function unsharpMask(gray: GrayImage, amount = 0.8): GrayImage {
  const blurred = boxBlur(boxBlur(gray));
  const out = new Uint8Array(gray.data.length);
  for (let i = 0; i < out.length; i++) {
    const value = gray.data[i] + amount * (gray.data[i] - blurred.data[i]);
    out[i] = value < 0 ? 0 : value > 255 ? 255 : value;
  }
  return { w: gray.w, h: gray.h, data: out };
}

/**
 * Percentile contrast stretch. A plate crop is often underexposed or hazy;
 * stretching the 2nd..98th percentile range before thresholding makes the
 * characters separable without inventing detail.
 */
export function contrastStretch(gray: GrayImage, lowPercentile = 2, highPercentile = 98): GrayImage {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < gray.data.length; i++) histogram[gray.data[i]]++;

  const total = gray.data.length;
  const lowCount = (total * lowPercentile) / 100;
  const highCount = (total * highPercentile) / 100;

  let cumulative = 0;
  let low = 0;
  let high = 255;
  for (let i = 0; i < 256; i++) {
    cumulative += histogram[i];
    if (cumulative >= lowCount) {
      low = i;
      break;
    }
  }
  cumulative = 0;
  for (let i = 0; i < 256; i++) {
    cumulative += histogram[i];
    if (cumulative >= highCount) {
      high = i;
      break;
    }
  }
  if (high <= low) return { w: gray.w, h: gray.h, data: new Uint8Array(gray.data) };

  const scale = 255 / (high - low);
  const out = new Uint8Array(gray.data.length);
  for (let i = 0; i < out.length; i++) {
    const value = (gray.data[i] - low) * scale;
    out[i] = value < 0 ? 0 : value > 255 ? 255 : value;
  }
  return { w: gray.w, h: gray.h, data: out };
}

/** Hard threshold to pure black/white (dark text on a light background). */
export function binarize(gray: GrayImage, threshold: number): GrayImage {
  const out = new Uint8Array(gray.data.length);
  for (let i = 0; i < out.length; i++) out[i] = gray.data[i] > threshold ? 255 : 0;
  return { w: gray.w, h: gray.h, data: out };
}

/**
 * Paints a margin to a flat value.
 * A plate crop often includes a sliver of the mounting frame or bumper; those
 * dark lines confuse line segmentation, so they are removed rather than OCR'd.
 */
export function clearBorder(gray: GrayImage, pixels: number, value = 255): GrayImage {
  const out = new Uint8Array(gray.data);
  const px = Math.max(0, Math.min(pixels, Math.floor(Math.min(gray.w, gray.h) / 4)));
  for (let y = 0; y < gray.h; y++) {
    for (let x = 0; x < gray.w; x++) {
      if (x < px || y < px || x >= gray.w - px || y >= gray.h - px) {
        out[y * gray.w + x] = value;
      }
    }
  }
  return { w: gray.w, h: gray.h, data: out };
}

export function invert(gray: GrayImage): GrayImage {
  const out = new Uint8Array(gray.data.length);
  for (let i = 0; i < out.length; i++) out[i] = 255 - gray.data[i];
  return { w: gray.w, h: gray.h, data: out };
}

/**
 * Rotates a grayscale image by `degrees` (bilinear-free nearest sampling).
 * Small camera angles are the most common reason a plate line fails OCR, so a
 * cheap rotation is worth trying before giving up on a candidate.
 */
export function rotateGray(gray: GrayImage, degrees: number): GrayImage {
  if (Math.abs(degrees) < 0.5) return gray;
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  const w = gray.w;
  const h = gray.h;
  const outW = Math.round(Math.abs(w * cos) + Math.abs(h * sin));
  const outH = Math.round(Math.abs(w * sin) + Math.abs(h * cos));
  const out = new Uint8Array(outW * outH);

  const cx = w / 2;
  const cy = h / 2;
  const outCx = outW / 2;
  const outCy = outH / 2;

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const dx = x - outCx;
      const dy = y - outCy;
      const sx = Math.round(dx * cos + dy * sin + cx);
      const sy = Math.round(-dx * sin + dy * cos + cy);
      if (sx >= 0 && sx < w && sy >= 0 && sy < h) {
        out[y * outW + x] = gray.data[sy * w + sx];
      } else {
        out[y * outW + x] = 255;
      }
    }
  }
  return { w: outW, h: outH, data: out };
}

/**
 * Variance of the horizontal projection profile. Characters form regular dark
 * columns, so the rotation with the highest variance aligns the text line.
 */
export function projectionVariance(gray: GrayImage, threshold = 128): number {
  const profile = new Float64Array(gray.w);
  for (let y = 0; y < gray.h; y++) {
    const row = y * gray.w;
    for (let x = 0; x < gray.w; x++) {
      if (gray.data[row + x] < threshold) profile[x]++;
    }
  }
  let mean = 0;
  for (let x = 0; x < gray.w; x++) mean += profile[x];
  mean /= gray.w;
  let variance = 0;
  for (let x = 0; x < gray.w; x++) variance += (profile[x] - mean) ** 2;
  return variance / gray.w;
}

export interface Blob {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  area: number;
}

/**
 * 4-connected component labelling over a binary mask using an explicit stack.
 * Bounded so a pathological frame can never stall the scan loop.
 */
export function connectedComponents(
  mask: Uint8Array,
  w: number,
  h: number,
  maxBlobs = 4000
): Blob[] {
  const visited = new Uint8Array(w * h);
  const blobs: Blob[] = [];
  const stack = new Int32Array(w * h);

  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || visited[start]) continue;

    let top = 0;
    stack[top++] = start;
    visited[start] = 1;

    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    let area = 0;

    while (top > 0) {
      const index = stack[--top];
      const x = index % w;
      const y = (index - x) / w;
      area++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;

      if (x > 0) {
        const p = index - 1;
        if (mask[p] && !visited[p]) {
          visited[p] = 1;
          stack[top++] = p;
        }
      }
      if (x < w - 1) {
        const p = index + 1;
        if (mask[p] && !visited[p]) {
          visited[p] = 1;
          stack[top++] = p;
        }
      }
      if (y > 0) {
        const p = index - w;
        if (mask[p] && !visited[p]) {
          visited[p] = 1;
          stack[top++] = p;
        }
      }
      if (y < h - 1) {
        const p = index + w;
        if (mask[p] && !visited[p]) {
          visited[p] = 1;
          stack[top++] = p;
        }
      }
    }

    blobs.push({ x0, y0, x1, y1, area });
    if (blobs.length >= maxBlobs) break;
  }
  return blobs;
}

/** Fraction of pixels inside a box that show a strong vertical gradient. */
export function verticalEdgeDensity(gray: GrayImage, rect: Rect, minDelta = 38): number {
  const x0 = Math.max(1, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(gray.w - 2, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(gray.h - 1, Math.ceil(rect.y + rect.h));
  if (x1 <= x0 || y1 <= y0) return 0;

  let edges = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * gray.w;
    for (let x = x0; x < x1; x++) {
      const delta = gray.data[row + x + 1] - gray.data[row + x - 1];
      if (delta > minDelta || delta < -minDelta) edges++;
      total++;
    }
  }
  return total === 0 ? 0 : edges / total;
}
