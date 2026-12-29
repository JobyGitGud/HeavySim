import numpy as np

from tailor import X, Y, Z, frame, mix, skin_blend, smooth, turn, unit


def band(t, name, dye, bind, center, basis, radius, low, high, n=10, bevel=0, **kwargs):
    return t.stock(name, dye, bind, center + basis[:, 1] * ((low + high) * 0.5),
                   (radius, (high - low) * 0.5, radius), n=n, basis=basis, bevel=bevel, **kwargs)


def satchel(t, a):
    origin = a.pelvis + [-9.22, 1.28, -1.41]
    q = turn(Y, -103) @ turn(Z, 6) @ turn(X, -7)
    def bind(p, coords):
        return skin_blend("pelvis", "satchel_R", smooth((p - origin) @ q[:, 1], 2.66, -2.31))
    for label, dye, y, z, w, h, d, detail in [
            ("Field pouch", "saddle", -0.72, 0.88, 3.71, 3.64, 1.56, "cargo"),
            ("Fold over", "hide", 0.96, 2.12, 3.82, 1.69, 0.7, "flap"),
            ("Catch", "khaki", -0.72, 2.69, 0.73, 2.06, 0.24, "strap"),
            ("Tension buckle", "brass", -1.27, 2.93, 0.86, 0.76, 0.16, "slide")]:
        t.plate(label, dye, bind, origin + q @ [0, y, z], (w, h, d), radius=min(w * 0.25, 0.6),
                basis=q, bevel=min(0.24, d * 0.6), detail=detail)


def belt(t, a):
    origin = a.pelvis + Y * 3.81
    depth = a.select(5.86, 6.33, 6.17)
    w = a.select(9.25, 9.59, 9.92)
    height = a.select(1.46, 1.57, 1.65)
    t.loft("Duty belt", a.select("hide", "oxide", "saddle"), "pelvis",
           [(-height, w - 0.21, depth - 0.13), (-height + 0.22, w, depth),
            (height - 0.22, w, depth), (height, w - 0.18, depth - 0.12)],
           n=18, square=0.78, center=origin, detail="belt")
    t.plate("Belt clasp", "brass" if not a.pyro else "edge", "pelvis", origin + [0, 0, depth + 0.06],
            (2.41, 1.75, 0.46), radius=0.34, bevel=0.18, detail="buckle", density=1.57)
    for side in (-1, 1):
        for angle in (24, 139):
            r = np.deg2rad(angle)
            c = origin + [side * w * np.sin(r), 0.04, depth * np.cos(r)]
            t.plate("Belt keeper", "denim" if not a.demo else "armor", "pelvis",
                    c, (0.68, height + 0.15, 0.48), radius=0.14, bevel=0.14,
                    basis=turn(Y, side * angle * (0.72 if angle < 90 else 1.05)), detail="strap")
    if not a.pyro:
        satchel(t, a)
    if not a.soldier:
        front = a.pelvis + [0, 2.41, 5.84]
        def bind(p, q):
            w = 0.92 * smooth(q[:, 1], 0.16, -6.55)
            return skin_blend("pelvis", "apron", w)
        h = -7.87 if a.demo else -6.41
        t.panel("Blast apron", "armor" if a.demo else "denim", bind,
                [(-4.66, 0.36), (-4.13, h + 1.44), (-2.71, h), (2.7, h),
                 (4.11, h + 1.28), (4.57, 0.38)], 0.47, front, basis=turn(X, -10) @ turn(Y, -9),
                detail="apron", bevel=0.22)


