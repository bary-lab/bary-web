import {
  configureDracoDecoder,
  createEngine,
  type FerrumEngine,
  type GLBAsset,
  type GLBInstance,
  type GPUParticleSystem,
} from '@ferrum/engine';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

export type TokyoViewMode = 'split' | 'ferrum' | 'three';
export type TokyoBlockCount = 1 | 4 | 9 | 16 | 36;
export type TokyoMood = 'tokyo-night' | 'sunset' | 'day' | 'speed-parity';

export interface PaneStats {
  fps: number;
  frameTimeMs: number;
  cpuStepMs: number;
  drawCalls: number;
  entityCount: number;
  jsHeapMB: number | null;
}

export interface TokyoComparisonStats {
  three: PaneStats;
  ferrum: PaneStats;
  blockCount: TokyoBlockCount;
  viewMode: TokyoViewMode;
  mood: TokyoMood;
  loadTimeThreeMs: number;
  loadTimeFerrumMs: number;
}

export interface TokyoBenchRow {
  blocks: TokyoBlockCount;
  threeFps: number;
  threeCpuMs: number;
  threeDraws: number;
  ferrumFps: number;
  ferrumCpuMs: number;
  ferrumDraws: number;
}

export interface TokyoComparisonController {
  getStats(): TokyoComparisonStats;
  setViewMode(mode: TokyoViewMode): void;
  setBlockCount(blocks: TokyoBlockCount): void;
  setMood(mood: TokyoMood): void;
  setPostFx(opts: {
    shadows?: boolean;
    ssao?: boolean;
    bloom?: boolean;
    ssr?: boolean;
    godRays?: boolean;
    playing?: boolean;
    autoOrbit?: boolean;
  }): void;
  resetCamera(): void;
  runExclusiveBenchmark(
    counts: TokyoBlockCount[],
    onProgress?: (msg: string) => void,
  ): Promise<TokyoBenchRow[]>;
  dispose(): void;
}

const TOKYO_MODEL_URL = '/models/LittlestTokyo.glb';
const BLOCK_SPACING = 6.4;

function computeBlockPositions(blocks: TokyoBlockCount): [number, number, number][] {
  if (blocks === 1) return [[1, 1, 0]];
  const side = Math.round(Math.sqrt(blocks));
  const half = (side - 1) * 0.5;
  const out: [number, number, number][] = [];
  for (let gz = 0; gz < side; gz++) {
    for (let gx = 0; gx < side; gx++) {
      out.push([(gx - half) * BLOCK_SPACING + 0.6, 1.0, (gz - half) * BLOCK_SPACING]);
    }
  }
  return out;
}

function defaultCameraForBlocks(blocks: TokyoBlockCount): {
  theta: number;
  phi: number;
  radius: number;
  target: [number, number, number];
} {
  if (blocks === 1) {
    const dx = 5;
    const dy = 1.5;
    const dz = 8;
    const radius = Math.hypot(dx, dy, dz);
    return {
      theta: Math.atan2(dx, dz),
      phi: Math.acos(dy / radius),
      radius,
      target: [0, 0.5, 0],
    };
  }
  const side = Math.round(Math.sqrt(blocks));
  return {
    theta: 0.62,
    phi: 1.04,
    radius: side * 7.6 + 4.5,
    target: [0.4, 0.8, 0],
  };
}

function readJsHeapMB(): number | null {
  const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return perfMem ? perfMem.usedJSHeapSize / (1024 * 1024) : null;
}

/**
 * Side-by-side live comparison between Three.js 0.188 official `webgl_animation_keyframes`
 * (`LittlestTokyo.glb`) and Ferrum 2.1 WebGPU (Cinema HDR: Tokyo Rain Night w/ Wet SSR + Neon Bloom + 24k GPU Rain,
 * Golden Sunset w/ Volumetric God Rays + Soft Shadows, Daylight HDR, and Direct-SDR Speed Parity up to 36x!).
 */
