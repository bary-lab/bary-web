import {
  configureDracoDecoder,
  createEngine,
  type FerrumEngine,
  type GLBAsset,
  type GLBInstance,
} from '@ferrum/engine';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

export type TokyoViewMode = 'split' | 'ferrum' | 'three';
export type TokyoBlockCount = 1 | 4 | 9 | 16;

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
  setPostFx(opts: {
    shadows?: boolean;
    ssao?: boolean;
    bloom?: boolean;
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
  if (blocks === 1) {
    // Exact official Three.js `webgl_animation_keyframes` placement
    return [[1, 1, 0]];
  }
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
    // Official Three.js `webgl_animation_keyframes`: pos (5, 2, 8), target (0, 0.5, 0)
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
    phi: 1.06,
    radius: side * 7.8 + 4.5,
    target: [0.4, 0.8, 0],
  };
}

function readJsHeapMB(): number | null {
  const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return perfMem ? perfMem.usedJSHeapSize / (1024 * 1024) : null;
}

/**
 * Side-by-side live comparison between Three.js 0.188 official `webgl_animation_keyframes`
 * (`LittlestTokyo.glb`) and Ferrum 2.0 WebGPU HDR (PMREM IBL + PCF Shadows + SSAO + Bloom + Rust Animation/Skinning).
 */
