import type { ColorRGB, ColorRGBA, Vec3Tuple } from '../math/types.js';
import { ALPHA_BLEND, ALPHA_MASK, ALPHA_OPAQUE } from '../wasm/kernel.js';

export const MATERIAL_FLOATS = 44; // 176 bytes = 11 x vec4f (16-byte WGSL aligned)
export const MATERIAL_STRIDE_BYTES = MATERIAL_FLOATS * 4;
export const MAX_MATERIALS = 4096;

export const MAT_TEX_BASE_COLOR = 1 << 0;
export const MAT_TEX_NORMAL = 1 << 1;
export const MAT_TEX_METALLIC_ROUGHNESS = 1 << 2;
export const MAT_TEX_OCCLUSION = 1 << 3;
export const MAT_TEX_EMISSIVE = 1 << 4;
/** `KHR_materials_unlit`: bypasses direct/IBL lighting and renders constant baseColor (+ emissive). */
export const MAT_FLAG_UNLIT = 1 << 5;

export type AlphaModeName = 'opaque' | 'mask' | 'blend';
export type AlphaModeInput = AlphaModeName | 'OPAQUE' | 'MASK' | 'BLEND' | number;

/** Normalizes string (`'opaque' | 'mask' | 'blend'`) or numeric glTF alpha mode into GPU enum (`0 | 1 | 2`). */
export function normalizeAlphaMode(mode?: AlphaModeInput): number {
  if (mode === undefined || mode === null) return ALPHA_OPAQUE;
  if (typeof mode === 'number') {
    if (mode === ALPHA_MASK) return ALPHA_MASK;
    if (mode === ALPHA_BLEND) return ALPHA_BLEND;
    return ALPHA_OPAQUE;
  }
  const lower = mode.toLowerCase();
  if (lower === 'mask') return ALPHA_MASK;
  if (lower === 'blend') return ALPHA_BLEND;
  return ALPHA_OPAQUE;
}

export function alphaModeToName(mode: number): AlphaModeName {
  if (mode === ALPHA_MASK) return 'mask';
  if (mode === ALPHA_BLEND) return 'blend';
  return 'opaque';
}

export interface PBRMaterialDescriptor {
  baseColor?: ColorRGBA;
  metallic?: number;
  roughness?: number;
  emissive?: ColorRGB;
  /** `KHR_materials_emissive_strength` HDR radiance multiplier (`>= 0`, default `1.0`). */
  emissiveStrength?: number;
  /** `KHR_materials_ior` index of refraction (`0` = zero-F0 matte, or `>= 1.0`, default `1.5`). */
  ior?: number;
  /** `KHR_materials_unlit` constant-color shading mode (default `false`). */
  unlit?: boolean;
  /** `KHR_materials_clearcoat` clearcoat layer intensity (`0..1`, default `0`). */
  clearcoat?: number;
  /** `KHR_materials_clearcoat` clearcoat roughness (`0..1`, default `0.04`). */
  clearcoatRoughness?: number;
  /** `KHR_materials_sheen` linear microfiber sheen color (`[0, 0, 0]` = disabled). */
  sheenColor?: ColorRGB;
  /** `KHR_materials_sheen` microfiber roughness (`0..1`, default `0.5`). */
  sheenRoughness?: number;
  /** `KHR_materials_specular` dielectric specular intensity (`0..1`, default `1.0`). */
  specularFactor?: number;
  /** `KHR_materials_specular` dielectric specular RGB tint (`>= 0`, default `[1, 1, 1]`). */
  specularColor?: ColorRGB;
  /** `KHR_materials_iridescence` thin-film interference strength (`0..1`, default `0`). */
  iridescence?: number;
  /** `KHR_materials_iridescence` thin-film refractive index (`1..3`, default `1.3`). */
  iridescenceIor?: number;
  /** `KHR_materials_iridescence` thin-film thickness in nanometers (`0..1200`, default `400`). */
  iridescenceThickness?: number;
  /** `KHR_materials_anisotropy` brushed-surface strength (`0..1`, default `0`). */
  anisotropy?: number;
  /** `KHR_materials_anisotropy` tangent-space rotation angle in radians (default `0`). */
  anisotropyRotation?: number;
  /** `KHR_materials_transmission` dielectric glass transmission (`0..1`, default `0`). */
  transmission?: number;
  /** `KHR_materials_volume` solid volume thickness in meters (`>= 0`, `0` = thin-walled). */
  thicknessFactor?: number;
  /** `KHR_materials_volume` Beer-Lambert attenuation distance in meters (`Infinity` = none). */
  attenuationDistance?: number;
  /** `KHR_materials_volume` linear RGB absorption color at `attenuationDistance` (default `[1, 1, 1]`). */
  attenuationColor?: ColorRGB;
  /** `KHR_materials_dispersion` chromatic glass dispersion (`20 / Abbe`, default `0`). */
  dispersion?: number;
  /** Real-time wrap-diffuse & backlit subsurface scattering weight (`0..1`, default `0`). */
  subsurface?: number;
  /** Linear subsurface scatter tint color (default `[1, 0.88, 0.78]`). */
  subsurfaceColor?: ColorRGB;
  /** RGB mean-free-path scatter radius ratio (default `[1.0, 0.35, 0.18]`). */
  subsurfaceRadius?: Vec3Tuple;
  normalScale?: number;
  aoStrength?: number;
  /** `'opaque' | 'mask' | 'blend'` or numeric `0 = OPAQUE, 1 = MASK, 2 = BLEND`. */
  alphaMode?: AlphaModeInput;
  /** Alpha discard threshold used when `alphaMode` is `'mask'` (default `0.5`). */
  alphaCutoff?: number;
  /** Disables backface culling and flips shading normal via `@builtin(front_facing)` on backfaces. */
  doubleSided?: boolean;
  /** `0` for `TEXCOORD_0`, `1` for `TEXCOORD_1`. */
  occlusionTexCoord?: number;
  /** Bitmask of `MAT_TEX_*` / `MAT_FLAG_*` flags. */
  texFlags?: number;
  /** Texture bind group id (0 = untextured fast-path). */
  textureGroupId?: number;
}

