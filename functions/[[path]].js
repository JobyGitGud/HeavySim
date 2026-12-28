import apiWasm from './heavysim_api.wasm';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PBKDF2_ITERATIONS = 100000;

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2Hash(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    key,
    256
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

async function pbkdf2Verify(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 300000) return false;
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!salt || !expected) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    expected.length * 8
  );
  return constantTimeEqual(new Uint8Array(bits), expected);
}

async function executeIo(step, env) {
  try {
    if (step.op === 'db_query') {
      const res = await env.DB.prepare(step.sql).bind(...(step.params || [])).all();
      return { ok: true, rows: res.results || [] };
    }
    if (step.op === 'db_exec') {
      const res = await env.DB.prepare(step.sql).bind(...(step.params || [])).run();
      return { ok: true, changes: Number(res.meta?.changes ?? 0), lastRowId: Number(res.meta?.last_row_id ?? 0) };
    }
    if (step.op === 'sha256') {
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(step.input || ''));
      return { ok: true, hex: bytesToHex(new Uint8Array(digest)) };
    }
    if (step.op === 'pbkdf2_hash') return { ok: true, hash: await pbkdf2Hash(step.password || '') };
    if (step.op === 'pbkdf2_verify') return { ok: true, valid: await pbkdf2Verify(step.password || '', step.stored || '') };
    if (step.op === 'random_hex') {
      const buf = new Uint8Array(Number(step.bytes) || 0);
      crypto.getRandomValues(buf);
      return { ok: true, hex: bytesToHex(buf) };
    }
    if (step.op === 'http_fetch') {
      const headers = new Headers();
      for (const [k, v] of step.headers || []) headers.set(k, v);
      const init = { method: step.method || 'GET', headers };
      if (init.method !== 'GET' && init.method !== 'HEAD') init.body = step.body || '';
      const res = await fetch(step.url, init);
      return { ok: true, status: res.status, body: await res.text() };
    }
    return { ok: false, error: `unknown_io_op:${step.op}` };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

function writeWasmInput(exports, text) {
  const bytes = encoder.encode(text);
  const ptr = exports.api_alloc(bytes.length) >>> 0;
  if (bytes.length > 0) new Uint8Array(exports.memory.buffer, ptr, bytes.length).set(bytes);
  return { ptr, len: bytes.length };
}

function readWasmEnvelope(exports, handle) {
  const ptr = exports.api_response_ptr(handle) >>> 0;
  const len = exports.api_response_len(handle) >>> 0;
  return JSON.parse(decoder.decode(new Uint8Array(exports.memory.buffer, ptr, len)));
}

export function createPagesHandler(wasmModule) {
  let exportsPromise = null;
  const getExports = () => {
    if (!exportsPromise) {
      exportsPromise = (async () => {
        const instantiated = wasmModule instanceof WebAssembly.Instance
          ? wasmModule
          : await WebAssembly.instantiate(wasmModule, {});
        const instance = instantiated.instance || instantiated;
        if (typeof instance.exports.__wasm_call_ctors === 'function') instance.exports.__wasm_call_ctors();
        return instance.exports;
      })();
    }
    return exportsPromise;
  };

  return async (context) => {
    const exports = await getExports();
    const { request, env = {} } = context;
    const headers = {};
    request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    const method = request.method.toUpperCase();
    const contentLen = Number(headers['content-length'] || '0');
    const skipBody = method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || (Number.isFinite(contentLen) && contentLen > 65536);
    const body = skipBody ? '' : await request.text();

    const envelope = JSON.stringify({
      method,
      url: request.url,
      headers,
      body,
      nowMs: Date.now(),
      env: {
        ipHashSalt: env.IP_HASH_SALT || '',
        googleClientId: env.GOOGLE_CLIENT_ID || '',
        googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
        googleTokenUrl: env.GOOGLE_TOKEN_URL || '',
        googleUserinfoUrl: env.GOOGLE_USERINFO_URL || '',
        turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
        turnstileSecretKey: env.TURNSTILE_SECRET_KEY || '',
        turnstileVerifyUrl: env.TURNSTILE_VERIFY_URL || '',
      },
    });

    const first = writeWasmInput(exports, envelope);
    let handle = exports.api_handle_request(first.ptr, first.len);
    exports.api_free_buf(first.ptr, first.len);

    try {
      let step = readWasmEnvelope(exports, handle);
      for (let i = 0; i < 64 && step.kind === 'io'; i++) {
        const ioResult = await executeIo(step, env);
        const nextIn = writeWasmInput(exports, JSON.stringify(ioResult));
        handle = exports.api_resume_io(handle, nextIn.ptr, nextIn.len);
        exports.api_free_buf(nextIn.ptr, nextIn.len);
        step = readWasmEnvelope(exports, handle);
      }

      if (step.kind === 'next') {
        const upstream = await context.next();
        const outHeaders = new Headers(upstream.headers);
        for (const [k, v] of step.headers || []) {
          if (!outHeaders.has(k)) outHeaders.set(k, v);
        }
        return new Response(upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: outHeaders,
        });
      }

      const outHeaders = new Headers();
      for (const [k, v] of step.headers || []) outHeaders.append(k, v);
      return new Response(step.body, { status: step.status, headers: outHeaders });
    } finally {
      exports.api_session_free(handle);
    }
  };
}

export const onRequest = createPagesHandler(apiWasm);
