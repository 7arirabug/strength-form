import { median } from './geometry.js';

export const strongBar = p => Boolean(p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
  !p.provisional && (p.manual || p.score >= .82));

function continuous(a, b) {
  return b && b.t > a.t && b.t - a.t <= .16 + 1e-8;
}

// Maximum backward displacement within a continuous, high-confidence part of the ascent.
export function backwardDrift(frames, direction) {
  if (!direction) return null;
  let mostForward = null;
  let previous = null;
  let count = 0;
  let result = null;
  for (const frame of frames) {
    if (!strongBar(frame.bar)) {
      mostForward = previous = null;
      count = 0;
      continue;
    }
    if (!previous || !continuous(previous, frame)) {
      mostForward = frame;
      count = 0;
    }
    const distance = (mostForward.bar.x - frame.bar.x) * direction;
    count++;
    if (count >= 3 && (!result || distance > result.distance)) {
      result = { distance: Math.max(0, distance), time: frame.t };
    }
    if (distance < 0) mostForward = frame;
    previous = frame;
  }
  return result;
}

const upwardRate = (a, b, scale) => (a.bar.y - b.bar.y) * scale / (100 * (b.t - a.t));

// A robust local slope over true sample times keeps an isolated velocity spike from setting the peak.
function velocityCurve(phase, scale) {
  return phase.flatMap(center => {
    const window = phase.filter(f => Math.abs(f.t - center.t) <= .15 + 1e-8);
    if (window.length < 3 || window.at(-1).t - window[0].t < .145) return [];
    const rates = [];
    for (let i = 0; i < window.length - 1; i++) {
      for (let j = i + 1; j < window.length; j++) {
        const a = window[i];
        const b = window[j];
        if (b.t - a.t >= .065) rates.push(upwardRate(a, b, scale));
      }
    }
    const value = median(rates);
    return value === null ? [] : [{ t: center.t, value }];
  });
}

function stickingPoint(points, phase, risePx) {
  const phaseStart = phase[0];
  const phaseEnd = phase.at(-1);
  let best = null;
  let largestDip = 0;
  const maxAround = (time, before) => Math.max(-Infinity, ...points.filter(p => {
    const gap = (p.t - time) * (before ? -1 : 1);
    return gap >= .16 - 1e-8 && gap <= .65;
  }).map(p => p.value));
  for (let i = 1; i < points.length - 1; i++) {
    const point = points[i];
    const { t, value } = point;
    if (t - phaseStart.t < .20 || phaseEnd.t - t < .20 || value < -.035) continue;
    const frame = phase.find(f => f.t === t);
    const progress = (phaseStart.bar.y - frame.bar.y) / risePx;
    if (progress < .12 || progress > .85 || value > points[i - 1].value || value > points[i + 1].value) continue;
    const surrounding = Math.min(maxAround(t, true), maxAround(t, false));
    const dip = surrounding - value;
    const neighbor = Math.min(points[i - 1].value, points[i + 1].value);
    if (dip >= Math.max(.09, surrounding * .25) && dip > largestDip && neighbor - value <= dip * .55) {
      largestDip = dip;
      best = { time: t, value };
    }
  }
  return best;
}

function endpointJump(points, scale, riseCm) {
  const [a, b, c, d] = points;
  const edgeRate = Math.abs(upwardRate(a, b, scale));
  const neighbors = Math.max(Math.abs(upwardRate(b, c, scale)), Math.abs(upwardRate(c, d, scale)));
  const edgeTravel = Math.abs(a.bar.y - b.bar.y) * scale;
  return edgeTravel > Math.max(3, riseCm * .22) && edgeRate > Math.max(1, neighbors * 3);
}

