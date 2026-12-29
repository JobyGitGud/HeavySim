from math import cos, pi, radians, sin, sqrt, tau

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

WORLD = Matrix.Rotation(-pi / 2, 4, "X")
I = Matrix.Identity(4)
X, Y, Z = (Vector(v) for v in np.eye(3))
SIDES = ((1, "_L"), (-1, "_R"))
CYCLES = ("idle", "run_fwd", "run_back", "run_left", "run_right")
FRAMES = {
    "idle": 60, "run_fwd": 20, "run_back": 22, "run_left": 20, "run_right": 20,
    "jump_tuck": 23, "fire_recoil": 11, "death_front": 21, "death_back": 20,
    "death_left": 20, "death_right": 20, "death_launch": 23,
}
ALIASES = {"run": "run_fwd", "death": "death_front"}
STRIDES = {"scout": 179, "rocket_trooper": 154, "pyro": 158, "demoman": 160, "heavy": 144, "medic": 168}
STRIDE_AXES = {
    "run_fwd": np.array([0.0, 0, 1.0]), "run_back": np.array([0, 0, -0.845]),
    "run_left": np.array([0.76, 0, 0]), "run_right": np.array([-0.76, 0, 0]),
}
KICK = {"scout": 1.13, "rocket_trooper": 1.26, "pyro": 0.65, "demoman": 1.05, "heavy": 0.72, "medic": 0.68}
SECONDARY = ("coat_back_L", "coat_back_R", "coat_front_L", "coat_front_R", "hose_belt", "bandolier_L", "satchel_R", "apron")


def canonical(name):
    if name.endswith((".L", ".R")):
        return name[:-2] + "_" + name[-1]
    return name


def clamp(t, low=0, high=1):
    return max(low, min(high, t))


def smooth(x, low, high):
    t = clamp((x - low) / (high - low))
    return t * t * (3 - 2 * t)


def curve(t, keys):
    if t <= keys[0][0]:
        return keys[0][1]
    for i in range(len(keys) - 1):
        a, b = keys[i:i + 2]
        if t > b[0]:
            continue
        p = keys[max(0, i - 1)]
        q = keys[min(len(keys) - 1, i + 2)]
        span = b[0] - a[0]
        u = (t - a[0]) / span
        m0 = span * (b[1] - p[1]) / (b[0] - p[0])
        m1 = span * (q[1] - a[1]) / (q[0] - a[0])
        return a[1] + u * (m0 + u * (3 * (b[1] - a[1]) - 2 * m0 - m1 + u * (m0 + m1 - 2 * (b[1] - a[1]))))
    return keys[-1][1]


def q(x=0, y=0, z=0):
    return Quaternion(Y, radians(y)) @ Quaternion(X, radians(x)) @ Quaternion(Z, radians(z))


def trs(point, rotation):
    m = rotation.to_matrix().to_4x4()
    m.translation = point
    return m


def pivot(at, rotation, target=None):
    return trs((target if target is not None else at) - rotation @ at, rotation)


def bend(a, b, l1, l2, hint):
    d = b - a
    reach = clamp(d.length, abs(l1 - l2) + 0.001, l1 + l2 - 0.001)
    d.normalize()
    length = (l1 ** 2 + reach ** 2 - l2 ** 2) / (2 * reach)
    along = (hint - d * d.dot(hint)).normalized()
    if along.length < 0.001:
        along = d.orthogonal().normalized()
    return a + d * length + along * sqrt(max(0, l1 ** 2 - length ** 2))


def orient_between(first, second, before, after, frame):
    base = frame @ (second - first)
    return pivot(first, base.rotation_difference(after - before) @ frame, before)


def vertex_transform(p, matrix):
    m = np.asarray(matrix)
    return p @ m[:3, :3].T + m[:3, 3]


class Pose:
    def __init__(self, rig):
        self.rig = rig
        self.skin = {}

    def get(self, name):
        if name is None:
            return I
        if name in self.skin:
            return self.skin[name]
        return self.get(self.rig.parent[name])

    def turn(self, name, rotation):
        p = self.rig.at[name]
        world = self.get(self.rig.parent[name])
        self.skin[name] = pivot(p, rotation, world @ p)

    def point(self, name):
        return self.get(name) @ self.rig.at[name]

    def translate(self, offset):
        for key in self.skin:
            self.skin[key].translation += offset

    def channels(self):
        frames = {key: self.get(key) @ value for key, value in self.rig.neutral.items()}
        data = {}
        for key, world in frames.items():
            parent = self.rig.parent[key]
            parent_world = frames[parent] if parent else WORLD
            relative = self.rig.local_inverse[key] @ parent_world.inverted() @ world
            data[key] = relative.translation, relative.to_quaternion()
        return data


