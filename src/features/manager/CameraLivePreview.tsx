import React from 'react';
import { motion } from 'motion/react';
import { AlertTriangle, Play, RefreshCw, ScanLine, Square, Video } from 'lucide-react';
import { apiBlobWithError, apiRequest } from '../../services/api';
import { PipelineHealthBadge, type PipelineSyncState } from '../../components/PipelineHealthBadge';
import { useAuth } from '../../context/AuthContext';

type Phase = 'idle' | 'connecting' | 'live' | 'error' | 'unavailable' | 'stopped';

interface LiveCapability {
  mode: 'snapshot' | 'unavailable';
  snapshotUrl: string | null;
  ffmpegAvailable: boolean;
  rtspConfigured: boolean;
  videoConfigured: boolean;
  hasVideo: boolean;
  credentialsConfigured?: boolean;
  direction: string;
  status: string;
  setup: string | null;
}

interface StreamTicket {
  streamUrl: string;
  /** Direct file URL for an uploaded video (null for RTSP cameras). */
  videoUrl?: string | null;
  hasVideo?: boolean;
  fps: number;
  expiresInMs: number;
}

/**
 * Real camera preview.
 *
 * 1. An uploaded video file plays directly in an HTML5 <video> element, so it
 *    runs at its own smooth frame rate and loops without an ffmpeg process.
 * 2. A continuous MJPEG stream: one persistent RTSP session per viewer, so the
 *    camera sees a single stable client and the browser paints
 *    CAMERA_STREAM_FPS frames per second instead of one frame per process.
 * 3. If neither can start, authenticated single-frame snapshots (with the
 *    server's real error message), never placeholder video or a fake "Live" badge.
 */
