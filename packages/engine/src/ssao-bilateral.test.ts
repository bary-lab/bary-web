import { describe, expect, it } from 'vitest';
import { computeBilateralDepthWeight, getPostProcessShaderSources } from './index.js';

describe('Tangent-Plane 12-Tap Horizon SSAO & 3x3 Joint Bilateral Depth Filter (v2.4.19)', () => {
  it('preserves smooth interior surfaces while rejecting foreground/background silhouette depth jumps', () => {
    // Identical depth -> full weight 1.0
    expect(computeBilateralDepthWeight(5.0, 5.0)).toBeCloseTo(1.0, 6);
    // Gentle slope on same surface (0.04 m apart at 5 m distance) -> strong weight > 0.8
    expect(computeBilateralDepthWeight(5.0, 5.04)).toBeGreaterThan(0.8);
    // Sharp silhouette discontinuity (foreground 5 m vs background 40 m) -> practically zero (< 1e-6)
    expect(computeBilateralDepthWeight(5.0, 40.0)).toBeLessThan(1e-6);
    // Near-field object edge (1.2 m vs 3.0 m) -> strongly rejected (< 1e-4)
    expect(computeBilateralDepthWeight(1.2, 3.0)).toBeLessThan(1e-4);
    // Non-finite guard
    expect(computeBilateralDepthWeight(Number.NaN, 5.0)).toBe(0.0);
  });

  it('embeds 12-tap golden-angle tangent-plane SSAO and 3x3 depth-aware bilateral blur across all post-process WGSL', () => {
    const shaders = getPostProcessShaderSources();
    for (const key of ['ssaoSingle', 'ssaoMsaa'] as const) {
      const src = shaders[key];
      expect(src).toContain('const TAPS: i32 = 12;');
      expect(src).toContain('2.39996323'); // Golden-angle spiral
      expect(src).toContain('let zPlane = z0 + dzdx * ox + dzdy * oy;');
      expect(src).toContain('return vec4<f32>(ao, z0, 0.0, 1.0);');
    }
    expect(shaders.blur).toContain('let center = textureLoad(srcTex, pix, 0);');
    expect(shaders.blur).toContain('exp(-abs(s.g - z0) * invSigma)');
  });
});
