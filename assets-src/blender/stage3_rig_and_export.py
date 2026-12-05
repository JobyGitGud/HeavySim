import argparse
import math
import re
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import blf
import bmesh
import bpy
import imbuf
import numpy as np
from bpy_extras.mesh_utils import mesh_linked_uv_islands
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import barycentric_transform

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
CHEST = re.compile(r'\b(backpack|back pack|field pack|medi-?pack|canisters?|tanks?|cylinders?|grenades?|pineapple|chest accessories|reagent|valve|handwheel|ferrule|hose)\b')
HIPS = re.compile(r'\b(belt|waist belt|pouches|pouch|satchels?)\b')
DIGITS = re.compile(r'\b(digit|finger|thumb)\b')
ARM_PART = re.compile(r'\b(arm|forearm|sleeve|gauntlet|wrist|glove|digit|finger|fingerless|thumb|palm|knuckles?|metacarpal|elbow|shoulder guard|shoulder pad|impact guard|reinforcement|dorsal|hand wrap|wrist wrap|cutout rim|linen|biceps)\b')
CHEST_EXCLUDE_ARM = re.compile(r'\b(canister|grenade|pineapple|pouch|pack|tank|bandolier|harness|suspender|sling|belt)\b')
COAT_PANEL = re.compile(r'\b(coat|trench(?:coat)?|skirt|tails?|back vent|front facing|bottom hem|side seam)\b')
COAT_EXCLUDE = re.compile(r'\b(boot|trouser|leg|shin|ankle|sleeve|arm|glove|shoe|sneaker|sock)\b')
LEG_PART = re.compile(r'\b(trousers?|leg|knee|thigh|shin|cargo|shorts?)\b')
FACE = re.compile(r'\b(face|sculpted head|head sculpt|continuous.*head|continuous.*jaw|continuous.*mask|high.resolution.*sculpt|eye rim|goggle|glasses|spectacles|eyepatch)\b')
TRIM_SNAP = re.compile(r'\b(suspender|backpack brace|diagonal.*(?:sling|harness)|shoulder (?:guard|pad|turn|saddle|epaulet)|elbow (?:pad|guard|impact|webbing)|knee (?:pad|strap|guard|cap|armor|webbing)|armor strap keeper|boot strap|brassard|medical cross|short hem facing|henley bound neckline|undershirt tucked collar|button placket|reinforcement|rivet|piping|stitch|welt|pocket|flap|trouser seam|dorsal|press stud|epaulet|y-harness|cutout rim|open stall)\b')
HOST_GARMENT = re.compile(r'\b(jacket|tunic|coat|shirt|henley|vest|sleeve|trouser|suit leg|shorts?|boot shaft|boot upper|glove|gauntlet|seat and continuous gusset|palm|forearm|biceps)\b')
REDESIGN_TRIANGLE_LIMIT = 62000

WEBSITE_FACE = 'continuous high resolution face and neck sculpt'
HAIR = re.compile(r'hair|fore[ -]?lock|hair[ -]?lock', re.I)
HAND = re.compile(r'\b(palm|glove|fingerless|finger|thumb|wrist strap|leather cutout rim)\b')
YOKE = re.compile(r'vest canvas|vest (?:front facing|collar)|collar stitched facing|undershirt')
WEBSITE_TRIANGLE_LIMIT = 42000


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
    crossbar: bool = False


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
        if obj.type == 'EMPTY':
            name = obj.name.lower()
            aliases = {'gripmain': 'grip', 'gripfore': 'support_grip', 'muzzle': 'muzzle'}
            if name.startswith('stage3.'):
                markers[name[7:]] = obj.matrix_world.translation.copy()
            elif name in aliases:
                markers.setdefault(aliases[name], obj.matrix_world.translation.copy())
        collections = ' '.join(collection_names.get(obj.name, ()))
        if obj.type not in {'MESH', 'CURVE', 'SURFACE', 'FONT'} or obj.hide_render:
            continue
        if any(k in obj.name.lower() for k in ('spectacle lens', 'short hem topstitch', 'leg felled seam', 'sleeve topstitch')):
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
    wraps = named_centers(parts, r'^(rear control|forward carry) grip wrap$')
    wraps = {p.name.split()[0]: (p, center) for p, center in wraps}
    crossbar = set(wraps) == {'rear', 'forward'}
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
    if crossbar:
        rotation = Matrix(((-direction.y, direction.x, 0, 0), (-direction.x, -direction.y, 0, 0),
                           (0, 0, 1, 0), (0, 0, 0, 1)))
    else:
        twist = math.atan2(FORWARD.y, FORWARD.x) - math.atan2(direction.y, direction.x)
        rotation = Matrix.Rotation(twist, 4, 'Z')
    long_axis = np.asarray(direction)
    length = float(np.ptp(coords @ long_axis))
    transform = Matrix.Scale(args.weapon_length / length, 4) @ rotation @ Matrix.Translation(-grip)
    for part in parts:
        part.high.matrix_world = transform @ part.high.matrix_world
    def profile(part, center, authored_axis=None):
        center = transform @ center
        if part is None:
            scale = args.height / 79
            return Grip(center, UP.copy(), .85 * scale, 1.2 * scale, 2.5 * scale)
        points = vertices(part.high)
        axis = authored_axis if authored_axis is not None else Vector((0, *np.linalg.eigh(np.cov(points[:, 1:].T))[1][:, -1]))
        if axis.z < 0:
            axis.negate()
        width = UP.cross(axis).normalized() if authored_axis is not None else X
        depth = axis.cross(width)
        widths = [np.ptp(points @ np.asarray(direction)) / 2 for direction in (width, depth, axis)]
        return Grip(center, axis, *widths, crossbar=authored_axis is not None)

    front_grip = supports[0][0] if supports else grips[-1][0] if len(grips) > 1 else None
    if support is None:
        support = grip + direction * length * .20 + UP * (2 * length / args.weapon_length)
    if crossbar:
        profiles = {'R': profile(wraps['rear'][0], grip, FORWARD.copy()),
                    'L': profile(wraps['forward'][0], support, X.copy())}
    else:
        profiles = {'R': profile(grips[0][0] if grips else None, grip), 'L': profile(front_grip, support)}
    return profiles, transform @ front if front is not None else None


def classify(part, height, website):
    lo, hi = bounds(vertices(part.high))
    middle = (lo + hi) / 2
    side = '.L' if middle.x >= 0 else '.R'
    name, collection = part.name, part.collection
    if website and name == WEBSITE_FACE:
        part.region = 'face'
    elif website and HAIR.search(name):
        part.bone = 'head'
    elif website and HAND.search(name) and name.startswith(('right ', 'left ')):
        part.region = 'hand' + side
    elif website and re.search(r'\b(boot upper|boot eyelet|boot tongue|lace end)\b', name):
        part.bone = 'foot' + side
    elif website and re.search(r'\b(undershirt|vest|collar)\b', name):
        part.region = 'torso'
    elif re.search(r'\b(outsole|lug|sole|toe|heel|tread)\b', name) and middle.z < 0.16 * height:
        part.bone = 'foot' + side
    elif re.search(r'\b(boot|lacing|eyelet|welt|calf|ankle|sock|sneaker)\b', name) and middle.z < 0.25 * height:
        part.region = 'boot' + side
    elif not website and HAND.search(name) and name.startswith(('right ', 'left ')) and not CHEST_EXCLUDE_ARM.search(name):
        part.region = 'hand' + side
        part.priority = 2.0
    elif abs(middle.x) > height * .07 and middle.z > height * .28 and not CHEST_EXCLUDE_ARM.search(name) and (
            ARM_PART.search(name) or 'sleeve' in collection or 'gauntlet' in collection or 'hand' in collection
            or re.search(r'\b(cuff|shoulder seam|shoulder felled seam|shoulder topstitch)\b', name)):
        part.region = 'arm' + side
        if DIGITS.search(name) or 'glove' in name or 'gauntlet' in name or (
                'sleeve' in name and hi.z - lo.z > height * .12):
            part.priority = 2.0
        elif re.search(r'\b(shoulder guard|elbow|pad|guard)\b', name):
            part.priority = 1.6
    elif COAT_PANEL.search(name) and lo.z < height * .44 and not COAT_EXCLUDE.search(name) and not COAT_EXCLUDE.search(collection):
        part.region = 'coat'
    elif HIPS.search(name) and not LEG_PART.search(name):
        part.bone = 'hips'
    elif re.search(r'\b(harness|suspender|sling|bandolier|strap)\b', name) and hi.z > height * 0.50 and not HEAD.search(name) and not HEAD.search(collection):
        part.region = 'torso'
    elif CHEST.search(name) or ('canister pack' in collection) or ('medi-pack' in collection):
        part.bone = 'chest'
    elif not re.search(r'\b(neck|collar|cowl)\b', name) and (
            HEAD.search(name) or (middle.z > 0.84 * height and HEAD.search(collection))):
        part.bone, part.priority = 'head', 3.2 if FACE.search(name) else 1.8
    elif 'shoulder tab' in name or 'shoulder brass' in name:
        part.region = 'shoulder' + side
    elif 'epaulet' in name:
        part.region = 'torso'
    elif LEG_PART.search(name) and hi.z < .58 * height and (
            abs(middle.x) > height * .035 or (middle.z < .45 * height and abs(middle.x) > height * .008)):
        part.region = 'leg' + side
    elif re.search(r'\b(tunic|torso|shirt|coat|vest|harness|strap|lapel|placket|collar|skirt|jacket|suspender|sling)\b', name) and hi.z > height * 0.50:
        part.region = 'torso'


