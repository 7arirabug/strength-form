# strength-form
Free, browser-based strength training technique and bar-path analyzer.

## Barline

Barline is a free, browser-based analyzer for side-view barbell squats, designed for high-bar sets. It uses a plate tracker with manual points, optional center suggestions, and MediaPipe Pose. Videos, inference, and session records stay in the browser. The browser downloads static app files, the sample, and the model from the same origin. There are no accounts, analytics, backend services, paid APIs, or build dependencies.

## Use Barline

1. **Film directly from the side.** Set a level, fixed camera at about hip height, pointed toward the end of the bar. Keep head, feet, and the nearest plate in view. Use a single lifter, good light, and the standard lens. Include the standing position before the descent and keep recording through the outcome when possible. Use the same camera placement for comparisons.
2. **Upload a clip.** H.264 MP4 is the preferred format. MOV and other formats depend on the browser's decoder. Clips up to 45 seconds can be analyzed. Longer clips can be played and inspected.
3. **Set up tracking.** In **Tracking tools**, select the visible side of the lifter or leave it on Auto. Confirm the camera is level and side-on. Set the direction the lifter faces if automatic selection is ambiguous. Pause on a clear frame, choose **Mark plate center**, and tap where the sleeve meets the closest plate. **Suggest plate center** can preview a candidate for a clear circular plate. Tap the actual center to confirm or correct the crosshair. Use a clear standing frame with visible landmarks, a known facing direction, and a confirmed side-on view. With no manual marks, the scan can start a provisional track when a round candidate follows the lifter. Mark its actual center and rerun to unlock plate measurements. A bar-end center can also seed a path if the same point stays visible.
4. **Calibrate when the diameter is known.** Mark the center of the plate face. On the same frame, enter its diameter in millimeters, choose **Calibrate from rim**, and tap the outer rim of the same plate. Pick a circular plate facing the camera. The conversion is diameter divided by twice the marked radius. Measurements otherwise use source-video pixels.
5. **Analyze.** Open **Tracking tools** and choose **Analyze video**. Review the orange plate trail, mint skeletal overlay, and dashed midfoot line. If the foot reference is missing or incorrect, stand on a clear frame and choose **Set midfoot**. The tracker attempts to resume after a brief occlusion. If the path still has a gap, mark a nearby clear center and rerun. Use **Place joint** to correct an individual landmark on the chosen side and frame. **Undo last edit** reverses manual point edits before the next scan.
6. **Review and compare.** Scrub the timeline, step with the frame buttons, and play at 0.25×, 0.5×, or 1×. Select a rep to review its deepest observed frame. A timestamped technique note opens the sampled frame behind that observation. Select **All reps** to compare movement curves. With the page focused, Space toggles playback and the arrow keys step frames.
7. **Save or export.** Enter the exercise, date, load, rep count, and optional RPE to save to IndexedDB. Keeping a video is optional for uploads. Compare two saved sets in **Sessions**. Both videos can be scrubbed side by side if both are available. Export JSON for rep summaries and timestamped observations, or CSV for per-sample values with rep status and eligible velocity summaries. Exported measurements omit video bytes. IndexedDB records can be cleared by the browser or lost when switching devices, profiles, or site origins.

The app opens with a real gym sample. Its precomputed measurements use the same pose model and tracker, with plate points checked and corrected manually. The sample's plate diameter is unknown, so it displays pixels. The clip demonstrates the workflow and is not a model for ideal squat depth.

## Interpreting measurements

| Readout | What Barline measures |
| --- | --- |
| Squat depth | Vertical image distance between estimated hip and knee centers. Positive depth in exports means the hip center is below the knee. This differs from a competition judgment based on the hip crease. |
| Flexion and inclination | Knee and hip flexion are calculated as 180° minus their included angles. Torso inclination is measured from image vertical. Ankle dorsiflexion is a projected estimate from the shin and ankle-to-toe lines. |
| Tempo and reps | Side-view knee flexion and hip movement identify completed, shallow, incomplete, and interrupted attempts. A visible reversal after an initial rise can flag a possible failed ascent. A confidently tracked bar that drops and stays low while the lifter stands also flags an interrupted attempt. A clip cut or a long visibility gap preserves visible attempts with an uncertain outcome. A stable foot shift is a cue to review balance. |
| Plate path | Normalized template correlation follows the selected point in both directions. During a short loss, a bounded search can use the shoulder to guide the search area. Recovery cross-checks broader plate context and the sleeve image, requires consistent matches, and leaves intervening frames empty. Peak-to-peak travel is the difference between the leftmost and rightmost tracked horizontal positions within a rep. |
| Estimated concentric velocity | Average is net upward plate displacement divided by the observed ascent time. Peak is the fastest smoothed upward rate over a short sampled window. Both use a valid plate scale, reliable phase boundaries and a continuous, high-confidence trace. For a confirmed reversal or bar drop, the eligible measurement covers the first rise and is labeled as partial. |
| Velocity loss | Percent below the fastest eligible mean in the same clip. Requires at least two completed, non-partial ascents with similar vertical travel. The readout names the reference rep. |
| Possible sticking point | A sustained interior slowdown followed by renewed upward speed. Select **Concentric velocity** in the chart to see its marker. Click the technique note to review the sampled frame. |
| Midfoot and direction | A stable standing heel–toe midpoint supplies the automatic reference. A manual reference overrides it. Directional distances require a known facing direction. |
| Hip travel | The projected hip center is compared with its location at the start of each rep, in source pixels. The plate's physical scale is not applied to hip travel. |
| Changes worth reviewing | Backward travel during ascent, possible heel rise, increased torso inclination, and changes in depth or horizontal travel across reps. These are review prompts. Anatomy, stance, mobility, and the task can explain changes. |

