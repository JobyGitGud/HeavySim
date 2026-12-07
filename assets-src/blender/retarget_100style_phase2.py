import copy
import json
import math
import os
import struct
import sys
import numpy as np

COMPONENT_FMT = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
COMPONENT_SIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
TYPE_NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}

CLASS_STYLE_MAP = {
    "heavy.glb": ("Heavyset", 0.72),
    "rocket_trooper.glb": ("Proud", 0.68),
    "demoman.glb": ("Drunk", 0.70),
    "pyro.glb": ("BentForward", 0.66),
    "scout.glb": ("Rushed", 0.56),
    "medic.glb": ("Neutral", 0.66),
}

STRAFE_CLASS_CONFIG = {
    "heavy.glb": {
        "yaw_deg": 45.0,
        "leg_yaw_extra": 28.0,
        "cross_yaw_extra": 20.0,
        "cross_reach": 17.5,
        "cross_trail": 14.0,
        "outer_trim": 5.5,
        "pelvis_pitch": 6.5,
        "pelvis_roll": 4.8,
        "thigh_target_amp": 33.5,
        "thigh_cap": 54.0,
        "shin_scale": 0.86,
        "shin_cap": 56.0,
        "foot_scale": 0.66,
        "foot_min": -16.0,
        "foot_max": 23.0,
        "stance_spread": -1.5,
        "hip_sway": 2.2,
        "sway_amp": 1.4,
        "hip_yaw_amp": 2.5,
        "toe_out": 2.0,
    },
    "rocket_trooper.glb": {
        "yaw_deg": 47.5,
        "leg_yaw_extra": 28.0,
        "cross_yaw_extra": 17.0,
        "cross_reach": 14.5,
        "cross_trail": 12.0,
        "outer_trim": 4.5,
        "pelvis_pitch": 7.0,
        "pelvis_roll": 5.2,
        "thigh_target_amp": 34.0,
        "thigh_cap": 54.0,
        "shin_scale": 0.88,
        "shin_cap": 58.0,
        "foot_scale": 0.68,
        "foot_min": -16.0,
        "foot_max": 24.0,
        "stance_spread": -0.8,
        "hip_sway": 2.4,
        "sway_amp": 1.5,
        "hip_yaw_amp": 2.8,
        "toe_out": 2.0,
    },
    "demoman.glb": {
        "yaw_deg": 47.0,
        "leg_yaw_extra": 28.0,
        "cross_yaw_extra": 17.0,
        "cross_reach": 14.5,
        "cross_trail": 12.0,
        "outer_trim": 4.5,
        "pelvis_pitch": 7.0,
        "pelvis_roll": 5.5,
        "thigh_target_amp": 34.0,
        "thigh_cap": 54.0,
        "shin_scale": 0.88,
        "shin_cap": 58.0,
        "foot_scale": 0.68,
        "foot_min": -16.0,
        "foot_max": 24.0,
        "stance_spread": -0.4,
        "hip_sway": 2.5,
        "sway_amp": 1.6,
        "hip_yaw_amp": 2.8,
        "toe_out": 2.5,
    },
    "pyro.glb": {
        "yaw_deg": 46.5,
        "leg_yaw_extra": 29.0,
        "cross_yaw_extra": 20.0,
        "cross_reach": 17.0,
        "cross_trail": 13.5,
        "outer_trim": 5.0,
        "pelvis_pitch": 7.0,
        "pelvis_roll": 5.2,
        "thigh_target_amp": 34.0,
        "thigh_cap": 54.0,
        "shin_scale": 0.90,
        "shin_cap": 58.0,
        "foot_scale": 0.68,
        "foot_min": -16.0,
        "foot_max": 23.0,
        "stance_spread": -1.2,
        "hip_sway": 2.4,
        "sway_amp": 1.4,
        "hip_yaw_amp": 2.5,
        "toe_out": 2.5,
    },
    "scout.glb": {
        "yaw_deg": 49.0,
        "leg_yaw_extra": 25.0,
        "cross_yaw_extra": 13.0,
        "cross_reach": 11.5,
        "cross_trail": 9.5,
        "outer_trim": 4.0,
        "pelvis_pitch": 6.8,
        "pelvis_roll": 5.8,
        "thigh_target_amp": 34.5,
        "thigh_cap": 54.0,
        "shin_scale": 0.88,
        "shin_cap": 60.0,
        "foot_scale": 0.68,
        "foot_min": -16.0,
        "foot_max": 25.0,
        "stance_spread": 1.0,
        "hip_sway": 2.6,
        "sway_amp": 1.8,
        "hip_yaw_amp": 3.0,
        "toe_out": 2.0,
    },
    "medic.glb": {
        "yaw_deg": 48.0,
        "leg_yaw_extra": 26.0,
        "cross_yaw_extra": 13.0,
        "cross_reach": 11.5,
        "cross_trail": 9.5,
        "outer_trim": 4.0,
        "pelvis_pitch": 7.0,
        "pelvis_roll": 5.2,
        "thigh_target_amp": 34.0,
        "thigh_cap": 54.0,
        "shin_scale": 0.88,
        "shin_cap": 58.0,
        "foot_scale": 0.68,
        "foot_min": -16.0,
        "foot_max": 24.0,
        "stance_spread": 0.5,
        "hip_sway": 2.5,
        "sway_amp": 1.5,
        "hip_yaw_amp": 2.8,
        "toe_out": 2.0,
    },
}

DEFAULT_STRAFE_CONFIG = STRAFE_CLASS_CONFIG["medic.glb"]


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
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "wb") as f:
        f.write(out)


def read_accessor(gltf, bin_data, acc_idx):
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    comp_type = acc["componentType"]
    ncomp = TYPE_NCOMP[acc["type"]]
    count = acc["count"]
    fmt_char = COMPONENT_FMT[comp_type]
    csize = COMPONENT_SIZE[comp_type]
    stride = bv.get("byteStride") or (csize * ncomp)
    base = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    fmt = "<" + fmt_char * ncomp
    rows = []
    for i in range(count):
        vals = struct.unpack_from(fmt, bin_data, base + i * stride)
        rows.append(vals[0] if ncomp == 1 else vals)
    return np.array(rows, dtype=np.float64)


def append_accessor(gltf, bin_data, arr, acc_type):
    while len(bin_data) % 4 != 0:
        bin_data.append(0)
    f32 = np.ascontiguousarray(arr, dtype=np.float32)
    raw = f32.tobytes()
    offset = len(bin_data)
    bin_data.extend(raw)
    bv_idx = len(gltf["bufferViews"])
    gltf["bufferViews"].append({
        "buffer": 0,
        "byteOffset": offset,
        "byteLength": len(raw),
    })
    acc = {
        "bufferView": bv_idx,
        "componentType": 5126,
        "count": int(f32.shape[0]),
        "type": acc_type,
    }
    if acc_type == "SCALAR":
        acc["min"] = [float(np.min(f32))]
        acc["max"] = [float(np.max(f32))]
    else:
        acc["min"] = [float(v) for v in np.min(f32, axis=0)]
        acc["max"] = [float(v) for v in np.max(f32, axis=0)]
    acc_idx = len(gltf["accessors"])
    gltf["accessors"].append(acc)
    return acc_idx


def quat_norm(q):
    n = np.linalg.norm(q)
    if n < 1e-12:
        return np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)
    return q / n


def quat_mul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ], dtype=np.float64)


def quat_conj(q):
    return np.array([-q[0], -q[1], -q[2], q[3]], dtype=np.float64)


def quat_to_mat3(q):
    x, y, z, w = quat_norm(q)
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    return np.array([
        [1.0 - 2.0 * (yy + zz), 2.0 * (xy - wz), 2.0 * (xz + wy)],
        [2.0 * (xy + wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz - wx)],
        [2.0 * (xz - wy), 2.0 * (yz + wx), 1.0 - 2.0 * (xx + yy)],
    ], dtype=np.float64)


def mat3_to_quat(m):
    tr = m[0, 0] + m[1, 1] + m[2, 2]
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = (m[2, 1] - m[1, 2]) / s
        y = (m[0, 2] - m[2, 0]) / s
        z = (m[1, 0] - m[0, 1]) / s
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2.0
        w = (m[2, 1] - m[1, 2]) / s
        x = 0.25 * s
        y = (m[0, 1] + m[1, 0]) / s
        z = (m[0, 2] + m[2, 0]) / s
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2.0
        w = (m[0, 2] - m[2, 0]) / s
        x = (m[0, 1] + m[1, 0]) / s
        y = 0.25 * s
        z = (m[1, 2] + m[2, 1]) / s
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2.0
        w = (m[1, 0] - m[0, 1]) / s
        x = (m[0, 2] + m[2, 0]) / s
        y = (m[1, 2] + m[2, 1]) / s
        z = 0.25 * s
    return quat_norm(np.array([x, y, z, w], dtype=np.float64))


