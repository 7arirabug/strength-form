import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backwardDrift, concentricVelocity } from '../js/bar-measurements.js';

const frame = (t, x, y, score = 1) => ({ t, bar: { x, y, score } });
const rep = { start: 0, bottom: 1, startKnown: true, ascentStart: 1, ascentEnd: 2, endReason: 'standing', reversalTime: null };
const linear = Array.from({ length: 11 }, (_, i) => frame(1 + i / 10, 0, 350 - i * 10));

test('calibrated velocity uses m/s and distinguishes net average from smoothed peak', () => {
  const v = concentricVelocity(linear, rep, .5);
  assert.ok(Math.abs(v.average - .5) < 1e-8);
  assert.ok(Math.abs(v.peak - .5) < 1e-8);
  const accelerating = linear.map((f, i) => frame(f.t, 0, 350 - i * i));
  const other = concentricVelocity(accelerating, rep, .5);
  assert.ok(other.peak > other.average && other.peak < 1);
  assert.ok(other.peakTime > 1.7);
});

test('velocity is withheld without calibration, complete phase boundaries or confident continuous samples', () => {
  assert.equal(concentricVelocity(linear, rep, 0).reason, 'needs-calibration');
  assert.equal(concentricVelocity(linear, { ...rep, endReason: 'clip-end' }, .5).reason, 'incomplete-ascent');
  for (const path of [
    linear.filter((_, i) => i !== 3),
    linear.map((f, i) => i === 4 ? { ...f, bar: null } : f),
    linear.map((f, i) => i === 6 ? frame(f.t, 0, 200, .78) : f),
    linear.map((f, i) => i === 5 ? frame(f.t, 0, 210) : f),
  ]) assert.equal(concentricVelocity(path, rep, .5).reason, 'limited-tracking');
  assert.equal(concentricVelocity(linear.map(f => frame(f.t, 0, 100)), rep, .5).reason, 'no-clear-rise');
});

test('drift uses the observed end of the displacement and resets across lost frames', () => {
  for (const direction of [-1, 1]) {
    const path = [4, 5, 15, 8, 2, 4].map((x, i) => frame(i * .08, x * direction, 0));
    const drift = backwardDrift(path, direction);
    assert.deepEqual(drift, { distance: 13, time: .32 });
    path[3].bar = null;
    assert.equal(backwardDrift(path, direction).distance, 0);
  }
});
