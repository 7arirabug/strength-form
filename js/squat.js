import { angle, apparentSide, CLEAR, distance, jointsAt, median, percent, usable } from './geometry.js';

export const SQUAT = {
  name: 'High-bar squat',
  measure: analyzeSquat,
};

function measureFrame(joints, direction) {
  const { shoulder, hip, knee, ankle, heel, toe } = joints;
  const kneeAngle = angle(hip, knee, ankle);
  const hipAngle = angle(shoulder, hip, knee);
  const ankleAngle = angle(knee, ankle, toe);
  return {
    knee: kneeAngle === null ? null : 180 - kneeAngle,
    hip: hipAngle === null ? null : 180 - hipAngle,
    ankle: ankleAngle === null ? null : 90 - ankleAngle,
    torso: direction && [shoulder, hip].every(usable)
      ? Math.atan2((shoulder.x - hip.x) * direction, hip.y - shoulder.y) * 180 / Math.PI : null,
    depth: [hip, knee].every(usable) ? hip.y - knee.y : null,
    midfoot: [heel, toe].every(usable) ? (heel.x + toe.x) / 2 : null,
    heel: [heel, toe].every(usable) ? toe.y - heel.y : null,
    toe: usable(toe) ? toe.y : null,
    hipX: usable(hip) ? hip.x : null,
  };
}

function detectReps(frames) {
  const knees = frames.map(f => f.knee).filter(Number.isFinite).sort((a, b) => a - b);
  const standing = knees[Math.floor(knees.length * .12)];
  if (knees.length < 8 || standing > 48 || knees.at(-1) - standing < 38) return [];
  const trigger = standing + 20;
  const upright = standing + 13;
  let start = null;
  let lastStanding = null;
  let peak = null;
  let previous = null;
  const reps = [];
  for (const frame of frames) {
    if (frame.knee === null) continue;
    if (previous && frame.t - previous.t > .45) {
      start = null;
      lastStanding = null;
    }
    if (frame.knee <= upright) {
      if (start && peak.knee >= standing + 40 && peak.t - start.t >= .25 && frame.t - peak.t >= .25) {
        const bottomFrames = frames.filter(f => f.t > start.t && f.t < frame.t &&
          f.knee >= peak.knee - 15 && Number.isFinite(f.depth));
        const bottom = bottomFrames.reduce((best, f) => f.depth > best.depth ? f : best, peak);
        reps.push({ start: start.t, end: frame.t, bottom: bottom.t, bottomFrame: bottom });
      }
      lastStanding = frame;
      start = null;
    } else if (start && frame.knee > peak.knee) {
      peak = frame;
    } else if (!start && lastStanding && frame.knee >= trigger) {
      start = previous && previous.t > lastStanding.t ? previous : lastStanding;
      peak = frame;
    }
    previous = frame;
  }
  return reps;
}

function trackQuality(points, count, manual) {
  if (!count || !points.length) return 'Unavailable';
  const strong = points.filter(p => p.manual || p.score >= .82).length;
  if (points.length / count < .8 || strong / points.length < .8) return 'Limited tracking';
  return manual ? 'Anchored path' : 'Good coverage';
}

