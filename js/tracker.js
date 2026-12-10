/* Template correlation and subpixel refinement adapted from Bar Path (MIT). */
import { clamp } from './geometry.js';

function cutPatch(image, cx, cy, size) {
  const half = size >> 1;
  const x = Math.round(cx) - half;
  const y = Math.round(cy) - half;
  if (x < 0 || y < 0 || x + size > image.w || y + size > image.h) return null;
  const patch = new Float32Array(size * size);
  for (let row = 0; row < size; row++) {
    const start = (y + row) * image.w + x;
    patch.set(image.g.subarray(start, start + size), row * size);
  }
  return patch;
}

function prepare(raw) {
  const mean = raw.reduce((sum, value) => sum + value, 0) / raw.length;
  const t = new Float32Array(raw.length);
  let n2 = 0;
  for (let i = 0; i < raw.length; i++) {
    t[i] = raw[i] - mean;
    n2 += t[i] * t[i];
  }
  return { t, n2 };
}

function match(image, template, size, px, py, radius, step = 1, priorWeight = .12) {
  const half = size >> 1;
  const pixels = size * size;
  const { g, w, h } = image;
  const { t, n2 } = template;
  const cx = Math.round(px);
  const cy = Math.round(py);
  const width = 2 * radius + 1;
  const scores = new Float32Array(width * width).fill(-2);
  const prior = priorWeight / (radius * radius);
  let bestRank = -2;
  let bestIndex = -1;
  for (let dy = -radius; dy <= radius; dy += step) {
    const y = cy + dy - half;
    if (y < 0 || y + size > h) continue;
    for (let dx = -radius; dx <= radius; dx += step) {
      const x = cx + dx - half;
      if (x < 0 || x + size > w) continue;
      let sum = 0;
      let squares = 0;
      let product = 0;
      let k = 0;
      for (let row = 0; row < size; row++) {
        let start = (y + row) * w + x;
        for (let column = 0; column < size; column++, start++, k++) {
          const pixel = g[start];
          sum += pixel;
          squares += pixel * pixel;
          product += pixel * t[k];
        }
      }
      const variance = squares - sum * sum / pixels;
      if (variance < 1e-3) continue;
      const score = product / Math.sqrt(variance * n2);
      const position = (dy + radius) * width + dx + radius;
      scores[position] = score;
      const rank = score - prior * (dx * dx + dy * dy);
      if (rank > bestRank) {
        bestRank = rank;
        bestIndex = position;
      }
    }
  }
  if (bestIndex < 0) return null;
  const x = bestIndex % width;
  const y = Math.floor(bestIndex / width);
  const score = scores[bestIndex];
  const refine = (left, right) => {
    if (left <= -2 || right <= -2) return 0;
    const curve = left - 2 * score + right;
    return curve < 0 ? clamp(.5 * (left - right) / curve, -.5, .5) : 0;
  };
  const ox = x > 0 && x < width - 1 ? refine(scores[bestIndex - 1], scores[bestIndex + 1]) : 0;
  const oy = y > 0 && y < width - 1 ? refine(scores[bestIndex - width], scores[bestIndex + width]) : 0;
  const exclusion = Math.max(5, Math.round(size * .28));
  let alternative = -2;
  for (let i = 0; i < scores.length; i++) {
    const dx = i % width - radius;
    const dy = Math.floor(i / width) - radius;
    if (Math.max(Math.abs(dx + radius - x), Math.abs(dy + radius - y)) > exclusion) {
      alternative = Math.max(alternative, scores[i] - prior * (dx * dx + dy * dy));
    }
  }
  return {
    x: cx + x - radius + ox, y: cy + y - radius + oy, score,
    separation: bestRank - alternative,
    edge: x < step || y < step || x >= width - step || y >= width - step,
  };
}

// A second template carries more of the plate face at half resolution. It gives the
// tracker another search cue when the sleeve patch changes appearance.
function halfRegion({ g, w }, x, y, width, height) {
  const pixels = new Float32Array(width * height);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const i = (y + row * 2) * w + x + col * 2;
      pixels[row * width + col] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]) / 4;
    }
  }
  return pixels;
}

function halfImage(image) {
  const w = Math.floor(image.w / 2);
  const h = Math.floor(image.h / 2);
  return { g: halfRegion(image, 0, 0, w, h), w, h };
}

function contextTemplate(image, x, y, size) {
  const patch = cutPatch(image, (x - .5) / 2, (y - .5) / 2, size);
  if (!patch) return null;
  const template = prepare(patch);
  return template.n2 / patch.length >= 14 ? template : null;
}

function alignedContext(image, cx, cy, size) {
  const x = Math.round(cx) - size;
  const y = Math.round(cy) - size;
  if (x < 0 || y < 0 || x + size * 2 > image.w || y + size * 2 > image.h) return null;
  return prepare(halfRegion(image, x, y, size, size));
}

const MAX_LOST_FRAMES = 18;