def cross_strap(t, jacket, start, end, dye, half_width=1.04, finish=3.96, hardware=True):
    a = jacket.a
    top = 22.32 + a.shoulder_height - a.hip - 20.7
    heights = [finish, 6.7, 9.32, 12.5, 15.18, 17.69, 20.4, top]
    points = []
    for y in heights:
        x = mix(end, start, smooth(y, finish - 3, top + 1))
        points.append(jacket.point(x, y, 0.28))
    points += [a.pelvis + a.torso @ [start, top + 1.31, 4.07],
               a.pelvis + a.torso @ [start, top + 1.52, 1.6],
               a.pelvis + a.torso @ [start, top + 1.16, -1.38]]
    for y in reversed(heights):
        x = mix(0.95 * start, start, smooth(y, finish, top))
        p = jacket.point(x, y, 0.22, True)
        if a.demo:
            armor = a.pelvis + a.torso @ [x, y, -7.15]
            p = mix(p, armor, smooth(y, 4.15, 10.67) * smooth(y, 23.1, 20))
        points.append(p)

    def bind(p, q):
        h = p[:, 1] - a.hip
        down = smooth(h, 10.6, 4.16)
        up = smooth(h, 8.47, 15.54)
        return {"pelvis": down, "spine": (1 - up) * (1 - down), "chest": up * (1 - down)}

    t.strap("Webbing", dye, bind, points, half_width, 0.39, across=[a.torso[:, 0]] * len(points),
            detail="harness", density=1.24)
    if hardware:
        q = frame(points[6] - points[4], a.torso[:, 0])
        t.plate("Harness slide", "edge" if a.pyro else "brass", bind,
                points[5] + 0.36 * q[:, 2], (half_width + 0.26, 0.91, 0.24),
                radius=0.21, basis=q, bevel=0.11, detail="slide", density=1.55)


def jump_pack(t, a):
    q = a.torso
    center = a.pelvis + q @ [0, 14.7, -5.81]
    t.plate("Back frame", "armor", "chest", center, (7.48, 7.45, 1.72), radius=1.48, basis=q, bevel=0.49, detail="frame")
    t.plate("Regulator", "steel", "chest", center + q @ [0, -1.42, -2.03],
            (3.85, 5.61, 1.7), radius=0.84, basis=q, bevel=0.38, detail="pack")
    for side in (-1, 1):
        c = center + q @ [side * 4.37, 0.54, -3.42]
        axis = q @ turn(Z, side * -5)
        t.loft("Booster shell", "denimSteel", "chest",
               [(-7.36, 1.82, 1.82), (-6.84, 2.9, 2.9), (-6.47, 3.05, 3.05),
                (6.27, 3.05, 3.05), (6.89, 2.87, 2.87), (7.48, 2.12, 2.12), (7.91, 1.41, 1.41)],
               n=12, basis=axis, center=c, detail="booster", density=1.1)
        band(t, "Nozzle", "edge", "chest", c, axis, 2.19, -8.47, -6.71, bevel=0.17, n=12)
        t.loft("Venturi", "steel", "chest", [(-10.67, 2.63, 2.63), (-10.34, 2.81, 2.81),
               (-8.12, 1.84, 1.84)], n=12, center=c, basis=axis, detail="nozzle")
        band(t, "Valve cap", "brass", "chest", c, axis, 1.33, 7.4, 8.61, n=9, bevel=0.19)
        for y in (-4.71, 4.13):
            band(t, "Anchor", "edge", "chest", c, axis, 3.19, y - 0.43, y + 0.52, n=12, detail="brace")
        path = [[0, 4.3, -2.31], [0.76 * side, 7.38, -3.12],
                [2.17 * side, 8.87, -3.41], [3.65 * side, 8.91, -3.38], [5.18 * side, 8.6, -3.42]]
        t.sweep("Pressure lines", "oxide", "chest", path, 0.44, across=Z, n=7, basis=q, center=center, detail="corrugated")