def axis_angle_mat3(axis, angle_rad):
    a = np.asarray(axis, dtype=np.float64)
    n = np.linalg.norm(a)
    if n < 1e-12 or abs(angle_rad) < 1e-12:
        return np.eye(3, dtype=np.float64)
    x, y, z = a / n
    c = math.cos(angle_rad)
    s = math.sin(angle_rad)
    t = 1.0 - c
    return np.array([
        [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
        [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
        [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
    ], dtype=np.float64)


def euler_xyz_mat3(rx_deg, ry_deg, rz_deg):
    rx = math.radians(rx_deg)
    ry = math.radians(ry_deg)
    rz = math.radians(rz_deg)
    return (
        axis_angle_mat3((0, 1, 0), ry)
        @ axis_angle_mat3((1, 0, 0), rx)
        @ axis_angle_mat3((0, 0, 1), rz)
    )


def slerp(q0, q1, t):
    q0 = quat_norm(q0)
    q1 = quat_norm(q1)
    dot = float(np.dot(q0, q1))
    if dot < 0.0:
        q1 = -q1
        dot = -dot
    if dot > 0.9995:
        return quat_norm(q0 + t * (q1 - q0))
    theta = math.acos(max(-1.0, min(1.0, dot)))
    s = math.sin(theta)
    w0 = math.sin((1.0 - t) * theta) / s
    w1 = math.sin(t * theta) / s
    return quat_norm(w0 * q0 + w1 * q1)


def scale_rot_mat3(r, factor):
    q = mat3_to_quat(r)
    if q[3] < 0.0:
        q = -q
    ang = 2.0 * math.acos(max(-1.0, min(1.0, q[3])))
    if ang < 1e-7:
        return np.eye(3, dtype=np.float64)
    axis = q[:3] / math.sin(ang * 0.5)
    return axis_angle_mat3(axis, ang * factor)


def clamp_rot_mat3(r, max_deg):
    q = mat3_to_quat(r)
    if q[3] < 0.0:
        q = -q
    ang = 2.0 * math.acos(max(-1.0, min(1.0, q[3])))
    limit = math.radians(max_deg)
    if ang <= limit or ang < 1e-7:
        return r
    axis = q[:3] / math.sin(ang * 0.5)
    return axis_angle_mat3(axis, limit)


def hinge_x_deg(r):
    q = mat3_to_quat(r)
    if q[3] < 0.0:
        q = -q
    hn = math.hypot(q[0], q[3])
    if hn < 1e-8:
        return 0.0
    return math.degrees(2.0 * math.atan2(q[0] / hn, q[3] / hn))


def hinge_x_mat3(r, min_deg, max_deg):
    q = mat3_to_quat(r)
    if q[3] < 0.0:
        q = -q
    hn = math.hypot(q[0], q[3])
    if hn < 1e-8:
        return np.eye(3, dtype=np.float64)
    ang = 2.0 * math.atan2(q[0] / hn, q[3] / hn)
    ang = max(math.radians(min_deg), min(math.radians(max_deg), ang))
    return axis_angle_mat3((1.0, 0.0, 0.0), ang)


def damp_y_twist_mat3(r, twist_scale, max_twist_deg, max_total_deg):
    q = mat3_to_quat(r)
    if q[3] < 0.0:
        q = -q
    tw_norm = math.hypot(q[1], q[3])
    if tw_norm > 1e-8:
        q_tw = np.array([0.0, q[1] / tw_norm, 0.0, q[3] / tw_norm], dtype=np.float64)
        q_sw = quat_mul(q, quat_conj(q_tw))
        tw_ang = 2.0 * math.atan2(q_tw[1], q_tw[3])
        lim = math.radians(max_twist_deg)
        tw_new = max(-lim, min(lim, tw_ang * twist_scale))
        q_tw_new = np.array([0.0, math.sin(0.5 * tw_new), 0.0, math.cos(0.5 * tw_new)], dtype=np.float64)
        r = quat_to_mat3(quat_mul(q_sw, q_tw_new))
    return clamp_rot_mat3(r, max_total_deg)


def smoothstep(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def parse_bvh(path):
    with open(path, "r") as f:
        lines = f.readlines()
    joints, parents, offsets, channels, stack = [], [], [], [], []
    ch_starts = []
    ch_cursor = 0
    i = 0
    while i < len(lines):
        s = lines[i].strip()
        if s.startswith("ROOT ") or s.startswith("JOINT "):
            joints.append(s.split()[1])
            parents.append(stack[-1] if stack else -1)
            offsets.append([0.0, 0.0, 0.0])
            channels.append([])
            ch_starts.append(ch_cursor)
            stack.append(len(joints) - 1)
        elif s.startswith("End Site"):
            stack.append(-2)
        elif s.startswith("OFFSET"):
            if stack and stack[-1] >= 0:
                offsets[stack[-1]] = [float(x) for x in s.split()[1:4]]
        elif s.startswith("CHANNELS"):
            parts = s.split()
            n = int(parts[1])
            if stack and stack[-1] >= 0:
                channels[stack[-1]] = parts[2 : 2 + n]
                ch_starts[stack[-1]] = ch_cursor
            ch_cursor += n
        elif s == "}":
            if stack:
                stack.pop()
        elif s == "MOTION":
            i += 1
            break
        i += 1
    n_frames = int(lines[i].split(":")[1].strip())
    i += 1
    dt = float(lines[i].split(":")[1].strip())
    i += 1
    data = np.loadtxt(lines[i : i + n_frames], dtype=np.float64)
    return {
        "joints": joints,
        "name_to_idx": {n: k for k, n in enumerate(joints)},
        "parents": parents,
        "offsets": np.array(offsets, dtype=np.float64),
        "channels": channels,
        "ch_starts": ch_starts,
        "dt": dt,
        "data": data,
    }


def bvh_zyx_to_mat_batch(rz, ry, rx):
    cz, sz = np.cos(rz), np.sin(rz)
    cy, sy = np.cos(ry), np.sin(ry)
    cx, sx = np.cos(rx), np.sin(rx)
    r = np.empty(rz.shape + (3, 3), dtype=np.float64)
    r[..., 0, 0] = cz * cy
    r[..., 0, 1] = cz * sy * sx - sz * cx
    r[..., 0, 2] = cz * sy * cx + sz * sx
    r[..., 1, 0] = sz * cy
    r[..., 1, 1] = sz * sy * sx + cz * cx
    r[..., 1, 2] = sz * sy * cx - cz * sx
    r[..., 2, 0] = -sy
    r[..., 2, 1] = cy * sx
    r[..., 2, 2] = cy * cx
    return r


def compute_bvh_lower_fk(bvh):
    needed = [
        "Hips",
        "Spine",
        "LeftUpLeg",
        "LeftLeg",
        "LeftFoot",
        "LeftToeBase",
        "RightUpLeg",
        "RightLeg",
        "RightFoot",
        "RightToeBase",
    ]
    n_frames = bvh["data"].shape[0]
    w_rot = {}
    w_pos = {}
    for name in needed:
        j = bvh["name_to_idx"][name]
        p = bvh["parents"][j]
        c0 = bvh["ch_starts"][j]
        chs = bvh["channels"][j]
        if len(chs) == 6 and chs[:3] == ["Xposition", "Yposition", "Zposition"]:
            pos_local = bvh["data"][:, c0 : c0 + 3]
            ang = np.deg2rad(bvh["data"][:, c0 + 3 : c0 + 6])
        else:
            pos_local = np.broadcast_to(bvh["offsets"][j], (n_frames, 3))
            ang = np.deg2rad(bvh["data"][:, c0 : c0 + 3])
        r_loc = bvh_zyx_to_mat_batch(ang[:, 0], ang[:, 1], ang[:, 2])
        if p < 0:
            w_rot[name] = r_loc
            w_pos[name] = pos_local.copy()
        else:
            p_name = bvh["joints"][p]
            rp = w_rot[p_name]
            pp = w_pos[p_name]
            w_rot[name] = rp @ r_loc
            w_pos[name] = pp + np.einsum("nij,nj->ni", rp, pos_local)
    return w_rot, w_pos


def extract_cycle_window(bvh, w_rot, w_pos, mode):
    dt = bvh["dt"]
    n_frames = bvh["data"].shape[0]
    hips_p = w_pos["Hips"]
    hips_r = w_rot["Hips"]
    fwd = hips_r[:, :, 2].copy()
    fwd[:, 1] = 0.0
    fwd /= np.maximum(1e-8, np.linalg.norm(fwd, axis=1, keepdims=True))
    left = np.stack([fwd[:, 2], np.zeros(n_frames), -fwd[:, 0]], axis=1)

    vel = np.gradient(hips_p, dt, axis=0)
    vel[:, 1] = 0.0
    spd = np.linalg.norm(vel, axis=1)
    vf = np.sum(vel * fwd, axis=1)
    vl = np.sum(vel * left, axis=1)

    yaw = np.unwrap(np.arctan2(fwd[:, 0], fwd[:, 2]))
    yaw_rate = np.abs(np.gradient(yaw, dt))

    if mode == "run_fwd":
        target_v = vf
    elif mode == "run_back":
        target_v = -vf
    elif mode == "run_left":
        target_v = vl
    elif mode == "run_right":
        target_v = -vl
    else:
        raise ValueError(mode)

    ratio = target_v / np.maximum(1.0, spd)
    valid = (spd > 65.0) & (ratio > 0.72) & (yaw_rate < 1.35)
    valid[:25] = False
    valid[-25:] = False

    lf_y = w_pos["LeftFoot"][:, 1]
    rf_y = w_pos["RightFoot"][:, 1]
    lf_rel = w_pos["LeftFoot"] - hips_p
    rf_rel = w_pos["RightFoot"] - hips_p

    if mode == "run_fwd":
        lf_lead = np.sum(lf_rel * fwd, axis=1)
    elif mode == "run_back":
        lf_lead = -np.sum(lf_rel * fwd, axis=1)
    elif mode == "run_left":
        lf_lead = np.sum(lf_rel * left, axis=1)
    else:
        lf_lead = -np.sum(lf_rel * left, axis=1)

    lf_y_smooth = np.convolve(lf_y, np.ones(5) / 5.0, mode="same")
    contacts = []
    for f in range(30, n_frames - 30):
        if not valid[f]:
            continue
        if (
            lf_y_smooth[f] <= lf_y_smooth[f - 1]
            and lf_y_smooth[f] <= lf_y_smooth[f + 1]
            and lf_y_smooth[f] < np.percentile(lf_y[valid], 48)
        ):
            if not contacts or f - contacts[-1] >= 18:
                contacts.append(f)

    best_score = -1e18
    best_pair = None
    for idx_a in range(len(contacts)):
        fa = contacts[idx_a]
        for idx_b in range(idx_a + 1, min(len(contacts), idx_a + 4)):
            fb = contacts[idx_b]
            span = fb - fa
            if span < 30 or span > 64:
                continue
            seg_valid = valid[fa : fb + 1]
            if np.mean(seg_valid) < 0.88:
                continue
            mid = (fa + fb) // 2
            rf_mid_low = float(np.min(rf_y[max(fa, mid - 6) : min(fb, mid + 7)]))
            rf_high = float(np.max(rf_y[fa : fb + 1]))
            lf_high = float(np.max(lf_y[fa : fb + 1]))
            if rf_high - rf_mid_low < 4.0 or lf_high - lf_y[fa] < 4.0:
                continue
            pose_diff = (
                np.linalg.norm(lf_rel[fb] - lf_rel[fa])
                + np.linalg.norm(rf_rel[fb] - rf_rel[fa])
                + abs(float(hips_p[fb, 1] - hips_p[fa, 1]))
            )
            mean_spd = float(np.mean(target_v[fa : fb + 1]))
            mean_ratio = float(np.mean(ratio[fa : fb + 1]))
            turn_pen = float(np.mean(yaw_rate[fa : fb + 1])) * 40.0
            lead_bonus = max(0.0, float(lf_lead[fa])) * 0.6
            score = mean_spd * 0.55 + mean_ratio * 80.0 + lead_bonus - pose_diff * 2.5 - turn_pen
            if score > best_score:
                best_score = score
                best_pair = (fa, fb)

    if best_pair is None:
        idxs = np.where(valid)[0]
        if len(idxs) < 42:
            raise RuntimeError(f"No valid steady segment for {mode}")
        c = idxs[len(idxs) // 2]
        best_pair = (int(c - 20), int(c + 20))
    return best_pair


def build_retargeted_cycle(bvh, w_rot, w_pos, fa, fb, n_samples=24):
    joints = [
        "Hips",
        "Spine",
        "LeftUpLeg",
        "LeftLeg",
        "LeftFoot",
        "LeftToeBase",
        "RightUpLeg",
        "RightLeg",
        "RightFoot",
        "RightToeBase",
    ]
    hips_r = w_rot["Hips"][fa : fb + 1]
    fwd = hips_r[:, :, 2].copy()
    fwd[:, 1] = 0.0
    fwd /= np.maximum(1e-8, np.linalg.norm(fwd, axis=1, keepdims=True))
    yaws = np.unwrap(np.arctan2(fwd[:, 0], fwd[:, 2]))
    t_raw = np.linspace(0.0, 1.0, fb - fa + 1)
    yaw_trend = np.polyval(np.polyfit(t_raw, yaws, 1), t_raw)

    bvh_rest_hip_y = float(np.median(w_pos["Hips"][fa : fb + 1, 1]))
    bvh_leg_len = float(
        np.linalg.norm(bvh["offsets"][bvh["name_to_idx"]["LeftLeg"]])
        + np.linalg.norm(bvh["offsets"][bvh["name_to_idx"]["LeftFoot"]])
    )

    sample_f = np.linspace(fa, fb, n_samples + 1)
    out_rot = {j: [] for j in joints}
    out_hip_dy = []

    for sf in sample_f:
        i0 = int(math.floor(sf))
        i1 = min(fb, i0 + 1)
        alpha = sf - i0
        yw = (1.0 - alpha) * yaw_trend[i0 - fa] + alpha * yaw_trend[i1 - fa]
        r_unyaw = axis_angle_mat3((0, 1, 0), -yw)
        hip_y = (1.0 - alpha) * w_pos["Hips"][i0, 1] + alpha * w_pos["Hips"][i1, 1]
        out_hip_dy.append((hip_y - bvh_rest_hip_y) / max(1.0, bvh_leg_len))
        for j in joints:
            q0 = mat3_to_quat(r_unyaw @ w_rot[j][i0])
            q1 = mat3_to_quat(r_unyaw @ w_rot[j][i1])
            out_rot[j].append(slerp(q0, q1, alpha))

    dy_diff = out_hip_dy[-1] - out_hip_dy[0]
    for k in range(n_samples + 1):
        u = k / n_samples
        blend = 0.5 - 0.5 * math.cos(math.pi * u)
        out_hip_dy[k] -= dy_diff * (blend - 0.5)
    out_hip_dy[-1] = out_hip_dy[0]

    for j in joints:
        q_start = out_rot[j][0]
        q_end = out_rot[j][-1]
        if float(np.dot(q_start, q_end)) < 0.0:
            q_end = -q_end
        q_err = quat_mul(q_start, quat_conj(q_end))
        closed = []
        for k in range(n_samples + 1):
            u = k / n_samples
            w = 0.5 - 0.5 * math.cos(math.pi * u)
            q_fix = slerp(np.array([0.0, 0.0, 0.0, 1.0]), q_err, w)
            closed.append(quat_norm(quat_mul(q_fix, out_rot[j][k])))
        closed[-1] = closed[0].copy()
        out_rot[j] = [quat_to_mat3(q) for q in closed]

    raw_dur = (fb - fa) * bvh["dt"]
    return {
        "duration": float(raw_dur),
        "rot": out_rot,
        "hip_dy_norm": out_hip_dy,
    }


def extract_gltf_skeleton(gltf, bin_data):
    nodes = gltf["nodes"]
    n_nodes = len(nodes)
    parents = [-1] * n_nodes
    for pi, n in enumerate(nodes):
        for ci in n.get("children", []):
            parents[ci] = pi
    name_to_idx = {n.get("name", ""): i for i, n in enumerate(nodes)}

    rest_t = [np.array(n.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64) for n in nodes]
    rest_q = [quat_norm(np.array(n.get("rotation", [0.0, 0.0, 0.0, 1.0]), dtype=np.float64)) for n in nodes]

    topo = []
    visited = set()

    def dfs(u):
        if u in visited:
            return
        if parents[u] >= 0:
            dfs(parents[u])
        visited.add(u)
        topo.append(u)

    for idx in range(n_nodes):
        dfs(idx)

    def forward_kinematics(local_t, local_q):
        wr = [np.eye(3, dtype=np.float64)] * n_nodes
        wp = [np.zeros(3, dtype=np.float64)] * n_nodes
        for u in topo:
            rl = quat_to_mat3(local_q[u])
            p = parents[u]
            if p < 0:
                wr[u] = rl
                wp[u] = local_t[u].copy()
            else:
                wr[u] = wr[p] @ rl
                wp[u] = wp[p] + wr[p] @ local_t[u]
        return wr, wp

    rest_wr, rest_wp = forward_kinematics(rest_t, rest_q)
    return {
        "nodes": nodes,
        "parents": parents,
        "name_to_idx": name_to_idx,
        "rest_t": rest_t,
        "rest_q": rest_q,
        "rest_wr": rest_wr,
        "rest_wp": rest_wp,
        "topo": topo,
        "fk": forward_kinematics,
    }


def sample_clip_at_u(gltf, bin_data, skel, clip_name, u):
    anim = next((a for a in gltf.get("animations", []) if a.get("name") == clip_name), None)
    local_t = [t.copy() for t in skel["rest_t"]]
    local_q = [q.copy() for q in skel["rest_q"]]
    if anim is None:
        return local_t, local_q
    samplers = anim["samplers"]
    for ch in anim["channels"]:
        target = ch["target"]
        node_idx = target["node"]
        path = target["path"]
        if path not in ("translation", "rotation"):
            continue
        smp = samplers[ch["sampler"]]
        times = read_accessor(gltf, bin_data, smp["input"])
        vals = read_accessor(gltf, bin_data, smp["output"])
        dur = float(times[-1]) if len(times) > 0 else 0.0
        t = u * dur
        if len(times) == 1 or t <= times[0]:
            v = vals[0]
        elif t >= times[-1]:
            v = vals[-1]
        else:
            hi = int(np.searchsorted(times, t, side="right"))
            lo = max(0, hi - 1)
            hi = min(len(times) - 1, hi)
            span = max(1e-8, float(times[hi] - times[lo]))
            alpha = (t - float(times[lo])) / span
            if path == "rotation":
                v = slerp(vals[lo], vals[hi], alpha)
            else:
                v = (1.0 - alpha) * vals[lo] + alpha * vals[hi]
        if path == "translation":
            local_t[node_idx] = np.array(v, dtype=np.float64)
        else:
            local_q[node_idx] = quat_norm(np.array(v, dtype=np.float64))
    return local_t, local_q


def resolve_bone(skel, candidates):
    for name in candidates:
        if name in skel["name_to_idx"]:
            return skel["name_to_idx"][name]
    return -1


def solve_world_override(skel, local_t, local_q, world_rot_deltas, world_rot_targets=None):
    wr, wp = skel["fk"](local_t, local_q)
    out_q = [q.copy() for q in local_q]
    for u in skel["topo"]:
        p = skel["parents"][u]
        parent_wr = wr[p] if p >= 0 else np.eye(3, dtype=np.float64)
        if world_rot_targets and u in world_rot_targets:
            target_wr = world_rot_targets[u]
            out_q[u] = mat3_to_quat(parent_wr.T @ target_wr)
            wr[u] = target_wr
        elif u in world_rot_deltas:
            target_wr = world_rot_deltas[u] @ skel["rest_wr"][u]
            out_q[u] = mat3_to_quat(parent_wr.T @ target_wr)
            wr[u] = target_wr
        else:
            wr[u] = parent_wr @ quat_to_mat3(out_q[u])
        wp[u] = (wp[p] + wr[p] @ local_t[u]) if p >= 0 else local_t[u].copy()
    return out_q, wr, wp


def sanitize_cross_leg_weights(gltf, bin_data, skel, smooth_inner_thigh=False):
    skins = gltf.get("skins", [])
    if not skins:
        return 0
    nodes = gltf.get("nodes", [])
    pelvis_idx = resolve_bone(skel, ["pelvis"])
    if pelvis_idx < 0:
        return 0
    pelvis_y = float(skel["rest_wp"][pelvis_idx][1])
    shin_l_idx = resolve_bone(skel, ["shin.L", "shin_L"])
    shin_r_idx = resolve_bone(skel, ["shin.R", "shin_R"])
    knee_y = 23.0
    if shin_l_idx >= 0 and shin_r_idx >= 0:
        knee_y = 0.5 * (float(skel["rest_wp"][shin_l_idx][1]) + float(skel["rest_wp"][shin_r_idx][1]))
    skin = skins[0]
    jnames = [nodes[j].get("name", "") for j in skin["joints"]]
    l_prefixes = ("thigh.l", "thigh_l", "shin.l", "shin_l", "foot.l", "foot_l", "toe.l", "toe_l")
    r_prefixes = ("thigh.r", "thigh_r", "shin.r", "shin_r", "foot.r", "foot_r", "toe.r", "toe_r")
    l_set = {i for i, n in enumerate(jnames) if any(n.lower().startswith(p) for p in l_prefixes)}
    r_set = {i for i, n in enumerate(jnames) if any(n.lower().startswith(p) for p in r_prefixes)}
    cloth_set = {i for i, n in enumerate(jnames) if any(n.lower().startswith(p) for p in ("coat_", "apron", "satchel", "shorts_hem", "kneepad_"))}
    pelvis_j = next((i for i, n in enumerate(jnames) if n.lower() == "pelvis"), -1)
    thigh_l_j = next((i for i, n in enumerate(jnames) if n.lower() in ("thigh.l", "thigh_l")), -1)
    thigh_r_j = next((i for i, n in enumerate(jnames) if n.lower() in ("thigh.r", "thigh_r")), -1)
    leg_smooth_set = l_set | r_set | ({pelvis_j} if pelvis_j >= 0 else set())
    if not l_set or not r_set:
        return 0
    fixed = 0
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs or "JOINTS_0" not in attrs or "WEIGHTS_0" not in attrs:
                continue
            pos = read_accessor(gltf, bin_data, attrs["POSITION"])
            j0 = read_accessor(gltf, bin_data, attrs["JOINTS_0"]).astype(np.int32)
            w_acc = gltf["accessors"][attrs["WEIGHTS_0"]]
            w_raw = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])
            if w_acc["componentType"] == 5121:
                w0 = w_raw.astype(np.float32) / 255.0
            elif w_acc["componentType"] == 5123:
                w0 = w_raw.astype(np.float32) / 65535.0
            else:
                w0 = w_raw.astype(np.float32).copy()

            n_verts = len(pos)
            n_joints = len(jnames)
            dense = np.zeros((n_verts, n_joints), dtype=np.float32)
            for k in range(4):
                valid_j = (j0[:, k] >= 0) & (j0[:, k] < n_joints)
                np.add.at(dense, (np.where(valid_j)[0], j0[valid_j, k]), w0[valid_j, k])

            changed = False
            bleed_mask = np.zeros(n_verts, dtype=bool)
            for v in range(n_verts):
                x, y, _ = pos[v]
                if y >= pelvis_y + 1.5 or y <= knee_y + 3.5:
                    continue
                if any(dense[v, cj] > 0.05 for cj in cloth_set):
                    continue
                bad_set = r_set if x > 0.8 else (l_set if x < -0.8 else None)
                if bad_set is None:
                    continue
                fallback_j = thigh_l_j if x > 0.8 else thigh_r_j
                bad_sum = sum(float(dense[v, bj]) for bj in bad_set)
                if bad_sum > 1e-4:
                    for bj in bad_set:
                        dense[v, bj] = 0.0
                    s = float(np.sum(dense[v]))
                    if s > 1e-6:
                        dense[v] /= s
                    elif fallback_j >= 0:
                        dense[v, fallback_j] = 1.0
                    bleed_mask[v] = True
                    changed = True
                    fixed += 1

            if "indices" in prim and np.any(bleed_mask):
                tris = read_accessor(gltf, bin_data, prim["indices"]).astype(np.int32).reshape(-1, 3)
                adj = [[] for _ in range(n_verts)]
                for a, b, c in tris:
                    adj[a].append(b)
                    adj[a].append(c)
                    adj[b].append(a)
                    adj[b].append(c)
                    adj[c].append(a)
                    adj[c].append(b)
                smooth_mask = bleed_mask.copy()
                if smooth_inner_thigh:
                    kp_set = {i for i, n in enumerate(jnames) if "kneepad" in n.lower()}
                    for v in range(n_verts):
                        vx, vy, _ = pos[v]
                        if knee_y + 1.5 < vy < pelvis_y + 1.0 and abs(vx) < 9.5:
                            if not any(dense[v, cj] > 0.05 for cj in cloth_set):
                                if not any(dense[v, kj] > 0.55 for kj in kp_set):
                                    if any(dense[v, lj] > 0.25 for lj in leg_smooth_set):
                                        smooth_mask[v] = True
                for _ in range(2):
                    cur = np.where(smooth_mask)[0]
                    for v in cur:
                        for u in adj[v]:
                            uy = pos[u, 1]
                            if knee_y + 5.0 < uy < pelvis_y + 1.5 and not any(dense[u, cj] > 0.05 for cj in cloth_set):
                                smooth_mask[u] = True
                smooth_indices = np.where(smooth_mask)[0]
                n_passes = 8 if smooth_inner_thigh else 4
                for _ in range(n_passes):
                    nxt = dense.copy()
                    for v in smooth_indices:
                        nbrs = adj[v]
                        if not nbrs:
                            continue
                        vx = pos[v, 0]
                        same_nbrs = [u for u in nbrs if smooth_mask[u] and (pos[u, 0] * vx >= -0.02)]
                        if not same_nbrs:
                            continue
                        avg = np.mean(dense[same_nbrs], axis=0)
                        blended = 0.45 * dense[v] + 0.55 * avg
                        if vx > 0.4:
                            for bj in r_set:
                                blended[bj] = 0.0
                        elif vx < -0.4:
                            for bj in l_set:
                                blended[bj] = 0.0
                        s = float(np.sum(blended))
                        if s > 1e-6:
                            nxt[v] = blended / s
                    dense = nxt
                changed = True

            if changed:
                out_j = np.zeros((n_verts, 4), dtype=np.uint16)
                out_w = np.zeros((n_verts, 4), dtype=np.float32)
                for v in range(n_verts):
                    row = dense[v]
                    top4 = np.argpartition(row, -4)[-4:]
                    top4 = top4[np.argsort(-row[top4])]
                    ws = row[top4].copy()
                    s = float(np.sum(ws))
                    if s > 1e-6:
                        ws /= s
                    else:
                        top4 = np.array([0, 0, 0, 0], dtype=np.int32)
                        ws = np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)
                    out_j[v] = top4.astype(np.uint16)
                    out_w[v] = ws.astype(np.float32)
                attrs["WEIGHTS_0"] = append_accessor(gltf, bin_data, out_w, "VEC4")
                while len(bin_data) % 4 != 0:
                    bin_data.append(0)
                raw_j = np.ascontiguousarray(out_j, dtype=np.uint16).tobytes()
                off_j = len(bin_data)
                bin_data.extend(raw_j)
                bv_j = len(gltf["bufferViews"])
                gltf["bufferViews"].append({
                    "buffer": 0,
                    "byteOffset": off_j,
                    "byteLength": len(raw_j),
                })
                acc_j = len(gltf["accessors"])
                gltf["accessors"].append({
                    "bufferView": bv_j,
                    "componentType": 5123,
                    "count": int(out_j.shape[0]),
                    "type": "VEC4",
                })
                attrs["JOINTS_0"] = acc_j
    return fixed


def append_animation_clip(gltf, bin_data, name, times, tracks_t, tracks_q):
    gltf["animations"] = [a for a in gltf.get("animations", []) if a.get("name") != name]
    time_acc = append_accessor(gltf, bin_data, np.array(times, dtype=np.float32), "SCALAR")
    samplers = []
    channels = []

    for node_idx, arr in sorted(tracks_t.items()):
        out_acc = append_accessor(gltf, bin_data, np.array(arr, dtype=np.float32), "VEC3")
        smp_idx = len(samplers)
        samplers.append({"input": time_acc, "interpolation": "LINEAR", "output": out_acc})
        channels.append({"sampler": smp_idx, "target": {"node": int(node_idx), "path": "translation"}})

    for node_idx, arr in sorted(tracks_q.items()):
        fixed = []
        prev = None
        for q in arr:
            qn = quat_norm(q)
            if prev is not None and float(np.dot(prev, qn)) < 0.0:
                qn = -qn
            fixed.append(qn)
            prev = qn
        out_acc = append_accessor(gltf, bin_data, np.array(fixed, dtype=np.float32), "VEC4")
        smp_idx = len(samplers)
        samplers.append({"input": time_acc, "interpolation": "LINEAR", "output": out_acc})
        channels.append({"sampler": smp_idx, "target": {"node": int(node_idx), "path": "rotation"}})

    gltf["animations"].append({"name": name, "channels": channels, "samplers": samplers})


def build_symmetric_strafe_curves(src_cycle, cfg):
    n = len(src_cycle["hip_dy_norm"]) - 1
    half = n // 2
    down = np.array([0.0, -1.0, 0.0], dtype=np.float64)
    th_l = np.array([math.degrees(math.atan2((m @ down)[2], -(m @ down)[1])) for m in src_cycle["rot"]["LeftUpLeg"][:n]])
    th_r = np.array([math.degrees(math.atan2((m @ down)[2], -(m @ down)[1])) for m in src_cycle["rot"]["RightUpLeg"][:n]])
    sh_l = np.array([hinge_x_deg(m) for m in src_cycle["rot"]["LeftLeg"][:n]])
    sh_r = np.array([hinge_x_deg(m) for m in src_cycle["rot"]["RightLeg"][:n]])
    lf_base = float(np.percentile([hinge_x_deg(m) for m in src_cycle["rot"]["LeftFoot"]], 15.0))
    rf_base = float(np.percentile([hinge_x_deg(m) for m in src_cycle["rot"]["RightFoot"]], 15.0))
    ft_l = np.array([hinge_x_deg(m) - lf_base for m in src_cycle["rot"]["LeftFoot"][:n]])
    ft_r = np.array([hinge_x_deg(m) - rf_base for m in src_cycle["rot"]["RightFoot"][:n]])
    dy_raw = np.array(src_cycle["hip_dy_norm"][:n], dtype=np.float64)

    th_s = 0.5 * (th_l + np.roll(th_r, -half))
    sh_s = 0.5 * (sh_l + np.roll(sh_r, -half))
    ft_s = 0.5 * (ft_l + np.roll(ft_r, -half))
    dy_s = 0.5 * (dy_raw + np.roll(dy_raw, -half))

    reach = np.sin(np.deg2rad(th_s)) - np.sin(np.deg2rad(sh_s))
    strike_k = int(np.argmax(reach))
    shift = (-strike_k) % n
    th_s = np.roll(th_s, shift)
    sh_s = np.roll(sh_s, shift)
    ft_s = np.roll(ft_s, shift)
    dy_s = np.roll(dy_s, shift)

    th_mid = 0.5 * (float(th_s.max()) + float(th_s.min()))
    th_amp = max(1e-4, 0.5 * (float(th_s.max()) - float(th_s.min())))
    target_amp = cfg["thigh_target_amp"]
    th_out = (th_s - th_mid) * (target_amp / th_amp) + target_amp * 0.16

    sh_out = np.zeros(n, dtype=np.float64)
    ft_out = np.zeros(n, dtype=np.float64)
    for k in range(n):
        u = k / n
        strike_w = math.exp(-(min(u, 1.0 - u) / 0.09) ** 2)
        stance_w = math.exp(-((u - 0.25) / 0.11) ** 2)
        push_w = math.exp(-((u - 0.50) / 0.10) ** 2)
        drive_w = math.exp(-((u - 0.75) / 0.11) ** 2)

        th_val = float(th_out[k])
        th_val = th_val * (1.0 - 0.55 * stance_w) + 6.0 * (0.55 * stance_w)
        th_val = th_val * (1.0 - 0.50 * push_w) + (-target_amp * 0.72) * (0.50 * push_w)
        th_val = th_val * (1.0 - 0.55 * drive_w) + (target_amp * 0.88) * (0.55 * drive_w)
        th_val = max(-cfg["thigh_cap"] * 0.68, min(cfg["thigh_cap"], th_val))
        th_out[k] = th_val

        sh_raw = float(sh_s[k]) * cfg["shin_scale"]
        sh_val = sh_raw * (1.0 - 0.65 * strike_w) + 2.0 * (0.65 * strike_w)
        sh_val = sh_val * (1.0 - 0.55 * stance_w) + 15.0 * (0.55 * stance_w)
        sh_val = max(sh_val, 52.0 * push_w)
        sh_val = max(sh_val, (cfg["shin_cap"] - 2.0) * drive_w)
        sh_val = max(-4.0, min(cfg["shin_cap"], sh_val))
        sh_val = max(sh_val, -th_out[k] + 8.0)
        sh_out[k] = sh_val

        ft_raw = max(cfg["foot_min"], min(cfg["foot_max"], float(ft_s[k]) * cfg["foot_scale"]))
        ft_val = ft_raw * (1.0 - 0.94 * stance_w)
        ft_val = ft_val * (1.0 - 0.82 * strike_w) + (cfg["foot_min"] * 0.90) * (0.82 * strike_w)
        ft_val = ft_val * (1.0 - 0.60 * push_w) + (cfg["foot_max"] * 0.85) * (0.60 * push_w)
        ft_val = ft_val * (1.0 - 0.45 * drive_w) + 15.0 * (0.45 * drive_w)
        ft_out[k] = max(cfg["foot_min"], min(cfg["foot_max"], ft_val))

    return {
        "n": n,
        "half": half,
        "th": th_out,
        "sh": sh_out,
        "ft": ft_out,
        "dy": dy_s,
    }


def build_locomotion_clip(
    gltf,
    bin_data,
    skel,
    clip_name,
    cycle,
    target_dur,
    skin_data=None,
    fname=None,
    fwd_cycle=None,
):
    is_strafe = clip_name in ("run_left", "run_right")
    src_cycle = fwd_cycle if (is_strafe and fwd_cycle is not None) else cycle
    strafe_cfg = STRAFE_CLASS_CONFIG.get(fname, DEFAULT_STRAFE_CONFIG)
    n_samples = len(src_cycle["hip_dy_norm"]) - 1
    times = [target_dur * (k / n_samples) for k in range(n_samples + 1)]
    sym_curves = build_symmetric_strafe_curves(src_cycle, strafe_cfg) if is_strafe else None

    root_idx = resolve_bone(skel, ["root"])
    pelvis_idx = resolve_bone(skel, ["pelvis"])
    spine_idx = resolve_bone(skel, ["spine"])
    thigh_l = resolve_bone(skel, ["thigh.L", "thigh_L"])
    shin_l = resolve_bone(skel, ["shin.L", "shin_L"])
    foot_l = resolve_bone(skel, ["foot.L", "foot_L"])
    toe_l = resolve_bone(skel, ["toe.L", "toe_L"])
    thigh_r = resolve_bone(skel, ["thigh.R", "thigh_R"])
    shin_r = resolve_bone(skel, ["shin.R", "shin_R"])
    foot_r = resolve_bone(skel, ["foot.R", "foot_R"])
    toe_r = resolve_bone(skel, ["toe.R", "toe_R"])
    kneepad_l = resolve_bone(skel, ["kneepad_L", "kneepad.L"])
    kneepad_r = resolve_bone(skel, ["kneepad_R", "kneepad.R"])
    prop_grip_idx = resolve_bone(skel, ["prop.grip", "propgrip"])

    coat_front_l = resolve_bone(skel, ["coat_front_L"])
    coat_front_r = resolve_bone(skel, ["coat_front_R"])
    coat_back_l = resolve_bone(skel, ["coat_back_L"])
    coat_back_r = resolve_bone(skel, ["coat_back_R"])
    coat_hip_l = resolve_bone(skel, ["coat_hip_L"])
    coat_hip_r = resolve_bone(skel, ["coat_hip_R"])
    apron_idx = resolve_bone(skel, ["apron"])

    leg_len = float(
        np.linalg.norm(skel["rest_wp"][thigh_l] - skel["rest_wp"][shin_l])
        + np.linalg.norm(skel["rest_wp"][shin_l] - skel["rest_wp"][foot_l])
    )
    rest_foot_y = min(float(skel["rest_wp"][foot_l][1]), float(skel["rest_wp"][foot_r][1]))
    foot_fix_l = np.eye(3, dtype=np.float64)
    foot_fix_r = np.eye(3, dtype=np.float64)
    if foot_l >= 0 and toe_l >= 0:
        vl = skel["rest_wp"][toe_l] - skel["rest_wp"][foot_l]
        ry_l = math.degrees(math.atan2(vl[0], vl[2]))
        if ry_l > 20.0:
            foot_fix_l = euler_xyz_mat3(0.0, -(ry_l - 12.0), 0.0)
    if foot_r >= 0 and toe_r >= 0:
        vr = skel["rest_wp"][toe_r] - skel["rest_wp"][foot_r]
        ry_r = math.degrees(math.atan2(vr[0], vr[2]))
        if ry_r < -20.0:
            foot_fix_r = euler_xyz_mat3(0.0, -(ry_r + 12.0), 0.0)
    lf_base_deg = float(np.percentile([hinge_x_deg(m) for m in cycle["rot"]["LeftFoot"]], 15.0))
    rf_base_deg = float(np.percentile([hinge_x_deg(m) for m in cycle["rot"]["RightFoot"]], 15.0))

    base_idle_t, base_idle_q = sample_clip_at_u(gltf, bin_data, skel, "idle", 0.0)
    idle_wr, _ = skel["fk"](base_idle_t, base_idle_q)

    lower_set = {
        idx for idx in [pelvis_idx, thigh_l, shin_l, foot_l, toe_l, thigh_r, shin_r, foot_r, toe_r,
                        kneepad_l, kneepad_r,
                        coat_front_l, coat_front_r, coat_back_l, coat_back_r, coat_hip_l, coat_hip_r, apron_idx]
        if idx >= 0
    }

    animated_nodes = set(lower_set)
    if spine_idx >= 0:
        animated_nodes.add(spine_idx)
    if prop_grip_idx >= 0:
        animated_nodes.add(prop_grip_idx)

    idle_anim = next((a for a in gltf.get("animations", []) if a.get("name") == "idle"), None)
    if idle_anim:
        for ch in idle_anim["channels"]:
            animated_nodes.add(ch["target"]["node"])

    tracks_t = {}
    tracks_q = {idx: [] for idx in animated_nodes}
    if pelvis_idx >= 0:
        tracks_t[pelvis_idx] = []
    if prop_grip_idx >= 0:
        tracks_t[prop_grip_idx] = []

    for k in range(n_samples + 1):
        u = k / n_samples
        src_k = (k + int(n_samples * 0.35)) % n_samples if clip_name == "run_back" else k
        lt = [t.copy() for t in base_idle_t]
        lq = [q.copy() for q in base_idle_q]

        if is_strafe:
            sign = 1.0 if clip_name == "run_left" else -1.0
            yaw_deg = strafe_cfg["yaw_deg"]
            kl = k % sym_curves["n"]
            kr = (k + sym_curves["half"]) % sym_curves["n"]
            th_l_deg = float(sym_curves["th"][kl])
            th_r_deg = float(sym_curves["th"][kr])
            sh_l_deg = float(sym_curves["sh"][kl])
            sh_r_deg = float(sym_curves["sh"][kr])
            ft_l_deg = float(sym_curves["ft"][kl])
            ft_r_deg = float(sym_curves["ft"][kr])

            cross_u = 0.50 if clip_name == "run_left" else 0.0
            outer_u = 0.0 if clip_name == "run_left" else 0.50
            du_cross = min(abs(u - cross_u), 1.0 - abs(u - cross_u))
            du_outer = min(abs(u - outer_u), 1.0 - abs(u - outer_u))
            w_cross = math.exp(-(du_cross / 0.15) ** 2)
            w_outer = math.exp(-(du_outer / 0.15) ** 2)
            cross_reach = strafe_cfg["cross_reach"]
            cross_trail = strafe_cfg["cross_trail"]
            outer_trim = strafe_cfg["outer_trim"]
            if clip_name == "run_left":
                th_r_deg = min(strafe_cfg["thigh_cap"] + 4.0, th_r_deg + cross_reach * w_cross)
                th_l_deg = max(-strafe_cfg["thigh_cap"] * 0.86, th_l_deg - cross_trail * w_cross)
                th_l_deg = th_l_deg - outer_trim * w_outer
                th_r_deg = th_r_deg + (outer_trim * 0.5) * w_outer
                sh_r_deg = max(-6.0, sh_r_deg - 6.0 * w_cross)
                sh_l_deg = min(strafe_cfg["shin_cap"], sh_l_deg + 5.0 * w_cross)
            else:
                th_l_deg = min(strafe_cfg["thigh_cap"] + 4.0, th_l_deg + cross_reach * w_cross)
                th_r_deg = max(-strafe_cfg["thigh_cap"] * 0.86, th_r_deg - cross_trail * w_cross)
                th_r_deg = th_r_deg - outer_trim * w_outer
                th_l_deg = th_l_deg + (outer_trim * 0.5) * w_outer
                sh_l_deg = max(-6.0, sh_l_deg - 6.0 * w_cross)
                sh_r_deg = min(strafe_cfg["shin_cap"], sh_r_deg + 5.0 * w_cross)

            hip_yaw_osc = max(
                -strafe_cfg["hip_yaw_amp"],
                min(strafe_cfg["hip_yaw_amp"], (th_r_deg - th_l_deg) * 0.08),
            )
            pelvis_roll_osc = (th_l_deg - th_r_deg) * 0.04
            r_hips = euler_xyz_mat3(
                strafe_cfg["pelvis_pitch"],
                sign * yaw_deg + hip_yaw_osc,
                sign * strafe_cfg["pelvis_roll"] + pelvis_roll_osc,
            )
            r_spine_bvh = damp_y_twist_mat3(scale_rot_mat3(src_cycle["rot"]["Spine"][src_k], 0.08), 0.0, 0.0, 2.5)

            spread = strafe_cfg["stance_spread"]
            toe_out = strafe_cfg["toe_out"]
            leg_yaw_deg = yaw_deg + strafe_cfg["leg_yaw_extra"] + strafe_cfg["cross_yaw_extra"] * w_cross
            strafe_yaw = euler_xyz_mat3(0.0, sign * leg_yaw_deg + hip_yaw_osc * 0.30, 0.0)

            r_thigh_l = euler_xyz_mat3(-th_l_deg, 0.0, spread)
            r_thigh_r = euler_xyz_mat3(-th_r_deg, 0.0, -spread)
            r_shin_l = euler_xyz_mat3(sh_l_deg, 0.0, spread * 0.35)
            r_shin_r = euler_xyz_mat3(sh_r_deg, 0.0, -spread * 0.35)
            r_foot_l = euler_xyz_mat3(ft_l_deg, toe_out, -spread * 0.25) @ foot_fix_l
            r_foot_r = euler_xyz_mat3(ft_r_deg, -toe_out, spread * 0.25) @ foot_fix_r
            deltas = {
                pelvis_idx: r_hips,
                thigh_l: strafe_yaw @ r_thigh_l,
                shin_l: strafe_yaw @ r_shin_l,
                foot_l: strafe_yaw @ r_foot_l,
                thigh_r: strafe_yaw @ r_thigh_r,
                shin_r: strafe_yaw @ r_shin_r,
                foot_r: strafe_yaw @ r_foot_r,
            }
        else:
            r_hips = scale_rot_mat3(cycle["rot"]["Hips"][src_k], 0.72)
            if clip_name == "run_fwd":
                r_hips = euler_xyz_mat3(14.0, 0.0, 0.0) @ r_hips
            elif clip_name == "run_back":
                r_hips = euler_xyz_mat3(-14.0, 0.0, 0.0) @ r_hips
            r_spine_bvh = scale_rot_mat3(cycle["rot"]["Spine"][src_k], 0.25)
            if clip_name == "run_fwd":
                thigh_scale = 1.16
                thigh_cap = 58.0
                shin_scale = 0.88
            else:
                thigh_scale = 1.08
                thigh_cap = 54.0
                shin_scale = 0.86
            strafe_yaw = np.eye(3, dtype=np.float64)
            shin_cap = 46.0 if clip_name == "run_back" else 58.0
            r_shin_l = hinge_x_mat3(scale_rot_mat3(cycle["rot"]["LeftLeg"][src_k], shin_scale), 0.0, shin_cap)
            r_shin_r = hinge_x_mat3(scale_rot_mat3(cycle["rot"]["RightLeg"][src_k], shin_scale), 0.0, shin_cap)
            foot_min, foot_max = (-6.0, 16.0)
            lf_deg = max(foot_min, min(foot_max, (hinge_x_deg(cycle["rot"]["LeftFoot"][src_k]) - lf_base_deg) * 0.55))
            rf_deg = max(foot_min, min(foot_max, (hinge_x_deg(cycle["rot"]["RightFoot"][src_k]) - rf_base_deg) * 0.55))
            r_foot_l = axis_angle_mat3((1.0, 0.0, 0.0), math.radians(lf_deg)) @ foot_fix_l
            r_foot_r = axis_angle_mat3((1.0, 0.0, 0.0), math.radians(rf_deg)) @ foot_fix_r
            deltas = {
                pelvis_idx: r_hips,
                thigh_l: damp_y_twist_mat3(scale_rot_mat3(cycle["rot"]["LeftUpLeg"][src_k], thigh_scale), 0.12, 5.0, thigh_cap),
                shin_l: r_shin_l,
                foot_l: r_foot_l,
                thigh_r: damp_y_twist_mat3(scale_rot_mat3(cycle["rot"]["RightUpLeg"][src_k], thigh_scale), 0.12, 5.0, thigh_cap),
                shin_r: r_shin_r,
                foot_r: r_foot_r,
            }

        if kneepad_l >= 0:
            deltas[kneepad_l] = quat_to_mat3(slerp(mat3_to_quat(deltas[thigh_l]), mat3_to_quat(deltas[shin_l]), 0.45))
        if kneepad_r >= 0:
            deltas[kneepad_r] = quat_to_mat3(slerp(mat3_to_quat(deltas[thigh_r]), mat3_to_quat(deltas[shin_r]), 0.45))
        if toe_l >= 0:
            deltas[toe_l] = deltas[foot_l]
        if toe_r >= 0:
            deltas[toe_r] = deltas[foot_r]

        targets = {}
        if spine_idx >= 0:
            if is_strafe:
                targets[spine_idx] = euler_xyz_mat3(2.0, 0.0, 0.0) @ r_spine_bvh @ idle_wr[spine_idx]
            else:
                spine_lean = 12.0 if clip_name == "run_fwd" else (-12.0 if clip_name == "run_back" else 0.0)
                targets[spine_idx] = euler_xyz_mat3(spine_lean, 0.0, 0.0) @ r_spine_bvh @ idle_wr[spine_idx]

        if is_strafe:
            sign = 1.0 if clip_name == "run_left" else -1.0
            kl = k % sym_curves["n"]
            dy_hu = float(sym_curves["dy"][kl]) * leg_len * 0.90 - leg_len * 0.05
            dx_hu = sign * strafe_cfg["hip_sway"] + math.sin(2.0 * math.pi * u) * strafe_cfg["sway_amp"]
        else:
            dy_hu = cycle["hip_dy_norm"][src_k] * leg_len * 0.85 - leg_len * 0.045
            dx_hu = 0.0
        p_parent = skel["parents"][pelvis_idx]
        p_parent_wr = skel["rest_wr"][p_parent] if p_parent >= 0 else np.eye(3, dtype=np.float64)
        lt[pelvis_idx] = skel["rest_t"][pelvis_idx] + p_parent_wr.T @ np.array([dx_hu, dy_hu, 0.0])

        out_q, wr, wp = solve_world_override(skel, lt, lq, deltas, targets)

        if skin_data is not None:
            ys = eval_skinned_ys(skin_data, wr, wp)
            low_y = float(np.min(ys))
            target_sole_y = 0.08 if is_strafe else 0.20
            ground_fix = target_sole_y - low_y
            if is_strafe:
                dy_shift = max(-12.0, min(12.0, ground_fix))
            else:
                dy_shift = max(-6.0, min(10.0, ground_fix * 0.92))
            if abs(dy_shift) > 0.05:
                dy_total = dy_hu + dy_shift
                lt[pelvis_idx] = skel["rest_t"][pelvis_idx] + p_parent_wr.T @ np.array([dx_hu, dy_total, 0.0])
                out_q, wr, wp = solve_world_override(skel, lt, lq, deltas, targets)
            else:
                dy_total = dy_hu
        else:
            min_y = min(float(wp[foot_l][1]), float(wp[foot_r][1]))
            if toe_l >= 0 and toe_r >= 0:
                min_y = min(min_y, float(wp[toe_l][1]), float(wp[toe_r][1]))
            ground_fix = rest_foot_y - min_y
            if abs(ground_fix) > 0.05:
                dy_total = dy_hu + max(-4.0, min(8.0, ground_fix * 0.85))
                lt[pelvis_idx] = skel["rest_t"][pelvis_idx] + p_parent_wr.T @ np.array([dx_hu, dy_total, 0.0])
                out_q, wr, wp = solve_world_override(skel, lt, lq, deltas, targets)
            else:
                dy_total = dy_hu

        if coat_front_l >= 0 or coat_front_r >= 0 or coat_hip_l >= 0 or apron_idx >= 0:
            tl_vec = strafe_yaw.T @ (wp[shin_l] - wp[thigh_l]) if is_strafe else (wp[shin_l] - wp[thigh_l])
            tr_vec = strafe_yaw.T @ (wp[shin_r] - wp[thigh_r]) if is_strafe else (wp[shin_r] - wp[thigh_r])
            tl_fwd = float(tl_vec[2])
            tr_fwd = float(tr_vec[2])
            tl_out = max(0.0, float(tl_vec[0]))
            tr_out = max(0.0, float(-tr_vec[0]))
            if coat_front_l >= 0:
                deg_x = -max(0.0, tl_fwd) * 1.6 - 15.0
                deg_z = 11.0 + tl_out * 1.1
                deltas[coat_front_l] = strafe_yaw @ euler_xyz_mat3(deg_x, 0.0, deg_z)
            if coat_front_r >= 0:
                deg_x = -max(0.0, tr_fwd) * 1.6 - 15.0
                deg_z = -11.0 - tr_out * 1.1
                deltas[coat_front_r] = strafe_yaw @ euler_xyz_mat3(deg_x, 0.0, deg_z)
            if coat_hip_l >= 0:
                deg_x = -max(0.0, tl_fwd) * 1.3 - 12.0
                deltas[coat_hip_l] = strafe_yaw @ euler_xyz_mat3(deg_x, 0.0, 11.0 + tl_out * 1.1)
            if coat_hip_r >= 0:
                deg_x = -max(0.0, tr_fwd) * 1.3 - 12.0
                deltas[coat_hip_r] = strafe_yaw @ euler_xyz_mat3(deg_x, 0.0, -11.0 - tr_out * 1.1)
            if coat_back_l >= 0 or coat_back_r >= 0:
                back_kick = max(0.0, -tl_fwd, -tr_fwd) * 1.0 + 8.0
                if coat_back_l >= 0:
                    deltas[coat_back_l] = strafe_yaw @ euler_xyz_mat3(back_kick, 0.0, 4.0)
                if coat_back_r >= 0:
                    deltas[coat_back_r] = strafe_yaw @ euler_xyz_mat3(back_kick, 0.0, -4.0)
            if apron_idx >= 0:
                deg = -max(0.0, tl_fwd, tr_fwd) * 1.6 - 6.0
                deltas[apron_idx] = strafe_yaw @ euler_xyz_mat3(deg, 0.0, 0.0)
            out_q, wr, wp = solve_world_override(skel, lt, lq, deltas, targets)

        if prop_grip_idx >= 0:
            gp_parent = skel["parents"][prop_grip_idx]
            gp_wr = wr[gp_parent] if gp_parent >= 0 else np.eye(3, dtype=np.float64)
            pg_dx = dx_hu * 0.85 if is_strafe else 0.0
            lt[prop_grip_idx] = base_idle_t[prop_grip_idx] + gp_wr.T @ np.array([pg_dx, dy_total * 0.72, 0.0])
            tracks_t[prop_grip_idx].append(lt[prop_grip_idx].copy())

        if pelvis_idx >= 0:
            tracks_t[pelvis_idx].append(lt[pelvis_idx].copy())

        for idx in animated_nodes:
            tracks_q[idx].append(out_q[idx].copy())

    for idx in tracks_q:
        tracks_q[idx][-1] = tracks_q[idx][0].copy()
    for idx in tracks_t:
        tracks_t[idx][-1] = tracks_t[idx][0].copy()

    append_animation_clip(gltf, bin_data, clip_name, times, tracks_t, tracks_q)


def extract_skin_eval_data(gltf, bin_data):
    skins = gltf.get("skins", [])
    if not skins:
        return None
    skin = skins[0]
    joints = skin["joints"]
    nodes = gltf.get("nodes", [])
    ignore_js = {
        k for k, ni in enumerate(joints)
        if any(tok in nodes[ni].get("name", "").lower() for tok in ("emitter_", "weapon_", "prop.", "feed_"))
    }
    ibm = read_accessor(gltf, bin_data, skin["inverseBindMatrices"]).reshape(-1, 4, 4)
    ibm = np.transpose(ibm, (0, 2, 1))
    pos_list = []
    j_list = []
    w_list = []
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs or "JOINTS_0" not in attrs or "WEIGHTS_0" not in attrs:
                continue
            pos = read_accessor(gltf, bin_data, attrs["POSITION"])
            j0 = read_accessor(gltf, bin_data, attrs["JOINTS_0"]).astype(np.int32)
            w_acc = gltf["accessors"][attrs["WEIGHTS_0"]]
            w0 = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])
            if w_acc["componentType"] == 5121:
                w0 = w0 / 255.0
            elif w_acc["componentType"] == 5123:
                w0 = w0 / 65535.0
            if ignore_js:
                keep = np.ones(len(pos), dtype=bool)
                for k in range(4):
                    for ij in ignore_js:
                        keep &= ~((j0[:, k] == ij) & (w0[:, k] > 0.25))
                pos, j0, w0 = pos[keep], j0[keep], w0[keep]
            if len(pos) == 0:
                continue
            step = max(1, len(pos) // 2500)
            pos_list.append(pos[::step])
            j_list.append(j0[::step])
            w_list.append(w0[::step])
    if not pos_list:
        return None
    all_pos = np.vstack(pos_list)
    all_pos4 = np.hstack([all_pos, np.ones((len(all_pos), 1), dtype=np.float64)])
    return {
        "joints": joints,
        "ibm": ibm,
        "pos4": all_pos4,
        "j0": np.vstack(j_list),
        "w0": np.vstack(w_list),
    }


def eval_skinned_ys(skin_data, wr, wp):
    joints = skin_data["joints"]
    ibm = skin_data["ibm"]
    n_j = len(joints)
    jrows = np.empty((n_j, 4), dtype=np.float64)
    for k, node_idx in enumerate(joints):
        m = np.eye(4, dtype=np.float64)
        m[:3, :3] = wr[node_idx]
        m[:3, 3] = wp[node_idx]
        jrows[k] = (m @ ibm[k])[1, :]
    pos4 = skin_data["pos4"]
    j0 = skin_data["j0"]
    w0 = skin_data["w0"]
    ys = np.zeros(len(pos4), dtype=np.float64)
    for k in range(4):
        ys += w0[:, k] * np.einsum("ij,ij->i", jrows[j0[:, k]], pos4)
    return ys


def smooth_scout_knees(gltf, bin_data, skel):
    skins = gltf.get("skins", [])
    if not skins:
        return
    joints = skins[0]["joints"]
    nodes = gltf.get("nodes", [])
    j_by_name = {nodes[ni].get("name", ""): k for k, ni in enumerate(joints)}
    pelvis_j = j_by_name.get("pelvis")
    tl_j = j_by_name.get("thigh_L", j_by_name.get("thigh.L"))
    tr_j = j_by_name.get("thigh_R", j_by_name.get("thigh.R"))
    pairs = []
    for side in ("L", "R"):
        tj = j_by_name.get(f"thigh_{side}", j_by_name.get(f"thigh.{side}"))
        sj = j_by_name.get(f"shin_{side}", j_by_name.get(f"shin.{side}"))
        s_node = resolve_bone(skel, [f"shin_{side}", f"shin.{side}"])
        if tj is not None and sj is not None and s_node >= 0:
            pairs.append((tj, sj, float(skel["rest_wp"][s_node][1])))
    if not pairs:
        return
    skip_js = {
        k for name, k in j_by_name.items()
        if any(tok in name.lower() for tok in ("shorts", "pelvis", "coat", "apron", "satchel", "foot", "toe"))
    }
    band = 5.2
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs or "JOINTS_0" not in attrs or "WEIGHTS_0" not in attrs:
                continue
            pos = read_accessor(gltf, bin_data, attrs["POSITION"])
            j0 = read_accessor(gltf, bin_data, attrs["JOINTS_0"]).astype(np.int32)
            w_acc = gltf["accessors"][attrs["WEIGHTS_0"]]
            w0 = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])
            if w_acc["componentType"] == 5121:
                w0 = w0 / 255.0
            elif w_acc["componentType"] == 5123:
                w0 = w0 / 65535.0
            n_verts = len(pos)
            n_j = len(joints)
            dense = np.zeros((n_verts, n_j), dtype=np.float32)
            for k in range(4):
                dense[np.arange(n_verts), j0[:, k]] += w0[:, k].astype(np.float32)
            changed = False
            if pelvis_j is not None and tl_j is not None and tr_j is not None:
                for v in range(n_verts):
                    ax = abs(float(pos[v, 0]))
                    y = float(pos[v, 1])
                    z = float(pos[v, 2])
                    if ax < 2.2 and 32.0 < y < 40.5 and z > -1.0:
                        leg_w = float(dense[v, tl_j] + dense[v, tr_j])
                        if leg_w > 0.05:
                            alpha = 0.85 * (1.0 - ax / 2.2)
                            shift_w = leg_w * alpha
                            dense[v, pelvis_j] += shift_w
                            scale_l = 1.0 - alpha
                            dense[v, tl_j] *= scale_l
                            dense[v, tr_j] *= scale_l
                            changed = True
            for tj, sj, ky in pairs:
                for v in range(n_verts):
                    y = float(pos[v, 1])
                    if abs(y - ky) > band:
                        continue
                    if any(dense[v, sk] > 0.01 for sk in skip_js):
                        continue
                    leg_w = float(dense[v, tj] + dense[v, sj])
                    if leg_w < 0.85:
                        continue
                    t = (y - (ky - band)) / (2.0 * band)
                    t = max(0.0, min(1.0, t))
                    w_thigh = (t * t * (3.0 - 2.0 * t)) * leg_w
                    dense[v, tj] = w_thigh
                    dense[v, sj] = leg_w - w_thigh
                    changed = True
            if changed:
                out_j = np.zeros((n_verts, 4), dtype=np.uint16)
                out_w = np.zeros((n_verts, 4), dtype=np.float32)
                for v in range(n_verts):
                    row = dense[v]
                    top4 = np.argpartition(row, -4)[-4:]
                    top4 = top4[np.argsort(-row[top4])]
                    ws = row[top4].copy()
                    s = float(np.sum(ws))
                    if s > 1e-6:
                        ws /= s
                    else:
                        top4 = np.array([0, 0, 0, 0], dtype=np.int32)
                        ws = np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)
                    out_j[v] = top4.astype(np.uint16)
                    out_w[v] = ws.astype(np.float32)
                attrs["WEIGHTS_0"] = append_accessor(gltf, bin_data, out_w, "VEC4")
                while len(bin_data) % 4 != 0:
                    bin_data.append(0)
                raw_j = np.ascontiguousarray(out_j, dtype=np.uint16).tobytes()
                off_j = len(bin_data)
                bin_data.extend(raw_j)
                bv_j = len(gltf["bufferViews"])
                gltf["bufferViews"].append({
                    "buffer": 0,
                    "byteOffset": off_j,
                    "byteLength": len(raw_j),
                })
                acc_j = len(gltf["accessors"])
                gltf["accessors"].append({
                    "bufferView": bv_j,
                    "componentType": 5123,
                    "count": int(out_j.shape[0]),
                    "type": "VEC4",
                })
                attrs["JOINTS_0"] = acc_j


