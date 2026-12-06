import copy
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile

COMPONENT_FMT = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
COMPONENT_SIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
TYPE_NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}

FINGER_PREFIXES = ("index_", "middle_", "ring_", "pinky_", "little_", "thumb_")
RIGID_ROT_EPS_DEG = 0.25
RIGID_POS_EPS = 1e-3
RIGID_SCALE_EPS = 1e-3


def mat4_identity():
    return [
        1.0, 0.0, 0.0, 0.0,
        0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
    ]


def mat4_mul(a, b):
    out = [0.0] * 16
    for col in range(4):
        b0 = b[col * 4 + 0]
        b1 = b[col * 4 + 1]
        b2 = b[col * 4 + 2]
        b3 = b[col * 4 + 3]
        for row in range(4):
            out[col * 4 + row] = (
                a[0 * 4 + row] * b0
                + a[1 * 4 + row] * b1
                + a[2 * 4 + row] * b2
                + a[3 * 4 + row] * b3
            )
    return out


def mat4_from_trs(t, q, s):
    x, y, z, w = q
    n = math.sqrt(x * x + y * y + z * z + w * w)
    if n > 1e-12:
        x /= n
        y /= n
        z /= n
        w /= n
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    sx, sy, sz = s
    return [
        (1.0 - 2.0 * (yy + zz)) * sx,
        (2.0 * (xy + wz)) * sx,
        (2.0 * (xz - wy)) * sx,
        0.0,
        (2.0 * (xy - wz)) * sy,
        (1.0 - 2.0 * (xx + zz)) * sy,
        (2.0 * (yz + wx)) * sy,
        0.0,
        (2.0 * (xz + wy)) * sz,
        (2.0 * (yz - wx)) * sz,
        (1.0 - 2.0 * (xx + yy)) * sz,
        0.0,
        t[0],
        t[1],
        t[2],
        1.0,
    ]


def mat4_invert(m):
    rows = [
        [m[0], m[4], m[8], m[12], 1.0, 0.0, 0.0, 0.0],
        [m[1], m[5], m[9], m[13], 0.0, 1.0, 0.0, 0.0],
        [m[2], m[6], m[10], m[14], 0.0, 0.0, 1.0, 0.0],
        [m[3], m[7], m[11], m[15], 0.0, 0.0, 0.0, 1.0],
    ]
    for col in range(4):
        pivot = max(range(col, 4), key=lambda r: abs(rows[r][col]))
        if abs(rows[pivot][col]) < 1e-14:
            raise ValueError("Singular 4x4 matrix")
        rows[col], rows[pivot] = rows[pivot], rows[col]
        div = rows[col][col]
        rows[col] = [v / div for v in rows[col]]
        for r in range(4):
            if r != col:
                f = rows[r][col]
                if f != 0.0:
                    rows[r] = [rows[r][c] - f * rows[col][c] for c in range(8)]
    return [
        rows[0][4], rows[1][4], rows[2][4], rows[3][4],
        rows[0][5], rows[1][5], rows[2][5], rows[3][5],
        rows[0][6], rows[1][6], rows[2][6], rows[3][6],
        rows[0][7], rows[1][7], rows[2][7], rows[3][7],
    ]


def mat3_inv_transpose(m):
    a00, a01, a02 = m[0], m[4], m[8]
    a10, a11, a12 = m[1], m[5], m[9]
    a20, a21, a22 = m[2], m[6], m[10]
    c00 = a11 * a22 - a12 * a21
    c01 = -(a10 * a22 - a12 * a20)
    c02 = a10 * a21 - a11 * a20
    c10 = -(a01 * a22 - a02 * a21)
    c11 = a00 * a22 - a02 * a20
    c12 = -(a00 * a21 - a01 * a20)
    c20 = a01 * a12 - a02 * a11
    c21 = -(a00 * a12 - a02 * a10)
    c22 = a00 * a11 - a01 * a10
    det = a00 * c00 + a01 * c01 + a02 * c02
    if abs(det) < 1e-14:
        return (a00, a01, a02, a10, a11, a12, a20, a21, a22)
    inv_d = 1.0 / det
    return (
        c00 * inv_d, c01 * inv_d, c02 * inv_d,
        c10 * inv_d, c11 * inv_d, c12 * inv_d,
        c20 * inv_d, c21 * inv_d, c22 * inv_d,
    )


