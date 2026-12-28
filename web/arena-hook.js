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
const RESOLUTION = { fast: 1, balanced: 1.25, high: 1.5 };
const KEY_BITS = {
  KeyW: 1, KeyS: 2, KeyA: 4, KeyD: 8, Space: 16,
  ControlLeft: 32, ControlRight: 32, ShiftLeft: 64, ShiftRight: 64, LMB: 128, RMB: 256
};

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
    const { name: uname } = gl.getActiveUniform(id, i);
    uniforms[uname] = gl.getUniformLocation(id, uname);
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

async function createRenderer(canvas, clientReady, getQuality) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: getQuality() !== 'fast' });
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

    stats.shadowMapSize = beginShadow(getQuality());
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

const arenaState = new WeakMap();

const arenaHook = {
  mounted(el, ctx) {
    let canvas = el.querySelector('#game-canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'game-canvas';
      el.appendChild(canvas);
    }

    let client = null;
    let gpu = null;
    let loading = null;
    let pendingLock = null;
    let animation = 0;
    let active = false;
    let playing = false;
    let lastHudPush = 0;
    let lastMode = 'menu';
    let currentSettings = { graphicsQuality: 'balanced' };
    const pressed = new Set();

    const getQuality = () => currentSettings?.graphicsQuality || 'balanced';
    const locked = () => document.pointerLockElement === canvas;

    function resize() {
      if (!client || !active) return;
      const q = getQuality();
      const scale = q === 'fast' ? 1 : Math.min(devicePixelRatio || 1, RESOLUTION[q] || 1.25);
      const width = Math.max(1, Math.round(innerWidth * scale));
      const height = Math.max(1, Math.round(innerHeight * scale));
      if (width !== canvas.width || height !== canvas.height) {
        canvas.width = width;
        canvas.height = height;
      }
      client.viewport(width, height);
    }

    function releaseInput() {
      pressed.clear();
      client?.input(0);
      if (locked()) document.exitPointerLock();
    }

    function pauseLocal(reason = 'Adjust your settings or resume to lock the pointer.') {
      if (!playing) return;
      playing = false;
      cancelAnimationFrame(animation);
      client?.pause();
      releaseInput();
      lastMode = 'paused';
      ctx.push('paused', reason);
    }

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
      ctx.push('input_mode', raw ? 'raw' : 'standard');
    }

    async function initialize() {
      if (!gpu) {
        const ready = client ?? loadClient();
        [client, gpu] = await Promise.all([ready, createRenderer(canvas, ready, getQuality)]);
      }
      if (currentSettings) client.configure(currentSettings);
      resize();
    }

    function frame() {
      if (!active || !playing) return;
      try {
        if (client.step()) {
          const state = client.hud();
          const events = client.audio() ?? [];
          const payload = client.submission();
          const camera = client.camera();
          gpu.render(camera);
          const now = performance.now();
          const modeChanged = state && state.mode !== lastMode;
          if (state && (events.length > 0 || modeChanged || now - lastHudPush >= 33)) {
            lastHudPush = now;
            lastMode = state.mode;
            ctx.push('hud', JSON.stringify({
              hud: state,
              audio: events,
              cam: [camera[64], camera[65], camera[66], camera[0], camera[4], camera[8]]
            }));
          }
          if (payload) {
            playing = false;
            cancelAnimationFrame(animation);
            releaseInput();
            lastMode = 'gameover';
            ctx.push('gameover', JSON.stringify(payload));
            return;
          }
          if (state && state.mode !== 'playing') {
            playing = false;
            cancelAnimationFrame(animation);
            releaseInput();
            return;
          }
        }
        animation = requestAnimationFrame(frame);
      } catch (err) {
        playing = false;
        cancelAnimationFrame(animation);
        releaseInput();
        ctx.push('error', String(err?.message || err));
      }
    }

    function forward(event, down) {
      if (!playing || !locked()) return;
      const key = event.code ?? (event.button === 0 ? 'LMB' : event.button === 2 ? 'RMB' : '');
      if (!Object.hasOwn(KEY_BITS, key)) return;
      event.preventDefault();
      if (down) pressed.add(key);
      else pressed.delete(key);
      let mask = 0;
      for (const code of pressed) mask |= KEY_BITS[code];
      client.input(mask);
    }

    const onKeyDown = e => { if (!e.repeat) forward(e, true); };
    const onKeyUp = e => forward(e, false);
    const onMouseDown = e => forward(e, true);
    const onMouseUp = e => forward(e, false);
    const onMouseMove = e => { if (playing && locked()) client.mouse(e.movementX, e.movementY); };
    const onContextMenu = e => e.preventDefault();
    const onBlur = () => pauseLocal();
    const onPointerLockChange = () => { if (!locked()) pauseLocal(); };
    const onVisibilityChange = () => { if (document.hidden) pauseLocal(); };
    const onResize = () => resize();
    const onContextLost = e => {
      e.preventDefault();
      pauseLocal('Graphics interrupted. Resume when WebGL is restored.');
      gpu = null;
    };
    const onPageHide = e => {
      if (e.persisted) return pauseLocal();
      cancelAnimationFrame(animation);
      client?.destroy();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    document.addEventListener('visibilitychange', onVisibilityChange);
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('webglcontextlost', onContextLost);

    Object.defineProperty(window, '__HEAVYSIM_DEBUG__', {
      configurable: true,
      get: () => Object.freeze({ ...client?.debug(), webgl: gpu?.debug() })
    });

    const controller = {
      handlePort(raw) {
        const nl = raw.indexOf('\n');
        const op = nl < 0 ? raw : raw.slice(0, nl);
        const body = nl < 0 ? '' : raw.slice(nl + 1);
        if (op === 'settings') {
          try { currentSettings = JSON.parse(body); } catch { return; }
          client?.configure(currentSettings);
          resize();
          return;
        }
        if (op === 'window_resize') {
          resize();
          return;
        }
        if (op === 'pause') {
          pauseLocal();
          return;
        }
        if (op === 'home') {
          active = false;
          playing = false;
          cancelAnimationFrame(animation);
          releaseInput();
          client?.menu();
          lastMode = 'menu';
          return;
        }
        if (op === 'prepare') {
          if (body) {
            try { currentSettings = JSON.parse(body); } catch {}
          }
          active = true;
          cancelAnimationFrame(animation);
          pendingLock = capture().catch(err => ({ lockError: err }));
          loading ??= initialize().finally(() => { loading = null; });
          return;
        }
        if (op === 'start') {
          active = true;
          const waitInit = loading ?? initialize().finally(() => { loading = null; });
          const waitLock = pendingLock ?? Promise.resolve();
          pendingLock = null;
          Promise.all([waitInit, waitLock]).then(([, lockRes]) => {
            if (!active) return;
            client.start(body || '');
            lastMode = 'playing';
            if (lockRes?.lockError || !locked() || document.hidden) {
              if (client.step()) {
                gpu.render(client.camera());
              }
              client.pause();
              lastMode = 'paused';
              ctx.push('ready', '');
              ctx.push('paused', lockRes?.lockError ? String(lockRes.lockError.message || lockRes.lockError) : 'Adjust your settings or resume to lock the pointer.');
              return;
            }
            playing = true;
            ctx.push('ready', '');
            frame();
          }).catch(err => {
            playing = false;
            ctx.push('error', String(err?.message || err));
          });
          return;
        }
        if (op === 'resume') {
          if (body) {
            try { currentSettings = JSON.parse(body); } catch {}
          }
          active = true;
          cancelAnimationFrame(animation);
          const waitLock = capture().catch(err => ({ lockError: err }));
          const waitInit = loading ?? initialize().finally(() => { loading = null; });
          Promise.all([waitInit, waitLock]).then(([, lockRes]) => {
            if (!active) return;
            if (lockRes?.lockError || !locked() || document.hidden) {
              ctx.push('paused', lockRes?.lockError ? String(lockRes.lockError.message || lockRes.lockError) : 'Adjust your settings or resume to lock the pointer.');
              return;
            }
            client.resume();
            playing = true;
            lastMode = 'playing';
            ctx.push('ready', '');
            frame();
          }).catch(err => {
            playing = false;
            ctx.push('error', String(err?.message || err));
          });
        }
      },
      destroy() {
        active = false;
        playing = false;
        cancelAnimationFrame(animation);
        releaseInput();
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('mousedown', onMouseDown);
        window.removeEventListener('mouseup', onMouseUp);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('pagehide', onPageHide);
        document.removeEventListener('pointerlockchange', onPointerLockChange);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        canvas.removeEventListener('contextmenu', onContextMenu);
        canvas.removeEventListener('webglcontextlost', onContextLost);
        client?.destroy();
      }
    };

    arenaState.set(el, controller);
    ctx.push('hook_ready', '');
  },
  onPort(el, data) {
    arenaState.get(el)?.handlePort(data);
  },
  destroyed(el) {
    arenaState.get(el)?.destroy();
    arenaState.delete(el);
  }
};

