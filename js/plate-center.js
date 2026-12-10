import { angle, apparentSide, clamp, CLEAR, distance, JOINTS, usable } from './geometry.js';

const rays = Array.from({ length: 24 }, (_, i) => {
  const theta = 2 * Math.PI * i / 24;
  return [Math.cos(theta), Math.sin(theta)];
});

function rimScore(image, x, y, radius) {
  const { g, w, h } = image;
  if (x - radius < 3 || y - radius < 3 || x + radius >= w - 3 || y + radius >= h - 3) return 0;
  const sides = [0, 0, 0, 0];
  let edge = 0;
  let polarity = 0;
  const span = clamp(Math.round(radius * .08), 2, 4);
  for (const [i, [dx, dy]] of rays.entries()) {
    const sample = r => g[Math.round(y + dy * r) * w + Math.round(x + dx * r)];
    const difference = sample(radius + span) - sample(radius - span);
    if (Math.abs(difference) < 17) continue;
    sides[Math.floor(i / 6)]++;
    edge += Math.min(70, Math.abs(difference));
    polarity += Math.sign(difference);
  }
  const total = sides.reduce((sum, n) => sum + n, 0);
  return total >= 16 && sides.every(n => n >= 3) && Math.abs(polarity) / total >= .38
    ? edge / rays.length * (.8 + .2 * Math.abs(polarity) / total) : 0;
}

// A bounded radial-contrast search around the visible shoulder. It only supplies a reviewable suggestion.
export function suggestPlateCenter(image, shoulder, expectedRadius, { direction = 0, torsoLength, reference } = {}) {
  const { w, h } = image;
  if (!shoulder || !Number.isFinite(shoulder.x) || !Number.isFinite(shoulder.y)) return null;
  const side = Math.min(w, h);
  const low = expectedRadius ? Math.max(8, expectedRadius * .8) : Math.max(9, side * .06, (torsoLength || 0) * .22);
  const high = expectedRadius ? Math.min(side * .38, expectedRadius * 1.2)
    : Math.min(side * .25, torsoLength ? torsoLength * .58 : Infinity);
  const centerX = clamp(Math.round(shoulder.x), 0, w - 1);
  const centerY = clamp(Math.round(shoulder.y), 0, h - 1);
  const reachX = Math.ceil(side * .19);
  const reachY = Math.ceil(Math.min(side * .17, torsoLength ? torsoLength * .51 : Infinity));
  const toleranceX = torsoLength ? torsoLength * .12 : side * .06;
  const plausible = (x, y) => (!direction || (x - centerX) * direction <= toleranceX) &&
    (!reference || Math.hypot(reference.x - x, reference.y - y) <= (torsoLength || side * .45) * .23);
  const radiusStep = expectedRadius ? 2 : 3;
  const candidates = [];
  let best = null;
  for (let y = centerY - reachY; y <= centerY + reachY; y += 3) {
    for (let x = centerX - reachX; x <= centerX + reachX; x += 3) {
      if (!plausible(x, y)) continue;
      for (let radius = Math.round(low); radius <= high; radius += radiusStep) {
        const score = rimScore(image, x, y, radius);
        if (score < 21) continue;
        const candidate = { x, y, radius, score };
        candidates.push(candidate);
        if (!best || score > best.score) best = candidate;
      }
    }
  }
  if (!best) return null;

  const coarse = best;
  for (let y = coarse.y - 2; y <= coarse.y + 2; y++) {
    for (let x = coarse.x - 2; x <= coarse.x + 2; x++) {
      if (!plausible(x, y)) continue;
      for (let radius = Math.max(8, coarse.radius - 2); radius <= coarse.radius + 2; radius++) {
        const score = rimScore(image, x, y, radius);
        if (score > best.score) best = { x, y, radius, score };
      }
    }
  }
  const ambiguous = candidates.some(c => Math.hypot(c.x - best.x, c.y - best.y) > best.radius * .42 &&
    c.score >= best.score * .89);
  return ambiguous ? null : best;
}

export function plateCandidateForPose(image, ratio, pose, settings, { reference, prior, expectedRadius } = {}) {
  const { side, facing } = settings;
  const index = side === 'auto' ? apparentSide([{ pose }]) : side === 'left' ? 0 : 1;
  const joint = name => pose?.[JOINTS[name][index]];
  const shoulder = joint('shoulder');
  const hip = joint('hip');
  const heel = joint('heel');
  const toe = joint('toe');
  const footAxis = usable(heel) && usable(toe) ? toe.x - heel.x : 0;
  const direction = facing === 'left' ? -1 : facing === 'right' ? 1 : Math.abs(footAxis) >= 6 ? Math.sign(footAxis) : 0;
  const kneeAngle = angle(hip, joint('knee'), joint('ankle'));
  if (!usable(shoulder) || shoulder.v < CLEAR || !usable(hip) || hip.v < CLEAR || !direction ||
    kneeAngle === null || kneeAngle < (prior ? 122 : 145)) return null;

  const local = p => ({ x: p.x * ratio, y: p.y * ratio });
  const shifted = prior && { x: prior.x + shoulder.x - prior.shoulderX, y: prior.y + shoulder.y - prior.shoulderY };
  const hint = reference ?? shifted;
  const expected = expectedRadius ?? prior?.radius;
  const match = suggestPlateCenter(image, local(shoulder), expected ? expected * ratio : null,
    { direction, torsoLength: distance(shoulder, hip) * ratio, reference: hint ? local(hint) : null });
  return match && {
    x: match.x / ratio, y: match.y / ratio, radius: match.radius / ratio, score: match.score,
    shoulderX: shoulder.x, shoulderY: shoulder.y,
  };
}

// A rack plate may look right in one frame. Require consistent size and visible
// vertical movement with the shoulder before starting a provisional path.
export function plateMovesWithLifter(earlier, later) {
  if (!earlier || !later || earlier.score < 32 || later.score < 32) return false;
  const gap = later.t - earlier.t;
  if (gap < .10 || gap > .9) return false;
  const { radius } = earlier;
  const ratio = later.radius / radius;
  const moved = later.y - earlier.y;
  const shoulderMoved = later.shoulderY - earlier.shoulderY;
  return ratio >= .82 && ratio <= 1.22 && Math.abs(moved) >= radius * .14 &&
    Math.sign(moved) === Math.sign(shoulderMoved) && Math.abs(shoulderMoved - moved) <= radius * .36 &&
    Math.abs((later.x - earlier.x) - (later.shoulderX - earlier.shoulderX)) <= radius * .34;
}
