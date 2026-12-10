import argparse
import os
import subprocess
import tempfile
from pathlib import Path

from optimize_heavysim_glbs import read_glb, write_glb

ACTORS = ("scout", "rocket_trooper", "pyro", "demoman", "heavy", "medic")
WEAPONS = ("scattergun", "rocket_launcher", "flamethrower", "grenade_launcher", "minigun", "medigun")


def triangles(doc):
    return sum(doc["accessors"][prim["indices"]]["count"] // 3
               for mesh in doc["meshes"] for prim in mesh["primitives"])


def skin_contract(doc):
    nodes = doc["nodes"]
    return (
        [[nodes[id]["name"] for id in skin["joints"]] for skin in doc.get("skins", [])],
        {a["name"]: sorted((nodes[c["target"]["node"]]["name"], c["target"]["path"])
                            for c in a["channels"]) for a in doc.get("animations", [])},
    )


def image_roles(doc):
    roles = {}
    for mat in doc["materials"]:
        pbr = mat["pbrMetallicRoughness"]
        for slot, albedo in ((pbr["baseColorTexture"], True),
                             (mat["normalTexture"], False),
                             (pbr["metallicRoughnessTexture"], False)):
            index = doc["textures"][slot["index"]]["extensions"]["EXT_texture_webp"]["source"]
            roles[doc["images"][index]["bufferView"]] = albedo
    return roles


def resize_textures(doc, source):
    roles = image_roles(doc)
    dest = bytearray()
    for index, fallback in enumerate(doc["bufferViews"]):
        view = fallback.get("extensions", {}).get("EXT_meshopt_compression", fallback)
        if view["buffer"] != 0:
            raise ValueError(f"Unexpected external buffer in view {index}")
        offset = view.get("byteOffset", 0)
        data = source[offset:offset + view["byteLength"]]
        if index in roles:
            albedo = roles[index]
            data = subprocess.run([
                "convert", "webp:-", "-filter", "Lanczos", "-resize", "50%" if albedo else "25%",
                "-quality", "82" if albedo else "76", "webp:-",
            ], input=data, stdout=subprocess.PIPE, check=True).stdout
        dest.extend(bytes(-len(dest) % 4))
        view.update(byteOffset=len(dest), byteLength=len(data))
        dest.extend(data)
    return dest


def optimize(src, dest, name, pack):
    original, _ = read_glb(src / f"{name}.glb")
    actor = name in ACTORS
    actor_targets = {
        "scout": (24000, "0.02"),
        "rocket_trooper": (16000, "0.05"),
        "pyro": (15000, "0.05"),
        "demoman": (16000, "0.05"),
        "heavy": (15000, "0.05"),
        "medic": (15000, "0.05"),
    }
    if actor:
        target, error = actor_targets[name]
        flags = ["-slb"]
    else:
        target, error = (3294, "0.01") if name == "flamethrower" else (3000, "0.3")
        flags = ["-sa"] if name == "flamethrower" else []
    with tempfile.TemporaryDirectory(prefix="combat-glb-", dir=dest) as temp:
        candidate = Path(temp) / f"{name}.glb"
        subprocess.run([*pack, "-i", src / candidate.name, "-o", candidate,
                        "-cc", "-kn", "-km", "-af", "30", "-ar", "12", *flags,
                        "-si", str(target / triangles(original)), "-se", error], check=True)
        doc, data = read_glb(candidate)
        bones, clips = skin_contract(doc)
        old_bones, old_clips = skin_contract(original)
        if bones != old_bones or clips != old_clips:
            raise ValueError(f"{name}: changed skin or animation channels")
        if actor and (max(map(len, bones)) >= 64 or not any(n.get("name") == "weapon_R" for n in doc["nodes"])):
            raise ValueError(f"{name}: invalid rig")
        count = triangles(doc)
        lo, hi = (12000, 26000) if actor else (2500, 3500)
        if not lo <= count <= hi:
            raise ValueError(f"{name}: {count} triangles outside {lo}..{hi}")
        write_glb(candidate, doc, resize_textures(doc, data))
        print(f"{name}: {count} triangles, {candidate.stat().st_size} bytes", flush=True)
        os.replace(candidate, dest / candidate.name)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--gltfpack", type=Path)
    args = parser.parse_args()
    if args.source.resolve() == args.destination.resolve():
        parser.error("Choose a separate output directory to preserve the source assets")
    args.destination.mkdir(parents=True, exist_ok=True)
    pack = [args.gltfpack] if args.gltfpack else ["npx", "--yes", "gltfpack@1.3.0"]
    for name in ACTORS + WEAPONS:
        optimize(args.source, args.destination, name, pack)


if __name__ == "__main__":
    main()
