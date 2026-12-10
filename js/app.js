import { icon } from './icons.js';
import { scanVideo, MAX_SECONDS } from './analyze.js';
import { closestTime, clamp, distance, JOINTS, median } from './geometry.js';
import { SQUAT, observations } from './squat.js';
import { chartData, paintOverlay, plot } from './draw.js';
import { measureFrameRate, seek, waitVideo } from './video.js';
import { strongBar } from './bar-measurements.js';
import { plateCandidateForPose } from './plate-center.js';
import { grayFrame } from './tracker.js';
import { getPoseModel, estimatePose } from './pose.js';
import { deleteLift, getBlob, getLift, listLifts, saveLift } from './storage.js';

const $ = id => document.getElementById(id);
const video = $('video');
const overlay = $('overlay');
const stage = $('stage');
const tools = $('tools-dialog');
const chart = $('chart');
const sampleURL = new URL('../media/sample-squat.mp4', import.meta.url).href;
const state = {
  source: null, url: null, generation: 0, loading: false, fps: 25, estimated: false,
  samples: [], anchors: [], corrections: [], calibration: null, edits: [],
  repIndex: -1, point: null, controller: null, speed: 1, poseError: false, stale: false,
  settings: defaultSettings(),
  analysis: { reps: [], frames: [], midfoot: null, coverage: 0 },
  show: { skeleton: true, path: true, midfoot: true },
};
let toastTimer;
let chartFrame;
let chartMapping;
let playFrame;
let sessions = [];
let exportRecord = null;
let comparisonURLs = [];
let comparisonGeneration = 0;
let sampleStarted = false;

function defaultSettings(view = false) {
  return { side: 'auto', facing: 'auto', view, scale: null, manualMidfoot: null };
}

for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon);

function make(tag, className = '', value = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value) node.textContent = value;
  return node;
}

function notify(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 5400);
}

function showDialog(dialog) {
  if (dialog.open) return;
  if (dialog.showModal) dialog.showModal();
  else dialog.setAttribute('open', '');
}
function closeDialog(dialog) {
  if (dialog.close) dialog.close();
  else dialog.removeAttribute('open');
}

function stamp(seconds) {
  const hundredths = Math.floor(Math.max(0, seconds) * 100 + .001);
  const minutes = Math.floor(hundredths / 6000);
  return `${minutes}:${String(Math.floor(hundredths / 100) % 60).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`;
}
const degree = value => Number.isFinite(value) ? `${Math.round(value)}°` : '—';
const seconds = value => Number.isFinite(value) ? `${value.toFixed(2)} s` : '—';
const length = (value, scale = state.analysis.scale) => Number.isFinite(value)
  ? scale ? `${(value * scale).toFixed(1)} cm` : `${Math.round(value)} px` : '—';
const repLabel = { complete: 'Complete', incomplete: 'Incomplete', aborted: 'Shallow attempt', interrupted: 'Interrupted ascent' };
const velocityLabel = {
  'needs-calibration': 'Calibrate the plate to estimate velocity',
  'incomplete-ascent': 'Ascent boundaries are uncertain',
  'limited-tracking': 'Continuous, confident plate tracking needed',
  'unconfirmed-plate': 'Confirm the plate center and analyze again',
  'no-clear-rise': 'Vertical rise is too small to estimate',
  'needs-rescan': 'Analyze again after tracking edits',
};
const speed = value => Number.isFinite(value) ? `${value.toFixed(2)} m/s` : '—';
const currentRep = () => state.analysis.reps[state.repIndex] ?? null;
const duration = () => Number.isFinite(video.duration) ? video.duration : state.source?.duration ?? 0;
const busy = () => state.loading || Boolean(state.controller);
const videoReady = () => Boolean(state.source?.playable && video.readyState >= 1 && video.videoWidth);

function refreshAnalysis() {
  state.analysis = SQUAT.measure(state.samples, { ...state.settings, trackingStale: state.stale });
  if (state.repIndex >= state.analysis.reps.length) state.repIndex = -1;
  updateResults();
  paint();
}

function setButtons() {
  const unavailable = !videoReady() || busy();
  for (const id of ['play', 'prev-frame', 'next-frame', 'timeline', 'expand']) $(id).disabled = unavailable;
  for (const button of $('speed').querySelectorAll('button')) button.disabled = unavailable;
  $('tracking-tools').disabled = unavailable;
  $('save-session').disabled = !state.samples.length || busy();
  $('export-clip').disabled = !state.samples.length || busy();
  $('sample-button').hidden = !state.source || state.source.sample;
  $('clip-tag').hidden = Boolean(state.source && !state.source.sample);
  for (const button of document.querySelectorAll('.upload-trigger')) button.disabled = busy();
}

function resizeOverlay() {
  const frame = $('frame');
  const w = video.videoWidth || state.source?.width || 602;
  const h = video.videoHeight || state.source?.height || 800;
  const width = Math.min(stage.clientWidth, stage.clientHeight * w / h);
  frame.style.width = `${width}px`;
  frame.style.height = `${width * h / w}px`;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  overlay.width = Math.round(width * dpr);
  overlay.height = Math.round(width * h / w * dpr);
  paint();
}

function paint() {
  paintOverlay(overlay, {
    samples: state.samples, analysis: state.analysis, rep: currentRep(),
    time: video.currentTime, show: state.show, anchors: state.anchors,
    calibration: state.calibration, sourceWidth: video.videoWidth, suggestion: state.point?.suggestion,
  });
  const dur = duration();
  $('timeline').value = dur ? Math.round(video.currentTime / dur * 1000) : 0;
  $('timeline').style.setProperty('--played', `${$('timeline').value / 10}%`);
  $('timeline').setAttribute('aria-valuetext', stamp(video.currentTime));
  $('current-time').textContent = stamp(video.currentTime);
  $('total-time').textContent = stamp(dur);
  if (!state.controller && !chartFrame) chartFrame = requestAnimationFrame(() => { chartFrame = null; updateChart(); });
}

