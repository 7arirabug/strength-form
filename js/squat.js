import { angle, apparentSide, CLEAR, distance, jointsAt, median, percent, usable } from './geometry.js';
import { detectReps } from './reps.js';
import { backwardDrift, concentricVelocity, droppedBar, strongBar, velocityLoss } from './bar-measurements.js';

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
    hipY: usable(hip) ? hip.y : null,
  };
}

function trackQuality(points, count, manual) {
  if (!count || !points.length) return 'Unavailable';
  if (points.every(p => p.provisional)) return 'Provisional path';
  const strong = points.filter(strongBar).length;
  if (points.length / count < .8 || strong / points.length < .8) return 'Limited tracking';
  return manual ? 'Anchored path' : 'Good coverage';
}

// A persistent translation of both shoe endpoints is a review cue for a step.
function footShift(pose, rep, direction) {
  if (!rep.startKnown) return null;
  const visible = pose.filter(f => [f.joints.heel, f.joints.toe].every(p => p?.v >= CLEAR));
  const baseline = visible.filter(f => f.t < rep.ascentStart && f.t <= rep.start + .24);
  if (baseline.length < 3) return null;
  const heel = median(baseline.map(f => f.joints.heel.x));
  const toe = median(baseline.map(f => f.joints.toe.x));
  const width = Math.abs(toe - heel);
  if (width < 10 || baseline.some(f => Math.abs(f.midfoot - (heel + toe) / 2) > width * .20)) return null;
  let previous = null;
  for (const f of visible) {
    if (f.t < rep.ascentStart) continue;
    const h = f.joints.heel.x - heel;
    const t = f.joints.toe.x - toe;
    if (Math.sign(h) === Math.sign(t) && Math.min(Math.abs(h), Math.abs(t)) >= width * .40) {
      if (previous && f.t - previous.t <= .17 && Math.sign(previous.delta) === Math.sign(h)) {
        return { time: previous.t, direction: direction ? Math.sign(h * direction) : 0 };
      }
      previous = { t: f.t, delta: h };
    } else previous = null;
  }
  return null;
}