def mat4_transform_point(m, p):
    x, y, z = p
    return (
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    )


def mat3_transform_vec(m3, v):
    x, y, z = v
    nx = m3[0] * x + m3[1] * y + m3[2] * z
    ny = m3[3] * x + m3[4] * y + m3[5] * z
    nz = m3[6] * x + m3[7] * y + m3[8] * z
    ln = math.sqrt(nx * nx + ny * ny + nz * nz)
    if ln > 1e-12:
        return (nx / ln, ny / ln, nz / ln)
    return (x, y, z)


def read_glb(path):
    with open(path, "rb") as f:
        data = f.read()
    magic, version, _ = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2:
        raise ValueError(f"Unsupported GLB header in {path}")
    c0_len, c0_type = struct.unpack_from("<I4s", data, 12)
    if c0_type != b"JSON":
        raise ValueError(f"Missing JSON chunk in {path}")
    gltf = json.loads(data[20 : 20 + c0_len].decode("utf-8"))
    b_off = 20 + c0_len
    bin_data = bytearray()
    if b_off + 8 <= len(data):
        c1_len, c1_type = struct.unpack_from("<I4s", data, b_off)
        if c1_type == b"BIN\x00":
            bin_data = bytearray(data[b_off + 8 : b_off + 8 + c1_len])
    return gltf, bin_data


def write_glb(path, gltf, bin_data):
    while len(bin_data) % 4 != 0:
        bin_data.append(0)
    if gltf.get("buffers"):
        gltf["buffers"][0]["byteLength"] = len(bin_data)
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_data)
    out = bytearray()
    out += struct.pack("<4sII", b"glTF", 2, total_len)
    out += struct.pack("<I4s", len(json_bytes), b"JSON")
    out += json_bytes
    out += struct.pack("<I4s", len(bin_data), b"BIN\x00")
    out += bin_data
    with open(path, "wb") as f:
        f.write(out)


def read_accessor(gltf, bin_data, acc_idx):
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    offset = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    count = acc["count"]
    ctype = acc["componentType"]
    ncomp = TYPE_NCOMP[acc["type"]]
    fmt = "<" + COMPONENT_FMT[ctype] * ncomp
    itemsize = COMPONENT_SIZE[ctype] * ncomp
    stride = bv.get("byteStride", itemsize) or itemsize
    return [struct.unpack_from(fmt, bin_data, offset + i * stride) for i in range(count)]


def append_buffer_view(gltf, bin_data, raw_bytes, target=None):
    while len(bin_data) % 4 != 0:
        bin_data.append(0)
    offset = len(bin_data)
    bin_data.extend(raw_bytes)
    bv = {"buffer": 0, "byteOffset": offset, "byteLength": len(raw_bytes)}
    if target is not None:
        bv["target"] = target
    gltf["bufferViews"].append(bv)
    return len(gltf["bufferViews"]) - 1


def write_new_accessor(gltf, bin_data, rows, ctype, atype, target=None, compute_bounds=False):
    ncomp = TYPE_NCOMP[atype]
    fmt = "<" + COMPONENT_FMT[ctype] * ncomp
    raw = bytearray(len(rows) * COMPONENT_SIZE[ctype] * ncomp)
    step = COMPONENT_SIZE[ctype] * ncomp
    for i, row in enumerate(rows):
        struct.pack_into(fmt, raw, i * step, *row)
    bv_idx = append_buffer_view(gltf, bin_data, raw, target=target)
    acc = {
        "bufferView": bv_idx,
        "componentType": ctype,
        "count": len(rows),
        "type": atype,
    }
    if compute_bounds and rows:
        acc["min"] = [min(r[k] for r in rows) for k in range(ncomp)]
        acc["max"] = [max(r[k] for r in rows) for k in range(ncomp)]
    gltf["accessors"].append(acc)
    return len(gltf["accessors"]) - 1