/** Sanitizes `KHR_materials_ior` value (`0.0` = zero-F0 dielectric, or `>= 1.0`, default `1.5`). */
export function normalizeIor(ior?: number): number {
  if (ior === undefined || !Number.isFinite(ior)) return 1.5;
  if (ior <= 0) return 0.0;
  return Math.max(1.0, ior);
}

/** Computes physical dielectric F0 from index of refraction (`ior = 1.5 -> 0.04`, `ior = 0 -> 0`). */
export function dielectricF0FromIor(ior: number): number {
  if (!Number.isFinite(ior) || ior <= 0.001) return 0.0;
  const clamped = Math.max(1.0, ior);
  const r = (clamped - 1.0) / (clamped + 1.0);
  return Math.min(1.0, Math.max(0.0, r * r));
}

/**
 * Evaluates exact Khronos `KHR_materials_volume` Beer-Lambert transmittance:
 * `T(c, d, L) = c^(d / L)` where `d = thicknessFactor` and `L = attenuationDistance`.
 */
export function computeBeerLambertAttenuation(
  attenuationColor: ColorRGB,
  thickness: number,
  attenuationDistance: number,
): ColorRGB {
  if (!Number.isFinite(thickness) || thickness <= 0 || !Number.isFinite(attenuationDistance) || attenuationDistance <= 0) {
    return [1, 1, 1];
  }
  const depth = Math.min(thickness / attenuationDistance, 24.0);
  const evalCh = (v: number) => Math.exp(Math.log(Math.min(1, Math.max(1e-4, v))) * depth);
  return [evalCh(attenuationColor[0]), evalCh(attenuationColor[1]), evalCh(attenuationColor[2])];
}

/**
 * Computes Khronos `KHR_materials_dispersion` RGB refractive indices `(iorR, iorG, iorB)`
 * from base `ior` and `dispersion = 20 / AbbeNumber` (`halfSpread = (ior - 1) * 0.025 * dispersion`).
 */
export function computeDispersionIors(ior: number, dispersion: number): [number, number, number] {
  const baseIor = Math.max(1.01, Number.isFinite(ior) ? ior : 1.5);
  const disp = Number.isFinite(dispersion) && dispersion > 0 ? Math.min(dispersion, 20.0) : 0.0;
  const halfSpread = (baseIor - 1.0) * 0.025 * disp;
  return [Math.max(1.01, baseIor - halfSpread), baseIor, baseIor + halfSpread];
}