function updateChart() {
  const mode = $('graph-mode').value;
  const rep = currentRep();
  const data = chartData(state.samples, state.analysis, rep, mode);
  const missingView = !state.settings.view && !['bar', 'path'].includes(mode);
  const hasData = !missingView && data.series.some(s => s.points.some(Boolean));
  $('chart-empty').hidden = hasData;
  $('chart-empty').textContent = missingView ? 'Confirm a side-on view before charting this measurement.'
    : mode === 'velocity' ? velocityLabel[rep?.velocity?.reason] ??
      'Calibrate the plate and track a clear ascent to plot velocity.'
      : 'Analyze a clip with visible tracking points to plot its movement.';
  const relative = state.analysis.midfoot !== null;
  $('graph-subtitle').textContent = mode === 'path' ? 'Plate center traced against vertical travel'
    : mode === 'bar' ? relative ? 'Horizontal travel relative to midfoot' : 'Horizontal travel relative to the first tracked point'
    : mode === 'velocity' ? 'Estimated vertical speed during ascent'
      : mode === 'hipX' ? 'Hip center relative to the start of each rep' : 'Estimated 2D angles throughout the repetition';
  chartMapping = plot(chart, hasData ? data.series : [], {
    ...data, cursor: rep ? video.currentTime - rep.start : state.analysis.reps.length ? null : video.currentTime,
  });
  const legend = $('chart-legend');
  legend.replaceChildren();
  if (hasData) {
    for (const s of data.series) {
      const row = make('span', '', s.label);
      const line = make('i');
      line.style.background = s.color;
      row.prepend(line);
      legend.append(row);
    }
    if (mode === 'velocity' && data.series.some(s => s.markers.length)) legend.append(make('span', '', 'Ring = possible sticking point'));
    if ((mode === 'bar' && relative) || mode === 'hipX') legend.append(make('span', '', state.analysis.direction ? 'Positive = forward' : 'Positive = screen right'));
  }
}

function repButton(title, index) {
  const button = make('button', '', title);
  button.type = 'button';
  button.setAttribute('aria-pressed', String(state.repIndex === index));
  button.onclick = () => {
    state.repIndex = index;
    updateResults();
    if (index >= 0 && videoReady()) reviewFrame(state.analysis.reps[index].bottom);
    else paint();
    $('reps').children[index + 1]?.focus({ preventScroll: true });
  };
  return button;
}

function updateResults() {
  const { reps } = state.analysis;
  const rep = currentRep();
  const selector = $('reps');
  selector.replaceChildren();
  const completed = reps.filter(r => r.status === 'complete');
  if (reps.length) selector.append(repButton('All reps', -1), ...reps.map((r, index) =>
    repButton(`Rep ${index + 1}${r.status === 'complete' ? '' : ` · ${repLabel[r.status]}`}`, index)));
  else selector.append(make('span', 'no-reps', state.samples.length ? 'No clear squat attempts' : 'Reps appear after analysis'));
  $('rep-subtitle').textContent = rep ? (rep.status === 'complete' ? 'At the bottom of the squat' : repLabel[rep.status])
    : reps.length ? `${reps.length} attempts · ${completed.length} complete` : 'Side-view measurements';
  const pool = rep ? [rep] : reps;
  const data = key => median(pool.map(r => r[key]));
  const depth = data('depth');
  const relation = depth === null ? '—' : Math.abs(depth) < (state.analysis.leg || 200) * .02 ? 'Level'
    : depth > 0 ? 'Below knee' : 'Above knee';
  const depthHint = depth === null ? 'Hip center relative to knee'
    : `${length(Math.abs(depth))} apart${pool.some(r => r.depthQuality !== 'Visible') ? ' · check points' : ''}`;
  $('metrics').replaceChildren(...[
    ['Squat depth', relation, depthHint],
    ['Knee flexion', degree(data('knee')), 'At deepest point'],
    ['Torso inclination', degree(data('torso')), 'From vertical'],
    ['Bar travel', length(data('excursion')), 'Peak-to-peak horizontal'],
  ].map(([label, value, hint]) => {
    const card = make('div', 'metric');
    card.append(make('div', 'metric-label', label), make('div', 'metric-value', value), make('div', 'metric-hint', hint));
    return card;
  }));
  const depthRange = completed.length > 1 && completed.every(r => r.depthQuality === 'Visible' && r.depth !== null)
    ? Math.max(...completed.map(r => r.depth)) - Math.min(...completed.map(r => r.depth)) : null;
  const velocities = (rep ? [rep] : completed).map(r => r.velocity).filter(v => Number.isFinite(v?.average) && (rep || !v.partial));
  const velocityStatus = rep
    ? velocityLabel[rep.velocity?.reason] ?? (rep.velocity?.partial ? 'Observed initial rise' : 'Estimated vertical velocity')
    : velocities.length ? `Median of ${velocities.length} measured ${velocities.length === 1 ? 'rep' : 'reps'}`
      : state.analysis.scale ? 'No complete reps with reliable velocities' : velocityLabel['needs-calibration'];
  const lossRep = rep ?? completed.findLast(r => Number.isFinite(r.velocity.lossPct));
  const loss = Number.isFinite(lossRep?.velocity?.lossPct)
    ? `${lossRep.velocity.lossPct.toFixed(1)}% · vs Rep ${lossRep.velocity.referenceRep}` : '—';
  const secondary = [
    ['Hip flexion', degree(data('hip'))], ['Ankle dorsiflexion', degree(data('ankle'))],
    ['Descent', seconds(data('descent'))], [rep?.velocity?.partial || rep?.reversalTime != null || rep?.barDropTime != null ? 'Initial rise' : 'Ascent', seconds(data('ascent'))],
    ['Avg. concentric velocity', speed(median(velocities.map(v => v.average)))],
    ['Peak concentric velocity', speed(median(velocities.map(v => v.peak)))],
    ['Velocity basis', velocityStatus],
    [rep ? 'Velocity loss' : 'Velocity loss · latest comparable rep', loss],
    ['Forward of midfoot', length(data('forward'))], ['Behind midfoot', length(data('backward'))],
    ['Backward travel on ascent', length(data('drift'))],
    ['Hip forward from start', length(data('hipForward'), null)], ['Hip backward from start', length(data('hipBackward'), null)],
    ['Heel rise near bottom', pool.some(r => r.heelRise) ? 'Possible' : pool.length && pool.every(r => r.heelObserved) ? 'No clear rise' : 'Uncertain'],
    ['Depth range · completed reps', length(depthRange)],
    ['Plate tracking coverage', state.samples.length ? `${rep?.coverage ?? state.analysis.coverage}% · ${rep?.quality ?? state.analysis.quality}` : '—'],
  ];
  $('secondary-metrics').replaceChildren(...secondary.flatMap(([label, value]) => [make('dt', '', label), make('dd', '', value)]));
  const notes = rep ? observations(state.analysis, rep) : reps.flatMap((r, index) => observations(state.analysis, r)
    .filter(n => n.type !== 'measured').map(n => ({ ...n, title: `Rep ${index + 1} · ${n.title}` })));
  if (Number.isFinite(state.analysis.automaticPlateTime)) notes.unshift({ type: 'limited', title: 'Provisional automatic plate path',
    detail: 'Check the plate on this frame. Mark its center in Tracking tools and analyze again to unlock bar measurements.',
    time: state.analysis.automaticPlateTime });
  if (state.stale) notes.unshift({ type: 'limited', title: 'Re-run the plate tracker',
    detail: 'The current path predates the latest plate-center or frame-rate edit.' });
  if (state.poseError) notes.unshift({ type: 'limited', title: 'Pose model unavailable',
    detail: 'The plate path remains usable. Try analyzing again or place joints manually at a frame.' });
  if (!state.settings.view && state.samples.length) notes.unshift({ type: 'limited', title: 'Confirm the camera angle',
    detail: 'Use Tracking tools to confirm a level, side-on view before interpreting joint measurements.' });
  if (!notes.length) notes.push(state.samples.length ? {
    type: 'limited', title: reps.length ? 'Review individual reps' : 'No clear squat attempts',
    detail: reps.length ? 'Select a repetition to see the observations and jump to its bottom frame.'
      : 'Review landmark visibility and use a side-on clip that shows the movement clearly.',
  } : {
    type: 'limited', title: 'Ready to analyze',
    detail: 'Analyze a side-view clip to look for the plate, or mark its center in Tracking tools.',
  });
  $('observations').replaceChildren(...notes.map(note => {
    const item = make(Number.isFinite(note.time) && videoReady() ? 'button' : 'div', `note-row ${note.type}`);
    const symbol = make('i', 'note-icon');
    symbol.innerHTML = icon(note.type === 'measured' ? 'check' : note.type === 'review' ? 'warning' : 'info');
    const words = make('span');
    const detail = Number.isFinite(note.time) ? `${note.detail} · ${stamp(note.time)}` : note.detail;
    words.append(make('strong', 'note-title', note.title), make('span', 'note-detail', detail));
    item.append(symbol, words);
    if (item.tagName === 'BUTTON') {
      const arrow = make('i', 'note-arrow');
      arrow.innerHTML = icon('arrow');
      item.append(arrow);
      item.onclick = () => reviewFrame(note.time);
    }
    return item;
  }));
  setButtons();
}

