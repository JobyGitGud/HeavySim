import math
import os
import socket
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import bpy
import imbuf
import numpy as np
from mathutils import Matrix, Quaternion

import common_rig as rig
from common_rig import FORWARD, RIGHT, TAU, UP, Sculpt, disk, horizontal_loft, oval, panel, ribbon
from common_rig import section_along, sweep, unit, v


ROOT = HERE.parents[1]
MODELS = ROOT / 'public' / 'models'
SHEET = HERE / 'renders' / 'rocket_trooper_sheet.png'
SOCKET = v((-9.15, -6.6, 58.3))
YAW = Matrix.Rotation(math.radians(15), 3, 'Z')
MOUNT = Matrix.Translation(SOCKET) @ YAW.to_4x4()
ARMS = {
    'R': [(-10.1, 0.0, 60.3), (-15.15, -1.2, 49.65), (-10.45, -6.4, 55.9), (-9.15, -6.6, 58.35)],
    'L': [(10.1, 0.0, 60.3), (9.3, -10.8, 52.8), (-2.7, -15.9, 55.8), (-5.65, -17.8, 57.8)],
}
LEGS = {
    'R': [(-5.15, -0.1, 39), (-8.10, -5.30, 21.0), (-8.86, -3.0, 6.1)],
    'L': [(5.15, 0.7, 39), (7.68, 0.9, 21.15), (8.50, 5.05, 6.1)],
}
FACE_X = (0, 0.15, 0.27, 0.43, 0.63, 0.81, 0.95, 1)
HEAD = [
    (64.65, 2.8, 2.4, [-4.30, -4.29, -4.28, -4.16, -3.9, -3.51, -2.64, -1.39]),
    (65.25, 4.00, 3.0, [-5.1, -5.09, -5.05, -4.98, -4.55, -3.91, -2.75, -0.62]),
    (66.12, 4.98, 3.7, [-5.39, -5.55, -5.47, -5.20, -4.64, -4.01, -2.97, -0.35]),
    (67.04, 5.18, 4.4, [-5.02, -5.06, -5.08, -4.94, -4.51, -4.02, -2.94, -0.22]),
    (67.88, 5.22, 4.7, [-5.40, -5.31, -5.21, -4.85, -4.49, -4.08, -2.97, -0.12]),
    (68.78, 5.24, 4.8, [-5.52, -5.43, -5.18, -4.71, -4.64, -4.40, -3.20, -0.02]),
    (69.28, 5.36, 4.9, [-6.55, -6.28, -5.87, -4.73, -5.04, -4.77, -3.36, 0.00]),
    (69.83, 5.52, 5.0, [-7.55, -7.02, -5.96, -4.95, -5.48, -5.00, -3.44, 0.02]),
    (70.42, 5.54, 5.0, [-6.99, -6.08, -5.16, -4.76, -5.22, -4.82, -3.46, 0.02]),
    (71.40, 5.50, 5.0, [-6.08, -5.30, -4.79, -4.55, -4.62, -4.37, -3.27, 0.05]),
    (72.42, 5.57, 5.0, [-5.82, -5.56, -5.25, -5.20, -5.23, -4.72, -3.38, 0.07]),
    (73.43, 5.69, 5.0, [-5.51, -5.52, -5.48, -5.39, -5.15, -4.71, -3.43, 0.08]),
    (74.88, 5.67, 4.9, [-5.39, -5.38, -5.32, -5.22, -4.98, -4.51, -3.32, 0.11]),
    (76.15, 4.75, 4.4, [-4.58, -4.54, -4.49, -4.38, -4.17, -3.82, -2.62, 0.12]),
]


def paints():
    recipes = [
        ('Canvas', '284c71 3d70a9 588bb7', 0.84), ('Blue seam', '293e51 335777 47769a', 0.84),
        ('Cuff', '466b89 648caf 819eb5', 0.83), ('Deep blue', '203444 2d4a63 446982', 0.88),
        ('Khaki', '76654e a28b68 bba482', 0.88), ('Fatigue seam', '79694f 97855f af9b75', 0.89),
        ('Gaiter', '5a5144 766b56 8d8169', 0.85), ('Leather', '674331 87593d ac7952', 0.60),
        ('Leather edge', '795138 a6754f c39366', 0.69), ('Glove', '322f2c 483e35 615346', 0.63),
        ('Boot', '3f352e 5a483b 796351', 0.59), ('Sole', '302f2e 3f3c36 504a3e', 0.83),
        ('Lacing', 'a48963 c0a57d d0bca0', 0.78), ('Olive', '404c42 5c6753 848970', 0.62, 0.26),
        ('Helmet edge', '686b5e 93957d b2af91', 0.44, 0.49), ('Parka olive', '696952 8a8967 aaa17c', 0.86),
        ('Pine', '40483e 58634c 748066', 0.54, 0.31), ('Iron', '38464a 536166 73817e', 0.40, 0.69),
        ('Black iron', '263437 39464a 556260', 0.48, 0.59), ('Brass', '94733f bd9658 d9b778', 0.34, 0.67),
        ('Copper', '9a5339 c27e4d e8aa6b', 0.32, 0.63), ('Ivory ink', 'c1af83 ded0a3 e8dcb7', 0.76),
        ('Ochre ink', 'b37932 d9a649 edc372', 0.74), ('Field orange', '9d4e32 bd6941 d48b58', 0.71),
        ('Skin', 'ac6c49 c5875d dea77b', 0.66, 0, 0.045, 1.2, 1.35),
        ('Cheek', 'b37050 c78562 de9b71', 0.68, 0, 0.04, 1.2, 1.45),
        ('Jaw', '856c5b ae8367 ca9b7a', 0.79, 0, 0.095, 1.9, 1.4),
        ('Sienna', '9b6453 b47c64 c99576', 0.71, 0, 0.04, 1.4, 1.45),
        ('Lip', '995e51 b97765 cd9178', 0.61, 0, 0.025, 1, 1.65),
        ('Mouth', '543a35 734c40 8c604d', 0.80, 0, 0.02, 1, 1.75),
        ('Hair', '3c302b 513b31 724f3a', 0.81, 0, 0.055, 1, 1.6),
        ('Sclera', 'ad9273 cfbd99 e8d9b7', 0.41, 0, 0.012, 1, 2.2),
        ('Iris', '454738 737650 998b55', 0.40, 0, 0.01, 1, 2.3),
        ('Pupil', '272e2b 34392f 434637', 0.35, 0, 0.01, 1, 2.3),
    ]
    for name, palette, *values in recipes:
        rig.paint(name, palette.split(), *values)
    portrait = bpy.data.materials['Skin'].copy()
    portrait.name = 'Portrait'
    portrait['texel'] = 2.35
    tree = portrait.node_tree
    zones = tree.nodes.new('ShaderNodeVertexColor')
    zones.layer_name = 'Portrait planes'
    base = tree.nodes['Principled BSDF'].inputs['Base Color']
    pigment = tree.nodes.new('ShaderNodeMixRGB')
    pigment.inputs[0].default_value = 0.72
    tree.links.new(base.links[0].from_socket, pigment.inputs[1])
    tree.links.new(zones.outputs['Color'], pigment.inputs[2])
    tree.links.new(pigment.outputs[0], base)
    dots = tree.nodes.new('ShaderNodeTexVoronoi')
    dots.feature = 'F1'
    dots.inputs['Scale'].default_value = 3.3
    coords = next(n for n in tree.nodes if n.bl_idname == 'ShaderNodeTexCoord')
    tree.links.new(coords.outputs['Object'], dots.inputs['Vector'])
    stipple = tree.nodes.new('ShaderNodeMapRange')
    stipple.inputs['From Min'].default_value = 0.16
    stipple.inputs['From Max'].default_value = 0.37
    stipple.inputs['To Min'].default_value = 0.77
    stipple.inputs['To Max'].default_value = 1.0
    tree.links.new(dots.outputs['Distance'], stipple.inputs[0])
    height = next(n for n in tree.nodes if n.bl_idname == 'ShaderNodeSeparateXYZ')
    beard = tree.nodes.new('ShaderNodeMapRange')
    beard.inputs['From Min'].default_value = 66.9
    beard.inputs['From Max'].default_value = 69.6
    beard.inputs['To Min'].default_value = 0.83
    beard.inputs['To Max'].default_value = 0.12
    tree.links.new(height.outputs['Z'], beard.inputs[0])
    glaze = tree.nodes.new('ShaderNodeMixRGB')
    glaze.blend_type = 'MULTIPLY'
    tree.links.new(beard.outputs[0], glaze.inputs[0])
    tree.links.new(pigment.outputs[0], glaze.inputs[1])
    tree.links.new(stipple.outputs[0], glaze.inputs[2])
    tree.links.new(glaze.outputs[0], base)


def interp(z, data):
    return float(np.interp(z, [p[0] for p in data], [p[1] for p in data]))


def facial_height(z, width, x, y):
    u = min(1, abs(x) / width)
    lower = max(0, min(1, (70.5 - z) / 4.4))
    jaw = max(0, min(1, (y + 4.0) / 7.7)) ** 1.32 * 2.55 * lower
    cheek = 0.79 * math.exp(-((z - 69.64) / 1.18) ** 2) * math.sin(u * math.pi * 0.76) ** 2 * u
    chin = 0.45 * math.exp(-((z - 65.5) / 1.25) ** 2) * u ** 1.75
    return z + jaw + cheek + chin


def face_y(x, z):
    samples = []
    for h, width, _, front in HEAD:
        y = float(np.interp(abs(x) / width, FACE_X, front))
        samples.append((facial_height(h, width, x, y), y))
    return interp(z, samples)


def head_ring(row):
    z, width, back, front = row
    side = [(x * width, y) for x, y in zip(FACE_X, front)]
    points = [(-x, y) for x, y in side[:0:-1]] + side
    points += [(width * math.cos(i * math.pi / 8), front[-1] + back * math.sin(i * math.pi / 8))
               for i in range(1, 8)]
    return [(x, y, facial_height(z, width, x, y)) for x, y in points]


