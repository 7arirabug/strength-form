import { createTracker, follow, grayFrame } from './tracker.js';
import { closestTime, distance } from './geometry.js';
import { getPoseModel, estimatePose } from './pose.js';
import { seek } from './video.js';

export const MAX_SECONDS = 45;

export async function scanVideo(video, options) {
  const { anchors, corrections, fps, plateDiameter, signal, progress, previous } = options;
  const w = video.videoWidth;
  const h = video.videoHeight;
  const ratio = Math.min(1, 512 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const context = canvas.getContext('2d', { willReadFrequently: Boolean(anchors.length) });
  const stride = Math.max(1, Math.round(fps / 15));
  const step = stride / fps;
  const count = Math.max(1, Math.ceil(video.duration * fps - .5));
  const anchorFrames = new Map(anchors.map(a => [Math.min(count - 1, Math.round(a.t * fps)), a]));
  const correctionFrames = new Map(corrections.map(c => [Math.min(count - 1, Math.round(c.t * fps)), c]));
  const indices = new Set([...anchorFrames.keys(), ...correctionFrames.keys(), count - 1]);
  for (let i = 0; i < count; i += stride) indices.add(i);
  const samples = [...indices].sort((a, b) => a - b).map(i => ({ i, t: i / fps, pose: null, bar: null }));
  const reusedPose = previous?.some(f => f.pose);
  let poseModel;
  let poseError = false;
  if (!reusedPose) {
    progress(0, 'Loading pose model');
    try { poseModel = await getPoseModel(); }
    catch (error) {
      console.warn('Pose model unavailable', error);
      poseError = true;
    }
  }
  signal.throwIfAborted();
  const total = samples.length * (anchors.length ? 2 : 1);
  let forwardTracker = null;
  for (const [index, frame] of samples.entries()) {
    signal.throwIfAborted();
    if (reusedPose) {
      const earlier = closestTime(previous, frame.t);
      if (earlier && Math.abs(earlier.t - frame.t) <= step * .7) frame.pose = earlier.pose?.slice() ?? null;
    }
    const anchor = anchorFrames.get(frame.i);
    if (poseModel || anchor || forwardTracker?.misses < 5) {
      await seek(video, Math.min(video.duration - .001, frame.t + .28 / fps));
      signal.throwIfAborted();
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (anchor || forwardTracker) {
        const image = grayFrame(context, canvas.width, canvas.height);
        if (anchor) {
          forwardTracker = createTracker(anchor, image, ratio, plateDiameter);
          frame.bar = { x: anchor.x, y: anchor.y, score: 1, manual: true };
        } else frame.bar = follow(forwardTracker, image, ratio);
      }
      if (poseModel) {
        try { frame.pose = estimatePose(poseModel, canvas, w, h, step); }
        catch (error) {
          console.warn('Pose processing stopped', error);
          poseError = true;
          poseModel = null;
        }
      }
    }
    const correction = correctionFrames.get(frame.i);
    if (correction) {
      frame.pose = frame.pose ? [...frame.pose] : Array(33).fill(null);
      for (const [joint, p] of Object.entries(correction.joints)) frame.pose[joint] = p;
    }
    if (index % 4 === 0) {
      progress((index + 1) / total, 'Reading movement');
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  if (anchors.length) {
    let backwardTracker = null;
    for (let index = samples.length - 1; index >= 0; index--) {
      signal.throwIfAborted();
      const frame = samples[index];
      const anchor = anchorFrames.get(frame.i);
      if (anchor || backwardTracker?.misses < 5) {
        await seek(video, Math.min(video.duration - .001, frame.t + .28 / fps));
        signal.throwIfAborted();
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = grayFrame(context, canvas.width, canvas.height);
        if (anchor) backwardTracker = createTracker(anchor, image, ratio, plateDiameter);
        else {
          const candidate = follow(backwardTracker, image, ratio);
          if (candidate && frame.bar && distance(candidate, frame.bar) > 8 / ratio) {
            // The passes disagree. Leave an explicit gap unless one match is markedly stronger.
            frame.bar = Math.abs(candidate.score - frame.bar.score) > .16
              ? (candidate.score > frame.bar.score ? candidate : frame.bar) : null;
          } else if (candidate && (!frame.bar || candidate.score > frame.bar.score)) frame.bar = candidate;
        }
      }
      if (index % 4 === 0) {
        progress((total - index) / total, 'Checking the plate path');
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
  }
  progress(1, 'Finishing analysis');
  return { samples, poseError };
}