def curl_demoman_left_fingers(gltf, bin_data, skel):
    curl_spec = {
        "index_01_L": ((0.0, 0.0, 1.0), 54.0),
        "index_02_L": ((0.0, 0.0, 1.0), 34.0),
        "index_03_L": ((0.0, 0.0, 1.0), 22.0),
        "middle_01_L": ((0.0, 0.0, 1.0), 56.0),
        "middle_02_L": ((0.0, 0.0, 1.0), 36.0),
        "middle_03_L": ((0.0, 0.0, 1.0), 22.0),
        "ring_01_L": ((0.0, 0.0, 1.0), 56.0),
        "ring_02_L": ((0.0, 0.0, 1.0), 36.0),
        "ring_03_L": ((0.0, 0.0, 1.0), 22.0),
        "little_01_L": ((0.0, 0.0, 1.0), 48.0),
        "little_02_L": ((0.0, 0.0, 1.0), 32.0),
        "little_03_L": ((0.0, 0.0, 1.0), 20.0),
        "thumb_01_L": ((1.0, 0.0, 0.0), -26.0),
        "thumb_02_L": ((1.0, 0.0, 0.0), -18.0),
        "thumb_03_L": ((1.0, 0.0, 0.0), -12.0),
    }
    targets = {}
    for name, (axis, deg) in curl_spec.items():
        idx = resolve_bone(skel, [name])
        if idx >= 0:
            targets[idx] = mat3_to_quat(axis_angle_mat3(axis, math.radians(deg)))
            skel["rest_q"][idx] = quat_mul(skel["rest_q"][idx], targets[idx])
            gltf["nodes"][idx]["rotation"] = [float(v) for v in skel["rest_q"][idx]]
    if not targets:
        return
    for clip_name in ("idle", "fire_recoil"):
        anim = next((a for a in gltf.get("animations", []) if a.get("name") == clip_name), None)
        if anim is None:
            continue
        ch_map = {(ch["target"]["node"], ch["target"]["path"]): ch for ch in anim["channels"]}
        for node_idx, q_delta in targets.items():
            if (node_idx, "rotation") not in ch_map:
                continue
            smp = anim["samplers"][ch_map[(node_idx, "rotation")]["sampler"]]
            qs = read_accessor(gltf, bin_data, smp["output"])
            out = []
            prev = None
            for q in qs:
                qn = quat_norm(quat_mul(q, q_delta))
                if prev is not None and float(np.dot(prev, qn)) < 0.0:
                    qn = -qn
                out.append(qn)
                prev = qn
            smp["output"] = append_accessor(gltf, bin_data, np.array(out, dtype=np.float32), "VEC4")


