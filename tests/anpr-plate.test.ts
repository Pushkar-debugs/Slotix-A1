import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateObservations,
  normalizePlate,
  repairIndianPlate,
  validateIndianPlate,
} from '../src/server/anpr/plate.ts';
import { calculateOverstayChargeCents } from '../src/server/parkingSettlement.ts';

test('normalizePlate strips separators and case', () => {
  assert.equal(normalizePlate(' mh 12 ab-1234 '), 'MH12AB1234');
  assert.equal(normalizePlate('MH12@AB#1234'), 'MH12AB1234');
});

test('validateIndianPlate accepts standard and BH series formats', () => {
  assert.equal(validateIndianPlate('MH12AB1234').valid, true);
  assert.equal(validateIndianPlate('MH12AB1234').format, 'standard');
  assert.equal(validateIndianPlate('DL8CAF5030').format, 'standard');
  assert.equal(validateIndianPlate('22BH1234AA').format, 'bh_series');
  assert.equal(validateIndianPlate('MH12AB1234').normalized, 'MH12AB1234');
});

test('validateIndianPlate rejects implausible text', () => {
  assert.equal(validateIndianPlate('HELLO').valid, false);
  assert.equal(validateIndianPlate('1234567890').valid, false);
  assert.equal(validateIndianPlate('').valid, false);
});

test('repairIndianPlate only fixes position-aware OCR confusions', () => {
  // A repaired read must still be a valid Indian plate (never invented).
  for (const raw of ['MH1OAB1234', 'MH12AB12S4', 'KAO1AB1234']) {
    const repaired = repairIndianPlate(raw);
    assert.ok(repaired === null || validateIndianPlate(repaired).valid, `invalid repair for ${raw}`);
  }
  // Numeric tail keeps a real digit, letters in the series block stay letters.
  assert.equal(repairIndianPlate('MH12AB1234'), 'MH12AB1234');
  // Unrelated text is never coerced into a plate.
  assert.equal(repairIndianPlate('HELLO WORLD'), null);
});

test('a single OCR read is never auto-accepted', () => {
  const result = aggregateObservations([
    { plate: 'MH12AB1234', confidence: 0.97, timestamp: 1 },
  ]);
  assert.equal(result.status, 'review');
  assert.match(result.reason, /required consistent reads/);
});

test('repeated consistent reads are accepted', () => {
  const result = aggregateObservations([
    { plate: 'MH12AB1234', confidence: 0.9, timestamp: 1 },
    { plate: 'MH 12 AB 1234', confidence: 0.92, timestamp: 2 },
  ]);
  assert.equal(result.status, 'accepted');
  assert.equal(result.plate, 'MH12AB1234');
  assert.equal(result.votes, 2);
});

test('low confidence reads require review', () => {
  const result = aggregateObservations([
    { plate: 'MH12AB1234', confidence: 0.7, timestamp: 1 },
    { plate: 'MH12AB1234', confidence: 0.72, timestamp: 2 },
  ]);
  assert.equal(result.status, 'review');
});

test('conflicting equal votes require review instead of guessing', () => {
  const result = aggregateObservations([
    { plate: 'MH12AB1234', confidence: 0.95, timestamp: 1 },
    { plate: 'MH12AB1234', confidence: 0.95, timestamp: 2 },
    { plate: 'MH12AB9999', confidence: 0.95, timestamp: 3 },
    { plate: 'MH12AB9999', confidence: 0.95, timestamp: 4 },
  ]);
  assert.equal(result.status, 'review');
  assert.match(result.reason, /Conflicting/);
});

test('invalid plate formats are never accepted', () => {
  const result = aggregateObservations([
    { plate: 'ABCDEFGH', confidence: 0.99, timestamp: 1 },
    { plate: 'ABCDEFGH', confidence: 0.99, timestamp: 2 },
  ]);
  assert.equal(result.status, 'review');
});

test('overstay charge applies grace and 30-minute blocks', () => {
  const expected = new Date('2026-01-01T10:00:00Z');
  // Within grace
  assert.deepEqual(
    calculateOverstayChargeCents(new Date('2026-01-01T10:10:00Z'), expected, 5000),
    { overstayMinutes: 0, overstayChargeCents: 0 }
  );
  // 45 min past exit -> 30 chargeable minutes -> 1 block at half hourly rate
  assert.deepEqual(
    calculateOverstayChargeCents(new Date('2026-01-01T10:45:00Z'), expected, 5000),
    { overstayMinutes: 30, overstayChargeCents: 2500 }
  );
  // 2h past exit -> 105 chargeable minutes -> 4 blocks
  assert.deepEqual(
    calculateOverstayChargeCents(new Date('2026-01-01T12:00:00Z'), expected, 5000),
    { overstayMinutes: 105, overstayChargeCents: 10000 }
  );
});