def mix_dict(a, b, t):
    return {k: w for k, w in ((a, 1 - t), (b, t)) if w > 0}


def body_mesh():
    body = Sculpt('Continuous anatomical shell')
    rows = [(37.7, 8.2, 5.0), (40.2, 9.0, 5.25), (44.7, 7.45, 4.4),
            (49.3, 8.2, 4.95), (53.4, 9.85, 5.55), (56.4, 11.2, 5.62),
            (61.65, 10.6, 4.65), (62.9, 6.9, 3.95), (63.55, 3.0, 2.75),
            (65.05, 3.08, 2.85)]
    torso = []
    for i, (z, rx, ry) in enumerate(rows):
        body.guide = ({'hips': 1} if i <= 1 else mix_dict('hips', 'spine', 0.4) if i == 2
                      else mix_dict('spine', 'chest', 0.20 if i == 3 else 0.77) if i < 5
                      else {'chest': 1} if i < 8 else {'neck': 1})
        points = oval((0, 0.38, z), rx, ry, 16, 0.88)
        if i == 0:
            for p in points:
                p.z += 1.3 * abs(p.x) / rx
        if i == 6:
            for p in points:
                p.z -= 1.1 * (abs(p.x) / rx) ** 3
        if i == 7:
            for p in points:
                p.z -= 0.8 * abs(p.x) / rx
        ring = body.ring(points)
        if i in (0, 1):
            for index in ring:
                x = body.verts[index].x
                side_fraction = min(1, abs(x) / rx)
                follow = 0.12 + 0.42 * side_fraction if i == 0 else 0.025 + 0.17 * side_fraction
                left = float(np.clip(0.5 + x / 6, 0, 1))
                body.guides[index] = {'hips': 1 - follow, 'thigh.L': left * follow, 'thigh.R': (1 - left) * follow}
        if i in (5, 6):
            for index in ring:
                x = body.verts[index].x
                fraction = max(0, (abs(x) / rx - 0.55) / 0.45)
                if fraction:
                    side = 'L' if x > 0 else 'R'
                    body.guides[index] = {'chest': 1 - fraction * 0.43, 'clavicle.' + side: fraction * 0.22,
                                          'upper_arm.' + side: fraction * 0.21}
        torso.append(ring)
    for i, (a, b) in enumerate(zip(torso, torso[1:])):
        for j in range(16):
            if i == 5 and j in (2, 3, 4, 5, 10, 11, 12, 13):
                continue
            k = (j + 1) % 16
            body.face((a[j], a[k], b[k], b[j]), 'Khaki' if i < 2 else 'Deep blue' if i < 7 else 'Skin')
    body.guide = {'hips': 1}
    crotch = body.ring([(0, 2.48, 36.75), (0, 0.3, 36.3), (0, -2.1, 36.6)])
    for side, sign in [('L', 1), ('R', -1)]:
        thigh, shin, foot = [f'{name}.{side}' for name in ('thigh', 'shin', 'foot')]
        hip, knee, ankle = map(v, LEGS[side])
        opening = (torso[0][:9] + crotch if sign == 1 else
                   torso[0][8:] + [torso[0][0]] + list(reversed(crotch)))
        previous = None
        for z, rx, ry, shift, guide, crease in [
            (35.9, 4.86, 5.24, 0, mix_dict('hips', thigh, 0.76), 0.1),
            (32.3, 5.11, 5.15, -0.3, {thigh: 1}, 0.38),
            (27.2, 4.34, 4.26, -0.32, {thigh: 1}, 0.56),
            (24.3, 3.93, 4.12, -0.22, mix_dict(thigh, shin, 0.07), -0.62),
            (23.6, 3.50, 3.47, -0.32, mix_dict(thigh, shin, 0.16), -0.69),
            (21.2, 3.54, 3.46, 0, mix_dict(thigh, shin, 0.43), 0.52),
            (19.55, 4.04, 3.80, 0.25, mix_dict(thigh, shin, 0.79), 0.68),
            (18.7, 3.25, 3.12, 0.42, {shin: 1}, 0.66),
            (15.2, 3.6, 3.34, 0.51, {shin: 1}, -0.66),
            (13.5, 3.97, 3.70, 0.32, {shin: 1}, -0.72),
            (12.7, 3.47, 3.12, 0.16, {shin: 1}, -0.48),
            (11.8, 2.42, 2.23, 0, {shin: 1}, 0.12),
            (6.5, 1.97, 1.94, 0, mix_dict(shin, foot, 0.42), 0),
            (2.1, 1.95, 2.4, -0.62, {foot: 1}, 0),
        ]:
            center = (knee.lerp(hip, (z - knee.z) / (hip.z - knee.z)) if z >= knee.z else
                      ankle.lerp(knee, (z - ankle.z) / (knee.z - ankle.z)))
            center.y += shift
            pts = oval(center, rx, ry, 12, 0.92)
            fold = {24.3: (3.77, 0.50), 23.6: (3.70, 0.50), 19.55: (3.56, 2.85),
                    18.7: (3.52, 2.85), 13.5: (3.54, -0.83), 12.7: (3.48, -0.83)}
            for index, p in enumerate(pts):
                angle = TAU * index * sign / 12
                local = 1.0
                if z in fold:
                    baseline, azimuth = fold[z]
                    local = 0.12 + 0.88 * ((1 + math.cos(angle - azimuth - sign * 0.58)) / 2) ** 1.6
                    p.x = center.x + (p.x - center.x) * ((1 - local) * baseline / rx + local)
                    p.y = center.y + (p.y - center.y) * ((1 - local) * baseline / ry + local)
                p.z += (1.07 + 0.42 * local) * crease * (math.sin(angle) * 0.83 - math.cos(angle) * 0.55)
                p.z += 0.26 * math.sin(2 * angle + 0.1 * z + sign)
            body.guide = guide
            ring = body.ring(pts)
            if 15 <= z <= 27.2:
                for index in ring:
                    t = float(np.clip((knee.z + 6 - body.verts[index].z) / 12, 0, 1))
                    body.guides[index] = mix_dict(thigh, shin, t * t * (3 - 2 * t))
            if z in (35.9, 32.3):
                for index in ring:
                    side_distance = min(1, abs(body.verts[index].x) / 4.75)
                    influence = 0.28 + 0.52 * side_distance if z == 35.9 else 0.76 + 0.24 * side_distance
                    body.guides[index] = mix_dict('hips', thigh, influence)
            if previous is None:
                body.join(body.match(ring, opening), ring, 'Khaki')
            else:
                body.join(previous, ring, 'Khaki' if z > 12 else 'Gaiter')
                if z in (23.6, 18.7, 12.7):
                    for j in range(12):
                        if math.cos(TAU * (j + 0.5) * sign / 12 - fold[z][1] - sign * 0.58) > 0.75:
                            body.face_paints[-12 + j] = 'Fatigue seam'
            previous = ring
        body.face(previous, 'Boot')
        shoulder, elbow, wrist, palm = map(v, ARMS[side])
        upper, lower, hand = [f'{n}.{side}' for n in ('upper_arm', 'forearm', 'hand')]
        at = 2 if sign == 1 else 10
        opening = torso[5][at:at + 5] + torso[6][at:at + 5][::-1]
        cuts = [
            (shoulder.lerp(elbow, 0.12) + v((sign * 0.52, 0, 0.8)), 4.5, 4.45, {upper: 0.76, 'clavicle.' + side: 0.15, 'chest': 0.09}, 'Canvas'),
            (shoulder.lerp(elbow, 0.38), 4.16, 4.02, {upper: 1}, 'Canvas'),
            (shoulder.lerp(elbow, 0.67), 3.57, 3.5, {upper: 1}, 'Skin'),
            (shoulder.lerp(elbow, 0.83), 3.10, 3.10, mix_dict(upper, lower, 0.14), 'Skin'),
            (elbow, 2.88, 2.65, mix_dict(upper, lower, 0.50), 'Skin'),
            (elbow.lerp(wrist, 0.24), 3.07, 2.82, mix_dict(upper, lower, 0.88), 'Skin'),
            (elbow.lerp(wrist, 0.48), 2.69, 2.59, {lower: 1}, 'Skin'),
            (elbow.lerp(wrist, 0.83), 1.95, 1.95, {lower: 1}, 'Skin'),
            (wrist, 1.71, 1.67, mix_dict(lower, hand, 0.44), 'Glove'),
            (wrist.lerp(palm, 0.56), 2.00, 1.80, {hand: 1}, 'Glove'),
            (palm, 2.12, 1.73, {hand: 1}, 'Glove'),
            (palm + unit(palm - wrist) * 1.55, 1.63, 1.27, {hand: 1}, 'Glove'),
        ]
        previous = None
        hinge = unit((elbow - shoulder).cross(wrist - elbow))
        crease = unit(unit(shoulder - elbow) + unit(wrist - elbow))
        for i, (center, rx, ry, weights, paint) in enumerate(cuts):
            tangent = cuts[min(i + 1, len(cuts) - 1)][0] - (cuts[i - 1][0] if i else shoulder + v((-sign * 2, 0, 1.4)))
            body.guide = weights
            pts = section_along(center, tangent, rx, ry, 10, hinge, 0.91 if i < 9 else 0.73)
            if i in (3, 4, 5):
                inward = unit(crease - unit(tangent) * unit(tangent).dot(crease))
                pinch = 0.54 if i == 4 else 0.24
                pts = [p - inward * max(0, (p - center).dot(inward)) * pinch for p in pts]
            ring = body.ring(pts)
            if previous is None:
                align = body.match(ring, opening)
                body.join(align, ring, 'Canvas')
            else:
                body.join(previous, ring, paint)
            previous = ring
        body.face(previous, 'Glove')
    previous = torso[-1]
    for i, row in enumerate(HEAD):
        body.guide = mix_dict('head', 'jaw', (0.45, 0.49, 0.47, 0.38, 0.16)[i]) if i < 5 else {'head': 1}
        ring = body.ring(head_ring(row))
        if i == 0:
            previous = body.match(ring, previous)
        body.join(previous, ring, 'Portrait')
        previous = ring
    body.face(previous, 'Skin')
    obj = body.object()
    zone = obj.data.color_attributes.new(name='Portrait planes', type='FLOAT_COLOR', domain='POINT')
    colors = {name: np.array(rig.srgb(code)[:3]) for name, code in {
        'skin': 'c78a65', 'beard': '877668', 'chin': 'ae8a74', 'malar': 'c27a58',
        'nose': 'ab6349', 'socket': '987658', 'temple': 'ab775c'}.items()}
    for vert in obj.data.vertices:
        x, y, z = vert.co
        x = abs(x)
        color = colors['skin'].copy()
        def blend(area, influence):
            nonlocal color
            t = min(1, max(0, influence))
            color = color * (1 - t) + colors[area] * t
        blend('temple', (x - 4.1) / 1.8)
        blend('malar', math.exp(-((x - 3.55) / 1.47) ** 2 - ((z - 69.88) / 0.94) ** 2))
        blend('socket', 0.62 * math.exp(-((x - 2.7) / 1.7) ** 2 - ((z - 71.55) / 0.94) ** 2))
        blend('nose', 0.75 * math.exp(-(x / 1.43) ** 2 - ((z - 69.65) / 0.65) ** 2))
        beard_line = 67.15 + 2.75 * (min(1, x / 5.6) ** 2.25)
        blend('beard', (beard_line - z) / 1.45)
        blend('chin', 0.66 * math.exp(-(x / 2.52) ** 2 - ((z - 66.10) / 0.63) ** 2))
        zone.data[vert.index].color = (*color, 1)
    return obj, body.guides


