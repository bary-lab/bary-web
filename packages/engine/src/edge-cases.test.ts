import { describe, expect, it, vi } from 'vitest';
import { PARTICLE_SHADER_SOURCES } from './compute/gpuParticles.js';
import { BaryEngine, sanitizeSurfaceDimensions } from './engine.js';
import { VERTEX_FLOATS } from './geometry/primitives.js';
import { IBL_SHADER_SOURCES } from './renderer/ibl.js';
import {
  CULL_UNIFORM_BYTES,
  DRAW_BATCH_DYNAMIC_STRIDE,
  SCENE_UNIFORM_BYTES,
  SCENE_UNIFORM_FLOATS,
  SKIN_VERTEX_STRIDE_BYTES,
  sortTransparentDrawablesBackToFront,
  type TransparentDrawableItem,
  type WebGPURenderer,
} from './renderer/pipeline.js';
import { getPostProcessShaderSources } from './renderer/postprocess.js';
import {
  CULL_WGSL,
  PBR_SKINNED_WGSL,
  PBR_UNTEXTURED_WGSL,
  PBR_WGSL,
  SHADOW_SKINNED_WGSL,
  SHADOW_STATIC_WGSL,
  SKY_WGSL,
} from './renderer/shaders.js';
import {
  isSrgbTextureSemantic,
  resolveTextureFormatForSemantic,
  type PBRTextureSemantic,
} from './renderer/textures.js';
import { PerspectiveCamera } from './scene/camera.js';
import {
  computeTightShadowFrustum,
  LightRig,
  POINT_LIGHT_STRIDE_BYTES,
} from './scene/lights.js';
import {
  MATERIAL_FLOATS,
  MATERIAL_STRIDE_BYTES,
  MaterialTable,
  normalizeAlphaMode,
} from './scene/material.js';
import {
  ALPHA_BLEND,
  ALPHA_MASK,
  ALPHA_OPAQUE,
  FLAG_NEGATIVE_SCALE,
  WasmWorld,
} from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';

// ============================================================================
// Synthetic Khronos glTF 2.0 GLB Builder Helpers
// ============================================================================

class BinBuilder {
  private chunks: Uint8Array[] = [];
  private offset = 0;

  private align4(): void {
    const pad = (4 - (this.offset % 4)) % 4;
    if (pad > 0) {
      this.chunks.push(new Uint8Array(pad));
      this.offset += pad;
    }
  }

  pushBytes(bytes: Uint8Array): { byteOffset: number; byteLength: number } {
    this.align4();
    const byteOffset = this.offset;
    this.chunks.push(bytes);
    this.offset += bytes.byteLength;
    return { byteOffset, byteLength: bytes.byteLength };
  }

  pushF32(values: number[]): { byteOffset: number; byteLength: number } {
    const arr = new Float32Array(values);
    return this.pushBytes(new Uint8Array(arr.buffer.slice(0)));
  }

  pushU16(values: number[]): { byteOffset: number; byteLength: number } {
    const arr = new Uint16Array(values);
    return this.pushBytes(new Uint8Array(arr.buffer.slice(0)));
  }

  pushU8(values: number[]): { byteOffset: number; byteLength: number } {
    return this.pushBytes(new Uint8Array(values));
  }

  finish(): Uint8Array {
    this.align4();
    const out = new Uint8Array(this.offset);
    let pos = 0;
    for (const c of this.chunks) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return out;
  }
}

function packGlb(jsonObj: unknown, bin: Uint8Array = new Uint8Array(0)): Uint8Array {
  let jsonBytes = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad > 0) {
    const padded = new Uint8Array(jsonBytes.length + jsonPad);
    padded.set(jsonBytes);
    padded.fill(0x20, jsonBytes.length);
    jsonBytes = padded;
  }
  const binPad = (4 - (bin.length % 4)) % 4;
  const paddedBin = new Uint8Array(bin.length + binPad);
  paddedBin.set(bin);

  const hasBin = paddedBin.length > 0;
  const totalLen = 12 + 8 + jsonBytes.length + (hasBin ? 8 + paddedBin.length : 0);
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(jsonBytes, 20);
  if (hasBin) {
    const binOff = 20 + jsonBytes.length;
    dv.setUint32(binOff, paddedBin.length, true);
    dv.setUint32(binOff + 4, 0x004e4942, true); // BIN\0
    out.set(paddedBin, binOff + 8);
  }
  return out;
}

// ============================================================================
// WGSL Static Struct Layout & Reserved Keyword Helpers
// ============================================================================