// Estimate upward motion in the image plane, using the calibrated plate scale (cm/px).
export function concentricVelocity(frames, rep, scale) {
  if (!Number.isFinite(scale) || scale <= 0) return { reason: 'needs-calibration' };
  const { ascentStart, ascentEnd, endReason, reversalTime, barDropTime, bottom, start, startKnown } = rep;
  const partial = Number.isFinite(reversalTime) || Number.isFinite(barDropTime);
  if (!Number.isFinite(ascentStart) || !Number.isFinite(ascentEnd) || ascentEnd - ascentStart < .24 ||
    (endReason !== 'standing' && !partial) || (!startKnown && bottom - start < .25)) {
    return { reason: 'incomplete-ascent' };
  }
  const phase = frames.filter(f => f.t >= ascentStart && f.t <= ascentEnd);
  const first = phase[0];
  const last = phase.at(-1);
  if (phase.length < 4 || first.t - ascentStart > .085 || ascentEnd - last.t > .085 ||
    phase.some((f, index) => !strongBar(f.bar) || (index && !continuous(phase[index - 1], f)))) {
    return { reason: 'limited-tracking' };
  }
  const risePx = first.bar.y - last.bar.y;
  const riseCm = risePx * scale;
  if (riseCm < 2) return { reason: 'no-clear-rise' };
  const endpoints = [phase.slice(0, 4), phase.slice(-4).reverse()];
  if (endpoints.some(points => endpointJump(points, scale, riseCm))) return { reason: 'limited-tracking' };
  const maxJump = Math.max(2, riseCm * .12) / scale;
  if (phase.some((f, index) => {
    const before = phase[index - 1];
    const after = phase[index + 1];
    if (!before || !after) return false;
    const min = Math.min(before.bar.y, after.bar.y);
    const max = Math.max(before.bar.y, after.bar.y);
    return f.bar.y < min - maxJump || f.bar.y > max + maxJump;
  })) return { reason: 'limited-tracking' };

  const profile = velocityCurve(phase, scale);
  const fastest = profile.reduce((best, p) => !best || p.value > best.value ? p : best, null);
  if (!fastest) return { reason: 'limited-tracking' };
  return {
    average: upwardRate(first, last, scale), peak: fastest.value, peakTime: fastest.t,
    start: first.t, end: last.t, partial, riseMeters: riseCm / 100, profile,
    sticking: rep.status === 'complete' && !partial ? stickingPoint(profile, phase, risePx) : null,
  };
}

// Compare like-length completed ascents within one clip. The comparison never uses a partial rise.
export function velocityLoss(reps) {
  const eligible = reps.filter(r => r.status === 'complete' && !r.velocity.partial &&
    Number.isFinite(r.velocity.average) && r.velocity.average > 0);
  for (const rep of eligible) {
    const range = rep.velocity.riseMeters;
    const similar = eligible.filter(r => {
      const otherRange = r.velocity.riseMeters;
      return Math.max(range, otherRange) <= Math.min(range, otherRange) * 1.18;
    });
    if (similar.length < 2) continue;
    const best = similar.reduce((fastest, r) => r.velocity.average > fastest.velocity.average ? r : fastest);
    rep.velocity.lossPct = 100 * (1 - rep.velocity.average / best.velocity.average);
    rep.velocity.referenceRep = reps.indexOf(best) + 1;
  }
}

// A lifter may stand after the bar has dropped onto safeties. Require a clear, tracked rise and drop
// before standing, plus an unrecovered finish height. Ordinary lockout settling stays below the gate.
export function droppedBar(frames, rep, leg, scale) {
  if (rep.status !== 'complete' || !Number.isFinite(rep.ascentStart) || rep.end - rep.ascentStart < .42) return null;
  const start = frames.filter(f => f.t >= rep.start && f.t <= rep.start + .18);
  const ascent = frames.filter(f => f.t >= rep.ascentStart && f.t <= rep.end);
  if (start.length < 2 || ascent.length < 6 || [...start, ...ascent].some(f => !strongBar(f.bar)) ||
    ascent.some((f, i) => i > 0 && !continuous(ascent[i - 1], f))) return null;
  const standingY = median(start.map(f => f.bar.y));
  const bottomY = ascent[0].bar.y;
  const range = bottomY - standingY;
  if (range < (leg ? leg * .12 : Infinity)) return null;
  const threshold = Math.max(range * .20, scale ? 4 / scale : leg * .065);
  const finish = ascent.filter(f => f.t >= rep.end - .17);
  if (finish.length < 2 || finish.some(f => f.bar.y < standingY + threshold)) return null;

  let highest = ascent[0];
  for (let i = 1; i < ascent.length - 1; i++) {
    const f = ascent[i];
    if (f.bar.y < highest.bar.y) highest = f;
    if (highest.t - ascent[0].t < .20 || bottomY - highest.bar.y < threshold) continue;
    if (f.bar.y - highest.bar.y >= threshold && ascent[i + 1].bar.y - highest.bar.y >= threshold) {
      return { time: f.t, highestTime: highest.t };
    }
  }
  return null;
}
