const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const hud = Object.fromEntries(all('[data-el]').map(el => [el.dataset.el, el]));
const canvas = $('#game-canvas');
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const slots = [
  'arena_static', 'heavy_ammo_crate_v2', 'field_med_cabinet', 'minigun_pov',
  'scout', 'rocket_trooper', 'pyro', 'demoman', 'heavy', 'medic',
  'scattergun', 'rocket_launcher', 'flamethrower', 'grenade_launcher', 'minigun', 'medigun',
  'medkit_3d', 'shell_3d', 'bullet_decal_a', 'bullet_decal_b'
];
const REQUIRED_SLOTS = 16;
const MAT_FLAG_HEAT_TIP = 1;
const MAT_FLAG_DECAL = 16;
const MAT_FLAG_HAS_ORM_AO = 64;
const DRAW_FLAG_SKINNED = 1;
const DRAW_FLAG_VIEWMODEL = 2;
const DRAW_FLAG_ALPHA_BLEND = 4;
const DRAW_FLAG_DOUBLE_SIDED = 8;
const DRAW_FLAG_HEAT_TIP = 16;
const DRAW_FLAG_DECAL = 32;
const DRAW_FLAG_NO_SHADOW = 64;
const SHADOW_EXCLUSIONS = DRAW_FLAG_VIEWMODEL | DRAW_FLAG_ALPHA_BLEND | DRAW_FLAG_DECAL | DRAW_FLAG_NO_SHADOW;
const SUN_VIEW_PROJECTION = new Float32Array([
  0.000536990546, -0.000616404929, -0.000399265343, 0,
  0, 0.000572654151, -0.000635753276, 0,
  -0.000775653011, -0.000426741874, -0.000276414468, 0,
  0, -0.018324932847, -0.226124995915, 1
]);