def redesign_triangle_floor(part):
    name = part.name
    if re.search(r'\b(eyepatch|eye rim|goggle|ocular|glasses|spectacles|lens)\b', name) and part.triangles >= 100:
        return 220
    if part.bone == 'head' and part.triangles >= 60 and not re.search(r'\b(rivet|stud|button)\b', name):
        return max(140, min(part.triangles, 1200) if re.search(r'\b(beanie|mustache|beard|hair|stubble|ballcap|twill cap|helmet)\b', name) else 140)
    if re.search(r'\b(dog tag|ball chain|neck chain|tag chain)\b', name) and part.triangles >= 60:
        return 60
    if re.search(r'\b(henley button|button placket|henley bound neckline|medical cross|knee armor webbing)\b', name):
        return part.triangles
    if re.search(r'\b(inset charcoal fabric|undershirt tucked collar)\b', name) and part.triangles >= 100:
        return min(part.triangles, 1000)
    if re.search(r'\b(canister|rivet|stitch|piping|seam|welt|edging|impressed|keeper|strap|loop|stud|button)\b', name):
        return 0
    if re.search(r'\b(continuous.*(?:head|jaw|mask|face)|sculpted head|head sculpt|high.resolution.*sculpt)\b', name) and part.triangles >= 1000:
        return 4200
    if re.search(r'\b(draped henley body)\b', name) and part.triangles >= 1500:
        return 5500
    if re.search(r'\b(beanie|mustache|beard|hair|stubble|ballcap|twill cap|brassard)\b', name) and part.triangles >= 400:
        return 1200
    if re.search(r'\b(linen)\b', name) and part.triangles >= 500:
        return 1900
    if re.search(r'\b(glove|gauntlet|biceps|extensor|short sleeve|sleeve rolls)\b', name) and part.triangles >= 300:
        return 1100
    if re.search(r'\b(shoulder guard|elbow impact guard|knee.*(?:pad|cap|guard|webbing)|helmet|short hem|collar|placket|v-neck|undershirt|hip pouch|backpack brace)\b', name) and part.triangles >= 80:
        return 460
    if re.search(r'\b(shorts?)\b', name) and part.triangles >= 1500:
        return 5600
    if re.search(r'\b(trouser|suit leg|coat and split tail|ivory sleeve)\b', name) and part.triangles >= 1500:
        return 1600
    if re.search(r'\b(sleeve|jacket|tunic|coat|vest|waistcoat|roll lapel|boot shaft|boot upper)\b', name) and part.triangles >= 1200:
        return 1000
    return 0


def website_triangle_floor(part):
    if part.region == 'face':
        return 5200
    if HAIR.search(part.name):
        return 4600 if 'chestnut' in part.name else part.triangles
    if part.bone == 'head':
        return 140
    if part.region.startswith('hand'):
        if 'fingerless glove' in part.name:
            return 1100
        if 'palm with' in part.name:
            return 380
        if HAND.search(part.name) and DIGITS.search(part.name):
            return 130
        return 100
    if 'collar' in part.name or 'undershirt' in part.name:
        return 650
    if 'vest canvas' in part.name or 'short sleeve' in part.name:
        return 1100
    if 'brachioradialis' in part.name or 'cargo trouser' in part.name:
        return 850
    return 0


def subdivide_long_edges(obj, max_length, fix_normals=False):
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    for _ in range(3):
        long_edges = [edge for edge in bm.edges if edge.calc_length() > max_length]
        if not long_edges:
            break
        bmesh.ops.subdivide_edges(bm, edges=long_edges, cuts=1, use_grid_fill=False)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
    if fix_normals:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def decimate(parts, budget, height, actor, website=False):
    for part in parts:
        if actor:
            classify(part, height, website)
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
        if website:
            target = min(part.triangles, max(target, website_triangle_floor(part)))
        elif actor:
            target = min(part.triangles, max(target, redesign_triangle_floor(part)))
        if not actor and (part.name.startswith('one of six hollow gunmetal barrels') or re.search(r'\b(cyan emitter|emitter rim|emitter bell|emitter optic|field isolator)\b', part.name)):
            target = part.triangles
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
    if actor and not website:
        for part in parts:
            if re.search(r'\b(sleeve|jacket|tunic|coat|vest|trouser|suit leg|shorts?|glove|gauntlet|biceps|forearm|knee.*webbing)\b', part.name) and not re.search(r'\b(cuff|edging|welt|stitch|piping|hem|facing)\b', part.name):
                fix_normals = bool(re.search(r'\b(trouser|suit leg|sleeve|jacket|tunic|coat|vest|biceps)\b', part.name))
                step = height * (.022 if ('biceps' in part.name or 'short sleeve' in part.name or 'webbing' in part.name) else .038)
                subdivide_long_edges(part.low, step, fix_normals=fix_normals)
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


