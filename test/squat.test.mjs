import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { analyzeSquat, observations } from '../js/squat.js';
import { JOINTS } from '../js/geometry.js';

const settings = { view: true, facing: 'right', side: 'right', scale: .2, manualMidfoot: null };
const sample = JSON.parse(readFileSync(new URL('../media/sample-data.json', import.meta.url), 'utf8'));

function curve(knots, time) {
  const end = knots.findIndex(([t]) => t >= time);
  if (end < 0) return knots.at(-1)[1];
  if (!end) return knots[0][1];
  const [a, x] = knots[end - 1];
  const [b, y] = knots[end];
  return x + (y - x) * ((time - a) / (b - a));
}

function motion(knots, { gap, stepAt = Infinity, driftAt = Infinity, end = knots.at(-1)[0] } = {}) {
  const frames = [];
  for (let i = 0; i <= Math.round(end / .08); i++) {
    const t = i * .08;
    const knee = curve(knots, t);
    const radians = knee * Math.PI / 360;
    const kneeX = 180 + Math.sin(radians) * 90;
    const kneeY = 350 - Math.cos(radians) * 90;
    const hipY = 350 - Math.cos(radians) * 180;
    const shift = t >= stepAt ? -32 : 0;
    const pose = Array(33).fill(null);
    const points = { shoulder: [190, hipY - 85], hip: [180, hipY], knee: [kneeX, kneeY],
      ankle: [180, 350], heel: [159 + shift, 358], toe: [211 + shift, 358] };
    for (const [joint, [x, y]] of Object.entries(points)) pose[JOINTS[joint][1]] = { x, y, v: .98, manual: true };
    const x = t >= driftAt ? 180 - Math.min(42, (t - driftAt) * 120) : 180;
    frames.push({ i, t, pose: gap?.(t) ? null : pose, bar: { x, y: hipY - 85, score: .95 } });
  }
  return frames;
}

const complete = [[0, 9], [.48, 9], [1.36, 104], [1.60, 104], [2.4, 9], [2.8, 9]];

test('bundled measurements preserve two complete reps and existing 2D results', () => {
  const analysis = analyzeSquat(sample.samples, sample.settings);
  assert.deepEqual(analysis.reps.map(r => [r.status, r.start, r.bottom, r.end]), [
    ['complete', 1.44, 2.32, 3.52], ['complete', 4.68, 5.52, 6.8],
  ]);
  assert.ok(analysis.reps.every(r => r.depth < 0 && r.knee > 85 && r.knee < 120 && r.excursion > 30));
  assert.ok(analysis.reps.every(r => r.velocity.reason === 'needs-calibration'));
});

test('completed ascent starts after a pause and reports calibrated average and peak', () => {
  const { reps: [rep] } = analyzeSquat(motion(complete), settings);
  assert.equal(rep.status, 'complete');
  assert.ok(rep.ascentStart >= 1.60 && rep.ascentStart < 1.76);
  assert.ok(rep.ascentEnd > 2.15 && rep.ascentEnd <= 2.4);
  assert.ok(rep.velocity.average > 0 && rep.velocity.peak > rep.velocity.average);
  assert.equal(rep.velocity.partial, false);
});

test('a short return to standing remains a shallow attempt', () => {
  const { reps } = analyzeSquat(motion([[0, 9], [.48, 9], [.96, 38], [1.44, 9], [1.76, 9]]), settings);
  assert.equal(reps.length, 1);
  assert.equal(reps[0].status, 'aborted');
  assert.equal(reps[0].endReason, 'standing');
});

test('a descent cut before the ascent and an ascent cut before standing remain visible', () => {
  for (const end of [1.04, 1.92]) {
    const analysis = analyzeSquat(motion(complete, { end }), settings);
    const [rep] = analysis.reps;
    assert.equal(rep.status, 'incomplete');
    assert.equal(rep.endReason, 'clip-end');
    assert.equal(rep.velocity.reason, 'incomplete-ascent');
    assert.equal(observations(analysis, rep).find(n => n.title === 'Incomplete rep').time, rep.end);
  }
});

test('a clip that starts in the hole keeps the visible ascent with an unknown start', () => {
  const { reps } = analyzeSquat(motion([[0, 103], [.24, 103], [1.2, 9], [1.6, 9]]), settings);
  assert.equal(reps.length, 1);
  const [rep] = reps;
  assert.equal(rep.status, 'incomplete');
  assert.equal(rep.startKnown, false);
  assert.equal(rep.ascent > .6, true);
  assert.equal(rep.descent, null);
  assert.equal(rep.velocity.reason, 'incomplete-ascent');
});

test('a partial remains incomplete when the entire clip is filmed below standing', () => {
  const { reps: [rep] } = analyzeSquat(motion([[0, 38], [.32, 38], [1.12, 104], [2, 36], [2.4, 36]]), settings);
  assert.equal(rep.status, 'incomplete');
  assert.equal(rep.startKnown, false);
  assert.equal(rep.endReason, 'clip-end');
});

