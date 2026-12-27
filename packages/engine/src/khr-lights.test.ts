import { describe, expect, it } from 'vitest';
import {
  KHR_LUMENS_PER_WATT,
  LightRig,
  POINT_LIGHT_STRIDE_BYTES,
  WasmWorld,
  khrPunctualToRadiometric,
  loadBaryWasm,
} from './index.js';
import { PBR_WGSL } from './renderer/shaders.js';
import { SpotLight } from './compat/three.js';

function buildMinimalGlb(jsonObj: unknown): Uint8Array {
  const jsonStr = JSON.stringify(jsonObj);
  const rawJson = new TextEncoder().encode(jsonStr);
  const padLen = (4 - (rawJson.length % 4)) % 4;
  const jsonChunk = new Uint8Array(rawJson.length + padLen);
  jsonChunk.set(rawJson);
  for (let i = rawJson.length; i < jsonChunk.length; i++) jsonChunk[i] = 0x20;

  const totalLen = 12 + 8 + jsonChunk.length;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonChunk.length, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonChunk, 20);
  return out;
}

describe('KHR_lights_punctual & Native WebGPU SpotLight (v2.4.5)', () => {
  it('parses directional, point, and spot KHR_lights_punctual through compiled Rust WASM', async () => {
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 64);

    const glb = buildMinimalGlb({
      asset: { version: '2.0' },
      extensionsUsed: ['KHR_lights_punctual'],
      extensions: {
        KHR_lights_punctual: {
          lights: [
            { name: 'Sun', type: 'directional', color: [1.0, 0.96, 0.88], intensity: 3415.0 },
            { name: 'Bulb', type: 'point', color: [1.0, 0.7, 0.3], intensity: 5435.14, range: 22.0 },
            {
              name: 'HeroSpot',
              type: 'spot',
              color: [0.2, 0.8, 1.0],
              intensity: 13660.0,
              range: 40.0,
              spot: { innerConeAngle: 0.2, outerConeAngle: 0.6 },
            },
          ],
        },
      },
      nodes: [
        { rotation: [-0.3826834, 0, 0, 0.9238795], extensions: { KHR_lights_punctual: { light: 0 } } },
        { translation: [3, 4, 5], extensions: { KHR_lights_punctual: { light: 1 } } },
        { translation: [-2, 6, 1], extensions: { KHR_lights_punctual: { light: 2 } } },
      ],
      scenes: [{ nodes: [0, 1, 2] }],
      scene: 0,
    });

    const parsed = world.parseGLB(glb, true);
    expect(parsed.lights).toHaveLength(3);
    expect(parsed.lights[0].kind).toBe('directional');
    expect(parsed.lights[0].intensity).toBeCloseTo(3415.0, 1);
    expect(parsed.lights[1].kind).toBe('point');
    expect(parsed.lights[1].range).toBeCloseTo(22.0, 4);
    expect(parsed.lights[2].kind).toBe('spot');
    expect(parsed.lights[2].innerConeAngle).toBeCloseTo(0.2, 4);
    expect(parsed.lights[2].outerConeAngle).toBeCloseTo(0.6, 4);
    expect(parsed.nodes[0].lightIndex).toBe(0);
    expect(parsed.nodes[1].lightIndex).toBe(1);
    expect(parsed.nodes[2].lightIndex).toBe(2);

    // Verify CIE 1979 683 lm/W physical conversion matches Blender 5.3.1 & bary v2.5.4+
    expect(KHR_LUMENS_PER_WATT).toBe(683.0);
    expect(khrPunctualToRadiometric(3415.0)).toBeCloseTo(5.0, 4); // 5 W/m² Sun -> 3415 lx
    expect(khrPunctualToRadiometric(5435.141)).toBeCloseTo(100.0 / (4 * Math.PI), 3); // 100 W Point
    expect(khrPunctualToRadiometric(-10)).toBe(0);
    expect(khrPunctualToRadiometric(Number.NaN)).toBe(0);

    world.dispose();
  });

  it('packs 64-byte PointLightGPU entries accurately for both Point and Spot lights', () => {
    expect(POINT_LIGHT_STRIDE_BYTES).toBe(64);
    const rig = new LightRig();
    rig.addPointLight({
      position: [1, 2, 3],
      color: [1, 0.5, 0.25],
      intensity: 10,
      range: 25,
    });
    rig.addSpotLight({
      position: [0, 8, 0],
      direction: [0, -2, 0],
      color: [0.2, 0.8, 1.0],
      intensity: 20,
      range: 40,
      innerConeAngle: 0.25,
      outerConeAngle: 0.55,
    });

    const packed = rig.packPointLights();
    // Light 0: point (kind == 0)
    expect(packed[0]).toBe(1);
    expect(packed[3]).toBe(25);
    expect(packed[7]).toBe(10);
    expect(packed[13]).toBe(0);

    // Light 1: spot (offset 16 floats, kind == 1, normalized dir [0, -1, 0])
    expect(packed[16 + 1]).toBe(8);
    expect(packed[16 + 3]).toBe(40);
    expect(packed[16 + 7]).toBe(20);
    expect(packed[16 + 8]).toBeCloseTo(0, 5);
    expect(packed[16 + 9]).toBeCloseTo(-1, 5);
    expect(packed[16 + 10]).toBeCloseTo(0, 5);
    expect(packed[16 + 11]).toBeCloseTo(Math.cos(0.25), 5);
    expect(packed[16 + 12]).toBeCloseTo(Math.cos(0.55), 5);
    expect(packed[16 + 13]).toBe(1);
  });

  it('embeds Khronos spot cone attenuation in WGSL shaders and exposes bary/three SpotLight', () => {
    expect(PBR_WGSL).toContain('dirInner: vec4<f32>');
    expect(PBR_WGSL).toContain('spotParams: vec4<f32>');
    expect(PBR_WGSL).toContain('pl.spotParams.y > 0.5');

    const spot = new SpotLight(0x00ccff, 12, 50, Math.PI / 4, 0.35);
    spot.position.set(0, 10, 4);
    spot.target.position.set(0, 0, 0);
    expect(spot.intensity).toBe(12);
    expect(spot.distance).toBe(50);
    expect(spot.angle).toBeCloseTo(Math.PI / 4, 5);
    expect(spot.penumbra).toBeCloseTo(0.35, 5);
  });
});