function characterizeRep(rep, frames, points, context) {
  const { direction, midfoot, scale, leg, baselineHeel, baselineToe, footLength, trackingStale } = context;
  const pose = frames.filter(f => f.t >= rep.start && f.t <= rep.end);
  const tracked = points.filter(f => f.t >= rep.start && f.t <= rep.end);
  const drop = !trackingStale && droppedBar(tracked, rep, leg, scale);
  if (drop) rep = { ...rep, status: 'interrupted', endReason: 'bar-drop', barDropTime: drop.time, ascentEnd: drop.highestTime };
  const valid = tracked.filter(f => f.bar);
  const quality = trackQuality(valid.map(f => f.bar), tracked.length, valid.some(f => f.bar.manual));
  const usablePath = !trackingStale && (quality === 'Good coverage' || quality === 'Anchored path');
  const sign = direction || 1;
  const displacement = midfoot === null ? [] : valid.map(f => (f.bar.x - midfoot) * sign);
  const forward = usablePath && direction && displacement.length ? Math.max(0, ...displacement) : null;
  const backward = usablePath && direction && displacement.length ? Math.max(0, ...displacement.map(x => -x)) : null;
  const excursion = usablePath && valid.length > 1
    ? Math.max(...valid.map(f => f.bar.x)) - Math.min(...valid.map(f => f.bar.x)) : null;
  const ascent = rep.ascentStart === null ? [] : tracked.filter(f => f.t >= rep.ascentStart && f.t <= rep.ascentEnd);
  const drift = usablePath ? backwardDrift(ascent, direction) : null;
  const velocity = trackingStale ? { reason: 'needs-rescan' }
    : valid.some(f => f.bar.provisional) ? { reason: 'unconfirmed-plate' }
      : concentricVelocity(tracked, rep, scale);
  const travelEdge = valid.length ? valid.reduce(([left, right], f) => [
    f.bar.x < left.bar.x ? f : left, f.bar.x > right.bar.x ? f : right,
  ], [valid[0], valid[0]]) : [];
  const travelTime = travelEdge.length ? Math.max(...travelEdge.map(f => f.t)) : null;
  const nearBottom = pose.filter(f => Math.abs(f.t - rep.bottom) <= .32);
  const heelThreshold = footLength ? .18 * footLength : Infinity;
  const heels = nearBottom.filter(f => footLength && f.heel !== null && baselineHeel !== null &&
    Math.abs(f.toe - baselineToe) < heelThreshold && [f.joints.heel, f.joints.toe].every(p => p?.v >= CLEAR));
  const lifted = heels.filter(f => f.heel - baselineHeel > heelThreshold &&
    (baselineToe - baselineHeel) - f.joints.heel.y > heelThreshold);
  const heelEvent = lifted.find((f, index) => {
    const next = lifted[index + 1];
    const last = lifted[index + 2];
    return next && last && next.t - f.t <= .16 && last.t - next.t <= .16;
  });
  const hipPositions = pose.filter(f => f.hipX !== null);
  const hipOffsets = direction && hipPositions.length >= pose.length * .8
    ? hipPositions.map(f => (f.hipX - hipPositions[0].hipX) * direction) : [];
  const bottom = rep.bottomFrame;
  const depthQuality = [bottom.joints.hip, bottom.joints.knee].every(p => p?.v >= CLEAR) ? 'Visible' : 'Lower confidence';
  const earlyAscent = rep.ascentStart === null ? [] : pose.filter(f => f.t >= rep.ascentStart &&
    f.t <= Math.min(rep.ascentEnd, rep.ascentStart + .45) && f.torso !== null &&
    [f.joints.shoulder, f.joints.hip].every(p => p?.v >= CLEAR));
  const torsoPeak = earlyAscent.reduce((best, f) => !best || f.torso > best.torso ? f : best, null);
  const torsoChange = earlyAscent.length >= 3 ? torsoPeak.torso - earlyAscent[0].torso : null;
  const balance = rep.ascentStart === null ? null : footShift(pose, rep, direction);
  const trackingTime = tracked.find(f => !strongBar(f.bar))?.t ?? null;
  return { ...rep, depth: bottom.depth, depthQuality, knee: bottom.knee, hip: bottom.hip,
    ankle: bottom.ankle, torso: bottom.torso, descent: rep.startKnown ? rep.bottom - rep.start : null,
    ascent: rep.ascentStart !== null && (rep.endReason === 'standing' || rep.reversalTime !== null || drop)
      ? rep.ascentEnd - rep.ascentStart : null,
    quality, coverage: percent(valid.length, tracked.length), excursion, forward, backward,
    hipForward: hipOffsets.length ? Math.max(...hipOffsets) : null,
    hipBackward: hipOffsets.length ? -Math.min(...hipOffsets) : null,
    drift: drift?.distance ?? null, driftTime: drift?.time ?? null, velocity, travelTime, trackingTime,
    heelRise: Boolean(heelEvent), heelTime: heelEvent?.t ?? null, heelObserved: heels.length >= 3,
    torsoChange, torsoTime: torsoPeak?.t ?? null, balance,
    driftThreshold: scale ? 3 / scale : (leg ? leg * .055 : Infinity),
  };
}

export function analyzeSquat(samples, settings) {
  const { view, facing, side, scale, manualMidfoot, trackingStale } = settings;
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
    direction: view ? direction : 0, midfoot, scale, trackingStale,
    leg, footLength: stableFeet && visibleFeet.length >= 4 ? footLength : null,
    baselineHeel: median(visibleFeet.map(f => f.heel)), baselineToe: median(visibleFeet.map(f => f.toe)),
  };
  const reps = view ? detectReps(frames, leg).map(rep => characterizeRep(rep, frames, samples, context)) : [];
  velocityLoss(reps);
  const bar = samples.filter(f => f.bar);
  const coverage = percent(bar.length, samples.length);
  return { reps, frames, side: selectedSide, direction: context.direction, midfoot, leg,
    coverage, scale, automaticPlateTime: bar.find(f => f.bar.automaticSeed)?.t ?? null, quality: trackQuality(bar.map(f => f.bar), samples.length, bar.some(f => f.bar.manual)) };
}

