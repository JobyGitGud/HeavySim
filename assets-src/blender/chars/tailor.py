from dataclasses import dataclass

import fast_simplification
import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.spatial.transform import Rotation

X, Y, Z = np.eye(3)


def length(x):
    return np.linalg.norm(x, axis=-1)


def unit(x):
    return x / np.maximum(length(x)[..., None], 1e-10)


def turn(axis, degrees):
    return Rotation.from_rotvec(np.deg2rad(degrees) * unit(np.array(axis))).as_matrix()


def frame(axis, across=X):
    y = unit(np.asarray(axis))
    if abs(y @ across) > 0.99:
        across = Z if abs(y @ Z) < 0.9 else Y
    z = unit(np.cross(across, y))
    return np.stack([np.cross(y, z), y, z], axis=1)


def smooth(x, low, high):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def gaussian(x):
    return np.exp(-np.square(x))


def mix(a, b, t):
    return a + (b - a) * t


def skin_blend(a, b, t):
    return {a: 1 - t, b: t}


def pchip(profile, v):
    points = np.asarray(profile, float)
    return PchipInterpolator(points[:, 0], points[:, 1:], axis=0)(np.clip(v, points[0, 0], points[-1, 0]))


def normal_field(p, f):
    tri = p[f]
    n = unit(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]))
    smooth_n = np.zeros_like(p)
    d = unit(np.roll(tri, -1, axis=1) - tri)
    for j in range(3):
        angle = np.arccos(np.clip((-d[:, j] * d[:, j - 1]).sum(1), -1, 1))
        np.add.at(smooth_n, f[:, j], n * angle[:, None])
    smooth_n = unit(smooth_n)
    return n, smooth_n