export class MaterialTable {
  private readonly buffer = new Float32Array(MAX_MATERIALS * MATERIAL_FLOATS);
  private readonly textureGroups = new Uint32Array(MAX_MATERIALS);
  private readonly alphaModes = new Uint8Array(MAX_MATERIALS);
  private readonly doubleSidedFlags = new Uint8Array(MAX_MATERIALS);
  private readonly thicknesses = new Float32Array(MAX_MATERIALS);
  private readonly attenuationDistances = new Float32Array(MAX_MATERIALS);
  private readonly anisotropyRotations = new Float32Array(MAX_MATERIALS);
  private readonly subsurfaceColors = new Float32Array(MAX_MATERIALS * 3);
  private readonly subsurfaceRadii = new Float32Array(MAX_MATERIALS * 3);
  private count = 0;
  dirty = true;

  constructor() {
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
    if (desc.roughness !== undefined) this.buffer[o + 5] = Math.max(0.04, desc.roughness);
    if (desc.texFlags !== undefined) {
      const preservedUnlit = desc.unlit === undefined ? (this.buffer[o + 6] & MAT_FLAG_UNLIT) : 0;
      this.buffer[o + 6] = desc.texFlags | preservedUnlit;
    }
    if (desc.unlit !== undefined) {
      const curFlags = this.buffer[o + 6] | 0;
      this.buffer[o + 6] = desc.unlit ? (curFlags | MAT_FLAG_UNLIT) : (curFlags & ~MAT_FLAG_UNLIT);
    }
    if (desc.normalScale !== undefined) this.buffer[o + 7] = desc.normalScale;
    if (desc.emissive) {
      this.buffer[o + 8] = desc.emissive[0];
      this.buffer[o + 9] = desc.emissive[1];
      this.buffer[o + 10] = desc.emissive[2];
    }
    if (desc.aoStrength !== undefined) this.buffer[o + 11] = desc.aoStrength;
    if (desc.alphaCutoff !== undefined) this.buffer[o + 12] = desc.alphaCutoff;
    if (desc.occlusionTexCoord !== undefined) this.buffer[o + 13] = desc.occlusionTexCoord;
    if (desc.doubleSided !== undefined) {
      this.buffer[o + 14] = desc.doubleSided ? 1 : 0;
      this.doubleSidedFlags[id] = desc.doubleSided ? 1 : 0;
    }
    if (desc.alphaMode !== undefined) {
      const normalized = normalizeAlphaMode(desc.alphaMode);
      this.buffer[o + 15] = normalized;
      this.alphaModes[id] = normalized;
    }
    if (desc.ior !== undefined) this.buffer[o + 16] = normalizeIor(desc.ior);
    if (desc.emissiveStrength !== undefined) {
      this.buffer[o + 17] = Number.isFinite(desc.emissiveStrength) ? Math.max(0.0, desc.emissiveStrength) : 1.0;
    }
    if (desc.clearcoat !== undefined) {
      this.buffer[o + 18] = Number.isFinite(desc.clearcoat) ? Math.min(1.0, Math.max(0.0, desc.clearcoat)) : 0.0;
    }
    if (desc.clearcoatRoughness !== undefined) {
      this.buffer[o + 19] = Number.isFinite(desc.clearcoatRoughness)
        ? Math.min(1.0, Math.max(0.03, desc.clearcoatRoughness))
        : 0.04;
    }
    if (desc.sheenColor) {
      this.buffer[o + 20] = Math.min(1.0, Math.max(0.0, desc.sheenColor[0]));
      this.buffer[o + 21] = Math.min(1.0, Math.max(0.0, desc.sheenColor[1]));
      this.buffer[o + 22] = Math.min(1.0, Math.max(0.0, desc.sheenColor[2]));
    }
    if (desc.sheenRoughness !== undefined) {
      this.buffer[o + 23] = Number.isFinite(desc.sheenRoughness)
        ? Math.min(1.0, Math.max(0.0, desc.sheenRoughness))
        : 0.5;
    }
    if (desc.specularColor) {
      this.buffer[o + 24] = Math.max(0.0, desc.specularColor[0]);
      this.buffer[o + 25] = Math.max(0.0, desc.specularColor[1]);
      this.buffer[o + 26] = Math.max(0.0, desc.specularColor[2]);
    }
    if (desc.specularFactor !== undefined) {
      this.buffer[o + 27] = Number.isFinite(desc.specularFactor)
        ? Math.min(1.0, Math.max(0.0, desc.specularFactor))
        : 1.0;
    }
    if (desc.iridescence !== undefined) {
      this.buffer[o + 28] = Number.isFinite(desc.iridescence)
        ? Math.min(1.0, Math.max(0.0, desc.iridescence))
        : 0.0;
    }
    if (desc.iridescenceIor !== undefined) {
      this.buffer[o + 29] = Number.isFinite(desc.iridescenceIor)
        ? Math.min(3.0, Math.max(1.0, desc.iridescenceIor))
        : 1.3;
    }
    if (desc.iridescenceThickness !== undefined) {
      this.buffer[o + 30] = Number.isFinite(desc.iridescenceThickness)
        ? Math.min(1200.0, Math.max(0.0, desc.iridescenceThickness))
        : 400.0;
    }
    if (desc.transmission !== undefined) {
      const tr = Number.isFinite(desc.transmission) ? Math.min(1.0, Math.max(0.0, desc.transmission)) : 0.0;
      this.buffer[o + 31] = tr;
      if (tr > 0.01 && desc.alphaMode === undefined && this.alphaModes[id] === ALPHA_OPAQUE) {
        this.buffer[o + 15] = ALPHA_BLEND;
        this.alphaModes[id] = ALPHA_BLEND;
      }
    }
    if (desc.anisotropy !== undefined) {
      this.buffer[o + 32] = Number.isFinite(desc.anisotropy)
        ? Math.min(1.0, Math.max(0.0, desc.anisotropy))
        : 0.0;
    }
    if (desc.anisotropyRotation !== undefined) {
      const rot = Number.isFinite(desc.anisotropyRotation) ? desc.anisotropyRotation : 0.0;
      this.buffer[o + 33] = Math.cos(rot);
      this.buffer[o + 34] = Math.sin(rot);
      this.anisotropyRotations[id] = rot;
    }
    if (desc.dispersion !== undefined) {
      this.buffer[o + 35] = Number.isFinite(desc.dispersion)
        ? Math.min(20.0, Math.max(0.0, desc.dispersion))
        : 0.0;
    }
    if (desc.attenuationColor) {
      this.buffer[o + 36] = Math.min(1.0, Math.max(0.0, desc.attenuationColor[0]));
      this.buffer[o + 37] = Math.min(1.0, Math.max(0.0, desc.attenuationColor[1]));
      this.buffer[o + 38] = Math.min(1.0, Math.max(0.0, desc.attenuationColor[2]));
    }
    if (desc.subsurface !== undefined || desc.subsurfaceColor || desc.subsurfaceRadius) {
      const s3 = id * 3;
      if (desc.subsurfaceColor) {
        this.subsurfaceColors[s3] = Math.min(1.0, Math.max(0.0, desc.subsurfaceColor[0]));
        this.subsurfaceColors[s3 + 1] = Math.min(1.0, Math.max(0.0, desc.subsurfaceColor[1]));
        this.subsurfaceColors[s3 + 2] = Math.min(1.0, Math.max(0.0, desc.subsurfaceColor[2]));
      }
      if (desc.subsurfaceRadius) {
        this.subsurfaceRadii[s3] = Math.max(0.0, desc.subsurfaceRadius[0]);
        this.subsurfaceRadii[s3 + 1] = Math.max(0.0, desc.subsurfaceRadius[1]);
        this.subsurfaceRadii[s3 + 2] = Math.max(0.0, desc.subsurfaceRadius[2]);
      }
      if (desc.subsurface !== undefined) {
        this.buffer[o + 43] = Number.isFinite(desc.subsurface) ? Math.min(1.0, Math.max(0.0, desc.subsurface)) : 0.0;
      }
      const r0 = this.subsurfaceRadii[s3];
      const r1 = this.subsurfaceRadii[s3 + 1];
      const r2 = this.subsurfaceRadii[s3 + 2];
      const maxR = Math.max(r0, r1, r2, 1e-4);
      this.buffer[o + 40] = this.subsurfaceColors[s3] * (r0 / maxR);
      this.buffer[o + 41] = this.subsurfaceColors[s3 + 1] * (r1 / maxR);
      this.buffer[o + 42] = this.subsurfaceColors[s3 + 2] * (r2 / maxR);
    }
    if (desc.thicknessFactor !== undefined || desc.attenuationDistance !== undefined) {
      if (desc.thicknessFactor !== undefined) {
        this.thicknesses[id] = Number.isFinite(desc.thicknessFactor) ? Math.max(0.0, desc.thicknessFactor) : 0.0;
      }
      if (desc.attenuationDistance !== undefined) {
        this.attenuationDistances[id] =
          Number.isFinite(desc.attenuationDistance) && desc.attenuationDistance > 0
            ? desc.attenuationDistance
            : Infinity;
      }
      const d = this.thicknesses[id];
      const L = this.attenuationDistances[id];
      this.buffer[o + 39] = d > 0 && Number.isFinite(L) && L > 0 ? d / L : 0.0;
    }
    if (desc.textureGroupId !== undefined) this.textureGroups[id] = desc.textureGroupId >>> 0;
    this.dirty = true;
  }

