# BLU field characters

`build.py` authors Soldier, Pyro and Demoman in Blender. The outputs are in `public/models`. Each has one skinned primitive at the scene root, explicit tangents, one PBR material, an armed bind pose and 14 action clips. Character coordinates are in HU, with +Y up and +Z forward in glTF. Blender uses +Z up and −Y forward.

| Character | Asset stem | Standing height | Weapon | Forward stride |
| --- | --- | ---: | --- | ---: |
| Soldier | `rocket_trooper` | 79 HU | `rocket_launcher` | 154 HU |
| Pyro | `pyro` | 77 HU | `flamethrower` | 158 HU |
| Demoman | `demoman` | 80 HU | `grenade_launcher` | 160 HU |

## Build from the repository root

Use Blender 5.2.2 LTS with its bundled Python 3.13 and NumPy, Blood 0.0.25, uv, FFmpeg with libx264 and ffprobe. The proof captions use Lato with DejaVu Sans as a fallback. This setup installs the Python wheels in an ignored project directory. Adjust the path to the bundled Python for other Blender installations.

```sh
export CHAR_LIBS="$PWD/.blood-build/character-libs"
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=3 PYTHONDONTWRITEBYTECODE=1
export CHAR_SRC="$PWD/assets-src/blender/chars"
uv pip install --target "$CHAR_LIBS" --no-deps \
  --python "$HOME/.local/opt/blender-5.2.2/5.2/python/bin/python3.13" \
  scipy==1.18.1 pillow==13.0.0 fast-simplification==0.2.0 \
  xatlas==0.0.11 embreex==4.4.0.post1
(cd blood && blood run hs_build.main -- --root ..)
blender -t 7 -b --factory-startup --python-exit-code 1 --python "$CHAR_SRC/build.py" -- --blend
(cd blood && blood check && BLOOD_NO_VERDICT_CACHE=1 blood test && blood lint && blood run hs_build.main -- --root ..)
```

The first pack prepares the three existing weapons in `dist/assets`. Both the animation floor checks and the proof renders read the same packed weapon vertices, node transforms and texture references as the game. Pack again after changing any source GLB. Blood 0.0.25 runs the build by its qualified entry point `hs_build.main`.

To build just one character into a scratch directory, pass the asset stem before the options.

```sh
blender -t 7 -b --factory-startup --python-exit-code 1 --python "$CHAR_SRC/build.py" -- pyro \
  --output .blood-build/preview --cache .blood-build/characters --blend
```

The optional `--blend` writes an editable scene with packed textures under the character cache. The default cache is `.blood-build/characters`. The release bake uses 40 AO rays per texel. `anatomy.py` defines the skeleton and sockets. `sculpt.py` assembles individual surfaces from `faces.py`, `headgear.py`, `uniform.py`, `arms.py` and `gear.py`. `tailor.py` handles lofting, sweeps, simplification and skin weights. `bake.py` packs charts, transfers surface detail and traces occlusion. `dye.py` supplies the painted materials. `glb_io.py` removes redundant tracks and embeds the WebP maps. ORM stores occlusion, roughness and metallic in R, G and B respectively.

## Apply the action suite to another rig

Open a scene with one canonical armature in Object mode. Use a unit-scale rest rig with its feet on the ground, including `weapon_R` and its child `prop.grip`. Sockets can be bones or Blender empties attached to the hand. The hands should grasp the sockets in the supplied reference pose. The generator accepts both `upper_arm_L` and `upper_arm.L` side suffixes, arbitrary bone rolls and optional gear, twist and knee helper bones.

```python
import os
import sys
import bpy

sys.path.insert(0, os.environ["CHAR_SRC"])
from anim_suite import apply_suite
from equipment import weapon_mesh

arm, = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
actions = apply_suite(arm, "pyro", weapon=weapon_mesh("flamethrower")[0],
                      reference=bpy.data.actions.get("idle"))
```

Omit `reference` for an armed bind pose. Otherwise the first frame of the action supplies the neutral pose. The optional `subjects` list contains skinned mesh objects for contact checks and defaults to meshes bound to the armature. The optional `weapon` is an N×3 NumPy array of model-space vertices in glTF axes. It keeps the muzzle clear of the floor during falls.