class Rig:
    def __init__(self, armature, kind, subjects=None, weapon=None, reference=None):
        self.arm = armature
        self.kind = kind
        self.stride = STRIDES.get(kind, 156)
        self.kick = KICK.get(kind, 1)
        if reference is not None:
            self.arm.animation_data_create()
            self.arm.animation_data.action = reference
            bpy.context.scene.frame_set(int(reference.frame_range[0]))
        self.bones = {canonical(b.name): b for b in self.arm.pose.bones}
        self.parent = {k: canonical(b.parent.name) if b.parent else None for k, b in self.bones.items()}
        self.neutral, self.local_inverse = {}, {}
        for key, bone in self.bones.items():
            bind = bone.bone.matrix_local
            self.neutral[key] = WORLD @ (bone.matrix if reference is not None else bind)
            self.local_inverse[key] = bind.inverted() @ (bone.parent.bone.matrix_local if bone.parent else I)
        self.held = self.weapon_socket()
        self.at = {k: m.translation for k, m in self.neutral.items()}
        self.hip = self.at["pelvis"]
        self.size = self.hip.y / 39.8
        self.leg_reach = {}
        self.landed = {}
        self.gaits = {}
        if subjects is None:
            subjects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and obj.find_armature() == armature]
        self.contact = []
        self.footprints = {}
        self.weapon = weapon
        self.body_points(subjects, reference is not None)
        for side, suffix in SIDES:
            h, k, f = (self.at[stem + suffix] for stem in ("thigh", "shin", "foot"))
            self.leg_reach[suffix] = ((h - k).length, (k - f).length)
            self.footprints[suffix] = self.sole(side, suffix)

    def weapon_socket(self):
        if "weapon_R" in self.neutral:
            return self.neutral["weapon_R"]
        bpy.context.view_layer.update()
        for socket in self.arm.children_recursive:
            if canonical(socket.name) == "weapon_R":
                local = WORLD @ self.arm.matrix_world.inverted()
                for grip in socket.children:
                    if grip.name == "prop.grip":
                        self.neutral["hand_L"].translation = (local @ grip.matrix_world).translation
                return local @ socket.matrix_world
        raise ValueError("The canonical rig needs a weapon_R bone or attached socket object")

    def body_points(self, subjects, posed):
        for obj in subjects:
            verts = obj.data.vertices
            p = np.empty((len(verts), 3), np.float32)
            verts.foreach_get("co", p.ravel())
            p = vertex_transform(p, WORLD @ self.arm.matrix_world.inverted() @ obj.matrix_world)
            groups = {g.index: canonical(g.name) for g in obj.vertex_groups if canonical(g.name) in self.bones}
            weights = {k: np.zeros(len(p)) for k in groups.values()}
            for i, v in enumerate(verts):
                for g in v.groups:
                    if g.group in groups:
                        weights[groups[g.group]][i] = g.weight
            points = np.zeros_like(p) if posed else p
            influences = []
            for key, w in weights.items():
                idx = np.flatnonzero(w)
                if not idx.size:
                    continue
                local = p[idx]
                if posed:
                    bind = WORLD @ self.bones[key].bone.matrix_local
                    local = vertex_transform(local, self.neutral[key] @ bind.inverted())
                    points[idx] += local * w[idx, None]
                influences.append((key, idx, local, w[idx]))
            self.contact.append((points, weights, influences))

    def sole(self, side, suffix):
        points, toes = [], []
        ankle = self.at["foot" + suffix]
        for p, weights, _ in self.contact:
            toe = weights.get("toe" + suffix, np.zeros(len(p)))
            boot = weights.get("foot" + suffix, np.zeros(len(p)))
            keep = (toe + boot > 0.94) & (p[:, 1] < ankle.y + 0.2)
            points.extend(p[keep])
            toes.extend(toe[keep] / (toe[keep] + boot[keep]))
        if not points:
            return np.array([[ankle.x, 0, ankle.z - 3], [ankle.x, 0, ankle.z + 7]]), np.array([0, 1])
        return np.array(points), np.array(toes)

    def floor(self, pose, torso=False):
        low = 1e5
        for points, weights, influences in self.contact:
            y = np.zeros(len(points))
            for key, idx, local, w in influences:
                m = np.array(pose.get(key)[1])
                y[idx] += (local @ m[:3] + m[3]) * w
            if torso:
                keep = sum((w for k, w in weights.items() if k in ("pelvis", "spine", "chest", "neck", "head", *SECONDARY)), np.zeros(len(points)))
                y = y[keep > 0.95]
            if y.size:
                low = min(low, y.min())
        if low >= 1e5:
            low = min(pose.point(k).y - 3 for k in self.at if k != "root")
        return low

    def foot(self, suffix, dest, pitch, toe_pitch=0, yaw=0, roll=0):
        ankle = self.at["foot" + suffix]
        ball = self.at["toe" + suffix]
        rotation = q(pitch, yaw, roll)
        toe_rot = q(toe_pitch, yaw, roll)
        f = pivot(ankle, rotation, dest)
        toe = pivot(ball, toe_rot, f @ ball)
        p, weights = self.footprints[suffix]
        yf = vertex_transform(p, f)[:, 1]
        yt = vertex_transform(p, toe)[:, 1]
        low = float(np.min(yf + (yt - yf) * weights))
        f.translation += Y * (dest.y - low)
        toe.translation += Y * (dest.y - low)
        return f, toe

    def legs(self, pose, feet, hips, direction, knee_bias):
        at = self.at
        height = hips.y
        for s, suffix in SIDES:
            h = at["thigh" + suffix]
            p = hips + direction @ (h - self.hip)
            ankle = feet[suffix][0] @ at["foot" + suffix]
            margin = sum(self.leg_reach[suffix]) - 0.077
            max_y = ankle.y + sqrt(max(0.01, margin ** 2 - (ankle.x - p.x) ** 2 - (ankle.z - p.z) ** 2)) - (p.y - hips.y)
            height = min(height, max_y)
        hips.y = height
        pose.skin["pelvis"] = pivot(self.hip, direction, hips)
        for s, suffix in SIDES:
            h, k, f = [at[stem + suffix] for stem in ("thigh", "shin", "foot")]
            a = pose.point("thigh" + suffix)
            boot, toe = feet[suffix]
            b = boot @ f
            elbow = bend(a, b, *self.leg_reach[suffix], Vector((s * 0.23 + knee_bias, 0, 1)))
            pose.skin["thigh" + suffix] = orient_between(h, k, a, elbow, direction)
            pose.skin["shin" + suffix] = orient_between(k, f, elbow, b, direction)
            pose.skin["foot" + suffix] = boot
            pose.skin["toe" + suffix] = toe

    def arms(self, pose, weapon):
        at = self.at
        carry = pose.get("chest")
        for s, suffix in SIDES:
            upper, lower, palm = (stem + suffix for stem in ("upper_arm", "forearm", "hand"))
            a, b, c = at[upper], at[lower], at[palm]
            start = carry @ a
            target = weapon @ c
            span1, span2 = (a - b).length, (b - c).length
            shoulder = "clavicle" + suffix
            if (target - start).length > span1 + span2 - 0.16:
                start += (target - start).normalized() * ((target - start).length - span1 - span2 + 0.16)
                if shoulder in at:
                    pose.skin[shoulder] = orient_between(at[shoulder], a, carry @ at[shoulder], start, carry.to_quaternion())
            if "forearm_twist" + suffix in self.bones and self.parent[palm] == "forearm_twist" + suffix:
                pose.skin["forearm_twist" + suffix] = carry
            pole = carry @ b - start
            base = carry.to_quaternion()
            mid = bend(start, target, span1, span2, pole)
            pose.skin[upper] = orient_between(a, b, start, mid, base)
            fore = orient_between(b, c, mid, target, base)
            pose.skin[lower] = fore
            twist = "forearm_twist" + suffix
            if twist in at:
                orient = fore.to_quaternion()
                delta = weapon.to_quaternion() @ orient.inverted()
                axis = (target - mid).normalized()
                along = Vector((delta.x, delta.y, delta.z)).dot(axis)
                roll = Quaternion((delta.w, *(axis * along))).normalized()
                pose.skin[twist] = pivot(at[twist], Quaternion().slerp(roll, 0.5) @ orient, fore @ at[twist])
            pose.skin[palm] = weapon.copy()
        pose.skin["weapon_R"] = weapon.copy()
        if "prop.grip" in at:
            pose.skin["prop.grip"] = weapon.copy()

    def dress(self, pose, surge, sway):
        for _, suffix in SIDES:
            helper = "shin_bend" + suffix
            if helper in self.at:
                thigh = pose.get("thigh" + suffix).to_quaternion()
                shin = pose.get("shin" + suffix).to_quaternion()
                pose.turn(helper, thigh.slerp(shin, 0.5))
        for name in SECONDARY:
            if name not in self.at:
                continue
            side = -1 if name.endswith("_R") else 1
            weight = 1 if name.startswith("coat") else 0.54
            base = pose.get(self.parent[name]).to_quaternion()
            pose.turn(name, q(weight * (surge + side * sway * 0.35), side * sway * 0.19, weight * sway) @ base)


