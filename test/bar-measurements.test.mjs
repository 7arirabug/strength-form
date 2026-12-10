import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backwardDrift, concentricVelocity, velocityLoss } from '../js/bar-measurements.js';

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
    linear.map((f, i) => i === 10 ? frame(f.t, 0, 130) : f),
    linear.map((f, i) => i === 0 ? frame(f.t, 0, 500) : f),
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

function sampledRise(profile) {
  let y = 400;
  return Array.from({ length: 21 }, (_, i) => {
    if (i) y -= profile((i - .5) * .08) * .08 * 100 / .5;
    return frame(1 + i * .08, 0, y);
  });
}

test('the velocity curve keeps sampled timestamps and identifies a sustained interior slowdown', () => {
  const phase = { ...rep, status: 'complete', ascentEnd: 2.6 };
  const path = sampledRise(t => t < .40 ? .45 : t < .82 ? .11 : t < 1.2 ? .52 : .22);
  const measured = concentricVelocity(path, phase, .5);
  assert.ok(measured.profile.every(p => path.some(f => f.t === p.t)));
  assert.ok(measured.sticking && measured.sticking.time > 1.4 && measured.sticking.time < 1.85);
  assert.ok(Math.abs(measured.sticking.value - .11) < .02);

  const steady = concentricVelocity(sampledRise(() => .34), phase, .5);
  const lockout = concentricVelocity(sampledRise(t => t < .90 ? .45 : .11), phase, .5);
  assert.equal(steady.sticking, null);
  assert.equal(lockout.sticking, null);
  const partial = concentricVelocity(path, { ...phase, status: 'interrupted', barDropTime: 2.8, endReason: 'bar-drop' }, .5);
  assert.equal(partial.partial, true);
  assert.equal(partial.sticking, null);
});

test('set velocity loss compares eligible means at similar ranges of motion', () => {
  const attempt = (average, riseMeters, status = 'complete', partial = false) => ({ status, velocity: { average, riseMeters, partial } });
  const reps = [attempt(.6, .39), attempt(.48, .40), attempt(.4, .23), attempt(.67, .39, 'interrupted'),
    attempt(.75, .38, 'complete', true), { status: 'complete', velocity: { reason: 'limited-tracking' } }];
  velocityLoss(reps);
  assert.equal(reps[0].velocity.lossPct, 0);
  assert.ok(Math.abs(reps[1].velocity.lossPct - 20) < 1e-8);
  assert.equal(reps[1].velocity.referenceRep, 1);
  assert.ok(reps.slice(2).every(r => r.velocity.lossPct === undefined));
});

test('irregular observation times preserve velocity for a known physical rise', () => {
  const times = [1, 1.076, 1.171, 1.242, 1.326, 1.416, 1.505, 1.576, 1.659, 1.739, 1.826, 1.911, 2];
  const frames = times.map(t => frame(t, 0, 330 - (t - 1) * 144));
  const result = concentricVelocity(frames, rep, .25);
  assert.ok(Math.abs(result.average - .36) < 1e-8);
  assert.ok(Math.abs(result.peak - .36) < 1e-8);
});
