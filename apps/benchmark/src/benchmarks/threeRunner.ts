import * as THREE from 'three';
import { OrbitControls as ThreeOrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  BENCHMARK_CAMERA_EYE,
  BENCHMARK_CAMERA_TARGET,
  SWARM_PALETTE,
  type BenchmarkLiveStats,
  type BenchmarkRunner,
} from './palette.js';

export type ThreeMode = 'three-webgl-instanced' | 'three-webgpu-instanced' | 'three-webgl-oop';

const TAU = Math.PI * 2;

function writeOrbitalMatrix(arr: Float32Array, offset: number, i: number, invTotalRings: number, time: number): void {
  const arm = i % 5;
  const ring = Math.floor(i / 5) * invTotalRings;
  const radius = 4.5 + ring * 48.0;

  const h = i * 0.618034;
  const hashFrac = h - Math.floor(h);
  const baseAngle = arm * (TAU * 0.2) + ring * 9.5 + hashFrac * 0.48;
  const angularSpeed = 0.42 / (0.28 + ring * 1.45);
  const angle = baseAngle + time * angularSpeed;

  const sinA = Math.sin(angle);
  const cosA = Math.cos(angle);
  const x = cosA * radius;
  const z = sinA * radius;
  const y = Math.sin(i * 1.324718) * (1.0 + ring * 5.2) + Math.sin(angle * 2.0 + time * 1.3) * 1.05;

  const spinY = time * (0.85 + (i % 7) * 0.16) + baseAngle;
  const spinX = time * 0.65 + (i % 11) * 0.28;
  const sy = Math.sin(spinY);
  const cy = Math.cos(spinY);
  const sx = Math.sin(spinX);
  const cx = Math.cos(spinX);
  const scale = 0.24 + (i % 9) * 0.042;

  arr[offset] = cy * scale;
  arr[offset + 1] = 0;
  arr[offset + 2] = -sy * scale;
  arr[offset + 3] = 0;

  arr[offset + 4] = sy * sx * scale;
  arr[offset + 5] = cx * scale;
  arr[offset + 6] = cy * sx * scale;
  arr[offset + 7] = 0;

  arr[offset + 8] = sy * cx * scale;
  arr[offset + 9] = -sx * scale;
  arr[offset + 10] = cy * cx * scale;
  arr[offset + 11] = 0;

  arr[offset + 12] = x;
  arr[offset + 13] = y;
  arr[offset + 14] = z;
  arr[offset + 15] = 1;
}