def gait(rig, clip, t, s, suffix):
    u = (t + (0.5 if s < 0 else 0)) % 1
    lateral = clip in ("run_left", "run_right")
    direction = 1 if clip in ("run_left", "run_fwd") else -1
    stride = rig.stride * float(np.linalg.norm(STRIDE_AXES[clip]))
    if lateral:
        leading = direction * s == 1
        track = [(0.2, -0.1), (0.24, -0.119), (0.35, -0.026), (0.5, 0.074), (0.79, 0.124),
                 (0.91, 0.149), (0.96, 0.135), (1, 0.1)] if leading else [
                 (0.2, -0.1), (0.27, -0.142), (0.53, -0.114), (0.72, -0.058),
                 (0.81, 0.034), (0.93, 0.139), (0.96, 0.134), (1, 0.1)]
        distance = 0.1 - u if u < 0.2 else curve(u, track)
        lift = curve(u, [(0.2, 0), (0.32, 4.83), (0.46, 8.72), (0.64, 9.14),
                         (0.78, 6.91), (0.924, 3.07), (1, 0)])
        z = (4.37 if leading else -4.58) + (2.94 if leading else -3.13) * sin(pi * clamp((u - 0.2) / 0.8)) ** 2
        pitch = curve(u, [(0, -8), (0.061, 0), (0.139, 0), (0.2, 15), (0.41, 32), (0.66, 8),
                          (0.86, -12), (1, -8)])
        roll = direction * curve(u, [(0, 7), (0.059, 0), (0.15, 0), (0.21, -11),
                                    (0.42, -14), (0.61, 1), (0.89, 13), (1, 7)])
        x = s * 9.87 * rig.size + direction * stride * distance
        yaw = 13 * direction - s * 5
    else:
        distance = 0.107 - u if u < 0.25 else curve(u, [
            (0.25, -0.143), (0.294, -0.174), (0.37, -0.176), (0.47, -0.142),
            (0.61, -0.059), (0.723, 0.034), (0.82, 0.091), (0.905, 0.121), (0.962, 0.127), (1, 0.107)])
        lift = curve(u, [(0.25, 0), (0.32, 3.7), (0.398, 9.28), (0.51, 13.7), (0.63, 14.53),
                         (0.747, 11.8), (0.839, 8.23), (0.947, 2.77), (1, 0)])
        pitch = curve(u, [(0, -14), (0.067, 0), (0.166, 0), (0.25, 44), (0.34, 67),
                          (0.48, 79), (0.62, 52), (0.77, 18), (0.923, -11), (1, -14)])
        if direction < 0:
            pitch = curve(u, [(0, -7), (0.054, 0), (0.173, 0), (0.29, -22), (0.46, -14),
                              (0.581, 11), (0.773, 39), (0.9, 11), (1, -7)])
            lift *= 0.84
        x = s * (4.86 + 0.98 * sin(pi * clamp((u - 0.25) / 0.75)) ** 2) * rig.size
        z = direction * stride * distance
        yaw = -s * 5
        roll = 0
    angle = pitch * (1 - smooth(u, 0, 0.06)) if not lateral else pitch
    if 0.063 <= u <= 0.158:
        pitch = 0
        roll = 0
        angle = 0
    toe = pitch * smooth(u, 0.245, 0.335) if pitch > 0 else pitch
    dest = Vector((x, max(0, lift) * rig.size, z))
    foot = rig.at["foot" + suffix]
    if pitch > 0 and not lateral:
        ball = rig.at["toe" + suffix]
        d = ball - foot
        unroll = q(0, yaw) @ d - q(pitch, yaw) @ d
        dest.z += unroll.z * (1 - smooth(u, 0.26, 0.53))
    if angle < 0 and not lateral and (u < 0.09 or u > 0.82):
        heel = Vector((0, -foot.y, -3.26 * rig.size))
        dest.z += (heel - q(angle if u < 0.09 else pitch, yaw) @ heel).z * (smooth(u, 0.82, 0.978) if u > 0.82 else 1)
    return rig.foot(suffix, dest, pitch, toe, yaw, roll)


