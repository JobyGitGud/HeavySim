import numpy as np

from tailor import X, Y, Z, gaussian as g, pchip, smooth, turn

PROFILE = [
    (0, 1.52, 1.12, 0, 3.09), (0.3, 2.19, 2.11, 0, 2.55), (0.95, 2.87, 3.48, 0, 1.43),
    (1.82, 3.63, 4.08, 0, 0.52), (2.48, 3.87, 4.18, 0, 0.32), (3.64, 3.94, 4.28, 0, 0.21),
    (4.82, 4.16, 4.28, 0, 0.02), (5.52, 4.25, 4.33, 0, -0.03), (6.37, 4.13, 4.32, 0, -0.14),
    (7.1, 4.19, 4.4, 0, -0.12), (8.48, 4.12, 4.25, 0, -0.17), (9.63, 3.84, 3.97, 0, -0.24),
    (10.98, 2.65, 2.84, 0, -0.28), (11.56, 0.4, 0.4, 0, -0.35),
]


def mouth_line(x, demo):
    return 2.635 + (0.118 * x + 0.18 * g((x - 1.25) * 1.6) if demo else -0.088 * x * x + 0.065 * x)


def features(x, y, demo):
    ax = np.abs(x)
    eye = ax - 1.76
    brow = 6.95 + 0.30 * eye - 0.13 * eye ** 2 + (0.23 * np.sign(x) if demo else 0)
    h = 0.43 * g((y - 1.15) / 0.72) * g((ax - 0.72) / 1.35)
    h -= 0.22 * g(x / 0.27) * g((y - 0.76) / 0.41)
    h -= 0.31 * g((y - 1.91) / 0.245) * g(x / 1.26)
    h += 0.37 * g((y - 3.14) / 0.97) * g((ax - 0.45) / 1.58)
    h -= 0.22 * g((ax + y * 0.68 - 4.06) / 0.22) * g((y - 3.75) / 0.85)
    h += 0.65 * g((ax - 2.63) / 1.3) * g((y - 4.92 - 0.39 * eye) / 0.62)
    h -= 0.56 * g((ax - 2.94) / 0.72) * g((y - 3.74 - 0.75 * eye) / 0.94)
    h += 0.37 * g((ax - 2.95) / 0.79) * g((y - 2.21) / 0.64)
    h -= 0.58 * g(eye / 1.14) * g((y - 6.08 - 0.1 * eye) / 0.49)
    h += 0.22 * g(eye / 1.25) * g((y - 5.64 - 0.20 * eye) / 0.27)
    h += 0.73 * g((ax - 1.44) / 1.82) * g((y - brow) / 0.48)
    h -= 0.17 * g(x / 0.16) * g((y - 7.2) / 0.6)
    ridge = 0.45 + 0.15 * g((y - 4.83) / 0.62) + (0.155 if demo else 0)
    h += (1.12 if demo else 1.45) * g(x / ridge * 0.94) * g((y - 5.69) / 1.51)
    h += (1.16 if demo else 1.25) * g((x / (0.90 if demo else 0.662)) ** 2) * g((y - 4.62) / 0.68)
    h += 1.02 * g((ax - (1.01 if demo else 0.83)) / 0.43) * g((y - 4.4) / 0.41)
    h -= 0.25 * g((ax - 0.68) / 0.19) * g((y - 4.12) / 0.11)
    h += 0.15 * g((ax - 0.3) / 0.16) * g((y - 3.53) / 0.55)
    mid = mouth_line(x, demo)
    lip = g((x / 1.82) ** 3)
    part = (0.22 * g(((x - 0.35) / 1.86) ** 2)) if demo else 0
    h += lip * (0.25 * g((y - mid - part - 0.16) / 0.14) + 0.43 * g((y - mid + part + 0.14) / 0.18))
    h -= lip * 0.23 * g((y - mid) / (0.075 + part))
    return h


def surface(x, y, demo):
    w, d, _, front = np.moveaxis(pchip(PROFILE, y), -1, 0)
    w *= 1 - (0.12 * g((y - 1.46) / 2.3) if demo else 0)
    power = 0.76
    z = d * np.maximum(0, 1 - (np.abs(x) / w) ** (2 / power)) ** (power * 0.5) + front
    return z + features(x, y, demo) * smooth(z - front, 0, 2.28)


