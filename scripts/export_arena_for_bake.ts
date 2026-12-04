import fs from 'node:fs';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

class StubGradient {
  addColorStop(): void {}
}

class StubCtx {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  font = '';
  textAlign = '';
  textBaseline = '';
  globalAlpha = 1;
  fillRect(): void {}
  strokeRect(): void {}
  clearRect(): void {}
  beginPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  bezierCurveTo(): void {}
  arc(): void {}
  ellipse(): void {}
  fill(): void {}
  stroke(): void {}
  save(): void {}
  restore(): void {}
  translate(): void {}
  rotate(): void {}
  scale(): void {}
  setLineDash(): void {}
  fillText(): void {}
  createLinearGradient(): StubGradient {
    return new StubGradient();
  }
  createRadialGradient(): StubGradient {
    return new StubGradient();
  }
  createImageData(w: number, h: number): { data: Uint8ClampedArray; width: number; height: number } {
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  }
  putImageData(): void {}
}

(globalThis as unknown as { document: unknown }).document = {
  createElement: () => ({
    width: 64,
    height: 64,
    getContext: () => new StubCtx(),
  }),
};

class NodeFileReader {
  result: ArrayBuffer | string | null = null;
  onloadend: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  readAsArrayBuffer(blob: Blob): void {
    blob
      .arrayBuffer()
      .then((buf) => {
        this.result = buf;
        this.onloadend?.();
      })
      .catch((err) => this.onerror?.(err));
  }
}

(globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader;

async function main(): Promise<void> {
  const { buildArenaMap } = await import('../src/map/arena');
  const arena = buildArenaMap();
  const playable = arena.root.userData.playableStaticGroup as THREE.Group;

  const exportRoot = new THREE.Group();
  exportRoot.name = 'arena_playable';
  const plainMats = new Map<string, THREE.MeshStandardMaterial>();

  playable.updateMatrixWorld(true);
  playable.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const matName = rawMat?.name || obj.name.replace(/^static-/, '') || 'concreteWall';
    let plain = plainMats.get(matName);
    if (!plain) {
      plain = new THREE.MeshStandardMaterial({ name: matName, color: 0xffffff });
      plainMats.set(matName, plain);
    }
    const geo = obj.geometry.clone();
    geo.applyMatrix4(obj.matrixWorld);
    const mesh = new THREE.Mesh(geo, plain);
    mesh.name = `static-${matName}`;
    exportRoot.add(mesh);
  });

  const exporter = new GLTFExporter();
  const glb = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      exportRoot,
      (res) => resolve(res as ArrayBuffer),
      (err) => reject(err),
      { binary: true }
    );
  });

  fs.writeFileSync('/tmp/heavysim_arena_in.glb', Buffer.from(glb));
  fs.writeFileSync(
    '/tmp/heavysim_arena_lights.json',
    JSON.stringify(
      {
        sunPos: arena.root.userData.sunPos,
        lampLights: arena.root.userData.lampLights,
      },
      null,
      2
    )
  );
  console.log(
    `Exported ${exportRoot.children.length} static meshes (${(glb.byteLength / 1024).toFixed(1)} KB) and ${(arena.root.userData.lampLights as unknown[]).length} lamps`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