function updateClipLabel() {
  $('clip-title').textContent = state.source?.name ?? 'Squat video';
  $('clip-meta').textContent = state.source?.sample ? 'High-bar back squat · Side view'
    : state.source?.playable ? `${stamp(duration())} · ${Math.round(state.fps * 100) / 100} fps${state.estimated ? ' estimated' : ''}` : 'Saved measurements';
  stage.querySelector('.stage-side').lastChild.textContent = state.settings.view ? ' SIDE VIEW' : ' VIDEO REVIEW';
}

async function sampleBlob() {
  const response = await fetch(sampleURL);
  if (!response.ok) throw new Error('The sample video could not be loaded.');
  return response.blob();
}

async function loadClip(source, restore = {}) {
  const id = ++state.generation;
  state.loading = true;
  setButtons();
  video.pause();
  stopMarking();
  const previousURL = state.url;
  const previousTime = video.currentTime;
  const previousPoster = video.poster;
  let url;
  try {
    const blob = source.sample ? await sampleBlob() : source.blob;
    if (id !== state.generation) return;
    if (blob) {
      url = URL.createObjectURL(blob);
      video.poster = source.sample ? './media/sample-poster.webp' : '';
      const ready = waitVideo(video, 'loadeddata', 10000);
      video.src = url;
      video.load();
      // iOS may defer rendering a local clip until a muted inline play.
      if (!source.sample && /iP(?:hone|ad|od)/.test(navigator.userAgent)) void video.play().then(() => video.pause(), () => {});
      await ready;
      if (!Number.isFinite(video.duration) || !video.videoWidth) throw new Error('The file has no readable video track.');
      source.playable = true;
      source.duration = video.duration;
      source.width = video.videoWidth;
      source.height = video.videoHeight;
      if (!restore.fps && video.duration > .35) {
        const measured = await measureFrameRate(video);
        if (measured) {
          restore.fps = clamp(measured, 10, 240);
          restore.estimated = true;
        }
      }
      await seek(video, restore.time ?? 0);
    } else {
      video.removeAttribute('src');
      video.removeAttribute('poster');
      video.load();
      source.playable = false;
    }
    if (id !== state.generation) return;
    state.source = source;
    state.url = url;
    if (previousURL) URL.revokeObjectURL(previousURL);
    state.fps = restore.fps || 30;
    state.estimated = restore.estimated ?? !restore.fps;
    state.samples = restore.samples ?? [];
    state.anchors = restore.anchors ?? [];
    state.corrections = restore.corrections ?? [];
    state.calibration = restore.calibration ?? null;
    state.edits = [];
    state.settings = restore.settings ?? defaultSettings();
    state.repIndex = restore.repIndex ?? (state.samples.length ? 0 : -1);
    state.poseError = restore.poseError ?? false;
    state.stale = restore.stale ?? false;
    state.speed = 1;
    updateSpeed();
    updateClipLabel();
    refreshAnalysis();
    resizeOverlay();
  } catch (error) {
    if (url) URL.revokeObjectURL(url);
    if (previousURL && previousURL !== url) {
      video.poster = previousPoster;
      video.src = previousURL;
      video.addEventListener('loadeddata', () => { video.currentTime = previousTime; }, { once: true });
      video.load();
    } else video.removeAttribute('src');
    notify(error.message);
  } finally {
    if (id === state.generation) {
      state.loading = false;
      setButtons();
    }
  }
}

