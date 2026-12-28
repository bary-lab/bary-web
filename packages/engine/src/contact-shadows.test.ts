import { describe, expect, it } from 'vitest';
import {
  evaluateContactShadowHit,
  getPostProcessShaderSources,
} from './index.js';

describe('Projection-Agnostic Screen-Space Contact Shadows (v2.4.41)', () => {
  it('detects valid micro-occluders while rejecting sky, self-shadowing & far background slabs', () => {
    // Valid contact hit: ray strictly behind visible surface (ndcZ > sceneD) and world separation inside [bias, maxThick]
    expect(evaluateContactShadowHit(0.62, 0.60, 0.08, 0.35)).toBe(true);
    // Rejects rays in front of the visible surface (unoccluded)
    expect(evaluateContactShadowHit(0.58, 0.60, 0.08, 0.35)).toBe(false);
    // Rejects sky background depth (>= 0.9998)
    expect(evaluateContactShadowHit(0.9999, 0.9999, 0.08, 0.35)).toBe(false);
    // Rejects sub-bias self-intersection (prevents surface acne)
    expect(evaluateContactShadowHit(0.61, 0.60, 0.004, 0.35, 0.012)).toBe(false);
    // Rejects thick/distant background separation (prevents false halos behind foreground silhouettes)
    expect(evaluateContactShadowHit(0.65, 0.60, 1.5, 0.35)).toBe(false);
    // Non-finite guard
    expect(evaluateContactShadowHit(Number.NaN, 0.5, 0.05, 0.35)).toBe(false);
  });

  it('wires projection-agnostic 8-step contact raymarch into atmosTex.a and composites via optics.w', () => {
    const shaders = getPostProcessShaderSources();
    for (const key of ['atmosSsrSingle', 'atmosSsrMsaa'] as const) {
      const src = shaders[key];
      expect(src).toContain('contactParams: vec4<f32>');
      expect(src).toContain('let contactLen = a.contactParams.w;');
      expect(src).toContain('let sceneWp = reconstructWorldPos(suv, sceneD);');
      expect(src).toContain('let sep = length(samplePos - sceneWp);');
      expect(src).toContain('return vec4<f32>(outRgb, contactVis);');
    }
    expect(shaders.composite).toContain('let atmosSample = textureSampleLevel(atmosTex, linSamp, uv, 0.0);');
    expect(shaders.composite).toContain('let contactVis = mix(1.0, atmosSample.a, u.optics.w);');
  });
});