async function resource(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} (${res.status})`);
  return res;
}

const seed = () => crypto.getRandomValues(new Uint32Array(1))[0];

async function loadClient() {
  const response = await resource('/wasm/heavysim_client.wasm');
  const { instance } = response.headers.get('content-type') === 'application/wasm'
    ? await WebAssembly.instantiateStreaming(response, {})
    : await WebAssembly.instantiate(await response.arrayBuffer(), {});
  const wasm = instance.exports;
  const handle = wasm.client_init(seed());
  if (!handle) throw new Error('Blood client initialization failed');

  function send(fn, bytes, ...args) {
    const ptr = wasm.client_alloc(bytes.length) >>> 0;
    try {
      new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
      const status = fn(handle, ...args, ptr, bytes.length);
      if (status < 0) {
        const source = fn === wasm.client_load_asset ? slots[args[0]] : 'settings';
        throw new Error(`Blood client rejected ${source} (${status})`);
      }
    } finally {
      wasm.client_free(ptr, bytes.length);
    }
  }

  function reader(key, Type, unit, optional = false) {
    const pointer = wasm[`client_${key}_ptr`];
    const length = wasm[`client_${key}_${unit}len`];
    if (optional && (!pointer || !length)) {
      const empty = new Type(0);
      return () => empty;
    }
    return () => {
      const size = length(handle);
      const offset = pointer(handle) >>> 0;
      return new Type(wasm.memory.buffer, offset, size);
    };
  }

  function json(key) {
    const read = reader(key + '_json', Uint8Array, '');
    return () => {
      const data = read();
      return data.length ? JSON.parse(decoder.decode(data)) : null;
    };
  }

  return {
    asset: (slot, bytes) => send(wasm.client_load_asset, bytes, slot),
    configure: value => send(wasm.client_set_settings_json, encoder.encode(JSON.stringify(value))),
    start: nonce => send(wasm.client_start_run, encoder.encode(nonce), seed()),
    viewport: (w, h) => wasm.client_set_viewport(handle, w, h),
    input: mask => wasm.client_set_input(handle, mask),
    mouse: (dx, dy) => wasm.client_mouse_delta(handle, dx, dy),
    pause: () => wasm.client_pause(handle),
    resume: () => wasm.client_resume(handle),
    menu: () => wasm.client_return_menu(handle),
    step: () => wasm.client_step_frame(handle, performance.now()),
    destroy: () => wasm.client_destroy(handle),
    camera: reader('camera_f32', Float32Array, ''),
    commands: reader('draw_cmds', Uint32Array, 'u32_'),
    matrices: reader('instance_mats', Float32Array, 'f32_'),
    params: reader('instance_params', Float32Array, 'f32_'),
    skin: reader('skin_mats', Float32Array, 'f32_'),
    vertices: reader('billboard_verts', Float32Array, 'f32_'),
    indices: reader('billboard_indices', Uint32Array, 'u32_'),
    vmVertices: reader('vm_billboard_verts', Float32Array, 'f32_', true),
    vmIndices: reader('vm_billboard_indices', Uint32Array, 'u32_', true),
    hud: json('hud'), audio: json('audio'), submission: json('run_submit'), debug: json('debug')
  };
}

async function program(gl, name) {
  const id = gl.createProgram();
  await Promise.all(['vert', 'frag'].map(async stage => {
    const file = `/shaders/${name}.${stage}.glsl`;
    const shader = gl.createShader(stage === 'vert' ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER);
    gl.shaderSource(shader, await (await resource(file)).text());
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(file + ' ' + gl.getShaderInfoLog(shader));
    }
    gl.attachShader(id, shader);
    gl.deleteShader(shader);
  }));
  gl.linkProgram(id);
  if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(id));
  const uniforms = {};
  const count = gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const { name } = gl.getActiveUniform(id, i);
    uniforms[name] = gl.getUniformLocation(id, name);
  }
  return { id, ...uniforms };
}

function textureLoader(gl) {
  const cache = new Map();
  const ext = gl.getExtension('EXT_texture_filter_anisotropic');
  const anisotropy = ext && Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT));
  async function upload(path, srgb, wrap) {
    const bitmap = await createImageBitmap(await (await resource(path)).blob(), {
      colorSpaceConversion: 'none', premultiplyAlpha: 'none'
    });
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    bitmap.close();
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, anisotropy);
    gl.generateMipmap(gl.TEXTURE_2D);
    return texture;
  }
  const white = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, white);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4).fill(255));
  return (path, srgb = false, decal = false) => {
    if (!path) return white;
    const clamp = decal || /decal|sign|contact_?ao|emblem|arena_(lightmap|ao)/i.test(path);
    const wrap = clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT;
    const key = path + ':' + srgb + ':' + wrap;
    if (!cache.has(key)) cache.set(key, upload(path, srgb, wrap));
    return cache.get(key);
  };
}

function geometry(gl, stride, layout, vertices, indices) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer();
  const ebo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
  if (vertices) {
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  }
  let offset = 0;
  layout.forEach((size, location) => {
    if (!size) return;
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride * 4, offset);
    offset += size * 4;
  });
  gl.bindVertexArray(null);
  return { vao, vbo, ebo, stride, count: indices?.length };
}

async function parseAsset(gl, buffer, texture) {
  const words = new Uint32Array(buffer);
  const [, version, meshCount, materialCount, textureCount, joints] = words;
  if (words[0] !== 0x4e425348 || version !== 1 || joints > 64) throw new Error('Invalid HSBN v1 asset');
  let cursor = 12;
  const paths = [];
  for (let i = 0; i < textureCount; i++) {
    const size = words[cursor++];
    const path = decoder.decode(new Uint8Array(buffer, cursor * 4, size));
    paths.push(path.startsWith('assets/') ? '/assets/' + path : '/' + path.replace(/^\//, ''));
    cursor += Math.ceil(size / 4);
  }
  const materials = [];
  for (let i = 0; i < materialCount; i++, cursor += 18) {
    const values = new Float32Array(buffer, cursor * 4, 18);
    const albedo = paths[words[cursor + 9]];
    const normal = paths[words[cursor + 10]];
    const mr = paths[words[cursor + 11]];
    const flags = words[cursor + 12];
    const decal = !!(flags & MAT_FLAG_DECAL);
    materials.push({
      base: values.slice(0, 4), emissive: values.slice(4, 7),
      metalRough: values.slice(7, 9), uv: values.slice(13, 17),
      flags, hasNormal: !!normal, emissiveOnly: values[4] + values[5] + values[6] > 0,
      maps: Promise.all([texture(albedo, true, decal), texture(normal, false, decal), texture(mr, false, decal)])
    });
  }
  const layouts = { 8: [3, 3, 2], 10: [3, 3, 2, 2], 16: [3, 3, 2, 0, 4, 4] };
  const meshes = [];
  for (let i = 0; i < meshCount; i++) {
    const vertexCount = words[cursor + 2];
    const indexCount = words[cursor + 3];
    const stride = words[cursor + 4];
    const bounds = new Float32Array(buffer, (cursor + 5) * 4, 6);
    if (!layouts[stride]) throw new Error(`Unsupported HSBN stride ${stride}`);
    cursor += 11;
    const vertices = new Float32Array(buffer, cursor * 4, vertexCount * stride);
    cursor += vertices.length;
    const indices = new Uint32Array(buffer, cursor * 4, indexCount);
    cursor += indexCount;
    const mesh = geometry(gl, stride, layouts[stride], vertices, indices);
    mesh.zBounds = [bounds[2], bounds[5]];
    meshes.push(mesh);
  }
  await Promise.all(materials.map(async material => { material.maps = await material.maps; }));
  return { meshes, materials, joints };
}

async function loadAssets(gl, clientReady, texture) {
  const manifest = await (await resource('/assets/pack_manifest.json')).json();
  if (manifest.version !== 1) throw new Error('Unknown asset pack version');
  const entries = new Map(manifest.assets.map(entry => [entry.name, entry]));
  if (entries.size !== manifest.assets.length || entries.size !== manifest.asset_count) {
    throw new Error('Invalid asset manifest count');
  }
  return Promise.all(slots.map(async (name, slot) => {
    const entry = entries.get(name);
    if (!entry && slot >= REQUIRED_SLOTS) return null;
    if (!entry) throw new Error(`Missing asset ${name}`);
    if (entry.hsbin !== name + '.hsbin') throw new Error(`Invalid asset path for ${name}`);
    const buffer = await (await resource('/assets/' + entry.hsbin)).arrayBuffer();
    if (buffer.byteLength !== entry.bytes) throw new Error(`Incomplete asset ${name}`);
    const client = await clientReady;
    client.asset(slot, new Uint8Array(buffer));
    return parseAsset(gl, buffer, texture);
  }));
}

function shadowTarget(gl) {
  const framebuffer = gl.createFramebuffer();
  const depth = gl.createTexture();
  gl.activeTexture(gl.TEXTURE5);
  gl.bindTexture(gl.TEXTURE_2D, depth);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  let size = -1;
  return function begin(quality) {
    const next = quality === 'fast' ? 0 : quality === 'high' ? 2048 : 1024;
    if (next) gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    if (size !== next) {
      gl.activeTexture(gl.TEXTURE5);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, next || 1, next || 1, 0,
        gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      if (next && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('Incomplete shadow framebuffer');
      }
      size = next;
    }
    return size;
  };
}

async function renderer(clientReady) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: settings.graphicsQuality !== 'fast' });
  if (!gl) throw new Error('WebGL2 unavailable. Enable hardware acceleration and reload.');
  const texture = textureLoader(gl);
  const [client, sky, scene, shadow, vfx, assets, lightmap, ao] = await Promise.all([
    clientReady, program(gl, 'sky'), program(gl, 'scene'), program(gl, 'shadow'), program(gl, 'vfx'),
    loadAssets(gl, clientReady, texture), texture('/models/arena_lightmap.webp', true), texture('/models/arena_ao.webp')
  ]);
  const fallback = {
    base: [1, 1, 1, 1], emissive: [0, 0, 0], metalRough: [0, 1],
    uv: [1, 1, 0, 0], maps: [texture(), texture(), texture()], flags: 0, hasNormal: false
  };
  const fx = geometry(gl, 9, [3, 2, 4]);
  const beginShadow = shadowTarget(gl);
  for (const shader of [shadow, scene]) {
    gl.useProgram(shader.id);
    gl.uniformBlockBinding(shader.id, gl.getUniformBlockIndex(shader.id, 'Skin'), 0);
    gl.uniformMatrix4fv(shader.uLightViewProj, false, SUN_VIEW_PROJECTION);
  }
  const palette = gl.createBuffer();
  gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, palette);
  gl.bufferData(gl.UNIFORM_BUFFER, 64 * 16 * 4, gl.DYNAMIC_DRAW);
  const samplers = [scene.uAlbedo, scene.uNormal, scene.uMetalRough, scene.uLightmap, scene.uAo, scene.uShadowMap];
  samplers.forEach((location, i) => gl.uniform1i(location, i));
  function bind(map, unit) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, map);
  }
  bind(lightmap, 3);
  bind(ao, 4);
  const stats = { drawCalls: 0, triangles: 0, shadowMapSize: 0, errors: 0, lastError: 0 };
  function draw(count) {
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
    stats.drawCalls++;
    stats.triangles += count / 3;
  }

  function effects(camera, viewmodel) {
    const indices = viewmodel ? client.vmIndices() : client.indices();
    if (!indices.length) return;
    const vertices = viewmodel ? client.vmVertices() : client.vertices();
    if (!vertices.length) return;
    gl.useProgram(vfx.id);
    gl.uniformMatrix4fv(vfx.uViewProj, false, camera, viewmodel ? 48 : 32, 16);
    gl.bindVertexArray(fx.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, fx.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STREAM_DRAW);
    gl.disable(gl.CULL_FACE);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    draw(indices.length);
  }

  function render(camera) {
    stats.drawCalls = stats.triangles = 1;
    const commands = client.commands();
    const matrices = client.matrices();
    const params = client.params();
    const skin = client.skin();
    let paletteOffset = -1;
    let currentMaterial;
    function surface(mesh, material, flags) {
      gl.uniform1i(scene.uBaked, mesh.stride === 10 && !material.emissiveOnly);
      const heat = !!((flags & DRAW_FLAG_HEAT_TIP) || (material.flags & MAT_FLAG_HEAT_TIP));
      gl.uniform1i(scene.uHeatTip, heat);
      if (heat) gl.uniform2fv(scene.uHeatBounds, mesh.zBounds);
      if (material === currentMaterial) return;
      currentMaterial = material;
      gl.uniform4fv(scene.uBase, material.base);
      gl.uniform3fv(scene.uEmissive, material.emissive);
      gl.uniform2fv(scene.uMetallicRoughness, material.metalRough);
      gl.uniform4fv(scene.uUvTransform, material.uv);
      gl.uniform1i(scene.uHasNormal, material.hasNormal);
      gl.uniform1i(scene.uHasOrmAo, !!(material.flags & MAT_FLAG_HAS_ORM_AO));
      material.maps.forEach(bind);
    }

    function pass(shader, layerFlags = 0) {
      for (let i = 0; i < commands.length; i += 8) {
        const flags = commands[i + 6];
        const first = commands[i + 3];
        const faded = params[first * 4 + 2] < 1;
        if (shader === shadow) {
          if ((flags & SHADOW_EXCLUSIONS) || faded) continue;
        } else {
          const viewmodel = flags & DRAW_FLAG_VIEWMODEL;
          const alpha = faded ? DRAW_FLAG_ALPHA_BLEND : flags & DRAW_FLAG_ALPHA_BLEND;
          const layer = !viewmodel && (flags & DRAW_FLAG_DECAL) ? DRAW_FLAG_DECAL : viewmodel | alpha;
          if (layer !== layerFlags) continue;
        }
        const asset = assets[commands[i]];
        if (asset === null) continue;
        const mesh = asset.meshes[commands[i + 1]];
        const skinned = mesh.stride === 16 && !!(flags & DRAW_FLAG_SKINNED);
        gl.uniform1i(shader.uSkinned, skinned);
        if (skinned && paletteOffset !== commands[i + 5]) {
          paletteOffset = commands[i + 5];
          gl.bufferSubData(gl.UNIFORM_BUFFER, 0, skin, paletteOffset * 16, asset.joints * 16);
        }
        if (flags & DRAW_FLAG_DOUBLE_SIDED) gl.disable(gl.CULL_FACE);
        else gl.enable(gl.CULL_FACE);
        if (shader === scene) surface(mesh, asset.materials[commands[i + 2]] ?? fallback, flags);
        gl.bindVertexArray(mesh.vao);
        for (let j = first; j < first + commands[i + 4]; j++) {
          gl.uniformMatrix4fv(shader.uModel, false, matrices, j * 16, 16);
          if (shader === scene) gl.uniform4fv(scene.uParams, params, j * 4, 4);
          draw(mesh.count);
        }
      }
    }

    stats.shadowMapSize = beginShadow(settings.graphicsQuality);
    if (stats.shadowMapSize) {
      gl.viewport(0, 0, stats.shadowMapSize, stats.shadowMapSize);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(2, 4);
      gl.useProgram(shadow.id);
      pass(shadow);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(null);
    gl.useProgram(sky.id);
    gl.uniformMatrix4fv(sky.uView, false, camera, 0, 16);
    gl.uniformMatrix4fv(sky.uProj, false, camera, 16, 16);
    gl.uniform1f(sky.uElapsed, camera[67]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);

    function layer(viewmodel) {
      const layerFlags = viewmodel ? DRAW_FLAG_VIEWMODEL : 0;
      gl.useProgram(scene.id);
      gl.uniform1i(scene.uViewmodel, viewmodel);
      gl.uniform1i(scene.uShadowsEnabled, !viewmodel && stats.shadowMapSize > 0);
      if (viewmodel) {
        gl.uniform3f(scene.uEye, 0, 0, 0);
        gl.uniform1f(scene.uMuzzleFlash, camera[68] ?? 0);
        gl.uniform1f(scene.uFireHeat, camera[69] ?? 0);
      } else {
        gl.uniform3fv(scene.uEye, camera, 64, 3);
      }
      gl.uniformMatrix4fv(scene.uViewProj, false, camera, viewmodel ? 48 : 32, 16);
      pass(scene, layerFlags);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      if (!viewmodel) {
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-2, -2);
        pass(scene, DRAW_FLAG_DECAL);
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }
      pass(scene, layerFlags | DRAW_FLAG_ALPHA_BLEND);
      effects(camera, viewmodel);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    layer(false);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    layer(true);
  }

  function debug() {
    const error = gl.getError();
    if (error) {
      stats.errors++;
      stats.lastError = error;
    }
    return { ...stats, width: canvas.width, height: canvas.height };
  }
  return { render, debug };
}

let client;
let gpu;
let loading;
let sound;
let mode = 'menu';
let active = false;
let pending = false;
let session;
let animation;
const settingsKey = 'tf2_heavy_arena_settings_v1';
const cookieKey = 'heavysim_settings_v1';
const callsignKey = 'heavysim_callsign_v1';

function stored(key, cookie = key) {
  const values = [];
  try {
    const local = localStorage.getItem(key);
    if (local) values.push(local);
  } catch {}
  try {
    for (const part of document.cookie.split('; ')) {
      if (part.startsWith(cookie + '=')) values.push(decodeURIComponent(part.slice(cookie.length + 1)));
    }
  } catch {}
  return values;
}

function persist(key, value, cookie = key) {
  try { localStorage.setItem(key, value); } catch {}
  try {
    const domain = /(^|\.)playheavysim\.com$/i.test(location.hostname) ? '; Domain=.playheavysim.com' : '';
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${cookie}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax${domain}${secure}`;
  } catch {}
}