export async function createThreeBenchmarkRunner(
  host: HTMLElement,
  mode: ThreeMode,
  entityCount: number,
  shadows: boolean,
): Promise<BenchmarkRunner> {
  host.innerHTML = '';

  const width = host.clientWidth || window.innerWidth;
  const height = host.clientHeight || window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  // Use Three.js WebGPURenderer for webgpu mode, WebGLRenderer for webgl modes
  let renderer: THREE.WebGLRenderer | any;
  let isWebGPU = false;

  if (mode === 'three-webgpu-instanced') {
    const THREE_WGPU = await import('three/webgpu');
    renderer = new THREE_WGPU.WebGPURenderer({ antialias: true });
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = shadows;
    await renderer.init();
    isWebGPU = true;
  } else {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = shadows;
    renderer.shadowMap.type = THREE.PCFShadowMap;
  }

  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b111b);

  const camera = new THREE.PerspectiveCamera(50, width / height, 0.2, 400);
  camera.position.set(BENCHMARK_CAMERA_EYE[0], BENCHMARK_CAMERA_EYE[1], BENCHMARK_CAMERA_EYE[2]);
  camera.lookAt(BENCHMARK_CAMERA_TARGET[0], BENCHMARK_CAMERA_TARGET[1], BENCHMARK_CAMERA_TARGET[2]);

  const controls = new ThreeOrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.4;
  controls.target.set(BENCHMARK_CAMERA_TARGET[0], BENCHMARK_CAMERA_TARGET[1], BENCHMARK_CAMERA_TARGET[2]);

  // Identical lighting rig: directional sun + hemisphere + 3 dynamic point lights
  const dirLight = new THREE.DirectionalLight(0xfff2e0, 3.1);
  dirLight.position.set(44, 66, 36);
  dirLight.castShadow = shadows;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.camera.left = -64;
  dirLight.shadow.camera.right = 64;
  dirLight.shadow.camera.top = 64;
  dirLight.shadow.camera.bottom = -64;
  dirLight.shadow.camera.near = 1;
  dirLight.shadow.camera.far = 220;
  scene.add(dirLight);

  const hemiLight = new THREE.HemisphereLight(0x577ab8, 0x17141f, 0.95);
  scene.add(hemiLight);

  const pl0 = new THREE.PointLight(0xff8f29, 48, 65, 2);
  pl0.position.set(18, 10, 18);
  const pl1 = new THREE.PointLight(0x33adff, 45, 65, 2);
  pl1.position.set(-22, 8, -14);
  const pl2 = new THREE.PointLight(0xf2618c, 36, 60, 2);
  pl2.position.set(0, 14, -26);
  scene.add(pl0, pl1, pl2);

  // Studio floor
  const floorGeo = new THREE.PlaneGeometry(140, 140);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x141a24, metalness: 0.25, roughness: 0.72 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -8.5;
  floor.receiveShadow = true;
  scene.add(floor);

  const icoGeo = new THREE.IcosahedronGeometry(0.62, 0);
  const invTotalRings = 1.0 / Math.max(1, Math.floor(entityCount / 5));

  // Either hand-optimized InstancedMesh OR idiomatic Three.js OOP Meshes
  let instancedMesh: THREE.InstancedMesh | null = null;
  let oopMeshes: THREE.Mesh[] = [];
  const oopMaterials: THREE.MeshStandardMaterial[] = [];

  if (mode === 'three-webgl-oop') {
    for (const sw of SWARM_PALETTE) {
      oopMaterials.push(
        new THREE.MeshStandardMaterial({
          color: sw.hex,
          metalness: sw.metallic,
          roughness: sw.roughness,
        }),
      );
    }
    oopMeshes = new Array(entityCount);
    for (let i = 0; i < entityCount; i++) {
      const m = new THREE.Mesh(icoGeo, oopMaterials[i % oopMaterials.length]);
      m.castShadow = shadows;
      m.receiveShadow = true;
      scene.add(m);
      oopMeshes[i] = m;
    }
  } else {
    const sharedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      metalness: 0.84,
      roughness: 0.26,
      flatShading: true,
    });
    instancedMesh = new THREE.InstancedMesh(icoGeo, sharedMat, entityCount);
    instancedMesh.castShadow = shadows;
    instancedMesh.receiveShadow = true;
    instancedMesh.frustumCulled = false;

    const tmpColor = new THREE.Color();
    for (let i = 0; i < entityCount; i++) {
      tmpColor.setHex(SWARM_PALETTE[i % SWARM_PALETTE.length].hex);
      instancedMesh.setColorAt(i, tmpColor);
    }
    if (instancedMesh.instanceColor) instancedMesh.instanceColor.needsUpdate = true;
    scene.add(instancedMesh);
  }

  const stats: BenchmarkLiveStats = {
    fps: 0,
    frameTimeMs: 0,
    cpuStepMs: 0,
    entityCount: entityCount + 1,
    drawCalls: 0,
    jsHeapMB: null,
  };

  let rafId = 0;
  let disposed = false;
  let simTime = 0;
  let lastTs = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;

  const onResize = () => {
    if (disposed) return;
    const w = host.clientWidth || window.innerWidth;
    const h = host.clientHeight || window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  const ro = new ResizeObserver(onResize);
  ro.observe(host);

  const tick = (now: number) => {
    if (disposed) return;
    const frameMs = Math.max(0.001, now - lastTs);
    lastTs = now;
    const dt = Math.min(frameMs / 1000, 0.1);
    simTime += dt;

    stats.frameTimeMs = frameMs;
    fpsAccum += frameMs;
    fpsFrames++;
    if (fpsAccum >= 250) {
      stats.fps = (fpsFrames * 1000) / fpsAccum;
      fpsAccum = 0;
      fpsFrames = 0;
    }

    const cpuStart = performance.now();
    pl0.position.x = Math.cos(simTime * 0.7) * 24;
    pl0.position.z = Math.sin(simTime * 0.7) * 24;
    pl1.position.x = Math.cos(simTime * 0.55 + 2.1) * 26;
    pl1.position.z = Math.sin(simTime * 0.55 + 2.1) * 26;

    if (instancedMesh) {
      const arr = instancedMesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < entityCount; i++) {
        writeOrbitalMatrix(arr, i * 16, i, invTotalRings, simTime);
      }
      instancedMesh.instanceMatrix.needsUpdate = true;
    } else {
      for (let i = 0; i < entityCount; i++) {
        const m = oopMeshes[i];
        const arm = i % 5;
        const ring = Math.floor(i / 5) * invTotalRings;
        const radius = 4.5 + ring * 48.0;
        const h = i * 0.618034;
        const baseAngle = arm * (TAU * 0.2) + ring * 9.5 + (h - Math.floor(h)) * 0.48;
        const angle = baseAngle + simTime * (0.42 / (0.28 + ring * 1.45));
        m.position.set(
          Math.cos(angle) * radius,
          Math.sin(i * 1.324718) * (1.0 + ring * 5.2) + Math.sin(angle * 2.0 + simTime * 1.3) * 1.05,
          Math.sin(angle) * radius,
        );
        m.rotation.set(
          simTime * 0.65 + (i % 11) * 0.28,
          simTime * (0.85 + (i % 7) * 0.16) + baseAngle,
          0,
        );
        const sc = 0.24 + (i % 9) * 0.042;
        m.scale.setScalar(sc);
      }
    }

    controls.update();
    const updateEnd = performance.now();

    let prevDrawCalls = 0;
    if (isWebGPU) {
      prevDrawCalls = renderer.info?.render?.drawCalls ?? 0;
    }
    renderer.render(scene, camera);
    const renderCpuEnd = performance.now();
    // Measure total JS CPU work per frame (transform updates + render command submission)
    stats.cpuStepMs = isWebGPU ? updateEnd - cpuStart : renderCpuEnd - cpuStart;
    if (isWebGPU) {
      const curCalls = renderer.info?.render?.drawCalls ?? prevDrawCalls;
      stats.drawCalls = Math.max(2, curCalls - prevDrawCalls);
    } else {
      stats.drawCalls = renderer.info?.render?.calls ?? (instancedMesh ? 2 : entityCount + 1);
    }

    const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    stats.jsHeapMB = perfMem ? perfMem.usedJSHeapSize / (1024 * 1024) : null;

    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);

  const labelMap: Record<ThreeMode, string> = {
    'three-webgl-instanced': 'Three.js 0.188 (WebGL2 Instanced)',
    'three-webgpu-instanced': 'Three.js 0.188 (WebGPU Instanced)',
    'three-webgl-oop': 'Three.js 0.188 (WebGL2 OOP Meshes)',
  };

  return {
    label: labelMap[mode],
    isThree: true,
    getStats: () => ({ ...stats }),
    setShadows(enabled: boolean): void {
      renderer.shadowMap.enabled = enabled;
      dirLight.castShadow = enabled;
      if (instancedMesh) instancedMesh.castShadow = enabled;
      for (const m of oopMeshes) m.castShadow = enabled;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      icoGeo.dispose();
      floorGeo.dispose();
      floorMat.dispose();
      if (instancedMesh) {
        (instancedMesh.material as THREE.Material).dispose();
        instancedMesh.dispose();
      }
      for (const mat of oopMaterials) mat.dispose();
      renderer.dispose();
      host.innerHTML = '';
    },
  };
}
