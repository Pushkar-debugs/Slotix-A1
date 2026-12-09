import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { resolveFfmpegPath, resolveFfprobePath } from '../toolPaths.ts';

const execFileAsync = promisify(execFile);

export interface StreamCredentials {
  username?: string | null;
  password?: string | null;
}

/**
 * Injects camera credentials into a stream URL for ffmpeg.
 *
 * Most IP camera apps (including "IP Camera Server" on Android) require HTTP
 * Basic / Digest auth, so a bare `rtsp://host:8554/live` is rejected with 401
 * even when the network is fine. Credentials are stored separately from the URL
 * and only combined here, in memory, right before ffmpeg runs.
 */
/**
 * Removes stray whitespace, tabs and newlines from a pasted stream URL.
 * A URL copied from a camera app often carries these, and ffmpeg then reports
 * "invalid data" or a host that "could not be resolved".
 */
export function normalizeStreamUrl(raw: string): string {
  return String(raw ?? '')
    .replace(/[\s\u0000]+/g, '')
    .trim();
}

/** True when the value is a webcam index such as "0" or "1". */
export function isWebcamIndex(value: string): boolean {
  return /^\d{1,3}$/.test(value.trim());
}

/** True when the value looks like a local video file rather than a stream. */
export function isLocalVideoPath(value: string): boolean {
  const cleaned = value.trim();
  if (!cleaned) return false;
  if (/^(rtsp|rtmp|http|https):\/\//i.test(cleaned)) return false;
  return /\.(mp4|mov|mkv|avi|webm|m4v|ts|mpeg|mpg)$/i.test(cleaned) || /[\\/]/.test(cleaned);
}

/**
 * Merges the stored camera sign-in into the stream URL.
 *
 * The URL API percent-encodes the userinfo, so a password containing `@`, `:`,
 * `#`, `/` or a space still produces a valid `rtsp://user:pass@host/path`.
 * An inline `user:pass@` in the URL always wins over the stored fields.
 */
export function buildAuthenticatedStreamUrl(url: string, credentials?: StreamCredentials): string {
  const cleaned = normalizeStreamUrl(url);
  const username = credentials?.username?.trim();
  if (!username) return cleaned;
  try {
    const parsed = new URL(cleaned);
    // An inline user:pass in the URL always wins over the stored fields.
    if (parsed.username) return cleaned;
    parsed.username = username;
    parsed.password = (credentials?.password ?? '').trim();
    return parsed.toString();
  } catch {
    return cleaned;
  }
}

/** Masks any user:pass userinfo so secrets never reach logs, responses or the UI. */
export function redactStreamUrl(url: string): string {
  return url.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g, '$1***@');
}

function redactMessage(message: string, rawUrl: string): string {
  const safeUrl = redactStreamUrl(rawUrl);
  const withUrlRedacted = safeUrl === rawUrl ? message : message.split(rawUrl).join(safeUrl);
  return withUrlRedacted.replace(
    /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g,
    '$1***@'
  );
}

/**
 * Turns ffmpeg's stderr into an operator-readable reason. This is why the UI can
 * say "the camera rejected the sign-in" instead of the previous catch-all
 * "verify the camera is reachable" text.
 */
function explainCaptureFailure(stderr: string, targetUrl: string): string {
  // ffmpeg echoes its own socket option as `?timeout=…` in the URL, which would
  // otherwise be mistaken for a real timeout. Strip it before matching.
  const text = redactMessage(stderr || '', targetUrl).replace(/\?timeout=\d+/gi, '');
  const firstLine =
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .pop() ?? '';

  if (/401|unauthori[sz]ed|authorization failed/i.test(text)) {
    return (
      'The camera rejected the sign-in (401 Unauthorized). ' +
      'This stream requires a username and password: enter the camera sign-in shown in the IP Camera app, save it, and test again.'
    );
  }
  if (/404|stream not found|not found/i.test(text)) {
    return `The camera is reachable but the stream path was not found (404). Check the RTSP path in ${redactStreamUrl(targetUrl)}.`;
  }
  if (/connection refused|actively refused/i.test(text)) {
    return 'The camera refused the connection on that port. The RTSP server is not listening there — start the IP Camera server in the app and confirm the port (this app uses 8554).';
  }
  if (/name or service not known|getaddrinfo|no such host|non-existent domain|failed to resolve|could not resolve|resolve hostname/i.test(text)) {
    return 'The camera host name could not be resolved on this network. Use the camera\'s current LAN IP address (for example rtsp://192.168.0.101:8554/live) instead of its local host name.';
  }
  if (
    /connection to tcp:\/\/|error number -138|network is unreachable|no route to host|connection timed out|failed to establish/i.test(
      text
    )
  ) {
    return (
      'The camera answers ping but did not accept the RTSP connection. The IP Camera app server is most likely stopped or was sent to the background by Android — open the app, keep it running (allow background activity), and confirm the RTSP port is still open.'
    );
  }
  if (/timed out|timeout occurred/i.test(text)) {
    return 'Timed out waiting for the camera. The host may be offline, on another network, or the port may be blocked by the phone firewall.';
  }
  if (/invalid data found|moov atom|could not find codec|decoder/i.test(text)) {
    return 'The camera answered but did not send a decodable video stream. Confirm the RTSP path and that the app is publishing video (not only audio).';
  }

  return firstLine
    ? `ffmpeg could not capture a frame: ${firstLine}`
    : 'ffmpeg could not capture a frame from this stream. Check the RTSP URL, the camera sign-in and the network path between this server and the camera.';
}

