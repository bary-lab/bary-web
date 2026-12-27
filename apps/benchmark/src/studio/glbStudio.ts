import {
  createEngine,
  Geometries,
  type EntityHandle,
  type BaryEngine,
  type OrbitControls,
} from 'bary';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { BenchmarkLiveStats } from '../benchmarks/palette.js';
import { assetUrl } from '../assets.js';

export interface GlbParseComparison {
  fileName: string;
  fileSizeKB: number;
  baryWasmMs: number;
  threeGltfMs: number;
  speedup: number;
  meshCount: number;
  triangleCount: number;
}

export interface GlbStudioController {
  getStats(): BenchmarkLiveStats;
  setShadows(enabled: boolean): void;
  setAutoSpin(enabled: boolean): void;
  runGlbParseBenchmark(): Promise<GlbParseComparison>;
  dispose(): void;
}

export async function createGlbStudio(
  host: HTMLElement,
  onPick: (info: string) => void,
  onLoaded: (summary: string) => void,
): Promise<GlbStudioController> {
  host.innerHTML = '';
  const canvas = document.createElement('canvas');
  host.appendChild(canvas);

  const engine: BaryEngine = await createEngine({
    canvas,
    antialias: true,
    shadows: true,
    exposure: 1.12,
    skyHorizon: [0.22, 0.27, 0.35],
    skyZenith: [0.05, 0.08, 0.14],
    camera: {
      fov: 44,
      near: 0.1,
      far: 200,
      position: [6.8, 5.2, 8.6],
      target: [0, 2.8, 0],
    },
  });

  const { scene } = engine;
  scene.lights.setDirectionalLight({
    direction: [-0.6, -0.82, -0.5],
    color: [1.0, 0.96, 0.9],
    intensity: 3.3,
    castShadow: true,
    shadowExtent: 12,
    shadowBias: 0.0014,
  });
  scene.lights.setHemisphereLight({
    skyColor: [0.38, 0.52, 0.78],
    groundColor: [0.12, 0.10, 0.14],
    intensity: 1.05,
  });
  scene.lights.addPointLight({ position: [5, 5.5, 4], color: [1.0, 0.62, 0.22], intensity: 22, range: 18 });
  scene.lights.addPointLight({ position: [-5.5, 4.5, -3], color: [0.26, 0.72, 1.0], intensity: 18, range: 18 });

  // Matte architectural floor receiving crisp PCF shadows
  const floorMat = scene.registerMaterial({
    baseColor: [0.035, 0.042, 0.06, 1],
    metallic: 0.15,
    roughness: 0.74,
  });
  const floor = scene.spawn({
    geometry: Geometries.plane(32, 32),
    materialId: floorMat,
    position: [0, 0, 0],
    castShadow: false,
    name: 'StudioFloor',
  });

  // Load real multi-node textured PBR binary GLB via Rust WASM parser
  const loaded = await scene.loadGLB(assetUrl('models/bary-foundry-core.glb'), { position: [0, 0, 0] });
  onLoaded(
    `Loaded bary-foundry-core.glb — ${loaded.meshCount} meshes, ${loaded.materialCount} PBR materials, ${loaded.textureCount} PNG textures (Rust parse: ${loaded.parseTimeMs.toFixed(2)} ms)`,
  );

  // Orbiting procedural satellite nodes to showcase mixed GLB + procedural PBR
  const satMat = scene.registerMaterial({
    baseColor: [0.3, 0.85, 0.98, 1],
    metallic: 0.9,
    roughness: 0.18,
    emissive: [0.08, 0.24, 0.35],
  });
  const satPivot = scene.spawnGroup({ position: [0, 3.35, 0], name: 'SatellitePivot' });
  const satA = scene.spawn({
    geometry: Geometries.icosahedron(0.32, 0),
    materialId: satMat,
    position: [3.8, 0.3, 0],
    parent: satPivot,
    name: 'SatelliteAlpha',
  });
  const satB = scene.spawn({
    geometry: Geometries.icosahedron(0.24, 0),
    materialId: satMat,
    position: [-3.8, -0.3, 0],
    parent: satPivot,
    name: 'SatelliteBeta',
  });

  // Click-to-pick raycasting via Rust WASM
  const highlightMat = scene.registerMaterial({
    baseColor: [1.0, 0.75, 0.22, 1],
    metallic: 0.85,
    roughness: 0.18,
    emissive: [0.65, 0.32, 0.05],
  });
  let selectedEntity: EntityHandle | null = null;
  let prevMaterialId = 0;

  const onCanvasClick = (ev: MouseEvent) => {
    const hit = scene.raycastCanvas(canvas, ev.clientX, ev.clientY);
    if (!hit || hit.entityId === floor.id) {
      if (selectedEntity && selectedEntity.alive) {
        selectedEntity.setMaterial(prevMaterialId);
        selectedEntity = null;
      }
      onPick('Click any part of the GLB assembly to raycast-pick via Rust WASM.');
      return;
    }
    if (selectedEntity && selectedEntity.alive) {
      selectedEntity.setMaterial(prevMaterialId);
    }
    const meta = engine.world.metaView();
    const slot = hit.entityId & 0x000f_ffff;
    prevMaterialId = meta[slot * 4 + 1];
    selectedEntity = hit.entity;
    selectedEntity.setMaterial(highlightMat);
    onPick(
      `Picked Entity #${hit.entityId} (slot ${slot}) · dist ${hit.distance.toFixed(2)}m · world (${hit.point[0].toFixed(2)}, ${hit.point[1].toFixed(2)}, ${hit.point[2].toFixed(2)})`,
    );
  };
  canvas.addEventListener('click', onCanvasClick);

  const controls: OrbitControls = engine.createOrbitControls({
    autoRotate: false,
    minDistance: 3.5,
    maxDistance: 28,
  });

  let autoSpin = true;
  const outerGimbal = loaded.entities[3]; // OuterGimbalNode
  const innerGimbal = loaded.entities[4]; // InnerGimbalAssembly (carries 6 child vanes!)

  engine.loop((dt) => {
    if (autoSpin) {
      if (outerGimbal?.alive) outerGimbal.rotateEuler(dt * 0.45, dt * 0.2, 0);
      if (innerGimbal?.alive) innerGimbal.rotateEuler(-dt * 0.65, 0, dt * 0.35);
      satPivot.rotateY(dt * 0.8);
      satA.rotateY(dt * 1.8);
      satB.rotateY(-dt * 2.1);
    }
    controls.update(dt);
  });

  return {
    getStats(): BenchmarkLiveStats {
      return {
        fps: engine.stats.fps,
        frameTimeMs: engine.stats.frameTimeMs,
        cpuStepMs: engine.stats.cpuStepMs,
        entityCount: engine.stats.entityCount,
        drawCalls: engine.stats.drawCalls,
        jsHeapMB: engine.stats.jsHeapMB,
      };
    },
    setShadows(enabled: boolean): void {
      engine.renderer.shadowsEnabled = enabled;
      scene.lights.directional.castShadow = enabled;
    },
    setAutoSpin(enabled: boolean): void {
      autoSpin = enabled;
    },
    async runGlbParseBenchmark(): Promise<GlbParseComparison> {
      const res = await fetch(assetUrl('models/benchmark-complex.glb'));
      const arrayBuf = await res.arrayBuffer();
      const u8 = new Uint8Array(arrayBuf);
      const runs = 5;

      // 1. Bary Rust WASM binary parser (warm 1 + timed 5)
      const warm = engine.world.parseGLB(u8);
      const meshCount = warm.primitives.length;
      const triangleCount = warm.primitives.reduce((acc, p) => acc + p.indices.length / 3, 0);

      const fStart = performance.now();
      for (let i = 0; i < runs; i++) {
        engine.world.parseGLB(u8);
      }
      const baryWasmMs = (performance.now() - fStart) / runs;

      // 2. Three.js GLTFLoader.parse() (warm 1 + timed 5)
      const loader = new GLTFLoader();
      const parseThree = () =>
        new Promise<void>((resolve, reject) => {
          loader.parse(arrayBuf.slice(0), '', () => resolve(), reject);
        });
      await parseThree();
      const tStart = performance.now();
      for (let i = 0; i < runs; i++) {
        await parseThree();
      }
      const threeGltfMs = (performance.now() - tStart) / runs;

      return {
        fileName: 'benchmark-complex.glb',
        fileSizeKB: arrayBuf.byteLength / 1024,
        baryWasmMs,
        threeGltfMs,
        speedup: threeGltfMs / Math.max(baryWasmMs, 0.01),
        meshCount,
        triangleCount,
      };
    },
    dispose(): void {
      canvas.removeEventListener('click', onCanvasClick);
      controls.dispose();
      engine.dispose();
      host.innerHTML = '';
    },
  };
}
