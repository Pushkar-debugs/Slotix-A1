/**
 * Standalone RTSP/stream diagnostic for Slotix AI cameras.
 *
 * Runs the exact same ffmpeg frame-capture path the server uses, so it reports
 * the same reason the dashboard would show. Useful for testing a phone camera
 * (for example an Android "IP Camera" app) before/after saving credentials.
 *
 *   bun scripts/check-rtsp.ts rtsp://192.168.0.101:8554/live [username] [password]
 */
import { captureFrameBuffer, getFfmpegStatus } from '../src/server/anpr/frameCapture.ts';

const [url, username, password] = process.argv.slice(2);

if (!url) {
  console.error('Usage: bun scripts/check-rtsp.ts <rtsp-url> [username] [password]');
  process.exit(2);
}

const ffmpeg = await getFfmpegStatus();
console.log(`ffmpeg available: ${ffmpeg.available}${ffmpeg.version ? ` (${ffmpeg.version})` : ''}`);
if (!ffmpeg.available) {
  console.error('ffmpeg is not runnable — set FFMPEG_PATH or install it.');
  process.exit(1);
}

console.log(`capturing from ${url}${username ? ` as ${username}` : ' (no credentials)'} ...`);
const result = await captureFrameBuffer(url, { username, password });

if ('error' in result) {
  console.error(`FAILED: ${result.error}`);
  process.exit(1);
}

console.log(`OK: captured ${result.buffer.length} bytes in ${result.latencyMs} ms`);
