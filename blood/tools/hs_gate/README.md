# HeavySim native gate

Run from `blood/` with Blood 0.0.25 and `wasm-ld` on PATH.

```sh
blood check
BLOOD_NO_VERDICT_CACHE=1 blood test render game_gate tools/hs_pack tools/hs_gate
blood lint render game_gate tools/hs_pack tools/hs_gate
BLOOD_BIN="$(command -v blood)" blood run hs_build.main -- --root ..
blood build hs_gate.main --release -o ../.blood-build/hs_gate
../.blood-build/hs_gate check ../dist/assets
../.blood-build/hs_gate self-test-faults
```

The gate prints one JSON document to stdout. Exit 0 passes, 1 rejects evidence and 2 indicates a usage, I/O or JSON error. Run the timing check separately from builds. On hosts without a CPU model in `/proc/cpuinfo`, set `HS_GATE_HARDWARE` to the actual hardware model.

## What the measurements cover

- The native client loads all twenty slots from the shipped manifest. The gate validates the rig, mesh, texture and minigun contracts. It compares rendered Saltworks surfaces with collision at four EXIT bays and three points on each of eight ramps.
- Five survey cameras measure the projected Heavy and the visible arena depth in a 1920 × 1080 viewport. The survey uses the library's 1.8 m clearance reference, metre and lux conventions, an 8 HU near plane and 10% far margin. The proof reports the actual player height separately. Gameplay retains its own projection, lighting units and 52.4934 HU per metre.
- The shared parity and self-test reports describe the library model. The separate playback rows compare real 200 Hz simulation state with the client input masks at 30, 60 and 120 fps using seed 77777, all six classes, a wounded Heavy, a healing Medic, jump, fire and a 200 ms hitch. A tick mismatch fails before any catch-up by the reference. The hitch must advance exactly ten ticks.
- Each class follows the same physics drop off the control point. Frame `k` is the first rendered frame containing the landing tick. The proof retains `k-5..k+6` and one lead-in frame. Samples use the latest completed tick, with the age in microseconds. Signed sole clearance comes from emitted skin matrices and the supporting collider. The response compares pelvis height with and without the landing impulse. All three rates check velocity, displacement over the actual tick span, planted tread drift, grip error, shadow placement and clipping. The shared contact validator supports 60 and 120 Hz. At those rates it checks both its index-six convention and the requested window. The 30 Hz window uses the native checks directly. Every pair of rates must agree at shared presentation times on the tick, root position, velocity and supporting foot. Maximum differences are 1 mm in flight, 95 μm on the ground and 0.04 of a gait cycle.
- The load timer covers native pack ingestion and validation. Each hardware-labeled pass measures its first frame separately, warms up for half a simulated second and records two seconds of native client CPU frame times. Three passes per target preserve all samples. Peak counts include instances and both effects streams, excluding sky and extra shadow passes. Buffer sizes cover scene commands, instance data, skin palettes and effects. Scheduler figures, when available, cover the measured loop including validation. Browser, GPU, display and subjective visual acceptance need separate testing.

## Disposable faults

`self-test-faults` runs the native executable in separate child processes. A disabled input must exit 1 with `NO_INPUT`, a displaced camera with `SUBJECT_HIDDEN` and a sealed bay with `ROUTE_BLOCKED`. Each is followed by an exit-0 clean probe identical to the first. Run a single probe with `../.blood-build/hs_gate probe blocked-route`. Only this native tool contains the fault switches.

## Regenerating the roof trim

```sh
blood run hs_pack.main -- --rebuild-gables ../public/models/arena_static.glb ../.blood-build/arena-rebuilt.glb
cmp ../public/models/arena_static.glb ../.blood-build/arena-rebuilt.glb
```

The editable dimensions and steel mesh recipe live in `../hs_pack/gables.blood`. It reads the original or corrected baked arena, replaces the four steel rake sections and preserves the other mesh streams and lightmap islands. Regeneration with unchanged dimensions must be byte-stable. Ship changes through `hs_build` and rerun the gate.