const WGSL_TYPE_METRICS: Record<string, { size: number; align: number }> = {
  f32: { size: 4, align: 4 },
  u32: { size: 4, align: 4 },
  i32: { size: 4, align: 4 },
  'vec2<f32>': { size: 8, align: 8 },
  'vec2<u32>': { size: 8, align: 8 },
  'vec3<f32>': { size: 12, align: 16 },
  'vec4<f32>': { size: 16, align: 16 },
  'vec4<u32>': { size: 16, align: 16 },
  'mat4x4<f32>': { size: 64, align: 16 },
};

function computeWgslStructLayout(source: string, structName: string): {
  totalSize: number;
  maxAlign: number;
  fields: Array<{ name: string; offset: number; size: number; align: number }>;
} {
  const re = new RegExp(`struct\\s+${structName}\\s*\\{([\\s\\S]*?)\\};`);
  const match = source.match(re);
  if (!match) {
    throw new Error(`Struct ${structName} not found in WGSL source`);
  }
  const body = match[1];
  const lines = body
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter((l) => l.length > 0);

  let offset = 0;
  let maxAlign = 1;
  const fields: Array<{ name: string; offset: number; size: number; align: number }> = [];

  for (const line of lines) {
    const cleaned = line.replace(/,\s*$/, '');
    const colon = cleaned.indexOf(':');
    if (colon < 0) continue;
    const name = cleaned.slice(0, colon).trim();
    const typeStr = cleaned.slice(colon + 1).trim();

    let size = 0;
    let align = 1;
    const arrMatch = typeStr.match(/^array<([^,]+),\s*(\d+)>$/);
    if (arrMatch) {
      const elem = WGSL_TYPE_METRICS[arrMatch[1].trim()];
      if (!elem) throw new Error(`Unsupported WGSL array element type: ${arrMatch[1]}`);
      const count = Number(arrMatch[2]);
      const stride = Math.ceil(elem.size / elem.align) * elem.align;
      size = stride * count;
      align = elem.align;
    } else if (typeStr.startsWith('atomic<')) {
      size = 4;
      align = 4;
    } else {
      const m = WGSL_TYPE_METRICS[typeStr];
      if (!m) throw new Error(`Unsupported WGSL field type: ${typeStr}`);
      size = m.size;
      align = m.align;
    }

    offset = Math.ceil(offset / align) * align;
    fields.push({ name, offset, size, align });
    offset += size;
    if (align > maxAlign) maxAlign = align;
  }

  const totalSize = Math.ceil(offset / maxAlign) * maxAlign;
  return { totalSize, maxAlign, fields };
}

// ============================================================================
// Test Suites
// ============================================================================

