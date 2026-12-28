import numpy as np
from scipy import ndimage

from faces import mouth_line
from tailor import gaussian as g, smooth

COLORS = {
    "blue": ("3570B1", 0.76, 0.018),
    "denim": ("2A568C", 0.79, 0.017),
    "cobalt": ("5093D5", 0.72, 0.023),
    "fatigue": ("445770", 0.78, 0),
    "charcoal": ("34465D", 0.76, 0.016),
    "slate": ("354760", 0.72, 0.025),
    "knit": ("243347", 0.89, 0),
    "armor": ("263955", 0.55, 0.18),
    "steel": ("79848C", 0.415, 0.83),
    "helmet": ("405F77", 0.47, 0.54),
    "edge": ("535F6B", 0.36, 0.8),
    "brass": ("D39243", 0.37, 0.76),
    "khaki": ("B39564", 0.71, 0.02),
    "olive": ("5A674A", 0.51, 0.41),
    "denimSteel": ("385C7A", 0.45, 0.63),
    "patina": ("738795", 0.41, 0.71),
    "orange": ("DB5923", 0.43, 0.31),
    "yellow": ("F0AF32", 0.48, 0.21),
    "amber": ("D4812E", 0.42, 0.54),
    "rubber": ("262D37", 0.55, 0.04),
    "oxide": ("242127", 0.52, 0.07),
    "sole": ("302725", 0.76, 0),
    "welt": ("895231", 0.64, 0.02),
    "hide": ("462D25", 0.57, 0.02),
    "saddle": ("834A2A", 0.58, 0.028),
    "skin": ("CF875A", 0.7, 0),
    "umber": ("89462C", 0.65, 0),
    "chestnut": ("4B2A20", 0.82, 0),
    "hair": ("24191A", 0.84, 0),
    "ivory": ("FFEDCE", 0.4, 0),
    "lash": ("2A1816", 0.78, 0),
    "mouth": ("411E19", 0.78, 0),
    "glass": ("402421", 0.19, 0.33),
}

NOISE = np.random.default_rng(67).uniform(-1, 1, (64, 64, 64)).astype("f")


def noise(x, y, z, scale=1):
    return ndimage.map_coordinates(NOISE, [x * scale, y * scale, z * scale], order=1, mode="grid-wrap")


def color(key):
    return np.array(tuple(bytes.fromhex(COLORS.get(key, (key,))[0])), "f")


def within(x, width, feather=0.05):
    return smooth(np.abs(x), width + feather, width - feather)


def dist(x, y):
    return np.sqrt(x * x + y * y)


def repeat(x, period):
    return (x + period * 0.5) % period - period * 0.5


