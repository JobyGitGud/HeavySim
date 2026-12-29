import argparse
import hashlib
import json
import subprocess
import sys
from inspect import getsource
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import anim_suite
import equipment
import studio
from PIL import Image, ImageDraw, ImageFont
from anatomy import DEMO, HEIGHTS, PYRO, SOLDIER, Pattern
from anim_suite import FRAMES, STRIDES, STRIDE_AXES, bend, orient_between, smooth
from mathutils import Quaternion
from equipment import ROOT, WEAPONS
from glb_io import Glb

LABEL = {SOLDIER: "Soldier", PYRO: "Pyro", DEMO: "Demoman"}
GEAR = {SOLDIER: "Jump pack", PYRO: "Fuel tank", DEMO: "Blast vest"}
INK = "#142334"
WARM = "#f2f1eb"
BLUE = "#245884"
STEEL = "#526274"


def font(size, weight="Bold"):
    face = Path("/usr/share/fonts/truetype/lato/Lato-" + weight + ".ttf")
    if not face.exists():
        face = "DejaVuSans-Bold.ttf"
    return ImageFont.truetype(str(face), size)


def shot_bounds(live, az):
    deps = bpy.context.evaluated_depsgraph_get()
    coords = []
    for obj in (live.body, live.gun):
        mesh = obj.evaluated_get(deps).data
        xyz = np.empty((len(mesh.vertices), 3), dtype="f")
        mesh.vertices.foreach_get("co", xyz.ravel())
        m = np.asarray(obj.matrix_world)
        coords.append((xyz @ m[:3, :3].T + m[:3, 3]) @ studio.BASIS)
    axis = np.array([np.cos(np.deg2rad(az)), 0, -np.sin(np.deg2rad(az))])
    x = np.concatenate(coords) @ axis
    return axis * 0.5 * (x.max() + x.min()), x.max() - x.min()


def views(live, full_size):
    rig = Pattern(live.name)
    shots = []
    for yaw, name in ((0, "Front"), (39, "Three-quarter"), (90, "Profile"), (180, "Back")):
        center, span = shot_bounds(live, yaw)
        extent = max(91, (span + 5.8) * full_size[1] / full_size[0])
        center[1] = rig.height / 2
        shots.append((name, center, yaw, 3.2, extent))
    grip = (rig.trigger + rig.grip) * 0.5
    shots += [
        ("Head", rig.head + [0, rig.select(5.97, 5.64, 6.59), 0.56], rig.select(18, 26, 18), 2, 20.3),
        ("Grip", grip, -71, 8.5, rig.select(24, 34, 31)),
        (GEAR[live.name], [0, rig.select(53.48, 54, 52.9), -9.2], 158, 11, rig.select(32, 40, 32)),
        ("Boots", [0, 8.39, 2.4], 40, 12, 30.86),
    ]
    return shots


def plane():
    bpy.ops.mesh.primitive_plane_add(size=2048, enter_editmode=False, location=(0, 0, -0.011))
    floor = bpy.context.object
    floor.name = "Ground"
    return floor


def background(w, h, header):
    grad = np.linspace(0, 1, h)
    mid = np.array([236, 236, 233])
    tone = ((1 - grad) ** 2)[:, None] * [16, 12, 6] + grad[:, None] ** 4 * [15, 16, 19]
    rgb = np.broadcast_to((mid - tone)[:, None], (h, w, 3))
    im = Image.fromarray(np.uint8(rgb)).copy()
    draw = ImageDraw.Draw(im)
    draw.rectangle((0, 0, w, header), fill=WARM)
    return im


