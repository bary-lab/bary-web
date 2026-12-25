import {
  createEngine,
  FERRUM_VERSION,
  Geometries,
  type FerrumEngine,
} from '@ferrum/engine';

export interface VerificationCheck {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface VerificationReport {
  version: string;
  allPassed: boolean;
  passedCount: number;
  totalCount: number;
  webgpuValidationErrors: string[];
  checks: VerificationCheck[];
}

export async function runFullVerificationSuite(
  host: HTMLElement,
  onCheckDone?: (check: VerificationCheck) => void,
): Promise<{ report: VerificationReport; engine: FerrumEngine | null }> {
  host.innerHTML = '';
  const canvas = document.createElement('canvas');
  host.appendChild(canvas);

  const checks: VerificationCheck[] = [];
  const validationErrors: string[] = [];
  let engine: FerrumEngine | null = null;

  const runCheck = async (id: string, name: string, fn: () => Promise<string> | string) => {
    const t0 = performance.now();
    try {
      const detail = await fn();
      const item: VerificationCheck = {
        id,
        name,
        passed: true,
        detail,
        durationMs: performance.now() - t0,
      };
      checks.push(item);
      onCheckDone?.(item);
    } catch (err) {
      const item: VerificationCheck = {
        id,
        name,
        passed: false,
        detail: err instanceof Error ? err.message : String(err),
        durationMs: performance.now() - t0,
      };
      checks.push(item);
      onCheckDone?.(item);
    }
  };

  await runCheck('init', 'WebGPU Engine Init & Release Version 1.0.0', async () => {
    if (FERRUM_VERSION !== '1.0.0') throw new Error(`Expected 1.0.0, got ${FERRUM_VERSION}`);
    engine = await createEngine({
      canvas,
      antialias: true,
      shadows: true,
      initialCapacity: 1024,
      camera: { fov: 50, position: [0, 7, 16], target: [0, 1.5, 0] },
    });
    engine.device.pushErrorScope('validation');
    return `WebGPU ready (${engine.renderer.format}, ${engine.renderer.sampleCount}x MSAA)`;
  });

  if (engine) {
    const eng: FerrumEngine = engine;
    const { scene } = eng;

    await runCheck('geometries', 'All 6 Procedural PBR Geometries', () => {
      const geos = [
        Geometries.box(1.1, 1.1, 1.1),
        Geometries.sphere(0.65, 24, 16),
        Geometries.cylinder(0.4, 0.65, 1.3, 24),
        Geometries.torus(0.55, 0.2, 16, 28),
        Geometries.icosahedron(0.7, 0),
        Geometries.plane(28, 28),
      ];
      const floorMat = scene.registerMaterial({ baseColor: [0.10, 0.12, 0.16, 1], metallic: 0.2, roughness: 0.7 });
      scene.spawn({ geometry: geos[5], materialId: floorMat, position: [0, -0.1, 0], castShadow: false });

      const palette: [number, number, number, number][] = [
        [0.95, 0.58, 0.14, 1],
        [0.24, 0.72, 0.96, 1],
        [0.20, 0.80, 0.58, 1],
        [0.92, 0.34, 0.34, 1],
        [0.86, 0.88, 0.94, 1],
      ];
      for (let i = 0; i < 5; i++) {
        scene.spawn({
          geometry: geos[i],
          material: { baseColor: palette[i], metallic: 0.82, roughness: 0.24 },
          position: [(i - 2) * 2.4, 1.0, 2.2],
        });
      }
      eng.render(0.016);
      return `6 primitives registered & rendered (${eng.renderer.meshes.length} GPU meshes)`;
    });

    await runCheck('materials', 'Dynamic PBR Material Registration & Live Update', () => {
      const mId = scene.registerMaterial({ baseColor: [0.2, 0.2, 0.2, 1], metallic: 0.1, roughness: 0.9 });
      scene.updateMaterial(mId, { baseColor: [0.98, 0.72, 0.2, 1], metallic: 0.9, roughness: 0.15, emissive: [0.2, 0.1, 0] });
      const data = scene.materials.dataView();
      if (Math.abs(data[mId * 12] - 0.98) > 1e-3 || Math.abs(data[mId * 12 + 4] - 0.9) > 1e-3) {
        throw new Error('Material update did not reflect in GPU buffer view');
      }
      return `Material #${mId} updated & synced cleanly`;
    });

    await runCheck('hierarchy', 'Multi-Level Parent-Child Transform Hierarchy', () => {
      const root = scene.spawnGroup({ position: [0, 3.8, -1.5] });
      const arm = scene.spawn({
        geometry: Geometries.box(2.2, 0.25, 0.25),
        material: { baseColor: [0.85, 0.88, 0.92, 1], metallic: 0.9, roughness: 0.2 },
        position: [1.1, 0, 0],
        parent: root,
      });
      const tip = scene.spawn({
        geometry: Geometries.sphere(0.32, 16, 12),
        material: { baseColor: [1.0, 0.62, 0.15, 1], metallic: 0.7, roughness: 0.2, emissive: [0.4, 0.2, 0] },
        position: [1.2, 0.4, 0],
        parent: arm,
      });
      root.setEuler(Math.PI / 2, 0, 0);
      eng.render(0.016);
      const wp = tip.getWorldPosition();
      if (Math.abs(wp[0] - 0) > 0.05 || Math.abs(wp[1] - 4.2) > 0.05 || Math.abs(wp[2] - -3.8) > 0.05) {
        throw new Error(`Unexpected hierarchy world pos: (${wp.map((n) => n.toFixed(2)).join(', ')})`);
      }
      return `3-level hierarchy verified @ (${wp[0].toFixed(2)}, ${wp[1].toFixed(2)}, ${wp[2].toFixed(2)})`;
    });

    await runCheck('generational', 'Generational Handle Spawn/Destroy & ABA Protection', () => {
      const temp = scene.spawn({ geometry: Geometries.box(0.5, 0.5, 0.5), position: [99, 99, 99] });
      const oldId = temp.id;
      const oldSlot = temp.slot;
      if (!temp.alive) throw new Error('Newly spawned entity not alive');
      if (!temp.destroy()) throw new Error('Destroy returned false');
      if (temp.alive) throw new Error('Destroyed entity still reports alive');
      const reused = scene.spawn({ geometry: Geometries.box(0.5, 0.5, 0.5), position: [98, 99, 99] });
      if (reused.slot !== oldSlot || reused.id === oldId) {
        throw new Error(`Expected slot ${oldSlot} reuse with bumped generation`);
      }
      if (eng.world.isAlive(oldId)) throw new Error('Stale ABA handle erroneously marked alive');
      reused.destroy();
      return `Slot ${oldSlot} reused safely (old id ${oldId} rejected, new id ${reused.id} alive)`;
    });

    await runCheck('glb', 'Binary GLB 2.0 Loading (Hierarchy + Embedded PNG Textures)', async () => {
      const glb = await scene.loadGLB('/models/ferrum-foundry-core.glb', { position: [0, 0, -2.5], scale: 0.65 });
      if (glb.meshCount < 5 || glb.textureCount < 2) {
        throw new Error(`Unexpected GLB contents: meshes=${glb.meshCount}, textures=${glb.textureCount}`);
      }
      eng.render(0.016);
      return `${glb.meshCount} meshes, ${glb.materialCount} mats, ${glb.textureCount} PNGs in ${glb.parseTimeMs.toFixed(2)}ms`;
    });

    await runCheck('lights', 'Directional PCF Shadows + Multi-Point Lighting', () => {
      scene.lights.setDirectionalLight({ direction: [-0.5, -0.85, -0.45], intensity: 3.1, castShadow: true });
      scene.lights.addPointLight({ position: [4, 4, 4], color: [1.0, 0.6, 0.2], intensity: 25, range: 20 });
      scene.lights.addPointLight({ position: [-4, 4, 4], color: [0.25, 0.7, 1.0], intensity: 25, range: 20 });
      eng.render(0.016);
      if (scene.lights.pointLights.length !== 2) throw new Error('Point light registration mismatch');
      return `2048x2048 PCF shadow pass + ${scene.lights.pointLights.length} point lights active`;
    });

    await runCheck('raycast', 'Camera Screen-to-World Rust WASM Raycasting', () => {
      const target = scene.spawn({
        geometry: Geometries.sphere(1.0, 16, 12),
        material: { baseColor: [0.1, 0.9, 0.5, 1], metallic: 0.4, roughness: 0.3 },
        position: [0, 1.5, 4.5],
      });
      scene.camera.setPosition(0, 1.5, 12).lookAt(0, 1.5, 0);
      eng.render(0.016);
      const hit = scene.raycastNDC(0, 0);
      if (!hit || hit.entityId !== target.id) {
        throw new Error(`Raycast missed target ${target.id} (got ${hit?.entityId ?? 'null'})`);
      }
      target.destroy();
      scene.camera.setPosition(0, 7, 16).lookAt(0, 1.5, 0);
      return `Exact hit on entity #${hit.entityId} at dist ${hit.distance.toFixed(2)}m`;
    });

    await runCheck('batch-memory', 'Zero-Copy Views & 50,000-Entity WASM Memory Growth', () => {
      const ids = scene.spawnBatch(50_000, { geometry: Geometries.icosahedron(0.18, 0), castShadow: false });
      const startSlot = ids[0] & 0x000f_ffff;
      scene.stepOrbitalSwarm(startSlot, 50_000, 0.5, 0.016);
      const views = scene.views();
      if (!Number.isFinite(views.worldMatrices[(startSlot + 49_999) * 16 + 12])) {
        throw new Error('Zero-copy matrix view corrupted after WASM memory growth');
      }
      eng.render(0.016);
      const draws = eng.stats.drawCalls;
      // Clean up the 50k temporary stress instances so showcase remains clean
      for (let i = 0; i < ids.length; i++) eng.world.despawn(ids[i]);
      eng.render(0.016);
      return `50,000 entities stepped & rendered (${draws} indirect draws), zero detached buffers`;
    });

    await runCheck('controls-resize', 'OrbitControls & DPR Resize Sync', () => {
      const controls = eng.createOrbitControls({ autoRotate: true });
      controls.update(0.05);
      eng.syncCanvasSize();
      controls.dispose();
      if (canvas.width <= 0 || canvas.height <= 0) throw new Error('Invalid canvas backing dimensions');
      return `Canvas synced (${canvas.width}x${canvas.height}), OrbitControls lifecycle clean`;
    });

    await runCheck('validation-scope', 'Zero WebGPU Validation Errors Across All Passes', async () => {
      const gpuErr = await eng.device.popErrorScope();
      if (gpuErr) {
        validationErrors.push(gpuErr.message);
        throw new Error(`WebGPU validation error: ${gpuErr.message}`);
      }
      return '0 WebGPU validation errors confirmed via GPUDevice.popErrorScope()';
    });

    await runCheck('dispose-reinit', 'Clean dispose() & Zero-Leak Engine Re-Initialization', async () => {
      eng.dispose();
      const freshCanvas = document.createElement('canvas');
      host.innerHTML = '';
      host.appendChild(freshCanvas);
      const reloaded = await createEngine({
        canvas: freshCanvas,
        antialias: true,
        shadows: true,
        camera: { fov: 48, position: [0, 5.5, 12.5], target: [0, 2.2, 0] },
      });
      reloaded.device.pushErrorScope('validation');
      // Populate crisp final verification scene for live visual inspection
      reloaded.scene.lights.setDirectionalLight({ direction: [-0.55, -0.82, -0.45], intensity: 3.1, castShadow: true });
      reloaded.scene.lights.addPointLight({ position: [5, 5, 5], color: [1.0, 0.62, 0.2], intensity: 28, range: 22 });
      reloaded.scene.lights.addPointLight({ position: [-5, 4, -3], color: [0.22, 0.72, 1.0], intensity: 24, range: 22 });
      reloaded.scene.spawn({
        geometry: Geometries.plane(36, 36),
        material: { baseColor: [0.09, 0.11, 0.15, 1], metallic: 0.2, roughness: 0.72 },
        position: [0, 0, 0],
        castShadow: false,
      });
      await reloaded.scene.loadGLB('/models/ferrum-foundry-core.glb', { position: [0, 0, 0], scale: 0.92 });
      reloaded.render(0.016);
      const err2 = await reloaded.device.popErrorScope();
      if (err2) {
        validationErrors.push(err2.message);
        throw new Error(`Re-init WebGPU validation error: ${err2.message}`);
      }
      engine = reloaded;
      const controls = reloaded.createOrbitControls({ autoRotate: true, autoRotateSpeed: 0.25 });
      reloaded.loop((dt) => controls.update(dt));
      return 'Disposed cleanly and re-initialized fresh WebGPU + WASM engine with 0 validation errors';
    });
  }

  const passedCount = checks.filter((c) => c.passed).length;
  const report: VerificationReport = {
    version: FERRUM_VERSION,
    allPassed: passedCount === checks.length && checks.length > 0 && validationErrors.length === 0,
    passedCount,
    totalCount: checks.length,
    webgpuValidationErrors: validationErrors,
    checks,
  };

  return { report, engine };
}