async function loadSample() {
  try {
    const response = await fetch(new URL('../media/sample-data.json', import.meta.url));
    if (!response.ok) throw new Error('Sample measurements are unavailable.');
    const restore = await response.json();
    await loadClip({ name: 'Sample squat', sample: true }, { ...restore, fps: 25, time: restore.time ?? 2.24 });
  } catch (error) {
    notify(error.message);
    await loadClip({ name: 'Sample squat', sample: true }, { fps: 25, time: 2.24 });
  }
}

async function openFile(file) {
  if (!file || busy()) return;
  await loadClip({ name: file.name, blob: file, sample: false });
  if (state.source?.blob === file) {
    if (duration() > MAX_SECONDS) notify(`This clip can be reviewed. Trim to ${MAX_SECONDS} seconds for analysis.`);
    openTools();
  }
}

function updateSpeed() {
  video.playbackRate = state.speed;
  for (const button of $('speed').querySelectorAll('button')) button.setAttribute('aria-pressed', String(Number(button.dataset.speed) === state.speed));
}

function syncPlay() {
  const paused = video.paused || video.ended;
  $('play').innerHTML = icon(paused ? 'play' : 'pause');
  $('play').setAttribute('aria-label', paused ? 'Play video' : 'Pause video');
  $('play').title = paused ? 'Play video (Space)' : 'Pause video (Space)';
  if (playFrame) cancelAnimationFrame(playFrame);
  if (!paused) {
    const tick = () => {
      paint();
      if (!video.paused && !video.ended) playFrame = requestAnimationFrame(tick);
    };
    playFrame = requestAnimationFrame(tick);
  } else paint();
}

function togglePlayback() {
  if (!videoReady() || busy() || state.point) return;
  if (video.paused) {
    if (video.ended || video.currentTime >= duration() - 0.02) video.currentTime = 0;
    void video.play().catch(() => notify('Playback could not start. Tap Play again.'));
  } else video.pause();
}
function jump(time) {
  if (!videoReady() || busy()) return;
  stopMarking();
  video.pause();
  video.currentTime = clamp(time, 0, Math.max(0, duration() - .001));
  paint();
}
function reviewFrame(time) {
  // Mobile WebKit can defer decoding while an inline video is outside the viewport.
  stage.scrollIntoView({ block: 'nearest' });
  jump(time);
}
function step(amount) {
  const index = Math.floor(video.currentTime * state.fps + .001) + amount;
  jump((Math.max(0, index) + .28) / state.fps);
}

function updateTools() {
  $('body-side').value = state.settings.side;
  $('facing').value = state.settings.facing;
  $('side-view').checked = state.settings.view;
  $('fps').value = Math.round(state.fps * 1000) / 1000;
  $('plate-size').value = state.calibration?.diameterMm ?? '';
  const count = state.anchors.length;
  const rate = state.estimated ? ' Frame rate is estimated. Enter the recording rate if known.' : '';
  $('tools-status').textContent = `${count ? `${count} plate ${count === 1 ? 'point' : 'points'} marked.` : 'Analyze a side-view clip to look for the plate, or mark its center on a clear frame.'}${rate}`;
  $('undo-point').disabled = !state.edits.length;
  $('suggest-bar').disabled = !videoReady() || busy();
  $('run-analysis').disabled = !videoReady() || busy() || duration() > MAX_SECONDS;
  if (duration() > MAX_SECONDS) $('tools-status').textContent = `Trim the clip to ${MAX_SECONDS} seconds to run analysis.`;
}

function openTools() {
  video.pause();
  updateTools();
  showDialog(tools);
}

function readTools() {
  const nextFps = Number($('fps').value);
  if (Number.isFinite(nextFps) && nextFps >= 10 && nextFps <= 240 && Math.abs(nextFps - state.fps) > .001) {
    state.fps = nextFps;
    state.estimated = false;
    state.stale = !!state.samples.length;
  }
  state.settings.view = $('side-view').checked;
  state.settings.side = $('body-side').value;
  state.settings.facing = $('facing').value;
  if (state.calibration) {
    const diameter = Number($('plate-size').value);
    state.calibration.diameterMm = diameter >= 50 && diameter <= 1000 ? diameter : null;
    state.settings.scale = state.calibration.diameterMm ? diameter / (20 * state.calibration.radius) : null;
  }
  updateClipLabel();
  refreshAnalysis();
}

function snapshot() {
  state.edits.push({
    anchors: structuredClone(state.anchors), corrections: structuredClone(state.corrections),
    calibration: state.calibration && { ...state.calibration }, scale: state.settings.scale,
    midfoot: state.settings.manualMidfoot, samples: state.samples.slice(), stale: state.stale,
  });
  if (state.edits.length > 25) state.edits.shift();
}

function stopMarking() {
  state.point = null;
  overlay.classList.remove('marking');
  $('point-instruction').hidden = true;
}

function startMarking(type, suggestion = null) {
  if (busy() || !videoReady() || video.seeking) return;
  const time = Math.floor(video.currentTime * state.fps + .001) / state.fps;
  let detail = '';
  let center;
  if (type === 'rim') {
    const anchor = closestTime(state.anchors, time);
    center = anchor && Math.abs(anchor.t - time) <= .51 / state.fps ? anchor : null;
    if (!center) {
      notify('Mark the plate center on this frame before calibrating.');
      detail = 'Tap the center of the near plate.';
      type = 'bar';
    } else if (Number($('plate-size').value) < 50 || Number($('plate-size').value) > 1000) {
      $('tools-status').textContent = 'Enter a plate diameter between 50 and 1,000 mm first.';
      $('plate-size').focus();
      return;
    } else detail = 'Tap the outer rim of the same plate.';
  }
  if (type === 'bar') detail = suggestion
    ? 'Check the suggested crosshair. Tap the actual plate center to confirm or correct it.'
    : 'Tap the center of the near plate.';
  if (type === 'foot') detail = 'Tap midway between heel and toe of the planted foot.';
  const joint = $('joint-select').value;
  if (type === 'joint') detail = `Tap the ${joint} on the selected body side.`;
  state.point = { type, time, center, joint, suggestion, diameter: Number($('plate-size').value) };
  closeDialog(tools);
  overlay.classList.add('marking');
  const close = make('button', 'icon-button');
  close.setAttribute('aria-label', 'Cancel point selection');
  close.innerHTML = icon('x');
  close.onclick = () => { stopMarking(); paint(); };
  $('point-instruction').replaceChildren(make('span', '', detail), close);
  $('point-instruction').hidden = false;
  stage.scrollIntoView({ block: 'nearest' });
  paint();
}

