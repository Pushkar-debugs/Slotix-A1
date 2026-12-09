import assert from 'node:assert';
import {
  aggregateObservations,
  hasValidStateCode,
  repairIndianPlate,
  validateIndianPlate,
} from '../src/server/anpr/plate.ts';

/**
 * Safety checks for the plate validation layer.
 *
 * These assert the rules that keep the system from inventing registrations:
 * a read is only repaired into a fixed-position Indian template, and a plate is
 * only accepted when several tracked reads agree.
 */
function check(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`  PASS  ${name}`);
  } catch (error) {
    console.error(`  FAIL  ${name}: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}

check('valid plate passes through unchanged', () => {
  assert.strictEqual(repairIndianPlate('UP16DW6259'), 'UP16DW6259');
  assert.strictEqual(repairIndianPlate('MH12AB1234'), 'MH12AB1234');
});

check('near-miss is repaired inside its own template positions', () => {
  assert.strictEqual(repairIndianPlate('UP16C05633'), 'UP16CO5633');
});

check('reads that are not plate-shaped are rejected, not repaired', () => {
  assert.strictEqual(repairIndianPlate('HELLO'), null);
  assert.strictEqual(repairIndianPlate('UP14NT10478'), null, '11 characters must be rejected');
  assert.strictEqual(repairIndianPlate('TRAFFIC'), null);
});

check('three agreeing reads are accepted for video', () => {
  const result = aggregateObservations(
    [
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
    ],
    { isVideo: true, minVotes: 3 }
  );
  assert.strictEqual(result.status, 'accepted');
  assert.strictEqual(result.plate, 'UP16DW6259');
  assert.strictEqual(result.repeatability, 1);
});

check('near-identical reads of one vehicle combine by per-position majority', () => {
  const result = aggregateObservations(
    [
      { plate: 'UP14CY3590', confidence: 0, timestamp: Date.now() },
      { plate: 'UP14CV3590', confidence: 0, timestamp: Date.now() },
      { plate: 'UP14CV3590', confidence: 0, timestamp: Date.now() },
    ],
    { isVideo: true, minVotes: 3 }
  );
  assert.strictEqual(result.status, 'accepted');
  assert.strictEqual(result.plate, 'UP14CV3590');
});

check('unrelated reads are not merged into one plate', () => {
  const result = aggregateObservations(
    [
      { plate: 'UP14CV3590', confidence: 0, timestamp: Date.now() },
      { plate: 'MH12AB1234', confidence: 0, timestamp: Date.now() },
      { plate: 'KA01A1234', confidence: 0, timestamp: Date.now() },
    ],
    { isVideo: true, minVotes: 3 }
  );
  assert.strictEqual(result.status, 'review');
});

check('a single read is not enough for video', () => {
  const result = aggregateObservations(
    [{ plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() }],
    { isVideo: true }
  );
  assert.strictEqual(result.status, 'review');
});

check('two agreeing reads of one tracked vehicle are accepted', () => {
  const result = aggregateObservations(
    [
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
    ],
    { isVideo: true }
  );
  assert.strictEqual(result.status, 'accepted');
  assert.strictEqual(result.plate, 'UP16DW6259');
});

check('two reads that differ still need a majority, not a guess', () => {
  const result = aggregateObservations(
    [
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
      { plate: 'MH12AB1234', confidence: 0, timestamp: Date.now() },
    ],
    { isVideo: true }
  );
  assert.strictEqual(result.status, 'review');
});

check('conflicting reads are not accepted', () => {
  const result = aggregateObservations(
    [
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
      { plate: 'UP16DW6259', confidence: 0, timestamp: Date.now() },
      { plate: 'UP16DW6250', confidence: 0, timestamp: Date.now() },
      { plate: 'UP16DW6250', confidence: 0, timestamp: Date.now() },
      { plate: 'UP16DW6250', confidence: 0, timestamp: Date.now() },
    ],
    { isVideo: true, minVotes: 3 }
  );
  assert.strictEqual(result.status, 'review');
});

check('a valid format with a fake state code is not accepted', () => {
  const result = aggregateObservations(
    [
      { plate: 'OL10CA7685', confidence: 0, timestamp: Date.now() },
      { plate: 'OL10CA7685', confidence: 0, timestamp: Date.now() },
      { plate: 'OL10CA7685', confidence: 0, timestamp: Date.now() },
    ],
    { isVideo: true }
  );
  assert.strictEqual(result.status, 'review');
});

check('registration format validation still rejects non-plates', () => {
  assert.strictEqual(validateIndianPlate('UP16DW6259').valid, true);
  assert.strictEqual(validateIndianPlate('NOTAPLATE').valid, false);
});

check('state-code list accepts real codes and rejects look-alikes', () => {
  for (const code of ['UP', 'HR', 'DL', 'MH', 'KA', 'TS', 'TG', 'WB']) {
    assert.strictEqual(hasValidStateCode(`${code}14CY3590`), true, code);
  }
  for (const code of ['OL', 'II', 'UF', 'LI', 'ZZ']) {
    assert.strictEqual(hasValidStateCode(`${code}14CY3590`), false, code);
  }
});

console.log(process.exitCode ? '\nplate-check: FAILURES' : '\nplate-check: all checks passed');
