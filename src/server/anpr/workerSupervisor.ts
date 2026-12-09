import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Keeps the local Python fast-alpr worker alive. */

const MAX_BACKOFF_MS = 60_000;
const BUSY_BACKOFF_MS = 60_000;
const EXIT_ALREADY_RUNNING = 2;

let child: ChildProcess | null = null;
let restartTimer: NodeJS.Timeout | null = null;
let stopping = false;
let backoffMs = 2_000;
let restarts = 0;

function resolvePython(): string | null {
  const explicit = process.env.ANPR_PYTHON?.trim();
  if (explicit && fs.existsSync(explicit)) return explicit;

  const root = process.cwd();
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(root, '.venv', 'Scripts', 'python.exe'),
          path.join(root, 'anpr_worker', '.venv', 'Scripts', 'python.exe'),
        ]
      : [
          path.join(root, '.venv', 'bin', 'python'),
          path.join(root, 'anpr_worker', '.venv', 'bin', 'python'),
        ];

  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function isWorkerRunning(): boolean {
  return Boolean(child && child.exitCode === null && !child.killed);
}

function scheduleRestart(delayMs: number, reason: string): void {
  if (stopping || restartTimer) return;
  console.log(`[ANPR Worker] ${reason} Restarting in ${Math.round(delayMs / 1000)}s.`);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    spawnWorker();
  }, delayMs);
  restartTimer.unref?.();
}

function pipeLines(stream: NodeJS.ReadableStream | null, level: 'log' | 'error'): void {
  if (!stream) return;
  let buffered = '';
  stream.on('data', (chunk: Buffer) => {
    buffered += chunk.toString('utf8');
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      console[level](`[anpr-worker] ${line}`);
    }
  });
}

function spawnWorker(): void {
  if (stopping || isWorkerRunning()) return;

  const python = resolvePython();
  if (!python) {
    console.log(
      '[ANPR Worker] Python venv not found. Run setup_anpr.ps1 once, then restart the server.'
    );
    scheduleRestart(MAX_BACKOFF_MS, 'Worker cannot start.');
    return;
  }

  const script = path.join(process.cwd(), 'anpr_worker', 'anpr_worker.py');
  if (!fs.existsSync(script)) {
    console.log(`[ANPR Worker] Missing worker script: ${script}`);
    return;
  }

  const detector = (process.env.ANPR_DETECTOR_MODEL || 'yolo-v9-t-384-license-plate-end2end').trim();
  const ocr = (process.env.ANPR_OCR_MODEL || 'cct-s-v2-global-model').trim();
  const maxWidth = process.env.ANPR_MAX_WIDTH?.trim() || '800';
  const confidence = process.env.ANPR_CONFIDENCE?.trim() || '0.58';
  console.log(
    `[ANPR Worker] Starting ${path.basename(python)} anpr_worker/anpr_worker.py ` +
      `(detector=${detector}, ocr=${ocr}, max_width=${maxWidth}, confidence=${confidence})`
  );
  try {
    child = spawn(python, [script], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    child = null;
    console.error('[ANPR Worker] Cannot start the worker process:', error);
    scheduleRestart(MAX_BACKOFF_MS, 'Worker start failed.');
    return;
  }

  pipeLines(child.stdout, 'log');
  pipeLines(child.stderr, 'error');

  child.on('error', (error) => {
    console.error('[ANPR Worker] Process error:', error.message);
  });

  child.on('exit', (code, signal) => {
    const wasStopping = stopping;
    child = null;
    if (wasStopping) return;

    restarts += 1;
    if (code === EXIT_ALREADY_RUNNING) {
      backoffMs = 2_000;
      scheduleRestart(
        BUSY_BACKOFF_MS,
        'Another ANPR worker already holds the lock (it was started by hand).'
      );
      return;
    }

    console.warn(
      `[ANPR Worker] Exited (code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''}). ` +
        `Restart count: ${restarts}.`
    );
    const delay = backoffMs;
    backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
    scheduleRestart(delay, 'Worker stopped unexpectedly.');
  });

  // Once it has stayed up for a minute, reset the backoff.
  const settleTimer = setTimeout(() => {
    if (isWorkerRunning()) backoffMs = 2_000;
  }, 60_000);
  settleTimer.unref?.();
}

export function startAnprWorkerSupervisor(): void {
  if (isWorkerRunning()) return;
  stopping = false;
  spawnWorker();
}

export function stopAnprWorkerSupervisor(): void {
  stopping = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (child && child.exitCode === null) {
    console.log('[ANPR Worker] Stopping the worker process.');
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  }
  child = null;
}

export function anprWorkerSupervisorStatus(): {
  running: boolean;
  restarts: number;
  pid: number | null;
} {
  return {
    running: isWorkerRunning(),
    restarts,
    pid: child?.pid ?? null,
  };
}

export function isAnprWorkerAutostartEnabled(): boolean {
  const enabled = (process.env.ANPR_WORKER_ENABLED || '').trim().toLowerCase();
  if (enabled !== 'true') return false;
  const autostart = (process.env.ANPR_WORKER_AUTOSTART || 'true').trim().toLowerCase();
  return autostart !== 'false';
}