class Pigment:
    def __init__(self, a, piece, p, q, n, ao, curve):
        self.a, self.part, self.n = a, piece, n
        self.p, self.q = p, q
        self.ao = ao
        self.curve = curve
        self.c = np.broadcast_to(color(piece.dye), p.shape).copy()
        self.r = np.full(len(p), COLORS[piece.dye][1], "f")
        self.m = np.full(len(p), COLORS[piece.dye][2], "f")
        self.h = np.zeros(len(p), "f")
        x, y, z = p.T
        self.layer = noise(x, y, z, 0.65)
        self.fleck = noise(x, y, z, 9.47)
        self.scuff = noise(x + y * 0.3, y - x * 0.5, z, 3.21)
        across = x - 0.37 * y + 0.21 * z
        along = (y * 1.82 + x * 0.74 + z * 0.52) + 0.29 * self.layer
        self.stroke = noise(across, along, z - 0.38 * x, 1.17)
        self.bristle = noise(across, along * 2.6, z * 1.2, 3.61)
        self.wear = np.clip(0.8 + self.fleck * 1.46 + self.scuff * 0.54, 0.04, 1)
        self.hash = self.fleck * 0.066 + self.scuff * 0.1

    def tint(self, rgb, amount):
        target = color(rgb) if isinstance(rgb, str) else np.asarray(rgb)
        self.c += (target - self.c) * np.clip(amount, 0, 1)[..., None]

    def gain(self, factor):
        self.c *= np.array(factor)[..., None]

    def line(self, d, width=0.052, power=1):
        self.gain(1 + power * (0.24 * g((d - width * 1.6) / (1.59 * width)) - 0.47 * g(d / width)))
        self.h -= power * 0.039 * g(d / (1.23 * width))

    def seam(self, d, along, width=0.08, power=1):
        self.line(d, width, power)
        thread = within(repeat(along, 0.34), 0.108, 0.035) * g((d - 2.32 * width) / 0.043)
        self.c += thread[:, None] * np.array([48, 43, 36]) * np.asarray(power)[..., None]
        self.h += thread * 0.018 * power

    def brass(self, mask):
        self.tint("brass", mask)
        self.m += (0.76 - self.m) * mask
        self.r += (0.39 - self.r) * mask
        self.h += 0.055 * mask

    def enamel(self, key, mask):
        f = mask * np.minimum(1, self.wear * 1.66)
        self.tint(key, f)
        self.m *= 1 - 0.7 * f
        self.r += (0.47 - self.r) * f
        self.h += 0.012 * f

    def rivet(self, x, y, size=0.27):
        d = dist(x, y)
        self.line(d - size, 0.057)
        self.brass(within(d, size, 0.05))
        self.gain(1 + 0.42 * g((d + 0.54 * y - 0.26 * x) / (0.63 * size)))

    def ground(self):
        x, y, z = self.p.T
        n = self.n
        fabric = self.part.dye in {"blue", "cobalt", "denim", "fatigue", "slate", "charcoal", "armor"}
        skin = self.part.dye in {"skin", "umber"}
        highlight = np.clip(0.54 * n[:, 1] - 0.18 * n[:, 0] + 0.16 * n[:, 2], -1, 1)
        wash = 0.77 * self.stroke + 0.39 * self.layer + 0.14 * self.scuff + 0.13 * self.bristle
        block = np.tanh(4.4 * wash)
        mid = smooth(highlight + wash * 0.24, -0.08, 0.22)
        edge = smooth(self.curve + 0.25 * self.scuff, 0.09, 0.58)
        sculpt = 0.14 * highlight + 0.072 * (mid - 0.24) + 0.09 * np.clip(self.curve, -1, 1) + 0.055 * edge
        paint = (0.062 * block + 0.117 * wash + 0.032 * self.bristle + 0.034 * self.fleck)
        self.gain(0.975 + sculpt + paint * (0.39 if skin else 0.38 if fabric else 0.57))
        self.h += 0.006 * self.fleck + 0.011 * self.stroke + 0.005 * self.bristle
        self.r += 0.074 * self.scuff + 0.052 * self.layer - 0.1 * edge
        if fabric:
            self.c += np.stack([2 * self.scuff, 3 * self.stroke, 3 * self.layer - 2 * self.fleck], -1)
            stroke_x, stroke_y, stroke_z = self.q.T
            along = stroke_y + 0.42 * stroke_x - 0.58 * stroke_z
            smear = noise(stroke_x * 0.41, along * 1.58 + self.layer * 0.22, stroke_z * 0.71)
            dry = smooth(smear + self.scuff * 0.18 + self.bristle * 0.14, 0.026, 0.17)
            cut = highlight + 0.074 * smear + 0.051 * self.stroke
            strokes = (0.114 + 0.064 * self.bristle) * dry * smooth(cut, -0.082, 0.54)
            planes = 0.076 * np.tanh(15 * (cut - 0.296)) + 0.062 * np.tanh(19 * (cut + 0.041))
            self.gain(0.94 + strokes + 0.125 * highlight + planes)
            self.c += np.outer(strokes, [48, 46, 23])
            light = smooth(cut, 0.24, 0.36) * smooth(self.curve + 0.07 * smear, 0.0, 0.32)
            self.c += np.outer(light * (0.7 + 0.45 * dry), [10, 9, 8])
            thread = np.sin(x * 35 + y * 15 - z * 26) * np.cos(y * 33 - z * 8)
            self.h += thread * 0.006
            self.gain(1.0 + 0.023 * thread)
        elif not skin and self.part.dye not in {"knit", "hair", "chestnut", "mouth", "ivory", "lash"}:
            chip = smooth(edge * 0.42 + self.scuff * 0.52 + self.fleck * 0.3 + self.stroke * 0.5, 0.68, 0.91)
            self.tint("F1C88F", chip * 0.29)
            self.h -= 0.018 * chip
            if COLORS[self.part.dye][2] > 0.2:
                scratch = smooth(self.bristle + self.hash + self.layer * 0.24, 0.61, 0.88) * (0.48 + 0.52 * edge)
                self.tint("E2D5BE", scratch * 0.52)
                self.r += scratch * 0.08
                self.tint("8C4627", smooth(self.scuff * 0.33 - self.layer - self.stroke * 0.67, 0.69, 1.1) * 0.48)
        dust = smooth(y, 18, 0) * smooth(self.scuff + self.layer + self.stroke, -0.79, 0.86)
        self.tint("CE9863", dust * 0.41)
        self.r += dust * 0.096

    def finish(self):
        face = self.part.dye in {"skin", "umber", "ivory", "glass"}
        cavity = np.power(np.clip(self.ao, 0.04, 1), 0.64)
        ao = (0.43 if face else 0.26) + (0.57 if face else 0.74) * cavity
        self.gain(0.71 + 0.32 * cavity)
        self.c += np.outer(1 - cavity, np.array([4, 0, -2]) if face else np.array([0, 2, 6]))
        orm = np.stack([ao, np.clip(self.r, 0.17, 0.96), np.clip(self.m, 0, 1)], -1)
        return self.c, orm * 255, self.h


