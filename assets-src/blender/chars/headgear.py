import numpy as np

from tailor import X, Y, Z, gaussian as g, smooth, turn, unit


def helmet(t, a):
    base = a.head

    def arc(x, y, z):
        drop = smooth(y, 11.35, 6.35)
        curve = 0.77 * np.tanh((z - 1.69) * 0.65) + 0.08 * z - x * 0.031
        return x, y + drop * curve, z - drop * 0.12

    dome = [(6.14, 5.73, 6.51), (6.45, 5.92, 6.69), (6.87, 5.42, 6.08), (7.58, 5.26, 5.89),
            (9.81, 5.08, 5.67), (11.08, 4.6, 5.18), (12, 3.87, 4.38), (12.87, 2.74, 3.0),
            (13.4, 1.69, 1.85), (13.7, 0.48, 0.52)]
    t.loft("Drawn steel", "helmet", "head", dome, n=22, center=base, reshape=arc, fan=True, detail="helmet", density=1.48)
    t.loft("Rolled rim", "edge", "head", [(6.08, 5.65, 6.48), (6.11, 5.89, 6.72),
           (6.36, 5.98, 6.78), (6.48, 5.89, 6.7)], n=22, center=base, reshape=arc, fan=True, density=1.25)
    t.loft("Web band", "khaki", "head", [(7.63, 5.24, 5.88), (7.71, 5.37, 6),
           (8.47, 5.29, 5.93), (8.54, 5.14, 5.76)], n=20, center=base, reshape=arc, fan=True, detail="helmetBand")
    for s in (-1, 1):
        t.stock("Bale", "steel", "head", base + (s * 5.27, 6.79, 1.86), (0.42, 0.2, 0.42), axis=X * s, n=8, bevel=0.08)
        t.strap("Chin cup strap", "saddle", "head", np.array([(4.79 * s, 6.41, 2.1), (4.22 * s, 5.59, 2.36),
                (3.89 * s, 3.6, 2.38), (3.48 * s, 1.98, 2.87), (2.65 * s, 0.75, 3.42),
                (1.78 * s, 0.12, 3.61), (0, -0.07, 3.51)]) + base, 0.44, 0.151, Z)
        t.plate("Strap adjuster", "steel", "head", base + [s * 3.89, 3.41, 2.54], (0.57, 0.39, 0.18),
                radius=0.1, basis=turn(Y, s * 70) @ turn(X, -9), bevel=0.06, detail="slide")
    t.plate("Helmet keeper", "oxide", "head", base + (3.99, 8.1, 3.93), (0.56, 0.72, 0.17),
            radius=0.12, basis=turn(Y, 50) @ turn(X, -7), bevel=0.075, detail="slide")


def beanie(t, a):
    base = a.head
    def shape(x, y, z):
        warp = 0.10 * x + 0.18 * z + 0.17 * np.sin(x + z * 0.1)
        radius = np.arctan2(z, x)
        relief = (0.018 * np.cos(13 * radius + 0.53 * y) + 0.013 * np.cos(7 * radius - 0.5 * y))
        return x * (1 + relief), y + warp * smooth(y, 14, 8), z * (1 + relief)

    profile = [(7.6, 4.42, 4.7, 0, -0.18), (9.75, 4.59, 4.78, -0.08, -0.06),
               (10, 4.47, 4.76, -0.12, -0.24), (10.53, 4.52, 4.77, -0.19, -0.33),
               (11.2, 4.22, 4.49, -0.23, -0.5), (12.2, 3.6, 3.79, -0.4, -0.64),
               (13, 2.74, 2.86, -0.56, -0.84), (13.67, 1.55, 1.71, -0.72, -1.25),
               (14.14, 0.55, 0.65, -0.78, -1.56)]
    t.loft("Wool crown", "knit", "head", profile, n=22, center=base, reshape=shape, fan=True, density=1.5, detail="knit")
    t.loft("Ribbed turnup", "knit", "head", [(7.1, 4.32, 4.57), (7.38, 4.83, 5.03), (8.28, 4.91, 5.04),
           (9.31, 4.88, 4.94), (9.54, 4.53, 4.73)], n=22, center=base, reshape=shape, fan=True, density=1.74, detail="rib")
    t.ellipsoid("Tie", "oxide", "head", base + [-0.86, 13.92, -1.46], (0.76, 0.28, 0.76), n=8, bands=4)
    t.plate("Wool label", "orange", "head", base + [3.5, 9.14, 3.5], (0.84, 0.89, 0.14),
            radius=0.12, basis=turn(Y, 45) @ turn(Z, -5), bevel=0.09, detail="tag", density=2.4)