def trooper_rig():
    axial = [(0, 0.3, 38.3), (0, 0.35, 45.1), (0, 0.35, 52.7),
             (0, 0.3, 62.4), (0, 0.3, 65.7), (0, 0.3, 76.8)]
    legs = {side: [*chain, (chain[-1][0], chain[-1][1] - 5.7, 2)] for side, chain in LEGS.items()}
    return rig.make_armature('North Star · rig', axial, ((0, 0.2, 69.1), (0, -3.6, 65.7)),
                             (0, 0.3, 60.1), ARMS, legs, SOCKET, YAW)


def badge(draft, center, u, up, radius, paint='Ivory ink'):
    c, u, up = v(center), unit(u), unit(up)
    n = unit(u.cross(up))
    outline = []
    for i in range(8):
        angle = i * TAU / 8
        r = (radius if i % 4 == 0 else radius * 0.71) if i % 2 == 0 else radius * 0.24
        outline.append(c + u * (math.sin(angle) * r) + up * (math.cos(angle) * r))
    mid = draft.vertex(c + n * 0.075)
    edges = draft.ring(outline)
    for i in range(8):
        draft.face((mid, edges[i], edges[(i + 1) % 8]), paint if i % 2 == 0 else 'Ochre ink', False)


def face_detail(draft, mouth):
    def facepoint(x, z, relief):
        return v((x, face_y(x, z) - relief, z))
    def skin_strip(side, coords, color):
        vertices = []
        for x, z, half, lift in coords:
            vertices.append(draft.ring([facepoint(side * x, z - half, lift),
                                        facepoint(side * x, z, lift + half * 0.37),
                                        facepoint(side * x, z + half, lift)]))
        for a, b in zip(vertices, vertices[1:]):
            for j in range(2):
                draft.face((a[j], b[j], b[j + 1], a[j + 1]), color)
    for s in (-1, 1):
        eye_shift = 0.055 if s == 1 else 0
        xs = [0.97, 1.29, 1.89, 2.53, 3.05, 3.59, 3.86]
        top = [71.28, 71.45, 71.65, 71.75, 71.81, 71.78, 71.64]
        bottom = [71.28, 71.14, 71.03, 71.08, 71.21, 71.44, 71.64]
        def eye_surface(x, z):
            w = max(0, 1 - ((x - 2.38) / 1.72) ** 2)
            return facepoint(s * x, z + eye_shift, 0.032 + w * 0.29)
        rows = []
        for x, lo, hi in zip(xs, bottom, top):
            rows.append(draft.ring([eye_surface(x, lo), eye_surface(x, (lo + hi) * 0.5),
                                    eye_surface(x, hi)]))
        for a, b in zip(rows, rows[1:]):
            for j in range(2):
                draft.face((a[j], b[j], b[j + 1], a[j + 1]), 'Sclera')
        cx, cz = 2.26, 71.44
        def eye_disk(x0, z0, radius_x, radius_z, lift, paint):
            pts = []
            for i in range(12):
                t = TAU * i / 12
                x = x0 + radius_x * math.cos(t)
                z = min(interp(x, list(zip(xs, top))) - 0.018,
                        max(interp(x, list(zip(xs, bottom))) + 0.018, z0 + radius_z * math.sin(t)))
                pts.append(eye_surface(x, z) + FORWARD * lift)
            ring = draft.ring(pts)
            center = draft.vertex(eye_surface(x0, z0) + FORWARD * (lift + 0.035))
            for i in range(12):
                draft.face((ring[i - 1], ring[i], center), paint)
        eye_disk(cx, cz, 0.53, 0.56, 0.048, 'Pupil')
        eye_disk(cx, cz, 0.42, 0.45, 0.112, 'Iris')
        eye_disk(cx, cz + 0.025, 0.235, 0.29, 0.174, 'Pupil')
        eye_disk(cx - 0.13 * s, cz + 0.17, 0.086, 0.097, 0.239, 'Sclera')
        for upper in (False, True):
            grid = []
            for j, x in enumerate(xs):
                z = (top if upper else bottom)[j]
                thickness = (0.08 + (0.28 if upper else 0.18) * math.sin(math.pi * j / 6)) * (1 if upper else -1)
                a = eye_surface(x, z)
                b = eye_surface(x, z + thickness * 0.27) + FORWARD * 0.018
                c = facepoint(s * x, z + eye_shift + thickness * 1.9, -0.055)
                grid.append(draft.ring([a, b, c]))
            for a, b in zip(grid, grid[1:]):
                draft.face((a[0], b[0], b[1], a[1]), 'Mouth' if upper else 'Cheek')
                draft.face((a[1], b[1], b[2], a[2]), 'Skin' if upper else 'Cheek')
        lift = eye_shift * 1.9
        skin_strip(s, [(0.66, 71.96, 0.045, 0.052), (0.96, 71.99, 0.19, 0.096),
                       (1.27, 72.04, 0.235, 0.114), (1.76, 72.18, 0.22, 0.102),
                       (2.32, 72.34 + lift, 0.23, 0.095), (2.94, 72.48 + lift, 0.20, 0.083),
                       (3.47, 72.54 + lift, 0.17, 0.079), (3.89, 72.49, 0.12, 0.074),
                       (4.36, 72.35, 0.026, 0.046)], 'Hair')
        skin_strip(s, [(0.55, 69.36, 0.035, 0.094), (0.86, 69.42, 0.105, 0.13),
                       (1.16, 69.43, 0.082, 0.12), (1.38, 69.39, 0.02, 0.085)], 'Mouth')
        ear_u, ear_up = unit((s * 0.29, 0.95, -0.06)), unit((s * 0.14, 0.02, 1))
        center = v((s * 5.34, 0.17, 70.29))
        outline = [(-0.78, 1.38), (-0.39, 1.84), (0.38, 1.83), (0.81, 1.32), (0.87, 0.63),
                   (0.52, -0.43), (0.12, -1.49), (-0.34, -1.55), (-0.65, -1.13), (-0.79, -0.26)]
        rings = []
        for factor, h in [(0.86, -0.10), (1.03, 0.28), (0.87, 0.68), (0.60, 0.64), (0.36, 0.40)]:
            rings.append(draft.ring([center + x * factor * ear_u + y * factor * ear_up + RIGHT * (s * h)
                                     for x, y in outline]))
        for j, (a, b) in enumerate(zip(rings, rings[1:])):
            draft.join(a, b, 'Sienna' if j == 3 else 'Skin')
        draft.face(rings[-1], 'Sienna')
        hairline = [(4.95, -3.70, 74.03), (5.66, -1.79, 73.81), (5.64, -0.83, 72.70),
                    (5.46, -1.26, 70.54), (5.48, -1.67, 70.33), (5.30, -2.35, 71.18), (5.33, -2.53, 72.56)]
        draft.patch([(s * x, y, z) for x, y, z in hairline], 'Hair')
    bridge = []
    for z, width, lift in [(72.45, 0.69, 0.08), (71.69, 0.73, 0.24), (70.72, 0.71, 0.32),
                           (69.94, 0.85, 0.38), (69.66, 1.02, 0.40), (69.38, 1.37, 0.28),
                           (69.18, 1.29, 0.16), (69.02, 0.69, 0.08)]:
        row = []
        for fraction in (-1, -0.65, -0.29, 0, 0.29, 0.65, 1):
            x = width * fraction
            h = z + (0.23 * abs(fraction) if z < 69.40 else 0)
            amount = lift * (1 - abs(fraction) ** 1.75) - 0.035
            if 69.17 < z < 69.41:
                amount += 0.18 * math.exp(-((abs(fraction) - 0.69) / 0.24) ** 2)
            row.append(facepoint(x, h, amount))
        bridge.append(draft.ring(row))
    for i, (a, b) in enumerate(zip(bridge, bridge[1:])):
        for j in range(6):
            color = 'Cheek' if i in (3, 4) else 'Sienna' if i >= 5 else 'Skin'
            draft.face((a[j], a[j + 1], b[j + 1], b[j]), color)
    lip_x = [-2.13, -1.65, -0.92, -0.40, 0, 0.40, 0.92, 1.65, 2.13]
    grid = []
    for x in lip_x:
        w = max(0.04, 1 - (abs(x) / 2.15) ** 1.7)
        mid = 67.59 + 0.048 * x - 0.20 * (abs(x) / 2.13) ** 1.25
        cupid = 0.10 * math.exp(-((abs(x) - 0.55) / 0.42) ** 2)
        poses = [(mid - 0.46 * w, -0.045), (mid - 0.18 * w, 0.22 * w + 0.021),
                 (mid - 0.072 * w, 0.15 * w + 0.023), (mid + 0.102 * w, 0.14 * w + 0.03),
                 (mid + (0.21 + cupid) * w, 0.16 * w + 0.017), (mid + (0.32 + cupid) * w, -0.042)]
        grid.append(mouth.ring([facepoint(x, z, d) for z, d in poses]))
    for a, b in zip(grid, grid[1:]):
        for j, color in enumerate(('Skin', 'Cheek', 'Mouth', 'Lip', 'Skin')):
            mouth.face((a[j], b[j], b[j + 1], a[j + 1]), color)


