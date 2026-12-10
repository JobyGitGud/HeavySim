import { createServer } from 'node:http';
import { readFile, readdir, stat, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, dirname, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { cpus } from 'node:os';
import { chromium } from 'playwright';

const { values } = parseArgs({ options: {
  warmup: { type: 'string', default: '8' },
  samples: { type: 'string', default: '30' },
  'out-json': { type: 'string', default: 'bench.json' },
  'screenshot-dir': { type: 'string', default: 'bench-shots' },
  gpu: { type: 'boolean', default: false },
} });
const warmup = Number(values.warmup);
const samples = Number(values.samples);
if (!Number.isSafeInteger(warmup) || warmup < 0 || !Number.isSafeInteger(samples) || samples < 2) {
  throw new Error('Expected a nonnegative warmup and at least two samples');
}

const shots = resolve(values['screenshot-dir']);
const output = resolve(values['out-json']);
const root = resolve('dist');
const mime = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.jpg': 'image/jpeg',
  '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

function createBenchmarkServer() {
  const sockets = new Set();
  let closedSocketBytes = 0;
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
      if (!file.startsWith(root + sep)) throw new Error('Path outside dist');
      const body = path.startsWith('/api/') ? Buffer.from('{}') : await readFile(file);
      res.writeHead(200, {
        'Content-Type': mime[extname(file)] ?? 'application/json',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      }).end(body);
    } catch {
      res.writeHead(404, { 'Content-Length': 0 }).end();
    }
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => {
      closedSocketBytes += socket.bytesWritten;
      sockets.delete(socket);
    });
  });
  return {
    server,
    bytesWritten: () => [...sockets].reduce((bytes, socket) => bytes + socket.bytesWritten, closedSocketBytes),
  };
}

async function directoryBytes(path) {
  let bytes = 0;
  for (const item of await readdir(path, { withFileTypes: true })) {
    const file = resolve(path, item.name);
    bytes += item.isDirectory() ? await directoryBytes(file) : (await stat(file)).size;
  }
  return bytes;
}

function percentile(values, fraction) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];
}

async function measure(browser, name, viewport, deviceScaleFactor, graphicsQuality) {
  const { server, bytesWritten } = createBenchmarkServer();
  const context = await browser.newContext({
    viewport, deviceScaleFactor, isMobile: name === 'mobile', serviceWorkers: 'block',
  });
  try {
    await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
    const origin = 'http://127.0.0.1:' + server.address().port;
    await context.route(url => /^https?:/.test(url.href) && url.origin !== origin, route => route.abort());
    await context.exposeFunction('benchmarkHttpBytes', bytesWritten);
    await context.addInitScript(quality => {
      localStorage.setItem('tf2_heavy_arena_settings_v1', JSON.stringify({ graphicsQuality: quality }));
      let seed = 421309;
      Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
      window.benchmarkInitialBytes = new Promise(resolve => {
        const observer = new PerformanceObserver(entries => {
          if (!entries.getEntriesByName('first-playable').length) return;
          observer.disconnect();
          resolve(window.benchmarkHttpBytes());
        });
        observer.observe({ type: 'mark', buffered: true });
      });
    }, graphicsQuality);

    const page = await context.newPage();
    page.setDefaultTimeout(180000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/?bench=1', { waitUntil: 'domcontentloaded' });
    const { frames, initialPayloadBytes, totalRuntimePayloadBytes, renderer } = await page.evaluate(async ({ warmup, samples }) => {
      const bench = window.__HEAVYSIM_BENCH__;
      if (!bench) throw new Error('Benchmark renderer or hook unavailable');
      await bench.ready;
      const initialPayloadBytes = await window.benchmarkInitialBytes;
      await bench.startCombatBench();
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      for (let i = 0; i < warmup; i++) await frame();

      const frames = [];
      for (let i = 0; i < samples; i++) {
        await frame();
        const stats = bench.getStats();
        if (stats.enemies !== 11 || stats.visible !== 11 || !stats.shots || !stats.calls || stats.frameMs <= 0) {
          throw new Error('Invalid combat frame ' + JSON.stringify(stats));
        }
        frames.push(stats);
      }
      if (frames.at(-1).shots <= frames[0].shots) throw new Error('Minigun stopped firing');
      const totalRuntimePayloadBytes = await window.benchmarkHttpBytes();
      const gl = document.querySelector('#game-canvas').getContext('webgl2');
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
      return { frames, initialPayloadBytes, totalRuntimePayloadBytes, renderer };
    }, { warmup, samples });
    await page.screenshot({ path: resolve(shots, name + '_combat.png') });
    if (name === 'desktop') {
      await page.evaluate(async () => {
        await window.__HEAVYSIM_BENCH__.showLineupBench();
        const { enemies, visible } = window.__HEAVYSIM_BENCH__.getStats();
        if (enemies !== 6 || visible !== 6) throw new Error('Invalid six-class lineup');
        document.querySelector('#hud-root').style.visibility = 'hidden';
      });
      await page.screenshot({ path: resolve(shots, 'lineup_6class.png') });
    }
    if (errors.length) throw new Error(errors.join('\n'));

    const intervals = frames.map(frame => frame.frameMs);
    const median = key => percentile(frames.map(frame => frame[key]), 0.5);
    return {
      viewport, deviceScaleFactor, graphicsQuality, renderer, initialPayloadBytes, totalRuntimePayloadBytes,
      frameMsP50: percentile(intervals, 0.5),
      frameMsP95: percentile(intervals, 0.95),
      frameMsP99: percentile(intervals, 0.99),
      effectiveFps: 1000 * intervals.length / intervals.reduce((a, b) => a + b),
      drawCalls: median('calls'), triangles: median('triangles'), textures: median('textures'),
      geometries: median('geometries'), simMs: median('simMs'), renderMs: median('renderMs'), frames,
    };
  } finally {
    try {
      await context.close();
    } finally {
      await new Promise(done => server.close(done));
    }
  }
}

await stat(resolve(root, 'index.html')).catch(() => {
  throw new Error('Run npm run build before benchmarking');
});
await mkdir(shots, { recursive: true });
await mkdir(dirname(output), { recursive: true });

const rendererArgs = values.gpu ? ['--disable-software-rasterizer'] :
  ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || chromium.executablePath(),
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', ...rendererArgs],
});
try {
  const report = {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    browser: browser.version(), cpu: cpus()[0].model, gpu: values.gpu, warmup, samples,
    diskBytes: Object.fromEntries(await Promise.all(['public/models', 'public/audio', 'dist/assets'].map(
      async path => [path, await directoryBytes(path)]))),
  };
  const profiles = [
    ['desktop', { width: 1280, height: 720 }, 1, 'high'],
    ['mobile', { width: 390, height: 844 }, 2, 'balanced'],
  ];
  for (const [name, ...profile] of profiles) {
    console.log(name, 'starting');
    const result = await measure(browser, name, ...profile);
    report[name] = result;
    console.log(name, 'p50', result.frameMsP50.toFixed(1), 'ms, p95', result.frameMsP95.toFixed(1),
      'ms, calls', result.drawCalls, 'triangles', result.triangles, 'bytes', result.totalRuntimePayloadBytes);
  }
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser.close();
}