def relax_heavy_left_wrist(gltf, bin_data, skel):
    hand_l = resolve_bone(skel, ["hand.L", "hand_L"])
    if hand_l < 0:
        return
    wrist_align = mat3_to_quat(axis_angle_mat3((0.0, 0.0, 1.0), math.radians(6.0)))
    finger_curl = {
        "index.01.L": 22.0,
        "index.02.L": 24.0,
        "middle.01.L": 24.0,
        "middle.02.L": 26.0,
        "ring.01.L": 24.0,
        "ring.02.L": 26.0,
        "little.01.L": 22.0,
        "little.02.L": 24.0,
    }
    finger_q = {}
    for fname_b, deg in finger_curl.items():
        idx = resolve_bone(skel, [fname_b])
        if idx >= 0:
            dq = mat3_to_quat(axis_angle_mat3((0.0, 0.0, 1.0), math.radians(deg)))
            finger_q[idx] = dq
            skel["rest_q"][idx] = quat_mul(skel["rest_q"][idx], dq)
            gltf["nodes"][idx]["rotation"] = [float(v) for v in skel["rest_q"][idx]]
    for clip_name in ("idle", "fire_recoil"):
        anim = next((a for a in gltf.get("animations", []) if a.get("name") == clip_name), None)
        if anim is None:
            continue
        ch_map = {(ch["target"]["node"], ch["target"]["path"]): ch for ch in anim["channels"]}
        if (hand_l, "rotation") in ch_map:
            smp = anim["samplers"][ch_map[(hand_l, "rotation")]["sampler"]]
            qs = read_accessor(gltf, bin_data, smp["output"])
            out = []
            prev = None
            for q in qs:
                qn = quat_norm(quat_mul(slerp(q, skel["rest_q"][hand_l], 0.55), wrist_align))
                if prev is not None and float(np.dot(prev, qn)) < 0.0:
                    qn = -qn
                out.append(qn)
                prev = qn
            smp["output"] = append_accessor(gltf, bin_data, np.array(out, dtype=np.float32), "VEC4")
        for f_idx, dq in finger_q.items():
            if (f_idx, "rotation") in ch_map:
                smp = anim["samplers"][ch_map[(f_idx, "rotation")]["sampler"]]
                qs = read_accessor(gltf, bin_data, smp["output"])
                out = []
                prev = None
                for q in qs:
                    qn = quat_norm(quat_mul(q, dq))
                    if prev is not None and float(np.dot(prev, qn)) < 0.0:
                        qn = -qn
                    out.append(qn)
                    prev = qn
                smp["output"] = append_accessor(gltf, bin_data, np.array(out, dtype=np.float32), "VEC4")