The default backward-ascent review threshold is 3 cm after calibration or 5.5% of the projected leg length without calibration. It is a display heuristic, not a normative technique standard. Backward-drift notes jump to the largest backward displacement measured within a continuous part of the observed ascent. Heel rise, early torso change, reversal, and a possible step each link to the sample behind that observation. Weak landmark and plate detections suppress affected comparisons. A good match still can follow the wrong feature when plates, racks, or people overlap. Heel rise can be confused with shoe shape, changes in stance, or foot occlusion.

A single camera cannot recover true three-dimensional joint angles, identify every occlusion, or automatically certify camera alignment. Panning, tilt, perspective and lens distortion affect the reported measurements. A plainly oblique or moving-camera clip should be reviewed visually with the side-view setting off. Angles and distances are coaching estimates. Barline does not diagnose injuries or predict injury risk.

The concentric phase uses the observed end of the bottom pause through the standing threshold or first confirmed reversal. Velocity is image-plane vertical velocity in meters per second. It depends on calibration, perspective, and frame sampling. The peak is a smoothed estimate and can miss brief bursts of speed. Set-level velocity summaries use the median of measured complete attempts.

### Sampling and compatibility

Playback uses native inline HTML video. Frame stepping uses the entered or estimated recording cadence. On constant-rate material it steps by the nominal frame interval. Variable-frame-rate iPhone recordings, slo-mo edits, and dropped presentation frames can make time-based stepping approximate. Use a constant-rate export when exact frame stepping matters.

Analysis uses a bounded-resolution canvas with about 12–16 samples per second on common frame rates. Frame stepping can show video frames between analysis samples. Brief events can occur between samples. First analysis downloads the local 5.6 MB Lite model and its WASM runtime. The app expects modern Safari with WebAssembly SIMD and WebGL, such as Safari 17 or newer. Large or long clips, heat throttling, and older phones can make analysis slower.

## Run locally

Serve the contents over HTTP instead of opening the HTML through `file:`. Python 3 is sufficient because loaded uploads and the sample are decoded from local Blob URLs.

```sh
cd strength-form
python3 -m http.server 3000
```

Open `http://localhost:3000`. The app uses relative paths and requires no compilation.

## GitHub Pages

The repository is ready for branch-based GitHub Pages publishing. In **Settings → Pages**, select **Deploy from a branch**, then **main** and **/ (root)**. GitHub Pages serves the static files directly and rebuilds when changes land on the publishing branch.

The project site URL is https://7arirabug.github.io/strength-form/.

## Reused code and assets

- [justinbischoff/bar-path](https://github.com/justinbischoff/bar-path/tree/a733810fa82383f44c464c03bb33084a5f05324b) supplies the MIT-licensed template-matching kernel, pose-loading baseline, and IndexedDB transaction patterns. The original static app and its model initialization were exercised before adaptation. Its Olympic lift phase rules are specific to those lifts. See `LICENSE`.
- [google-ai-edge/mediapipe-samples](https://github.com/google-ai-edge/mediapipe-samples/tree/4a99a2f51c0e91643956a5bce5870fee6251a335/examples/pose_landmarker/js) points to the [official web implementation](https://github.com/google-ai-edge/mediapipe-samples-web/tree/20962901383b7e273e869315b41d5302f8c7238c), which uses VIDEO-mode landmark detection. The app uses the pinned MediaPipe Tasks Vision 1.0.1 WASM bundle from Bar Path and the official Pose Landmarker Lite float16 v1 model. See `vendor/mediapipe/LICENSE`.
- [A Man Working Out in the Gym](https://www.pexels.com/video/a-man-working-out-in-the-gym-4921641/) by Antoni Shkraba is trimmed and reframed for the sample under the [Pexels License](https://www.pexels.com/license/). The video and poster retain their separate media terms.
- Inter is distributed under the SIL Open Font License. See `media/inter-LICENSE.txt`.

The video, tracker, and plotting modules are independent of the squat definitions in `js/squat.js`. Additional exercises can provide their own phase and measurement functions. Barline currently supports squat analysis only.

## Repository comparison

See the [repository and license review](docs/repository-review.md) for all six references, the reuse decisions and the measurement limits.

## Regression tests

Run `node --test` from the repository root with Node.js 22.7 or newer. The dependency-free suite checks the bundled two-rep sample, completed and interrupted attempts, cut footage, visibility gaps, foot steps, observation times, calibrated velocity, tracking recovery, and round-plate suggestion.

## Verification

- Chromium on Linux was used for the real-video upload flow, frame stepping and slow motion, plate and midfoot marking, known-diameter calibration, manual joint correction, rep selection, export, and saving and comparing local sessions.
- Playwright WebKit on Linux, at an emulated 390 px iPhone viewport, decoded the H.264 sample and ran the local pose model and plate tracker. Actual iPhone and macOS Safari hardware were unavailable. On-device speed, variable-frame-rate behavior, and camera/codec differences still need hardware testing.
- The sample was inspected in real gym lighting. The plate tracker was also checked on known pixel motion with brightness changes and a temporary occlusion. Low-visibility pose, unconfirmed camera angle, and incomplete plate traces were checked to verify that the affected results were withheld.
- The recovery pass resumed tracking in a gym clip with a temporary obstruction added over the plate, while preserving the missing interval. A real clip cut off mid-ascent produced an incomplete attempt in Chromium and WebKit.
- The bundled gym clip uses manual anchors. In two single-seed comparisons on this clip, recovery increased coverage from 13% to 23% and from 22% to 39%. The clip still needs manual corrections for a reliable full set. The optional rim suggestion is intentionally conservative and may return no result for angled, slotted, or partially hidden plates. Recheck the path and add an anchor near a gap. Tracking accuracy and squat classifications have yet to be benchmarked against a labeled dataset.
