import { createEngine, Geometries, type FerrumEngine, type OrbitControls } from '@ferrum/engine';
import {
  BENCHMARK_CAMERA_EYE,
  BENCHMARK_CAMERA_TARGET,
  SWARM_PALETTE,
  type BenchmarkLiveStats,
  type BenchmarkRunner,
} from './palette.js';

export async function createFerrumBenchmarkRunner(
  host: HTMLElement,
  entityCount: number,
  shadows: boolean,
): Promise<BenchmarkRunner> {
  host.innerHTML = '';
  const canvas = document.createElement('canvas');
  host.appendChild(canvas);

  // Direct-to-Swapchain 8-bit Fast Path (fair 1-to-1 apples-to-apples match against Three.js WebGPU/WebGL2!)
  const engine: FerrumEngine = await createEngine({
    canvas,
    antialias: true,
    shadows,
    exposure: 1.08,
    bloomEnabled: false,
    ssaoEnabled: false,
    ssrEnabled: false,
    godRaysEnabled: false,
    initialCapacity: Math.max(1024, entityCount + 64),
    camera: {
      fov: 50,
      near: 0.2,
      far: 400,
      position: BENCHMARK_CAMERA_EYE,
      target: BENCHMARK_CAMERA_TARGET,
    },
  });

  const { scene } = engine;
  scene.lights.setDirectionalLight({
    direction: [-0.55, -0.82, -0.45],
    color: [1.0, 0.95, 0.88],
    intensity: 3.1,
    castShadow: shadows,
    shadowExtent: 64,
    shadowBias: 0.0018,
  });
  scene.lights.setHemisphereLight({
    skyColor: [0.34, 0.48, 0.72],
    groundColor: [0.09, 0.08, 0.12],
    intensity: 0.95,
  });
  scene.lights.addPointLight({ position: [18, 10, 18], color: [1.0, 0.56, 0.16], intensity: 48, range: 65 });
  scene.lights.addPointLight({ position: [-22, 8, -14], color: [0.2, 0.68, 1.0], intensity: 45, range: 65 });
  scene.lights.addPointLight({ position: [0, 14, -26], color: [0.95, 0.38, 0.55], intensity: 36, range: 60 });

  const floorMat = scene.registerMaterial({
    baseColor: [0.025, 0.032, 0.048, 1],
    metallic: 0.18,
    roughness: 0.78,
  });
  scene.spawn({
    geometry: Geometries.plane(140, 140),
    materialId: floorMat,
    position: [0, -8.5, 0],
    castShadow: false,
  });

  // Zero-bitmask ergonomic Ferrum 2.1 Swarm API!
  const swarm = scene.spawnSwarm(entityCount, {
    geometry: Geometries.icosahedron(0.62, 0),
    materials: SWARM_PALETTE.map((m) => ({
      baseColor: m.baseColor,
      metallic: m.metallic,
      roughness: m.roughness,
    })),
    castShadow: shadows,
  });
  swarm.stepOrbital(0.0, 0.016);

  const controls: OrbitControls = engine.createOrbitControls({
    autoRotate: true,
    autoRotateSpeed: 0.16,
    minDistance: 10,
    maxDistance: 160,
  });

  let simTime = 0;
  engine.loop((dt) => {
    simTime += dt;
    scene.lights.pointLights[0].position[0] = Math.cos(simTime * 0.7) * 24;
    scene.lights.pointLights[0].position[2] = Math.sin(simTime * 0.7) * 24;
    scene.lights.pointLights[1].position[0] = Math.cos(simTime * 0.55 + 2.1) * 26;
    scene.lights.pointLights[1].position[2] = Math.sin(simTime * 0.55 + 2.1) * 26;

    swarm.stepOrbital(simTime, dt);
    controls.update(dt);
  });

  return {
    label: `Ferrum 2.1 (WebGPU + Rust)`,
    isThree: false,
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
    dispose(): void {
      controls.dispose();
      engine.dispose();
      host.innerHTML = '';
    },
  };
}
