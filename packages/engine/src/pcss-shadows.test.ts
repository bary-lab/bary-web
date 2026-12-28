import { describe, expect, it } from 'vitest';
import { LightRig, computePcssPenumbraTexels } from './scene/lights.js';
import {
  PBR_SKINNED_WGSL,
  PBR_UNTEXTURED_WGSL,
  PBR_WGSL,
  SHADOW_SKINNED_MASK_WGSL,
  SHADOW_STATIC_MASK_WGSL,
} from './renderer/shaders.js';
import * as THREE from './compat/three.js';

describe('Contact-Hardening PCSS Soft Shadows (v2.4.12)', () => {
  it('hardens shadows tightly at contact points and expands penumbra smoothly with blocker distance', () => {
    const contact = computePcssPenumbraTexels(0.5, 0.5, 1.0);
    const nearBlocker = computePcssPenumbraTexels(0.51, 0.5, 1.0);
    const farBlocker = computePcssPenumbraTexels(0.56, 0.5, 1.0);
    const veryFar = computePcssPenumbraTexels(0.95, 0.5, 1.0);

    expect(contact).toBeCloseTo(0.85, 5);
    expect(nearBlocker).toBeGreaterThan(contact);
    expect(farBlocker).toBeGreaterThan(nearBlocker * 2.5);
    expect(veryFar).toBeCloseTo(11.0, 5);

    // Higher softness scales penumbra & cap; zero softness locks to razor-sharp 0.85 texels
    expect(computePcssPenumbraTexels(0.54, 0.5, 2.0)).toBeGreaterThan(
      computePcssPenumbraTexels(0.54, 0.5, 1.0),
    );
    expect(computePcssPenumbraTexels(0.9, 0.5, 0.0)).toBeCloseTo(0.85, 5);
    expect(computePcssPenumbraTexels(Number.NaN, 0.5, 1.0)).toBeCloseTo(0.85, 5);
  });

  it('defaults LightRig.directional.shadowSoftness and bary/three DirectionalLight.shadow.radius to 1.0', () => {
    const rig = new LightRig();
    expect(rig.directional.shadowSoftness).toBe(1.0);
    rig.setDirectionalLight({ shadowSoftness: 2.25 });
    expect(rig.directional.shadowSoftness).toBeCloseTo(2.25, 5);

    const sun = new THREE.DirectionalLight(0xffffff, 2.5);
    expect(sun.shadow.radius).toBe(1.0);
    sun.shadow.radius = 2.5;
    expect(sun.shadow.radius).toBe(2.5);
  });

  it('embeds 8-tap blocker search PCSS in strict uniform control flow across all WebGPU PBR shaders', () => {
    for (const src of [PBR_UNTEXTURED_WGSL, PBR_WGSL, PBR_SKINNED_WGSL]) {
      expect(src).toContain('let shadowEnabled = step(0.001, scene.dirLightDir.w);');
      expect(src).toContain('textureDimensions(shadowMap)');
      expect(src).toContain('textureLoad(shadowMap, bCoord, 0)');
      expect(src).toContain('let penumbraTexels = clamp(0.85 + receiverDelta * 135.0 * softness');
      expect(src).toContain('let pcss = select(1.0, sum / 12.0, blockerCount > 0.5);');

      // Verify strict WebGPU uniform control flow inside sampleShadowVogel12:
      // no early return prior to textureSampleCompare!
      const fnStart = src.indexOf('fn sampleShadowVogel12(');
      const fnEnd = src.indexOf('fn puddleNoise(', fnStart);
      expect(fnStart).toBeGreaterThan(-1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = src.slice(fnStart, fnEnd);
      const firstSample = fnBody.indexOf('textureSampleCompare(');
      const firstReturn = fnBody.indexOf('return ');
      expect(firstSample).toBeGreaterThan(-1);
      expect(firstReturn).toBeGreaterThan(firstSample);
    }
  });

  it('embeds uniform-control-flow ALPHA_MASK cutout shadow shaders for both static and skinned meshes (v2.4.68)', () => {
    for (const src of [SHADOW_STATIC_MASK_WGSL, SHADOW_SKINNED_MASK_WGSL]) {
      expect(src).toContain('fn vs_shadow_mask(');
      expect(src).toContain('fn fs_shadow_mask(');
      expect(src).toContain('textureSample(baseColorTex, linearSampler, in.uv0)');
      expect(src).toContain('if (alpha < mat.extra.x)');
      expect(src).toContain('discard;');

      // Strict WebGPU uniform control flow: textureSample MUST occur before any branching/discard!
      const fsStart = src.indexOf('fn fs_shadow_mask(');
      const fsBody = src.slice(fsStart);
      const samplePos = fsBody.indexOf('textureSample(');
      const ifPos = fsBody.indexOf('if (');
      const discardPos = fsBody.indexOf('discard;');
      expect(samplePos).toBeGreaterThan(-1);
      expect(ifPos).toBeGreaterThan(samplePos);
      expect(discardPos).toBeGreaterThan(ifPos);
    }
  });
});