def portrait(b):
    x, y, z = b.q.T
    d = b.part.detail
    ax, demo = np.abs(x), b.a.demo
    if d == "face":
        front = smooth(z, 1.3, 3.17)
        socket = dist((ax - 1.75) / 1.31, (y - 6.03 - 0.16 * (ax - 1.6)) / 0.61)
        b.tint("46201B" if demo else "814132", g(socket * 0.81) * front * 0.88)
        b.tint("FFA96C" if demo else "FFC482", g((ax - 2.32) / 1.12) * g((y - 5.12 - 0.45 * (ax - 1.86)) / 0.49) * front * 0.42)
        b.tint("AB4739" if demo else "CC6242", g((y - 4.62) / 0.86) * g(ax / 1.45) * front * 0.64)
        b.tint("F9B579" if demo else "FFD090", g((y - 4.93) / 0.42) * g((x + 0.27) / 0.45) * front * 0.59)
        b.tint("58281E" if demo else "8F4432", g((y - 4.04) / 0.28) * g(x / 1.23) * front * 0.73)
        b.tint("A4513B" if demo else "E49466", g((ax - 2.92) / 0.9) * g((y - 4.72) / 0.91) * front * 0.65)
        b.gain(1.0 - 0.22 * g((ax - 2.96) / 0.68) * g((y - 4.23 - 0.54 * (ax - 3)) / 1.12) * front)
        b.line(y - 5.54 - (ax - 1.72) * 0.26, 0.084, g((ax - 1.89) / 0.82) * front * 0.79)
        b.line(ax + 0.68 * y - 4.08, 0.074, g((y - 3.56) / 0.65) * front * 0.72)
        b.line(ax - 0.25 - 0.18 * (y - 7.22), 0.071, g((y - 7.08) / 0.54) * front * 0.68)
        b.line(0.23 * ax + y - 4.28, 0.044, front * g((ax - 0.74) / 0.44) * 0.87)
        mid = mouth_line(x, demo)
        mouth = g((x / 1.92) ** 3) * front
        b.tint("79342B" if demo else "A5513A", g((y - mid - 0.04) / 0.32) * mouth * 0.81)
        b.tint("CE7153" if demo else "EC9267", g((y - mid + 0.23) / 0.14) * mouth * 0.63)
        b.tint("hair", within(y - mid, 0.108 if demo else 0.05) * mouth)
        b.gain(1.0 - 0.32 * g((y - 1.97) / 0.22) * g(x / 1.36) * front)
        beard = smooth(y - ax ** 1.63 * 0.36 + b.hash, 2.51, 1.85) * smooth(y, 6.62, 4.7)
        beard *= 1 - within(y - mid, 0.46, 0.18) * mouth
        if demo:
            strand = noise(x * 8, y * 1.52, z * 5)
            b.tint("251B1C", beard * (0.9 + 0.09 * b.scuff))
            b.gain(1 + beard * (strand * 0.37 + b.fleck * 0.16))
            b.h += strand * 0.022 * beard
        else:
            b.tint("615049", beard * (0.34 + b.fleck * 0.17 + b.scuff * 0.11))
            b.h -= 0.012 * beard * smooth(b.fleck, 0.17, 0.52)
            scar = x - 2.52 + 0.44 * (y - 5.24)
            b.line(scar, 0.064, front * g((y - 5.12) / 0.93))
            b.tint("F9B383", g((scar + 0.094) / 0.068) * g((y - 5.06) / 0.88) * front)
        stroke = noise(x + 0.6 * y, 3 * y - 1.41 * ax, z, 2.12)
        cut = 0.44 * front * smooth(0.47 * (ax - 2.5) - y + 5.15 + 0.16 * stroke, -0.09, 0.14)
        b.tint("8C3921" if demo else "A64F36", cut * g((y - 4.48) / 0.82) * g((ax - 3.09) / 0.68))
        b.tint("EE8D43" if demo else "FFC073", g((y - 4.87 - 0.27 * (ax - 2.32) + 0.051 * stroke) / 0.24) * g((ax - 2.28) / 1.33) * front * 0.43)
        b.gain(1 + 0.07 * np.tanh(5.8 * (b.n[:, 1] + 0.17 * stroke)))
        b.tint("chestnut" if not demo else "hair", smooth(-z + 0.62 * y, 5.16, 5.59))
    elif d.startswith("iris"):
        side = 1 if d == "irisL" else -1
        x = x + side * 0.085
        y -= 0.022
        d = dist(x, y)
        b.gain(0.64 + 0.49 * g(y / 0.29))
        b.tint("221917", within(d, 0.361, 0.032))
        b.tint("AC6129" if demo else "5297B7", within(d, 0.283, 0.026))
        b.gain(1.0 + 0.38 * g((y + 0.22) / 0.101))
        b.tint("0F1017", within(d, 0.179, 0.024))
        b.tint("FFFFEF", within(dist(x + 0.11, y - 0.123), 0.081, 0.024))
        b.r[:] = 0.25
    elif d == "whiskers":
        b.gain(1 + 0.37 * noise(x * 6, y * 2, 7 * z))
    elif d == "teeth":
        b.gain(1 - 0.37 * g(repeat(x + 0.04, 0.62) / 0.04))
    elif d == "ear":
        b.gain(1.04 - 0.47 * g(x / 0.55) * g((y - 0.08) / 0.83))
        b.h -= 0.089 * g(x / 0.49) * g(y / 0.79)
    elif d == "patch":
        b.seam(np.maximum(ax - 1.08, np.abs(y) - 0.79), 2.13 * np.arctan2(y, x), 0.043)
    elif d == "muscle":
        b.line(x + z * 0.84 + y * 0.19 - 1.4, 0.11, 0.41 * g((y - 6.56) / 4))
        b.gain(1 + 0.16 * np.tanh(2 * noise(x + y * 0.31, y * 0.71, z * 1.32)))