def build_parent_map(nodes):
    parent = {}
    for i, node in enumerate(nodes):
        for child in node.get("children", []):
            parent[child] = i
    return parent


def node_rest_trs(node):
    return (
        tuple(node.get("translation", (0.0, 0.0, 0.0))),
        tuple(node.get("rotation", (0.0, 0.0, 0.0, 1.0))),
        tuple(node.get("scale", (1.0, 1.0, 1.0))),
    )


def sample_anim_node_trs(gltf, bin_data, anim, node_idx, frame_idx):
    t, r, s = node_rest_trs(gltf["nodes"][node_idx])
    for ch in anim.get("channels", []):
        if ch["target"].get("node") != node_idx:
            continue
        path = ch["target"]["path"]
        vals = read_accessor(gltf, bin_data, anim["samplers"][ch["sampler"]]["output"])
        v = vals[min(frame_idx, len(vals) - 1)]
        if path == "translation":
            t = v
        elif path == "rotation":
            r = v
        elif path == "scale":
            s = v
    return t, r, s


def compute_world_matrices_at_frame(gltf, bin_data, anim, frame_idx):
    nodes = gltf["nodes"]
    parent = build_parent_map(nodes)
    local_mats = []
    for i in range(len(nodes)):
        t, r, s = sample_anim_node_trs(gltf, bin_data, anim, i, frame_idx)
        local_mats.append(mat4_from_trs(t, r, s))
    world = [None] * len(nodes)

    def get_world(idx):
        if world[idx] is not None:
            return world[idx]
        if idx in parent:
            world[idx] = mat4_mul(get_world(parent[idx]), local_mats[idx])
        else:
            world[idx] = local_mats[idx]
        return world[idx]

    for i in range(len(nodes)):
        get_world(i)
    return world


def find_rigid_finger_collapse_map(gltf, bin_data):
    skins = gltf.get("skins", [])
    if not skins:
        return {}
    nodes = gltf["nodes"]
    parent = build_parent_map(nodes)
    joints = skins[0]["joints"]
    j_names = [nodes[j].get("name", "") for j in joints]
    hand_targets = {}
    for side in ("_L", "_R"):
        hname = f"hand{side}"
        if hname in j_names:
            hand_targets[side] = j_names.index(hname)
    if not hand_targets:
        return {}

    node_to_ji = {n: i for i, n in enumerate(joints)}
    anim_vals = {}
    for anim in gltf.get("animations", []):
        for ch in anim.get("channels", []):
            nidx = ch["target"].get("node")
            if nidx not in node_to_ji:
                continue
            path = ch["target"]["path"]
            vals = read_accessor(gltf, bin_data, anim["samplers"][ch["sampler"]]["output"])
            anim_vals.setdefault((nidx, path), []).extend(vals)

    collapse_map = {}
    for ji, (nidx, name) in enumerate(zip(joints, j_names)):
        if not name.startswith(FINGER_PREFIXES):
            continue
        side = "_L" if name.endswith("_L") else ("_R" if name.endswith("_R") else None)
        if side is None or side not in hand_targets:
            continue
        target_ji = hand_targets[side]
        target_nidx = joints[target_ji]
        cur = nidx
        is_descendant = False
        while cur in parent:
            cur = parent[cur]
            if cur == target_nidx:
                is_descendant = True
                break
        if not is_descendant:
            continue

        rot_list = anim_vals.get((nidx, "rotation"), [])
        if rot_list:
            r0 = rot_list[0]
            max_deg = 0.0
            for r in rot_list:
                dot = min(1.0, abs(sum(a * b for a, b in zip(r, r0))))
                ang = 2.0 * math.acos(dot) * 180.0 / math.pi
                if ang > max_deg:
                    max_deg = ang
            if max_deg > RIGID_ROT_EPS_DEG:
                continue

        pos_list = anim_vals.get((nidx, "translation"), [])
        if pos_list:
            p0 = pos_list[0]
            max_p = max(math.sqrt(sum((a - b) ** 2 for a, b in zip(p, p0))) for p in pos_list)
            if max_p > RIGID_POS_EPS:
                continue

        scl_list = anim_vals.get((nidx, "scale"), [])
        if scl_list:
            s0 = scl_list[0]
            max_s = max(math.sqrt(sum((a - b) ** 2 for a, b in zip(s, s0))) for s in scl_list)
            if max_s > RIGID_SCALE_EPS:
                continue

        collapse_map[ji] = target_ji

    return collapse_map