def plant_cycle(rig, clip, side, suffix):
    count = FRAMES[clip]
    offset = 0.5 if side < 0 else 0
    boots = [gait(rig, clip, i / count - offset, side, suffix) for i in range(count)]
    foot, toe_weights = rig.footprints[suffix]
    track = np.array([vertex_transform(foot, boot) * (1 - toe_weights[:, None])
                      + vertex_transform(foot, toe) * toe_weights[:, None] for boot, toe in boots])
    stride = STRIDE_AXES[clip] * rig.stride / count
    last = int(count * (0.2 if "left" in clip or "right" in clip else 0.25))
    shift = np.zeros((count, 3))
    for i in range(last):
        previous, current = track[i:i + 2]
        ground = np.maximum(previous[:, 1], current[:, 1])
        planted = ground < ground.min() + 0.065
        delta = (current[planted] - previous[planted]).mean(0) + stride
        shift[i + 1] = shift[i] - delta
    shift[:last + 1] -= shift[round(0.1 * count)].copy()
    for i in range(last + 1, count):
        shift[i] = shift[last] * (1 - smooth(i / count, last / count, 0.49))
        shift[i] += shift[0] * smooth(i / count, 0.79, 1.0)
    for (boot, toe), (x, _, z) in zip(boots, shift):
        boot.translation += Vector((x, 0, z))
        toe.translation += Vector((x, 0, z))
    return boots


def planted_foot(rig, clip, t, side, suffix):
    key = (clip, suffix)
    if key not in rig.gaits:
        rig.gaits[key] = plant_cycle(rig, clip, side, suffix)
    cycle = rig.gaits[key]
    index = round((t + (0.5 if side < 0 else 0)) * len(cycle))
    return cycle[index % len(cycle)]


def raise_flamethrower(rig, pose, grip, aim, clip, fold):
    if clip == "jump_tuck":
        shift = Vector((1.91, 8.85, 0)) * fold
        roll = -14.3 * fold
        brace = smooth(fold, 0, 0.17) * (1 - smooth(fold, 0.25, 0.75))
        aim = q(-6.6 * brace, 4.1 * brace) @ aim
        lift = smooth(fold, 0, 0.52)
    else:
        left, right = clip == "run_left", clip == "run_right"
        shift = Vector((1.12 if left else 0.35, 9.83 if left or right else 11.2, 0))
        roll = -16 if left else -19 if right else -13
        lift = 1
    grip += shift * rig.size
    aim = aim @ q(0, 0, roll)
    shoulder, elbow, palm = (rig.at[k] for k in ("upper_arm_L", "forearm_L", "hand_L"))
    reach = 1.086 * (elbow - shoulder).length + (palm - elbow).length
    delta = grip + aim @ (palm - rig.at["hand_R"]) - pose.get("chest") @ shoulder
    reach = lift * reach + (1 - lift) * (palm - shoulder).length
    grip.z += sqrt(max(0, reach * reach - delta.x ** 2 - delta.y ** 2)) - delta.z
    return grip, aim


