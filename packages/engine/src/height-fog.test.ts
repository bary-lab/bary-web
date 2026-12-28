import { describe, expect, it } from 'vitest';
import {
  evaluateAtmosphericFog,
  evaluateSkyHorizonFog,
  SCENE_UNIFORM_BYTES,
  SCENE_UNIFORM_FLOATS,
} from './index.js';
import {
  PBR_WGSL,
  PBR_UNTEXTURED_WGSL,
  PBR_SKINNED_WGSL,
  SKY_WGSL,
} from './renderer/shaders.js';

describe('Analytical Height-Attenuated Atmospheric Fog & Henyey-Greenstein Sun Scattering (v2.4.46)', () => {
  it('wires fogHeightParams into SceneUniforms and applyAtmosphericFog across all PBR shaders', () => {
    expect(SCENE_UNIFORM_FLOATS).toBe(112);
    expect(SCENE_UNIFORM_BYTES).toBe(448);
    expect(SCENE_UNIFORM_BYTES % 16).toBe(0);

    for (const src of [PBR_WGSL, PBR_UNTEXTURED_WGSL, PBR_SKINNED_WGSL]) {
      expect(src).toContain('fogHeightParams: vec4<f32>');
      expect(src).toContain('fn applyAtmosphericFog(');
      expect(src).toContain('applyAtmosphericFog(albedoIn + emissiveIn, worldPos)');
    }
  });

  it('preserves legacy squared-exponential fog when heightFalloff == 0 and respects fogMaxOpacity', () => {
    const res = evaluateAtmosphericFog({
      baseColor: [1, 0, 0],
      worldPos: [0, 0, -50],
      cameraPos: [0, 0, 0],
      fogColor: [0.1, 0.2, 0.4],
      fogDensity: 0.04,
      fogHeightFalloff: 0,
      fogAnisotropy: 0,
    });
    const expectedFactor = Math.min(0.85, 1 - Math.exp(-(50 * 50 * 0.04 * 0.04)));
    expect(res.factor).toBeCloseTo(expectedFactor, 6);
    expect(res.inScatterWeight).toBe(0);

    // Custom fogMaxOpacity = 1.0 permits full whiteout at extreme range
    const dense = evaluateAtmosphericFog({
      baseColor: [1, 0, 0],
      worldPos: [0, 0, -500],
      cameraPos: [0, 0, 0],
      fogColor: [0.6, 0.7, 0.8],
      fogDensity: 0.1,
      fogMaxOpacity: 1.0,
    });
    expect(dense.factor).toBeGreaterThan(0.999);
    expect(dense.blended[0]).toBeCloseTo(0.6, 3);
  });

  it('thins analytical height fog smoothly with altitude and stays continuous across horizontal rays (dy = 0)', () => {
    // Low-elevation ray at y = 0 vs high-elevation ray at y = 40 (same distance = 60)
    const low = evaluateAtmosphericFog({
      baseColor: [0.2, 0.2, 0.2],
      worldPos: [0, 0, -60],
      cameraPos: [0, 0, 0],
      fogColor: [0.3, 0.4, 0.5],
      fogDensity: 0.04,
      fogHeightFalloff: 0.08,
      fogBaseHeight: 0,
      fogMaxOpacity: 1.0,
    });
    const high = evaluateAtmosphericFog({
      baseColor: [0.2, 0.2, 0.2],
      worldPos: [0, 40, -60],
      cameraPos: [0, 40, 0],
      fogColor: [0.3, 0.4, 0.5],
      fogDensity: 0.04,
      fogHeightFalloff: 0.08,
      fogBaseHeight: 0,
      fogMaxOpacity: 1.0,
    });
    expect(low.factor).toBeGreaterThan(high.factor * 4);

    // Continuity across the Taylor threshold |dh| = 1e-4 around dy = 0
    const epsBelow = evaluateAtmosphericFog({
      baseColor: [0, 0, 0],
      worldPos: [0, 10 - 0.0005, -50],
      cameraPos: [0, 10, 0],
      fogColor: [0.5, 0.5, 0.5],
      fogDensity: 0.03,
      fogHeightFalloff: 0.1,
      fogMaxOpacity: 1.0,
    });
    const exactFlat = evaluateAtmosphericFog({
      baseColor: [0, 0, 0],
      worldPos: [0, 10, -50],
      cameraPos: [0, 10, 0],
      fogColor: [0.5, 0.5, 0.5],
      fogDensity: 0.03,
      fogHeightFalloff: 0.1,
      fogMaxOpacity: 1.0,
    });
    const epsAbove = evaluateAtmosphericFog({
      baseColor: [0, 0, 0],
      worldPos: [0, 10 + 0.002, -50],
      cameraPos: [0, 10, 0],
      fogColor: [0.5, 0.5, 0.5],
      fogDensity: 0.03,
      fogHeightFalloff: 0.1,
      fogMaxOpacity: 1.0,
    });
    expect(Math.abs(epsBelow.factor - exactFlat.factor)).toBeLessThan(1e-4);
    expect(Math.abs(epsAbove.factor - exactFlat.factor)).toBeLessThan(1e-4);
  });

  it('adds warm forward Henyey-Greenstein sun in-scattering toward the sun without brightening anti-solar views', () => {
    // Directional light shines toward -Z => sun is located toward +Z ([0, 0, 1])
    const towardSun = evaluateAtmosphericFog({
      baseColor: [0.1, 0.1, 0.1],
      worldPos: [0, 2, 80],
      cameraPos: [0, 2, 0],
      fogColor: [0.15, 0.22, 0.35],
      fogDensity: 0.025,
      fogHeightFalloff: 0.02,
      fogAnisotropy: 0.72,
      dirLightDir: [0, -0.05, -1],
      dirLightColor: [2.2, 1.4, 0.7],
    });
    const awayFromSun = evaluateAtmosphericFog({
      baseColor: [0.1, 0.1, 0.1],
      worldPos: [0, 2, -80],
      cameraPos: [0, 2, 0],
      fogColor: [0.15, 0.22, 0.35],
      fogDensity: 0.025,
      fogHeightFalloff: 0.02,
      fogAnisotropy: 0.72,
      dirLightDir: [0, -0.05, -1],
      dirLightColor: [2.2, 1.4, 0.7],
    });

    expect(towardSun.inScatterWeight).toBeGreaterThan(0.3);
    expect(awayFromSun.inScatterWeight).toBeLessThan(0.01);
    expect(towardSun.fogColor[0]).toBeGreaterThan(awayFromSun.fogColor[0] + 0.3);
    expect(towardSun.blended[0]).toBeGreaterThan(awayFromSun.blended[0] + 0.15);

    // Non-finite inputs never produce NaN
    const safe = evaluateAtmosphericFog({
      baseColor: [0.3, 0.4, 0.5],
      worldPos: [0, 0, -20],
      cameraPos: [0, 0, 0],
      fogColor: [0.2, 0.2, 0.2],
      fogDensity: 0.03,
      fogHeightFalloff: Number.NaN,
      fogBaseHeight: Number.POSITIVE_INFINITY,
      fogAnisotropy: Number.NaN,
      fogMaxOpacity: Number.NaN,
    });
    expect(Number.isFinite(safe.factor)).toBe(true);
    expect(safe.blended.every(Number.isFinite)).toBe(true);
  });

  it('blends SKY_WGSL horizon rays seamlessly into height fog while keeping overhead zenith clear (v2.4.48)', () => {
    expect(SKY_WGSL).toContain('fn applySkyHorizonFog(');
    expect(SKY_WGSL).toContain('return applySkyHorizonFog(hdrSky, dir);');
    expect(SKY_WGSL).toContain('return applySkyHorizonFog(color, dir);');

    const horizon = evaluateSkyHorizonFog({
      baseSky: [0.05, 0.08, 0.14],
      rayDir: [0, 0.01, -1],
      cameraY: 2.0,
      fogColor: [0.25, 0.7, 0.9],
      fogDensity: 0.06,
      fogHeightFalloff: 0.2,
      fogBaseHeight: 0,
      fogAnisotropy: 0.65,
      fogMaxOpacity: 0.95,
      dirLightDir: [0, -0.05, 1],
      dirLightColor: [2.0, 1.3, 0.7],
    });
    const zenith = evaluateSkyHorizonFog({
      baseSky: [0.05, 0.08, 0.14],
      rayDir: [0, 0.95, -0.31],
      cameraY: 2.0,
      fogColor: [0.25, 0.7, 0.9],
      fogDensity: 0.06,
      fogHeightFalloff: 0.2,
      fogBaseHeight: 0,
      fogAnisotropy: 0.65,
      fogMaxOpacity: 0.95,
      dirLightDir: [0, -0.05, 1],
      dirLightColor: [2.0, 1.3, 0.7],
    });

    expect(horizon.factor).toBeGreaterThan(0.9);
    expect(horizon.factor).toBeGreaterThan(zenith.factor * 3);
    expect(horizon.inScatterWeight).toBeGreaterThan(0.25);
    expect(horizon.blended[0]).toBeGreaterThan(zenith.blended[0] + 0.35);

    // Zero fog density leaves sky radiance untouched
    const clear = evaluateSkyHorizonFog({
      baseSky: [0.1, 0.2, 0.3],
      rayDir: [0, 0, -1],
      cameraY: 0,
      fogColor: [1, 1, 1],
      fogDensity: 0,
    });
    expect(clear.factor).toBe(0);
    expect(clear.blended).toEqual([0.1, 0.2, 0.3]);
  });
});
