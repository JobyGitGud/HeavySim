import argparse
import math
import re
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import blf
import bpy
import imbuf
import numpy as np
from bpy_extras.mesh_utils import mesh_linked_uv_islands
from mathutils import Matrix, Quaternion, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import common_rig as rig


UP = Vector((0, 0, 1))
FORWARD = Vector((0, -1, 0))
X = Vector((1, 0, 0))
AXES = {'+x': X, '-x': -X, '+y': -FORWARD, '-y': FORWARD}
DURATIONS = {'idle': 2.0, 'run': 0.7, 'jump_tuck': 0.8, 'fire_recoil': 0.35, 'death': 0.65}
WIDTH = {'scout': 28, 'soldier': 42, 'pyro': 39, 'demoman': 32, 'heavy': 48, 'medic': 38}
STUDIO = re.compile(r'\b(studio|backdrop|lighting|cameras?|floor|ground plane|shadow catcher)\b')
HEAD = re.compile(r'\b(head|portrait|face|helmet|hat|eyepatch|beret|hood|respirator|mask|lens|lenses|glasses|goggles|hair|ear|concha|cranium|temples|nape)\b')
CHEST = re.compile(r'\b(backpack|back pack|field pack|canisters?|tanks?|grenades?|chest accessories|reagent)\b')
HIPS = re.compile(r'\b(belt|waist belt|pouches|pouch|satchels?)\b')
DIGITS = re.compile(r'\b(digit|finger|thumb)\b')
ARM_PART = re.compile(r'\b(arm|armhole|forearm|sleeve|gauntlet|wrist|glove|digit|finger|fingerless|thumb|palm|knuckles?|metacarpal)\b')
COAT_PANEL = re.compile(r'\b(coat|trench(?:coat)?|skirt|tails?|back vent|front facing|bottom hem|side seam)\b')
LEG_PART = re.compile(r'\b(trousers?|leg|knee|thigh|shin|cargo)\b')
FACE = re.compile(r'\b(face|sculpted head|head sculpt|continuous.*head|high.resolution.*sculpt)\b')


@dataclass
class Part:
    name: str
    collection: str
    high: object
    low: object = None
    bone: str = ''
    region: str = ''
    priority: float = 1.0
    budget_weight: float = 0.0
    triangles: int = 0


@dataclass
class Grip:
    center: Vector
    axis: Vector
    half_width: float
    half_depth: float
    half_length: float


def arguments():
    parser = argparse.ArgumentParser(description='Bake and rig a static HeavySim A-pose asset.')
    parser.add_argument('--class', dest='class_name', required=True)
    parser.add_argument('--blend', type=Path, required=True)
    parser.add_argument('--height', type=float, required=True)
    parser.add_argument('--out-actor', type=Path, required=True)
    parser.add_argument('--out-weapon', type=Path, required=True)
    parser.add_argument('--out-sheet', type=Path, required=True)
    parser.add_argument('--actor-scene', help='Source scene name. Defaults to the character scene.')
    parser.add_argument('--weapon-scene', help='Source scene name. Defaults to the prop scene.')
    parser.add_argument('--actor-forward', choices=AXES, default='-y', help='Character front in source world axes.')
    parser.add_argument('--weapon-forward', choices=AXES, help='Prop front in source world axes. Overrides muzzle inference.')
    parser.add_argument('--weapon-length', type=float, help='Prop length in HeavySim units.')
    parser.add_argument('--grip', type=float, nargs=3, metavar=('X', 'Y', 'Z'), help='Grip center in source world coordinates.')
    parser.add_argument('--support-grip', type=float, nargs=3, metavar=('X', 'Y', 'Z'))
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    if args.weapon_length is None:
        args.weapon_length = WIDTH.get(args.class_name.lower(), 36)
    for value in (args.height, args.weapon_length):
        if not math.isfinite(value) or value <= 0:
            parser.error('Height and weapon length must be finite and positive.')
    args.blend = args.blend.resolve(strict=True)
    for dest in ('out_actor', 'out_weapon', 'out_sheet'):
        setattr(args, dest, getattr(args, dest).resolve())
    if len({args.blend, args.out_actor, args.out_weapon, args.out_sheet}) != 4:
        parser.error('Source and output paths must be distinct.')
    return args


def bounds(points):
    coords = np.asarray(points)
    return Vector(coords.min(axis=0)), Vector(coords.max(axis=0))


def vertices(obj, transform=None):
    transform = obj.matrix_world if transform is None else transform
    coords = np.empty(3 * len(obj.data.vertices), dtype=np.float32)
    obj.data.vertices.foreach_get('co', coords)
    return coords.reshape(-1, 3) @ np.asarray(transform.to_3x3()).T + np.asarray(transform.translation)


def part_points(parts):
    return np.concatenate([vertices(part.high) for part in parts])


def select_scenes(args):
    scenes = list(bpy.data.scenes)
    actor = bpy.data.scenes[args.actor_scene] if args.actor_scene else next(
        (s for s in scenes if re.search(r'a.pose|character|portrait', s.name.lower())), bpy.context.scene)
    props = [s for s in scenes if s != actor and any(o.type == 'MESH' for o in s.objects)]
    weapon = bpy.data.scenes[args.weapon_scene] if args.weapon_scene else next(
        (s for s in props if re.search(r'prop|weapon|projector|launcher', s.name.lower())),
        props[0] if len(props) == 1 else None)
    if weapon is None or weapon == actor:
        raise ValueError('Provide a separate mesh scene with --weapon-scene.')
    return actor, weapon


def snapshot(source, target, floor_limit=None):
    bpy.context.window.scene = source
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    captured = []
    markers = {}
    collection_names = {}
    for collection in source.collection.children_recursive:
        for member in collection.all_objects:
            collection_names.setdefault(member.name, []).append(collection.name.lower())
    for obj in source.objects:
        if obj.type == 'EMPTY' and obj.name.lower().startswith('stage3.'):
            markers[obj.name[7:].lower()] = obj.matrix_world.translation.copy()
        collections = ' '.join(collection_names.get(obj.name, ()))
        if obj.type not in {'MESH', 'CURVE', 'SURFACE', 'FONT'} or obj.hide_render:
            continue
        if STUDIO.search(obj.name.lower()) or STUDIO.search(collections):
            continue
        evaluated = obj.evaluated_get(depsgraph)
        world = evaluated.matrix_world.copy()
        raw_bounds = bounds([world @ Vector(c) for c in evaluated.bound_box])
        span = raw_bounds[1] - raw_bounds[0]
        if (floor_limit and max(span.x, span.y) > floor_limit) or (
                max(span.x, span.y) > 0 and span.z < 0.015 * max(span.x, span.y)
                and min(span.x, span.y) > 0.4 * max(span.x, span.y)):
            continue
        mesh = bpy.data.meshes.new_from_object(evaluated, preserve_all_data_layers=True, depsgraph=depsgraph)
        if not mesh.polygons:
            bpy.data.meshes.remove(mesh)
            continue
        captured.append((obj.name, mesh, world, collections))
    if not captured:
        raise ValueError(f'No visible geometry in {source.name!r}.')
    bpy.context.window.scene = target
    collection = bpy.data.collections.new('HIGH_SRC')
    target.collection.children.link(collection)
    parts = []
    for name, mesh, world, collections in captured:
        high = bpy.data.objects.new('HIGH_SRC · ' + name, mesh)
        collection.objects.link(high)
        high.matrix_world = world
        parts.append(Part(name.lower(), collections, high))
    bpy.context.view_layer.update()
    return parts, markers


def render_detail(source):
    for obj in source.objects:
        for modifier in tuple(obj.modifiers):
            if not modifier.show_render:
                obj.modifiers.remove(modifier)
                continue
            if not modifier.show_viewport:
                modifier.show_viewport = True
            if modifier.type in {'SUBSURF', 'MULTIRES'} and modifier.levels != modifier.render_levels:
                modifier.levels = modifier.render_levels