export function observations(analysis, rep) {
  const notes = [];
  const { reps, scale, leg } = analysis;
  if (!rep) return notes;
  if (rep.status === 'aborted') notes.push({ type: 'review', title: 'Shallow attempt',
    detail: 'The lifter returned upright after a short descent. Review whether the shorter range was intentional.', time: rep.bottom });
  if (Number.isFinite(rep.barDropTime)) notes.push({ type: 'review', title: 'Bar dropped before standing',
    detail: 'The tracked plate fell after an initial rise and stayed below its starting height as the lifter stood. Review whether the bar landed on safeties.', time: rep.barDropTime });
  if (rep.velocity?.sticking) notes.push({ type: 'review', title: 'Possible sticking point',
    detail: `The bar slowed to about ${rep.velocity.sticking.value.toFixed(2)} m/s before speeding up again. Review the marked point on the velocity curve.`, time: rep.velocity.sticking.time });
  if (rep.reversalTime !== null) notes.push({ type: 'review',
    title: rep.status === 'interrupted' ? 'Possible failed ascent' : 'Ascent reversed before standing',
    detail: 'The knees bent again and the hips dropped after an initial rise. Review the reversal.', time: rep.reversalTime });
  if (rep.stallTime !== null) notes.push({ type: 'review', title: 'Ascent stalled',
    detail: 'The lifter stopped rising while still below standing. Review the pause and the end of the clip.', time: rep.stallTime });
  if (rep.status === 'incomplete') notes.push({ type: 'limited', title: 'Incomplete rep',
    detail: rep.endReason === 'tracking-gap' ? 'Pose tracking was lost before the outcome was visible.'
      : !rep.startKnown && rep.endReason === 'standing' ? 'The clip starts after the descent began. Review the visible portion.'
      : 'The clip ends before a standing finish was confirmed.',
    time: rep.endReason === 'standing' ? rep.start : rep.end });
  if (rep.balance) notes.push({ type: 'review', title: 'Possible balance adjustment',
    detail: rep.balance.direction < 0 ? 'The visible foot shifted backward during the ascent. Check whether the lifter stepped to regain balance.'
      : 'The visible foot shifted during the ascent. Review foot placement and balance.', time: rep.balance.time });
  const length = (v) => scale ? `${(v * scale).toFixed(1)} cm` : `${Math.round(v)} px`;
  if (rep.drift !== null && rep.drift > rep.driftThreshold) {
    notes.push({ type: 'review', title: 'Bar moved backward on ascent',
      detail: `The plate center moved ${length(rep.drift)} toward your heels. Review the point of greatest backward displacement.`, time: rep.driftTime });
  }
  if (rep.heelRise) notes.push({ type: 'review', title: 'Possible heel rise',
    detail: 'The heel lifted relative to the toe near the bottom. Check the foot in the video to confirm.', time: rep.heelTime });
  if (rep.torsoChange > 12) notes.push({ type: 'review', title: 'Torso leaned farther forward',
    detail: `Forward lean increased about ${Math.round(rep.torsoChange)}° early in the ascent. Review whether the hips rose ahead of the chest.`, time: rep.torsoTime });
  const earlier = reps.slice(0, reps.indexOf(rep)).filter(r => r.status === 'complete');
  const priorDepth = median(earlier.filter(r => r.depthQuality === 'Visible').map(r => r.depth));
  if (rep.status === 'complete' && priorDepth !== null && rep.depthQuality === 'Visible' && leg && priorDepth - rep.depth > leg * .07) {
    notes.push({ type: 'review', title: 'Depth decreased',
      detail: 'The hip finished higher relative to the knee than in earlier reps. Compare the bottom frames.', time: rep.bottom });
  }
  const priorTravel = median(earlier.map(r => r.excursion));
  if (rep.status === 'complete' && priorTravel !== null && rep.excursion !== null && leg && rep.excursion - priorTravel > leg * .055) {
    notes.push({ type: 'review', title: 'Horizontal travel increased',
      detail: `The plate traveled ${length(rep.excursion - priorTravel)} farther sideways than the median earlier rep.`, time: rep.travelTime });
  }
  if (rep.depthQuality === 'Visible' && rep.depth !== null && leg && Math.abs(rep.depth) > leg * .02) {
    notes.push({ type: 'measured', title: rep.depth > 0 ? 'Hip center below knee' : 'Hip center above knee',
      detail: 'Based on the projected joint centers at the bottom of this rep.', time: rep.bottom });
  }
  if (rep.quality === 'Limited tracking' || rep.quality === 'Unavailable') notes.push({ type: 'limited', title: 'Bar tracking is incomplete',
    detail: 'Review the gaps and add a plate-center correction before judging horizontal travel.', time: rep.trackingTime });
  if (rep.depthQuality !== 'Visible') notes.push({ type: 'limited', title: 'Bottom landmarks are uncertain',
    detail: 'Check the hip and knee overlay or correct the points on the bottom frame.', time: rep.bottom });
  return notes;
}