function characterizeRep(rep, frames, points, context) {
  const { direction, midfoot, scale, leg, baselineHeel, baselineToe, footLength } = context;
  const pose = frames.filter(f => f.t >= rep.start && f.t <= rep.end);
  const tracked = points.filter(f => f.t >= rep.start && f.t <= rep.end);
  const valid = tracked.filter(f => f.bar);
  const quality = trackQuality(valid.map(f => f.bar), tracked.length, valid.some(f => f.bar.manual));
  const usablePath = quality === 'Good coverage' || quality === 'Anchored path';
  const sign = direction || 1;
  const displacement = midfoot === null ? [] : valid.map(f => (f.bar.x - midfoot) * sign);
  const forward = usablePath && direction && displacement.length ? Math.max(0, ...displacement) : null;
  const backward = usablePath && direction && displacement.length ? Math.max(0, ...displacement.map(x => -x)) : null;
  const excursion = usablePath && valid.length > 1
    ? Math.max(...valid.map(f => f.bar.x)) - Math.min(...valid.map(f => f.bar.x)) : null;
  const ascent = valid.filter(f => f.t >= rep.bottom && f.t <= rep.end);
  let forwardMost = -Infinity;
  let drift = 0;
  for (const { bar } of ascent) {
    forwardMost = Math.max(forwardMost, bar.x * sign);
    drift = Math.max(drift, forwardMost - bar.x * sign);
  }
  const nearBottom = pose.filter(f => Math.abs(f.t - rep.bottom) <= .32);
  const heelThreshold = footLength ? .18 * footLength : Infinity;
  const heels = nearBottom.filter(f => footLength && f.heel !== null && baselineHeel !== null &&
    Math.abs(f.toe - baselineToe) < heelThreshold && [f.joints.heel, f.joints.toe].every(p => p?.v >= CLEAR));
  const lifted = heels.filter(f => f.heel - baselineHeel > heelThreshold &&
    (baselineToe - baselineHeel) - f.joints.heel.y > heelThreshold);
  const heelRise = heels.length >= 3 && lifted.some((f, index) => {
    const next = lifted[index + 1];
    const last = lifted[index + 2];
    return next && last && next.t - f.t <= .16 && last.t - next.t <= .16;
  });
  const hipPositions = pose.filter(f => f.hipX !== null);
  const hipOffsets = direction && hipPositions.length >= pose.length * .8
    ? hipPositions.map(f => (f.hipX - hipPositions[0].hipX) * direction) : [];
  const bottom = rep.bottomFrame;
  const depthQuality = [bottom.joints.hip, bottom.joints.knee].every(p => p?.v >= CLEAR) ? 'Visible' : 'Lower confidence';
  const earlyAscent = pose.filter(f => f.t >= rep.bottom && f.t <= rep.bottom + .45 && f.torso !== null &&
    [f.joints.shoulder, f.joints.hip].every(p => p?.v >= CLEAR));
  const torsoChange = earlyAscent.length >= 3 ? Math.max(...earlyAscent.map(f => f.torso)) - earlyAscent[0].torso : null;
  return { ...rep, depth: bottom.depth, depthQuality, knee: bottom.knee, hip: bottom.hip,
    ankle: bottom.ankle, torso: bottom.torso, descent: rep.bottom - rep.start, ascent: rep.end - rep.bottom,
    quality, coverage: percent(valid.length, tracked.length), excursion, forward, backward,
    hipForward: hipOffsets.length ? Math.max(...hipOffsets) : null,
    hipBackward: hipOffsets.length ? -Math.min(...hipOffsets) : null,
    drift: usablePath && ascent.length >= 4 && direction ? drift : null,
    heelRise, heelObserved: heels.length >= 3, torsoChange,
    driftThreshold: scale ? 3 / scale : (leg ? leg * .055 : Infinity),
  };
}