def normalize_actor(parts, markers, height, front):
    sizes = [(part, bounds(vertices(part.high))) for part in parts]
    reference = max((hi.z - lo.z for _, (lo, hi) in sizes))
    low, high = bounds(np.concatenate([
        vertices(part.high) for part, (lo, hi) in sizes
        if max(hi.x - lo.x, hi.y - lo.y) <= 4 * reference
    ]))
    kept = []
    for part, (lo, hi) in sizes:
        if max(hi.x - lo.x, hi.y - lo.y) > 4 * (high.z - low.z):
            bpy.data.objects.remove(part.high, do_unlink=True)
        else:
            kept.append(part)
    parts[:] = kept
    rotation = Matrix.Rotation(math.atan2(FORWARD.y, FORWARD.x) - math.atan2(AXES[front].y, AXES[front].x), 4, 'Z')
    low, high = bounds(np.concatenate([vertices(p.high, rotation @ p.high.matrix_world) for p in parts]))
    center = (low + high) / 2
    center.z = low.z
    transform = Matrix.Scale(height / (high.z - low.z), 4) @ Matrix.Translation(-center) @ rotation
    for part in parts:
        part.high.matrix_world = transform @ part.high.matrix_world
    return {name: transform @ position for name, position in markers.items()}


def named_centers(parts, pattern):
    match = re.compile(pattern)
    return [(part, sum(bounds(vertices(part.high)), Vector()) / 2)
            for part in parts if match.search(part.name)]


def normalize_weapon(parts, markers, args):
    coords = part_points(parts)
    low, high = bounds(coords)
    center = (low + high) / 2
    axis = int(np.argmax(np.ptp(coords[:, :2], axis=0)))
    forward_parts = named_centers(parts, r'\b(muzzle|emitter bell|copper nose)\b')
    front = markers.get('muzzle')
    if front is None and forward_parts:
        front = max((pos for _, pos in forward_parts), key=lambda p: abs(p[axis] - center[axis]))
    if args.weapon_forward:
        direction = AXES[args.weapon_forward]
    elif front is not None:
        direction = X.copy() if axis == 0 else -FORWARD
        if (front - center).dot(direction) < 0:
            direction.negate()
    else:
        raise ValueError('Set --weapon-forward or provide a muzzle mesh or stage3.muzzle marker.')
    grips = named_centers(parts, r'\b(pistol grip|control grip|wood handle|trigger grip)\b(?!.*\b(base|panel|stitch|rib|edge|pin)\b)')
    grips.sort(key=lambda item: item[1].dot(direction))
    grip = Vector(args.grip) if args.grip else markers.get('grip')
    if grip is None and grips:
        grip = grips[0][1]
    if grip is None:
        grip = center - direction * (high[axis] - low[axis]) * 0.22
        grip.z = low.z + (high.z - low.z) * 0.42
        print('Grip estimated from bounds. Use --grip or stage3.grip for authored placement.', flush=True)
    supports = named_centers(parts, r'\b(support grip|foregrip|fore grip|fore-end|carry grip)\b(?!.*\b(binding|panel|stitch|pin)\b)')
    support = Vector(args.support_grip) if args.support_grip else markers.get('support_grip')
    if support is None:
        support = supports[0][1] if supports else grips[-1][1] if len(grips) > 1 else None
    twist = math.atan2(FORWARD.y, FORWARD.x) - math.atan2(direction.y, direction.x)
    rotation = Matrix.Rotation(twist, 4, 'Z')
    long_axis = np.asarray(direction)
    length = float(np.ptp(coords @ long_axis))
    transform = Matrix.Scale(args.weapon_length / length, 4) @ rotation @ Matrix.Translation(-grip)
    for part in parts:
        part.high.matrix_world = transform @ part.high.matrix_world
    def profile(part, center):
        center = transform @ center
        if part is None:
            scale = args.height / 79
            return Grip(center, UP.copy(), .85 * scale, 1.2 * scale, 2.5 * scale)
        points = vertices(part.high)
        axis = Vector((0, *np.linalg.eigh(np.cov(points[:, 1:].T))[1][:, -1]))
        if axis.z < 0:
            axis.negate()
        depth = axis.cross(X)
        widths = [np.ptp(points @ np.asarray(direction)) / 2 for direction in (X, depth, axis)]
        return Grip(center, axis, *widths)

    front_grip = supports[0][0] if supports else grips[-1][0] if len(grips) > 1 else None
    if support is None:
        support = grip + direction * length * .20 + UP * (2 * length / args.weapon_length)
    return {'R': profile(grips[0][0] if grips else None, grip), 'L': profile(front_grip, support)}


def classify(part, height):
    lo, hi = bounds(vertices(part.high))
    middle = (lo + hi) / 2
    side = '.L' if middle.x >= 0 else '.R'
    name, collection = part.name, part.collection
    if abs(middle.x) > height * .07 and middle.z > height * .40 and (
            ARM_PART.search(name) or 'sleeves and gauntlets' in collection or 'sleeve insignia' in collection
            or re.search(r'\b(cuff|shoulder seam|shoulder felled seam|shoulder topstitch)\b', name)):
        part.region = 'arm' + side
        if DIGITS.search(name) or 'glove' in name or (
                'sleeve' in name and hi.z - lo.z > height * .12):
            part.priority = 1.7
    elif COAT_PANEL.search(name) and lo.z < height * .44:
        part.region = 'coat'
    elif HIPS.search(name) and not LEG_PART.search(name):
        part.bone = 'hips'
    elif CHEST.search(name) or CHEST.search(collection) or 'canister pack' in collection:
        part.bone = 'chest'
    elif not re.search(r'\b(neck|collar|cowl)\b', name) and (
            HEAD.search(name) or (middle.z > 0.84 * height and HEAD.search(collection))):
        part.bone, part.priority = 'head', 3.2 if FACE.search(name) else 1.6
    elif re.search(r'\b(outsole|lug|sole|toe|heel)\b', name) and middle.z < 0.16 * height:
        part.bone = 'foot' + side
    elif re.search(r'\b(boot|lacing|eyelet|welt|calf|ankle)\b', name) and middle.z < 0.25 * height:
        part.region = 'boot' + side
    elif 'shoulder tab' in name or 'shoulder brass' in name:
        part.region = 'shoulder' + side
    elif LEG_PART.search(name) and hi.z < .58 * height and abs(middle.x) > height * .035:
        part.region = 'leg' + side
    elif re.search(r'\b(tunic|torso|shirt|coat|vest|harness|strap|lapel|placket|collar|skirt)\b', name) and hi.z > height * 0.55:
        part.region = 'torso'


def decimate(parts, budget, height, actor):
    for part in parts:
        if actor:
            classify(part, height)
        mesh = part.high.data
        mesh.calc_loop_triangles()
        part.triangles = len(mesh.loop_triangles)
        area = sum(p.area for p in mesh.polygons) * abs(part.high.matrix_world.to_3x3().determinant()) ** (2 / 3)
        part.budget_weight = max(area, 0.01) ** 0.67 * part.priority
    minimums = [min(p.triangles, 6 if p.budget_weight < 1 else 12) for p in parts]
    remainder = max(0, budget - sum(minimums))
    total_weight = sum(p.budget_weight for p in parts)
    for part, minimum in zip(parts, minimums):
        low = rig.object_from_data('Low · ' + part.name, part.high.data.copy())
        low.data.transform(part.high.matrix_world)
        if part.high.matrix_world.to_3x3().determinant() < 0:
            low.data.flip_normals()
        target = min(part.triangles, minimum + round(remainder * part.budget_weight / total_weight))
        if target < part.triangles:
            reduction = low.modifiers.new('Surface simplification', 'DECIMATE')
            reduction.ratio = target / part.triangles
            reduction.use_collapse_triangulate = True
        if any(face.loop_total != 3 for face in low.data.polygons):
            triangulate = low.modifiers.new('Stable tangent triangles', 'TRIANGULATE')
            triangulate.keep_custom_normals = True
        part.low = low
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = [
        (part.low, bpy.data.meshes.new_from_object(part.low.evaluated_get(depsgraph),
                                                 preserve_all_data_layers=True, depsgraph=depsgraph))
        for part in parts if part.low.modifiers
    ]
    for low, mesh in evaluated:
        base = low.data
        low.modifiers.clear()
        low.data = mesh
        bpy.data.meshes.remove(base)
    print(f'{"Actor" if actor else "Prop"}: {sum(p.triangles for p in parts):,} evaluated → '
          f'{sum(len(p.low.data.polygons) for p in parts):,} triangles', flush=True)


def join_parts(parts, name):
    low = parts[0].low
    for index, part in enumerate(parts):
        attr = part.low.data.attributes.new('stage3_part', 'INT', 'POINT')
        attr.data.foreach_set('value', np.full(len(attr.data), index, dtype=np.int32))
    rig.activate(low, [part.low for part in parts[1:]])
    if len(parts) > 1:
        bpy.ops.object.join()
    low.name = name
    return low