function label(el, value) {
  const text = String(value);
  if (el.textContent !== text) el.textContent = text;
}
const put = (key, value) => label(hud[key], value);
const percent = value => Math.round(value * 100) + '%';
const duration = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
const clone = id => document.getElementById(id).content.firstElementChild.cloneNode(true);

const defaults = {
  sensitivity: 1.75, mYaw: 0.022, mouseDpi: 800, fovDesired: 90, viewmodelFov: 70,
  drawViewmodel: true, combatTextBatching: true, screenShake: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  crosshairStyle: 'tf2-classic', crosshairColor: '#5dff7b', crosshairSize: 1, showHitmarker: true,
  graphicsQuality: 'balanced', refreshRate: 'auto', audioEnabled: true, masterVolume: 0.35,
  minigunVolume: 0.35, hitsoundEnabled: true, hitsoundVolume: 0.45, deathSoundEnabled: true, deathSoundVolume: 0.6
};
const controls = {
  'sens-input': 'sensitivity', 'sens-slider': 'sensitivity', 'myaw-input': 'mYaw',
  'fov-slider': 'fovDesired', 'vmfov-slider': 'viewmodelFov', 'draw-vm-check': 'drawViewmodel',
  'batch-text-check': 'combatTextBatching', 'screen-shake-check': 'screenShake',
  'ch-size-slider': 'crosshairSize', 'show-hitmarker-check': 'showHitmarker',
  'audio-toggle': 'audioEnabled', 'master-vol-slider': 'masterVolume', 'minigun-vol-slider': 'minigunVolume',
  'hitsound-toggle': 'hitsoundEnabled', 'hitsound-vol-slider': 'hitsoundVolume',
  'deathsound-toggle': 'deathSoundEnabled', 'deathsound-vol-slider': 'deathSoundVolume'
};
const presets = {
  'sens-preset': 'sensitivity', 'dpi-preset': 'mouseDpi', 'ch-style': 'crosshairStyle',
  'ch-color': 'crosshairColor', 'gfx-quality': 'graphicsQuality', 'refresh-rate': 'refreshRate'
};
const buttons = Object.entries(presets).flatMap(([attr, key]) => all(`[data-${attr}]`).map(el => {
  const raw = el.getAttribute('data-' + attr);
  return { el, key, value: Number(raw) || raw };
}));

