# HeavySim — TF2 Heavy Minigun Arena

A high-FPS WebGL 3D FPS arena built with **Three.js + TypeScript + Vite** that mimics **Team Fortress 2's Heavy & Stock Minigun (*Sasha*)** 1:1 — featuring Source Engine raw-input aiming, full free-roam Heavy movement, sculpted TF2-sized mercenary waves, heal-on-hit tracking sustain, and ear-safe real free-library sound effects.

## Highlights

- **1:1 TF2 Raw Input Aiming**: Pointer Lock with `unadjustedMovement: true`, exact Source `m_yaw = 0.022°/count`, zero mouse smoothing/acceleration, default sensitivity `1.75` (`1.5 / 1.75 / 2.0` presets), live `cm/360° @ 800 DPI`, and exact Source `fov_desired 90` Hor+ vertical FOV (`73.74°`).
- **Source Engine Heavy Physics**: `230 HU/s` walk, `110 HU/s` revved, `76.67 HU/s` crouch, `800 HU/s²` gravity, `289 HU/s` jump, mid-air **jump-rev momentum preservation**, `18 HU` step-up, and smooth ramp/wall sliding.
- **Exact Stock Minigun (*Sasha*)**: Infinite ammo, `0.87s` spin-up / spin-down (interruptible), **RMB pre-rev**, **LMB spin & fire**, `10 volleys/s × 4 hitscan bullets` (`40 bullets/s`), `1.0s` accuracy & damage ramp-up, `30:1` spread, and exact TF2 distance falloff (`540 DPS` point-blank / `360 DPS` at `512 HU` / `180 DPS` at `1024+ HU`).
- **Sculpted 3D Mercenary Waves & Sustain**: 5 anatomically sculpted BLU-team classes (**Scout**, **Soldier**, **Pyro**, **Demoman**, **Heavy**) with 2-bone IK weapon grips, projectile attacks, endless waves, heal-on-hit (`+0.85 HP/bullet`, `+18 HP/kill`, overheal up to `325 HP`), and respawning flank Medkits.
- **Ear-Safe Real Audio**: 16 real CC0 / CC-BY sound effects from OpenGameArt (minigun spin/fire, enemy weapons, character pain/death voices, hitsound/killsound, medkit) routed through a warm low-pass filter (`5200 Hz`) and `DynamicsCompressor` limiter. See [`CREDITS.md`](./CREDITS.md).
- **High-FPS Optimization**: Merged static arena geometry, pooled `LineSegments` tracers & `InstancedMesh` sparks/shells, pooled enemy rigs & projectiles, cached HUD DOM updates, live FPS counter, and `Fast` / `Balanced` / `High` Graphics Quality presets.

## Controls

| Input | Action |
|---|---|
| `WASD` | Move |
| `Space` | Jump (jump while unrevved + press LMB/RMB mid-air to jump-rev) |
| `Ctrl` / `Shift` | Crouch |
| `LMB` | Spin up & fire Minigun |
| `RMB` | Pre-spin barrel without firing |
| `ESC` | Pause & Live Settings |

## Run Locally

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
npm run preview
```