def fix_medic_coat_seam(gltf, bin_data):
    mats = gltf.get("materials", [])
    skins = gltf.get("skins", [])
    nodes = gltf.get("nodes", [])
    coat_js = set()
    if skins:
        for k, ni in enumerate(skins[0]["joints"]):
            if "coat" in nodes[ni].get("name", "").lower():
                coat_js.add(k)
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mat_idx = prim.get("material", -1)
            mat_name = mats[mat_idx].get("name", "") if 0 <= mat_idx < len(mats) else ""
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs:
                continue
            if mat_name == "Mat_ActorHead" and "indices" in prim:
                pos = read_accessor(gltf, bin_data, attrs["POSITION"])
                seam_mask = (np.abs(pos[:, 0]) < 2.0) & (pos[:, 1] > 26.0) & (pos[:, 1] < 38.0) & (pos[:, 2] < -6.0)
                if np.any(seam_mask):
                    idx_acc = gltf["accessors"][prim["indices"]]
                    tris = read_accessor(gltf, bin_data, prim["indices"]).astype(np.int32).reshape(-1, 3)
                    keep = ~np.any(seam_mask[tris], axis=1)
                    if not np.all(keep):
                        kept = tris[keep].reshape(-1)
                        comp = idx_acc["componentType"]
                        dtype = np.uint16 if comp == 5123 else np.uint32
                        raw = np.ascontiguousarray(kept, dtype=dtype).tobytes()
                        while len(bin_data) % 4 != 0:
                            bin_data.append(0)
                        off = len(bin_data)
                        bin_data.extend(raw)
                        bv_idx = len(gltf["bufferViews"])
                        gltf["bufferViews"].append({"buffer": 0, "byteOffset": off, "byteLength": len(raw)})
                        acc_idx = len(gltf["accessors"])
                        gltf["accessors"].append({
                            "bufferView": bv_idx,
                            "componentType": comp,
                            "count": int(len(kept)),
                            "type": "SCALAR",
                        })
                        prim["indices"] = acc_idx
            elif mat_name == "Mat_ActorBody" and "NORMAL" in attrs and "indices" in prim:
                pos = read_accessor(gltf, bin_data, attrs["POSITION"]).copy()
                nrm = read_accessor(gltf, bin_data, attrs["NORMAL"]).copy()
                idx_acc = gltf["accessors"][prim["indices"]]
                tris = read_accessor(gltf, bin_data, prim["indices"]).astype(np.int32).reshape(-1, 3)

                n_v = len(pos)
                uf = list(range(n_v))

                def uf_find(x):
                    while uf[x] != x:
                        uf[x] = uf[uf[x]]
                        x = uf[x]
                    return x

                for a, b, c in tris:
                    ra, rb, rc = uf_find(int(a)), uf_find(int(b)), uf_find(int(c))
                    uf[rb] = ra
                    uf[rc] = ra

                comp_tris = {}
                for ti, (a, _, _) in enumerate(tris):
                    comp_tris.setdefault(uf_find(int(a)), []).append(ti)

                left_coat_vs = set()
                right_coat_vs = set()
                hem_strip_tis = set()
                for tis in comp_tris.values():
                    vs = np.unique(tris[tis])
                    pv = pos[vs]
                    if len(tis) > 500 and float(pv[:, 1].max()) > 65.0 and float(pv[:, 1].min()) < 30.0:
                        if float(pv[:, 0].max()) > 10.0 and float(pv[:, 0].min()) > -2.0:
                            left_coat_vs.update(vs.tolist())
                        elif float(pv[:, 0].min()) < -10.0 and float(pv[:, 0].max()) < 2.0:
                            right_coat_vs.update(vs.tolist())
                    elif 80 < len(tis) < 200 and 27.0 <= float(pv[:, 1].min()) <= 28.2 and float(pv[:, 1].max()) <= 30.5:
                        hem_strip_tis.update(tis)

                v0, v1, v2 = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
                fn = np.cross(v1 - v0, v2 - v0)
                fn_len = np.linalg.norm(fn, axis=1, keepdims=True)
                fn = fn / np.maximum(fn_len, 1e-8)
                tc = (v0 + v1 + v2) / 3.0
                is_hem_strip = np.zeros(len(tris), dtype=bool)
                if hem_strip_tis:
                    is_hem_strip[list(hem_strip_tis)] = True
                drop_rear_hem_strip = is_hem_strip & (tc[:, 2] < -4.5)
                drop_rear_inner = (
                    (fn[:, 2] > 0.15)
                    & (np.abs(tc[:, 0]) < 12.0)
                    & (tc[:, 1] > 27.6)
                    & (tc[:, 1] < 48.0)
                    & (tc[:, 2] < -5.2)
                )
                drop_front_inner = (
                    (fn[:, 2] < -0.15)
                    & (np.abs(tc[:, 0]) < 11.5)
                    & (tc[:, 1] > 27.6)
                    & (tc[:, 1] < 42.5)
                    & (tc[:, 2] > 2.8)
                )
                keep = ~(drop_rear_inner | drop_front_inner | drop_rear_hem_strip)
                if not np.all(keep):
                    kept = tris[keep].reshape(-1)
                    comp = idx_acc["componentType"]
                    dtype = np.uint16 if comp == 5123 else np.uint32
                    raw = np.ascontiguousarray(kept, dtype=dtype).tobytes()
                    while len(bin_data) % 4 != 0:
                        bin_data.append(0)
                    off = len(bin_data)
                    bin_data.extend(raw)
                    bv_idx = len(gltf["bufferViews"])
                    gltf["bufferViews"].append({"buffer": 0, "byteOffset": off, "byteLength": len(raw)})
                    acc_idx = len(gltf["accessors"])
                    gltf["accessors"].append({
                        "bufferView": bv_idx,
                        "componentType": comp,
                        "count": int(len(kept)),
                        "type": "SCALAR",
                    })
                    prim["indices"] = acc_idx

                pos_changed = False
                nrm_changed = False
                if left_coat_vs and right_coat_vs:
                    coat_mid_ys = []
                    coat_mid_zs = []
                    for vi in (left_coat_vs | right_coat_vs):
                        if 27.5 < pos[vi, 1] < 46.5 and pos[vi, 2] < -6.2 and abs(pos[vi, 0]) < 1.8 and nrm[vi, 2] < -0.2:
                            coat_mid_ys.append(float(pos[vi, 1]))
                            coat_mid_zs.append(float(pos[vi, 2]))
                    if len(coat_mid_ys) >= 4:
                        order = np.argsort(coat_mid_ys)
                        ys_s = np.array(coat_mid_ys, dtype=np.float64)[order]
                        zs_s = np.array(coat_mid_zs, dtype=np.float64)[order]
                        poly = np.polyfit(ys_s, zs_s, 2)
                        for is_left, vset in ((True, left_coat_vs), (False, right_coat_vs)):
                            for vi in vset:
                                x, y, z = float(pos[vi, 0]), float(pos[vi, 1]), float(pos[vi, 2])
                                if not (27.5 < y < 46.5 and z < -6.2):
                                    continue
                                if is_left and x < 0.0:
                                    pos[vi, 0] = 0.0
                                    x = 0.0
                                    pos_changed = True
                                elif (not is_left) and x > 0.0:
                                    pos[vi, 0] = 0.0
                                    x = 0.0
                                    pos_changed = True
                                if y < 35.5 and abs(x) < 0.85:
                                    pos[vi, 0] = 0.0
                                    x = 0.0
                                    pos_changed = True
                                if abs(x) < 4.0:
                                    t_s = smoothstep(1.0 - abs(x) / 4.0)
                                    z_fit = float(np.polyval(poly, y)) - 0.06
                                    pos[vi, 2] = (1.0 - t_s * 0.85) * z + (t_s * 0.85) * z_fit
                                    pos_changed = True
                                    if abs(x) < 1.8 and nrm[vi, 2] < 0.0:
                                        nn = np.array([0.0, 0.14, -0.99], dtype=np.float32)
                                        nb = smoothstep(1.0 - abs(x) / 1.8)
                                        vn = (1.0 - nb) * nrm[vi] + nb * nn
                                        vn_l = float(np.linalg.norm(vn))
                                        if vn_l > 1e-6:
                                            nrm[vi] = vn / vn_l
                                            nrm_changed = True
                if "JOINTS_0" in attrs and "WEIGHTS_0" in attrs and coat_js:
                    j0 = read_accessor(gltf, bin_data, attrs["JOINTS_0"]).astype(np.int32)
                    w_acc = gltf["accessors"][attrs["WEIGHTS_0"]]
                    w0 = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])
                    if w_acc["componentType"] == 5121:
                        w0 = w0 / 255.0
                    elif w_acc["componentType"] == 5123:
                        w0 = w0 / 65535.0
                    has_coat = np.zeros(len(pos), dtype=bool)
                    for cj in coat_js:
                        has_coat |= np.any((j0 == cj) & (w0 > 0.05), axis=1)
                    front_clear = has_coat & (pos[:, 2] > 2.5) & (pos[:, 1] > 27.5) & (pos[:, 1] < 41.5)
                    if np.any(front_clear):
                        t_y = np.clip((41.5 - pos[front_clear, 1]) / 13.5, 0.0, 1.0)
                        pos[front_clear, 2] += 0.70 * t_y
                        pos_changed = True
                if pos_changed:
                    attrs["POSITION"] = append_accessor(gltf, bin_data, pos, "VEC3")
                if nrm_changed:
                    attrs["NORMAL"] = append_accessor(gltf, bin_data, nrm, "VEC3")