async function suggestCenter() {
  if (busy() || !videoReady() || video.seeking) return;
  const position = video.currentTime;
  const side = $('body-side').value;
  const button = $('suggest-bar');
  const status = $('tools-status');
  if (!$('side-view').checked) {
    status.textContent = 'Confirm a level side-on view before asking for a plate suggestion.';
    $('side-view').focus();
    return;
  }
  const controls = [...tools.querySelectorAll('button:not(.close-dialog)')].filter(el => !el.disabled);
  for (const control of controls) control.disabled = true;
  status.textContent = 'Looking for a clear circular plate on this frame…';
  state.loading = true;
  setButtons();
  let suggestion = null;
  try {
    const ratio = Math.min(1, 416 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * ratio);
    canvas.height = Math.round(video.videoHeight * ratio);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const sample = closestTime(state.samples, position);
    const pose = sample?.pose && Math.abs(sample.t - position) <= .075
      ? sample.pose : estimatePose(await getPoseModel(), canvas, video.videoWidth, video.videoHeight, .08);
    const reference = Number.isFinite(sample?.t) && Math.abs(sample.t - position) < .045 && strongBar(sample.bar)
      ? sample.bar : null;
    const match = plateCandidateForPose(grayFrame(ctx, canvas.width, canvas.height), ratio, pose,
      { side, facing: $('facing').value }, { reference, expectedRadius: state.calibration?.radius });
    if (match) suggestion = { x: match.x, y: match.y };
  } catch (error) {
    console.warn('Plate suggestion unavailable', error);
  } finally {
    state.loading = false;
    for (const control of controls) control.disabled = false;
    setButtons();
  }
  if (!tools.open || Math.abs(video.currentTime - position) > .05) return;
  if (suggestion) startMarking('bar', suggestion);
  else {
    status.textContent = 'No clear plate center. Try a clear standing frame or mark it manually.';
    button.focus();
  }
}

function markPoint(event) {
  if (!state.point || video.seeking) return;
  const { type, time, center, joint, diameter } = state.point;
  const rect = overlay.getBoundingClientRect();
  const p = {
    x: (event.clientX - rect.left) / rect.width * video.videoWidth,
    y: (event.clientY - rect.top) / rect.height * video.videoHeight,
  };
  if (type === 'rim' && distance(center, p) < 8) {
    notify('Choose a point farther out on the plate rim.');
    return;
  }
  snapshot();
  if (type === 'bar') {
    state.anchors = state.anchors.filter(a => Math.abs(a.t - time) > .51 / state.fps);
    state.anchors.push({ ...p, t: time });
    state.anchors.sort((a, b) => a.t - b.t);
    state.stale = Boolean(state.samples.length);
    notify('Plate center marked. Run Analyze video in Tracking tools to rebuild the path.');
  } else if (type === 'rim') {
    state.calibration = { t: time, center, radius: distance(center, p), diameterMm: diameter };
    state.settings.scale = diameter / (20 * state.calibration.radius);
    notify('Plate calibration set.');
  } else if (type === 'foot') {
    state.settings.manualMidfoot = p.x;
    notify('Midfoot reference set.');
  } else {
    const id = JOINTS[joint][state.analysis.side ?? 0];
    const point = { ...p, z: 0, v: 1, manual: true };
    const existing = state.corrections.find(c => Math.abs(c.t - time) < .51 / state.fps);
    if (existing) existing.joints[id] = point;
    else state.corrections.push({ t: time, joints: { [id]: point } });
    const exact = state.samples.find(f => Math.abs(f.t - time) < .51 / state.fps);
    const near = closestTime(state.samples, time);
    const pose = near && Math.abs(near.t - time) < .12 ? near.pose?.slice() : null;
    const frame = { ...(exact ?? { i: Math.round(time * state.fps), t: time, bar: null }), pose: pose ?? Array(33).fill(null) };
    frame.pose[id] = point;
    state.samples = state.samples.filter(f => f !== exact).concat(frame).sort((a, b) => a.t - b.t);
    notify(`${joint[0].toUpperCase()}${joint.slice(1)} corrected on this frame.`);
  }
  stopMarking();
  refreshAnalysis();
}

function undoPoint() {
  const edit = state.edits.pop();
  if (!edit) return;
  state.anchors = edit.anchors;
  state.corrections = edit.corrections;
  state.calibration = edit.calibration;
  state.settings.scale = edit.scale;
  state.settings.manualMidfoot = edit.midfoot;
  state.samples = edit.samples;
  state.stale = edit.stale;
  refreshAnalysis();
  updateTools();
}

