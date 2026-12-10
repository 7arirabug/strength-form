import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canFollow, createTracker, follow, mergeTracks } from '../js/tracker.js';
import { plateCandidateForPose, plateMovesWithLifter, suggestPlateCenter } from '../js/plate-center.js';

function image(targets = [], bright = true) {
  const w = 200;
  const h = 156;
  const g = new Float32Array(w * h).fill(58);
  for (const [x, y] of targets) {
    for (let dy = -9; dy <= 9; dy++) {
      for (let dx = -9; dx <= 9; dx++) {
        const texture = Math.abs(dx * 31 + dy * 17 + dx * dy * 13) % 221;
        g[(y + dy) * w + x + dx] = bright ? texture : 24 + texture * .7;
      }
    }
  }
  return { g, w, h };
}

const checkPoint = (result, x, y) => assert.ok(result && Math.hypot(result.x - x, result.y - y) < .55);

test('manual seed stays accurate with motion, brightness changes and a short occlusion', () => {
  const tracker = createTracker({ x: 60, y: 80 }, image([[60, 80]]), 1);
  for (let i = 1; i <= 5; i++) {
    const x = 60 + i * 2;
    const y = 80 - i * 3;
    checkPoint(follow(tracker, image([[x, y]], i % 2), 1), x, y);
  }
  assert.equal(follow(tracker, image(), 1), null);
  checkPoint(follow(tracker, image([[74, 59]]), 1), 74, 59);
});

test('tracking can recover after more than the old five-frame failure limit', () => {
  const tracker = createTracker({ x: 62, y: 96 }, image([[62, 96]]), 1, null, { x: 74, y: 88 });
  for (let i = 0; i < 7; i++) assert.equal(follow(tracker, image(), 1), null);
  assert.ok(canFollow(tracker));
  assert.equal(follow(tracker, image([[69, 61]]), 1, { x: 81, y: 53 }), null);
  const recovered = follow(tracker, image([[69, 59]]), 1, { x: 81, y: 51 });
  checkPoint(recovered, 69, 59);
  assert.equal(recovered.recovered, true);
  checkPoint(follow(tracker, image([[69, 57]]), 1), 69, 57);
});

test('ambiguous and permanently lost tracks preserve gaps', () => {
  const tracker = createTracker({ x: 90, y: 78 }, image([[90, 78]]), 1);
  for (let i = 0; i < 4; i++) assert.equal(follow(tracker, image(), 1), null);
  for (let i = 0; i < 20; i++) assert.equal(follow(tracker, image([[72, 78], [108, 78]]), 1), null);
  assert.equal(canFollow(tracker), false);
  assert.equal(mergeTracks({ x: 10, y: 10, score: .99, recovered: true }, { x: 56, y: 55, score: .75 }, 1), null);
});

function discs(centers) {
  const { g, w, h } = image();
  g.fill(195);
  for (const [cx, cy] of centers) {
    for (let y = cy - 25; y <= cy + 25; y++) {
      for (let x = cx - 25; x <= cx + 25; x++) {
        if (Math.hypot(x - cx, y - cy) < 24) g[y * w + x] = 45;
      }
    }
  }
  return { g, w, h };
}

test('round-rim suggestion is bounded and abstains on ambiguous or flat frames', () => {
  const clear = suggestPlateCenter(discs([[76, 80]]), { x: 93, y: 81 });
  assert.ok(clear && Math.hypot(clear.x - 76, clear.y - 80) <= 2);
  assert.equal(suggestPlateCenter(discs([[65, 80], [117, 80]]), { x: 91, y: 80 }), null);
  assert.equal(suggestPlateCenter(image(), { x: 90, y: 80 }), null);
  assert.equal(suggestPlateCenter(discs([[76, 80]]), { x: 180, y: 30 }), null);
});

test('suggestion rejects round gym objects ahead of or too far above the shoulder', () => {
  const hint = { x: 90, y: 80 };
  const anatomy = { direction: 1, torsoLength: 48 };
  assert.equal(suggestPlateCenter(discs([[116, 80]]), hint, null, anatomy), null);
  const behind = suggestPlateCenter(discs([[74, 80], [125, 80]]), hint, null, anatomy);
  assert.ok(behind && Math.abs(behind.x - 74) < 2);
  assert.equal(suggestPlateCenter(discs([[90, 45]]), hint, null, anatomy), null);
});

test('automatic bootstrap needs corresponding plate and body motion at consistent radius', () => {
  const pose = (dy, v = .98) => {
    const points = Array(33).fill(null);
    const locations = { 12: [90, 62], 24: [92, 112], 26: [92, 132], 28: [92, 150],
      30: [83, 151], 32: [111, 152] };
    for (const [i, [x, y]] of Object.entries(locations)) points[i] = { x, y: y + dy, v };
    return points;
  };
  const settings = { side: 'right', facing: 'right' };
  const before = plateCandidateForPose(discs([[76, 62]]), 1, pose(0), settings);
  assert.ok(before);
  const after = plateCandidateForPose(discs([[76, 73]]), 1, pose(11), settings, { prior: before });
  assert.ok(after);
  const first = { ...before, t: 0 };
  const second = { ...after, t: .24 };
  assert.ok(plateMovesWithLifter(first, second));
  assert.equal(plateMovesWithLifter(first, { ...second, y: before.y }), false);
  assert.equal(plateMovesWithLifter(first, { ...second, radius: before.radius * .7 }), false);
  assert.equal(plateMovesWithLifter(first, { ...second, shoulderY: before.shoulderY }), false);
  assert.equal(plateMovesWithLifter(first, { ...second, t: 1.4 }), false);
  assert.equal(plateCandidateForPose(discs([[76, 62]]), 1, pose(0, .45), settings), null);
});

test('dormant tracking can re-enter near its verified appearance without inventing the gap', () => {
  const seed = { x: 70, y: 80 };
  const shoulder = { x: 90, y: 72 };
  const tracker = createTracker(seed, image([[70, 80]]), 1, null, shoulder);
  for (let i = 0; i < 21; i++) assert.equal(follow(tracker, image(), 1, { x: 90, y: 111 }, i * .08), null);
  const appears = image([[71, 81]]);
  assert.equal(canFollow(tracker, { x: 90, y: 130 }, 1, 2), false);
  assert.equal(follow(tracker, appears, 1, { x: 91, y: 73 }, 2), null);
  const point = follow(tracker, appears, 1, { x: 91, y: 73 }, 2.08);
  checkPoint(point, 71, 81);
  assert.equal(point.recovered, true);
});
