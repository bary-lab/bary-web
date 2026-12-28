import { describe, expect, it } from 'vitest';
import {
  evaluateSsrHit,
  evaluateSsrSurfaceWeight,
  getPostProcessShaderSources,
  ssrSurfaceModeToId,
} from './renderer/postprocess.js';

describe('Projection-agnostic binary-refined SSR (v2.4.42)', () => {
  it('maps ssrSurfaceMode strings cleanly to WGSL integer IDs', () => {
    expect(ssrSurfaceModeToId()).toBe(0);
    expect(ssrSurfaceModeToId('wet-asphalt')).toBe(0);
    expect(ssrSurfaceModeToId('studio-floor')).toBe(1);
    expect(ssrSurfaceModeToId('all-surfaces')).toBe(2);
  });

  it('distinguishes wet-asphalt, studio-floor, and all-surfaces eligibility masks', () => {
    // Dark horizontal floor passes wet-asphalt and studio-floor
    expect(evaluateSsrSurfaceWeight(1.0, 0.04, 0.8, 'wet-asphalt')).toBeCloseTo(0.8, 5);
    // Bright white Carrara marble floor is rejected by wet-asphalt but fully enabled in studio-floor
    expect(evaluateSsrSurfaceWeight(1.0, 0.85, 0.8, 'wet-asphalt')).toBe(0);
    expect(evaluateSsrSurfaceWeight(1.0, 0.85, 0.8, 'studio-floor')).toBeCloseTo(0.8, 5);
    // Vertical glossy car door / chrome panel (N.y = 0) only reflects in all-surfaces mode
    expect(evaluateSsrSurfaceWeight(0.0, 0.04, 0.8, 'wet-asphalt')).toBe(0);
    expect(evaluateSsrSurfaceWeight(0.0, 0.04, 0.8, 'studio-floor')).toBe(0);
    expect(evaluateSsrSurfaceWeight(0.0, 0.85, 0.8, 'all-surfaces')).toBeCloseTo(0.8, 5);
    // Non-finite or non-positive intensity never produces NaN
    expect(evaluateSsrSurfaceWeight(Number.NaN, 0.1, 0.8, 'studio-floor')).toBe(0);
    expect(evaluateSsrSurfaceWeight(1.0, 0.1, 0.0, 'all-surfaces')).toBe(0);
  });

  it('evaluates world-space thickness hits identically across perspective and orthographic depths', () => {
    // Perspective near/mid/far NDC depths + linear orthographic NDC depth with same world separation
    expect(evaluateSsrHit(0.952, 0.950, 0.12, 0.35)).toBe(true);
    expect(evaluateSsrHit(0.452, 0.450, 0.12, 0.35)).toBe(true);
    // Foreground surface in front of ray -> miss
    expect(evaluateSsrHit(0.448, 0.450, 0.12, 0.35)).toBe(false);
    // Sky background -> miss
    expect(evaluateSsrHit(0.9999, 0.9998, 0.12, 0.35)).toBe(false);
    // Self-hit below 4 mm bias or far behind thickness slab -> miss
    expect(evaluateSsrHit(0.501, 0.500, 0.002, 0.35)).toBe(false);
    expect(evaluateSsrHit(0.501, 0.500, 0.80, 0.35)).toBe(false);
    expect(evaluateSsrHit(Number.NaN, 0.5, 0.12, 0.35)).toBe(false);
  });

  it('emits silhouette-safe normal reconstruction, IGN jitter, binary search refinement, and 208B AtmosUniforms in both single & MSAA shaders', () => {
    const shaders = getPostProcessShaderSources();
    for (const src of [shaders.atmosSsrSingle, shaders.atmosSsrMsaa]) {
      expect(src).toContain('ssrParams: vec4<f32>');
      expect(src).toContain('let ssrMode = u32(a.ssrParams.x + 0.5);');
      expect(src).toContain('let reflDir = normalize(reflect(V, reflN));');
      expect(src).toContain('for (var bi = 0; bi < 4; bi = bi + 1)');
      expect(src).toContain('let sep = length(marchPos - sceneWp);');
    }
  });
});
