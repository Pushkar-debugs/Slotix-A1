import { Router } from 'express';
import { requireAuth, requireRole } from '../../middleware/auth.ts';
import { anprWorkerSupervisorStatus } from '../anpr/workerSupervisor.ts';
import { getFfmpegStatus } from '../anpr/frameCapture.ts';

/**
 * ANPR engine report.
 *
 * There is one engine: the local Python fast-alpr worker on this machine. No
 * cloud recognition service is used, so there is no monthly quota and no key.
 */
export const anprRouter = Router();
anprRouter.use(requireAuth, requireRole('parking_manager', 'admin'));

async function engineReport() {
  const ffmpeg = await getFfmpegStatus();
  const supervisor = anprWorkerSupervisorStatus();
  const workerEnabled = (process.env.ANPR_WORKER_ENABLED || '').trim().toLowerCase() === 'true';

  return {
    engine: {
      name: 'fast-alpr + OpenCV (local)',
      runtime: 'Python worker',
      detector: (process.env.ANPR_DETECTOR_MODEL || 'yolo-v9-t-384-license-plate-end2end').trim(),
      ocr: (process.env.ANPR_OCR_MODEL || 'cct-s-v2-global-model').trim(),
      cloud: 'none',
    },
    worker: {
      enabled: workerEnabled,
      running: supervisor.running,
      restarts: supervisor.restarts,
      pid: supervisor.pid,
    },
    ffmpeg,
    configuration: {
      cameraStreamFps: Number(process.env.CAMERA_STREAM_FPS) || 25,
      scanIntervalSeconds: Number(process.env.ANPR_SAMPLE_SECONDS) || 0.4,
      plateCooldownSeconds: Number(process.env.ANPR_COOLDOWN_SECONDS) || 5,
    },
  };
}

anprRouter.get('/metrics', async (_req, res) => {
  res.json({ engine: await engineReport() });
});

anprRouter.get('/engine', async (_req, res) => {
  res.json(await engineReport());
});
