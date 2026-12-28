import numpy as np

from anatomy import SIDES
from tailor import X, Y, Z, gaussian as g, pchip, smooth, turn, unit


def tuck(y, axis, width=0.8):
    t = (y - axis) / width
    return 0.79 * g(t - 0.48) - g(1.16 * (t + 0.66))


def boot(t, a, side, suffix):
    ankle = a.ankle(side)
    basis = a.foot_basis(side)
    origin = ankle - Y * ankle[1]
    foot, toe, shin = (s + "_" + suffix for s in ("foot", "toe", "shin"))
    height = a.select(12.5, 14.15, 11.8)
    bulk = a.select(1, 1.08, 1.04)
    dye = a.select("hide", "rubber", "hide")

    def weights(p, q):
        q = (p - origin) @ basis
        toe_w = smooth(q[:, 2], 2.15, 6.3) * smooth(q[:, 1], 6.95, 1.9)
        leg_w = np.clip((q[:, 1] - 1.67) / 6.94, 0, 1)
        return {foot: (1 - toe_w) * (1 - leg_w), toe: toe_w, shin: leg_w * (1 - toe_w)}

    def shape(x, y, z):
        wide = 0.89 + 0.16 * smooth(z, 0.4, 6.2)
        right = side * (0.24 * smooth(z, 0, 4.8) - 0.44 * smooth(z, 4.3, 7.7))
        return x * wide * bulk + right, y + 0.43 * smooth(z, 6.6, 8.65), z

    t.loft("Lug sole", "sole", weights, [(0.29, 2.87, 5.84, 0, 2.31), (0.48, 3.08, 6.15, 0, 2.31),
           (1.04, 3.07, 6.2, 0, 2.31), (1.36, 2.93, 6.1, 0, 2.31)], n=14, square=0.62,
           reshape=shape, basis=basis, center=origin, strip_caps=True, detail="sole")
    for i, (z, w) in enumerate([(-2.08, 2.31), (-0.69, 2.71), (0.67, 2.69), (3.39, 3.06),
                               (4.89, 3.15), (6.29, 2.94), (7.52, 2.17)]):
        bottom = 0.19 if i == 6 else 0
        lug = [(bottom, w * 0.98 * bulk, 0.52), (0.69 + bottom, w * bulk, 0.67)]
        t.loft("Tread", "sole", weights, lug, n=6, phase=0.5, square=0.5, center=origin,
               basis=basis, reshape=lambda x, y, v: (x, y, v + z + 0.12 * np.abs(x)), sharp=0.86)
    t.loft("Rand", "welt" if not a.pyro else "edge", weights,
           [(1.14, 3.04, 6.23, 0, 2.31), (1.58, 3, 6.11, 0, 2.31)],
           n=14, square=0.62, center=origin, basis=basis, reshape=shape, strip_caps=True, detail="welt")

    def last(x, y, z):
        front = smooth(z, 2.4, 6.1)
        form = 0.27 * tuck(y, 6.2 + side * 0.38 * x) * g((z - 1.6) / 2.4)
        ankle_curve = 0.48 * smooth(y, 4.6, 12)
        return (x * (1 + 0.11 * front) * bulk - side * 0.19 * front - side * ankle_curve,
                y - 0.21 * front, z + form + ankle_curve)

    profile = [(1.24, 2.81, 5.98, 0, 2.28), (2.47, 2.79, 5.87, 0, 2.27), (3.2, 2.66, 5.51, 0, 2.14),
               (3.91, 2.48, 4.63, 0, 1.45), (4.72, 2.44, 3.54, 0, 0.48), (5.91, 2.61, 2.92, 0, 0.1),
               (7.3, 2.59, 2.78, 0, -0.02), (height - 1.3, 2.89, 3.17, 0, -0.12),
               (height - 0.28, 2.92, 3.29, 0, -0.17)]
    t.loft("Field boots", dye, weights, profile, n=14, square=0.74, center=origin,
           basis=basis, reshape=last, strip_caps=True, detail="jackboot" if a.pyro else "boot", density=1.23)
    collar = [(-1.18, 2.97 * bulk, 3.3), (-0.95, 3.19 * bulk, 3.49),
              (0.5, 3.29 * bulk, 3.52), (0.72, 3.06 * bulk, 3.41)]
    t.loft("Boot cuff", "oxide" if not a.pyro else "yellow", shin, collar, n=12, square=0.8,
           center=origin + basis @ [-side * 0.51, height - 0.61, 0.31], basis=basis, detail="cuff")
    if a.demo:
        cap = [(1.52, 2.66, 1.96, 0, 6.36), (1.8, 2.79, 2.03, 0, 6.4),
               (2.69, 2.7, 1.99, 0, 6.34), (3.66, 2.2, 1.46, 0, 5.8)]
        t.loft("Blast toe", "oxide", weights, cap, n=12, square=0.61, center=origin,
               basis=basis, detail="blast_toe", reshape=lambda x, y, z: (x, y - 0.17 * (z - 6), z))
        strap = origin + basis @ [-side * 0.32, 8.66, 0.21]
        t.stock("Ankle strap", "hide", shin, strap, (3.17, 0.85, 3.44), basis=basis, square=0.74,
                bevel=0.19, n=12, detail="cuff")
        t.plate("Buckle", "brass", shin, strap + basis @ [side * 2.85, 0, 1.92], (1.16, 0.78, 0.32),
                radius=0.21, basis=basis @ turn(Y, side * 64), bevel=0.14, detail="buckle")
    if not a.pyro:
        def lace_weights(p, q):
            toe_w = 0.68 * weights(p, q)[toe]
            leg_w = np.clip((q[:, 1] - 1.75) / 7.5, 0, 1)
            return {foot: 1 - leg_w - toe_w, toe: toe_w, shin: leg_w}

        path = [(0, 3.6, 5.92), (0, 4.26, 4.44), (0, 5.02, 3.53),
                (-side * 0.19, 6.55, 2.89), (-side * 0.32, 8.9, 3.13), (-side * 0.48, height - 0.3, 3.51)]
        t.strap("Tongue", "saddle", lace_weights, path, 1.48, 0.19, center=origin, basis=basis,
                detail="laces", density=1.75).relax_weights(0.37)
    else:
        t.plate("Kick plate", "edge", toe, origin + basis @ [0, 2.5, 7.68], (2.57, 0.99, 0.43),
                basis=basis @ turn(X, -19), radius=0.51, detail="toe_cap", bevel=0.22)
        t.strap("Instep strap", "oxide", weights,
                [(-2.92, 3.1, 1.6), (-2.7, 4.12, 2.3), (-1.59, 4.84, 3.18),
                 (1.46, 4.84, 3.18), (2.72, 4.02, 2.31), (2.95, 3.1, 1.56)],
                0.81, 0.23, across=unit(Y - Z), center=origin, basis=basis, detail="strap")