function readSettings() {
  let latest = {};
  let time = -1;
  for (const raw of stored(settingsKey, cookieKey)) {
    try {
      const saved = JSON.parse(raw);
      const stamp = saved.savedAt ?? saved._savedAt ?? 0;
      if (stamp >= time) {
        latest = saved.settings ?? saved;
        time = stamp;
      }
    } catch {}
  }
  const settings = { ...defaults };
  for (const [name, key] of Object.entries(controls)) {
    const el = hud[name];
    const value = latest[key];
    if (el.type === 'checkbox') {
      if (typeof value === 'boolean') settings[key] = value;
    } else if (Number.isFinite(value)) {
      settings[key] = Math.min(+el.max, Math.max(+el.min, value));
    }
  }
  for (const { key, value } of buttons) {
    if (String(latest[key]) === String(value)) settings[key] = value;
  }
  if (Number.isInteger(latest.mouseDpi)) settings.mouseDpi = Math.min(12800, Math.max(100, latest.mouseDpi));
  if (/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(latest.crosshairColor)) settings.crosshairColor = latest.crosshairColor;
  return settings;
}
const settings = readSettings();
const resolution = { fast: 1, balanced: 1.25, high: 1.5 };

function resize() {
  if (!client || !active) return;
  const scale = settings.graphicsQuality === 'fast' ? 1 : Math.min(devicePixelRatio, resolution[settings.graphicsQuality]);
  const width = Math.max(1, Math.round(innerWidth * scale));
  const height = Math.max(1, Math.round(innerHeight * scale));
  if (width !== canvas.width || height !== canvas.height) {
    canvas.width = width;
    canvas.height = height;
  }
  client.viewport(width, height);
}

function showSettings() {
  for (const [name, key] of Object.entries(controls)) {
    const el = hud[name];
    if (el.type === 'checkbox') el.checked = settings[key];
    else if (el !== document.activeElement || el.type === 'range') el.value = settings[key];
  }
  for (const { el, key, value } of buttons) {
    const selected = settings[key] === value;
    el.classList.toggle('is-active', selected);
    el.setAttribute('aria-pressed', selected);
  }
  const { sensitivity, mYaw, mouseDpi, crosshairSize, crosshairColor, crosshairStyle, refreshRate } = settings;
  hud['myaw-reset'].classList.toggle('is-active', mYaw === defaults.mYaw);
  put('aim-cm360', (360 * 2.54 / (sensitivity * mYaw * mouseDpi)).toFixed(1) + ' cm/360°');
  put('aim-dpi-label', mouseDpi);
  put('fov-readout', settings.fovDesired + '°');
  put('vmfov-readout', settings.viewmodelFov + '°');
  put('ch-size-readout', crosshairSize.toFixed(2) + 'x');
  put('gfx-hint', 'Render scale up to ' + resolution[settings.graphicsQuality] + '×');
  put('refresh-readout', refreshRate === 'auto' ? 'Auto' : refreshRate + ' Hz');
  for (const name of ['master', 'minigun', 'hitsound', 'deathsound']) {
    put(name + '-vol-readout', percent(settings[controls[name + '-vol-slider']]));
  }
  for (const el of [hud.crosshair, hud['ch-preview']]) {
    el.style.setProperty('--ch-color', crosshairColor);
    el.style.setProperty('--ch-size', crosshairSize);
    el.replaceChildren(clone('ch-' + crosshairStyle));
  }
}

function change(key, value) {
  settings[key] = value;
  persist(settingsKey, JSON.stringify({ ...settings, _savedAt: Date.now() }), cookieKey);
  showSettings();
  client?.configure(settings);
  if (key === 'graphicsQuality') resize();
  sound?.volume();
}
for (const [name, key] of Object.entries(controls)) {
  const el = hud[name];
  el.oninput = () => {
    if (el.type === 'checkbox') change(key, el.checked);
    else if (el.value && el.validity.valid) change(key, el.valueAsNumber);
  };
  if (el.type === 'number') el.onblur = () => { el.value = settings[key]; };
}
for (const { el, key, value } of buttons) el.onclick = () => change(key, value);
hud['myaw-reset'].onclick = () => change('mYaw', defaults.mYaw);
showSettings();
window.addEventListener('resize', resize);

const samples = [
  'minigun_spinup', 'minigun_spin', 'minigun_fire', 'minigun_spindown',
  'rocket_fire', 'grenade_fire', 'shotgun_fire', 'flame_burst', 'explosion',
  'hitsound', 'killsound', 'medkit', 'voice_pain_1', 'voice_pain_2', 'voice_death_1', 'voice_death_2'
];
const cues = {
  medkit_pickup: 'medkit', heal_tick: 'medkit', wave_start: 'hitsound', wave_clear: 'killsound',
  player_hurt: 'voice_pain_1', enemy_pain: 'voice_pain_2',
  enemy_weapon_scout: 'shotgun_fire', enemy_weapon_soldier: 'rocket_fire',
  enemy_weapon_pyro: 'flame_burst', enemy_weapon_demoman: 'grenade_fire',
  enemy_weapon_heavy: 'minigun_fire', enemy_weapon_medic: 'shotgun_fire'
};

