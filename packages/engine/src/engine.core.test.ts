import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BaryWebGPUError } from './errors.js';
import { Geometries, VERTEX_FLOATS } from './geometry/primitives.js';
import { createEngine, BARY_VERSION } from './index.js';
import {
  CULL_WGSL,
  PBR_SKINNED_WGSL,
  PBR_UNTEXTURED_WGSL,
  PBR_WGSL,
  SHADOW_SKINNED_MASK_WGSL,
  SHADOW_SKINNED_WGSL,
  SHADOW_STATIC_MASK_WGSL,
  SHADOW_STATIC_WGSL,
  SKY_WGSL,
} from './renderer/shaders.js';
import * as THREE_COMPAT from './compat/three.js';
import { PerspectiveCamera } from './scene/camera.js';
import { LightRig } from './scene/lights.js';
import { MATERIAL_FLOATS, MaterialTable } from './scene/material.js';
import { ALPHA_BLEND, ALPHA_MASK, WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';

function buildMinimalTestGlb(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2, 0]);
  const bin = new Uint8Array(positions.byteLength + indices.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength);

  const jsonObj = {
    asset: { version: '2.0' },
    nodes: [{ mesh: 0, translation: [2, 3, 4] }],
    materials: [
      {
        alphaMode: 'MASK',
        alphaCutoff: 0.35,
        doubleSided: true,
        pbrMetallicRoughness: {
          baseColorFactor: [0.2, 0.7, 0.9, 1.0],
          metallicFactor: 0.75,
          roughnessFactor: 0.3,
        },
      },
    ],
    meshes: [
      {
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }],
      },
    ],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  };

  let jsonBytes = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad > 0) {
    const padded = new Uint8Array(jsonBytes.length + jsonPad);
    padded.set(jsonBytes);
    padded.fill(0x20, jsonBytes.length);
    jsonBytes = padded;
  }

  const totalLen = 12 + 8 + jsonBytes.length + 8 + bin.length;
  const glb = new Uint8Array(totalLen);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  glb.set(jsonBytes, 20);
  const binHeader = 20 + jsonBytes.length;
  dv.setUint32(binHeader, bin.length, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  glb.set(bin, binHeader + 8);
  return glb;
}

const MODELS_DIR = path.resolve(import.meta.dirname, '../../../apps/benchmark/public/models');