def combat(rig, clip, t):
    pose = Pose(rig)
    hips = rig.hip.copy()
    feet = {}
    sway = surge = bank = lean = yaw = spring = 0
    chest = gaze = aim = q()
    recoil = fold = 0
    shift = Vector((0, 0, 0))
    running = clip.startswith("run")
    if running:
        lateral = clip in ("run_left", "run_right")
        s = 1 if clip == "run_left" else -1
        advance = -1 if clip == "run_back" else 1
        current = tau * t
        weight = cos(current - 0.4)
        push = sin(current * 2 - 0.29)
        surge = 0.5 + 0.5 * push
        sway = sin(current + 0.42)
        bob = (0.36 - 5.38 * surge) if not lateral else -1.94 - 4.75 * surge
        hips += Vector((1.82 * weight, bob, 0.38 * sin(2 * current))) * rig.size
        if lateral:
            hips.x += 1.12 * s * cos(2 * current - 0.31)
            yaw = s * (17.4 + 7.2 * cos(current - 0.31))
            bank = -s * (8.44 + 2.43 * push)
            lean = 6.9 + 2.4 * push
            counter = -5.15 * cos(current) + 1.19 * s
        else:
            yaw = -advance * 14.61 * cos(current - 0.38)
            bank = -4.3 * sway
            lean = (10.3 if advance > 0 else 4.14) + 2.6 * push
            counter = advance * 6.82 * cos(current - 0.39)
        direction = q(2.9 + push * 2.6, yaw, -3.95 * weight)
        for side, suffix in SIDES:
            feet[suffix] = planted_foot(rig, clip, t, side, suffix)
        rig.legs(pose, feet, hips, direction, s * 0.44 if lateral else 0)
        chest = q(lean, counter, bank)
        gaze = q(0.57 + 1.69 * sin(2 * current - 0.78), 1.01 * weight, 0.25 * bank)
        aim = q(1.89 * sin(2 * current - 0.84), counter * 0.36, bank * 0.6 + 0.71 * weight)
        shift = Vector((0.59 * weight, 0.86 * push, -0.67 * sin(current - 0.45)))
        spring = 6.3 * sin(2 * current - 0.98) + 3.5 * weight
    elif clip == "jump_tuck":
        spring = curve(t, [(0, 0), (0.11, -4), (0.32, 12), (0.61, 4), (0.84, 1), (1, -3)])
        fold = curve(t, [(0, 0), (0.12, 0.26), (0.36, 0.98), (0.54, 1), (0.73, 0.72), (0.94, 0.16), (1, 0)])
        hips += Vector((-1.82 * fold, 2.6 * fold - 2.44 * sin(pi * t * 2), -0.87 * fold))
        direction = q(-12 * fold, -16.2 * fold, -6.8 * fold)
        for side, suffix in SIDES:
            f = rig.at["foot" + suffix]
            target = Vector((f.x, 0, f.z))
            if side > 0:
                target += Vector((4.74, 22.94, 9.78)) * fold * rig.size
                pitch = 24.5 * fold
            else:
                target += Vector((-1.42, 14.4, -17.75)) * fold * rig.size
                pitch = 68 * fold
            feet[suffix] = rig.foot(suffix, target, pitch, pitch * 0.86, side * 13 * fold, 7.2 * fold)
        rig.legs(pose, feet, hips, direction, -0.05 * fold)
        chest = q(22.8 * fold, 9.6 * fold, -9.2 * fold)
        gaze = q(5.52 * fold, -4.2 * fold, 6.4 * fold)
        aim = q(-7.4 * fold, 7.5 * fold, -13.62 * fold)
        shift = Vector((-1.71, 1.23, -1.62)) * fold
        sway = 1.51 * fold
    else:
        angle = t * tau if clip == "idle" else 0
        breath = sin(angle)
        sway = 0.79 * sin(angle) + 0.21 * sin(2 * angle)
        hips += Vector((sway * 1.05, 0.29 * (cos(angle) - 1), 0.35 * breath))
        direction = q(0.7 * breath, -2.29 * sway, -1.61 * sway)
        for side, suffix in SIDES:
            ankle = rig.at["foot" + suffix]
            feet[suffix] = rig.foot(suffix, Vector((ankle.x, 0, ankle.z)), 0)
        rig.legs(pose, feet, hips, direction, 0)
        recoil = rig.kick * curve(t, [(0, 0), (0.091, 0.78), (0.182, 1), (0.33, 0.66),
                                   (0.48, 0.29), (0.68, -0.098), (0.87, 0.038), (1, 0)]) if clip == "fire_recoil" else 0
        chest = q(-1.04 * breath - 4.89 * recoil, 2.26 * sway + 2.23 * recoil, 1.45 * sway + 1.8 * recoil)
        scan = 3.78 * sin(angle) - 1.91 * sin(2 * angle) if rig.kind != "pyro" else 6.2 * sin(angle)
        gaze = q(1.16 * sin(angle * 2) + 1.37 * recoil, scan, 1.45 * sway + 1.79 * recoil)
        aim = q(-0.9 * breath - 9.17 * recoil, 1.04 * sway + 1.92 * recoil, -0.91 * sway + 2.89 * recoil)
        shift = Vector((0.31 * sway, 0.33 * breath, -2.52 * recoil + 0.13 * breath))
        spring = 1.41 * breath - 6.74 * recoil
    pose.turn("spine", direction.slerp(chest, 0.47))
    pose.turn("chest", chest)
    pose.turn("neck", chest.slerp(gaze, 0.39))
    pose.turn("head", gaze)
    weapon_pivot = rig.at["hand_R"]
    grip = pose.get("chest") @ weapon_pivot + shift * rig.size
    if rig.kind == "pyro" and (running or fold):
        grip, aim = raise_flamethrower(rig, pose, grip, aim, clip, fold)
    rig.arms(pose, pivot(weapon_pivot, aim, grip))
    rig.dress(pose, spring, 4.67 * sway)
    if recoil:
        for key in ("index_01_R", "index_1_R"):
            if key in rig.at:
                pose.turn(key, aim @ q(0, 13 * recoil, 0))
    return pose


