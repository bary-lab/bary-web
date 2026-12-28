import { GPUParticleSystem, type GPUParticleOptions } from '../compute/gpuParticles.js';
import {
  VERTEX_FLOATS,
  VERTEX_STRIDE_BYTES,
  packVertexColorsUnorm8,
  type GeometryData,
} from '../geometry/primitives.js';
import type { ColorRGB } from '../math/types.js';
import type { PerspectiveCamera } from '../scene/camera.js';
import {
  LightRig,
  MAX_POINT_LIGHTS,
  POINT_LIGHT_STRIDE_BYTES,
  SPOT_SHADOW_MAP_SIZE,
  SPOT_SHADOW_UNIFORM_BYTES,
  computeSpotShadowMatrix,
} from '../scene/lights.js';
import { MATERIAL_STRIDE_BYTES, MaterialTable, MAX_MATERIALS } from '../scene/material.js';
import { ALPHA_BLEND, ALPHA_MASK, CHUNK_SIZE, FLAG_ALIVE, FLAG_VISIBLE, type WasmWorld } from '../wasm/kernel.js';
import { BaryAssetError } from '../errors.js';
import {
  parseRadianceHDR,
  type DecodedHDRImage,
  type ParseHDROptions,
} from './hdr.js';
import { IBLResources, type ProceduralIBLPreset, type SetEnvironmentHDROptions } from './ibl.js';
import { PostProcessor, type SsrSurfaceMode } from './postprocess.js';
import { toneMapModeToId, type ToneMappingMode } from './tonemap.js';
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
} from './shaders.js';
import { TextureManager } from './textures.js';

export const SHADOW_MAP_SIZE = 2048;
export const SCENE_UNIFORM_FLOATS = 112; // 448 bytes = 28 x vec4f (16-byte WGSL aligned, includes 2-cascade CSM + analytical height fog)
export const SCENE_UNIFORM_BYTES = SCENE_UNIFORM_FLOATS * 4;

export interface AtmosphericFogParams {
  baseColor: readonly [number, number, number];
  worldPos: readonly [number, number, number];
  cameraPos: readonly [number, number, number];
  fogColor: readonly [number, number, number];
  fogDensity: number;
  fogHeightFalloff?: number;
  fogBaseHeight?: number;
  fogAnisotropy?: number;
  fogMaxOpacity?: number;
  dirLightDir?: readonly [number, number, number];
  dirLightColor?: readonly [number, number, number];
}

export interface AtmosphericFogResult {
  factor: number;
  inScatterWeight: number;
  fogColor: [number, number, number];
  blended: [number, number, number];
}

/**
 * Exact CPU mirror of WGSL `applyAtmosphericFog` (analytical height-attenuated fog
 * with Taylor-continuous horizontal ray limit + Henyey-Greenstein sun forward in-scattering).
 */
export function evaluateAtmosphericFog(params: AtmosphericFogParams): AtmosphericFogResult {
  const density = Number.isFinite(params.fogDensity) ? Math.max(0, params.fogDensity) : 0;
  const base: [number, number, number] = [params.baseColor[0], params.baseColor[1], params.baseColor[2]];
  const baseFog: [number, number, number] = [params.fogColor[0], params.fogColor[1], params.fogColor[2]];
  if (density <= 0.0001) {
    return { factor: 0, inScatterWeight: 0, fogColor: baseFog, blended: base };
  }
  const dx = params.worldPos[0] - params.cameraPos[0];
  const dy = params.worldPos[1] - params.cameraPos[1];
  const dz = params.worldPos[2] - params.cameraPos[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= 1e-4) {
    return { factor: 0, inScatterWeight: 0, fogColor: baseFog, blended: base };
  }
  const falloff = Number.isFinite(params.fogHeightFalloff) ? Math.max(0, params.fogHeightFalloff!) : 0;
  const baseH = Number.isFinite(params.fogBaseHeight) ? params.fogBaseHeight! : 0;
  const maxOpacity = Number.isFinite(params.fogMaxOpacity)
    ? Math.max(0, Math.min(1, params.fogMaxOpacity!))
    : 0.85;

  let fogFactor = 0;
  if (falloff > 1e-5) {
    const h0 = Math.max(-40, Math.min(40, falloff * (params.cameraPos[1] - baseH)));
    const dh = falloff * dy;
    const heightTerm =
      Math.abs(dh) > 1e-4
        ? (1 - Math.exp(-Math.max(-40, Math.min(40, dh)))) / dh
        : 1 - 0.5 * dh + (dh * dh) / 6;
    const opticalDepth = Math.max(0, density * dist * Math.exp(-h0) * Math.max(heightTerm, 0));
    fogFactor = 1 - Math.exp(-opticalDepth);
  } else {
    fogFactor = 1 - Math.exp(-dist * dist * density * density);
  }
  fogFactor = Math.max(0, Math.min(maxOpacity, fogFactor));

  const g = Number.isFinite(params.fogAnisotropy)
    ? Math.max(-0.85, Math.min(0.92, params.fogAnisotropy!))
    : 0;
  const fogCol: [number, number, number] = [baseFog[0], baseFog[1], baseFog[2]];
  let scatter = 0;
  if (Math.abs(g) > 1e-4) {
    const rx = dx / dist;
    const ry = dy / dist;
    const rz = dz / dist;
    const ld = params.dirLightDir ?? [0, -1, 0];
    const sxRaw = -ld[0];
    const syRaw = -ld[1];
    const szRaw = -ld[2];
    const sLen = Math.hypot(sxRaw, syRaw, szRaw);
    const sx = sLen > 1e-6 ? sxRaw / sLen : 0;
    const sy = sLen > 1e-6 ? syRaw / sLen : 1;
    const sz = sLen > 1e-6 ? szRaw / sLen : 0;
    const cosTheta = Math.max(-1, Math.min(1, rx * sx + ry * sy + rz * sz));
    const g2 = g * g;
    const denom = Math.max(1 + g2 - 2 * g * cosTheta, 0.02);
    const phase = (1 - g2) / (denom * Math.sqrt(denom));
    const minPhase = (1 - g2) / Math.pow(1 + Math.abs(g), 3);
    scatter = Math.max(0, Math.min(1, (phase - minPhase) * 0.12)) * Math.abs(g);
    const lc = params.dirLightColor ?? [1, 1, 1];
    const sr = Math.min(lc[0], 2.5);
    const sg = Math.min(lc[1], 2.5);
    const sb = Math.min(lc[2], 2.5);
    fogCol[0] += sr * scatter * 0.65;
    fogCol[1] += sg * scatter * 0.65;
    fogCol[2] += sb * scatter * 0.65;
  }

  const blended: [number, number, number] = [
    base[0] + (fogCol[0] - base[0]) * fogFactor,
    base[1] + (fogCol[1] - base[1]) * fogFactor,
    base[2] + (fogCol[2] - base[2]) * fogFactor,
  ];
  return { factor: fogFactor, inScatterWeight: scatter, fogColor: fogCol, blended };
}

export interface SkyHorizonFogParams {
  baseSky: readonly [number, number, number];
  rayDir: readonly [number, number, number];
  cameraY: number;
  fogColor: readonly [number, number, number];
  fogDensity: number;
  fogHeightFalloff?: number;
  fogBaseHeight?: number;
  fogAnisotropy?: number;
  fogMaxOpacity?: number;
  dirLightDir?: readonly [number, number, number];
  dirLightColor?: readonly [number, number, number];
}

/**
 * Exact CPU mirror of WGSL `applySkyHorizonFog` in `SKY_WGSL`:
 * integrates exponential height fog to infinity along a sky ray so distant terrain blends
 * seamlessly into the horizon while overhead zenith sky remains clear.
 */
export function evaluateSkyHorizonFog(params: SkyHorizonFogParams): AtmosphericFogResult {
  const density = Number.isFinite(params.fogDensity) ? Math.max(0, params.fogDensity) : 0;
  const base: [number, number, number] = [params.baseSky[0], params.baseSky[1], params.baseSky[2]];
  const baseFog: [number, number, number] = [params.fogColor[0], params.fogColor[1], params.fogColor[2]];
  if (density <= 0.0001) {
    return { factor: 0, inScatterWeight: 0, fogColor: baseFog, blended: base };
  }
  const rLen = Math.hypot(params.rayDir[0], params.rayDir[1], params.rayDir[2]);
  const rx = rLen > 1e-6 ? params.rayDir[0] / rLen : 0;
  const ry = rLen > 1e-6 ? params.rayDir[1] / rLen : 1;
  const rz = rLen > 1e-6 ? params.rayDir[2] / rLen : 0;

  const falloff = Number.isFinite(params.fogHeightFalloff) ? Math.max(0, params.fogHeightFalloff!) : 0;
  const baseH = Number.isFinite(params.fogBaseHeight) ? params.fogBaseHeight! : 0;
  const camY = Number.isFinite(params.cameraY) ? params.cameraY : 0;
  const maxOpacity = Number.isFinite(params.fogMaxOpacity)
    ? Math.max(0, Math.min(1, params.fogMaxOpacity!))
    : 0.85;

  let fogFactor = 0;
  if (falloff > 1e-5) {
    const h0 = Math.max(-40, Math.min(40, falloff * (camY - baseH)));
    const baseExp = Math.exp(-h0);
    const tau =
      ry > 1e-4
        ? Math.max(0, Math.min(12, (density * baseExp) / Math.max(falloff * ry, 1e-4)))
        : Math.max(0, Math.min(12, density * 120 * baseExp));
    fogFactor = 1 - Math.exp(-tau);
  } else {
    const horizonMask = Math.exp(-Math.max(ry, 0) * 8);
    fogFactor = (1 - Math.exp(-10000 * density * density)) * horizonMask;
  }
  fogFactor = Math.max(0, Math.min(maxOpacity, fogFactor));

  const g = Number.isFinite(params.fogAnisotropy)
    ? Math.max(-0.85, Math.min(0.92, params.fogAnisotropy!))
    : 0;
  const fogCol: [number, number, number] = [baseFog[0], baseFog[1], baseFog[2]];
  let scatter = 0;
  if (Math.abs(g) > 1e-4) {
    const ld = params.dirLightDir ?? [0, -1, 0];
    const sLen = Math.hypot(-ld[0], -ld[1], -ld[2]);
    const sx = sLen > 1e-6 ? -ld[0] / sLen : 0;
    const sy = sLen > 1e-6 ? -ld[1] / sLen : 1;
    const sz = sLen > 1e-6 ? -ld[2] / sLen : 0;
    const cosTheta = Math.max(-1, Math.min(1, rx * sx + ry * sy + rz * sz));
    const g2 = g * g;
    const denom = Math.max(1 + g2 - 2 * g * cosTheta, 0.02);
    const phase = (1 - g2) / (denom * Math.sqrt(denom));
    const minPhase = (1 - g2) / Math.pow(1 + Math.abs(g), 3);
    scatter = Math.max(0, Math.min(1, (phase - minPhase) * 0.12)) * Math.abs(g);
    const lc = params.dirLightColor ?? [1, 1, 1];
    fogCol[0] += Math.min(lc[0], 2.5) * scatter * 0.65;
    fogCol[1] += Math.min(lc[1], 2.5) * scatter * 0.65;
    fogCol[2] += Math.min(lc[2], 2.5) * scatter * 0.65;
  }

  const blended: [number, number, number] = [
    base[0] + (fogCol[0] - base[0]) * fogFactor,
    base[1] + (fogCol[1] - base[1]) * fogFactor,
    base[2] + (fogCol[2] - base[2]) * fogFactor,
  ];
  return { factor: fogFactor, inScatterWeight: scatter, fogColor: fogCol, blended };
}

export type BackdropMode = 'sky' | 'studio' | 'hdri';

/** Encodes a `BackdropMode` into the WGSL `scene.skyHorizon.w` mode selector. */
export function packBackdropModeId(mode: BackdropMode): number {
  if (mode === 'hdri') return 2.0;
  if (mode === 'studio') return 1.0;
  return 0.0;
}

/** Maps normalized `backgroundBlurriness` (`0..1`) onto the PMREM cubemap mip LOD range `[0, mipCount - 1]`. */
export function computeBackgroundMipLod(blurriness: number, mipCount = 6): number {
  const b = Number.isFinite(blurriness) ? Math.max(0, Math.min(1, blurriness)) : 0;
  return b * Math.max(0, mipCount - 1);
}

/**
 * Exact CPU mirror of the Y-axis HDRI azimuth rotation shared by `SKY_WGSL` and `PBR_WGSL`
 * (`backgroundParams.zw = [cos(yaw), sin(yaw)]`), keeping skybox, diffuse irradiance, specular IBL,
 * glass refraction, sheen, and clearcoat reflections locked in alignment.
 */
export function rotateEnvDirection(
  dir: readonly [number, number, number],
  yawRadians: number,
): [number, number, number] {
  const r = Number.isFinite(yawRadians) ? yawRadians : 0;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const rx = dir[0] * c + dir[2] * s;
  const ry = dir[1];
  const rz = -dir[0] * s + dir[2] * c;
  const len = Math.hypot(rx, ry, rz) || 1;
  return [rx / len, ry / len, rz / len];
}

/**
 * Result of projecting a Snell-refracted world point onto the opaque HDR scene backdrop.
 * `fade` smoothly falls off to `0` near screen borders (`< 6%` margin) to blend back into the PMREM cubemap.
 */
