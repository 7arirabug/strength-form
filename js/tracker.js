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

const MAX_LOST_FRAMES = 18;

export function createTracker(anchor, image, ratio, plateDiameter, shoulder) {
  const size = clamp(Math.round((plateDiameter ? plateDiameter * ratio * .36 : image.h * .055) / 2) * 2 + 1, 13, 31);
  const x = anchor.x * ratio;
  const y = anchor.y * ratio;
  const patch = cutPatch(image, x, y, size);
  const template = patch ? prepare(patch) : null;
  if (!template || template.n2 / (size * size) < 14) return null;
  return { x, y, dx: 0, dy: 0, size, template, misses: 0, pending: null,
    shoulderOffset: shoulder ? { x: x - shoulder.x * ratio, y: y - shoulder.y * ratio } : null,
    radius: clamp(Math.round(image.h * .065), 14, 38) };
}

export const canFollow = tracker => Boolean(tracker && tracker.misses < MAX_LOST_FRAMES);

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

export function follow(tracker, image, ratio, shoulder) {
  if (!canFollow(tracker)) return null;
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
  const found = recovery
    ? findRecovery(tracker, image, pending && !guide ? pending.x : prediction.x, pending && !guide ? pending.y : prediction.y)
    : match(image, template, size, prediction.x, prediction.y, radius + misses * 2);

  if (!found || found.edge || found.score < (misses ? .82 : .71) || (!recovery && found.separation < .016)) {
    tracker.misses++;
    tracker.pending = null;
    return null;
  }
  if (recovery && (!pending || Math.hypot(found.x - pending.x, found.y - pending.y) > radius * 1.25)) {
    // Leave the lost frames missing. Require a second matching frame after a wide search.
    tracker.misses++;
    tracker.pending = found;
    return null;
  }

  tracker.x = found.x;
  tracker.y = found.y;
  tracker.dx = recovery ? found.x - pending.x : (found.x - x) / steps * .75 + dx * .25;
  tracker.dy = recovery ? found.y - pending.y : (found.y - y) / steps * .75 + dy * .25;
  tracker.misses = 0;
  tracker.pending = null;
  if (!recovery && found.score >= .89 && found.separation >= .021) {
    adaptTemplate(tracker, image, found);
    if (shoulder) {
      const current = { x: found.x - shoulder.x * ratio, y: found.y - shoulder.y * ratio };
      tracker.shoulderOffset = shoulderOffset
        ? { x: .85 * shoulderOffset.x + .15 * current.x, y: .85 * shoulderOffset.y + .15 * current.y } : current;
    }
  }
  return { x: found.x / ratio, y: found.y / ratio, score: found.score, ...(recovery ? { recovered: true } : {}) };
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