def flatten_heavy_boot_soles(gltf, bin_data):
    skins = gltf.get("skins", [])
    joints = skins[0]["joints"] if skins else []
    nodes = gltf.get("nodes", [])
    j_by_name = {nodes[ni].get("name", ""): k for k, ni in enumerate(joints)}
    pelvis_j = j_by_name.get("pelvis")
    tl_j = j_by_name.get("thigh.L", j_by_name.get("thigh_L"))
    tr_j = j_by_name.get("thigh.R", j_by_name.get("thigh_R"))
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs or "NORMAL" not in attrs:
                continue
            pos = read_accessor(gltf, bin_data, attrs["POSITION"]).copy()
            nrm = read_accessor(gltf, bin_data, attrs["NORMAL"]).copy()
            pos_changed = False
            sole_mask = (pos[:, 1] < 1.35) & (nrm[:, 1] < -0.45)
            if np.any(sole_mask):
                sole_y = float(np.median(pos[sole_mask, 1]))
                pos[sole_mask, 1] = sole_y
                nrm[sole_mask, 0] = 0.0
                nrm[sole_mask, 1] = -1.0
                nrm[sole_mask, 2] = 0.0
                pos_changed = True
            hem_mask = (pos[:, 1] > 32.5) & (pos[:, 1] < 40.5) & (pos[:, 2] > 5.8) & (np.abs(pos[:, 0]) < 11.5)
            if np.any(hem_mask):
                pos[hem_mask, 2] += 0.45
                pos_changed = True
            if pos_changed:
                attrs["POSITION"] = append_accessor(gltf, bin_data, pos, "VEC3")
                attrs["NORMAL"] = append_accessor(gltf, bin_data, nrm, "VEC3")
            if pelvis_j is not None and tl_j is not None and tr_j is not None and "JOINTS_0" in attrs and "WEIGHTS_0" in attrs:
                j0 = read_accessor(gltf, bin_data, attrs["JOINTS_0"]).astype(np.int32)
                w_acc = gltf["accessors"][attrs["WEIGHTS_0"]]
                w0 = read_accessor(gltf, bin_data, attrs["WEIGHTS_0"])
                if w_acc["componentType"] == 5121:
                    w0 = w0 / 255.0
                elif w_acc["componentType"] == 5123:
                    w0 = w0 / 65535.0
                n_verts = len(pos)
                n_j = len(joints)
                dense = np.zeros((n_verts, n_j), dtype=np.float32)
                for k in range(4):
                    dense[np.arange(n_verts), j0[:, k]] += w0[:, k].astype(np.float32)
                w_changed = False
                for v in np.where((pos[:, 1] > 32.5) & (pos[:, 1] < 41.5) & (pos[:, 2] > 5.2) & (np.abs(pos[:, 0]) < 12.0))[0]:
                    tw = float(dense[v, tl_j] + dense[v, tr_j])
                    if tw > 0.02 and dense[v, pelvis_j] > 0.05:
                        dense[v, pelvis_j] += tw * 0.75
                        dense[v, tl_j] *= 0.25
                        dense[v, tr_j] *= 0.25
                        w_changed = True
                if w_changed:
                    out_j = np.zeros((n_verts, 4), dtype=np.uint16)
                    out_w = np.zeros((n_verts, 4), dtype=np.float32)
                    for v in range(n_verts):
                        row = dense[v]
                        top4 = np.argpartition(row, -4)[-4:]
                        top4 = top4[np.argsort(-row[top4])]
                        ws = row[top4].copy()
                        s = float(np.sum(ws))
                        if s > 1e-6:
                            ws /= s
                        else:
                            top4 = np.array([0, 0, 0, 0], dtype=np.int32)
                            ws = np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)
                        out_j[v] = top4.astype(np.uint16)
                        out_w[v] = ws.astype(np.float32)
                    attrs["WEIGHTS_0"] = append_accessor(gltf, bin_data, out_w, "VEC4")
                    while len(bin_data) % 4 != 0:
                        bin_data.append(0)
                    raw_j = np.ascontiguousarray(out_j, dtype=np.uint16).tobytes()
                    off_j = len(bin_data)
                    bin_data.extend(raw_j)
                    bv_j = len(gltf["bufferViews"])
                    gltf["bufferViews"].append({"buffer": 0, "byteOffset": off_j, "byteLength": len(raw_j)})
                    acc_j = len(gltf["accessors"])
                    gltf["accessors"].append({"bufferView": bv_j, "componentType": 5123, "count": int(out_j.shape[0]), "type": "VEC4"})
                    attrs["JOINTS_0"] = acc_j


def relax_scout_right_wrist(gltf, bin_data, skel):
    ua_r = resolve_bone(skel, ["upper_arm_R", "upper_arm.R"])
    fa_r = resolve_bone(skel, ["forearm_R", "forearm.R"])
    hand_r = resolve_bone(skel, ["hand_R", "hand.R"])
    hand_l = resolve_bone(skel, ["hand_L", "hand.L"])
    weap_r = resolve_bone(skel, ["weapon_R"])
    if weap_r >= 0:
        wnode = gltf["nodes"][weap_r]
        base_wt = np.array(wnode.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64)
        new_wt = base_wt + np.array([-0.03, -1.17, 0.86], dtype=np.float64)
        wnode["translation"] = [float(v) for v in new_wt]
        skel["rest_t"][weap_r] = new_wt.copy()
    finger_spec = {
        "index_1_R": ((1.0, 0.0, 0.0), -18.0),
        "index_2_R": ((1.0, 0.0, 0.0), 32.0),
        "index_3_R": ((1.0, 0.0, 0.0), 38.0),
        "middle_1_R": ((1.0, 0.0, 0.0), -10.0),
        "middle_2_R": ((1.0, 0.0, 0.0), 38.0),
        "middle_3_R": ((1.0, 0.0, 0.0), 34.0),
        "ring_1_R": ((1.0, 0.0, 0.0), -8.0),
        "ring_2_R": ((1.0, 0.0, 0.0), 42.0),
        "ring_3_R": ((1.0, 0.0, 0.0), 36.0),
        "little_1_R": ((1.0, 0.0, 0.0), -6.0),
        "little_2_R": ((1.0, 0.0, 0.0), 44.0),
        "little_3_R": ((1.0, 0.0, 0.0), 38.0),
        "index_1_L": ((0.0, 0.0, 1.0), 44.0),
        "index_2_L": ((0.0, 0.0, 1.0), 44.0),
        "index_3_L": ((0.0, 0.0, 1.0), 30.0),
        "middle_1_L": ((0.0, 0.0, 1.0), 44.0),
        "middle_2_L": ((0.0, 0.0, 1.0), 44.0),
        "middle_3_L": ((0.0, 0.0, 1.0), 30.0),
        "ring_1_L": ((0.0, 0.0, 1.0), 46.0),
        "ring_2_L": ((0.0, 0.0, 1.0), 44.0),
        "ring_3_L": ((0.0, 0.0, 1.0), 30.0),
        "little_1_L": ((0.0, 0.0, 1.0), 48.0),
        "little_2_L": ((0.0, 0.0, 1.0), 44.0),
        "little_3_L": ((0.0, 0.0, 1.0), 30.0),
    }
    finger_deltas = {}
    for fname_b, (axis, deg) in finger_spec.items():
        f_idx = resolve_bone(skel, [fname_b])
        if f_idx >= 0:
            finger_deltas[f_idx] = mat3_to_quat(axis_angle_mat3(axis, math.radians(deg)))
    for fn_idx, fq in finger_deltas.items():
        skel["rest_q"][fn_idx] = quat_mul(skel["rest_q"][fn_idx], fq)
        gltf["nodes"][fn_idx]["rotation"] = [float(v) for v in skel["rest_q"][fn_idx]]
    if hand_r < 0:
        return
    for clip_name in ("idle", "fire_recoil"):
        anim = next((a for a in gltf.get("animations", []) if a.get("name") == clip_name), None)
        if anim is None:
            continue
        ch_map = {(ch["target"]["node"], ch["target"]["path"]): ch for ch in anim["channels"]}
        if (hand_r, "rotation") not in ch_map:
            continue
        time_acc_idx = anim["samplers"][ch_map[(hand_r, "rotation")]["sampler"]]["input"]
        times = read_accessor(gltf, bin_data, time_acc_idx)
        dur = max(1e-6, float(times[-1]))
        new_ua_q = []
        new_hand_q = []
        new_weap_q = []
        for t in times:
            u = float(t) / dur
            lt, lq = sample_clip_at_u(gltf, bin_data, skel, clip_name, u)
            wr, wp = skel["fk"](lt, lq)
            q_hand_rel = slerp(lq[hand_r], skel["rest_q"][hand_r], 0.28)
            lq_mod = [q.copy() for q in lq]
            if ua_r >= 0 and fa_r >= 0:
                arm_axis = wp[hand_r] - wp[ua_r]
                if np.linalg.norm(arm_axis) > 1e-4:
                    r_swivel = axis_angle_mat3(arm_axis, math.radians(36.0))
                    ua_p = skel["parents"][ua_r]
                    ua_p_wr = wr[ua_p] if ua_p >= 0 else np.eye(3, dtype=np.float64)
                    q_ua_new = mat3_to_quat(ua_p_wr.T @ (r_swivel @ wr[ua_r]))
                    lq_mod[ua_r] = q_ua_new
                    new_ua_q.append(q_ua_new)
                    wr_mid, _ = skel["fk"](lt, lq_mod)
                    wr_hand_target = wr[fa_r] @ quat_to_mat3(q_hand_rel)
                    q_hand_new = mat3_to_quat(wr_mid[fa_r].T @ wr_hand_target)
                else:
                    new_ua_q.append(lq[ua_r].copy())
                    q_hand_new = q_hand_rel
            else:
                q_hand_new = q_hand_rel
            lq_mod[hand_r] = q_hand_new
            wr_new, _ = skel["fk"](lt, lq_mod)
            new_hand_q.append(q_hand_new)
            if weap_r >= 0:
                new_weap_q.append(mat3_to_quat(wr_new[hand_r].T @ wr[weap_r]))
        updates = [(hand_r, new_hand_q)]
        if ua_r >= 0 and new_ua_q:
            updates.insert(0, (ua_r, new_ua_q))
        if weap_r >= 0 and new_weap_q:
            updates.append((weap_r, new_weap_q))
        if hand_l >= 0 and (hand_l, "rotation") in ch_map:
            smp_hl = anim["samplers"][ch_map[(hand_l, "rotation")]["sampler"]]
            qs_hl = read_accessor(gltf, bin_data, smp_hl["output"])
            hl_out = []
            hl_prev = None
            for q in qs_hl:
                qn = slerp(q, skel["rest_q"][hand_l], 0.34)
                if hl_prev is not None and float(np.dot(hl_prev, qn)) < 0.0:
                    qn = -qn
                hl_out.append(qn)
                hl_prev = qn
            smp_hl["output"] = append_accessor(gltf, bin_data, np.array(hl_out, dtype=np.float32), "VEC4")
        for fn_idx, fq in finger_deltas.items():
            if (fn_idx, "rotation") in ch_map:
                smp = anim["samplers"][ch_map[(fn_idx, "rotation")]["sampler"]]
                qs = read_accessor(gltf, bin_data, smp["output"])
                fout = []
                fprev = None
                for q in qs:
                    qn = quat_norm(quat_mul(q, fq))
                    if fprev is not None and float(np.dot(fprev, qn)) < 0.0:
                        qn = -qn
                    fout.append(qn)
                    fprev = qn
                smp["output"] = append_accessor(gltf, bin_data, np.array(fout, dtype=np.float32), "VEC4")
        for node_idx, q_list in updates:
            fixed = []
            prev = None
            for q in q_list:
                qn = quat_norm(q)
                if prev is not None and float(np.dot(prev, qn)) < 0.0:
                    qn = -qn
                fixed.append(qn)
                prev = qn
            out_acc = append_accessor(gltf, bin_data, np.array(fixed, dtype=np.float32), "VEC4")
            if (node_idx, "rotation") in ch_map:
                smp = anim["samplers"][ch_map[(node_idx, "rotation")]["sampler"]]
                smp["input"] = time_acc_idx
                smp["output"] = out_acc
            else:
                smp_idx = len(anim["samplers"])
                anim["samplers"].append({"input": time_acc_idx, "interpolation": "LINEAR", "output": out_acc})
                anim["channels"].append({"sampler": smp_idx, "target": {"node": int(node_idx), "path": "rotation"}})