export interface ScreenSpaceRefractionProjection {
  u: number;
  v: number;
  fade: number;
}

/**
 * Exact CPU mirror of WGSL `projectRefractedUV` for `KHR_materials_transmission` screen-space refraction.
 * Computes `refract(-V, N, 1 / ior)`, offsets `worldPos` by `(refrDir + V) * refrDist` (giving exact zero shift
 * at `ior === 1.0` under both perspective and orthographic projection), and projects via `viewProj`.
 */
export function computeScreenSpaceRefractionUV(
  worldPos: readonly [number, number, number],
  normal: readonly [number, number, number],
  cameraPos: readonly [number, number, number],
  viewProj: Float32Array,
  ior = 1.5,
  hasVolume = false,
): ScreenSpaceRefractionProjection {
  const vx = cameraPos[0] - worldPos[0];
  const vy = cameraPos[1] - worldPos[1];
  const vz = cameraPos[2] - worldPos[2];
  const camDist = Math.hypot(vx, vy, vz);
  const invCam = camDist > 1e-6 ? 1 / camDist : 0;
  const V0 = camDist > 1e-6 ? vx * invCam : 0;
  const V1 = camDist > 1e-6 ? vy * invCam : 0;
  const V2 = camDist > 1e-6 ? vz * invCam : 1;

  const nLen = Math.hypot(normal[0], normal[1], normal[2]);
  const invN = nLen > 1e-6 ? 1 / nLen : 1;
  const N0 = nLen > 1e-6 ? normal[0] * invN : 0;
  const N1 = nLen > 1e-6 ? normal[1] * invN : 1;
  const N2 = nLen > 1e-6 ? normal[2] * invN : 0;

  const eta = 1.0 / Math.max(1.0, Number.isFinite(ior) ? ior : 1.5);
  // I = -V
  const I0 = -V0;
  const I1 = -V1;
  const I2 = -V2;
  const ndi = N0 * I0 + N1 * I1 + N2 * I2;
  const k = 1.0 - eta * eta * (1.0 - ndi * ndi);
  let r0: number;
  let r1: number;
  let r2: number;
  if (k < 0.0) {
    // Total internal reflection fallback
    r0 = I0 - 2.0 * ndi * N0;
    r1 = I1 - 2.0 * ndi * N1;
    r2 = I2 - 2.0 * ndi * N2;
  } else {
    const c = eta * ndi + Math.sqrt(k);
    r0 = eta * I0 - c * N0;
    r1 = eta * I1 - c * N1;
    r2 = eta * I2 - c * N2;
  }

  const refrDist = Math.max(0.08, Math.min(1.8, camDist * (hasVolume ? 0.16 : 0.12)));
  const px = worldPos[0] + (r0 + V0) * refrDist;
  const py = worldPos[1] + (r1 + V1) * refrDist;
  const pz = worldPos[2] + (r2 + V2) * refrDist;

  const cx = viewProj[0] * px + viewProj[4] * py + viewProj[8] * pz + viewProj[12];
  const cy = viewProj[1] * px + viewProj[5] * py + viewProj[9] * pz + viewProj[13];
  const cw = viewProj[3] * px + viewProj[7] * py + viewProj[11] * pz + viewProj[15];
  if (cw <= 1e-4) {
    return { u: 0.5, v: 0.5, fade: 0.0 };
  }
  const uRaw = (cx / cw) * 0.5 + 0.5;
  const vRaw = 0.5 - (cy / cw) * 0.5;
  const edgeDist = Math.min(Math.min(uRaw, 1.0 - uRaw), Math.min(vRaw, 1.0 - vRaw));
  const t = Math.max(0.0, Math.min(1.0, edgeDist / 0.06));
  const fade = t * t * (3.0 - 2.0 * t);
  return {
    u: Math.max(0.001, Math.min(0.999, uRaw)),
    v: Math.max(0.001, Math.min(0.999, vRaw)),
    fade,
  };
}
export const CULL_UNIFORM_BYTES = 112; // 7 x vec4 (16-byte WGSL aligned)
export const INDIRECT_STRIDE_BYTES = 20; // 5 x u32
export const SKIN_VERTEX_STRIDE_BYTES = 32; // vec4<u32> joints + vec4<f32> weights
export const DRAW_BATCH_DYNAMIC_STRIDE = 256; // WebGPU minUniformBufferOffsetAlignment

export interface MeshRecord {
  id: number;
  indexCount: number;
  firstIndex: number;
  baseVertex: number;
  skinned: boolean;
  skinDataOffset: number;
  bounds: [number, number, number, number];
}

export interface BatchRecord {
  batchId: number;
  meshId: number;
  textureGroupId: number;
  alphaMode: number;
  doubleSided: boolean;
  skinned: boolean;
  negativeScale: boolean;
}

export interface TransparentDrawableItem {
  slot: number;
  batchId: number;
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
  viewZ?: number;
}

export interface TransparentDrawRun {
  batchId: number;
  firstOffset: number;
  instanceCount: number;
}

/**
 * Sorts transparent (`alphaMode: 'blend'`) drawables strictly back-to-front by camera view-space depth
 * (ascending view-space Z in right-handed lookAt coordinates — farthest drawn first, nearest last).
 */
export function sortTransparentDrawablesBackToFront<T extends TransparentDrawableItem>(
  items: T[],
  viewMatrix: Float32Array,
): T[] {
  const m2 = viewMatrix[2];
  const m6 = viewMatrix[6];
  const m10 = viewMatrix[10];
  const m14 = viewMatrix[14];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    it.viewZ = m2 * it.centerX + m6 * it.centerY + m10 * it.centerZ + m14;
  }
  items.sort((a, b) => {
    const dz = (a.viewZ ?? 0) - (b.viewZ ?? 0);
    if (dz !== 0) return dz;
    return a.slot - b.slot;
  });
  return items;
}

export interface FrameUploadTelemetry {
  uploadedBytes: number;
  drawCalls: number;
  gpuUploadMs: number;
}

export interface RendererOptions {
  antialias?: boolean;
  shadows?: boolean;
  exposure?: number;
  iblIntensity?: number;
  bloomEnabled?: boolean;
  bloomThreshold?: number;
  bloomIntensity?: number;
  ssaoEnabled?: boolean;
  ssaoIntensity?: number;
  contactShadowsEnabled?: boolean;
  contactShadowLength?: number;
  contactShadowIntensity?: number;
  ssrEnabled?: boolean;
  ssrIntensity?: number;
  ssrSurfaceMode?: SsrSurfaceMode;
  ssrMaxDistance?: number;
  ssrThickness?: number;
  godRaysEnabled?: boolean;
  godRaysIntensity?: number;
  sunShaftColor?: ColorRGB;
  wetness?: number;
  nightGlow?: number;
  fogColor?: ColorRGB;
  fogDensity?: number;
  fogHeightFalloff?: number;
  fogBaseHeight?: number;
  fogAnisotropy?: number;
  fogMaxOpacity?: number;
  saturation?: number;
  contrast?: number;
  vignette?: number;
  chromaticAberration?: number;
  filmGrain?: number;
  skyHorizon?: ColorRGB;
  skyZenith?: ColorRGB;
  backdropMode?: BackdropMode;
  backgroundBlurriness?: number;
  backgroundIntensity?: number;
  backgroundRotation?: number;
  toneMapping?: ToneMappingMode;
  fxaaEnabled?: boolean;
  dofEnabled?: boolean;
  dofFocusDistance?: number;
  dofAperture?: number;
  dofFocalLength?: number;
  dofMaxBlur?: number;
}

interface PipelineSet {
  sky: GPURenderPipeline;
  untexturedBack: GPURenderPipeline;
  untexturedBackCW: GPURenderPipeline;
  untexturedDouble: GPURenderPipeline;
  opaqueBack: GPURenderPipeline;
  opaqueBackCW: GPURenderPipeline;
  opaqueDouble: GPURenderPipeline;
  blendBack: GPURenderPipeline;
  blendBackCW: GPURenderPipeline;
  blendDouble: GPURenderPipeline;
  skinnedBack: GPURenderPipeline;
  skinnedBackCW: GPURenderPipeline;
  skinnedDouble: GPURenderPipeline;
  skinnedBlendBack: GPURenderPipeline;
  skinnedBlendBackCW: GPURenderPipeline;
  skinnedBlendDouble: GPURenderPipeline;
}

export class WebGPURenderer {
  readonly device: GPUDevice;
  readonly context: GPUCanvasContext;
  readonly format: GPUTextureFormat;
  readonly sampleCount: number;
  readonly textures: TextureManager;
  readonly ibl: IBLResources;
  readonly post: PostProcessor;

  shadowsEnabled: boolean;
  exposure: number;
  iblIntensity: number;
  bloomEnabled: boolean;
  bloomThreshold: number;
  bloomIntensity: number;
  ssaoEnabled: boolean;
  ssaoIntensity: number;
  contactShadowsEnabled: boolean;
  contactShadowLength: number;
  contactShadowIntensity: number;
  fxaaEnabled: boolean;
  dofEnabled: boolean;
  dofFocusDistance: number;
  dofAperture: number;
  dofFocalLength: number;
  dofMaxBlur: number;
  ssrEnabled: boolean;
  ssrIntensity: number;
  ssrSurfaceMode: SsrSurfaceMode;
  ssrMaxDistance: number;
  ssrThickness: number;
  godRaysEnabled: boolean;
  godRaysIntensity: number;
  sunShaftColor: ColorRGB;
  wetness: number;
  nightGlow: number;
  fogColor: ColorRGB;
  fogDensity: number;
  fogHeightFalloff: number;
  fogBaseHeight: number;
  fogAnisotropy: number;
  fogMaxOpacity: number;
  saturation: number;
  contrast: number;
  vignette: number;
  chromaticAberration: number;
  filmGrain: number;
  skyHorizon: ColorRGB;
  skyZenith: ColorRGB;
  backdropMode: BackdropMode;
  backgroundBlurriness: number;
  backgroundIntensity: number;
  backgroundRotation: number;
  toneMapping: ToneMappingMode;

  private readonly gpuParticles = new Set<GPUParticleSystem>();

  // Unified growable mega geometry arena (Slot 0 = 56B geometry, Slot 1 = 4B unorm8x4 COLOR_0)
  private vertexBuffer: GPUBuffer;
  private vertexColorBuffer: GPUBuffer;
  private indexBuffer: GPUBuffer;
  private skinVertexBuffer: GPUBuffer;
  private vertexCapacityFloats = 131_072 * VERTEX_FLOATS;
  private indexCapacityU32 = 262_144;
  private skinVertexCapacity = 16_384;
  private vertexUsedFloats = 0;
  private indexUsedU32 = 0;
  private skinVertexUsed = 0;

  // Dynamic GPU joint matrices buffer (grows with totalJoints)
  private jointCapacity = 256;
  private jointMatricesBuffer: GPUBuffer;

  readonly meshes: MeshRecord[] = [];
  readonly batches: BatchRecord[] = [];
  private readonly batchLookup = new Map<string, number>();

  // Instance storage buffers (grow dynamically with WasmWorld capacity)
  private instanceCapacity = 0;
  private worldMatricesBuffer!: GPUBuffer;
  private worldBoundsBuffer!: GPUBuffer;
  private instanceMetaBuffer!: GPUBuffer;
  private cameraVisibleBuffer!: GPUBuffer;
  private shadowVisibleBuffer!: GPUBuffer;
  private transparentVisibleBuffer!: GPUBuffer;

  // Indirect args buffers & WebGPU Core batch offsets (firstInstance is ALWAYS 0!)
  private batchCapacity = 256;
  private cameraIndirectBuffer: GPUBuffer;
  private shadowIndirectBuffer: GPUBuffer;
  private batchOffsetsBuffer: GPUBuffer;
  private drawBatchUniformBuffer: GPUBuffer;
  private indirectTemplate = new Uint32Array(256 * 5);
  private batchOffsetsData = new Uint32Array(256);
  private drawBatchUniformData = new Uint32Array(256 * 64);

  // Back-to-front sorted transparent draw run buffers
  private transparentRunCapacity = 128;
  private transparentDrawUniformBuffer: GPUBuffer;
  private transparentDrawUniformData = new Uint32Array(128 * 64);
  private transparentVisibleScratch = new Uint32Array(256);

  // Uniforms & lighting/materials
  private readonly sceneUniformData = new Float32Array(SCENE_UNIFORM_FLOATS);
  private readonly sceneUniformBuffer: GPUBuffer;
  private readonly spotShadowUniformData = new Float32Array(SPOT_SHADOW_UNIFORM_BYTES / 4);
  private readonly spotShadowUniformBuffer: GPUBuffer;
  private readonly spotShadowCamBuffer: GPUBuffer;
  private readonly spotCullUniformBuffer: GPUBuffer;
  private readonly spotShadowViewScratch = new Float32Array(16);
  private readonly spotShadowProjScratch = new Float32Array(16);
  private readonly spotShadowViewProjScratch = new Float32Array(16);
  private readonly spotShadowPlanesScratch = new Float32Array(24);
  private readonly shadowNearCamBuffer: GPUBuffer;
  private readonly shadowFarCamBuffer: GPUBuffer;
  private readonly cameraCullUniformBuffer: GPUBuffer;
  private readonly shadowCullUniformBuffer: GPUBuffer;
  private readonly cullUniformScratch = new ArrayBuffer(CULL_UNIFORM_BYTES);
  private readonly cullUniformF32 = new Float32Array(this.cullUniformScratch);
  private readonly cullUniformU32 = new Uint32Array(this.cullUniformScratch);
  private readonly materialsBuffer: GPUBuffer;
  private readonly pointLightsBuffer: GPUBuffer;

