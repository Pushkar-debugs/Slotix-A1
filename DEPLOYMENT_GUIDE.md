# Slotix AI — Deployment Guide

Slotix AI is one Node server plus one local Python ANPR worker. Both run on the
same machine. There is no Docker step and no paid ANPR service.

## 1. Requirements

- Node.js 20 or newer
- Python 3.12 (`winget install --id Python.Python.3.12 -e --scope user`)
- PostgreSQL reachable through `DATABASE_URL`
- ffmpeg for the browser preview (bundled under `tools/ffmpeg-bin/`)

## 2. First-time setup

```powershell
cd C:\Users\Asus\Downloads\Slotix-A1
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_anpr.ps1
```

The script creates `.venv`, installs `anpr_worker/requirements.txt`, writes
`ANPR_WORKER_TOKEN` into `.env` when it is missing, and sets
`ANPR_WORKER_ENABLED=true`.

## 3. Start everything

```powershell
npm run dev
```

One command starts:

- the web server and API on `http://127.0.0.1:3000`
- the Python fast-alpr worker, supervised: if it exits it is restarted with a
  backoff, and its log lines appear in the same console as `[anpr-worker]`

Set `ANPR_WORKER_AUTOSTART=false` to keep the worker manual.

## 4. Environment

Copy `.env.example` to `.env` and fill in:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URI |
| `AUTH_SESSION_SECRET` | Local sign-in session signing |
| `ANPR_WORKER_TOKEN` | Shared secret between server and worker |
| `ANPR_WORKER_ENABLED` | `true` turns on the local worker |
| `ANPR_OCR_MODEL` | Default `cct-s-v2-global-model` |
| `FFMPEG_PATH` / `FFPROBE_PATH` | Bundled ffmpeg binaries |

Optional tuning: `ANPR_SAMPLE_SECONDS` (default 0.4),
`ANPR_COOLDOWN_SECONDS` (default 5), `ANPR_CONFIDENCE` (default 0.65),
`ANPR_RECONNECT_SECONDS` (default 3), `ANPR_PREVIEW_SECONDS` (default 5).

## 5. Cameras

Add a camera in the Manager console. The source field accepts:

- `rtsp://user:pass@192.168.0.101:8554/live` (TCP first, UDP fallback)
- a local file, for example `C:\videos\gate.mp4` (loops automatically)
- a webcam index such as `0`

Status is live: `Live & Scanning`, `Connecting…` or the exact error, with a
`Reconnect / Test Stream` button.

## 6. Production

```powershell
npm run build
npm start
```

Set `NODE_ENV=production`, run behind a TLS proxy, and keep `HOST=127.0.0.1`
unless the server must be reachable from other machines.

## 7. Vercel (serverless API)

The same Express app also runs as a Vercel serverless function.

- `api/index.ts` is the function entry. It calls `getSlotixApp()` and never
  binds a port.
- `vercel.json` sends `/api/(.*)` to `/api/index.ts` and every other route to
  the Vite `dist/` single page app.
- Express serves the API only on Vercel. The platform serves `dist/`.
- The local Python worker does not start when `VERCEL=1`. Live ANPR needs a
  worker you host yourself; the worker routes still answer normally.

Set these in the Vercel project settings:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URI |
| `AUTH_SESSION_SECRET` | Session signing |
| `ANPR_WORKER_TOKEN` | Shared secret for your hosted worker |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Supabase storage, if used |

`npm run dev` and `npm start` did not change. They still start one local
server, the Vite dev middleware and the supervised worker.