def enhance_scout_eyes(gltf, bin_data):
    try:
        import io
        from PIL import Image, ImageDraw
    except Exception:
        return
    for mat in gltf.get("materials", []):
        if mat.get("name") != "Mat_ActorHead":
            continue
        pbr = mat.get("pbrMetallicRoughness", {})
        bc = pbr.get("baseColorTexture")
        if not bc:
            continue
        tex = gltf["textures"][bc["index"]]
        src = tex.get("source")
        if src is None:
            src = tex.get("extensions", {}).get("EXT_texture_webp", {}).get("source")
        if src is None:
            continue
        img_meta = gltf["images"][src]
        bv = gltf["bufferViews"][img_meta["bufferView"]]
        raw = bytes(bin_data[bv["byteOffset"] : bv["byteOffset"] + bv["byteLength"]])
        im = Image.open(io.BytesIO(raw)).convert("RGBA")
        arr = np.array(im, dtype=np.float32)
        h, w, _ = arr.shape
        yy, xx = np.mgrid[0:h, 0:w]
        for cx, cy in ((210.0, 282.0), (295.0, 296.0)):
            dx = (xx - cx) / 10.5
            dy = (yy - cy) / 12.8
            r2 = dx * dx + dy * dy
            lid_mask = (np.abs(xx - cx) < 26.0) & (yy >= cy - 22.0) & (yy < cy - 5.0)
            lid_t = np.clip((cy - 5.0 - yy) / 17.0, 0.0, 1.0) * 0.30
            arr[lid_mask, 0] *= (1.0 - lid_t[lid_mask] * 0.72)
            arr[lid_mask, 1] *= (1.0 - lid_t[lid_mask] * 0.82)
            arr[lid_mask, 2] *= (1.0 - lid_t[lid_mask] * 0.90)

            iris_m = r2 <= 1.0
            r = np.sqrt(np.maximum(0.0, r2))
            ring = np.clip((r - 0.72) / 0.28, 0.0, 1.0)
            iris_col = np.stack([
                54.0 * (1.0 - 0.55 * ring) + 18.0 * ring,
                68.0 * (1.0 - 0.55 * ring) + 22.0 * ring,
                84.0 * (1.0 - 0.45 * ring) + 28.0 * ring,
            ], axis=-1)
            edge_a = np.clip((1.0 - r) / 0.14, 0.0, 1.0)
            for c in range(3):
                arr[iris_m, c] = arr[iris_m, c] * (1.0 - edge_a[iris_m]) + iris_col[iris_m, c] * edge_a[iris_m]

            pupil_r2 = ((xx - cx) / 4.8) ** 2 + ((yy - cy) / 6.0) ** 2
            pupil_m = pupil_r2 <= 1.0
            pupil_a = np.clip((1.0 - np.sqrt(np.maximum(0.0, pupil_r2))) / 0.25, 0.0, 1.0)
            for c in range(3):
                arr[pupil_m, c] = arr[pupil_m, c] * (1.0 - pupil_a[pupil_m]) + 10.0 * pupil_a[pupil_m]

            hl_r2 = ((xx - (cx - 2.6)) / 2.2) ** 2 + ((yy - (cy - 3.6)) / 2.6) ** 2
            hl_m = hl_r2 <= 1.0
            hl_a = np.clip(1.0 - np.sqrt(np.maximum(0.0, hl_r2)), 0.0, 1.0) * 0.92
            for c, val in enumerate((250.0, 245.0, 232.0)):
                arr[hl_m, c] = arr[hl_m, c] * (1.0 - hl_a[hl_m]) + val * hl_a[hl_m]

        out_im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA").convert("RGB")
        buf = io.BytesIO()
        fmt = "WEBP" if "webp" in img_meta.get("mimeType", "").lower() else "PNG"
        out_im.save(buf, format=fmt, quality=92)
        new_bytes = buf.getvalue()
        while len(bin_data) % 4 != 0:
            bin_data.append(0)
        off = len(bin_data)
        bin_data.extend(new_bytes)
        new_bv = len(gltf["bufferViews"])
        gltf["bufferViews"].append({
            "buffer": 0,
            "byteOffset": off,
            "byteLength": len(new_bytes),
        })
        img_meta["bufferView"] = new_bv


