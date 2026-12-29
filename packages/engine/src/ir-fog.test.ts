import { describe, expect, it } from 'vitest';
import {
  BARY_SCENE_IR_SCHEMA,
  BARY_SCENE_IR_VERSION,
  irLightEffectiveRadiometricIntensity,
  serializeSceneIR,
  validateSceneIR,
  type BarySceneIR,
} from './ir/schema.js';
import {
  applySceneIRPatch,
  diffSceneIR,
  exportSceneIR,
  importSceneIR,
  type IRSceneLike,
} from './ir/bridge.js';
import { exportSceneToHTML } from './export/htmlExporter.js';
import { autoFixSceneIR } from './verify/autofix.js';
import { verifySceneIR } from './verify/verify3d.js';
import { PerspectiveCamera } from './scene/camera.js';
import { EntityHandle } from './scene/entity.js';
import { computeNishitaSunLight, LightRig } from './scene/lights.js';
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

  it('computes physical Nishita sun direction/transmittance and auto-injects shadow-casting sun on Nishita IR import (v2.4.56)', async () => {
    const golden = computeNishitaSunLight(6, 135, { ambientIntensity: 0.8 });
    const midday = computeNishitaSunLight(65, 135, { ambientIntensity: 0.8 });

    // Golden-hour sun sits lower (smaller |dir.y|), has higher air mass, and warmer red-over-blue transmittance than midday
    expect(golden.direction[1]).toBeLessThan(0);
    expect(Math.abs(golden.direction[1])).toBeLessThan(Math.abs(midday.direction[1]));
    expect(golden.airMass).toBeGreaterThan(midday.airMass * 2);
    expect(golden.color[0]).toBeGreaterThan(golden.color[2] * 2);
    expect(midday.color[2]).toBeGreaterThan(golden.color[2] * 2);
    expect(golden.intensity).toBeGreaterThan(2.5);

    // Night sun below horizon fades smoothly to zero
    const night = computeNishitaSunLight(-5, 90);
    expect(night.intensity).toBe(0);

    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);
    const lights = new LightRig();
    const sceneLike: IRSceneLike = {
      world,
      camera: new PerspectiveCamera(),
      materials: new MaterialTable(),
      lights,
      registerMaterial: () => 0,
      spawn: () => new EntityHandle(world, world.spawn(0, 0, 1)),
      spawnGroup: () => new EntityHandle(world, world.spawn(0xffff_ffff, 0, 0)),
    };

    // Nishita scene with NO explicit directional lights auto-injects physical shadow-casting sun
    const nishitaIr = makeBaseIR({
      hdriPreset: 'nishita_physical',
      ambientIntensity: 0.8,
      sunElevationDeg: 10,
      sunAzimuthDeg: 120,
    });
    const binding = importSceneIR(nishitaIr, sceneLike);
    expect(lights.directional.intensity).toBeGreaterThan(2.5);
    expect(lights.directional.castShadow).toBe(true);
    expect(lights.directional.direction[1]).toBeLessThan(-0.15);
    expect(lights.directional.color[0]).toBeGreaterThan(lights.directional.color[2]);

    // Lossless round-trip with binding does NOT emit spurious extra directional light
    const roundTripped = exportSceneIR(sceneLike, { binding });
    expect(roundTripped.lights).toHaveLength(0);
    expect(roundTripped.environment.sunElevationDeg).toBeCloseTo(10, 4);
    expect(roundTripped.environment.sunAzimuthDeg).toBeCloseTo(120, 4);

    // Explicit directional light still takes precedence over Nishita auto-sun
    const overrideIr: BarySceneIR = {
      ...nishitaIr,
      lights: [
        {
          id: 'light_custom_sun',
          name: 'CustomKey',
          kind: 'directional',
          color: [0.2, 0.4, 1.0],
          intensity: 5.5,
          direction: [0, -1, 0],
          castShadow: false,
        },
      ],
    };
    importSceneIR(overrideIr, sceneLike);
    expect(lights.directional.intensity).toBeCloseTo(5.5, 4);
    expect(lights.directional.color).toEqual([0.2, 0.4, 1.0]);
    expect(lights.directional.castShadow).toBe(false);

    world.dispose();
  });

  it('validates and round-trips BarySceneIR v1 camera thin-lens DoF (dofFocusDistance & dofFStop) (v2.4.60)', async () => {
    const base = makeBaseIR();
    const withDof: BarySceneIR = {
      ...base,
      cameras: [
        {
          ...base.cameras[0],
          dofFocusDistance: 4.5,
          dofFStop: 1.8,
        },
      ],
    };
    expect(validateSceneIR(withDof).ok).toBe(true);

    // Reject out-of-range focus distance and f-stop
    const badFocus: BarySceneIR = {
      ...withDof,
      cameras: [{ ...withDof.cameras[0], dofFocusDistance: 0 }],
    };
    expect(validateSceneIR(badFocus).errors.some((e) => e.code === 'INVALID_DOF_FOCUS')).toBe(true);

    const badFStopLow: BarySceneIR = {
      ...withDof,
      cameras: [{ ...withDof.cameras[0], dofFStop: 0.2 }],
    };
    expect(validateSceneIR(badFStopLow).errors.some((e) => e.code === 'INVALID_DOF_FSTOP')).toBe(true);

    const badFStopHigh: BarySceneIR = {
      ...withDof,
      cameras: [{ ...withDof.cameras[0], dofFStop: 128 }],
    };
    expect(validateSceneIR(badFStopHigh).errors.some((e) => e.code === 'INVALID_DOF_FSTOP')).toBe(true);

    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);
    const renderer = {
      exposure: 1.0,
      dofEnabled: false,
      dofFocusDistance: 10.0,
      dofAperture: 2.8,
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

    // Importing DoF camera enables thin-lens DoF and syncs focus & f-stop
    const binding = importSceneIR(withDof, sceneLike);
    expect(renderer.dofEnabled).toBe(true);
    expect(renderer.dofFocusDistance).toBeCloseTo(4.5, 5);
    expect(renderer.dofAperture).toBeCloseTo(1.8, 5);

    const exported = exportSceneIR(sceneLike, { binding });
    expect(exported.cameras[0].dofFocusDistance).toBeCloseTo(4.5, 4);
    expect(exported.cameras[0].dofFStop).toBeCloseTo(1.8, 4);

    // Omitting dofFocusDistance auto-derives distance from |target - position|
    const autoFocusIr: BarySceneIR = {
      ...base,
      cameras: [
        {
          ...base.cameras[0],
          position: [0, 0, 6],
          target: [0, 0, 0],
          dofFStop: 2.0,
        },
      ],
    };
    importSceneIR(autoFocusIr, sceneLike);
    expect(renderer.dofEnabled).toBe(true);
    expect(renderer.dofFocusDistance).toBeCloseTo(6.0, 4);
    expect(renderer.dofAperture).toBeCloseTo(2.0, 4);

    // Importing pinhole camera cleanly disables stale DoF
    importSceneIR(base, sceneLike);
    expect(renderer.dofEnabled).toBe(false);
    const exportedPinhole = exportSceneIR(sceneLike);
    expect(exportedPinhole.cameras[0].dofFStop).toBeUndefined();

    world.dispose();
  });

  it('validates, converts, round-trips, verifies, and exports BarySceneIR v1 physical light units (v2.4.65)', async () => {
    // 1. Exact 1:1 radiometric parity with native bary Light::effective_radiometric_intensity()
    expect(irLightEffectiveRadiometricIntensity({ kind: 'point', intensity: 100, unit: 'watts' })).toBeCloseTo(
      100 / (4 * Math.PI),
      5,
    );
    expect(irLightEffectiveRadiometricIntensity({ kind: 'directional', intensity: 3415, unit: 'lux' })).toBeCloseTo(
      5.0,
      5,
    );
    expect(irLightEffectiveRadiometricIntensity({ kind: 'point', intensity: 5435.141, unit: 'candela' })).toBeCloseTo(
      100 / (4 * Math.PI),
      4,
    );
    expect(
      irLightEffectiveRadiometricIntensity({
        kind: 'rectArea',
        intensity: 500,
        unit: 'watts',
        size: [0.5, 0.5],
      }),
    ).toBeCloseTo(500 / (Math.PI * 0.25), 4);
    expect(
      irLightEffectiveRadiometricIntensity({
        kind: 'diskArea',
        intensity: 683 * Math.PI,
        unit: 'lux',
        size: [1.0, 1.0],
      }),
    ).toBeCloseTo(1.0, 5);
    expect(irLightEffectiveRadiometricIntensity({ kind: 'spot', intensity: 42.5, unit: 'legacy' })).toBeCloseTo(
      42.5,
      6,
    );

    const physIr: BarySceneIR = {
      ...makeBaseIR({ ambientIntensity: 0.3, exposure: 1.0 }),
      lights: [
        {
          id: 'sun_lux',
          name: 'GltfSun',
          kind: 'directional',
          color: [1, 0.98, 0.95],
          intensity: 2049,
          unit: 'lux',
          direction: [-0.4, -0.8, -0.4],
          castShadow: true,
        },
        {
          id: 'lamp_cd',
          name: 'GltfLamp',
          kind: 'point',
          color: [1, 0.92, 0.85],
          intensity: 800,
          unit: 'candela',
          position: [2, 3, 2],
          range: 25,
        },
        {
          id: 'softbox_w',
          name: 'StudioSoftbox',
          kind: 'rectArea',
          color: [1, 1, 1],
          intensity: 150,
          unit: 'watts',
          position: [-2, 3, 2],
          direction: [0.4, -0.6, -0.4],
          size: [2.0, 1.5],
          range: 30,
        },
      ],
      materials: [
        {
          id: 'mat_box',
          name: 'BoxMat',
          baseColor: [0.7, 0.72, 0.76, 1],
          metallic: 0.1,
          roughness: 0.45,
        },
      ],
      nodes: [
        {
          id: 'node_box',
          name: 'Subject',
          parentId: null,
          position: [0, 0.5, 0],
          rotationQuat: [0, 0, 0, 1],
          scale: [1, 1, 1],
          visible: true,
          materialId: 'mat_box',
          geometry: { kind: 'box', params: { width: 1, height: 1, depth: 1 } },
        },
      ],
    };

    // 2. Schema validation accepts valid units and rejects invalid units
    expect(validateSceneIR(physIr).ok).toBe(true);
    const badUnitIr = structuredClone(physIr);
    (badUnitIr.lights[0] as unknown as { unit: string }).unit = 'lumens';
    expect(validateSceneIR(badUnitIr).errors.some((e) => e.code === 'INVALID_LIGHT_UNIT')).toBe(true);

    // 3. verifySceneIR evaluates radiometric intensity — realistic glTF/Blender lights pass at 100/100
    const verifyReport = verifySceneIR(physIr);
    expect(verifyReport.passed).toBe(true);
    expect(verifyReport.score).toBe(100);
    expect(verifyReport.issues.some((i) => i.code === 'OVEREXPOSED_SCENE')).toBe(false);

    // Genuinely overexposed physical-unit scene is detected and proportionally auto-fixed preserving unit
    const hotIr = structuredClone(physIr);
    hotIr.lights[0].intensity = 100_000; // ~146.4 W/m^2
    expect(verifySceneIR(hotIr).issues.some((i) => i.code === 'OVEREXPOSED_SCENE')).toBe(true);
    const fixed = autoFixSceneIR(hotIr);
    expect(fixed.after.passed).toBe(true);
    expect(fixed.ir.lights[0].unit).toBe('lux');
    expect(irLightEffectiveRadiometricIntensity(fixed.ir.lights[0])).toBeCloseTo(3.0, 2);

    // 4. importSceneIR converts to radiometric LightRig values; exportSceneIR preserves unit losslessly
    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);
    const lights = new LightRig();
    const sceneLike: IRSceneLike = {
      world,
      camera: new PerspectiveCamera(),
      materials: new MaterialTable(),
      lights,
      registerMaterial: () => 0,
      spawn: () => new EntityHandle(world, world.spawn(0, 0, 1)),
      spawnGroup: () => new EntityHandle(world, world.spawn(0xffff_ffff, 0, 0)),
    };
    const binding = importSceneIR(physIr, sceneLike);
    expect(lights.directional.intensity).toBeCloseTo(3.0, 4);
    expect(lights.pointLights[0].intensity).toBeCloseTo(800 / 683, 4);
    expect(lights.pointLights[1].intensity).toBeCloseTo(150 / (Math.PI * 3.0), 4);

    const exportedUntouched = exportSceneIR(sceneLike, { binding });
    expect(exportedUntouched.lights[0].unit).toBe('lux');
    expect(exportedUntouched.lights[0].intensity).toBe(2049);
    expect(exportedUntouched.lights[1].unit).toBe('candela');
    expect(exportedUntouched.lights[1].intensity).toBe(800);
    expect(exportedUntouched.lights[2].unit).toBe('watts');
    expect(exportedUntouched.lights[2].intensity).toBe(150);

    // Mutating live radiometric intensity drops stale physical unit cleanly
    lights.directional.intensity = 4.25;
    const exportedMutated = exportSceneIR(sceneLike, { binding });
    expect(exportedMutated.lights[0].unit).toBeUndefined();
    expect(exportedMutated.lights[0].intensity).toBeCloseTo(4.25, 4);

    // 5. Standalone HTML exporter converts physical units and stays < 40 KB
    const htmlRes = exportSceneToHTML(physIr);
    expect(htmlRes.verifyReport.passed).toBe(true);
    expect(htmlRes.html).toContain('const lRad=');
    expect(htmlRes.rawBytes).toBeLessThan(40_000);

    world.dispose();
  });

  it('validates, imports, round-trips, and diffs BarySceneIR v1 embedded PBR textures & normalScale (v2.4.70)', async () => {
    const base = makeBaseIR();
    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
    const texturedIr: BarySceneIR = {
      ...base,
      textures: [
        { id: 'tex_alb', name: 'AlbedoMap', width: 256, height: 256, srgb: true, dataUri: png1x1 },
        { id: 'tex_nrm', name: 'NormalMap', width: 256, height: 256, srgb: false, dataUri: png1x1 },
        { id: 'tex_aniso', name: 'AnisoMap', width: 128, height: 128, srgb: false, dataUri: png1x1 },
      ],
      materials: [
        {
          id: 'mat_textured',
          name: 'TexturedMetal',
          baseColor: [0.9, 0.85, 0.8, 1],
          metallic: 0.9,
          roughness: 0.25,
          normalScale: 1.65,
          albedoTextureId: 'tex_alb',
          normalTextureId: 'tex_nrm',
          anisotropyTextureId: 'tex_aniso',
        },
      ],
    };
    expect(validateSceneIR(texturedIr).ok).toBe(true);

    // Reject dangling texture ref, bad dataUri, duplicate texture id, and invalid normalScale
    const danglingRef = structuredClone(texturedIr);
    danglingRef.materials[0].emissiveTextureId = 'tex_nonexistent';
    expect(validateSceneIR(danglingRef).errors.some((e) => e.code === 'MISSING_TEXTURE_REF')).toBe(true);

    const badUri = structuredClone(texturedIr);
    badUri.textures![0].dataUri = 'https://evil.example/a.png';
    expect(validateSceneIR(badUri).errors.some((e) => e.code === 'INVALID_DATA_URI')).toBe(true);

    const dupTex = structuredClone(texturedIr);
    dupTex.textures!.push({ ...dupTex.textures![0] });
    expect(validateSceneIR(dupTex).errors.some((e) => e.code === 'DUPLICATE_ID')).toBe(true);

    const badNormalScale = structuredClone(texturedIr);
    badNormalScale.materials[0].normalScale = 25;
    expect(validateSceneIR(badNormalScale).errors.some((e) => e.code === 'INVALID_NORMAL_SCALE')).toBe(true);

    // importSceneIR -> uploadIRTextures hook + MaterialTable normalScale + lossless exportSceneIR roundtrip
    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);
    const matTable = new MaterialTable();
    let uploadedCount = 0;
    const sceneLike: IRSceneLike = {
      world,
      camera: new PerspectiveCamera(),
      materials: matTable,
      lights: new LightRig(),
      uploadIRTextures(textures) {
        uploadedCount = textures.length;
      },
      registerMaterial: (desc) => matTable.register(desc),
      spawn: () => new EntityHandle(world, world.spawn(0, 0, 1)),
      spawnGroup: () => new EntityHandle(world, world.spawn(0xffff_ffff, 0, 0)),
    };

    const binding = importSceneIR(texturedIr, sceneLike);
    expect(uploadedCount).toBe(3);
    expect(binding.textureMetadata.size).toBe(3);
    const exported = exportSceneIR(sceneLike, { binding });
    expect(exported.textures).toHaveLength(3);
    expect(exported.materials[0].normalScale).toBeCloseTo(1.65, 4);
    expect(exported.materials[0].albedoTextureId).toBe('tex_alb');
    expect(exported.materials[0].normalTextureId).toBe('tex_nrm');
    expect(exported.materials[0].anisotropyTextureId).toBe('tex_aniso');

    // Semantic diff & patch on textures + normalScale
    const mutated = structuredClone(exported);
    mutated.materials[0].normalScale = 0.75;
    mutated.textures!.push({ id: 'tex_em', name: 'EmissiveMap', width: 64, height: 64, srgb: true, dataUri: png1x1 });
    mutated.materials[0].emissiveTextureId = 'tex_em';
    const patch = diffSceneIR(exported, mutated);
    const patched = applySceneIRPatch(exported, patch);
    expect(serializeSceneIR(patched, { sortCollectionsById: true })).toBe(
      serializeSceneIR(mutated, { sortCollectionsById: true }),
    );

    world.dispose();
  });
});
