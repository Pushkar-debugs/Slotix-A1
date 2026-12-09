/**
 * Measures the real frame rate a camera delivers over RTSP.
 *
 *   RTSP_URL=... RTSP_USER=... RTSP_PASS=... bun scripts/measure-stream.ts [seconds]
 *
 * Uses the same authenticated-URL builder as the server, and never prints the
 * stream URL or credentials.
 */
import { spawn } from 'node:child_process';
import { buildAuthenticatedStreamUrl } from '../src/server/anpr/frameCapture.ts';
import { resolveFfmpegPath } from '../src/server/toolPaths.ts';

const url = process.env.RTSP_URL;
const seconds = Number(process.argv[2] || 6);

if (!url) {
  console.error('RTSP_URL is required');
  process.exit(2);
}

const target = buildAuthenticatedStreamUrl(url, {
  username: process.env.RTSP_USER,
  password: process.env.RTSP_PASS,
});

const args = [
  '-hide_banner',
  '-stats',
  '-rtsp_transport',
  'tcp',
  '-timeout',
  '10000000',
  '-i',
  target,
  '-t',
  String(seconds),
  '-an',
  '-f',
  'null',
  '-',
];

const child = spawn(resolveFfmpegPath(), args, { windowsHide: true });
let lastStats = '';

const keep = (line: string) =>
  line
    .split('\n')
    .filter((l) => !/rtsp:\/\/|tcp:\/\//i.test(l))
    .join('\n');

child.stderr.on('data', (chunk: Buffer) => {
  const text = keep(chunk.toString());
  const matches = text.match(/frame=\s*\d+[^\n]*/g);
  if (matches && matches.length > 0) lastStats = matches[matches.length - 1];
  for (const line of text.split('\n')) {
    if (/error|failed|Stream #|Duration|Video:/i.test(line)) console.log(line.trim());
  }
});

const killTimer = setTimeout(() => child.kill('SIGKILL'), (seconds + 15) * 1000);

child.on('close', (code) => {
  clearTimeout(killTimer);
  console.log(`exit=${code}`);
  console.log(`FINAL STATS: ${lastStats || '(no frames decoded)'}`);
});
