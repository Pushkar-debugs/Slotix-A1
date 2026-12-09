const { createWorker } = require('tesseract.js');
const { resolve } = require('path');
const { existsSync } = require('fs');

const projectRoot = process.cwd();
const candidates = [
  resolve(projectRoot, 'eng.traineddata'),
  resolve(projectRoot, 'models', 'eng.traineddata'),
  resolve(projectRoot, 'node_modules', 'tesseract.js', 'models', 'eng.traineddata'),
];
const found = candidates.find(existsSync);
console.log('projectRoot=' + projectRoot);
console.log('eng.traineddata candidates checked:', candidates.map(c => c + '=>' + existsSync(c)).join(' | '));
console.log('selectedModelPath=' + (found || 'NONE'));

async function main() {
  const worker = await createWorker('eng', 1, undefined, found);
  console.log('worker created OK; loaded modelPath=' + (found ? found : 'DEFAULT_FALLBACK'));
  await worker.terminate();
}
main().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