async function runAnalysis() {
  if (!videoReady() || busy() || duration() > MAX_SECONDS) return;
  readTools();
  closeDialog(tools);
  stopMarking();
  const controller = new AbortController();
  state.controller = controller;
  const position = video.currentTime;
  video.pause();
  setButtons();
  $('progress-box').hidden = false;
  const progress = (value, label) => {
    $('progress-label').textContent = label;
    $('progress').value = value;
    paint();
  };
  try {
    const result = await scanVideo(video, {
      anchors: state.anchors, corrections: state.corrections, fps: state.fps, signal: controller.signal, progress,
      plateDiameter: state.calibration ? state.calibration.radius * 2 : undefined,
      autoPlate: state.settings, previous: state.stale && !state.poseError ? state.samples : null,
    });
    state.samples = result.samples;
    state.poseError = result.poseError;
    state.stale = false;
    state.edits = [];
    state.repIndex = -1;
    refreshAnalysis();
    state.repIndex = state.analysis.reps.length ? 0 : -1;
    const rep = currentRep();
    await seek(video, rep?.bottom ?? position);
    notify(state.anchors.length ? `Analysis complete · ${state.analysis.coverage}% plate coverage`
      : Number.isFinite(state.analysis.automaticPlateTime) ? 'Provisional plate path found. Check the center before measuring.'
      : 'Pose analysis complete. Mark the plate center to trace the bar.');
  } catch (error) {
    try { await seek(video, position); } catch { /* Let the video controls recover. */ }
    if (error.name !== 'AbortError') notify(error.message);
    else notify('Analysis canceled.');
  } finally {
    state.controller = null;
    $('progress-box').hidden = true;
    updateResults();
    paint();
  }
}

function recordCurrent() {
  const source = state.source;
  return {
    schema: 1, title: source.name, sample: source.sample, width: source.width, height: source.height,
    duration: duration(), fps: state.fps, estimated: state.estimated, settings: { ...state.settings },
    samples: state.samples, anchors: state.anchors, corrections: state.corrections,
    calibration: state.calibration, poseError: state.poseError, stale: state.stale,
    time: video.currentTime, repIndex: state.repIndex,
  };
}

function openSave() {
  const form = $('session-form');
  form.reset();
  const date = new Date();
  const today = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  form.elements.date.value = today;
  form.elements.reps.value = state.analysis.reps.length || '';
  form.elements.keepVideo.disabled = !state.source?.blob;
  showDialog($('save-dialog'));
}