def make_helmet(head):
    hair = []
    for band in range(3):
        row = []
        for i in range(13):
            angle = -0.21 + (math.pi + 0.42) * i / 12
            z = [69.86 - 1.50 * math.sin(angle) + 0.24 * math.cos(8 * angle), 71.40, 74.16][band]
            width = interp(z, [(r[0], r[1]) for r in HEAD])
            depth = interp(z, [(r[0], r[2]) for r in HEAD])
            side_y = interp(z, [(r[0], r[3][-1]) for r in HEAD])
            thickness = (0.15, 0.25, 0.18)[band]
            row.append(((width + thickness) * math.cos(angle),
                        side_y + (depth + thickness) * math.sin(angle), z))
        hair.append(head.ring(row))
    for a, b in zip(hair, hair[1:]):
        for i in range(12):
            head.face((a[i], a[i + 1], b[i + 1], b[i]), 'Hair')
    specs = [(73.86, 6.10, 5.77), (73.90, 7.96, 7.13), (74.03, 8.38, 7.56),
             (74.27, 8.38, 7.56), (74.40, 7.91, 7.16), (74.88, 6.39, 5.88),
             (75.38, 6.10, 5.67), (76.43, 5.86, 5.48), (77.50, 5.13, 4.88),
             (78.36, 3.95, 3.81), (78.90, 2.39, 2.28), (79.03, 0.94, 0.89)]
    rings = []
    for z, rx, ry in specs:
        pts = oval((0, 0.01, z), rx, ry, 20, 0.94)
        for p in pts:
            p.z += -0.11 * p.y * max(0, min(1, (78.6 - z) / 3.9)) - 0.17 * (p.x / rx) ** 2
        rings.append(pts)
    head.loft(rings, 'Olive', bands=['Black iron', 'Helmet edge', 'Helmet edge', 'Olive', 'Olive',
                                     'Olive', 'Olive', 'Olive', 'Olive', 'Olive', 'Olive'])
    badge(head, (0, -5.78, 76.30), RIGHT, (0, 0.22, 1), 0.95)
    for s in (-1, 1):
        disk(head, (s * 6.04, 0.3, 75.32), (s, 0, 0.13), 0.28, 0.2, 'Brass', 7)
        ribbon(head, [(s * 5.99, 1.05, 73.60), (s * 5.83, 1.25, 71.52),
                      (s * 5.61, 0.67, 69.12), (s * 5.13, -0.65, 67.78),
                      (s * 3.82, -0.62, 65.80), (s * 2.38, -1.20, 65.18)],
               [(0, 1, 0)] * 6, [0.73, 0.71, 0.69, 0.68, 0.68, 0.60], 'Leather', 0.17)
        panel(head, (s * 5.64, 0.70, 69.33), (0, s, 0), UP,
              [(-0.43, -0.34), (0.43, -0.34), (0.43, 0.34), (-0.43, 0.34)], 'Brass', 0.18)


def tunic(proxy):
    draft = Sculpt('Canvas field tunic')
    fit = []
    sections = [(37.37, 10.74, 6.60), (37.80, 10.60, 6.56), (40.8, 9.38, 5.78),
                (44.1, 8.48, 5.22), (46.4, 8.20, 4.99), (47.7, 8.73, 5.43),
                (50.1, 9.13, 5.62), (54.0, 10.70, 6.06), (57.4, 11.63, 6.13),
                (60.25, 11.81, 5.66), (61.8, 9.34, 4.91), (62.45, 6.60, 4.04), (63.12, 3.52, 3.12)]
    rings = []
    for j, (z, rx, ry) in enumerate(sections):
        points = oval((0, 0.33, z), rx, ry, 20, 0.89)
        for i, p in enumerate(points):
            t = TAU * i / 20
            folds = (math.sin(5 * t + 0.4 * j) * 0.23 + math.sin(8 * t + 1.2) * 0.14) * (1 if j < 7 else 0.35)
            p.x += math.sin(t) * folds
            p.y -= math.cos(t) * folds
            p.z -= (2.47 * max(0, -math.cos(t)) + 0.55 * math.sin(3 * t - 1)) * max(0, 1 - j / 4)
            if j in (5, 6):
                p.z += 0.62 * math.sin(2 * t + 0.8)
        rings.append(draft.ring(points))
        fit.extend([0.18 if 3 < j < 11 else 0.06] * 20)
    for j, (a, b) in enumerate(zip(rings, rings[1:])):
        draft.join(a, b, 'Blue seam' if j == 0 else 'Canvas')
    regions = [0] * len(draft.verts)
    for side, sign in [('L', 1), ('R', -1)]:
        shoulder, elbow, _, _ = map(v, ARMS[side])
        tangent = unit(elbow - shoulder)
        sections = []
        for f, rx, ry, shift in [(-0.11, 2.85, 3.45, -0.9), (0.085, 4.70, 4.72, 0.10),
                                 (0.32, 4.60, 4.29, 0.28), (0.48, 4.24, 4.06, 0.2),
                                 (0.54, 4.15, 3.88, 0), (0.59, 4.39, 4.02, 0.16),
                                 (0.70, 4.05, 3.78, 0.13), (0.74, 3.80, 3.55, 0)]:
            center = shoulder.lerp(elbow, f) + v((sign * shift, 0, 0))
            pts = section_along(center, tangent, rx, ry, 12, FORWARD)
            for i, p in enumerate(pts):
                p.z += 0.25 * math.sin(i * TAU / 12 + f * 2)
            sections.append(pts)
            fit.extend([0.09 if f < 0.48 else 0.04] * 12)
        sleeves = draft.loft(sections, 'Canvas', caps=False,
                   bands=['Canvas', 'Canvas', 'Canvas', 'Blue seam', 'Cuff', 'Cuff', 'Blue seam'])
        draft.face(sleeves[0][::-1], 'Canvas')
        regions.extend([sign] * (len(draft.verts) - len(regions)))
    obj = draft.object()
    attr = obj.data.attributes.new('Sleeve side', 'INT', 'POINT')
    attr.data.foreach_set('value', np.asarray(regions, dtype=np.int32))
    rig.fit_clothing(obj, proxy, 0.41, 0.22, fit)
    return obj


def tailor_weights(obj):
    regions = obj.data.attributes.get('Sleeve side')
    for vertex in obj.data.vertices:
        x, y, z = vertex.co
        sleeve = regions.data[vertex.index].value if regions else 0
        if sleeve:
            side = 'L' if sleeve > 0 else 'R'
            shoulder, elbow = map(v, ARMS[side][:2])
            along = (vertex.co - shoulder).dot(unit(elbow - shoulder)) / (elbow - shoulder).length
            cap = float(np.clip((0.21 - along) / 0.53, 0, 0.60))
            guide = {'clavicle.' + side: cap * 0.65, 'chest': cap * 0.35, 'upper_arm.' + side: 1 - cap}
            rig.guide_weights(obj, vertex, guide, 0.04)
        elif regions is None and z < 35.4:
            rig.guide_weights(obj, vertex, {'thigh.L': 1})
        elif z < 46:
            hem = min(1, (46 - z) / 8)
            front = float(np.clip((2.6 - y) / 8.6, 0, 1))
            follow = hem * (0.09 + front * 0.42)
            left = float(np.clip(0.5 + x / 8, 0, 1))
            guide = {'hips': 1 - follow, 'thigh.L': follow * left, 'thigh.R': follow * (1 - left)}
            rig.guide_weights(obj, vertex, guide, 0.025)
        else:
            if z < 50:
                guide = mix_dict('hips', 'spine', (z - 46) / 4)
            elif z < 56:
                guide = mix_dict('spine', 'chest', (z - 50) / 6)
            else:
                guide = {'chest': 1}
            rig.guide_weights(obj, vertex, guide, 0.28)
    if regions:
        obj.data.attributes.remove(regions)


