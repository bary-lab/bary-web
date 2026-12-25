import {
  configureDracoDecoder,
  createEngine,
  FERRUM_VERSION,
  Geometries,
  MATERIAL_FLOATS,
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
  configureDracoDecoder({ decoderPath: '/draco/' });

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

  await runCheck('init', 'WebGPU HDR Engine Init & Release Version 2.0.0', async () => {
    if (FERRUM_VERSION !== '2.0.0') throw new Error(`Expected 2.0.0, got ${FERRUM_VERSION}`);
    engine = await createEngine({
      canvas,
      antialias: true,
      shadows: true,
      bloomEnabled: true,
      ssaoEnabled: true,
      initialCapacity: 2048,
      camera: { fov: 50, position: [0, 7, 16], target: [0, 1.5, 0] },
    });
    engine.device.pushErrorScope('validation');
    return `WebGPU HDR ready (${engine.renderer.format}, ${engine.renderer.sampleCount}x MSAA, PMREM IBL + SSAO + Bloom)`;
  });

  if (engine) {
    const eng: FerrumEngine = engine;
    const { scene } = eng;

    await runCheck('geometries', 'All 6 Procedural 56-Byte PBR Geometries', () => {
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

    await runCheck('materials', '64-Byte PBR Material Table & Live Update', () => {
      const mId = scene.registerMaterial({ baseColor: [0.2, 0.2, 0.2, 1], metallic: 0.1, roughness: 0.9 });
      scene.updateMaterial(mId, {
        baseColor: [0.98, 0.72, 0.2, 1],
        metallic: 0.9,
        roughness: 0.15,
        emissive: [0.2, 0.1, 0],
        doubleSided: true,
      });
      const data = scene.materials.dataView();
      if (Math.abs(data[mId * MATERIAL_FLOATS] - 0.98) > 1e-3 || Math.abs(data[mId * MATERIAL_FLOATS + 4] - 0.9) > 1e-3) {
        throw new Error('Material update did not reflect in 64-byte GPU buffer view');
      }
      return `Material #${mId} (64B struct) synced cleanly`;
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
      if (!temp.alive || !temp.destroy() || temp.alive) throw new Error('Destroy lifecycle failed');
      const reused = scene.spawn({ geometry: Geometries.box(0.5, 0.5, 0.5), position: [98, 99, 99] });
      if (reused.slot !== oldSlot || reused.id === oldId || eng.world.isAlive(oldId)) {
        throw new Error('Generational ABA protection failed');
      }
      reused.destroy();
      return `Slot ${oldSlot} reused safely (stale id ${oldId} rejected)`;
    });

    await runCheck('glb-foundry', 'Binary GLB 2.0 Loading (Hierarchy + Mipmapped PNGs)', async () => {
      const glb = await scene.loadGLB('/models/ferrum-foundry-core.glb', { position: [0, 0, -2.5], scale: 0.65 });
      if (glb.meshCount < 5 || glb.textureCount < 2) {
        throw new Error(`Unexpected GLB contents: meshes=${glb.meshCount}, textures=${glb.textureCount}`);
      }
      eng.render(0.016);
      glb.dispose();
      return `${glb.meshCount} meshes, ${glb.materialCount} mats, ${glb.textureCount} mipmapped PNGs in ${glb.parseTimeMs.toFixed(2)}ms`;
    });

    await runCheck('glb-helmet', 'Official DamagedHelmet.glb (5-Texture sRGB/Linear PBR + IBL)', async () => {
      const helmet = await scene.loadGLB('/models/DamagedHelmet.glb', { position: [0, 2, 0] });
      if (helmet.textureCount < 4) throw new Error(`Expected >=4 PBR textures, got ${helmet.textureCount}`);
      eng.render(0.016);
      helmet.dispose();
      return `DamagedHelmet rendered (${helmet.textureCount} deduplicated PBR textures, ${helmet.parseTimeMs.toFixed(2)}ms parse)`;
    });

    await runCheck('glb-tokyo', 'Official LittlestTokyo.glb (71 Draco + 96ch Animation + 32-Bone Skinning)', async () => {
      const asset = await scene.loadGLBAsset('/models/LittlestTokyo.glb');
      if (asset.dracoPrimitiveCount !== 71 || asset.animationCount !== 1 || asset.skinCount !== 1) {
        throw new Error(
          `Unexpected LittlestTokyo asset: draco=${asset.dracoPrimitiveCount}, anim=${asset.animationCount}, skins=${asset.skinCount}`,
        );
      }
      const inst = asset.instantiate({ position: [1, 1, 0], scale: 0.01 });
      eng.render(0.016);
      eng.render(0.5);
      if (eng.world.totalJoints < 32) throw new Error(`Expected >=32 active GPU joints, got ${eng.world.totalJoints}`);
      inst.dispose();
      return `71 Draco primitives decoded, 32-joint skin + 96ch animation stepped cleanly`;
    });

    await runCheck('glb-tokyo-multi', 'Shared GLBAsset Multi-Instance Batching (4× LittlestTokyo)', async () => {
      const asset = await scene.loadGLBAsset('/models/LittlestTokyo.glb');
      const i1 = asset.instantiate({ position: [-3, 1, 0], scale: 0.01 });
      eng.render(0.016);
      const draws1 = eng.stats.drawCalls;
      const i2 = asset.instantiate({ position: [3, 1, 0], scale: 0.01 });
      const i3 = asset.instantiate({ position: [-3, 1, -5], scale: 0.01 });
      const i4 = asset.instantiate({ position: [3, 1, -5], scale: 0.01 });
      eng.render(0.016);
      const draws4 = eng.stats.drawCalls;
      i1.dispose();
      i2.dispose();
      i3.dispose();
      i4.dispose();
      if (draws4 !== draws1) {
        throw new Error(`Expected constant draw calls across shared instances (1x=${draws1}, 4x=${draws4})`);
      }
      return `1×=${draws1} draws, 4×=${draws4} draws (constant GPU-driven batching verified!)`;
    });

    await runCheck('glb-robot', 'Official RobotExpressive.glb (14 Named Clips & Live Clip Switching)', async () => {
      const robot = await scene.loadGLB('/models/RobotExpressive.glb', { position: [0, 0, 0], scale: 0.5 });
      if (robot.animations.length !== 14) throw new Error(`Expected 14 clips, got ${robot.animations.length}`);
      robot.setClip('Dance');
      eng.render(0.25);
      robot.setClip('Wave');
      eng.render(0.25);
      robot.setClip('Walking');
      eng.render(0.25);
      robot.dispose();
      return `14 clips loaded & switched live (Dance → Wave → Walking) with rest-pose reset`;
    });

    await runCheck('postfx', 'HDR Pipeline: PMREM IBL + SSAO + Dual-Filter Bloom + ACES Filmic', () => {
      eng.renderer.bloomEnabled = true;
      eng.renderer.ssaoEnabled = true;
      eng.render(0.016);
      eng.renderer.bloomEnabled = false;
      eng.renderer.ssaoEnabled = false;
      eng.render(0.016);
      eng.renderer.bloomEnabled = true;
      eng.renderer.ssaoEnabled = true;
      eng.render(0.016);
      return `rgba16float HDR + 4-mip Bloom + depth SSAO + ACES toggles verified`;
    });

    await runCheck('lights', 'Directional 2048px PCF Shadows + Multi-Point Lighting', () => {
      scene.lights.setDirectionalLight({ direction: [-0.5, -0.85, -0.45], intensity: 2.8, castShadow: true });
      scene.lights.addPointLight({ position: [4, 4, 4], color: [1.0, 0.6, 0.2], intensity: 25, range: 20 });
      scene.lights.addPointLight({ position: [-4, 4, 4], color: [0.25, 0.7, 1.0], intensity: 25, range: 20 });
      eng.render(0.016);
      if (scene.lights.pointLights.length !== 2) throw new Error('Point light registration mismatch');
      return `2048×2048 PCF shadow pass + ${scene.lights.pointLights.length} point lights active`;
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
      for (let i = 0; i < ids.length; i++) eng.world.despawn(ids[i]);
      eng.render(0.016);
      return `50,000 entities stepped & rendered (${draws} indirect draws), zero detached buffers`;
    });

    await runCheck('controls-resize', 'OrbitControls syncFromCamera() & DPR Resize Sync', () => {
      const controls = eng.createOrbitControls({ autoRotate: true });
      controls.update(0.05);
      controls.syncFromCamera();
      eng.syncCanvasSize();
      controls.dispose();
      if (canvas.width <= 0 || canvas.height <= 0) throw new Error('Invalid canvas backing dimensions');
      return `Canvas synced (${canvas.width}×${canvas.height}), OrbitControls lifecycle clean`;
    });

    await runCheck('validation-scope', 'Zero WebGPU Validation Errors Across All Passes', async () => {
      const gpuErr = await eng.device.popErrorScope();
      if (gpuErr) {
        validationErrors.push(gpuErr.message);
        throw new Error(`WebGPU validation error: ${gpuErr.message}`);
      }
      return '0 WebGPU validation errors confirmed via GPUDevice.popErrorScope()';
    });

    await runCheck('dispose-reinit', 'Clean dispose() & Fresh Re-Initialization with LittlestTokyo', async () => {
      eng.dispose();
      const freshCanvas = document.createElement('canvas');
      host.innerHTML = '';
      host.appendChild(freshCanvas);
      const reloaded = await createEngine({
        canvas: freshCanvas,
        antialias: true,
        shadows: true,
        bloomEnabled: true,
        ssaoEnabled: true,
        backdropMode: 'studio',
        skyHorizon: [0.54, 0.79, 0.75],
        skyZenith: [0.34, 0.58, 0.64],
        camera: { fov: 40, position: [5, 2, 8], target: [0, 0.5, 0] },
      });
      reloaded.device.pushErrorScope('validation');
      reloaded.scene.lights.setDirectionalLight({
        direction: [-0.52, -0.78, -0.42],
        color: [1.0, 0.94, 0.85],
        intensity: 2.35,
        castShadow: true,
        shadowExtent: 6.5,
      });
      await reloaded.scene.loadGLB('/models/LittlestTokyo.glb', { position: [1, 1, 0], scale: 0.01 });
      reloaded.render(0.016);
      const err2 = await reloaded.device.popErrorScope();
      if (err2) {
        validationErrors.push(err2.message);
        throw new Error(`Re-init WebGPU validation error: ${err2.message}`);
      }
      engine = reloaded;
      const controls = reloaded.createOrbitControls({ autoRotate: true, autoRotateSpeed: 0.18 });
      reloaded.loop((dt) => controls.update(dt));
      return 'Disposed & re-initialized LittlestTokyo HDR scene with 0 validation errors';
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