def triangles(rings, strip_caps=False):
    m, n = rings.shape[:2]
    i = np.arange((m - 1) * n).reshape(-1, n)
    a, b = i.ravel(), np.roll(i, -1, axis=1).ravel()
    c, d = b + n, a + n
    p = rings.reshape(-1, 3)
    short = length(p[a] - p[c]) < length(p[b] - p[d])
    f = np.concatenate([np.stack([a, b, c], 1)[short], np.stack([a, c, d], 1)[short],
                        np.stack([a, b, d], 1)[~short], np.stack([b, c, d], 1)[~short]])
    i = np.arange(1, n - 1)
    cap = np.stack([np.zeros_like(i), i + 1, i], 1)
    if strip_caps:
        assert n % 2 == 0
        j = np.arange(1, n // 2)
        top = np.stack([j, n - j, j + 1], 1)
        bottom = np.stack([j + 1, n - j, n - j - 1], 1)[:-1]
        cap = np.vstack([[0, n - 1, 1], top, bottom])
    return np.vstack([f, cap, cap[:, ::-1] + (m - 1) * n])


def signpow(a, k):
    return np.copysign(np.abs(a) ** k, a)


def section(n, squareness=1, phase=0):
    a = (np.arange(n) + phase) * (np.pi * 2 / n)
    return signpow(np.sin(a), squareness), signpow(np.cos(a), squareness)


@dataclass
class Piece:
    name: str
    dye: str
    bind: object
    p: np.ndarray
    f: np.ndarray
    coords: np.ndarray
    normals: np.ndarray
    face_normals: np.ndarray
    density: float
    detail: str
    original: object
    sharp: float

    def corner_normals(self):
        n = self.normals[self.f]
        face = self.face_normals[:, None]
        cosine = (n * face).sum(2, keepdims=True)
        return np.where(cosine < self.sharp, face, n)

    def weights(self):
        data = self.bind(self.p, self.coords) if callable(self.bind) else self.bind
        if isinstance(data, str):
            return {data: np.ones(len(self.p))}
        weights = {bone: np.broadcast_to(np.asarray(w), (len(self.p),)) for bone, w in data.items()}
        assert np.allclose(sum(weights.values()), 1, atol=1e-5), self.name
        assert max(np.count_nonzero(np.array(list(weights.values())) > 0, axis=0)) <= 4, self.name
        return weights

    def relax_weights(self, amount):
        start, end = self.f.ravel(), np.roll(self.f, -1, axis=1).ravel()
        scale = 1 / length(self.p[start] - self.p[end])
        scale /= np.bincount(start, scale)[start]
        self.bind = {k: mix(w, np.bincount(start, w[end] * scale), amount) for k, w in self.weights().items()}


class Tailor:
    def __init__(self):
        self.pieces = []

    @property
    def triangles(self):
        return sum(len(piece.f) for piece in self.pieces)

    def mesh(self, name, dye, bind, points, faces, *, center=None, basis=None, density=1, detail="", budget=None, sharp=0.20, local=None):
        p = np.asarray(points, np.float64).reshape(-1, 3)
        f = np.asarray(faces, np.int32).reshape(-1, 3)
        a, b, c = (p - p.mean(0))[f].transpose(1, 0, 2)
        if (np.cross(a, b) * c).sum() < 0:
            f = f[:, ::-1].copy()
        original = None
        if budget and len(f) > budget:
            original = (p, f, normal_field(p, f)[1])
            p, f = fast_simplification.simplify(p, f, target_count=budget, agg=6.3, verbose=False)
        fn, normals = normal_field(p, f)
        if not np.allclose(length(fn), 1):
            raise ValueError((name, np.sum(length(fn) < 0.99)))
        local = local(p) if local else p
        if basis is not None:
            p = p @ basis.T
            normals = normals @ basis.T
            fn = fn @ basis.T
        if center is not None:
            p = p + center
        if original is not None:
            hp, hf, hn = original
            if basis is not None:
                hp, hn = hp @ basis.T, hn @ basis.T
            if center is not None:
                hp = hp + center
            original = hp, hf, hn
        item = Piece(name, dye, bind, p, f, local, normals, fn, density, detail, original, sharp)
        self.pieces.append(item)
        return item

    def rings(self, name, dye, bind, rings, fan=False, strip_caps=False, **kwargs):
        rings = np.asarray(rings, float)
        if fan:
            m, n = rings.shape[:2]
            v = m * n
            j = np.arange(n)
            end = np.stack([j, (j + 1) % n, np.full(n, v + 1)], 1)
            start = np.stack([(j + 1) % n, j, np.full(n, v)], 1)
            end[:, :2] += v - n
            faces = np.vstack([triangles(rings)[:2 * (v - n)], start, end])
            points = np.vstack([rings.reshape(-1, 3), rings[0].mean(0), rings[-1].mean(0)])
            return self.mesh(name, dye, bind, points, faces, **kwargs)
        return self.mesh(name, dye, bind, rings, triangles(rings, strip_caps), **kwargs)

    def loft(self, name, dye, bind, profile, n=12, square=1, phase=0, reshape=None, samples=None, **kwargs):
        profile = np.array(profile, dtype=float)
        if samples is not None:
            levels = np.linspace(profile[0, 0], profile[-1, 0], samples)
            profile = np.column_stack((levels, pchip(profile, levels)))
        h, w, d = (a[:, None] for a in profile.T[:3])
        x0 = profile[:, 3:4] if profile.shape[1] > 3 else 0
        z0 = profile[:, 4:5] if profile.shape[1] > 4 else 0
        sx, sz = section(n, square, phase)
        x, y, z = np.broadcast_arrays(w * sx + x0, h, d * sz + z0)
        if reshape:
            x, y, z = reshape(x, y, z)
        return self.rings(name, dye, bind, np.stack([x, y, z], -1), **kwargs)

    def stock(self, name, dye, bind, center, radii, bevel=0.12, n=10, axis=Y, basis=None, square=1, **kwargs):
        w, h, d = radii
        bevel = min(w * 0.7, h * 0.8, d * 0.7, bevel)
        profile = [(-h, w, d), (h, w, d)]
        if bevel > 0:
            profile = [(-h, w - bevel, d - bevel), (-h + bevel, w, d), (h - bevel, w, d), (h, w - bevel, d - bevel)]
        return self.loft(name, dye, bind, profile, n, square, center=center, basis=frame(axis) if basis is None else basis, **kwargs)

    def ellipsoid(self, name, dye, bind, center, radii, n=10, bands=6, **kwargs):
        t = np.linspace(-1.48, 1.48, bands)
        w, h, d = radii
        profile = np.column_stack([np.sin(t) * h, np.cos(t) * w, np.cos(t) * d])
        return self.loft(name, dye, bind, profile, n, center=center, **kwargs)

    def panel(self, name, dye, bind, outline, depth, center, basis=None, bevel=0.1, **kwargs):
        loop = np.array(outline, float)
        middle = loop.mean(0)
        extent = np.maximum(0.01, np.ptp(loop, axis=0) * 0.5)
        inset = middle + (loop - middle) * (1 - np.minimum(0.6, bevel / extent))
        layers = [(loop, -depth), (loop, depth)]
        if bevel > 0:
            k = min(0.8 * depth, bevel)
            layers = [(inset, -depth), (loop, k - depth), (loop, depth - k), (inset, depth)]
        rings = [np.column_stack([ring, np.full(len(ring), d)]) for ring, d in layers]
        return self.rings(name, dye, bind, rings, center=center, basis=basis, **kwargs)

    def plate(self, name, dye, bind, center, size, radius=0.25, **kwargs):
        x, y, z = size
        k = min(radius, x * 0.8, y * 0.8)
        loop = [(-x, -y), (x, -y), (x, y), (-x, y)]
        if k > 0:
            loop = [(-x + k, -y), (x - k, -y), (x, -y + k), (x, y - k),
                    (x - k, y), (-x + k, y), (-x, y - k), (-x, -y + k)]
        return self.panel(name, dye, bind, loop, z, center, **kwargs)

    def sweep(self, name, dye, bind, path, width, depth=None, across=X, n=7, square=1, phase=0, **kwargs):
        path = np.asarray(path, float)
        w = np.broadcast_to(width, (len(path),))
        d = w if depth is None else np.broadcast_to(depth, (len(path),))
        sx, sz = section(n, square, phase)
        axes = unit(np.gradient(path, axis=0))
        rings = []
        for i, axis in enumerate(axes):
            ref = across[i] if np.ndim(across) == 2 else across
            q = frame(axis, ref)
            if np.ndim(across) == 1:
                across = q[:, 0]
            rings.append(path[i] + np.outer(sx * w[i], q[:, 0]) + np.outer(sz * d[i], q[:, 2]))
        item = self.rings(name, dye, bind, rings, **kwargs)
        if item.detail in ("hose", "corrugated", "harness", "strap"):
            arc = np.r_[0, np.cumsum(length(np.diff(path, axis=0)))]
            item.coords = np.column_stack([np.tile(sx / max(sx), len(path)), np.repeat(arc, n),
                                           np.tile(sz / max(sz), len(path))])
        return item

    def strap(self, name, dye, bind, path, half_width, thickness, across=X, **kwargs):
        return self.sweep(name, dye, bind, path, np.array(half_width) * np.sqrt(2), np.array(thickness) * np.sqrt(2),
                          across=across, n=4, phase=0.5, sharp=0.8, **kwargs)
