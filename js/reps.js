const POSE_GAP = .35;
const MIN_ATTEMPT = .28;
const ENTRY_FLEXION = 18;
const LOCKOUT_TOLERANCE = 13;
const MAX_STANDING_FLEXION = 20;
const FULL_MOVEMENT = 38;
const REVERSAL_FLEXION = 15;

function consecutive(a, b) {
  return b && b.t - a.t <= .17;
}

function phases(segment, leg) {
  let deepest = segment[0];
  let extended = null;
  let rising = null;
  let turn = null;
  let reversal = null;
  let reversalStart = null;
  const hipChange = leg ? leg * .025 : 0;
  for (const frame of segment) {
    if (!turn) {
      if (frame.knee >= deepest.knee) deepest = frame;
      const hipRose = !hipChange || frame.hipY === null || deepest.hipY === null ||
        deepest.hipY - frame.hipY >= hipChange;
      if (deepest.knee - frame.knee >= 13 && hipRose) {
        if (rising && consecutive(rising, frame)) {
          turn = rising;
          extended = frame;
        } else rising = frame;
      } else rising = null;
    } else {
      if (frame.knee < extended.knee) {
        extended = frame;
        reversalStart = null;
      }
      const hipDropped = !hipChange
        ? frame.knee - extended.knee >= 22
        : Number.isFinite(frame.hipY) && Number.isFinite(extended.hipY) && frame.hipY - extended.hipY >= hipChange;
      if (extended.knee >= 10 && frame.knee - extended.knee >= REVERSAL_FLEXION && hipDropped) {
        if (reversalStart && consecutive(reversalStart, frame)) {
          reversal = reversalStart;
          break;
        }
        reversalStart = frame;
      } else reversalStart = null;
    }
  }

  const descent = segment.filter(f => f.t <= (turn?.t ?? Infinity));
  const deepestFrames = descent.filter(f => f.knee >= deepest.knee - 15 && Number.isFinite(f.depth));
  const bottom = deepestFrames.reduce((best, f) => !Number.isFinite(best.depth) || f.depth > best.depth ? f : best, deepest);
  if (!turn) return { bottom, ascentStart: null, ascentEnd: null, reversalTime: null };
  // End the bottom pause at the last near-maximum flexion before sustained extension.
  const start = descent.findLast(f => f.t < turn.t && f.knee >= deepest.knee - 4) ?? deepest;
  return { bottom, ascentStart: start.t, ascentEnd: reversal ? extended.t : segment.at(-1).t,
    reversalTime: reversal?.t ?? null };
}

function endAttempt(segment, endReason, startKnown, standing, leg) {
  if (segment.length < 4) return null;
  const first = segment[0];
  const last = segment.at(-1);
  const knees = segment.map(f => f.knee);
  const range = Math.max(...knees) - Math.min(...knees, startKnown ? standing : Infinity);
  if (last.t - first.t < MIN_ATTEMPT || range < ENTRY_FLEXION) return null;
  const { bottom, ascentStart, ascentEnd, reversalTime } = phases(segment, leg);
  let status = 'incomplete';
  if (endReason === 'standing' && startKnown) {
    status = Math.max(...knees) - standing >= FULL_MOVEMENT ? 'complete' : 'aborted';
  } else if (reversalTime !== null) status = 'interrupted';

  let stallTime = null;
  if (endReason !== 'standing' && reversalTime === null && ascentStart !== null) {
    const tail = segment.filter(f => f.t > ascentStart && last.t - f.t <= .65);
    const hips = tail.map(f => f.hipY).filter(Number.isFinite);
    const flexion = tail.map(f => f.knee);
    if (tail.length >= 5 && last.t - tail[0].t >= .45 && last.knee > standing + 20 &&
      Math.max(...flexion) - Math.min(...flexion) <= 6 &&
      hips.length === tail.length && leg && Math.max(...hips) - Math.min(...hips) < leg * .025) {
      stallTime = tail[0].t;
    }
  }
  return { start: first.t, end: last.t, bottom: bottom.t, bottomFrame: bottom,
    status, startKnown, endReason, ascentStart, ascentEnd, reversalTime, stallTime };
}

export function detectReps(frames, leg) {
  const valid = frames.filter(f => Number.isFinite(f.knee));
  if (valid.length < 4) return [];
  const knees = valid.map(f => f.knee).sort((a, b) => a - b);
  // Cap the baseline so an entirely flexed clip cannot define its own standing threshold.
  const standing = Math.min(MAX_STANDING_FLEXION, knees[Math.floor(knees.length * .12)]);
  const upright = standing + LOCKOUT_TOLERANCE;
  const entry = standing + ENTRY_FLEXION;
  const reps = [];
  let segment = [];
  let startKnown = false;
  let sawStanding = false;
  let previous = null;
  let firstUpright = null;

  function finish(reason) {
    const rep = endAttempt(segment, reason, startKnown, standing, leg);
    if (rep) reps.push(rep);
    segment = [];
    firstUpright = null;
  }

  for (const frame of valid) {
    const newRun = !previous || frame.t - previous.t > POSE_GAP;
    if (newRun) {
      finish('tracking-gap');
      sawStanding = false;
      startKnown = false;
      if (frame.knee > upright) segment.push(frame);
    } else if (segment.length) {
      segment.push(frame);
      if (frame.knee > upright) firstUpright = null;
      else if (!firstUpright) firstUpright = frame;
      else {
        // The confirmation sample is outside the rep. Keep the actual first standing time.
        segment.pop();
        finish('standing');
        sawStanding = true;
      }
    } else if (frame.knee >= entry) {
      startKnown = sawStanding;
      segment.push(previous, frame);
    }
    if (!segment.length && frame.knee <= upright) sawStanding = true;
    previous = frame;
  }
  const lastTime = frames.at(-1).t;
  finish(lastTime - valid.at(-1).t > POSE_GAP ? 'tracking-gap' : 'clip-end');
  return reps;
}
