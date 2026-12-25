import type { ColorRGB, ColorRGBA } from '../math/types.js';

export const MATERIAL_FLOATS = 12; // 48 bytes = 3 x vec4f
export const MATERIAL_STRIDE_BYTES = MATERIAL_FLOATS * 4;
export const MAX_MATERIALS = 4096;

export const MAT_TEX_BASE_COLOR = 1 << 0;
export const MAT_TEX_NORMAL = 1 << 1;
export const MAT_TEX_METALLIC_ROUGHNESS = 1 << 2;

export interface PBRMaterialDescriptor {
  baseColor?: ColorRGBA;
  metallic?: number;
  roughness?: number;
  emissive?: ColorRGB;
  normalScale?: number;
  aoStrength?: number;
  /** Internal texture flags bitmask set by Scene when binding textures. */
  texFlags?: number;
  /** Optional texture set group id (0 = untextured mega-batch). */
  textureGroupId?: number;
}

export class MaterialTable {
  private readonly buffer = new Float32Array(MAX_MATERIALS * MATERIAL_FLOATS);
  private readonly textureGroups = new Uint32Array(MAX_MATERIALS);
  private count = 0;
  dirty = true;

  constructor() {
    // Material 0: crisp default PBR clay material
    this.register({
      baseColor: [0.85, 0.86, 0.89, 1.0],
      metallic: 0.08,
      roughness: 0.55,
      emissive: [0, 0, 0],
    });
  }

  get materialCount(): number {
    return this.count;
  }

  register(desc: PBRMaterialDescriptor = {}): number {
    if (this.count >= MAX_MATERIALS) {
      throw new Error(`Exceeded maximum material limit (${MAX_MATERIALS})`);
    }
    const id = this.count++;
    this.write(id, desc);
    return id;
  }

  update(id: number, desc: Partial<PBRMaterialDescriptor>): void {
    if (id < 0 || id >= this.count) return;
    const o = id * MATERIAL_FLOATS;
    if (desc.baseColor) {
      this.buffer[o] = desc.baseColor[0];
      this.buffer[o + 1] = desc.baseColor[1];
      this.buffer[o + 2] = desc.baseColor[2];
      this.buffer[o + 3] = desc.baseColor[3];
    }
    if (desc.metallic !== undefined) this.buffer[o + 4] = desc.metallic;
    if (desc.roughness !== undefined) this.buffer[o + 5] = desc.roughness;
    if (desc.texFlags !== undefined) this.buffer[o + 6] = desc.texFlags;
    if (desc.normalScale !== undefined) this.buffer[o + 7] = desc.normalScale;
    if (desc.emissive) {
      this.buffer[o + 8] = desc.emissive[0];
      this.buffer[o + 9] = desc.emissive[1];
      this.buffer[o + 10] = desc.emissive[2];
    }
    if (desc.aoStrength !== undefined) this.buffer[o + 11] = desc.aoStrength;
    if (desc.textureGroupId !== undefined) this.textureGroups[id] = desc.textureGroupId >>> 0;
    this.dirty = true;
  }

  textureGroupOf(id: number): number {
    return id >= 0 && id < this.count ? this.textureGroups[id] : 0;
  }

  private write(id: number, desc: PBRMaterialDescriptor): void {
    const o = id * MATERIAL_FLOATS;
    const bc = desc.baseColor ?? [1, 1, 1, 1];
    const em = desc.emissive ?? [0, 0, 0];
    this.buffer[o] = bc[0];
    this.buffer[o + 1] = bc[1];
    this.buffer[o + 2] = bc[2];
    this.buffer[o + 3] = bc[3];
    this.buffer[o + 4] = desc.metallic ?? 0.1;
    this.buffer[o + 5] = Math.max(0.04, desc.roughness ?? 0.5);
    this.buffer[o + 6] = desc.texFlags ?? 0;
    this.buffer[o + 7] = desc.normalScale ?? 1.0;
    this.buffer[o + 8] = em[0];
    this.buffer[o + 9] = em[1];
    this.buffer[o + 10] = em[2];
    this.buffer[o + 11] = desc.aoStrength ?? 1.0;
    this.textureGroups[id] = (desc.textureGroupId ?? 0) >>> 0;
    this.dirty = true;
  }

  dataView(): Float32Array {
    return this.buffer.subarray(0, Math.max(1, this.count) * MATERIAL_FLOATS);
  }
}