def paint(a, piece, p, q, n, ao, bend):
    b = Pigment(a, piece, p, q, n, ao, bend)
    b.ground()
    portrait(b)
    fabric(b)
    equipment(b)
    return b.finish()


def squad_patch(b, x, y, power):
    r = dist(x, y)
    b.tint("10203A", power * within(r, 1))
    b.enamel("E8CDA1", power * within(r - 0.88, 0.047, 0.02))
    b.enamel("BD4E1D" if b.a.pyro else "2B507D", power * within(r, 0.77))
    if b.a.soldier:
        mark = within(np.abs(y + 0.48 * np.abs(x) - 0.2) - 0.17, 0.095, 0.024) * within(x, 0.5)
    elif b.a.pyro:
        mark = within(dist(x * 1.6, y + 0.136), 0.43) + within(x - y * 0.31, 0.19 - 0.26 * y) * within(y - 0.28, 0.32)
        mark = np.clip(mark, 0, 1) * (1 - within(dist(x * 2.1 + 0.1, y + 0.24), 0.22))
    else:
        mark = within(dist(x, y + 0.12), 0.354) + within(x + 0.039, 0.13) * within(y - 0.2, 0.13)
        mark += within(dist(x - 0.146, y - 0.48), 0.145)
    b.enamel("FFE3AD", power * np.clip(mark, 0, 1))
    b.line(r - 1.04, 0.046, power)
    b.h += 0.029 * within(r, 0.97) * power