def fall(rig, clip, t):
    front = clip in ("death_front", "death_launch")
    launch = clip == "death_launch"
    side = 1 if clip == "death_left" else -1 if clip == "death_right" else 0
    sign = -1 if front else 1
    pose = Pose(rig)
    hit = curve(t, [(0, 0), (0.12, 1), (0.23, 0.67), (0.38, -0.24), (0.51, 0.15), (0.76, 0)])
    collapse = curve(t, [(0, 0), (0.145, 0.04), (0.33, 0.19), (0.55, 0.57),
                         (0.744, 1.015), (0.86, 0.937), (1, 1)])
    sink = curve(t, [(0, 0), (0.14, 0.12), (0.33, 0.92), (0.48, 1), (0.67, 0.24), (0.82, 0.03), (1, 0)])
    settle = smooth(t, 0.41, 0.828)
    loose = smooth(t, 0.069, 0.66)
    shake = 0.94 * sin(3.81 * pi * t) * sin(pi * t)
    if launch:
        collapse = smooth(t, 0.058, 0.891)
        sink = sin(pi * t) ** 2
        loose = smooth(t, 0.03, 0.48)
        settle = smooth(t, 0.47, 0.931)
    if side:
        yaw = side * (38 * collapse + 31 * sink)
        hip_q = q(6.11 * sink - 10 * collapse, yaw, side * (87.2 * collapse + 6.3 * hit))
        chest_q = q(24 * collapse + 18 * sink, yaw - side * 18 * sink, side * (91.8 * collapse + 21 * hit))
        skull_q = q(28.4 * collapse, yaw - side * 17.4 * hit, side * (99.2 * collapse + 9 * hit))
        fwd = 0
    else:
        yaw = (17.6 if front else -25.2) * collapse + shake * 12.4
        spin = -360 * collapse if launch else 0
        fwd = sign * (84.3 if front else 91.6) * collapse + spin
        hip_q = q(fwd + 3.1 * hit - 18 * sink, yaw, 7 * shake + 8.6 * collapse)
        chest_q = q(fwd + sign * (19.7 * hit - 5.9 * settle) + 22.7 * sink, yaw + 7.2 * shake,
                    11.7 * collapse + 9.6 * shake)
        skull_q = q(fwd + sign * (27.3 * settle + 0.92 * hit + 13 * shake), yaw - 23 * collapse,
                    7.2 * shake + 16 * collapse)
    pos = rig.hip + Vector((-side * 3.7 * sink, 0, sign * 1.74 * sink))
    pose.skin["pelvis"] = pivot(rig.hip, hip_q, pos)
    pose.turn("spine", hip_q.slerp(chest_q, 0.52))
    pose.turn("chest", chest_q)
    pose.turn("neck", chest_q.slerp(skull_q, 0.55))
    pose.turn("head", skull_q)
    for s, suffix in SIDES:
        stagger = (1 if s > 0 else 0.56)
        fold = sink * (56.1 if front else 51.2) * stagger
        rest_bend = (29.1 if s > 0 else 9.0) * settle
        if side:
            leg_q = hip_q @ q(-fold - rest_bend * 1.72, s * (11.6 * sink + 5 * collapse), s * 11 * sink)
            shin_q = hip_q @ q(fold * 1.14 + rest_bend * 0.98, s * 7 * sink, s * (14 * sink + 3 * collapse))
        else:
            spread = s * (16.4 * collapse + 11 * sink)
            if launch:
                fold *= 0.93 + s * 0.23 * shake
            knee = (-rest_bend if front else 9.55 * settle)
            leg_q = q(fwd - fold + knee, yaw - sign * spread, spread * 0.62)
            shin_q = q(fwd + 0.95 * fold + (0.73 * rest_bend if front else 21.62 * settle),
                       yaw - sign * spread * 0.71, spread)
        flexion = leg_q.rotation_difference(shin_q)
        bend_amount = min(flexion.angle, tau - flexion.angle)
        limit = radians(111)
        if bend_amount > limit:
            correction = 0.5 * (bend_amount - limit) / bend_amount
            leg_q, shin_q = leg_q.slerp(shin_q, correction), shin_q.slerp(leg_q, correction)
        pose.turn("thigh" + suffix, leg_q)
        pose.turn("shin" + suffix, shin_q)
        pose.turn("foot" + suffix, shin_q @ q(19 * sink + 14 * collapse, s * 19 * loose, -s * 17 * collapse))
        pose.turn("toe" + suffix, shin_q @ q(11 * sink + 13 * collapse, s * 17 * loose, -s * 14 * collapse))
    amount = smooth(t, 0.65, 0.92) if launch else smooth(t, 0.43, 0.88)
    if clip not in rig.landed:
        rig.landed[clip] = settled(rig, clip)
    landing = rig.landed[clip]
    settle_limbs(pose, landing, amount)
    for s, suffix in SIDES:
        fling_arm(rig, pose, landing, s, suffix, t, launch, side, hit, shake)
        roll_wrist(rig, pose, suffix)
    rig.dress(pose, 14.7 * shake * (1 - amount), 9.2 * hit)
    lift = -rig.floor(pose)
    airborne = False
    if launch:
        u = clamp(t / 0.859)
        ballistic = rig.hip.y * (1 - u) + 9.32 * u + 4 * 34.6 * u * (1 - u)
        arc = ballistic - pose.point("pelvis").y
        airborne = arc > lift and u < 1
        if airborne:
            lift = arc
    pose.translate(Y * lift)
    clearance = 0.07 + (1.23 if side else 0.59) * (1 - smooth(t, 0.84, 1.0))
    for _ in range(3):
        if not clear_muzzle(rig, pose, clearance):
            break
        roll_wrist(rig, pose, "_R")
        minimum = rig.floor(pose)
        if abs(minimum) <= 0.0001 or (airborne and minimum > 0):
            break
        pose.translate(-Y * minimum)
    return pose


def horizontal(v):
    return Vector((v.x, 0, v.z)).normalized()


def hand_rest(rig, pose, side, suffix, orientation, side_fall):
    at = rig.at
    arm, lower, hand = (bone + suffix for bone in ("upper_arm", "forearm", "hand"))
    start = pose.point(arm)
    l1, l2 = (at[lower] - at[arm]).length, (at[hand] - at[lower]).length
    aim = q(0, -69, 87)
    if side_fall:
        yaw = 85 if side_fall > 0 else -45
        aim = q(0, 16, side_fall * 59) if rig.kind == "pyro" else q(0, yaw, side_fall * 87)
    height = 2.56 if side > 0 else 3.29
    if side < 0 and rig.weapon is not None:
        offset = (aim @ rig.held.to_quaternion()).to_matrix()
        height = max(height, -float((rig.weapon @ np.array(offset[1])).min()) + 0.07)
    if side_fall:
        low = side == -side_fall
        along = horizontal(Vector((0.81 * side_fall if low else -0.34 * side_fall, 0, 1.0)))
        hint = Vector((-side_fall if low else side_fall, -0.31, 0.04))
    else:
        along = horizontal(Vector((side, 0, -0.71 if side > 0 else 0.21)))
        hint = Vector((0.37 * side, -0.71, 0.89))
    flat = sqrt(max(0.01, (l1 + l2 - 0.46) ** 2 - (height - start.y) ** 2))
    target = start + along * flat
    target.y = height
    mid = bend(start, target, l1, l2, hint)
    if mid.y < 3.43:
        mid = bend(start, target, l1, l2, hint + Y * 0.88)
    pose.skin[arm] = orient_between(at[arm], at[lower], start, mid, orientation)
    pose.skin[lower] = orient_between(at[lower], at[hand], mid, target, orientation)
    if side > 0:
        aim = pose.skin[lower].to_quaternion() @ q(-4, 13, -14)
    pose.skin[hand] = pivot(at[hand], aim, target)
    if side < 0:
        pose.skin["weapon_R"] = pose.skin[hand].copy()