export type FrameCaptureResult = { framePath: string } | { error: string };

const CAPTURE_TIMEOUT_MS = Math.max(5_000, Number(process.env.RTSP_CAPTURE_TIMEOUT_MS) || 20_000);

/**
 * Width frames are captured at before ANPR.
 *
 * The previous 960 px capture halved a 1080p plate to ~90 px wide (~10 px per
 * character), which is below what the OCR model can read reliably. Capturing at
 * the native 1920 px keeps characters at ~20 px and is the single largest
 * accuracy gain available without changing the video.
 */
const CAPTURE_WIDTH = Math.max(640, Number(process.env.ANPR_CAPTURE_WIDTH) || 1920);

function captureStderr(err: unknown): string {
  const stderr =
    typeof err === 'object' && err !== null && 'stderr' in err
      ? String((err as { stderr?: unknown }).stderr ?? '')
      : '';
  const message = err instanceof Error ? err.message : 'unknown ffmpeg error';
  return stderr || message;
}

/**
 * A real sign-in failure must not be retried over another transport: the camera
 * is answering, it just wants credentials.
 */
function isAuthFailure(text: string): boolean {
  return /401|unauthori[sz]ed|authorization failed/i.test(text);
}

async function runGrab(
  targetUrl: string,
  transport: 'tcp' | 'udp',
  framePath: string
): Promise<void> {
  await execFileAsync(
    resolveFfmpegPath(),
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-rtsp_transport',
      transport,
      '-timeout',
      '10000000',
      '-i',
      targetUrl,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      '-vf',
      `scale=${CAPTURE_WIDTH}:-2`,
      framePath,
    ],
    { timeout: CAPTURE_TIMEOUT_MS, windowsHide: true }
  );
}

/**
 * Runs one ffmpeg frame grab and reports either the file path or a real reason.
 * TCP is tried first (best over Wi-Fi); UDP is tried when TCP is refused, which
 * some mobile IP camera apps do until they finish starting their server.
 */
async function runCapture(rawUrl: string, credentials?: StreamCredentials): Promise<FrameCaptureResult> {
  const framesDir = join(process.cwd(), 'uploads', 'camera-frames');
  await mkdir(framesDir, { recursive: true });
  const framePath = join(framesDir, `rtsp-frame-${randomUUID()}.jpg`);
  const targetUrl = buildAuthenticatedStreamUrl(rawUrl, credentials);

  let lastReason = '';
  for (const transport of ['tcp', 'udp'] as const) {
    try {
      await runGrab(targetUrl, transport, framePath);
      return { framePath };
    } catch (err) {
      const text = captureStderr(err);
      lastReason = explainCaptureFailure(text, targetUrl);
      if (isAuthFailure(text)) break;
      if (transport === 'tcp') {
        console.warn(`[ANPR] TCP capture failed, retrying over UDP: ${lastReason}`);
      }
    }
  }

  console.error(`[ANPR] Frame capture failed: ${lastReason}`);
  return { error: lastReason || 'ffmpeg could not capture a frame from this stream.' };
}

/**
 * Capture a single frame from an RTSP URL using ffmpeg.
 *
 * Uses execFile with an argument array (never a shell string) so a camera URL
 * containing shell metacharacters cannot inject commands.
 */
export async function captureFrameFromRtsp(
  rtspUrl: string,
  credentials?: StreamCredentials
): Promise<FrameCaptureResult> {
  return runCapture(rtspUrl, credentials);
}

/**
 * Captures a single frame from a local video file at the given offset (seconds).
 * Used for demo traffic videos so ANPR can run without a live camera.
 */
