import hashlib
import time
from pathlib import Path

import numpy as np
import xatlas
from embreex import mesh_construction, rtcore_scene
from PIL import Image
from scipy import ndimage

from tailor import length, smooth, unit


def scene_for(positions, faces):
    tree = rtcore_scene.EmbreeScene()
    mesh_construction.TriangleMesh(tree, positions.astype(np.float32), faces.astype(np.int32))
    return tree


def atlas_layout(pieces):
    atlas = xatlas.Atlas()
    for part in pieces:
        atlas.add_mesh((part.p * part.density).astype(np.float32), part.f.astype(np.uint32))
    options = xatlas.ChartOptions()
    options.max_iterations = 1
    options.normal_deviation_weight = 2
    packing = xatlas.PackOptions()
    packing.resolution = 2048
    packing.padding = 7
    packing.bilinear = True
    atlas.generate(options, packing)
    assert atlas.atlas_count == 1
    layout = []
    for i, part in enumerate(pieces):
        indices, faces, uv = atlas[i]
        assert np.array_equal(indices[faces], part.f)
        layout.append(uv[faces])
    return layout


def raster(uv, size):
    pos = np.zeros((uv.size // 2, 3), np.float32)
    pos[:, :2] = uv.reshape(-1, 2) * size
    tree = scene_for(pos, np.arange(len(pos)).reshape(-1, 3))
    k = np.arange(size * size, dtype=np.int32)
    samples = np.empty((len(k), 3), np.float32)
    samples[:, 0] = k % size + 0.5
    samples[:, 1] = k // size + 0.5
    samples[:, 2] = 1
    hit = tree.run(samples, np.array([[0, 0, -1]], np.float32), output=1)
    live = np.where(hit["primID"] >= 0)[0]
    owner = hit["primID"][live]
    u, v = hit["u"][live], hit["v"][live]
    return live, owner, np.stack((1 - u - v, u, v), 1)


def interpolate(vertices, face, bary):
    return np.einsum("ij,ijk->ik", bary, vertices.astype(np.float32)[face], optimize=True)


def project(part, p, n):
    if part.original is None:
        return n
    high, faces, normals = part.original
    tree = scene_for(high, faces)
    hit = tree.run((p + n * 0.49).astype("f"), -n.astype("f"), output=1)
    valid = (hit["primID"] >= 0) & (hit["tfar"] < 1.01)
    u, v = hit["u"][valid], hit["v"][valid]
    bary = np.stack([1 - u - v, u, v], 1)
    high_n = unit(interpolate(normals[faces], hit["primID"][valid], bary))
    weight = smooth((high_n * n[valid]).sum(1), 0.14, 0.62)
    out = n.copy()
    out[valid] = unit(n[valid] + (high_n - n[valid]) * weight[:, None])
    return out


def curvature(piece):
    p, f = piece.p, piece.f
    tips = np.stack([f.ravel(), np.roll(f, -1, 1).ravel()], 1)
    i, j = tips.T
    edge = p[j] - p[i]
    turn = (unit(edge) * (piece.normals[j] - piece.normals[i])).sum(1)
    angle = np.bincount(i, weights=turn / np.maximum(length(edge), 0.42)) / np.bincount(i)
    return angle[:, None]


def tangent_axes(p, uv):
    a, b = p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]
    c, d = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
    det = c[:, 0] * d[:, 1] - c[:, 1] * d[:, 0]
    s = np.where(det >= 0, 1, -1)[:, None]
    t = unit((a * d[:, 1:2] - b * c[:, 1:2]) * s)
    bitangent = unit((a * d[:, :1] - b * c[:, :1]) * s)
    area = length(np.cross(a, b))
    pixels = np.sqrt(np.abs(det) / np.maximum(area, 1e-7)) * 2048
    return t, bitangent, pixels


def transfer_frames(piece, uv, take, n, target):
    t, b, density = tangent_axes(piece.p[piece.f], uv)
    t = unit(t[take] - (n * t[take]).sum(1, keepdims=True) * n)
    y = np.cross(n, t)
    y = y * np.sign((y * b[take]).sum(1, keepdims=True))
    result = np.stack([(target * v).sum(1) for v in (t, y, n)], 1)
    result[:, 2] = np.maximum(result[:, 2], 0.27)
    return unit(result), np.clip(density[take], 2, 60)


def pads(live, size):
    void = np.ones(size * size, bool)
    void[live] = False
    near = ndimage.distance_transform_edt(void.reshape(size, size), return_distances=False, return_indices=True)
    return (near[0] * size + near[1]).ravel()


def ambient(pieces, uv, resolution, samples):
    tri = np.concatenate([p.p[p.f] for p in pieces]).astype("f")
    normals = np.concatenate([p.corner_normals() for p in pieces]).astype("f")
    tree = scene_for(tri.reshape(-1, 3), np.arange(tri.size // 3).reshape(-1, 3))
    live, owner, bary = raster(uv, resolution)
    p = interpolate(tri, owner, bary)
    n = unit(interpolate(normals, owner, bary))
    tangent = unit(np.cross(n, np.where((np.abs(n[:, 0]) > 0.91)[:, None], [0, 1, 0], [1, 0, 0]))).astype("f")
    b = np.cross(n, tangent)
    seed = np.random.default_rng(200)
    theta = seed.uniform(0, 2 * np.pi, size=(len(p), 1)).astype("f")
    offset = p + n * 0.064
    ao = np.zeros(len(p), "f")
    for j in range(samples):
        radius = np.sqrt((j + 0.5) / samples).astype("f")
        direction = np.sqrt(1 - radius * radius) * n + (radius * np.cos(theta) * tangent + radius * np.sin(theta) * b)
        dist = tree.run(offset, direction, query="DISTANCE")
        ao += np.maximum(0, 1 - dist / 11.0) ** 1.34
        theta += 2.3999632
    canvas = np.ones(resolution ** 2, "f")
    canvas[live] = 1 - ao * (1 / samples)
    image = canvas[pads(live, resolution)].reshape(resolution, resolution)
    image = ndimage.gaussian_filter(image, 0.82)
    return np.array(Image.fromarray(image).resize((2048, 2048), Image.Resampling.BILINEAR)).ravel()


def surface_key(pieces, samples):
    h = hashlib.sha256(Path(__file__).read_bytes())
    if samples < 1:
        raise ValueError("AO bake requires at least one sample")
    h.update(samples.to_bytes(4, "little"))
    for piece in pieces:
        h.update(piece.p.astype("f").tobytes())
        h.update(piece.f.astype("i").tobytes())
        h.update(np.array([piece.density, piece.sharp], "f").tobytes())
    return h.hexdigest()


def layout_and_ao(pieces, cache, samples):
    stamp = surface_key(pieces, samples)
    path = cache / ("surface-" + stamp + ".npz")
    if path.exists():
        with np.load(path) as data:
            return data["uv"], data["ao"]
    uv = np.concatenate(atlas_layout(pieces))
    ao = ambient(pieces, uv, 1024, samples)
    np.savez(path, uv=uv, ao=ao)
    return uv, ao


def bake(a, pieces, folder, samples=40):
    import dye
    start = time.perf_counter()
    folder.mkdir(exist_ok=True, parents=True)
    uv, ao = layout_and_ao(pieces, folder, samples)
    print("Surface", round(time.perf_counter() - start, 2), flush=True)
    size = 2048
    live, owner, bary = raster(uv, size)
    order = np.argsort(owner, kind="stable")
    live, owner, bary = live[order], owner[order], bary[order]
    canvas = np.zeros((size * size, 11), "f")
    base = 0
    for k, piece in enumerate(pieces):
        end = base + len(piece.f)
        lo, hi = np.searchsorted(owner, [base, end])
        take = owner[lo:hi] - base
        if len(take):
            texels, weights = live[lo:hi], bary[lo:hi]
            p = interpolate(piece.p[piece.f], take, weights)
            q = interpolate(piece.coords[piece.f], take, weights)
            n = unit(interpolate(piece.corner_normals(), take, weights))
            target = project(piece, p, n)
            bend = interpolate(curvature(piece)[piece.f], take, weights)[:, 0]
            normals, texel_scale = transfer_frames(piece, uv[base:end], take, n, target)
            rgb, orm, relief = dye.paint(a, piece, p, q, target, ao[texels], bend)
            canvas[texels, 0:3] = rgb
            canvas[texels, 3:6] = orm
            canvas[texels, 6:9] = normals
            canvas[texels, 9] = relief
            canvas[texels, 10] = texel_scale
        base = end
    print("Paint", round(time.perf_counter() - start, 2), len(live), "samples", flush=True)
    canvas = canvas[pads(live, size)].reshape(size, size, -1)
    fy, fx = np.gradient(ndimage.gaussian_filter(canvas[:, :, 9], 0.72))
    normal = canvas[:, :, 6:9]
    normal[:, :, 0] -= np.clip(fx * canvas[:, :, 10], -0.57, 0.57)
    normal[:, :, 1] += np.clip(fy * canvas[:, :, 10], -0.57, 0.57)
    canvas[:, :, 6:9] = (unit(normal) + 1) * 127.5
    outputs = {}
    for key, channel, quality in (("albedo", 0, 96), ("orm", 3, 94), ("normal", 6, 95)):
        image = Image.fromarray(np.clip(canvas[:, :, channel:channel + 3], 0, 255).astype("uint8"))
        if channel:
            image = image.resize((1024, 1024), Image.Resampling.LANCZOS)
        path = folder / (key + ".webp")
        image.save(path, quality=quality, method=4)
        outputs[key] = path
    print("Maps", round(time.perf_counter() - start, 2), flush=True)
    np.save(folder / "layout.npy", uv)
    return uv, outputs