def grenades(t, a, jacket):
    path = [jacket.point(x, 11.68 + x * 0.19, 0.43) for x in np.linspace(-5.35, 5.51, 9)]
    t.strap("Chest rail", "saddle", "spine", path, 0.74, 0.39, Y, detail="harness")
    for i in range(2):
        x = -1.66 + i * 3.64
        y = 10.53 + 0.69 * i
        q = a.torso @ turn(Z, -8) @ turn(X, -6)
        c = jacket.point(x, y, 1.61)
        t.loft("Fragmentation", "olive", "spine", [(-2.06, 0.86, 0.86), (-1.53, 1.58, 1.58),
               (-0.75, 1.73, 1.73), (0.42, 1.69, 1.69), (1.37, 1.33, 1.33), (1.86, 0.74, 0.74)],
               n=10, basis=q, center=c, detail="frag", density=1.57)
        band(t, "Fuse", "brass", "spine", c, q, 0.81, 1.32, 2.65, n=8)
        t.strap("Spoon", "edge", "spine", [(0, 2.37, -0.41), (0, 2.54, 0.82), (0, 1.51, 1.62),
                (0, -0.55, 1.79)], 0.47, 0.154, basis=q, center=c)
        path = [[0.63, 2.52, 0], [1.13, 2.92, 0.11], [1.6, 2.91, 0.15], [1.9, 2.46, 0.21],
                [1.68, 1.97, 0.19], [1.1, 1.88, 0.12], [0.61, 2.26, 0.01]]
        t.sweep("Pin", "brass", "spine", path, 0.104, across=Z, n=5, center=c, basis=q)
    for s in (-1, 1):
        base = jacket.point(5.84 * s, 12.3, 0.06)
        q = a.torso @ turn(Y, 25 * s) @ turn(X, -14)
        t.plate("Breast pocket", "denim", "spine", base, (2.29, 2.51, 0.59),
                basis=q, radius=0.32, bevel=0.23, detail="cargo")
        t.plate("Pocket flap", "blue", "spine", base + q @ [0, 1.51, 0.53],
                (2.34, 0.91, 0.23), basis=q, radius=0.3, bevel=0.12, detail="flap")


def soldier(t, a, jacket):
    for side in (-1, 1):
        cross_strap(t, jacket, 6.77 * side, 4.95 * side, "saddle", 1.09)
    jump_pack(t, a)
    grenades(t, a, jacket)


def demolition(t, a, jacket):
    q = a.torso
    rear = a.pelvis + q @ [0, 14.2, -4.89]
    t.plate("Spine guard", "charcoal", "chest", rear, (8.34, 8.45, 1.4), radius=2.37,
            basis=q, bevel=0.78, detail="frame")
    for y in (-5.18, -1.94, 1.45, 4.98):
        w = 7.14 + 0.11 * y
        t.panel("Lamellar", "armor", "chest", [(-w, 0.99), (-w + 0.31, -1.01), (-2.28, -1.75),
                (2.26, -1.75), (w - 0.23, -1.05), (w, 0.9), (w - 1.15, 1.68), (-w + 1.15, 1.68)],
                0.62, rear + q @ [0, y, -1.47], basis=q @ turn(X, -8), bevel=0.31, detail="guard")
    t.plate("Plate hub", "edge", "chest", rear + q @ [0, 0, -2.13], (2.11, 4.59, 0.38),
            radius=0.69, basis=q, bevel=0.24, detail="radio")
    for side in (-1, 1):
        x = side * 4.52
        c = jacket.point(x, 14.47, 0.03)
        facing = q @ turn(Y, 11 * side) @ turn(X, -7)
        t.panel("Pectoral plate", "armor", "chest", [(-4.33, 4.42), (-4.21, -3.76), (-2.39, -5.36),
                (2.02, -5.06), (4.23, -3.78), (4.31, 3.63), (2.66, 5.54), (-3.14, 5.53)],
                0.94, c, basis=facing, bevel=0.52, detail="armor")
        cross_strap(t, jacket, 6.6 * side, 5.85 * side, "oxide", 1.35, hardware=False)
    t.plate("Detonator", "steel", "pelvis", a.pelvis + [7.22, 2.99, 4.7], (1.97, 2.96, 1.13),
            basis=turn(Y, 36), bevel=0.36, radius=0.47, detail="radio")
    t.stock("Plunger", "orange", "pelvis", a.pelvis + [7.39, 5.96, 4.83], (0.89, 0.52, 0.89), n=8)
    def bind(p, local):
        w = smooth(p[:, 1], a.hip + 5.37, a.hip + 20.4)
        return {"spine": 0.74 * (1 - w), "chest": w, "bandolier_L": 0.26 * (1 - w)}

    def position(t):
        return jacket.point(7.46 - 14.08 * t, 21.57 - 15.14 * t, 0.81)
    path = [jacket.point(-7.01, 4.97, 0.11), *[position(u) for u in np.linspace(1, 0, 13)],
            a.pelvis + q @ [7.53, 23.36, 4.3], a.pelvis + q @ [7.32, 24.09, 1.66],
            a.pelvis + q @ [6.88, 23.29, -1.63], jacket.point(6.63, 20.61, 0.31, True)]
    t.strap("Bandolier", "saddle", bind, path, 2.21, 0.52,
            across=[q @ unit([0.78, -0.65, 0])] * 14 + [q[:, 0]] * 4, detail="harness", density=1.2)
    for i, v in enumerate(np.linspace(0.09, 0.924, 5)):
        dx = unit(position(v - 0.08) - position(v + 0.08))
        normal = unit(np.cross(q @ [0.71, -0.73, 0.08], dx))
        along = unit(np.cross(normal, dx))
        axis = np.stack([dx, along, normal], 1)
        c = position(v) + normal * 1.48
        group = "chest" if i < 3 else {"bandolier_L": 0.22, "spine": 0.78}
        t.loft("40 mm shell", "amber", group, [(-3.04, 1.33, 1.33), (-2.74, 1.55, 1.55),
               (1.45, 1.55, 1.55), (1.74, 1.48, 1.48)], n=10, center=c, basis=axis, detail="round", density=1.38)
        t.loft("Ogive", "orange", group, [(1.54, 1.47, 1.47), (2.48, 1.39, 1.39),
               (3.23, 1.08, 1.08), (3.46, 0.67, 0.67)], n=10, center=c, basis=axis, detail="cap")
        band(t, "Cartridge loop", "hide", group, c, axis, 1.69, -1.7, 0.43, detail="loop")
        band(t, "Primer", "brass", group, c, axis, 1.62, -3.29, -2.79, detail="primer")
        t.plate("Ammunition keeper", "saddle", group, c + normal * 1.54 - 0.64 * along,
                (0.52, 1.11, 0.23), radius=0.16, basis=axis, bevel=0.06, detail="stud")


