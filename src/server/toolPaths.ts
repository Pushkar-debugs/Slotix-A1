import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Resolve an external CLI tool in a predictable order:
 *   1. an explicit environment variable (absolute path to the executable),
 *   2. a project-local portable install under `tools/`,
 *   3. the bare binary name (resolved through the process PATH).
 *
 * This keeps FFmpeg and pg_dump working on Windows development machines and on
 * servers/containers without editing code, while never silently pretending the
 * tool exists — callers still verify it by executing `--version`.
 */
export function resolveToolPath(
  envVar: string,
  localCandidates: string[],
  binaryName: string
): string {
  const configured = process.env[envVar]?.trim();
  if (configured) return configured;

  for (const candidate of localCandidates) {
    const absolute = path.resolve(process.cwd(), candidate);
    if (existsSync(absolute)) return absolute;
  }

  return binaryName;
}

export function resolveFfmpegPath(): string {
  return resolveToolPath(
    'FFMPEG_PATH',
    [
      'tools/ffmpeg-bin/bin/ffmpeg.exe',
      'tools/ffmpeg/bin/ffmpeg.exe',
      'tools/ffmpeg-bin/bin/ffmpeg',
      'tools/ffmpeg/bin/ffmpeg',
    ],
    'ffmpeg'
  );
}

export function resolveFfprobePath(): string {
  return resolveToolPath(
    'FFPROBE_PATH',
    [
      'tools/ffmpeg-bin/bin/ffprobe.exe',
      'tools/ffmpeg/bin/ffprobe.exe',
      'tools/ffmpeg-bin/bin/ffprobe',
      'tools/ffmpeg/bin/ffprobe',
    ],
    'ffprobe'
  );
}

export function resolvePgDumpPath(): string {
  return resolveToolPath(
    'PG_DUMP_PATH',
    ['tools/pgsql/bin/pg_dump.exe', 'tools/pgsql/bin/pg_dump'],
    'pg_dump'
  );
}
