import os
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
if os.environ.get("CHAR_LIBS"):
    sys.path.append(os.environ["CHAR_LIBS"])

BASIS = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)


def blender_point(target):
    return Vector(BASIS @ np.asarray(target, float))


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 30
    return scene


def mesh_object(name, pos, faces, uv=None, normals=None):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata((pos @ BASIS.T).tolist(), [], faces.tolist())
    mesh.polygons.foreach_set("use_smooth", np.ones(len(faces), dtype=bool))
    if uv is not None:
        layer = mesh.uv_layers.new(name="Cut")
        v = uv.copy().reshape(-1, 2)
        v[:, 1] = 1 - v[:, 1]
        layer.uv.foreach_set("vector", v.astype(np.float32).ravel())
    if normals is not None:
        mesh.normals_split_custom_set((normals.reshape(-1, 3) @ BASIS.T).tolist())
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def light(name, point, target, radius, power, tint):
    data = bpy.data.lights.new(name, "AREA")
    data.shape = "DISK"
    data.energy = power
    data.size = radius
    data.color = tint
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.location = blender_point(point)
    obj.rotation_euler = (blender_point(target) - obj.location).to_track_quat("-Z", "Y").to_euler()
    return obj


def setup(scene, samples=8):
    scene.render.engine = "CYCLES"
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.file_format = "PNG"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 2
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 1
    scene.render.use_persistent_data = True
    scene.world = bpy.data.worlds.new("Desert bounce")
    scene.world.color = (0.43, 0.46, 0.52)
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    target = [0, 46, 2]
    light("Softbox", [-53, 132, 76], target, 48, 160000, (1.0, 0.83, 0.68))
    light("Sky", [76, 82, 48], target, 64, 82000, (0.57, 0.75, 1.0))
    light("Kicker", [33, 105, -66], target, 39, 200000, (1.0, 0.92, 0.77))
    light("Bounce", [-10, 27, 105], target, 38, 26000, (1, 0.84, 0.73))
    camera = bpy.data.objects.new("Camera", bpy.data.cameras.new("Ortho"))
    bpy.context.collection.objects.link(camera)
    scene.camera = camera
    camera.data.type = "ORTHO"
    camera.data.clip_end = 1024
    return camera


def point(camera, target, yaw, pitch, width):
    az, el = np.deg2rad([yaw, pitch])
    view = np.array([np.sin(az) * np.cos(el), np.sin(el), np.cos(az) * np.cos(el)])
    camera.location = blender_point(np.array(target) + 220 * view)
    camera.rotation_euler = (-blender_point(view)).to_track_quat("-Z", "Y").to_euler()
    camera.data.ortho_scale = width


def still(scene, path, size):
    scene.render.resolution_x, scene.render.resolution_y = size
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def material(name, maps, metallic=1):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    graph = mat.node_tree
    bsdf = graph.nodes.get("Principled BSDF")
    def texture(path, loc, data=False):
        img = bpy.data.images.load(str(path), check_existing=True)
        if data:
            img.colorspace_settings.name = "Non-Color"
        tex = graph.nodes.new("ShaderNodeTexImage")
        tex.image = img
        tex.location = loc
        return tex.outputs[0]
    graph.links.new(texture(maps[0], (-750, 280)), bsdf.inputs["Base Color"])
    if maps[1]:
        normal = graph.nodes.new("ShaderNodeNormalMap")
        normal.location = (-336, -410)
        graph.links.new(texture(maps[1], (-750, -370), True), normal.inputs["Color"])
        graph.links.new(normal.outputs[0], bsdf.inputs["Normal"])
    if maps[2]:
        split = graph.nodes.new("ShaderNodeSeparateColor")
        split.location = (-450, -40)
        graph.links.new(texture(maps[2], (-750, -50), True), split.inputs[0])
        graph.links.new(split.outputs[1], bsdf.inputs["Roughness"])
        m = split.outputs[2]
        if metallic != 1:
            multiply = graph.nodes.new("ShaderNodeMath")
            multiply.operation = "MULTIPLY"
            multiply.inputs[1].default_value = metallic
            graph.links.new(m, multiply.inputs[0])
            m = multiply.outputs[0]
        graph.links.new(m, bsdf.inputs["Metallic"])
    return mat


def weapon(name):
    from equipment import weapon_mesh, WEAPONS
    p, f, uv, maps, factors = weapon_mesh(WEAPONS[name])
    obj = mesh_object(WEAPONS[name], p, f, uv[f])
    obj.data.materials.append(material(WEAPONS[name], maps, factors[7]))
    return obj


class Playback:
    def __init__(self, name):
        from equipment import ROOT
        self.name = name
        self.scene = clear()
        bpy.ops.import_scene.gltf(filepath=str(ROOT / "public/models" / (name + ".glb")), bone_heuristic="BLENDER")
        self.arm, = [obj for obj in self.scene.objects if obj.type == "ARMATURE"]
        self.arm.animation_data.use_nla = False
        self.body = bpy.data.objects[name]
        self.gun = weapon(name)
        self.socket = self.arm.pose.bones["weapon_R"]
        self.action = None
        self.set("idle", 0)

    def set(self, clip, time):
        if self.action != clip:
            self.arm.animation_data.action = None
            for bone in self.arm.pose.bones:
                bone.matrix_basis = Matrix.Identity(4)
            self.arm.animation_data.action = bpy.data.actions[clip]
            self.action = clip
        frame = int(time)
        self.scene.frame_set(frame, subframe=time - frame)
        self.sync_weapon()

    def sync_weapon(self):
        orient = Matrix(BASIS.T).to_4x4()
        self.gun.matrix_world = self.arm.matrix_world @ self.socket.matrix @ orient
        bpy.context.view_layer.update()