def costume(canvas, chest, hips):
    for s in (-1, 1):
        collar = []
        for x, y, base, top in [(0, 3.40, 62.16, 64.30), (2.66, 2.70, 62.32, 64.38),
                                (4.02, 0.81, 62.42, 64.33), (4.02, -1.51, 62.19, 64.12),
                                (3.38, -3.26, 61.96, 63.64), (2.38, -3.76, 61.92, 63.37)]:
            collar.append(canvas.ring([(s * x * 1.15, y * 1.18, base), (s * x, y, top),
                                       (s * x * 0.94, y * 0.94, top - 0.12)]))
        for a, b in zip(collar, collar[1:]):
            canvas.face((a[0], b[0], b[1], a[1]), 'Canvas')
            canvas.face((a[1], b[1], b[2], a[2]), 'Cuff')
        ribbon(canvas, [(s * 4.34, -0.47, 63.37), (s * 6.77, -0.34, 62.89),
                        (s * 8.97, -0.26, 62.37), (s * 10.31, -0.64, 62.0)],
               [(0, 1, 0)] * 4, [1.25, 1.57, 1.51, 1.26], 'Blue seam', 0.23)
        lapel = [(s * 2.38, -3.83, 63.37), (s * 3.38, -3.39, 63.65), (s * 4.75, -3.88, 62.01),
                 (s * 3.83, -5.17, 59.87), (s * 3.02, -5.02, 60.76), (s * 2.73, -4.49, 62.07)]
        canvas.patch(lapel, 'Canvas')
    bib = []
    for h, w, y in [(59.45, 0.12, -5.65), (60.20, 0.90, -5.54), (61.17, 1.54, -5.19),
                    (61.90, 1.93, -4.93), (62.48, 2.29, -4.22), (63.14, 2.44, -3.40)]:
        bib.append(canvas.ring([(x, y + 0.028 * x * x, h) for x in (-w, 0, w)]))
    for j, (a, b) in enumerate(zip(bib, bib[1:])):
        for i in range(2):
            canvas.face((a[i], a[i + 1], b[i + 1], b[i]), 'Skin' if j >= 3 else 'Deep blue')
    ribbon(canvas, [(0.26, -5.1, 60.86), (0.13, -5.91, 57.1), (0.02, -5.82, 53.65),
                    (-0.39, -5.37, 49.8), (-0.44, -4.97, 46.6), (-0.45, -5.57, 41.5),
                    (-1.26, -6.19, 38.22)],
           [RIGHT] * 7, [0.44, 0.49, 0.52, 0.47, 0.48, 0.48, 0.49], 'Blue seam', 0.10)
    for z, y in [(57.1, -6.00), (53.1, -5.96), (49.4, -5.47), (40.93, -5.77)]:
        disk(canvas, (0.12 if z > 50 else -0.37, y, z), FORWARD, 0.40, 0.33, 'Brass', 8)
    panel(canvas, (5.92, -4.86, 55.42), (0.96, 0.28, 0), UP,
          [(-2.16, 1.8), (2.17, 1.61), (2.09, -1.20), (0.72, -2.09), (-1.51, -1.88)],
          'Blue seam', 0.18, 0.07)
    panel(canvas, (5.89, -5.02, 56.62), (0.96, 0.28, 0), UP,
          [(-2.29, 0.59), (2.32, 0.58), (2.05, -0.33), (0.20, -0.98), (-2.19, -0.44)],
          'Canvas', 0.26, 0.06)
    disk(canvas, (5.87, -5.27, 56.17), (0.28, -1, 0), 0.32, 0.18, 'Brass', 7)
    for s in (-1, 1):
        route = [(s * 5.85, 7.10, 50.5), (s * 8.25, 5.35, 51.81), (s * 8.9, 4, 53.1), (s * 8.42, 4.34, 59.4), (s * 7.55, 2.44, 62.40),
                 (s * 7.24, -0.08, 62.90), (s * 7.41, -2.54, 62.1), (s * 7.98, -4.23, 59.5)]
        ribbon(chest, route, [RIGHT] * len(route), [1.70, 1.70, 1.70, 1.83, 1.95, 1.90, 1.85, 1.78], 'Leather', 0.37)
    strap = [(7.98, -4.37, 59.76), (6.86, -5.43, 58.45), (4.20, -6.09, 56.18),
             (1.12, -6.17, 53.58), (-2.78, -5.82, 50.43), (-5.78, -4.75, 47.55), (-7.44, -3.27, 45.70)]
    across = [unit((-0.62, 0.0, 0.79))] * len(strap)
    ribbon(chest, strap, across, [1.79, 2.09, 2.12, 2.12, 2.10, 2.10, 1.76], 'Leather', 0.43)
    for sign in (-1, 1):
        pts = [v(p) + across[i] * (sign * 0.80) + FORWARD * 0.24 for i, p in enumerate(strap)]
        ribbon(chest, pts, across, [0.1] * len(pts), 'Leather edge', 0.05)
    for p in [(7.45, -4.97, 59.12), (-4.30, -5.42, 48.91)]:
        panel(chest, p, (-0.69, 0.08, 0.72), (-0.72, 0, -0.69),
              [(-1.12, -0.28), (1.12, -0.28), (1.12, 0.28), (-1.12, 0.28)], 'Brass', 0.37)
    horizontal_loft(hips, [(0, 0.25, 43.12, 8.78, 5.42), (0, 0.25, 43.40, 8.88, 5.53),
                            (0, 0.25, 45.64, 8.73, 5.31), (0, 0.25, 45.88, 8.52, 5.13)],
                    'Leather', 20, 0.86, bands=['Leather edge', 'Leather', 'Leather edge'])
    buckle = [(-2.06, -1.18), (1.76, -1.18), (2.10, -0.82), (2.10, 0.91),
              (1.78, 1.23), (-1.82, 1.23), (-2.09, 0.91)]
    panel(hips, (0, -5.40, 44.54), RIGHT, UP, buckle, 'Brass', 0.38, 0.12)
    panel(hips, (0.0, -5.73, 44.55), RIGHT, UP, [(x * 0.70, y * 0.62) for x, y in buckle], 'Leather', 0.08)
    badge(hips, (0, -5.82, 44.54), RIGHT, UP, 0.66, 'Brass')
    for s in (-1, 1):
        u = unit((0.59, s * 0.81, 0))
        pouch = [(-2.1, 1.7), (1.99, 1.7), (2.16, 1.15), (1.97, -1.61), (1.58, -2.0), (-1.83, -1.93)]
        for shift in (0, 3.9):
            center = v((s * (7.93 + shift * 0.23), -1.93 + shift, 44.15))
            panel(hips, center, u, UP, pouch, 'Leather', 1.35, 0.10)
            front = center + u.cross(UP) * 0.85 + UP * 0.94
            panel(hips, front, u, UP, [(-2.16, 0.84), (2.10, 0.84), (2, -0.37),
                                      (0.25, -1.02), (-1.93, -0.59)], 'Leather edge', 0.19, 0.08)
            disk(hips, front + u.cross(UP) * 0.22 - UP * 0.38, u.cross(UP), 0.24, 0.11, 'Brass', 6)


def grenades(chest):
    for cx, cy, cz in [(5.93, -6.12, 58.60), (2.83, -6.70, 56.89)]:
        profile = [(-2.16, 0.45), (-1.87, 0.88), (-1.32, 1.05), (-1.16, 0.92), (-1.02, 1.12),
                   (-0.40, 1.18), (-0.25, 1.03), (-0.08, 1.19), (0.57, 1.17), (0.70, 1.01),
                   (0.87, 1.10), (1.42, 0.94), (1.73, 0.65)]
        pts = [oval((cx + 0.13 * h, cy, cz + h), r, r * 0.81, 8) for h, r in profile]
        chest.loft(pts, 'Pine', bands=['Pine', 'Pine', 'Black iron', 'Pine', 'Pine', 'Black iron',
                                      'Pine', 'Pine', 'Black iron', 'Pine', 'Pine', 'Pine'])
        horizontal_loft(chest, [(cx + 0.22, cy, cz + 1.61, 0.61, 0.53),
                                (cx + 0.26, cy, cz + 2.11, 0.62, 0.53)], 'Brass', 7)
        ribbon(chest, [(cx + 0.10, cy - 0.10, cz + 2.19), (cx + 0.78, cy - 0.24, cz + 2.17),
                       (cx + 1.12, cy - 0.32, cz + 1.24), (cx + 1, cy - 0.32, cz + 0.35)],
               [(0, 1, 0)] * 4, [0.52] * 4, 'Iron', 0.17)


def jump_pack(chest):
    horizontal_loft(chest, [(0, 6.51, 46.57, 4.46, 1.95), (0, 6.75, 47.20, 5.39, 2.57),
                            (0, 7.03, 51.24, 5.50, 2.85), (0, 6.91, 58.35, 5.38, 2.67),
                            (0, 6.54, 61.86, 5.10, 2.46), (0, 6.32, 62.52, 4.26, 2.00)],
                    'Parka olive', 12, 0.56)
    back = unit((0, 1, 0.06))
    horizontal_loft(chest, [(0, 6.93, 49.02, 5.53, 2.88), (0, 6.98, 50.12, 5.57, 2.94)],
                    'Leather', 12, 0.56)
    panel(chest, (0, 9.63, 56.4), -RIGHT, UP,
          [(-3.93, 2.93), (3.93, 2.93), (4.08, 2.13), (3.82, -1.7), (2.55, -2.95), (-3.43, -2.58)],
          'Gaiter', 0.36, 0.08)
    panel(chest, (0, 9.97, 58.02), -RIGHT, UP,
          [(-4.28, 1.25), (4.17, 1.25), (4.08, -0.50), (2.44, -1.57), (-2.6, -1.57), (-4.09, -0.67)],
          'Parka olive', 0.27, 0.10)
    badge(chest, (0.13, 10.21, 55.70), -RIGHT, UP, 1.37)
    for s in (-1, 1):
        sections = [(45.70, 1.45), (45.96, 2.05), (46.40, 2.14), (47.0, 1.47),
                    (48.21, 1.67), (48.56, 2.34), (49.16, 2.50), (50.20, 2.44),
                    (50.64, 2.33), (52.07, 2.34), (52.21, 2.53), (53.26, 2.53),
                    (53.47, 2.34), (58.83, 2.36), (59.07, 2.54), (60.09, 2.54),
                    (60.30, 2.31), (61.99, 2.23), (63.17, 1.62), (63.60, 0.86)]
        def tank(z):
            return v((s * (5.75 - (z - 52) * 0.056), 6.98 - (z - 52) * 0.074, z))
        rings = [oval(tank(z), r, r * 1.04, 9) for z, r in sections]
        rings.insert(0, oval(tank(46.29), 1.12, 1.17, 9))
        rings.insert(0, oval(tank(47.29), 0.88, 0.94, 9))
        chest.loft(rings, 'Black iron', bands=['Black iron', 'Copper', 'Brass', 'Brass', 'Iron',
                                               'Black iron', 'Brass', 'Brass', 'Olive', 'Olive',
                                               'Olive', 'Black iron', 'Leather', 'Leather edge', 'Olive',
                                               'Brass', 'Leather', 'Leather edge', 'Olive', 'Olive', 'Helmet edge'])
        p = tank(63.50)
        horizontal_loft(chest, [(p.x, p.y, 63.36, 0.77, 0.77), (p.x, p.y, 64.35, 0.71, 0.71),
                                (p.x, p.y, 64.48, 0.48, 0.48)], 'Brass', 8)
        ribbon(chest, [(s * 3.00, 9.27, 49.56), (s * 3.38, 9.85, 54.37),
                       (s * 3.55, 9.72, 59.19), (s * 3.55, 8.78, 61.67)],
               [RIGHT] * 4, [0.84] * 4, 'Leather', 0.23)
        disk(chest, (s * 3.39, 10.05, 54.77), back, 0.30, 0.16, 'Brass', 7)