async function submitSession(event) {
  event.preventDefault();
  const form = event.target;
  const submit = form.querySelector('button[type="submit"]');
  const data = new FormData(form);
  const optionalNumber = key => data.get(key) ? Number(data.get(key)) : null;
  const record = {
    ...recordCurrent(), id: crypto.randomUUID?.() ?? `set-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    exercise: data.get('exercise').trim(), weight: optionalNumber('weight'), rpe: optionalNumber('rpe'),
    enteredReps: Number(data.get('reps')), date: data.get('date'), createdAt: new Date().toISOString(),
    hasVideo: Boolean(data.get('keepVideo') && state.source.blob),
  };
  if (!record.exercise) {
    notify('Enter an exercise name.');
    return;
  }
  submit.disabled = true;
  try {
    await saveLift(record, record.hasVideo ? { video: state.source.blob } : {});
    closeDialog($('save-dialog'));
    notify('Session saved to this browser.');
  } catch (error) {
    notify(`Could not save this session. ${error.message}`);
  } finally { submit.disabled = false; }
}

function download(data, type, filename) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = make('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 7000);
}

function exportMeasurements(format) {
  const record = exportRecord ?? recordCurrent();
  const analysis = SQUAT.measure(record.samples, { ...record.settings, trackingStale: record.stale });
  const { reps, frames, midfoot, scale, direction, coverage, quality, automaticPlateTime } = analysis;
  const filename = `barline-${record.date ?? 'analysis'}.${format}`;
  if (format === 'json') {
    const repSummaries = reps.map(({ bottomFrame, ...r }, i) => ({ ...r, observations: observations(analysis, reps[i]) }));
    download(JSON.stringify({ ...record, analysis: { reps: repSummaries, midfoot, scale, direction, coverage, quality, automaticPlateTime } }, null, 2),
      'application/json', filename);
  } else {
    const columns = ['time_s', 'rep', 'plate_x_px', 'plate_y_px', 'plate_match', 'plate_manual',
      'midfoot_x_px', 'horizontal_from_midfoot_px', 'horizontal_from_midfoot_cm', 'depth_below_knee_px',
      'knee_flex_deg', 'hip_flex_deg', 'torso_inclination_deg', 'ankle_dorsiflex_deg', 'heel_above_toe_px', 'hip_x_px',
      'rep_status', 'rep_avg_concentric_m_s', 'rep_peak_concentric_m_s', 'rep_peak_velocity_time_s', 'rep_velocity_partial',
      'concentric_velocity_m_s', 'rep_velocity_loss_pct', 'rep_velocity_reference', 'rep_sticking_time_s', 'plate_provisional'];
    const velocityByTime = new Map(reps.flatMap(r => (r.velocity.profile ?? []).map(p => [p.t, p.value])));
    const rows = record.samples.map((f, index) => {
      const indexInSet = reps.findIndex(r => f.t >= r.start && f.t <= r.end);
      const rep = reps[indexInSet];
      const velocity = rep?.velocity;
      const b = f.bar;
      const frame = frames[index];
      const drift = b && !b.provisional && midfoot !== null && direction ? (b.x - midfoot) * direction : null;
      const view = record.settings.view;
      const row = [f.t, rep ? indexInSet + 1 : null, b?.x, b?.y, b?.score, b ? Number(Boolean(b.manual)) : null,
        midfoot, drift, drift !== null && scale ? drift * scale : null, view ? frame.depth : null,
        view ? frame.knee : null, view ? frame.hip : null, view ? frame.torso : null, view ? frame.ankle : null, view ? frame.heel : null, view ? frame.hipX : null,
        rep?.status, velocity?.average, velocity?.peak, velocity?.peakTime,
        velocity?.partial == null ? null : Number(velocity.partial),
        velocityByTime.get(f.t), velocity?.lossPct, velocity?.referenceRep, velocity?.sticking?.time,
        b ? Number(Boolean(b.provisional)) : null];
      return row.map(value => typeof value === 'string' ? value : Number.isFinite(value) ? Number(value.toFixed(5)) : '').join(',');
    });
    download([columns.join(','), ...rows].join('\r\n'), 'text/csv;charset=utf-8', filename);
  }
  closeDialog($('export-dialog'));
  exportRecord = null;
}

function exportDialog(record) {
  exportRecord = record;
  showDialog($('export-dialog'));
}

function checkedSessions() {
  return Array.from(document.querySelectorAll('#session-list input:checked')).map(input => input.value);
}

function clearComparison() {
  comparisonGeneration++;
  for (const clip of $('comparison-results').querySelectorAll('video')) {
    clip.pause();
    clip.removeAttribute('src');
    clip.load();
  }
  $('comparison-results').replaceChildren();
  for (const url of comparisonURLs) URL.revokeObjectURL(url);
  comparisonURLs = [];
  $('comparison').hidden = true;
}

async function renderSessions() {
  const list = $('session-list');
  clearComparison();
  $('compare-sessions').disabled = true;
  try {
    sessions = await listLifts();
    list.replaceChildren();
    if (!sessions.length) list.append(make('p', 'session-empty', 'Saved analyses will appear here. Review a video and choose Save session.'));
    for (const session of sessions) {
      const row = make('div', 'session-row');
      const check = make('input');
      check.type = 'checkbox';
      check.value = session.id;
      check.setAttribute('aria-label', `Select ${session.exercise}, ${session.date}`);
      check.onchange = () => {
        const ids = checkedSessions();
        if (ids.length > 2) { check.checked = false; return; }
        $('compare-sessions').disabled = ids.length !== 2;
        clearComparison();
      };
      const title = make('div', 'session-name');
      const fields = [session.date, session.weight !== null ? `${session.weight} kg` : '', `${session.enteredReps} reps`,
        session.rpe ? `RPE ${session.rpe}` : ''].filter(Boolean);
      title.append(make('strong', '', session.exercise), make('span', '', fields.join(' · ')));
      const open = make('button', 'button small secondary', 'Open');
      open.onclick = async () => {
        if (busy()) return;
        try {
          const record = await getLift(session.id);
          const blob = record.hasVideo ? await getBlob(record.id, 'video') : null;
          location.hash = 'analyzer';
          await loadClip({ name: record.title, sample: record.sample, width: record.width, height: record.height, duration: record.duration, blob }, record);
        } catch { notify('This saved session could not be opened.'); }
      };
      const exp = make('button', 'icon-button secondary');
      exp.innerHTML = icon('download');
      exp.setAttribute('aria-label', 'Export saved measurements');
      exp.onclick = () => exportDialog(session);
      const remove = make('button', 'icon-button secondary');
      remove.innerHTML = icon('trash');
      remove.setAttribute('aria-label', 'Delete session');
      remove.onclick = async () => {
        if (!confirm(`Delete the ${session.exercise} session from ${session.date}?`)) return;
        try { await deleteLift(session.id); await renderSessions(); }
        catch { notify('The saved session could not be deleted.'); }
      };
      row.append(check, title, open, exp, remove);
      list.append(row);
    }
  } catch {
    list.replaceChildren(make('p', 'session-empty', 'Local storage is unavailable in this browser session.'));
  }
}

async function compareVideos(selected, analysis, target, titles, generation) {
  try {
    const sharedSample = selected.some(s => s.sample) ? sampleBlob() : null;
    const sources = await Promise.all(selected.map(s => s.sample ? sharedSample
      : s.hasVideo ? getBlob(s.id, 'video') : null));
    if (generation !== comparisonGeneration || !sources.every(Boolean)) return;
    const pair = make('div', 'comparison-videos');
    const clips = sources.map((source, i) => {
      const rep = analysis[i].reps[0];
      const video = make('video');
      const group = make('div');
      group.append(make('p', 'video-caption', titles[i]), video);
      pair.append(group);
      video.muted = true;
      video.playsInline = true;
      video.controls = true;
      video.preload = 'metadata';
      video.setAttribute('aria-label', `Set recorded ${titles[i]}`);
      video.addEventListener('loadedmetadata', () => { video.currentTime = rep?.bottom ?? 0; });
      const url = URL.createObjectURL(source);
      comparisonURLs.push(url);
      video.src = url;
      return video;
    });
    const slider = make('input', 'timeline');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '1000';
    slider.value = '0';
    const scrub = make('label', 'comparison-scrub', 'Scrub both clips');
    scrub.append(slider);
    slider.oninput = () => {
      for (const [i, video] of clips.entries()) {
        if (!Number.isFinite(video.duration)) continue;
        const rep = analysis[i].reps[0];
        video.pause();
        const start = rep?.start ?? 0;
        const end = rep?.end ?? video.duration - .001;
        video.currentTime = start + Number(slider.value) / 1000 * (end - start);
      }
    };
    target.append(pair, scrub);
  } catch {
    notify('The saved videos could not be loaded for comparison.');
  }
}

function compareSessions() {
  const ids = checkedSessions();
  const selected = ids.map(id => sessions.find(s => s.id === id)).filter(Boolean);
  if (selected.length !== 2) return;
  clearComparison();
  const generation = comparisonGeneration;
  const analysis = selected.map(s => SQUAT.measure(s.samples, { ...s.settings, trackingStale: s.stale }));
  const box = $('comparison-results');
  const table = make('table', 'comparison-table');
  const rows = [
    ['Measurement', ...selected.map(s => `${s.date}${s.weight !== null ? ` · ${s.weight} kg` : ''}`)],
    ['Detected attempts', ...analysis.map(a => a.reps.length)],
    ['First attempt', ...analysis.map(a => repLabel[a.reps[0]?.status] ?? '—')],
    ['Knee flexion', ...analysis.map(a => degree(a.reps[0]?.knee))],
    ['Torso inclination', ...analysis.map(a => degree(a.reps[0]?.torso))],
    ['Bar travel', ...analysis.map(a => length(a.reps[0]?.excursion, a.scale))],
    ['Descent / ascent', ...analysis.map(a => `${seconds(a.reps[0]?.descent)} / ${seconds(a.reps[0]?.ascent)}`)],
  ];
  rows.forEach((vals, i) => {
    const row = make('tr');
    row.append(...vals.map(val => make(i === 0 ? 'th' : 'td', '', String(val))));
    table.append(row);
  });
  const canvas = make('canvas');
  const calibrated = analysis.every(a => a.scale && a.midfoot !== null && a.direction && a.reps.length);
  const mode = calibrated ? 'bar' : 'knee';
  const data = analysis.map((a, i) => (a.reps.length ? chartData(selected[i].samples, a, a.reps[0], mode).series[0].points : []));
  const hasData = data.some(points => points.some(Boolean));
  const description = make('p', 'dialog-note', calibrated ? 'Calibrated plate displacement from midfoot (cm).'
    : hasData ? 'Knee flexion comparison (degrees). Calibrate both clips and set midfoot to compare distance on one scale.'
    : 'Each set needs a visible squat attempt to compare movement.');
  const legend = make('div', 'chart-legend');
  const color = ['#d85e35', '#398569'];
  for (const [i, s] of selected.entries()) {
    const entry = make('span', '', rows[0][i + 1]);
    const swatch = make('i');
    swatch.style.background = color[i];
    entry.prepend(swatch);
    legend.append(entry);
  }
  box.replaceChildren(table, description);
  if (hasData) box.append(canvas, legend);
  $('comparison').hidden = false;
  if (hasData) plot(canvas, data.map((points, i) => ({ points, color: color[i] })), { unit: calibrated ? ' cm' : '°', zero: calibrated });
  void compareVideos(selected, analysis, box, rows[0].slice(1), generation);
  $('comparison').scrollIntoView({ block: 'nearest' });
}

function updateRoute() {
  const log = location.hash === '#sessions';
  $('analyzer-page').hidden = log;
  $('sessions-page').hidden = !log;
  for (const [id, active] of [['nav-analyzer', !log], ['nav-sessions', log]]) {
    if (active) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  if (log) { video.pause(); void renderSessions(); }
  else {
    clearComparison();
    requestAnimationFrame(resizeOverlay);
    if (!sampleStarted && !state.source && !busy()) {
      sampleStarted = true;
      void loadSample();
    }
  }
  window.scrollTo(0, 0);
}

document.querySelectorAll('.close-dialog').forEach(button => button.onclick = () => closeDialog(button.closest('dialog')));
document.querySelectorAll('.upload-trigger').forEach(button => button.onclick = () => {
  if ($('guide-dialog').open) closeDialog($('guide-dialog'));
  $('upload').click();
});
$('upload').onchange = () => { const [file] = $('upload').files; $('upload').value = ''; void openFile(file); };
$('sample-button').onclick = () => { if (!busy()) void loadSample(); };
$('camera-help').onclick = () => showDialog($('guide-dialog'));
$('about').onclick = () => showDialog($('about-dialog'));
$('tracking-tools').onclick = openTools;
$('tools-dialog').addEventListener('close', () => { if (!state.loading) readTools(); });
$('play').onclick = togglePlayback;
$('prev-frame').onclick = () => step(-1);
$('next-frame').onclick = () => step(1);
$('timeline').oninput = () => jump(Number($('timeline').value) * duration() / 1000);
$('speed').onclick = event => {
  const button = event.target.closest('button');
  if (button && !busy()) { state.speed = Number(button.dataset.speed); updateSpeed(); }
};
$('expand').onclick = () => {
  const expanded = stage.classList.toggle('expanded');
  $('expand').setAttribute('aria-label', expanded ? 'Close expanded video' : 'Expand video');
  $('expand').title = expanded ? 'Close expanded video' : 'Expand video';
  $('expand').innerHTML = icon(expanded ? 'x' : 'expand');
  resizeOverlay();
};
for (const name of Object.keys(state.show)) {
  const button = $(`${name}-toggle`);
  button.onclick = () => {
    state.show[name] = !state.show[name];
    button.setAttribute('aria-pressed', String(state.show[name]));
    paint();
  };
}
$('mark-bar').onclick = () => startMarking('bar');
$('suggest-bar').onclick = () => void suggestCenter();
$('mark-rim').onclick = () => startMarking('rim');
$('mark-foot').onclick = () => startMarking('foot');
$('mark-joint').onclick = () => startMarking('joint');
$('undo-point').onclick = undoPoint;
$('run-analysis').onclick = () => void runAnalysis();
$('cancel-scan').onclick = () => state.controller?.abort();
overlay.addEventListener('click', markPoint);
$('graph-mode').onchange = updateChart;
chart.addEventListener('click', event => {
  const rep = currentRep();
  if ($('graph-mode').value === 'path' || !chartMapping || (!rep && state.analysis.reps.length) || !videoReady()) return;
  const { start, end, left, right } = chartMapping;
  const x = event.clientX - chart.getBoundingClientRect().left;
  const ratio = clamp((x - left) / (right - left || 1), 0, 1);
  reviewFrame((rep?.start ?? 0) + start + ratio * (end - start));
});
$('save-session').onclick = openSave;
$('session-form').onsubmit = submitSession;
$('export-clip').onclick = () => exportDialog(null);
document.querySelectorAll('.export-format').forEach(button => button.onclick = () => exportMeasurements(button.dataset.format));
$('compare-sessions').onclick = compareSessions;
const drop = $('drop-zone');
drop.ondragover = event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  drop.classList.add('dragging');
};
drop.ondragleave = event => { if (!drop.contains(event.relatedTarget)) drop.classList.remove('dragging'); };
drop.ondrop = event => {
  event.preventDefault();
  drop.classList.remove('dragging');
  void openFile(event.dataTransfer.files[0]);
};

for (const name of ['play', 'pause', 'ended']) video.addEventListener(name, syncPlay);
for (const name of ['seeked', 'loadeddata', 'timeupdate']) video.addEventListener(name, () => {
  paint();
  if (name === 'loadeddata') setButtons();
});
window.addEventListener('hashchange', updateRoute);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && stage.classList.contains('expanded')) $('expand').click();
  if (event.key === 'Escape' && state.point) { stopMarking(); paint(); }
  if (document.querySelector('dialog[open]') || $('analyzer-page').hidden
    || /^(INPUT|SELECT|BUTTON|TEXTAREA|A|SUMMARY)$/.test(event.target.tagName) || busy()) return;
  if (event.key === ' ') { event.preventDefault(); togglePlayback(); }
  if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
  if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
});
if ('ResizeObserver' in window) {
  new ResizeObserver(resizeOverlay).observe(stage);
  new ResizeObserver(updateChart).observe(chart);
} else {
  window.addEventListener('resize', () => { resizeOverlay(); updateChart(); });
}
updateRoute();
refreshAnalysis();