export function analyzeSquat(samples, settings) {
  const { view, facing, side, scale, manualMidfoot } = settings;
  const selectedSide = side === 'auto' ? apparentSide(samples) : side === 'left' ? 0 : 1;
  const joints = samples.map((_, index) => jointsAt(samples, index, selectedSide));
  const feet = joints.filter(j => usable(j.heel) && usable(j.toe));
  const footAxis = median(feet.map(j => j.toe.x - j.heel.x));
  const direction = facing === 'left' ? -1 : facing === 'right' ? 1
    : footAxis !== null && Math.abs(footAxis) >= 6 ? Math.sign(footAxis) : 0;
  const frames = samples.map((sample, index) => ({
    t: sample.t, joints: joints[index], ...measureFrame(joints[index], direction),
  }));
  const standing = frames.filter(f => f.knee !== null && f.knee < 38 && f.midfoot !== null);
  const center = median(standing.map(f => f.midfoot));
  const footLength = median(standing.map(f => distance(f.joints.heel, f.joints.toe)));
  const stable = standing.filter(f => footLength && center !== null && Math.abs(f.midfoot - center) <= footLength * .3);
  const visibleFeet = stable.filter(f => [f.joints.heel, f.joints.toe].every(p => p?.v >= CLEAR));
  const stableFeet = stable.length >= 4 && stable.length / standing.length >= .8;
  const midfoot = Number.isFinite(manualMidfoot) ? manualMidfoot : view && stableFeet ? center : null;
  const leg = median(joints.filter(j => [j.hip, j.knee, j.ankle].every(usable))
    .map(j => distance(j.hip, j.knee) + distance(j.knee, j.ankle)));
  const context = {
    direction: view ? direction : 0, midfoot, scale,
    leg, footLength: stableFeet && visibleFeet.length >= 4 ? footLength : null,
    baselineHeel: median(visibleFeet.map(f => f.heel)), baselineToe: median(visibleFeet.map(f => f.toe)),
  };
  const reps = view ? detectReps(frames).map(rep => characterizeRep(rep, frames, samples, context)) : [];
  const bar = samples.filter(f => f.bar);
  const coverage = percent(bar.length, samples.length);
  return { reps, frames, side: selectedSide, direction: context.direction, midfoot, leg,
    coverage, scale, quality: trackQuality(bar.map(f => f.bar), samples.length, bar.some(f => f.bar.manual)) };
}

export function observations(analysis, rep) {
  const notes = [];
  const { reps, scale, leg } = analysis;
  if (!rep) return notes;
  const length = (v) => scale ? `${(v * scale).toFixed(1)} cm` : `${Math.round(v)} px`;
  if (rep.drift !== null && rep.drift > rep.driftThreshold) {
    notes.push({ type: 'review', title: 'Bar moved backward on ascent',
      detail: `The plate center moved ${length(rep.drift)} toward your heels. Review the ascent against the midfoot line.`, time: rep.bottom });
  }
  if (rep.heelRise) notes.push({ type: 'review', title: 'Possible heel rise',
    detail: 'The heel lifted relative to the toe near the bottom. Check the foot in the video to confirm.', time: rep.bottom });
  if (rep.torsoChange > 12) notes.push({ type: 'review', title: 'Torso leaned farther forward',
    detail: `Forward lean increased about ${Math.round(rep.torsoChange)}° early in the ascent. Review whether the hips rose ahead of the chest.`, time: rep.bottom });
  const earlier = reps.slice(0, reps.indexOf(rep));
  const priorDepth = median(earlier.filter(r => r.depthQuality === 'Visible').map(r => r.depth));
  if (priorDepth !== null && rep.depthQuality === 'Visible' && leg && priorDepth - rep.depth > leg * .07) {
    notes.push({ type: 'review', title: 'Depth decreased',
      detail: 'The hip finished higher relative to the knee than in earlier reps. Compare the bottom frames.', time: rep.bottom });
  }
  const priorTravel = median(earlier.map(r => r.excursion));
  if (priorTravel !== null && rep.excursion !== null && leg && rep.excursion - priorTravel > leg * .055) {
    notes.push({ type: 'review', title: 'Horizontal travel increased',
      detail: `The plate traveled ${length(rep.excursion - priorTravel)} farther sideways than the median earlier rep.`, time: rep.bottom });
  }
  if (rep.depthQuality === 'Visible' && rep.depth !== null && leg && Math.abs(rep.depth) > leg * .02) {
    notes.push({ type: 'measured', title: rep.depth > 0 ? 'Hip center below knee' : 'Hip center above knee',
      detail: 'Based on the projected joint centers at the bottom of this rep.', time: rep.bottom });
  }
  if (rep.quality === 'Limited tracking' || rep.quality === 'Unavailable') notes.push({ type: 'limited', title: 'Bar tracking is incomplete',
    detail: 'Review the gaps and add a plate-center correction before judging horizontal travel.', time: rep.bottom });
  if (rep.depthQuality !== 'Visible') notes.push({ type: 'limited', title: 'Bottom landmarks are uncertain',
    detail: 'Check the hip and knee overlay or correct the points on the bottom frame.', time: rep.bottom });
  return notes;
}