def shoulder_patch(draft, side):
    sign = 1 if side == 'L' else -1
    sh, el, _, _ = map(v, ARMS[side])
    tangent = unit(el - sh)
    normal = unit((sign, -0.36, 0.08))
    normal = unit(normal - tangent * normal.dot(tangent))
    up = -tangent
    u = up.cross(normal).normalized()
    center = sh.lerp(el, 0.29) + normal * 4.48
    border = [(-1.58, 1.36), (0, 1.83), (1.58, 1.36), (1.32, -0.70), (0, -1.72), (-1.31, -0.71)]
    panel(draft, center, u, up, border, 'Leather edge', 0.14)
    panel(draft, center + normal * 0.092, u, up, [(x * 0.86, y * 0.86) for x, y in border], 'Deep blue', 0.11)
    badge(draft, center + normal * 0.17, u, up, 1.10)


def hands(draft, side):
    s = 1 if side == 'L' else -1
    _, el, wrist, palm = map(v, ARMS[side])
    d = unit(wrist - el)
    rings = [section_along(wrist + d * t, d, rx, ry, 9, FORWARD, 0.8)
             for t, rx, ry in [(-1.19, 2.02, 2.02), (-0.95, 2.14, 2.17), (0.40, 1.97, 2.01)]]
    draft.loft(rings, 'Glove', bands=['Boot', 'Glove'])
    grip = -11.60 if side == 'L' else 0
    for i in range(4):
        z = 1.23 - 0.72 * i
        y = grip - 0.22 * i
        points = [(s * 1.36, y + 0.47, z + 0.14), (s * 1.49, y - 0.47, z + 0.16),
                  (s * 0.96, y - 1.28, z + 0.11), (-s * 0.18, y - 1.44, z - 0.04),
                  (-s * 0.66, y - 1.07, z - 0.23)]
        sweep(draft, [MOUNT @ v(p) for p in points],
              [(0.43, 0.44), (0.53, 0.46), (0.48, 0.43), (0.42, 0.38), (0.33, 0.28)], 'Glove', 6, UP)
    pts = [(s * 0.91, grip + 0.23, 0.16), (s * 1.49, grip + 0.64, 0.94),
           (s * 1.06, grip + 1.01, 1.74), (-s * 0.19, grip + 1.12, 1.68),
           (-s * 0.64, grip + 0.68, 1.34)]
    sweep(draft, [MOUNT @ v(p) for p in pts],
          [(0.67, 0.69), (0.74, 0.75), (0.61, 0.62), (0.52, 0.52), (0.40, 0.39)], 'Boot', 7, UP)


def boots(foot, shin, side):
    s = 1 if side == 'L' else -1
    ankle = v(LEGS[side][2])
    yaw = Matrix.Rotation(math.radians(8 * s), 3, 'Z')
    def p(x, y, z):
        return v((ankle.x, ankle.y, 0)) + yaw @ v((x, y, z))
    outline = [(-0.59, -1.0), (0.53, -1.0), (0.86, -0.90), (1.0, -0.59),
               (0.91, -0.16), (0.81, 0.34), (0.78, 0.77), (0.58, 1.0),
               (-0.60, 1.0), (-0.84, 0.73), (-0.88, 0.19), (-0.98, -0.48), (-0.91, -0.83)]
    specs = [(0.46, 2.70, 6.98, 2.87), (0.76, 2.96, 7.25, 3.02), (1.15, 2.98, 7.24, 3.02),
             (1.41, 2.99, 7.25, 3.01), (1.62, 2.83, 7.08, 2.94), (2.44, 2.72, 6.97, 2.79),
             (3.11, 2.58, 6.41, 2.67), (4.13, 2.28, 4.57, 2.48), (5.82, 2.10, 2.96, 2.28),
             (7.18, 2.10, 2.48, 2.35)]
    sections = [[p(x * w, y * (front if y < 0 else back), z) for x, y in outline]
                for z, w, front, back in specs]
    foot.loft(sections, 'Boot', bands=['Sole', 'Sole', 'Leather edge', 'Boot', 'Boot', 'Boot', 'Boot', 'Boot', 'Boot'])
    for y, width, length in [(-5.85, 2.66, 0.82), (-3.49, 2.85, 0.88), (-1.16, 2.65, 0.66), (1.63, 2.41, 0.89)]:
        tread = [(-width, -0.66 * length), (0, -length), (width, -0.66 * length),
                 (width, 0.91 * length), (0, 0.61 * length), (-width, 0.91 * length)]
        a = foot.ring([p(x * 0.97, y + t, 0) for x, t in tread])
        b = foot.ring([p(x * 1.04, y + t, 0.84) for x, t in tread])
        foot.join(a, b, 'Sole', False)
        foot.face(a, 'Sole', False)
    for edge in (-1, 1):
        ribbon(foot, [p(edge * 2.64, -4.42, 2.09), p(edge * 2.31, -4.05, 3.14), p(edge * 1.25, -4.27, 4.05)],
               [yaw @ v((0, 1, 0))] * 3, [0.17] * 3, 'Leather edge', 0.06)
    rings = []
    for z, w, ry, y in [(5.96, 2.11, 2.45, 0), (7.49, 2.25, 2.39, 0.04), (8.85, 2.53, 2.62, 0.04),
                         (10.78, 2.65, 2.71, -0.26), (12.15, 2.73, 2.75, -0.46), (12.52, 2.56, 2.68, -0.49)]:
        rings.append([p(q.x, q.y, q.z) for q in oval((0, y, z), w, ry, 10, 0.82)])
    shin.loft(rings, 'Boot', bands=['Boot', 'Boot', 'Boot', 'Leather', 'Leather edge'])
    for first, last, dest in [(3.35, 5.73, foot), (6.75, 10.83, shin)]:
        def front_at(z):
            return interp(z, [(3.35, -6.10), (4.25, -4.62), (5.73, -3.20),
                              (6.75, -2.70), (8.30, -2.62), (10.83, -3.10)])
        count = 3 if dest is foot else 4
        for start, stop in zip(np.linspace(first, last, count)[:-1], np.linspace(first, last, count)[1:]):
            for direction in (-1, 1):
                points = [p(direction * 1.18, front_at(start) + 0.18, start),
                          p(0, (front_at(start) + front_at(stop)) / 2 - 0.16 - direction * 0.025, (start + stop) / 2),
                          p(-direction * 1.18, front_at(stop) + 0.14, stop)]
                ribbon(dest, points, [UP] * 3, [0.22] * 3, 'Lacing', 0.10)


def launcher_mesh():
    prop = Sculpt('Switchback · shoulder launcher')
    z = 6.25
    def tube(profile, paint, bands=None, n=16, x=0):
        sections = [oval((x, y, z), r, r, n, 1, RIGHT, UP) for y, r in profile]
        return prop.loft(sections, paint, bands=bands)
    tube([(17.8, 1.72), (17.94, 2.08), (17.51, 2.18), (15.90, 2.17), (15.74, 2.32),
          (14.28, 2.38), (10.7, 2.88), (9.96, 2.87), (9.76, 3.0), (8.54, 3.0),
          (8.34, 2.8), (3.84, 2.82), (3.62, 2.96), (2.53, 2.96), (2.37, 2.74),
          (-9.27, 2.79), (-9.48, 2.94), (-10.38, 2.94), (-10.56, 2.76), (-15.71, 2.78),
          (-16.02, 2.97), (-17.16, 3.05), (-19.58, 3.63), (-19.75, 3.82), (-20.67, 3.82),
          (-20.90, 3.61), (-20.90, 2.97), (-20.53, 2.82), (-18.82, 2.61), (-18.07, 2.30)],
         'Black iron', ['Iron', 'Iron', 'Black iron', 'Brass', 'Brass', 'Iron', 'Iron', 'Brass', 'Brass',
                        'Black iron', 'Olive', 'Brass', 'Brass', 'Black iron', 'Olive', 'Iron', 'Brass',
                        'Black iron', 'Olive', 'Iron', 'Iron', 'Black iron', 'Brass', 'Brass', 'Brass',
                        'Brass', 'Black iron', 'Black iron', 'Black iron'], 18)
    tube([(-18.05, 1.87), (-19.40, 1.97), (-20.16, 1.93), (-20.42, 1.74),
          (-21.28, 1.51), (-21.72, 1.26), (-23.23, 0.36), (-23.50, 0.10)],
         'Copper', ['Black iron', 'Brass', 'Iron', 'Copper', 'Ivory ink', 'Copper', 'Brass'], 16)
    tube([(15.01, 1.34), (17.55, 1.48), (18.04, 1.65), (18.13, 1.84), (17.91, 2.01)],
         'Black iron', ['Black iron', 'Black iron', 'Brass', 'Iron'], 14)
    for y, low, color in [(0.0, -2.60, 'Boot'), (-11.61, -1.81, 'Olive')]:
        slices = []
        for h, offset, wx, wy in [(low, 0.48, 0.78, 0.82), (low + 0.28, 0.49, 0.94, 1.05),
                                  (0.48, 0, 1.03, 0.98), (2.55, -0.36, 0.91, 1.12),
                                  (3.05, -0.45, 1.04, 1.47), (4.05, -0.35, 0.91, 1.68)]:
            slices.append(oval((0, y + offset, h), wx, wy, 8, 0.54))
        prop.loft(slices, color, bands=['Iron', color, color, 'Brass', 'Black iron'])
    for s in (-1, 1):
        side = unit((s, 0, 0))
        panel(prop, (s * 2.77, -3.36, z), (0, s, 0), UP,
              [(-4.78, -0.68), (-4.3, -0.98), (4.28, -0.98), (4.75, -0.47), (4.44, 0.92), (-4.6, 0.92)],
              'Pine', 0.21, 0.07)
        for yy in (-7.05, 0.14):
            disk(prop, (s * 2.95, yy, z), side, 0.25, 0.14, 'Brass', 7)
        badge(prop, (s * 2.98, -3.25, z), (0, s, 0), UP, 0.69)
    pad = [oval((0, y, h), w, d, 10, 0.67, RIGHT, UP)
           for y, h, w, d in [(4.1, 4.02, 1.30, 0.40), (5.3, 3.95, 1.83, 0.89),
                              (10.8, 4.02, 1.90, 0.96), (12.4, 4.28, 1.44, 0.58)]]
    prop.loft(pad, 'Boot', bands=['Leather edge', 'Boot', 'Leather edge'])
    for y in (4.74, -16.93):
        for s in (-1, 1):
            if y < 0 and s == -1:
                continue
            px = 0.67 * s if y > 0 else 0
            panel(prop, (px, y, 9.52), RIGHT, UP,
                  [(-0.41, -0.94), (0.44, -0.94), (0.28, 0.82), (0.15, 1.07), (-0.24, 1.0)],
                  'Black iron', 0.60, 0.12)
    return prop.object()


