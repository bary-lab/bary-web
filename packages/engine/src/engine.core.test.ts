import { describe, expect, it } from 'vitest';
import { loadFerrumWasm } from './wasm/loader.js';
import { WasmWorld } from './wasm/kernel.js';
import { Geometries } from './geometry/primitives.js';
import { PerspectiveCamera } from './scene/camera.js';
import { MaterialTable } from './scene/material.js';
import { LightRig } from './scene/lights.js';
import { FerrumWebGPUError } from './errors.js';
import { createEngine, FERRUM_VERSION } from './index.js';
import { CULL_WGSL, PBR_UNTEXTURED_WGSL, PBR_WGSL, SHADOW_WGSL, SKY_WGSL } from './renderer/shaders.js';

function buildMinimalTestGlb(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2, 0]); // padded to 8 bytes
  const bin = new Uint8Array(positions.byteLength + indices.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength);

  const jsonObj = {
    asset: { version: '2.0' },
    nodes: [{ mesh: 0, translation: [2, 3, 4] }],
    materials: [
      {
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

describe('@ferrum/engine core + real WASM integration', () => {
  it('loads compiled ferrum.wasm and survives memory.grow across 60,000 entities via WasmMemoryGuard', async () => {
    const module = await loadFerrumWasm();
    const world = new WasmWorld(module, 256);

    const ids = world.spawnBatch(60_000, 0, 1, 0.5);
    expect(ids.length).toBe(60_000);
    expect(world.activeCount).toBe(60_000);

    // Views must remain valid after large WASM linear memory growth
    world.stepOrbitalSwarm(0, 60_000, 1.25, 0.016);
    const matrices = world.matricesView();
    expect(matrices.length).toBeGreaterThanOrEqual(60_000 * 16);
    expect(Number.isFinite(matrices[59_999 * 16 + 12])).toBe(true);
    expect(world.dirtyChunkCount).toBeGreaterThan(200);

    world.clearDirtyChunks();
    expect(world.dirtyChunkCount).toBe(0);
    world.dispose();
  });

  it('parses binary GLB via Rust WASM and returns aligned 48-byte GPU vertices and hierarchy', async () => {
    const module = await loadFerrumWasm();
    const world = new WasmWorld(module, 64);

    const parsed = world.parseGLB(buildMinimalTestGlb());
    expect(parsed.primitives.length).toBe(1);
    expect(parsed.primitives[0].vertices.length).toBe(3 * 12);
    expect(Array.from(parsed.primitives[0].indices)).toEqual([0, 1, 2]);
    expect(parsed.materials.length).toBe(1);
    expect(parsed.materials[0].metallic).toBeCloseTo(0.75, 4);
    expect(parsed.nodes.length).toBe(1);
    expect(parsed.nodes[0].translation).toEqual([2, 3, 4]);

    world.dispose();
  });

  it('raycasts through PerspectiveCamera screen coordinates into Rust WASM World', async () => {
    const module = await loadFerrumWasm();
    const world = new WasmWorld(module, 32);

    const target = world.spawn(0, 0, 1.0);
    world.setPosition(target, 0, 0, -6);
    world.step();

    const cam = new PerspectiveCamera({ fov: 60, aspect: 16 / 9, near: 0.1, far: 200 });
    cam.setPosition(0, 0, 4);
    cam.lookAt(0, 0, 0);
    cam.updateMatrices();

    const ray = cam.screenPointToRay(0, 0); // screen center
    const hit = world.raycast(ray.origin, ray.direction);
    expect(hit).not.toBeNull();
    expect(hit!.entityId).toBe(target);
    expect(hit!.distance).toBeCloseTo(9.0, 2);

    world.dispose();
  });

  it('generates valid 48-byte GPU primitives with unit normals and accurate bounds', () => {
    const all = [
      Geometries.box(2, 2, 2),
      Geometries.sphere(1.5, 16, 12),
      Geometries.plane(10, 10),
      Geometries.cylinder(0.5, 1.0, 2.0, 16),
      Geometries.torus(1.0, 0.3, 12, 24),
      Geometries.icosahedron(1.0, 1),
    ];
    for (const geo of all) {
      expect(geo.vertices.length).toBe(geo.vertexCount * 12);
      expect(geo.indices.length).toBe(geo.indexCount);
      expect(geo.bounds[3]).toBeGreaterThan(0);
      // Every normal has unit length ~1
      for (let v = 0; v < geo.vertexCount; v++) {
        const nx = geo.vertices[v * 12 + 3];
        const ny = geo.vertices[v * 12 + 4];
        const nz = geo.vertices[v * 12 + 5];
        const len = Math.hypot(nx, ny, nz);
        expect(len).toBeCloseTo(1.0, 2);
      }
      // Every index is in bounds
      for (let i = 0; i < geo.indexCount; i++) {
        expect(geo.indices[i]).toBeLessThan(geo.vertexCount);
      }
    }
  });

  it('packs PBR material table and LightRig GPU buffers cleanly', () => {
    const table = new MaterialTable();
    const id = table.register({
      baseColor: [0.9, 0.2, 0.1, 1],
      metallic: 0.8,
      roughness: 0.25,
      emissive: [0.1, 0.05, 0],
    });
    expect(id).toBeGreaterThanOrEqual(1);
    const data = table.dataView();
    expect(data[id * 12 + 0]).toBeCloseTo(0.9, 4);
    expect(data[id * 12 + 4]).toBeCloseTo(0.8, 4);
    expect(data[id * 12 + 5]).toBeCloseTo(0.25, 4);

    const rig = new LightRig();
    rig.addPointLight({ position: [3, 4, 5], color: [1, 0.8, 0.6], intensity: 12, range: 20 });
    expect(rig.pointLights.length).toBe(1);
    const shadowMat = rig.computeShadowMatrix([0, 0, 0], 40);
    expect(shadowMat.length).toBe(16);

    const err = new FerrumWebGPUError('WEBGPU_UNSUPPORTED', 'No navigator.gpu');
    expect(err.code).toBe('WEBGPU_UNSUPPORTED');
  });

  it('exposes 1.0.0 version and throws typed FerrumWebGPUError when WebGPU is unavailable', async () => {
    expect(FERRUM_VERSION).toBe('1.0.0');
    await expect(
      createEngine({ canvas: {} as HTMLCanvasElement }),
    ).rejects.toMatchObject({
      name: 'FerrumWebGPUError',
      code: 'WEBGPU_UNSUPPORTED',
    });
  });

  it('uses no WGSL reserved keywords as identifiers across all shaders', () => {
    const reserved = /\b(let|var)\s+(meta|self|super|type|ref|mod|match|trait|union|yield|async|await)\b/;
    for (const src of [CULL_WGSL, SHADOW_WGSL, SKY_WGSL, PBR_UNTEXTURED_WGSL, PBR_WGSL]) {
      expect(src).not.toMatch(reserved);
    }
  });
});
