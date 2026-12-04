import json
import math
import os
import bpy
import numpy as np
from mathutils import Vector

INPUT_GLB = '/tmp/heavysim_arena_in.glb'
LIGHTS_JSON = '/tmp/heavysim_arena_lights.json'
OUT_DIR = '/var/lib/openbot/OpenBot/Shared/workspace/heavysim/HeavySim/public/models'
OUT_GLB = os.path.join(OUT_DIR, 'arena_static.glb')
OUT_LIGHTMAP = os.path.join(OUT_DIR, 'arena_lightmap.webp')
OUT_AO = os.path.join(OUT_DIR, 'arena_ao.webp')
BAKE_RES = 2048

MAT_ALBEDO = {
    'desert': (0.50, 0.25, 0.12),
    'concrete': (0.39, 0.33, 0.25),
    'concreteWall': (0.41, 0.35, 0.27),
    'concreteRampTop': (0.45, 0.38, 0.30),
    'redBarn': (0.38, 0.08, 0.05),
    'wood': (0.28, 0.16, 0.09),
    'hazard': (0.45, 0.28, 0.06),
    'containerMustard': (0.48, 0.27, 0.06),
    'containerSlate': (0.11, 0.17, 0.24),
    'darkSteel': (0.09, 0.085, 0.08),
    'hvac': (0.30, 0.28, 0.25),
    'exitSign': (0.20, 0.72, 0.58),
    'lockerFront': (0.24, 0.23, 0.21),
    'lockerBody': (0.22, 0.21, 0.19),
    'coneOrange': (0.62, 0.14, 0.04),
    'spawnInterior': (0.20, 0.18, 0.15),
    'warmEmissive': (1.00, 0.80, 0.50),
}


def three_to_blender(x: float, y: float, z: float) -> Vector:
    return Vector((x, -z, y))


def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_cycles() -> None:
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = 'OPENIMAGEDENOISE'
    except Exception:
        pass
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 1
    scene.cycles.transmission_bounces = 0
    scene.cycles.volume_bounces = 0
    scene.cycles.transparent_max_bounces = 0
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.03
    scene.render.bake.margin = 6
    scene.render.bake.margin_type = 'EXTEND'
    scene.render.bake.use_clear = True


def setup_world(strength: float) -> None:
    scene = bpy.context.scene
    world = bpy.data.worlds.new('ArenaWorld')
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new('ShaderNodeOutputWorld')
    bg = nt.nodes.new('ShaderNodeBackground')
    bg.inputs['Strength'].default_value = strength

    tex_coord = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.38, 0.16, 0.08, 1.0)
    e1 = ramp.color_ramp.elements.new(0.49)
    e1.color = (0.76, 0.52, 0.28, 1.0)
    e2 = ramp.color_ramp.elements.new(0.62)
    e2.color = (0.32, 0.52, 0.74, 1.0)
    ramp.color_ramp.elements[1].position = 1.0
    ramp.color_ramp.elements[1].color = (0.14, 0.30, 0.56, 1.0)

    map_range = nt.nodes.new('ShaderNodeMapRange')
    map_range.inputs['From Min'].default_value = -0.3
    map_range.inputs['From Max'].default_value = 0.85

    nt.links.new(tex_coord.outputs['Generated'], sep.inputs['Vector'])
    nt.links.new(sep.outputs['Z'], map_range.inputs['Value'])
    nt.links.new(map_range.outputs['Result'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
    nt.links.new(bg.outputs['Background'], out.inputs['Surface'])


def configure_materials(meshes, target_img) -> None:
    seen = set()
    for obj in meshes:
        for slot in obj.material_slots:
            mat = slot.material
            if not mat or mat.name in seen:
                continue
            seen.add(mat.name)
            base_key = mat.name.split('.')[0]
            col = MAT_ALBEDO.get(base_key, (0.38, 0.33, 0.26))
            mat.use_nodes = True
            nt = mat.node_tree
            nt.nodes.clear()

            out = nt.nodes.new('ShaderNodeOutputMaterial')
            if base_key == 'warmEmissive':
                em = nt.nodes.new('ShaderNodeEmission')
                em.inputs['Color'].default_value = (1.0, 0.76, 0.42, 1.0)
                em.inputs['Strength'].default_value = 3.2
                nt.links.new(em.outputs['Emission'], out.inputs['Surface'])
            elif base_key == 'exitSign':
                em = nt.nodes.new('ShaderNodeEmission')
                em.inputs['Color'].default_value = (0.35, 0.92, 0.74, 1.0)
                em.inputs['Strength'].default_value = 1.6
                nt.links.new(em.outputs['Emission'], out.inputs['Surface'])
            else:
                bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
                bsdf.inputs['Base Color'].default_value = (col[0], col[1], col[2], 1.0)
                bsdf.inputs['Roughness'].default_value = 0.88
                bsdf.inputs['Metallic'].default_value = 0.0
                nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])

            img_node = nt.nodes.new('ShaderNodeTexImage')
            img_node.name = 'BAKE_TARGET'
            img_node.image = target_img
            nt.nodes.active = img_node