def mask(t, a):
    base = a.head
    profile = [(-2.9, 3.78, 3.72, 0, -1.85), (-1.2, 4.82, 4.32, 0, -0.85), (0.14, 4.34, 4.65, 0, -0.45),
               (0.84, 4.52, 4.87, 0, 0.14), (2.5, 4.49, 5.01, 0, 0.09), (4.9, 4.88, 5.06, 0, 0.19),
               (7.8, 5.08, 5.21, 0, -0.05), (9.18, 4.86, 5.03, 0, -0.41),
               (10.7, 4.14, 4.38, 0, -0.47), (11.86, 3.02, 3.34, 0, -0.52),
               (12.64, 1.71, 1.98, 0, -0.57), (12.9, 0.44, 0.55, 0, -0.61)]
    def hood(x, y, z):
        warp = 0.08 * np.sin(5.1 * y + x + 0.79 * z) * smooth(y, 4, -0.6)
        return x, y, z + warp
    def seal(x, y, z):
        x *= 1 - 0.24 * g((y - 3.38) / 1.1)
        y += np.abs(x) * 0.13
        z += 0.62 * g(x / 1.24) * g((y - 4.84) / 1.28)
        return x, y, z
    t.loft("Nomex hood", "slate", "head", profile, n=20, center=base, reshape=hood, detail="hood", density=1.4)
    t.loft("Face seal", "rubber", "head", [(0.14, 1.3, 1.12, 0, 4.38), (0.59, 2.43, 1.86, 0, 4.42),
            (2.2, 3.08, 2.39, 0, 4.61), (3.81, 4.39, 2.72, 0, 3.55), (5.4, 4.98, 3.07, 0, 2.61),
            (7.36, 4.96, 3.09, 0, 2.42), (8.7, 4.53, 3.05, 0, 2.38), (9.46, 3.44, 2.57, 0, 2.24),
            (9.79, 1.86, 1.6, 0, 2.25)], n=18, center=base, square=0.83, reshape=seal, density=1.44, detail="seal")
    for s in (-1, 1):
        q = turn(Y, 24 * s) @ turn(Z, 17 * s)
        origin = base + [s * 2.37, 6.76, 5.1]
        for name, dye, height, w, d, thick in [
                ("Goggle gasket", "oxide", -0.21, 2.51, 2.38, 0.85),
                ("Bezels", "steel", 0.67, 2.24, 2.09, 0.37),
                ("Inner bevel", "brass", 1.04, 1.94, 1.81, 0.13)]:
            t.stock(name, dye, "head", origin + q[:, 2] * height, (w, thick, d), n=16,
                    basis=q @ turn(X, 90), bevel=min(0.18, thick * 0.62), density=1.35)
        t.loft("Glass", "glass", "head", [(1.11, 1.77, 1.6), (1.22, 1.72, 1.57), (1.41, 1.33, 1.25),
                (1.53, 0.66, 0.64), (1.56, 0.23, 0.22)], n=16,
                basis=q @ turn(X, 90), center=origin, detail="glassL" if s > 0 else "glassR", density=2.22)
        t.strap("Elastic", "oxide", "head", np.array([(s * 4.47, 6.9, 2.85), (s * 5.05, 6.65, 0.57),
                (s * 4.94, 6.47, -1.47), (s * 3.52, 6.02, -3.77),
                (s * 1.69, 5.64, -4.99), (0, 5.62, -5.14)]) + base, 0.71, 0.19, Y)
        t.plate("Hood clasp", "edge", "head", base + [s * 5.15, 6.43, 0.47], (0.85, 0.98, 0.2),
                basis=turn(Y, s * 89) @ turn(Z, s * 7), detail="slide", density=1.32)
    ori = turn(X, 19)
    t.stock("Exhale port", "steel", "head", base + (0, 2.59, 6.61), (1.98, 0.76, 1.98),
            basis=ori @ turn(X, 90), bevel=0.24, n=16, detail="port")
    t.stock("Diaphragm", "oxide", "head", base + (0, 2.36, 7.36), (1.59, 0.125, 1.59),
            basis=ori @ turn(X, 90), bevel=0.08, n=16, detail="grille", density=2.28)
    for i in range(-2, 3):
        w = 1.42 - 0.17 * i ** 2
        t.plate("Breather rib", "edge", "head", base + (0, 2.36, 7.36) + ori @ [0, i * 0.48, 0.158],
                (w, 0.085, 0.078), radius=0, bevel=0, basis=ori, sharp=0.9)
    axis = unit(np.array([0.87, -0.41, 0.32]))
    c = base + [3.07, 3.3, 3.22]
    for label, dye, distance, radius, h, detail in [
            ("Coupler", "edge", 0, 1.46, 1.31, ""), ("Cartridge", "steel", 1.78, 2.25, 1.32, "filter"),
            ("Warning band", "yellow", 1.85, 2.28, 0.41, ""), ("Seal", "oxide", 3, 2.33, 0.31, ""),
            ("Intake", "brass", 3.33, 1.99, 0.114, "grille")]:
        t.stock(label, dye, "head", c + axis * distance, (radius, h, radius), n=14, axis=axis,
                bevel=min(0.2, h * 0.48), detail=detail, density=1.52)
    t.stock("Feed socket", "steel", "head", base + [-3.58, 3.52, 3.07],
            (1.27, 1.2, 1.27), axis=[-0.79, -0.44, 0.55], bevel=0.19, n=10, detail="port")