def evaluate_skinned_positions(gltf, bin_data, anim, frame_idx):
    skin = gltf["skins"][0]
    joints = skin["joints"]
    ibms = [list(row) for row in read_accessor(gltf, bin_data, skin["inverseBindMatrices"])]
    world = compute_world_matrices_at_frame(gltf, bin_data, anim, frame_idx)
    skin_mats = [mat4_mul(world[j], ibms[i]) for i, j in enumerate(joints)]

    out = []
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            attrs = prim["attributes"]
            pos = read_accessor(gltf, bin_data, attrs["POSITION"])
            js = read_accessor(gltf, bin_data, attrs["JOINTS_0"])
            ws = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])
            prim_pts = []
            for p, jrow, wrow in zip(pos, js, ws):
                sx = sy = sz = 0.0
                for j, w in zip(jrow, wrow):
                    if w > 0.0:
                        tp = mat4_transform_point(skin_mats[j], p)
                        sx += w * tp[0]
                        sy += w * tp[1]
                        sz += w * tp[2]
                prim_pts.append((sx, sy, sz))
            out.append(prim_pts)
    return out


def trim_actor_skeleton(in_path, out_path):
    orig_gltf, orig_bin = read_glb(in_path)
    gltf = copy.deepcopy(orig_gltf)
    bin_data = bytearray(orig_bin)

    skins = gltf.get("skins", [])
    if not skins:
        shutil.copy2(in_path, out_path)
        return {"orig_joints": 0, "new_joints": 0, "collapsed_fingers": 0, "stripped_zero_w": 0, "max_err_hu": 0.0}

    skin = skins[0]
    joints = skin["joints"]
    orig_joint_count = len(joints)
    nodes = gltf["nodes"]
    parent = build_parent_map(nodes)
    ibms = [list(row) for row in read_accessor(gltf, bin_data, skin["inverseBindMatrices"])]

    collapse_map = {}
    if orig_joint_count > 64:
        collapse_map = find_rigid_finger_collapse_map(gltf, bin_data)

    if collapse_map:
        ref_anim = next((a for a in gltf.get("animations", []) if a.get("name") == "idle"), gltf["animations"][0])
        ref_world = compute_world_matrices_at_frame(gltf, bin_data, ref_anim, 0)

        bake_mats = {}
        for ji, target_ji in collapse_map.items():
            target_nidx = joints[target_ji]
            nidx = joints[ji]
            rel_mat = mat4_mul(mat4_invert(ref_world[target_nidx]), ref_world[nidx])
            inv_target_ibm = mat4_invert(ibms[target_ji])
            bake_mats[ji] = mat4_mul(mat4_mul(inv_target_ibm, rel_mat), ibms[ji])

        for mesh in gltf["meshes"]:
            for prim in mesh["primitives"]:
                attrs = prim["attributes"]
                if "JOINTS_0" not in attrs:
                    continue
                pos = read_accessor(gltf, bin_data, attrs["POSITION"])
                nrm = read_accessor(gltf, bin_data, attrs["NORMAL"]) if "NORMAL" in attrs else None
                js = read_accessor(gltf, bin_data, attrs["JOINTS_0"])
                ws = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])

                touched = False
                new_pos = []
                new_nrm = [] if nrm is not None else None
                new_js = []
                new_ws = []

                for idx, (p, jrow, wrow) in enumerate(zip(pos, js, ws)):
                    has_collapsed = any(w > 0.0 and j in collapse_map for j, w in zip(jrow, wrow))
                    if not has_collapsed:
                        new_pos.append(p)
                        if new_nrm is not None:
                            new_nrm.append(nrm[idx])
                        new_js.append(jrow)
                        new_ws.append(wrow)
                        continue

                    touched = True
                    m_blend = [0.0] * 16
                    accum = {}
                    for j, w in zip(jrow, wrow):
                        if w <= 0.0:
                            continue
                        bm = bake_mats.get(j, mat4_identity())
                        for k in range(16):
                            m_blend[k] += w * bm[k]
                        dst_j = collapse_map.get(j, j)
                        accum[dst_j] = accum.get(dst_j, 0.0) + w

                    new_pos.append(mat4_transform_point(m_blend, p))
                    if new_nrm is not None:
                        inv_t = mat3_inv_transpose(m_blend)
                        new_nrm.append(mat3_transform_vec(inv_t, nrm[idx]))

                    items = sorted(accum.items(), key=lambda kv: kv[1], reverse=True)[:4]
                    w_tot = sum(w for _, w in items)
                    if w_tot > 1e-12:
                        items = [(j, w / w_tot) for j, w in items]
                    while len(items) < 4:
                        items.append((0, 0.0))
                    new_js.append(tuple(j for j, _ in items))
                    new_ws.append(tuple(w for _, w in items))

                if touched:
                    attrs["POSITION"] = write_new_accessor(
                        gltf, bin_data, new_pos, 5126, "VEC3", target=34962, compute_bounds=True
                    )
                    if new_nrm is not None:
                        attrs["NORMAL"] = write_new_accessor(
                            gltf, bin_data, new_nrm, 5126, "VEC3", target=34962
                        )
                    j_ctype = gltf["accessors"][attrs["JOINTS_0"]]["componentType"]
                    attrs["JOINTS_0"] = write_new_accessor(
                        gltf, bin_data, new_js, j_ctype, "VEC4", target=34962
                    )
                    attrs["WEIGHTS_0"] = write_new_accessor(
                        gltf, bin_data, new_ws, 5126, "VEC4", target=34962
                    )

        collapsed_nodes = {joints[ji] for ji in collapse_map}
        for node in nodes:
            if "children" in node:
                node["children"] = [c for c in node["children"] if c not in collapsed_nodes]
                if not node["children"]:
                    del node["children"]
        for anim in gltf.get("animations", []):
            anim["channels"] = [
                ch for ch in anim["channels"] if ch["target"].get("node") not in collapsed_nodes
            ]

    used_joints = set()
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            attrs = prim["attributes"]
            if "JOINTS_0" not in attrs:
                continue
            js = read_accessor(gltf, bin_data, attrs["JOINTS_0"])
            ws = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])
            for jrow, wrow in zip(js, ws):
                for j, w in zip(jrow, wrow):
                    if w > 1e-6:
                        used_joints.add(j)

    kept_old_indices = sorted(used_joints)
    old_to_new = {old_i: new_i for new_i, old_i in enumerate(kept_old_indices)}
    new_joints = [joints[i] for i in kept_old_indices]
    new_ibms = [tuple(ibms[i]) for i in kept_old_indices]

    if len(new_joints) != orig_joint_count:
        skin["joints"] = new_joints
        skin["inverseBindMatrices"] = write_new_accessor(gltf, bin_data, new_ibms, 5126, "MAT4")
        j_ctype = 5121 if len(new_joints) <= 255 else 5123
        for mesh in gltf["meshes"]:
            for prim in mesh["primitives"]:
                attrs = prim["attributes"]
                if "JOINTS_0" not in attrs:
                    continue
                js = read_accessor(gltf, bin_data, attrs["JOINTS_0"])
                ws = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])
                remapped_js = []
                for jrow, wrow in zip(js, ws):
                    remapped_js.append(
                        tuple(old_to_new[j] if w > 1e-6 else 0 for j, w in zip(jrow, wrow))
                    )
                attrs["JOINTS_0"] = write_new_accessor(
                    gltf, bin_data, remapped_js, j_ctype, "VEC4", target=34962
                )

    max_err = 0.0
    for anim in orig_gltf.get("animations", []):
        new_anim = next(a for a in gltf["animations"] if a["name"] == anim["name"])
        sample_count = len(read_accessor(orig_gltf, orig_bin, anim["samplers"][0]["input"]))
        check_frames = sorted({0, sample_count // 2, max(0, sample_count - 1)})
        for fidx in check_frames:
            pts_a = evaluate_skinned_positions(orig_gltf, orig_bin, anim, fidx)
            pts_b = evaluate_skinned_positions(gltf, bin_data, new_anim, fidx)
            for pa_list, pb_list in zip(pts_a, pts_b):
                for a, b in zip(pa_list, pb_list):
                    err = math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)
                    if err > max_err:
                        max_err = err

    if len(new_joints) > 64:
        raise RuntimeError(f"{in_path}: still has {len(new_joints)} joints (> 64)")
    if max_err > 0.15:
        raise RuntimeError(f"{in_path}: skin trim error too high ({max_err:.4f} HU)")

    write_glb(out_path, gltf, bin_data)
    stripped_zero = orig_joint_count - len(collapse_map) - len(new_joints)
    return {
        "orig_joints": orig_joint_count,
        "new_joints": len(new_joints),
        "collapsed_fingers": len(collapse_map),
        "stripped_zero_w": stripped_zero,
        "max_err_hu": max_err,
    }


def run_gltfpack(in_path, out_path, extra_flags):
    cmd = ["npx", "gltfpack", "-i", in_path, "-o", out_path, "-cc"] + extra_flags
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"gltfpack failed on {in_path}: {res.stderr or res.stdout}")