export function createTracker(anchor, image, ratio, plateDiameter, shoulder) {
  const size = clamp(Math.round((plateDiameter ? plateDiameter * ratio * .36 : image.h * .055) / 2) * 2 + 1, 13, 31);
  const x = anchor.x * ratio;
  const y = anchor.y * ratio;
  const patch = cutPatch(image, x, y, size);
  const template = patch ? prepare(patch) : null;
  if (!template || template.n2 / (size * size) < 14) return null;
  const contextSize = clamp(Math.round((plateDiameter ? plateDiameter * ratio * .42 : image.h * .051) / 2) * 2 + 1, 15, 41);
  const tracker = { x, y, dx: 0, dy: 0, size, template, contextSize, contextAge: 0,
    context: contextTemplate(halfImage(image), x, y, contextSize), misses: 0, pending: null,
    shoulderOffset: null, keyframe: null, reentry: { checks: 0, lastTime: null, pending: null },
    radius: clamp(Math.round(image.h * .065), 14, 38) };
  if (shoulder) linkShoulder(tracker, shoulder, ratio, image);
  return tracker;
}

export function linkShoulder(tracker, shoulder, ratio, image) {
  const x = shoulder.x * ratio;
  const y = shoulder.y * ratio;
  tracker.shoulderOffset = { x: tracker.x - x, y: tracker.y - y };
  const context = alignedContext(image, tracker.x, tracker.y, tracker.contextSize);
  if (context?.n2 > 14 * context.t.length) tracker.keyframe = {
    x: tracker.x, y: tracker.y, shoulderX: x, shoulderY: y,
    template: { t: tracker.template.t.slice(), n2: tracker.template.n2 }, context, coarse: tracker.context,
  };
}

function reentryCenter(tracker, shoulder, ratio, time) {
  const { keyframe, radius, reentry } = tracker;
  if (!keyframe || !shoulder || !Number.isFinite(time) || reentry.checks >= 24) return null;
  const dx = shoulder.x * ratio - keyframe.shoulderX;
  const dy = shoulder.y * ratio - keyframe.shoulderY;
  if (Math.abs(dx) > radius * .9 || Math.abs(dy) > radius * 1.15) return null;
  const since = reentry.lastTime === null ? Infinity : Math.abs(time - reentry.lastTime);
  if (!reentry.pending && since < .20) return null;
  return { x: keyframe.x + dx, y: keyframe.y + dy };
}

export function canFollow(tracker, shoulder, ratio = 1, time) {
  return Boolean(tracker && (tracker.misses < MAX_LOST_FRAMES || reentryCenter(tracker, shoulder, ratio, time)));
}

// After a long gap, revisit the original appearance only if the lifter's shoulder returns
// near the verified keyframe. The match still needs two images and both visual cues.
function reenter(tracker, image, shoulder, ratio, time) {
  const center = reentryCenter(tracker, shoulder, ratio, time);
  if (!center) return null;
  const { keyframe, radius, reentry, size, contextSize } = tracker;
  const previous = reentry.pending;
  const delay = reentry.lastTime === null ? Infinity : Math.abs(time - reentry.lastTime);
  reentry.lastTime = time;
  reentry.checks++;
  const point = match(image, keyframe.template, size, center.x, center.y, Math.min(15, Math.round(radius * .55)), 1, .035);
  if (!point || point.edge || point.score < .88 || point.separation < .032) {
    reentry.pending = null;
    return null;
  }
  const context = alignedContext(image, point.x, point.y, contextSize);
  const reference = keyframe.context;
  const contextScore = context?.n2
    ? context.t.reduce((sum, pixel, i) => sum + pixel * reference.t[i], 0) / Math.sqrt(context.n2 * reference.n2) : 0;
  if (contextScore < .84) {
    reentry.pending = null;
    return null;
  }
  reentry.pending = point;
  if (!previous || delay > .17 || Math.hypot(point.x - previous.x, point.y - previous.y) > radius) return null;
  tracker.x = point.x;
  tracker.y = point.y;
  tracker.dx = point.x - previous.x;
  tracker.dy = point.y - previous.y;
  tracker.template = { t: keyframe.template.t.slice(), n2: keyframe.template.n2 };
  tracker.context = keyframe.coarse;
  tracker.shoulderOffset = { x: point.x - shoulder.x * ratio, y: point.y - shoulder.y * ratio };
  tracker.reentry.pending = tracker.pending = null;
  tracker.contextAge = tracker.misses = 0;
  return { x: point.x / ratio, y: point.y / ratio, score: Math.min(point.score, contextScore), recovered: true };
}

function findRecovery(tracker, image, x, y) {
  const { template, size, misses, radius } = tracker;
  const search = Math.floor(Math.min(60, radius + 3 * misses) / 3) * 3;
  const coarse = match(image, template, size, x, y, search, 3, .025);
  const local = match(image, template, size, x, y, 9, 1, 0);
  if (local && !local.edge && local.score >= .90 && local.separation >= .032) {
    // Refine near the predicted point even if a small, sharp texture falls between coarse samples.
    if (coarse && Math.hypot(coarse.x - local.x, coarse.y - local.y) > 5 &&
      coarse.score >= local.score - .08) return null;
    return local;
  }
  if (!coarse || coarse.edge || coarse.score < .78 || coarse.separation < .028) return null;
  const fine = match(image, template, size, coarse.x, coarse.y, 4, 1, 0);
  return fine && !fine.edge && fine.score >= .86 ? fine : null;
}