def leg_rest(rig, pose, s, suffix, facing, side, front):
    at = rig.at
    thigh, shin, foot, toe = (stem + suffix for stem in ("thigh", "shin", "foot", "toe"))
    h = pose.point(thigh)
    first, second = rig.leg_reach[suffix]
    if side:
        direction = horizontal(Vector((side, 0, 0.43 if s == side else -0.35)))
        hint = Vector((-0.23 * side, 0.36 if s == side else -0.06, 1.0))
        orientation = q(9, -side * s * 17, 89 * side) @ q(11, s * 5)
        reach = (first + second) * (0.769 if s == side else 0.946)
    else:
        direction = horizontal(Vector((s * (0.44 if s > 0 else 0.27), 0, 1 if front else -1)))
        hint = Vector((s * 0.85, 1, -0.06)) if front else Vector((s * 0.92, -0.17, 0.1))
        orientation = q((-57 if s > 0 else -81) if front else 88, s * 17, s * 8) @ q(0, s * (25 if front else 53))
        reach = (first + second) * (0.759 if front and s > 0 else 0.96)
    pos = Vector((h.x, 0, h.z)) + direction * reach
    boot = pivot(at[foot], orientation, pos)
    tip = pivot(at[toe], orientation, boot @ at[toe])
    points, _ = rig.footprints[suffix]
    height = -min(vertex_transform(points, boot)[:, 1])
    limit = sqrt(max(0.01, (first + second - 0.22) ** 2 - (height - h.y) ** 2))
    shift = Y * height - direction * max(0, reach - limit)
    boot.translation += shift
    tip.translation += shift
    b = boot @ at[foot]
    k = bend(h, b, first, second, hint)
    pose.skin[thigh] = orient_between(at[thigh], at[shin], h, k, facing)
    pose.skin[shin] = orient_between(at[shin], at[foot], k, b, facing)
    pose.skin[foot], pose.skin[toe] = boot, tip


def settled(rig, clip):
    pose = Pose(rig)
    front = clip in ("death_front", "death_launch")
    side = 1 if clip == "death_left" else -1 if clip == "death_right" else 0
    if side:
        facing = q(0, side * 11, side * 89)
        hip = facing @ q(-8, -8 * side)
        body = facing @ q(18, 5 * side)
        skull = facing @ q(26, -8 * side, side * 9)
    elif front:
        hip = q(-87, 13, 4)
        body = q(-88.5, 9, 7) @ q(0, -13)
        skull = q(-111, 7, 6) @ q(0, 21)
    else:
        hip = q(86, -14, 12)
        body = q(82, -18, 5) @ q(0, 17)
        skull = q(90, -13, 3) @ q(0, 59)
    pose.skin["pelvis"] = pivot(rig.hip, hip)
    pose.turn("spine", hip.slerp(body, 0.42))
    pose.turn("chest", body)
    pose.turn("neck", body.slerp(skull, 0.31))
    pose.turn("head", skull)
    pose.translate(-Y * rig.floor(pose, torso=True))
    for s, suffix in SIDES:
        leg_rest(rig, pose, s, suffix, hip, side, front)
        hand_rest(rig, pose, s, suffix, body, side)
    pose.translate(-Y * rig.floor(pose))
    return pose


def settle_limbs(pose, landing, amount):
    if amount <= 0:
        return
    for k, frame in pose.skin.items():
        turn = frame.to_quaternion().slerp(landing.get(k).to_quaternion(), amount)
        if k == "pelvis":
            p = pose.point(k).lerp(landing.point(k), amount)
            pose.skin[k] = pivot(pose.rig.hip, turn, p)
        else:
            pose.turn(k, turn)


def fling_arm(rig, pose, landing, s, suffix, t, launch, side, hit, shake):
    arm, fore, hand = (stem + suffix for stem in ("upper_arm", "forearm", "hand"))
    a, b, c = (rig.at[k] for k in (arm, fore, hand))
    if side:
        extend = Vector((s * 0.46, 0.31, 0.83))
        raise_hand = Vector((s * 0.27, 0.65 + side * s * 0.18, 0.81))
    elif launch:
        extend = Vector((s * 0.84, 0.34 + s * 0.44, 0.38))
        raise_hand = Vector((s * 0.25, 0.73 - s * 0.28, 0.86))
    else:
        extend = Vector((s * 0.87, 0.55, 0.39))
        raise_hand = Vector((s * 0.31, 0.77, 0.86))
    chest = pose.get("chest").to_quaternion()
    end_chest = landing.get("chest").to_quaternion().inverted()
    swing = (b - a).rotation_difference(extend)
    release = (c - b).rotation_difference(raise_hand)
    for k, airborne, delay in ((arm, swing, 0), (fore, release, 0.042)):
        u = t - delay
        rise = smooth(u, 0.02, 0.39 if launch else 0.48)
        fall = smooth(u, 0.49 if launch else 0.362, 0.862 if launch else 0.818)
        end = end_chest @ landing.get(k).to_quaternion()
        local = Quaternion().slerp(airborne, rise).slerp(end, fall)
        flutter = q(6 * s * shake, 5 * shake, 3 * hit) if side else q(10 * s * shake, 12 * shake, 3 * hit)
        if side and s < 0:
            flutter = flutter @ q(0, -18 * smooth(t, 0, 0.098) * (1 - smooth(t, 0.18, 0.44)), 0)
        if side > 0 and s > 0:
            sweep = smooth(t, 0.34, 0.616) * (1 - smooth(t, 0.665, 0.879))
            flutter = flutter @ q(-46 * sweep, -8 * sweep, 0)
        pose.turn(k, chest @ flutter @ local)
    flick = q(-14, 22, -17) if s > 0 else q(-16, -21, -25)
    rest = landing.get(fore).to_quaternion().inverted() @ landing.get(hand).to_quaternion()
    relative = Quaternion().slerp(flick, rise).slerp(rest, fall)
    pose.turn(hand, pose.get(fore).to_quaternion() @ relative @ q(0, 0, hit * 8))
    if s < 0:
        pose.skin["weapon_R"] = pose.get(hand).copy()
    else:
        for finger in ("thumb", "index", "middle", "ring", "little"):
            for i in (1, 2):
                key = f"{finger}_{i:02d}{suffix}"
                if key in rig.at:
                    base = pose.get(rig.parent[key]).to_quaternion()
                    pose.turn(key, base @ q(0, (27 if finger != "thumb" else -16) * rise, 0))


