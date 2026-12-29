import argparse
import hashlib
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))

import studio
import anim_suite
import bake
import dye
import sculpt
from anatomy import HEIGHTS, Pattern
from equipment import ROOT, WEAPONS, weapon_mesh
from glb_io import Glb
from tailor import Tailor, unit


def make_armature(a):
    data = bpy.data.armatures.new("Field rig")
    obj = bpy.data.objects.new(a.name + "_rig", data)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    root = data.edit_bones.new("root")
    root.head = (0, 0, 0)
    root.tail = (0, 0, 2)
    for key, (parent, pos, basis, length) in a.joints.items():
        bone = data.edit_bones.new(key)
        bone.parent = data.edit_bones[parent] if parent else root
        m = Matrix(studio.BASIS @ basis).to_4x4()
        m.translation = studio.blender_point(pos)
        bone.head, bone.tail = m.translation, studio.blender_point(pos + basis[:, 1] * length)
        bone.matrix = m
        bone.length = length
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


def suit(arm, a, parts, layout, paths):
    pos = np.concatenate([p.p for p in parts])
    offsets = np.cumsum([0] + [len(p.p) for p in parts])
    faces = np.concatenate([p.f + k for k, p in zip(offsets, parts)])
    normals = np.concatenate([p.corner_normals() for p in parts])
    obj = studio.mesh_object(a.name, pos, faces, layout, normals)
    obj.parent = arm
    obj.modifiers.new("Skin", "ARMATURE").object = arm
    groups = {name: obj.vertex_groups.new(name=name) for name in a.joints}
    for offset, part in zip(offsets, parts):
        for bone, weights in part.weights().items():
            assert np.min(weights) >= -1e-6
            if np.all(weights == 1):
                groups[bone].add(list(range(offset, offset + len(weights))), 1, "REPLACE")
            else:
                for i in np.flatnonzero(weights > 1e-6):
                    groups[bone].add([int(offset + i)], float(weights[i]), "REPLACE")
    mat = studio.material(a.name, [paths[k] for k in ("albedo", "normal", "orm")])
    obj.data.materials.append(mat)
    obj.select_set(True)
    bpy.context.view_layer.update()
    return obj


def maps(a, pieces, folder, samples):
    stamp = hashlib.sha256(bake.surface_key(pieces, samples).encode())
    stamp.update(Path(dye.__file__).read_bytes())
    stamp.update(a.name.encode())
    for part in pieces:
        stamp.update(part.coords.astype("f").tobytes())
        stamp.update(part.corner_normals().astype("f").tobytes())
        stamp.update(repr((part.dye, part.detail)).encode())
        if part.original is not None:
            for field in part.original:
                stamp.update(field.tobytes())
    tag = folder / "paint.key"
    layout = folder / "layout.npy"
    maps = {k: folder / (k + ".webp") for k in ("albedo", "normal", "orm")}
    if tag.exists() and tag.read_text() == stamp.hexdigest() and layout.exists() and all(p.exists() for p in maps.values()):
        return np.load(layout), maps
    tag.unlink(missing_ok=True)
    data = bake.bake(a, pieces, folder, samples)
    tag.write_text(stamp.hexdigest())
    return data


def export_tangents(asset):
    mesh, = asset.doc["meshes"]
    primitive, = mesh["primitives"]
    attrs = primitive["attributes"]
    f = asset.accessor(primitive["indices"]).reshape(-1, 3)
    pos, normal, uv = (asset.accessor(attrs[key]).astype(float) for key in ("POSITION", "NORMAL", "TEXCOORD_0"))
    tangent, _, _ = bake.tangent_axes(pos[f], uv[f])
    total = np.zeros_like(pos)
    for i in range(3):
        idx = f[:, i]
        n = normal[idx]

        def projected(v):
            return unit(v - n * np.sum(v * n, axis=1, keepdims=True))

        a = projected(pos[f[:, (i + 1) % 3]] - pos[idx])
        b = projected(pos[f[:, i - 1]] - pos[idx])
        angle = np.arccos(np.clip(np.sum(a * b, axis=1), -1, 1))
        np.add.at(total, idx, projected(tangent) * angle[:, None])
    values = asset.accessor(attrs["TANGENT"])
    direction = unit(total)
    assert np.all(np.sum(direction * values[:, :3], axis=1) > 0.9995)
    values[:, :3] = direction


def build(name, output, cache, samples, save_blend=False):
    studio.clear()
    folder = cache / name
    a = Pattern(name)
    t = Tailor()
    sculpt.build(t, a)
    assert 11000 <= t.triangles <= 16500
    layout, paths = maps(a, t.pieces, folder, samples)
    arm = make_armature(a)
    body = suit(arm, a, t.pieces, layout, paths)
    points = weapon_mesh(WEAPONS[name])[0]
    clips = anim_suite.apply_suite(arm, name, [body], points)
    if save_blend:
        bpy.ops.file.pack_all()
        bpy.ops.wm.save_as_mainfile(filepath=str(folder / (name + ".blend")))
    temp = folder / "export.glb"
    bpy.ops.export_scene.gltf(filepath=str(temp), export_format="GLB", export_yup=True,
                              export_materials="NONE", export_animations=True, export_animation_mode="ACTIONS",
                              export_force_sampling=True, export_frame_step=1, export_frame_range=False,
                              export_anim_slide_to_zero=True, export_reset_pose_bones=True,
                              export_optimize_animation_size=False, export_all_influences=False,
                              export_skins=True, export_texcoords=True, export_normals=True, export_tangents=True,
                              export_def_bones=False, export_rest_position_armature=True)
    asset = Glb(temp)
    asset.finish(clips)
    asset.paint(name, paths)
    asset.root_body()
    export_tangents(asset)
    output.mkdir(exist_ok=True, parents=True)
    final = output / (name + ".glb")
    asset.save(final)
    print("Wrote", final, final.stat().st_size, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("classes", nargs="*")
    parser.add_argument("--output", type=Path, default=ROOT / "public/models")
    parser.add_argument("--cache", type=Path, default=ROOT / ".blood-build/characters")
    parser.add_argument("--samples", type=int, default=40)
    parser.add_argument("--blend", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    for kind in args.classes or HEIGHTS:
        build(kind, args.output.resolve(), args.cache.resolve(), args.samples, args.blend)