describe('bary v2.3.0 — Khronos glTF 2.0 conformance & WebGPU edge-case hardening', () => {
  describe('End-to-end synthetic Khronos GLB conformance through compiled bary.wasm', () => {
    it('passes NegativeScaleTest end-to-end (node worldDeterminant + live WasmWorld FLAG_NEGATIVE_SCALE)', async () => {
      const wasm = await loadBaryWasm();
      const world = new WasmWorld(wasm, 64);

      const bb = new BinBuilder();
      const posView = bb.pushF32([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const bin = bb.finish();
      const glb = packGlb(
        {
          asset: { version: '2.0' },
          nodes: [
            { mesh: 0, scale: [1, 1, 1] },
            { mesh: 0, scale: [-1, 1, 1] },
            { mesh: 0, scale: [-1, -1, 1] },
            { mesh: 0, scale: [-1, -1, -1] },
            { scale: [-2, 1, 1], children: [5, 6] },
            { mesh: 0, scale: [1, 1, 1] },
            { mesh: 0, scale: [1, -1, 1] },
          ],
          meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          buffers: [{ byteLength: bin.byteLength }],
          bufferViews: [{ buffer: 0, ...posView }],
          accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
        },
        bin,
      );

      const parsed = world.parseGLB(glb);
      expect(parsed.nodes[0].negativeScale).toBe(false);
      expect(parsed.nodes[1].negativeScale).toBe(true);
      expect(parsed.nodes[2].negativeScale).toBe(false);
      expect(parsed.nodes[3].negativeScale).toBe(true);
      expect(parsed.nodes[4].negativeScale).toBe(true);
      expect(parsed.nodes[5].negativeScale).toBe(true);
      expect(parsed.nodes[6].negativeScale).toBe(false);
      expect(parsed.nodes[5].worldDeterminant).toBeCloseTo(-2.0, 4);
      expect(parsed.nodes[6].worldDeterminant).toBeCloseTo(2.0, 4);

      // Verify live WasmWorld hierarchy also tracks FLAG_NEGATIVE_SCALE accurately
      const parent = world.spawn(0, 0, 1.0);
      const child = world.spawn(0, 0, 1.0);
      world.setParent(child, parent);
      world.setScale(parent, -1, 1, 1);
      world.step();
      expect(world.isNegativeScale(parent)).toBe(true);
      expect(world.isNegativeScale(child)).toBe(true);
      const childSlot = child & 0x000f_ffff;
      expect((world.metaView()[childSlot * 4 + 2] & FLAG_NEGATIVE_SCALE) !== 0).toBe(true);

      // Child negative scale cancels parent negative scale -> positive determinant
      world.setScale(child, 1, -1, 1);
      world.step();
      expect(world.isNegativeScale(child)).toBe(false);
      expect((world.metaView()[childSlot * 4 + 2] & FLAG_NEGATIVE_SCALE) === 0).toBe(true);

      world.dispose();
    });

    it('passes SimpleSparseAccessor (with & without base bufferView) and rejects OOB sparse indices cleanly', async () => {
      const wasm = await loadBaryWasm();
      const world = new WasmWorld(wasm, 32);

      // Sparse accessor WITHOUT base bufferView (zero-filled base patched with U8 indices)
      const bb = new BinBuilder();
      const idxView = bb.pushU8([1, 2]);
      const valView = bb.pushF32([4, 0, 0, 0, 5, 0]);
      const bin = bb.finish();

      const glbNoBase = packGlb(
        {
          asset: { version: '2.0' },
          meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          buffers: [{ byteLength: bin.byteLength }],
          bufferViews: [
            { buffer: 0, ...idxView },
            { buffer: 0, ...valView },
          ],
          accessors: [
            {
              componentType: 5126,
              count: 3,
              type: 'VEC3',
              sparse: {
                count: 2,
                indices: { bufferView: 0, componentType: 5121 },
                values: { bufferView: 1 },
              },
            },
          ],
        },
        bin,
      );

      const parsed = world.parseGLB(glbNoBase);
      const v = parsed.primitives[0].vertices;
      expect(v[0]).toBeCloseTo(0, 5);
      expect(v[VERTEX_FLOATS + 0]).toBeCloseTo(4, 5);
      expect(v[2 * VERTEX_FLOATS + 1]).toBeCloseTo(5, 5);
      expect(parsed.primitives[0].aabbMax).toEqual([4, 5, 0]);

      // Out-of-bounds sparse index (index 7 >= count 3) MUST fail cleanly with BaryAssetError
      const bbOob = new BinBuilder();
      const oobIdx = bbOob.pushU16([7]);
      const oobVal = bbOob.pushF32([1, 2, 3]);
      const binOob = bbOob.finish();
      const glbOob = packGlb(
        {
          asset: { version: '2.0' },
          meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          buffers: [{ byteLength: binOob.byteLength }],
          bufferViews: [
            { buffer: 0, ...oobIdx },
            { buffer: 0, ...oobVal },
          ],
          accessors: [
            {
              componentType: 5126,
              count: 3,
              type: 'VEC3',
              sparse: {
                count: 1,
                indices: { bufferView: 0, componentType: 5123 },
                values: { bufferView: 1 },
              },
            },
          ],
        },
        binOob,
      );
      expect(() => world.parseGLB(glbOob)).toThrow(/GLB|parse/i);

      world.dispose();
    });

    it('passes NormalTangentMirrorTest, SimpleMorph (with sparse target & node.weights), KHR_texture_transform & cyclic rejection via WASM', async () => {
      const wasm = await loadBaryWasm();
      const world = new WasmWorld(wasm, 32);

      // 1. NormalTangentMirrorTest + SimpleMorph + KHR_texture_transform
      const bb = new BinBuilder();
      const pos = bb.pushF32([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      // Mirrored UV0 (du1 = -1, dv2 = +1 -> handedness w = -1)
      const uv = bb.pushF32([1, 0, 0, 0, 1, 1]);
      // Sparse morph target lifting vertex 2 by +3 in Z
      const spIdx = bb.pushU8([2]);
      const spVal = bb.pushF32([0, 0, 3]);
      // Normalized U8 COLOR_0
      const col = bb.pushU8([255, 128, 0, 255, 0, 255, 128, 255, 64, 64, 255, 128]);
      const bin = bb.finish();

      const glb = packGlb(
        {
          asset: { version: '2.0' },
          nodes: [
            { mesh: 0 },
            { mesh: 0, weights: [1.0] },
          ],
          materials: [
            {
              pbrMetallicRoughness: {
                baseColorTexture: {
                  index: 0,
                  extensions: {
                    KHR_texture_transform: { offset: [0.5, 0.25], rotation: 0, scale: [2.0, 2.0] },
                  },
                },
              },
            },
          ],
          textures: [{ source: 0 }],
          images: [{ mimeType: 'image/png' }],
          meshes: [
            {
              weights: [0.25],
              primitives: [
                {
                  attributes: { POSITION: 0, TEXCOORD_0: 1, COLOR_0: 3 },
                  material: 0,
                  targets: [{ POSITION: 2 }],
                },
              ],
            },
          ],
          buffers: [{ byteLength: bin.byteLength }],
          bufferViews: [
            { buffer: 0, ...pos },
            { buffer: 0, ...uv },
            { buffer: 0, ...spIdx },
            { buffer: 0, ...spVal },
            { buffer: 0, ...col },
          ],
          accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
            { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
            {
              componentType: 5126,
              count: 3,
              type: 'VEC3',
              sparse: {
                count: 1,
                indices: { bufferView: 2, componentType: 5121 },
                values: { bufferView: 3 },
              },
            },
            { bufferView: 4, componentType: 5121, normalized: true, count: 3, type: 'VEC4' },
          ],
        },
        bin,
      );

      const parsed = world.parseGLB(glb);
      const pDefault = parsed.primitives[parsed.nodes[0].primitiveStart];
      const pOverride = parsed.primitives[parsed.nodes[1].primitiveStart];

      // Morph weights applied cleanly (0.25 * 3 = 0.75 vs 1.0 * 3 = 3.0)
      expect(pDefault.vertices[2 * VERTEX_FLOATS + 2]).toBeCloseTo(0.75, 4);
      expect(pOverride.vertices[2 * VERTEX_FLOATS + 2]).toBeCloseTo(3.0, 4);
      expect(pOverride.aabbMax[2]).toBeCloseTo(3.0, 4);

      // KHR_texture_transform applied: vertex 0 UV (1,0) * 2 + (0.5, 0.25) = (2.5, 0.25)
      expect(pDefault.vertices[6]).toBeCloseTo(2.5, 4);
      expect(pDefault.vertices[7]).toBeCloseTo(0.25, 4);

      // Mirrored UV handedness w = -1.0 preserved and tangent is unit-length
      for (let v = 0; v < 3; v++) {
        const o = v * VERTEX_FLOATS;
        const tLen = Math.hypot(pDefault.vertices[o + 10], pDefault.vertices[o + 11], pDefault.vertices[o + 12]);
        expect(tLen).toBeCloseTo(1.0, 4);
        expect(pDefault.vertices[o + 13]).toBeCloseTo(-1.0, 4);
      }

      // Normalized U8 COLOR_0 preserved
      expect(pDefault.colors.length).toBe(12);
      expect(pDefault.colors[0]).toBeCloseTo(1.0, 3);
      expect(pDefault.colors[1]).toBeCloseTo(128 / 255, 3);

      // Cyclic node graph in GLB cleanly rejected (never hangs or traps WASM!)
      const cyclicGlb = packGlb({
        asset: { version: '2.0' },
        nodes: [{ children: [1] }, { children: [0] }],
      });
      expect(() => world.parseGLB(cyclicGlb)).toThrow(/GLB|parse/i);

      world.dispose();
    });
  });

  describe('Material alphaMode, doubleSided & Back-to-Front Transparent Sorting', () => {
    it('supports string and numeric alphaMode, alphaCutoff, and doubleSided cleanly on MaterialTable', () => {
      const table = new MaterialTable();
      expect(normalizeAlphaMode('opaque')).toBe(ALPHA_OPAQUE);
      expect(normalizeAlphaMode('mask')).toBe(ALPHA_MASK);
      expect(normalizeAlphaMode('blend')).toBe(ALPHA_BLEND);
      expect(normalizeAlphaMode('MASK')).toBe(ALPHA_MASK);

      const maskId = table.register({
        baseColor: [0.9, 0.5, 0.2, 0.4],
        alphaMode: 'mask',
        alphaCutoff: 0.62,
        doubleSided: true,
      });
      const blendId = table.register({
        baseColor: [0.2, 0.6, 1.0, 0.35],
        alphaMode: 'blend',
        doubleSided: false,
      });

      expect(table.alphaModeOf(maskId)).toBe(ALPHA_MASK);
      expect(table.alphaModeNameOf(maskId)).toBe('mask');
      expect(table.alphaCutoffOf(maskId)).toBeCloseTo(0.62, 4);
      expect(table.isDoubleSided(maskId)).toBe(true);

      expect(table.alphaModeOf(blendId)).toBe(ALPHA_BLEND);
      expect(table.alphaModeNameOf(blendId)).toBe('blend');
      expect(table.isDoubleSided(blendId)).toBe(false);

      const data = table.dataView();
      expect(data[maskId * MATERIAL_FLOATS + 12]).toBeCloseTo(0.62, 4);
      expect(data[maskId * MATERIAL_FLOATS + 14]).toBeCloseTo(1.0, 4);
      expect(data[maskId * MATERIAL_FLOATS + 15]).toBeCloseTo(ALPHA_MASK, 4);
      expect(data[blendId * MATERIAL_FLOATS + 14]).toBeCloseTo(0.0, 4);
      expect(data[blendId * MATERIAL_FLOATS + 15]).toBeCloseTo(ALPHA_BLEND, 4);
    });

    it('sorts transparent drawables strictly back-to-front in camera view space from arbitrary angles', () => {
      const makeItems = (): TransparentDrawableItem[] => [
        { slot: 10, batchId: 2, centerX: 0, centerY: 0, centerZ: 5, radius: 1 },
        { slot: 20, batchId: 1, centerX: 0, centerY: 0, centerZ: -8, radius: 1 },
        { slot: 30, batchId: 2, centerX: 0, centerY: 0, centerZ: 0, radius: 1 },
        { slot: 40, batchId: 3, centerX: 0, centerY: 0, centerZ: -20, radius: 1 },
      ];

      // Camera at +Z looking toward -Z: z=-20 is farthest, z=+5 is nearest
      const camFront = new PerspectiveCamera({ position: [0, 0, 15], target: [0, 0, 0] });
      const sortedFront = sortTransparentDrawablesBackToFront(makeItems(), camFront.viewMatrix);
      expect(sortedFront.map((i) => i.slot)).toEqual([40, 20, 30, 10]);

      // Camera moved to -Z looking toward +Z: exact order reverses! (z=+5 is farthest, z=-20 is nearest)
      const camBack = new PerspectiveCamera({ position: [0, 0, -35], target: [0, 0, 0] });
      const sortedBack = sortTransparentDrawablesBackToFront(makeItems(), camBack.viewMatrix);
      expect(sortedBack.map((i) => i.slot)).toEqual([10, 30, 20, 40]);
    });
  });

  describe('sRGB vs. Linear Color Space Policy & Tight Shadow Frustum / normalBias', () => {
    it('strictly enforces rgba8unorm-srgb for color/emissive textures and rgba8unorm for linear data textures', () => {
      const srgbSemantics: PBRTextureSemantic[] = ['baseColor', 'albedo', 'emissive'];
      const linearSemantics: PBRTextureSemantic[] = ['normal', 'metallicRoughness', 'occlusion', 'data'];

      for (const s of srgbSemantics) {
        expect(resolveTextureFormatForSemantic(s)).toBe('rgba8unorm-srgb');
        expect(isSrgbTextureSemantic(s)).toBe(true);
      }
      for (const l of linearSemantics) {
        expect(resolveTextureFormatForSemantic(l)).toBe('rgba8unorm');
        expect(isSrgbTextureSemantic(l)).toBe(false);
      }
    });

    it('configures default normalBias and fits tight scene-AABB shadow frustum inside WebGPU NDC [0,1]', () => {
      const rig = new LightRig();
      expect(rig.directional.normalBias).toBeCloseTo(0.025, 5);
      rig.setDirectionalLight({ direction: [-0.5, -0.8, -0.35], normalBias: 0.03 });
      expect(rig.directional.normalBias).toBeCloseTo(0.03, 5);

      const min: [number, number, number] = [-3, 0, -4];
      const max: [number, number, number] = [5, 6, 2];
      const fit = rig.fitShadowFrustumToAABB(min, max, 0.05, 2048);

      // Tight frustum must be far tighter than the default 116m wide volume
      expect(fit.right - fit.left).toBeLessThan(20);
      expect(fit.top - fit.bottom).toBeLessThan(20);
      expect(fit.far - fit.near).toBeLessThan(25);
      expect(fit.texelWorldSize).toBeLessThan(0.02);

      // Every single one of the 8 AABB corners must project cleanly within WebGPU clip bounds
      const vp = fit.viewProjMatrix;
      for (const x of [min[0], max[0]]) {
        for (const y of [min[1], max[1]]) {
          for (const z of [min[2], max[2]]) {
            const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
            const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
            const cz = vp[2] * x + vp[6] * y + vp[10] * z + vp[14];
            const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
            expect(cx / cw).toBeGreaterThanOrEqual(-1.01);
            expect(cx / cw).toBeLessThanOrEqual(1.01);
            expect(cy / cw).toBeGreaterThanOrEqual(-1.01);
            expect(cy / cw).toBeLessThanOrEqual(1.01);
            expect(cz / cw).toBeGreaterThanOrEqual(0.0);
            expect(cz / cw).toBeLessThanOrEqual(1.0);
          }
        }
      }

      // Standalone helper matches method result
      const standalone = computeTightShadowFrustum(rig.directional.direction, min, max);
      expect(standalone.far - standalone.near).toBeCloseTo(fit.far - fit.near, 4);
    });
  });

  describe('WGSL Shader Invariants, 16-Byte Uniform Alignment & Reserved-Keyword Scanner', () => {
    it('enforces normalBias, inverse-transpose normal matrix, parity-aware front_facing, tangent.w & alphaCutoff discard in WGSL', () => {
      for (const shader of [PBR_UNTEXTURED_WGSL, PBR_WGSL, PBR_SKINNED_WGSL]) {
        expect(shader).toContain('computeNormalFrame');
        expect(shader).toContain('computeNormalBiasedShadowCoord');
        expect(shader).toContain('scene.shadowParams.x');
        expect(shader).toContain('@builtin(front_facing)');
        expect(shader).toContain('in.detParity');
        expect(shader).toContain('isDoubleSided && !effectiveFront');
        expect(shader).toContain('if (alphaMode == 1u && alpha < mat.extra.x)');
        expect(shader).toContain('discard;');
      }
      for (const texShader of [PBR_WGSL, PBR_SKINNED_WGSL]) {
        expect(texShader).toContain('cross(rawN, T) * in.tangentSign');
        expect(texShader).toContain('in.tangent.w * nf.detSign');
      }
    });

    it('statically verifies 16-byte WGSL alignment and 256-byte dynamic-offset stride across all uniform & storage structs', () => {
      const post = getPostProcessShaderSources();
      const checks: Array<{ source: string; name: string; expectedBytes: number; mustAlign16: boolean }> = [
        { source: CULL_WGSL, name: 'CullUniforms', expectedBytes: CULL_UNIFORM_BYTES, mustAlign16: true },
        { source: PBR_WGSL, name: 'SceneUniforms', expectedBytes: SCENE_UNIFORM_BYTES, mustAlign16: true },
        { source: PBR_WGSL, name: 'SpotShadowUniform', expectedBytes: 80, mustAlign16: true },
        { source: PBR_WGSL, name: 'MaterialGPU', expectedBytes: MATERIAL_STRIDE_BYTES, mustAlign16: true },
        { source: PBR_WGSL, name: 'PointLightGPU', expectedBytes: POINT_LIGHT_STRIDE_BYTES, mustAlign16: true },
        { source: PBR_SKINNED_WGSL, name: 'SkinVertex', expectedBytes: SKIN_VERTEX_STRIDE_BYTES, mustAlign16: true },
        { source: post.ssaoSingle, name: 'SsaoUniforms', expectedBytes: 32, mustAlign16: true },
        { source: post.atmosSsrSingle, name: 'AtmosUniforms', expectedBytes: 176, mustAlign16: true },
        { source: post.blur, name: 'BlurParams', expectedBytes: 16, mustAlign16: true },
        { source: post.composite, name: 'CompositeParams', expectedBytes: 48, mustAlign16: true },
        { source: IBL_SHADER_SOURCES.envPrefilter, name: 'EnvParams', expectedBytes: 16, mustAlign16: false },
        { source: PARTICLE_SHADER_SOURCES.compute, name: 'Particle', expectedBytes: 32, mustAlign16: true },
        { source: PARTICLE_SHADER_SOURCES.compute, name: 'SimParams', expectedBytes: 64, mustAlign16: true },
        { source: PARTICLE_SHADER_SOURCES.render, name: 'RenderUniforms', expectedBytes: 112, mustAlign16: true },
      ];

      expect(SCENE_UNIFORM_BYTES).toBe(SCENE_UNIFORM_FLOATS * 4);
      expect(DRAW_BATCH_DYNAMIC_STRIDE % 256).toBe(0);

      for (const c of checks) {
        const layout = computeWgslStructLayout(c.source, c.name);
        expect(layout.totalSize).toBe(c.expectedBytes);
        expect(layout.totalSize % 16).toBe(0);
        if (c.mustAlign16) {
          for (const f of layout.fields) {
            expect(f.offset % 16).toBe(0);
          }
        }
      }
    });

    it('contains zero WGSL reserved words as identifiers across every shader in the engine', () => {
      const reservedWords = [
        'NULL', 'Self', 'abstract', 'active', 'alignas', 'alignof', 'as', 'asm', 'async',
        'attribute', 'auto', 'await', 'become', 'cast', 'catch', 'class', 'coherent',
        'column_major', 'common', 'compile', 'concept', 'crate', 'debugger', 'decltype',
        'delete', 'demote', 'do', 'enum', 'explicit', 'export', 'extends', 'extern',
        'external', 'fallthrough', 'filter', 'final', 'finally', 'friend', 'from', 'get',
        'goto', 'groupshared', 'highp', 'impl', 'implements', 'import', 'inline',
        'instanceof', 'interface', 'layout', 'lowp', 'macro', 'match', 'mediump', 'meta',
        'mod', 'module', 'move', 'mut', 'mutable', 'namespace', 'new', 'nil', 'noexcept',
        'noinline', 'null', 'nullptr', 'of', 'operator', 'package', 'partition', 'pass',
        'patch', 'precise', 'precision', 'priv', 'protected', 'pub', 'public', 'readonly',
        'ref', 'register', 'require', 'resource', 'restrict', 'self', 'set', 'shared',
        'sizeof', 'smooth', 'snorm', 'static', 'std', 'subroutine', 'super', 'target',
        'template', 'this', 'throw', 'trait', 'try', 'type', 'typedef', 'typename',
        'typeof', 'union', 'unless', 'unorm', 'unsafe', 'unsized', 'use', 'using',
        'varying', 'virtual', 'volatile', 'wgsl', 'where', 'with', 'writeonly', 'yield',
      ];
      const declRegex = new RegExp(
        `\\b(?:let|var|const|fn)\\s+(${reservedWords.join('|')})\\b`,
      );

      const post = getPostProcessShaderSources();
      const allShaders: Record<string, string> = {
        CULL_WGSL,
        SHADOW_STATIC_WGSL,
        SHADOW_SKINNED_WGSL,
        SKY_WGSL,
        PBR_UNTEXTURED_WGSL,
        PBR_WGSL,
        PBR_SKINNED_WGSL,
        ...post,
        ...IBL_SHADER_SOURCES,
        ...PARTICLE_SHADER_SOURCES,
      };

      for (const [name, src] of Object.entries(allShaders)) {
        const match = src.match(declRegex);
        expect(match, `Shader ${name} used reserved WGSL keyword: ${match?.[1]}`).toBeNull();
      }
    });
  });

  describe('0x0 / NaN Resize Guard, device.lost Recovery & Idempotent dispose()', () => {
    it('sanitizes 0x0, negative, NaN, Infinity, and > maxTextureDimension2D surface dimensions cleanly', () => {
      expect(sanitizeSurfaceDimensions(0, 0)).toEqual({ width: 0, height: 0, valid: false });
      expect(sanitizeSurfaceDimensions(0, 600)).toEqual({ width: 0, height: 0, valid: false });
      expect(sanitizeSurfaceDimensions(-320, 240)).toEqual({ width: 0, height: 0, valid: false });
      expect(sanitizeSurfaceDimensions(Number.NaN, 720)).toEqual({ width: 0, height: 0, valid: false });
      expect(sanitizeSurfaceDimensions(1280, Number.POSITIVE_INFINITY)).toEqual({ width: 0, height: 0, valid: false });
      expect(sanitizeSurfaceDimensions(16384, 99999, 8192)).toEqual({ width: 8192, height: 8192, valid: true });
      expect(sanitizeSurfaceDimensions(1280.9, 720.4, 8192)).toEqual({ width: 1280, height: 720, valid: true });
    });

    it('suspends on 0x0/NaN resize, recovers cleanly on device.lost, and keeps double-dispose() 100% idempotent', async () => {
      const wasm = await loadBaryWasm();
      const world = new WasmWorld(wasm, 64);

      const createMockDevice = () => {
        let resolveLost!: (info: GPUDeviceLostInfo) => void;
        const lost = new Promise<GPUDeviceLostInfo>((res) => {
          resolveLost = res;
        });
        const listeners = new Map<string, Set<(ev: Event) => void>>();
        const device = {
          limits: { maxTextureDimension2D: 4096 },
          lost,
          addEventListener(type: string, fn: (ev: Event) => void) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)!.add(fn);
          },
          removeEventListener(type: string, fn: (ev: Event) => void) {
            listeners.get(type)?.delete(fn);
          },
          emitUncapturedError(message: string) {
            for (const fn of listeners.get('uncapturederror') ?? []) {
              fn({ error: { message } } as unknown as Event);
            }
          },
          triggerLost(reason: GPUDeviceLostReason = 'unknown', message = 'GPU reset') {
            resolveLost({ reason, message } as GPUDeviceLostInfo);
          },
        };
        return device;
      };

      const createMockRenderer = (format: GPUTextureFormat = 'bgra8unorm') => {
        let disposed = false;
        const disposeSpy = vi.fn(() => {
          if (disposed) return;
          disposed = true;
        });
        const renderSpy = vi.fn(() => ({ uploadedBytes: 64, drawCalls: 1, gpuUploadMs: 0.1 }));
        const renderer = {
          format,
          renderFrame: renderSpy,
          dispose: disposeSpy,
          getRendererOptionsSnapshot: () => ({ exposure: 1.2, shadows: true }),
          meshes: [],
          batches: [],
        } as unknown as WebGPURenderer;
        return { renderer, renderSpy, disposeSpy };
      };

      const mockCanvas = {
        width: 800,
        height: 600,
        clientWidth: 800,
        clientHeight: 600,
        isConnected: false,
        getBoundingClientRect: () => ({ width: 800, height: 600 }),
        getContext: () => ({ configure: vi.fn() }),
      } as unknown as HTMLCanvasElement;

      const dev1 = createMockDevice();
      const ren1 = createMockRenderer();
      const onDeviceLost = vi.fn();
      const onDeviceRestored = vi.fn();
      const onUncapturedError = vi.fn();

      const engine = new BaryEngine(
        mockCanvas,
        dev1 as unknown as GPUDevice,
        ren1.renderer,
        world,
        {
          canvas: mockCanvas,
          onDeviceLost,
          onDeviceRestored,
          onUncapturedError,
          autoRecoverDevice: false, // trigger recovery explicitly in test
        },
      );

      // 1. Normal render works
      engine.render(0.016);
      expect(ren1.renderSpy).toHaveBeenCalledTimes(1);

      // 2. Zero-size & NaN resize suspend rendering cleanly without crashing
      expect(engine.resize(0, 0)).toBe(false);
      expect(engine.isSurfaceSuspended).toBe(true);
      engine.render(0.016);
      expect(ren1.renderSpy).toHaveBeenCalledTimes(1); // skipped while suspended!

      expect(engine.resize(Number.NaN, 500)).toBe(false);
      expect(engine.isSurfaceSuspended).toBe(true);

      // 3. Oversized resize clamps cleanly to device.limits.maxTextureDimension2D (4096) & resumes
      expect(engine.resize(9999, 5000)).toBe(true);
      expect(engine.isSurfaceSuspended).toBe(false);
      expect(mockCanvas.width).toBe(4096);
      expect(mockCanvas.height).toBe(4096);
      engine.render(0.016);
      expect(ren1.renderSpy).toHaveBeenCalledTimes(2);

      // 4. Uncaptured error callback fires
      dev1.emitUncapturedError('validation warning test');
      expect(onUncapturedError).toHaveBeenCalledTimes(1);

      // 5. Device loss pauses rendering and invokes onDeviceLost
      dev1.triggerLost('unknown', 'simulated GPU driver reset');
      await Promise.resolve();
      await Promise.resolve();
      expect(onDeviceLost).toHaveBeenCalledTimes(1);
      expect(engine.isDeviceLost).toBe(true);
      engine.render(0.016);
      expect(ren1.renderSpy).toHaveBeenCalledTimes(2); // skipped while lost!

      // 6. Clean GPU recovery restores device, swaps renderer, marks world/materials dirty, fires onDeviceRestored
      const dev2 = createMockDevice();
      const ren2 = createMockRenderer();
      const recovered = await engine.recoverDevice(async () => ({
        device: dev2 as unknown as GPUDevice,
        renderer: ren2.renderer,
        format: 'bgra8unorm',
      }));
      expect(recovered).toBe(true);
      expect(engine.isDeviceLost).toBe(false);
      expect(engine.device).toBe(dev2);
      expect(engine.renderer).toBe(ren2.renderer);
      expect(engine.scene.renderer).toBe(ren2.renderer);
      expect(onDeviceRestored).toHaveBeenCalledWith(dev2);
      expect(ren1.disposeSpy).toHaveBeenCalledTimes(1);

      engine.render(0.016);
      expect(ren2.renderSpy).toHaveBeenCalledTimes(1);

      // 7. Double dispose() is 100% idempotent and never throws
      engine.dispose();
      expect(engine.isDisposed).toBe(true);
      expect(() => engine.dispose()).not.toThrow();
      expect(ren2.disposeSpy).toHaveBeenCalledTimes(1);
      // Rendering after dispose is a clean no-op
      engine.render(0.016);
      expect(ren2.renderSpy).toHaveBeenCalledTimes(1);
    });
  });
});