function audioEngine() {
  const ctx = new AudioContext();
  const buffers = new Map();
  const ready = Promise.all(samples.map(async name => {
    const bytes = await (await resource('/audio/' + name + '.mp3')).arrayBuffer();
    buffers.set(name, await ctx.decodeAudioData(bytes));
  }));
  const master = ctx.createGain();
  const warm = ctx.createBiquadFilter();
  warm.frequency.value = 5200;
  warm.Q.value = 0.6;
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 14;
  compressor.ratio.value = 8;
  compressor.release.value = 0.12;
  master.connect(warm).connect(compressor).connect(ctx.destination);
  const layers = new Map();
  let transition;
  let voice = 0;
  let lastHeal = -Infinity;
  function volume() {
    const gain = settings.audioEnabled && mode === 'playing' ? settings.masterVolume * 0.78 : 0;
    master.gain.setTargetAtTime(gain, ctx.currentTime, 0.015);
  }
  master.gain.value = 0;

  function play(name, level, event, loop = false, offset = 0) {
    const buffer = buffers.get(name);
    if (!buffer) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = loop;
    src.playbackRate.value = event.pitch || 1;
    const gain = ctx.createGain();
    gain.gain.value = loop ? 0 : level;
    src.connect(gain);
    if (!loop && (event.kind.startsWith('enemy_') || event.kind === 'explosion') && ctx.listener.positionX) {
      const panner = ctx.createPanner();
      panner.rolloffFactor = 0;
      panner.positionX.value = event.x;
      panner.positionY.value = event.y;
      panner.positionZ.value = event.z;
      gain.connect(panner).connect(master);
    } else gain.connect(master);
    if (event.kind === 'enemy_weapon_heavy') {
      gain.gain.setTargetAtTime(0, ctx.currentTime + 0.22, 0.025);
      src.start(0, 0, 0.32);
    } else src.start(0, offset * buffer.duration);
    return { src, gain, level: 0 };
  }

  function fade(layer) {
    layer.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
    layer.src.stop(ctx.currentTime + 0.08);
  }

  function stop() {
    for (const layer of layers.values()) fade(layer);
    layers.clear();
    if (transition) fade(transition);
    transition = null;
    volume();
  }

  function loop(name, level, event) {
    let layer = layers.get(name);
    if (layer && !level) {
      fade(layer);
      layers.delete(name);
      return;
    }
    if (!layer && level > 0) {
      layer = play(name, level, event ?? {}, true);
      if (layer) layers.set(name, layer);
    }
    if (!layer) return;
    if (event) {
      layer.src.playbackRate.value = event.pitch || 1;
      layer.volume = event.volume ?? 1;
    }
    const target = level * (layer.volume ?? 1);
    if (target !== layer.level) {
      layer.gain.gain.setTargetAtTime(target, ctx.currentTime, 0.025);
      layer.level = target;
    }
  }

  function update(events, state, camera) {
    const listener = ctx.listener;
    if (listener.positionX) {
      listener.positionX.value = camera[64];
      listener.positionY.value = camera[65];
      listener.positionZ.value = camera[66];
      listener.forwardX.value = -camera[2];
      listener.forwardY.value = -camera[6];
      listener.forwardZ.value = -camera[10];
    }
    const gun = settings.minigunVolume * 0.45;
    let fire, spin;
    for (const event of events) {
      const kind = event.kind;
      let level = event.volume ?? 1;
      if (kind === 'minigun_spin' || kind === 'minigun_fire') {
        if (kind === 'minigun_spin') spin = event;
        else fire = event;
        continue;
      }
      if (kind === 'minigun_idle' || kind === 'minigun_spinup' || kind === 'minigun_spindown') {
        if (transition) fade(transition);
        const progress = kind === 'minigun_spinup' ? state.spinProgress : 1 - state.spinProgress;
        transition = kind === 'minigun_idle' ? null : play(kind, level * gun * 0.5, event, false, progress);
        continue;
      }
      if (kind === 'heal_tick') {
        if (ctx.currentTime - lastHeal < 0.25) continue;
        lastHeal = ctx.currentTime;
        level *= 0.12;
      }
      const name = kind === 'enemy_death' ? 'voice_death_' + (1 + voice++ % 2) : cues[kind] ?? kind;
      if (kind.startsWith('enemy_weapon_')) level *= 0.42;
      if (kind === 'hitsound' || kind === 'killsound') level *= settings.hitsoundEnabled ? settings.hitsoundVolume * 0.58 : 0;
      if (name.startsWith('voice_death')) level *= settings.deathSoundEnabled ? settings.deathSoundVolume : 0;
      if (level > 0) play(name, level, event);
    }
    const motor = state.isFiring ? 0.21 : state.isSpunUp ? 0.5 : 0;
    if (transition && motor) {
      fade(transition);
      transition = null;
    }
    loop('minigun_spin', gun * motor, spin);
    loop('minigun_fire', state.isFiring ? gun * 0.55 : 0, fire);
  }
  return { ready, volume, update, stop, resume: () => ctx.resume(), close: () => ctx.close() };
}

async function api(path, body) {
  const res = await fetch('/api/' + path, {
    credentials: 'same-origin',
    signal: AbortSignal.timeout(path === 'runs/start' ? 5000 : 15000),
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || `Leaderboard unavailable (${res.status})`);
  return data;
}

function element(tag, className, ...children) {
  const el = document.createElement(tag);
  el.className = className;
  el.append(...children);
  return el;
}
const div = (cls, ...children) => element('div', cls, ...children);
const span = (cls, value) => element('span', cls, value);
const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const number = value => format.format(value);
const accuracy = value => value.toFixed(1) + '%';
const date = time => new Date(time).toLocaleDateString();

for (const dialog of all('dialog')) {
  dialog.querySelector('.hs-modal-close').onclick = () => dialog.close();
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  };
}
for (const el of all('[data-open-credits]')) el.onclick = () => $('#credits').showModal();

function statBoxes(stats) {
  return Object.entries(stats).map(([title, value]) =>
    div('go-stat-box', span('go-stat-label', title), span('go-stat-val', value)));
}

async function details(id) {
  const target = $('#telemetry');
  $('#detail').showModal();
  label($('#detail-title'), 'Run stats');
  label(target, 'Loading…');
  try {
    const { run } = await api('runs/detail?id=' + encodeURIComponent(id));
    label($('#detail-title'), run.playerName);
    target.replaceChildren(
      div('hs-run-meta', run.isAccount ? 'ACCOUNT' : 'GUEST', date(run.createdAt)),
      div('hs-stat-grid', ...statBoxes({
        Wave: run.wave, Score: number(run.score), Kills: run.kills, Damage: number(run.totalDamage),
        Accuracy: accuracy(run.accuracyPct), 'Best streak': run.bestStreak, DPS: number(run.avgDps), Time: duration(run.durationSec)
      })),
      div('hs-modal-note', number(run.shotsHit) + ' hits / ' + number(run.shotsFired) + ' shots')
    );
    if (run.checkpoints.length) target.append(
      element('h3', 'hs-subhead', 'Wave Clear Timeline'),
      div('hs-cp-list', ...run.checkpoints.map(cp => div('hs-cp-row',
        span('is-gold', 'Wave ' + cp.wave), duration(cp.elapsedSec), cp.kills + ' kills',
        number(cp.damage) + ' dmg', span('is-green', cp.shotsHit + '/' + cp.shotsFired + ' hits'))))
    );
  } catch (error) { label(target, error.message); }
}

function runButton(cls, run, ...items) {
  const button = element('button', cls, ...items);
  button.classList.toggle('is-self', !!run.isSelf);
  button.onclick = () => details(run.id);
  return button;
}