def leg(t, a, s, suffix):
    hip = a.joint("thigh_" + suffix)
    knee = a.joint("shin_" + suffix)
    ankle = a.ankle(s)
    path = np.array([ankle, knee, hip])[:, (1, 0, 2)]
    shin, thigh, knee_fold = "shin_" + suffix, "thigh_" + suffix, "shin_bend_" + suffix
    base = a.select(11.16, 12.55, 10.46)
    bulk = a.select(1, 1.033, 1.025)
    ends = a.hip + 1.29
    profile = [(base - 1.3, 2.7, 2.75), (base + 0.48, 3.21, 3.25),
               (base + 1.52, 3.68, 3.69), (16.25, 3.56, 3.71), (18.56, 3.13, 3.31),
               (20.9, 3.39, 3.75), (22.32, 3.77, 4), (25.04, 3.91, 4.17),
               (30.1, 4.37, 4.91), (33.7, 4.57, 5.05), (37.1, 4.66, 4.86),
               (ends, 3.96, 4.08)]

    def wrinkles(x, y, z):
        forward, outer = smooth(z, 0, 2.8), smooth(s * x, 0, 3)
        h = 0.54 * tuck(y, 21.78 + 0.47 * s * x + 0.06 * x ** 2, 0.68) * (0.96 - 0.59 * forward)
        h += 0.52 * tuck(y, 19.42 - 0.41 * s * x, 0.65) * (0.5 + 0.5 * outer)
        h += 0.51 * tuck(y, base + 1.95 - 0.36 * z + 0.33 * s * x, 0.78)
        h += 0.35 * tuck(y, 17.22 + 0.42 * z, 0.68) * (1 - forward)
        h += 0.54 * tuck(y, 24.85 + 0.46 * s - 0.46 * s * x + 0.18 * z + 0.043 * x ** 2, 0.84) * forward
        h += 0.48 * tuck(y, 33.8 + 0.69 * s + 0.54 * s * x - 0.067 * x ** 2, 0.96) * forward
        h += 0.38 * tuck(y, 31.75 + 0.69 * s * x, 0.79) * (1 - outer)
        h += 0.46 * tuck(y, 28.26 + 0.53 * z, 1.16) * (1 - forward)
        h += 0.24 * np.sin(z * 1.33 + x * 0.28 + s) * g((y - 29) * 0.28)
        h *= smooth(y, base, base + 1.58) * smooth(y, 38.6, 35.7)
        h += 0.44 * outer * g((y - 31.61) / 3.1)
        h += 0.38 * tuck(y, 29.35 - 0.64 * s * x - z * 0.15, 0.89) * forward * (1 - outer)
        ox, oz = np.moveaxis(pchip(path, y), -1, 0)
        q = 1 + h / 4
        return ox + x * bulk * q, y, oz + z * q - 0.54 * g((y - 14.46) / 3.67)

    def bind(p, q):
        offset = q[:, 1] - knee[1]
        amount = np.clip(np.abs(offset) / (8 if a.demo else 11), 0, 1)
        if a.soldier:
            amount **= 1.18
        seat = 0.17 * np.clip((q[:, 1] - 33.4) / 7, 0, 1)
        return {shin: amount * (offset < 0), thigh: amount * (offset >= 0) - seat,
                knee_fold: 1 - amount, "pelvis": seat}

    def local(p):
        xz = pchip(path, p[:, 1])
        return p - np.column_stack([xz[:, 0], np.zeros(len(p)), xz[:, 1]])

    pants = t.loft("Combat trousers", a.select("fatigue", "denim", "charcoal"), bind, profile, n=54, samples=79,
                   reshape=wrinkles, square=0.86, budget=824 if a.demo else 920, local=local,
                   detail="suit_legs" if a.pyro else "trousers")
    if not a.soldier:
        pants.relax_weights(0.21)
    if a.demo:
        basis = a.foot_basis(s) @ turn(X, 4)
        center = knee + basis @ [0, 0.21, 3.32]
        t.plate("Knee guard", "oxide", knee_fold, center, (3.12, 3.48, 1.18), radius=1.14, basis=basis,
                bevel=0.53, detail="knee")
        t.plate("Knee shell", "steel", knee_fold, center + basis @ [0, 0.18, 0.97], (2.58, 2.67, 0.69),
                radius=1.08, basis=basis, bevel=0.44, detail="guard")
        for dy in (-1.8, 1.74):
            t.stock("Knee elastic", "oxide", knee_fold, knee + Y * dy, (3.76, 0.55, 4.11), bevel=0, n=10)
    else:
        center = (hip + knee) * 0.5 + [s * 4.08, 0.39, -0.32]
        basis = turn(Y, s * 79) @ turn(X, s * 5)
        t.plate("Thigh pocket", "denim" if a.pyro else "fatigue", thigh, center, (2.59, 3.47, 0.91),
                basis=basis, radius=0.55, bevel=0.31, detail="cargo")
        t.plate("Pocket flap", "blue" if a.pyro else "fatigue", thigh, center + basis @ [0, 2.55, 0.83],
                (2.66, 1.01, 0.26), basis=basis @ turn(X, 7), radius=0.39, bevel=0.14, detail="flap")