def fabric(b):
    x, y, z = b.q.T
    ax = np.abs(x)
    d = b.part.detail
    phi = np.arctan2(x, z)
    if d in ("field", "quilt", "vest"):
        front = smooth(z, 1.33, 3.8)
        back = smooth(z, -2.1, -3.36)
        if d == "quilt":
            for sign in (-1, 1):
                seam = repeat(y - 0.046 * x * x + sign * 0.86 * x, 3.94)
                v = 0.88 * smooth(y, 24, 21.8)
                b.line(seam, 0.137, v)
                b.h -= 0.064 * v * g(seam / 0.36)
                b.gain(1.0 - 0.089 * v * g(seam / 0.51))
        if d == "field":
            b.seam(ax - 0.81, y, 0.081, front)
            b.seam(y - 19.82 - 0.13 * x, x, 0.09, back)
            b.seam(y + 3.04 - z * 0.09, phi * 9, 0.084)
            b.seam(ax - 5.71 - y * 0.057, y, 0.09, back)
            b.rivet(x + (1 - front) * 10, repeat(y - 0.19, 3.68), 0.308)
        elif d == "vest":
            for v in (6.67, 9.08, 11.53, 14.14):
                seam = y - v - ax * 0.13
                b.line(seam, 0.17)
                b.gain(1 + 0.13 * g((seam + 0.78) / 0.6))
        b.gain(1 - 0.18 * g((y - 4.44) / 2.06))
    if d.startswith("sleeve"):
        b.seam(z + 0.46 * x, y, 0.099, smooth(x, -1, -2.5))
        b.seam(y + 0.66 + 0.21 * z, 4 * phi, 0.089)
        if len(d) > 6:
            r = 2.4 if b.a.pyro else 2.27
            squad_patch(b, (z + 0.07) / r, (3.07 - y) / r, smooth(x, 1.8, 2.95))
            if b.a.pyro:
                b.enamel("F5C55D", within(y - 6.94, 0.56))
                b.enamel("ivory", within(y - 6.88, 0.208))
    if d in ("trousers", "suit_legs"):
        b.seam(z + 0.19, y, 0.089, smooth(ax, 1.4, 2.73))
        front = smooth(z, 0.62, 2.62)
        v = y - 20.22
        b.seam(np.maximum(ax - 2.68, np.abs(v) - 3.6 + ax * 0.26), x + v, 0.098, front * 0.63)
        b.gain(1 + 0.093 * g(v / 4.2) * front)
        if b.a.pyro:
            band = y - 16.94 + 0.19 * x
            b.tint("oxide", within(band, 1.12))
            b.enamel("D69B36", within(band, 0.81))
            b.enamel("F7DD93", within(band, 0.32))
            b.line(np.abs(band) - 0.98, 0.084)
        else:
            b.tint("76563F", smooth(20.2 - 0.48 * x + 2.61 * b.layer, 15.44 + 5, 25.54) * front * 0.25)
    if d in ("cargo", "flap", "apron", "guard", "armor", "knee", "radio", "frame"):
        u, v = np.ptp(b.part.coords, axis=0)[:2] * 0.5
        y = y - 0.5 * (b.part.coords[:, 1].min() + b.part.coords[:, 1].max())
        edge = np.maximum(ax - u, np.abs(y) - v)
        if d == "cargo":
            b.line(ax - u * 0.38, 0.117, 0.72)
            b.gain(1 + 0.11 * within(x, u * 0.38))
        if d in ("cargo", "flap", "apron"):
            b.seam(edge + 0.42, x + y, 0.084)
        if d == "flap":
            b.rivet(x, y + v * 0.21, 0.29)
        if d == "apron":
            b.seam(y - 0.97, x, 0.09)
            b.seam(y + 1.34, x, 0.071)
            b.tint("oxide", within(ax - 1.63, 0.34) * 0.86)
            b.rivet(ax - 1.61, y + 1.61, 0.226)
        if d in ("armor", "guard", "knee", "frame"):
            b.line(edge + 0.66, 0.081)
            b.rivet(ax - u * 0.69, np.abs(y) - 0.62 * v, 0.18)
            if d == "guard":
                b.line(repeat(y, v * 0.69), 0.14, within(x, u - 0.91) * within(y, v * 0.68))
    if d in ("cuff", "belt", "loop", "harness", "strap"):
        if d in ("harness", "strap"):
            b.seam(0.79 - ax, y, 0.073)
            b.gain(1 + 0.055 * np.sin(28 * y))
        else:
            height = np.ptp(b.part.coords[:, 1]) * 0.5
            mid = b.part.coords[:, 1].min() + height
            b.seam(height - np.abs(y - mid) - 0.24, phi * 4, 0.07)
            if d == "belt":
                holes = within(dist(repeat(phi * 8, 2.31), y), 0.164)
                b.tint("170F0C", holes)
                b.h -= 0.061 * holes
    if d in ("slide", "buckle", "stud"):
        u, v = np.ptp(b.part.coords, axis=0)[:2] * 0.5
        if d == "stud":
            b.rivet(x, y)
        else:
            cut = within(x, u * 0.75) * within(y, v * 0.65)
            cut *= 1 - (within(y, 0.127) if d == "slide" else within(y, 0.14) * smooth(x, -0.54, 0.0))
            b.tint("352019", cut)
            b.h -= 0.089 * cut
            b.r += (0.71 - b.r) * cut
            b.m *= 1 - cut
    if d == "sole":
        b.line(y - 0.88, 0.093)
        tread = repeat(z - ax * 0.3, 1.31)
        tooth = within(tread, 0.174) * smooth(y, 0.74, 0.37)
        b.gain(1 - 0.69 * tooth)
        b.h -= 0.15 * tooth
    if d == "welt":
        b.seam(y - 1.25, x + z, 0.056)
    if d in ("boot", "jackboot"):
        b.seam(z - 5.98 - 0.16 * x * x, x + y, 0.09)
        b.seam(y - 3.09 + 0.22 * z, x + z, 0.097, smooth(z, 6.6, 4.6))
        b.seam(ax + 0.14 * y + 0.25 * z - 4.4, y + z, 0.119, smooth(z, -2, 2))
        b.line(z + 1.41 + 0.185 * y, 0.107)
        b.tint("oxide", smooth(z, 5.76, 6.07) * (0.46 if d == "boot" else 0.73))
        if d == "jackboot":
            for v in (6.74, 7.66, 8.58, 9.51):
                b.line(y - v - x * 0.14, 0.14, smooth(z, 0.31, 2.76))
    if d == "blast_toe":
        b.seam(z - 5.3 - 0.169 * ax ** 2, x + y, 0.078)
        b.rivet(ax - 2, y - 2.36, 0.228)
        b.tint("7B8182", smooth(y, 1.47, 3.97) * smooth(b.stroke + b.fleck * 0.6, 0.17, 0.49))
    if d == "laces":
        x = x + np.sign(np.mean(b.part.coords[:, 0]) * -1) * 0.053 * (y - 4.5)
        v = y - 0.62 * z
        b.gain(0.58 + 0.23 * within(x, 1.23))
        b.rivet(np.abs(x) - 1.052, repeat(v, 1.391), 0.247)
        for s in (-1, 1):
            l = repeat(v + s * x * 0.64 + 0.698, 1.391)
            b.gain(1 - 0.42 * g(l / 0.246))
            lace = within(l, 0.143) * within(x, 1.16)
            b.tint("948578" if b.a.demo else "BD8856", lace)
            b.h += 0.079 * lace
    if d in ("glove", "palm", "finger", "thumb"):
        if d == "glove":
            b.line(y - b.part.coords[:, 1].max() + 2.62, 0.126)
            b.seam(z + 0.62, y, 0.079)
        elif d == "palm":
            b.seam(z + 0.55, y, 0.074)
            b.line(repeat(y + 0.2 * z - 0.64, 1.26), 0.121, smooth(z, -1.42, 1.1))
        else:
            b.line(np.abs(x) - 0.46, 0.088, smooth(z, 0.48, 1.39))
            b.tint("7F6D56" if not b.a.pyro else "46515E", smooth(z, 1.33, 1.72) * 0.42)
    if d in ("hose", "corrugated"):
        ridge = repeat(y, 0.58)
        b.line(ridge, 0.131, 1.32)
        b.h += 0.078 * np.cos(ridge * 10.83 + np.pi)
        b.gain(1.03 - 0.23 * np.cos(ridge * 10.83))