function badges(entry) {
  const tags = [];
  if (entry.isAccount) tags.push(span('lb-badge-account', 'ACCT'));
  if (entry.isSelf) tags.push(span('lb-badge-self', 'YOU'));
  return tags;
}

function podium(entry, i) {
  const metrics = { Kills: number(entry.kills), Acc: accuracy(entry.accuracyPct), Damage: number(entry.totalDamage), Score: number(entry.score) };
  return runButton('lb-podium-card ' + ['is-first', 'is-second', 'is-third'][i], entry,
    div('lb-podium-head', span('lb-podium-rank', '#' + entry.rank), ...badges(entry)),
    div('lb-podium-name', entry.playerName),
    div('lb-podium-wave', span('lb-podium-wave-label', 'WAVE'), element('strong', 'lb-podium-wave-num', entry.wave)),
    div('lb-podium-metrics', ...Object.entries(metrics).map(([key, value]) =>
      div('lb-podium-metric', span('', key), element('strong', '', value)))),
    div('lb-podium-foot', duration(entry.durationSec) + ' · ' + date(entry.createdAt) + ' · View stats')
  );
}

const filters = { sort: 'wave', scope: 'best', limit: 25 };
let boardRequest = 0;
async function leaderboard() {
  const request = ++boardRequest;
  const target = $('#standings');
  $('#refresh').disabled = true;
  for (const key of ['sort', 'scope']) {
    for (const btn of all(`[data-${key}]`)) {
      btn.classList.toggle('is-active', filters[key] === btn.dataset[key]);
      btn.onclick = () => { filters[key] = btn.dataset[key]; leaderboard(); };
    }
  }
  label(target, 'Loading verified arena standings…');
  try {
    const { entries, totals } = await api('leaderboard?' + new URLSearchParams(filters));
    if (request !== boardRequest) return;
    const summary = {
      'Record Wave': totals.highestWave ? 'Wave ' + totals.highestWave : '—',
      'Verified Runs': number(totals.totalRuns), 'Bots Shredded': number(totals.totalKills), Challengers: number(totals.totalPlayers)
    };
    $('#totals').replaceChildren(...Object.entries(summary).map(([key, value]) =>
      div('lb-summary-card', span('lb-summary-label', key), element('strong', 'lb-summary-value', value))));
    if (!entries.length) return target.replaceChildren(div('lb-empty-state', 'No verified runs on the board yet.'));
    const columns = ['Rank', 'Player', 'Wave', 'Kills', 'Acc', 'Dmg', 'Score', 'Time'];
    const table = div('lb-table-wrap', div('lb-row lb-row-head', ...columns.map(title =>
      span('lb-col-' + title.toLowerCase(), title === 'Rank' ? '#' : title))));
    for (const r of entries) {
      table.append(runButton('lb-row lb-row-data', r,
        span('lb-col-rank', '#' + r.rank), element('span', 'lb-col-player', span('lb-player-name', r.playerName), ...badges(r)),
        span('lb-col-wave is-gold', 'W' + r.wave), span('lb-col-kills', number(r.kills)),
        span('lb-col-acc is-green', accuracy(r.accuracyPct)), span('lb-col-dmg', number(r.totalDamage)),
        span('lb-col-score', number(r.score)), span('lb-col-time', duration(r.durationSec))));
    }
    target.replaceChildren(div('lb-podium-grid', ...entries.slice(0, 3).map(podium)), table);
  } catch (error) {
    if (request === boardRequest) target.replaceChildren(div('lb-empty-state', error.message));
  } finally {
    if (request === boardRequest) $('#refresh').disabled = false;
  }
}
$('#refresh').onclick = leaderboard;
leaderboard();

const account = $('#account');
const auth = $('#auth');
let me;
let callsign = stored(callsignKey)[0] || '';
let authAction;
let challenge;
let turnstileScript;

async function mountChallenge(key) {
  if (!key || challenge != null || !account.open) return;
  if (!window.turnstile) {
    turnstileScript ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load account verification.'));
      document.head.append(script);
    });
    await turnstileScript;
  }
  if (account.open && !me.authenticated && challenge == null) {
    challenge = window.turnstile.render('#challenge', { sitekey: key, theme: 'dark', size: 'flexible' });
  }
}

function removeChallenge() {
  if (challenge != null) window.turnstile.remove(challenge);
  challenge = null;
}

function selectAuth(action) {
  authAction = action;
  const register = action === 'register';
  $('#register-name').hidden = !register;
  auth.elements.password.autocomplete = register ? 'new-password' : 'current-password';
  label(auth.querySelector('button'), register ? 'Create account' : 'Sign in');
  for (const btn of all('[data-auth]')) btn.classList.toggle('is-active', btn.dataset.auth === action);
}
for (const btn of all('[data-auth]')) btn.onclick = () => selectAuth(btn.dataset.auth);
selectAuth('register');

