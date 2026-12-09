/**
 * Minimal spatial tracker for ANPR observations.
 *
 * Multi-frame voting is only meaningful if the votes come from the *same*
 * vehicle. Without a track id, two different cars in a 6-second window would
 * be merged into one vote pool and could produce a plausible-looking but wrong
 * plate. This tracker keeps one box per vehicle and expires it quickly.
 *
 * A plain IoU match fails on this footage: a plate box grows and shifts by
 * roughly half its own size between two samples 200 ms apart, so IoU drops
 * below 0.2 and every frame became a new "vehicle", which is why multi-frame
 * agreement never fired. Matching therefore uses the predicted centre
 * (constant-velocity) together with a size-ratio check, and falls back to IoU
 * only when the geometry agrees.
 */
export interface TrackBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Track {
  id: string;
  box: TrackBox;
  lastSeen: number;
  hits: number;
  /** Centre velocity in pixels per millisecond. */
  vx: number;
  vy: number;
}

const tracks = new Map<string, Track[]>();
let counter = 0;

const MAX_AGE_MS = Math.max(2_000, Number(process.env.ANPR_TRACK_MAX_AGE_MS) || 8_000);
const MIN_IOU = Number(process.env.ANPR_TRACK_MIN_IOU) || 0.2;
/** Max distance between the predicted and observed centre, in box diagonals. */
const MAX_CENTRE_SHIFT = Number(process.env.ANPR_TRACK_MAX_SHIFT) || 1.0;
/** Allowed width change between samples (car approaching / moving away). */
const MIN_SCALE = 0.45;
const MAX_SCALE = 2.2;

function iou(a: TrackBox, b: TrackBox): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  const intersection = (x1 - x0) * (y1 - y0);
  const union = a.w * a.h + b.w * b.h - intersection;
  return union <= 0 ? 0 : intersection / union;
}

function centre(box: TrackBox): { cx: number; cy: number } {
  return { cx: box.x + box.w / 2, cy: box.y + box.h / 2 };
}

/**
 * Returns a stable track id for a plate box. Consecutive detections of the same
 * plate keep one id; a new vehicle gets a new id.
 */
export function assignTrack(cameraId: number, box: TrackBox): { trackId: string; hits: number } {
  const key = String(cameraId);
  const now = Date.now();
  const list = (tracks.get(key) ?? []).filter((track) => now - track.lastSeen <= MAX_AGE_MS);
  const observed = centre(box);

  let best: Track | null = null;
  let bestScore = 0;
  for (const track of list) {
    const dt = Math.max(1, now - track.lastSeen);
    const previous = centre(track.box);
    const predicted = { cx: previous.cx + track.vx * dt, cy: previous.cy + track.vy * dt };
    const diagonal = Math.hypot(track.box.w, track.box.h);
    const shift = Math.hypot(observed.cx - predicted.cx, observed.cy - predicted.cy) / diagonal;
    const scale = box.w / Math.max(1, track.box.w);
    const sizeOk = scale >= MIN_SCALE && scale <= MAX_SCALE;
    const overlap = iou(track.box, box);
    const geometryOk = sizeOk && shift <= MAX_CENTRE_SHIFT;

    let score = 0;
    if (overlap >= MIN_IOU && sizeOk) score = 1 + overlap;
    else if (geometryOk) score = Math.max(0, 1 - shift / MAX_CENTRE_SHIFT);

    if (score > bestScore) {
      bestScore = score;
      best = track;
    }
  }

  if (best && bestScore > 0) {
    const dt = Math.max(1, now - best.lastSeen);
    const previous = centre(best.box);
    const observedVx = (observed.cx - previous.cx) / dt;
    const observedVy = (observed.cy - previous.cy) / dt;
    // Smooth the velocity so one bad box cannot throw the prediction off.
    best.vx = best.hits > 1 ? 0.5 * best.vx + 0.5 * observedVx : observedVx;
    best.vy = best.hits > 1 ? 0.5 * best.vy + 0.5 * observedVy : observedVy;
    best.box = box;
    best.lastSeen = now;
    best.hits += 1;
    tracks.set(key, list);
    return { trackId: best.id, hits: best.hits };
  }

  counter += 1;
  const created: Track = {
    id: `${cameraId}-${counter}`,
    box,
    lastSeen: now,
    hits: 1,
    vx: 0,
    vy: 0,
  };
  list.push(created);
  tracks.set(key, list);
  return { trackId: created.id, hits: 1 };
}

export function resetTracks(cameraId: number): void {
  tracks.delete(String(cameraId));
}
