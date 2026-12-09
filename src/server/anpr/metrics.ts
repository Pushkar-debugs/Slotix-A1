/**
 * Runtime ANPR metrics.
 *
 * Every number here is measured from real work inside this process. Nothing is
 * derived from configuration, so the dashboard can show "sampled" and
 * "processed" rates that legitimately differ from the configured playback FPS.
 */
export interface AnprMetricsSnapshot {
  startedAt: string;
  uptimeSeconds: number;
  framesSampled: number;
  framesProcessed: number;
  framesDropped: number;
  /** Frames sampled per second since start (real measurement). */
  sampleFps: number;
  /** Frames fully processed by the OCR pipeline per second. */
  processFps: number;
  /** 1 / average OCR time — the ceiling of what this CPU can do. */
  ocrFps: number;
  averageFrameMs: number;
  averageOcrMs: number;
  cloudCalls: number;
  cloudSuccess: number;
  localReads: number;
  /** Reads whose text matched a valid Indian format. */
  recognizedPlates: number;
  /** Reads produced text that did not validate — reported, never accepted. */
  lowConfidence: number;
  /** Frames where no plate region candidate was found at all. */
  noCandidateFrames: number;
  queueDepth: number;
  maxQueueDepth: number;
  activeCameras: number;
}

interface Counters {
  startedAt: number;
  framesSampled: number;
  framesProcessed: number;
  framesDropped: number;
  totalFrameMs: number;
  totalOcrMs: number;
  ocrReads: number;
  cloudCalls: number;
  cloudSuccess: number;
  localReads: number;
  recognizedPlates: number;
  lowConfidence: number;
  noCandidateFrames: number;
  queueDepth: number;
  maxQueueDepth: number;
  activeCameras: number;
}

const counters: Counters = {
  startedAt: Date.now(),
  framesSampled: 0,
  framesProcessed: 0,
  framesDropped: 0,
  totalFrameMs: 0,
  totalOcrMs: 0,
  ocrReads: 0,
  cloudCalls: 0,
  cloudSuccess: 0,
  localReads: 0,
  recognizedPlates: 0,
  lowConfidence: 0,
  noCandidateFrames: 0,
  queueDepth: 0,
  maxQueueDepth: 0,
  activeCameras: 0,
};

export const anprMetrics = {
  recordSample(): void {
    counters.framesSampled++;
  },
  recordDropped(): void {
    counters.framesDropped++;
  },
  recordFrame(ms: number): void {
    counters.framesProcessed++;
    counters.totalFrameMs += ms;
  },
  recordOcr(ms: number): void {
    counters.ocrReads++;
    counters.totalOcrMs += ms;
  },
  recordCloudCall(success: boolean): void {
    counters.cloudCalls++;
    if (success) counters.cloudSuccess++;
  },
  recordLocalRead(): void {
    counters.localReads++;
  },
  recordRecognized(): void {
    counters.recognizedPlates++;
  },
  recordLowConfidence(): void {
    counters.lowConfidence++;
  },
  recordNoCandidate(): void {
    counters.noCandidateFrames++;
  },
  setQueueDepth(depth: number): void {
    counters.queueDepth = depth;
    if (depth > counters.maxQueueDepth) counters.maxQueueDepth = depth;
  },
  setActiveCameras(count: number): void {
    counters.activeCameras = count;
  },
  snapshot(): AnprMetricsSnapshot {
    const elapsed = Math.max(1, (Date.now() - counters.startedAt) / 1000);
    const averageFrameMs = counters.framesProcessed
      ? counters.totalFrameMs / counters.framesProcessed
      : 0;
    const averageOcrMs = counters.ocrReads ? counters.totalOcrMs / counters.ocrReads : 0;
    return {
      startedAt: new Date(counters.startedAt).toISOString(),
      uptimeSeconds: Math.round(elapsed),
      framesSampled: counters.framesSampled,
      framesProcessed: counters.framesProcessed,
      framesDropped: counters.framesDropped,
      sampleFps: counters.framesSampled / elapsed,
      processFps: counters.framesProcessed / elapsed,
      ocrFps: averageOcrMs > 0 ? 1000 / averageOcrMs : 0,
      averageFrameMs,
      averageOcrMs,
      cloudCalls: counters.cloudCalls,
      cloudSuccess: counters.cloudSuccess,
      localReads: counters.localReads,
      recognizedPlates: counters.recognizedPlates,
      lowConfidence: counters.lowConfidence,
      noCandidateFrames: counters.noCandidateFrames,
      queueDepth: counters.queueDepth,
      maxQueueDepth: counters.maxQueueDepth,
      activeCameras: counters.activeCameras,
    };
  },
};