function saveCallsign(value) {
  callsign = value;
  persist(callsignKey, value);
  for (const name of ['profile', 'menu', 'go']) {
    const input = hud[name + '-name-input'];
    if (input !== document.activeElement) input.value = value.replace(/#\d{4}$/, '');
  }
}

function identity() {
  const loggedIn = !!me?.authenticated;
  const name = me?.account?.displayName || callsign || me?.guest?.displayName;
  if (name) saveCallsign(name);
  for (const btn of all('[data-open-account]')) {
    const profile = btn.classList.contains('lb-profile-btn');
    label(btn, loggedIn ? name : profile ? name || 'Set Display Name' : 'SIGN IN');
    btn.classList.toggle('is-authed', loggedIn);
    btn.classList.toggle('is-set', !!name);
  }
  label($('#account-title'), loggedIn ? name : 'Your callsign');
  $('#google').hidden = !me?.googleEnabled || !!me?.account?.hasGoogle;
  if (!$('#google').hidden) label($('#google'), loggedIn ? 'Link Google account' : 'Continue with Google');
  $('#profile').hidden = !loggedIn;
  $('#sign-in').hidden = loggedIn;
  $('#name-note').hidden = loggedIn;
  if (!loggedIn) {
    mountChallenge(me?.turnstileSiteKey).catch(error => label($('#auth-status'), error.message));
    return;
  }
  removeChallenge();
  const c = me.career;
  $('#career').replaceChildren(...statBoxes({
    Runs: c.gamesPlayed, 'Best wave': c.bestWave, 'Best score': number(c.bestScore),
    Kills: number(c.totalKills), Damage: number(c.totalDamage), Accuracy: accuracy(c.avgAccuracyPct), 'Best streak': c.bestStreak
  }));
  $('#recent').replaceChildren(...me.recentRuns.map(run => runButton('hs-cp-row hs-cp-btn', run,
    span('is-gold', 'Wave ' + run.wave), run.kills + ' kills', span('is-green', accuracy(run.accuracyPct)),
    number(run.score) + ' pts', date(run.createdAt))));
}

async function profile() {
  try {
    me = await api('auth/me');
    identity();
  } catch (error) { label($('#auth-status'), error.message); }
}
for (const btn of all('[data-open-account]')) btn.onclick = () => {
  account.showModal();
  identity();
  if (!me) profile();
};
account.onclose = () => {
  removeChallenge();
  auth.reset();
  label($('#auth-status'), '');
};
profile();

async function authenticate(action, body, button) {
  button.disabled = true;
  try {
    await api('auth/' + action, body);
    auth.reset();
    callsign = '';
    await profile();
    leaderboard();
    label($('#auth-status'), action === 'logout' ? 'Signed out.' : 'Signed in.');
  } catch (error) {
    if (challenge != null) window.turnstile.reset(challenge);
    label($('#auth-status'), error.message);
  } finally { button.disabled = false; }
}
auth.onsubmit = event => {
  event.preventDefault();
  const body = { username: auth.elements.username.value, password: auth.elements.password.value };
  if (authAction === 'register') body.displayName = auth.elements.displayName.value.trim() || undefined;
  else body.claimGuestRuns = true;
  if (me?.turnstileSiteKey) {
    body.turnstileToken = challenge != null && window.turnstile.getResponse(challenge);
    if (!body.turnstileToken) return label($('#auth-status'), 'Complete verification first.');
  }
  authenticate(authAction, body, auth.querySelector('button'));
};
$('#logout').onclick = event => authenticate('logout', {}, event.currentTarget);
for (const name of ['menu', 'go', 'profile']) {
  const form = hud[name + '-name-form'];
  const input = hud[name + '-name-input'];
  const button = form.querySelector('button');
  input.required = true;
  form.onsubmit = async event => {
    event.preventDefault();
    button.disabled = true;
    try {
      const data = await api('profile/name', { displayName: input.value.trim() });
      saveCallsign(data.displayName);
      put(name + '-name-hint', 'Saved as ' + callsign);
      profile();
      leaderboard();
    } catch (error) { put(name + '-name-hint', error.message); }
    finally { button.disabled = false; }
  };
}

async function submit(run, payload) {
  const { canonicalPayload, ...stats } = payload;
  put('go-damage', number(stats.totalDamage));
  if (!run) return put('go-lb-status', 'Offline run · score not submitted');
  try {
    if (!canonicalPayload) throw new Error('Missing run payload');
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(canonicalPayload));
    const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    const result = await api('runs/submit', { ...stats, runToken: run.runToken, playerName: callsign || undefined, digest });
    if (result.playerName) saveCallsign(result.playerName);
    profile();
    leaderboard();
    if (session !== run) return;
    const verified = result.trustStatus === 'verified';
    const rank = result.rank ? ` · #${result.rank} of ${result.totalVerifiedPlayers}` : '';
    put('go-lb-status', verified ? 'Verified' + rank : 'Run flagged for review');
    hud['go-lb-banner'].classList.add(verified ? 'is-ok' : 'is-warn');
    hud['go-lb-badge'].classList.toggle('is-hidden', !result.isPersonalBest);
  } catch (error) {
    if (session === run) {
      put('go-lb-status', 'Submission failed · ' + error.message);
      hud['go-lb-banner'].classList.add('is-error');
    }
  }
}

function rows(parent, template, list, render) {
  while (parent.childElementCount < list.length) parent.append(clone(template));
  for (let i = 0; i < parent.childElementCount; i++) {
    const row = parent.children[i];
    row.hidden = i >= list.length;
    if (!row.hidden) render(row, list[i]);
  }
}

function updateHud(state) {
  if (state.mode !== mode) showMode(state.mode);
  if (state.detectedHz) put('refresh-hint', `Detected ${state.detectedHz} Hz · Target ${state.targetHz} Hz`);
  if (mode === 'menu') return;
  put('wave-val', state.wave);
  put('score-val', number(state.score));
  put('enemies-val', state.enemiesRemaining);
  put('streak-val', state.streak);
  put('acc-val', accuracy(state.accuracy));
  put('dps-val', number(state.dps));
  put('fps-val', Math.round(state.fps));
  hud['fps-val'].classList.toggle('is-warn', state.fpsLevel === 1);
  hud['fps-val'].classList.toggle('is-bad', state.fpsLevel === 2);
  put('hp-num', Math.ceil(state.hp));
  const overheal = state.hp > state.maxHp;
  put('hp-max', '/' + (overheal ? state.overhealMax : state.maxHp));
  hud['hp-panel'].classList.toggle('is-low', state.hp < state.maxHp / 3);
  hud['hp-panel'].classList.toggle('is-overheal', overheal);
  hud['hp-cross-fill'].style.transform = `scaleY(${Math.min(1, state.hp / state.maxHp)})`;
  hud['hp-heal-plus'].style.opacity = state.healFlash;
  hud['damage-flash'].style.opacity = state.damageFlash;
  put('medkits', 'KITS ' + state.medkitReady.map(ready => ready ? '✚' : '–').join(' '));
  put('elapsed', duration(state.elapsedSec));
  put('spin-state', state.isFiring ? 'FIRING' : state.isSpunUp ? 'SPUN UP' : state.spinProgress ? 'SPINNING' : 'READY');
  hud['ammo-card'].classList.toggle('is-firing', state.isFiring);
  hud['spin-state'].classList.toggle('is-spun', state.isSpunUp);
  hud['spin-state'].classList.toggle('is-firing', state.isFiring);
  for (const meter of ['spin', 'heat']) {
    const value = meter === 'spin' ? state.spinProgress : state.heat;
    put(meter + '-pct', percent(value));
    hud[meter + '-fill'].style.transform = `scaleX(${value})`;
  }
  put('wave-banner-title', state.waveBannerTitle);
  put('wave-banner-sub', state.waveBannerSub);
  hud['wave-banner'].style.opacity = state.waveBannerAlpha;
  hud.hitmarker.style.opacity = settings.showHitmarker ? state.hitMarkerAlpha : 0;
  hud.killmarker.style.opacity = settings.showHitmarker ? state.killMarkerAlpha : 0;
  rows(hud.killfeed, 'kill', state.killfeed, (el, entry) => {
    label(el.firstElementChild, entry.killer);
    label(el.lastElementChild, entry.victim);
    el.classList.toggle('is-enemy-kill', entry.killer !== 'Heavy');
    el.title = entry.weapon;
  });
  rows(hud['dmg-arcs'], 'indicator', state.damageIndicators, (el, indicator) => {
    el.style.transform = `rotate(${indicator.angleRad}rad)`;
    el.style.opacity = indicator.alpha;
  });
  rows(hud['dmg-layer'], 'number', state.damageNumbers, (el, item) => {
    label(el, Math.round(item.amount));
    el.classList.toggle('is-big', item.crit);
    el.style.opacity = item.alpha;
    el.style.transform = `translate3d(${item.x * innerWidth}px,${item.y * innerHeight}px,0) translate(-50%,-50%)`;
  });
  if (mode === 'gameover') {
    put('go-wave', state.wave);
    put('go-kills', state.kills);
    put('go-acc', accuracy(state.accuracy));
    put('go-streak', state.bestStreak);
    put('go-score', number(state.score));
    if (state.totalDamage != null) put('go-damage', number(state.totalDamage));
  }
}

