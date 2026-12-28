# HeavySim — 3D Heavy Minigun Tracking Arena (Blood)

An independent high-FPS WebGL2 3D FPS arena written in **Blood (`0.0.25`)** — featuring a pure-Blood `wasm32` 200 Hz simulation and skeletal render engine, pure-Blood GLB/meshopt asset packer (`hs_pack`), pure-Blood build driver (`hs_build`), pure-Blood Cloudflare Pages API backend (`heavysim_api.wasm`), Source-compatible raw-input aiming, free-roam Heavy movement, sculpted 6-class enemy waves, heal-on-hit tracking sustain, and ear-safe audio. Not affiliated with or endorsed by Valve Corporation.

## Highlights

- **Pure-Blood Core (`blood/`)**:
  - `blood/sim/` (`hs_sim`): 200 Hz deterministic Source-scale Heavy physics, rotary minigun, 6-class BLU enemy waves, projectiles, sustain, and HUD state.
  - `blood/render/` (`hs_render`): `.hsbin` binary asset loader, 14-clip skeletal animation evaluator (upper/lower split, additive recoil, `<64`-bone skinning), Source Hor+ camera, trauma² shake, and GPU draw/instance/VFX buffer builder.
  - `blood/client/` (`hs_client` -> `heavysim_client.wasm`): Zero-WASI WebAssembly game client driving simulation, rendering, HUD snapshots, audio events, and anti-cheat run digests.
  - `blood/api/` (`hs_api` -> `heavysim_api.wasm`): Cloudflare Pages API backend for leaderboards, `hs_v1` run verification, auth, Google OAuth, and profiles over D1.
  - `blood/tools/hs_pack/` (`hs_pack`): Native Blood GLB/meshopt/quantization/WebP asset packer producing `.hsbin` + extracted textures.
  - `blood/tools/hs_build/` (`hs_build`): Native Blood build driver that compiles and stages `dist/` and `functions/`.
- **Minimal Browser & Cloudflare Host Shims**: `web/` (`index.html`, `style.css`, `host.js`, `shaders/*.glsl`) provides only the WebGL2/WebAudio/PointerLock/WASM loader required by browsers, and `blood/cf-shim/functions/[[path]].js` bridges Cloudflare Pages HTTP/D1/WebCrypto I/O to `heavysim_api.wasm`.
- **1:1 Source Raw Input & High-Refresh Pacing**: Pointer Lock with `unadjustedMovement: true`, `m_yaw = 0.022°/count`, zero mouse smoothing/acceleration, 4:3 Hor+ `fov_desired 90` vertical FOV (`73.74°`), and `auto` native monitor refresh rate (never capped at 60 FPS during active play).
- **Ear-Safe Real Audio**: Sampled sound effects routed through a warm low-pass filter and `DynamicsCompressor` limiter. See [`CREDITS.md`](./CREDITS.md).

## Controls

| Input | Action |
|---|---|
| `WASD` | Move |
| `Space` | Jump (jump while unrevved + press LMB/RMB mid-air to jump-rev) |
| `Ctrl` / `Shift` | Crouch |
| `LMB` | Spin up & fire Minigun |
| `RMB` | Pre-spin barrel without firing |
| `ESC` | Pause & Live Settings |

## Build & Test (Blood `0.0.25`)

```bash
cd blood && blood check && blood test && blood lint
cd tools/hs_build && blood build hs_build.main --release -o ../../.blood-build/hs_build
../../.blood-build/hs_build --root ../..
```

Deploy to Cloudflare Pages:

```bash
wrangler pages deploy dist --project-name heavysim
```
