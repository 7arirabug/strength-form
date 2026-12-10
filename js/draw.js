import { BONES, closestTime, usable } from './geometry.js';

export const PALETTE = ['#d85e35', '#398569', '#687bc5', '#865d9b', '#a98231'];
const overlayColors = { skeleton: '#b7ecc9', path: '#ff8052', midfoot: '#ecf4e3' };

function stroke(ctx, points) {
  ctx.beginPath();
  let started = false;
  for (const point of points) {
    if (!point) {
      started = false;
      continue;
    }
    if (started) ctx.lineTo(point.x, point.y);
    else ctx.moveTo(point.x, point.y);
    started = true;
  }
  ctx.stroke();
}

function dot(ctx, p, radius, fill, border) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.stroke();
  }
}

export function paintOverlay(canvas, options) {
  const { samples, analysis, rep, time, show, anchors, calibration, sourceWidth, suggestion } = options;
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  if (!width || !height || !sourceWidth) return;
  const scale = width / sourceWidth;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.lineWidth = Math.max(2, sourceWidth * .0032);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const unit = sourceWidth / 600;
  const sample = closestTime(samples, time);
  const close = sample && Math.abs(sample.t - time) <= .1;
  if (show.midfoot && Number.isFinite(analysis.midfoot)) {
    const x = analysis.midfoot;
    ctx.setLineDash([6 * unit, 6 * unit]);
    ctx.strokeStyle = overlayColors.midfoot;
    ctx.globalAlpha = .8;
    stroke(ctx, [{ x, y: 22 * unit }, { x, y: height / scale - 18 * unit }]);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
  if (show.path) {
    const source = rep ? samples.filter(f => f.t >= rep.start && f.t <= rep.end) : samples;
    ctx.strokeStyle = '#491b10';
    ctx.lineWidth = 6 * unit;
    stroke(ctx, source.map(f => f.bar));
    ctx.strokeStyle = overlayColors.path;
    ctx.lineWidth = 3.8 * unit;
    stroke(ctx, source.map(f => f.bar));
    if (close && sample.bar) dot(ctx, sample.bar, 6 * unit, overlayColors.path, '#fff3e9');
  }
  if (show.skeleton && close) {
    const joints = closestTime(analysis.frames, time)?.joints ?? {};
    ctx.strokeStyle = overlayColors.skeleton;
    ctx.lineWidth = 3.1 * unit;
    for (const [a, b] of BONES) {
      if (usable(joints[a]) && usable(joints[b])) stroke(ctx, [joints[a], joints[b]]);
    }
    for (const p of Object.values(joints)) {
      if (!usable(p)) continue;
      ctx.lineWidth = 1.7 * unit;
      dot(ctx, p, 4.1 * unit, '#ecfff1', '#446e55');
    }
  }
  const anchor = closestTime(anchors, time);
  if (anchor && Math.abs(anchor.t - time) < .035) {
    ctx.strokeStyle = '#fff6ec';
    ctx.lineWidth = 2 * unit;
    const r = 9 * unit;
    stroke(ctx, [{ x: anchor.x - r, y: anchor.y }, { x: anchor.x + r, y: anchor.y }]);
    stroke(ctx, [{ x: anchor.x, y: anchor.y - r }, { x: anchor.x, y: anchor.y + r }]);
  }
  if (suggestion) {
    ctx.strokeStyle = '#ffcb91';
    ctx.lineWidth = 2 * unit;
    const r = 11 * unit;
    stroke(ctx, [{ x: suggestion.x - r, y: suggestion.y }, { x: suggestion.x + r, y: suggestion.y }]);
    stroke(ctx, [{ x: suggestion.x, y: suggestion.y - r }, { x: suggestion.x, y: suggestion.y + r }]);
  }
  if (calibration && Math.abs(calibration.t - time) < .035) {
    ctx.strokeStyle = '#ffcb91';
    ctx.lineWidth = 2 * unit;
    ctx.setLineDash([5 * unit, 4 * unit]);
    ctx.beginPath();
    ctx.arc(calibration.center.x, calibration.center.y, calibration.radius, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();
}

const xSpan = (points, k) => points.map(p => p[k]).filter(Number.isFinite);

export function plot(canvas, series, options = {}) {
  const { spatial = false, unit = '', zero = false, cursor = null } = options;
  const { width, height } = canvas.getBoundingClientRect();
  if (width <= 0 || height <= 0) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const points = series.flatMap(s => s.points.filter(Boolean));
  if (!points.length) return;
  const bounds = { left: 44, right: width - 18, top: 15, bottom: height - 31 };
  const ys = xSpan(points, 'y');
  const xs = xSpan(points, 'x');
  const min = Math.min(...ys, ...(zero ? [0] : []));
  const max = Math.max(...ys, ...(zero ? [0] : []));
  const roughStep = (max - min || 1) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step = ([1, 2, 2.5, 5, 10].find(n => n * magnitude >= roughStep) ?? 10) * magnitude;
  const y0 = Math.floor(min / step) * step - (min === max ? step : 0);
  const y1 = Math.ceil(max / step) * step + (min === max ? step : 0);
  const x0 = spatial ? Math.min(...xs, 0) : 0;
  const x1 = Math.max(...xs, spatial ? 0 : .01);
  const yScale = (bounds.bottom - bounds.top) / (y1 - y0 || 1);
  let xScale = (bounds.right - bounds.left) / (x1 - x0 || 1);
  if (spatial) xScale = Math.min(xScale, yScale);
  const offset = (bounds.right - bounds.left - (x1 - x0) * xScale) / 2;
  const px = v => bounds.left + offset + (v - x0) * xScale;
  const py = v => bounds.bottom - (v - y0) * yScale;
  ctx.font = '10px Inter, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  const format = (n, precision) => Number(n.toFixed(precision)).toString();
  for (let t = y0; t <= y1 + step * .01; t += step) {
    const y = py(t);
    ctx.fillStyle = '#68766b';
    ctx.fillText(`${format(t, step < 1 ? 2 : 1)}${unit}`, bounds.left - 6, y);
    ctx.strokeStyle = zero && Math.abs(t) < step / 100 ? '#9eb6a7' : '#e8ede7';
    ctx.setLineDash(zero && Math.abs(t) < step / 100 ? [4, 4] : []);
    stroke(ctx, [{ x: bounds.left, y }, { x: bounds.right, y }]);
  }
  ctx.setLineDash([]);
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const v = x0 + (x1 - x0) * i / 4;
    const x = bounds.left + (bounds.right - bounds.left) * i / 4;
    const tickX = spatial ? px(v) : x;
    ctx.strokeStyle = '#edf0eb';
    stroke(ctx, [{ x: tickX, y: bounds.top }, { x: tickX, y: bounds.bottom }]);
    if (!spatial || i % 2 === 0) {
      ctx.fillStyle = '#68766b';
      ctx.fillText(`${format(v, 1)}${spatial ? unit : 's'}`, tickX, bounds.bottom + 15);
    }
  }
  if (cursor !== null && !spatial && cursor >= x0 && cursor <= x1) {
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = '#a4ada5';
    stroke(ctx, [{ x: px(cursor), y: bounds.top }, { x: px(cursor), y: bounds.bottom }]);
    ctx.setLineDash([]);
  }
  for (const entry of series) {
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = entry.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const mapped = entry.points.map(p => p && ({ x: px(p.x), y: py(p.y) }));
    stroke(ctx, mapped);
    for (let i = 0; i < mapped.length; i++) {
      if (mapped[i] && !mapped[i - 1] && !mapped[i + 1]) dot(ctx, mapped[i], 2.5, entry.color);
    }
    for (const point of entry.markers ?? []) {
      dot(ctx, { x: px(point.x), y: py(point.y) }, 4, '#fff', entry.color);
    }
  }
  return { start: x0, end: x1, left: px(x0), right: px(x1) };
}

export function chartData(samples, analysis, selected, mode) {
  const reps = selected ? [selected] : analysis.reps.length ? analysis.reps : [null];
  if (mode === 'velocity') {
    const series = reps.map(rep => {
      const index = analysis.reps.indexOf(rep);
      const points = rep?.velocity?.profile?.map(p => ({ x: p.t - rep.start, y: p.value })) ?? [];
      const sticking = rep?.velocity?.sticking;
      return { points, markers: sticking ? [{ x: sticking.time - rep.start, y: sticking.value }] : [],
        color: PALETTE[Math.max(0, index) % PALETTE.length], label: `Rep ${index + 1}` };
    }).filter(s => s.points.length);
    return { series, unit: ' m/s', spatial: false, zero: true };
  }
  const spatial = mode === 'path';
  const isBar = spatial || mode === 'bar';
  const hipMovement = mode === 'hipX';
  const relative = analysis.midfoot ?? samples.find(f => f.bar)?.bar.x;
  const scale = analysis.scale || 1;
  const baseY = Math.max(...samples.map(f => f.bar?.y).filter(Number.isFinite));
  const direction = analysis.direction || 1;
  const series = reps.map((rep, index) => {
    const start = rep?.start ?? 0;
    const end = rep?.end ?? Infinity;
    const source = isBar ? samples : analysis.frames;
    const segment = source.filter(f => f.t >= start && f.t <= end);
    const hipOrigin = hipMovement ? segment.find(f => f.hipX !== null)?.hipX : null;
    const points = segment.map(f => {
      if (isBar) {
        if (!f.bar || !Number.isFinite(relative)) return null;
        const x = (f.bar.x - relative) * direction * scale;
        return spatial ? { x, y: (baseY - f.bar.y) * scale } : { x: f.t - start, y: x };
      }
      if (!Number.isFinite(f[mode])) return null;
      const value = hipMovement ? (f.hipX - hipOrigin) * direction : f[mode];
      return { x: f.t - start, y: value };
    });
    const repIndex = analysis.reps.indexOf(rep);
    return { points, color: PALETTE[(repIndex < 0 ? index : repIndex) % PALETTE.length],
      label: rep ? `Rep ${repIndex + 1}` : 'Clip' };
  });
  return { series, unit: isBar ? analysis.scale ? ' cm' : ' px' : hipMovement ? ' px' : '°', spatial, zero: mode === 'bar' || hipMovement };
}