const keyBits = {
  KeyW: 1, KeyS: 2, KeyA: 4, KeyD: 8, Space: 16,
  ControlLeft: 32, ControlRight: 32, ShiftLeft: 64, ShiftRight: 64, LMB: 128, RMB: 256
};
const pressed = new Set();
const locked = () => document.pointerLockElement === canvas;
function forward(event, down) {
  if (mode !== 'playing' || !locked()) return;
  const key = event.code ?? (event.button === 0 ? 'LMB' : event.button === 2 ? 'RMB' : '');
  if (!Object.hasOwn(keyBits, key)) return;
  event.preventDefault();
  if (down) pressed.add(key);
  else pressed.delete(key);
  let mask = 0;
  for (const code of pressed) mask |= keyBits[code];
  client.input(mask);
}
window.addEventListener('keydown', event => {
  if (event.code === 'Escape' && active && !document.querySelector('dialog[open]')) {
    if (mode === 'playing') pause();
    else if (!pending && mode === 'menu') home();
  } else if (!event.repeat) forward(event, true);
});
window.addEventListener('keyup', event => forward(event, false));
window.addEventListener('mousedown', event => forward(event, true));
window.addEventListener('mouseup', event => forward(event, false));
window.addEventListener('mousemove', event => {
  if (mode === 'playing' && locked()) client.mouse(event.movementX, event.movementY);
});
canvas.oncontextmenu = event => event.preventDefault();
window.addEventListener('blur', pause);
document.addEventListener('pointerlockchange', () => { if (!locked()) pause(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

function requestLock(options) {
  const result = canvas.requestPointerLock(options);
  if (result || locked()) return result;
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const finish = () => {
      controller.abort();
      if (locked()) resolve();
      else reject(new Error('Allow pointer lock to enter the arena.'));
    };
    document.addEventListener('pointerlockchange', finish, { signal: controller.signal });
    document.addEventListener('pointerlockerror', finish, { signal: controller.signal });
  });
}

async function capture() {
  if (locked()) return;
  if (!canvas.requestPointerLock) throw new Error('This browser does not support Pointer Lock.');
  let raw = true;
  try {
    await requestLock({ unadjustedMovement: true });
  } catch {
    raw = false;
    await requestLock();
  }
  for (const key of ['menu-raw-badge', 'top-raw-pill']) {
    put(key, raw ? 'RAW INPUT' : 'STANDARD INPUT');
    hud[key].classList.toggle('is-fallback', !raw);
  }
}

function release() {
  pressed.clear();
  client?.input(0);
  if (locked()) document.exitPointerLock();
  sound?.stop();
}

function showMode(next) {
  mode = next;
  const paused = mode === 'paused';
  hud.gameplay.classList.toggle('is-hidden', mode === 'menu');
  hud['menu-overlay'].classList.toggle('is-visible', mode === 'menu' || paused);
  hud['gameover-overlay'].classList.toggle('is-visible', mode === 'gameover');
  hud['btn-play'].hidden = mode !== 'menu';
  hud['btn-resume'].hidden = !paused;
  hud['btn-restart'].hidden = !paused;
  put('menu-kicker', paused ? 'ARENA PAUSED' : 'SOURCE-COMPATIBLE 1:1 TRACKING ARENA');
  if (next !== 'playing') release();
  else sound?.volume();
}

function pause() {
  if (mode !== 'playing') return;
  client.pause();
  showMode('paused');
  put('notice', 'Adjust your settings or resume to lock the pointer.');
}

function frame() {
  if (!active) return;
  try {
    if (client.step()) {
      const state = client.hud();
      const events = client.audio();
      const payload = client.submission();
      const camera = client.camera();
      gpu.render(camera);
      updateHud(state);
      if (mode === 'playing') sound?.update(events ?? [], state, camera);
      if (payload) submit(session, payload);
    }
    animation = requestAnimationFrame(frame);
  } catch (error) { failure(error); }
}

Object.defineProperty(window, '__HEAVYSIM_DEBUG__', {
  get: () => Object.freeze({ ...client?.debug(), webgl: gpu?.debug() })
});

function failure(error) {
  console.error(error);
  cancelAnimationFrame(animation);
  showMode('menu');
  put('notice', error.message);
}

async function initialize() {
  if (!gpu) {
    const ready = client ?? loadClient();
    [client, gpu] = await Promise.all([ready, renderer(ready)]);
  }
  client.configure(settings);
  resize();
}

function arena() {
  active = true;
  document.body.classList.add('is-arena-active');
  $('#landing-page').classList.add('is-hidden');
  $('#app').classList.remove('app-hidden');
}

async function play(resume = false) {
  if (pending) return;
  pending = true;
  arena();
  cancelAnimationFrame(animation);
  const buttons = all('.overlay-actions button, .gameover-actions button');
  for (const button of buttons) button.disabled = true;
  put('notice', 'Loading the arena…');
  try {
    const pointer = capture();
    if (window.AudioContext) {
      sound ??= audioEngine();
      sound.resume().catch(console.warn);
      sound.ready.catch(console.warn);
    }
    loading ??= initialize().finally(() => { loading = null; });
    await Promise.all([pointer, loading]);
    if (resume) client.resume();
    else {
      session = await api('runs/start', {}).catch(() => null);
      client.start(session?.nonce ?? '');
      hud['go-lb-banner'].classList.remove('is-error', 'is-ok', 'is-warn');
      hud['go-lb-badge'].classList.add('is-hidden');
      put('go-lb-status', session ? 'Submitting run…' : 'Offline run');
      put('go-damage', '—');
    }
    showMode('playing');
    if (!locked() || document.hidden) pause();
    frame();
  } catch (error) {
    if (resume) {
      showMode('paused');
      put('notice', error.message);
    } else failure(error);
  } finally {
    pending = false;
    for (const button of buttons) button.disabled = false;
  }
}

function home(board = false) {
  if (pending) return;
  active = false;
  cancelAnimationFrame(animation);
  client?.menu();
  showMode('menu');
  document.body.classList.remove('is-arena-active');
  $('#landing-page').classList.remove('is-hidden');
  $('#app').classList.add('app-hidden');
  if (board) $('#leaderboard').scrollIntoView();
  else window.scrollTo(0, 0);
}
for (const button of all('[data-launch-game]')) {
  button.onclick = () => button.dataset.launchGame === 'settings' ? arena() : play();
}
for (const name of ['btn-play', 'btn-restart', 'btn-play-again']) hud[name].onclick = () => play();
hud['btn-resume'].onclick = () => play(true);
hud['btn-home'].onclick = () => home();
hud['btn-go-leaderboard'].onclick = () => home(true);
canvas.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  pause();
  cancelAnimationFrame(animation);
  gpu = null;
  put('notice', 'Graphics interrupted. Resume when WebGL is restored.');
});
window.addEventListener('pagehide', event => {
  if (event.persisted) return pause();
  cancelAnimationFrame(animation);
  client?.destroy();
  sound?.close();
});