def run_leg(side, phase, bob):
    hip, knee, ankle = map(v, LEGS[side])
    a, b = knee - hip, ankle - knee
    l1, l2 = math.hypot(a.y, a.z), math.hypot(b.y, b.z)
    dy = ankle.y - hip.y - 11.2 * math.sin(phase)
    dz = ankle.z - hip.z - bob + 8.4 * max(0, math.cos(phase)) ** 2
    distance = min(l1 + l2 - 0.045, math.hypot(dy, dz))
    def bend(limb, other):
        return math.acos(max(-1, min(1, (distance ** 2 + limb ** 2 - other ** 2) / (2 * distance * limb))))
    heading = math.atan2(dy, -dz)
    thigh = math.degrees(heading - bend(l1, l2) - math.atan2(a.y, -a.z))
    lower = math.degrees(heading + bend(l2, l1) - math.atan2(b.y, -b.z))
    pitch = -10 * math.sin(phase) * max(0, math.cos(phase))
    return {f'thigh.{side}': (thigh, 0, 0), f'shin.{side}': (lower - thigh, 0, 0),
            f'foot.{side}': (pitch - lower, 0, 0)}


def clips(arm, actor):
    def idle(frame):
        t = TAU * (frame - 1) / 80
        breath = (1 - math.cos(t)) / 2
        return {'spine': (-0.8 * breath, 0, 0), 'chest': (-0.7 * breath, 0, 0.72 * math.sin(t)),
                'neck': (0.66 * breath, 0.35 * math.sin(t), 0),
                'head': (0, 0, -0.72 * math.sin(t))}, {}
    def run(frame):
        t = TAU * (frame - 1) / 28
        bob = -2.25 + 1.02 * math.cos(2 * t)
        bones = {'spine': (5.8 + 1.15 * math.cos(2 * t), 2 * math.sin(t), 2.3 * math.sin(t)),
                 'chest': (-3.2, -1.2 * math.sin(t), -1.8 * math.sin(t)),
                 'neck': (-2.0, 0, 0), 'head': (0.4, -0.7 * math.sin(t), 0)}
        bones.update(run_leg('R', t + math.pi / 2, bob))
        bones.update(run_leg('L', t - math.pi / 2, bob))
        return bones, {'hips': (0, 0, bob)}
    def jump(frame):
        t = math.sin(math.pi * (frame - 1) / 32)
        return {'hips': (3 * t, 0, 0), 'spine': (9 * t, -3 * t, 0), 'chest': (8 * t, 0, -3 * t),
                'neck': (-6 * t, 0, 0), 'head': (-5 * t, 2 * t, 1 * t),
                'thigh.R': (-79 * t, 4 * t, 0), 'shin.R': (101 * t, 0, 0),
                'foot.R': (-17 * t, 0, 0), 'thigh.L': (-34 * t, -5 * t, 0),
                'shin.L': (71 * t, 0, 0), 'foot.L': (6 * t, 0, 0)}, {'root': (0, 0, 11 * t)}
    def recoil(frame):
        kick = interp(frame, [(1, 0), (3, 1), (5, 0.68), (8, 0.28), (12, -0.08), (15, 0)])
        return {'spine': (-4.2 * kick, 0, 0), 'chest': (-6.5 * kick, -1.1 * kick, 1.7 * kick),
                'neck': (3.4 * kick, 0, 0), 'head': (1.7 * kick, 0, 0)}, {}
    def death(frame):
        t = (frame - 1) / 26
        fall = interp(t, [(0, 0), (0.17, 0.05), (0.42, 0.28), (0.68, 0.67), (0.85, 1), (1, 0.98)])
        buckle = math.sin(math.pi * t)
        return {'root': (-86.5 * fall, 3 * fall, 3 * fall), 'hips': (4.5 * buckle, 0, 0),
                'spine': (-5.4 * buckle, 0, 0), 'head': (10 * fall, 0, -11 * fall),
                'thigh.R': (-32 * buckle, 4 * fall, 0), 'shin.R': (53 * buckle + 8 * fall, 0, 0),
                'thigh.L': (-20 * buckle, -6 * fall, 0), 'shin.L': (41 * buckle + 12 * fall, 0, 0),
                'upper_arm.L': (13 * fall, 18 * fall, fall), 'upper_arm.R': (10 * fall, -13 * fall, 0),
                'forearm.L': (-8 * fall, 0, 12 * fall), 'jaw': (3.3 * fall, 0, 0)}, {
                    'root': (0, 3.8 * fall, 9.4 * fall)}
    actions = [rig.animate(arm, name, frames, pose) for name, frames, pose in [
        ('idle', range(1, 82, 8), idle), ('run', range(1, 30, 2), run),
        ('jump_tuck', range(1, 34, 4), jump), ('fire_recoil', [1, 3, 5, 8, 12, 15], recoil),
        ('death', [1, 4, 8, 12, 16, 20, 23, 25, 27], death)]]

    fall = actions[-1]
    root = arm.pose.bones['root']
    basis = root.bone.matrix_local.to_quaternion().inverted()
    for frame in range(1, 28):
        rig.set_action(arm, fall, frame)
        lowest = min(p.z for p in rig.projected_vertices(actor))
        root.location += basis @ (UP * -lowest)
        root.keyframe_insert('location', frame=frame, group='root')
    return actions


def attachment(draft, bone, pieces):
    obj = draft.object()
    rig.rigid(obj, bone)
    pieces.append(obj)


def build_actor():
    proxy, guides = body_mesh()
    arm = trooper_rig()
    rig.skin_proxy(proxy, arm, guides)
    pieces = [proxy]
    coat = tunic(proxy)
    rig.transfer_weights(coat, proxy)
    tailor_weights(coat)
    pieces.append(coat)
    canvas, chest, belt = (Sculpt(name) for name in ('Collar and tailoring', 'Harness and jump pack', 'Utility belt'))
    costume(canvas, chest, belt)
    grenades(chest)
    jump_pack(chest)
    cargo_u = unit((0.39, 0.92, 0))
    cargo_up = unit((-0.10, 0.035, 1))
    cargo_front = cargo_u.cross(cargo_up).normalized()
    cargo_at = v((10.71, -1.13, 31.68))
    pocket = [(-2.06, 2.52), (1.99, 2.32), (2.13, 0.28), (1.79, -2.50), (0.04, -2.89), (-2.11, -2.47)]
    panel(canvas, cargo_at, cargo_u, cargo_up, pocket, 'Khaki', 0.48, 0.085)
    flap = [(-2.09, 0.67), (2.04, 0.59), (1.93, -0.28), (0.46, -0.85), (-2.02, -0.40)]
    panel(canvas, cargo_at + cargo_up * 1.97 + cargo_front * 0.31, cargo_u, cargo_up, flap, 'Fatigue seam', 0.18, 0.09)
    details = canvas.object()
    rig.transfer_weights(details, proxy)
    tailor_weights(details)
    pieces.append(details)
    attachment(chest, 'chest', pieces)
    attachment(belt, 'hips', pieces)
    head = Sculpt('Helmet and portrait')
    mouth = Sculpt('Sculpted lips')
    face_detail(head, mouth)
    lips = mouth.object()
    rig.transfer_weights(lips, proxy)
    pieces.append(lips)
    make_helmet(head)
    attachment(head, 'head', pieces)
    for side in ('L', 'R'):
        patch, hand, foot, shin = [Sculpt(n + '.' + side) for n in ('Sleeve insignia', 'Gauntlet', 'Boot', 'Boot shaft')]
        shoulder_patch(patch, side)
        hands(hand, side)
        boots(foot, shin, side)
        for part, bone in [(patch, 'upper_arm'), (hand, 'hand'), (foot, 'foot'), (shin, 'shin')]:
            attachment(part, bone + '.' + side, pieces)
    return rig.merge(pieces, 'North Star · Rocket Trooper', arm), arm