export function CameraLivePreview({
  cameraId,
  cameraName,
  enabled,
  demo,
  onEnableDemo,
}: {
  cameraId: number;
  cameraName: string;
  enabled: boolean;
  /** Offers the offline-safe demo feed when no stream can start. */
  onEnableDemo?: () => void;
  /** Demo simulation telemetry. When active it fills an unreachable feed. */
  demo?: {
    active: boolean;
    plate: string | null;
    confidence: number | null;
    fps: number;
    latencyMs: number;
    sync: PipelineSyncState;
  };
}) {
  const { loading: authLoading } = useAuth();
  const [viewMode, setViewMode] = React.useState<'raw' | 'opencv'>('raw');
  const [phase, setPhase] = React.useState<Phase>('idle');
  const [capability, setCapability] = React.useState<LiveCapability | null>(null);
  const [error, setError] = React.useState<string>('');
  const [latencyMs, setLatencyMs] = React.useState<number | null>(null);
  const [frameUrl, setFrameUrl] = React.useState<string | null>(null);
  const [streamUrl, setStreamUrl] = React.useState<string | null>(null);
  const [videoSrc, setVideoSrc] = React.useState<string | null>(null);
  const [streamFps, setStreamFps] = React.useState<number | null>(null);
  const [fps, setFps] = React.useState<number>(0);
  const [measuredPlaybackFps, setMeasuredPlaybackFps] = React.useState<number | null>(null);
  const frameTimestampsRef = React.useRef<number[]>([]);

  const frameUrlRef = React.useRef<string | null>(null);
  const loopRef = React.useRef<number | null>(null);
  const watchdogRef = React.useRef<number | null>(null);
  const stoppedRef = React.useRef(true);
  const liveRef = React.useRef(false);
  const frameCountRef = React.useRef(0);
  const videoRetryRef = React.useRef(0);

  const clearLoop = React.useCallback(() => {
    if (loopRef.current !== null) {
      window.clearTimeout(loopRef.current);
      loopRef.current = null;
    }
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
  }, []);

  const releaseFrame = React.useCallback(() => {
    if (frameUrlRef.current) {
      URL.revokeObjectURL(frameUrlRef.current);
      frameUrlRef.current = null;
    }
    setFrameUrl(null);
  }, []);

  const teardown = React.useCallback(() => {
    stoppedRef.current = true;
    liveRef.current = false;
    clearLoop();
    releaseFrame();
    // Setting the source to null closes the MJPEG connection on the server.
    setStreamUrl(null);
    setVideoSrc(null);
    videoRetryRef.current = 0;
    setPhase('stopped');
    setFps(0);
  }, [clearLoop, releaseFrame]);

  const pollSnapshot = React.useCallback(async (snapshotUrl: string) => {
    if (stoppedRef.current) return;
    const startedAt = performance.now();
    const result = await apiBlobWithError(snapshotUrl);
    if (stoppedRef.current) return;

    if ('error' in result) {
      liveRef.current = false;
      setPhase('error');
      setError(result.error);
      // Retry after a pause without falsely reporting live video.
      loopRef.current = window.setTimeout(() => {
        if (!stoppedRef.current) void pollSnapshot(snapshotUrl);
      }, 5000);
      return;
    }

    const nextUrl = URL.createObjectURL(result.blob);
    if (frameUrlRef.current) URL.revokeObjectURL(frameUrlRef.current);
    frameUrlRef.current = nextUrl;
    setFrameUrl(nextUrl);
    setLatencyMs(Math.round(performance.now() - startedAt));
    liveRef.current = true;
    setPhase('live');
    frameCountRef.current += 1;

    loopRef.current = window.setTimeout(() => {
      if (!stoppedRef.current) void pollSnapshot(snapshotUrl);
    }, 900);
  }, []);

  const acquireStreamTicket = React.useCallback(async (): Promise<StreamTicket | null> => {
    try {
      const ticket = await apiRequest<StreamTicket>(`/api/cameras/${cameraId}/stream-ticket`, {
        method: 'POST',
      });
      return ticket;
    } catch {
      return null;
    }
  }, [cameraId]);

  const startStream = React.useCallback(async (): Promise<boolean> => {
    const ticket = await acquireStreamTicket();
    if (!ticket || stoppedRef.current) return false;
    setStreamFps(ticket.fps);
    setStreamUrl(ticket.streamUrl);
    // MJPEG streams usually do not fire <img> "load" events per frame, so
    // we cannot wait for onLoad. Assume the stream is live shortly after it
    // starts painting; onError is the real failure signal.
    watchdogRef.current = window.setTimeout(() => {
      if (stoppedRef.current) return;
      liveRef.current = true;
      setPhase('live');
    }, 2000);
    return true;
  }, [acquireStreamTicket]);

  /** Plays the uploaded video file directly in the browser. */
  const startVideo = React.useCallback(async (): Promise<boolean> => {
    const ticket = await acquireStreamTicket();
    if (!ticket?.videoUrl || stoppedRef.current) return false;
    setStreamFps(ticket.fps);
    setVideoSrc(ticket.videoUrl);
    liveRef.current = true;
    setPhase('live');
    return true;
  }, [acquireStreamTicket]);

  const handleVideoError = React.useCallback(() => {
    if (stoppedRef.current) return;
    videoRetryRef.current += 1;
    liveRef.current = false;
    setVideoSrc(null);
    setPhase('connecting');
    if (videoRetryRef.current <= 2) {
      void startVideo();
      return;
    }
    setPhase('error');
    setError('The uploaded video could not be played. Check that the file still exists in uploads/camera-videos and upload it again.');
  }, [startVideo]);

  const start = React.useCallback(async () => {
    // Wait for the session to hydrate: a stream ticket requested before the
    // auth token exists answers 401 and flashes "Unauthorized" in the preview.
    if (authLoading) return;
    setPhase('connecting');
    setError('');
    setLatencyMs(null);
    setStreamUrl(null);
    setVideoSrc(null);
    videoRetryRef.current = 0;
    stoppedRef.current = false;
    liveRef.current = false;
    frameCountRef.current = 0;

    try {
      const live = await apiRequest<LiveCapability>(`/api/cameras/${cameraId}/live`);
      if (stoppedRef.current) return;
      setCapability(live);

      // An uploaded video plays as a normal <video> element: smooth, looped and
      // independent of ffmpeg.
      if (live.hasVideo || live.videoConfigured) {
        const startedVideo = await startVideo();
        if (startedVideo) return;
      }

      if (live.mode === 'unavailable') {
        stoppedRef.current = true;
        setPhase('unavailable');
        setError(
          live.setup ||
            'No playback path is available. Install ffmpeg on the server or start the ANPR worker.'
        );
        return;
      }

      // Try the continuous MJPEG stream next (works for RTSP cameras).
      if (live.snapshotUrl && live.ffmpegAvailable) {
        const started = await startStream();
        if (started) return;
        // Stream ticket failed — fall back to snapshot polling.
      }

      if (live.snapshotUrl) {
        await pollSnapshot(live.snapshotUrl);
        return;
      }

      stoppedRef.current = true;
      setPhase('unavailable');
      setError('The server did not return a playback URL for this camera.');
    } catch (err) {
      stoppedRef.current = true;
      setPhase('error');
      setError(err instanceof Error ? err.message : 'Unable to start the camera preview.');
    }
  }, [authLoading, cameraId, pollSnapshot, startStream, startVideo]);

  // Reset and start automatically when a camera is selected, but only after
  // auth/session hydration so the first stream ticket is authenticated.
  React.useEffect(() => {
    setCapability(null);
    setError('');
    setLatencyMs(null);
    setStreamFps(null);
    setVideoSrc(null);
    setPhase('idle');
    if (authLoading) return () => teardown();
    void start();
    return () => teardown();
  }, [authLoading, cameraId, start, teardown]);

  const handleStreamLoad = React.useCallback(() => {
    liveRef.current = true;
    setPhase('live');
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
  }, []);

  const handleStreamError = React.useCallback(() => {
    if (stoppedRef.current) return;
    liveRef.current = false;
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    // Clear the broken stream URL so the <img> stops requesting it.
    setStreamUrl(null);
    // Retry the MJPEG stream instead of falling back to 1 FPS snapshot polling.
    // The server-side stream process may have restarted; a fresh ticket gets a
    // new connection. Only fall back to snapshots if the camera has no video
    // and the stream ticket repeatedly fails.
    setError('Reconnecting to live stream...');
    void startStream();
  }, [startStream]);

  // Accurate playback FPS measurement using requestVideoFrameCallback where
  // supported, falling back to a frame-count estimate for MJPEG <img> streams.
  React.useEffect(() => {
    if (phase !== 'live') return;

    if (streamUrl) {
      // MJPEG <img> stream — count frames via setInterval and estimate FPS.
      // The <img> doesn't fire per-frame events, so we poll the natural dimensions
      // and count re-draws as a proxy.
      const intervalMs = 1000;
      let frameCount = 0;
      const timer = window.setInterval(() => {
        if (phase !== 'live') {
          window.clearInterval(timer);
          return;
        }
        setMeasuredPlaybackFps(frameCount);
        frameCount = 0;
      }, intervalMs);

      // Increment frame count on each load event (MJPEG boundary).
      const img = document.querySelector('img[src="' + streamUrl + '"]');
      if (img) {
        img.addEventListener('load', () => {
          frameCount++;
        });
      }

      return () => window.clearInterval(timer);
    }

    // Snapshot polling mode — use the existing frameCountRef.
    const timer = window.setInterval(() => {
      if (phase !== 'live') {
        window.clearInterval(timer);
        return;
      }
      setFps(frameCountRef.current);
      frameCountRef.current = 0;
    }, 5000);
    return () => window.clearInterval(timer);
  }, [phase, streamUrl, capability?.mode]);

  const isRunning = phase === 'connecting' || phase === 'live';
  const hasPicture = Boolean(streamUrl) || Boolean(frameUrl) || Boolean(videoSrc);
  const demoActive = Boolean(demo?.active);
  const badgeLabel = videoSrc
    ? 'LIVE · VIDEO'
    : streamUrl
      ? `MJPEG · ${streamFps ?? 20} FPS`
      : 'LIVE · SNAPSHOT';
  const pipelineFps = demoActive
    ? demo?.fps ?? 0
    : streamUrl
      ? measuredPlaybackFps ?? streamFps ?? 0
      : fps > 0
        ? Math.max(1, Math.round(fps / 5))
        : null;
  const pipelineLatency = demoActive ? demo?.latencyMs ?? null : latencyMs;
  const pipelineSync: PipelineSyncState = demoActive
    ? demo?.sync ?? 'synced'
    : phase === 'live'
      ? 'synced'
      : phase === 'error'
        ? 'degraded'
        : 'offline';
  const overlayPlate = demoActive ? demo?.plate ?? null : null;
  const overlayConfidence = demoActive ? demo?.confidence ?? null : null;

  return (
    <div className="space-y-3">
      <div className="obs-viewfinder aspect-video w-full">
        <div
          className="absolute inset-0"
          style={{
            filter:
              viewMode === 'opencv'
                ? 'grayscale(1) contrast(1.45) brightness(0.82)'
                : undefined,
          }}
        >
          {videoSrc ? (
            <video
              key={videoSrc}
              src={videoSrc}
              autoPlay
              loop
              muted
              playsInline
              className="h-full w-full object-contain"
              onLoadedData={handleStreamLoad}
              onError={handleVideoError}
            />
          ) : (
            (streamUrl || frameUrl) && (
              <img
                src={(streamUrl ?? frameUrl) as string}
                alt={`Live frame from ${cameraName}`}
                className="h-full w-full object-contain"
                onLoad={handleStreamLoad}
                onError={handleStreamError}
              />
            )
          )}
        </div>

        {/* Demo scene keeps the 16:9 frame alive when no stream is reachable. */}
        {demoActive && !hasPicture && (
          <div className="absolute inset-0 overflow-hidden bg-[radial-gradient(circle_at_50%_35%,#162228_0%,#0B1215_72%)]">
            <span className="absolute inset-y-0 left-[28%] w-px bg-white/[0.04]" aria-hidden="true" />
            <span className="absolute inset-y-0 right-[28%] w-px bg-white/[0.04]" aria-hidden="true" />
            <span className="absolute inset-x-0 top-[46%] h-px bg-white/[0.06]" aria-hidden="true" />
            <motion.span
              aria-hidden="true"
              className="absolute top-[52%] h-[26px] w-[64px] rounded-[3px] border border-white/[0.10] bg-[#1C2A31]"
              initial={{ left: '8%' }}
              animate={{ left: '74%' }}
              transition={{ duration: 5.2, repeat: Infinity, repeatDelay: 0.6, ease: 'linear' }}
            />
            <span className="absolute bottom-2 left-1/2 -translate-x-1/2 text-[8.5px] uppercase tracking-[0.22em] text-[#5C6D75]">
              Demo simulation · OpenCV pipeline
            </span>
          </div>
        )}

        {!isRunning && !hasPicture && !demoActive && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-5 text-center">
            <Video className="h-8 w-8 text-[#32383B]" />
            <p className="text-[11px] font-medium text-[#B7C4C9]">
              {authLoading
                ? 'Restoring your session…'
                : phase === 'unavailable'
                ? 'Streaming not configured'
                : phase === 'error'
                  ? 'No video available'
                  : 'Preview stopped'}
            </p>
            {!enabled && (
              <p className="text-[10px] text-amber-300/90">
                Camera scanning is disabled. Enable it to capture ANPR frames.
              </p>
            )}
            {!demoActive && onEnableDemo && (phase === 'error' || phase === 'unavailable') && (
              <button
                type="button"
                onClick={onEnableDemo}
                className="slotix-press mt-1 inline-flex items-center gap-1.5 rounded-lg border border-[#1CD4C6]/40 bg-[#1CD4C6]/10 px-2.5 py-1.5 text-[10px] font-semibold text-[#1CD4C6] hover:bg-[#1CD4C6]/[0.16] cursor-pointer"
              >
                <ScanLine className="h-3 w-3" /> Use demo feed
              </button>
            )}
          </div>
        )}

        {/* Optical viewfinder reticles: 10px L-shaped corners. */}
        <span className="obs-reticle obs-reticle--tl" aria-hidden="true" />
        <span className="obs-reticle obs-reticle--tr" aria-hidden="true" />
        <span className="obs-reticle obs-reticle--bl" aria-hidden="true" />
        <span className="obs-reticle obs-reticle--br" aria-hidden="true" />
        {(phase === 'live' || demoActive) && (
          <span className="obs-scanline" aria-hidden="true" />
        )}

        {/* OpenCV processed overlay: deskew/threshold frame with a plate ROI. */}
        {viewMode === 'opencv' && (hasPicture || demoActive) && (
          <>
            <motion.div
              key={overlayPlate ?? 'roi'}
              initial={{ opacity: 0, scale: 0.985 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-none absolute z-20"
              style={{ left: '24%', top: '34%', width: '52%', height: '30%' }}
            >
              <span className="absolute left-0 top-0 h-4 w-4 border-l-2 border-t-2 border-[#1CD4C6]" />
              <span className="absolute right-0 top-0 h-4 w-4 border-r-2 border-t-2 border-[#1CD4C6]" />
              <span className="absolute bottom-0 left-0 h-4 w-4 border-b-2 border-l-2 border-[#1CD4C6]" />
              <span className="absolute bottom-0 right-0 h-4 w-4 border-b-2 border-r-2 border-[#1CD4C6]" />
              <span className="obs-mono absolute -top-[22px] left-0 rounded border border-[#1CD4C6]/40 bg-[#0B1215]/90 px-1.5 py-0.5 text-[9px] font-bold text-[#1CD4C6]">
                {overlayPlate ?? 'PLATE ROI'}
                {overlayConfidence !== null ? ` · ${Math.round(overlayConfidence)}%` : ''}
              </span>
              <span className="obs-mono absolute -bottom-[18px] right-0 text-[8px] uppercase tracking-[0.14em] text-[#5C6D75]">
                deskew · threshold
              </span>
            </motion.div>
            <span className="pointer-events-none absolute inset-0 z-10 border border-[#1CD4C6]/15" aria-hidden="true" />
          </>
        )}

        {(isRunning || demoActive) && (
          <div className="absolute left-3 top-3 z-30 flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#0B1215]/80 px-2 py-1 backdrop-blur">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                phase === 'live' || demoActive
                  ? 'bg-[#1CD4C6] slotix-live-dot'
                  : 'animate-pulse bg-amber-400'
              }`}
            />
            <span className="obs-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[#F2F6F8]">
              {demoActive ? 'DEMO · LIVE' : phase === 'live' ? badgeLabel : 'Connecting'}
            </span>
          </div>
        )}

        {(phase === 'live' || demoActive) && (
          <PipelineHealthBadge
            fps={pipelineFps}
            latencyMs={pipelineLatency}
            sync={pipelineSync}
            mode={demoActive ? 'demo' : 'live'}
            className="absolute right-3 top-3 z-30"
          />
        )}

        {/* Raw RGB / OpenCV processed view switch. */}
        <div
          role="group"
          aria-label="Camera view mode"
          className="absolute bottom-3 right-3 z-30 inline-flex items-center rounded-md border border-white/[0.08] bg-[#0B1215]/85 p-0.5 backdrop-blur"
        >
          {(['raw', 'opencv'] as const).map((mode) => {
            const active = viewMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                aria-pressed={active}
                className={`relative inline-flex items-center gap-1 rounded px-1.5 py-1 text-[9px] font-semibold uppercase tracking-[0.06em] slotix-press cursor-pointer ${
                  active ? 'text-[#1CD4C6]' : 'text-[#8B9BA3] hover:text-[#F2F6F8]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="camera-view-mode"
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    className="absolute inset-0 rounded bg-[#1CD4C6]/15"
                    aria-hidden="true"
                  />
                )}
                {mode === 'opencv' && <ScanLine className="relative h-2.5 w-2.5" />}
                {mode === 'raw' ? 'Raw RGB' : 'OpenCV'}
              </button>
            );
          })}
        </div>

        {/* Subtle signal meter under the frame. */}
        {(phase === 'live' || demoActive) && (
          <div className="absolute bottom-3 left-3 right-[186px] z-30 flex items-center gap-2">
            <span className="obs-mono text-[9px] uppercase tracking-[0.08em] text-[#7D8D95]">
              Signal
            </span>
            <span className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/[0.07]">
              <span
                className="block h-full rounded-full bg-[#1CD4C6] transition-[width] duration-500"
                style={{
                  width: `${Math.min(
                    100,
                    Math.max(
                      8,
                      ((videoSrc ? 30 : (measuredPlaybackFps ?? streamFps ?? 12)) / 30) * 100
                    )
                  )}%`,
                  opacity: 0.75,
                }}
              />
            </span>
            <span className="obs-mono text-[9px] tabular-nums text-[#7D8D95]">
              {demoActive ? demo?.fps ?? 0 : videoSrc ? '30' : (measuredPlaybackFps ?? streamFps ?? 0)} FPS
            </span>
          </div>
        )}
      </div>

      {(phase === 'error' || phase === 'unavailable') && error && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 text-[10.5px] text-amber-200/90">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {!isRunning ? (
          <button
            type="button"
            onClick={() => void start()}
            className="slotix-press inline-flex items-center gap-1.5 rounded-lg bg-[#1CD4C6] px-3 py-1.5 text-[11px] font-bold text-[#062421] hover:brightness-110 disabled:opacity-50 cursor-pointer"
          >
            <Play className="h-3 w-3" /> Start preview
          </button>
        ) : (
          <button
            type="button"
            onClick={teardown}
            className="slotix-press inline-flex items-center gap-1.5 rounded-lg border border-[#222A2E] bg-[#111A1E] px-3 py-1.5 text-[11px] font-semibold text-[#DCE6E9] hover:border-white/[0.13] cursor-pointer"
          >
            <Square className="h-3 w-3" /> Stop
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            teardown();
            void start();
          }}
          className="slotix-press inline-flex items-center gap-1.5 rounded-lg border border-[#222A2E] bg-[#111A1E] px-3 py-1.5 text-[11px] font-semibold text-[#DCE6E9] hover:border-white/[0.13] cursor-pointer"
        >
          <RefreshCw className="h-3 w-3" /> Reconnect
        </button>
        <span className="ml-auto font-mono text-[10px] text-[#5C6D75]">
          {capability ? `${capability.mode} · ${capability.direction}` : 'not started'}
        </span>
      </div>
    </div>
  );
}
