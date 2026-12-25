import { writeFile } from 'node:fs/promises';
import { expect, test } from 'playwright/test';
import { createServer } from 'vite';

let server;

test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader'] } });

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    server: { host: '127.0.0.1', port: 0, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  await server.listen();
});

test.afterAll(async () => server?.close());

async function renderSheet(name) {
  const THREE = await import('/node_modules/three/build/three.module.js');
  const { preloadEnemyGlbAsset } = await import('/src/enemies/glbAssets.ts');
  const { createEnemyModel } = await import('/src/enemies/models.ts');
  const id = name === 'rocket_trooper' ? 'soldier' : name;
  if (!await preloadEnemyGlbAsset(id)) throw Error(`Could not load ${name}`);
  const rig = createEnemyModel(id);
  if (!rig.isGlb || !rig.skelAnim) throw Error(`Missing animated GLB for ${name}`);
  rig.healthBarGroup.visible = false;
  rig.setWeaponSlot(id === 'medic' ? 'secondary' : 'primary');
  const joints = {};
  rig.group.traverse(obj => {
    if (obj.isMesh) obj.castShadow = true;
    if (obj.name) joints[obj.name.replaceAll('_', '')] = obj;
  });
  const joint = key => joints[key].getWorldPosition(new THREE.Vector3());
  const width = 392;
  const height = 346;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  const gl = renderer.getContext();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xbab8ae);
  scene.add(rig.group, new THREE.HemisphereLight(0xd7eaff, 0xd9b698, 1.6));
  const key = new THREE.DirectionalLight(0xffe2be, 2.5);
  key.position.set(65, 160, 70);
  key.castShadow = true;
  Object.assign(key.shadow.camera, { left: -90, right: 90, top: 100, bottom: -80, near: 10, far: 340 });
  key.shadow.mapSize.set(1024, 1024);
  const rim = new THREE.DirectionalLight(0xa8caff, 1.5);
  rim.position.set(-4, 4, -3);
  scene.add(key, rim);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshStandardMaterial({ color: 0x928979 }));
  floor.receiveShadow = true;
  floor.rotation.x = -Math.PI / 2;
  const grid = new THREE.GridHelper(600, 60, 0x645d51, 0x847e72);
  grid.position.y = 0.01;
  scene.add(floor, grid);
  const camera = new THREE.PerspectiveCamera(32, width / height, 1, 600);
  const sheet = document.createElement('canvas');
  sheet.width = (width + 4) * 8;
  sheet.height = 74 + 5 * (height + 4);
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#111c29';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  let frames = 0;

  function render(column, row, label, target, azimuth, elevation, distance) {
    const theta = THREE.MathUtils.degToRad(azimuth);
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    camera.position.setFromSphericalCoords(distance, phi, theta).add(target);
    camera.lookAt(target);
    renderer.render(scene, camera);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR || renderer.info.render.triangles < 12000) {
      throw Error(`WebGL draw failed at ${name} ${column} ${label}`);
    }
    const x = column * (width + 4);
    const y = 74 + row * (height + 4);
    ctx.drawImage(renderer.domElement, x, y);
    ctx.fillStyle = '#111c29d9';
    ctx.fillRect(x, y, 83, 24);
    ctx.fillStyle = 'white';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText(label, x + 7, y + 17);
    frames++;
  }

  const aimSpans = [];
  const stepsPerCycle = 80;
  for (const [side, sign] of [1, -1].entries()) {
    rig.skelAnim.reset();
    const input = {
      state: 'run', localMoveX: sign, localMoveZ: 0, runTimeScale: 1, dt: 1 / (stepsPerCycle * 1.45),
      aimPitch: 0, aimYawDelta: 0, fireKick: 0,
    };
    for (let i = 0; i < stepsPerCycle * 3; i++) rig.skelAnim.update(input);
    const aim = ['spine', 'chest', 'head', 'weaponR'].map(key => ({
      joint: joints[key], inverse: joints[key].getWorldQuaternion(new THREE.Quaternion()).invert(), yaw: [],
    }));
    for (let i = 0; i < stepsPerCycle; i++) {
      if (i > 0) rig.skelAnim.update(input);
      rig.group.updateMatrixWorld(true);
      for (const { joint, inverse, yaw } of aim) {
        const delta = joint.getWorldQuaternion(new THREE.Quaternion()).multiply(inverse);
        const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(delta);
        yaw.push(THREE.MathUtils.radToDeg(Math.atan2(forward.x, forward.z)));
      }
      if (i % (stepsPerCycle / 4) !== 0) continue;
      const phase = i * 4 / stepsPerCycle;
      const column = 4 * side + phase;
      const x = column * (width + 4);
      ctx.font = 'bold 21px sans-serif';
      ctx.fillStyle = '#b4deff';
      ctx.fillText(name.toUpperCase().replace('_', ' '), x + 10, 27);
      ctx.fillStyle = 'white';
      ctx.fillText(`${side === 0 ? 'run_left' : 'run_right'}   /   ${phase * 25}%`, x + 10, 56);
      const center = new THREE.Vector3(0, 40, 0);
      const hands = joint('handL').lerp(joint('handR'), 0.5);
      const torso = joint('chest').lerp(joint('head'), 0.45);
      const feet = joint('footL').lerp(joint('footR'), 0.5);
      feet.y = 17;
      if (phase % 2 === 0) {
        const stride = (joint('footL').x - joint('footR').x) * sign * (phase === 0 ? 1 : -1);
        if (stride < 22) throw Error(`Incomplete ${name} stride at phase ${phase}`);
      }
      renderer.shadowMap.needsUpdate = true;
      render(column, 0, 'POV', center, 0, 8, 175);
      render(column, 1, '3/4', center, sign * 46, 8, 179);
      render(column, 2, 'TORSO', torso, -12, 2, 83);
      render(column, 3, 'HANDS', hands, -53, 16, 66);
      render(column, 4, 'FEET', feet, 8, 7, 104);
    }
    aimSpans.push(...aim.map(({ yaw }) => Math.max(...yaw) - Math.min(...yaw)));
  }
  renderer.dispose();
  return { revision: THREE.REVISION, frames, aimSpans, png: sheet.toDataURL().split(',')[1] };
}

for (const name of ['demoman', 'heavy', 'medic', 'pyro', 'rocket_trooper', 'scout']) {
  test(`${name} strafes on the combat rig`, async ({ page }, info) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => {
      if (msg.type() === 'error' || /WebGL.*(error|invalid)/i.test(msg.text())) errors.push(msg.text());
    });
    page.on('requestfailed', request => errors.push(request.url()));
    page.on('response', response => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    await page.route('**/strafe.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(new URL('/strafe.html', server.resolvedUrls.local[0]).href);
    const { revision, frames, aimSpans, png } = await page.evaluate(renderSheet, name);
    expect(revision).toBe('170');
    expect(frames).toBe(40);
    expect(errors).toEqual([]);
    const maxYawSpan = Math.max(...aimSpans);
    expect(maxYawSpan).toBeLessThanOrEqual(0.15);
    console.log(name, frames, 'views, max aim span', maxYawSpan.toFixed(4), 'degrees');
    await writeFile(info.outputPath(`${name}.png`), Buffer.from(png, 'base64'));
  });
}