def build_directional_death_clip(gltf, bin_data, skel, clip_name, duration, skin_data=None):
    n_samples = 20
    times = [duration * (k / n_samples) for k in range(n_samples + 1)]

    root_idx = resolve_bone(skel, ["root"])
    pelvis_idx = resolve_bone(skel, ["pelvis"])
    spine_idx = resolve_bone(skel, ["spine"])
    chest_idx = resolve_bone(skel, ["chest"])
    neck_idx = resolve_bone(skel, ["neck"])
    head_idx = resolve_bone(skel, ["head"])
    ua_l = resolve_bone(skel, ["upper_arm.L", "upper_arm_L"])
    fa_l = resolve_bone(skel, ["forearm.L", "forearm_L"])
    tw_l = resolve_bone(skel, ["forearm_twist.L", "forearm_twist_L"])
    hand_l = resolve_bone(skel, ["hand.L", "hand_L"])
    ua_r = resolve_bone(skel, ["upper_arm.R", "upper_arm_R"])
    fa_r = resolve_bone(skel, ["forearm.R", "forearm_R"])
    tw_r = resolve_bone(skel, ["forearm_twist.R", "forearm_twist_R"])
    hand_r = resolve_bone(skel, ["hand.R", "hand_R"])
    relax_l_nodes = [
        idx for name, idx in skel["name_to_idx"].items()
        if any(name.lower().startswith(p) for p in ("thumb_01_l", "thumb_02_l", "thumb_03_l", "thumb_1_l", "thumb_2_l", "thumb_3_l", "thumb.01.l", "thumb.02.l", "forearm_twist_l", "forearm_twist.l"))
    ]
    weapon_r_idx = resolve_bone(skel, ["weapon_R"])
    thigh_l = resolve_bone(skel, ["thigh.L", "thigh_L"])
    shin_l = resolve_bone(skel, ["shin.L", "shin_L"])
    foot_l = resolve_bone(skel, ["foot.L", "foot_L"])
    toe_l = resolve_bone(skel, ["toe.L", "toe_L"])
    thigh_r = resolve_bone(skel, ["thigh.R", "thigh_R"])
    shin_r = resolve_bone(skel, ["shin.R", "shin_R"])
    foot_r = resolve_bone(skel, ["foot.R", "foot_R"])
    toe_r = resolve_bone(skel, ["toe.R", "toe_R"])
    prop_grip_idx = resolve_bone(skel, ["prop.grip", "propgrip"])
    backpack_idx = resolve_bone(skel, ["backpack"])
    coat_front_l = resolve_bone(skel, ["coat_front_L"])
    coat_front_r = resolve_bone(skel, ["coat_front_R"])
    coat_hip_l = resolve_bone(skel, ["coat_hip_L"])
    coat_hip_r = resolve_bone(skel, ["coat_hip_R"])
    coat_back_l = resolve_bone(skel, ["coat_back_L"])
    coat_back_r = resolve_bone(skel, ["coat_back_R"])

    base_t, base_q = sample_clip_at_u(gltf, bin_data, skel, "idle", 0.0)
    pelvis_h = float(skel["rest_wp"][pelvis_idx][1])
    height = float(skel["rest_wp"][head_idx][1]) + 8.0 if head_idx >= 0 else 80.0

    key_nodes_set = {
        idx for idx in [
            root_idx, pelvis_idx, spine_idx, chest_idx, neck_idx, head_idx,
            ua_l, fa_l, hand_l, ua_r, fa_r, hand_r,
            thigh_l, shin_l, foot_l, toe_l, thigh_r, shin_r, foot_r, toe_r, prop_grip_idx, backpack_idx,
            coat_front_l, coat_front_r, coat_hip_l, coat_hip_r, coat_back_l, coat_back_r,
        ] if idx >= 0
    }
    idle_anim = next((a for a in gltf.get("animations", []) if a.get("name") == "idle"), None)
    if idle_anim:
        for ch in idle_anim["channels"]:
            if ch["target"]["path"] == "rotation":
                key_nodes_set.add(ch["target"]["node"])
    key_nodes = sorted(key_nodes_set)
    tracks_t = {root_idx: []}
    if prop_grip_idx >= 0:
        tracks_t[prop_grip_idx] = []
    if backpack_idx >= 0 and clip_name == "death_front":
        tracks_t[backpack_idx] = []
    tracks_q = {idx: [] for idx in key_nodes}

    check_nodes = [
        idx for idx in [
            pelvis_idx, chest_idx, head_idx, foot_l, foot_r, shin_l, shin_r,
            ua_l, fa_l, hand_l, ua_r, fa_r, hand_r,
        ]
        if idx >= 0
    ]

    for k in range(n_samples + 1):
        u = k / n_samples
        fall = smoothstep(u)
        whip = math.sin(math.pi * min(1.0, u * 1.15))
        late = smoothstep(max(0.0, (u - 0.35) / 0.65))

        lt = [t.copy() for t in base_t]
        lq = [q.copy() for q in base_q]
        deltas = {}

        if clip_name == "death_front":
            has_pack = backpack_idx >= 0
            is_medic = coat_front_l >= 0
            r_root = euler_xyz_mat3(-89.0 * fall, 8.0 * fall, (22.0 if is_medic else 6.0) * fall)
            deltas[root_idx] = r_root
            deltas[spine_idx] = r_root @ euler_xyz_mat3(-14.0 * whip + 2.0 * fall, 0.0, 0.0)
            deltas[chest_idx] = r_root @ euler_xyz_mat3(-16.0 * whip + 2.0 * fall, 6.0 * whip, 0.0)
            deltas[head_idx] = r_root @ euler_xyz_mat3(-20.0 * whip + 10.0 * late, -10.0 * fall, 8.0 * fall)
            deltas[ua_l] = r_root @ euler_xyz_mat3((2.0 if has_pack else 10.0) * fall, 14.0 * fall, 52.0 * fall + 14.0 * whip)
            deltas[fa_l] = r_root @ euler_xyz_mat3((6.0 if has_pack else 22.0) * fall, 8.0 * fall, 28.0 * fall)
            if hand_l >= 0:
                deltas[hand_l] = deltas[fa_l]
            deltas[ua_r] = r_root @ euler_xyz_mat3((2.0 if has_pack else 8.0) * fall, -14.0 * fall, -50.0 * fall - 14.0 * whip)
            deltas[fa_r] = r_root @ euler_xyz_mat3((4.0 if has_pack else 18.0) * fall, -10.0 * fall, -26.0 * fall)
            if hand_r >= 0:
                deltas[hand_r] = deltas[fa_r]
            leg_drop = 8.0 * fall if is_medic else 0.0
            shin_drop = 12.0 * fall if is_medic else 4.0 * fall
            shin_drop_r = 10.0 * fall if is_medic else 3.0 * fall
            deltas[thigh_l] = r_root @ euler_xyz_mat3(-18.0 * whip + leg_drop, 2.0 * fall, 2.0 * fall)
            deltas[shin_l] = r_root @ euler_xyz_mat3(22.0 * whip + shin_drop, 0.0, 2.0 * fall)
            deltas[foot_l] = r_root @ euler_xyz_mat3((14.0 if is_medic else 10.0) * fall, 4.0 * fall, (14.0 if is_medic else 4.0) * fall)
            if toe_l >= 0:
                deltas[toe_l] = deltas[foot_l]
            deltas[thigh_r] = r_root @ euler_xyz_mat3(-12.0 * whip + leg_drop, -2.0 * fall, -2.0 * fall)
            deltas[shin_r] = r_root @ euler_xyz_mat3(16.0 * whip + shin_drop_r, 0.0, -2.0 * fall)
            deltas[foot_r] = r_root @ euler_xyz_mat3((14.0 if is_medic else 10.0) * fall, -4.0 * fall, (-14.0 if is_medic else -4.0) * fall)
            if toe_r >= 0:
                deltas[toe_r] = deltas[foot_r]
            shift = np.array([0.0, -pelvis_h * 0.16 * whip, -height * 0.24 * fall])
        elif clip_name == "death_back":
            r_root = euler_xyz_mat3(90.5 * fall, -10.0 * fall, -4.0 * fall)
            deltas[root_idx] = r_root
            deltas[spine_idx] = r_root @ euler_xyz_mat3(20.0 * whip, 0.0, 0.0)
            deltas[chest_idx] = r_root @ euler_xyz_mat3(24.0 * whip + 1.0 * fall, -8.0 * whip, 0.0)
            deltas[head_idx] = r_root @ euler_xyz_mat3(16.0 * whip + 10.0 * late, 36.0 * fall, -10.0 * fall)
            deltas[ua_l] = r_root @ euler_xyz_mat3(-6.0 * fall, -2.0 * fall, 54.0 * fall)
            deltas[fa_l] = r_root @ euler_xyz_mat3(-8.0 * fall, -5.0 * fall, 24.0 * fall)
            if hand_l >= 0:
                deltas[hand_l] = deltas[fa_l]
            deltas[ua_r] = r_root @ euler_xyz_mat3(-2.0 * fall, -14.0 * fall, -62.0 * fall)
            deltas[fa_r] = r_root @ euler_xyz_mat3(-2.0 * fall, -8.0 * fall, -24.0 * fall)
            deltas[thigh_l] = r_root @ euler_xyz_mat3(-24.0 * whip - 14.0 * fall, 6.0 * fall, 4.0 * fall)
            deltas[shin_l] = r_root @ euler_xyz_mat3(42.0 * whip - 8.0 * fall, 4.0 * fall, 4.0 * fall)
            deltas[foot_l] = r_root @ euler_xyz_mat3(58.0 * fall, 24.0 * fall, 24.0 * fall)
            if toe_l >= 0:
                deltas[toe_l] = deltas[foot_l]
            deltas[thigh_r] = r_root @ euler_xyz_mat3(-18.0 * whip - 10.0 * fall, -8.0 * fall, -5.0 * fall)
            deltas[shin_r] = r_root @ euler_xyz_mat3(32.0 * whip - 4.0 * fall, -6.0 * fall, -6.0 * fall)
            deltas[foot_r] = r_root @ euler_xyz_mat3(54.0 * fall, -28.0 * fall, -26.0 * fall)
            if toe_r >= 0:
                deltas[toe_r] = deltas[foot_r]
            if coat_front_l >= 0:
                deltas[coat_front_l] = r_root @ euler_xyz_mat3(-10.0 * fall, 0.0, 6.0 * fall)
            if coat_front_r >= 0:
                deltas[coat_front_r] = r_root @ euler_xyz_mat3(-10.0 * fall, 0.0, -6.0 * fall)
            if coat_hip_l >= 0:
                deltas[coat_hip_l] = r_root @ euler_xyz_mat3(-6.0 * fall, 0.0, 6.0 * fall)
            if coat_hip_r >= 0:
                deltas[coat_hip_r] = r_root @ euler_xyz_mat3(-6.0 * fall, 0.0, -6.0 * fall)
            if coat_back_l >= 0:
                deltas[coat_back_l] = r_root @ euler_xyz_mat3(3.0 * fall, 0.0, 0.0)
            if coat_back_r >= 0:
                deltas[coat_back_r] = r_root @ euler_xyz_mat3(3.0 * fall, 0.0, 0.0)
            shift = np.array([0.0, -pelvis_h * 0.18 * whip, height * 0.24 * fall])
        elif clip_name == "death_left":
            r_root = euler_xyz_mat3(-14.0 * fall, -20.0 * fall, 89.0 * fall)
            deltas[root_idx] = r_root
            deltas[spine_idx] = r_root @ euler_xyz_mat3(-4.0 * whip, -10.0 * whip, 10.0 * whip)
            deltas[chest_idx] = r_root @ euler_xyz_mat3(-6.0 * whip, -14.0 * whip, 14.0 * whip)
            deltas[head_idx] = r_root @ euler_xyz_mat3(-6.0 * whip, -10.0 * fall, 20.0 * fall)
            deltas[ua_r] = r_root @ euler_xyz_mat3(-28.0 * fall, 16.0 * fall, 24.0 * fall)
            deltas[fa_r] = r_root @ euler_xyz_mat3(-20.0 * fall, 12.0 * fall, 18.0 * fall)
            if hand_r >= 0:
                deltas[hand_r] = r_root @ euler_xyz_mat3(-10.0 * fall, 18.0 * fall, 14.0 * fall)
            deltas[ua_l] = r_root @ euler_xyz_mat3(-26.0 * fall, -28.0 * fall, -52.0 * fall)
            deltas[fa_l] = r_root @ euler_xyz_mat3(-18.0 * fall, -14.0 * fall, -32.0 * fall)
            if hand_l >= 0:
                deltas[hand_l] = r_root @ euler_xyz_mat3(-10.0 * fall, -10.0 * fall, -20.0 * fall)
            deltas[thigh_l] = r_root @ euler_xyz_mat3(-28.0 * fall, -6.0 * fall, -12.0 * fall)
            deltas[shin_l] = r_root @ euler_xyz_mat3(42.0 * fall, 0.0, -4.0 * fall)
            deltas[thigh_r] = r_root @ euler_xyz_mat3(-14.0 * fall, -6.0 * fall, 6.0 * fall)
            deltas[shin_r] = r_root @ euler_xyz_mat3(22.0 * fall, 0.0, 4.0 * fall)
            shift = np.array([-height * 0.20 * fall, -pelvis_h * 0.14 * whip, -height * 0.06 * fall])
        elif clip_name == "death_right":
            r_root = euler_xyz_mat3(-14.0 * fall, 20.0 * fall, -88.0 * fall)
            deltas[root_idx] = r_root
            deltas[spine_idx] = r_root @ euler_xyz_mat3(-4.0 * whip, 10.0 * whip, -8.0 * whip)
            deltas[chest_idx] = r_root @ euler_xyz_mat3(-6.0 * whip, 14.0 * whip, -10.0 * whip)
            deltas[head_idx] = r_root @ euler_xyz_mat3(-8.0 * whip, 12.0 * fall, -10.0 * fall)
            deltas[ua_l] = r_root @ euler_xyz_mat3(-16.0 * fall, -14.0 * fall, -48.0 * fall)
            deltas[fa_l] = r_root @ euler_xyz_mat3(-10.0 * fall, -8.0 * fall, -20.0 * fall)
            if hand_l >= 0:
                deltas[hand_l] = r_root @ euler_xyz_mat3(-6.0 * fall, -6.0 * fall, -12.0 * fall)
            deltas[ua_r] = r_root @ euler_xyz_mat3(-18.0 * fall, 24.0 * fall, 32.0 * fall)
            deltas[fa_r] = r_root @ euler_xyz_mat3(-14.0 * fall, 16.0 * fall, 18.0 * fall)
            deltas[thigh_r] = r_root @ euler_xyz_mat3(-28.0 * fall, 6.0 * fall, 12.0 * fall)
            deltas[shin_r] = r_root @ euler_xyz_mat3(42.0 * fall, 0.0, 4.0 * fall)
            deltas[thigh_l] = r_root @ euler_xyz_mat3(-14.0 * fall, 6.0 * fall, -6.0 * fall)
            deltas[shin_l] = r_root @ euler_xyz_mat3(22.0 * fall, 0.0, -4.0 * fall)
            shift = np.array([height * 0.20 * fall, -pelvis_h * 0.14 * whip, -height * 0.06 * fall])
        else:
            spin = smoothstep(u)
            arc = math.sin(math.pi * min(1.0, u * 0.95))
            r_root = euler_xyz_mat3(-132.0 * spin, 32.0 * spin, 24.0 * arc)
            deltas[root_idx] = r_root
            deltas[spine_idx] = r_root @ euler_xyz_mat3(-26.0 * arc - 10.0 * spin, 0.0, 0.0)
            deltas[chest_idx] = r_root @ euler_xyz_mat3(-30.0 * arc - 12.0 * spin, 16.0 * arc, 0.0)
            deltas[head_idx] = r_root @ euler_xyz_mat3(-34.0 * arc, -18.0 * spin, 14.0 * spin)
            deltas[ua_l] = r_root @ euler_xyz_mat3(-86.0 * spin, 28.0 * spin, 102.0 * spin)
            deltas[fa_l] = r_root @ euler_xyz_mat3(-36.0 * spin, 14.0 * spin, 52.0 * spin)
            deltas[ua_r] = r_root @ euler_xyz_mat3(-80.0 * spin, -28.0 * spin, -98.0 * spin)
            deltas[fa_r] = r_root @ euler_xyz_mat3(-32.0 * spin, -14.0 * spin, -48.0 * spin)
            deltas[thigh_l] = r_root @ euler_xyz_mat3(-54.0 * arc - 18.0 * spin, 8.0 * spin, 10.0 * spin)
            deltas[shin_l] = r_root @ euler_xyz_mat3(54.0 * arc + 18.0 * spin, 0.0, 4.0 * spin)
            deltas[thigh_r] = r_root @ euler_xyz_mat3(-44.0 * arc - 14.0 * spin, -8.0 * spin, -10.0 * spin)
            deltas[shin_r] = r_root @ euler_xyz_mat3(46.0 * arc + 16.0 * spin, 0.0, -4.0 * spin)
            if coat_front_l >= 0:
                deltas[coat_front_l] = r_root @ euler_xyz_mat3(-44.0 * arc - 22.0 * spin, 0.0, 2.0 * spin)
            if coat_front_r >= 0:
                deltas[coat_front_r] = r_root @ euler_xyz_mat3(-38.0 * arc - 18.0 * spin, 0.0, -2.0 * spin)
            if coat_hip_l >= 0:
                deltas[coat_hip_l] = r_root @ euler_xyz_mat3(-32.0 * arc - 16.0 * spin, 0.0, 2.0 * spin)
            if coat_hip_r >= 0:
                deltas[coat_hip_r] = r_root @ euler_xyz_mat3(-30.0 * arc - 14.0 * spin, 0.0, -2.0 * spin)
            if coat_back_l >= 0:
                deltas[coat_back_l] = r_root @ euler_xyz_mat3(-26.0 * arc - 14.0 * spin, 0.0, 0.0)
            if coat_back_r >= 0:
                deltas[coat_back_r] = r_root @ euler_xyz_mat3(-26.0 * arc - 14.0 * spin, 0.0, 0.0)
            shift = np.array([0.0, 22.0 * arc, -height * 0.28 * spin])

        r_parent = skel["parents"][root_idx]
        r_parent_wr = skel["rest_wr"][r_parent] if r_parent >= 0 else np.eye(3, dtype=np.float64)
        lt[root_idx] = skel["rest_t"][root_idx] + r_parent_wr.T @ shift

        if prop_grip_idx >= 0:
            if clip_name == "death_front":
                pg_axis = skel["rest_wr"][prop_grip_idx][:, 1]
                deltas[prop_grip_idx] = euler_xyz_mat3(0.0, -132.0 * fall, 0.0) @ axis_angle_mat3(pg_axis, math.radians(82.0 * fall))
            elif clip_name == "death_back":
                lt[prop_grip_idx] = base_t[prop_grip_idx] + np.array([-14.0 * fall, -12.0 * fall, 6.0 * fall])
                deltas[prop_grip_idx] = r_root @ euler_xyz_mat3(-35.0 * fall, -20.0 * fall, -24.0 * fall)
            elif clip_name == "death_left":
                lt[prop_grip_idx] = base_t[prop_grip_idx] + np.array([-12.0 * fall, -10.0 * fall, -4.0 * fall])
                deltas[prop_grip_idx] = r_root @ euler_xyz_mat3(18.0 * fall, 14.0 * fall, -12.0 * fall)
            elif clip_name == "death_right":
                lt[prop_grip_idx] = base_t[prop_grip_idx] + np.array([14.0 * fall, -10.0 * fall, -4.0 * fall])
                deltas[prop_grip_idx] = r_root @ euler_xyz_mat3(18.0 * fall, -14.0 * fall, 12.0 * fall)
            else:
                lt[prop_grip_idx] = base_t[prop_grip_idx] + np.array([-18.0 * fall, 6.0 * whip, -12.0 * fall])
                deltas[prop_grip_idx] = r_root @ euler_xyz_mat3(54.0 * fall, -28.0 * fall, -38.0 * fall)

        for r_idx in relax_l_nodes:
            lq[r_idx] = slerp(base_q[r_idx], skel["rest_q"][r_idx], fall)
        if hand_l >= 0 and hand_l not in deltas:
            lq[hand_l] = slerp(base_q[hand_l], skel["rest_q"][hand_l], fall)

        out_q, wr, wp = solve_world_override(skel, lt, lq, deltas)
        if backpack_idx >= 0 and clip_name == "death_front":
            bp_parent = skel["parents"][backpack_idx]
            bp_parent_wr = wr[bp_parent] if bp_parent >= 0 else np.eye(3, dtype=np.float64)
            lt[backpack_idx] = base_t[backpack_idx] + bp_parent_wr.T @ np.array([6.5 * fall, 5.5 * fall, 0.0])
            out_q, wr, wp = solve_world_override(skel, lt, lq, deltas)

        if clip_name != "death_launch" and skin_data is not None:
            ys = eval_skinned_ys(skin_data, wr, wp)
            low_y = float(np.percentile(ys, 2.0 if clip_name == "death_left" else 1.0))
            min_y_mesh = float(np.min(ys))
            target_y = -0.15 * fall if clip_name == "death_left" else 0.05 * fall
            lift = 0.0
            if min_y_mesh < -0.7:
                lift = -0.7 - min_y_mesh
            if fall > 0.15:
                settle_lift = (target_y - low_y) * smoothstep((fall - 0.15) / 0.85)
                if min_y_mesh + settle_lift < -1.1:
                    settle_lift = -1.1 - min_y_mesh
                if abs(settle_lift) > 0.05:
                    lift = max(lift, settle_lift) if min_y_mesh < -0.7 else settle_lift
            if abs(lift) > 0.05:
                lt[root_idx] = lt[root_idx] + r_parent_wr.T @ np.array([0.0, lift, 0.0])
                out_q, wr, wp = solve_world_override(skel, lt, lq, deltas)
        else:
            min_y = min(float(wp[idx][1]) for idx in check_nodes)
            floor_clearance = 7.5 * fall
            if min_y < floor_clearance:
                lift = floor_clearance - min_y
                lt[root_idx] = lt[root_idx] + r_parent_wr.T @ np.array([0.0, lift, 0.0])
                out_q, wr, wp = solve_world_override(skel, lt, lq, deltas)

        if prop_grip_idx >= 0 and clip_name == "death_front":
            pg_parent = skel["parents"][prop_grip_idx]
            pg_parent_wr = wr[pg_parent] if pg_parent >= 0 else np.eye(3, dtype=np.float64)
            pg_parent_wp = wp[pg_parent] if pg_parent >= 0 else np.zeros(3, dtype=np.float64)
            pg_start_wp = skel["rest_wp"][prop_grip_idx]
            pg_end_wp = np.array([-42.0, 11.5, -50.0], dtype=np.float64)
            pg_target_wp = (1.0 - fall) * pg_start_wp + fall * pg_end_wp
            lt[prop_grip_idx] = pg_parent_wr.T @ (pg_target_wp - pg_parent_wp)

        tracks_t[root_idx].append(lt[root_idx].copy())
        if prop_grip_idx >= 0:
            tracks_t[prop_grip_idx].append(lt[prop_grip_idx].copy())
        if backpack_idx >= 0 and clip_name == "death_front":
            tracks_t[backpack_idx].append(lt[backpack_idx].copy())
        for idx in key_nodes:
            tracks_q[idx].append(out_q[idx].copy())

    append_animation_clip(gltf, bin_data, clip_name, times, tracks_t, tracks_q)


def process_all(raw_dir, bvh_dir, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    bvh_cache = {}
    for fname, (style, target_dur) in CLASS_STYLE_MAP.items():
        raw_path = os.path.join(raw_dir, fname)
        out_path = os.path.join(out_dir, fname)
        gltf, bin_data = read_glb(raw_path)
        skel = extract_gltf_skeleton(gltf, bin_data)
        fixed_weights = sanitize_cross_leg_weights(gltf, bin_data, skel, smooth_inner_thigh=(fname == "demoman.glb"))
        if fixed_weights > 0:
            print(f"  {fname:20s}: sanitized {fixed_weights} cross-leg bleed vertices", flush=True)
        if fname == "demoman.glb":
            curl_demoman_left_fingers(gltf, bin_data, skel)
        if fname == "scout.glb":
            smooth_scout_knees(gltf, bin_data, skel)
            relax_scout_right_wrist(gltf, bin_data, skel)
            enhance_scout_eyes(gltf, bin_data)
        if fname == "heavy.glb":
            relax_heavy_left_wrist(gltf, bin_data, skel)
            flatten_heavy_boot_soles(gltf, bin_data)
        if fname == "medic.glb":
            fix_medic_coat_seam(gltf, bin_data)
        skin_data = extract_skin_eval_data(gltf, bin_data)

        if style not in bvh_cache:
            cycles = {}
            for mode, suffix in [
                ("run_fwd", "FR"),
                ("run_back", "BR"),
                ("run_left", "SR"),
                ("run_right", "SR"),
            ]:
                bvh_path = os.path.join(bvh_dir, f"{style}_{suffix}.bvh")
                if (style, suffix) not in bvh_cache:
                    bvh = parse_bvh(bvh_path)
                    wr, wp = compute_bvh_lower_fk(bvh)
                    bvh_cache[(style, suffix)] = (bvh, wr, wp)
                bvh, wr, wp = bvh_cache[(style, suffix)]
                fa, fb = extract_cycle_window(bvh, wr, wp, mode)
                cycles[mode] = build_retargeted_cycle(bvh, wr, wp, fa, fb, n_samples=24)
                print(
                    f"  {style:12s} {mode:9s}: frames [{fa:4d}..{fb:4d}] ({(fb-fa)*bvh['dt']:.2f}s -> {target_dur:.2f}s)",
                    flush=True,
                )
            bvh_cache[style] = cycles

        cycles = bvh_cache[style]
        for mode in ("run_fwd", "run_back", "run_left", "run_right"):
            build_locomotion_clip(
                gltf,
                bin_data,
                skel,
                mode,
                cycles[mode],
                target_dur,
                skin_data,
                fname=fname,
                fwd_cycle=cycles["run_fwd"],
            )

        for death_name, dur in [
            ("death_front", 0.68),
            ("death_back", 0.66),
            ("death_left", 0.66),
            ("death_right", 0.66),
            ("death_launch", 0.72),
        ]:
            build_directional_death_clip(gltf, bin_data, skel, death_name, dur, skin_data)

        write_glb(out_path, gltf, bin_data)
        anims = [a["name"] for a in gltf["animations"]]
        print(f"Wrote {fname:20s} ({os.path.getsize(out_path)/1024:7.1f} KB) | anims={len(anims)}: {anims}", flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        print("Usage: retarget_100style_phase2.py <raw_glbs_dir> <bvh_dir> <out_glbs_dir>", file=sys.stderr)
        sys.exit(2)
    process_all(sys.argv[1], sys.argv[2], sys.argv[3])
