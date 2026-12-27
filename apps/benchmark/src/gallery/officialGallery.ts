import {
  configureDracoDecoder,
  createEngine,
  Geometries,
  type EntityHandle,
  type BaryEngine,
  type GLBAsset,
  type GLBInstance,
  type OrbitControls,
} from 'bary';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { BenchmarkLiveStats } from '../benchmarks/palette.js';
import type { GlbParseComparison } from '../studio/glbStudio.js';
import { assetUrl } from '../assets.js';

export type OfficialModelId = 'helmet' | 'robot' | 'foundry';

export interface GalleryState {
  model: OfficialModelId;
  summary: string;
  clips: string[];
  activeClip: string;
  squadSize: number;
  pickInfo: string;
}

export interface OfficialGalleryController {
  getStats(): BenchmarkLiveStats;
  getState(): GalleryState;
  selectModel(model: OfficialModelId): Promise<void>;
  selectClip(name: string): void;
  setSquadSize(count: number): void;
  setPostFx(opts: { shadows?: boolean; ssao?: boolean; bloom?: boolean; autoSpin?: boolean }): void;
  runGlbParseBenchmark(): Promise<GlbParseComparison>;
  dispose(): void;
}

export async function createOfficialGallery(
  host: HTMLElement,
  initialModel: OfficialModelId = 'helmet',
  onUpdate?: (state: GalleryState) => void,
): Promise<OfficialGalleryController> {
  configureDracoDecoder({ decoderPath: assetUrl('draco/') });

  host.innerHTML = '';
  const canvas = document.createElement('canvas');
  host.appendChild(canvas);

  const engine: BaryEngine = await createEngine({
    canvas,
    antialias: true,
    shadows: true,
    exposure: 1.1,
    iblIntensity: 1.15,
    bloomEnabled: true,
    bloomThreshold: 0.95,
    bloomIntensity: 0.42,
    ssaoEnabled: true,
    ssaoIntensity: 0.65,
    vignette: 0.22,
    skyHorizon: [0.16, 0.21, 0.30],
    skyZenith: [0.03, 0.05, 0.09],
    initialCapacity: 4096,
    camera: { fov: 42, near: 0.1, far: 160, position: [0, 1.2, 4.0], target: [0, 0.2, 0] },
  });

  const controls: OrbitControls = engine.createOrbitControls({
    autoRotate: true,
    autoRotateSpeed: 0.28,
    minDistance: 1.8,
    maxDistance: 42,
  });

  const state: GalleryState = {
    model: initialModel,
    summary: 'Loading model…',
    clips: [],
    activeClip: '',
    squadSize: 1,
    pickInfo: 'Click any surface in Foundry Core to raycast-pick inside Rust WASM.',
  };

  let activeInstances: GLBInstance[] = [];
  let activeProps: EntityHandle[] = [];
  let cachedAssets = new Map<OfficialModelId, GLBAsset>();
  let autoSpin = true;
  let selectedEntity: EntityHandle | null = null;
  let prevMaterialId = 0;

  const floorMat = engine.scene.registerMaterial({
    baseColor: [0.055, 0.068, 0.092, 1],
    metallic: 0.22,
    roughness: 0.62,
  });
  const highlightMat = engine.scene.registerMaterial({
    baseColor: [1.0, 0.74, 0.2, 1],
    metallic: 0.85,
    roughness: 0.18,
    emissive: [0.85, 0.42, 0.08],
  });
  const floorGeo = Geometries.plane(42, 42);
  let floorHandle: EntityHandle | null = null;

  function clearSceneObjects(): void {
    for (const inst of activeInstances) inst.dispose();
    activeInstances = [];
    for (const h of activeProps) h.destroy();
    activeProps = [];
    floorHandle = null;
    selectedEntity = null;
  }

  async function getAsset(id: OfficialModelId): Promise<GLBAsset> {
    const existing = cachedAssets.get(id);
    if (existing) return existing;
    const url =
      id === 'helmet'
        ? assetUrl('models/DamagedHelmet.glb')
        : id === 'robot'
          ? assetUrl('models/RobotExpressive.glb')
          : assetUrl('models/bary-foundry-core.glb');
    const asset = await engine.scene.loadGLBAsset(url);
    cachedAssets.set(id, asset);
    return asset;
  }

  function spawnRobots(asset: GLBAsset, count: number, clipName: string): void {
    for (const inst of activeInstances) inst.dispose();
    activeInstances = [];

    const side = Math.round(Math.sqrt(count));
    const half = (side - 1) * 0.5;
    const spacing = 3.2;
    const clipIdx = Math.max(0, asset.animations.findIndex((a) => a.name === clipName));

    for (let gz = 0; gz < side; gz++) {
      for (let gx = 0; gx < side; gx++) {
        const idx = gz * side + gx;
        const inst = asset.instantiate({
          position: [(gx - half) * spacing, 0, (gz - half) * spacing],
          scale: 0.55,
          autoPlayAnimation: clipIdx,
          animationTimeOffset: count === 1 ? 0 : idx * 0.22,
        });
        activeInstances.push(inst);
      }
    }

    engine.scene.lights.directional.shadowExtent = count === 1 ? 7 : side * 2.8 + 4;
    const camDist = count === 1 ? 7.2 : side * 3.8 + 4.5;
    engine.scene.camera.setPosition(camDist * 0.55, camDist * 0.48, camDist).lookAt(0, 1.4, 0);
    controls.syncFromCamera();
  }

  async function loadModel(id: OfficialModelId): Promise<void> {
    state.model = id;
    state.summary = `Loading ${id}…`;
    onUpdate?.({ ...state });

    clearSceneObjects();
    engine.scene.lights.clearPointLights();

    const asset = await getAsset(id);

    if (id === 'helmet') {
      engine.renderer.backdropMode = 'sky';
      engine.renderer.skyHorizon = [0.16, 0.22, 0.32];
      engine.renderer.skyZenith = [0.025, 0.04, 0.075];
      engine.renderer.iblIntensity = 1.25;
      engine.renderer.bloomThreshold = 1.15;
      engine.renderer.bloomIntensity = 0.32;
      engine.renderer.exposure = 1.06;
      engine.scene.lights.setDirectionalLight({
        direction: [-0.55, -0.7, -0.45],
        color: [1.0, 0.96, 0.9],
        intensity: 2.4,
        castShadow: true,
        shadowExtent: 4.5,
      });
      engine.scene.lights.addPointLight({ position: [3.4, 2.2, 2.8], color: [1.0, 0.65, 0.28], intensity: 12, range: 14 });
      engine.scene.lights.addPointLight({ position: [-3.4, 1.6, 2.4], color: [0.22, 0.72, 1.0], intensity: 11, range: 14 });

      const inst = asset.instantiate({ position: [0, 0.15, 0], scale: 1.18 });
      activeInstances.push(inst);
      state.clips = [];
      state.activeClip = '';
      state.squadSize = 1;
      state.summary = `DamagedHelmet.glb (Official Khronos/Three.js PBR hero) — 5 textures (Albedo, Normal, MetallicRoughness, AO, Emissive Bloom) + PMREM IBL · Rust parse ${asset.parseTimeMs.toFixed(2)}ms`;
      engine.scene.camera.setPosition(0.45, 0.45, 4.45).lookAt(0, 0.15, 0);
      controls.autoRotate = autoSpin;
      controls.autoRotateSpeed = 0.38;
      controls.syncFromCamera();
    } else if (id === 'robot') {
      engine.renderer.backdropMode = 'studio';
      engine.renderer.skyHorizon = [0.36, 0.44, 0.56];
      engine.renderer.skyZenith = [0.14, 0.20, 0.30];
      engine.renderer.iblIntensity = 1.0;
      engine.renderer.bloomThreshold = 1.1;
      engine.renderer.bloomIntensity = 0.24;
      engine.renderer.exposure = 1.06;
      engine.scene.lights.setDirectionalLight({
        direction: [-0.5, -0.85, -0.45],
        color: [1.0, 0.96, 0.9],
        intensity: 2.75,
        castShadow: true,
        shadowExtent: 7.5,
      });
      engine.scene.lights.addPointLight({ position: [4, 4, 4], color: [1.0, 0.78, 0.55], intensity: 14, range: 18 });

      floorHandle = engine.scene.spawn({ geometry: floorGeo, materialId: floorMat, position: [0, 0, 0], castShadow: false });
      activeProps.push(floorHandle);

      state.clips = asset.animations.map((a) => a.name);
      state.activeClip = state.clips.includes('Dance') ? 'Dance' : state.clips[0] ?? '';
      state.squadSize = 1;
      spawnRobots(asset, state.squadSize, state.activeClip);
      state.summary = `RobotExpressive.glb (Official Three.js skinning demo) — ${asset.animationCount} animation clips, ${asset.skinCount} skeletal skins · Zero-GC Rust WASM animation & GPU skinning`;
      controls.autoRotate = false;
    } else {
      engine.renderer.backdropMode = 'sky';
      engine.renderer.skyHorizon = [0.20, 0.26, 0.36];
      engine.renderer.skyZenith = [0.04, 0.07, 0.13];
      engine.renderer.iblIntensity = 1.1;
      engine.renderer.bloomThreshold = 1.0;
      engine.renderer.bloomIntensity = 0.35;
      engine.renderer.exposure = 1.1;
      engine.scene.lights.setDirectionalLight({
        direction: [-0.6, -0.82, -0.5],
        color: [1.0, 0.96, 0.9],
        intensity: 3.1,
        castShadow: true,
        shadowExtent: 12,
      });
      engine.scene.lights.addPointLight({ position: [5, 5.5, 4], color: [1.0, 0.62, 0.22], intensity: 22, range: 18 });
      engine.scene.lights.addPointLight({ position: [-5.5, 4.5, -3], color: [0.26, 0.72, 1.0], intensity: 18, range: 18 });

      floorHandle = engine.scene.spawn({ geometry: floorGeo, materialId: floorMat, position: [0, 0, 0], castShadow: false });
      activeProps.push(floorHandle);

      const inst = asset.instantiate({ position: [0, 0, 0] });
      activeInstances.push(inst);
      state.clips = [];
      state.activeClip = '';
      state.squadSize = 1;
      state.summary = `bary-foundry-core.glb — ${asset.meshCount} meshes, ${asset.materialCount} PBR materials, ${asset.textureCount} textures (Rust parse ${asset.parseTimeMs.toFixed(2)}ms)`;
      engine.scene.camera.setPosition(6.8, 5.2, 8.6).lookAt(0, 2.8, 0);
      controls.autoRotate = false;
      controls.syncFromCamera();
    }

    engine.render(0.016);
    onUpdate?.({ ...state });
  }

  const onCanvasClick = (ev: MouseEvent) => {
    if (state.model !== 'foundry') return;
    const hit = engine.scene.raycastCanvas(canvas, ev.clientX, ev.clientY);
    if (!hit || (floorHandle && hit.entityId === floorHandle.id)) {
      if (selectedEntity?.alive) {
        selectedEntity.setMaterial(prevMaterialId);
        selectedEntity = null;
      }
      state.pickInfo = 'Click any part of Foundry Core to raycast-pick via Rust WASM.';
      onUpdate?.({ ...state });
      return;
    }
    if (selectedEntity?.alive) selectedEntity.setMaterial(prevMaterialId);
    const meta = engine.world.metaView();
    const slot = hit.entityId & 0x000f_ffff;
    prevMaterialId = meta[slot * 4 + 1];
    selectedEntity = hit.entity;
    selectedEntity.setMaterial(highlightMat);
    state.pickInfo = `Picked Entity #${hit.entityId} (slot ${slot}) · dist ${hit.distance.toFixed(2)}m`;
    onUpdate?.({ ...state });
  };
  canvas.addEventListener('click', onCanvasClick);

  await loadModel(initialModel);

  engine.loop((dt) => {
    if (autoSpin && state.model === 'foundry' && activeInstances[0]) {
      const ents = activeInstances[0].entities;
      if (ents[3]?.alive) ents[3].rotateEuler(dt * 0.45, dt * 0.2, 0);
      if (ents[4]?.alive) ents[4].rotateEuler(-dt * 0.65, 0, dt * 0.35);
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
    getState(): GalleryState {
      return { ...state };
    },
    selectModel: loadModel,
    selectClip(name: string): void {
      if (state.model !== 'robot' || !state.clips.includes(name)) return;
      state.activeClip = name;
      for (const inst of activeInstances) inst.setClip(name, true);
      onUpdate?.({ ...state });
    },
    setSquadSize(count: number): void {
      if (state.model !== 'robot') return;
      const asset = cachedAssets.get('robot');
      if (!asset) return;
      state.squadSize = count;
      spawnRobots(asset, count, state.activeClip);
      onUpdate?.({ ...state });
    },
    setPostFx(opts): void {
      if (opts.shadows !== undefined) {
        engine.renderer.shadowsEnabled = opts.shadows;
        engine.scene.lights.directional.castShadow = opts.shadows;
      }
      if (opts.ssao !== undefined) engine.renderer.ssaoEnabled = opts.ssao;
      if (opts.bloom !== undefined) engine.renderer.bloomEnabled = opts.bloom;
      if (opts.autoSpin !== undefined) {
        autoSpin = opts.autoSpin;
        if (state.model === 'helmet') controls.autoRotate = autoSpin;
      }
    },
    async runGlbParseBenchmark(): Promise<GlbParseComparison> {
      const res = await fetch(assetUrl('models/benchmark-complex.glb'));
      const arrayBuf = await res.arrayBuffer();
      const u8 = new Uint8Array(arrayBuf);
      const runs = 5;

      const warm = engine.world.parseGLB(u8, false);
      const meshCount = warm.primitives.length;
      const triangleCount = warm.primitives.reduce((acc, p) => acc + p.indices.length / 3, 0);

      const fStart = performance.now();
      for (let i = 0; i < runs; i++) engine.world.parseGLB(u8, false);
      const baryWasmMs = (performance.now() - fStart) / runs;

      const loader = new GLTFLoader();
      const parseThree = () =>
        new Promise<void>((resolve, reject) => {
          loader.parse(arrayBuf.slice(0), '', () => resolve(), reject);
        });
      await parseThree();
      const tStart = performance.now();
      for (let i = 0; i < runs; i++) await parseThree();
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
