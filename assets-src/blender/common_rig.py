import json
import math
import struct
import tempfile
from pathlib import Path

import blf
import bmesh
import bpy
import imbuf
import numpy as np
from bpy_extras.mesh_utils import mesh_linked_uv_islands
from mathutils import Matrix, Quaternion, Vector


TAU = math.tau
UP = Vector((0, 0, 1))
RIGHT = Vector((1, 0, 0))
FORWARD = Vector((0, -1, 0))
Y_UP = Matrix.Rotation(-math.pi / 2, 4, 'X')


def v(value):
    return Vector(value)


def unit(value):
    return Vector(value).normalized()


def srgb(value):
    def linear(byte):
        s = byte / 255
        return s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4
    return tuple(linear(int(value[i:i + 2], 16)) for i in (0, 2, 4)) + (1,)


def activate(obj, others=()):
    bpy.ops.object.select_all(action='DESELECT')
    for selected in (obj, *others):
        selected.select_set(True)
    bpy.context.view_layer.objects.active = obj


def object_from_data(name, data):
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    return obj


def setup_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 32
    scene.cycles.seed = 17
    scene.render.fps = 40
    scene.unit_settings.system = 'NONE'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.image_settings.color_depth = '8'
    scene.view_settings.view_transform = 'AgX'
    scene.world = bpy.data.worlds.new('Desert skylight')
    scene.world.color = (0.18, 0.22, 0.28)
    scene.view_settings.look = 'AgX - Medium High Contrast'
    scene.view_settings.exposure = -0.22
    return scene


