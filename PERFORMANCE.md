# HeavySim Pure Blood Performance & Verification Report

- **Commit:** `4348fa3e02b20b29c9862945ececd9e439bed793` (branch `blood/trust-hit-sound-gate-20261229`, base `dc52f3d16cdd02ef2fdfca7301094000223c7a8f`)
- **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` (`--release` native `hs_gate` & production `hs_build` zero-WASI WASM)
- **Host OS & CPU:** `Linux-6.8.0-147-generic-x86_64-with-glibc2.39` / `AMD Ryzen 5 7640HS w/ Radeon 760M Graphics`
- **Browser & Software WebGL2 Renderer:** `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/156.0.8078.4 Safari/537.36` / `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)` (`WebGL 2.0 (OpenGL ES 3.0 Chromium)`)
- **Viewport / DPR / Quality:** `1280x720` CSS & drawing buffer (`DPR 1`) browser capture; `1920x1080` native `hs_gate` CPU benchmark; `High` quality, no adaptive scaling
- **Seed:** `77777` | **Pack Load (`hs_gate`):** `8616 us` (`20` slots) | **Playable Entry:** `dist/index.html` (live at `https://playheavysim.com`) | **Rollbacks:** `e3398e27`, `b8b2c164`, `7cb6aa6e`

## 1. Native Pure Blood `hs_gate` CPU Frame Budgets (60 Hz & 120 Hz, 3 Warmed Runs Each)

Command: `./.blood-build/hs_gate check dist/assets` (measures `ClientApp.step_frame_core` including 200 Hz simulation, animation, IK, camera, scene command emission, HUD, and audio event generation; excludes physical GPU/display).

| Target Hz | Run | Warm-up | Frames | First us | p50 us | p95 us | p99 us | Worst us | Over Target | Over 50 ms | Queued ms |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 60 | 1 | 30 | 120 | 957 | 170 | 228 | 297 | 397 | 0 | 0 | 0.005 |
| 60 | 2 | 30 | 120 | 918 | 160 | 176 | 184 | 203 | 0 | 0 | 0.006 |
| 60 | 3 | 30 | 120 | 909 | 171 | 204 | 219 | 244 | 0 | 0 | 0.005 |
| 120 | 4 | 60 | 240 | 981 | 110 | 123 | 126 | 171 | 0 | 0 | 0.000 |
| 120 | 5 | 60 | 240 | 938 | 110 | 127 | 140 | 179 | 0 | 0 | 0.000 |
| 120 | 6 | 60 | 240 | 911 | 110 | 127 | 144 | 251 | 0 | 0 | 0.057 |

- **Peak Scene Counters (native `hs_gate`):** `scene_draws=259`, `triangles=139726`, `buffer_bytes=65888`, `skin_bytes=19200`, `effect_bytes=19824`.
- **30/60/120 Hz Determinism (`hs_gate` playback, seed 77777, 200 ms hitch):** All 3 rates matched bit-for-bit (`checked_ticks=410`, `hitch_ticks=10`, `x_mm=3886`, `jump_mm=994`, `shots=28`, `events=98`, `healing_ticks=410`, `rng=16968791929700944386`).
- **12-Frame Contact Parity (`k-5..k+6`, 6 classes x 3 rates = 18 windows):** `{"airborne": 36, "grounded": 54, "max_air_gap_um": 328, "max_ground_gap_um": 0, "max_phase_gap": 0.018389042}`.

## 2. Browser Headless Chromium (SwiftShader Software WebGL2) Measurements

Note: Runs on CPU-emulated SwiftShader WebGL2 (`--use-gl=angle --use-angle=swiftshader`). Real hardware GPU frame times are not represented by software rasterization and remain unmeasured on this headless server.

- **Cold Load (`navigationStart` -> `networkidle`):** `631 ms`
- **Time to First Control (Play click -> active simulation clock):** `15654 ms`
- **1% Low FPS Definition:** `1000 / mean(slowest 1% of frame deltas)`.

| Run | Frames | p50 ms | p95 ms | p99 ms | Worst ms | 1% Low FPS | >16.67 ms | >50 ms | JS Heap Used (MiB) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 6 | 533.4 | 649.9 | 649.9 | 800 | 1.25 | 6 | 6 | 9.54 |
| 2 | 6 | 1099.9 | 1283.3 | 1283.3 | 1766.6 | 0.57 | 6 | 6 | 9.54 |
| 3 | 6 | 1400 | 2049.9 | 2049.9 | 3216.5 | 0.31 | 6 | 6 | 9.54 |

## 3. WETLINE Disposable Fault-Injection Matrix

Command: `./.blood-build/hs_gate self-test-faults` (fault hooks compiled ONLY into native `hs_gate`; verified absent from all 3 shipped WASM binaries).

| Probe | Exit Code | Code | Detail |
|---|---:|---|---|
| `clean` | `0` | `OK` | `shots=16 travel_mm=2500 subject=visible bays=4` |
| `disabled-input` | `1` | `NO_INPUT` | `shots=0 travel_mm=0` |
| `clean` | `0` | `OK` | `shots=16 travel_mm=2500 subject=visible bays=4` |
| `displaced-camera` | `1` | `SUBJECT_HIDDEN` | `Heavy eye_x=500.0` |
| `clean` | `0` | `OK` | `shots=16 travel_mm=2500 subject=visible bays=4` |
| `blocked-route` | `1` | `ROUTE_BLOCKED` | `bay=40 z=-896.0 limit=816.0` |
| `clean` | `0` | `OK` | `shots=16 travel_mm=2500 subject=visible bays=4` |

## 4. Limitations & Unmeasured Counters

- Hardware GPU timer queries (`EXT_disjoint_timer_query_webgl2`), physical display VSync cadence, and dedicated GPU shader execution times are unavailable in headless SwiftShader.
- Audio bank uses the verified 16-sample non-clipping MP3 bank (`0` clipped frames across all profiles) wired through true 3D emitter XYZ spatial panning; the 10 additional Codex Sound takes remain queued in `fleet/proof/HS-BLOOD-SIM-AUDIO-TRUST-20261229/sound/RECOVERY.md` pending signed download-host reachability.
