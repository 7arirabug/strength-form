import { clamp, median } from './geometry.js';

export const strongBar = p => Boolean(p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
  (p.manual || p.score >= .82));

function continuous(a, b) {
  return b && b.t - a.t <= .16;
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

// Estimate upward motion in the image plane, using the calibrated plate scale (cm/px).
export function concentricVelocity(frames, rep, scale) {
  if (!Number.isFinite(scale) || scale <= 0) return { reason: 'needs-calibration' };
  const { ascentStart, ascentEnd, endReason, reversalTime, bottom, start, startKnown } = rep;
  if (!Number.isFinite(ascentStart) || !Number.isFinite(ascentEnd) || ascentEnd - ascentStart < .24 ||
    (endReason !== 'standing' && reversalTime === null) || (!startKnown && bottom - start < .25)) {
    return { reason: 'incomplete-ascent' };
  }
  const phase = frames.filter(f => f.t >= ascentStart && f.t <= ascentEnd);
  const first = phase[0];
  const last = phase.at(-1);
  if (phase.length < 4 || first.t - ascentStart > .085 || ascentEnd - last.t > .085 ||
    phase.some((f, index) => !strongBar(f.bar) || (index && !continuous(phase[index - 1], f)))) {
    return { reason: 'limited-tracking' };
  }
  const rise = (first.bar.y - last.bar.y) * scale;
  if (rise < 2) return { reason: 'no-clear-rise' };
  const maxJump = Math.max(2, rise * .12) / scale;
  if (phase.some((f, index) => {
    const before = phase[index - 1];
    const after = phase[index + 1];
    if (!before || !after) return false;
    const min = Math.min(before.bar.y, after.bar.y);
    const max = Math.max(before.bar.y, after.bar.y);
    return f.bar.y < min - maxJump || f.bar.y > max + maxJump;
  })) return { reason: 'limited-tracking' };
  const average = upwardRate(first, last, scale);

  let peak = -Infinity;
  let peakTime = null;
  for (const center of phase) {
    const window = phase.filter(f => Math.abs(f.t - center.t) <= .15);
    if (window.length < 3 || window.at(-1).t - window[0].t < .145) continue;
    const rates = [];
    for (let i = 0; i < window.length - 1; i++) {
      for (let j = i + 1; j < window.length; j++) {
        const a = window[i];
        const b = window[j];
        if (b.t - a.t >= .065) rates.push(upwardRate(a, b, scale));
      }
    }
    const rate = median(rates);
    if (rate !== null && rate > peak) {
      peak = rate;
      peakTime = clamp((window[0].t + window.at(-1).t) / 2, first.t, last.t);
    }
  }
  if (peakTime === null) return { reason: 'limited-tracking' };
  return { average, peak, peakTime, start: first.t, end: last.t, partial: reversalTime !== null };
}
