// Adapted from Bar Path's MediaPipe loader (MIT) and the official VIDEO-mode sample.
const root = new URL('../vendor/mediapipe/', import.meta.url).href;
let model;
let timestamp = 0;

export async function getPoseModel() {
  if (!model) {
    model = import(root + 'vision_bundle.mjs').then(({ PoseLandmarker }) =>
      PoseLandmarker.createFromOptions({
        wasmLoaderPath: root + 'wasm/vision_wasm_internal.js',
        wasmBinaryPath: root + 'wasm/vision_wasm_internal.wasm',
      }, {
        baseOptions: { modelAssetPath: root + 'pose_landmarker_lite.task', delegate: 'CPU' },
        runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: .55,
        minPosePresenceConfidence: .55, minTrackingConfidence: .55,
      })).catch(error => {
      model = null;
      throw error;
    });
  }
  const task = await model;
  // Reset temporal tracking between clips. Keep the WASM and model resident.
  await task.setOptions({ runningMode: 'IMAGE' });
  await task.setOptions({ runningMode: 'VIDEO' });
  return task;
}

export function estimatePose(task, canvas, width, height, timeStep) {
  timestamp += Math.max(1, Math.round(timeStep * 1000));
  const result = task.detectForVideo(canvas, timestamp);
  const pose = result?.landmarks?.[0];
  return pose?.map(p => ({
    x: p.x * width, y: p.y * height, z: p.z, v: Math.min(p.visibility ?? 1, p.presence ?? 1),
  })) ?? null;
}