def tank(t, a):
    q = a.torso
    origin = a.pelvis + q @ [0, 14.2, -6.12]
    t.plate("Frame", "steel", "chest", origin, (7.75, 9.2, 1.88), radius=1.54, basis=q, bevel=0.57, detail="frame")
    c = origin + q @ [0.72, 0.66, -5.13]
    t.loft("Cylinder", "patina", "chest", [(-11.43, 3.67, 3.67), (-10.83, 4.63, 4.63),
           (-9.44, 5.04, 5.04), (8.28, 5.04, 5.04), (9.42, 4.87, 4.87),
           (10.26, 4.47, 4.47), (11.33, 3.48, 3.48), (11.95, 2.41, 2.41),
           (12.24, 1.79, 1.79)], n=18, basis=q, center=c, detail="fuel", density=1.22)
    for y in (7.77, -6.42):
        band(t, "Retainer", "oxide", "chest", c, q, 5.31, y - 0.78, y + 0.78, n=18, bevel=0.18, detail="brace")
        t.plate("Lock", "brass", "chest", c + q @ [0, y, -5.27], (1.36, 0.99, 0.27), basis=q,
                radius=0.19, bevel=0.1, detail="slide")
    band(t, "Foot", "edge", "chest", c, q, 4.76, -11.94, -10.69, n=16, bevel=0.2)
    band(t, "Valve base", "brass", "chest", c, q, 1.53, 11.83, 13.67, n=12, bevel=0.17)
    t.plate("Valve", "brass", "chest", c + q @ [0, 13.34, 0], (2.13, 0.83, 0.94),
            basis=q, radius=0.19, detail="valve")
    band(t, "Wheel stem", "steel", "chest", c, q, 0.48, 13.58, 15.11, n=8)
    t.stock("Shutoff", "orange", "chest", c + q @ [0, 15, 0], (2.12, 0.38, 2.1), n=12,
            basis=q, bevel=0.14, detail="wheel")
    pressure = origin + q @ [-5.94, -0.13, -3.35]
    band(t, "Pilot cylinder", "yellow", "chest", pressure, q, 2.06, -8.17, 6.67, n=12, bevel=0.94, detail="pilot")
    for y in (4.1, -5.47):
        band(t, "Retainer", "steel", "chest", pressure, q, 2.18, y - 0.51, y + 0.51, n=12)
    band(t, "Relief valve", "brass", "chest", pressure, q, 0.94, 6.32, 8.09, n=8, bevel=0.09)
    t.sweep("Copper feed", "brass", "chest", [pressure + q @ [0, 7.74, 0], pressure + q @ [0, 10.26, 0],
            pressure + q @ [1.34, 12.04, 0], c + q @ [-3.17, 13.34, 0], c + q @ [-1.78, 13.34, 0]],
            0.46, n=8, across=Z, detail="feed")
    path = [c + q @ [1.67, 13.33, 0.04], c + q @ [3.84, 13.4, 0.16],
            c + q @ [5.87, 12.44, 0.5], c + q @ [7.25, 9.71, 0.86],
            a.pelvis + q @ [9.07, 16.04, -11], a.pelvis + q @ [11, 8.4, -9.75],
            a.pelvis + q @ [12.87, 3.05, -6.38], a.pelvis + [13.5, 1.49, -1.81],
            a.pelvis + [12.92, 1.12, 1.44], a.pelvis + [10.95, 1.9, 4.03], a.pelvis + [8.25, 3.44, 4.32]]
    def bind(p, coords):
        distance = coords[:, 1]
        start = np.unique(distance)[2]
        waist = np.clip((distance - start) / (distance.max() - start), 0, 1)
        mid = 0.88 * np.minimum(waist, 1 - waist)
        upper = 1 - waist - mid
        flex = 3.6 * waist * (1 - waist)
        return {"chest": upper * (1 - flex), "spine": 2 * mid, "pelvis": waist - mid, "hose_belt": upper * flex}
    t.sweep("Fuel hose", "rubber", bind, path, 0.82, n=10, across=Z, detail="hose")
    t.stock("Bayonet", "brass", "pelvis", a.pelvis + [8.4, 3.41, 4.03], (1.36, 1.26, 1.36),
            axis=[0.8, -0.52, 0.28], n=10, detail="valve")


