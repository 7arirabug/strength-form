import { clamp, median } from './geometry.js';

export function waitVideo(video, event, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const tidy = () => {
      clearTimeout(timer);
      video.removeEventListener(event, done);
      video.removeEventListener('error', failed);
    };
    const done = () => { tidy(); resolve(); };
    const failed = () => {
      tidy();
      reject(new Error('This video could not be decoded. Try an H.264 MP4 or a compatible MOV.'));
    };
    const timer = setTimeout(() => {
      tidy();
      reject(new Error('The video did not respond. Try a shorter H.264 MP4.'));
    }, timeout);
    video.addEventListener(event, done, { once: true });
    video.addEventListener('error', failed, { once: true });
  });
}

export function seek(video, time) {
  const target = clamp(time, 0, Math.max(0, video.duration - .001));
  if (Math.abs(video.currentTime - target) < .0005 && video.readyState >= 2 && !video.seeking) {
    return Promise.resolve();
  }
  const ready = waitVideo(video, 'seeked', 6500);
  video.currentTime = target;
  return ready.then(() => {
    if (Math.abs(video.currentTime - target) > .075) {
      throw new Error('The video could not seek to that frame. Try loading it as a local H.264 MP4.');
    }
  });
}

// requestVideoFrameCallback reports presented media timestamps, independently of display refresh.
export async function measureFrameRate(video) {
  if (!video.requestVideoFrameCallback) return null;
  const previous = video.currentTime;
  const rate = video.playbackRate;
  const times = [];
  let token;
  let timer;
  const result = new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      if (token) video.cancelVideoFrameCallback(token);
      const intervals = times.slice(1).map((t, i) => t - times[i]).filter(t => t > .002 && t < .13);
      const shortest = Math.min(...intervals);
      const interval = median(intervals.filter(t => t <= shortest * 1.15));
      resolve(intervals.length >= 5 && interval ? 1 / interval : null);
    };
    const frame = (_, data) => {
      times.push(data.mediaTime);
      if (times.length >= 17) finish();
      else token = video.requestVideoFrameCallback(frame);
    };
    token = video.requestVideoFrameCallback(frame);
    timer = setTimeout(finish, 1800);
    video.addEventListener('ended', finish, { once: true, signal: AbortSignal.timeout?.(1900) });
  });
  // A slower sample limits dropped-frame bias for 60/120 fps clips.
  video.playbackRate = .5;
  void video.play().catch(() => {});
  const fps = await result;
  video.pause();
  video.playbackRate = rate;
  await seek(video, previous);
  if (!fps) return null;
  const common = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 119.88, 120, 240];
  return common.reduce((best, n) => Math.abs(n - fps) < Math.abs(best - fps) ? n : best, Math.round(fps * 100) / 100);
}