  textureGroupOf(id: number): number {
    return id >= 0 && id < this.count ? this.textureGroups[id] : 0;
  }

  alphaModeOf(id: number): number {
    return id >= 0 && id < this.count ? this.alphaModes[id] : ALPHA_OPAQUE;
  }

  alphaModeNameOf(id: number): AlphaModeName {
    return alphaModeToName(this.alphaModeOf(id));
  }

  alphaCutoffOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 12] : 0.5;
  }

  isDoubleSided(id: number): boolean {
    return id >= 0 && id < this.count ? this.doubleSidedFlags[id] !== 0 : false;
  }

  iorOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 16] : 1.5;
  }

  emissiveStrengthOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 17] : 1.0;
  }

  isUnlit(id: number): boolean {
    return id >= 0 && id < this.count ? ((this.buffer[id * MATERIAL_FLOATS + 6] | 0) & MAT_FLAG_UNLIT) !== 0 : false;
  }

  clearcoatOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 18] : 0.0;
  }

  clearcoatRoughnessOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 19] : 0.04;
  }

  sheenColorOf(id: number): ColorRGB {
    if (id < 0 || id >= this.count) return [0, 0, 0];
    const o = id * MATERIAL_FLOATS + 20;
    return [this.buffer[o], this.buffer[o + 1], this.buffer[o + 2]];
  }

  sheenRoughnessOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 23] : 0.5;
  }

  specularColorOf(id: number): ColorRGB {
    if (id < 0 || id >= this.count) return [1, 1, 1];
    const o = id * MATERIAL_FLOATS + 24;
    return [this.buffer[o], this.buffer[o + 1], this.buffer[o + 2]];
  }

  specularFactorOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 27] : 1.0;
  }

  iridescenceOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 28] : 0.0;
  }

  iridescenceIorOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 29] : 1.3;
  }

  iridescenceThicknessOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 30] : 400.0;
  }

  anisotropyOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 32] : 0.0;
  }

  anisotropyRotationOf(id: number): number {
    return id >= 0 && id < this.count ? this.anisotropyRotations[id] : 0.0;
  }

  dispersionOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 35] : 0.0;
  }

  transmissionOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 31] : 0.0;
  }

  thicknessOf(id: number): number {
    return id >= 0 && id < this.count ? this.thicknesses[id] : 0.0;
  }

  attenuationDistanceOf(id: number): number {
    return id >= 0 && id < this.count ? this.attenuationDistances[id] : Infinity;
  }

  attenuationColorOf(id: number): ColorRGB {
    if (id < 0 || id >= this.count) return [1, 1, 1];
    const o = id * MATERIAL_FLOATS + 36;
    return [this.buffer[o], this.buffer[o + 1], this.buffer[o + 2]];
  }

  subsurfaceOf(id: number): number {
    return id >= 0 && id < this.count ? this.buffer[id * MATERIAL_FLOATS + 43] : 0.0;
  }

  subsurfaceColorOf(id: number): ColorRGB {
    if (id < 0 || id >= this.count) return [1, 0.88, 0.78];
    const s3 = id * 3;
    return [this.subsurfaceColors[s3], this.subsurfaceColors[s3 + 1], this.subsurfaceColors[s3 + 2]];
  }

  subsurfaceRadiusOf(id: number): Vec3Tuple {
    if (id < 0 || id >= this.count) return [1.0, 0.35, 0.18];
    const s3 = id * 3;
    return [this.subsurfaceRadii[s3], this.subsurfaceRadii[s3 + 1], this.subsurfaceRadii[s3 + 2]];
  }

  private write(id: number, desc: PBRMaterialDescriptor): void {
    const o = id * MATERIAL_FLOATS;
    const bc = desc.baseColor ?? [1, 1, 1, 1];
    const em = desc.emissive ?? [0, 0, 0];
    const transmission =
      desc.transmission !== undefined && Number.isFinite(desc.transmission)
        ? Math.min(1.0, Math.max(0.0, desc.transmission))
        : 0.0;
    const rawAlphaMode = normalizeAlphaMode(desc.alphaMode);
    const alphaMode =
      desc.alphaMode === undefined && transmission > 0.01 && rawAlphaMode === ALPHA_OPAQUE
        ? ALPHA_BLEND
        : rawAlphaMode;
    const doubleSided = desc.doubleSided ?? false;
    const flags = (desc.texFlags ?? 0) | (desc.unlit ? MAT_FLAG_UNLIT : 0);
    const emissiveStrength =
      desc.emissiveStrength !== undefined && Number.isFinite(desc.emissiveStrength)
        ? Math.max(0.0, desc.emissiveStrength)
        : 1.0;

    this.buffer[o] = bc[0];
    this.buffer[o + 1] = bc[1];
    this.buffer[o + 2] = bc[2];
    this.buffer[o + 3] = bc[3];
    this.buffer[o + 4] = desc.metallic ?? 0.1;
    this.buffer[o + 5] = Math.max(0.04, desc.roughness ?? 0.5);
    this.buffer[o + 6] = flags;
    this.buffer[o + 7] = desc.normalScale ?? 1.0;
    this.buffer[o + 8] = em[0];
    this.buffer[o + 9] = em[1];
    this.buffer[o + 10] = em[2];
    this.buffer[o + 11] = desc.aoStrength ?? 1.0;
    this.buffer[o + 12] = desc.alphaCutoff ?? 0.5;
    this.buffer[o + 13] = desc.occlusionTexCoord ?? 0;
    this.buffer[o + 14] = doubleSided ? 1.0 : 0.0;
    this.buffer[o + 15] = alphaMode;
    this.buffer[o + 16] = normalizeIor(desc.ior);
    this.buffer[o + 17] = emissiveStrength;
    this.buffer[o + 18] =
      desc.clearcoat !== undefined && Number.isFinite(desc.clearcoat)
        ? Math.min(1.0, Math.max(0.0, desc.clearcoat))
        : 0.0;
    this.buffer[o + 19] =
      desc.clearcoatRoughness !== undefined && Number.isFinite(desc.clearcoatRoughness)
        ? Math.min(1.0, Math.max(0.03, desc.clearcoatRoughness))
        : 0.04;
    const sc = desc.sheenColor ?? [0, 0, 0];
    this.buffer[o + 20] = Math.min(1.0, Math.max(0.0, sc[0]));
    this.buffer[o + 21] = Math.min(1.0, Math.max(0.0, sc[1]));
    this.buffer[o + 22] = Math.min(1.0, Math.max(0.0, sc[2]));
    this.buffer[o + 23] =
      desc.sheenRoughness !== undefined && Number.isFinite(desc.sheenRoughness)
        ? Math.min(1.0, Math.max(0.0, desc.sheenRoughness))
        : 0.5;
    const spc = desc.specularColor ?? [1, 1, 1];
    this.buffer[o + 24] = Math.max(0.0, spc[0]);
    this.buffer[o + 25] = Math.max(0.0, spc[1]);
    this.buffer[o + 26] = Math.max(0.0, spc[2]);
    this.buffer[o + 27] =
      desc.specularFactor !== undefined && Number.isFinite(desc.specularFactor)
        ? Math.min(1.0, Math.max(0.0, desc.specularFactor))
        : 1.0;
    this.buffer[o + 28] =
      desc.iridescence !== undefined && Number.isFinite(desc.iridescence)
        ? Math.min(1.0, Math.max(0.0, desc.iridescence))
        : 0.0;
    this.buffer[o + 29] =
      desc.iridescenceIor !== undefined && Number.isFinite(desc.iridescenceIor)
        ? Math.min(3.0, Math.max(1.0, desc.iridescenceIor))
        : 1.3;
    this.buffer[o + 30] =
      desc.iridescenceThickness !== undefined && Number.isFinite(desc.iridescenceThickness)
        ? Math.min(1200.0, Math.max(0.0, desc.iridescenceThickness))
        : 400.0;
    this.buffer[o + 31] = transmission;
    const anisoRot =
      desc.anisotropyRotation !== undefined && Number.isFinite(desc.anisotropyRotation)
        ? desc.anisotropyRotation
        : 0.0;
    this.buffer[o + 32] =
      desc.anisotropy !== undefined && Number.isFinite(desc.anisotropy)
        ? Math.min(1.0, Math.max(0.0, desc.anisotropy))
        : 0.0;
    this.buffer[o + 33] = Math.cos(anisoRot);
    this.buffer[o + 34] = Math.sin(anisoRot);
    this.buffer[o + 35] =
      desc.dispersion !== undefined && Number.isFinite(desc.dispersion)
        ? Math.min(20.0, Math.max(0.0, desc.dispersion))
        : 0.0;
    this.anisotropyRotations[id] = anisoRot;
    const ac = desc.attenuationColor ?? [1, 1, 1];
    const thickness =
      desc.thicknessFactor !== undefined && Number.isFinite(desc.thicknessFactor)
        ? Math.max(0.0, desc.thicknessFactor)
        : 0.0;
    const attDist =
      desc.attenuationDistance !== undefined &&
      Number.isFinite(desc.attenuationDistance) &&
      desc.attenuationDistance > 0
        ? desc.attenuationDistance
        : Infinity;
    this.buffer[o + 36] = Math.min(1.0, Math.max(0.0, ac[0]));
    this.buffer[o + 37] = Math.min(1.0, Math.max(0.0, ac[1]));
    this.buffer[o + 38] = Math.min(1.0, Math.max(0.0, ac[2]));
    this.buffer[o + 39] = thickness > 0 && Number.isFinite(attDist) && attDist > 0 ? thickness / attDist : 0.0;
    this.thicknesses[id] = thickness;
    this.attenuationDistances[id] = attDist;

    const sss =
      desc.subsurface !== undefined && Number.isFinite(desc.subsurface)
        ? Math.min(1.0, Math.max(0.0, desc.subsurface))
        : 0.0;
    const scSss = desc.subsurfaceColor ?? [1.0, 0.88, 0.78];
    const srSss = desc.subsurfaceRadius ?? [1.0, 0.35, 0.18];
    const s3 = id * 3;
    this.subsurfaceColors[s3] = Math.min(1.0, Math.max(0.0, scSss[0]));
    this.subsurfaceColors[s3 + 1] = Math.min(1.0, Math.max(0.0, scSss[1]));
    this.subsurfaceColors[s3 + 2] = Math.min(1.0, Math.max(0.0, scSss[2]));
    this.subsurfaceRadii[s3] = Math.max(0.0, srSss[0]);
    this.subsurfaceRadii[s3 + 1] = Math.max(0.0, srSss[1]);
    this.subsurfaceRadii[s3 + 2] = Math.max(0.0, srSss[2]);
    const maxR = Math.max(this.subsurfaceRadii[s3], this.subsurfaceRadii[s3 + 1], this.subsurfaceRadii[s3 + 2], 1e-4);
    this.buffer[o + 40] = this.subsurfaceColors[s3] * (this.subsurfaceRadii[s3] / maxR);
    this.buffer[o + 41] = this.subsurfaceColors[s3 + 1] * (this.subsurfaceRadii[s3 + 1] / maxR);
    this.buffer[o + 42] = this.subsurfaceColors[s3 + 2] * (this.subsurfaceRadii[s3 + 2] / maxR);
    this.buffer[o + 43] = sss;

    this.textureGroups[id] = (desc.textureGroupId ?? 0) >>> 0;
    this.alphaModes[id] = alphaMode;
    this.doubleSidedFlags[id] = doubleSided ? 1 : 0;
    this.dirty = true;
  }

  /** Returns `true` if any registered material uses `KHR_materials_transmission` (`> 0.005`). */
  hasTransmissiveMaterials(): boolean {
    for (let i = 0; i < this.count; i++) {
      if (this.buffer[i * MATERIAL_FLOATS + 31] > 0.005) return true;
    }
    return false;
  }

  dataView(): Float32Array {
    return this.buffer.subarray(0, Math.max(1, this.count) * MATERIAL_FLOATS);
  }
}