def gltf_matrices(doc):
    result = {}
    def visit(index, parent):
        node = doc['nodes'][index]
        q = node.get('rotation', (0, 0, 0, 1))
        m = Matrix.LocRotScale(v(node.get('translation', (0, 0, 0))), Quaternion((q[3], *q[:3])),
                               v(node.get('scale', (1, 1, 1))))
        result[index] = parent @ m
        for child in node.get('children', []):
            visit(child, result[index])
    for i in doc['scenes'][doc.get('scene', 0)]['nodes']:
        visit(i, Matrix.Identity(4))
    return result


def verify_glb(path, actor, count):
    doc, blob, read = rig.read_glb(path)
    assert len(doc['meshes']) == len(doc['materials']) == 1
    primitives = doc['meshes'][0]['primitives']
    assert len(primitives) == 1
    prim = primitives[0]
    assert len(read(prim['indices'])) // 3 == count
    attrs = prim['attributes']
    assert {'TEXCOORD_0', 'TANGENT', 'NORMAL'} <= attrs.keys()
    xyz = read(attrs['POSITION'])
    assert np.isfinite(xyz).all()
    assert {'EXT_texture_webp'} <= set(doc.get('extensionsUsed', []))
    assert not {'KHR_draco_mesh_compression', 'EXT_meshopt_compression'} & set(doc.get('extensionsUsed', []))
    assert len(doc['images']) == 3
    for image in doc['images']:
        view = doc['bufferViews'][image['bufferView']]
        i = view.get('byteOffset', 0)
        assert image['mimeType'] == 'image/webp' and bytes(blob[i:i + 4]) == b'RIFF'
        bitmap = imbuf.load_from_buffer(bytes(blob[i:i + view['byteLength']]))
        assert tuple(bitmap.size) == (1024, 1024)
        with bitmap.with_buffer() as pixels:
            rgb = np.asarray(pixels)[:, :, :3]
            assert rgb[::8, ::8].std() > 5
        bitmap.free()
    mat = doc['materials'][0]
    assert 'baseColorTexture' in mat['pbrMetallicRoughness'] and 'normalTexture' in mat
    assert 'metallicRoughnessTexture' in mat['pbrMetallicRoughness']
    nodes = {n['name']: i for i, n in enumerate(doc['nodes'])}
    world = gltf_matrices(doc)
    if actor:
        skin, = doc['skins']
        joints = skin['joints']
        assert len(joints) == 22 and nodes['weapon_R'] in joints
        assert nodes['weapon_R'] in doc['nodes'][nodes['hand.R']]['children']
        socket = world[nodes['weapon_R']]
        expected = rig.Y_UP @ MOUNT @ rig.Y_UP.inverted()
        assert np.allclose(socket, expected, atol=0.002), (socket, expected)
        names = {a['name'] for a in doc['animations']}
        assert names == {'idle', 'run', 'jump_tuck', 'fire_recoil', 'death'}
        for clip in doc['animations']:
            seconds = {'idle': 2, 'run': 0.7, 'jump_tuck': 0.8, 'fire_recoil': 0.35, 'death': 0.65}[clip['name']]
            times = [read(s['input']) for s in clip['samplers']]
            assert min(t.min() for t in times) == 0 and abs(max(t.max() for t in times) - seconds) < 1e-4
        influences, weights = read(attrs['JOINTS_0']), read(attrs['WEIGHTS_0'])
        assert weights.shape[1] == 4 and 'WEIGHTS_1' not in attrs
        assert np.allclose(weights.sum(axis=1), 1, atol=2e-4)
        for bone, mask in [('head', xyz[:, 1] > 74.7), ('chest', (xyz[:, 2] < -9.35) & (xyz[:, 1] > 45)),
                           ('hips', (np.abs(xyz[:, 0]) < 2.2) & (np.abs(xyz[:, 1] - 44.54) < 1.33) & (xyz[:, 2] > 5.44))]:
            assert mask.any()
            group = joints.index(nodes[bone])
            assert np.allclose(np.where(influences[mask] == group, weights[mask], 0).sum(axis=1), 1)
        inverses = read(skin['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)
        transforms = np.array([np.asarray(world[j]) for j in joints]) @ inverses
        posed = np.einsum('vbij,vj,vb->vi', transforms[influences], np.c_[xyz, np.ones(len(xyz))], weights)
        assert np.allclose(xyz, posed[:, :3], atol=0.002)
        assert -0.5 <= posed[:, 1].min() <= 0.5 and 77.5 <= posed[:, 1].max() <= 80.5
        assert np.min(np.linalg.norm(xyz - [0, 69.83, 7.55], axis=1)) < 0.03
        assert xyz[xyz[:, 1] < 3, 2].max() > 7
        assert xyz[(xyz[:, 1] > 53) & (xyz[:, 1] < 59), 2].min() < -9
    else:
        assert not doc.get('skins') and not doc.get('animations')
        prop_node = next(i for i, node in enumerate(doc['nodes']) if 'mesh' in node)
        assert np.allclose(world[prop_node], np.eye(4), atol=0.001)
        assert xyz[:, 2].max() > 23 and xyz[:, 2].min() < -17
        grip = xyz[(np.abs(xyz[:, 1]) < 3.1) & (np.abs(xyz[:, 2]) < 2)]
        assert len(grip) >= 8 and all(grip[:, i].min() < 0 < grip[:, i].max() for i in range(3))
    print(f'{path.name} | {count} triangles | {path.stat().st_size} bytes | bounds {xyz.min(0)} to {xyz.max(0)}', flush=True)


def verify_poses(actor, arm, actions):
    socket = arm.pose.bones['weapon_R']
    for action in actions:
        for frame in (int((1 + action.frame_end) / 2), int(action.frame_end)):
            rig.set_action(arm, action, frame)
            for bone in arm.pose.bones:
                assert abs((bone.tail - bone.head).length - bone.bone.length) < 0.002
            if action.name != 'death':
                mounted = socket.matrix @ socket.bone.matrix_local.inverted() @ MOUNT
                support = mounted @ v((0, -11.60, -0.40))
                assert (arm.pose.bones['hand.L'].tail - support).length < 0.85
            if action.name == 'jump_tuck' and frame == 17:
                leg = arm.pose.bones['thigh.R']
                assert leg.tail.y < leg.head.y - 13 and leg.tail.z > leg.head.z - 8
            if action.name == 'death' and frame == 27:
                assert abs(min(p.z for p in rig.projected_vertices(actor))) < 0.05
    rig.set_action(arm, actions[0], 1)


def main():
    rig.setup_scene()
    paints()
    actor, arm = build_actor()
    prop = launcher_mesh()
    rig.activate(prop)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    for model in (actor, prop):
        rig.triangulate(model)
    body_tris, prop_tris = map(rig.triangle_count, (actor, prop))
    print(f'Sculpt budgets: actor {body_tris}, weapon {prop_tris}', flush=True)
    study = '--study' in sys.argv
    assert 3500 <= body_tris <= 9000 and 600 <= prop_tris <= 2500
    assert all(tuple(o.scale) == (1, 1, 1) for o in (arm, actor, prop))
    actions = clips(arm, actor)
    verify_poses(actor, arm, actions)
    if not study:
        prop.hide_render = True
        rig.bake_atlas(actor, 'North Star · field paint')
        prop.hide_render = False
        actor.hide_render = True
        rig.bake_atlas(prop, 'Switchback · ordnance paint')
        actor.hide_render = False
    views = [
        ('FRONT', 'Shoulder carry', 'idle', 1, (0.015, -1, 0.058), None),
        ('THREE-QUARTER', 'Front left', 'idle', 1, (1.04, -0.84, 0.18), None),
        ('PROFILE', 'Left elevation', 'idle', 1, (1, -0.035, 0.07), None),
        ('REAR', 'Jump canisters', 'idle', 1, (-0.16, 1, 0.13), None),
        ('PORTRAIT', 'Helmet and field dress', 'idle', 1, (0.28, -1, 0.065), ((0.15, -1.3, 66.65), 31.0)),
        ('ROCKET JUMP', 'Airborne tuck', 'jump_tuck', 17, (0.92, -0.68, 0.16), None),
    ]
    def render(path):
        rig.contact_sheet(path, actor, arm, prop, MOUNT, views, 'NORTH STAR  /  ROCKET TROOPER',
                          'BLU DIVISION     /     DESERT FIELD EQUIPMENT', study)
    if study:
        render(SHEET)
        return
    MODELS.mkdir(exist_ok=True, parents=True)
    SHEET.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(prefix='north-star-', dir=HERE) as work:
        staging = Path(work)
        soldier_path, gun_path = (staging / name for name in ('rocket_trooper.glb', 'rocket_launcher.glb'))
        rig.export_glb(soldier_path, [arm, actor], True)
        rig.export_glb(gun_path, [prop], False)
        verify_glb(soldier_path, True, body_tris)
        verify_glb(gun_path, False, prop_tris)
        rig.use_exported_atlas(actor, soldier_path, staging)
        rig.use_exported_atlas(prop, gun_path, staging)
        render(staging / SHEET.name)
        for asset in (soldier_path, gun_path):
            asset.replace(MODELS / asset.name)
        (staging / SHEET.name).replace(SHEET)
    print(f'Inspection sheet: {SHEET}', flush=True)


def configure_batch_audio():
    if sys.platform != 'linux' or not bpy.app.background or 'ALSOFT_DRIVERS' in os.environ:
        return
    args = sys.argv[1:]
    if '--python' not in args:
        return
    index = args.index('--python')
    if Path(args[index + 1]).resolve() != Path(__file__).resolve():
        return
    options = {'--background', '-b', '--factory-startup', '--python-exit-code', '-t', '--threads', '-noaudio'}
    if any(arg not in options and not arg.isdecimal() for arg in args[:index]):
        return
    try:
        sender, receiver = socket.socketpair()
        with sender, receiver:
            sender.sendall(b'1')
    except PermissionError:
        environment = dict(os.environ, ALSOFT_DRIVERS='null')
        os.execve(bpy.app.binary_path, [bpy.app.binary_path, *args], environment)


if __name__ == '__main__':
    configure_batch_audio()
    main()