def lower(t, a):
    t.loft("Seat", a.select("fatigue", "denim", "charcoal"), "pelvis",
           [(-4.36, 3.12, 2.68), (-2.21, 7.68, 5.2), (-0.66, 8.9, 5.49), (2.82, 8.53, 5.24),
            (5.4, 7.24, 4.38)], center=a.pelvis, square=0.85, n=16, detail="seat")
    for s, suffix in SIDES:
        leg(t, a, s, suffix)
        boot(t, a, s, suffix)


class Jacket:
    def __init__(self, a):
        self.a = a
        self.base = a.pelvis
        self.depth = a.select(1, 1.105, 1.077)
        self.wide = a.select(1, 1.02, 1.06)
        self.yaw = np.arctan2(a.torso[0, 2], a.torso[0, 0])
        dh = a.shoulder_height - a.hip - 20.7
        self.profile = [
            (a.select(-3.64, -1.34, 0.1), a.select(10.48, 9.62, 9.01), 6.32, 0, -0.14),
            (a.select(-3.02, -0.71, 0.67), a.select(10.49, 9.62, 8.92), 6.31, 0, -0.16),
            (2.17, 8.86, 5.41, 0, 0), (4.67, 8.28, 5.24, 0, 0.03), (6.22, 8.16, 5.46, 0, 0.04),
            (9.9, 8.78, 5.7, 0, 0.3), (13.73, 10.29, 6.11, 0, 0.56),
            (17.47 + dh, 11.51, 6.57, 0, 0.97), (19.76 + dh, 11.78, 6.18, 0, 1.29),
            (21.61 + dh, 11.04, 5.64, 0, 1.46), (22.91 + dh, 8.22, 4.84, 0, 1.44),
            (24.21 + dh, 4.73, 3.45, 0, 1.26)]
        self.square = 0.81 if not a.demo else 0.71

    def shape(self, x, y, z):
        a = self.a
        ax = np.abs(x)
        flanks = smooth(ax, 3.3, 9.44)
        front = smooth(z, 1, 4)
        back = smooth(z, -0.7, -3)
        h = 0.54 * tuck(y, 6.27 + 0.24 * x + 0.03 * x * x, 0.61) * front
        h += 0.38 * tuck(y, 8.62 + 0.17 * x - 0.021 * x * x, 0.78) * (front + back)
        h += 0.39 * tuck(y, 13 - 0.51 * ax, 0.9) * flanks
        h += 0.38 * tuck(y, 16.21 - 0.75 * ax - 0.13 * x, 0.79) * back
        h += 0.32 * tuck(y, 12.21 - 0.39 * x, 0.98) * (1 - front)
        h += 0.5 * tuck(y, 12.73 + 0.35 * ax - 0.09 * z, 0.68) * front
        h += 0.44 * tuck(y, 17.63 - 0.61 * z + 0.36 * x, 0.76) * flanks
        h -= 0.22 * g(x * 2.1) * front
        h += 0.32 * g((ax - 5.86) / 2.4) * g((y - 17.25) / 1.92) * front
        h *= smooth(y, 4.61, 6.63) * smooth(y, 24, 21) * a.select(1, 0.9, 0.39)
        h += 0.18 * np.sin(x * 0.81 - 0.28 * y + z * 0.86) * smooth(y, 2.61, -3.5)
        x = x * self.wide * (1 + h * 0.084)
        z = z * self.depth * (1 + h * 0.136)
        if a.soldier:
            notch = g(x / 1.46) * front
            y = y + smooth(y, 2.33, -3.35) * (notch * 2.59 + 0.27 * np.sin(0.65 * x + 2) + z * 0.094)
            z += (0.16 * z + 0.197 * x) * smooth(y, 2.63, -1.62)
        return x, y, z

    def warp(self, x, y, z):
        angle = self.yaw * smooth(y, 3.26, 21.2)
        c, s = np.cos(angle), np.sin(angle)
        return x * c + z * s, y, z * c - x * s + 0.46 * smooth(y, 7.88, 19)

    def point(self, x, y, depth=0, behind=False):
        w, d, _, z0 = np.moveaxis(pchip(self.profile, y), -1, 0)
        z = d * np.maximum(0, 1 - (np.abs(x) / w) ** (2 / self.square)) ** (self.square * 0.5)
        x, y, z = self.shape(x, np.asarray(y), z0 + (-z if behind else z))
        return self.base + np.stack(self.warp(x, y, z + (-depth if behind else depth)), -1)

    def normal(self, x, y, behind=False):
        dx = self.point(x + 0.7, y, behind=behind) - self.point(x - 0.7, y, behind=behind)
        dy = self.point(x, y + 0.86, behind=behind) - self.point(x, y - 0.86, behind=behind)
        return unit(np.cross(dx, dy)) * (-1 if behind else 1)

    def surface(self, x, y, z):
        return self.warp(*self.shape(x, y, z))

    def local(self, p):
        x, y, z = p.T
        ang = -self.yaw * smooth(y, 3.26, 21.2)
        c, s = np.cos(ang), np.sin(ang)
        return np.column_stack([x * c + z * s, y, z * c - x * s])

    def weights(self, p, q):
        x, y, z = q.T
        chest = smooth(y, 6.45, 14.95)
        lower = smooth(y, 9.59, 1.61)
        weights = {"spine": (1 - chest) * (1 - lower), "chest": chest, "pelvis": lower * (1 - chest)}
        tail = smooth(y, 1.89, -3.43)
        if self.a.soldier:
            for side, suffix in SIDES:
                fraction = smooth(x * side, 0.12, 4.2) * tail
                split = smooth(z, 0.62, -2.93)
                weights["coat_back_" + suffix] = 0.88 * split * fraction
                weights["pelvis"] -= 0.88 * split * fraction
                amount = 0.16 * fraction * (1 - split)
                weights["thigh_" + suffix] = amount
                weights["pelvis"] -= amount
        return weights

    def make(self, t):
        a = self.a
        t.loft("Field coat", a.select("blue", "blue", "armor"), self.weights, self.profile,
               n=90, samples=79, fan=True, square=self.square, center=self.base, reshape=self.surface, local=self.local,
               budget=a.select(1230, 1210, 660), detail=a.select("field", "quilt", "vest"), density=1.15)
        if not a.pyro:
            def bind(p, q):
                neck = smooth(q[:, 1], -6.2, -1.57)
                head = smooth(q[:, 1], -0.65, 2.6)
                return {"chest": 1 - neck, "neck": neck - head, "head": head}
            t.loft("Neck", "umber" if a.demo else "skin", bind,
                   [(-6.1, 4.93, 4.21, 0, -0.74), (-3.7, 3.96, 3.46, 0, -0.31),
                    (-1.56, 3.2, 3.13, 0, -0.35), (1.62, 3.13, 3.29, 0, -0.15),
                    (3.16, 2.85, 2.94, 0, -0.04)], center=a.head, n=12, detail="neck")
        collar(t, a, self)


