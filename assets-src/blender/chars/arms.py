import numpy as np

from anatomy import SIDES
from tailor import Y, frame, gaussian as g, length, skin_blend, smooth, unit
from uniform import tuck


def upper_sleeve(t, a, side, suffix):
    upper = "upper_arm_" + suffix
    forearm = "forearm_" + suffix
    shoulder, elbow = a.joint(upper), a.joint(forearm)
    axis = elbow - shoulder
    size = length(axis)
    across = np.array([side, 0, -0.1])
    basis = frame(axis, across)
    wrist = a.wrists[suffix]
    inside = basis.T @ unit(wrist - elbow)
    weight = a.select(1, 1.056, 1.025)
    end = size - 3.16 if a.demo else size + 2.13
    profile = [(-3.81, 1.32, 1.63), (-3.09, 2.94, 3.06), (-1.4, 4.21, 4.06),
               (0.98, 4.67, 4.54), (3.43, 4.68, 4.33), (6.09, 4.21, 4.43),
               (8.13, 4.06, 4.24)]
    if a.demo:
        profile += [(9.22, 3.61, 3.83), (end, 3.6, 3.56)]
    else:
        profile += [(10.26, 3.77, 4.19), (12.18, 3.69, 3.56),
                    (end - 1.2, 3.1, 3.13), (end, 1.89, 1.95)]

    def wrinkles(x, y, z):
        inside_fold = smooth(inside[0] * x + inside[2] * z, -1.21, 2.48)
        h = 0.41 * tuck(y, 2.29 + 0.63 * z + 0.21 * x, 0.86) * smooth(x, 1.38, -0.44)
        h += 0.57 * tuck(y, 6.73 + 0.49 * z + 0.09 * x * x - side * 0.19 * x, 0.82)
        h += 0.59 * tuck(y, 8.99 - 0.31 * x + 0.42 * z, 0.94) * (1 - inside_fold * 0.5)
        h += 0.53 * tuck(y, 10.7 - 0.46 * z + 0.18 * x, 0.72)
        h -= 0.57 * g((y - size + 0.69) / 1.65) * inside_fold
        h += 0.33 * tuck(y, 0.21 - 0.43 * z + 0.15 * x, 0.83) * smooth(x, 2.7, 0.52)
        h += 0.27 * np.sin(0.78 * z + x * 0.59 + 0.25 * y) * g((y - 1.28) / 2.6)
        squish = 0.48 * g((y + 0.5) / 3.85)
        return x * (weight + h / 4.4) - squish, y, z * (weight + h / 4.2)

    def bind(p, q):
        shoulder_w = 0.22 * smooth(q[:, 1], 2, -4) * smooth(q[:, 0], 1.5, -3.0)
        elbow_w = 0.33 * smooth(q[:, 1], size - 3.05, end) if not a.demo else np.zeros(len(q))
        return {upper: 1 - shoulder_w - elbow_w, "clavicle_" + suffix: shoulder_w, forearm: elbow_w}

    t.loft("Sleeve", "blue", bind, profile, n=42, samples=47, reshape=wrinkles, basis=basis, center=shoulder,
           budget=440 if a.demo else 530, detail="sleeve" + suffix, density=1.05)
    if a.demo:
        t.loft("Rolled sleeves", "cobalt", upper, [(end - 2.99, 3.93, 4.14), (end - 2.46, 4.51, 4.64),
               (end - 1.3, 4.54, 4.63), (end - 1.19, 4.21, 4.29), (end - 0.86, 4.45, 4.51),
               (end + 0.3, 4.28, 4.41), (end + 0.63, 3.86, 3.91)], n=12, basis=basis, center=shoulder,
               reshape=lambda x, y, z: (x, y + 0.38 * np.sin(0.64 * x + z * 0.44), z), detail="cuff")
        t.loft("Elbow", "umber", bind, [(end - 1.24, 3.82, 3.81), (size - 1.21, 3.27, 3.31),
               (size + 0.39, 3.09, 3.07), (size + 1.96, 1.87, 1.81)],
               center=shoulder, basis=basis, n=11, detail="bicep")