test('a failed rise anchors the note at the reversal and limits velocity to the initial rise', () => {
  const frames = motion([[0, 9], [.48, 9], [1.28, 102], [1.6, 102], [2.08, 55], [2.64, 112], [2.96, 112]]);
  const analysis = analyzeSquat(frames, settings);
  assert.equal(analysis.reps.length, 1);
  const [rep] = analysis.reps;
  assert.equal(rep.status, 'interrupted');
  assert.ok(rep.ascentEnd >= 2 && rep.ascentEnd < 2.24);
  assert.ok(rep.reversalTime > rep.ascentEnd && rep.reversalTime < 2.60);
  assert.ok(rep.bottom < 1.9);
  assert.equal(rep.velocity.partial, true);
  const note = observations(analysis, rep).find(n => n.title === 'Possible failed ascent');
  assert.equal(note.time, rep.reversalTime);
});

test('a reversal followed by standing preserves one completed rep and flags the reversal', () => {
  const f = motion([[0, 9], [.48, 9], [1.28, 102], [1.6, 102], [2.08, 55], [2.64, 112], [3.6, 9], [4, 9]]);
  const a = analyzeSquat(f, settings);
  assert.equal(a.reps.length, 1);
  assert.equal(a.reps[0].status, 'complete');
  assert.ok(observations(a, a.reps[0]).some(n => n.title === 'Ascent reversed before standing'));
});

test('stall and a persistent backward foot step get their own review frames', () => {
  const f = motion([[0, 9], [.48, 9], [1.28, 102], [1.6, 102], [2.08, 58], [3, 58]], { stepAt: 1.96 });
  const a = analyzeSquat(f, settings);
  const [rep] = a.reps;
  assert.equal(rep.status, 'incomplete');
  assert.ok(rep.stallTime > 2 && rep.stallTime < rep.end);
  const notes = observations(a, rep);
  const balance = notes.find(n => n.title === 'Possible balance adjustment');
  assert.match(balance.detail, /backward/);
  assert.equal(balance.time, 2);
  assert.ok(notes.some(n => n.title === 'Ascent stalled' && n.time === rep.stallTime));
});

test('visibility gaps, standing-only clips and unconfirmed side views do not become complete reps', () => {
  const gap = analyzeSquat(motion(complete, { gap: t => t > 1.20 && t < 2.02 }), settings);
  assert.ok(gap.reps.some(r => r.endReason === 'tracking-gap'));
  assert.ok(gap.reps.every(r => r.status !== 'complete'));
  assert.equal(analyzeSquat(motion([[0, 42], [2, 41]]), settings).reps.length, 0);
  assert.equal(analyzeSquat(motion(complete), { ...settings, view: false }).reps.length, 0);
  const hidden = sample.samples.map(f => ({ ...f, pose: f.pose?.map(p => p && ({ ...p, v: .2 })) }));
  assert.equal(analyzeSquat(hidden, settings).reps.length, 0);
});

test('backward drift links to the greatest measured deviation on the sample', () => {
  const analysis = analyzeSquat(sample.samples, sample.settings);
  const [rep] = analysis.reps;
  const note = observations(analysis, rep).find(n => n.title === 'Bar moved backward on ascent');
  assert.equal(note.time, rep.driftTime);
  assert.equal(note.time, 3.52);
  assert.notEqual(note.time, rep.bottom);
  assert.ok(sample.samples.find(f => f.t === note.time)?.bar);
});

test('stale and low-coverage tracking suppress unreliable movement estimates', () => {
  const stale = analyzeSquat(sample.samples, { ...sample.settings, scale: .2, trackingStale: true });
  assert.ok(stale.reps.every(r => r.drift === null && r.velocity.reason === 'needs-rescan'));
  const sparse = sample.samples.map((f, index) => ({ ...f, bar: index % 4 ? null : f.bar }));
  assert.ok(analyzeSquat(sparse, settings).reps.every(r => r.excursion === null && r.drift === null));
});

test('a persistent bar drop before the lifter stands is an interrupted loaded attempt', () => {
  const frames = motion(complete);
  const released = [[1.60, 155], [1.92, 113], [2.16, 151], [2.80, 151]];
  for (const f of frames) {
    if (f.t >= 1.60) f.bar.y = curve(released, f.t);
  }
  const analysis = analyzeSquat(frames, settings);
  const [rep] = analysis.reps;
  assert.equal(rep.status, 'interrupted');
  assert.equal(rep.endReason, 'bar-drop');
  assert.ok(rep.ascentEnd < rep.barDropTime && rep.barDropTime < rep.end);
  assert.equal(rep.velocity.partial, true);
  assert.equal(observations(analysis, rep).find(n => n.title === 'Bar dropped before standing').time, rep.barDropTime);

  const uncertain = frames.map(f => f.t >= 1.92 ? { ...f, bar: { ...f.bar, score: .70 } } : f);
  assert.equal(analyzeSquat(uncertain, settings).reps[0].status, 'complete');
});

test('the provisional path keeps pose results and gates calibrated values and drift', () => {
  const frames = motion(complete).map((f, index) => ({ ...f, bar: { ...f.bar, provisional: true, automaticSeed: index === 3 } }));
  const analysis = analyzeSquat(frames, settings);
  assert.equal(analysis.automaticPlateTime, .24);
  assert.equal(analysis.quality, 'Provisional path');
  assert.equal(analysis.reps[0].status, 'complete');
  assert.equal(analysis.reps[0].velocity.reason, 'unconfirmed-plate');
  assert.equal(analysis.reps[0].excursion, null);
  assert.equal(analysis.reps[0].drift, null);
});