The function disables NLA evaluation, retains existing actions of the same names under `source_` prefixes and returns a dictionary of the new actions. Sample the actions at 30 fps with reset pose bones and slide each clip to zero. The export settings in `build.py` and `Glb.finish(actions)` keep only the selected clips and discard constant unit-scale channels. The aliases `run` and `death` match `run_fwd` and `death_front` exactly.

## Integrate another class

Parent `prop.grip` to `weapon_R` and match its position and rotation to `hand_L` in the first idle frame. That relationship selects the +Z calibration and enables stride measurement in `blood/render/rig_pose.blood`. A detached grip or a grip above the socket selects the older rig behavior. Check the barrel direction with the actual weapon attached. The weapon assets use different local axes.

Keep each boot tread weighted to its foot and toe. The game samples the left tread near phase zero to measure each directional stride. It holds the contact point on the arena surface, lets the knee follow large turns and releases the boot as it lifts. Idle and locomotion share the same actor frame. Recoil, aim, flinch and gear motion run before the weapon solve. Death clips take over the pose so the support hand can release.

After packing a new rig, run `cd blood && BLOOD_NO_VERDICT_CACHE=1 blood test hs_pack -k shipped` to exercise the packed model and both grips. Check both sides of the weapon at the steepest aim angles in the game.

## Review the exported assets

```sh
blender -t 7 -b --factory-startup --python-exit-code 1 --python "$CHAR_SRC/inspect_asset.py" --
blender -t 7 -b --factory-startup --python-exit-code 1 --python "$CHAR_SRC/proof.py" -- both
blender -t 7 -b --factory-startup --python-exit-code 1 --python "$CHAR_SRC/inspect_asset.py" -- --verify --media
```

The first command generates `proof-astra/metrics.json`. Pass `--models` and `--out` to check a separate candidate directory and report. The last checks the existing report, all eight panels per sheet, video streams, decoded frame counts, clip order and visible motion without rewriting the report. Omit `--media` for geometry and animation verification alone. The report records the GLB digest and separates keyed floor heights from the between-key samples. It tests triangle orientation, connected parts and weapon contact at 60 Hz across the 12 distinct clips. A surface intersection test checks both hands against the weapon and flags contacts with the head, neck and legs. The support hand releases during falls. Sub-frame interpolation can put a rolling tread or a falling limb fractionally below the plane. Runtime locomotion projects the actual sole vertices onto the contact plane.

`proof.py` accepts `sheet`, `movie` or `both` followed by optional asset stems. It imports the exported GLBs into a clean scene. Each movie has 444 frames at 30 fps. The camera follows the actor while the ground grid moves by the authored travel per frame. Between the first six takes the preview blends five frames, solves the support arm to the grip and raises the body as needed to keep the tread above the floor. The optional `--draft` writes reduced samples into the cache.

The two extra WebGL2 proofs use local Chromium with SwiftShader and a hidden HUD. `webgl2_comparison.png` uses a fixed camera and balanced settings. The lower capture uses revision `4a77dc1`. `webgl2_runtime.mp4` follows three staged actors through the arena. A temporary Blood fixture supplies movement, impacts and the camera at 30 Hz. The client evaluates poses, attaches weapons, skins and shades each frame. The recording shows animation timing. It does not measure hardware frame rate. No staging code is part of the game.

## Iteration and performance

Keep the same cache directory for animation edits. The UV and AO cache keys include topology, density, sharp edges, sample count and the bake implementation. The paint cache additionally tracks surface coordinates, source detail, normals and paint inputs. A fresh bake and an animation-only rebuild produced identical GLBs on the reference host. Cycles retains scene data across frames. Frames are saved with an atomic rename. The cache keys cover the imported mesh, rig, maps, weapon, render setup, timing and the actions used by each take, including the outgoing action during a blend. Editing a side fall no longer forces all 444 frames to render again.

The runtime reuses bone pose buffers and a parent-first traversal. It uses native square roots and binds the ground-contact vertices once per instance. The animator measures travel over the flattest planted interval in each directional clip. `class_stride_hu` supplies a fallback for older rigs. The shipped-asset tests exercise weapon alignment, deformation under simultaneous aim and impacts, lower-body isolation during recoil, 30–120 Hz tread contact, braking into a turn, both arena ramp pitches and all five directional or airborne collapses.
