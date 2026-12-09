const { execFile } = require('child_process');
const { promisify } = require('util');
const { readFile } = require('fs/promises');
const { resolve } = require('path');
const { createWorker } = require('tesseract.js');

const projectRoot = process.cwd();
const candidates = [
  resolve(projectRoot, 'eng.traineddata'),
  resolve(projectRoot, 'models', 'eng.traineddata'),
];
const found = candidates.find(p => require('fs').existsSync(p));

const ffmpeg = resolve('C:/Users/Asus/Downloads/Slotix-A1/tools/ffmpeg-bin/bin/ffmpeg.exe');
const ffprobe = resolve('C:/Users/Asus/Downloads/Slotix-A1/tools/ffmpeg-bin/bin/ffprobe.exe');
const video = resolve('C:/Users/Asus/Downloads/Slotix-A1/uploads/camera-videos/1796753167656-Traffic_Signal.mp4');

const execFileAsync = promisify(execFile);

async function probeDuration() {
  const { stdout } = await execFileAsync(ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    video,
  ], { timeout: 10000, windowsHide: true });
  const d = Number.parseFloat(stdout.trim());
  return Number.isFinite(d) && d > 0 ? d : 60;
}

async function captureFrame(offsetSeconds) {
  const framePath = resolve('uploads/camera-frames/anpr-bench-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.jpg');
  await execFileAsync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', String(Math.max(0, offsetSeconds)),
    '-i', video,
    '-frames:v', '1', '-q:v', '2', '-strict', 'unofficial',
    '-vf', 'scale=960:-2',
    framePath,
  ], { timeout: 20000, windowsHide: true });
  return framePath;
}

async function ocrLocal(imageBuffer, worker) {
  const { data } = await worker.recognize(imageBuffer, { tessedit_pageseg_mode: '6' });
  const raw = (data.text || '').trim();
  const tesseractConf = data.confidence != null ? data.confidence / 100 : 0.6;
  const normalized = raw.toUpperCase().replace(/\s+/g, '');
  const tokens = (raw + ' ' + normalized).toUpperCase().split(/[^A-Z0-9]+/).map(t => t.trim())
    .filter(t => t.length >= 3 && t.length <= 12 && /[0-9]/.test(t) && /[A-Z0-9]/.test(t));
  tokens.sort((a, b) => b.length - a.length);
  const plate = tokens[0] || '';
  return { plate, confidence: Math.max(0.4, tesseractConf), engine: 'ocr_local', rawText: raw };
}

async function main() {
  console.log('video=' + video);
  console.log('eng.traineddata=' + (found || 'NONE'));
  const duration = await probeDuration();
  console.log('durationSeconds=' + duration.toFixed(3));

  const offsets = [];
  for (let i = 0; i < 6; i++) {
    offsets.push((duration * (i + 1) / 7));
  }

  const worker = await createWorker('eng', 1, undefined, found);

  const results = [];
  for (const off of offsets) {
    const t0 = Date.now();
    const framePath = await captureFrame(off);
    const buf = await readFile(framePath);
    const t1 = Date.now();
    const captureMs = t1 - t0;
    const ocr = await ocrLocal(buf, worker);
    const t2 = Date.now();
    const ocrMs = t2 - t1;
    results.push({
      offsetSeconds: off.toFixed(2),
      captureMs,
      ocrMs,
      engine: ocr.engine,
      plate: ocr.plate,
      confidence: ocr.confidence.toFixed(3),
      rawText: ocr.rawText.slice(0, 120),
    });
    console.log(JSON.stringify(results[results.length - 1]));
  }

  await worker.terminate();

  const totalMs = results.reduce((s, r) => s + r.captureMs + r.ocrMs, 0);
  const perFrameMs = totalMs / results.length;
  const fps = 1000 / perFrameMs;
  console.log('summary');
  console.log('frames=' + results.length);
  console.log('totalMs=' + totalMs);
  console.log('perFrameMs=' + perFrameMs.toFixed(2));
  console.log('approxAnprFps=' + fps.toFixed(2));
}

main().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