function matchContext(tracker, image, x, y) {
  const { context, contextSize, size, template, radius, misses } = tracker;
  if (!context) return null;
  const whole = match(halfImage(image), context, contextSize, (x - .5) / 2, (y - .5) / 2,
    Math.min(28, Math.ceil(radius / 2 + misses)), 1, .035);
  if (!whole || whole.edge || whole.score < .84 || whole.separation < .032) return null;
  const local = match(image, template, size, whole.x * 2 + .5, whole.y * 2 + .5, 6, 1, .10);
  if (!local || local.edge || local.score < .74 || local.separation < .016) return null;
  // Require sleeve evidence near the broad match. Confidence stays limited by the weaker cue.
  return { ...local, score: Math.min(whole.score, local.score + .05), contextMatch: true };
}

function adaptTemplate(tracker, image, found) {
  const patch = cutPatch(image, found.x, found.y, tracker.size);
  if (!patch) return;
  const updated = prepare(patch);
  const old = tracker.template;
  let norm = 0;
  for (let i = 0; i < old.t.length; i++) {
    old.t[i] = old.t[i] * .7 + updated.t[i] * .3;
    norm += old.t[i] * old.t[i];
  }
  old.n2 = norm;
}

export function follow(tracker, image, ratio, shoulder, time) {
  if (!tracker) return null;
  if (tracker.misses >= MAX_LOST_FRAMES) return reenter(tracker, image, shoulder, ratio, time);
  const { x, y, dx, dy, size, radius, template, misses, pending, shoulderOffset } = tracker;
  const steps = Math.min(3, misses + 1);
  const guide = shoulder && shoulderOffset
    ? { x: shoulder.x * ratio + shoulderOffset.x, y: shoulder.y * ratio + shoulderOffset.y } : null;
  const recovery = misses >= 2;
  const extrapolated = { x: x + dx * steps, y: y + dy * steps };
  const useGuide = guide && Math.hypot(guide.x - extrapolated.x, guide.y - extrapolated.y) < radius * 1.8;
  const prediction = recovery && guide ? guide : useGuide
    ? { x: extrapolated.x * .60 + guide.x * .40, y: extrapolated.y * .60 + guide.y * .40 }
    : extrapolated;
  const center = pending && !guide ? pending : prediction;
  let found = recovery ? findRecovery(tracker, image, center.x, center.y)
    : match(image, template, size, center.x, center.y, radius + misses * 2);
  const acceptable = p => p && !p.edge && p.score >= (misses ? .82 : .71) && (recovery || p.separation >= .016);
  if (!acceptable(found)) found = matchContext(tracker, image, center.x, center.y);
  if (!acceptable(found) && !found?.contextMatch) {
    tracker.misses++;
    tracker.pending = null;
    return null;
  }
  // A second frame confirms matches that required a wide or contextual search.
  const relock = recovery || found.contextMatch || Boolean(pending);
  if (relock && (!pending || Math.hypot(found.x - pending.x, found.y - pending.y) > radius * 1.25)) {
    // Leave the lost frames missing. Require a second matching frame after a wide search.
    tracker.misses++;
    tracker.pending = found;
    return null;
  }

  tracker.x = found.x;
  tracker.y = found.y;
  tracker.dx = relock ? found.x - pending.x : (found.x - x) / steps * .75 + dx * .25;
  tracker.dy = relock ? found.y - pending.y : (found.y - y) / steps * .75 + dy * .25;
  tracker.misses = 0;
  tracker.pending = null;
  if (!relock && found.score >= .89 && found.separation >= .021) {
    if (++tracker.contextAge >= 5) {
      tracker.context = contextTemplate(halfImage(image), found.x, found.y, tracker.contextSize) ?? tracker.context;
      tracker.contextAge = 0;
    }
    adaptTemplate(tracker, image, found);
    if (shoulder) {
      const current = { x: found.x - shoulder.x * ratio, y: found.y - shoulder.y * ratio };
      tracker.shoulderOffset = shoulderOffset
        ? { x: .85 * shoulderOffset.x + .15 * current.x, y: .85 * shoulderOffset.y + .15 * current.y } : current;
    }
  }
  return { x: found.x / ratio, y: found.y / ratio, score: found.score, ...(relock ? { recovered: true } : {}) };
}

export function mergeTracks(forward, backward, ratio) {
  if (!forward || !backward) return forward ?? backward;
  if (Math.hypot(forward.x - backward.x, forward.y - backward.y) > 8 / ratio) {
    if (forward.recovered || backward.recovered || Math.abs(forward.score - backward.score) <= .16) return null;
  }
  return backward.score > forward.score ? backward : forward;
}

export function grayFrame(context, width, height) {
  const { data } = context.getImageData(0, 0, width, height);
  const gray = new Float32Array(width * height);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = .299 * data[j] + .587 * data[j + 1] + .114 * data[j + 2];
  }
  return { g: gray, w: width, h: height };
}