def inspect_glb_summary(path):
    gltf, _ = read_glb(path)
    skins = gltf.get("skins", [])
    joints = len(skins[0]["joints"]) if skins else 0
    nodes = gltf.get("nodes", [])
    node_names = {n.get("name", "") for n in nodes}
    anims = [a.get("name", "") for a in gltf.get("animations", [])]
    tracks = {"rotation": 0, "translation": 0, "scale": 0}
    for a in gltf.get("animations", []):
        for ch in a.get("channels", []):
            p = ch["target"]["path"]
            tracks[p] = tracks.get(p, 0) + 1
    has_uv1 = all(
        "TEXCOORD_1" in prim["attributes"]
        for mesh in gltf.get("meshes", [])
        for prim in mesh.get("primitives", [])
    ) if gltf.get("meshes") else False
    return {
        "bytes": os.path.getsize(path),
        "joints": joints,
        "node_names": node_names,
        "anims": anims,
        "tracks": tracks,
        "exts": gltf.get("extensionsUsed", []),
        "has_uv1": has_uv1,
    }


def optimize_directory(src_dir, dst_dir):
    os.makedirs(dst_dir, exist_ok=True)
    actors = {
        "scout.glb",
        "rocket_trooper.glb",
        "pyro.glb",
        "demoman.glb",
        "heavy.glb",
        "heavy_red.glb",
        "medic.glb",
    }
    weapons = {
        "scattergun.glb",
        "rocket_launcher.glb",
        "flamethrower.glb",
        "grenade_launcher.glb",
        "minigun.glb",
        "minigun_red.glb",
        "medigun.glb",
    }
    results = []
    with tempfile.TemporaryDirectory(prefix="heavysim-glb-opt-") as tmp_dir:
        for fname in sorted(os.listdir(src_dir)):
            if not fname.endswith(".glb"):
                continue
            src_path = os.path.join(src_dir, fname)
            dst_path = os.path.join(dst_dir, fname)
            before = inspect_glb_summary(src_path)

            if fname in actors:
                trimmed_path = os.path.join(tmp_dir, f"trimmed_{fname}")
                trim_info = trim_actor_skeleton(src_path, trimmed_path)
                run_gltfpack(trimmed_path, dst_path, ["-kn", "-af", "30", "-ar", "12"])
                after = inspect_glb_summary(dst_path)
                if after["joints"] > 64:
                    raise RuntimeError(f"{fname}: post-gltfpack joints={after['joints']} > 64")
                if "weapon_R" not in after["node_names"]:
                    raise RuntimeError(f"{fname}: missing weapon_R socket after gltfpack")
                if set(before["anims"]) != set(after["anims"]):
                    raise RuntimeError(f"{fname}: anim mismatch {before['anims']} != {after['anims']}")
            elif fname in weapons:
                trim_info = None
                run_gltfpack(src_path, dst_path, ["-kn"])
                after = inspect_glb_summary(dst_path)
            elif fname == "minigun_pov.glb":
                trim_info = None
                run_gltfpack(src_path, dst_path, ["-kn", "-km"])
                after = inspect_glb_summary(dst_path)
                if "BarrelCluster" not in after["node_names"]:
                    raise RuntimeError("minigun_pov.glb: missing BarrelCluster after gltfpack")
            elif fname == "arena_static.glb":
                trim_info = None
                run_gltfpack(src_path, dst_path, ["-kn", "-km", "-kv", "-noq"])
                after = inspect_glb_summary(dst_path)
                if not after["has_uv1"]:
                    raise RuntimeError("arena_static.glb: lost TEXCOORD_1 after gltfpack")
                missing_static = {n for n in before["node_names"] if n.startswith("static-")} - after["node_names"]
                if missing_static:
                    raise RuntimeError(f"arena_static.glb: lost static nodes {sorted(missing_static)}")
            else:
                trim_info = None
                shutil.copy2(src_path, dst_path)
                after = inspect_glb_summary(dst_path)

            results.append((fname, before, after, trim_info))

    tot_before = 0
    tot_after = 0
    blu6_before = 0
    blu6_after = 0
    blu6_set = {"scout.glb", "rocket_trooper.glb", "pyro.glb", "demoman.glb", "heavy.glb", "medic.glb"}
    print(f"{'File':22s} {'Before':>9s} {'After':>9s} {'Saved':>7s} | {'Joints':>8s} | {'ScaleTrk':>10s} | {'MaxErrHU':>8s}")
    print("-" * 88)
    for fname, before, after, trim_info in results:
        tot_before += before["bytes"]
        tot_after += after["bytes"]
        if fname in blu6_set:
            blu6_before += before["bytes"]
            blu6_after += after["bytes"]
        pct = (1.0 - after["bytes"] / before["bytes"]) * 100.0 if before["bytes"] else 0.0
        jstr = f"{before['joints']:2d}->{after['joints']:2d}" if before["joints"] else "   -   "
        sstr = f"{before['tracks']['scale']:3d}->{after['tracks']['scale']:3d}" if before["tracks"]["scale"] else "    -    "
        estr = f"{trim_info['max_err_hu']:.5f}" if trim_info else "   -   "
        print(
            f"{fname:22s} {before['bytes']/1024:8.1f}K {after['bytes']/1024:8.1f}K {-pct:6.1f}% | {jstr:>8s} | {sstr:>10s} | {estr:>8s}"
        )
    print("-" * 88)
    print(
        f"{'6 BLU ACTORS':22s} {blu6_before/1024/1024:8.2f}M {blu6_after/1024/1024:8.2f}M {-(1-blu6_after/blu6_before)*100:6.1f}%"
    )
    print(
        f"{'ALL 16 GLBS':22s} {tot_before/1024/1024:8.2f}M {tot_after/1024/1024:8.2f}M {-(1-tot_after/tot_before)*100:6.1f}%"
    )


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("Usage: optimize_heavysim_glbs.py <src_models_dir> <dst_models_dir>", file=sys.stderr)
        sys.exit(2)
    optimize_directory(sys.argv[1], sys.argv[2])
