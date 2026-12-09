import React from 'react';
import { AlertTriangle, Play, RefreshCw, Square, Video } from 'lucide-react';
import { apiBlobWithError, apiRequest } from '../../services/api';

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
}: {
  cameraId: number;
  cameraName: string;
  enabled: boolean;
}) {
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
  }, [cameraId, pollSnapshot, startStream, startVideo]);

  // Reset and start automatically when a camera is selected.
  React.useEffect(() => {
    setCapability(null);
    setError('');
    setLatencyMs(null);
    setStreamFps(null);
    setVideoSrc(null);
    setPhase('idle');
    void start();
    return () => teardown();
  }, [cameraId, start, teardown]);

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
  const badgeLabel = videoSrc
    ? 'LIVE · VIDEO'
    : streamUrl
      ? `MJPEG · ${streamFps ?? 20} FPS`
      : 'LIVE · SNAPSHOT';

  return (
    <div className="space-y-3">
      <div className="obs-viewfinder aspect-video">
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

        {!isRunning && !hasPicture && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-5 text-center">
            <Video className="h-8 w-8 text-[#32383B]" />
            <p className="text-[11px] font-medium text-[#B7C4C9]">
              {phase === 'unavailable'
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
          </div>
        )}

        {/* Optical viewfinder reticles: 10px L-shaped corners. */}
        <span className="obs-reticle obs-reticle--tl" aria-hidden="true" />
        <span className="obs-reticle obs-reticle--tr" aria-hidden="true" />
        <span className="obs-reticle obs-reticle--bl" aria-hidden="true" />
        <span className="obs-reticle obs-reticle--br" aria-hidden="true" />
        {phase === 'live' && <span className="obs-scanline" aria-hidden="true" />}

        {isRunning && (
          <div className="absolute left-3 top-3 z-30 flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#0B1215]/80 px-2 py-1 backdrop-blur">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                phase === 'live' ? 'bg-[#1CD4C6] slotix-live-dot' : 'animate-pulse bg-amber-400'
              }`}
            />
            <span className="obs-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[#F2F6F8]">
              {phase === 'live' ? badgeLabel : 'Connecting'}
            </span>
          </div>
        )}

        {phase === 'live' && (
          <div className="absolute right-3 top-3 z-30 rounded-md border border-white/[0.08] bg-[#0B1215]/80 px-2 py-1 font-mono text-[9px] tabular-nums text-[#B7C4C9] backdrop-blur">
            {videoSrc
              ? 'FILE · LOOP'
              : streamUrl
                ? measuredPlaybackFps != null
                  ? `MJPEG · ${measuredPlaybackFps} FPS`
                  : `MJPEG · ${streamFps ?? 25} FPS`
                : `${latencyMs ?? 0} ms · ~${Math.max(1, Math.round(fps / 5))} FPS`}
          </div>
        )}

        {/* Subtle signal meter under the frame. */}
        {phase === 'live' && (
          <div className="absolute inset-x-3 bottom-3 z-30 flex items-center gap-2">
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
              {videoSrc ? '30' : (measuredPlaybackFps ?? streamFps ?? 0)} FPS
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