def unwrap(low, parts, size, website=False):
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
    portrait_parts = {i for i, part in enumerate(parts)
                      if part.region == 'face' or (
                          part.bone == 'head' and (website or FACE.search(part.name)))}
    goal, minimum, maximum = (.26, .24, .28) if website else (.223, .20, .25)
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
            face_scale = 1.25 if website and parts[index].region == 'face' else (1.45 if not website and FACE.search(parts[index].name) else 1)
            portrait_islands.append((face_loops[faces].ravel(), face_scale))
    packed = uv
    for _ in range((10 if website else 4) if portrait_area else 1):
        layout = uv.copy()
        for loops, scale in portrait_islands:
            layout[loops] = uv[loops][0] + (uv[loops] - uv[loops][0]) * (face_factor * scale)
        mesh.uv_layers['BakeUV'].uv.foreach_set('vector', layout.astype(np.float32).ravel())
        rig.pack_uv(2 / size, 'AABB')
        packed = np.array([item.vector[:] for item in mesh.uv_layers['BakeUV'].uv])
        coverage = triangle_area(packed)[portrait].sum()
        if not portrait_area or minimum <= coverage <= maximum:
            break
        face_factor *= np.clip(goal / max(coverage, .005), .67, 1.5)
    uv = packed
    overlap = rig.overlapping_uv_faces(uv[face_loops])
    if overlap:
        for i, face_idx in enumerate(overlap):
            uv[face_loops[face_idx]] += [2 + i % 16, 2 + i // 16]
        mesh.uv_layers['BakeUV'].uv.foreach_set('vector', uv.astype(np.float32).ravel())
        rig.pack_uv(2 / size, 'AABB')
        uv = np.array([item.vector[:] for item in mesh.uv_layers['BakeUV'].uv])
        overlap = rig.overlapping_uv_faces(uv[face_loops])
    if portrait_area:
        coverage = triangle_area(uv)[portrait].sum()
        print(f'{low.name}: portrait UV coverage {coverage:.2%} of the atlas', flush=True)
        if website and not minimum <= coverage <= maximum:
            raise RuntimeError(f'Portrait UV coverage {coverage:.2%} is outside {minimum:.0%}–{maximum:.0%}.')
    if uv.min() < -1e-6 or uv.max() > 1.000001 or len(overlap) > 12:
        raise RuntimeError(f'{low.name}: BakeUV has {len(overlap)} overlaps, bounds {uv.min():.6f} to {uv.max():.6f}.')


def compact_bake_sources(objects):
    standalone = [obj for obj in objects if len(obj.data.uv_layers) > 1]
    objects = [obj for obj in objects if len(obj.data.uv_layers) <= 1]
    if not objects:
        return standalone
    materials = {material for obj in objects for material in obj.data.materials if material}
    trees = [mat.node_tree for mat in materials if mat.node_tree]
    if any(node.type == 'GROUP' or (
            node.type == 'TEX_COORD' and any(node.outputs[key].is_linked for key in ('Normal', 'Reflection')))
            for tree in trees for node in tree.nodes):
        return standalone + objects
    copied = {}
    coordinates = {'Generated': 'stage3_generated', 'Object': 'stage3_object_position'}
    for material in materials:
        copy = material.copy()
        tree = copy.node_tree
        if tree:
            for node in tuple(tree.nodes):
                if node.type == 'UVMAP':
                    node.uv_map = 'Stage3SourceUV'
                    continue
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
    return standalone + [source]


def grade_face_albedo(part):
    for slot in part.high.material_slots:
        material = slot.material.copy()
        slot.material = material
        tree = material.node_tree
        color = next(node for node in tree.nodes if node.type == 'BSDF_PRINCIPLED').inputs['Base Color']
        grade = tree.nodes.new('ShaderNodeVectorMath')
        grade.operation = 'MULTIPLY_ADD'
        gain = np.array((1.02, .96, .90))
        grade.inputs[1].default_value = gain * 1.15
        grade.inputs[2].default_value = gain * (-.15 * .26)
        tree.links.new(color.links[0].from_socket, grade.inputs[0])
        tree.links.new(grade.outputs['Vector'], color)


def inpaint_baked_misses(image, kind):
    width, height = image.size
    pixels = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    rgba = pixels.reshape(height, width, 4)
    hit = rgba[:, :, 3] > 0.5
    if hit.all() or not hit.any():
        rgba[:, :, 3] = 1.0
        image.pixels.foreach_set(rgba.ravel())
        return
    if kind == 'NORMAL':
        bad = (~hit) | (rgba[:, :, 2] < 0.62)
        rgba[bad, 0] = 0.5
        rgba[bad, 1] = 0.5
        rgba[bad, 2] = 1.0
        rgba[:, :, 3] = 1.0
        image.pixels.foreach_set(rgba.ravel())
        return
    rgb = rgba[:, :, :3].copy()
    valid = hit.copy()
    for _ in range(12):
        missing = ~valid
        if not missing.any():
            break
        acc = np.zeros_like(rgb)
        cnt = np.zeros((height, width, 1), dtype=np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
            shifted_v = np.roll(np.roll(valid, dy, axis=0), dx, axis=1)
            shifted_c = np.roll(np.roll(rgb, dy, axis=0), dx, axis=1)
            if dy > 0:
                shifted_v[:dy, :] = False
            elif dy < 0:
                shifted_v[dy:, :] = False
            if dx > 0:
                shifted_v[:, :dx] = False
            elif dx < 0:
                shifted_v[:, dx:] = False
            mask = shifted_v[:, :, None]
            acc += np.where(mask, shifted_c, 0.0)
            cnt += mask.astype(np.float32)
        fill = missing & (cnt[:, :, 0] > 0)
        if not fill.any():
            break
        rgb[fill] = acc[fill] / cnt[fill]
        valid[fill] = True
    rgba[:, :, :3] = rgb
    rgba[:, :, 3] = 1.0
    image.pixels.foreach_set(rgba.ravel())


def bake_atlas(low, parts, size, website=False):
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
    extent = np.ptp(coords, axis=0).max()
    if website:
        extent = np.ptp(np.concatenate((coords, part_points(parts))), axis=0).max()
    cage_extrusion = extent * .0112
    ray_distance = extent * .04
    span = extent + 2 * (cage_extrusion + ray_distance) if website else extent * 1.6
    offsets = np.asarray([(i % 8 * span, i // 8 % 8 * span, i // 64 * span) for i in range(len(parts))])
    mesh.vertices.foreach_set('co', (coords + offsets[indices]).astype(np.float32).ravel())
    mesh.update()
    for part, offset in zip(parts, offsets):
        if not website:
            for slot in part.high.material_slots:
                mat = slot.material
                if mat and mat.node_tree and any(k in mat.name.lower() for k in ('cyan emitter', 'translucent cyan', 'powered cyan', 'coolant light')):
                    flat = mat.copy()
                    slot.material = flat
                    tree = flat.node_tree
                    tree.nodes.clear()
                    bs = tree.nodes.new('ShaderNodeBsdfPrincipled')
                    bs.inputs['Base Color'].default_value = (0.04, 0.78, 0.96, 1.0)
                    bs.inputs['Roughness'].default_value = 0.24
                    out = tree.nodes.new('ShaderNodeOutputMaterial')
                    tree.links.new(bs.outputs['BSDF'], out.inputs['Surface'])
                elif 'henley button' in part.name and mat and mat.node_tree:
                    flat = mat.copy()
                    slot.material = flat
                    tree = flat.node_tree
                    tree.nodes.clear()
                    bs = tree.nodes.new('ShaderNodeBsdfPrincipled')
                    bs.inputs['Base Color'].default_value = (0.015, 0.038, 0.085, 1.0)
                    bs.inputs['Roughness'].default_value = 0.55
                    out = tree.nodes.new('ShaderNodeOutputMaterial')
                    tree.links.new(bs.outputs['BSDF'], out.inputs['Surface'])
                elif ('henley bound neckline' in part.name or 'button placket' in part.name) and mat and mat.node_tree:
                    flat = mat.copy()
                    slot.material = flat
                    tree = flat.node_tree
                    tree.nodes.clear()
                    bs = tree.nodes.new('ShaderNodeBsdfPrincipled')
                    bs.inputs['Base Color'].default_value = (0.028, 0.082, 0.190, 1.0)
                    bs.inputs['Roughness'].default_value = 0.78
                    out = tree.nodes.new('ShaderNodeOutputMaterial')
                    tree.links.new(bs.outputs['BSDF'], out.inputs['Surface'])
                elif 'doubled short hem facing' in part.name and mat and mat.node_tree:
                    flat = mat.copy()
                    slot.material = flat
                    tree = flat.node_tree
                    tree.nodes.clear()
                    bs = tree.nodes.new('ShaderNodeBsdfPrincipled')
                    bs.inputs['Base Color'].default_value = (0.068, 0.084, 0.110, 1.0)
                    bs.inputs['Roughness'].default_value = 0.85
                    out = tree.nodes.new('ShaderNodeOutputMaterial')
                    tree.links.new(bs.outputs['BSDF'], out.inputs['Surface'])
                elif 'medical cross' in part.name and mat and mat.node_tree:
                    flat = mat.copy()
                    slot.material = flat
                    tree = flat.node_tree
                    tree.nodes.clear()
                    bs = tree.nodes.new('ShaderNodeBsdfPrincipled')
                    bs.inputs['Base Color'].default_value = (0.88, 0.87, 0.84, 1.0)
                    bs.inputs['Roughness'].default_value = 0.72
                    out = tree.nodes.new('ShaderNodeOutputMaterial')
                    tree.links.new(bs.outputs['BSDF'], out.inputs['Surface'])
        if website and part.region == 'face':
            grade_face_albedo(part)
        if website and HAIR.search(part.name) and 'forelock' in part.name:
            attr = part.high.data.color_attributes.get('Swept lock recesses')
            if attr:
                colors = np.empty(len(attr.data) * 4, dtype=np.float32)
                attr.data.foreach_get('color', colors)
                colors[3::4] = 0
                attr.data.foreach_set('color', colors)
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
        linear_albedo = website and kind == 'DIFFUSE'
        use_alpha_fill = not website
        image = bpy.data.images.new(low.name + ' · ' + channel, resolution, resolution,
                                    alpha=use_alpha_fill, float_buffer=linear_albedo, is_data=kind != 'DIFFUSE')
        if linear_albedo:
            image.colorspace_settings.name = 'Linear Rec.709'
        if use_alpha_fill:
            image.pixels.foreach_set(np.zeros(resolution * resolution * 4, dtype=np.float32))
        node.image = image
        bpy.ops.object.bake(type=kind, pass_filter={'COLOR'} if kind == 'DIFFUSE' else set(),
                            use_selected_to_active=True, normal_space='TANGENT', use_clear=not use_alpha_fill,
                            margin=(2 if website else 6) * sampling, margin_type='EXTEND', cage_extrusion=cage_extrusion,
                            max_ray_distance=ray_distance, uv_layer='BakeUV')
        if use_alpha_fill:
            inpaint_baked_misses(image, kind)
        if sampling > 1:
            samples = np.empty(resolution * resolution * 4, dtype=np.float32)
            image.pixels.foreach_get(samples)
            filtered = samples.reshape(size, sampling, size, sampling, 4).mean(axis=(1, 3))
            filtered_image = bpy.data.images.new(image.name + ' · filtered', size, size, alpha=False)
            if linear_albedo:
                filtered_image.colorspace_settings.name = 'sRGB'
                linear = filtered[:, :, :3].clip(min=0)
                filtered[:, :, :3] = np.where(linear <= .0031308, 12.92 * linear,
                                              1.055 * linear ** (1 / 2.4) - .055)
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
    if website:
        hair = target.copy()
        hair.name = low.name + ' · matte hair'
        hair.node_tree.nodes.get('Principled BSDF').inputs['Specular IOR Level'].default_value = .04
        mesh.materials.append(hair)
        for face in mesh.polygons:
            if HAIR.search(parts[indices[face.vertices[0]]].name):
                face.material_index = 1
    mesh.vertices.foreach_set('co', coords.astype(np.float32).ravel())
    mesh.update()
    for uv in list(mesh.uv_layers):
        if uv.name != 'BakeUV':
            mesh.uv_layers.remove(uv)
    bpy.context.view_layer.layer_collection.children[high_collection.name].exclude = True
    return low


def fit_armature(actor, markers, height, class_name, website=False):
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
        if website:
            arms[side][2:] = [limb('wrist', .876, -.014, .531),
                             limb('palm', .941, -.014, .480)]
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


def wrist_position(vertex, hand):
    return (vertex - hand.head_local).dot((hand.tail_local - hand.head_local).normalized())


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


def weights_for(vertex, part, arm, height, website=False):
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
    sleeve_cap = 'tailored short sleeve' in part.name
    if website and x > 0 and (YOKE.search(part.name) or sleeve_cap):
        shoulder = bones['upper_arm' + side].head_local
        yoke = (blend_at(z, height * .748, height * .051)
                * blend_at(abs(x), abs(shoulder.x) * .64, height * .057))
        if sleeve_cap:
            yoke = max(yoke, blend_at(x, abs(shoulder.x) * 1.07, height * .053))
        return mix_weights(torso, arm_weights(vertex, side, bones, torso, height), yoke)
    if region == 'face':
        skull = blend_at(z, height * .853, height * .027)
        return {'head': skull, 'neck': 1 - skull}
    if region.startswith('hand'):
        return {'hand' + side: 1.0}
    if region.startswith(('arm', 'shoulder')):
        w = arm_weights(vertex, side, bones, torso, height)
        if not website and ('tailored short sleeve' in part.name or 'sleeve rolls' in part.name):
            w['upper_arm' + side] = w.get('upper_arm' + side, 0) + w.pop('forearm' + side, 0) + w.pop('hand' + side, 0)
        return w
    if region.startswith(('leg', 'boot')):
        return leg_weights(z, side, bones, height)
    if region == 'coat':
        if not website and 'coat and split tail' in part.name:
            seat = blend_at(z, bones['thigh.L'].head_local.z - height * .018, height * .057)
            side_l = blend_at(x, 0, height * .048)
            legs = {'hips': seat, 'thigh.L': (1 - seat) * side_l, 'thigh.R': (1 - seat) * (1 - side_l)}
            return mix_weights(torso, legs, 1 - blend_at(z, height * .475, height * .045))
        hip = bones['hips'].head_local
        drape = 1 - blend_at(z, hip.z - height * .064, height * .071)
        knee = .45 + .55 * blend_at(z, height * .245, height * .082)
        if 'tunic' in part.name:
            follow = drape * (.24 * knee + .06)
        else:
            follow = drape * (.84 * knee + .14)
        left = follow * blend_at(x, height * .018, height * .036)
        right = follow * blend_at(-x, height * .018, height * .036)
        return {
            **{bone: value * (1 - left - right) for bone, value in torso.items()},
            'thigh.L': left, 'thigh.R': right,
        }
    if region == 'torso':
        if not website and re.search(r'\b(collar|lapel)\b', part.name):
            return {'hips': 1 - spine, 'spine': spine * (1 - chest), 'chest': spine * chest}
        return torso
    if not website and LEG_PART.search(part.name) and not COAT_PANEL.search(part.name):
        legs = mix_weights(leg_weights(z, '.R', bones, height), leg_weights(z, '.L', bones, height),
                           blend_at(x, 0, height * .048))
        return mix_weights(torso, legs, 1 - blend_at(z, height * .495, height * .045))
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


def attachment_surface(part):
    name = part.name
    if part.region.startswith('hand'):
        if 'open stall' in name:
            return name.split(' beveled open stall')[0] + ' with rounded pad'
        if 'cutout rim' in name:
            return name.split()[0] + ' fitted fingerless glove'
        if 'palm with' not in name:
            return name.split()[0] + ' palm with broad knuckle base'
    if 'undershirt folded collar' in name:
        return 'charcoal undershirt body'
    if 'vest collar' in name or 'collar stitched facing' in name:
        return 'vest canvas main sewn shell'
    if re.search(r'breast pocket|pocket pleat|vest placket button|vest front facing|vest bottom hem', name):
        return 'vest canvas main sewn shell'
    if re.search(r'cargo pocket|cargo flap|trouser seam', name):
        return 'cargo trouser leg and sculpted folds'
    if re.search(r'lac(e|ing)|boot eyelet', name) and 'boot upper' not in name:
        return 'laced leather boot upper with forward toe'
    if 'buckle' in name and 'chest' not in name:
        return 'heavy leather belt'
    if re.search(r'bandolier welt|cartridge|chest buckle', name):
        return 'continuous cross-body bandolier strap'
    return None


def skin_attachments(actor, parts, part_ids, height):
    points = vertices(actor)
    coordinates = points.tolist()
    faces = np.array([face.vertices[:] for face in actor.data.polygons])
    face_parts = part_ids[faces[:, 0]]
    names = [attachment_surface(part) for part in parts]
    surfaces = {}
    for name in set(names) - {None}:
        hosts = [i for i, part in enumerate(parts) if part.name.split('.')[0] == name]
        if hosts:
            triangles = faces[np.isin(face_parts, hosts)]
            surfaces[name] = triangles, BVHTree.FromPolygons(coordinates, triangles.tolist(), all_triangles=True)
    basis = (X, Vector((0, 1, 0)), UP)
    attached, faces, barycentric, distances = [], [], [], []
    for part_id, name in enumerate(names):
        if name not in surfaces:
            continue
        triangles, surface = surfaces[name]
        for vertex in np.flatnonzero(part_ids == part_id):
            nearest, _, face, distance = surface.find_nearest(points[vertex], height * .012)
            if nearest is None:
                continue
            triangle = triangles[face]
            axes = [Vector(points[j]) for j in triangle]
            weights = barycentric_transform(nearest, *axes, *basis)
            attached.append(vertex)
            faces.append(triangle)
            barycentric.append(weights[:])
            distances.append(distance)
    return np.array(attached), np.array(faces), np.array(barycentric), np.array(distances)


def attachment_distances(points, attached, triangles, barycentric):
    surface = np.einsum('ijk,ij->ik', points[triangles], barycentric)
    return np.linalg.norm(points[attached] - surface, axis=1)


def seat_vest_armholes(actor, parts, indices, weights, arm, height):
    points = vertices(actor)
    coordinates = points.tolist()
    faces = np.array([face.vertices[:] for face in actor.data.polygons])
    vest = np.isin(indices, [i for i, part in enumerate(parts) if part.name == 'vest canvas main sewn shell'])
    undershirt = np.isin(indices, [i for i, part in enumerate(parts) if part.name == 'charcoal undershirt body'])
    vest_triangles = faces[np.isin(indices[faces[:, 0]], [i for i, p in enumerate(parts) if p.name == 'vest canvas main sewn shell'])]
    vest_surface = BVHTree.FromPolygons(coordinates, vest_triangles.tolist(), all_triangles=True)
    torso_core = Vector((0.0, 0.0, height * .64))
    for index in np.flatnonzero(undershirt & (np.abs(points[:, 0]) > height * .068) & (points[:, 2] > height * .62)):
        point = Vector(points[index])
        side_fade = blend_at(abs(point.x), height * .068, height * .022)
        inward = torso_core - point
        if inward.length > 1e-6:
            actor.data.vertices[index].co = point + inward.normalized() * (height * .038 * side_fade)
    for side, sign in (('.R', -1), ('.L', 1)):
        sleeves = [i for i, part in enumerate(parts)
                   if part.name.startswith('tailored short sleeve') and part.region == 'arm' + side]
        triangles = faces[np.isin(indices[faces[:, 0]], sleeves)]
        surface = BVHTree.FromPolygons(coordinates, triangles.tolist(), all_triangles=True)
        shoulder = abs(arm.data.bones['upper_arm' + side].head_local.x)
        rim = vest & (sign * points[:, 0] > shoulder * .82) & (points[:, 2] > height * .70)
        for index in (np.flatnonzero(rim) if side == '.L' else ()):
            point = Vector(points[index])
            nearest, _, face, distance = surface.find_nearest(point, height * .055)
            if nearest is None:
                continue
            triangle = triangles[face]
            barycentric = barycentric_transform(nearest, *(Vector(points[j]) for j in triangle),
                                                X, Vector((0, 1, 0)), UP)
            outer = blend_at(sign * point.x, shoulder * .84, shoulder * .12)
            proximity = 1 - blend_at(distance, height * .040, height * .022)
            amount = min(1.0, proximity * outer)
            sleeve_weights = np.asarray(barycentric) @ weights[triangle]
            weights[index] += amount * (sleeve_weights.clip(min=0) - weights[index])
            offset = point - nearest
            gap = offset.length
            clearance = height * .0024
            if gap > clearance:
                seat = blend_at(sign * point.x, shoulder * .86, shoulder * .10) * proximity
                actor.data.vertices[index].co = nearest + offset * (clearance / gap) * seat + offset * (1 - seat)
        sleeve_mask = np.isin(indices, sleeves)
        for index in np.flatnonzero(sleeve_mask & (sign * points[:, 0] < height * .172) & (points[:, 2] > height * .63)):
            point = Vector(points[index])
            nearest, _, face, _ = vest_surface.find_nearest(point, height * .060)
            if nearest is None:
                continue
            inner = 1 - blend_at(sign * point.x, height * .152, height * .020)
            triangle = vest_triangles[face]
            barycentric = barycentric_transform(nearest, *(Vector(points[j]) for j in triangle),
                                                X, Vector((0, 1, 0)), UP)
            vest_weights = np.asarray(barycentric) @ weights[triangle]
            weights[index] += inner * (vest_weights.clip(min=0) - weights[index])
            inward = torso_core - point
            if inward.length > 1e-6:
                actor.data.vertices[index].co = point + inward.normalized() * (height * .018 * inner)
    actor.data.update()


def trim_group(part, part_points, height):
    if part.region.startswith(('arm.', 'shoulder.')):
        return 'arm' + part.region[-2:]
    if part.region.startswith('leg.'):
        return 'leg' + part.region[-2:]
    if part.region.startswith('boot.'):
        return 'boot' + part.region[-2:]
    if part.region in {'torso', 'coat'}:
        return 'torso'
    lo, hi = bounds(part_points)
    middle = (lo + hi) / 2
    side = '.L' if middle.x >= 0 else '.R'
    if re.search(r'\b(boot|sole|welt|lacing|eyelet|sock|sneaker)\b', part.name) and middle.z < 0.28 * height:
        return 'boot' + side
    if re.search(r'\b(trouser|leg|knee|thigh|shin|cargo|shorts?|map pocket)\b', part.name) or (
            re.search(r'\b(pocket|flap)\b', part.name) and middle.z < 0.44 * height):
        return 'leg' + side
    if re.search(r'\b(sleeve|elbow|shoulder guard|shoulder pad|glove|gauntlet|dorsal|wrist|arm)\b', part.name):
        return 'arm' + side
    return 'torso'


def snap_surface_trims(actor, parts, indices, weights, arm, height):
    points = vertices(actor)
    coordinates = points.tolist()
    faces = np.array([face.vertices[:] for face in actor.data.polygons])
    face_parts = indices[faces[:, 0]]
    surfaces = {}
    groups_by_part = [
        trim_group(part, points[indices == i], height)
        for i, part in enumerate(parts)
    ]
    for group in set(groups_by_part):
        host_ids = [
            i for i, part in enumerate(parts)
            if HOST_GARMENT.search(part.name) and not TRIM_SNAP.search(part.name)
            and (
                groups_by_part[i] == group
                or (group.startswith('leg.') and re.search(r'\b(trouser|shorts?|suit leg)\b', part.name))
            )
        ]
        if not host_ids:
            continue
        host_triangles = faces[np.isin(face_parts, host_ids)]
        if len(host_triangles):
            surfaces[group] = (
                host_triangles,
                BVHTree.FromPolygons(coordinates, host_triangles.tolist(), all_triangles=True),
            )
    basis = (X, Vector((0, 1, 0)), UP)
    for part_id, part in enumerate(parts):
        if part.bone in {'head', 'foot.L', 'foot.R'} or not TRIM_SNAP.search(part.name):
            continue
        if 'belt' in part.name and 'keeper' not in part.name and 'strap' not in part.name:
            continue
        group = groups_by_part[part_id]
        if group not in surfaces:
            continue
        host_triangles, surface = surfaces[group]
        verts = np.flatnonzero(indices == part_id)
        if re.search(r'\b(knee cap|knee guard padded backing)\b', part.name) and len(verts):
            side = '.L' if points[verts, 0].mean() >= 0 else '.R'
            knee_bone = arm.data.bones['shin' + side]
            axis = (knee_bone.tail_local - knee_bone.head_local).normalized()
            shin_idx = actor.vertex_groups['shin' + side].index
            thigh_idx = actor.vertex_groups['thigh' + side].index
            rigid = np.zeros(weights.shape[1])
            rigid[shin_idx] = 0.65
            rigid[thigh_idx] = 0.35
            for vertex in verts:
                weights[vertex] = rigid
                co = actor.data.vertices[vertex].co
                proj = knee_bone.head_local + axis * (co - knee_bone.head_local).dot(axis)
                radial = co - proj
                if radial.length > 1e-5:
                    actor.data.vertices[vertex].co = co + radial.normalized() * (height * .0042)
            continue
        for vertex in verts:
            nearest, normal, face, distance = surface.find_nearest(points[vertex], height * .065)
            if nearest is None:
                continue
            triangle = host_triangles[face]
            axes = [Vector(points[j]) for j in triangle]
            bary = np.asarray(barycentric_transform(nearest, *axes, *basis))
            sw = (bary @ weights[triangle]).clip(min=0)
            total = sw.sum()
            if total > 1e-5:
                weights[vertex] = sw / total
            if ('suspender' in part.name or 'epaulet' in part.name) and distance > height * .005 and points[vertex, 2] > height * .76:
                offset = Vector(points[vertex]) - nearest
                if offset.length > 1e-6:
                    actor.data.vertices[vertex].co = nearest + offset.normalized() * (height * .004)
            elif re.search(r'\b(knee.*webbing|armor strap keeper)\b', part.name):
                co = actor.data.vertices[vertex].co
                side = '.L' if co.x >= 0 else '.R'
                knee_bone = arm.data.bones['shin' + side]
                axis = (knee_bone.tail_local - knee_bone.head_local).normalized()
                proj = knee_bone.head_local + axis * (co - knee_bone.head_local).dot(axis)
                radial = co - proj
                if radial.length > 1e-5:
                    actor.data.vertices[vertex].co = co + radial.normalized() * (height * .0042)
            elif 'backpack brace' in part.name:
                out = normal.normalized() if normal.length > 1e-6 else (Vector(points[vertex]) - nearest).normalized()
                actor.data.vertices[vertex].co = Vector(points[vertex]) + out * (height * .0055)
            elif 'brassard' in part.name or 'medical cross' in part.name:
                co = actor.data.vertices[vertex].co
                side = '.L' if co.x >= 0 else '.R'
                arm_bone = arm.data.bones['upper_arm' + side]
                axis = (arm_bone.tail_local - arm_bone.head_local).normalized()
                proj = arm_bone.head_local + axis * (co - arm_bone.head_local).dot(axis)
                radial = co - proj
                if radial.length > 1e-5:
                    lift = height * (.0032 if 'medical cross' in part.name else .0022)
                    actor.data.vertices[vertex].co = co + radial.normalized() * lift
    actor.data.update()


def bind_skin(actor, parts, arm, height, website=False):
    actor.vertex_groups.clear()
    groups = {bone.name: actor.vertex_groups.new(name=bone.name) for bone in arm.data.bones}
    indices = np.array([item.value for item in actor.data.attributes['stage3_part'].data])
    weights = np.zeros((len(indices), len(groups)))
    for vertex in actor.data.vertices:
        part = parts[indices[vertex.index]]
        for bone, value in weights_for(vertex.co, part, arm, height, website).items():
            weights[vertex.index, groups[bone].index] = value
    flexible = np.array([not parts[index].bone for index in indices])
    smooth_skin_weights(actor.data, weights, flexible, height)
    attachments = None
    if not website:
        for vertex in actor.data.vertices:
            part = parts[indices[vertex.index]]
            if not (part.region.startswith('hand') or 'forearm' in part.name or 'wrist' in part.name or 'linen' in part.name):
                continue
            side = part.region[-2:] if part.region.endswith(('.L', '.R')) else ('.L' if vertex.co.x >= 0 else '.R')
            hand = arm.data.bones['hand' + side]
            palm = blend_at(wrist_position(vertex.co, hand), -height * .025, height * .055)
            hand_group = groups[hand.name].index
            forearm_group = groups['forearm' + side].index
            total = weights[vertex.index, hand_group] + weights[vertex.index, forearm_group]
            if total > 1e-5:
                weights[vertex.index, hand_group] = total * palm
                weights[vertex.index, forearm_group] = total * (1 - palm)
        snap_surface_trims(actor, parts, indices, weights, arm, height)
    if website:
        seat_vest_armholes(actor, parts, indices, weights, arm, height)
        for vertex in actor.data.vertices:
            part = parts[indices[vertex.index]]
            if not (part.region.startswith('hand') or 'brachioradialis' in part.name):
                continue
            side = part.region[-2:]
            hand = arm.data.bones['hand' + side]
            palm = blend_at(wrist_position(vertex.co, hand), -height * .033, height * .064)
            hand_group = groups[hand.name].index
            forearm_group = groups['forearm' + side].index
            total = weights[vertex.index, hand_group] + weights[vertex.index, forearm_group]
            weights[vertex.index, hand_group] = total * palm
            weights[vertex.index, forearm_group] = total * (1 - palm)
        coords = vertices(actor)
        attachments = skin_attachments(actor, parts, indices, height)
        attached, triangles, barycentric, distance = attachments
        surface_weights = np.einsum('ijk,ij->ik', weights[triangles], barycentric).clip(min=0)
        for part_id in np.unique(indices[attached]):
            part = parts[part_id]
            if not re.search(r'cargo pocket|cargo flap|trouser seam|button|buckle', part.name):
                continue
            matches = indices[attached] == part_id
            if 'button' in part.name or 'buckle' in part.name:
                nearest = np.flatnonzero(matches)[distance[matches].argmin()]
                weights[indices == part_id] = surface_weights[nearest]
            else:
                vertices_in_part = np.flatnonzero(indices == part_id)
                mapped = attached[matches]
                for vertex in vertices_in_part:
                    nearest = np.argmin(np.sum((coords[mapped] - coords[vertex]) ** 2, axis=1))
                    weights[vertex] = surface_weights[matches][nearest]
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
    if not website:
        for part_id, part in enumerate(parts):
            if 'button placket' in part.name or 'henley button' in part.name or 'henley bound neckline' in part.name:
                verts = np.flatnonzero(indices == part_id)
                for v in verts:
                    actor.data.vertices[v].co.y -= height * .0014
            elif 'fitted linen wraps' in part.name:
                verts = np.flatnonzero(indices == part_id)
                for v in verts:
                    co = actor.data.vertices[v].co
                    side = '.L' if co.x >= 0 else '.R'
                    bone = arm.data.bones['forearm' + side]
                    axis = (bone.tail_local - bone.head_local).normalized()
                    proj = bone.head_local + axis * (co - bone.head_local).dot(axis)
                    radial = co - proj
                    if radial.length > 1e-5:
                        co -= radial.normalized() * (height * .0075)
            elif 'athletic calf, tibia and patella' in part.name:
                side = '.L' if 'left' in part.name else '.R'
                thigh = arm.data.bones['thigh' + side]
                verts = np.flatnonzero(indices == part_id)
                if len(verts):
                    zs = np.array([actor.data.vertices[v].co.z for v in verts])
                    z_hi = zs.max()
                    for v in verts:
                        co = actor.data.vertices[v].co
                        t = smoothstep((co.z - (z_hi - height * .040)) / (height * .040))
                        if t > 0:
                            co.x += (thigh.head_local.x - co.x) * (0.18 * t)
                            co.y += (thigh.head_local.y - co.y) * (0.18 * t)
            elif 'ivory sleeve' in part.name:
                verts = np.flatnonzero(indices == part_id)
                for v in verts:
                    co = actor.data.vertices[v].co
                    side = '.L' if co.x >= 0 else '.R'
                    arm_bone = arm.data.bones['upper_arm' + side]
                    arm_vec = arm_bone.tail_local - arm_bone.head_local
                    arm_len = max(arm_vec.length, 1e-5)
                    axis = arm_vec / arm_len
                    along = (co - arm_bone.head_local).dot(axis) / arm_len
                    band = math.exp(-((along - 0.50) / 0.22) ** 2)
                    if band > 0.05:
                        proj = arm_bone.head_local + axis * (along * arm_len)
                        radial = co - proj
                        if radial.length > 1e-5:
                            co -= radial.normalized() * (height * .0038 * band)
            elif 'coat and split tail' in part.name:
                verts = np.flatnonzero(indices == part_id)
                for v in verts:
                    vert = actor.data.vertices[v]
                    if vert.co.z < height * .46 and vert.co.y < height * .02:
                        drape = 1 - blend_at(vert.co.z, height * .44, height * .06)
                        vert.co += vert.normal * (height * .013 * drape)
            elif 'tailored short sleeve' in part.name or 'sleeve rolls' in part.name:
                verts = np.flatnonzero(indices == part_id)
                for v in verts:
                    co = actor.data.vertices[v].co
                    side = '.L' if co.x >= 0 else '.R'
                    bone = arm.data.bones['upper_arm' + side]
                    axis = (bone.tail_local - bone.head_local).normalized()
                    proj = bone.head_local + axis * (co - bone.head_local).dot(axis)
                    radial = co - proj
                    if radial.length > 1e-5:
                        co += radial.normalized() * (height * .0038)
            elif 'biceps, elbow, brachioradialis' in part.name:
                verts = np.flatnonzero(indices == part_id)
                for v in verts:
                    co = actor.data.vertices[v].co
                    side = '.L' if co.x >= 0 else '.R'
                    bone = arm.data.bones['upper_arm' + side]
                    arm_vec = bone.tail_local - bone.head_local
                    arm_len = max(arm_vec.length, 1e-5)
                    axis = arm_vec / arm_len
                    along = (co - bone.head_local).dot(axis) / arm_len
                    t = 1 - blend_at(along, 0.98, 0.14)
                    if t > 0.02:
                        proj = bone.head_local + axis * (along * arm_len)
                        radial = co - proj
                        if radial.length > 1e-5:
                            co -= radial.normalized() * (height * .014 * t)
            elif 'continuous bloused combat trousers' in part.name:
                verts = np.flatnonzero(indices == part_id)
                for v in verts:
                    co = actor.data.vertices[v].co
                    band = math.exp(-((co.z - height * .280) / (height * .042)) ** 2)
                    if band > 0.05 and abs(co.x) > height * .02:
                        side = '.L' if co.x >= 0 else '.R'
                        knee_bone = arm.data.bones['shin' + side]
                        axis = (knee_bone.tail_local - knee_bone.head_local).normalized()
                        proj = knee_bone.head_local + axis * (co - knee_bone.head_local).dot(axis)
                        radial = co - proj
                        if radial.length > 1e-5:
                            co -= radial.normalized() * (height * .014 * band)
        actor.data.update()
    return attachments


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
    if grip.crossbar:
        direction = rotation @ (FORWARD if side == 'L' else X)
        thumb = rotation @ (-X if side == 'L' else -FORWARD)
        target = rotation @ (grip.center + UP * (grip.half_depth + 1.45))
    else:
        axis = rotation @ grip.axis
        lateral = rotation @ (X * sign)
        lift = rotation @ (UP * (.90 if side == 'L' and abs(grip.axis.z) < 0.5 else 0.0))
        target = rotation @ grip.center + lateral * (grip.half_width + (.20 if side == 'L' else .38)) + lift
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
        forearm_direction = (shoulder + direction * distance - elbow).normalized()
        forearm_base = transport @ lower.bone.matrix_local.to_quaternion()
        if grip.crossbar:
            natural = (forearm_base @ Vector((0, 1, 0))).rotation_difference(forearm_direction) @ forearm_base
            hand_roll = direction_to_palm.rotation_difference(forearm_direction) @ hand_rotation
            forearm_base = natural.slerp(hand_roll, .72 if side == 'L' else .26)
        point_bone(lower, upper.tail.copy(), forearm_direction, forearm_base)
        hand.matrix = Matrix.Translation(lower.tail) @ hand_rotation.to_matrix().to_4x4()
        bpy.context.view_layer.update()
        max_gap = max(max_gap, (hand.tail - origin - target).length)
    socket = bones['weapon_R']
    socket.matrix = Matrix.Translation(origin) @ rotation.to_matrix().to_4x4() @ rig.Y_UP.inverted()
    bpy.context.view_layer.update()
    return max_gap


def curl_grip_surface(coords, hand, grip, side):
    target, direction, rotation = grip_hand(grip, side, hand, Quaternion())
    rest = hand.bone.matrix_local.to_quaternion()
    into_grip = np.asarray((rotation @ rest.inverted()).to_matrix())
    knuckles = np.asarray(hand.bone.tail_local)
    positions = (coords - knuckles) @ into_grip.T + np.asarray(target)
    forward = np.asarray(direction)
    up = np.asarray(UP)
    hinge = np.asarray(grip.center)
    relative = positions - hinge
    reach = relative @ forward
    tall = relative @ up
    distance = np.maximum(reach, 0)
    radius = grip.half_depth + (1.33 if side == 'L' else 1.0)
    angle = distance / radius
    clearance = np.clip(distance / 1.55, 0, 1)
    clearance *= clearance * (3 - 2 * clearance)
    radial = tall + clearance * (.48 if side == 'L' else .32)
    positions += np.outer(radial * np.sin(angle) - distance, forward)
    positions += np.outer(radial * np.cos(angle) - tall, up)
    return (positions - np.asarray(target)) @ into_grip + knuckles


def curl_unified_hand(coords, hand, grip, side, class_name=''):
    sign = 1 if side == 'L' else -1
    target, direction, rotation = grip_hand(grip, side, hand, Quaternion())
    rest = hand.bone.matrix_local.to_quaternion()
    rest_axis = np.asarray((hand.bone.tail_local - hand.bone.head_local).normalized())
    wrist = np.asarray(hand.bone.head_local)
    palm_dist = (coords - wrist) @ rest_axis
    start = hand.length * 0.98
    fade = np.clip((palm_dist - start) / max(hand.length * 0.42, 1e-4), 0.0, 1.0)
    fade = fade * fade * (3.0 - 2.0 * fade)
    active = fade > 1e-4
    if not active.any():
        return coords
    into_grip = np.asarray((rotation @ rest.inverted()).to_matrix())
    knuckles = np.asarray(hand.bone.tail_local)
    positions = (coords[active] - knuckles) @ into_grip.T + np.asarray(target)
    forward = np.asarray(direction)
    if abs(grip.axis.z) < 0.5:
        outward = np.asarray(UP)
    else:
        outward = np.asarray(X * sign)
    outward = outward - forward * float(np.dot(outward, forward))
    outward = outward / max(float(np.linalg.norm(outward)), 1e-6)
    hinge = np.asarray(grip.center)
    relative = positions - hinge
    reach = relative @ forward
    height_off = relative @ outward
    distance = np.maximum(reach, 0.0)
    f = fade[active]
    radius = max(grip.half_depth, grip.half_width) + 1.25
    max_deg = 78.0 if (class_name in {'demoman', 'scout'} and side == 'L') else 62.0
    angle = np.minimum(distance / radius, math.radians(max_deg)) * f
    radial = height_off + 0.12 * f
    positions = positions + np.outer(radial * np.sin(angle) - distance * f, forward)
    positions = positions + np.outer(radial * (np.cos(angle) - 1.0), outward)
    result = coords.copy()
    result[active] = (positions - np.asarray(target)) @ into_grip + knuckles
    return result


def curl_digits(actor, parts, arm, grips, height, class_name=''):
    mesh = actor.data
    coords = vertices(actor).astype(np.float64)
    indices = np.array([item.value for item in mesh.attributes['stage3_part'].data])
    for side, grip in grips.items():
        hand = arm.pose.bones[f'hand.{side}']
        if grip.crossbar:
            mask = np.isin(indices, [i for i, part in enumerate(parts) if part.region == 'hand.' + side])
            coords[mask] = curl_grip_surface(coords[mask], hand, grip, side)
            continue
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
            if part.region not in {f'arm.{side}', f'hand.{side}'} or not DIGITS.search(part.name):
                continue
            group = thumbs if 'thumb' in part.name else digits
            group.append((index, coords[indices == index]))
        if len(digits) < 3 or class_name in {'scout', 'demoman', 'medic'}:
            hand_parts = [
                i for i, part in enumerate(parts)
                if part.region in {f'arm.{side}', f'hand.{side}'}
                and re.search(r'\b(glove|gauntlet|hand|palm|digit|finger|thumb|open stall|cutout rim)\b', part.name)
                and 'cuff' not in part.name
            ]
            if hand_parts:
                mask = np.isin(indices, hand_parts)
                coords[mask] = curl_unified_hand(coords[mask], hand, grip, side, class_name)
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


def weapon_stance(bones, height, crossbar=False, grips=None, class_name=''):
    shoulder = bones['upper_arm.R'].bone.head_local
    forward = .215 if class_name == 'scout' else .159
    side_shift = .12 if crossbar else (.32 if class_name == 'demoman' else (.40 if class_name == 'scout' else .29))
    origin = Vector((shoulder.x * side_shift, -height * forward, shoulder.z - height * (.183 if crossbar else .153)))
    if grips is not None and not crossbar:
        shoulder_l = bones['upper_arm.L'].bone.head_local
        reach_l = (bones['upper_arm.L'].length + bones['forearm.L'].length) * 0.94
        fore = origin + grips['L'].center
        delta = fore - shoulder_l
        if delta.length > reach_l and delta.y < 0:
            excess = delta.length - reach_l
            origin.y += min(excess * 1.05, height * .14)
    return origin


def clavicle_pose(name):
    return {'clavicle.L': (0, 6, -21), 'clavicle.R': (0, -4, 12)}.get(name, (0, 0, 0))


def preserve_sleeve_volume(actor, parts, arm, grips, height, website=False, class_name=''):
    bones = arm.pose.bones
    for name in ('clavicle.L', 'clavicle.R'):
        bones[name].rotation_mode = 'QUATERNION'
        set_delta(bones[name], clavicle_pose(name))
    bpy.context.view_layer.update()
    hold_weapon(arm, weapon_stance(bones, height, grips['L'].crossbar, grips, class_name), Quaternion(), grips)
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
        wrist = website and (part.region.startswith('hand') or 'brachioradialis' in part.name)
        outer_yoke = website and vertex.co.x > 0 and vertex.co.x < height * .120 and YOKE.search(part.name)
        if not (wrist or part.region.startswith(('arm', 'shoulder')) or 'lapel' in part.name or outer_yoke):
            continue
        if class_name == 'demoman' and ('tailored short sleeve' in part.name or 'sleeve rolls' in part.name or 'biceps, elbow, brachioradialis' in part.name):
            continue
        blend = sum(transforms[group.group] * group.weight for group in vertex.groups)
        displacement = rounded[vertex.index] - linear[vertex.index]
        if wrist:
            side = part.region[-2:]
            position = wrist_position(vertex.co, arm.data.bones['hand' + side])
            displacement *= blend_at(position, -height * .057, height * .030) * (.90 if side == '.R' else 1)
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


def animate(arm, actor, grips, height, class_name, attachments=None):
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
    if attachments is not None:
        attached, triangles, barycentric, _ = attachments
        rest_gaps = attachment_distances(bind, attached, triangles, barycentric)
        attachment_limit = height * .012
        edge_limit = height * .009 + lengths
        maximum_attachment_growth = {}
    percentile_stretch, maximum_stretch, maximum_growth = {}, {}, {}
    grip_gap = 0.0
    weapon_bone = bones['weapon_R']
    stance = weapon_stance(bones, height, grips['L'].crossbar, grips, class_name)
    for name, seconds in DURATIONS.items():
        action = bpy.data.actions.new(name)
        slot = action.slots.new('OBJECT', arm.name)
        data.action, data.action_slot = action, slot
        action.use_fake_user = True
        frames = round(seconds * scene.render.fps)
        previous = {}
        percentile, maximum, growth, attachment_growth = 1.0, 1.0, 0.0, 0.0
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
            if attachments is not None:
                gaps = attachment_distances(points, attached, triangles, barycentric) - rest_gaps
                attachment_growth = max(attachment_growth, float(gaps.max()))
                edge_growth = distance - lengths
                bad_attachments = np.count_nonzero(gaps > attachment_limit)
                bad_edges = np.count_nonzero(edge_growth > edge_limit)
                if bad_attachments or bad_edges:
                    worst_edge = np.argmax(edge_growth - edge_limit)
                    raise RuntimeError(f'{name} frame {step + 1}: {bad_attachments} detached links '
                                       f'(worst {gaps.max():.3f} HU at vertex {attached[gaps.argmax()]}) '
                                       f'and {bad_edges} overextended edges (growth {edge_growth[worst_edge]:.3f} HU '
                                       f'at vertices {edges[worst_edge].tolist()}).')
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
        if attachments is not None:
            maximum_attachment_growth[name] = round(attachment_growth, 3)
        action.use_frame_range = True
        action.frame_start, action.frame_end = 1, frames + 1
    print(f'Pose verification, 99th-percentile edge ratios: {percentile_stretch}', flush=True)
    print(f'Pose verification, maximum edge ratios: {maximum_stretch}', flush=True)
    print(f'Pose verification, maximum edge growth in HU: {maximum_growth}', flush=True)
    print(f'Maximum grip pose offset: {grip_gap:.2f} HU', flush=True)
    if attachments is not None:
        print(f'Pose verification: zero detached links across {len(attached):,} attachment vertices '
              f'(limit {attachment_limit:.3f} HU), maximum growth {maximum_attachment_growth}; '
              f'zero edges grew beyond their rest length plus {height * .009:.3f} HU.', flush=True)
        if grip_gap > .05:
            raise RuntimeError(f'Grip IK missed an authored handle by {grip_gap:.3f} HU.')
    if max(percentile_stretch.values()) > 1.7:
        raise RuntimeError('Skin deformation exceeded the edge stretch budget.')
    if class_name == 'demoman' and max(maximum_stretch[name] for name in ('run', 'jump_tuck')) > 6.5:
        raise RuntimeError('Demoman run or jump_tuck exceeded the maximum edge stretch budget.')
    arm.animation_data_clear()


def verify_weapon_markers(path, parts, weapon, muzzle, grips):
    doc, _, read = rig.read_glb(path)
    primitive, = doc['meshes'][0]['primitives']
    xyz = read(primitive['attributes']['POSITION'])
    markers = {'GripMain': grips['R'].center, 'GripFore': grips['L'].center}
    if muzzle is not None:
        if grips['L'].crossbar:
            if not np.isclose((rig.Y_UP @ muzzle).z, xyz[:, 2].max(), atol=.05):
                raise RuntimeError('Authored muzzle marker is away from the exported muzzle plane.')
            muzzle = Vector((muzzle.x, -float(xyz[:, 2].max()), muzzle.z))
        markers['Muzzle'] = muzzle
    for name, marker in markers.items():
        local = Vector((marker.x, marker.z, -marker.y))
        print(f'{path.name} {name} (glTF): ({local.x:.8f}, {local.y:.8f}, {local.z:.8f})', flush=True)
    if not grips['L'].crossbar:
        return
    if muzzle is None:
        raise RuntimeError('The minigun requires an authored muzzle marker.')
    part_ids = np.array([item.value for item in weapon.data.attributes['stage3_part'].data])
    positions = vertices(weapon)
    tubes = []
    for i, part in enumerate(parts):
        if not part.name.startswith('one of six hollow gunmetal barrels'):
            continue
        points = positions[part_ids == i]
        lo, hi = points[:, 1].min(), points[:, 1].max()
        base = points[np.isclose(points[:, 1], hi, atol=1e-4)]
        tip = points[np.isclose(points[:, 1], lo, atol=1e-4)]
        tubes.append(tuple((sum(bounds(section), Vector()) / 2) for section in (base, tip)))
    if len(tubes) != 6:
        raise RuntimeError(f'Expected six barrel meshes, found {len(tubes)}.')
    base, tip = (sum(end, Vector()) / len(tubes) for end in zip(*tubes))
    axis = tip - base
    direction = Vector((axis.x, axis.z, -axis.y)).normalized()
    if not np.allclose(direction, (0, 0, 1), atol=1e-4):
        raise RuntimeError(f'Barrel cluster points along {tuple(direction)}, expected +Z.')
    print(f'{path.name} barrel cluster axis (glTF): {tuple(direction)}', flush=True)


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


def verify_glb(path, model, length, atlas_size, arm=None, website=False):
    doc, blob, read = rig.read_glb(path)
    material = doc['materials'][0]
    mesh, = doc['meshes']
    assert sum('mesh' in node for node in doc['nodes']) == 1
    assert len(mesh['primitives']) == len(doc['materials']) == (2 if website else 1)
    position, skinned_weights = [], []
    count = 0
    for primitive in mesh['primitives']:
        attrs = primitive['attributes']
        assert {'POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0'} <= attrs.keys()
        assert 'TEXCOORD_1' not in attrs
        count += len(read(primitive['indices'])) // 3
        position.append(read(attrs['POSITION']))
        if arm:
            assert 'JOINTS_0' in attrs and 'WEIGHTS_1' not in attrs
            skinned_weights.append(read(attrs['WEIGHTS_0']))
    assert count == len(model.data.polygons)
    xyz = np.concatenate(position)
    assert np.isfinite(xyz).all()
    print(f'{path.name}: {count:,} triangles, glTF bounds {xyz.min(0)} to {xyz.max(0)}', flush=True)
    pbr = material['pbrMetallicRoughness']
    references = (pbr['baseColorTexture'], material['normalTexture'], pbr['metallicRoughnessTexture'])
    def embedded_image(reference):
        texture = doc['textures'][reference['index']]
        image = doc['images'][texture['extensions']['EXT_texture_webp']['source']]
        assert 'source' not in texture and image['mimeType'] == 'image/webp'
        view = doc['bufferViews'][image['bufferView']]
        begin = view.get('byteOffset', 0)
        return bytes(blob[begin:begin + view['byteLength']])

    atlases = tuple(map(embedded_image, references))
    if website:
        hair = doc['materials'][1]
        assert hair['extensions']['KHR_materials_specular']['specularFactor'] <= .08001
        hair_pbr = hair['pbrMetallicRoughness']
        hair_references = (hair_pbr['baseColorTexture'], hair['normalTexture'], hair_pbr['metallicRoughnessTexture'])
        assert atlases == tuple(map(embedded_image, hair_references))
    else:
        assert len(doc['images']) == len(doc['textures']) == 3
    for raw in atlases:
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
    assert 7000 <= count <= (WEBSITE_TRIANGLE_LIMIT if website else REDESIGN_TRIANGLE_LIMIT)
    assert np.allclose((xyz[:, 1].min(), xyz[:, 1].max()), (0, length), atol=.001)
    skin, = doc['skins']
    assert sum(node.get('skin') == 0 for node in doc['nodes']) == 1
    joints = {doc['nodes'][i]['name']: i for i in skin['joints']}
    assert len(joints) == 22 and set(joints) == {bone.name for bone in arm.data.bones}
    assert joints['weapon_R'] in doc['nodes'][joints['hand.R']]['children']
    weights = np.concatenate(skinned_weights)
    assert weights.shape[1] == 4
    assert np.allclose(weights.sum(axis=1), 1, atol=2e-5)
    assert set(clip['name'] for clip in doc['animations']) == DURATIONS.keys()
    for clip in doc['animations']:
        times = [read(sampler['input']) for sampler in clip['samplers']]
        assert min(t.min() for t in times) == 0
        assert abs(max(t.max() for t in times) - DURATIONS[clip['name']]) < 1e-5
    verify_weapon_aim(doc, read, joints['weapon_R'])


def exact_extent(obj, axis, length, floor=False):
    lo, hi = bounds(vertices(obj))
    if floor:
        pivot = (lo + hi) / 2
        pivot.z = lo.z
        shift = Matrix.Translation(-pivot)
    else:
        shift = Matrix.Identity(4)
    scale = length / (hi[axis] - lo[axis])
    obj.data.transform(Matrix.Scale(scale, 4) @ shift)
    return scale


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


def compose_zooms(path, sheet_path, rear_plates):
    sheet = imbuf.load(str(sheet_path))
    zooms = imbuf.new((956, 1484))
    crops = [
        ('Idle grip and waist', (180, 278, 485, 536), (12, 34)),
        ('Run grips and legs', (758, 278, 1218, 663), (484, 34)),
        ('Face, collar and gloves', (24, 774, 620, 1360), (12, 530)),
        ('Airborne tuck', (750, 755, 1188, 1345), (484, 530)),
    ]
    labels = [(label, x, y) for label, _, (x, y) in crops]
    with zooms.with_buffer(write=True) as target:
        canvas = np.asarray(target)[::-1]
        canvas[:] = (28, 28, 28, 255)
        with sheet.with_buffer() as source:
            for _, (left, top, right, bottom), (x, y) in crops:
                tile = np.asarray(source)[::-1][top:bottom, left:right]
                scale = min(1, 460 / tile.shape[1], 458 / tile.shape[0])
                rows = (np.arange(int(tile.shape[0] * scale)) / scale).astype(int)
                cols = (np.arange(int(tile.shape[1] * scale)) / scale).astype(int)
                canvas[y:y + len(rows), x:x + len(cols)] = tile[rows[:, None], cols]
        for index, plate_path in enumerate(rear_plates):
            x, y = 12 + 472 * index, 1020
            plate = imbuf.load(str(plate_path))
            with plate.with_buffer() as source:
                rgba = np.asarray(source)[::-1].astype(np.float32)
                alpha = rgba[..., 3:] / 255
                canvas[y:y + 460, x:x + 460, :3] = rgba[..., :3] * alpha + (41, 54, 66) * (1 - alpha)
            plate.free()
            pose = ('Idle', 'Run')[index]
            labels.append((f'Right-Side Rear Grip · {pose} · Left forearm hidden', x, y))
    with blf.bind_imbuf(0, zooms):
        blf.color(0, .89, .93, .93, 1)
        blf.size(0, 15)
        for label, x, y in labels:
            blf.position(0, x + 4, 1484 - y + 8, 0)
            blf.draw_buffer(0, label)
    imbuf.write(zooms, filepath=str(path))
    zooms.free()
    sheet.free()


def render_rear_grip(scene, path, actor, arm, weapon, camera, height, staging, rear_grip):
    occluding = {actor.vertex_groups[name].index for name in ('forearm.L', 'hand.L')}
    cutaway = actor.vertex_groups.new(name='Rear grip inspection cutaway')
    cutaway.add([v.index for v in actor.data.vertices
                 if sum(g.weight for g in v.groups if g.group in occluding) > .5], 1, 'REPLACE')
    mask = actor.modifiers.new('Rear grip inspection cutaway', 'MASK')
    mask.vertex_group = cutaway.name
    mask.invert_vertex_group = True
    try:
        rear_plates = []
        scene.render.resolution_x = scene.render.resolution_y = 460
        direction = Vector((-.5, -1, 1.85)).normalized()
        camera.rotation_euler = direction.to_track_quat('Z', 'Y').to_euler()
        camera.data.ortho_scale = height * .19
        for name, frame in (('idle', 1), ('run', 16)):
            rig.set_action(arm, bpy.data.actions[name], frame)
            weapon.matrix_world = arm.matrix_world @ arm.pose.bones['weapon_R'].matrix @ rig.Y_UP
            camera.location = weapon.matrix_world @ rear_grip.center + UP * .9 + direction * 170
            plate = staging / f'rear-grip-{name}.png'
            scene.render.filepath = str(plate)
            print(f'Render GripMain: {name} frame {frame}', flush=True)
            bpy.ops.render.render(write_still=True)
            rear_plates.append(plate)
        compose_zooms(path.with_name('rigged_zooms.png'), path, rear_plates)
    finally:
        actor.modifiers.remove(mask)
        actor.vertex_groups.remove(cutaway)


def render_sheet(path, actor, arm, weapon, height, title, staging, rear_grip=None):
    scene = bpy.context.scene
    scene.world = bpy.data.worlds.new('Inspection studio')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get('Background').inputs[0].default_value = (.28, .33, .39, 1)
    scene.world.node_tree.nodes.get('Background').inputs[1].default_value = .45
    camera = rig.object_from_data('Inspection camera', bpy.data.cameras.new('Inspection lens'))
    camera.data.type, camera.data.clip_end = 'ORTHO', 10000
    scene.camera = camera
    k = height / 79
    for name, at, aim, power, size, color in [
        ('Key', (-50, -85, 115), (0, 0, 46), 230000, 55, (1, .92, .83)),
        ('Fill', (65, -64, 76), (0, 0, 46), 110000, 70, (.77, .87, 1)),
        ('Rim', (30, 56, 110), (0, 0, 46), 170000, 45, (.84, .91, 1)),
        ('Bounce', (22, -62, 10), (0, 0, 24), 48000, 85, (.82, .86, .92)),
    ]:
        rig.studio_light(name, Vector(at) * k, Vector(aim) * k, power * k * k, size * k, color)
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
    if rear_grip is not None:
        floor.hide_render = True
        render_rear_grip(scene, path, actor, arm, weapon, camera, height, staging, rear_grip)


def new_scene(name):
    scene = bpy.data.scenes.new(name)
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    return scene


def build_low(parts, name, height, budget, atlas_size, extent_axis, extent, actor=False, website=False):
    decimate(parts, budget, height, actor, website)
    low = join_parts(parts, name)
    limit = WEBSITE_TRIANGLE_LIMIT if website else REDESIGN_TRIANGLE_LIMIT
    if actor and not 7000 <= len(low.data.polygons) <= limit:
        raise RuntimeError(f'Actor simplification produced {len(low.data.polygons):,} triangles outside the 7,000–{limit:,} budget.')
    unwrap(low, parts, atlas_size, website)
    bake_atlas(low, parts, atlas_size, website)
    scale = exact_extent(low, extent_axis, extent, floor=actor)
    return low, scale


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
    grips, muzzle = normalize_weapon(weapon_parts, prop_markers, args)
    class_name = args.class_name.lower()
    website = class_name == 'heavy' and any(part.name == WEBSITE_FACE for part in actor_parts)
    with tempfile.TemporaryDirectory(prefix='heavysim-stage3-') as directory:
        staging = Path(directory)
        staged = [staging / 'actor' / args.out_actor.name, staging / 'weapon' / args.out_weapon.name,
                  staging / 'sheet' / args.out_sheet.name]
        for path in staged:
            path.parent.mkdir()
        weapon, scale = build_low(weapon_parts, 'LOW_WEAPON', args.height, 2500, 512, 1, args.weapon_length)
        if muzzle is not None:
            muzzle *= scale
        for grip in grips.values():
            grip.center *= scale
            grip.half_width *= scale
            grip.half_depth *= scale
            grip.half_length *= scale
        if class_name == 'soldier' and 'L' in grips and 'R' in grips and abs(grips['L'].axis.z) > 0.5 and grips['L'].center.z <= grips['R'].center.z + 1.0:
            grips['L'].center.z += 1.8
        elif class_name == 'scout' and 'L' in grips:
            grips['L'].center.z -= 0.72
            grips['L'].center.y += 1.08
            grips['L'].center.x += 0.44
        elif class_name == 'medic' and 'L' in grips:
            grips['L'].center.z -= 1.65
        elif class_name == 'demoman' and 'L' in grips:
            grips['L'].axis = UP.copy()
            grips['L'].center.z += 1.05
            grips['L'].center.y += 0.05
            grips['L'].center.x += 0.38
            grips['L'].half_width = 0.95
            grips['L'].half_depth = 0.95
        export(staged[1], weapon)
        verify_glb(staged[1], weapon, args.weapon_length, 512)
        verify_weapon_markers(staged[1], weapon_parts, weapon, muzzle, grips)
        bpy.context.window.scene = scene
        actor_atlas = 1024 if website else 2048
        actor, _ = build_low(actor_parts, 'LOW_ACTOR', args.height, 11100 if website else 13000, actor_atlas, 2, args.height, actor=True, website=website)
        arm = fit_armature(actor, markers, args.height, class_name, website)
        attachments = bind_skin(actor, actor_parts, arm, args.height, website)
        curl_digits(actor, actor_parts, arm, grips, args.height, class_name)
        preserve_sleeve_volume(actor, actor_parts, arm, grips, args.height, website, class_name)
        actor.data.attributes.remove(actor.data.attributes['stage3_part'])
        weapon.data.attributes.remove(weapon.data.attributes['stage3_part'])
        animate(arm, actor, grips, args.height, class_name, attachments)
        rig.set_action(arm, bpy.data.actions['idle'], 1)
        actor.data.validate(verbose=False)
        export(staged[0], actor, arm)
        verify_glb(staged[0], actor, args.height, actor_atlas, arm, website)
        rig.use_exported_atlas(actor, staged[0], staging)
        if website:
            cloth, hair = actor.data.materials
            for node in cloth.node_tree.nodes:
                if node.type == 'TEX_IMAGE':
                    hair.node_tree.nodes[node.name].image = node.image
        rig.use_exported_atlas(weapon, staged[1], staging)
        scene.collection.objects.link(weapon)
        render_sheet(staged[2], actor, arm, weapon, args.height, args.class_name, staging,
                     rear_grip=grips['R'] if website else None)
        destinations = [args.out_actor, args.out_weapon, args.out_sheet]
        if website:
            staged.append(staged[2].with_name('rigged_zooms.png'))
            destinations.append(args.out_sheet.with_name('rigged_zooms.png'))
        for source, dest in zip(staged, destinations):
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