def turnaround(live, camera, folder, output, draft):
    scene = live.scene
    floor = plane()
    floor.is_shadow_catcher = True
    floor.scale = (0.18, 0.18, 1)
    scene.view_settings.exposure = -0.68
    scene.render.film_transparent = True
    scene.cycles.samples = 3 if draft else 18
    width, height, detail = 744, 988, 624
    gap, header, caption = 8, 130, 67
    margin = 34
    w, h = width * 4 + 3 * gap + margin * 2, header + height + detail + 2 * caption + margin
    sheet = background(w, h, header)
    draw = ImageDraw.Draw(sheet)
    draw.rectangle((0, 0, 16, header), fill=BLUE)
    draw.text((margin + 18, header // 2), "BLU   /   " + LABEL[live.name].upper(), font=font(59, "Black"), fill=INK, anchor="lm")
    doc = Glb(ROOT / "public/models" / (live.name + ".glb")).doc
    tris = doc["accessors"][doc["meshes"][0]["primitives"][0]["indices"]]["count"] // 3
    count = len(doc["skins"][0]["joints"])
    specs = f'{HEIGHTS[live.name]} HU     /     {tris:,} TRIS     /     {count} JOINTS     /     {len(doc["animations"])} CLIPS'
    draw.text((w - margin - 8, header // 2), "HEAVYSIM       /       " + specs, font=font(29, "Heavy"), fill=BLUE, anchor="rm")
    for i, (tag, center, yaw, pitch, extent) in enumerate(views(live, (width, height))):
        large = i < 4
        floor.hide_render = not large and i != 7
        studio.point(camera, center, yaw, pitch, extent)
        x = margin + (i % 4) * (width + gap)
        y = header if large else header + height + caption
        size = width, height if large else detail
        path = folder / f"detail_{i}.png"
        studio.still(scene, path, tuple(k // 3 for k in size) if draft else size)
        photo = Image.open(path).convert("RGBA").resize(size, Image.Resampling.LANCZOS)
        if large:
            alpha = np.array(photo.getchannel("A"), dtype=float)
            sy, sx = np.indices(alpha.shape) / np.array(size[::-1])[:, None, None]
            fade = np.clip(1.2 - ((sx - 0.5) / 0.48) ** 4 - ((sy - 0.916) / 0.087) ** 4, 0, 1)
            fade = fade * fade * (3 - 2 * fade)
            shadow = np.where((sy > 0.72) & (alpha < 224), fade, 1)
            photo.putalpha(Image.fromarray((alpha * shadow).astype("uint8")))
        if not large:
            draw.rectangle((x, y, x + width, y + size[1]), fill="#cdd3d6")
        sheet.paste(photo, (x, y), photo)
        line = y + size[1]
        draw.text((x + width // 2, line + caption // 2), tag.upper(), font=font(24, "Heavy"), fill=STEEL if large else INK, anchor="mm")
        if large and i < 3:
            draw.line((x + width + gap // 2, y + 42, x + width + gap // 2, line - 30), fill="#c7c9c8", width=2)
    if draft:
        sheet.thumbnail((1534, 1240), Image.Resampling.LANCZOS)
    sheet.save(output / (live.name + "_turnaround_macro.png"))


TAKES = (
    ("idle", 60, 19, 52),
    ("run_fwd", 60, 52, 82),
    ("run_left", 60, 82, 9),
    ("run_right", 60, 9, -46),
    ("run_back", 66, -46, -94),
    ("jump_tuck", 24, -94, -78),
    ("fire_recoil", 32, -78, -49),
    ("death_front", 38, -49, -69),
    ("death_launch", 44, 70, 52),
)
TRACK = {name: axis[[0, 2]] for name, axis in STRIDE_AXES.items()}


def grid():
    floor = plane()
    mat = bpy.data.materials.new("32 HU grid")
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    def node(name, **kwargs):
        result = tree.nodes.new("ShaderNode" + name)
        for k, v in kwargs.items():
            setattr(result, k, v)
        return result
    link = tree.links.new
    size = 768
    x = np.arange(size) + 0.5
    ticks = np.minimum(x % 256, 256 - x % 256)
    y, x = np.meshgrid(ticks, ticks)
    shade = np.ones((size, size, 4), "f")
    lines = np.minimum(x, y) < 1.83
    dots = ((x < 3.8) & (y < 10)) | ((y < 3.8) & (x < 10))
    shade[..., :3] = 0.63, 0.598, 0.54
    shade[lines, :3] = 0.23, 0.263, 0.287
    shade[dots, :3] = 0.13, 0.157, 0.168
    tile = bpy.data.images.new("Tile", width=size, height=size, float_buffer=True)
    tile.colorspace_settings.name = "Non-Color"
    tile.pixels.foreach_set(shade.ravel())
    tile.update()
    tex = node("TexImage", image=tile)
    scale = node("VectorMath", operation="SCALE")
    scale.inputs["Scale"].default_value = 1 / 96
    link(node("TexCoord").outputs["Object"], scale.inputs[0])
    link(scale.outputs[0], tex.inputs[0])
    length = node("VectorMath", operation="LENGTH")
    link(node("NewGeometry").outputs["Position"], length.inputs[0])
    ramp = node("MapRange", interpolation_type="SMOOTHERSTEP", clamp=True)
    ramp.inputs[1].default_value = 42
    ramp.inputs[2].default_value = 182
    link(length.outputs[1], ramp.inputs[0])
    bg = node("Emission")
    bg.inputs[0].default_value = (1.31, 1.36, 1.435, 1)
    surface = node("BsdfDiffuse")
    link(tex.outputs[0], surface.inputs[0])
    mix = node("MixShader")
    link(ramp.outputs[0], mix.inputs[0])
    link(surface.outputs[0], mix.inputs[1])
    link(bg.outputs[0], mix.inputs[2])
    link(mix.outputs[0], node("OutputMaterial").inputs[0])
    floor.data.materials.append(mat)
    return floor


def retain_grip(bones):
    upper, lower, hand, grip = [bones[k] for k in ("upper_arm_L", "forearm_L", "hand_L", "prop.grip")]
    a, b, c = [bone.matrix.copy() for bone in (upper, lower, hand)]
    hold = grip.matrix @ grip.bone.matrix_local.inverted() @ hand.bone.matrix_local
    shoulder, elbow, wrist, goal = [m.translation for m in (a, b, c, hold)]
    l1, l2 = (elbow - shoulder).length, (wrist - elbow).length
    reach = goal - shoulder
    start = shoulder + reach.normalized() * max(0, reach.length - l1 - l2 + 0.001)
    mid = bend(start, goal, l1, l2, elbow - shoulder)
    upper.matrix = orient_between(shoulder, elbow, start, mid, Quaternion()) @ a
    bpy.context.view_layer.update()
    lower.matrix = orient_between(elbow, wrist, mid, goal, Quaternion()) @ b
    bpy.context.view_layer.update()
    hand.matrix = hold
    bpy.context.view_layer.update()
    assert (hand.matrix.translation - grip.matrix.translation).length < 0.001


def seat_blend(live):
    mesh = live.body.evaluated_get(bpy.context.evaluated_depsgraph_get())
    points = np.empty((len(mesh.data.vertices), 3), dtype=np.float32)
    mesh.data.vertices.foreach_get("co", points.ravel())
    height = np.asarray(mesh.matrix_world)[2]
    low = (points @ height[:3]).min() + height[3]
    if low < 0:
        root, = [bone for bone in live.arm.pose.bones if bone.parent is None]
        pose = root.matrix.copy()
        pose.translation += live.arm.matrix_world.to_3x3().inverted() @ studio.blender_point((0, -low, 0))
        root.matrix = pose
        bpy.context.view_layer.update()


def playback_frame(live, index, count):
    clip = TAKES[index][0]
    length = FRAMES[clip]
    if clip == "fire_recoil":
        frame = min(length, count % 16)
    elif clip in TRACK:
        frame = count % length
    else:
        frame = min(length, max(0, count - (7 if clip == "death_launch" else 0)))
    if index and index <= 5 and count < 5:
        previous = TAKES[index - 1][0]
        phase = count / (length if clip in TRACK else FRAMES[previous])
        live.set(previous, phase * FRAMES[previous] if previous in TRACK else count)
        bones = live.arm.pose.bones
        tail = [b.matrix_basis.copy() for b in bones]
        live.set(clip, frame)
        arrival = [b.matrix_basis.copy() for b in bones]
        live.arm.animation_data.action = None
        live.action = None
        for b, a, c in zip(bones, tail, arrival):
            b.matrix_basis = a.lerp(c, smooth(count, -1, 5))
        bpy.context.view_layer.update()
        retain_grip(bones)
        seat_blend(live)
        live.sync_weapon()
    else:
        live.set(clip, frame)
    return frame


def follow(camera, index, count):
    clip, duration, yaw, end = TAKES[index]
    if clip == "death_launch":
        height, center, pitch = 145, 55, 10.5
        zoom = smooth(count, 26, duration)
        height -= 56 * zoom
        center -= 30 * zoom
    elif clip == "death_front":
        height, center, pitch = 113, 42, 10.5
        zoom = smooth(count, 12, duration)
        height -= 30 * zoom
        center -= 19 * zoom
    else:
        distance = smooth(count, 13, duration) if clip == "fire_recoil" else 0
        height = 99 + distance * 14
        center = 38.6 + distance * 3.4
        pitch = 9.4 + 1.1 * distance
    az = yaw + (end - yaw) * smooth(count, 0, duration)
    target = [0, center, 7.8 if index < 7 else 7.8 * (1 - smooth(count, 0, 22))]
    studio.point(camera, target, az, pitch, height * 16 / 9)
    camera.location += (camera.location - studio.blender_point(target)).normalized() * 605
    return az


def travel(index, count):
    clip = TAKES[index][0]
    if index == 0 or index > 5:
        return np.zeros(2)
    def step(key):
        return np.array(TRACK.get(key, (0, 0))) / FRAMES[key]
    fraction = smooth(count, -1, 5)
    return fraction * step(clip) + (1 - fraction) * step(TAKES[index - 1][0])


def annotate(image, name, index, frame):
    s = image.width / 1280
    draw = ImageDraw.Draw(image)
    def label(x, y, text, size, color, anchor="lm", style="Heavy"):
        draw.text((x * s, y * s), text, font=font(round(s * size), style), fill=color, anchor=anchor)
    clip = TAKES[index][0]
    draw.rectangle((38 * s, 38 * s, 44 * s, 102 * s), fill=BLUE)
    label(60, 49, "BLU   /   " + LABEL[name].upper(), 18, BLUE)
    label(59, 85, clip, 34, INK, style="Black")
    label(1240, 50, "HEAVYSIM    /    30 FPS", 17, STEEL, "rm")
    label(1240, 79, f"FRAME   {int(frame):02d}    /    {FRAMES[clip]:02d}", 16, STEEL, "rm", "Bold")
    for i in range(len(TAKES)):
        x0 = s * (40 + i * 134)
        draw.rectangle((x0, 690 * s, x0 + 126 * s, 694 * s), fill=BLUE if i == index else "#a3a6a6")


def render_key(name):
    stamp = hashlib.sha256()
    weapon = WEAPONS[name]
    maps = equipment.weapon_mesh(weapon)[3]
    for path in (Path(__file__), Path(studio.__file__), Path(equipment.__file__),
                 ROOT / "dist/assets" / (weapon + ".hsbin"), *maps):
        if path:
            stamp.update(path.read_bytes())
    for helper in (smooth, bend, orient_between, anim_suite.pivot, anim_suite.trs, anim_suite.clamp):
        stamp.update(getsource(helper).encode())
    stamp.update(repr((FRAMES, TRACK, STRIDES[name], STRIDE_AXES, bpy.app.version)).encode())
    return stamp


def take_folder(folder, model, stamp, index, draft):
    actions = {TAKES[index][0]}
    if 0 < index <= 5:
        actions.add(TAKES[index - 1][0])
    asset = Glb(model)
    doc = asset.doc
    doc["animations"] = [a for a in doc["animations"] if a["name"] in actions]
    assert len(doc["animations"]) == len(actions)
    asset.compact()
    doc["buffers"] = [{"byteLength": len(asset.data)}]
    key = stamp.copy()
    key.update(json.dumps(doc, sort_keys=True).encode())
    key.update(asset.data)
    return folder / (("draft-" if draft else "take-") + key.hexdigest()[:20])


def encode(frames, filename):
    encoded = filename.with_suffix(".tmp.mp4")
    command = ["ffmpeg", "-v", "error", "-y", "-framerate", "30", "-f", "image2pipe",
               "-c:v", "png", "-i", "pipe:0", "-an", "-c:v", "libx264", "-preset", "slow",
               "-crf", "15", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(encoded)]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
        with encoder.stdin as stream:
            for path in frames:
                stream.write(path.read_bytes())
        if encoder.wait():
            raise subprocess.CalledProcessError(encoder.returncode, command)
    encoded.replace(filename)


def movie(live, camera, folder, output, draft):
    camera.data.clip_end = 2100
    scene = live.scene
    scene.view_settings.exposure = -0.62
    scene.render.film_transparent = False
    scene.cycles.samples = 2 if draft else 5
    scene.cycles.use_adaptive_sampling = False
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.compression = 10
    floor = grid()
    width, height = (640, 360) if draft else (1280, 720)
    stamp = render_key(live.name)
    model = ROOT / "public/models" / (live.name + ".glb")
    travel_hu = np.zeros(2)
    frames = []
    for i, (clip, duration, _, _) in enumerate(TAKES):
        cache = take_folder(folder, model, stamp, i, draft)
        cache.mkdir(exist_ok=True)
        for n in range(duration):
            step = travel(i, n) * STRIDES[live.name]
            track = travel_hu.copy()
            travel_hu += step
            if draft and n not in (0, 3, 7, 11, 16, 20, duration - 1):
                continue
            file = cache / f"{n:04d}.png"
            frames.append(file)
            if file.exists():
                continue
            frame = playback_frame(live, i, n)
            follow(camera, i, n)
            floor.location = (-track[0] % 96, track[1] % 96, -0.007)
            raw = cache / "sample.png"
            studio.still(scene, raw, (width, height))
            rgb = Image.open(raw).convert("RGB")
            annotate(rgb, live.name, i, frame)
            rgb.save(raw, compress_level=1)
            raw.replace(file)
    encode(frames, output / (live.name + "_anim_playback.mp4"))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("sheet", "movie", "both"))
    parser.add_argument("classes", nargs="*")
    parser.add_argument("--draft", action="store_true")
    parser.add_argument("--cache", type=Path, default=ROOT / ".blood-build/proof")
    parser.add_argument("--out", type=Path, default=ROOT / "proof-astra")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    output = (args.cache / "draft" if args.draft else args.out).resolve()
    output.mkdir(exist_ok=True, parents=True)
    for name in args.classes or HEIGHTS:
        folder = args.cache.resolve() / name
        folder.mkdir(exist_ok=True, parents=True)
        if args.mode != "movie":
            live = studio.Playback(name)
            turnaround(live, studio.setup(live.scene), folder, output, args.draft)
        if args.mode != "sheet":
            live = studio.Playback(name)
            movie(live, studio.setup(live.scene), folder, output, args.draft)


if __name__ == "__main__":
    main()
