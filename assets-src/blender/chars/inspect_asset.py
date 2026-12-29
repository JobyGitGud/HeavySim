import argparse
import hashlib
import io
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
if os.environ.get("CHAR_LIBS"):
    sys.path.append(os.environ["CHAR_LIBS"])
import numpy as np
from mathutils.bvhtree import BVHTree
from PIL import Image
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial.transform import Rotation

from anatomy import GEAR, HEIGHTS, Pattern
from anim_suite import ALIASES, FRAMES, STRIDES, STRIDE_AXES
from equipment import ROOT, WEAPONS, weapon_mesh
from glb_io import Glb

LOOPS = ("idle", "run", "run_fwd", "run_back", "run_left", "run_right")
CLIPS = set(LOOPS) | {"jump_tuck", "fire_recoil", "death", "death_front", "death_back", "death_left", "death_right", "death_launch"}
DIRECTIONS = {"run_fwd": [0, 0, 1], "run_back": [0, 0, -1], "run_left": [1, 0, 0], "run_right": [-1, 0, 0]}


def length(v):
    return np.linalg.norm(v, axis=-1)


def max_step(rotations):
    changes = rotations[1:] @ rotations[:-1].transpose(0, 1, 3, 2)
    cosine = (np.trace(changes, axis1=2, axis2=3) - 1) / 2
    return float(np.rad2deg(np.arccos(np.clip(cosine.min(), -1, 1))))