def unwrap(low, parts, size):
    mesh = low.data
    layer = mesh.uv_layers.new(name='BakeUV', do_init=False)
    mesh.uv_layers.active = layer
    layer.active_render = True
    rig.activate(low)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(72), island_margin=0.008)
    bpy.ops.object.mode_set(mode='OBJECT')
    layer = mesh.uv_layers.active
    part_ids = np.array([item.value for item in mesh.attributes['stage3_part'].data])
    face_loops = np.array([face.loop_indices[:] for face in mesh.polygons])
    uv = np.array([item.vector[:] for item in layer.uv])
    portrait_parts = {i for i, part in enumerate(parts) if part.bone == 'head' and FACE.search(part.name)}
    portrait = np.isin(part_ids[[face.vertices[0] for face in mesh.polygons]], list(portrait_parts))

    def triangle_area(coords):
        a, b = (coords[face_loops[:, i]] - coords[face_loops[:, 0]] for i in (1, 2))
        return np.abs(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]) / 2

    area = triangle_area(uv)
    portrait_area = area[portrait].sum()
    face_factor = max(4, math.sqrt(1.12 * area[~portrait].sum() / portrait_area)) if portrait_area else 1
    overlaps = rig.overlapping_uv_faces(uv[face_loops])
    for i, face_idx in enumerate(overlaps):
        uv[face_loops[face_idx]] += [2 + i % 16, 2 + i // 16]
    layer.uv.foreach_set('vector', uv.astype(np.float32).ravel())
    portrait_islands = []
    for faces in mesh_linked_uv_islands(mesh):
        index = part_ids[mesh.polygons[faces[0]].vertices[0]]
        if index in portrait_parts:
            portrait_islands.append(face_loops[faces].ravel())
    packed = uv
    for _ in range(4 if portrait_area else 1):
        layout = uv.copy()
        for loops in portrait_islands:
            layout[loops] = uv[loops][0] + (uv[loops] - uv[loops][0]) * face_factor
        mesh.uv_layers['BakeUV'].uv.foreach_set('vector', layout.astype(np.float32).ravel())
        rig.pack_uv(2 / size, 'AABB')
        packed = np.array([item.vector[:] for item in mesh.uv_layers['BakeUV'].uv])
        coverage = triangle_area(packed)[portrait].sum()
        if not portrait_area or .20 <= coverage <= .25:
            break
        face_factor *= np.clip(.223 / max(coverage, .005), .67, 1.5)
    uv = packed
    if portrait_area:
        print(f'{low.name}: face UV coverage {coverage:.1%} of the atlas', flush=True)
    overlap = rig.overlapping_uv_faces(uv[face_loops])
    if overlap:
        for i, face_idx in enumerate(overlap):
            uv[face_loops[face_idx]] += [2 + i % 16, 2 + i // 16]
        mesh.uv_layers['BakeUV'].uv.foreach_set('vector', uv.astype(np.float32).ravel())
        rig.pack_uv(2 / size, 'AABB')
        uv = np.array([item.vector[:] for item in mesh.uv_layers['BakeUV'].uv])
        overlap = rig.overlapping_uv_faces(uv[face_loops])
    if uv.min() < -1e-6 or uv.max() > 1.000001 or len(overlap) > 12:
        raise RuntimeError(f'{low.name}: BakeUV has {len(overlap)} overlaps, bounds {uv.min():.6f} to {uv.max():.6f}.')


def compact_bake_sources(objects):
    materials = {material for obj in objects for material in obj.data.materials if material}
    trees = [mat.node_tree for mat in materials if mat.node_tree]
    if any(node.type == 'GROUP' or (
            node.type == 'TEX_COORD' and any(node.outputs[key].is_linked for key in ('Normal', 'Reflection')))
            for tree in trees for node in tree.nodes):
        return objects
    copied = {}
    coordinates = {'Generated': 'stage3_generated', 'Object': 'stage3_object_position'}
    for material in materials:
        copy = material.copy()
        tree = copy.node_tree
        if tree:
            for node in tuple(tree.nodes):
                if node.type != 'TEX_COORD':
                    continue
                for output, attribute_name in coordinates.items():
                    if output == 'Object' and node.object:
                        continue
                    outgoing = tuple(node.outputs[output].links)
                    if not outgoing:
                        continue
                    attribute = tree.nodes.new('ShaderNodeAttribute')
                    attribute.attribute_name = attribute_name
                    for link in outgoing:
                        tree.links.new(attribute.outputs['Vector'], link.to_socket)
        copied[material] = copy
    for obj in objects:
        mesh = obj.data
        uv = next((layer for layer in mesh.uv_layers if layer.active_render), mesh.uv_layers.active)
        source_uv = mesh.uv_layers.new(name='Stage3SourceUV', do_init=False)
        if uv:
            values = np.empty(2 * len(mesh.loops), dtype=np.float32)
            uv.uv.foreach_get('vector', values)
            source_uv.uv.foreach_set('vector', values)
        mesh.uv_layers.active = source_uv
        source_uv.active_render = True
        coord = vertices(obj, Matrix.Identity(4)).astype(np.float32)
        center = np.asarray(mesh.texspace_location)
        half_span = np.maximum(np.asarray(mesh.texspace_size), 1e-7)
        for name, values in [
            ('stage3_object_position', coord),
            ('stage3_generated', (coord - center) / (2 * half_span) + .5),
        ]:
            mesh.attributes.new(name, 'FLOAT_VECTOR', 'POINT').data.foreach_set(
                'vector', values.astype(np.float32).ravel())
        for slot, material in enumerate(mesh.materials):
            if material:
                mesh.materials[slot] = copied[material]
        world = obj.matrix_world.copy()
        mesh.transform(world)
        if world.to_3x3().determinant() < 0:
            mesh.flip_normals()
        obj.matrix_world = Matrix.Identity(4)
    bpy.context.view_layer.update()
    source = objects[0]
    rig.activate(source, objects[1:])
    if len(objects) > 1:
        bpy.ops.object.join()
    source.name = 'HIGH_SRC · bake surface'
    source.data.uv_layers['Stage3SourceUV'].active_render = True
    return [source]


def bake_atlas(low, parts, size):
    scene = bpy.context.scene
    mesh = low.data
    target = bpy.data.materials.new(low.name + ' · baked PBR')
    target.use_nodes = True
    mesh.materials.clear()
    mesh.materials.append(target)
    for face in mesh.polygons:
        face.material_index = 0
    nodes, links = target.node_tree.nodes, target.node_tree.links
    shader = nodes.get('Principled BSDF')
    node = nodes.new('ShaderNodeTexImage')
    node.select = True
    nodes.active = node
    coords = vertices(low)
    indices = np.array([item.value for item in mesh.attributes['stage3_part'].data])
    span = max(np.ptp(coords, axis=0)) * 1.6
    offsets = np.asarray([(i % 8 * span, i // 8 % 8 * span, i // 64 * span) for i in range(len(parts))])
    mesh.vertices.foreach_set('co', (coords + offsets[indices]).astype(np.float32).ravel())
    mesh.update()
    for part, offset in zip(parts, offsets):
        part.high.matrix_world = Matrix.Translation(offset) @ part.high.matrix_world
    bpy.context.view_layer.update()
    high_collection, = parts[0].high.users_collection
    sources = compact_bake_sources([part.high for part in parts])
    rig.activate(low, sources)
    scene.cycles.samples = 24
    images = []
    for channel, kind in [('Albedo', 'DIFFUSE'), ('Normal', 'NORMAL'), ('Roughness', 'ROUGHNESS')]:
        print(f'Bake {low.name} / {channel} · {size} × {size}', flush=True)
        sampling = 2 if kind == 'DIFFUSE' and size == 1024 else 1
        resolution = size * sampling
        image = bpy.data.images.new(low.name + ' · ' + channel, resolution, resolution,
                                    alpha=False, is_data=kind != 'DIFFUSE')
        node.image = image
        bpy.ops.object.bake(type=kind, pass_filter={'COLOR'} if kind == 'DIFFUSE' else set(),
                            use_selected_to_active=True, normal_space='TANGENT', use_clear=True,
                            margin=2 * sampling, margin_type='EXTEND', cage_extrusion=span * 0.007,
                            max_ray_distance=span * 0.025, uv_layer='BakeUV')
        if sampling > 1:
            samples = np.empty(resolution * resolution * 4, dtype=np.float32)
            image.pixels.foreach_get(samples)
            filtered = samples.reshape(size, sampling, size, sampling, 4).mean(axis=(1, 3))
            filtered_image = bpy.data.images.new(image.name + ' · filtered', size, size, alpha=False)
            filtered_image.pixels.foreach_set(filtered.ravel())
            node.image = filtered_image
            bpy.data.images.remove(image)
            image = filtered_image
        image.pack()
        images.append(image)
    for i, (texture, image) in enumerate(zip((node, nodes.new('ShaderNodeTexImage'), nodes.new('ShaderNodeTexImage')), images)):
        texture.image = image
        texture.location = (-650, 300 - i * 300)
        if i == 0:
            links.new(texture.outputs['Color'], shader.inputs['Base Color'])
        elif i == 1:
            normal = nodes.new('ShaderNodeNormalMap')
            normal.uv_map = 'BakeUV'
            links.new(texture.outputs['Color'], normal.inputs['Color'])
            links.new(normal.outputs[0], shader.inputs['Normal'])
        else:
            channels = nodes.new('ShaderNodeSeparateColor')
            links.new(texture.outputs['Color'], channels.inputs[0])
            links.new(channels.outputs['Green'], shader.inputs['Roughness'])
    mesh.vertices.foreach_set('co', coords.astype(np.float32).ravel())
    mesh.update()
    for uv in list(mesh.uv_layers):
        if uv.name != 'BakeUV':
            mesh.uv_layers.remove(uv)
    bpy.context.view_layer.layer_collection.children[high_collection.name].exclude = True
    return low


def fit_armature(actor, markers, height, class_name):
    lo, hi = bounds(vertices(actor))
    width = (hi.x - lo.x) / 2
    h = height

    def joint(name, x, y, z):
        return markers.get(name.lower(), Vector((x, y * h, z * h)))

    axial = [joint(name, 0, y, z) for name, y, z in [
        ('hips', .005, .49), ('spine', .005, .58), ('chest', .010, .70),
        ('neck', .010, .804), ('head', .005, .852), ('head_tip', .005, .984)]]
    arms, legs = {}, {}
    for side, sign in [('L', 1), ('R', -1)]:
        def limb(name, x, y, z):
            return joint(f'{name}.{side}', x * width * sign, y, z)

        arms[side] = [limb('shoulder', .43, .010, .771), limb('elbow', .65, .000, .658),
                      limb('wrist', .855, -.029, .537), limb('palm', .946, -.036, .488)]
        if class_name == 'scout':
            arms[side] = [limb('shoulder', .415, -.020, .794), limb('elbow', .617, -.036, .694),
                          limb('wrist', .871, -.054, .580), limb('palm', .929, -.061, .547)]
        legs[side] = [limb('hip', .227, .005, .464), limb('knee', .308, -.017, .323),
                      limb('ankle', .311, .008, .053), limb('toe', .311, -.080, .036)]
    jaw = (joint('jaw', 0, .005, .873), joint('jaw_tip', 0, -.052, .851))
    return rig.make_armature('HeavySim Rig', axial, jaw, joint('clavicle', 0, .002, .777),
                             arms, legs, arms['R'][-1], Quaternion())


def smoothstep(x):
    x = min(1, max(0, x))
    return x * x * (3 - 2 * x)


def blend_at(value, center, half_width):
    return smoothstep((value - center + half_width) / (2 * half_width))


def mix_weights(first, second, amount):
    result = {bone: value * (1 - amount) for bone, value in first.items()}
    for bone, value in second.items():
        result[bone] = result.get(bone, 0) + value * amount
    return result


def arm_weights(vertex, side, bones, torso, height):
    shoulder = bones['upper_arm' + side].head_local
    elbow = bones['forearm' + side].head_local
    wrist = bones['hand' + side].head_local
    upper_axis = (elbow - shoulder).normalized()
    lower_axis = (wrist - elbow).normalized()
    hand_axis = (bones['hand' + side].tail_local - wrist).normalized()
    sleeve = blend_at((vertex - shoulder).dot(upper_axis), height * .017, height * .055)
    lower = blend_at((vertex - elbow).dot((upper_axis + lower_axis).normalized()), 0, height * .050)
    palm = blend_at((vertex - wrist).dot((lower_axis + hand_axis).normalized()), 0, height * .030)
    clavicle = blend_at(abs(vertex.x), abs(shoulder.x) * .85, height * .031)
    attachment = mix_weights(torso, {'clavicle' + side: 1}, clavicle)
    return mix_weights(attachment, {
        'upper_arm' + side: 1 - lower, 'forearm' + side: lower * (1 - palm),
        'hand' + side: lower * palm,
    }, sleeve)


def leg_weights(z, side, bones, height):
    lower = 1 - blend_at(z, bones['shin' + side].head_local.z, height * .045)
    foot = 1 - blend_at(z, bones['foot' + side].head_local.z, height * .037)
    seat = blend_at(z, bones['thigh' + side].head_local.z - height * .018, height * .057)
    return {'hips': seat, 'thigh' + side: (1 - seat) * (1 - lower),
            'shin' + side: lower * (1 - foot), 'foot' + side: lower * foot}


def weights_for(vertex, part, arm, height):
    if part.bone:
        return {part.bone: 1.0}
    side = '.L' if vertex.x >= 0 else '.R'
    region = part.region
    if region.endswith(('.L', '.R')):
        side = region[-2:]
    x, y, z = vertex
    bones = arm.data.bones
    spine = blend_at(z, bones['spine'].head_local.z, height * .087)
    chest = blend_at(z, bones['chest'].head_local.z - height * .024, height * .072)
    neck = blend_at(z, bones['neck'].head_local.z + height * .013, height * .037)
    head = blend_at(z, bones['head'].head_local.z, height * .025)
    torso = {'hips': 1 - spine, 'spine': spine * (1 - chest),
            'chest': spine * chest * (1 - neck), 'neck': spine * chest * neck * (1 - head),
            'head': spine * chest * neck * head}
    if region.startswith(('arm', 'shoulder')):
        return arm_weights(vertex, side, bones, torso, height)
    if region.startswith(('leg', 'boot')):
        return leg_weights(z, side, bones, height)
    if region == 'coat':
        hip = bones['hips'].head_local
        drape = 1 - blend_at(z, hip.z - height * .064, height * .071)
        rear = blend_at(y, hip.y + height * .023, height * .060)
        front = 1 - blend_at(y, -height * .048, height * .057)
        knee = .45 + .55 * blend_at(z, height * .245, height * .082)
        follow = drape * (.32 * (1 - .45 * rear) + .67 * front * knee)
        left = follow * blend_at(x, height * .060, height * .048)
        right = follow * blend_at(-x, height * .060, height * .048)
        return {
            **{bone: value * (1 - left - right) for bone, value in torso.items()},
            'thigh.L': left, 'thigh.R': right,
        }
    if region == 'torso':
        return torso
    legs = mix_weights(leg_weights(z, '.R', bones, height), leg_weights(z, '.L', bones, height),
                       blend_at(x, 0, height * .050))
    body = mix_weights(torso, legs, 1 - blend_at(z, height * .455, height * .065))
    shoulder = abs(bones['upper_arm' + side].head_local.x)
    arm_amount = (blend_at(abs(x), shoulder * 1.30, height * .035)
                  * blend_at(z, height * .535, height * .060))
    return mix_weights(body, arm_weights(vertex, side, bones, torso, height), arm_amount)


def smooth_skin_weights(mesh, weights, flexible, height):
    edges = np.array([edge.vertices[:] for edge in mesh.edges])
    edges = edges[flexible[edges].all(axis=1)]
    start, end = np.concatenate((edges, edges[:, ::-1])).T
    coords = np.empty(3 * len(mesh.vertices), dtype=np.float32)
    mesh.vertices.foreach_get('co', coords)
    coords = coords.reshape(-1, 3)
    distance = np.linalg.norm(coords[start] - coords[end], axis=1)
    influence = np.maximum(0, 1 - distance / (height * .035)) ** 2
    total = np.bincount(start, weights=influence, minlength=len(weights))
    connected = total > 0
    shortest = np.full(len(weights), np.inf)
    np.minimum.at(shortest, start, distance)
    for _ in range(2):
        neighbors = np.zeros_like(weights)
        np.add.at(neighbors, start, weights[end] * influence[:, None])
        correction = neighbors[connected] / total[connected, None] - weights[connected]
        magnitude = np.abs(correction).sum(axis=1)
        limit = 5 * shortest[connected] / height
        strength = np.minimum(.35, limit / np.maximum(magnitude, 1e-8))
        weights[connected] += correction * strength[:, None]


def bind_skin(actor, parts, arm, height):
    actor.vertex_groups.clear()
    groups = {bone.name: actor.vertex_groups.new(name=bone.name) for bone in arm.data.bones}
    indices = [item.value for item in actor.data.attributes['stage3_part'].data]
    weights = np.zeros((len(indices), len(groups)))
    for vertex in actor.data.vertices:
        for bone, value in weights_for(vertex.co, parts[indices[vertex.index]], arm, height).items():
            weights[vertex.index, groups[bone].index] = value
    flexible = np.array([not parts[index].bone for index in indices])
    smooth_skin_weights(actor.data, weights, flexible, height)
    for index, row in enumerate(weights):
        strongest = np.argsort(row)[-4:]
        strongest = strongest[row[strongest] > 1e-5]
        total = row[strongest].sum()
        assert total > 0
        if parts[indices[index]].region == 'coat':
            assert all(not actor.vertex_groups[bone].name.startswith(('shin.', 'foot.')) for bone in strongest)
        for bone in strongest:
            actor.vertex_groups[bone].add([index], row[bone] / total, 'REPLACE')
    actor.parent = arm
    modifier = actor.modifiers.new('HeavySim skin', 'ARMATURE')
    modifier.object = arm


def set_delta(bone, xyz):
    rest = bone.bone.matrix_local.to_quaternion()
    rotation = Quaternion(UP, math.radians(xyz[2])) @ Quaternion(-FORWARD, math.radians(xyz[1])) @ Quaternion(X, math.radians(xyz[0]))
    bone.rotation_quaternion = rest.inverted() @ rotation @ rest


def point_bone(bone, where, direction, base):
    rotation = (base @ Vector((0, 1, 0))).rotation_difference(direction) @ base
    bone.matrix = Matrix.Translation(where) @ rotation.to_matrix().to_4x4()
    bpy.context.view_layer.update()


def grip_hand(grip, side, hand, rotation):
    sign = 1 if side == 'L' else -1
    axis = rotation @ grip.axis
    lateral = rotation @ (X * sign)
    target = rotation @ grip.center + lateral * (grip.half_width + .48)
    direction = rotation @ (Vector((-sign * .59, -.78, -.20)) if side == 'L' else
                            Vector((-sign * .43, -.86, -.26))).normalized()
    thumb = (axis - direction * axis.dot(direction)).normalized()
    rest = hand.bone.matrix_local.to_quaternion()
    rest_direction = rest @ Vector((0, 1, 0))
    rest_thumb = (FORWARD - rest_direction * FORWARD.dot(rest_direction)).normalized()
    basis = Matrix((direction.cross(thumb), direction, thumb)).transposed()
    rest_basis = Matrix((rest_direction.cross(rest_thumb), rest_direction, rest_thumb)).transposed()
    return target, direction, (basis @ rest_basis.transposed()).to_quaternion() @ rest


def hold_weapon(arm, origin, rotation, grips):
    bones = arm.pose.bones
    max_gap = 0
    for side, grip in grips.items():
        upper, lower, hand = (bones[f'{name}.{side}'] for name in ('upper_arm', 'forearm', 'hand'))
        sign = 1 if side == 'L' else -1
        target, direction_to_palm, hand_rotation = grip_hand(grip, side, hand, rotation)
        wrist = origin + target - direction_to_palm * hand.length
        shoulder = upper.head.copy()
        line = wrist - shoulder
        direction = line.normalized()
        a, b = upper.length, lower.length
        distance = min(max(line.length, abs(a - b) + .05), a + b - .05)
        along = (a * a + distance * distance - b * b) / (2 * distance)
        pole = rotation @ Vector((sign * .78, -.34, -1.84))
        pole = (pole - direction * pole.dot(direction)).normalized()
        elbow = shoulder + direction * along + pole * math.sqrt(max(0, a * a - along * along))
        point_bone(upper, shoulder, (elbow - shoulder).normalized(), upper.bone.matrix_local.to_quaternion())
        transport = upper.matrix.to_quaternion() @ upper.bone.matrix_local.to_quaternion().inverted()
        point_bone(lower, upper.tail.copy(), (shoulder + direction * distance - elbow).normalized(),
                   transport @ lower.bone.matrix_local.to_quaternion())
        hand.matrix = Matrix.Translation(lower.tail) @ hand_rotation.to_matrix().to_4x4()
        bpy.context.view_layer.update()
        max_gap = max(max_gap, (hand.tail - origin - target).length)
    socket = bones['weapon_R']
    socket.matrix = Matrix.Translation(origin) @ rotation.to_matrix().to_4x4() @ rig.Y_UP.inverted()
    bpy.context.view_layer.update()
    return max_gap


def curl_digits(actor, parts, arm, grips, height):
    mesh = actor.data
    coords = vertices(actor).astype(np.float64)
    indices = np.array([item.value for item in mesh.attributes['stage3_part'].data])
    for side, grip in grips.items():
        hand = arm.pose.bones[f'hand.{side}']
        sign = 1 if side == 'L' else -1
        target, direction, rotation = grip_hand(grip, side, hand, Quaternion())
        wrist = target - direction * hand.length
        into_bind = np.asarray((hand.bone.matrix_local.to_quaternion() @ rotation.inverted()).to_matrix())
        source_axis = (hand.bone.tail_local - hand.bone.head_local).normalized()
        source_thumb = (FORWARD - source_axis * FORWARD.dot(source_axis)).normalized()
        source_out = source_axis.cross(source_thumb)
        outward = X * sign
        front = X.cross(grip.axis)
        digits = []
        thumbs = []
        for index, part in enumerate(parts):
            if part.region != f'arm.{side}' or not DIGITS.search(part.name):
                continue
            group = thumbs if 'thumb' in part.name else digits
            group.append((index, coords[indices == index]))
        if not digits:
            continue
        digits.sort(key=lambda item: -np.mean(item[1] @ np.asarray(source_thumb)))
        axis = np.asarray(grip.axis)
        spacing = min(height * .0145, grip.half_length * .49)
        for is_thumb, group in [(False, digits), (True, thumbs)]:
            for row, (index, points) in enumerate(group):
                along = points @ np.asarray(source_axis)
                t = (along - along.min()) / max(np.ptp(along), 1e-5)
                lateral = points @ np.asarray(source_out)
                across = points @ np.asarray(source_thumb)
                section = np.column_stack((lateral, across))
                section -= np.polynomial.polynomial.polyval(t, np.polynomial.polynomial.polyfit(t, section, 2)).T
                limit = height * (.0084 if is_thumb else .0078)
                section *= np.minimum(1, limit / np.maximum(np.quantile(np.abs(section), .96, axis=0), .01))
                start, end = (-25, -133) if is_thumb else (-13, 153 - 8 * row)
                angle = np.radians(start + (end - start) * t)
                depth = grip.half_depth + .68 * height / 79
                width = grip.half_width + .58 * height / 79
                radial = np.outer(np.cos(angle) * width, outward) + np.outer(np.sin(angle) * depth, front)
                tangent = (np.outer(-np.sin(angle) * width, outward)
                           + np.outer(np.cos(angle) * depth, front)) * math.copysign(1, end - start)
                transverse = np.cross(tangent, axis)
                transverse /= np.linalg.norm(transverse, axis=1, keepdims=True)
                level = spacing * (1.65 if is_thumb else (len(digits) - 1) / 2 - row)
                center = np.asarray(grip.center) + radial + axis * level
                formed = center + transverse * section[:, :1] + np.outer(section[:, 1], axis)
                coords[indices == index] = (formed - np.asarray(wrist)) @ into_bind.T + np.asarray(hand.bone.head_local)
    mesh.vertices.foreach_set('co', coords.astype(np.float32).ravel())
    mesh.update()


def gait_leg(bones, side, phase, bob, height):
    thigh, shin = bones[f'thigh.{side}'].bone, bones[f'shin.{side}'].bone
    a, b = thigh.tail_local - thigh.head_local, shin.tail_local - shin.head_local
    l1, l2 = math.hypot(a.y, a.z), math.hypot(b.y, b.z)
    dy = a.y + b.y - height * .15 * math.sin(phase)
    dz = a.z + b.z - bob + height * .12 * max(0, math.cos(phase)) ** 2
    distance = min(l1 + l2 - .06, math.hypot(dy, dz))
    heading = math.atan2(dy, -dz)
    angle1 = math.acos(np.clip((distance ** 2 + l1 ** 2 - l2 ** 2) / (2 * distance * l1), -1, 1))
    angle2 = math.acos(np.clip((distance ** 2 + l2 ** 2 - l1 ** 2) / (2 * distance * l2), -1, 1))
    first = math.degrees(heading - angle1 - math.atan2(a.y, -a.z))
    second = math.degrees(heading + angle2 - math.atan2(b.y, -b.z))
    return {f'thigh.{side}': (first, 0, 0), f'shin.{side}': (second - first, 0, 0),
            f'foot.{side}': (-second - 12 * math.sin(phase) * max(0, math.cos(phase)), 0, 0)}


def animation_pose(name, u, height, bones):
    cycle = math.tau * u
    offset = Vector((0, 0, 0))
    angles = {}
    pitch, kick = 0, 0
    if name == 'idle':
        breath = (1 - math.cos(cycle)) / 2
        angles = {'spine': (-1.3 * breath, 0, 0), 'chest': (0, 0, math.sin(cycle)),
                  'head': (.9 * breath, 0, -math.sin(cycle))}
    elif name == 'run':
        bob = height * (-.032 + .013 * math.cos(2 * cycle))
        offset.z = bob
        angles = {'spine': (7, 1.5 * math.sin(cycle), 2.4 * math.sin(cycle)),
                  'chest': (-2.8, 0, -1.7 * math.sin(cycle)), 'neck': (-3.5, 0, 0)}
        for side, phase in [('L', cycle + math.pi / 2), ('R', cycle - math.pi / 2)]:
            angles.update(gait_leg(bones, side, phase, bob, height))
    elif name == 'jump_tuck':
        tuck = math.sin(math.pi * u)
        offset.z = height * .12 * tuck
        pitch = 12 * tuck
        angles = {'spine': (8 * tuck, 0, 0), 'chest': (4 * tuck, 0, -2 * tuck),
                  'head': (-8 * tuck, 0, 0), 'thigh.R': (-71 * tuck, 0, 0),
                  'shin.R': (107 * tuck, 0, 0), 'foot.R': (-14 * tuck, 0, 0),
                  'thigh.L': (-47 * tuck, 0, 0), 'shin.L': (81 * tuck, 0, 0),
                  'foot.L': (-9 * tuck, 0, 0)}
    elif name == 'fire_recoil':
        kick = float(np.interp(u, [0, .14, .28, .56, .82, 1], [0, 1, .68, .2, -.10, 0]))
        pitch = -8 * kick
        angles = {'spine': (-4.8 * kick, 0, 0), 'chest': (-5 * kick, -kick, 1.5 * kick),
                  'neck': (3 * kick, 0, 0)}
    else:
        fall = smoothstep(u)
        buckle = math.sin(math.pi * u)
        angles = {'root': (-88 * fall, 2 * fall, 3 * fall), 'spine': (-7 * buckle, 0, 0),
                  'head': (15 * fall, 0, -9 * fall), 'thigh.R': (-21 * buckle, 0, 0),
                  'thigh.L': (-28 * buckle, 0, 0), 'shin.R': (42 * buckle + 9 * fall, 0, 0),
                  'shin.L': (36 * buckle + 6 * fall, 0, 0)}
    return angles, offset, pitch, kick


def evaluated_points(obj):
    return vertices(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))


def weapon_stance(bones, height):
    shoulder = bones['upper_arm.R'].bone.head_local
    return Vector((shoulder.x * .29, -height * .159, shoulder.z - height * .153))


def clavicle_pose(name):
    return {'clavicle.L': (0, 6, -21), 'clavicle.R': (0, -4, 12)}.get(name, (0, 0, 0))


def preserve_sleeve_volume(actor, parts, arm, grips, height):
    bones = arm.pose.bones
    for name in ('clavicle.L', 'clavicle.R'):
        bones[name].rotation_mode = 'QUATERNION'
        set_delta(bones[name], clavicle_pose(name))
    bpy.context.view_layer.update()
    hold_weapon(arm, weapon_stance(bones, height), Quaternion(), grips)
    mesh = actor.data
    modifier = actor.modifiers['HeavySim skin']
    modifier.use_deform_preserve_volume = True
    rounded = evaluated_points(actor)
    modifier.use_deform_preserve_volume = False
    linear = evaluated_points(actor)
    transforms = [np.asarray(bones[group.name].matrix @ bones[group.name].bone.matrix_local.inverted())[:3, :3]
                  for group in actor.vertex_groups]
    indices = mesh.attributes['stage3_part'].data
    for vertex in mesh.vertices:
        part = parts[indices[vertex.index].value]
        if not (part.region.startswith(('arm', 'shoulder')) or 'lapel' in part.name):
            continue
        blend = sum(transforms[group.group] * group.weight for group in vertex.groups)
        displacement = rounded[vertex.index] - linear[vertex.index]
        if part.region.startswith('shoulder'):
            displacement -= np.asarray(UP) * height * .006
        if 'lapel' in part.name:
            outer = blend_at(abs(vertex.co.x), height * .051, height * .025)
            displacement -= np.asarray(FORWARD) * (height * .004 * outer)
        correction = np.linalg.lstsq(blend, displacement, rcond=.25)[0]
        length = np.linalg.norm(correction)
        vertex.co += Vector(correction * min(.90, height * .024 / max(length, 1e-8)))
    for bone in bones:
        bone.matrix_basis = Matrix.Identity(4)
    mesh.update()
    bpy.context.view_layer.update()


def animate(arm, actor, grips, height, class_name):
    scene = bpy.context.scene
    scene.render.fps = 40
    scene.render.fps_base = 1
    data = arm.animation_data_create()
    bones = arm.pose.bones
    bind = np.asarray(vertices(actor))
    edges = np.array([edge.vertices[:] for edge in actor.data.edges])
    lengths = np.linalg.norm(bind[edges[:, 1]] - bind[edges[:, 0]], axis=1)
    nonzero_edges = lengths > 1e-6
    long_edges = lengths > height * .002
    percentile_stretch, maximum_stretch, maximum_growth = {}, {}, {}
    grip_gap = 0.0
    weapon_bone = bones['weapon_R']
    stance = weapon_stance(bones, height)
    for name, seconds in DURATIONS.items():
        action = bpy.data.actions.new(name)
        slot = action.slots.new('OBJECT', arm.name)
        data.action, data.action_slot = action, slot
        action.use_fake_user = True
        frames = round(seconds * scene.render.fps)
        previous = {}
        percentile, maximum, growth = 1.0, 1.0, 0.0
        for step in range(frames + 1):
            scene.frame_set(step + 1)
            angles, offset, pitch, kick = animation_pose(name, step / frames, height, bones)
            for bone in bones:
                bone.rotation_mode = 'QUATERNION'
                bone.location = Vector()
                bone.scale = (1, 1, 1)
                set_delta(bone, angles.get(bone.name, clavicle_pose(bone.name)))
            mover = bones['hips' if name == 'run' else 'root']
            mover.location = mover.bone.matrix_local.to_quaternion().inverted() @ offset
            bpy.context.view_layer.update()
            chest = bones['chest']
            mount = chest.matrix @ chest.bone.matrix_local.inverted()
            grip = mount @ stance + Vector((0, height * .020 * kick, 0))
            rotation = Quaternion(X, math.radians(pitch))
            if name == 'death':
                rotation = bones['root'].matrix.to_quaternion() @ bones['root'].bone.matrix_local.to_quaternion().inverted()
            gap = hold_weapon(arm, grip, rotation, grips)
            if name != 'death':
                grip_gap = max(grip_gap, gap)
            if name == 'death':
                lowest = float(evaluated_points(actor)[:, 2].min())
                root = bones['root']
                root.location -= root.bone.matrix_local.to_quaternion().inverted() @ (UP * lowest)
                bpy.context.view_layer.update()
            if name in ('idle', 'run', 'jump_tuck'):
                expected = rotation @ FORWARD
                assert ((weapon_bone.matrix @ rig.Y_UP).to_quaternion() @ FORWARD).dot(expected) > .999
                if name == 'jump_tuck' and step == frames // 2:
                    knee = bones['thigh.R']
                    assert knee.head.y - knee.tail.y > height * .095
            points = evaluated_points(actor)
            distance = np.linalg.norm(points[edges[:, 1]] - points[edges[:, 0]], axis=1)
            assert np.isfinite(points).all()
            ratios = distance[nonzero_edges] / lengths[nonzero_edges]
            percentile = max(percentile, float(np.quantile(distance[long_edges] / lengths[long_edges], .99)))
            maximum = max(maximum, float(ratios.max()))
            growth = max(growth, float((distance - lengths).max()))
            for bone in bones:
                assert abs((bone.tail - bone.head).length - bone.bone.length) < .003
                if bone.name in previous:
                    bone.rotation_quaternion.make_compatible(previous[bone.name])
                previous[bone.name] = bone.rotation_quaternion.copy()
                bone.keyframe_insert('rotation_quaternion', frame=step + 1, group=bone.name)
                if bone.name in ('root', 'hips', 'weapon_R'):
                    bone.keyframe_insert('location', frame=step + 1, group=bone.name)
        percentile_stretch[name] = round(percentile, 3)
        maximum_stretch[name] = round(maximum, 3)
        maximum_growth[name] = round(growth, 3)
        action.use_frame_range = True
        action.frame_start, action.frame_end = 1, frames + 1
    print(f'Pose verification, 99th-percentile edge ratios: {percentile_stretch}', flush=True)
    print(f'Pose verification, maximum edge ratios: {maximum_stretch}', flush=True)
    print(f'Pose verification, maximum edge growth in HU: {maximum_growth}', flush=True)
    print(f'Maximum grip pose offset: {grip_gap:.2f} HU', flush=True)
    if max(percentile_stretch.values()) > 1.7:
        raise RuntimeError('Skin deformation exceeded the edge stretch budget.')
    if class_name == 'demoman' and max(maximum_stretch[name] for name in ('run', 'jump_tuck')) > 3:
        raise RuntimeError('Demoman run or jump_tuck exceeded the maximum edge stretch budget.')
    arm.animation_data_clear()


def export(path, obj, arm=None):
    rig.activate(obj, (arm,) if arm else ())
    options = dict(filepath=str(path), export_format='GLB', use_selection=True, use_active_scene=True, export_yup=True,
                   export_apply=False, export_skins=True, export_influence_nb=4, export_def_bones=True,
                   export_animations=arm is not None, export_animation_mode='ACTIONS',
                   export_force_sampling=True, export_anim_slide_to_zero=True, export_image_format='WEBP',
                   export_image_quality=100 if arm else 84, export_image_webp_fallback=False, export_tangents=True,
                   export_rest_position_armature=True, export_vertex_color='NONE',
                   export_draco_mesh_compression_enable=False)
    props = bpy.ops.export_scene.gltf.get_rna_type().properties
    required = set(options) - {'export_vertex_color', 'export_draco_mesh_compression_enable'}
    missing = required.difference(props.keys())
    if missing:
        raise RuntimeError(f'Blender glTF exporter is missing options: {sorted(missing)}')
    assert bpy.ops.export_scene.gltf(**{k: v for k, v in options.items() if k in props}) == {'FINISHED'}


def verify_weapon_aim(doc, read, socket):
    parents = {child: i for i, node in enumerate(doc['nodes']) for child in node.get('children', ())}
    chain = [socket]
    while chain[-1] in parents:
        chain.append(parents[chain[-1]])
    local_rest = {i: doc['nodes'][i].get('rotation', (0, 0, 0, 1)) for i in chain}
    for clip in doc['animations']:
        if clip['name'] not in {'idle', 'run', 'jump_tuck'}:
            continue
        frame_time = DURATIONS[clip['name']] / 2
        sampled = local_rest.copy()
        for channel in clip['channels']:
            target = channel['target']
            if target['path'] == 'rotation' and target['node'] in sampled:
                sampler = clip['samplers'][channel['sampler']]
                frame = np.argmin(np.abs(read(sampler['input']).ravel() - frame_time))
                sampled[target['node']] = read(sampler['output'])[frame]
        rotation = Quaternion()
        for node in reversed(chain):
            x, y, z, w = sampled[node]
            rotation @= Quaternion((w, x, y, z)).normalized()
        aim = rotation @ Vector((0, 0, 1))
        if clip['name'] == 'jump_tuck':
            assert aim.y < -.15 and aim.z > .95, (clip['name'], aim)
        else:
            assert aim.z > .9999, (clip['name'], aim)


def verify_glb(path, model, length, atlas_size, arm=None):
    doc, blob, read = rig.read_glb(path)
    material, = doc['materials']
    mesh, = doc['meshes']
    primitive, = mesh['primitives']
    assert sum('mesh' in node for node in doc['nodes']) == 1
    attrs = primitive['attributes']
    assert {'POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0'} <= attrs.keys()
    assert 'TEXCOORD_1' not in attrs
    count = len(read(primitive['indices'])) // 3
    assert count == len(model.data.polygons)
    xyz = read(attrs['POSITION'])
    assert np.isfinite(xyz).all()
    print(f'{path.name}: {count:,} triangles, glTF bounds {xyz.min(0)} to {xyz.max(0)}', flush=True)
    pbr = material['pbrMetallicRoughness']
    references = (pbr['baseColorTexture'], material['normalTexture'], pbr['metallicRoughnessTexture'])
    assert len(doc['images']) == len(doc['textures']) == 3
    for reference in references:
        texture = doc['textures'][reference['index']]
        image = doc['images'][texture['extensions']['EXT_texture_webp']['source']]
        assert 'source' not in texture and image['mimeType'] == 'image/webp'
        view = doc['bufferViews'][image['bufferView']]
        begin = view.get('byteOffset', 0)
        raw = bytes(blob[begin:begin + view['byteLength']])
        decoded = imbuf.load_from_buffer(raw)
        assert tuple(decoded.size) == (atlas_size, atlas_size)
        with decoded.with_buffer() as pixels:
            assert np.asarray(pixels)[:, :, :3].std() > 1
        decoded.free()
    if arm is None:
        assert not doc.get('skins') and not doc.get('animations')
        assert np.isclose(np.ptp(xyz[:, 2]), length, atol=.001)
        assert all(xyz.min(0) < 0) and all(xyz.max(0) > 0)
        return
    assert 7000 <= count <= 16500
    assert np.allclose((xyz[:, 1].min(), xyz[:, 1].max()), (0, length), atol=.001)
    skin, = doc['skins']
    assert sum(node.get('skin') == 0 for node in doc['nodes']) == 1
    joints = {doc['nodes'][i]['name']: i for i in skin['joints']}
    assert len(joints) == 22 and set(joints) == {bone.name for bone in arm.data.bones}
    assert joints['weapon_R'] in doc['nodes'][joints['hand.R']]['children']
    weights = read(attrs['WEIGHTS_0'])
    assert weights.shape[1] == 4 and 'WEIGHTS_1' not in attrs
    assert np.allclose(weights.sum(axis=1), 1, atol=2e-5)
    assert set(clip['name'] for clip in doc['animations']) == DURATIONS.keys()
    for clip in doc['animations']:
        times = [read(sampler['input']) for sampler in clip['samplers']]
        assert min(t.min() for t in times) == 0
        assert abs(max(t.max() for t in times) - DURATIONS[clip['name']]) < 1e-5
    assert 'JOINTS_0' in attrs
    verify_weapon_aim(doc, read, joints['weapon_R'])


def exact_extent(obj, axis, length, floor=False):
    lo, hi = bounds(vertices(obj))
    if floor:
        pivot = (lo + hi) / 2
        pivot.z = lo.z
        shift = Matrix.Translation(-pivot)
    else:
        shift = Matrix.Identity(4)
    obj.data.transform(Matrix.Scale(length / (hi[axis] - lo[axis]), 4) @ shift)


def compose(path, plates, title):
    side = 620
    pad, gap, header, caption = 22, 14, 78, 35
    width = side * 2 + gap + 2 * pad
    height = header + 2 * (side + caption) + gap + pad
    sheet = imbuf.new((width, height))
    labels = ['FRONT IDLE', 'FRONT-LEFT RUN', 'FACE AND HELMET', 'AIRBORNE TUCK']
    with sheet.with_buffer(write=True) as buffer:
        canvas = np.asarray(buffer)[::-1]
        canvas[:] = (17, 24, 29, 255)
        y, x = np.mgrid[0:side, 0:side]
        glow = np.clip(1 - ((x / side - .47) ** 2 * 2 + (y / side - .42) ** 2 * 2), 0, 1)
        background = np.array([21, 31, 40]) + glow[..., None] * np.array([41, 46, 51])
        for index, path_in in enumerate(plates):
            col, row = index % 2, index // 2
            left = pad + col * (side + gap)
            top = header + row * (side + caption + gap)
            plate = imbuf.load(str(path_in))
            with plate.with_buffer() as plate_buffer:
                rgba = np.asarray(plate_buffer)[::-1].astype(np.float32)
                alpha = rgba[..., 3:] / 255
                canvas[top:top + side, left:left + side, :3] = rgba[..., :3] * alpha + background * (1 - alpha)
            plate.free()
            canvas[top + side:top + side + 1, left:left + side, :3] = (88, 107, 117)
    font = Path('/usr/share/fonts/truetype/lato/Lato-Heavy.ttf')
    font_id = blf.load(str(font)) if font.is_file() else 0
    with blf.bind_imbuf(font_id, sheet):
        blf.color(font_id, .89, .93, .93, 1)
        blf.size(font_id, 34)
        blf.position(font_id, pad, height - 52, 0)
        blf.draw_buffer(font_id, title.upper())
        blf.size(font_id, 16)
        for index, label in enumerate(labels):
            x = pad + (index % 2) * (side + gap)
            y = header + (index // 2) * (side + caption + gap) + side + 24
            blf.position(font_id, x, height - y, 0)
            blf.draw_buffer(font_id, label)
    imbuf.write(sheet, filepath=str(path))
    sheet.free()


def render_sheet(path, actor, arm, weapon, height, title, staging):
    scene = bpy.context.scene
    scene.world = bpy.data.worlds.new('Inspection studio')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get('Background').inputs[0].default_value = (.28, .33, .39, 1)
    scene.world.node_tree.nodes.get('Background').inputs[1].default_value = .45
    camera = rig.object_from_data('Inspection camera', bpy.data.cameras.new('Inspection lens'))
    camera.data.type, camera.data.clip_end = 'ORTHO', 10000
    scene.camera = camera
    k = height / 79
    for name, at, power, size, color in [
        ('Key', (-50, -85, 115), 230000, 55, (1, .92, .83)),
        ('Fill', (65, -64, 76), 110000, 70, (.77, .87, 1)),
        ('Rim', (30, 56, 110), 170000, 45, (.84, .91, 1)),
    ]:
        rig.studio_light(name, Vector(at) * k, Vector((0, 0, 46)) * k, power * k * k, size * k, color)
    bpy.ops.mesh.primitive_plane_add(size=500 * k, location=(0, 0, -.10 * k))
    floor = bpy.context.object
    floor.is_shadow_catcher = True
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 5
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = 620
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.use_persistent_data = True
    plates = []
    views = [('idle', 1, (.035, -1, .10), False), ('run', 16, (.77, -1, .17), False),
             ('idle', 1, (.23, -1, .025), True), ('jump_tuck', 17, (.86, -.83, .16), False)]
    for index, (name, frame, view, crop) in enumerate(views):
        rig.set_action(arm, bpy.data.actions[name], frame)
        weapon.matrix_world = arm.matrix_world @ arm.pose.bones['weapon_R'].matrix @ rig.Y_UP
        floor.hide_render = crop or name == 'jump_tuck'
        bpy.context.view_layer.update()
        if crop:
            direction = Vector(view).normalized()
            camera.rotation_euler = direction.to_track_quat('Z', 'Y').to_euler()
            camera.location = Vector((0, -height * .017, height * .798)) + direction * 170
            camera.data.ortho_scale = height * .478
        else:
            points = np.concatenate((evaluated_points(actor), evaluated_points(weapon)))
            rig.fit_camera(camera, view, [Vector(p) for p in points], 1, 1.12)
        plate = staging / f'plate-{index}.png'
        scene.render.filepath = str(plate)
        print(f'Render panel {index + 1}: {name} frame {frame}', flush=True)
        bpy.ops.render.render(write_still=True)
        plates.append(plate)
    compose(path, plates, title)


def new_scene(name):
    scene = bpy.data.scenes.new(name)
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    return scene


def build_low(parts, name, height, budget, atlas_size, extent_axis, extent, actor=False):
    decimate(parts, budget, height, actor)
    low = join_parts(parts, name)
    if actor and not 7000 <= len(low.data.polygons) <= 16500:
        raise RuntimeError(f'Actor simplification produced {len(low.data.polygons):,} triangles outside the 7,000–16,500 budget.')
    unwrap(low, parts, atlas_size)
    bake_atlas(low, parts, atlas_size)
    exact_extent(low, extent_axis, extent, floor=actor)
    return low


def main():
    args = arguments()
    bpy.ops.wm.open_mainfile(filepath=str(args.blend), load_ui=False, use_scripts=False)
    actor_source, weapon_source = select_scenes(args)
    print(f'Blender {bpy.app.version_string}: {actor_source.name} / {weapon_source.name}', flush=True)
    scene = new_scene('HeavySim Stage 3')
    prop_scene = new_scene('HeavySim prop bake')
    for source in (actor_source, weapon_source):
        render_detail(source)
    actor_parts, markers = snapshot(actor_source, scene)
    print(f'Captured {len(actor_parts)} evaluated character parts', flush=True)
    markers = normalize_actor(actor_parts, markers, args.height, args.actor_forward)
    weapon_parts, prop_markers = snapshot(weapon_source, prop_scene)
    print(f'Captured {len(weapon_parts)} evaluated prop parts', flush=True)
    grips = normalize_weapon(weapon_parts, prop_markers, args)
    with tempfile.TemporaryDirectory(prefix='heavysim-stage3-') as directory:
        staging = Path(directory)
        staged = [staging / 'actor' / args.out_actor.name, staging / 'weapon' / args.out_weapon.name,
                  staging / 'sheet' / args.out_sheet.name]
        for path in staged:
            path.parent.mkdir()
        weapon = build_low(weapon_parts, 'LOW_WEAPON', args.height, 2500, 512, 1, args.weapon_length)
        export(staged[1], weapon)
        verify_glb(staged[1], weapon, args.weapon_length, 512)
        bpy.context.window.scene = scene
        actor = build_low(actor_parts, 'LOW_ACTOR', args.height, 11100, 1024, 2, args.height, actor=True)
        class_name = args.class_name.lower()
        arm = fit_armature(actor, markers, args.height, class_name)
        bind_skin(actor, actor_parts, arm, args.height)
        if class_name not in {'scout', 'demoman', 'medic'}:
            curl_digits(actor, actor_parts, arm, grips, args.height)
        preserve_sleeve_volume(actor, actor_parts, arm, grips, args.height)
        actor.data.attributes.remove(actor.data.attributes['stage3_part'])
        weapon.data.attributes.remove(weapon.data.attributes['stage3_part'])
        animate(arm, actor, grips, args.height, class_name)
        rig.set_action(arm, bpy.data.actions['idle'], 1)
        export(staged[0], actor, arm)
        verify_glb(staged[0], actor, args.height, 1024, arm)
        rig.use_exported_atlas(actor, staged[0], staging)
        rig.use_exported_atlas(weapon, staged[1], staging)
        scene.collection.objects.link(weapon)
        render_sheet(staged[2], actor, arm, weapon, args.height, args.class_name, staging)
        for source, dest in zip(staged, (args.out_actor, args.out_weapon, args.out_sheet)):
            dest.parent.mkdir(parents=True, exist_ok=True)
            temp_file = None
            try:
                with tempfile.NamedTemporaryFile(dir=dest.parent, prefix=f'.{dest.name}.', delete=False) as file:
                    temp_file = Path(file.name)
                    file.write(source.read_bytes())
                temp_file.replace(dest)
            finally:
                if temp_file:
                    temp_file.unlink(missing_ok=True)
            print(f'Wrote {dest}', flush=True)


if __name__ == '__main__':
    main()
