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

function match(image, template, size, px, py, radius) {
  const half = size >> 1;
  const pixels = size * size;
  const { g, w, h } = image;
  const { t, n2 } = template;
  const cx = Math.round(px);
  const cy = Math.round(py);
  const width = 2 * radius + 1;
  const scores = new Float32Array(width * width).fill(-2);
  const prior = .12 / (radius * radius);
  let bestRank = -2;
  let bestIndex = -1;
  for (let dy = -radius; dy <= radius; dy++) {
    const y = cy + dy - half;
    if (y < 0 || y + size > h) continue;
    for (let dx = -radius; dx <= radius; dx++) {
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
    edge: x === 0 || y === 0 || x === width - 1 || y === width - 1,
  };
}

export function createTracker(anchor, image, ratio, plateDiameter) {
  const size = clamp(Math.round((plateDiameter ? plateDiameter * ratio * .36 : image.h * .055) / 2) * 2 + 1, 13, 31);
  const x = anchor.x * ratio;
  const y = anchor.y * ratio;
  const patch = cutPatch(image, x, y, size);
  const template = patch ? prepare(patch) : null;
  if (!template || template.n2 / (size * size) < 14) return null;
  return { x, y, dx: 0, dy: 0, size, template, misses: 0, radius: clamp(Math.round(image.h * .065), 14, 38) };
}

export function follow(tracker, image, ratio) {
  if (!tracker || tracker.misses >= 5) return null;
  const { x, y, dx, dy, size, radius, template, misses } = tracker;
  const guessX = x + dx * (misses + 1);
  const guessY = y + dy * (misses + 1);
  const found = match(image, template, size, guessX, guessY, radius + misses * 2);
  if (!found || found.edge || found.score < (misses ? .82 : .71) || found.separation < .016) {
    tracker.misses++;
    return null;
  }
  tracker.x = found.x;
  tracker.y = found.y;
  tracker.dx = (found.x - x) / (misses + 1) * .75 + dx * .25;
  tracker.dy = (found.y - y) / (misses + 1) * .75 + dy * .25;
  tracker.misses = 0;
  if (found.score >= .89 && found.separation >= .021) {
    const patch = cutPatch(image, found.x, found.y, size);
    if (patch) {
      const updated = prepare(patch);
      const old = tracker.template;
      let norm = 0;
      for (let i = 0; i < old.t.length; i++) {
        old.t[i] = old.t[i] * .7 + updated.t[i] * .3;
        norm += old.t[i] * old.t[i];
      }
      old.n2 = norm;
    }
  }
  return { x: found.x / ratio, y: found.y / ratio, score: found.score };
}

export function grayFrame(context, width, height) {
  const { data } = context.getImageData(0, 0, width, height);
  const gray = new Float32Array(width * height);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = .299 * data[j] + .587 * data[j + 1] + .114 * data[j + 2];
  }
  return { g: gray, w: width, h: height };
}
