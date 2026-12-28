import struct
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
WEAPONS = {"rocket_trooper": "rocket_launcher", "pyro": "flamethrower", "demoman": "grenade_launcher"}


def weapon_mesh(name, assets=ROOT / "dist/assets"):
    raw = (assets / (name + ".hsbin")).read_bytes()
    _, _, meshes, materials, textures, _, _, nodes = struct.unpack_from("<8I", raw)
    assert meshes == 1
    cursor = 48
    paths = []
    for _ in range(textures):
        size = struct.unpack_from("<I", raw, cursor)[0]
        cursor += 4
        paths.append(assets / raw[cursor:cursor + size].decode())
        cursor += (size + 3) & ~3
    tables = [struct.unpack_from("<9f4i4fI", raw, cursor + i * 72) for i in range(materials)]
    cursor += materials * 72
    mat, node, nv, ni, stride = struct.unpack_from("<5I", raw, cursor)
    cursor += 44
    data = np.frombuffer(raw, "<f4", nv * stride, cursor).reshape(-1, stride)
    cursor += nv * stride * 4
    faces = np.frombuffer(raw, "<I", ni, cursor).reshape(-1, 3)
    cursor += ni * 4
    pos = data[:, :3].copy()
    while node >= 0:
        assert node < nodes
        link = struct.unpack_from("<4i10f", raw, cursor + node * 120)
        assert tuple(link[7:11]) == (0, 0, 0, 1)
        pos = pos * link[11:14] + link[4:7]
        node = link[0]
    table = tables[mat]
    maps = [paths[i] if i >= 0 else None for i in table[9:12]]
    uv = data[:, 6:8] * table[13:15] + table[15:17]
    return pos, faces, uv, maps, table
