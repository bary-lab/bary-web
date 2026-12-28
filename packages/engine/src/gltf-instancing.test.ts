import { describe, expect, it } from 'vitest';
import { WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';

function buildSyntheticInstancedGlb(instanceCount: number): Uint8Array {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const translations = new Float32Array(instanceCount * 3);
  const scales = new Float32Array(instanceCount * 3);
  for (let i = 0; i < instanceCount; i++) {
    translations[i * 3] = i * 2.5;
    translations[i * 3 + 1] = (i % 3) * 0.5;
    translations[i * 3 + 2] = -i;
    scales[i * 3] = i % 2 === 1 ? -1.0 : 1.0; // alternate mirrored winding
    scales[i * 3 + 1] = 1.0 + i * 0.1;
    scales[i * 3 + 2] = 1.0;
  }

  const parts = [
    new Uint8Array(pos.buffer),
    new Uint8Array(translations.buffer),
    new Uint8Array(scales.buffer),
  ];
  const totalBin = parts.reduce((a, b) => a + b.byteLength, 0);
  const binPad = (4 - (totalBin % 4)) % 4;
  const bin = new Uint8Array(totalBin + binPad);
  let off = 0;
  const offsets: number[] = [];
  for (const p of parts) {
    offsets.push(off);
    bin.set(p, off);
    off += p.byteLength;
  }

  const jsonObj = {
    asset: { version: '2.0' },
    extensionsUsed: ['EXT_mesh_gpu_instancing'],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: offsets[0], byteLength: parts[0].byteLength },
      { buffer: 0, byteOffset: offsets[1], byteLength: parts[1].byteLength },
      { buffer: 0, byteOffset: offsets[2], byteLength: parts[2].byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: instanceCount, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: instanceCount, type: 'VEC3' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [
      {
        name: 'BoltsInstanced',
        mesh: 0,
        translation: [0, 1, 0],
        extensions: {
          EXT_mesh_gpu_instancing: {
            attributes: { TRANSLATION: 1, SCALE: 2 },
          },
        },
      },
    ],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonBytes = new Uint8Array(jsonRaw.byteLength + jsonPad);
  jsonBytes.set(jsonRaw);
  jsonBytes.fill(0x20, jsonRaw.byteLength);

  const totalLen = 12 + 8 + jsonBytes.byteLength + 8 + bin.byteLength;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonBytes.byteLength, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const binOff = 20 + jsonBytes.byteLength;
  dv.setUint32(binOff, bin.byteLength, true);
  dv.setUint32(binOff + 4, 0x004e4942, true);
  out.set(bin, binOff + 8);
  return out;
}

describe('glTF 2.0 EXT_mesh_gpu_instancing Rust WASM Parser (v2.4.22)', () => {
  it('expands EXT_mesh_gpu_instancing into shared-primitive child nodes with exact TRS & mirrored winding parity', async () => {
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 64);
    try {
      const parsed = world.parseGLB(buildSyntheticInstancedGlb(8), false);
      expect(parsed.primitives.length).toBe(1);
      expect(parsed.nodes.length).toBe(9); // 1 group parent + 8 instances

      // Parent stays at index 0 as a transform group (protects animation & child node indices)
      expect(parsed.nodes[0].parent).toBe(-1);
      expect(parsed.nodes[0].primitiveCount).toBe(0);
      expect(parsed.nodes[0].translation[1]).toBeCloseTo(1.0, 5);

      for (let i = 0; i < 8; i++) {
        const inst = parsed.nodes[i + 1];
        expect(inst.parent).toBe(0);
        expect(inst.primitiveStart).toBe(0);
        expect(inst.primitiveCount).toBe(1);
        expect(inst.translation[0]).toBeCloseTo(i * 2.5, 4);
        expect(inst.translation[2]).toBeCloseTo(-i, 4);
        expect(inst.negativeScale).toBe(i % 2 === 1);
      }
    } finally {
      world.dispose();
    }
  });
});
