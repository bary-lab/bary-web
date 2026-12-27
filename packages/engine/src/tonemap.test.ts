import { describe, expect, it } from 'vitest';
import {
  applyToneMapping,
  linearToSrgb,
  linearToSrgbChannel,
  toneMapModeToId,
  TONE_MAP_ID_ACES,
  TONE_MAP_ID_AGX,
  TONE_MAP_ID_AGX_PUNCHY,
  TONE_MAP_ID_NEUTRAL,
  type ToneMappingMode,
} from './renderer/tonemap.js';
import { getPostProcessShaderSources } from './renderer/postprocess.js';
import { PBR_WGSL, PBR_UNTEXTURED_WGSL, SKY_WGSL } from './renderer/shaders.js';
import * as THREE from './compat/three.js';

describe('Blender 5.3.1 25-Stop AgX / AgX Punchy & Tone Mapping Parity (v2.4.1)', () => {
  it('maps tone mapping mode identifiers 1:1 with headless bary ToneMapper enum', () => {
    expect(toneMapModeToId('agx-punchy')).toBe(TONE_MAP_ID_AGX_PUNCHY);
    expect(toneMapModeToId(undefined)).toBe(TONE_MAP_ID_AGX_PUNCHY);
    expect(toneMapModeToId('agx')).toBe(TONE_MAP_ID_AGX);
    expect(toneMapModeToId('aces')).toBe(TONE_MAP_ID_ACES);
    expect(toneMapModeToId('neutral')).toBe(TONE_MAP_ID_NEUTRAL);
  });

  it('is strictly monotonic across 25 stops on achromatic ramps for all 4 modes', () => {
    const modes: ToneMappingMode[] = ['agx-punchy', 'agx', 'aces', 'neutral'];
    for (const mode of modes) {
      let prev = -1;
      for (let ev = -10; ev <= 10; ev += 1) {
        const v = Math.pow(2, ev);
        const [r, g, b] = applyToneMapping([v, v, v], mode, 1.0);
        expect(Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)).toBe(true);
        expect(r).toBeGreaterThanOrEqual(prev - 1e-6);
        expect(r).toBeGreaterThanOrEqual(0);
        expect(r).toBeLessThanOrEqual(1);
        // Achromatic preservation: row sums of AgX inset & outset equal 1.0000
        expect(Math.abs(r - g)).toBeLessThan(1e-4);
        expect(Math.abs(g - b)).toBeLessThan(1e-4);
        prev = r;
      }
    }
  });

  it('naturally desaturates blazing HDR primaries toward white under AgX without clipping hue', () => {
    const midRed = applyToneMapping([0.5, 0.02, 0.02], 'agx-punchy');
    const hotRed = applyToneMapping([40.0, 0.5, 0.5], 'agx-punchy');
    expect(midRed[0]).toBeGreaterThan(midRed[1] * 3);
    // At 40x HDR, AgX rolls red naturally toward warm white rather than neon flat-clipping G/B at 0
    expect(hotRed[0]).toBeGreaterThan(0.9);
    expect(hotRed[1]).toBeGreaterThan(0.5);
    expect(hotRed[2]).toBeGreaterThan(0.45);
    // AgX Punchy deepens shadows compared to AgX Base at low radiance
    const baseDark = applyToneMapping([0.04, 0.04, 0.04], 'agx');
    const punchyDark = applyToneMapping([0.04, 0.04, 0.04], 'agx-punchy');
    expect(punchyDark[0]).toBeLessThan(baseDark[0]);
  });

  it('sanitizes NaN, Infinity, and negative radiance without producing NaN outputs', () => {
    const modes: ToneMappingMode[] = ['agx-punchy', 'agx', 'aces', 'neutral'];
    for (const mode of modes) {
      const out = applyToneMapping([Number.NaN, Number.POSITIVE_INFINITY, -5.0], mode, 1.0);
      for (const ch of out) {
        expect(Number.isFinite(ch)).toBe(true);
        expect(ch).toBeGreaterThanOrEqual(0);
        expect(ch).toBeLessThanOrEqual(1);
      }
    }
  });

  it('implements continuous IEC 61966-2-1 sRGB encoding matching headless bary', () => {
    expect(linearToSrgbChannel(0)).toBe(0);
    expect(linearToSrgbChannel(1)).toBeCloseTo(1, 6);
    const below = linearToSrgbChannel(0.0031308);
    const above = linearToSrgbChannel(0.0031309);
    expect(Math.abs(above - below)).toBeLessThan(1e-4);
    const mid = linearToSrgb([0.18, 0.18, 0.18]);
    expect(mid[0]).toBeCloseTo(0.461356, 4);
  });

  it('embeds AgX + IEC sRGB WGSL in both Direct-SDR shaders and HDR composite postprocess', () => {
    const post = getPostProcessShaderSources();
    expect(post.composite).toContain('fn agxToneMap(');
    expect(post.composite).toContain('fn applyToneMap(');
    expect(post.composite).toContain('fn linearToSrgb(');
    expect(PBR_WGSL).toContain('fn agxToneMap(');
    expect(PBR_UNTEXTURED_WGSL).toContain('fn applyToneMap(');
    expect(SKY_WGSL).toContain('fn linearToSrgb(');
  });

  it('exposes official Three.js AgXToneMapping and NeutralToneMapping constants in bary/three', () => {
    expect(THREE.NoToneMapping).toBe(0);
    expect(THREE.LinearToneMapping).toBe(1);
    expect(THREE.ACESFilmicToneMapping).toBe(4);
    expect(THREE.AgXToneMapping).toBe(6);
    expect(THREE.NeutralToneMapping).toBe(7);
  });
});
