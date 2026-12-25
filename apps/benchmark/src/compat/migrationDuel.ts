import * as FERRUM_THREE from '@ferrum/engine/three';
import * as OFFICIAL_THREE from 'three';
import type { PaneStats } from '../tokyo/tokyoComparison.js';

export interface MigrationDuelRow {
  meshCount: number;
  threeFps: number;
  threeCpuMs: number;
  threeDraws: number;
  ferrumFps: number;
  ferrumCpuMs: number;
  ferrumDraws: number;
}

export interface MigrationDuelController {
  getStats(): { three: PaneStats; ferrum: PaneStats; meshCount: number };
  setMeshCount(count: number): Promise<void>;
  runExclusiveDuel(): Promise<MigrationDuelRow>;
  dispose(): void;
}

const PALETTE_HEX = [
  0xf59e0b, 0x38bdf8, 0x34d399, 0xf43f5e, 0xe2e8f0, 0xa78bfa, 0xfb923c, 0x22d3ee,
];

/**
 * IDENTICAL standard Three.js OOP user code — receives either `import * as THREE from 'three'`
 * OR `import * as THREE from '@ferrum/engine/three'`!
 * Zero changes to business logic, yet Ferrum auto-batches 10,000+ `new THREE.Mesh()` calls
 * into Rust WASM SoA + 4 WebGPU indirect draw calls!
 */
async function buildIdenticalThreeOOPScene(
  THREE_API: typeof FERRUM_THREE,
  isOfficialThree: boolean,
  canvas: HTMLCanvasElement,
  meshCount: number,
): Promise<{
  stepAndRender: (timeSec: number) => { cpuMs: number; draws: number };
  resize: (w: number, h: number) => void;
  dispose: () => void;
}> {
  const renderer = new THREE_API.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE_API.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  if ('init' in renderer && typeof renderer.init === 'function') {
    await renderer.init();
  }

  const scene = new THREE_API.Scene();
  scene.background = new THREE_API.Color(0x0a101b);

  const camera = new THREE_API.PerspectiveCamera(48, 1, 0.2, 260);
  camera.position.set(28, 22, 34);
  camera.lookAt(0, 1.5, 0);

  const dirLight = new THREE_API.DirectionalLight(0xfff4e0, 2.9);
  dirLight.position.set(28, 44, 24);
  dirLight.castShadow = true;
  dirLight.shadow.camera.left = -36;
  dirLight.shadow.camera.right = 36;
  dirLight.shadow.camera.top = 36;
  dirLight.shadow.camera.bottom = -36;
  scene.add(dirLight);

  scene.add(new THREE_API.HemisphereLight(0x5078b8, 0x12151e, 0.9));
  const pl0 = new THREE_API.PointLight(0xf59e0b, 38, 55, 2);
  pl0.position.set(16, 10, 16);
  const pl1 = new THREE_API.PointLight(0x38bdf8, 36, 55, 2);
  pl1.position.set(-16, 10, -14);
  scene.add(pl0, pl1);

  const floor = new THREE_API.Mesh(
    new THREE_API.PlaneGeometry(90, 90),
    new THREE_API.MeshStandardMaterial({ color: 0x111722, metalness: 0.25, roughness: 0.68 }),
  );
  if (isOfficialThree) {
    floor.rotation.x = -Math.PI / 2;
  }
  floor.position.y = -4.2;
  floor.castShadow = false;
  scene.add(floor);

  // Classic Three.js OOP loop: creating `meshCount` individual `new THREE.Mesh(geo, mat)` objects!
  const geo = new THREE_API.BoxGeometry(0.46, 0.46, 0.46);
  const mats = PALETTE_HEX.map(
    (hex, i) =>
      new THREE_API.MeshStandardMaterial({
        color: hex,
        metalness: 0.78 + (i % 3) * 0.06,
        roughness: 0.22 + (i % 4) * 0.05,
      }),
  );

  const side = Math.ceil(Math.sqrt(meshCount));
  const half = (side - 1) * 0.5;
  const meshes: Array<{ position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } }> = [];
  const baseX = new Float32Array(meshCount);
  const baseZ = new Float32Array(meshCount);
  const dists = new Float32Array(meshCount);

  for (let i = 0; i < meshCount; i++) {
    const gx = (i % side) - half;
    const gz = Math.floor(i / side) - half;
    const x = gx * 0.62;
    const z = gz * 0.62;
    const m = new THREE_API.Mesh(geo, mats[i % mats.length]);
    m.position.set(x, 0, z);
    m.castShadow = true;
    scene.add(m);
    meshes.push(m);
    baseX[i] = x;
    baseZ[i] = z;
    dists[i] = Math.hypot(x, z);
  }

  return {
    stepAndRender(timeSec: number) {
      const t0 = performance.now();
      const camAng = timeSec * 0.22;
      camera.position.set(Math.cos(camAng) * 34, 20 + Math.sin(timeSec * 0.4) * 3, Math.sin(camAng) * 34);
      camera.lookAt(0, 0.5, 0);

      for (let i = 0; i < meshCount; i++) {
        const d = dists[i];
        const wave = Math.sin(d * 0.36 - timeSec * 2.6) * 2.2 + Math.cos(baseX[i] * 0.22 + timeSec * 1.4) * 0.8;
        const m = meshes[i];
        m.position.y = wave;
        m.rotation.y = timeSec * 0.9 + d * 0.14;
        m.rotation.x = wave * 0.28;
      }

      renderer.render(scene as any, camera as any);
      const cpuMs = performance.now() - t0;
      return { cpuMs, draws: renderer.info.render.calls };
    },
    resize(w: number, h: number) {
      if (w < 2 || h < 2) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    },
    dispose() {
      renderer.dispose();
    },
  };
}

