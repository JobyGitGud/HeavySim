import * as THREE from 'three';

export const DECAL_NORMAL_LIFT = 0.35;

export type ArenaDecalKind =
  | 'arena_crater'
  | 'wall_scorch'
  | 'wall_stencil'
  | 'bullet_impact'
  | 'bullet_impact_b';

export function pbrDecalsEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  return new URLSearchParams(window.location.search).get('decals') !== 'off';
}

export const ARENA_DECAL_TUNING: Record<
  ArenaDecalKind,
  { color: number; normalScale: number; aoIntensity: number; envIntensity: number }
> = {
  arena_crater: { color: 0xcbc2b4, normalScale: 1.4, aoIntensity: 0.82, envIntensity: 1.5 },
  wall_scorch: { color: 0xcbc2b4, normalScale: 0.65, aoIntensity: 0.72, envIntensity: 0.3 },
  wall_stencil: { color: 0xe6dfd4, normalScale: 1.35, aoIntensity: 0.75, envIntensity: 0.5 },
  bullet_impact: { color: 0xc8beb0, normalScale: 1.35, aoIntensity: 0.85, envIntensity: 0.45 },
  bullet_impact_b: { color: 0xc8beb0, normalScale: 1.35, aoIntensity: 0.85, envIntensity: 0.45 },
};

export function createArenaDecalMaterial(kind: ArenaDecalKind) {
  const manager = new THREE.LoadingManager();
  const loader = new THREE.TextureLoader(manager);
  const load = (mapName: string, colorSpace: THREE.ColorSpace = THREE.NoColorSpace) => {
    const texture = loader.load(`/textures/decals/${kind}_${mapName}.webp`);
    texture.colorSpace = colorSpace;
    texture.anisotropy = 4;
    return texture;
  };

  const tuning = ARENA_DECAL_TUNING[kind];
  const map = load('albedo', THREE.SRGBColorSpace);
  const normalMap = load('normal');
  const roughnessMap = load('roughness');
  const aoMap = load('ao');
  aoMap.channel = 0;

  const material = new THREE.MeshStandardMaterial({
    color: tuning.color,
    map,
    normalMap,
    normalScale: new THREE.Vector2(tuning.normalScale, tuning.normalScale),
    roughnessMap,
    roughness: 1,
    aoMap,
    aoMapIntensity: tuning.aoIntensity,
    metalness: 0,
    envMapIntensity: tuning.envIntensity,
    transparent: true,
    alphaTest: 0.02,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    visible: false,
  });

  let failedUrl: string | undefined;
  manager.onError = (url) => {
    failedUrl = url;
  };
  const settled = new Promise<void>((resolve) => {
    manager.onLoad = () => {
      material.visible = failedUrl === undefined;
      resolve();
    };
  });

  return {
    material,
    async waitForReady(): Promise<void> {
      await settled;
      if (failedUrl) throw new Error(`Failed to load decal texture ${failedUrl}`);
    },
    dispose(): void {
      for (const texture of [map, normalMap, roughnessMap, aoMap]) {
        texture.dispose();
      }
      material.dispose();
    },
  };
}