export async function captureFrameFromVideo(
  videoPath: string,
  offsetSeconds: number
): Promise<FrameCaptureResult> {
  const framesDir = join(process.cwd(), 'uploads', 'camera-frames');
  await mkdir(framesDir, { recursive: true });
  const framePath = join(framesDir, `video-frame-${randomUUID()}.jpg`);
  try {
    await execFileAsync(
      resolveFfmpegPath(),
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        String(Math.max(0, offsetSeconds)),
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-q:v',
        '2',
        '-strict',
        'unofficial',
        '-vf',
        `scale=${CAPTURE_WIDTH}:-2`,
        '-update',
        '1',
        framePath,
      ],
      { timeout: CAPTURE_TIMEOUT_MS, windowsHide: true }
    );
    // Guard against empty captures (e.g. seek past EOF): retry at offset 0.
    try {
      const { stat } = await import('node:fs/promises');
      const info = await stat(framePath);
      if (!info.size) {
        await execFileAsync(
          resolveFfmpegPath(),
          ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '0', '-i', videoPath, '-frames:v', '1', '-q:v', '2', '-strict', 'unofficial', '-vf', `scale=${CAPTURE_WIDTH}:-2`, '-update', '1', framePath],
          { timeout: CAPTURE_TIMEOUT_MS, windowsHide: true }
        );
      }
    } catch {
      /* ignore */
    }
    return { framePath };
  } catch (err) {
    const stderr =
      typeof err === 'object' && err !== null && 'stderr' in err
        ? String((err as { stderr?: unknown }).stderr ?? '')
        : '';
    const message = err instanceof Error ? err.message : 'unknown ffmpeg error';
    console.error(`[ANPR] Video frame capture failed: ${stderr || message}`);
    return { error: stderr || message || 'Could not read a frame from the demo video.' };
  }
}

/** Probes a video file's duration in seconds (cached). */
const videoDurationCache = new Map<string, number>();
export async function probeVideoDuration(videoPath: string): Promise<number> {
  const cached = videoDurationCache.get(videoPath);
  if (cached) return cached;
  try {
    const { stdout } = await execFileAsync(
      resolveFfprobePath(),
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath],
      { timeout: 10_000, windowsHide: true }
    );
    const dur = Number.parseFloat(stdout.trim());
    const value = Number.isFinite(dur) && dur > 0 ? dur : 60;
    videoDurationCache.set(videoPath, value);
    return value;
  } catch {
    videoDurationCache.set(videoPath, 60);
    return 60;
  }
}

/** Reads a captured frame and removes the temp file. */
export async function readAndCleanupFrame(
  framePath: string
): Promise<{ buffer: Buffer } | null> {
  try {
    const buffer = await readFile(framePath);
    if (buffer.length === 0) return null;
    return { buffer };
  } catch {
    return null;
  } finally {
    await cleanupFrame(framePath);
  }
}

/** Cleanup a temporary frame file. */
export async function cleanupFrame(framePath: string): Promise<void> {
  try {
    await unlink(framePath);
  } catch {
    // File may not exist
  }
}

let ffmpegCache: { checkedAt: number; available: boolean; version: string | null } | null = null;

/** Cached availability probe for the ffmpeg binary. */
export async function getFfmpegStatus(): Promise<{ available: boolean; version: string | null }> {
  if (ffmpegCache && Date.now() - ffmpegCache.checkedAt < 60_000) {
    return { available: ffmpegCache.available, version: ffmpegCache.version };
  }
  try {
    const { stdout } = await execFileAsync(resolveFfmpegPath(), ['-version'], {
      timeout: 4000,
      windowsHide: true,
    });
    const version = stdout.split('\n')[0]?.trim() || null;
    ffmpegCache = { checkedAt: Date.now(), available: true, version };
    return { available: true, version };
  } catch {
    ffmpegCache = { checkedAt: Date.now(), available: false, version: null };
    return { available: false, version: null };
  }
}

/**
 * Captures one frame and returns it as a JPEG buffer plus end-to-end latency.
 * The latency is the real capture cost, not a cosmetic number.
 */
export async function captureFrameBuffer(
  rtspUrl: string,
  credentials?: StreamCredentials
): Promise<{ buffer: Buffer; latencyMs: number } | { error: string }> {
  const startedAt = Date.now();
  const captured = await captureFrameFromRtsp(rtspUrl, credentials);
  if ('error' in captured) {
    return { error: captured.error };
  }
  const frame = await readAndCleanupFrame(captured.framePath);
  if (!frame) {
    return { error: 'ffmpeg returned an empty frame. The camera produced no usable video data.' };
  }
  return { buffer: frame.buffer, latencyMs: Date.now() - startedAt };
}