def fireproof(t, a, jacket):
    for side in (-1, 1):
        cross_strap(t, jacket, 6.81 * side, 4.69 * side, "oxide", 1.31)
    tank(t, a)
    c = jacket.point(-3.74, 15.86, 0.66)
    q = a.torso @ turn(Y, -9) @ turn(X, -8)
    t.plate("Gauge mount", "oxide", "chest", c, (2.65, 3.64, 0.91), basis=q, radius=0.57, bevel=0.36, detail="radio")
    for label, dye, depth, r, h in [
            ("Gauge", "brass", 1.03, 2.17, 0.54), ("Dial", "ivory", 1.51, 1.76, 0.14)]:
        t.stock(label, dye, "chest", c + q @ [0, 0.97, depth], (r, h, r), basis=q @ turn(X, 90),
                n=14, detail="dial" if label == "Dial" else "valve", density=1.67)
    feed = a.head + [-4.18, 3.03, 3.36]
    path = [feed, feed + [-0.99, -0.92, 0.67], feed + [-1.98, -2.53, 1.72],
            feed + [-2.71, -4.43, 2.47], c + q @ [-2.96, 3.21, 1.09], c + q @ [-2.13, 1.06, 0.47]]
    def breath(p, coords):
        w = np.repeat([1, 0.88, 0.69, 0.33, 0.04, 0], 9)
        return skin_blend("chest", "head", w)
    t.sweep("Air hose", "rubber", breath, path, 0.83, n=9, across=X, detail="hose")
    t.stock("Manifold", "steel", "chest", c + q @ [-2.55, 1.45, 0.48], (1.16, 0.79, 1.16),
            n=9, axis=q @ [-0.4, 1, 0.33])
    t.plate("Tool roll", "denim", "pelvis", a.pelvis + [-8.52, 3.82, -3.76], (2.7, 2.77, 1.77),
            basis=turn(Y, -128), radius=0.62, bevel=0.55, detail="cargo")
    t.plate("Tool clasp", "khaki", "pelvis", a.pelvis + [-9.82, 3.86, -4.68], (0.88, 2.8, 0.37),
            basis=turn(Y, -128), radius=0.19, detail="stud")