def collar(t, a, jacket):
    origin = np.array([0, a.shoulder_height + 1.6, 1.3])
    if a.pyro:
        t.loft("Flash collar", "denim", "chest", [(-2.24, 6.56, 6.21), (-0.4, 6.85, 6.55),
               (1.26, 6.24, 6.12), (1.93, 5.76, 5.6), (2.12, 5.35, 5.06)], center=origin, n=16, detail="collar")
        t.loft("Neck seal", "oxide", "neck", [(1.51, 5.74, 5.6), (1.89, 5.92, 5.81),
               (2.61, 5.89, 5.78), (2.9, 5.62, 5.45)], n=16, center=origin, detail="rib")
    elif a.soldier:
        def split(x, y, z):
            return x, y - 4.91 * g(x / 3.77) * smooth(z, 0.3, 3.5), z
        t.loft("Stand collar", "denim", "chest", [(-1.4, 5.95, 5.46), (1.58, 5.63, 5.29),
               (3.91, 4.61, 4.63), (4.22, 4.21, 4.33)], n=16, reshape=split, center=origin, basis=a.torso, detail="collar")
        for s in (-1, 1):
            path = [(s * 5.11, 3.16, 1.61), (s * 5.08, 2.28, 3.72),
                    (s * 4.15, 0.71, 5.13), (s * 2.08, -1.81, 6.01), (s * 0.08, -4.83, 5.86)]
            t.strap("Lapel", "cobalt", "chest", path, [0.84, 1.36, 1.83, 1.21, 0.26],
                    0.33, X, center=origin, basis=a.torso, detail="strap")
    else:
        t.loft("Gorget", "oxide", "chest", [(-2.2, 6.52, 5.83), (0.24, 6.34, 5.94),
               (1.71, 5.93, 5.61), (2.21, 5.26, 4.96)], n=14, square=0.78, center=origin, basis=a.torso, detail="rib")