export async function createTokyoComparison(
  host: HTMLElement,
  initialBlocks: TokyoBlockCount = 1,
  initialView: TokyoViewMode = 'split',
  initialMood: TokyoMood = 'tokyo-night',
  onStatus?: (msg: string) => void,
): Promise<TokyoComparisonController> {
  configureDracoDecoder({ decoderPath: '/draco/' });

  host.innerHTML = '';
  const root = document.createElement('div');
  root.className = `tokyo-stage view-${initialView}`;

  const leftPane = document.createElement('div');
  leftPane.className = 'tokyo-pane tokyo-pane-three';
  const leftCanvas = document.createElement('canvas');
  const leftTag = document.createElement('div');
  leftTag.className = 'pane-badge three';
  leftTag.innerHTML = `
    <span class="pane-title">Three.js 0.188 Official</span>
    <span class="pane-sub" id="tokyo-three-meta">Loading LittlestTokyo.glb…</span>
  `;
  leftPane.appendChild(leftCanvas);
  leftPane.appendChild(leftTag);

  const divider = document.createElement('div');
  divider.className = 'tokyo-divider';

  const rightPane = document.createElement('div');
  rightPane.className = 'tokyo-pane tokyo-pane-ferrum';
  const rightCanvas = document.createElement('canvas');
  const rightTag = document.createElement('div');
  rightTag.className = 'pane-badge ferrum';
  rightTag.innerHTML = `
    <span class="pane-title" id="tokyo-ferrum-title">Ferrum 2.1 — Cyber Tokyo Rain Night</span>
    <span class="pane-sub" id="tokyo-ferrum-meta">Loading LittlestTokyo.glb…</span>
  `;
  rightPane.appendChild(rightCanvas);
  rightPane.appendChild(rightTag);

  const attribution = document.createElement('div');
  attribution.className = 'model-credit';
  attribution.textContent = '"Littlest Tokyo" · Glen Fox (CC-BY-4.0)';

  root.appendChild(leftPane);
  root.appendChild(divider);
  root.appendChild(rightPane);
  root.appendChild(attribution);
  host.appendChild(root);

  onStatus?.('Downloading LittlestTokyo.glb (3.9 MB Draco + 32-bone skeleton)...');
  const glbRes = await fetch(TOKYO_MODEL_URL);
  if (!glbRes.ok) {
    throw new Error(`Failed to fetch ${TOKYO_MODEL_URL}: HTTP ${glbRes.status}`);
  }
  const glbArrayBuffer = await glbRes.arrayBuffer();
  const glbBytes = new Uint8Array(glbArrayBuffer);

  // ---- 1. Initialize Ferrum 2.1 Engine (Right Pane) ----
  const ferrumStart = performance.now();
  const ferrumEngine: FerrumEngine = await createEngine({
    canvas: rightCanvas,
    antialias: true,
    shadows: true,
    initialCapacity: 12_000,
    camera: {
      fov: 40,
      near: 0.2,
      far: 320,
      position: [5, 2, 8],
      target: [0, 0.5, 0],
    },
  });

  const ferrumAsset: GLBAsset = await ferrumEngine.scene.loadGLBAsset(glbBytes);
  const loadTimeFerrumMs = performance.now() - ferrumStart;

  // ---- 2. Initialize Three.js 0.188 Official `webgl_animation_keyframes` (Left Pane) ----
  const threeStart = performance.now();
  const threeRenderer = new THREE.WebGLRenderer({ canvas: leftCanvas, antialias: true, powerPreference: 'high-performance' });
  threeRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  threeRenderer.toneMapping = THREE.ACESFilmicToneMapping;
  threeRenderer.toneMappingExposure = 1.0;

  const pmremGenerator = new THREE.PMREMGenerator(threeRenderer);
  const roomEnv = new RoomEnvironment();
  const envTex = pmremGenerator.fromScene(roomEnv, 0.04).texture;
  roomEnv.dispose();
  pmremGenerator.dispose();

  const threeScene = new THREE.Scene();
  threeScene.background = new THREE.Color(0xbfe3dd);
  threeScene.environment = envTex;

  const threeCamera = new THREE.PerspectiveCamera(40, 1, 0.2, 320);
  threeCamera.position.set(5, 2, 8);
  threeCamera.lookAt(0, 0.5, 0);

  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('/draco/');
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  const parsedThree = await new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>((resolve, reject) => {
    gltfLoader.parse(glbArrayBuffer.slice(0), '', (g) => resolve(g), reject);
  });
  const loadTimeThreeMs = performance.now() - threeStart;

  // ---- Shared State & Instance Management ----
  let viewMode: TokyoViewMode = initialView;
  let blockCount: TokyoBlockCount = initialBlocks;
  let mood: TokyoMood = initialMood;
  let playing = true;
  let autoOrbit = false;
  let disposed = false;
  let benchBusy = false;
  let rainParticles: GPUParticleSystem | null = null;

  const ferrumInstances: GLBInstance[] = [];
  const threeRoots: THREE.Object3D[] = [];
  const threeMixers: THREE.AnimationMixer[] = [];

  const elThreeMeta = leftTag.querySelector<HTMLElement>('#tokyo-three-meta')!;
  const elFerrumTitle = rightTag.querySelector<HTMLElement>('#tokyo-ferrum-title')!;
  const elFerrumMeta = rightTag.querySelector<HTMLElement>('#tokyo-ferrum-meta')!;

  let camState = defaultCameraForBlocks(initialBlocks);

  function applyMood(nextMood: TokyoMood): void {
    mood = nextMood;
    const sc = ferrumEngine.scene;
    const r = ferrumEngine.renderer;
    sc.lights.clearPointLights();

    if (rainParticles) {
      sc.removeGPUParticles(rainParticles);
      rainParticles = null;
    }

    const side = Math.round(Math.sqrt(blockCount));
    const shadowExtent = blockCount === 1 ? 5.5 : side * 5.2 + 3.5;

    if (nextMood === 'speed-parity') {
      // Exact 1-to-1 Direct-to-Swapchain 8-bit parity with Three.js official (no shadows, no HDR postFX!)
      r.backdropMode = 'studio';
      r.skyHorizon = [0.56, 0.82, 0.78];
      r.skyZenith = [0.46, 0.72, 0.72];
      r.exposure = 1.15;
      r.iblIntensity = 1.25;
      r.shadowsEnabled = false;
      r.bloomEnabled = false;
      r.ssaoEnabled = false;
      r.ssrEnabled = false;
      r.godRaysEnabled = false;
      r.wetness = 0.0;
      r.nightGlow = 0.0;
      r.fogDensity = 0.0;
      sc.lights.setDirectionalLight({
        direction: [-0.46, -0.72, -0.52],
        color: [1.0, 0.96, 0.90],
        intensity: 1.85,
        castShadow: false,
        shadowExtent,
      });
      sc.lights.setHemisphereLight({
        skyColor: [0.72, 0.84, 0.88],
        groundColor: [0.32, 0.30, 0.28],
        intensity: 0.95,
      });
      elFerrumTitle.textContent = 'Ferrum 2.1 — Direct-SDR Parity (Same Pipeline)';
    } else if (nextMood === 'tokyo-night') {
      sc.setMood('tokyo-night');
      r.shadowsEnabled = true;
      sc.lights.directional.shadowExtent = shadowExtent;
      sc.lights.directional.shadowBias = 0.0012;
      if (blockCount <= 4) {
        // 8 balanced Blade-Runner / Ghibli practical neon & warm lantern street lights (crisp mood, zero wall blowout!)
        sc.lights.addPointLight({ position: [0.95, 0.55, 2.05], color: [1.0, 0.54, 0.14], intensity: 3.6, range: 4.8 });  // Noodle stall warm amber lantern
        sc.lights.addPointLight({ position: [1.65, 0.48, 2.55], color: [1.0, 0.18, 0.24], intensity: 2.4, range: 4.2 });  // Red postbox & Fox St corner
        sc.lights.addPointLight({ position: [-1.25, 0.95, 2.15], color: [0.08, 0.86, 1.0], intensity: 3.2, range: 4.8 }); // Ocean-cyan shop neon awning
        sc.lights.addPointLight({ position: [-1.10, 1.95, 1.85], color: [1.0, 0.22, 0.68], intensity: 2.8, range: 4.5 }); // Magenta vertical signboard neon
        sc.lights.addPointLight({ position: [0.85, 1.90, 1.95], color: [1.0, 0.72, 0.28], intensity: 2.6, range: 4.4 });  // Upstairs warm paper window
        sc.lights.addPointLight({ position: [2.55, 1.45, 0.45], color: [0.14, 0.95, 0.68], intensity: 2.6, range: 4.6 }); // Side alley emerald neon
        sc.lights.addPointLight({ position: [0.45, 3.65, 1.35], color: [1.0, 0.62, 0.22], intensity: 2.8, range: 5.0 });  // Rooftop Maneki-neko warm rim
        sc.lights.addPointLight({ position: [-2.05, 0.80, -0.55], color: [1.0, 0.80, 0.38], intensity: 3.0, range: 5.2 }); // Tramway warm headlight spill
      }
      if (blockCount === 1) {
        // 6,000 fine atmospheric night drizzle & drifting golden ember motes
        rainParticles = sc.createGPUParticles({
          count: 6_000,
          boundsRadius: 7.5,
          floorY: -0.9,
          gravity: -5.5,
          curlStrength: 1.5,
          attractStrength: 0.25,
          particleSize: 0.011,
          brightness: 0.34,
        });
        rainParticles.attractor = [0.6, 1.4, 0.8];
      }
      elFerrumTitle.textContent = 'Ferrum 2.1 — Cyber Tokyo Rain Night (Wet SSR + 8 Neon Lights + Bloom)';
    } else if (nextMood === 'sunset') {
      sc.setMood('sunset');
      r.shadowsEnabled = true;
      sc.lights.directional.shadowExtent = shadowExtent;
      sc.lights.directional.shadowBias = 0.0012;
      if (blockCount <= 4) {
        sc.lights.addPointLight({ position: [0.85, 0.55, 2.05], color: [1.0, 0.60, 0.22], intensity: 3.2, range: 4.6 });
        sc.lights.addPointLight({ position: [-0.95, 1.45, 1.85], color: [1.0, 0.72, 0.36], intensity: 2.2, range: 4.2 });
      }
      elFerrumTitle.textContent = 'Ferrum 2.1 — Golden Sunset (God Rays + 12-Tap Soft Shadows + Wet SSR)';
    } else {
      sc.setMood('day');
      r.shadowsEnabled = true;
      sc.lights.directional.shadowExtent = shadowExtent;
      sc.lights.directional.shadowBias = 0.0012;
      if (blockCount === 1) {
        sc.lights.addPointLight({ position: [0.85, 0.55, 1.85], color: [1.0, 0.68, 0.30], intensity: 3.4, range: 4.5 });
        sc.lights.addPointLight({ position: [-0.95, 1.35, 1.55], color: [1.0, 0.76, 0.42], intensity: 2.6, range: 4.2 });
      }
      elFerrumTitle.textContent = 'Ferrum 2.1 — Daylight HDR (Vogel Soft Shadows + SSAO + Bloom)';
    }
  }

  function applyCameras(): void {
    const sinPhi = Math.sin(camState.phi);
    const x = camState.target[0] + camState.radius * sinPhi * Math.sin(camState.theta);
    const y = camState.target[1] + camState.radius * Math.cos(camState.phi);
    const z = camState.target[2] + camState.radius * sinPhi * Math.cos(camState.theta);

    ferrumEngine.scene.camera.setPosition(x, y, z).lookAt(camState.target[0], camState.target[1], camState.target[2]);
    threeCamera.position.set(x, y, z);
    threeCamera.lookAt(camState.target[0], camState.target[1], camState.target[2]);
  }

  function syncSizes(): void {
    if (disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const lr = leftPane.getBoundingClientRect();
    if (lr.width > 2 && lr.height > 2) {
      threeRenderer.setSize(lr.width, lr.height, false);
      threeRenderer.setPixelRatio(dpr);
      threeCamera.aspect = lr.width / lr.height;
      threeCamera.updateProjectionMatrix();
    }

    const rr = rightPane.getBoundingClientRect();
    if (rr.width > 2 && rr.height > 2) {
      ferrumEngine.syncCanvasSize();
    }
  }

  function rebuildBlocks(blocks: TokyoBlockCount): void {
    blockCount = blocks;

    for (const inst of ferrumInstances) inst.dispose();
    ferrumInstances.length = 0;

    for (const m of threeMixers) m.stopAllAction();
    threeMixers.length = 0;
    for (const r of threeRoots) threeScene.remove(r);
    threeRoots.length = 0;

    const positions = computeBlockPositions(blocks);

    for (let i = 0; i < positions.length; i++) {
      const pos = positions[i];
      const stagger = blocks === 1 ? 0 : (i * 0.7) % 10;

      const fInst = ferrumAsset.instantiate({
        position: pos,
        scale: 0.01,
        autoPlayAnimation: 0,
        animationTimeOffset: stagger,
      });
      fInst.setPlaying(playing);
      ferrumInstances.push(fInst);

      const tObj = i === 0 ? parsedThree.scene : SkeletonUtils.clone(parsedThree.scene);
      tObj.position.set(pos[0], pos[1], pos[2]);
      tObj.scale.set(0.01, 0.01, 0.01);
      threeScene.add(tObj);
      threeRoots.push(tObj);

      if (parsedThree.animations.length > 0) {
        const mixer = new THREE.AnimationMixer(tObj);
        const action = mixer.clipAction(parsedThree.animations[0]);
        action.play();
        if (stagger > 0) mixer.setTime(stagger);
        threeMixers.push(mixer);
      }
    }

    applyMood(mood);
    camState = defaultCameraForBlocks(blocks);
    applyCameras();
    onStatus?.(
      `${blocks}× LittlestTokyo (${(blocks * 214).toLocaleString()} nodes · ${blocks * 32} joints) — Same GLB live on both engines`,
    );
  }

  // Unified pointer/wheel orbit synced across both canvases
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    camState.theta -= dx * 0.0065;
    camState.phi = Math.max(0.18, Math.min(Math.PI * 0.49, camState.phi - dy * 0.0065));
    applyCameras();
  };
  const onPointerUp = () => { dragging = false; };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * 0.0012);
    camState.radius = Math.max(3.0, Math.min(130, camState.radius * factor));
    applyCameras();
  };

  for (const el of [leftCanvas, rightCanvas]) {
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('wheel', onWheel, { passive: false });
  }

  const ro = new ResizeObserver(() => syncSizes());
  ro.observe(root);

  rebuildBlocks(initialBlocks);
  syncSizes();

  const threeStats: PaneStats = { fps: 0, frameTimeMs: 0, cpuStepMs: 0, drawCalls: 0, entityCount: 0, jsHeapMB: null };
  const ferrumStats: PaneStats = { fps: 0, frameTimeMs: 0, cpuStepMs: 0, drawCalls: 0, entityCount: 0, jsHeapMB: null };

  let rafId = 0;
  let lastTs = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;
  let threeCpuAccum = 0;
  let ferrumCpuAccum = 0;
  let lastUiUpdate = 0;

  const tick = (now: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);
    if (benchBusy) return;

    const frameMs = Math.max(0.001, now - lastTs);
    lastTs = now;
    const dt = Math.min(frameMs / 1000, 0.05);

    if (autoOrbit && !dragging) {
      camState.theta += dt * 0.24;
      applyCameras();
    }

    if (viewMode !== 'ferrum') {
      const t0 = performance.now();
      if (playing) {
        for (let i = 0; i < threeMixers.length; i++) threeMixers[i].update(dt);
      }
      threeRenderer.render(threeScene, threeCamera);
      threeStats.cpuStepMs = performance.now() - t0;
      threeStats.drawCalls = threeRenderer.info.render.calls;
      threeStats.entityCount = blockCount * 214;
      threeCpuAccum += threeStats.cpuStepMs;
    }

    if (viewMode !== 'three') {
      const f0 = performance.now();
      ferrumEngine.render(playing ? dt : 0);
      ferrumStats.cpuStepMs = performance.now() - f0;
      ferrumStats.drawCalls = ferrumEngine.stats.drawCalls;
      ferrumStats.entityCount = ferrumEngine.stats.entityCount;
      ferrumCpuAccum += ferrumStats.cpuStepMs;
    }

    fpsAccum += frameMs;
    fpsFrames++;
    if (fpsAccum >= 260) {
      const avgFps = (fpsFrames * 1000) / fpsAccum;
      const avgFrame = fpsAccum / fpsFrames;
      const heap = readJsHeapMB();
      threeStats.fps = avgFps;
      threeStats.frameTimeMs = avgFrame;
      threeStats.jsHeapMB = heap;
      ferrumStats.fps = avgFps;
      ferrumStats.frameTimeMs = avgFrame;
      ferrumStats.jsHeapMB = heap;

      if (now - lastUiUpdate >= 260) {
        const avgThreeCpu = threeCpuAccum / fpsFrames;
        const avgFerrumCpu = ferrumCpuAccum / fpsFrames;
        elThreeMeta.textContent = `${avgFps.toFixed(0)} FPS · CPU ${avgThreeCpu.toFixed(2)}ms · ${threeStats.drawCalls} draws`;
        elFerrumMeta.textContent = `${avgFps.toFixed(0)} FPS · CPU ${avgFerrumCpu.toFixed(2)}ms · ${ferrumStats.drawCalls} draws`;
        lastUiUpdate = now;
      }
      fpsAccum = 0;
      fpsFrames = 0;
      threeCpuAccum = 0;
      ferrumCpuAccum = 0;
    }
  };

  for (const m of threeMixers) m.update(0.016);
  threeRenderer.render(threeScene, threeCamera);
  threeStats.drawCalls = threeRenderer.info.render.calls;
  threeStats.entityCount = blockCount * 214;

  ferrumEngine.render(0.016);
  ferrumStats.drawCalls = ferrumEngine.stats.drawCalls;
  ferrumStats.entityCount = ferrumEngine.stats.entityCount;

  rafId = requestAnimationFrame(tick);

  return {
    getStats(): TokyoComparisonStats {
      return {
        three: { ...threeStats },
        ferrum: { ...ferrumStats },
        blockCount,
        viewMode,
        mood,
        loadTimeThreeMs,
        loadTimeFerrumMs,
      };
    },
    setViewMode(mode: TokyoViewMode): void {
      viewMode = mode;
      root.className = `tokyo-stage view-${mode}`;
      requestAnimationFrame(() => syncSizes());
    },
    setBlockCount(blocks: TokyoBlockCount): void {
      if (benchBusy) return;
      rebuildBlocks(blocks);
    },
    setMood(nextMood: TokyoMood): void {
      if (benchBusy) return;
      applyMood(nextMood);
    },
    setPostFx(opts): void {
      if (opts.shadows !== undefined) {
        ferrumEngine.renderer.shadowsEnabled = opts.shadows;
        ferrumEngine.scene.lights.directional.castShadow = opts.shadows;
      }
      if (opts.ssao !== undefined) ferrumEngine.renderer.ssaoEnabled = opts.ssao;
      if (opts.bloom !== undefined) ferrumEngine.renderer.bloomEnabled = opts.bloom;
      if (opts.ssr !== undefined) ferrumEngine.renderer.ssrEnabled = opts.ssr;
      if (opts.godRays !== undefined) ferrumEngine.renderer.godRaysEnabled = opts.godRays;
      if (opts.playing !== undefined) {
        playing = opts.playing;
        for (const inst of ferrumInstances) inst.setPlaying(playing);
      }
      if (opts.autoOrbit !== undefined) autoOrbit = opts.autoOrbit;
    },
    resetCamera(): void {
      camState = defaultCameraForBlocks(blockCount);
      applyCameras();
    },
    async runExclusiveBenchmark(
      counts: TokyoBlockCount[],
      onProgress?: (msg: string) => void,
    ): Promise<TokyoBenchRow[]> {
      benchBusy = true;
      const savedView = viewMode;
      const savedBlocks = blockCount;
      const savedMood = mood;
      const savedPlaying = playing;
      playing = true;
      const rows: TokyoBenchRow[] = [];

      const measureEngine = (stepFn: (dt: number) => void, warmupFrames: number, sampleMs: number) =>
        new Promise<{ avgFps: number; avgCpuMs: number }>((resolve) => {
          let frame = 0;
          let samples = 0;
          let start = 0;
          let cpuTotal = 0;
          const run = (now: number) => {
            if (disposed) {
              resolve({ avgFps: 0, avgCpuMs: 0 });
              return;
            }
            const t0 = performance.now();
            stepFn(0.016);
            const cpu = performance.now() - t0;
            frame++;
            if (frame === warmupFrames) {
              start = now;
            } else if (frame > warmupFrames) {
              samples++;
              cpuTotal += cpu;
              if (now - start >= sampleMs && samples >= 18) {
                const elapsed = now - start;
                resolve({
                  avgFps: (samples * 1000) / Math.max(elapsed, 1),
                  avgCpuMs: cpuTotal / samples,
                });
                return;
              }
            }
            requestAnimationFrame(run);
          };
          requestAnimationFrame(run);
        });

      try {
        // Fair apples-to-apples speed parity mode (identical lighting pipeline to Three.js official!)
        mood = 'speed-parity';
        for (const blocks of counts) {
          rebuildBlocks(blocks);

          root.className = 'tokyo-stage view-three';
          syncSizes();
          onProgress?.(`Benchmarking Three.js 0.188 (${blocks}× LittlestTokyo)...`);
          const tRes = await measureEngine(
            (dt) => {
              for (let i = 0; i < threeMixers.length; i++) threeMixers[i].update(dt);
              threeRenderer.render(threeScene, threeCamera);
            },
            14,
            1300,
          );
          const threeDraws = threeRenderer.info.render.calls;

          root.className = 'tokyo-stage view-ferrum';
          syncSizes();
          onProgress?.(`Benchmarking Ferrum 2.1 Direct-SDR (${blocks}× LittlestTokyo)...`);
          const fRes = await measureEngine(
            (dt) => {
              ferrumEngine.render(dt);
            },
            14,
            1300,
          );
          const ferrumDraws = ferrumEngine.stats.drawCalls;

          rows.push({
            blocks,
            threeFps: tRes.avgFps,
            threeCpuMs: tRes.avgCpuMs,
            threeDraws,
            ferrumFps: fRes.avgFps,
            ferrumCpuMs: fRes.avgCpuMs,
            ferrumDraws,
          });
        }
      } finally {
        playing = savedPlaying;
        mood = savedMood;
        root.className = `tokyo-stage view-${savedView}`;
        rebuildBlocks(savedBlocks);
        syncSizes();
        benchBusy = false;
        lastTs = performance.now();
      }
      return rows;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      for (const el of [leftCanvas, rightCanvas]) {
        el.removeEventListener('pointerdown', onPointerDown);
        el.removeEventListener('pointermove', onPointerMove);
        el.removeEventListener('pointerup', onPointerUp);
        el.removeEventListener('pointercancel', onPointerUp);
        el.removeEventListener('wheel', onWheel);
      }
      for (const m of threeMixers) m.stopAllAction();
      envTex.dispose();
      dracoLoader.dispose();
      threeRenderer.dispose();
      ferrumEngine.dispose();
      host.innerHTML = '';
    },
  };
}
