import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile, readdir, stat, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, dirname, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { cpus } from 'node:os';

const require = createRequire(import.meta.url);
const modules = '/var/lib/openbot/OpenBot/Shared/workspace/idleholt/node_modules/';
const chrome = '/var/lib/openbot/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome';
let playwright;
try {
  playwright = require(modules + 'playwright');
} catch {
  playwright = require(modules + 'playwright-core');
}
const { values } = parseArgs({ options: {
  warmup: { type: 'string', default: '8' },
  samples: { type: 'string', default: '30' },
  'out-json': { type: 'string', default: 'bench.json' },
  'screenshot-dir': { type: 'string', default: 'bench-shots' },
} });
const warmup = Number(values.warmup);
const samples = Number(values.samples);
if (!Number.isSafeInteger(warmup) || warmup < 0 || !Number.isSafeInteger(samples) || samples < 2)
  throw Error('Expected a nonnegative warmup and at least two samples');
const shots = values['screenshot-dir'];
const root = resolve('dist');
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.jpg': 'image/jpeg' };
let activeTransfers = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname; 
  const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
  try {
    if (!file.startsWith(root + sep)) throw Error('outside dist');
    const body = path.startsWith('/api/') ? Buffer.from('{}') : await readFile(file);
    const entry = { path, bytes: body.length, finished: 0 };
    activeTransfers.push(entry);
    res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/json',
      'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.on('finish', () => { entry.finished = performance.now(); });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Length': 0 }).end();
  }
});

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

async function measure(browser, origin, name, viewport, deviceScaleFactor, graphicsQuality) {
  activeTransfers = [];
  let initialCutoffMs = Infinity;
  const context = await browser.newContext({ viewport, deviceScaleFactor, isMobile: name === 'mobile',
    serviceWorkers: 'block' });
  try {
    await context.route(url => /^https?:/.test(url.href) && url.origin !== origin, route => route.abort());
    await context.addInitScript(quality => {
      localStorage.setItem('tf2_heavy_arena_settings_v1', JSON.stringify({ graphicsQuality: quality }));
      let seed = 421309;
      Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    }, graphicsQuality);
    const page = await context.newPage();
    page.setDefaultTimeout(180000);
    const errors = [];
    page.on('console', msg => {
      if (msg.text().startsWith('bench ')) console.error(name, msg.text());
    });
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    const cdp = await context.newCDPSession(page);
    const requests = new Map();
    await cdp.send('Network.enable');
    await cdp.send('Performance.enable');
    cdp.on('Network.responseReceived', ({ requestId, response, timestamp }) => {
      if (response.url.startsWith(origin + '/')) requests.set(requestId, {
        path: response.url.slice(origin.length), status: response.status,
        chunks: [[timestamp, response.encodedDataLength]], bytes: 0, finished: Infinity,
      });
    });
    cdp.on('Network.dataReceived', ({ requestId, timestamp, encodedDataLength }) => {
      requests.get(requestId)?.chunks.push([timestamp, encodedDataLength]);
    });
        cdp.on('Network.loadingFinished', ({ requestId, timestamp, encodedDataLength }) => {
      const request = requests.get(requestId);
      if (request) Object.assign(request, { bytes: encodedDataLength, finished: timestamp });
    });
    await page.goto(origin + '/?bench=1', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__HEAVYSIM_BENCH__ || !!document.querySelector('.hs-webgl-fallback'));
    initialCutoffMs = performance.now();
    console.error(name, 'first playable, starting combat');
    const frames = await page.evaluate(async ({ warmup, samples }) => {
      const bench = window.__HEAVYSIM_BENCH__;
      await bench.startCombatBench();
      console.info('bench formation ready');
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      for (let i = 0; i < warmup; i++) {
        await frame();
      }
      console.info('bench warmup complete');
      const frames = [];
      let last = performance.now();
      for (let i = 0; i < samples; i++) {
        await frame();
        const now = performance.now();
        const stats = bench.getStats();
        if (stats.enemies !== 11 || stats.visible !== 11 || !stats.shots || !stats.calls)
          throw Error('Invalid combat frame ' + JSON.stringify(stats));
        frames.push({ ...stats, interval: now - last });
        last = now;
      }
      if (frames.at(-1).shots <= frames[0].shots) throw Error('Minigun stopped firing');
      console.info('bench samples complete');
      return frames;
    }, { warmup, samples });
        const transfers = activeTransfers.map(({ path, bytes, finished }) => ({
      path,
      bytes,
      initialBytes: finished > 0 && finished <= initialCutoffMs ? bytes : 0,
    }));
    await page.screenshot({ path: resolve(shots, name + '_combat.png') });
    if (name === 'desktop') {
      await page.evaluate(() => window.__HEAVYSIM_BENCH__.showLineupBench());
      await page.locator('#hud-root').evaluate(el => { el.style.visibility = 'hidden'; });
      await page.screenshot({ path: resolve(shots, 'lineup_6class.png') });
    }
    if (errors.length) throw Error(errors.join('\n'));
    const intervals = frames.map(f => f.interval);
    const median = key => percentile(frames.map(f => f[key]), 0.5);
    const summary = { frameMsP50: percentile(intervals, 0.5), frameMsP95: percentile(intervals, 0.95),
      frameMsP99: percentile(intervals, 0.99), effectiveFps: 1000 * intervals.length / intervals.reduce((a,b) => a+b),
      drawCalls: median('calls'), triangles: median('triangles'), textures: median('textures'),
      geometries: median('geometries'), simMs: median('simMs'), renderMs: median('renderMs'),
      initialPayloadBytes: transfers.reduce((n,r) => n+r.initialBytes, 0),
      totalRuntimePayloadBytes: transfers.reduce((n,r) => n+r.bytes, 0) };
    console.log(name, 'p50', summary.frameMsP50.toFixed(1), 'ms, p95', summary.frameMsP95.toFixed(1),
      'ms, calls', summary.drawCalls, 'triangles', summary.triangles, 'bytes', summary.totalRuntimePayloadBytes);
    return { viewport, deviceScaleFactor, graphicsQuality, ...summary, frames, transfers };
  } finally {
    await context.close();
  }
}

await mkdir(shots, { recursive: true });
await mkdir(dirname(resolve(values['out-json'])), { recursive: true });
await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
let browser;
try {
  browser = await playwright.chromium.launch({ executablePath: chrome, args: [
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist',
    '--no-sandbox', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required',
  ] });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const report = { revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    browser: browser.version(), cpu: cpus()[0].model, warmup, samples,
    diskBytes: Object.fromEntries(await Promise.all(['public/models','public/audio','dist/assets'].map(
      async path => [path, await directoryBytes(path)]))) };
  report.desktop = await measure(browser, origin, 'desktop', { width: 1280, height: 720 }, 1, 'high');
  await writeFile(resolve(shots, 'desktop.json'), JSON.stringify(report.desktop, null, 2) + '\n');
  report.mobile = await measure(browser, origin, 'mobile', { width: 390, height: 844 }, 2, 'balanced');
  await writeFile(values['out-json'], JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser?.close();
  server.close();
}
