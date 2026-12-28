import json
import struct

import numpy as np

COMPONENTS = {5120: "i1", 5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
DIMENSIONS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


class Glb:
    def __init__(self, path):
        raw = path.read_bytes()
        magic, version, size, json_size, tag = struct.unpack_from("<4s3I4s", raw)
        assert (magic, version, size, tag) == (b"glTF", 2, len(raw), b"JSON")
        end = 20 + json_size
        self.doc = json.loads(raw[20:end])
        self.data = bytearray(raw[end + 8:])

    def accessor(self, index):
        acc = self.doc["accessors"][index]
        view = self.doc["bufferViews"][acc["bufferView"]]
        start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        dtype = np.dtype(COMPONENTS[acc["componentType"]])
        width = DIMENSIONS[acc["type"]]
        stride = view.get("byteStride", width * dtype.itemsize)
        return np.ndarray((acc["count"], width), dtype, self.data, start, (stride, dtype.itemsize))

    def image(self, index):
        image = self.doc["images"][index]
        view = self.doc["bufferViews"][image["bufferView"]]
        start = view.get("byteOffset", 0)
        return self.data[start:start + view["byteLength"]]

    def paint(self, name, paths):
        doc = self.doc
        doc["images"], doc["textures"] = [], []
        for ext in ("extensionsUsed", "extensionsRequired"):
            doc.setdefault(ext, []).append("EXT_texture_webp")
        for key in ("albedo", "normal", "orm"):
            data = paths[key].read_bytes()
            assert data[:4] == b"RIFF" and data[8:12] == b"WEBP"
            self.data.extend(b"\0" * (-len(self.data) % 4))
            view = {"buffer": 0, "byteOffset": len(self.data), "byteLength": len(data)}
            doc["images"].append({"name": key, "mimeType": "image/webp", "bufferView": len(doc["bufferViews"])})
            doc["bufferViews"].append(view)
            self.data.extend(data)
            doc["textures"].append({"extensions": {"EXT_texture_webp": {"source": len(doc["textures"])}}})
        doc["materials"] = [{
            "name": name + "_field",
            "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicRoughnessTexture": {"index": 2}},
            "normalTexture": {"index": 1},
            "occlusionTexture": {"index": 2},
        }]
        for mesh in doc["meshes"]:
            for prim in mesh["primitives"]:
                prim["material"] = 0

    def root_body(self):
        nodes = self.doc["nodes"]
        scene, = self.doc["scenes"]
        body, = [i for i, node in enumerate(nodes) if "skin" in node]
        if body in scene["nodes"]:
            return
        parent, = [nodes[i] for i in scene["nodes"] if body in nodes[i].get("children", [])]
        assert not {"matrix", "translation", "rotation", "scale"}.intersection(parent)
        parent["children"].remove(body)
        scene["nodes"].append(body)

    def finish(self, clips):
        doc = self.doc
        for node in doc["nodes"]:
            assert np.allclose(node.get("scale", [1, 1, 1]), 1, atol=1e-5)
            node.pop("scale", None)
        found = {}
        for anim in doc["animations"]:
            name = anim["name"]
            if name not in clips:
                continue
            samplers, channels = [], []
            for ch in anim["channels"]:
                sampler = anim["samplers"][ch["sampler"]]
                path = ch["target"]["path"]
                data = self.accessor(sampler["output"])
                if path == "scale":
                    assert np.allclose(data, 1, atol=1e-5)
                    continue
                node = doc["nodes"][ch["target"]["node"]]
                if path == "rotation":
                    data[:] /= np.linalg.norm(data, axis=1, keepdims=True)
                    default = node.get(path, [0, 0, 0, 1])
                    if np.max(np.minimum(np.linalg.norm(data - default, axis=1), np.linalg.norm(data + default, axis=1))) < 2e-6:
                        continue
                if path == "translation":
                    default = node.get(path, [0, 0, 0])
                    if np.max(np.abs(data - default)) < 0.00014:
                        continue
                sampler["interpolation"] = "LINEAR"
                ch["sampler"] = len(samplers)
                samplers.append(sampler)
                channels.append(ch)
            anim["samplers"], anim["channels"] = samplers, channels
            found[name] = anim
        if set(found) != set(clips):
            raise ValueError((set(clips) - set(found), [a["name"] for a in doc["animations"]]))
        doc["animations"] = [found[name] for name in clips]
        self.compact()

    def compact(self):
        doc = self.doc
        refs = []
        for mesh in doc["meshes"]:
            for p in mesh["primitives"]:
                refs.append((p, "indices"))
                refs.extend((p["attributes"], name) for name in p["attributes"])
        refs.extend((skin, "inverseBindMatrices") for skin in doc["skins"])
        for anim in doc["animations"]:
            refs.extend((s, k) for s in anim["samplers"] for k in ("input", "output"))
        used = sorted({obj[key] for obj, key in refs})
        ids = {old: new for new, old in enumerate(used)}
        doc["accessors"] = [doc["accessors"][i] for i in used]
        for obj, key in refs:
            obj[key] = ids[obj[key]]
        items = doc["accessors"] + doc.get("images", [])
        views, taken, data = [], {}, bytearray()
        for item in items:
            i = item["bufferView"]
            if i not in taken:
                v = doc["bufferViews"][i]
                off = v.get("byteOffset", 0)
                data.extend(b"\0" * (-len(data) % 4))
                v["byteOffset"] = len(data)
                data.extend(self.data[off:off + v["byteLength"]])
                taken[i] = len(views)
                views.append(v)
            item["bufferView"] = taken[i]
        doc["bufferViews"], self.data = views, data

    def save(self, path):
        self.doc["buffers"] = [{"byteLength": len(self.data)}]
        text = json.dumps(self.doc, separators=(",", ":"), allow_nan=False).encode()
        text += b" " * (-len(text) % 4)
        block = self.data + b"\0" * (-len(self.data) % 4)
        with path.open("wb") as file:
            file.write(struct.pack("<4s3I4s", b"glTF", 2, len(text) + len(block) + 28, len(text), b"JSON"))
            file.write(text)
            file.write(struct.pack("<I4s", len(block), b"BIN\0"))
            file.write(block)
