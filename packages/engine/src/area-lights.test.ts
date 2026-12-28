import { describe, expect, it } from 'vitest';
import {
  BARY_SCENE_IR_SCHEMA,
  BARY_SCENE_IR_VERSION,
  LightRig,
  POINT_LIGHT_STRIDE_BYTES,
  computeAreaLightRollRad,
  evaluateAreaLightIrradiance,
  parseSceneIR,
  reconstructAreaLightBasis,
} from './index.js';
import { PBR_SKINNED_WGSL, PBR_UNTEXTURED_WGSL, PBR_WGSL } from './renderer/shaders.js';
import { RectAreaLight, Vector3 } from './compat/three.js';

describe('Physical Studio Area Lights — RectArea & DiskArea (v2.4.28)', () => {
  it('packs RectArea (kind=2) and DiskArea (kind=3) cleanly into the existing 64-byte PointLightGPU stride', () => {
    expect(POINT_LIGHT_STRIDE_BYTES).toBe(64);
    const rig = new LightRig();
    rig.addRectAreaLight({
      position: [0, 3, 2],
      direction: [0, -1, -1],
      color: [1.0, 0.96, 0.90],
      intensity: 12.0,
      width: 2.4,
      height: 1.2,
      range: 45,
      up: [1, 0, 0],
      spreadDeg: 90,
    });
    rig.addDiskAreaLight({
      position: [-2, 2.5, 1],
      direction: [1, -1, 0],
      color: [0.85, 0.92, 1.0],
      intensity: 9.5,
      diameter: 1.6,
      range: 35,
      spreadDeg: 180,
    });

    const packed = rig.packPointLights();
    // RectArea at slot 0
    expect(packed[0]).toBe(0);
    expect(packed[1]).toBe(3);
    expect(packed[2]).toBe(2);
    expect(packed[3]).toBe(45);
    expect(packed[7]).toBe(12.0);
    expect(packed[11]).toBeCloseTo(1.2, 5); // halfWidth
    expect(packed[12]).toBeCloseTo(0.6, 5); // halfHeight
    expect(packed[13]).toBe(2.0); // kind = rectArea
    expect(packed[14]).toBeCloseTo(Math.cos((45 * Math.PI) / 180), 5); // cos(halfSpread)
    expect(Math.abs(packed[15])).toBeGreaterThan(0.1); // non-zero roll from rotated up hint

    // DiskArea at slot 1 (offset 16 floats)
    expect(packed[16 + 3]).toBe(35);
    expect(packed[16 + 7]).toBe(9.5);
    expect(packed[16 + 11]).toBeCloseTo(0.8, 5); // radius
    expect(packed[16 + 12]).toBeCloseTo(0.8, 5); // radius
    expect(packed[16 + 13]).toBe(3.0); // kind = diskArea
    expect(packed[16 + 14]).toBeCloseTo(0.0, 5); // cos(90 deg) = 0
  });

  it('reconstructs exact orthonormal (U, V, N) frames from signed rollRad and rejects back-side bleeding', () => {
    const dir: [number, number, number] = [0, 0, -1];
    const upHint: [number, number, number] = [1, 1, 0];
    const roll = computeAreaLightRollRad(dir, upHint);
    const { u, v, n } = reconstructAreaLightBasis(dir, roll);

    // Orthonormality checks
    expect(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]).toBeCloseTo(0, 5);
    expect(u[0] * n[0] + u[1] * n[1] + u[2] * n[2]).toBeCloseTo(0, 5);
    expect(v[0] * n[0] + v[1] * n[1] + v[2] * n[2]).toBeCloseTo(0, 5);
    expect(Math.hypot(u[0], u[1], u[2])).toBeCloseTo(1, 5);
    expect(Math.hypot(v[0], v[1], v[2])).toBeCloseTo(1, 5);

    // Front side receives bounded positive solid-angle irradiance; back side receives strictly 0
    const front = evaluateAreaLightIrradiance('rectArea', [0, 0, 0], [0, 0, 2], [0, 0, -1], 1.6, 1.2, 180, 60);
    const back = evaluateAreaLightIrradiance('rectArea', [0, 0, 4], [0, 0, 2], [0, 0, -1], 1.6, 1.2, 180, 60);
    const close = evaluateAreaLightIrradiance('rectArea', [0, 0, 1.98], [0, 0, 2], [0, 0, -1], 1.6, 1.2, 180, 60);
    const disk = evaluateAreaLightIrradiance('diskArea', [0, 0, 0], [0, 0, 2], [0, 0, -1], 1.4, 1.4, 180, 60);
    const gridded = evaluateAreaLightIrradiance('rectArea', [4, 0, 0], [0, 0, 2], [0, 0, -1], 1.6, 1.2, 40, 60);
    const ungridded = evaluateAreaLightIrradiance('rectArea', [4, 0, 0], [0, 0, 2], [0, 0, -1], 1.6, 1.2, 180, 60);

    expect(front.frontFacing).toBe(true);
    expect(front.solidAngle).toBeGreaterThan(0.2);
    expect(back.frontFacing).toBe(false);
    expect(back.solidAngle).toBe(0);
    // Bounded Frostbite contact limit (<= PI)
    expect(close.solidAngle).toBeLessThanOrEqual(Math.PI + 1e-4);
    expect(close.solidAngle).toBeGreaterThan(front.solidAngle);
    expect(disk.solidAngle).toBeGreaterThan(0.15);
    // Gridded softbox narrows off-axis beam sharply
    expect(gridded.solidAngle).toBeLessThan(ungridded.solidAngle);
  });

  it('embeds evaluateAreaLight across all 3 WebGPU PBR shaders, validates IR area lights, and exposes bary/three RectAreaLight', () => {
    for (const wgsl of [PBR_WGSL, PBR_SKINNED_WGSL, PBR_UNTEXTURED_WGSL]) {
      expect(wgsl).toContain('fn evaluateAreaLight(');
      expect(wgsl).toContain('pl.spotParams.y > 1.5');
    }

    const parsed = parseSceneIR({
      schema: BARY_SCENE_IR_SCHEMA,
      version: BARY_SCENE_IR_VERSION,
      meta: { name: 'StudioSoftboxIR', generator: 'bary', upAxis: 'Y', units: 'meters' },
      environment: { background: [0.04, 0.05, 0.07], ambientIntensity: 0.25, exposure: 1.0 },
      cameras: [
        { id: 'cam_0', name: 'Hero', position: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fovDeg: 45, near: 0.05, far: 100, active: true },
      ],
      lights: [
        {
          id: 'softbox_key',
          name: 'KeySoftbox',
          kind: 'rectArea',
          color: [1, 0.96, 0.9],
          intensity: 10,
          position: [2, 3, 2],
          direction: [-0.5, -0.7, -0.5],
          size: [2.0, 1.2],
          spreadDeg: 120,
        },
        {
          id: 'dish_fill',
          name: 'BeautyDish',
          kind: 'diskArea',
          color: [0.8, 0.9, 1],
          intensity: 6,
          position: [-2, 2, 2],
          direction: [0.6, -0.5, -0.6],
          size: [1.1, 1.1],
        },
      ],
      materials: [],
      nodes: [],
    });
    expect(parsed.lights).toHaveLength(2);
    expect(parsed.lights[0].kind).toBe('rectArea');
    expect(parsed.lights[1].kind).toBe('diskArea');

    const threeRect = new RectAreaLight(0xfff4e0, 8.5, 2.2, 1.4);
    threeRect.position.set(0, 4, 3);
    threeRect.lookAt(new Vector3(0, 0, 0));
    expect(threeRect.width).toBeCloseTo(2.2, 5);
    expect(threeRect.height).toBeCloseTo(1.4, 5);
    expect(threeRect.target.position.y).toBe(0);
  });
});