def set_bake_target_image(meshes, target_img) -> None:
    seen = set()
    for obj in meshes:
        for slot in obj.material_slots:
            mat = slot.material
            if not mat or mat.name in seen:
                continue
            seen.add(mat.name)
            nt = mat.node_tree
            node = nt.nodes.get('BAKE_TARGET')
            if node:
                node.image = target_img
                nt.nodes.active = node


def create_lightmap_uvs(meshes) -> None:
    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        mesh = obj.data
        if len(mesh.uv_layers) == 0:
            mesh.uv_layers.new(name='UVMap')
        else:
            mesh.uv_layers[0].name = 'UVMap'
        lm_uv = mesh.uv_layers.get('UVMap_Lightmap')
        if lm_uv is None:
            lm_uv = mesh.uv_layers.new(name='UVMap_Lightmap')
        mesh.uv_layers.active = lm_uv
        obj.select_set(True)

    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(66.0),
        island_margin=0.002,
        area_weight=1.0,
        correct_aspect=True,
        scale_to_bounds=False,
    )
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(margin=0.003, rotate=True)
    bpy.ops.object.mode_set(mode='OBJECT')


def add_lights(lights_cfg):
    sun_cfg = lights_cfg['sunPos']
    sun_vec = three_to_blender(sun_cfg['x'], sun_cfg['y'], sun_cfg['z'])
    sun_data = bpy.data.lights.new('ArenaSun', type='SUN')
    sun_data.energy = 4.6
    sun_data.color = (1.0, 0.86, 0.66)
    sun_data.angle = math.radians(2.8)
    sun_obj = bpy.data.objects.new('ArenaSun', sun_data)
    bpy.context.collection.objects.link(sun_obj)
    sun_obj.location = sun_vec
    sun_obj.rotation_euler = (-sun_vec).to_track_quat('-Z', 'Y').to_euler()

    lamp_objs = []
    for idx, lp in enumerate(lights_cfg['lampLights']):
        pt_data = bpy.data.lights.new(f'ArenaLamp_{idx}', type='POINT')
        pt_data.energy = lp['power']
        pt_data.color = (1.0, 0.74, 0.42)
        pt_data.shadow_soft_size = lp['radius']
        pt_obj = bpy.data.objects.new(f'ArenaLamp_{idx}', pt_data)
        bpy.context.collection.objects.link(pt_obj)
        pt_obj.location = three_to_blender(lp['x'], lp['y'], lp['z'])
        lamp_objs.append(pt_obj)

    return sun_obj, lamp_objs


def image_to_array(img) -> np.ndarray:
    arr = np.empty(img.size[0] * img.size[1] * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    return arr.reshape((img.size[1], img.size[0], 4))


def linear_to_srgb(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1.0 / 2.4) - 0.055)


