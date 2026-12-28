import { describe, expect, it } from 'vitest';
import {
  applyIRAnimationAt,
  diffSceneIR,
  evaluateIRAnimationChannel,
  exportSceneIR,
  importSceneIR,
  parseSceneIR,
  safeParseSceneIR,
  type BarySceneIR,
  type IRSceneLike,
} from './ir/index.js';
import { PerspectiveCamera } from './scene/camera.js';
import { EntityHandle } from './scene/entity.js';
import { LightRig } from './scene/lights.js';
import { MaterialTable } from './scene/material.js';
import { BATCH_NONE, WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';

function createHeadlessScene(world: WasmWorld): IRSceneLike {
  const camera = new PerspectiveCamera();
  const materials = new MaterialTable();
  const lights = new LightRig();
  return {
    world,
    camera,
    materials,
    lights,
    registerMaterial: (desc) => materials.register(desc),
    spawnGroup: (opts = {}) => {
      const id = world.spawn(BATCH_NONE, 0, 0);
      const h = new EntityHandle(world, id, opts.name);
      if (opts.position) h.setPosition(...opts.position);
      if (opts.rotation) h.setRotation(...opts.rotation);
      if (opts.scale !== undefined) Array.isArray(opts.scale) ? h.setScale(...opts.scale) : h.setScale(opts.scale);
      if (opts.parent) h.setParent(opts.parent);
      return h;
    },
    spawn: (opts) => {
      const matId = opts.materialId ?? (opts.material ? materials.register(opts.material) : 0);
      const id = world.spawn(0, matId, 1.0);
      const h = new EntityHandle(world, id, opts.name);
      if (opts.position) h.setPosition(...opts.position);
      if (opts.rotation) h.setRotation(...opts.rotation);
      if (opts.scale !== undefined) Array.isArray(opts.scale) ? h.setScale(...opts.scale) : h.setScale(opts.scale);
      if (opts.visible !== undefined) h.setVisible(opts.visible);
      if (opts.parent) h.setParent(opts.parent);
      return h;
    },
  };
}

function buildAnimatedIR(): BarySceneIR {
  return parseSceneIR({
    schema: 'bary.scene.v1',
    version: '1.0.0',
    meta: { name: 'AnimatedTurntable', generator: 'bary-studio', upAxis: 'Y', units: 'meters' },
    environment: { background: [0.05, 0.06, 0.09], ambientIntensity: 0.35, exposure: 1.0 },
    cameras: [{ id: 'cam_1', name: 'Cam', position: [3, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fovDeg: 45, near: 0.05, far: 100, active: true }],
    lights: [{ id: 'light_1', name: 'Key', kind: 'directional', color: [1, 1, 1], intensity: 2.5, direction: [-0.5, -1, -0.5], castShadow: true }],
    materials: [{
      id: 'mat_1',
      name: 'Gold',
      baseColor: [0.95, 0.78, 0.45, 1],
      metallic: 1,
      roughness: 0.2,
      emissive: [0, 0, 0],
      emissiveStrength: 1,
      ior: 1.5,
      transmission: 0,
      alphaMode: 'opaque',
      alphaCutoff: 0.5,
      doubleSided: false,
    }],
    nodes: [{
      id: 'node_rotor',
      name: 'Rotor',
      parentId: null,
      position: [0, 0.5, 0],
      rotationQuat: [0, 0, 0, 1],
      scale: [1, 1, 1],
      visible: true,
      materialId: 'mat_1',
      geometry: { kind: 'box', params: { width: 1, height: 1, depth: 1 } },
    }],
    animations: [{
      id: 'clip_spin',
      name: 'TurntableSpin',
      duration: 2.0,
      loop: true,
      channels: [
        {
          nodeId: 'node_rotor',
          path: 'translation',
          interpolation: 'cubic',
          times: [0, 2],
          values: [0, 0.5, 0, 4, 0.5, 0],
        },
        {
          nodeId: 'node_rotor',
          path: 'rotation',
          interpolation: 'linear',
          times: [0, 2],
          // 0 deg -> 90 deg around +Y (negated hemisphere to verify shortest-path SLERP!)
          values: [0, 0, 0, 1, 0, -Math.SQRT1_2, 0, -Math.SQRT1_2],
        },
        {
          nodeId: 'node_rotor',
          path: 'scale',
          interpolation: 'step',
          times: [0, 1, 2],
          values: [1, 1, 1, 2, 2, 2, 3, 3, 3],
        },
      ],
    }],
  });
}

describe('BarySceneIR v1 Keyframe Animation Tracks & SLERP Evaluator (v2.4.24)', () => {
  it('validates animation tracks strictly and rejects unknown nodeId, unsorted times, and bad value stride', () => {
    const valid = buildAnimatedIR();
    expect(valid.animations?.length).toBe(1);

    const badNode = structuredClone(valid);
    badNode.animations![0].channels[0].nodeId = 'missing_node';
    expect(safeParseSceneIR(badNode).ok).toBe(false);

    const badTimes = structuredClone(valid);
    badTimes.animations![0].channels[0].times = [2, 1];
    expect(safeParseSceneIR(badTimes).ok).toBe(false);

    const badValues = structuredClone(valid);
    badValues.animations![0].channels[1].values = [0, 0, 0, 1]; // missing 2nd keyframe quat
    expect(safeParseSceneIR(badValues).ok).toBe(false);
  });

  it('evaluates linear, Hermite cubic, step & shortest-path quaternion SLERP and round-trips through WASM losslessly', async () => {
    const ir = buildAnimatedIR();
    const clip = ir.animations![0];

    // Cubic Hermite at u=0.25 -> 0.25^2 * (3 - 0.5) = 0.15625 -> x = 0.625
    const posQ = evaluateIRAnimationChannel(clip.channels[0], 0.5);
    expect(posQ[0]).toBeCloseTo(0.625, 5);

    // Midpoint shortest-path SLERP between 0 deg and 90 deg around +Y -> 45 deg (sin(22.5 deg) ≈ 0.38268)
    const rotMid = evaluateIRAnimationChannel(clip.channels[1], 1.0);
    expect(Math.hypot(rotMid[0], rotMid[1], rotMid[2], rotMid[3])).toBeCloseTo(1.0, 5);
    expect(Math.abs(rotMid[1])).toBeCloseTo(Math.sin(Math.PI / 8), 4);
    expect(Math.abs(rotMid[3])).toBeCloseTo(Math.cos(Math.PI / 8), 4);

    // Step interpolation holds [1,1,1] until t=1.0
    expect(evaluateIRAnimationChannel(clip.channels[2], 0.99)).toEqual([1, 1, 1]);
    expect(evaluateIRAnimationChannel(clip.channels[2], 1.5)).toEqual([2, 2, 2]);

    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 32);
    try {
      const scene = createHeadlessScene(world);
      const binding = importSceneIR(ir, scene);

      // Export immediately preserves animations with ZERO semantic diff
      const exported = exportSceneIR(scene, { binding });
      expect(diffSceneIR(ir, exported).ops).toEqual([]);

      // Apply at t = 3.0 (loops mod 2.0 -> t = 1.0 midpoint: x = 2.0, scale = [2,2,2])
      const updated = applyIRAnimationAt(ir, binding, 'clip_spin', 3.0, world);
      expect(updated).toBe(3);
      const views = world.views();
      const slot = binding.nodeHandles.get('node_rotor')!.slot;
      expect(views.positions[slot * 4]).toBeCloseTo(2.0, 4);
      expect(views.scales[slot * 4]).toBeCloseTo(2.0, 4);
    } finally {
      world.dispose();
    }
  });
});