def gait_checks(s, name, m, pos):
    n = len(m) - 1
    step = STRIDE_AXES[name] * STRIDES[s.name] / n
    strides, level, rolling, strikes = [], [], [], []
    for suffix, start in (("L", 0), ("R", n // 2)):
        foot = s.joint(m, "foot_" + suffix)
        lo, hi = start + round(0.083 * n), start + round(0.148 * n)
        strides.append(float((foot[lo] - foot[hi]) @ DIRECTIONS[name]) * n / (hi - lo))
        plant = foot[lo:hi + 1] + np.outer(np.arange(hi - lo + 1), step)
        level.append(length(plant - plant[0]).max())
        indices = [s.links.index(s.index[stem + suffix]) for stem in ("foot_", "toe_")]
        sole = np.isin(s.joints[:, 0], indices) & (s.p[:, 1] < 1)
        strikes.append(float(pos[start, sole, 1].min()))
        for i in range(start, start + n // 2):
            a, b = pos[i:i + 2, sole]
            if max(a[:, 1].min(), b[:, 1].min()) > 0.05:
                continue
            y = (a[:, 1] + b[:, 1]) / 2
            support = y < y.min() + 0.115
            shift = (b[support] - a[support] + step)[:, (0, 2)]
            rolling.append(length(shift).mean())
    return dict(stride_hu=float(np.mean(strides)), contact_drift_hu=float(max(level)),
                sole_roll_drift_hu=float(max(rolling)), support_intervals=len(rolling), strike_y_hu=strikes,
                max_sole_lift_hu=float(pos[:, :, 1].min(1).max()), hip_excursion_hu=float(np.ptp(s.joint(m, "pelvis")[:, 1])))


def mesh_groups(p, f):
    coords, mapping = np.unique(p, axis=0, return_inverse=True)
    faces = mapping.reshape(-1)[f]
    start, end = faces.ravel(), np.roll(faces, -1, axis=1).ravel()
    graph = coo_matrix((np.ones(len(start)), (start, end)), shape=(len(coords), len(coords))).tocsr()
    count, labels = connected_components(graph, directed=False)
    groups = []
    for i in range(count):
        indices = np.where(labels[faces[:, 0]] == i)[0]
        v, idx = np.unique(f[indices], return_inverse=True)
        groups.append((v, idx.reshape(-1, 3)))
    return groups, (graph != graph.T).nnz, int((graph.data != 1).sum())


def geometry(p, normals, f, groups):
    tri = p[f]
    nf = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    agreement = np.sum(normals[f] * nf[:, None], axis=-1)
    inverted = np.count_nonzero(agreement.mean(axis=1) <= 0)
    volumes = []
    for idx, faces in groups:
        v0, v1, v2 = (p[idx] - p[idx].mean(0))[faces].transpose(1, 0, 2)
        volumes.append((np.cross(v0, v1) * v2).sum() / 6)
    return {"inverted_normals": int(inverted), "inward_components": int(np.count_nonzero(np.array(volumes) < 0)),
            "inverted_corner_normals": int((agreement <= 0).sum()), "degenerate_triangles": int((length(nf) < 1e-8).sum())}


def attachments(pos, groups):
    boxes = np.array([[pos[idx].min(0), pos[idx].max(0)] for idx, _ in groups])
    trees = [BVHTree.FromPolygons(pos[idx].tolist(), faces.tolist(), all_triangles=True) for idx, faces in groups]
    sets = list(range(len(groups)))
    for i, tree in enumerate(trees):
        near = np.where(np.all((boxes[i, 0] < boxes[:i, 1]) & (boxes[i, 1] > boxes[:i, 0]), axis=1))[0]
        for j in near:
            if sets[i] != sets[j] and tree.overlap(trees[j]):
                old = sets[i]
                sets = [sets[j] if n == old else n for n in sets]
    root = sets[np.argmax([len(v) for v, _ in groups])]
    return [i for i, n in enumerate(sets) if n != root]


class WeaponContact:
    def __init__(self, sample):
        s = sample
        self.gun = BVHTree.FromPolygons(s.gun.tolist(), s.weapon_faces.tolist(), all_triangles=True)
        weights = np.zeros((len(s.f), len(s.links)), dtype=np.float32)
        rows = np.arange(len(s.f))
        for corner in s.f.T:
            for j in range(4):
                weights[rows, s.joints[corner, j]] += s.weights[corner, j]
        regions = []
        for node in s.links:
            bone = s.nodes[node]["name"]
            if bone.startswith(("hand_", "thumb_", "index_", "middle_", "ring_", "little_")):
                regions.append(bone[-1])
            elif bone.startswith(("head", "neck", "thigh_", "shin_", "foot_", "toe_")):
                regions.append("blocked")
            else:
                regions.append("")
        tagged = np.array(regions)[weights.argmax(1)]
        self.regions = tagged[tagged != ""]
        self.points, faces = np.unique(s.f[tagged != ""], return_inverse=True)
        self.faces = faces.reshape(-1, 3).tolist()

    def evaluate(self, position, socket, two_hands):
        local = (position[self.points] - socket[:3, 3]) @ socket[:3, :3]
        surface = BVHTree.FromPolygons(local.tolist(), self.faces, all_triangles=True)
        touched = {self.regions[i] for i, _ in surface.overlap(self.gun)}
        return "blocked" in touched, "R" not in touched or (two_hands and "L" not in touched)


class Sample:
    def __init__(self, name, asset_path=None):
        self.name = name
        self.path = asset_path or ROOT / "public/models" / (name + ".glb")
        self.glb = Glb(self.path)
        doc = self.glb.doc
        self.animations = {a["name"]: a for a in doc["animations"]}
        self.nodes = doc["nodes"]
        self.index = {v["name"]: i for i, v in enumerate(self.nodes)}
        self.parent = {j: i for i, n in enumerate(self.nodes) for j in n.get("children", [])}
        skin = doc["skins"][0]
        self.links = skin["joints"]
        self.inverse = self.glb.accessor(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)
        self.primitive, = doc["meshes"][0]["primitives"]
        self.attrs = {k: self.glb.accessor(i) for k, i in self.primitive["attributes"].items()}
        self.p = self.attrs["POSITION"].astype(float)
        self.f = self.glb.accessor(self.primitive["indices"]).reshape(-1, 3)
        self.gun, self.weapon_faces = weapon_mesh(WEAPONS[name])[:2]
        self.rig = Pattern(name)
        self.normals = self.attrs["NORMAL"].astype(float)
        self.bind = np.column_stack([self.p, np.ones(len(self.p))])
        self.joints, self.weights = self.attrs["JOINTS_0"], self.attrs["WEIGHTS_0"]
        self.active = [(j, np.where(self.weights[:, j] > 0)[0]) for j in range(4)]

    def frames(self, name, midpoints=False):
        anim = self.animations[name]
        anim_times = [self.glb.accessor(s["input"]).ravel() for s in anim["samplers"]]
        times = anim_times[0]
        assert all(np.array_equal(t, times) for t in anim_times)
        assert all(s.get("interpolation", "LINEAR") == "LINEAR" for s in anim["samplers"])
        assert np.allclose(times, np.arange(len(times)) / 30)
        if midpoints:
            times = 0.5 * (times[1:] + times[:-1])
        nodes = [dict(n) for n in self.nodes]
        for c in anim["channels"]:
            target = c["target"]
            data = self.glb.accessor(anim["samplers"][c["sampler"]]["output"])
            if midpoints:
                a, b = data[:-1], data[1:]
                if target["path"] == "rotation":
                    b = np.where((a * b).sum(1, keepdims=True) < 0, -b, b)
                data = 0.5 * (a + b)
            nodes[target["node"]][target["path"]] = data
        matrices = np.empty((len(times), len(nodes), 4, 4))
        done = set()
        def world(k):
            if k not in done:
                node = nodes[k]
                matrix = np.tile(np.eye(4), (len(times), 1, 1))
                matrix[:, :3, :3] = Rotation.from_quat(node.get("rotation", [0, 0, 0, 1])).as_matrix()
                matrix[:, :3, 3] = node.get("translation", [0, 0, 0])
                matrices[:, k] = world(self.parent[k]) @ matrix if k in self.parent else matrix
                done.add(k)
            return matrices[:, k]
        for k in range(len(nodes)):
            world(k)
        return times, matrices

    def skin(self, matrices, check_normals=False):
        transforms = matrices[self.links] @ self.inverse
        total = np.zeros((len(self.p), 3))
        normals = np.zeros_like(total) if check_normals else None
        for j, take in self.active:
            weight = self.weights[take, j, None]
            rows = transforms[self.joints[take, j], :3, :]
            total[take] += np.einsum("ijk,ik->ij", rows, self.bind[take]) * weight
            if check_normals:
                normals[take] += np.einsum("ijk,ik->ij", rows[:, :, :3], self.normals[take]) * weight
        if check_normals:
            p0, p1, p2 = total[self.f].transpose(1, 0, 2)
            faces = np.cross(p1 - p0, p2 - p0)
            agreement = np.sum(normals[self.f].sum(1) * faces, axis=1)
            return total, int(np.count_nonzero(agreement <= 0))
        return total

    def weapon(self, matrices):
        m = matrices[self.index["weapon_R"]]
        return self.gun @ m[:3, :3].T + m[:3, 3]

    def joint(self, matrices, name):
        return matrices[:, self.index[name], :3, 3]


def measure(sample, detailed=False):
    s = sample
    doc, anims = s.glb.doc, s.animations
    assert set(anims) == CLIPS and len(doc["animations"]) == len(CLIPS)
    assert len(doc["skins"]) == 1
    assert len(doc["meshes"]) == 1
    body, = [i for i, node in enumerate(s.nodes) if "skin" in node]
    assert body not in s.parent and body in doc["scenes"][0]["nodes"]
    assert s.parent[s.index["weapon_R"]] == s.index["hand_R"]
    assert s.parent[s.index["prop.grip"]] == s.index["weapon_R"]
    assert set(s.rig.joints) <= {s.nodes[i]["name"] for i in s.links}
    assert "WEIGHTS_1" not in s.attrs and "JOINTS_1" not in s.attrs
    assert all(np.allclose(n.get("scale", [1, 1, 1]), 1) for n in s.nodes)
    assert np.all(s.weights >= 0) and np.all(s.joints < len(s.links))
    assert np.allclose(length(s.normals), 1, atol=1e-5)
    tangents = s.attrs["TANGENT"].astype(float)
    assert np.allclose(length(tangents[:, :3]), 1, atol=1e-5)
    assert np.all(np.abs(tangents[:, 3]) == 1)
    perpendicular = float(np.abs(np.sum(s.normals * tangents[:, :3], axis=1)).max())
    assert perpendicular < 1e-5
    p, f = s.p, s.f
    groups, open_edges, nonmanifold = mesh_groups(p, f)
    results = dict(sha256=hashlib.sha256(s.path.read_bytes()).hexdigest(), triangles=len(f), joints=len(s.links),
                   materials=len(doc["materials"]), rig_components=len(groups), open_edges=int(open_edges),
                   tangent_normal_max_dot=perpendicular, mesh_at_scene_root=True,
                   nonmanifold_edges=int(nonmanifold), fps=30, scale_tracks=sum(c["target"]["path"] == "scale" for a in anims.values() for c in a["channels"]),
                   max_influences=int((s.weights > 0).sum(1).max()), weight_error=float(np.max(np.abs(s.weights.sum(1) - 1))),
                   **geometry(p, s.normals, f, groups))
    results["floating_parts_bind"] = len(attachments(p, groups))
    results["weapon"] = WEAPONS[s.name]
    results["spring_bones"] = [b for b, _, _ in GEAR[s.name]]
    for bone in results["spring_bones"]:
        assert s.weights[s.joints == s.links.index(s.index[bone])].sum() > 0
    textures = {}
    material, = doc["materials"]
    pbr = material["pbrMetallicRoughness"]
    assert pbr["metallicRoughnessTexture"]["index"] == material["occlusionTexture"]["index"] == 2
    assert pbr["baseColorTexture"]["index"] == 0 and material["normalTexture"]["index"] == 1
    assert [item["name"] for item in doc["images"]] == ["albedo", "normal", "orm"]
    for i, item in enumerate(doc["images"]):
        assert item["mimeType"] == "image/webp"
        assert doc["textures"][i]["extensions"]["EXT_texture_webp"]["source"] == i
        image = Image.open(io.BytesIO(s.glb.image(i)))
        assert image.format == "WEBP" and image.size == ((2048, 2048) if i == 0 else (1024, 1024))
        textures[item["name"]] = list(image.size)
        if i == 2:
            channels = np.array(image.convert("RGB")).reshape(-1, 3)
            bounds = np.percentile(channels, [1, 99], axis=0).T
            results["orm_percentiles_1_99"] = dict(zip(("occlusion", "roughness", "metallic"), bounds.tolist()))
    results["webp_sizes"] = textures
    clips, matrices, loose = {}, {}, []
    if detailed:
        weapon = WeaponContact(s)
        results["weapon_head_or_leg_intersections"] = 0
        results["missed_weapon_contacts"] = 0
    for name in anims:
        times, m = s.frames(name)
        assert len(times) == 1 + FRAMES[ALIASES.get(name, name)]
        matrices[name] = m
        assert np.all(np.isfinite(m))
        assert np.max(length(s.joint(m, "root"))) < 1e-6
        clips[name] = data = {"seconds": float(times[-1]), "samples": len(times), "max_joint_step_deg": max_step(m[:, :, :3, :3])}
        if name in LOOPS or name == "fire_recoil":
            data["seam_delta"] = float(np.max(np.abs(m[-1] - m[0])))
        if not name.startswith("death"):
            data["grip_offset_hu"] = float(np.max(length(s.joint(m, "hand_L") - s.joint(m, "prop.grip"))))
            data["grip_rot_error"] = float(np.max(np.abs(m[:, s.index["hand_L"], :3, :3] - m[:, s.index["prop.grip"], :3, :3])))
        if detailed and name not in ALIASES:
            mids = s.frames(name, midpoints=True)[1]
            both = np.empty((2 * len(m) - 1, *m.shape[1:]))
            both[::2], both[1::2] = m, mids
            samples = [s.skin(v, True) for v in both]
            pos = np.stack([sample[0] for sample in samples])
            data["posed_inverted_normals"] = sum(k for _, k in samples)
            data["interpolated_min_y_hu"] = float(pos[1::2, :, 1].min())
            armed = not name.startswith("death")
            if armed:
                gap = s.joint(mids, "hand_L") - s.joint(mids, "prop.grip")
                data["interpolated_grip_offset_hu"] = float(length(gap).max())
            for j, v in enumerate(pos):
                overlap, miss = weapon.evaluate(v, both[j, s.index["weapon_R"]], armed)
                results["weapon_head_or_leg_intersections"] += int(overlap)
                results["missed_weapon_contacts"] += int(miss)
                check = attachments(v, groups)
                if check:
                    loose.append((name, j / 2, check))
            pos = pos[::2]
        else:
            pos = np.stack([s.skin(v) for v in m])
        low = pos[:, :, 1].min(1)
        high = pos[:, :, 1].max(1)
        data["min_y_hu"] = float(low.min())
        if name == "idle":
            results["idle_min_y_hu"] = float(low.min())
            results["standing_height_hu"] = float(high[0] - low[0])
            results["bind_height_hu"] = float(p[:, 1].max() - p[:, 1].min())
            w = m[0, s.index["weapon_R"]]
            results["muzzle_axis"] = (w[:3, :3] @ s.rig.weapon_axis.T[:, 2]).tolist()
            results["trigger_offset_hu"] = float(np.max(length(s.joint(m, "hand_R") - s.joint(m, "weapon_R"))))
        if name in DIRECTIONS:
            data.update(gait_checks(s, name, m, pos))
        if name == "jump_tuck":
            data["jump_clearance_hu"] = float(low.max())
        if name.startswith("death"):
            data["final_y_hu"] = float(low[-1])
            data["final_top_hu"] = float(high[-1])
            samples = both if detailed and name not in ALIASES else m
            data["weapon_min_y_hu"] = min(float(s.weapon(v)[:, 1].min()) for v in samples)
            data["floor_peak_hu"] = float(low.max())
    for x, y in ALIASES.items():
        assert np.array_equal(matrices[x], matrices[y])
        clips[x] = clips[y]
    legs = [s.index[k] for k in s.index if k.startswith(("pelvis", "thigh", "shin", "foot", "toe"))]
    results["recoil_leg_delta"] = float(np.max(np.abs(matrices["fire_recoil"][:, legs] - matrices["idle"][0, legs])))
    results["clips"] = clips
    results["weapon_grip_offset_hu"] = max(data.get("grip_offset_hu", 0) for data in clips.values())
    results["loop_seam_delta"] = max(data.get("seam_delta", 0) for data in clips.values())
    if detailed:
        results["disconnected_samples"] = len(loose)
        results["posed_inverted_normals"] = sum(c["posed_inverted_normals"] for c in clips.values())
        results["mesh_sample_rate_hz"] = 60
        results["unique_clip_samples_checked"] = sum(2 * c["samples"] - 1 for name, c in clips.items() if name not in ALIASES)
        if loose:
            print("Detached", s.name, len(loose), loose[:4])
            for i in sorted(set(k for _, _, ids in loose for k in ids)):
                print(i, p[groups[i][0]].mean(0), [(n, sum(i in ids for clip, _, ids in loose if clip == n)) for n in anims if any(i in ids and clip == n for clip, _, ids in loose)])
    return results


def validate(name, result):
    assert 11000 <= result["triangles"] <= 16500
    assert result["joints"] <= 58 and result["materials"] in (1, 2)
    assert 2 <= len(result["spring_bones"]) <= 4
    assert result["max_influences"] <= 4 and result["weight_error"] < 1e-5
    assert abs(result["idle_min_y_hu"]) < 0.01
    assert abs(result["standing_height_hu"] - HEIGHTS[name]) < 0.01
    assert abs(result["bind_height_hu"] - HEIGHTS[name]) < 0.01
    assert np.allclose(result["muzzle_axis"], [0, 0, 1], atol=1e-5)
    assert result["trigger_offset_hu"] < 0.001 and result["weapon_grip_offset_hu"] < 0.001
    assert result["loop_seam_delta"] < 1e-5 and result["recoil_leg_delta"] < 1e-5
    for key in ("scale_tracks", "open_edges", "nonmanifold_edges", "inverted_normals", "inward_components",
                "inverted_corner_normals", "degenerate_triangles", "floating_parts_bind", "disconnected_samples",
                "posed_inverted_normals", "weapon_head_or_leg_intersections", "missed_weapon_contacts"):
        assert result[key] == 0, (name, key, result[key])
    for lo, hi in result["orm_percentiles_1_99"].values():
        assert hi - lo > 70
    for key, clip in result["clips"].items():
        assert clip["min_y_hu"] >= -0.01, (name, key, clip)
        assert clip["max_joint_step_deg"] < 80, (name, key, clip)
        assert clip.get("grip_rot_error", 0) < 1e-4
        if key in DIRECTIONS:
            target = STRIDES[name] * length(STRIDE_AXES[key])
            assert abs(clip["stride_hu"] - target) < 0.01
            assert clip["contact_drift_hu"] < 0.001 and clip["sole_roll_drift_hu"] < 0.1
            assert max(abs(y) for y in clip["strike_y_hu"]) < 0.01 and clip["support_intervals"] >= 8
            assert clip["hip_excursion_hu"] > 4 and clip["max_sole_lift_hu"] > 4
        if key.startswith("death"):
            assert abs(clip["final_y_hu"]) < 0.01, (name, key, clip)
            assert clip["final_top_hu"] < HEIGHTS[name] * 0.45 and clip["weapon_min_y_hu"] >= 0
    assert result["clips"]["jump_tuck"]["jump_clearance_hu"] >= 14
    assert result["clips"]["death_launch"]["floor_peak_hu"] >= 40


def validate_media(folder, name):
    from proof import TAKES
    with Image.open(folder / (name + "_turnaround_macro.png")) as still:
        assert still.format == "PNG" and still.size == (3068, 1910)
        for row, height in ((130, 988), (1185, 624)):
            for column in range(4):
                x = 34 + column * 752
                panel = np.asarray(still.crop((x, row, x + 744, row + height)).convert("L"))
                assert panel.std() > 30 and np.mean(panel < 100) > 0.05, (name, row, column)
    movie = str(folder / (name + "_anim_playback.mp4"))
    streams = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_streams", "-of", "json", movie]))
    stream, = streams["streams"]
    assert (stream["width"], stream["height"], stream["codec_name"], stream["pix_fmt"]) == (1280, 720, "h264", "yuv420p")
    assert stream["r_frame_rate"] == stream["avg_frame_rate"] == "30/1"
    expected = np.repeat(np.arange(len(TAKES)), [take[1] for take in TAKES])
    assert int(stream["nb_frames"]) == len(expected)
    assert abs(float(stream["duration"]) - len(expected) / 30) < 1e-4
    decoded = subprocess.check_output(["ffmpeg", "-v", "error", "-xerror", "-threads", "3", "-i", movie,
                                       "-filter_threads", "1", "-vf", "scale=320:180:flags=area", "-pix_fmt", "rgb24",
                                       "-f", "rawvideo", "pipe:1"])
    frames = np.frombuffer(decoded, dtype=np.uint8).reshape(len(expected), 180, 320, 3)
    stripe = frames[:, 172:174].astype(np.float32)
    centers = [(40 + i * 134 + 63) // 4 for i in range(len(TAKES))]
    blue = stripe[:, :, :, 2] - stripe[:, :, :, 0]
    active = np.stack([blue[:, :, x - 8:x + 8].mean((1, 2)) for x in centers], axis=1)
    assert np.array_equal(active.argmax(axis=1), expected)
    subject = frames[:, 15:171, 65:255].mean(3, dtype=np.float32)
    assert np.all((subject < 98).mean((1, 2)) > 0.02)
    motion = np.abs(np.diff(subject, axis=0)).mean((1, 2))
    for i, (clip, _, _, _) in enumerate(TAKES):
        assert motion[(expected[1:] == i) & (expected[:-1] == i)].max() > 0.7, (name, clip)
    print(name, "8 panels,", len(frames), "decoded frames,", len(TAKES), "takes passed", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=ROOT / "proof-astra/metrics.json")
    parser.add_argument("--models", type=Path, default=ROOT / "public/models")
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--media", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    report = {}
    for name in HEIGHTS:
        result = measure(Sample(name, args.models / (name + ".glb")), detailed=True)
        validate(name, result)
        if args.media:
            validate_media(args.out.parent, name)
        report[name] = result
        print(name, result["triangles"], "triangles,", result["joints"], "joints,",
              len(result["clips"]), "clips,", result["unique_clip_samples_checked"], "samples passed", flush=True)
    if args.verify:
        assert report == json.loads(args.out.read_text())
    else:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