def save_webp(arr_rgba: np.ndarray, path: str, quality: int = 92) -> None:
    h, w, _ = arr_rgba.shape
    out_img = bpy.data.images.new('TMP_SAVE', width=w, height=h, alpha=False, float_buffer=False)
    out_img.colorspace_settings.name = 'Non-Color'
    out_img.pixels.foreach_set(arr_rgba.reshape(-1))
    scene = bpy.context.scene
    scene.render.image_settings.file_format = 'WEBP'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.quality = quality
    out_img.save_render(path, scene=scene)
    bpy.data.images.remove(out_img)


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(LIGHTS_JSON, 'r', encoding='utf-8') as f:
        lights_cfg = json.load(f)

    reset_scene()
    setup_cycles()
    bpy.ops.import_scene.gltf(filepath=INPUT_GLB)

    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    if not meshes:
        raise RuntimeError('No meshes imported from arena GLB')

    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    create_lightmap_uvs(meshes)

    img_indirect = bpy.data.images.new('BakeIndirect', width=BAKE_RES, height=BAKE_RES, alpha=False, float_buffer=True)
    img_lamps = bpy.data.images.new('BakeLamps', width=BAKE_RES, height=BAKE_RES, alpha=False, float_buffer=True)
    img_ao = bpy.data.images.new('BakeAO', width=BAKE_RES, height=BAKE_RES, alpha=False, float_buffer=True)

    configure_materials(meshes, img_indirect)
    sun_obj, lamp_objs = add_lights(lights_cfg)

    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]

    setup_world(strength=0.95)
    sun_obj.hide_render = False
    for lp in lamp_objs:
        lp.hide_render = True
    bpy.context.scene.cycles.samples = 36
    bpy.ops.object.bake(
        type='DIFFUSE',
        pass_filter={'INDIRECT'},
        margin=6,
        use_clear=True,
    )
    indirect_arr = image_to_array(img_indirect)

    set_bake_target_image(meshes, img_lamps)
    setup_world(strength=0.0)
    sun_obj.hide_render = True
    for lp in lamp_objs:
        lp.hide_render = False
    bpy.context.scene.cycles.samples = 24
    bpy.ops.object.bake(
        type='DIFFUSE',
        pass_filter={'DIRECT', 'INDIRECT'},
        margin=6,
        use_clear=True,
    )
    lamps_arr = image_to_array(img_lamps)

    set_bake_target_image(meshes, img_ao)
    bpy.context.scene.world.light_settings.distance = 140.0 if hasattr(bpy.context.scene.world, 'light_settings') else 140.0
    bpy.context.scene.cycles.samples = 32
    bpy.ops.object.bake(
        type='AO',
        margin=6,
        use_clear=True,
    )
    ao_arr = image_to_array(img_ao)

    combined_linear = np.clip(indirect_arr[:, :, :3] * 0.92 + lamps_arr[:, :, :3] * 1.15, 0.0, 2.0)
    lm_srgb = linear_to_srgb(combined_linear * 0.5)
    lm_out = np.ones((BAKE_RES, BAKE_RES, 4), dtype=np.float32)
    lm_out[:, :, :3] = lm_srgb
    save_webp(lm_out, OUT_LIGHTMAP, quality=92)

    ao_gray = np.clip(np.power(np.clip(ao_arr[:, :, 0], 0.0, 1.0), 1.18), 0.14, 1.0)
    ao_out = np.ones((BAKE_RES, BAKE_RES, 4), dtype=np.float32)
    ao_out[:, :, 0] = ao_gray
    ao_out[:, :, 1] = ao_gray
    ao_out[:, :, 2] = ao_gray
    save_webp(ao_out, OUT_AO, quality=90)

    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        mesh = obj.data
        mesh.uv_layers.active = mesh.uv_layers['UVMap']
        for slot in obj.material_slots:
            if slot.material and slot.material.use_nodes:
                nt = slot.material.node_tree
                node = nt.nodes.get('BAKE_TARGET')
                if node:
                    nt.nodes.remove(node)
        obj.select_set(True)

    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format='GLB',
        use_selection=True,
        export_texcoords=True,
        export_normals=True,
        export_materials='PLACEHOLDER',
        export_yup=True,
    )

    print(
        f'Baked arena successfully: GLB={os.path.getsize(OUT_GLB) // 1024}KB '
        f'LM={os.path.getsize(OUT_LIGHTMAP) // 1024}KB AO={os.path.getsize(OUT_AO) // 1024}KB'
    )


if __name__ == '__main__':
    main()
