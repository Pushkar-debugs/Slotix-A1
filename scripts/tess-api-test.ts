import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { createLocalWorker, shutdownOcr } from '../src/server/anpr/ocr.ts';

/** Shows exactly what tesseract.js returns for one real plate crop. */
async function main(): Promise<void> {
  const file = process.argv[2] ?? 'uploads/anpr/diagnose/p00-435x411-raw.jpg';
  const image = await readFile(file);
  const worker = await createLocalWorker();

  const report = (label: string, data: Record<string, unknown>) => {
    const words = (data.words ?? []) as Array<{ text?: string; confidence?: number }>;
    console.log(`\n--- ${label} ---`);
    console.log(`keys: ${Object.keys(data).join(', ')}`);
    console.log(`text: ${JSON.stringify((data.text as string | undefined) ?? '')}`);
    console.log(`data.confidence: ${JSON.stringify(data.confidence)}`);
    console.log(
      `words: ${words.map((w) => `${w.text}:${w.confidence}`).join(' | ') || '(none)'}`
    );
  };

  const plain = await worker.recognize(image);
  report('no options (default PSM 3)', plain.data as unknown as Record<string, unknown>);

  const withOptions = await worker.recognize(image, {
    tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    tessedit_pageseg_mode: '7',
  } as never);
  report('options passed to recognize()', withOptions.data as unknown as Record<string, unknown>);

  await worker.setParameters({
    tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    tessedit_pageseg_mode: '7' as never,
  });
  const afterSet = await worker.recognize(image);
  report('setParameters(psm 7) then recognize()', afterSet.data as unknown as Record<string, unknown>);

  await shutdownOcr();
}

main().catch(async (error) => {
  console.error('failed:', error instanceof Error ? error.message : error);
  await shutdownOcr();
  process.exit(1);
});
