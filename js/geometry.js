export const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted[mid] + sorted.at(-mid - 1)) / 2 : null;
};
export const percent = (n, total) => total ? Math.round(100 * n / total) : 0;

// Landmark indices and included-angle calculation adapted from Bar Path (MIT).
export const JOINTS = {
  shoulder: [11, 12], elbow: [13, 14], wrist: [15, 16], hip: [23, 24],
  knee: [25, 26], ankle: [27, 28], heel: [29, 30], toe: [31, 32],
};
export const BONES = [['shoulder', 'elbow'], ['elbow', 'wrist'], ['shoulder', 'hip'],
  ['hip', 'knee'], ['knee', 'ankle'], ['ankle', 'heel'], ['heel', 'toe'], ['ankle', 'toe']];
export const USABLE = 0.6;
export const CLEAR = 0.78;
export const usable = p => p && p.v >= USABLE && Number.isFinite(p.x) && Number.isFinite(p.y);

export function angle(a, b, c) {
  if (![a, b, c].every(usable)) return null;
  const length = distance(a, b) * distance(b, c);
  if (!length) return null;
  const dot = (a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y);
  return Math.acos(clamp(dot / length, -1, 1)) * 180 / Math.PI;
}

export function closestTime(items, time) {
  if (!items.length) return null;
  let left = 0;
  let right = items.length - 1;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (items[mid].t < time) left = mid + 1;
    else right = mid;
  }
  const earlier = items[left - 1];
  return earlier && time - earlier.t < items[left].t - time ? earlier : items[left];
}

export function apparentSide(samples) {
  const scores = [0, 0];
  for (const { pose } of samples) {
    for (const joint of ['shoulder', 'hip', 'knee', 'ankle']) {
      const [left, right] = JOINTS[joint].map(i => pose?.[i]);
      if (usable(left)) scores[0] += left.v - clamp(left.z ?? 0, -.5, .5) * .2;
      if (usable(right)) scores[1] += right.v - clamp(right.z ?? 0, -.5, .5) * .2;
    }
  }
  return scores[1] > scores[0] ? 1 : 0;
}

export function jointsAt(samples, index, side) {
  const frame = samples[index];
  if (!frame) return {};
  return Object.fromEntries(Object.entries(JOINTS).map(([name, sides]) => {
    const joint = sides[side];
    const point = frame.pose?.[joint];
    if (!usable(point) || point.manual) return [name, point];
    let x = 2 * point.x;
    let y = 2 * point.y;
    let weight = 2;
    for (const neighbor of [samples[index - 1], samples[index + 1]]) {
      const adjacent = neighbor?.pose?.[joint];
      if (!usable(adjacent) || Math.abs(neighbor.t - frame.t) > .16) continue;
      x += adjacent.x;
      y += adjacent.y;
      weight++;
    }
    return [name, { ...point, x: x / weight, y: y / weight }];
  }));
}