  // Layouts & Pipelines (HDR rgba16float + Direct-Swapchain Fast-Path SDR)
  private readonly cullLayout: GPUBindGroupLayout;
  private readonly cullPipeline: GPUComputePipeline;
  private readonly shadowStaticLayout: GPUBindGroupLayout;
  private readonly shadowSkinnedLayout: GPUBindGroupLayout;
  private readonly shadowStaticMaskLayout: GPUBindGroupLayout;
  private readonly shadowSkinnedMaskLayout: GPUBindGroupLayout;
  private readonly shadowStaticBackPipeline: GPURenderPipeline;
  private readonly shadowStaticBackCWPipeline: GPURenderPipeline;
  private readonly shadowStaticDoublePipeline: GPURenderPipeline;
  private readonly shadowSkinnedPipeline: GPURenderPipeline;
  private readonly shadowStaticMaskPipeline: GPURenderPipeline;
  private readonly shadowSkinnedMaskPipeline: GPURenderPipeline;
  private readonly skyLayout: GPUBindGroupLayout;
  private readonly pbrGlobalLayout: GPUBindGroupLayout;
  private readonly pbrSkinnedGlobalLayout: GPUBindGroupLayout;
  private readonly pbrTextureLayout: GPUBindGroupLayout;

  private readonly hdrPipes: PipelineSet;
  private readonly sdrPipes: PipelineSet;

  // Cached bind groups
  private cameraCullBG!: GPUBindGroup;
  private shadowCullBG!: GPUBindGroup;
  private spotCullBG: GPUBindGroup | null = null;
  private shadowStaticNearBG!: GPUBindGroup;
  private shadowSkinnedNearBG!: GPUBindGroup;
  private shadowStaticMaskNearBG!: GPUBindGroup;
  private shadowSkinnedMaskNearBG!: GPUBindGroup;
  private shadowStaticFarBG!: GPUBindGroup;
  private shadowSkinnedFarBG!: GPUBindGroup;
  private shadowStaticMaskFarBG!: GPUBindGroup;
  private shadowSkinnedMaskFarBG!: GPUBindGroup;
  private shadowStaticSpotBG: GPUBindGroup | null = null;
  private shadowSkinnedSpotBG: GPUBindGroup | null = null;
  private shadowStaticMaskSpotBG: GPUBindGroup | null = null;
  private shadowSkinnedMaskSpotBG: GPUBindGroup | null = null;
  private skyBG: GPUBindGroup;
  private pbrGlobalBG!: GPUBindGroup;
  private pbrSkinnedGlobalBG!: GPUBindGroup;
  private transparentPbrGlobalBG!: GPUBindGroup;
  private transparentPbrSkinnedGlobalBG!: GPUBindGroup;

  // Shadow map, lazy spot shadow map & opaque transmission backdrop fallback
  private shadowMapTexture: GPUTexture;
  private shadowMapView: GPUTextureView;
  private dummySpotShadowTex: GPUTexture;
  private dummySpotShadowView: GPUTextureView;
  private spotShadowMapTexture: GPUTexture | null = null;
  private spotShadowMapView: GPUTextureView | null = null;
  private spotIndirectBuffer: GPUBuffer | null = null;
  private spotVisibleBuffer: GPUBuffer | null = null;
  private shadowSampler: GPUSampler;
  private dummyOpaqueTex: GPUTexture;
  private dummyOpaqueView: GPUTextureView;
  private opaqueBackdropBoundView: GPUTextureView | null = null;

  private disposed = false;

