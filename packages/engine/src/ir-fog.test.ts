import { describe, expect, it } from 'vitest';
import { BARY_SCENE_IR_SCHEMA, BARY_SCENE_IR_VERSION, validateSceneIR, type BarySceneIR } from './ir/schema.js';
import { exportSceneIR, importSceneIR, type IRSceneLike } from './ir/bridge.js';
import { PerspectiveCamera } from './scene/camera.js';
import { EntityHandle } from './scene/entity.js';
import { LightRig } from './scene/lights.js';
import { MaterialTable } from './scene/material.js';
import { WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';

function makeBaseIR(envExtra: Partial<BarySceneIR['environment']> = {}): BarySceneIR {
  return {
    schema: BARY_SCENE_IR_SCHEMA,
    version: BARY_SCENE_IR_VERSION,
    meta: { name: 'FogInteropScene', generator: 'bary', upAxis: 'Y', units: 'meters' },
    environment: {
      background: [0.05, 0.08, 0.14],
      ambientIntensity: 0.7,
      exposure: 1.1,
      toneMapping: 'agx-punchy',
      ...envExtra,
    },
    cameras: [
      {
        id: 'cam_main',
        name: 'MainCamera',
        position: [0, 2, 6],
        target: [0, 0, 0],
        up: [0, 1, 0],
        fovDeg: 45,
        near: 0.1,
        far: 200,
        active: true,
      },
    ],
    lights: [],
    materials: [],
    nodes: [],
  };
}

describe('BarySceneIR v1 atmospheric fog interop (v2.4.45)', () => {
  it('validates environment.fogColor and environment.fogDensity cleanly', () => {
    expect(validateSceneIR(makeBaseIR({ fogColor: [0.15, 0.45, 0.65], fogDensity: 0.035 })).ok).toBe(true);
    expect(validateSceneIR(makeBaseIR({ fogDensity: 0 })).ok).toBe(true);

    const negFog = validateSceneIR(makeBaseIR({ fogDensity: -0.02 }));
    expect(negFog.ok).toBe(false);
    expect(negFog.errors.some((e) => e.code === 'INVALID_FOG_DENSITY')).toBe(true);

    const badCol = validateSceneIR(makeBaseIR({ fogColor: [0.1, Number.NaN, 0.2] }));
    expect(badCol.ok).toBe(false);
  });

  it('round-trips fogColor and fogDensity bidirectionally through importSceneIR and exportSceneIR', async () => {
    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);
    const renderer = {
      exposure: 1.0,
      skyHorizon: [0.05, 0.08, 0.14] as [number, number, number],
      toneMapping: 'agx-punchy' as const,
      fogColor: [0, 0, 0] as [number, number, number],
      fogDensity: 0,
    };
    const sceneLike: IRSceneLike = {
      world,
      camera: new PerspectiveCamera(),
      materials: new MaterialTable(),
      lights: new LightRig(),
      renderer,
      registerMaterial: () => 0,
      spawn: () => new EntityHandle(world, world.spawn(0, 0, 1)),
      spawnGroup: () => new EntityHandle(world, world.spawn(0xffff_ffff, 0, 0)),
    };

    const ir = makeBaseIR({ fogColor: [0.18, 0.42, 0.58], fogDensity: 0.042 });
    const binding = importSceneIR(ir, sceneLike);
    expect(renderer.fogDensity).toBeCloseTo(0.042, 6);
    expect(renderer.fogColor).toEqual([0.18, 0.42, 0.58]);

    const exported = exportSceneIR(sceneLike, { binding });
    expect(exported.environment.fogDensity).toBeCloseTo(0.042, 6);
    expect(exported.environment.fogColor).toEqual([0.18, 0.42, 0.58]);

    // Clearing fogDensity on renderer omits fog fields cleanly on re-export
    renderer.fogDensity = 0;
    const cleared = exportSceneIR(sceneLike, { binding });
    expect(cleared.environment.fogDensity).toBeUndefined();
    expect(cleared.environment.fogColor).toBeUndefined();

    world.dispose();
  });

  it('validates and round-trips height-fog and post-process optics fields (v2.4.50)', async () => {
    expect(
      validateSceneIR(
        makeBaseIR({
          fogDensity: 0.03,
          fogHeightFalloff: 0.14,
          fogAnisotropy: 0.68,
          bloomIntensity: 0.28,
          bloomThreshold: 1.15,
          vignette: 0.22,
        }),
      ).ok,
    ).toBe(true);

    expect(validateSceneIR(makeBaseIR({ fogHeightFalloff: -0.1 })).errors.some((e) => e.code === 'INVALID_FOG_HEIGHT_FALLOFF')).toBe(true);
    expect(validateSceneIR(makeBaseIR({ fogAnisotropy: 1.2 })).errors.some((e) => e.code === 'INVALID_FOG_ANISOTROPY')).toBe(true);
    expect(validateSceneIR(makeBaseIR({ bloomIntensity: -0.5 })).errors.some((e) => e.code === 'INVALID_BLOOM_INTENSITY')).toBe(true);
    expect(validateSceneIR(makeBaseIR({ bloomThreshold: -1.0 })).errors.some((e) => e.code === 'INVALID_BLOOM_THRESHOLD')).toBe(true);
    expect(validateSceneIR(makeBaseIR({ vignette: 1.5 })).errors.some((e) => e.code === 'INVALID_VIGNETTE')).toBe(true);

    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);
    const renderer = {
      exposure: 1.0,
      skyHorizon: [0.05, 0.08, 0.14] as [number, number, number],
      toneMapping: 'agx-punchy' as const,
      fogColor: [0, 0, 0] as [number, number, number],
      fogDensity: 0,
      fogHeightFalloff: 0,
      fogAnisotropy: 0,
      bloomIntensity: 0.32,
      bloomThreshold: 1.08,
      vignette: 0.18,
    };
    const sceneLike: IRSceneLike = {
      world,
      camera: new PerspectiveCamera(),
      materials: new MaterialTable(),
      lights: new LightRig(),
      renderer,
      registerMaterial: () => 0,
      spawn: () => new EntityHandle(world, world.spawn(0, 0, 1)),
      spawnGroup: () => new EntityHandle(world, world.spawn(0xffff_ffff, 0, 0)),
    };

    const ir = makeBaseIR({
      fogColor: [0.22, 0.48, 0.72],
      fogDensity: 0.032,
      fogHeightFalloff: 0.16,
      fogAnisotropy: 0.64,
      bloomIntensity: 0.24,
      bloomThreshold: 1.25,
      vignette: 0.14,
    });
    const binding = importSceneIR(ir, sceneLike);
    expect(renderer.fogHeightFalloff).toBeCloseTo(0.16, 6);
    expect(renderer.fogAnisotropy).toBeCloseTo(0.64, 6);
    expect(renderer.bloomIntensity).toBeCloseTo(0.24, 6);
    expect(renderer.bloomThreshold).toBeCloseTo(1.25, 6);
    expect(renderer.vignette).toBeCloseTo(0.14, 6);

    const exported = exportSceneIR(sceneLike, { binding });
    expect(exported.environment.fogHeightFalloff).toBeCloseTo(0.16, 6);
    expect(exported.environment.fogAnisotropy).toBeCloseTo(0.64, 6);
    expect(exported.environment.bloomIntensity).toBeCloseTo(0.24, 6);
    expect(exported.environment.bloomThreshold).toBeCloseTo(1.25, 6);
    expect(exported.environment.vignette).toBeCloseTo(0.14, 6);

    world.dispose();
  });

  it('validates and round-trips chromaticAberration, filmGrain, backgroundRotation, and Nishita sun angles (v2.4.55)', async () => {
    expect(
      validateSceneIR(
        makeBaseIR({
          chromaticAberration: 0.004,
          filmGrain: 0.08,
          backgroundRotation: 1.5708,
          sunElevationDeg: 18.5,
          sunAzimuthDeg: 142.0,
        }),
      ).ok,
    ).toBe(true);

    expect(validateSceneIR(makeBaseIR({ chromaticAberration: 0.2 })).errors.some((e) => e.code === 'INVALID_CHROMATIC_ABERRATION')).toBe(true);
    expect(validateSceneIR(makeBaseIR({ filmGrain: 1.5 })).errors.some((e) => e.code === 'INVALID_FILM_GRAIN')).toBe(true);
    expect(validateSceneIR(makeBaseIR({ backgroundRotation: Number.NaN })).errors.some((e) => e.code === 'INVALID_BACKGROUND_ROTATION')).toBe(true);
    expect(validateSceneIR(makeBaseIR({ sunElevationDeg: 95 })).errors.some((e) => e.code === 'INVALID_SUN_ELEVATION')).toBe(true);
    expect(validateSceneIR(makeBaseIR({ sunAzimuthDeg: 400 })).errors.some((e) => e.code === 'INVALID_SUN_AZIMUTH')).toBe(true);

    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);
    const renderer = {
      exposure: 1.0,
      skyHorizon: [0.05, 0.08, 0.14] as [number, number, number],
      toneMapping: 'agx-punchy' as const,
      chromaticAberration: 0,
      filmGrain: 0,
      backgroundRotation: 0,
    };
    const sceneLike: IRSceneLike = {
      world,
      camera: new PerspectiveCamera(),
      materials: new MaterialTable(),
      lights: new LightRig(),
      renderer,
      registerMaterial: () => 0,
      spawn: () => new EntityHandle(world, world.spawn(0, 0, 1)),
      spawnGroup: () => new EntityHandle(world, world.spawn(0xffff_ffff, 0, 0)),
    };

    const ir = makeBaseIR({
      chromaticAberration: 0.0035,
      filmGrain: 0.06,
      backgroundRotation: 0.7854,
      sunElevationDeg: 12.5,
      sunAzimuthDeg: 215.0,
    });
    const binding = importSceneIR(ir, sceneLike);
    expect(renderer.chromaticAberration).toBeCloseTo(0.0035, 6);
    expect(renderer.filmGrain).toBeCloseTo(0.06, 6);
    expect(renderer.backgroundRotation).toBeCloseTo(0.7854, 4);

    const exported = exportSceneIR(sceneLike, { binding });
    expect(exported.environment.chromaticAberration).toBeCloseTo(0.0035, 6);
    expect(exported.environment.filmGrain).toBeCloseTo(0.06, 6);
    expect(exported.environment.backgroundRotation).toBeCloseTo(0.7854, 4);
    expect(exported.environment.sunElevationDeg).toBeCloseTo(12.5, 4);
    expect(exported.environment.sunAzimuthDeg).toBeCloseTo(215.0, 4);

    world.dispose();
  });
});
