# BLU character review

[Compare the arena renders](webgl2_comparison.png) and [watch the three characters in WebGL2](webgl2_runtime.mp4). The local Chromium captures use SwiftShader and hide the HUD. The comparison uses the same camera and arena for both builds. The lower image is from `4a77dc1`.

The arena movie follows scripted movement, aim, impacts and a jump. The game evaluates the poses, grip constraints, gear motion, lighting and shadows. A temporary Blood fixture supplies the actors and tracking camera. The video plays back at 30 fps and does not measure browser performance.

| Class | Turnaround and detail | Blender playback | Height | Triangles | Joints |
| --- | --- | --- | ---: | ---: | ---: |
| Soldier | [PNG](rocket_trooper_turnaround_macro.png) | [MP4](rocket_trooper_anim_playback.mp4) | 79 HU | 15,464 | 51 |
| Pyro | [PNG](pyro_turnaround_macro.png) | [MP4](pyro_anim_playback.mp4) | 77 HU | 14,474 | 50 |
| Demoman | [PNG](demoman_turnaround_macro.png) | [MP4](demoman_anim_playback.mp4) | 80 HU | 15,330 | 51 |

## Matched playback times

Each class movie shows the exported GLB in Blender with its existing weapon. The camera follows the character. The ground grid moves at the authored travel rate, with lines every 32 HU. The first five frames of each locomotion change blend the adjacent actions. The preview solves the support arm to the grip during the blend. The two falls are separate takes.

| Time in seconds | Frame | Action | What to watch |
| ---: | ---: | --- | --- |
| 0.00 | 0 | Idle | Breathing and head movement |
| 2.00 | 60 | Run forward | Heel strike, toe roll and shoulder counterturn |
| 4.00 | 120 | Strafe left | Lateral weight transfer |
| 6.00 | 180 | Strafe right | Direction reversal and foregrip |
| 8.00 | 240 | Run backward | Backpedal with weapon held forward |
| 10.20 | 306 | Jump | Tucked knees and landing |
| 11.00 | 330 | Fire | Two recoil and recovery cycles |
| 12.07 | 362 | Front impact | Knee collapse, release and fall onto the back |
| 13.33 | 400 | Launch | Full airborne rotation and settling |

## Checks

[Geometry and animation measurements](metrics.json) include GLB digests, all 14 clip durations, loop seams, sole motion, grip offsets and contact tests. The two alias clips reuse the forward run and front impact. The verifier evaluates keys and midpoints across the 12 distinct clips, for 572 samples per character. Between authored poses, linear interpolation can put a vertex up to 0.83 HU below the floor. The game projects the boot treads onto the measured ground plane during locomotion.

The game checks the packed rigs with `cd blood && BLOOD_NO_VERDICT_CACHE=1 blood test hs_pack -k shipped`. This drives the animation evaluator through moving aim, recoil, jumps, impacts and falls. The foot checks skin the soles, measure motion while planted and test turns after braking at 30, 60 and 120 Hz. The separate pivot test in `blood/render/rig_tests.blood` checks knee rotation with the boot fixed in place.

[Build and verification instructions](../assets-src/blender/chars/README.md) include the Blender commands and the reusable animation generator.