describe('bary 2.0 core + real WASM integration', () => {
  it('loads compiled bary.wasm and survives memory.grow across 60,000 entities via WasmMemoryGuard', async () => {
    const module = await loadBaryWasm();
    const world = new WasmWorld(module, 256);

    const ids = world.spawnBatch(60_000, 0, 1, 0.5);
    expect(ids.length).toBe(60_000);
    expect(world.activeCount).toBe(60_000);

    world.stepOrbitalSwarm(0, 60_000, 1.25, 0.016);
    const matrices = world.matricesView();
    expect(matrices.length).toBeGreaterThanOrEqual(60_000 * 16);
    expect(Number.isFinite(matrices[59_999 * 16 + 12])).toBe(true);
    expect(world.dirtyChunkCount).toBeGreaterThan(200);

    world.clearDirtyChunks();
    expect(world.dirtyChunkCount).toBe(0);
    world.dispose();
  });

  it('parses binary GLB via Rust WASM into 56-byte GPU vertices and extended PBR materials', async () => {
    const module = await loadBaryWasm();
    const world = new WasmWorld(module, 64);

    const parsed = world.parseGLB(buildMinimalTestGlb());
    expect(parsed.primitives.length).toBe(1);
    expect(parsed.primitives[0].vertices.length).toBe(3 * VERTEX_FLOATS);
    expect(Array.from(parsed.primitives[0].indices)).toEqual([0, 1, 2]);
    expect(parsed.materials.length).toBe(1);
    expect(parsed.materials[0].metallic).toBeCloseTo(0.75, 4);
    expect(parsed.materials[0].alphaMode).toBe(ALPHA_MASK);
    expect(parsed.materials[0].alphaCutoff).toBeCloseTo(0.35, 4);
    expect(parsed.materials[0].doubleSided).toBe(true);
    expect(parsed.nodes.length).toBe(1);
    expect(parsed.nodes[0].translation).toEqual([2, 3, 4]);

    world.dispose();
  });

  it('parses official Three.js LittlestTokyo, DamagedHelmet, and RobotExpressive GLBs & steps animations/skins in WASM', async () => {
    const module = await loadBaryWasm();
    const world = new WasmWorld(module, 1024);

    // 1. LittlestTokyo.glb (Draco + 214 nodes + 1 animation + 32-joint skin)
    const tokyoPath = path.join(MODELS_DIR, 'LittlestTokyo.glb');
    if (fs.existsSync(tokyoPath)) {
      const tokyo = world.parseGLB(fs.readFileSync(tokyoPath), true);
      expect(tokyo.nodes.length).toBe(214);
      expect(tokyo.primitives.length).toBe(71);
      expect(tokyo.primitives.every((p) => p.draco !== null)).toBe(true);
      expect(tokyo.materials.length).toBe(15);
      expect(tokyo.animations.length).toBe(1);
      expect(tokyo.animations[0].duration).toBeGreaterThan(5);
      expect(tokyo.skins.length).toBe(1);
      expect(tokyo.skins[0].joints.length).toBe(32);

      // Instantiate node entities and step animation + skeletal skin matrices in Rust
      const nodeIds = new Uint32Array(tokyo.nodes.length);
      for (let i = 0; i < tokyo.nodes.length; i++) {
        nodeIds[i] = world.spawn(0, 0, 1.0);
        const n = tokyo.nodes[i];
        world.setPosition(nodeIds[i], n.translation[0], n.translation[1], n.translation[2]);
        world.setRotation(nodeIds[i], n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
        world.setScale(nodeIds[i], n.scale[0], n.scale[1], n.scale[2]);
      }
      for (let i = 0; i < tokyo.nodes.length; i++) {
        if (tokyo.nodes[i].parent >= 0) {
          world.setParent(nodeIds[i], nodeIds[tokyo.nodes[i].parent]);
        }
      }

      const animId = world.addAnimationInstance(tokyo.animations[0].clipId, nodeIds);
      const jointIds = Array.from(tokyo.skins[0].joints, (idx) => nodeIds[idx]);
      const { gpuOffset } = world.addSkinInstance(tokyo.skins[0].defId, nodeIds[0], jointIds);
      expect(gpuOffset).toBe(0);

      world.stepAnimations(1.25);
      world.step();
      world.stepSkins();
      const jm = world.jointMatricesView();
      expect(jm.length).toBe(32 * 16);
      expect(Number.isFinite(jm[0])).toBe(true);
      expect(Number.isFinite(jm[31 * 16 + 12])).toBe(true);
      world.removeAnimationInstance(animId);
    }

    // 2. DamagedHelmet.glb (5-texture PBR)
    const helmetPath = path.join(MODELS_DIR, 'DamagedHelmet.glb');
    if (fs.existsSync(helmetPath)) {
      const helmet = world.parseGLB(fs.readFileSync(helmetPath), true);
      expect(helmet.primitives.length).toBe(1);
      expect(helmet.materials[0].baseColorImage).toBeGreaterThanOrEqual(0);
      expect(helmet.materials[0].normalImage).toBeGreaterThanOrEqual(0);
      expect(helmet.materials[0].metallicRoughnessImage).toBeGreaterThanOrEqual(0);
      expect(helmet.materials[0].occlusionImage).toBeGreaterThanOrEqual(0);
      expect(helmet.materials[0].emissiveImage).toBeGreaterThanOrEqual(0);
    }

    // 3. RobotExpressive.glb (14 animation clips + 2 skins)
    const robotPath = path.join(MODELS_DIR, 'RobotExpressive.glb');
    if (fs.existsSync(robotPath)) {
      const robot = world.parseGLB(fs.readFileSync(robotPath), true);
      expect(robot.animations.length).toBe(14);
      expect(robot.skins.length).toBe(2);
      expect(robot.animations.some((a) => a.name === 'Dance')).toBe(true);
    }

    world.dispose();
  });

  it('raycasts through PerspectiveCamera screen coordinates into Rust WASM World', async () => {
    const module = await loadBaryWasm();
    const world = new WasmWorld(module, 32);

    const target = world.spawn(0, 0, 1.0);
    world.setPosition(target, 0, 0, -6);
    world.step();

    const cam = new PerspectiveCamera({ fov: 60, aspect: 16 / 9, near: 0.1, far: 200 });
    cam.setPosition(0, 0, 4);
    cam.lookAt(0, 0, 0);
    cam.updateMatrices();

    const ray = cam.screenPointToRay(0, 0);
    const hit = world.raycast(ray.origin, ray.direction);
    expect(hit).not.toBeNull();
    expect(hit!.entityId).toBe(target);
    expect(hit!.distance).toBeCloseTo(9.0, 2);

    world.dispose();
  });

  it('generates valid 56-byte GPU primitives with unit normals and accurate bounds', () => {
    const all = [
      Geometries.box(2, 2, 2),
      Geometries.sphere(1.5, 16, 12),
      Geometries.plane(10, 10),
      Geometries.cylinder(0.5, 1.0, 2.0, 16),
      Geometries.torus(1.0, 0.3, 12, 24),
      Geometries.icosahedron(1.0, 1),
    ];
    for (const geo of all) {
      expect(geo.vertices.length).toBe(geo.vertexCount * VERTEX_FLOATS);
      expect(geo.indices.length).toBe(geo.indexCount);
      expect(geo.bounds[3]).toBeGreaterThan(0);
      for (let v = 0; v < geo.vertexCount; v++) {
        const nx = geo.vertices[v * VERTEX_FLOATS + 3];
        const ny = geo.vertices[v * VERTEX_FLOATS + 4];
        const nz = geo.vertices[v * VERTEX_FLOATS + 5];
        expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1.0, 2);
      }
      for (let i = 0; i < geo.indexCount; i++) {
        expect(geo.indices[i]).toBeLessThan(geo.vertexCount);
      }
    }
  });

  it('packs 64-byte PBR material table and LightRig GPU buffers cleanly', () => {
    const table = new MaterialTable();
    const id = table.register({
      baseColor: [0.9, 0.2, 0.1, 0.6],
      metallic: 0.8,
      roughness: 0.25,
      emissive: [0.1, 0.05, 0],
      alphaMode: ALPHA_BLEND,
      doubleSided: true,
      occlusionTexCoord: 1,
    });
    expect(id).toBeGreaterThanOrEqual(1);
    expect(table.alphaModeOf(id)).toBe(ALPHA_BLEND);
    expect(table.isDoubleSided(id)).toBe(true);
    const data = table.dataView();
    expect(data[id * MATERIAL_FLOATS + 0]).toBeCloseTo(0.9, 4);
    expect(data[id * MATERIAL_FLOATS + 4]).toBeCloseTo(0.8, 4);
    expect(data[id * MATERIAL_FLOATS + 5]).toBeCloseTo(0.25, 4);
    expect(data[id * MATERIAL_FLOATS + 13]).toBeCloseTo(1.0, 4);
    expect(data[id * MATERIAL_FLOATS + 14]).toBeCloseTo(1.0, 4);
    expect(data[id * MATERIAL_FLOATS + 15]).toBeCloseTo(ALPHA_BLEND, 4);

    const rig = new LightRig();
    rig.addPointLight({ position: [3, 4, 5], color: [1, 0.8, 0.6], intensity: 12, range: 20 });
    expect(rig.pointLights.length).toBe(1);
    const shadowMat = rig.computeShadowMatrix([0, 0, 0], 40);
    expect(shadowMat.length).toBe(16);

    const err = new BaryWebGPUError('WEBGPU_UNSUPPORTED', 'No navigator.gpu');
    expect(err.code).toBe('WEBGPU_UNSUPPORTED');
  });

  it('exposes 2.4.x semver version and throws typed BaryWebGPUError when WebGPU is unavailable', async () => {
    expect(BARY_VERSION).toMatch(/^2\.4\.\d+$/);
    await expect(createEngine({ canvas: {} as HTMLCanvasElement })).rejects.toMatchObject({
      name: 'BaryWebGPUError',
      code: 'WEBGPU_UNSUPPORTED',
    });
  });

  it('steps built-in Rust 3D rigid-body physics and exposes bary/three compatibility classes', async () => {
    const module = await loadBaryWasm();
    const world = new WasmWorld(module, 64);
    world.setPhysicsBounds(0, 20);
    const e0 = world.spawn(0, 0, 0.5);
    const e1 = world.spawn(0, 0, 0.5);
    world.addPhysicsBody(e0, [-0.5, 2.0, 0], [4, 0, 0], 0.5, 1.0, 0.8);
    world.addPhysicsBody(e1, [0.5, 2.0, 0], [-4, 0, 0], 0.5, 1.0, 0.8);
    expect(world.physicsBodyCount).toBe(2);
    for (let i = 0; i < 10; i++) {
      world.stepPhysics(0.016);
      world.step();
    }
    world.applyPhysicsExplosion([0, 0, 0], 10, 20);
    world.stepPhysics(0.016);
    world.step();
    const mats = world.matricesView();
    expect(Number.isFinite(mats[12])).toBe(true);
    world.dispose();

    // Verify bary/three drop-in scene graph ergonomics
    const scene = new THREE_COMPAT.Scene();
    const cam = new THREE_COMPAT.PerspectiveCamera(50, 16 / 9, 0.1, 200);
    cam.position.set(0, 5, 10);
    cam.lookAt(0, 0, 0);
    const geo = new THREE_COMPAT.BoxGeometry(1, 1, 1);
    const mat = new THREE_COMPAT.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.8, roughness: 0.2 });
    const mesh = new THREE_COMPAT.Mesh(geo, mat);
    mesh.position.set(1, 2, 3);
    scene.add(mesh);
    expect(scene.children.length).toBe(1);
    expect(mesh.position.y).toBe(2);
  });

  it('uses no WGSL reserved keywords as identifiers across all shaders', () => {
    const reserved = /\b(let|var)\s+(meta|self|super|type|ref|mod|match|trait|union|yield|async|await)\b/;
    for (const src of [
      CULL_WGSL,
      SHADOW_STATIC_WGSL,
      SHADOW_SKINNED_WGSL,
      SHADOW_STATIC_MASK_WGSL,
      SHADOW_SKINNED_MASK_WGSL,
      SKY_WGSL,
      PBR_UNTEXTURED_WGSL,
      PBR_WGSL,
      PBR_SKINNED_WGSL,
    ]) {
      expect(src).not.toMatch(reserved);
    }
  });
});
