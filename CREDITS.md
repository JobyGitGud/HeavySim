# Audio Credits

All sound effects in `public/audio/` are derived from freely licensed sources
(CC0 / CC-BY). No Valve / TF2 assets are used. Files were trimmed, normalized,
fades applied, converted to MP3/WAV and (where noted) pitch/time-processed with
ffmpeg + numpy. Original recordings are by the authors credited below.

Source pages are on OpenGameArt.org (files fetched from `https://opengameart.org/sites/default/files/<file>`).

## Attribution required (CC-BY 3.0) — https://creativecommons.org/licenses/by/3.0/

| Output file(s) | Original | Author | Source page / file |
|---|---|---|---|
| `minigun_fire.wav`, `shotgun_fire.mp3` | "Chaingun, pistol, rifle, shotgun shots" (chaingun & shotgun segments) | Michel Baradari (apollo-music.de) | https://opengameart.org/content/chaingun-pistol-rifle-shotgun-shots — `shots.mp3` |
| `rocket_fire.mp3`, `grenade_fire.mp3` | "4 projectile launches" (segments) | Michel Baradari | https://opengameart.org/content/4-projectile-launches — `la.mp3` |
| `explosion.mp3` | "2 High Quality Explosions" (first explosion) | Michel Baradari | https://opengameart.org/content/2-high-quality-explosions — `exp.mp3` |
| `medkit.mp3` | "Life Pickup (Yo Frankie!)" | Blender Foundation (Yo Frankie! project) | https://opengameart.org/content/life-pickup-yo-frankie — `life_pickup_0.mp3` |

## Public Domain / CC0 — https://creativecommons.org/publicdomain/zero/1.0/

| Output file(s) | Original | Author | Source page / file |
|---|---|---|---|
| `minigun_spin.wav`, `minigun_spinup.mp3`, `minigun_spindown.mp3` | "Generator (loop)" (pitched ~1.7x) mixed with "(defect) motor loop" (pitched ~1.25x); spin-up / spin-down are variable-rate sweeps of that loop | YCbCr; qubodup | https://opengameart.org/content/generator-loop — `loop_generator_1.mp3`; https://opengameart.org/content/defect-motor-loop — `fan_interval.wav` |
| `flame_burst.mp3` | "Catching fire" + "Fire Staff Sound Effects" (first 1.3 s) layered | themightyglider; LEGIT Audio | https://opengameart.org/content/catching-fire — `flame.ogg`; https://opengameart.org/content/fire-staff-sound-effects — `00_-_legit_audio_-_legit_fir_fire_staff_20-audio.mp3` |
| `voice_pain_1.mp3`, `voice_pain_2.mp3` | "grunts of male death and pain" (short grunt segments at ~6.9 s and ~29.9 s) | thebardofblasphemy | https://opengameart.org/content/grunts-male-death-and-pain — `death pain grunts.wav` |
| `voice_death_1.mp3`, `voice_death_2.mp3` | "Aargh! (male screams)" — files `aargh5.ogg`, `aargh6.ogg` ("human male scream multi", Freesound #173944) | JohnsonBrandEditing (via congusbongus' OGA pack) | https://opengameart.org/content/aargh-male-screams — `aargh.zip`; https://freesound.org/people/JohnsonBrandEditing/sounds/173944/ |
| `hitsound.mp3` | "Pleasing Bell Sound Effect" | Spring Spring | https://opengameart.org/content/pleasing-bell-sound-effect — `pleasing-bell.ogg` |
| `killsound.mp3` | "Bell dings/chimes" (`bell_ding2.wav`, first 1.3 s) | PWL | https://opengameart.org/content/bell-dingschimes — `bell_ding2.wav` |

## Motion Capture / Locomotion (CC-BY 4.0) — https://creativecommons.org/licenses/by/4.0/

| Asset(s) | Original | Author | Source |
|---|---|---|---|
| Lower-body 4-way locomotion (`run_fwd`, `run_back`, `run_left`, `run_right` across all 6 enemy classes) | **The 100STYLE Dataset** (`Heavyset`, `Proud`, `Drunk`, `BentForward`, `Rushed`, `Neutral` — `FR`, `BR`, `SR`) | Ian Mason, Sebastian Starke, Taku Komura (*Real-Time Style Modelling of Human Locomotion via Feature-Wise Transformations and Local Motion Phases*, PACMCGIT 2022); retargeted BVH by Daniel Holden (`orangeduck/100style-retarget`) | https://www.ianxmason.com/100style/ · https://github.com/orangeduck/100style-retarget |

## Notes

- `minigun_fire.wav` is a seamless 3-second loop built by stitching the chaingun shot at 10 shots/sec with slight per-shot pitch/gain variation.
- The runtime (`src/audio/soundEngine.ts`) routes everything through an ear-safe chain
  (warm low-pass → compressor → safety gain) and falls back to procedural synthesis if a file fails to load.