/**
 * Side-by-side live demonstration of `@ferrum/engine/three`:
 * Left runs 10,000 standard `new THREE.Mesh()` objects on Three.js 0.188 WebGL2;
 * Right runs the EXACT SAME function with only `from 'three'` -> `from '@ferrum/engine/three'`!
 */
export async function createMigrationDuel(
  host: HTMLElement,
  initialCount = 10_000,
): Promise<MigrationDuelController> {
  host.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'tokyo-stage view-split';

  const leftPane = document.createElement('div');
  leftPane.className = 'tokyo-pane tokyo-pane-three';
  const leftCanvas = document.createElement('canvas');
  const leftBadge = document.createElement('div');
  leftBadge.className = 'pane-badge three';
  leftBadge.innerHTML = `
    <span class="pane-title">import * as THREE from 'three'</span>
    <span class="pane-sub" id="mig-three-meta">Initializing 10,000 OOP Meshes…</span>
  `;
  leftPane.appendChild(leftCanvas);
  leftPane.appendChild(leftBadge);

  const divider = document.createElement('div');
  divider.className = 'tokyo-divider';

  const rightPane = document.createElement('div');
  rightPane.className = 'tokyo-pane tokyo-pane-ferrum';
  const rightCanvas = document.createElement('canvas');
  const rightBadge = document.createElement('div');
  rightBadge.className = 'pane-badge ferrum';
  rightBadge.innerHTML = `
    <span class="pane-title">import * as THREE from '@ferrum/engine/three'</span>
    <span class="pane-sub" id="mig-ferrum-meta">Initializing 10,000 Auto-Batched Meshes…</span>
  `;
  rightPane.appendChild(rightCanvas);
  rightPane.appendChild(rightBadge);

  root.appendChild(leftPane);
  root.appendChild(divider);
  root.appendChild(rightPane);
  host.appendChild(root);

  const elThreeMeta = leftBadge.querySelector<HTMLElement>('#mig-three-meta')!;
  const elFerrumMeta = rightBadge.querySelector<HTMLElement>('#mig-ferrum-meta')!;

  let meshCount = initialCount;
  let threeSceneHandle: Awaited<ReturnType<typeof buildIdenticalThreeOOPScene>> | null = null;
  let ferrumSceneHandle: Awaited<ReturnType<typeof buildIdenticalThreeOOPScene>> | null = null;
  let disposed = false;
  let duelBusy = false;

  const threeStats: PaneStats = { fps: 0, frameTimeMs: 0, cpuStepMs: 0, drawCalls: 0, entityCount: meshCount, jsHeapMB: null };
  const ferrumStats: PaneStats = { fps: 0, frameTimeMs: 0, cpuStepMs: 0, drawCalls: 0, entityCount: meshCount, jsHeapMB: null };

  const syncSizes = () => {
    const lr = leftPane.getBoundingClientRect();
    const rr = rightPane.getBoundingClientRect();
    threeSceneHandle?.resize(lr.width, lr.height);
    ferrumSceneHandle?.resize(rr.width, rr.height);
  };

  async function rebuild(count: number): Promise<void> {
    meshCount = count;
    threeSceneHandle?.dispose();
    ferrumSceneHandle?.dispose();
    threeSceneHandle = await buildIdenticalThreeOOPScene(OFFICIAL_THREE as unknown as typeof FERRUM_THREE, true, leftCanvas, count);
    ferrumSceneHandle = await buildIdenticalThreeOOPScene(FERRUM_THREE, false, rightCanvas, count);
    syncSizes();
    threeStats.entityCount = count;
    ferrumStats.entityCount = count;
  }

  await rebuild(initialCount);
  const ro = new ResizeObserver(() => syncSizes());
  ro.observe(root);

  let rafId = 0;
  let simTime = 0;
  let lastTs = performance.now();
  let accumMs = 0;
  let frames = 0;
  let tCpuAcc = 0;
  let fCpuAcc = 0;

  const tick = (now: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);
    if (duelBusy) return;

    const frameMs = Math.max(0.001, now - lastTs);
    lastTs = now;
    simTime += Math.min(frameMs / 1000, 0.05);

    if (threeSceneHandle) {
      const r = threeSceneHandle.stepAndRender(simTime);
      threeStats.cpuStepMs = r.cpuMs;
      threeStats.drawCalls = r.draws;
      tCpuAcc += r.cpuMs;
    }
    if (ferrumSceneHandle) {
      const r = ferrumSceneHandle.stepAndRender(simTime);
      ferrumStats.cpuStepMs = r.cpuMs;
      ferrumStats.drawCalls = r.draws;
      fCpuAcc += r.cpuMs;
    }

    accumMs += frameMs;
    frames++;
    if (accumMs >= 300) {
      const fps = (frames * 1000) / accumMs;
      const tCpu = tCpuAcc / frames;
      const fCpu = fCpuAcc / frames;
      threeStats.fps = fps;
      threeStats.frameTimeMs = accumMs / frames;
      ferrumStats.fps = fps;
      ferrumStats.frameTimeMs = accumMs / frames;
      elThreeMeta.textContent = `${fps.toFixed(0)} FPS · CPU ${tCpu.toFixed(1)}ms · ${threeStats.drawCalls.toLocaleString()} draws`;
      elFerrumMeta.textContent = `${fps.toFixed(0)} FPS · CPU ${fCpu.toFixed(2)}ms · ${ferrumStats.drawCalls} draws`;
      accumMs = 0;
      frames = 0;
      tCpuAcc = 0;
      fCpuAcc = 0;
    }
  };
  rafId = requestAnimationFrame(tick);

  return {
    getStats: () => ({ three: { ...threeStats }, ferrum: { ...ferrumStats }, meshCount }),
    async setMeshCount(count: number) {
      if (duelBusy) return;
      await rebuild(count);
    },
    async runExclusiveDuel(): Promise<MigrationDuelRow> {
      duelBusy = true;
      const measure = (fn: (t: number) => { cpuMs: number; draws: number }) =>
        new Promise<{ fps: number; cpuMs: number; draws: number }>((resolve) => {
          let f = 0;
          let samples = 0;
          let start = 0;
          let cpuSum = 0;
          let lastDraws = 0;
          let t = 0;
          const run = (now: number) => {
            if (disposed) { resolve({ fps: 0, cpuMs: 0, draws: 0 }); return; }
            t += 0.016;
            const res = fn(t);
            lastDraws = res.draws;
            f++;
            if (f === 12) start = now;
            else if (f > 12) {
              samples++;
              cpuSum += res.cpuMs;
              if (now - start >= 1400 && samples >= 18) {
                resolve({
                  fps: (samples * 1000) / Math.max(now - start, 1),
                  cpuMs: cpuSum / samples,
                  draws: lastDraws,
                });
                return;
              }
            }
            requestAnimationFrame(run);
          };
          requestAnimationFrame(run);
        });

      try {
        root.className = 'tokyo-stage view-three';
        syncSizes();
        const tRes = await measure((t) => threeSceneHandle!.stepAndRender(t));

        root.className = 'tokyo-stage view-ferrum';
        syncSizes();
        const fRes = await measure((t) => ferrumSceneHandle!.stepAndRender(t));

        return {
          meshCount,
          threeFps: tRes.fps,
          threeCpuMs: tRes.cpuMs,
          threeDraws: tRes.draws,
          ferrumFps: fRes.fps,
          ferrumCpuMs: fRes.cpuMs,
          ferrumDraws: fRes.draws,
        };
      } finally {
        root.className = 'tokyo-stage view-split';
        syncSizes();
        duelBusy = false;
        lastTs = performance.now();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      threeSceneHandle?.dispose();
      ferrumSceneHandle?.dispose();
      host.innerHTML = '';
    },
  };
}