def code47(x, y):
    x1, x2 = x + 0.41, x - 0.41
    four = within(x1 - 0.21, 0.087, 0.024) * within(y, 0.61)
    four += within(x1 + 0.29, 0.095, 0.032) * within(y - 0.214, 0.388)
    four += within(y + 0.166, 0.084, 0.023) * within(x1, 0.32)
    seven = within(y - 0.522, 0.09, 0.021) * within(x2, 0.311)
    seven += within(x2 - y * 0.38, 0.102, 0.032) * within(y + 0.045, 0.562)
    return np.clip(four + seven, 0, 1) * smooth(np.abs(y - 0.097), 0.017, 0.081)


def equipment(b):
    x, y, z = b.q.T
    phi = np.arctan2(x, z)
    ax, d = np.abs(x), b.part.detail
    if d == "helmet":
        f = smooth(z, 1.8, 4.4)
        b.gain(1.02 + 0.091 * b.stroke + 0.079 * np.tanh(4 * noise(x * 1.4, y * 2.41, z * 1.4)))
        b.tint("BCC0BC", smooth(np.abs(b.layer + 0.75 * b.fleck), 0.64, 1.15) * 0.54 * smooth(y, 9.1, 7.29))
        chevron = within(np.abs(y + 0.43 * ax - 10.826) - 0.331, 0.163) * within(x, 1.55) * f
        b.enamel("F7DFA5", chevron * 0.96)
        b.enamel("E0D6B6", code47((phi - 1.989) * 3.84, (y - 9.83) * 0.8))
        scratch = x + 1.73 + 0.33 * y - 0.12 * z
        b.line(scratch, 0.043, g((y - 9.36) / 1.52) * f)
        b.tint("B6C0C0", g((scratch + 0.051) / 0.064) * f * g((y - 9.67) / 1.54))
    if d == "helmetBand":
        extra = 0.77 * np.tanh((z - 1.57) * 0.65) + 0.08 * (z + 0.12) - 0.031 * x
        v = y - 8.07 - extra * smooth(y, 11.35, 6.35)
        b.seam(np.abs(v) - 0.232, 5.6 * phi, 0.051)
        b.gain(0.91 + 0.081 * np.cos(phi * 144))
    if d in ("knit", "rib"):
        warp = 0.1 * x + 0.18 * z + 0.17 * np.sin(x + z * 0.1) if b.a.demo else 0.0
        v = y - warp
        cycles = 68 if d == "rib" else 45
        u = phi + (0 if d == "rib" else np.sin(y * 0.78 + 2 * phi) * 0.057)
        ridge = np.cos(u * cycles)
        strand = np.sin(v * 23 - 2.3 * np.abs(np.sin(u * cycles * 0.5)))
        b.gain(1.06 + 0.175 * ridge + 0.12 * strand)
        b.h += 0.036 * ridge + 0.016 * strand
        if b.a.demo:
            b.line(v - 7.61, 0.071)
            b.gain(1 + 0.12 * g((v - 7.86) / 0.29))
            if d == "knit":
                b.line(repeat(phi, np.pi / 3), 0.049)
        b.r[:] = 0.88
    if d == "tag":
        b.line(np.maximum(np.abs(y), ax) - 0.653, 0.054)
        b.tint("FFEBC9", code47(x * 1.36, y * 1.25))
    if d.startswith("glass"):
        side = 1 if d.endswith("L") else -1
        v = -z + side * x * 0.15
        u = x + 0.32 * side
        r = dist(x / 1.74, z / 1.59)
        b.c[:] = color("2A1B22")
        b.tint("B13B13", smooth(v, 0.47, -1.06))
        b.tint("ED8B28", g((v + 0.98 - 0.29 * x * x) / 0.49) * smooth(r, 0.99, 0.72))
        b.tint("52403D", smooth(v + 0.21 * u, -0.055, 0.19))
        b.tint("AB7150", smooth(v, 0.32, 1.39))
        b.tint("181621", smooth(r, 0.76, 0.99))
        b.tint("FFC360", within(r - 0.79, 0.016, 0.028) * smooth(v, -0.14, -0.83))
        flare = v - 0.36 + 0.39 * u - 0.09 * u * u
        window = within(u + 0.61, 0.58, 0.08) * within(flare, 0.246, 0.064)
        b.tint("FDD79E", window * 0.84)
        b.tint("FFFFE5", g((flare - 0.12) / 0.087) * within(u + 0.54, 0.63, 0.08))
        b.tint("EAD4A5", within(u - 0.29, 0.14, 0.034) * within(flare, 0.17, 0.058))
        b.h[:] = 0
        b.m[:] = 0.32
        b.r[:] = 0.235
    if d == "hood":
        b.seam(ax - 1.7 + 0.16 * z, z + y, 0.085)
    if d == "seal":
        b.line(y + 0.27 * ax - 9.66, 0.098)
        b.rivet(ax - 0.62, y - 8.93, 0.178)
    if d == "grille":
        r = dist(x, z)
        inside = within(r, 1.68 if b.part.dye == "brass" else 1.48)
        b.tint("111623", inside)
        holes = dist(repeat(x + 0.19 * (np.floor(z / 0.306) % 2), 0.381), repeat(z - 0.153, 0.306))
        dot = within(holes, 0.133, 0.027)
        b.tint("8B8176" if b.part.dye == "brass" else "3C424A", (1 - dot) * inside)
        b.h -= 0.064 * inside * dot
        b.m -= b.m * inside * dot
        b.line(r - 1.68, 0.054)
    if d == "radio":
        u, v = np.ptp(b.part.coords, axis=0)[:2] * 0.5
        b.line(np.maximum(ax - u + 0.36, np.abs(y) - v + 0.46), 0.085)
        panel = within(x, 0.62 * u) * within(y, 0.57 * v)
        b.tint("oxide", within(repeat(y, 0.59), 0.185) * panel)
        b.line(repeat(y, 0.59), 0.137, panel)
        b.rivet(ax - 0.57 * u, np.abs(y) - v * 0.71, 0.156)
    if d == "dial":
        r = dist(x, z)
        angle = np.arctan2(x, -z)
        b.tint("17171A", within(r - 1.51, 0.071))
        b.tint("241E20", within(repeat(angle, 0.226), 0.043, 0.02) * within(r - 1.166, 0.224))
        b.tint("B52018", within(angle - 1.36, 0.4) * within(r - 1.06, 0.29))
        b.tint("993E23", within(x + z * 0.52, 0.079) * within(z + 0.41, 0.82))
        b.rivet(x, z)
    if d == "frag":
        b.line(repeat(phi, np.pi / 5), 0.073)
        b.line(repeat(y, 0.77), 0.108)
        b.enamel("E9C559", within(y - 1.25, 0.121))
    if d == "round":
        b.enamel("222227", within(y - 0.87, 0.216))
        b.enamel("F8DC95", within(y + 2.27, 0.18))
    if d == "cap":
        b.enamel("FBCE6C", within(y - 2.19, 0.161))
    if d == "primer":
        r = dist(x, z)
        b.line(r - 0.74, 0.095)
        b.tint("steel", within(r, 0.61))
    if d in ("nozzle", "port", "wheel"):
        r = dist(x, z)
        b.tint("171820", within(r, 2.18 if d == "nozzle" else 0.93))
        b.line(np.sin(phi * 8), 0.22)
    if d == "booster":
        b.enamel("F3BD5F", within(y - 2.97, 0.39))
        b.enamel("E1CA98", within(y + 5.63, 0.23))
        b.line(y + 1.25, 0.056)
        b.enamel("F2E1B4", code47(repeat(phi + np.pi, np.pi * 2) * 2.19, 0.65 * (y - 0.51)))
    if d == "fuel":
        u = repeat(phi + np.pi, np.pi * 2) * 5.06
        b.enamel("C1451F", within(y - 9.84, 3.37))
        b.enamel("D1AA6B", within(y - 5.55, 0.39))
        b.enamel("263146", within(y + 9.38, 0.68))
        b.enamel("FDBA37", within(y + 9.32, 0.53) * within(repeat(phi * 5.1 - 0.81 * y, 1.59), 0.44))
        squad_patch(b, u / 3.26, (y - 0.53) / 3.26, np.ones_like(u))
        b.line(repeat(phi - 1.42, np.pi), 0.031)
        b.enamel("F0D4A0", code47((phi - 1.98) * 2.09, (y + 0.15) * 0.41))
    if d == "pilot":
        b.enamel("oxide", within(y, 0.91))
        b.enamel("orange", within(y, 0.32))
    if d == "brace":
        b.rivet(repeat(phi * 3, 2.28), y, 0.152)