def lower_sleeve(t, a, side, suffix):
    hand = "hand_" + suffix
    main = "forearm_" + suffix
    twist = "forearm_twist_" + suffix
    elbow, wrist = a.joint(main), a.wrists[suffix]
    axis = wrist - elbow
    across = np.array([side, -0.3, 0])
    basis = frame(axis, across)
    span = length(axis)

    def bend(p, q):
        distal = smooth(q[:, 1], 0.28, span - 2.42)
        wrist_w = distal * np.clip((q[:, 1] - span + 3.31) / 8.57, 0, 1)
        return {main: 1 - distal, twist: distal - wrist_w, hand: wrist_w}

    if a.demo:
        def muscle(x, y, z):
            radius = 0.35 * g((y - 3.9 - 0.79 * z) / 2.43) * np.sin(1.48 * x - 0.33 * z)
            radius += 0.25 * g((y - 7.71 - x * 1.1) / 2.19) * np.sin(z * 1.86 + x)
            return x * (1 + radius * 0.18), y, z * (1 + radius * 0.32)
        t.loft("Brachioradialis", "umber", bend, [(-2.42, 1.37, 1.67), (-0.6, 2.79, 3.11),
               (2.72, 3.56, 3.42), (5.22, 3.08, 3.09), (8.8, 2.61, 2.49),
               (span - 1.62, 2.16, 2.08), (span + 0.76, 1.98, 1.97)],
               n=26, samples=27, reshape=muscle, basis=basis, center=elbow, detail="muscle", budget=300)
    else:
        def cloth(x, y, z):
            h = 0.44 * tuck(y, 1.86 - 0.62 * z + 0.07 * x * x, 0.71)
            h += 0.51 * tuck(y, 4.48 + 0.37 * x + 0.29 * z, 0.87)
            h += 0.52 * tuck(y, 7.39 + 0.39 * z, 0.62)
            shrink = 1 - 0.29 * smooth(y, 4.08 if a.pyro else 7.61, 6.88 if a.pyro else 9.21)
            return x * (1 + h / 3.62) * shrink, y, z * (1 + h / 3.52) * shrink
        t.loft("Bloused sleeve", "blue", bend, [(-2.44, 1.92, 2.03), (-0.78, 3.36, 3.46),
               (2.4, 3.78, 3.73), (5.37, 3.53, 3.49), (7.8, 3.24, 3.43), (9.24, 2.67, 2.67)],
               n=27, samples=27, reshape=cloth, basis=basis, center=elbow, budget=250 if a.pyro else 330,
               detail="fire_sleeve" if a.pyro else "sleeve")
    start = a.select(7.9, 4.05, 9.03)
    radius = a.select(3.36, 4.21, 2.95)
    t.loft("Gauntlets", "rubber" if a.pyro else "hide", bend,
           [(start - 0.35, radius - 0.18, radius - 0.08), (start + 0.24, radius, radius),
            (start + 1.48, radius - 0.13, radius - 0.06), (span - 0.48, 2.33, 2.31),
            (span + 1.49, 2.09, 2.24)], n=11, square=0.86, center=elbow, basis=basis, detail="glove")
    t.loft("Storm cuff", a.select("saddle", "yellow", "edge"), bend,
           [(start, radius + 0.06, radius + 0.12), (start + 1.18, radius + 0.01, radius + 0.08)],
           n=11, square=0.86, center=elbow, basis=basis, detail="cuff")


def hand(t, a, side, suffix):
    center, basis = a.joint("hand_" + suffix), a.hand_basis(side)
    main = "hand_" + suffix
    carry = side > 0 and a.pyro
    scale = 1.07 if a.pyro else 1
    depth = 0.89 if carry else (1.32 if a.soldier else 1.19)
    dye = a.select("hide", "rubber", "oxide")
    t.loft("Thenar pad", dye, main, [(-2.69, 0.39, 0.97, side * 1.43, -0.77),
           (-2.14, 0.99, 1.98, side * 1.51, -0.51), (-0.73, 1.22, 2.51, side * 1.67, -0.54),
           (0.82, 1.29, 2.39, side * 1.66, -0.34), (1.99, 1.11, 2.01, side * 1.63, 0.02),
           (2.49, 0.72, 1.39, side * 1.59, 0.02)], square=0.84, n=10, center=center, basis=basis,
           detail="palm", density=1.33)
    for i, finger in enumerate(["index", "middle", "ring", "little", "thumb"]):
        if finger == "thumb":
            path = [(side * 1.92, 0.84, -1.33), (side * 1.61, 1.35, -1.66),
                    (side * 0.78, 1.62, -depth - 0.63), (side * -0.27, 1.38, -depth - 0.65),
                    (side * -1.31, 0.86, -depth - 0.32), (side * -1.81, 0.57, -0.75), (side * -1.83, 0.44, -0.46)]
            sizes = [0.79, 0.91, 0.87, 0.798, 0.73, 0.59, 0.38]
        else:
            height = [1.77, 0.52, -0.75, -1.93][i]
            shift = 0.43 if i == 0 and side < 0 else 0
            r = [0.637, 0.68, 0.648, 0.56][i] * scale
            x0 = 1.66 - i * 0.08
            path = [(side * 1.73, height, 0.41), (side * 1.51, height + 0.04, depth + 0.168),
                    (side * 0.86, height + 0.08 + shift, depth + 0.494), (side * -0.49, height + shift, depth + 0.52),
                    (side * -1.42, height - 0.06 + shift, depth + 0.18),
                    (side * -x0, height - 0.13 + shift, 0.14 + 0.117 * i),
                    (side * -x0, height - 0.21 + shift, -0.49 + 0.13 * i)]
            sizes = np.array([1.124, 1.084, 1.03, 0.99, 0.947, 0.863, 0.55]) * r
        path = np.array(path)
        first, second = (finger + "_" + seg + "_" + suffix for seg in ("01", "02"))
        joints = path[[0, 3, 6]] @ basis.T + center
        a.add(first, main, joints[0], joints[1])
        a.add(second, first, joints[1], joints[2])
        def bend(p, q, a1=first, a2=second):
            weight = np.repeat([0, 0, 0.1, 0.42, 0.95, 1, 1], len(q) // 7)
            return skin_blend(a1, a2, weight)
        t.sweep(finger, dye, bend, path, sizes, across=Y, n=7, square=0.82, center=center,
                basis=basis, detail="thumb" if i == 4 else "finger", density=1.27)


def make(t, a):
    for s, suffix in SIDES:
        upper_sleeve(t, a, s, suffix)
        lower_sleeve(t, a, s, suffix)
        hand(t, a, s, suffix)