def roll_wrist(rig, pose, suffix):
    fore, hand, twist = (name + suffix for name in ("forearm", "hand", "forearm_twist"))
    if twist not in rig.at:
        return
    start, end = pose.point(fore), pose.point(hand)
    natural = orient_between(rig.at[fore], rig.at[hand], start, end, pose.get(hand).to_quaternion())
    current = pose.get(fore).to_quaternion()
    roll = current.slerp(natural.to_quaternion(), 0.5)
    pose.skin[twist] = pivot(rig.at[fore], roll, start)


def clear_muzzle(rig, pose, clearance):
    if rig.weapon is None:
        return False
    hand = "hand_R"
    gun = pose.get(hand)
    row = np.array((gun @ rig.held)[1])
    depth = clearance - float((rig.weapon @ row[:3] + row[3]).min())
    if depth <= 1e-5:
        return False
    at = rig.at
    arm, fore = "upper_arm_R", "forearm_R"
    start = pose.point(arm)
    target = pose.point(hand) + Y * depth
    first, second = (at[arm] - at[fore]).length, (at[fore] - at[hand]).length
    rod = target - start
    if rod.length > first + second - 0.08:
        max_horiz = sqrt(max(0.01, (first + second - 0.08) ** 2 - rod.y ** 2))
        target = start + horizontal(rod) * max_horiz + Y * rod.y
    mid = bend(start, target, first, second, pose.point(fore) - start)
    for k, dest in ((arm, mid), (fore, target)):
        pivot_point = start if k == arm else mid
        next_key = fore if k == arm else hand
        pose.skin[k] = orient_between(at[k], at[next_key], pivot_point, dest, pose.get(k).to_quaternion())
    pose.skin[hand] = pivot(at[hand], gun.to_quaternion(), target)
    pose.skin["weapon_R"] = pose.skin[hand].copy()
    return True


def key_action(rig, name, frames):
    action = bpy.data.actions.new(name)
    slot = action.slots.new("OBJECT", rig.arm.name)
    layer = action.layers.new(name)
    strip = layer.strips.new(type="KEYFRAME")
    bag = strip.channelbag(slot, ensure=True)
    for k, bone in rig.bones.items():
        bone.rotation_mode = "QUATERNION"
        for channel, index, default in (("location", 0, [0, 0, 0]), ("rotation_quaternion", 1, [1, 0, 0, 0])):
            keys = np.array([tuple(p[k][index]) for p in frames], dtype=np.float64)
            if index:
                if keys[0, 0] < 0:
                    keys[0] *= -1
                for j in range(1, len(keys)):
                    if np.dot(keys[j - 1], keys[j]) < 0:
                        keys[j] *= -1
            if np.max(np.abs(keys - default)) <= (0.00001 if index else 0.00014):
                continue
            for j, values in enumerate(keys.T):
                fc = bag.fcurves.new(bone.path_from_id(channel), index=j)
                fc.keyframe_points.add(len(values))
                fc.keyframe_points.foreach_set("co", np.column_stack((np.arange(len(values)), values)).ravel())
                for point in fc.keyframe_points:
                    point.interpolation = "LINEAR"
                fc.update()
    action.use_fake_user = True
    return action


def apply_suite(armature, kind="default", subjects=None, weapon=None, reference=None):
    scene = bpy.context.scene
    scene.render.fps = 30
    scene.render.fps_base = 1.0
    scene.frame_start = 0
    scene.frame_end = max(FRAMES.values())
    animation = armature.animation_data_create()
    animation.use_nla = False
    animation.action = None
    for b in armature.pose.bones:
        b.matrix_basis = I
    rig = Rig(armature, kind, subjects, weapon, reference)
    animation.action = None
    for b in armature.pose.bones:
        b.matrix_basis = I
    for name in (*FRAMES, *ALIASES):
        existing = bpy.data.actions.get(name)
        if existing:
            existing.name = "source_" + name
            existing.use_fake_user = True
    clips = {}
    for name, count in FRAMES.items():
        sample = fall if name.startswith("death") else combat
        poses = [sample(rig, name, i / count).channels() for i in range(count + 1)]
        if name in CYCLES or name == "fire_recoil":
            poses[-1] = poses[0]
        action = key_action(rig, name, poses)
        clips[name] = action
    for name, alias in ALIASES.items():
        action = clips[alias].copy()
        action.name = name
        action.use_fake_user = True
        clips[name] = action
    animation.action = clips["idle"]
    scene.frame_set(0)
    return clips