export async function createTokyoComparison(
  host: HTMLElement,
  initialBlocks: TokyoBlockCount = 1,
  initialView: TokyoViewMode = 'split',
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
    <span class="pane-title">Ferrum 2.0 WebGPU HDR</span>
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

  // ---- 1. Initialize Ferrum 2.0 Engine (Right Pane) ----
  const ferrumStart = performance.now();
  const ferrumEngine: FerrumEngine = await createEngine({
    canvas: rightCanvas,
    antialias: true,
    shadows: true,
    exposure: 1.16,
    iblIntensity: 1.15,
    bloomEnabled: true,
    bloomThreshold: 1.04,
    bloomIntensity: 0.28,
    ssaoEnabled: true,
    ssaoIntensity: 0.58,
    vignette: 0.12,
    backdropMode: 'studio',
    // Sunlit Ghibli-mint daytime sky (linear HDR values matching 0xbfe3dd after ACES!)
    skyHorizon: [0.56, 0.82, 0.78],
    skyZenith: [0.36, 0.62, 0.68],
    initialCapacity: 8192,
    camera: {
      fov: 40,
      near: 0.2,
      far: 260,
      position: [5, 2, 8],
      target: [0, 0.5, 0],
    },
  });

  // Warm golden-hour afternoon sun + subtle sky/ground bounce for dramatic 3D relief
  ferrumEngine.scene.lights.setDirectionalLight({
    direction: [-0.46, -0.72, -0.52],
    color: [1.0, 0.95, 0.86],
    intensity: 2.95,
    castShadow: true,
    shadowExtent: 5.5,
    shadowBias: 0.0012,
  });
  ferrumEngine.scene.lights.setHemisphereLight({
    skyColor: [0.64, 0.80, 0.86],
    groundColor: [0.28, 0.24, 0.21],
    intensity: 0.78,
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

  const threeCamera = new THREE.PerspectiveCamera(40, 1, 0.2, 260);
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
  let playing = true;
  let autoOrbit = false;
  let disposed = false;
  let benchBusy = false;

  const ferrumInstances: GLBInstance[] = [];
  const threeRoots: THREE.Object3D[] = [];
  const threeMixers: THREE.AnimationMixer[] = [];

  // Shared synchronized spherical camera
  let camState = defaultCameraForBlocks(initialBlocks);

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

    // Clear previous Ferrum instances
    for (const inst of ferrumInstances) inst.dispose();
    ferrumInstances.length = 0;

    // Clear previous Three instances & mixers
    for (const m of threeMixers) m.stopAllAction();
    threeMixers.length = 0;
    for (const r of threeRoots) threeScene.remove(r);
    threeRoots.length = 0;

    const positions = computeBlockPositions(blocks);
    const side = Math.round(Math.sqrt(blocks));
    ferrumEngine.scene.lights.directional.shadowExtent = blocks === 1 ? 5.5 : side * 5.2 + 3.5;
    ferrumEngine.scene.lights.clearPointLights();
    if (blocks === 1) {
      // Warm glowing shop lantern & upstairs window practical lights for photorealistic street warmth
      ferrumEngine.scene.lights.addPointLight({
        position: [0.85, 0.55, 1.85],
        color: [1.0, 0.68, 0.30],
        intensity: 3.4,
        range: 4.5,
      });
      ferrumEngine.scene.lights.addPointLight({
        position: [-0.95, 1.35, 1.55],
        color: [1.0, 0.76, 0.42],
        intensity: 2.6,
        range: 4.2,
      });
    }

    for (let i = 0; i < positions.length; i++) {
      const pos = positions[i];
      const stagger = blocks === 1 ? 0 : (i * 0.7) % 10;

      // Ferrum instance (shares all GPU geometry, textures, materials, animation clip & skin IBM!)
      const fInst = ferrumAsset.instantiate({
        position: pos,
        scale: 0.01,
        autoPlayAnimation: 0,
        animationTimeOffset: stagger,
      });
      fInst.setPlaying(playing);
      ferrumInstances.push(fInst);

      // Three.js clone (uses official SkeletonUtils.clone for skinned hierarchies)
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

    camState = defaultCameraForBlocks(blocks);
    applyCameras();
    onStatus?.(
      `${blocks}× LittlestTokyo (${(blocks * 214).toLocaleString()} nodes · ${blocks * 32} joints) — Ferrum loaded in ${loadTimeFerrumMs.toFixed(0)}ms vs Three ${loadTimeThreeMs.toFixed(0)}ms`,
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
  const onPointerUp = () => {
    dragging = false;
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * 0.0012);
    camState.radius = Math.max(3.0, Math.min(90, camState.radius * factor));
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

  // ---- Telemetry tracking ----
  const threeStats: PaneStats = { fps: 0, frameTimeMs: 0, cpuStepMs: 0, drawCalls: 0, entityCount: 0, jsHeapMB: null };
  const ferrumStats: PaneStats = { fps: 0, frameTimeMs: 0, cpuStepMs: 0, drawCalls: 0, entityCount: 0, jsHeapMB: null };

  const elThreeMeta = leftTag.querySelector<HTMLElement>('#tokyo-three-meta')!;
  const elFerrumMeta = rightTag.querySelector<HTMLElement>('#tokyo-ferrum-meta')!;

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

    // Step & render Three.js (when visible)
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

    // Step & render Ferrum 2.0 (when visible)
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

  // Render frame 0 synchronously so first screenshot is immediately crisp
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
    setPostFx(opts): void {
      if (opts.shadows !== undefined) {
        ferrumEngine.renderer.shadowsEnabled = opts.shadows;
        ferrumEngine.scene.lights.directional.castShadow = opts.shadows;
      }
      if (opts.ssao !== undefined) ferrumEngine.renderer.ssaoEnabled = opts.ssao;
      if (opts.bloom !== undefined) ferrumEngine.renderer.bloomEnabled = opts.bloom;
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
              if (now - start >= sampleMs && samples >= 20) {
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
        for (const blocks of counts) {
          rebuildBlocks(blocks);

          // 1. Measure Three.js exclusively (full viewport)
          root.className = 'tokyo-stage view-three';
          syncSizes();
          onProgress?.(`Benchmarking Three.js 0.188 (${blocks}× LittlestTokyo)...`);
          const tRes = await measureEngine(
            (dt) => {
              for (let i = 0; i < threeMixers.length; i++) threeMixers[i].update(dt);
              threeRenderer.render(threeScene, threeCamera);
            },
            15,
            1400,
          );
          const threeDraws = threeRenderer.info.render.calls;

          // 2. Measure Ferrum 2.0 exclusively (full viewport)
          root.className = 'tokyo-stage view-ferrum';
          syncSizes();
          onProgress?.(`Benchmarking Ferrum 2.0 WebGPU (${blocks}× LittlestTokyo)...`);
          const fRes = await measureEngine(
            (dt) => {
              ferrumEngine.render(dt);
            },
            15,
            1400,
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