let turnstileScript = null;
const turnstileWidgets = new WeakMap();

const turnstileHook = {
  mounted(el, ctx) {
    const key = el.dataset.sitekey;
    if (!key) return;
    let dead = false;
    const state = { widgetId: null, kill() { dead = true; } };
    turnstileWidgets.set(el, state);
    const load = window.turnstile
      ? Promise.resolve()
      : (turnstileScript ??= new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
          script.onload = resolve;
          script.onerror = () => reject(new Error('Could not load account verification.'));
          document.head.append(script);
        }));
    load.then(() => {
      if (dead || !el.isConnected || !window.turnstile) return;
      state.widgetId = window.turnstile.render(el, {
        sitekey: key,
        theme: 'dark',
        size: 'flexible',
        callback: token => ctx.push('token', token || ''),
        'expired-callback': () => ctx.push('token', ''),
        'error-callback': () => ctx.push('error', 'Verification failed.')
      });
    }).catch(err => {
      if (!dead) ctx.push('error', String(err?.message || err));
    });
  },
  onPort(el, data) {
    const state = turnstileWidgets.get(el);
    if (data === 'reset' && state?.widgetId != null && window.turnstile) {
      window.turnstile.reset(state.widgetId);
    }
  },
  destroyed(el) {
    const state = turnstileWidgets.get(el);
    if (state) {
      state.kill();
      if (state.widgetId != null && window.turnstile) {
        try { window.turnstile.remove(state.widgetId); } catch {}
      }
      turnstileWidgets.delete(el);
    }
  }
};

export { arenaHook as 'heavysim-arena', turnstileHook as 'heavysim-turnstile' };