def face(t, a):
    demo, base = a.demo, a.head
    skin = "umber" if demo else "skin"

    def form(x, y, z):
        x = x * (1 - 0.12 * g((y - 1.46) / 2.3)) if demo else x
        z = z + features(x, y, demo) * smooth(z - pchip(PROFILE, y)[..., 3], 0, 2.28)
        return x, y, z

    t.loft("Cheekbones and jaw", skin, "head", PROFILE, n=144, square=0.76, samples=130,
           reshape=form, center=base, budget=1790, density=2.1, detail="face")
    cap = np.array([-2.03, -1.72, -1.21, -0.72, -0.31, 0.03, 0.39, 0.81, 1.35, 1.76, 2.08])
    mouth = mouth_line(cap, demo)
    rise = (0.26 * g(((cap - 0.35) / 1.89) ** 2)) if demo else 0.06
    lip = np.array([0.025, 0.115, 0.108, 0.078, 0.058, 0.045, 0.068, 0.085, 0.096, 0.112, 0.025])
    z = surface(cap, mouth + rise + 0.09, demo)
    outline = np.column_stack([cap, mouth, z - (0.07 if demo else 0.115)])
    t.sweep("Set jaw", "mouth", "head", outline, lip + rise * (0.88 if demo else 0),
            0.18, Y, 6, center=base, density=1.6)
    if demo:
        teeth = outline[2:-1] + [0, 0.07, 0.166]
        t.sweep("Crooked grin", "ivory", "head", teeth, [0.026, 0.096, 0.13, 0.165, 0.18, 0.165, 0.123, 0.028],
                0.072, Y, 6, center=base, density=1.65, detail="teeth")
    for s in (-1, 1):
        ear = base + [s * 4.06, 5.0, 0.04]
        t.loft("Helix", skin, "head", [(-1.46, 0.28, 0.32, 0, 0.18), (-1, 0.55, 0.42, 0, 0),
               (0.45, 0.86, 0.48, 0.16 * s, 0), (1.28, 0.65, 0.42, 0.20 * s, 0),
               (1.62, 0.28, 0.2, 0.13 * s, 0)], n=8, center=ear, basis=turn(Y, s * 40), detail="ear", density=1.3)
        nostril = [s * (0.83 if demo else 0.7), 4.145, 5.563 if demo else 5.45]
        t.ellipsoid("Nostril", "mouth", "head", nostril + base, (0.241, 0.1, 0.245),
                    n=7, bands=4, basis=turn(Y, s * 20) @ turn(X, 25), density=1.25)
        if demo and s == -1:
            eyepatch(t, a)
        else:
            eye(t, a, s)
        if demo:
            t.sweep("Beard edge", "hair", "head",
                    [(s * 4.01, 7.88, 1.65), (s * 3.96, 5.7, 1.77), (s * 3.53, 3.59, 2.31),
                     (s * 3.22, 2.23, 2.32), (s * 2.33, 1.1, 3.4), (s * 1.43, 0.31, 4.3)],
                    [0.48, 0.47, 0.37, 0.49, 0.58, 0.24], [0.68, 0.78, 0.66, 0.85, 0.72, 0.33], n=7,
                    across=X, center=base, detail="whiskers")
            x = np.array([0.0, 0.36, 0.93, 1.55, 1.94, 2.36]) * s
            y = mouth_line(x, True) + np.array([0.73, 0.82, 0.71, 0.44, 0.15, -0.47])
            path = np.column_stack([x, y, surface(x, y, True) + [0.03, 0.08, 0.14, 0.08, 0.04, -0.18]])
            t.sweep("Moustache", "hair", "head", path, [0.14, 0.29, 0.31, 0.28, 0.22, 0.06], 0.25,
                    across=Y, n=6, center=base, detail="whiskers", density=1.5)
        else:
            t.sweep("Temple", "chestnut", "head", [(s * 3.92, 8, 1.58), (s * 4, 6.56, 1.95),
                    (s * 3.97, 5.98, 1.84), (s * 3.93, 5.22, 1.77)],
                    [0.54, 0.41, 0.32, 0.08], [0.96, 0.78, 0.51, 0.39], n=6, center=base, detail="whiskers")


def eye(t, a, s):
    base = a.head
    demo = a.demo
    az = turn(Y, s * 12) @ turn(Z, s * (12 if demo else 9))
    center = base + [s * 1.75, 6.19 if demo else 6.15, 3.99]
    t.ellipsoid("Sclera", "ivory", "head", center, (1.055, 0.489 if demo else 0.418, 0.44),
                n=12, bands=6, basis=az, density=2.8, detail="irisL" if s > 0 else "irisR")
    for top in (True, False):
        dy = (0.455 if demo else 0.345) if top else (-0.435 if demo else -0.36)
        track = [(s * -1.11, 0.025, -0.015), (s * -0.73, dy * 0.8, 0.18), (s * -0.09, dy, 0.269),
                 (s * 0.64, dy * 0.85, 0.187), (s * 1.13, 0.04, -0.07)]
        t.sweep("Eyelid", "lash" if top else ("umber" if demo else "skin"), "head", track,
                [0.035, 0.122, 0.117, 0.15, 0.04] if top else [0.07, 0.119, 0.151, 0.17, 0.065],
                0.155, Y, 5, center=center, basis=az, density=1.8)
    x = np.array([0.39, 0.7, 1.46, 2.27, 2.84, 3.55]) * s
    y = np.array([6.67, 6.69, 6.89, 7.12, 7.16, 6.89]) + (0.27 if demo else -0.06)
    path = np.column_stack([x, y, surface(x, y, demo) + [0.04, 0.095, 0.085, 0.049, 0.065, -0.08]])
    t.sweep("Brow", "hair" if demo else "chestnut", "head", path, [0.12, 0.286, 0.261, 0.22, 0.183, 0.025],
            0.205, Y, 6, center=base, density=1.9, detail="whiskers")


def eyepatch(t, a):
    base = a.head
    path = [(-0.91, 6.43, 4.46), (-0.49, 6.79, 4.89), (0.02, 7.14, 4.81), (1.13, 7.75, 4.67), (2.39, 8.82, 3.91)]
    t.sweep("Patch tie", "oxide", "head", path, 0.21, 0.13, Y, 6, center=base)
    path = [(-2.52, 6.35, 3.95), (-3.71, 6.1, 2.76), (-4.18, 6.04, 1.06), (-4.1, 5.59, -1.45)]
    t.sweep("Patch tie", "oxide", "head", path, 0.235, 0.14, Y, 6, center=base)
    axis = turn(Y, -17) @ turn(Z, 11)
    loop = [(-1.45, 0.55), (-1.31, -0.65), (-0.61, -1.21), (0.41, -1.18),
            (1.07, -0.69), (1.41, 0.37), (1.17, 0.89), (-1.18, 1.01)]
    t.panel("Leather patch", "oxide", "head", loop, 0.35, base + [-1.86, 6.15, 4.32],
            basis=axis, bevel=0.19, density=2.0, detail="patch")
    t.stock("Patch rivet", "brass", "head", base + [-2.96, 6.45, 4.41], (0.16, 0.1, 0.16), n=7,
            bevel=0, axis=axis[:, 2])
