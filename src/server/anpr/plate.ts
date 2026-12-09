/**
 * Indian number-plate normalization, validation and multi-observation
 * aggregation for the ANPR pipeline.
 *
 * Design rules:
 *  - OCR output is never trusted as-is; characters are normalized first.
 *  - A single OCR read is never auto-accepted, even at high confidence.
 *  - Repeated inconsistent reads force manual review instead of guessing.
 */

export interface PlateObservation {
  plate: string;
  confidence: number;
  timestamp: number;
}

export type PlateAggregateStatus = 'accepted' | 'review' | 'rejected';
export interface PlateAggregate {
  status: PlateAggregateStatus;
  plate: string;
  /** Blended agreement score: mostly repeatability, partly raw OCR confidence. */
  confidence: number;
  votes: number;
  /** Share of usable reads that agreed on this plate (0..1). */
  repeatability: number;
  /** Mean Tesseract confidence of the agreeing reads (reported, not trusted). */
  ocrConfidence: number;
  reason: string;
}

/** Confidence needed to accept a plate automatically (with enough votes). */
export const AUTO_ACCEPT_CONFIDENCE = 0.85;
/** Below this, the read is discarded entirely. */
export const MIN_REVIEW_CONFIDENCE = 0.6;
/** Independent reads required before a plate can be auto-accepted. */
export const MIN_OBSERVATIONS = 2;

/**
 * State / union-territory codes used at the start of an Indian registration.
 * A format-valid read that starts with anything else (for example `OL`, a
 * common misread of `DL`) is a misread, not a plate, so it must not be saved.
 */
const STATE_CODES = new Set([
  'AN', 'AP', 'AR', 'AS', 'BR', 'CG', 'CH', 'DD', 'DL', 'DN', 'GA', 'GJ',
  'HP', 'HR', 'JH', 'JK', 'KA', 'KL', 'LA', 'LD', 'MH', 'ML', 'MN', 'MP',
  'MZ', 'NL', 'OD', 'OR', 'PB', 'PY', 'RJ', 'SK', 'TG', 'TN', 'TR', 'TS',
  'UK', 'UP', 'WB',
]);

/** True when the first two characters are a real Indian state/UT code. */
export function hasValidStateCode(plate: string): boolean {
  return STATE_CODES.has(normalizePlate(plate).slice(0, 2));
}

const OCR_CONFUSIONS: Record<string, string> = {
  O: '0',
  Q: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  B: '8',
  G: '6',
};