class Sculpt:
    def __init__(self, name):
        self.name = name
        self.verts = []
        self.faces = []
        self.face_paints = []
        self.patterns = []
        self.smoothing = []
        self.guides = []
        self.guide = {}
        self.seams = set()

    def vertex(self, point):
        self.verts.append(v(point))
        self.guides.append(self.guide)
        return len(self.verts) - 1

    def ring(self, points):
        return [self.vertex(p) for p in points]

    def face(self, indices, paint, smooth=True):
        self.faces.append(tuple(indices))
        self.face_paints.append(paint)
        self.patterns.append(None)
        self.smoothing.append(smooth)

    def patch(self, points, paint, smooth=False):
        self.face(self.ring(points), paint, smooth)

    def join(self, a, b, paint, smooth=True):
        n, m = len(a), len(b)
        i = j = 0
        while i < n or j < m:
            ai, bj = a[i % n], b[j % m]
            left = (i + 1) * m
            right = (j + 1) * n
            if left == right:
                face = [ai, a[(i + 1) % n], b[(j + 1) % m], bj]
                i += 1
                j += 1
            elif left < right:
                face = [ai, a[(i + 1) % n], bj]
                i += 1
            else:
                face = [ai, b[(j + 1) % m], bj]
                j += 1
            self.face(face, paint, smooth)
        self.seams.add(tuple(sorted((a[0], b[0]))))

    def match(self, a, b):
        source = [self.verts[i] for i in a]
        center = sum(source, Vector()) / len(a)
        target = [self.verts[i] for i in b]
        other = sum(target, Vector()) / len(b)
        source = [(p - center).normalized() for p in source]
        directions = {i: (self.verts[i] - other).normalized() for i in b}
        variants = [[b[(o + s * i) % len(b)] for i in range(len(b))]
                    for s in (-1, 1) for o in range(len(b))]
        return min(variants, key=lambda row: sum(
            (source[i] - directions[row[i * len(b) // len(a)]]).length_squared
            for i in range(len(a))))

    def loft(self, sections, paint, caps=True, smooth=True, bands=None):
        rings = [self.ring(section) for section in sections]
        n = len(rings[0])
        assert all(len(r) == n for r in rings)
        edges = [sum((self.verts[r[(i + 1) % n]] - self.verts[r[i]]).length for r in rings) / len(rings)
                 for i in range(n)]
        seam = n // 2
        arc = np.r_[0, np.cumsum(edges[seam:] + edges[:seam])]
        height = 0
        for i, (a, b) in enumerate(zip(rings, rings[1:])):
            start = len(self.faces)
            self.join(a, b, bands[i] if bands else paint, smooth)
            top = height + sum((self.verts[j] - self.verts[k]).length for j, k in zip(a, b)) / n
            for j in range(n):
                left = (j - seam) % n
                u, w = arc[left], arc[left + 1]
                self.patterns[start + j] = [(u, height), (w, height), (w, top), (u, top)]
            height = top
        if caps:
            self.face(rings[0][::-1], paint, False)
            self.face(rings[-1], paint, False)
        return rings

    def object(self):
        mesh = bpy.data.meshes.new(self.name)
        mesh.from_pydata(self.verts, [], self.faces)
        materials = list(dict.fromkeys(self.face_paints))
        for name in materials:
            mesh.materials.append(bpy.data.materials[name])
        indices = {name: i for i, name in enumerate(materials)}
        for face, paint, smooth in zip(mesh.polygons, self.face_paints, self.smoothing):
            face.material_index = indices[paint]
            face.use_smooth = smooth
        pattern = mesh.uv_layers.new(name='Sewing patterns', do_init=False)
        pattern.uv.foreach_set('vector', np.zeros(len(mesh.loops) * 2, dtype=np.float32))
        for face, coords in zip(mesh.polygons, self.patterns):
            if coords:
                for loop, uv in zip(face.loop_indices, coords):
                    pattern.uv[loop].vector = uv
        for edge in mesh.edges:
            edge.use_seam = edge.key in self.seams
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.to_mesh(mesh)
        bm.free()
        mesh.update()
        return object_from_data(self.name, mesh)


def signed_power(x, power):
    return math.copysign(abs(x) ** power, x)


def oval(center, rx, ry, n=12, power=1, axis_x=RIGHT, axis_y=FORWARD, phase=0):
    c = v(center)
    return [c + axis_x * (rx * signed_power(math.sin(t), power))
            + axis_y * (ry * signed_power(math.cos(t), power))
            for t in (TAU * i / n + phase for i in range(n))]


def horizontal_loft(draft, profile, paint, n=12, power=1, **kwargs):
    sections = [oval((x, y, z), rx, ry, n, power) for x, y, z, rx, ry in profile]
    return draft.loft(sections, paint, **kwargs)


def section_along(point, tangent, rx, ry, n, reference=RIGHT, power=1):
    axis = unit(tangent)
    reference = v(reference)
    if abs(axis.dot(reference)) > 0.96:
        reference = FORWARD
    u = (reference - axis * reference.dot(axis)).normalized()
    return oval(point, rx, ry, n, power, u, axis.cross(u))


def sweep(draft, points, widths, paint, n=8, reference=RIGHT, power=1, **kwargs):
    pts = list(map(v, points))
    rings = []
    for i, p in enumerate(pts):
        tangent = pts[min(i + 1, len(pts) - 1)] - pts[max(0, i - 1)]
        rx, ry = widths[i]
        rings.append(section_along(p, tangent, rx, ry, n, reference, power))
    return draft.loft(rings, paint, **kwargs)


def ribbon(draft, points, across, widths, paint, thickness=0.12):
    points = list(map(v, points))
    if thickness <= 0.12:
        pairs = [draft.ring([p - unit(direction) * width / 2, p + unit(direction) * width / 2])
                 for p, direction, width in zip(points, across, widths)]
        for a, b in zip(pairs, pairs[1:]):
            draft.face((a[0], b[0], b[1], a[1]), paint)
        return pairs
    sections = []
    for i, (p, direction, width) in enumerate(zip(points, across, widths)):
        cross = unit(direction) * width / 2
        along = points[min(i + 1, len(points) - 1)] - points[max(0, i - 1)]
        normal = unit(along.cross(cross)) * thickness / 2
        sections.append([p - cross - normal, p + cross - normal,
                         p + cross + normal, p - cross + normal])
    return draft.loft(sections, paint, smooth=False)


def panel(draft, center, axis_u, axis_v, outline, paint, depth=0.12, bevel=0):
    c, u, w = v(center), unit(axis_u), unit(axis_v)
    normal = u.cross(w).normalized()
    def section(scale, distance):
        return [c + u * (x * scale) + w * (y * scale) + normal * distance
                for x, y in outline]
    sections = [section(1, -depth / 2), section(1, depth / 2)]
    if bevel:
        sections.append(section(1 - bevel, depth / 2 + min(depth, bevel * 2)))
    rings = draft.loft(sections, paint, caps=depth > 0.45, smooth=False)
    if depth <= 0.45:
        draft.face(rings[-1], paint, False)
    return rings


def disk(draft, center, normal, radius, depth, paint, n=10):
    axis = unit(normal)
    if radius < 0.5:
        bottom = draft.ring(section_along(v(center) - axis * depth / 2, axis, radius, radius, n))
        top = draft.ring(section_along(v(center) + axis * depth / 2, axis, radius * 0.82, radius * 0.82, n))
        draft.join(bottom, top, paint)
        draft.face(top, paint, False)
        return top
    points = [v(center) + axis * t for t in (-depth / 2, depth / 3, depth / 2)]
    return sweep(draft, points, [(radius, radius), (radius, radius),
                                  (radius * 0.83, radius * 0.83)], paint, n)


def manifold(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    assert all(edge.is_manifold for edge in bm.edges), f'{obj.name} has an open or non-manifold edge'
    seen = set()
    stack = [next(iter(bm.verts))]
    while stack:
        vert = stack.pop()
        if vert in seen:
            continue
        seen.add(vert)
        stack.extend(edge.other_vert(vert) for edge in vert.link_edges)
    assert len(seen) == len(bm.verts), f'{obj.name} has disconnected anatomy'
    assert bm.calc_volume() > 0
    bm.free()


def make_armature(name, axial, jaw, clavicle, arms, legs, socket, socket_rotation):
    joints = {'root': ((0, 0, 0), (0, 0, 5), None)}
    parent = 'root'
    for bone, start, end in zip(('hips', 'spine', 'chest', 'neck', 'head'), axial, axial[1:]):
        joints[bone] = (start, end, parent)
        parent = bone
    joints['jaw'] = (*jaw, 'head')
    for side in ('L', 'R'):
        suffix = '.' + side
        shoulder, elbow, wrist, palm = arms[side]
        hip, knee, ankle, toe = legs[side]
        joints['clavicle' + suffix] = (clavicle, shoulder, 'chest')
        for names, points, parent in [
            (('upper_arm', 'forearm', 'hand'), (shoulder, elbow, wrist, palm), 'clavicle' + suffix),
            (('thigh', 'shin', 'foot'), (hip, knee, ankle, toe), 'hips'),
        ]:
            for bone, start, end in zip(names, points, points[1:]):
                joints[bone + suffix] = (start, end, parent)
                parent = bone + suffix
    joints['weapon_R'] = (socket, v(socket) + UP * 2, 'hand.R')
    arm = object_from_data(name, bpy.data.armatures.new('HeavySim humanoid'))
    activate(arm)
    bpy.ops.object.mode_set(mode='EDIT')
    for name, (start, end, parent) in joints.items():
        bone = arm.data.edit_bones.new(name)
        bone.head, bone.tail = start, end
        if parent:
            bone.parent = arm.data.edit_bones[parent]
        bone.use_deform = True
        bone.head_radius = 1.9
        bone.tail_radius = 1.35
        bone.envelope_distance = 3
        if name == 'weapon_R':
            bone.align_roll(socket_rotation @ FORWARD)
    bpy.ops.object.mode_set(mode='OBJECT')
    assert len(arm.data.bones) == 22 and all(b.use_deform for b in arm.data.bones)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return arm


def rigid(obj, bone):
    group = obj.vertex_groups.new(name=bone)
    group.add(range(len(obj.data.vertices)), 1, 'REPLACE')


def skin_proxy(proxy, arm, guides):
    manifold(proxy)
    activate(arm, (proxy,))
    bone_names = {b.name for b in arm.data.bones}
    try:
        bpy.ops.object.parent_set(type='ARMATURE_AUTO')
        bound = all(any(g.weight > 0 for g in vertex.groups) for vertex in proxy.data.vertices)
    except RuntimeError:
        bound = False
    if not bound:
        bpy.ops.object.parent_set(type='ARMATURE_ENVELOPE')
    groups = {g.name: g for g in proxy.vertex_groups if g.name in bone_names}
    for name in sorted(bone_names - groups.keys()):
        groups[name] = proxy.vertex_groups.new(name=name)
    for vert, guide in zip(proxy.data.vertices, guides):
        guide_weights(proxy, vert, guide)
    for modifier in list(proxy.modifiers):
        if modifier.type == 'ARMATURE':
            proxy.modifiers.remove(modifier)
    proxy.parent = None


def guide_weights(obj, vertex, guide, inherited=0.12):
    guide = {name: amount for name, amount in guide.items() if amount > 0.000001}
    actual = {obj.vertex_groups[g.group].name: g.weight for g in vertex.groups}
    eligible = sum(actual.get(name, 0) for name in guide)
    for name in actual:
        obj.vertex_groups[name].remove([vertex.index])
    for name, amount in guide.items():
        weight = amount if eligible < 1e-8 else (1 - inherited) * amount + inherited * actual.get(name, 0) / eligible
        if weight > 0:
            obj.vertex_groups[name].add([vertex.index], weight, 'REPLACE')


def fit_clothing(obj, proxy, offset, thickness, fit_weights):
    activate(obj)
    fit = obj.vertex_groups.new(name='Tailoring ease')
    for i, weight in enumerate(fit_weights):
        if weight:
            fit.add([i], weight, 'REPLACE')
    wrap = obj.modifiers.new('Tailor to anatomical shell', 'SHRINKWRAP')
    wrap.target = proxy
    wrap.wrap_method = 'NEAREST_SURFACEPOINT'
    wrap.wrap_mode = 'ABOVE_SURFACE'
    wrap.offset = offset
    wrap.vertex_group = fit.name
    bpy.ops.object.modifier_apply(modifier=wrap.name)
    obj.vertex_groups.remove(obj.vertex_groups['Tailoring ease'])
    lining = obj.modifiers.new('Canvas thickness', 'SOLIDIFY')
    lining.thickness = thickness
    lining.offset = -1
    lining.use_rim_only = True
    bpy.ops.object.modifier_apply(modifier=lining.name)


def transfer_weights(obj, proxy):
    activate(obj)
    for group in proxy.vertex_groups:
        if group.name not in obj.vertex_groups:
            obj.vertex_groups.new(name=group.name)
    transfer = obj.modifiers.new('Interpolate anatomical skin', 'DATA_TRANSFER')
    transfer.object = proxy
    transfer.use_vert_data = True
    transfer.data_types_verts = {'VGROUP_WEIGHTS'}
    transfer.vert_mapping = 'POLYINTERP_NEAREST'
    transfer.layers_vgroup_select_src = 'ALL'
    transfer.layers_vgroup_select_dst = 'NAME'
    bpy.ops.object.modifier_apply(modifier=transfer.name)


def merge(objects, name, arm=None):
    obj = objects[0]
    activate(obj, objects[1:])
    bpy.ops.object.join()
    obj.name = name
    obj.data.name = name
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if arm:
        bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
        for vert in obj.data.vertices:
            weights = [g.weight for g in vert.groups if g.weight > 0]
            assert 0 < len(weights) <= 4 and abs(sum(weights) - 1) < 0.0002
        obj.parent = arm
        mod = obj.modifiers.new('HeavySim skin', 'ARMATURE')
        mod.object = arm
    return obj


def triangulate(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.dissolve_degenerate(bm, edges=list(bm.edges), dist=0.00001)
    bmesh.ops.triangulate(bm, faces=list(bm.faces), quad_method='BEAUTY', ngon_method='BEAUTY')
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def triangle_count(obj):
    obj.data.calc_loop_triangles()
    return len(obj.data.loop_triangles)


def paint(name, colors, roughness, metallic=0, grain=0.06, density=1, texel=1):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = srgb(colors[1])
    mat['texel'] = texel
    tree = mat.node_tree
    nodes, link = tree.nodes, tree.links.new
    shader = nodes.get('Principled BSDF')
    def node(kind, label):
        value = nodes.new(kind)
        value.label = label
        return value
    def input_value(target, source):
        if isinstance(source, bpy.types.NodeSocket):
            link(source, target)
        else:
            target.default_value = source
    def mix(mode, amount, a, b, label):
        mixer = node('ShaderNodeMixRGB', label)
        mixer.blend_type = mode
        for inp, val in zip(mixer.inputs, (amount, a, b)):
            input_value(inp, val)
        return mixer.outputs[0]
    coord = node('ShaderNodeTexCoord', 'Pattern in Hammer Units').outputs['Object']
    mapping = node('ShaderNodeVectorRotate', 'Broken diagonal brush')
    mapping.rotation_type = 'Y_AXIS'
    mapping.inputs['Angle'].default_value = 0.48
    link(coord, mapping.inputs['Vector'])
    scale = node('ShaderNodeVectorMath', 'Dry brush aspect')
    scale.operation = 'MULTIPLY'
    link(mapping.outputs[0], scale.inputs[0])
    scale.inputs[1].default_value = (0.73 * density, 0.96 * density, 2.4 * density)
    grain_noise = node('ShaderNodeTexNoise', 'Dragged gouache')
    link(scale.outputs[0], grain_noise.inputs['Vector'])
    grain_noise.inputs['Scale'].default_value = 1.14
    grain_noise.inputs['Detail'].default_value = 1.1
    broad = node('ShaderNodeTexNoise', 'Underpainting')
    link(coord, broad.inputs['Vector'])
    broad.inputs['Scale'].default_value = 0.38 * density
    broad.inputs['Detail'].default_value = 1.8
    tint = mix('MIX', 0.42, broad.outputs['Fac'], grain_noise.outputs['Fac'], 'Pigment breakup')
    ramp = node('ShaderNodeValToRGB', 'Three paint values')
    ramp.color_ramp.elements[0].position = 0.27
    ramp.color_ramp.elements[0].color = srgb(colors[0])
    ramp.color_ramp.elements[1].position = 0.74
    ramp.color_ramp.elements[1].color = srgb(colors[2])
    ramp.color_ramp.elements.new(0.51).color = srgb(colors[1])
    link(tint, ramp.inputs[0])
    geom = node('ShaderNodeNewGeometry', 'Cast edge wear')
    wear = node('ShaderNodeMapRange', 'Grazed edges')
    link(geom.outputs['Pointiness'], wear.inputs[0])
    for key, val in [('From Min', 0.505), ('From Max', 0.59), ('To Max', 0.17)]:
        wear.inputs[key].default_value = val
    color = mix('MIX', wear.outputs[0], ramp.outputs[0], srgb(colors[2]), 'Warm worn edges')
    ao = node('ShaderNodeAmbientOcclusion', 'Warm reflected occlusion')
    ao.samples = 4
    ao.inputs['Distance'].default_value = 1.8
    shadow = mix('MIX', ao.outputs['AO'], srgb('ac9b93'), (1, 1, 1, 1), 'Tinted crevices')
    color = mix('MULTIPLY', 0.65, color, shadow, 'Ambient paint')
    height = node('ShaderNodeSeparateXYZ', 'Vertical value')
    link(coord, height.inputs[0])
    gradient = node('ShaderNodeMapRange', 'Desert bounce')
    link(height.outputs['Z'], gradient.inputs[0])
    gradient.inputs['From Min'].default_value = 0
    gradient.inputs['From Max'].default_value = 76
    gradient.inputs['To Min'].default_value = 0.78
    gradient.inputs['To Max'].default_value = 1.045
    color = mix('MULTIPLY', 1.0, color, gradient.outputs[0], 'Painted value hierarchy')
    if name in ('Canvas', 'Khaki', 'Boot', 'Olive', 'Leather'):
        marks = node('ShaderNodeTexVoronoi', 'Dry bristle skips')
        marks.feature = 'DISTANCE_TO_EDGE'
        link(scale.outputs[0], marks.inputs['Vector'])
        marks.inputs['Scale'].default_value = 0.70
        mask = node('ShaderNodeMapRange', 'Sparse flecks')
        link(marks.outputs['Distance'], mask.inputs[0])
        mask.inputs['From Min'].default_value = 0.012
        mask.inputs['From Max'].default_value = 0.093
        mask.inputs['To Min'].default_value = 0.12
        mask.inputs['To Max'].default_value = 0
        color = mix('MIX', mask.outputs[0], color, srgb(colors[2]), 'Broken brush tips')
    if name in ('Canvas', 'Khaki', 'Boot'):
        dust = node('ShaderNodeMapRange', 'Dust near hem and welt')
        link(height.outputs['Z'], dust.inputs[0])
        low, high = {'Canvas': (37, 42.3), 'Khaki': (12, 18), 'Boot': (0.7, 4.2)}[name]
        dust.inputs['From Min'].default_value = low
        dust.inputs['From Max'].default_value = high
        dust.inputs['To Min'].default_value = 0.22
        dust.inputs['To Max'].default_value = 0
        color = mix('MIX', dust.outputs[0], color, srgb('a68a69'), 'Desert dust')
    link(color, shader.inputs['Base Color'])
    shader.inputs['Metallic'].default_value = metallic
    rough = node('ShaderNodeMapRange', 'Worn surface roughness')
    link(grain_noise.outputs['Fac'], rough.inputs[0])
    rough.inputs['To Min'].default_value = max(0.06, roughness - 0.10)
    rough.inputs['To Max'].default_value = min(1, roughness + 0.10)
    link(rough.outputs[0], shader.inputs['Roughness'])
    bevel = node('ShaderNodeBevel', 'Forged and sewn edges')
    bevel.samples = 3
    bevel.inputs['Radius'].default_value = 0.065
    bump = node('ShaderNodeBump', 'Brush and weave relief')
    bump.inputs['Strength'].default_value = 0.23
    bump.inputs['Distance'].default_value = grain
    link(bevel.outputs['Normal'], bump.inputs['Normal'])
    link(grain_noise.outputs['Fac'], bump.inputs['Height'])
    link(bump.outputs[0], shader.inputs['Normal'])
    return mat


def overlapping_uv_faces(triangles):
    low, high = triangles.min(axis=1), triangles.max(axis=1)
    edge = np.roll(triangles, -1, axis=1) - triangles
    winding = np.sign(edge[:, 0, 0] * edge[:, 1, 1] - edge[:, 0, 1] * edge[:, 1, 0])
    normals = np.stack((-edge[:, :, 1], edge[:, :, 0]), axis=2) * winding[:, None, None]
    distance = np.einsum('nij,nij->ni', normals, triangles)
    order = np.argsort(low[:, 0])
    active = []
    pairs = []
    for i in order:
        active = [j for j in active if high[j, 0] > low[i, 0] + 1e-8]
        pairs.extend((j, i) for j in active if min(high[j, 1], high[i, 1]) > max(low[j, 1], low[i, 1]) + 1e-8)
        active.append(i)
    if not pairs:
        return []
    a, b = np.asarray(pairs).T
    def penetrates(first, second):
        ranges = np.einsum('nki,nji->nkj', normals[first], triangles[second])
        depth = ranges.max(axis=2) - distance[first]
        return (depth > 1e-8 * np.linalg.norm(normals[first], axis=2)).all(axis=1)
    return np.unique(b[penetrates(a, b) & penetrates(b, a)]).tolist()


def pack_uv(margin, shape):
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, rotate_method='CARDINAL', margin_method='FRACTION',
                            margin=margin, shape_method=shape)
    bpy.ops.object.mode_set(mode='OBJECT')


def unwrap(obj, size):
    activate(obj)
    mesh = obj.data
    loops = np.array([p.loop_indices[:] for p in mesh.polygons])
    layer = mesh.uv_layers.active
    patterns = np.array([x.vector[:] for x in layer.uv])
    charts = patterns[loops]
    edges = charts[:, 1:] - charts[:, :1]
    area = np.abs(edges[:, 0, 0] * edges[:, 1, 1] - edges[:, 0, 1] * edges[:, 1, 0])
    regular = loops[area > 1e-7].ravel()
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(72), island_margin=0.0002)
    bpy.ops.object.mode_set(mode='OBJECT')
    layer = mesh.uv_layers.active
    layer.name = 'Paint atlas'
    for i in regular:
        layer.uv[i].vector = patterns[i]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode='OBJECT')
    pack_uv(0.0005, 'AABB')
    layer = mesh.uv_layers.active
    triangles = np.array([x.vector[:] for x in layer.uv])[loops]
    for k, face in enumerate(overlapping_uv_faces(triangles)):
        offset = Vector((2 + k % 16, 2 + k // 16))
        for loop in loops[face]:
            layer.uv[loop].vector += offset
    for faces in mesh_linked_uv_islands(mesh):
        factor = max(mesh.materials[mesh.polygons[f].material_index].get('texel', 1) for f in faces)
        if factor != 1:
            for face in faces:
                for loop in loops[face]:
                    layer.uv[loop].vector *= factor
    pack_uv(8 / size, 'CONCAVE')
    uv = np.array([x.vector[:] for x in mesh.uv_layers.active.uv])
    assert uv.min() >= -1e-6 and uv.max() <= 1 + 1e-6
    overlaps = overlapping_uv_faces(uv[loops])
    assert not overlaps, f'{obj.name} has {len(overlaps)} overlapping UV faces'


def bake_atlas(obj, name, size=1024):
    scene = bpy.context.scene
    activate(obj)
    unwrap(obj, size)
    scene.cycles.samples = 32
    scene.render.bake.margin = 8
    scene.render.bake.margin_type = 'EXTEND'
    scene.render.bake.normal_space = 'TANGENT'
    materials = list(obj.data.materials)
    images = []
    for channel, bake_type in [('Paint', 'EMIT'), ('Relief', 'NORMAL'), ('Surface', 'EMIT')]:
        print(f'Bake {name} / {channel}', flush=True)
        img = bpy.data.images.new(f'{name} · {channel}', width=size, height=size, alpha=False,
                                  is_data=channel != 'Paint')
        images.append(img)
        temporary = []
        for mat in materials:
            tree = mat.node_tree
            shader = tree.nodes.get('Principled BSDF')
            target = tree.nodes.new('ShaderNodeTexImage')
            target.image = img
            tree.nodes.active = target
            temporary.append((tree, target))
            if bake_type != 'EMIT':
                continue
            emission = tree.nodes.new('ShaderNodeEmission')
            temporary.append((tree, emission))
            if channel == 'Paint':
                tree.links.new(shader.inputs['Base Color'].links[0].from_socket, emission.inputs[0])
            else:
                channels = tree.nodes.new('ShaderNodeCombineColor')
                temporary.append((tree, channels))
                channels.inputs[0].default_value = 1
                channels.inputs[2].default_value = shader.inputs['Metallic'].default_value
                tree.links.new(shader.inputs['Roughness'].links[0].from_socket, channels.inputs[1])
                tree.links.new(channels.outputs[0], emission.inputs[0])
            tree.links.new(emission.outputs[0], tree.nodes.get('Material Output').inputs['Surface'])
        bpy.ops.object.bake(type=bake_type, use_clear=True)
        for tree, item in temporary:
            tree.nodes.remove(item)
        for mat in materials:
            tree = mat.node_tree
            tree.links.new(tree.nodes.get('Principled BSDF').outputs[0],
                           tree.nodes.get('Material Output').inputs['Surface'])
        img.pack()
    mat = bpy.data.materials.new(name)
    tree = mat.node_tree
    shader = tree.nodes.get('Principled BSDF')
    textures = []
    for i, img in enumerate(images):
        tex = tree.nodes.new('ShaderNodeTexImage')
        tex.image = img
        tex.location = (-600, 300 - i * 310)
        textures.append(tex.outputs['Color'])
    tree.links.new(textures[0], shader.inputs['Base Color'])
    normal = tree.nodes.new('ShaderNodeNormalMap')
    normal.location = (-300, 0)
    tree.links.new(textures[1], normal.inputs['Color'])
    tree.links.new(normal.outputs[0], shader.inputs['Normal'])
    split = tree.nodes.new('ShaderNodeSeparateColor')
    split.location = (-300, -300)
    tree.links.new(textures[2], split.inputs[0])
    tree.links.new(split.outputs[1], shader.inputs['Roughness'])
    tree.links.new(split.outputs[2], shader.inputs['Metallic'])
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    for face in obj.data.polygons:
        face.material_index = 0


def animate(arm, name, frames, pose):
    action = bpy.data.actions.new(name)
    slot = action.slots.new('OBJECT', arm.name)
    data = arm.animation_data_create()
    data.action = action
    data.action_slot = slot
    action.use_fake_user = True
    previous = {}
    for frame in frames:
        rotations, offsets = pose(frame)
        for bone in arm.pose.bones:
            bone.rotation_mode = 'QUATERNION'
            rest = bone.bone.matrix_local.to_quaternion()
            angles = rotations.get(bone.name, (0, 0, 0))
            q = Quaternion(UP, math.radians(angles[2])) @ Quaternion((0, 1, 0), math.radians(angles[1])) @ Quaternion(RIGHT, math.radians(angles[0]))
            rotation = rest.inverted() @ q @ rest
            if bone.name in previous:
                rotation.make_compatible(previous[bone.name])
            previous[bone.name] = rotation.copy()
            bone.rotation_quaternion = rotation
            bone.location = rest.inverted() @ v(offsets.get(bone.name, (0, 0, 0)))
            bone.keyframe_insert('rotation_quaternion', frame=frame, group=bone.name)
            if bone.name in ('root', 'hips'):
                bone.keyframe_insert('location', frame=frame, group=bone.name)
    action.use_frame_range = True
    action.frame_start, action.frame_end = frames[0], frames[-1]
    return action


def set_action(arm, action, frame):
    data = arm.animation_data_create()
    data.action = action
    data.action_slot = action.slots[0]
    bpy.context.scene.frame_set(frame)
    bpy.context.view_layer.update()


def export_glb(path, objects, animated):
    activate(objects[0], objects[1:])
    options = dict(filepath=str(path), export_format='GLB', use_selection=True, export_yup=True,
                   export_apply=False, export_skins=True, export_influence_nb=4, export_def_bones=True,
                   export_animations=animated, export_animation_mode='ACTIONS', export_force_sampling=True,
                   export_anim_slide_to_zero=True, export_image_format='WEBP', export_image_quality=82,
                   export_image_webp_fallback=False, export_rest_position_armature=True, export_tangents=True,
                   export_cameras=False, export_lights=False, export_morph=False, export_vertex_color='NONE',
                   export_draco_mesh_compression_enable=False, export_meshopt_compression_enable=False)
    available = bpy.ops.export_scene.gltf.get_rna_type().properties
    result = bpy.ops.export_scene.gltf(**{k: val for k, val in options.items() if k in available})
    assert result == {'FINISHED'} and path.is_file()


def read_glb(path):
    raw = path.read_bytes()
    magic, version, length, json_size, kind = struct.unpack_from('<4sIIII', raw)
    assert (magic, version, length, kind) == (b'glTF', 2, len(raw), 0x4E4F534A)
    doc = json.loads(raw[20:20 + json_size])
    blob = memoryview(raw)[28 + json_size:]
    def accessor(index):
        a = doc['accessors'][index]
        view = doc['bufferViews'][a['bufferView']]
        components = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
        dtype = np.dtype({5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[a['componentType']])
        arr = np.ndarray((a['count'], components), dtype=dtype, buffer=blob,
                         offset=view.get('byteOffset', 0) + a.get('byteOffset', 0),
                         strides=(view.get('byteStride', components * dtype.itemsize), dtype.itemsize))
        if a.get('normalized'):
            return arr.astype(float) / np.iinfo(dtype).max
        return arr
    return doc, blob, accessor


def use_exported_atlas(obj, path, staging):
    doc, blob, _ = read_glb(path)
    shader = obj.data.materials[0].node_tree.nodes.get('Principled BSDF')
    albedo = shader.inputs['Base Color'].links[0].from_node
    relief = shader.inputs['Normal'].links[0].from_node.inputs['Color'].links[0].from_node
    surface = shader.inputs['Roughness'].links[0].from_node.inputs[0].links[0].from_node
    material = doc['materials'][0]
    pbr = material['pbrMetallicRoughness']
    for node, source in [(albedo, pbr['baseColorTexture']), (relief, material['normalTexture']),
                         (surface, pbr['metallicRoughnessTexture'])]:
        texture = doc['textures'][source['index']]['extensions']['EXT_texture_webp']
        image = doc['images'][texture['source']]
        view = doc['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        file = staging / f"{path.stem}-{texture['source']}.webp"
        file.write_bytes(blob[start:start + view['byteLength']])
        node.image = bpy.data.images.load(str(file))
        node.image.colorspace_settings.name = 'sRGB' if node == albedo else 'Non-Color'


def studio_light(name, at, target, power, size, color):
    light = bpy.data.lights.new(name, 'AREA')
    light.energy, light.shape, light.size, light.color = power, 'DISK', size, color
    obj = object_from_data(name, light)
    obj.location = at
    obj.rotation_euler = (v(target) - v(at)).to_track_quat('-Z', 'Y').to_euler()
    return obj


def projected_vertices(obj):
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    return [evaluated.matrix_world @ vert.co for vert in evaluated.data.vertices]


def fit_camera(camera, direction, points, aspect, padding):
    rotation = unit(direction).to_track_quat('Z', 'Y')
    local = [rotation.inverted() @ p for p in points]
    low = v(tuple(min(p[i] for p in local) for i in range(3)))
    high = v(tuple(max(p[i] for p in local) for i in range(3)))
    center = (low + high) / 2
    camera.location = rotation @ (center + v((0, 0, 170)))
    camera.rotation_euler = rotation.to_euler()
    camera.data.ortho_scale = max((high.x - low.x) / min(aspect, 1),
                                  (high.y - low.y) * max(aspect, 1)) * padding


def compose_sheet(path, files, labels, title, subtitle):
    tile_w, tile_h = imbuf.load(str(files[0])).size
    factor = tile_w / 544
    def px(x):
        return round(x * factor)
    pad, gap, top, caption, bottom = map(px, (22, 10, 91, 37, 28))
    width = 2 * pad + 3 * tile_w + 2 * gap
    height = top + 2 * (tile_h + caption) + gap + bottom
    sheet = imbuf.new((width, height))
    dark = (37, 43, 41)
    copper = (166, 76, 40)
    with sheet.with_buffer(write=True) as buf:
        canvas = np.asarray(buf)[::-1]
        canvas[:, :, :] = (238, 233, 217, 255)
        canvas[px(12):px(15), pad:width - pad, :3] = dark
        canvas[-px(18):-px(17), pad:width - pad, :3] = (134, 126, 109)
        y, x = np.mgrid[0:tile_h, 0:tile_w]
        glow = np.clip(1 - ((x / tile_w - 0.46) ** 2 * 1.4 + (y / tile_h - 0.41) ** 2 * 1.25), 0, 1)
        for i, file in enumerate(files):
            col, row = i % 3, i // 3
            left, upper = pad + col * (tile_w + gap), top + row * (tile_h + caption + gap)
            plate = imbuf.load(str(file))
            with plate.with_buffer() as plate_buf:
                rgba = np.asarray(plate_buf)[::-1].astype(np.float32) / 255
                alpha = rgba[:, :, 3:4]
                bg = np.array((165, 157, 140)) + glow[:, :, None] * np.array((55, 55, 53))
                canvas[upper:upper + tile_h, left:left + tile_w, :3] = np.clip(
                    rgba[:, :, :3] * alpha * 255 + bg * (1 - alpha), 0, 255).astype('uint8')
            plate.free()
            under = upper + tile_h
            canvas[under:under + px(2), left:left + tile_w, :3] = dark
            canvas[under + px(11):under + px(24), left:left + px(4), :3] = copper
    def font(paths):
        return next((blf.load(str(p)) for p in map(Path, paths) if p.is_file()), 0)
    bold = font(['/usr/share/fonts/truetype/lato/Lato-Heavy.ttf'])
    regular = font(['/usr/share/fonts/truetype/lato/Lato-Regular.ttf'])
    def lettering(font_id, size, x, baseline, msg, color=dark):
        with blf.bind_imbuf(font_id, sheet):
            blf.size(font_id, px(size))
            blf.color(font_id, *(c / 255 for c in color), 1)
            blf.position(font_id, x, height - baseline, 0)
            blf.draw_buffer(font_id, msg)
    lettering(bold, 13, pad, px(36), subtitle, copper)
    lettering(bold, 40, pad - px(1), px(77), title)
    lettering(bold, 20, width - pad - px(199), px(52), 'H E A V Y S I M')
    lettering(regular, 13, width - pad - px(199), px(73), 'CHARACTER MODEL SHEET')
    for i, (label, description) in enumerate(labels):
        left = pad + i % 3 * (tile_w + gap)
        base = top + i // 3 * (tile_h + caption + gap) + tile_h + px(24)
        lettering(bold, 16, left + px(12), base, label)
        blf.size(regular, px(13))
        text_width = blf.dimensions(regular, description)[0]
        lettering(regular, 13, left + tile_w - text_width - px(4), base, description, (81, 80, 68))
    path.parent.mkdir(parents=True, exist_ok=True)
    imbuf.write(sheet, filepath=str(path))
    sheet.free()


def contact_sheet(path, actor, arm, weapon, mount, views, title, subtitle, study=False):
    scene = bpy.context.scene
    camera = object_from_data('Inspection camera', bpy.data.cameras.new('Inspection lens'))
    camera.data.type, camera.data.clip_end = 'ORTHO', 6000
    scene.camera = camera
    studio_light('Late sun softbox', (-58, -74, 116), (0, 0, 42), 137000, 41, (1, 0.83, 0.65))
    studio_light('Sky bounce', (59, -50, 80), (0, 0, 45), 49500, 68, (0.73, 0.85, 1))
    studio_light('Sandstone rim', (17, 66, 108), (0, 0, 49), 143000, 36, (1, 0.81, 0.58))
    bpy.ops.mesh.primitive_plane_add(size=5000, location=(0, 0, -0.12))
    ground = bpy.context.object
    ground.is_shadow_catcher = True
    scene.cycles.samples = 12 if study else 36
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.render.film_transparent = True
    scene.render.resolution_x = 360 if study else 544
    scene.render.resolution_y = 360 if study else 544
    scene.render.resolution_percentage = 100
    scene.render.use_persistent_data = True
    socket = arm.pose.bones['weapon_R']
    with tempfile.TemporaryDirectory(prefix='heavysim-plates-') as tmp:
        images = []
        for i, (label, detail, action, frame, direction, crop) in enumerate(views):
            ground.hide_render = bool(crop) or action == 'jump_tuck'
            set_action(arm, bpy.data.actions[action], frame)
            weapon.matrix_world = arm.matrix_world @ socket.matrix @ socket.bone.matrix_local.inverted() @ mount
            bpy.context.view_layer.update()
            if crop:
                target, scale = crop
                camera.rotation_euler = unit(direction).to_track_quat('Z', 'Y').to_euler()
                camera.location = v(target) + unit(direction) * 170
                camera.data.ortho_scale = scale
            else:
                points = projected_vertices(actor) + projected_vertices(weapon)
                fit_camera(camera, direction, points, 1, 1.12)
            file = Path(tmp) / f'{i}.png'
            scene.render.filepath = str(file)
            print(f'Render {label}', flush=True)
            bpy.ops.render.render(write_still=True)
            images.append(file)
        compose_sheet(path, images, [view[:2] for view in views], title, subtitle)
    weapon.matrix_world = Matrix.Identity(4)