  constructor(
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    options: RendererOptions = {},
  ) {
    this.device = device;
    this.context = context;
    this.format = format;
    this.sampleCount = options.antialias === false ? 1 : 4;
    this.shadowsEnabled = options.shadows !== false;
    this.exposure = options.exposure ?? 1.05;
    this.iblIntensity = options.iblIntensity ?? 1.0;
    this.bloomEnabled = options.bloomEnabled !== false;
    this.bloomThreshold = options.bloomThreshold ?? 1.08;
    this.bloomIntensity = options.bloomIntensity ?? 0.32;
    this.ssaoEnabled = options.ssaoEnabled !== false;
    this.ssaoIntensity = options.ssaoIntensity ?? 0.65;
    this.contactShadowsEnabled = options.contactShadowsEnabled ?? false;
    this.contactShadowLength = options.contactShadowLength ?? 0.35;
    this.contactShadowIntensity = options.contactShadowIntensity ?? 0.72;
    this.ssrEnabled = options.ssrEnabled ?? false;
    this.ssrIntensity = options.ssrIntensity ?? 0.85;
    this.ssrSurfaceMode = options.ssrSurfaceMode ?? 'wet-asphalt';
    this.ssrMaxDistance = options.ssrMaxDistance ?? 24.0;
    this.ssrThickness = options.ssrThickness ?? 0.35;
    this.godRaysEnabled = options.godRaysEnabled ?? false;
    this.godRaysIntensity = options.godRaysIntensity ?? 0.45;
    this.sunShaftColor = options.sunShaftColor ? [...options.sunShaftColor] : [1.0, 0.72, 0.36];
    this.wetness = options.wetness ?? 0.0;
    this.nightGlow = options.nightGlow ?? 0.0;
    this.fogColor = options.fogColor ? [...options.fogColor] : [0.06, 0.09, 0.16];
    this.fogDensity = options.fogDensity ?? 0.0;
    this.fogHeightFalloff = options.fogHeightFalloff ?? 0.0;
    this.fogBaseHeight = options.fogBaseHeight ?? 0.0;
    this.fogAnisotropy = options.fogAnisotropy ?? 0.0;
    this.fogMaxOpacity = options.fogMaxOpacity ?? 0.85;
    this.saturation = options.saturation ?? 1.06;
    this.contrast = options.contrast ?? 1.0;
    this.vignette = options.vignette ?? 0.18;
    this.chromaticAberration = options.chromaticAberration ?? 0.0;
    this.filmGrain = options.filmGrain ?? 0.0;
    this.skyHorizon = options.skyHorizon ? [...options.skyHorizon] : [0.16, 0.21, 0.29];
    this.skyZenith = options.skyZenith ? [...options.skyZenith] : [0.03, 0.05, 0.09];
    this.backdropMode = options.backdropMode ?? 'sky';
    this.backgroundBlurriness = options.backgroundBlurriness ?? 0.0;
    this.backgroundIntensity = options.backgroundIntensity ?? 1.0;
    this.backgroundRotation = options.backgroundRotation ?? 0.0;
    this.toneMapping = options.toneMapping ?? 'agx-punchy';
    this.fxaaEnabled = options.fxaaEnabled ?? (this.sampleCount === 1);
    this.dofEnabled = options.dofEnabled ?? false;
    this.dofFocusDistance = options.dofFocusDistance ?? 10.0;
    this.dofAperture = options.dofAperture ?? 2.8;
    this.dofFocalLength = options.dofFocalLength ?? 50.0;
    this.dofMaxBlur = options.dofMaxBlur ?? 12.0;

    this.ibl = new IBLResources(device);
    this.post = new PostProcessor(device, format, this.sampleCount);

    // Mega geometry, vertex color (COLOR_0 unorm8x4) & skin buffers
    this.vertexBuffer = device.createBuffer({
      size: this.vertexCapacityFloats * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.vertexColorBuffer = device.createBuffer({
      size: (this.vertexCapacityFloats / VERTEX_FLOATS) * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.indexBuffer = device.createBuffer({
      size: this.indexCapacityU32 * 4,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.skinVertexBuffer = device.createBuffer({
      size: this.skinVertexCapacity * SKIN_VERTEX_STRIDE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.jointMatricesBuffer = device.createBuffer({
      size: this.jointCapacity * 64,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    // Uniforms, materials, lights, indirect buffers
    this.sceneUniformBuffer = device.createBuffer({
      size: SCENE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.spotShadowUniformBuffer = device.createBuffer({
      size: SPOT_SHADOW_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.spotShadowCamBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.spotCullUniformBuffer = device.createBuffer({
      size: CULL_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.shadowNearCamBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.shadowFarCamBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.cameraCullUniformBuffer = device.createBuffer({
      size: CULL_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.shadowCullUniformBuffer = device.createBuffer({
      size: CULL_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.materialsBuffer = device.createBuffer({
      size: MAX_MATERIALS * MATERIAL_STRIDE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.pointLightsBuffer = device.createBuffer({
      size: MAX_POINT_LIGHTS * POINT_LIGHT_STRIDE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.cameraIndirectBuffer = device.createBuffer({
      size: this.batchCapacity * INDIRECT_STRIDE_BYTES,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.shadowIndirectBuffer = device.createBuffer({
      size: this.batchCapacity * INDIRECT_STRIDE_BYTES,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.batchOffsetsBuffer = device.createBuffer({
      size: this.batchCapacity * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.drawBatchUniformBuffer = device.createBuffer({
      size: this.batchCapacity * DRAW_BATCH_DYNAMIC_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.transparentDrawUniformBuffer = device.createBuffer({
      size: this.transparentRunCapacity * DRAW_BATCH_DYNAMIC_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // 2-Cascade side-by-side shadow depth atlas (4096x2048: left = Near 0.28x hero, right = Far 1.0x world) + comparison sampler
    this.shadowMapTexture = device.createTexture({
      size: [SHADOW_MAP_SIZE * 2, SHADOW_MAP_SIZE, 1],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowMapView = this.shadowMapTexture.createView();
    // 1x1 depth dummy bound at @binding(15) until a shadow-casting SpotLight lazily allocates 1024x1024
    this.dummySpotShadowTex = device.createTexture({
      size: [1, 1, 1],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.dummySpotShadowView = this.dummySpotShadowTex.createView();
    this.shadowSampler = device.createSampler({
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    // 1x1 dummy float texture bound at @binding(13) for opaque pass & non-transmissive frames
    this.dummyOpaqueTex = device.createTexture({
      size: [1, 1, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.dummyOpaqueView = this.dummyOpaqueTex.createView();

    // Bind Group Layouts
    this.cullLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      ],
    });

    this.shadowStaticLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
      ],
    });

    this.shadowSkinnedLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    this.shadowStaticMaskLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });

    this.shadowSkinnedMaskLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    this.skyLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const baseGlobalEntries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      { binding: 8, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
      { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
      { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
      { binding: 11, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 12, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 13, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 14, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 15, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
    ];

    this.pbrGlobalLayout = device.createBindGroupLayout({ entries: baseGlobalEntries });
    this.pbrSkinnedGlobalLayout = device.createBindGroupLayout({
      entries: [
        ...baseGlobalEntries,
        { binding: 16, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 17, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    this.pbrTextureLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    this.textures = new TextureManager(device, this.pbrTextureLayout);

    // Compile shared shader modules once
    const fullVertLayout: GPUVertexBufferLayout = {
      arrayStride: VERTEX_STRIDE_BYTES,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32x2' },
        { shaderLocation: 4, offset: 40, format: 'float32x4' },
      ],
    };
    const fastVertLayout: GPUVertexBufferLayout = {
      arrayStride: VERTEX_STRIDE_BYTES,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
      ],
    };
    const colorVertLayout: GPUVertexBufferLayout = {
      arrayStride: 4,
      attributes: [{ shaderLocation: 5, offset: 0, format: 'unorm8x4' }],
    };
    const alphaBlend: GPUBlendState = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };

    const cullModule = device.createShaderModule({ code: CULL_WGSL });
    this.cullPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.cullLayout] }),
      compute: { module: cullModule, entryPoint: 'cs_cull' },
    });

    const shadowStaticMod = device.createShaderModule({ code: SHADOW_STATIC_WGSL });
    const shadowStaticPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.shadowStaticLayout] });
    const makeShadowStatic = (cullMode: GPUCullMode, frontFace: GPUFrontFace = 'ccw') =>
      device.createRenderPipeline({
        layout: shadowStaticPipeLayout,
        vertex: {
          module: shadowStaticMod,
          entryPoint: 'vs_shadow',
          buffers: [{ arrayStride: VERTEX_STRIDE_BYTES, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
        },
        primitive: { topology: 'triangle-list', cullMode, frontFace },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 1, depthBiasSlopeScale: 1.5 },
      });
    this.shadowStaticBackPipeline = makeShadowStatic('back', 'ccw');
    this.shadowStaticBackCWPipeline = makeShadowStatic('back', 'cw');
    this.shadowStaticDoublePipeline = makeShadowStatic('none', 'ccw');

    const shadowSkinnedMod = device.createShaderModule({ code: SHADOW_SKINNED_WGSL });
    this.shadowSkinnedPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.shadowSkinnedLayout] }),
      vertex: {
        module: shadowSkinnedMod,
        entryPoint: 'vs_shadow',
        buffers: [{ arrayStride: VERTEX_STRIDE_BYTES, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 1, depthBiasSlopeScale: 1.5 },
    });

    const shadowMaskVertLayout: GPUVertexBufferLayout = {
      arrayStride: VERTEX_STRIDE_BYTES,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ],
    };
    const shadowStaticMaskMod = device.createShaderModule({ code: SHADOW_STATIC_MASK_WGSL });
    this.shadowStaticMaskPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.shadowStaticMaskLayout, this.pbrTextureLayout] }),
      vertex: {
        module: shadowStaticMaskMod,
        entryPoint: 'vs_shadow_mask',
        buffers: [shadowMaskVertLayout, colorVertLayout],
      },
      fragment: {
        module: shadowStaticMaskMod,
        entryPoint: 'fs_shadow_mask',
        targets: [],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 1, depthBiasSlopeScale: 1.5 },
    });

    const shadowSkinnedMaskMod = device.createShaderModule({ code: SHADOW_SKINNED_MASK_WGSL });
    this.shadowSkinnedMaskPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.shadowSkinnedMaskLayout, this.pbrTextureLayout] }),
      vertex: {
        module: shadowSkinnedMaskMod,
        entryPoint: 'vs_shadow_mask',
        buffers: [shadowMaskVertLayout, colorVertLayout],
      },
      fragment: {
        module: shadowSkinnedMaskMod,
        entryPoint: 'fs_shadow_mask',
        targets: [],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 1, depthBiasSlopeScale: 1.5 },
    });

    const skyModule = device.createShaderModule({ code: SKY_WGSL });
    const pbrFastMod = device.createShaderModule({ code: PBR_UNTEXTURED_WGSL });
    const pbrMod = device.createShaderModule({ code: PBR_WGSL });
    const pbrSkinMod = device.createShaderModule({ code: PBR_SKINNED_WGSL });

    const skyPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.skyLayout] });
    const fastLayout = device.createPipelineLayout({ bindGroupLayouts: [this.pbrGlobalLayout] });
    const texLayout = device.createPipelineLayout({ bindGroupLayouts: [this.pbrGlobalLayout, this.pbrTextureLayout] });
    const skinTexLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.pbrSkinnedGlobalLayout, this.pbrTextureLayout],
    });

    const buildPipelineSet = (targetFormat: GPUTextureFormat, sdr: boolean): PipelineSet => {
      const fragEntry = sdr ? 'fs_main_sdr' : 'fs_main';
      const makeFast = (cullMode: GPUCullMode, frontFace: GPUFrontFace = 'ccw') =>
        device.createRenderPipeline({
          layout: fastLayout,
          vertex: { module: pbrFastMod, entryPoint: 'vs_main', buffers: [fastVertLayout, colorVertLayout] },
          fragment: { module: pbrFastMod, entryPoint: fragEntry, targets: [{ format: targetFormat }] },
          primitive: { topology: 'triangle-list', cullMode, frontFace },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
          multisample: { count: this.sampleCount },
        });
      const makeTex = (
        mod: GPUShaderModule,
        layout: GPUPipelineLayout,
        cullMode: GPUCullMode,
        blend: boolean,
        frontFace: GPUFrontFace = 'ccw',
      ) =>
        device.createRenderPipeline({
          layout,
          vertex: { module: mod, entryPoint: 'vs_main', buffers: [fullVertLayout, colorVertLayout] },
          fragment: {
            module: mod,
            entryPoint: fragEntry,
            targets: [{ format: targetFormat, blend: blend ? alphaBlend : undefined }],
          },
          primitive: { topology: 'triangle-list', cullMode, frontFace },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: !blend, depthCompare: 'less' },
          multisample: { count: this.sampleCount },
        });

      return {
        sky: device.createRenderPipeline({
          layout: skyPipeLayout,
          vertex: { module: skyModule, entryPoint: 'vs_sky' },
          fragment: { module: skyModule, entryPoint: sdr ? 'fs_sky_sdr' : 'fs_sky', targets: [{ format: targetFormat }] },
          primitive: { topology: 'triangle-list' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
          multisample: { count: this.sampleCount },
        }),
        untexturedBack: makeFast('back', 'ccw'),
        untexturedBackCW: makeFast('back', 'cw'),
        untexturedDouble: makeFast('none', 'ccw'),
        opaqueBack: makeTex(pbrMod, texLayout, 'back', false, 'ccw'),
        opaqueBackCW: makeTex(pbrMod, texLayout, 'back', false, 'cw'),
        opaqueDouble: makeTex(pbrMod, texLayout, 'none', false, 'ccw'),
        blendBack: makeTex(pbrMod, texLayout, 'back', true, 'ccw'),
        blendBackCW: makeTex(pbrMod, texLayout, 'back', true, 'cw'),
        blendDouble: makeTex(pbrMod, texLayout, 'none', true, 'ccw'),
        skinnedBack: makeTex(pbrSkinMod, skinTexLayout, 'back', false, 'ccw'),
        skinnedBackCW: makeTex(pbrSkinMod, skinTexLayout, 'back', false, 'cw'),
        skinnedDouble: makeTex(pbrSkinMod, skinTexLayout, 'none', false, 'ccw'),
        skinnedBlendBack: makeTex(pbrSkinMod, skinTexLayout, 'back', true, 'ccw'),
        skinnedBlendBackCW: makeTex(pbrSkinMod, skinTexLayout, 'back', true, 'cw'),
        skinnedBlendDouble: makeTex(pbrSkinMod, skinTexLayout, 'none', true, 'ccw'),
      };
    };

    this.hdrPipes = buildPipelineSet('rgba16float', false);
    this.sdrPipes = buildPipelineSet(format, true);

    this.skyBG = device.createBindGroup({
      layout: this.skyLayout,
      entries: [
        { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
        { binding: 1, resource: this.ibl.envView },
        { binding: 2, resource: this.ibl.sampler },
      ],
    });

    this.ensureInstanceCapacity(1024);
  }

  getRendererOptionsSnapshot(): RendererOptions {
    return {
      antialias: this.sampleCount > 1,
      shadows: this.shadowsEnabled,
      exposure: this.exposure,
      iblIntensity: this.iblIntensity,
      bloomEnabled: this.bloomEnabled,
      bloomThreshold: this.bloomThreshold,
      bloomIntensity: this.bloomIntensity,
      ssaoEnabled: this.ssaoEnabled,
      ssaoIntensity: this.ssaoIntensity,
      contactShadowsEnabled: this.contactShadowsEnabled,
      contactShadowLength: this.contactShadowLength,
      contactShadowIntensity: this.contactShadowIntensity,
      ssrEnabled: this.ssrEnabled,
      ssrIntensity: this.ssrIntensity,
      ssrSurfaceMode: this.ssrSurfaceMode,
      ssrMaxDistance: this.ssrMaxDistance,
      ssrThickness: this.ssrThickness,
      godRaysEnabled: this.godRaysEnabled,
      godRaysIntensity: this.godRaysIntensity,
      sunShaftColor: [...this.sunShaftColor],
      wetness: this.wetness,
      nightGlow: this.nightGlow,
      fogColor: [...this.fogColor],
      fogDensity: this.fogDensity,
      fogHeightFalloff: this.fogHeightFalloff,
      fogBaseHeight: this.fogBaseHeight,
      fogAnisotropy: this.fogAnisotropy,
      fogMaxOpacity: this.fogMaxOpacity,
      saturation: this.saturation,
      vignette: this.vignette,
      skyHorizon: [...this.skyHorizon],
      skyZenith: [...this.skyZenith],
      backdropMode: this.backdropMode,
      backgroundBlurriness: this.backgroundBlurriness,
      backgroundIntensity: this.backgroundIntensity,
      backgroundRotation: this.backgroundRotation,
      toneMapping: this.toneMapping,
      fxaaEnabled: this.fxaaEnabled,
    };
  }

  createGPUParticles(options: GPUParticleOptions): GPUParticleSystem {
    const sys = new GPUParticleSystem(this.device, this.format, this.sampleCount, options);
    this.gpuParticles.add(sys);
    return sys;
  }

  removeGPUParticles(sys: GPUParticleSystem): void {
    this.gpuParticles.delete(sys);
    sys.dispose();
  }

  registerGeometry(geo: GeometryData): MeshRecord {
    const neededVerts = this.vertexUsedFloats + geo.vertices.length;
    if (neededVerts > this.vertexCapacityFloats) {
      let nextCap = this.vertexCapacityFloats;
      while (nextCap < neededVerts) nextCap *= 2;
      const nextBuf = this.device.createBuffer({
        size: nextCap * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
      const nextColorBuf = this.device.createBuffer({
        size: (nextCap / VERTEX_FLOATS) * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
      if (this.vertexUsedFloats > 0) {
        const enc = this.device.createCommandEncoder();
        enc.copyBufferToBuffer(this.vertexBuffer, 0, nextBuf, 0, this.vertexUsedFloats * 4);
        enc.copyBufferToBuffer(
          this.vertexColorBuffer,
          0,
          nextColorBuf,
          0,
          (this.vertexUsedFloats / VERTEX_FLOATS) * 4,
        );
        this.device.queue.submit([enc.finish()]);
      }
      this.vertexBuffer.destroy();
      this.vertexColorBuffer.destroy();
      this.vertexBuffer = nextBuf;
      this.vertexColorBuffer = nextColorBuf;
      this.vertexCapacityFloats = nextCap;
    }

    const neededIdx = this.indexUsedU32 + geo.indices.length;
    if (neededIdx > this.indexCapacityU32) {
      let nextCap = this.indexCapacityU32;
      while (nextCap < neededIdx) nextCap *= 2;
      const nextBuf = this.device.createBuffer({
        size: nextCap * 4,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
      if (this.indexUsedU32 > 0) {
        const enc = this.device.createCommandEncoder();
        enc.copyBufferToBuffer(this.indexBuffer, 0, nextBuf, 0, this.indexUsedU32 * 4);
        this.device.queue.submit([enc.finish()]);
      }
      this.indexBuffer.destroy();
      this.indexBuffer = nextBuf;
      this.indexCapacityU32 = nextCap;
    }

    const baseVertex = this.vertexUsedFloats / VERTEX_FLOATS;
    const firstIndex = this.indexUsedU32;

    this.device.queue.writeBuffer(
      this.vertexBuffer,
      this.vertexUsedFloats * 4,
      geo.vertices.buffer,
      geo.vertices.byteOffset,
      geo.vertices.byteLength,
    );
    const packedColors = packVertexColorsUnorm8(geo.colors, geo.vertexCount);
    this.device.queue.writeBuffer(
      this.vertexColorBuffer,
      baseVertex * 4,
      packedColors.buffer,
      packedColors.byteOffset,
      packedColors.byteLength,
    );
    this.device.queue.writeBuffer(
      this.indexBuffer,
      this.indexUsedU32 * 4,
      geo.indices.buffer,
      geo.indices.byteOffset,
      geo.indices.byteLength,
    );

    this.vertexUsedFloats += geo.vertices.length;
    this.indexUsedU32 += geo.indices.length;

    let skinned = false;
    let skinDataOffset = 0;
    if (geo.skinJoints && geo.skinWeights && geo.skinJoints.length >= geo.vertexCount * 4) {
      skinned = true;
      skinDataOffset = this.skinVertexUsed;
      const neededSkin = this.skinVertexUsed + geo.vertexCount;
      let skinResized = false;
      if (neededSkin > this.skinVertexCapacity) {
        let nextCap = this.skinVertexCapacity;
        while (nextCap < neededSkin) nextCap *= 2;
        const nextBuf = this.device.createBuffer({
          size: nextCap * SKIN_VERTEX_STRIDE_BYTES,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
        });
        if (this.skinVertexUsed > 0) {
          const enc = this.device.createCommandEncoder();
          enc.copyBufferToBuffer(
            this.skinVertexBuffer,
            0,
            nextBuf,
            0,
            this.skinVertexUsed * SKIN_VERTEX_STRIDE_BYTES,
          );
          this.device.queue.submit([enc.finish()]);
        }
        this.skinVertexBuffer.destroy();
        this.skinVertexBuffer = nextBuf;
        this.skinVertexCapacity = nextCap;
        skinResized = true;
      }

      const packed = new ArrayBuffer(geo.vertexCount * SKIN_VERTEX_STRIDE_BYTES);
      const u32 = new Uint32Array(packed);
      const f32 = new Float32Array(packed);
      for (let v = 0; v < geo.vertexCount; v++) {
        const o8 = v * 8;
        const j4 = v * 4;
        u32[o8] = geo.skinJoints[j4];
        u32[o8 + 1] = geo.skinJoints[j4 + 1];
        u32[o8 + 2] = geo.skinJoints[j4 + 2];
        u32[o8 + 3] = geo.skinJoints[j4 + 3];
        f32[o8 + 4] = geo.skinWeights[j4];
        f32[o8 + 5] = geo.skinWeights[j4 + 1];
        f32[o8 + 6] = geo.skinWeights[j4 + 2];
        f32[o8 + 7] = geo.skinWeights[j4 + 3];
      }
      this.device.queue.writeBuffer(
        this.skinVertexBuffer,
        skinDataOffset * SKIN_VERTEX_STRIDE_BYTES,
        packed,
      );
      this.skinVertexUsed += geo.vertexCount;
      if (skinResized) this.rebuildBindGroups();
    }

    const record: MeshRecord = {
      id: this.meshes.length,
      indexCount: geo.indexCount,
      firstIndex,
      baseVertex,
      skinned,
      skinDataOffset,
      bounds: [...geo.bounds],
    };
    this.meshes.push(record);
    return record;
  }

  getOrCreateBatch(
    meshId: number,
    textureGroupId = 0,
    alphaMode = 0,
    doubleSided = false,
    skinned = false,
    negativeScale = false,
  ): number {
    // Double-sided uses cullMode:'none' + shader parity inversion, so only single-sided meshes need CW frontFace batching.
    const useCwBatch = negativeScale && !doubleSided;
    const key = `${meshId}:${textureGroupId}:${alphaMode}:${doubleSided ? 1 : 0}:${skinned ? 1 : 0}:${useCwBatch ? 1 : 0}`;
    const existing = this.batchLookup.get(key);
    if (existing !== undefined) return existing;

    const batchId = this.batches.length;
    this.batches.push({
      batchId,
      meshId,
      textureGroupId,
      alphaMode,
      doubleSided,
      skinned,
      negativeScale: useCwBatch,
    });
    this.batchLookup.set(key, batchId);

    if (this.batches.length > this.batchCapacity) {
      this.batchCapacity *= 2;
      this.cameraIndirectBuffer.destroy();
      this.shadowIndirectBuffer.destroy();
      this.spotIndirectBuffer?.destroy();
      this.batchOffsetsBuffer.destroy();
      this.drawBatchUniformBuffer.destroy();
      this.cameraIndirectBuffer = this.device.createBuffer({
        size: this.batchCapacity * INDIRECT_STRIDE_BYTES,
        usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.shadowIndirectBuffer = this.device.createBuffer({
        size: this.batchCapacity * INDIRECT_STRIDE_BYTES,
        usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      if (this.spotShadowMapTexture) {
        this.spotIndirectBuffer = this.device.createBuffer({
          size: this.batchCapacity * INDIRECT_STRIDE_BYTES,
          usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
      }
      this.batchOffsetsBuffer = this.device.createBuffer({
        size: this.batchCapacity * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.drawBatchUniformBuffer = this.device.createBuffer({
        size: this.batchCapacity * DRAW_BATCH_DYNAMIC_STRIDE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.indirectTemplate = new Uint32Array(this.batchCapacity * 5);
      this.batchOffsetsData = new Uint32Array(this.batchCapacity);
      this.drawBatchUniformData = new Uint32Array(this.batchCapacity * 64);
      this.rebuildBindGroups();
    }
    return batchId;
  }

  private ensureJointCapacity(minJoints: number): void {
    if (minJoints <= this.jointCapacity) return;
    let next = this.jointCapacity;
    while (next < minJoints) next *= 2;
    this.jointMatricesBuffer.destroy();
    this.jointMatricesBuffer = this.device.createBuffer({
      size: next * 64,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.jointCapacity = next;
    this.rebuildBindGroups();
  }

  private ensureTransparentRunCapacity(minRuns: number): void {
    if (minRuns <= this.transparentRunCapacity) return;
    let next = this.transparentRunCapacity;
    while (next < minRuns) next *= 2;
    this.transparentDrawUniformBuffer.destroy();
    this.transparentDrawUniformBuffer = this.device.createBuffer({
      size: next * DRAW_BATCH_DYNAMIC_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.transparentDrawUniformData = new Uint32Array(next * 64);
    this.transparentRunCapacity = next;
    this.rebuildBindGroups();
  }

  private ensureInstanceCapacity(minCapacity: number): boolean {
    if (minCapacity <= this.instanceCapacity) return false;
    let nextCap = Math.max(1024, this.instanceCapacity || 1024);
    while (nextCap < minCapacity) nextCap *= 2;

    if (this.instanceCapacity > 0) {
      this.worldMatricesBuffer.destroy();
      this.worldBoundsBuffer.destroy();
      this.instanceMetaBuffer.destroy();
      this.cameraVisibleBuffer.destroy();
      this.shadowVisibleBuffer.destroy();
      this.spotVisibleBuffer?.destroy();
      this.transparentVisibleBuffer.destroy();
    }

    this.instanceCapacity = nextCap;
    this.worldMatricesBuffer = this.device.createBuffer({
      size: nextCap * 64,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.worldBoundsBuffer = this.device.createBuffer({
      size: nextCap * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.instanceMetaBuffer = this.device.createBuffer({
      size: nextCap * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.cameraVisibleBuffer = this.device.createBuffer({
      size: nextCap * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.shadowVisibleBuffer = this.device.createBuffer({
      size: nextCap * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    if (this.spotShadowMapTexture) {
      this.spotVisibleBuffer = this.device.createBuffer({
        size: nextCap * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
    this.transparentVisibleBuffer = this.device.createBuffer({
      size: nextCap * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.rebuildBindGroups();
    return true;
  }

  private ensureSpotShadowResources(): void {
    if (this.spotShadowMapTexture) return;
    this.spotShadowMapTexture = this.device.createTexture({
      size: [SPOT_SHADOW_MAP_SIZE, SPOT_SHADOW_MAP_SIZE, 1],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.spotShadowMapView = this.spotShadowMapTexture.createView();
    this.spotIndirectBuffer = this.device.createBuffer({
      size: this.batchCapacity * INDIRECT_STRIDE_BYTES,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.spotVisibleBuffer = this.device.createBuffer({
      size: this.instanceCapacity * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.rebuildBindGroups();
  }

  private rebuildBindGroups(): void {
    this.cameraCullBG = this.device.createBindGroup({
      layout: this.cullLayout,
      entries: [
        { binding: 0, resource: { buffer: this.cameraCullUniformBuffer } },
        { binding: 1, resource: { buffer: this.worldBoundsBuffer } },
        { binding: 2, resource: { buffer: this.instanceMetaBuffer } },
        { binding: 3, resource: { buffer: this.cameraIndirectBuffer } },
        { binding: 4, resource: { buffer: this.cameraVisibleBuffer } },
        { binding: 5, resource: { buffer: this.batchOffsetsBuffer } },
      ],
    });
    this.shadowCullBG = this.device.createBindGroup({
      layout: this.cullLayout,
      entries: [
        { binding: 0, resource: { buffer: this.shadowCullUniformBuffer } },
        { binding: 1, resource: { buffer: this.worldBoundsBuffer } },
        { binding: 2, resource: { buffer: this.instanceMetaBuffer } },
        { binding: 3, resource: { buffer: this.shadowIndirectBuffer } },
        { binding: 4, resource: { buffer: this.shadowVisibleBuffer } },
        { binding: 5, resource: { buffer: this.batchOffsetsBuffer } },
      ],
    });
    const makeShadowStaticBG = (camBuf: GPUBuffer, visBuf: GPUBuffer) =>
      this.device.createBindGroup({
        layout: this.shadowStaticLayout,
        entries: [
          { binding: 0, resource: { buffer: camBuf } },
          { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
          { binding: 2, resource: { buffer: visBuf } },
          { binding: 3, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
        ],
      });
    const makeShadowSkinnedBG = (camBuf: GPUBuffer, visBuf: GPUBuffer) =>
      this.device.createBindGroup({
        layout: this.shadowSkinnedLayout,
        entries: [
          { binding: 0, resource: { buffer: camBuf } },
          { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
          { binding: 2, resource: { buffer: visBuf } },
          { binding: 3, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
          { binding: 4, resource: { buffer: this.instanceMetaBuffer } },
          { binding: 5, resource: { buffer: this.skinVertexBuffer } },
          { binding: 6, resource: { buffer: this.jointMatricesBuffer } },
        ],
      });
    const makeShadowStaticMaskBG = (camBuf: GPUBuffer, visBuf: GPUBuffer) =>
      this.device.createBindGroup({
        layout: this.shadowStaticMaskLayout,
        entries: [
          { binding: 0, resource: { buffer: camBuf } },
          { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
          { binding: 2, resource: { buffer: visBuf } },
          { binding: 3, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
          { binding: 4, resource: { buffer: this.instanceMetaBuffer } },
          { binding: 5, resource: { buffer: this.materialsBuffer } },
        ],
      });
    const makeShadowSkinnedMaskBG = (camBuf: GPUBuffer, visBuf: GPUBuffer) =>
      this.device.createBindGroup({
        layout: this.shadowSkinnedMaskLayout,
        entries: [
          { binding: 0, resource: { buffer: camBuf } },
          { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
          { binding: 2, resource: { buffer: visBuf } },
          { binding: 3, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
          { binding: 4, resource: { buffer: this.instanceMetaBuffer } },
          { binding: 5, resource: { buffer: this.materialsBuffer } },
          { binding: 6, resource: { buffer: this.skinVertexBuffer } },
          { binding: 7, resource: { buffer: this.jointMatricesBuffer } },
        ],
      });
    this.shadowStaticNearBG = makeShadowStaticBG(this.shadowNearCamBuffer, this.shadowVisibleBuffer);
    this.shadowSkinnedNearBG = makeShadowSkinnedBG(this.shadowNearCamBuffer, this.shadowVisibleBuffer);
    this.shadowStaticMaskNearBG = makeShadowStaticMaskBG(this.shadowNearCamBuffer, this.shadowVisibleBuffer);
    this.shadowSkinnedMaskNearBG = makeShadowSkinnedMaskBG(this.shadowNearCamBuffer, this.shadowVisibleBuffer);
    this.shadowStaticFarBG = makeShadowStaticBG(this.shadowFarCamBuffer, this.shadowVisibleBuffer);
    this.shadowSkinnedFarBG = makeShadowSkinnedBG(this.shadowFarCamBuffer, this.shadowVisibleBuffer);
    this.shadowStaticMaskFarBG = makeShadowStaticMaskBG(this.shadowFarCamBuffer, this.shadowVisibleBuffer);
    this.shadowSkinnedMaskFarBG = makeShadowSkinnedMaskBG(this.shadowFarCamBuffer, this.shadowVisibleBuffer);

    if (this.spotIndirectBuffer && this.spotVisibleBuffer) {
      this.spotCullBG = this.device.createBindGroup({
        layout: this.cullLayout,
        entries: [
          { binding: 0, resource: { buffer: this.spotCullUniformBuffer } },
          { binding: 1, resource: { buffer: this.worldBoundsBuffer } },
          { binding: 2, resource: { buffer: this.instanceMetaBuffer } },
          { binding: 3, resource: { buffer: this.spotIndirectBuffer } },
          { binding: 4, resource: { buffer: this.spotVisibleBuffer } },
          { binding: 5, resource: { buffer: this.batchOffsetsBuffer } },
        ],
      });
      this.shadowStaticSpotBG = makeShadowStaticBG(this.spotShadowCamBuffer, this.spotVisibleBuffer);
      this.shadowSkinnedSpotBG = makeShadowSkinnedBG(this.spotShadowCamBuffer, this.spotVisibleBuffer);
      this.shadowStaticMaskSpotBG = makeShadowStaticMaskBG(this.spotShadowCamBuffer, this.spotVisibleBuffer);
      this.shadowSkinnedMaskSpotBG = makeShadowSkinnedMaskBG(this.spotShadowCamBuffer, this.spotVisibleBuffer);
    }

    const spotMapView = this.spotShadowMapView ?? this.dummySpotShadowView;
    const makePbrEntries = (
      visibleBuf: GPUBuffer,
      drawUniformBuf: GPUBuffer,
      opaqueView: GPUTextureView,
    ): GPUBindGroupEntry[] => [
      { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
      { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
      { binding: 2, resource: { buffer: this.instanceMetaBuffer } },
      { binding: 3, resource: { buffer: visibleBuf } },
      { binding: 4, resource: { buffer: this.materialsBuffer } },
      { binding: 5, resource: { buffer: this.pointLightsBuffer } },
      { binding: 6, resource: this.shadowMapView },
      { binding: 7, resource: this.shadowSampler },
      { binding: 8, resource: { buffer: drawUniformBuf, offset: 0, size: 16 } },
      { binding: 9, resource: this.ibl.envView },
      { binding: 10, resource: this.ibl.irradianceView },
      { binding: 11, resource: this.ibl.brdfLutView },
      { binding: 12, resource: this.ibl.sampler },
      { binding: 13, resource: opaqueView },
      { binding: 14, resource: { buffer: this.spotShadowUniformBuffer } },
      { binding: 15, resource: spotMapView },
    ];

    const basePbrEntries = makePbrEntries(
      this.cameraVisibleBuffer,
      this.drawBatchUniformBuffer,
      this.dummyOpaqueView,
    );
    this.pbrGlobalBG = this.device.createBindGroup({
      layout: this.pbrGlobalLayout,
      entries: basePbrEntries,
    });
    this.pbrSkinnedGlobalBG = this.device.createBindGroup({
      layout: this.pbrSkinnedGlobalLayout,
      entries: [
        ...basePbrEntries,
        { binding: 16, resource: { buffer: this.skinVertexBuffer } },
        { binding: 17, resource: { buffer: this.jointMatricesBuffer } },
      ],
    });

    this.rebuildTransparentBindGroups(this.post.opaqueSceneView ?? this.dummyOpaqueView);
  }

  private rebuildTransparentBindGroups(opaqueView: GPUTextureView): void {
    const spotMapView = this.spotShadowMapView ?? this.dummySpotShadowView;
    const transPbrEntries: GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
      { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
      { binding: 2, resource: { buffer: this.instanceMetaBuffer } },
      { binding: 3, resource: { buffer: this.transparentVisibleBuffer } },
      { binding: 4, resource: { buffer: this.materialsBuffer } },
      { binding: 5, resource: { buffer: this.pointLightsBuffer } },
      { binding: 6, resource: this.shadowMapView },
      { binding: 7, resource: this.shadowSampler },
      { binding: 8, resource: { buffer: this.transparentDrawUniformBuffer, offset: 0, size: 16 } },
      { binding: 9, resource: this.ibl.envView },
      { binding: 10, resource: this.ibl.irradianceView },
      { binding: 11, resource: this.ibl.brdfLutView },
      { binding: 12, resource: this.ibl.sampler },
      { binding: 13, resource: opaqueView },
      { binding: 14, resource: { buffer: this.spotShadowUniformBuffer } },
      { binding: 15, resource: spotMapView },
    ];
    this.transparentPbrGlobalBG = this.device.createBindGroup({
      layout: this.pbrGlobalLayout,
      entries: transPbrEntries,
    });
    this.transparentPbrSkinnedGlobalBG = this.device.createBindGroup({
      layout: this.pbrSkinnedGlobalLayout,
      entries: [
        ...transPbrEntries,
        { binding: 16, resource: { buffer: this.skinVertexBuffer } },
        { binding: 17, resource: { buffer: this.jointMatricesBuffer } },
      ],
    });
    this.opaqueBackdropBoundView = opaqueView;
  }

  private selectPipeline(pipes: PipelineSet, b: BatchRecord, isBlend: boolean): GPURenderPipeline {
    const needsTexGroup = b.textureGroupId !== 0 || b.skinned || b.alphaMode !== 0;
    if (!needsTexGroup && !isBlend) {
      if (b.doubleSided) return pipes.untexturedDouble;
      return b.negativeScale ? pipes.untexturedBackCW : pipes.untexturedBack;
    }
    if (b.skinned) {
      if (isBlend) {
        if (b.doubleSided) return pipes.skinnedBlendDouble;
        return b.negativeScale ? pipes.skinnedBlendBackCW : pipes.skinnedBlendBack;
      }
      if (b.doubleSided) return pipes.skinnedDouble;
      return b.negativeScale ? pipes.skinnedBackCW : pipes.skinnedBack;
    }
    if (isBlend) {
      if (b.doubleSided) return pipes.blendDouble;
      return b.negativeScale ? pipes.blendBackCW : pipes.blendBack;
    }
    if (b.doubleSided) return pipes.opaqueDouble;
    return b.negativeScale ? pipes.opaqueBackCW : pipes.opaqueBack;
  }

  renderFrame(
    world: WasmWorld,
    camera: PerspectiveCamera,
    materials: MaterialTable,
    lights: LightRig,
    timeSec: number,
    canvasWidth: number,
    canvasHeight: number,
    dtSec = 0.016,
  ): FrameUploadTelemetry {
    if (this.disposed) {
      return { uploadedBytes: 0, drawCalls: 0, gpuUploadMs: 0 };
    }

    // Zero-size / NaN / minimized surface guard
    if (!this.post.ensureSize(canvasWidth, canvasHeight)) {
      return { uploadedBytes: 0, drawCalls: 0, gpuUploadMs: 0 };
    }

    const uploadStart = performance.now();
    let uploadedBytes = 0;

    const maxSlot = world.maxSlot;
    const resized = this.ensureInstanceCapacity(Math.max(1024, maxSlot));

    let boundsView: Float32Array | null = null;
    let metaView: Uint32Array | null = null;

    // 1. Coalesced zero-copy upload of dirty chunks
    if (maxSlot > 0) {
      const mats = world.matricesView();
      boundsView = world.boundsView();
      metaView = world.metaView();

      if (resized) {
        this.device.queue.writeBuffer(this.worldMatricesBuffer, 0, mats.buffer, mats.byteOffset, maxSlot * 64);
        this.device.queue.writeBuffer(this.worldBoundsBuffer, 0, boundsView.buffer, boundsView.byteOffset, maxSlot * 16);
        this.device.queue.writeBuffer(this.instanceMetaBuffer, 0, metaView.buffer, metaView.byteOffset, maxSlot * 16);
        uploadedBytes += maxSlot * 96;
        world.clearDirtyChunks();
        world.clearMetaDirty();
      } else if (world.dirtyChunkCount > 0) {
        const uploadMeta = world.metaDirty;
        const dirtyWords = world.dirtyChunksView();
        const totalChunks = Math.ceil(maxSlot / CHUNK_SIZE);
        let c = 0;
        while (c < totalChunks) {
          if (((dirtyWords[c >>> 5] >>> (c & 31)) & 1) === 0) {
            c++;
            continue;
          }
          const runStart = c;
          while (c < totalChunks && (((dirtyWords[c >>> 5] >>> (c & 31)) & 1) !== 0)) {
            c++;
          }
          const slotStart = runStart * CHUNK_SIZE;
          const slotEnd = Math.min(c * CHUNK_SIZE, maxSlot);
          const count = slotEnd - slotStart;
          if (count > 0) {
            this.device.queue.writeBuffer(
              this.worldMatricesBuffer,
              slotStart * 64,
              mats.buffer,
              mats.byteOffset + slotStart * 64,
              count * 64,
            );
            this.device.queue.writeBuffer(
              this.worldBoundsBuffer,
              slotStart * 16,
              boundsView.buffer,
              boundsView.byteOffset + slotStart * 16,
              count * 16,
            );
            uploadedBytes += count * 80;
            if (uploadMeta) {
              this.device.queue.writeBuffer(
                this.instanceMetaBuffer,
                slotStart * 16,
                metaView.buffer,
                metaView.byteOffset + slotStart * 16,
                count * 16,
              );
              uploadedBytes += count * 16;
            }
          }
        }
        world.clearDirtyChunks();
        if (uploadMeta) world.clearMetaDirty();
      }
    }

    // 2. Upload active GPU skeletal joint matrices
    const totalJoints = world.totalJoints;
    if (totalJoints > 0) {
      this.ensureJointCapacity(totalJoints);
      const jm = world.jointMatricesView();
      this.device.queue.writeBuffer(this.jointMatricesBuffer, 0, jm.buffer, jm.byteOffset, jm.byteLength);
      uploadedBytes += jm.byteLength;
    }

    // 3. Upload materials (dirty-only) & point lights
    if (materials.dirty) {
      const mView = materials.dataView();
      this.device.queue.writeBuffer(this.materialsBuffer, 0, mView.buffer, mView.byteOffset, mView.byteLength);
      uploadedBytes += mView.byteLength;
      materials.dirty = false;
    }
    const plData = lights.packPointLights();
    if (lights.pointLights.length > 0) {
      const plBytes = lights.pointLights.length * POINT_LIGHT_STRIDE_BYTES;
      this.device.queue.writeBuffer(this.pointLightsBuffer, 0, plData.buffer, plData.byteOffset, plBytes);
      uploadedBytes += plBytes;
    }

    // 4. Upload SceneUniforms (448 bytes = 28 x vec4f, including 2-Cascade CSM matrices + analytical height fog)
    camera.updateMatrices();
    const { nearViewProj, farViewProj } = lights.computeShadowCascades(
      camera.target,
      lights.directional.shadowExtent,
      SHADOW_MAP_SIZE,
    );
    const useShadows = this.shadowsEnabled && lights.directional.castShadow;
    const spotShadowIdx = this.shadowsEnabled ? lights.findShadowCastingSpotIndex(camera.target) : -1;
    const useSpotShadow = spotShadowIdx >= 0;
    if (useSpotShadow) {
      this.ensureSpotShadowResources();
      const spotRes = computeSpotShadowMatrix(lights.pointLights[spotShadowIdx], {
        view: this.spotShadowViewScratch,
        proj: this.spotShadowProjScratch,
        viewProj: this.spotShadowViewProjScratch,
        planes: this.spotShadowPlanesScratch,
      });
      this.spotShadowUniformData.set(spotRes.viewProjMatrix, 0);
      this.spotShadowUniformData[16] = spotShadowIdx;
      this.spotShadowUniformData[17] = 0.0012;
      this.spotShadowUniformData[18] = 1.0 / SPOT_SHADOW_MAP_SIZE;
      this.spotShadowUniformData[19] = 1.0;
      this.device.queue.writeBuffer(
        this.spotShadowCamBuffer,
        0,
        spotRes.viewProjMatrix.buffer,
        spotRes.viewProjMatrix.byteOffset,
        64,
      );
      uploadedBytes += 64;
    } else {
      this.spotShadowUniformData[19] = 0.0;
    }
    this.device.queue.writeBuffer(
      this.spotShadowUniformBuffer,
      0,
      this.spotShadowUniformData.buffer,
      this.spotShadowUniformData.byteOffset,
      SPOT_SHADOW_UNIFORM_BYTES,
    );
    uploadedBytes += SPOT_SHADOW_UNIFORM_BYTES;
    const useHdrPost =
      this.bloomEnabled ||
      this.ssaoEnabled ||
      this.contactShadowsEnabled ||
      this.ssrEnabled ||
      this.godRaysEnabled ||
      this.fxaaEnabled ||
      this.dofEnabled ||
      this.chromaticAberration > 0.0005 ||
      this.filmGrain > 0.0005 ||
      Math.abs(this.contrast - 1.0) > 0.0005;

    const su = this.sceneUniformData;
    su.set(camera.viewProjMatrix, 0);
    su.set(farViewProj, 16);
    su[32] = camera.position[0];
    su[33] = camera.position[1];
    su[34] = camera.position[2];
    su[35] = this.iblIntensity;

    su[36] = lights.directional.direction[0];
    su[37] = lights.directional.direction[1];
    su[38] = lights.directional.direction[2];
    const shadowSoft = lights.directional.shadowSoftness;
    const clampedSoft = Number.isFinite(shadowSoft) ? Math.max(0.05, Math.min(4.0, shadowSoft!)) : 1.0;
    su[39] = useShadows ? clampedSoft : 0.0;

    su[40] = lights.directional.color[0] * lights.directional.intensity;
    su[41] = lights.directional.color[1] * lights.directional.intensity;
    su[42] = lights.directional.color[2] * lights.directional.intensity;
    su[43] = lights.directional.shadowBias;

    su[44] = lights.hemisphere.skyColor[0];
    su[45] = lights.hemisphere.skyColor[1];
    su[46] = lights.hemisphere.skyColor[2];
    su[47] = lights.hemisphere.intensity;

    su[48] = lights.hemisphere.groundColor[0];
    su[49] = lights.hemisphere.groundColor[1];
    su[50] = lights.hemisphere.groundColor[2];
    su[51] = lights.pointLights.length;

    su[52] = this.skyHorizon[0];
    su[53] = this.skyHorizon[1];
    su[54] = this.skyHorizon[2];
    su[55] = packBackdropModeId(this.backdropMode);

    su[56] = this.skyZenith[0];
    su[57] = this.skyZenith[1];
    su[58] = this.skyZenith[2];
    su[59] = 1.0 / SHADOW_MAP_SIZE;

    su.set(camera.invViewProjMatrix, 60);

    su[76] = this.wetness;
    su[77] = this.nightGlow;
    su[78] = this.exposure;
    su[79] = timeSec;

    su[80] = this.fogColor[0];
    su[81] = this.fogColor[1];
    su[82] = this.fogColor[2];
    su[83] = this.fogDensity;

    const refTexelWorld = (58 * 2) / SHADOW_MAP_SIZE;
    const shadowTexelScale = Math.max(0.25, Math.min(4.0, lights.shadowTexelWorldSize / refTexelWorld));
    su[84] = lights.directional.normalBias;
    su[85] = shadowTexelScale;
    su[86] = 1.85;
    su[87] = toneMapModeToId(this.toneMapping);

    const bgBlur = Number.isFinite(this.backgroundBlurriness)
      ? Math.max(0.0, Math.min(1.0, this.backgroundBlurriness))
      : 0.0;
    const bgIntensity = Number.isFinite(this.backgroundIntensity)
      ? Math.max(0.0, this.backgroundIntensity)
      : 1.0;
    const bgRot = Number.isFinite(this.backgroundRotation) ? this.backgroundRotation : 0.0;
    su[88] = bgBlur;
    su[89] = bgIntensity;
    su[90] = Math.cos(bgRot);
    su[91] = Math.sin(bgRot);
    su.set(nearViewProj, 92);
    su[108] = Number.isFinite(this.fogHeightFalloff) ? Math.max(0.0, this.fogHeightFalloff) : 0.0;
    su[109] = Number.isFinite(this.fogBaseHeight) ? this.fogBaseHeight : 0.0;
    su[110] = Number.isFinite(this.fogAnisotropy) ? Math.max(-0.85, Math.min(0.92, this.fogAnisotropy)) : 0.0;
    su[111] = Number.isFinite(this.fogMaxOpacity) ? Math.max(0.0, Math.min(1.0, this.fogMaxOpacity)) : 0.85;

    this.device.queue.writeBuffer(this.sceneUniformBuffer, 0, su.buffer, su.byteOffset, su.byteLength);
    uploadedBytes += su.byteLength;
    if (useShadows) {
      this.device.queue.writeBuffer(
        this.shadowNearCamBuffer,
        0,
        nearViewProj.buffer,
        nearViewProj.byteOffset,
        64,
      );
      this.device.queue.writeBuffer(
        this.shadowFarCamBuffer,
        0,
        farViewProj.buffer,
        farViewProj.byteOffset,
        64,
      );
      uploadedBytes += 128;
    }

    // 5. Partition active batches & build back-to-front sorted transparent draw runs
    const numBatches = this.batches.length;
    const opaqueBatches: BatchRecord[] = [];
    const blendBatchSet = new Set<number>();

    if (numBatches > 0 && maxSlot > 0) {
      const batchCounts = world.batchCountsView();
      let prefixOffset = 0;
      for (let b = 0; b < numBatches; b++) {
        const rec = this.batches[b];
        const mesh = this.meshes[rec.meshId];
        const count = b < batchCounts.length ? batchCounts[b] : 0;
        const o = b * 5;
        this.indirectTemplate[o] = mesh.indexCount;
        this.indirectTemplate[o + 1] = 0;
        this.indirectTemplate[o + 2] = mesh.firstIndex;
        this.indirectTemplate[o + 3] = mesh.baseVertex;
        this.indirectTemplate[o + 4] = 0;

        this.batchOffsetsData[b] = prefixOffset;
        const uBase = b * 64;
        this.drawBatchUniformData[uBase] = prefixOffset;
        this.drawBatchUniformData[uBase + 1] = mesh.skinDataOffset;
        this.drawBatchUniformData[uBase + 2] = mesh.baseVertex >>> 0;
        this.drawBatchUniformData[uBase + 3] = rec.negativeScale ? 1 : 0;

        prefixOffset += count;
        if (count > 0) {
          if (rec.alphaMode === ALPHA_BLEND) blendBatchSet.add(b);
          else opaqueBatches.push(rec);
        }
      }

      if (opaqueBatches.length > 0) {
        const indirectBytes = numBatches * INDIRECT_STRIDE_BYTES;
        this.device.queue.writeBuffer(this.cameraIndirectBuffer, 0, this.indirectTemplate.buffer, 0, indirectBytes);
        this.device.queue.writeBuffer(this.batchOffsetsBuffer, 0, this.batchOffsetsData.buffer, 0, numBatches * 4);
        this.device.queue.writeBuffer(
          this.drawBatchUniformBuffer,
          0,
          this.drawBatchUniformData.buffer,
          0,
          numBatches * DRAW_BATCH_DYNAMIC_STRIDE,
        );

        if (useShadows) {
          this.device.queue.writeBuffer(this.shadowIndirectBuffer, 0, this.indirectTemplate.buffer, 0, indirectBytes);
        }
        if (useSpotShadow && this.spotIndirectBuffer) {
          this.device.queue.writeBuffer(this.spotIndirectBuffer, 0, this.indirectTemplate.buffer, 0, indirectBytes);
        }

        this.cullUniformF32.set(camera.frustumPlanes, 0);
        this.cullUniformU32[24] = maxSlot;
        this.cullUniformU32[25] = numBatches;
        this.cullUniformU32[26] = FLAG_ALIVE | FLAG_VISIBLE;
        this.cullUniformU32[27] = 0;
        this.device.queue.writeBuffer(this.cameraCullUniformBuffer, 0, this.cullUniformScratch);

        if (useShadows) {
          this.cullUniformF32.set(lights.shadowFrustumPlanes, 0);
          this.cullUniformU32[24] = maxSlot;
          this.cullUniformU32[25] = numBatches;
          this.cullUniformU32[26] = 7; // ALIVE | VISIBLE | CAST_SHADOW
          this.cullUniformU32[27] = 0;
          this.device.queue.writeBuffer(this.shadowCullUniformBuffer, 0, this.cullUniformScratch);
        }
        if (useSpotShadow) {
          this.cullUniformF32.set(this.spotShadowPlanesScratch, 0);
          this.cullUniformU32[24] = maxSlot;
          this.cullUniformU32[25] = numBatches;
          this.cullUniformU32[26] = 7; // ALIVE | VISIBLE | CAST_SHADOW
          this.cullUniformU32[27] = 0;
          this.device.queue.writeBuffer(this.spotCullUniformBuffer, 0, this.cullUniformScratch);
        }
      }
    }

    // 5b. Dedicated back-to-front sorted transparent pass (`alphaMode === ALPHA_BLEND`)
    const transparentRuns: TransparentDrawRun[] = [];
    if (blendBatchSet.size > 0 && maxSlot > 0 && metaView && boundsView) {
      const planes = camera.frustumPlanes;
      const transparentItems: TransparentDrawableItem[] = [];
      const reqFlags = FLAG_ALIVE | FLAG_VISIBLE;

      for (let s = 0; s < maxSlot; s++) {
        const m4 = s * 4;
        if ((metaView[m4 + 2] & reqFlags) !== reqFlags) continue;
        const batchId = metaView[m4];
        if (!blendBatchSet.has(batchId)) continue;

        const cx = boundsView[m4];
        const cy = boundsView[m4 + 1];
        const cz = boundsView[m4 + 2];
        const radius = boundsView[m4 + 3];
        if (radius >= 0) {
          let visible = true;
          for (let p = 0; p < 6; p++) {
            const po = p * 4;
            if (planes[po] * cx + planes[po + 1] * cy + planes[po + 2] * cz + planes[po + 3] < -radius) {
              visible = false;
              break;
            }
          }
          if (!visible) continue;
        }
        transparentItems.push({ slot: s, batchId, centerX: cx, centerY: cy, centerZ: cz, radius });
      }

      if (transparentItems.length > 0) {
        sortTransparentDrawablesBackToFront(transparentItems, camera.viewMatrix);
        if (transparentItems.length > this.transparentVisibleScratch.length) {
          this.transparentVisibleScratch = new Uint32Array(
            Math.max(transparentItems.length, this.transparentVisibleScratch.length * 2),
          );
        }

        let curBatch = transparentItems[0].batchId;
        let runStart = 0;
        for (let i = 0; i < transparentItems.length; i++) {
          this.transparentVisibleScratch[i] = transparentItems[i].slot;
          const bId = transparentItems[i].batchId;
          if (bId !== curBatch) {
            transparentRuns.push({ batchId: curBatch, firstOffset: runStart, instanceCount: i - runStart });
            curBatch = bId;
            runStart = i;
          }
        }
        transparentRuns.push({
          batchId: curBatch,
          firstOffset: runStart,
          instanceCount: transparentItems.length - runStart,
        });

        const useScreenSpaceRefraction = useHdrPost && materials.hasTransmissiveMaterials();
        this.ensureTransparentRunCapacity(transparentRuns.length);
        for (let r = 0; r < transparentRuns.length; r++) {
          const run = transparentRuns[r];
          const rec = this.batches[run.batchId];
          const mesh = this.meshes[rec.meshId];
          const uBase = r * 64;
          this.transparentDrawUniformData[uBase] = run.firstOffset;
          this.transparentDrawUniformData[uBase + 1] = mesh.skinDataOffset;
          this.transparentDrawUniformData[uBase + 2] = mesh.baseVertex >>> 0;
          this.transparentDrawUniformData[uBase + 3] =
            (rec.negativeScale ? 1 : 0) | (useScreenSpaceRefraction ? 2 : 0);
        }

        const visBytes = transparentItems.length * 4;
        const runUniformBytes = transparentRuns.length * DRAW_BATCH_DYNAMIC_STRIDE;
        this.device.queue.writeBuffer(
          this.transparentVisibleBuffer,
          0,
          this.transparentVisibleScratch.buffer,
          0,
          visBytes,
        );
        this.device.queue.writeBuffer(
          this.transparentDrawUniformBuffer,
          0,
          this.transparentDrawUniformData.buffer,
          0,
          runUniformBytes,
        );
        uploadedBytes += visBytes + runUniformBytes;
      }
    }

    const gpuUploadMs = performance.now() - uploadStart;

    // 6. Encode GPU Command Buffer
    const encoder = this.device.createCommandEncoder();

    for (const ps of this.gpuParticles) {
      ps.encodeCompute(encoder, timeSec, dtSec);
    }

    const workgroups = Math.ceil(maxSlot / 64);
    if (opaqueBatches.length > 0 && workgroups > 0) {
      const cullPass = encoder.beginComputePass();
      cullPass.setPipeline(this.cullPipeline);
      cullPass.setBindGroup(0, this.cameraCullBG);
      cullPass.dispatchWorkgroups(workgroups);
      if (useShadows) {
        cullPass.setBindGroup(0, this.shadowCullBG);
        cullPass.dispatchWorkgroups(workgroups);
      }
      if (useSpotShadow && this.spotCullBG) {
        cullPass.setBindGroup(0, this.spotCullBG);
        cullPass.dispatchWorkgroups(workgroups);
      }
      cullPass.end();
    }

    let drawCalls = 0;

    // 6c. 2-Cascade Directional Shadow Atlas Pass (left 2048x2048 = Near hero, right 2048x2048 = Far world)
    if (useShadows) {
      const shadowPass = encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadowMapView,
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      if (opaqueBatches.length > 0) {
        shadowPass.setVertexBuffer(0, this.vertexBuffer);
        shadowPass.setVertexBuffer(1, this.vertexColorBuffer);
        shadowPass.setIndexBuffer(this.indexBuffer, 'uint32');
        const cascades: Array<[number, GPUBindGroup, GPUBindGroup, GPUBindGroup, GPUBindGroup]> = [
          [0, this.shadowStaticNearBG, this.shadowSkinnedNearBG, this.shadowStaticMaskNearBG, this.shadowSkinnedMaskNearBG],
          [SHADOW_MAP_SIZE, this.shadowStaticFarBG, this.shadowSkinnedFarBG, this.shadowStaticMaskFarBG, this.shadowSkinnedMaskFarBG],
        ];
        for (const [vx, staticBG, skinnedBG, staticMaskBG, skinnedMaskBG] of cascades) {
          shadowPass.setViewport(vx, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, 0, 1);
          shadowPass.setScissorRect(vx, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
          let lastPipe: GPURenderPipeline | null = null;
          let boundTexGroup = -1;
          for (const b of opaqueBatches) {
            const isMask = b.alphaMode === ALPHA_MASK;
            const pipe = isMask
              ? (b.skinned ? this.shadowSkinnedMaskPipeline : this.shadowStaticMaskPipeline)
              : b.skinned
                ? this.shadowSkinnedPipeline
                : b.doubleSided
                  ? this.shadowStaticDoublePipeline
                  : b.negativeScale
                    ? this.shadowStaticBackCWPipeline
                    : this.shadowStaticBackPipeline;
            if (pipe !== lastPipe) {
              shadowPass.setPipeline(pipe);
              lastPipe = pipe;
              boundTexGroup = -1;
            }
            shadowPass.setBindGroup(
              0,
              isMask ? (b.skinned ? skinnedMaskBG : staticMaskBG) : (b.skinned ? skinnedBG : staticBG),
              [b.batchId * DRAW_BATCH_DYNAMIC_STRIDE],
            );
            if (isMask && b.textureGroupId !== boundTexGroup) {
              const group = this.textures.groups[b.textureGroupId] ?? this.textures.groups[0];
              shadowPass.setBindGroup(1, group.bindGroup);
              boundTexGroup = b.textureGroupId;
            }
            shadowPass.drawIndexedIndirect(this.shadowIndirectBuffer, b.batchId * INDIRECT_STRIDE_BYTES);
            drawCalls++;
          }
        }
      }
      shadowPass.end();
    }

    // 6c-2. Perspective Spot-Light Shadow Pass (1024x1024 depth32float, lazily allocated only when a SpotLight casts shadows)
    if (
      useSpotShadow &&
      this.spotShadowMapView &&
      this.shadowStaticSpotBG &&
      this.shadowSkinnedSpotBG &&
      this.shadowStaticMaskSpotBG &&
      this.shadowSkinnedMaskSpotBG &&
      this.spotIndirectBuffer
    ) {
      const spotPass = encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.spotShadowMapView,
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      if (opaqueBatches.length > 0) {
        spotPass.setVertexBuffer(0, this.vertexBuffer);
        spotPass.setVertexBuffer(1, this.vertexColorBuffer);
        spotPass.setIndexBuffer(this.indexBuffer, 'uint32');
        let lastPipe: GPURenderPipeline | null = null;
        let boundTexGroup = -1;
        for (const b of opaqueBatches) {
          const isMask = b.alphaMode === ALPHA_MASK;
          const pipe = isMask
            ? (b.skinned ? this.shadowSkinnedMaskPipeline : this.shadowStaticMaskPipeline)
            : b.skinned
              ? this.shadowSkinnedPipeline
              : b.doubleSided
                ? this.shadowStaticDoublePipeline
                : b.negativeScale
                  ? this.shadowStaticBackCWPipeline
                  : this.shadowStaticBackPipeline;
          if (pipe !== lastPipe) {
            spotPass.setPipeline(pipe);
            lastPipe = pipe;
            boundTexGroup = -1;
          }
          spotPass.setBindGroup(
            0,
            isMask
              ? (b.skinned ? this.shadowSkinnedMaskSpotBG : this.shadowStaticMaskSpotBG)
              : (b.skinned ? this.shadowSkinnedSpotBG : this.shadowStaticSpotBG),
            [b.batchId * DRAW_BATCH_DYNAMIC_STRIDE],
          );
          if (isMask && b.textureGroupId !== boundTexGroup) {
            const group = this.textures.groups[b.textureGroupId] ?? this.textures.groups[0];
            spotPass.setBindGroup(1, group.bindGroup);
            boundTexGroup = b.textureGroupId;
          }
          spotPass.drawIndexedIndirect(this.spotIndirectBuffer, b.batchId * INDIRECT_STRIDE_BYTES);
          drawCalls++;
        }
      }
      spotPass.end();
    }

    // 6d. Main Pass: Dual-Path (Direct-to-Swapchain SDR Fast-Path vs Cinema HDR rgba16float)
    // When KHR_materials_transmission drawables are visible in HDR mode, split opaque & transparent passes
    // and copy the MSAA-resolved linear HDR opaque scene into opaqueSceneTex for screen-space refraction.
    const swapView = this.context.getCurrentTexture().createView();
    const pipes = useHdrPost ? this.hdrPipes : this.sdrPipes;
    const splitForRefraction = useHdrPost && transparentRuns.length > 0 && materials.hasTransmissiveMaterials();
    let opaqueCopyTex: GPUTexture | null = null;
    if (splitForRefraction) {
      const ensured = this.post.ensureOpaqueSceneTex();
      opaqueCopyTex = ensured.texture;
      if (ensured.recreated || this.opaqueBackdropBoundView !== ensured.view) {
        this.rebuildTransparentBindGroups(ensured.view);
      }
    }

    let colorAttachment: GPURenderPassColorAttachment;
    if (useHdrPost) {
      colorAttachment =
        this.sampleCount > 1 && this.post.hdrMsaaTex
          ? {
              view: this.post.hdrMsaaTex.createView(),
              resolveTarget: this.post.hdrColorTex!.createView(),
              clearValue: { r: 0.04, g: 0.06, b: 0.1, a: 1 },
              loadOp: 'clear',
              storeOp: splitForRefraction ? 'store' : 'discard',
            }
          : {
              view: this.post.hdrColorTex!.createView(),
              clearValue: { r: 0.04, g: 0.06, b: 0.1, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            };
    } else {
      colorAttachment =
        this.sampleCount > 1 && this.post.sdrMsaaTex
          ? {
              view: this.post.sdrMsaaTex.createView(),
              resolveTarget: swapView,
              clearValue: { r: 0.04, g: 0.06, b: 0.1, a: 1 },
              loadOp: 'clear',
              storeOp: 'discard',
            }
          : {
              view: swapView,
              clearValue: { r: 0.04, g: 0.06, b: 0.1, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            };
    }

    const mainPass = encoder.beginRenderPass({
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.post.depthTex!.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    mainPass.setPipeline(pipes.sky);
    mainPass.setBindGroup(0, this.skyBG);
    mainPass.draw(3);

    // Phase 1: Opaque & Alpha-Mask batches (depthWriteEnabled: true, GPU indirect)
    if (opaqueBatches.length > 0) {
      mainPass.setVertexBuffer(0, this.vertexBuffer);
      mainPass.setVertexBuffer(1, this.vertexColorBuffer);
      mainPass.setIndexBuffer(this.indexBuffer, 'uint32');

      let activePipe: GPURenderPipeline | null = null;
      let boundTexGroup = -1;

      for (const b of opaqueBatches) {
        const needsTexGroup = b.textureGroupId !== 0 || b.skinned || b.alphaMode !== 0;
        const pipe = this.selectPipeline(pipes, b, false);

        if (pipe !== activePipe) {
          mainPass.setPipeline(pipe);
          activePipe = pipe;
          boundTexGroup = -1;
        }

        mainPass.setBindGroup(
          0,
          b.skinned ? this.pbrSkinnedGlobalBG : this.pbrGlobalBG,
          [b.batchId * DRAW_BATCH_DYNAMIC_STRIDE],
        );
        if (needsTexGroup && b.textureGroupId !== boundTexGroup) {
          const group = this.textures.groups[b.textureGroupId] ?? this.textures.groups[0];
          mainPass.setBindGroup(1, group.bindGroup);
          boundTexGroup = b.textureGroupId;
        }
        mainPass.drawIndexedIndirect(this.cameraIndirectBuffer, b.batchId * INDIRECT_STRIDE_BYTES);
        drawCalls++;
      }
    }

    let transPass = mainPass;
    if (splitForRefraction && opaqueCopyTex) {
      mainPass.end();
      encoder.copyTextureToTexture(
        { texture: this.post.hdrColorTex! },
        { texture: opaqueCopyTex },
        [this.post.targetWidth, this.post.targetHeight, 1],
      );
      const transColorAttachment: GPURenderPassColorAttachment =
        this.sampleCount > 1 && this.post.hdrMsaaTex
          ? {
              view: this.post.hdrMsaaTex.createView(),
              resolveTarget: this.post.hdrColorTex!.createView(),
              loadOp: 'load',
              storeOp: 'discard',
            }
          : {
              view: this.post.hdrColorTex!.createView(),
              loadOp: 'load',
              storeOp: 'store',
            };
      transPass = encoder.beginRenderPass({
        colorAttachments: [transColorAttachment],
        depthStencilAttachment: {
          view: this.post.depthTex!.createView(),
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      });
    }

    // Phase 2: Dedicated Back-to-Front Sorted Transparent Pass (depthWriteEnabled: false, alpha blend + SSR refraction)
    if (transparentRuns.length > 0) {
      transPass.setVertexBuffer(0, this.vertexBuffer);
      transPass.setVertexBuffer(1, this.vertexColorBuffer);
      transPass.setIndexBuffer(this.indexBuffer, 'uint32');

      let activePipe: GPURenderPipeline | null = null;
      let boundTexGroup = -1;

      for (let r = 0; r < transparentRuns.length; r++) {
        const run = transparentRuns[r];
        const b = this.batches[run.batchId];
        const mesh = this.meshes[b.meshId];
        const pipe = this.selectPipeline(pipes, b, true);

        if (pipe !== activePipe) {
          transPass.setPipeline(pipe);
          activePipe = pipe;
          boundTexGroup = -1;
        }

        transPass.setBindGroup(
          0,
          b.skinned ? this.transparentPbrSkinnedGlobalBG : this.transparentPbrGlobalBG,
          [r * DRAW_BATCH_DYNAMIC_STRIDE],
        );
        if (b.textureGroupId !== boundTexGroup) {
          const group = this.textures.groups[b.textureGroupId] ?? this.textures.groups[0];
          transPass.setBindGroup(1, group.bindGroup);
          boundTexGroup = b.textureGroupId;
        }
        transPass.drawIndexed(mesh.indexCount, run.instanceCount, mesh.firstIndex, mesh.baseVertex, 0);
        drawCalls++;
      }
    }

    for (const ps of this.gpuParticles) {
      ps.encodeRender(transPass, camera.viewMatrix, camera.viewProjMatrix, this.exposure, useHdrPost);
      drawCalls++;
    }

    transPass.end();

    // 6e. Cinema Post-Processing
    if (useHdrPost) {
      const sunWorldX = camera.position[0] - lights.directional.direction[0] * 120;
      const sunWorldY = camera.position[1] - lights.directional.direction[1] * 120;
      const sunWorldZ = camera.position[2] - lights.directional.direction[2] * 120;
      const vp = camera.viewProjMatrix;
      const cx = vp[0] * sunWorldX + vp[4] * sunWorldY + vp[8] * sunWorldZ + vp[12];
      const cy = vp[1] * sunWorldX + vp[5] * sunWorldY + vp[9] * sunWorldZ + vp[13];
      const cw = vp[3] * sunWorldX + vp[7] * sunWorldY + vp[11] * sunWorldZ + vp[15];
      const sunVisible = cw > 0.05;
      const sunScreenUV: [number, number] = sunVisible
        ? [0.5 + (cx / cw) * 0.5, 0.5 - (cy / cw) * 0.5]
        : [0.22, 0.16];

      this.post.encodePostProcess(encoder, swapView, camera.near, camera.far, {
        exposure: this.exposure,
        bloomEnabled: this.bloomEnabled,
        bloomThreshold: this.bloomThreshold,
        bloomIntensity: this.bloomIntensity,
        ssaoEnabled: this.ssaoEnabled,
        ssaoIntensity: this.ssaoIntensity,
        contactShadowsEnabled: this.contactShadowsEnabled,
        contactShadowLength: this.contactShadowLength,
        contactShadowIntensity: this.contactShadowIntensity,
        sunDirToLight: [
          -lights.directional.direction[0],
          -lights.directional.direction[1],
          -lights.directional.direction[2],
        ],
        ssrEnabled: this.ssrEnabled,
        ssrIntensity: this.ssrIntensity,
        ssrSurfaceMode: this.ssrSurfaceMode,
        ssrMaxDistance: this.ssrMaxDistance,
        ssrThickness: this.ssrThickness,
        godRaysEnabled: this.godRaysEnabled,
        godRaysIntensity: this.godRaysIntensity,
        sunScreenUV,
        sunShaftColor: this.sunShaftColor,
        cameraPos: [camera.position[0], camera.position[1], camera.position[2]],
        viewProj: camera.viewProjMatrix,
        invViewProj: camera.invViewProjMatrix,
        vignette: this.vignette,
        saturation: this.saturation,
        contrast: this.contrast,
        chromaticAberration: this.chromaticAberration,
        filmGrain: this.filmGrain,
        toneMapping: this.toneMapping,
        fxaaEnabled: this.fxaaEnabled,
        dofEnabled: this.dofEnabled,
        dofFocusDistance: this.dofFocusDistance,
        dofAperture: this.dofAperture,
        dofFocalLength: this.dofFocalLength,
        dofMaxBlur: this.dofMaxBlur,
      });
    }

    this.device.queue.submit([encoder.finish()]);
    return { uploadedBytes, drawCalls, gpuUploadMs };
  }

  /**
   * Decodes a Radiance `.hdr` buffer (or accepts a pre-decoded `DecodedHDRImage`) and
   * prefilters it on GPU into the active PMREM specular & diffuse irradiance cubemaps.
   */
  setEnvironmentHDR(
    source: ArrayBuffer | Uint8Array | DecodedHDRImage,
    options?: SetEnvironmentHDROptions & ParseHDROptions,
  ): DecodedHDRImage {
    const decoded =
      source instanceof ArrayBuffer || source instanceof Uint8Array
        ? parseRadianceHDR(source, options)
        : source;
    this.ibl.setEnvironmentFromHDR(decoded, options);
    if (options?.asBackground) {
      this.backdropMode = 'hdri';
      if (options.backgroundBlurriness !== undefined) {
        this.backgroundBlurriness = options.backgroundBlurriness;
      }
      if (options.backgroundIntensity !== undefined) {
        this.backgroundIntensity = options.backgroundIntensity;
      }
      if (options.backgroundRotation !== undefined) {
        this.backgroundRotation = options.backgroundRotation;
      }
    }
    return decoded;
  }

  /** Fetches a Radiance `.hdr` URL and prefilters it into the active WebGPU IBL cubemaps. */
  async loadEnvironmentHDR(
    url: string | URL,
    options?: SetEnvironmentHDROptions & ParseHDROptions,
  ): Promise<DecodedHDRImage> {
    const res = await fetch(url);
    if (!res.ok) {
      throw new BaryAssetError(
        'HDR_PARSE_FAILED',
        `Failed to fetch HDR environment (${res.status} ${res.statusText}): ${String(url)}`,
      );
    }
    const buf = await res.arrayBuffer();
    return this.setEnvironmentHDR(buf, options);
  }

  /** Whether a custom equirectangular `.hdr` HDRI is currently baked into the active PMREM cubemaps. */
  get hasCustomHDRI(): boolean {
    return this.ibl.hasCustomHDRI;
  }

  /** Bakes a named procedural IBL preset (`'day'`, `'studio'`, `'sunset'`, `'tokyo-night'`) into PMREM cubemaps. */
  setProceduralEnvironment(preset: ProceduralIBLPreset): void {
    this.ibl.setProceduralEnvironment(preset);
  }

  /** Restores the built-in procedural studio IBL cubemap (defaults to `'day'`). */
  resetEnvironment(preset: ProceduralIBLPreset = 'day'): void {
    this.ibl.resetStudioEnvironment(preset);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const ps of this.gpuParticles) ps.dispose();
    this.gpuParticles.clear();
    this.vertexBuffer.destroy();
    this.vertexColorBuffer.destroy();
    this.indexBuffer.destroy();
    this.skinVertexBuffer.destroy();
    this.jointMatricesBuffer.destroy();
    this.sceneUniformBuffer.destroy();
    this.spotShadowUniformBuffer.destroy();
    this.spotShadowCamBuffer.destroy();
    this.spotCullUniformBuffer.destroy();
    this.shadowNearCamBuffer.destroy();
    this.shadowFarCamBuffer.destroy();
    this.cameraCullUniformBuffer.destroy();
    this.shadowCullUniformBuffer.destroy();
    this.materialsBuffer.destroy();
    this.pointLightsBuffer.destroy();
    this.cameraIndirectBuffer.destroy();
    this.shadowIndirectBuffer.destroy();
    this.spotIndirectBuffer?.destroy();
    this.batchOffsetsBuffer.destroy();
    this.drawBatchUniformBuffer.destroy();
    this.transparentDrawUniformBuffer.destroy();
    if (this.instanceCapacity > 0) {
      this.worldMatricesBuffer.destroy();
      this.worldBoundsBuffer.destroy();
      this.instanceMetaBuffer.destroy();
      this.cameraVisibleBuffer.destroy();
      this.shadowVisibleBuffer.destroy();
      this.spotVisibleBuffer?.destroy();
      this.transparentVisibleBuffer.destroy();
    }
    this.shadowMapTexture.destroy();
    this.dummySpotShadowTex.destroy();
    this.spotShadowMapTexture?.destroy();
    this.dummyOpaqueTex.destroy();
    this.ibl.dispose();
    this.post.dispose();
    this.textures.dispose();
  }
}