/** Uppercase, strip everything except A-Z and 0-9. */
export function normalizePlate(raw: string): string {
  return (raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

/**
 * A quick shape check used as a first pass before the full Indian-format
 * validation. This keeps a clean moving-plate read from being dropped just
 * because the OCR model returned it in a non-standard order.
 */
export function looksPlateShaped(raw: string): boolean {
  const normalized = normalizePlate(raw);
  return /^[A-Z0-9]{6,12}$/.test(normalized);
}

/** Validates the common Indian registration formats: standard and BH series. */
export function validateIndianPlate(raw: string): {
  valid: boolean;
  normalized: string;
  format: 'standard' | 'bh_series' | 'unknown';
} {
  const normalized = normalizePlate(raw);
  if (/^\d{2}BH\d{4}[A-Z]{1,2}$/.test(normalized)) {
    return { valid: true, normalized, format: 'bh_series' };
  }
  if (/^[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{1,4}$/.test(normalized)) {
    return { valid: true, normalized, format: 'standard' };
  }
  return { valid: false, normalized, format: 'unknown' };
}

/** Attempt to repair a near-miss read using fixed-position templates only. */
export function repairIndianPlate(raw: string): string | null {
  const normalized = normalizePlate(raw);
  if (validateIndianPlate(normalized).valid) return normalized;
  if (normalized.length !== 9 && normalized.length !== 10) return null;

  const templates =
    normalized.length === 10
      ? [{ letters: 2, rto: 2, series: 2, number: 4 }]
      : [
          { letters: 2, rto: 2, series: 1, number: 4 },
          { letters: 2, rto: 1, series: 2, number: 4 },
        ];

  const toDigit = (value: string): string | null => {
    const mapped = value.replace(/[A-Z]/g, (c) => OCR_CONFUSIONS[c] ?? c);
    return /^\d+$/.test(mapped) ? mapped : null;
  };
  const toLetter = (value: string): string | null => {
    const mapped = value.replace(/[0-9]/g, (c) => {
      const found = Object.entries(OCR_CONFUSIONS).find(([, digit]) => digit === c);
      return found ? found[0] : c;
    });
    return /^[A-Z]+$/.test(mapped) ? mapped : null;
  };

  for (const template of templates) {
    const state = template.letters;
    const letters = normalized.slice(0, state);
    const rto = normalized.slice(state, state + template.rto);
    const series = normalized.slice(state + template.rto, state + template.rto + template.series);
    const number = normalized.slice(state + template.rto + template.series);

    const parts = [toLetter(letters), toDigit(rto), toLetter(series), toDigit(number)];
    if (parts.some((part) => part === null)) continue;

    const candidate = parts.join('');
    if (candidate.length !== normalized.length) continue;

    let diff = 0;
    for (let i = 0; i < candidate.length; i++) if (candidate[i] !== normalized[i]) diff++;
    if (diff > 2) continue;

    if (validateIndianPlate(candidate).valid) return candidate;
  }

  return null;
}

function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return Number.MAX_SAFE_INTEGER;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  return diff;
}

/** Per-position majority across agreeing reads. */
function consensusPlate(reads: Array<{ plate: string; confidence: number }>): {
  plate: string;
  tiedPositions: number;
} {
  const length = reads[0]?.plate.length ?? 0;
  if (reads.length <= 1) return { plate: reads[0]?.plate ?? '', tiedPositions: 0 };

  const sorted = [...reads].sort((a, b) => b.confidence - a.confidence);
  let plate = '';
  let tiedPositions = 0;
  for (let i = 0; i < length; i++) {
    const counts = new Map<string, number>();
    for (const read of sorted) {
      const char = read.plate[i];
      if (char) counts.set(char, (counts.get(char) ?? 0) + 1);
    }
    let winner = sorted[0]?.plate[i] ?? '';
    let bestCount = 0;
    for (const read of sorted) {
      const char = read.plate[i];
      const count = counts.get(char) ?? 0;
      if (count > bestCount) {
        bestCount = count;
        winner = char;
      }
    }
    let topVotes = 0;
    for (const count of counts.values()) if (count === bestCount) topVotes++;
    if (topVotes > 1) tiedPositions++;
    plate += winner;
  }
  return { plate, tiedPositions };
}

/** Combines repeated OCR observations of the same tracked vehicle. */
export function aggregateObservations(
  observations: PlateObservation[],
  options: {
    minObservations?: number;
    minVotes?: number;
    autoAcceptConfidence?: number;
    isVideo?: boolean;
  } = {}
): PlateAggregate {
  const isVideo = options.isVideo === true;
  const minObservations = options.minVotes ?? options.minObservations ?? MIN_OBSERVATIONS;
  const autoAcceptConfidence =
    options.autoAcceptConfidence ?? (isVideo ? 0.6 : AUTO_ACCEPT_CONFIDENCE);

  const usable = observations
    .map((obs) => ({
      ...obs,
      normalized: repairIndianPlate(obs.plate) ?? normalizePlate(obs.plate),
    }))
    .filter((obs) => obs.normalized.length >= 6);

  if (usable.length === 0) {
    return {
      status: 'rejected',
      plate: '',
      confidence: 0,
      votes: 0,
      repeatability: 0,
      ocrConfidence: 0,
      reason: 'No plate-shaped read was produced for this vehicle.',
    };
  }

  const clusters: Array<Array<{ plate: string; confidence: number }>> = [];
  for (const obs of usable) {
    let target = clusters.find((cluster) =>
      cluster.some(
        (read) =>
          read.plate.length === obs.normalized.length &&
          hammingDistance(read.plate, obs.normalized) <= 1
      )
    );
    if (!target) {
      target = [];
      clusters.push(target);
    }
    target.push({ plate: obs.normalized, confidence: obs.confidence });
  }

  const ranked = clusters
    .map((reads) => {
      const consensus = consensusPlate(reads);
      return {
        plate: consensus.plate,
        tiedPositions: consensus.tiedPositions,
        votes: reads.length,
        confidence: reads.reduce((sum, read) => sum + read.confidence, 0) / reads.length,
      };
    })
    .sort((a, b) => b.votes - a.votes || b.confidence - a.confidence);

  const best = ranked[0];
  const validity = validateIndianPlate(best.plate);
  const repeatability = best.votes / usable.length;
  const confidence = 0.7 * repeatability + 0.3 * best.confidence;

  if (best.votes < minObservations) {
    return {
      status: 'review',
      plate: best.plate,
      confidence,
      votes: best.votes,
      repeatability,
      ocrConfidence: best.confidence,
      reason: `Only ${best.votes} of ${minObservations} required consistent reads.`,
    };
  }

  if (!validity.valid) {
    return {
      status: 'review',
      plate: best.plate,
      confidence,
      votes: best.votes,
      repeatability,
      ocrConfidence: best.confidence,
      reason: 'Plate does not match a valid Indian registration format.',
    };
  }

  if (best.plate.slice(0, 2) !== 'BH' && !hasValidStateCode(best.plate)) {
    return {
      status: 'review',
      plate: best.plate,
      confidence,
      votes: best.votes,
      repeatability,
      ocrConfidence: best.confidence,
      reason: `State code "${best.plate.slice(0, 2)}" is not an Indian registration ` +
        `state code; the read is treated as a misread, not a plate.`,
    };
  }

  if (best.tiedPositions > 0) {
    return {
      status: 'review',
      plate: best.plate,
      confidence,
      votes: best.votes,
      repeatability,
      ocrConfidence: best.confidence,
      reason: `Reads received equal votes for ${best.tiedPositions} character ` +
        `position(s) of ${best.plate}; a human must confirm.`,
    };
  }

  const runnerUp = ranked[1];
  if (runnerUp && runnerUp.votes === best.votes && runnerUp.plate !== best.plate) {
    return {
      status: 'review',
      plate: best.plate,
      confidence,
      votes: best.votes,
      repeatability,
      ocrConfidence: best.confidence,
      reason: 'Conflicting plates received equal votes.',
    };
  }

  if (runnerUp && runnerUp.votes >= best.votes * 0.7 && runnerUp.plate !== best.plate) {
    return {
      status: 'review',
      plate: best.plate,
      confidence,
      votes: best.votes,
      repeatability,
      ocrConfidence: best.confidence,
      reason: `A competing read (${runnerUp.plate}) was nearly as frequent; review required.`,
    };
  }

  if (confidence < autoAcceptConfidence) {
    return {
      status: 'review',
      plate: best.plate,
      confidence,
      votes: best.votes,
      repeatability,
      ocrConfidence: best.confidence,
      reason: `Agreement ${(repeatability * 100).toFixed(0)}% (${best.votes}/${usable.length} reads) ` +
        `with mean OCR confidence ${(best.confidence * 100).toFixed(0)}% is below the ` +
        `${(autoAcceptConfidence * 100).toFixed(0)}% auto-accept threshold.`,
    };
  }

  return {
    status: 'accepted',
    plate: best.plate,
    confidence,
    votes: best.votes,
    repeatability,
    ocrConfidence: best.confidence,
    reason:
      `${best.votes}/${usable.length} reads agreed (${(repeatability * 100).toFixed(0)}%), ` +
      `mean OCR confidence ${(best.confidence * 100).toFixed(0)}%.`,
  };
}
