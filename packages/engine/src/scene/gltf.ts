import { BaryAssetError } from '../errors.js';
import { VERTEX_FLOATS, type GeometryData } from '../geometry/primitives.js';
import { normalize3, type QuatTuple, type Vec3Tuple } from '../math/types.js';
import type {
  ParsedGlbAnimation,
  ParsedGlbAsset,
  ParsedGlbCamera,
  ParsedGlbLight,
} from '../wasm/kernel.js';
import type { PerspectiveCamera } from './camera.js';
import { decodeDracoPrimitive } from './draco.js';
import type { EntityHandle } from './entity.js';
import { khrPunctualToRadiometric, MAX_POINT_LIGHTS } from './lights.js';
import {
  isSrgbTextureSemantic,
  type PBRTextureSemantic,
} from '../renderer/textures.js';
import {
  MAT_TEX_BASE_COLOR,
  MAT_TEX_EMISSIVE,
  MAT_TEX_METALLIC_ROUGHNESS,
  MAT_TEX_NORMAL,
  MAT_TEX_OCCLUSION,
} from './material.js';
import type { Scene } from './scene.js';

export interface InstantiateGLBOptions {
  position?: Vec3Tuple;
  rotation?: QuatTuple;
  euler?: Vec3Tuple;
  scale?: Vec3Tuple | number;
  parent?: EntityHandle;
  /** Default `true` (auto-plays clip 0 if present). Pass `false` to pause, or a clip index. */
  autoPlayAnimation?: boolean | number;
  /** Optional starting animation time offset in seconds (great for staggered crowds/city blocks). */
  animationTimeOffset?: number;
  castShadow?: boolean;
  /** Automatically apply `KHR_lights_punctual` directional/point/spot lights into `scene.lights` (default `true`). */
  applyLights?: boolean;
  /** Optional linear intensity multiplier applied after CIE 683 lm/W photometric conversion (default `1.0`). */
  lightIntensityScale?: number;
  /**
   * Automatically apply a glTF 2.0 `cameras` node transform & lens onto `scene.camera`
   * (`true` applies camera 0, a number selects a specific camera index, default `false`).
   */
  applyCamera?: boolean | number;
}

export type LoadGLBOptions = InstantiateGLBOptions;

export interface LoadedGlbCamera extends ParsedGlbCamera {
  /** Owning glTF node index, or `-1` if unattached. */
  nodeIndex: number;
  /** World-space eye position of the camera node. */
  position: Vec3Tuple;
  /** World-space forward vector (`-Z` of the camera node's world transform, per glTF 2.0 §3.7.3.1). */
  forward: Vec3Tuple;
  /** World-space up vector (`+Y` of the camera node's world transform). */
  up: Vec3Tuple;
  /** Derived look-at target (`position + forward * targetDistance`). */
  target: Vec3Tuple;
}

/**
 * Applies a world-space `LoadedGlbCamera` (from a `.glb` exported by Blender, `bary`, or Three.js)
 * cleanly onto a `PerspectiveCamera` and recomputes its view/projection/frustum matrices.
 */
export function applyGlbCamera(camera: PerspectiveCamera, glbCam: LoadedGlbCamera): void {
  camera.setPosition(glbCam.position[0], glbCam.position[1], glbCam.position[2]);
  camera.lookAt(glbCam.target[0], glbCam.target[1], glbCam.target[2]);
  camera.up[0] = glbCam.up[0];
  camera.up[1] = glbCam.up[1];
  camera.up[2] = glbCam.up[2];
  if (glbCam.type === 'orthographic') {
    camera.projection = 'orthographic';
    const halfH =
      Number.isFinite(glbCam.ymag) && glbCam.ymag > 1e-4
        ? glbCam.ymag
        : Number.isFinite(glbCam.xmag) && glbCam.xmag > 1e-4
          ? glbCam.xmag / Math.max(camera.aspect, 1e-4)
          : 5.0;
    camera.orthoHalfHeight = halfH;
    if (Number.isFinite(glbCam.xmag) && glbCam.xmag > 1e-4 && Number.isFinite(glbCam.ymag) && glbCam.ymag > 1e-4) {
      camera.aspect = glbCam.xmag / glbCam.ymag;
    }
  } else {
    camera.projection = 'perspective';
    if (Number.isFinite(glbCam.fovDeg) && glbCam.fovDeg > 1 && glbCam.fovDeg < 179) {
      camera.fov = glbCam.fovDeg;
    }
  }
  if (Number.isFinite(glbCam.znear) && glbCam.znear > 1e-4) {
    camera.near = glbCam.znear;
  }
  if (Number.isFinite(glbCam.zfar) && glbCam.zfar > camera.near + 1e-3) {
    camera.far = glbCam.zfar;
  } else if (glbCam.zfar === 0) {
    camera.far = Math.max(camera.far, 500);
  }
  if (glbCam.type === 'perspective' && Number.isFinite(glbCam.aspectRatio) && glbCam.aspectRatio > 1e-3) {
    camera.aspect = glbCam.aspectRatio;
  }
  camera.updateMatrices();
}

export interface WorldBounds {
  min: Vec3Tuple;
  max: Vec3Tuple;
  center: Vec3Tuple;
  size: Vec3Tuple;
  radius: number;
}

export interface GLBInstance {
  readonly root: EntityHandle;
  readonly entities: EntityHandle[];
  readonly animations: readonly ParsedGlbAnimation[];
  readonly cameras: readonly LoadedGlbCamera[];
  /** Ordered glTF 2.0 node names matching the asset's `nodes[]` array (`""` for unnamed nodes). */
  readonly nodeNames: readonly string[];
  readonly currentClipIndex: number;
  setClip(indexOrName: number | string, resetTime?: boolean): void;
  /** Smoothly blends from the active clip into `indexOrName` over `durationSec` seconds without pose snapping. */
  crossFadeTo(indexOrName: number | string, durationSec?: number, resetTime?: boolean): void;
  setTime(timeSec: number): void;
  setSpeed(speed: number): void;
  setPlaying(playing: boolean): void;
  /** Looks up the first live `EntityHandle` matching a glTF node name (exact match first, then case-insensitive). */
  getNodeByName(name: string): EntityHandle | null;
  /** Looks up all live `EntityHandle`s matching a glTF node name (exact match first, then case-insensitive). */
  getNodesByName(name: string): EntityHandle[];
  /** Overrides the material of every mesh primitive owned by the named glTF node; returns updated mesh count. */
  setNodeMaterial(name: string, materialId: number): number;
  /** Restores original glTF PBR materials on every mesh primitive owned by the named node (and optional descendants). */
  restoreNodeMaterial(name: string, recursive?: boolean): number;
  /** Shows or hides every mesh primitive owned by the named glTF node (and optional descendants); returns updated mesh count. */
  setNodeVisible(name: string, visible: boolean, recursive?: boolean): number;
  /** Computes the tight live world-space AABB across all alive mesh primitives in this instance (Arvo transform). */
  computeWorldBounds(): WorldBounds | null;
  /** Shows or hides all mesh entities in this GLB hierarchy. */
  setVisible(visible: boolean): void;
  /** Enables or disables shadow casting across all mesh entities in this GLB hierarchy. */
  setCastShadow(cast: boolean): void;
  /** Temporarily overrides every mesh entity's material (e.g. clay look-dev or highlight); undo with `restoreMaterials()`. */
  setMaterialOverride(materialId: number): void;
  /** Restores each mesh entity's original glTF PBR material after `setMaterialOverride()`. */
  restoreMaterials(): void;
  dispose(): void;
}

export interface LoadedGLBResult extends GLBInstance {
  readonly asset: GLBAsset;
  readonly meshCount: number;
  readonly materialCount: number;
  readonly textureCount: number;
  readonly dracoPrimitiveCount: number;
  readonly animationCount: number;
  readonly skinCount: number;
  readonly lightCount: number;
  readonly lights: readonly ParsedGlbLight[];
  readonly cameraCount: number;
  readonly cameras: readonly LoadedGlbCamera[];
  readonly parseTimeMs: number;
  readonly gpuUploadTimeMs: number;
}

/**
 * Reusable GPU-resident glTF 2.0 (`.glb`) asset template.
 * Geometry, Draco-decoded buffers, deduplicated sRGB/linear textures, PBR materials,
 * Rust animation clips, and inverse bind matrices are uploaded ONCE and shared across
 * any number of `instantiate()` calls (true GPU-driven batching across clones!).
 */
export interface ConvertedSpecGlossPBR {
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  diffuseImageIndex: number;
}

/**
 * Extra glTF 2.0 material metadata parsed directly from the binary `.glb` JSON chunk
 * with zero WASM overhead: `normalTexture.scale` (glTF 2.0 §3.7.2.1) and optional
 * Principled subsurface scattering parameters (`KHR_materials_subsurface` or `extras.bary` / `extras`).
 */
export interface GLBMaterialExtras {
  normalScale?: number;
  subsurface?: number;
  subsurfaceColor?: [number, number, number];
  subsurfaceRadius?: [number, number, number];
}

/**
 * Official Khronos `KHR_materials_pbrSpecularGlossiness` -> Metallic-Roughness PBR analytical converter
 * (1:1 parity with `bary` desktop, zero WASM footprint).
 */
export function convertSpecGlossToMetalRough(
  diffuseFactor: readonly number[] = [1, 1, 1, 1],
  specularFactor: readonly number[] = [1, 1, 1],
  glossinessFactor = 1.0,
): { baseColor: [number, number, number, number]; metallic: number; roughness: number } {
  const clamp01 = (v: unknown, def: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : def;
  const dr = clamp01(diffuseFactor[0], 1);
  const dg = clamp01(diffuseFactor[1], 1);
  const db = clamp01(diffuseFactor[2], 1);
  const da = clamp01(diffuseFactor[3], 1);
  const sr = clamp01(specularFactor[0], 1);
  const sg = clamp01(specularFactor[1], 1);
  const sb = clamp01(specularFactor[2], 1);
  const gloss = clamp01(glossinessFactor, 1);

  const F0 = 0.04;
  const perceived = (r: number, g: number, b: number) => Math.sqrt(0.299 * r * r + 0.587 * g * g + 0.114 * b * b);
  const oneMinusSpec = Math.max(0, Math.min(1, 1 - Math.max(sr, sg, sb)));
  const diffP = perceived(dr, dg, db);
  const specP = perceived(sr, sg, sb);
  let metallic = 0;
  if (specP >= F0) {
    const b = (diffP * oneMinusSpec) / (1 - F0) + specP - 2 * F0;
    const c = F0 - specP;
    const disc = Math.max(0, b * b - 4 * F0 * c);
    metallic = Math.max(0, Math.min(1, (-b + Math.sqrt(disc)) / (2 * F0)));
  }
  const invOm = 1 / Math.max(1 - metallic, 1e-6);
  const invM = 1 / Math.max(metallic, 1e-6);
  const m2 = metallic * metallic;
  const blendCh = (d: number, s: number) => {
    const fromDiff = d * (oneMinusSpec / (1 - F0)) * invOm;
    const fromSpec = (s - F0 * (1 - metallic)) * invM;
    return Math.max(0, Math.min(1, fromDiff * (1 - m2) + fromSpec * m2));
  };
  return {
    baseColor: [blendCh(dr, sr), blendCh(dg, sg), blendCh(db, sb), da],
    metallic,
    roughness: Math.max(0.04, Math.min(1, 1 - gloss)),
  };
}

function parseGlbJsonChunk(bytes: Uint8Array): Record<string, unknown> | null {
  if (bytes.byteLength < 20) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return null; // 'glTF'
  const jsonLen = dv.getUint32(12, true);
  const jsonType = dv.getUint32(16, true);
  if (jsonType !== 0x4e4f534a || 20 + jsonLen > bytes.byteLength) return null; // 'JSON'
  try {
    const text = new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen));
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Lightweight zero-WASM extractor for glTF 2.0 `nodes[i].name` strings from a binary `.glb` JSON chunk.
 * Returns `[]` cleanly on non-GLB or malformed payloads without throwing.
 */
export function extractGlbNodeNames(bytes: Uint8Array): string[] {
  const parsed = parseGlbJsonChunk(bytes);
  const nodes = parsed?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.map((n) => (n && typeof (n as { name?: unknown }).name === 'string' ? (n as { name: string }).name : ''));
}

/**
 * Zero-WASM extractor for legacy `KHR_materials_pbrSpecularGlossiness` material definitions in a `.glb`,
 * converting them into Metallic-Roughness PBR overrides + resolved `diffuseTexture` image indices.
 */
export function extractGlbSpecGlossMaterials(bytes: Uint8Array): Map<number, ConvertedSpecGlossPBR> {
  const out = new Map<number, ConvertedSpecGlossPBR>();
  const parsed = parseGlbJsonChunk(bytes);
  if (!parsed || !Array.isArray(parsed.materials)) return out;
  const textures = Array.isArray(parsed.textures) ? (parsed.textures as Array<{ source?: unknown }>) : [];
  for (let i = 0; i < parsed.materials.length; i++) {
    const mat = parsed.materials[i] as { extensions?: Record<string, unknown> } | undefined;
    const sg = mat?.extensions?.KHR_materials_pbrSpecularGlossiness as
      | {
          diffuseFactor?: number[];
          specularFactor?: number[];
          glossinessFactor?: number;
          diffuseTexture?: { index?: number };
        }
      | undefined;
    if (!sg || typeof sg !== 'object') continue;
    const conv = convertSpecGlossToMetalRough(sg.diffuseFactor, sg.specularFactor, sg.glossinessFactor);
    let diffuseImageIndex = -1;
    const texIdx = sg.diffuseTexture?.index;
    if (typeof texIdx === 'number' && Number.isInteger(texIdx) && texIdx >= 0 && texIdx < textures.length) {
      const src = textures[texIdx]?.source;
      if (typeof src === 'number' && Number.isInteger(src) && src >= 0) {
        diffuseImageIndex = src;
      }
    }
    out.set(i, { ...conv, diffuseImageIndex });
  }
  return out;
}

/**
 * Zero-WASM extractor for glTF 2.0 `normalTexture.scale` and subsurface scattering material metadata
 * (`KHR_materials_subsurface`, `extras.bary`, or top-level `extras` keys from `bary`/Blender exports).
 */
export function extractGlbMaterialExtras(bytes: Uint8Array): Map<number, GLBMaterialExtras> {
  const out = new Map<number, GLBMaterialExtras>();
  const parsed = parseGlbJsonChunk(bytes);
  if (!parsed || !Array.isArray(parsed.materials)) return out;

  const parseVec3 = (raw: unknown, clamp01: boolean): [number, number, number] | undefined => {
    if (!Array.isArray(raw) || raw.length < 3) return undefined;
    const a = raw[0], b = raw[1], c = raw[2];
    if (
      typeof a !== 'number' || !Number.isFinite(a) ||
      typeof b !== 'number' || !Number.isFinite(b) ||
      typeof c !== 'number' || !Number.isFinite(c)
    ) {
      return undefined;
    }
    return clamp01
      ? [Math.max(0, Math.min(1, a)), Math.max(0, Math.min(1, b)), Math.max(0, Math.min(1, c))]
      : [Math.max(0, a), Math.max(0, b), Math.max(0, c)];
  };

  for (let i = 0; i < parsed.materials.length; i++) {
    const mat = parsed.materials[i] as {
      normalTexture?: { scale?: unknown };
      extensions?: Record<string, unknown>;
      extras?: Record<string, unknown>;
    } | undefined;
    if (!mat || typeof mat !== 'object') continue;

    const entry: GLBMaterialExtras = {};
    let hasAny = false;

    const ns = mat.normalTexture?.scale;
    if (typeof ns === 'number' && Number.isFinite(ns) && ns >= 0) {
      entry.normalScale = Math.min(10, ns);
      hasAny = true;
    }

    const khrSss = mat.extensions?.KHR_materials_subsurface as Record<string, unknown> | undefined;
    const baryExt = (mat.extras?.bary && typeof mat.extras.bary === 'object'
      ? (mat.extras.bary as Record<string, unknown>)
      : undefined);
    const sssSrc = khrSss ?? baryExt ?? mat.extras;
    if (sssSrc && typeof sssSrc === 'object') {
      const s = sssSrc.subsurface ?? sssSrc.subsurfaceFactor;
      if (typeof s === 'number' && Number.isFinite(s) && s > 0) {
        entry.subsurface = Math.max(0, Math.min(1, s));
        hasAny = true;
      }
      const sc = parseVec3(sssSrc.subsurfaceColor ?? sssSrc.subsurface_color, true);
      if (sc) {
        entry.subsurfaceColor = sc;
        hasAny = true;
      }
      const sr = parseVec3(sssSrc.subsurfaceRadius ?? sssSrc.subsurface_radius, false);
      if (sr) {
        entry.subsurfaceRadius = sr;
        hasAny = true;
      }
    }

    if (hasAny) out.set(i, entry);
  }
  return out;
}

export class GLBAsset {
  readonly meshCount: number;
  readonly materialCount: number;
  readonly textureCount: number;
  readonly dracoPrimitiveCount: number;
  readonly animationCount: number;
  readonly skinCount: number;
  readonly lightCount: number;
  readonly cameraCount: number;
  readonly parseTimeMs: number;
  readonly gpuUploadTimeMs: number;
  readonly animations: readonly ParsedGlbAnimation[];
  readonly lights: readonly ParsedGlbLight[];
  readonly cameras: readonly ParsedGlbCamera[];
  readonly nodeNames: readonly string[];

  constructor(
    private readonly scene: Scene,
    private readonly parsed: ParsedGlbAsset,
    private readonly primMeshIds: number[],
    private readonly primMatIds: number[],
    private readonly primHasSkinData: boolean[],
    stats: {
      textureCount: number;
      dracoPrimitiveCount: number;
      parseTimeMs: number;
      gpuUploadTimeMs: number;
      nodeNames?: readonly string[];
    },
  ) {
    this.meshCount = primMeshIds.length;
    this.materialCount = parsed.materials.length;
    this.textureCount = stats.textureCount;
    this.dracoPrimitiveCount = stats.dracoPrimitiveCount;
    this.animationCount = parsed.animations.length;
    this.skinCount = parsed.skins.length;
    this.lightCount = parsed.lights.length;
    this.cameraCount = parsed.cameras.length;
    this.parseTimeMs = stats.parseTimeMs;
    this.gpuUploadTimeMs = stats.gpuUploadTimeMs;
    this.animations = parsed.animations;
    this.lights = parsed.lights;
    this.cameras = parsed.cameras;
    this.nodeNames = stats.nodeNames ? [...stats.nodeNames] : [];
  }

  /**
   * Spawns a new live instance sharing all GPU geometry, textures, materials, and animation clips.
   * Each instance gets its own ECS hierarchy, optional Rust skeletal skin instance, and animation player.
   */
  instantiate(options: InstantiateGLBOptions = {}): GLBInstance {
    const scene = this.scene;
    const parsed = this.parsed;
    const castShadow = options.castShadow !== false;

    const rootScaleVec: Vec3Tuple =
      typeof options.scale === 'number'
        ? [options.scale, options.scale, options.scale]
        : options.scale ?? [1, 1, 1];
    const parentNeg = options.parent ? scene.world.isNegativeScale(options.parent.id) : false;
    const rootNeg = (rootScaleVec[0] * rootScaleVec[1] * rootScaleVec[2] < 0) !== parentNeg;

    const root = scene.spawnGroup({
      position: options.position ?? [0, 0, 0],
      rotation: options.rotation,
      euler: options.euler,
      scale: rootScaleVec,
      parent: options.parent,
    });

    const entities: EntityHandle[] = [root];
    const meshBindings: { handle: EntityHandle; primIndex: number; originalMaterialId: number; nodeIndex: number }[] = [];
    const loadedCameras: LoadedGlbCamera[] = [];
    const nodeHandles: EntityHandle[] = [];
    const nodeEntityIds = new Uint32Array(parsed.nodes.length);
    const skinnedNodeTargets: { nodeIndex: number; skinIndex: number; meshEntityIds: number[] }[] = [];

    if (parsed.nodes.length === 0) {
      for (let i = 0; i < this.primMeshIds.length; i++) {
        const handle = scene.spawn({
          meshId: this.primMeshIds[i],
          materialId: this.primMatIds[i],
          parent: root,
          castShadow,
          negativeScale: rootNeg,
        });
        entities.push(handle);
        meshBindings.push({ handle, primIndex: i, originalMaterialId: this.primMatIds[i], nodeIndex: -1 });
      }
    } else {
      for (let i = 0; i < parsed.nodes.length; i++) {
        const n = parsed.nodes[i];
        const hasValidSkin = n.skinIndex >= 0 && n.skinIndex < parsed.skins.length;
        const nodeNegativeScale = n.negativeScale !== rootNeg;

        if (n.primitiveCount === 1) {
          const pi = n.primitiveStart;
          const isSkinned = hasValidSkin && this.primHasSkinData[pi];
          const handle = scene.spawn({
            meshId: this.primMeshIds[pi],
            materialId: this.primMatIds[pi],
            position: n.translation,
            rotation: n.rotation,
            scale: n.scale,
            castShadow,
            skinned: isSkinned,
            negativeScale: nodeNegativeScale,
          });
          nodeHandles.push(handle);
          nodeEntityIds[i] = handle.id;
          entities.push(handle);
          meshBindings.push({ handle, primIndex: pi, originalMaterialId: this.primMatIds[pi], nodeIndex: i });
          if (isSkinned) {
            skinnedNodeTargets.push({
              nodeIndex: i,
              skinIndex: n.skinIndex,
              meshEntityIds: [handle.id],
            });
          }
        } else {
          const group = scene.spawnGroup({
            position: n.translation,
            rotation: n.rotation,
            scale: n.scale,
          });
          nodeHandles.push(group);
          nodeEntityIds[i] = group.id;
          entities.push(group);

          const skinnedChildren: number[] = [];
          for (let k = 0; k < n.primitiveCount; k++) {
            const pi = n.primitiveStart + k;
            const isSkinned = hasValidSkin && this.primHasSkinData[pi];
            const child = scene.spawn({
              meshId: this.primMeshIds[pi],
              materialId: this.primMatIds[pi],
              parent: group,
              castShadow,
              skinned: isSkinned,
              negativeScale: nodeNegativeScale,
            });
            entities.push(child);
            meshBindings.push({ handle: child, primIndex: pi, originalMaterialId: this.primMatIds[pi], nodeIndex: i });
            if (isSkinned) {
              skinnedChildren.push(child.id);
            }
          }
          if (skinnedChildren.length > 0) {
            skinnedNodeTargets.push({
              nodeIndex: i,
              skinIndex: n.skinIndex,
              meshEntityIds: skinnedChildren,
            });
          }
        }
      }

      // Wire parent-child node hierarchy
      for (let i = 0; i < parsed.nodes.length; i++) {
        const pIdx = parsed.nodes[i].parent;
        if (pIdx >= 0 && pIdx < nodeHandles.length) {
          nodeHandles[i].setParent(nodeHandles[pIdx]);
        } else {
          nodeHandles[i].setParent(root);
        }
      }

      // Instantiate KHR_lights_punctual lights & extract world-space glTF 2.0 cameras
      const hasNodeLights = options.applyLights !== false && parsed.lights.length > 0 && parsed.nodes.some((n) => n.lightIndex >= 0);
      const hasNodeCameras = parsed.cameras.length > 0 && parsed.nodes.some((n) => n.cameraIndex >= 0);
      if (hasNodeLights || hasNodeCameras) {
        scene.world.step();
        const wm = scene.world.views().worldMatrices;

        if (hasNodeLights) {
          const intensityScale =
            options.lightIntensityScale !== undefined &&
            Number.isFinite(options.lightIntensityScale) &&
            options.lightIntensityScale >= 0
              ? options.lightIntensityScale
              : 1.0;
          let appliedDirectional = false;
          for (let i = 0; i < parsed.nodes.length; i++) {
            const li = parsed.nodes[i].lightIndex;
            if (li < 0 || li >= parsed.lights.length) continue;
            const lightDef = parsed.lights[li];
            const slot = nodeEntityIds[i] & 0x000f_ffff;
            const base = slot * 16;
            const pos: Vec3Tuple = [wm[base + 12], wm[base + 13], wm[base + 14]];
            // Khronos KHR_lights_punctual: lights shine along local -Z axis
            const rawDir = normalize3(-wm[base + 8], -wm[base + 9], -wm[base + 10]);
            const dir: Vec3Tuple =
              rawDir[0] === 0 && rawDir[1] === 0 && rawDir[2] === 0 ? [0, -1, 0] : rawDir;
            const intensity = khrPunctualToRadiometric(lightDef.intensity) * intensityScale;
            const range = lightDef.range > 0 ? lightDef.range : 60.0;

            if (lightDef.kind === 'directional' && !appliedDirectional) {
              appliedDirectional = true;
              scene.lights.setDirectionalLight({
                direction: dir,
                color: [...lightDef.color],
                intensity,
              });
            } else if (
              lightDef.kind === 'spot' &&
              scene.lights.pointLights.length < MAX_POINT_LIGHTS
            ) {
              scene.lights.addSpotLight({
                position: pos,
                direction: dir,
                color: [...lightDef.color],
                intensity,
                range,
                innerConeAngle: lightDef.innerConeAngle,
                outerConeAngle: lightDef.outerConeAngle,
              });
            } else if (
              lightDef.kind === 'point' &&
              scene.lights.pointLights.length < MAX_POINT_LIGHTS
            ) {
              scene.lights.addPointLight({
                position: pos,
                color: [...lightDef.color],
                intensity,
                range,
              });
            }
          }
        }

        if (hasNodeCameras) {
          for (let i = 0; i < parsed.nodes.length; i++) {
            const ci = parsed.nodes[i].cameraIndex;
            if (ci < 0 || ci >= parsed.cameras.length) continue;
            const cDef = parsed.cameras[ci];
            const slot = nodeEntityIds[i] & 0x000f_ffff;
            const base = slot * 16;
            const pos: Vec3Tuple = [wm[base + 12], wm[base + 13], wm[base + 14]];
            // glTF 2.0 §3.7.3.1: cameras look down local -Z with +Y up
            const rawFwd = normalize3(-wm[base + 8], -wm[base + 9], -wm[base + 10]);
            const forward: Vec3Tuple =
              rawFwd[0] === 0 && rawFwd[1] === 0 && rawFwd[2] === 0 ? [0, 0, -1] : rawFwd;
            const rawUp = normalize3(wm[base + 4], wm[base + 5], wm[base + 6]);
            const up: Vec3Tuple =
              rawUp[0] === 0 && rawUp[1] === 0 && rawUp[2] === 0 ? [0, 1, 0] : rawUp;
            const dist = Math.max(1.0, Math.hypot(pos[0], pos[1], pos[2]));
            const target: Vec3Tuple = [
              pos[0] + forward[0] * dist,
              pos[1] + forward[1] * dist,
              pos[2] + forward[2] * dist,
            ];
            loadedCameras.push({ ...cDef, nodeIndex: i, position: pos, forward, up, target });
          }
        }
      }
    }

    if (options.applyCamera !== undefined && options.applyCamera !== false && loadedCameras.length > 0) {
      const camIdx = typeof options.applyCamera === 'number'
        ? Math.max(0, Math.min(options.applyCamera, loadedCameras.length - 1))
        : 0;
      applyGlbCamera(scene.camera, loadedCameras[camIdx]);
    }

    // Bind deduplicated skeletal skin instances inside Rust AnimationSystem.
    // Per glTF 2.0 §3.7.3.1, skin matrices are world-space (`jointWorld * IBM`), so all skinned
    // primitives referencing the same `skinIndex` share ONE SkinInstance (8x less CPU & GPU upload!).
    const skinInstIds: number[] = [];
    const skinOffsetByIndex = new Map<number, number>();
    for (const target of skinnedNodeTargets) {
      let gpuOffset = skinOffsetByIndex.get(target.skinIndex);
      if (gpuOffset === undefined) {
        const skinDef = parsed.skins[target.skinIndex];
        const jointIds = new Uint32Array(skinDef.joints.length);
        for (let j = 0; j < skinDef.joints.length; j++) {
          const jNode = skinDef.joints[j];
          jointIds[j] = jNode < nodeEntityIds.length ? nodeEntityIds[jNode] : root.id;
        }
        const created = scene.world.addSkinInstance(
          skinDef.defId,
          nodeEntityIds[target.nodeIndex],
          jointIds,
        );
        skinInstIds.push(created.skinInstId);
        gpuOffset = created.gpuOffset;
        skinOffsetByIndex.set(target.skinIndex, gpuOffset);
      }
      for (const meshEntId of target.meshEntityIds) {
        scene.world.setSkinOffset(meshEntId, gpuOffset);
        // Disable static sphere culling for dynamically skinned meshes
        scene.world.setLocalBounds(meshEntId, 0, 0, 0, -1.0);
      }
    }

    // Bind keyframe animation player inside Rust AnimationSystem
    let animInstId: number | null = null;
    let currentClipIndex = -1;
    if (parsed.animations.length > 0) {
      const auto = options.autoPlayAnimation ?? true;
      const initialIdx = typeof auto === 'number'
        ? Math.max(0, Math.min(auto, parsed.animations.length - 1))
        : 0;
      currentClipIndex = initialIdx;
      animInstId = scene.world.addAnimationInstance(parsed.animations[initialIdx].clipId, nodeEntityIds);
      if (auto === false) {
        scene.world.setAnimationPlaying(animInstId, false);
      }
      if (options.animationTimeOffset) {
        scene.world.setAnimationTime(animInstId, options.animationTimeOffset);
      }
    }

    let instanceDisposed = false;

    const resetRestPose = () => {
      for (let i = 0; i < parsed.nodes.length; i++) {
        const n = parsed.nodes[i];
        const h = nodeHandles[i];
        if (!h || !h.alive) continue;
        h.setPosition(n.translation[0], n.translation[1], n.translation[2]);
        h.setRotation(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
        h.setScale(n.scale[0], n.scale[1], n.scale[2]);
      }
    };

    const nodeNamesList = this.nodeNames;
    const findMatchingNodeIndices = (name: string): number[] => {
      if (instanceDisposed || !name || nodeHandles.length === 0) return [];
      const exact: number[] = [];
      for (let i = 0; i < nodeHandles.length; i++) {
        if (nodeNamesList[i] === name && nodeHandles[i].alive) exact.push(i);
      }
      if (exact.length > 0) return exact;
      const lower = name.toLowerCase();
      const ci: number[] = [];
      for (let i = 0; i < nodeHandles.length; i++) {
        if (nodeNamesList[i] && nodeNamesList[i].toLowerCase() === lower && nodeHandles[i].alive) {
          ci.push(i);
        }
      }
      return ci;
    };

    const expandNodeSubtree = (rootIndices: number[], recursive: boolean): Set<number> => {
      const set = new Set<number>(rootIndices);
      if (!recursive || set.size === 0) return set;
      let changed = true;
      while (changed) {
        changed = false;
        for (let i = 0; i < parsed.nodes.length; i++) {
          if (!set.has(i) && set.has(parsed.nodes[i].parent)) {
            set.add(i);
            changed = true;
          }
        }
      }
      return set;
    };

    const instance: GLBInstance = {
      root,
      entities,
      animations: parsed.animations,
      cameras: loadedCameras,
      nodeNames: nodeNamesList,
      get currentClipIndex() {
        return currentClipIndex;
      },
      getNodeByName(name: string): EntityHandle | null {
        const matches = findMatchingNodeIndices(name);
        return matches.length > 0 ? nodeHandles[matches[0]] : null;
      },
      getNodesByName(name: string): EntityHandle[] {
        return findMatchingNodeIndices(name).map((idx) => nodeHandles[idx]);
      },
      setNodeMaterial(name: string, materialId: number): number {
        const matches = findMatchingNodeIndices(name);
        if (matches.length === 0) return 0;
        const matchSet = new Set(matches);
        let updated = 0;
        for (let i = 0; i < meshBindings.length; i++) {
          const b = meshBindings[i];
          if (matchSet.has(b.nodeIndex) && b.handle.alive) {
            b.handle.setMaterial(materialId);
            updated++;
          }
        }
        return updated;
      },
      restoreNodeMaterial(name: string, recursive = false): number {
        const matches = findMatchingNodeIndices(name);
        if (matches.length === 0) return 0;
        const matchSet = expandNodeSubtree(matches, recursive);
        let updated = 0;
        for (let i = 0; i < meshBindings.length; i++) {
          const b = meshBindings[i];
          if (matchSet.has(b.nodeIndex) && b.handle.alive) {
            b.handle.setMaterial(b.originalMaterialId);
            updated++;
          }
        }
        return updated;
      },
      setNodeVisible(name: string, visible: boolean, recursive = true): number {
        const matches = findMatchingNodeIndices(name);
        if (matches.length === 0) return 0;
        const matchSet = expandNodeSubtree(matches, recursive);
        let updated = 0;
        for (let i = 0; i < meshBindings.length; i++) {
          const b = meshBindings[i];
          if (matchSet.has(b.nodeIndex) && b.handle.alive) {
            b.handle.setVisible(visible);
            updated++;
          }
        }
        return updated;
      },
      setClip(indexOrName: number | string, resetTime = true) {
        if (instanceDisposed || animInstId === null || parsed.animations.length === 0) return;
        let idx = -1;
        if (typeof indexOrName === 'number') {
          idx = indexOrName;
        } else {
          const lower = indexOrName.toLowerCase();
          idx = parsed.animations.findIndex((a) => a.name.toLowerCase() === lower);
        }
        if (idx < 0 || idx >= parsed.animations.length) return;
        resetRestPose();
        currentClipIndex = idx;
        scene.world.setAnimationClip(animInstId, parsed.animations[idx].clipId, resetTime);
        scene.world.setAnimationPlaying(animInstId, true);
      },
      crossFadeTo(indexOrName: number | string, durationSec = 0.25, resetTime = true) {
        if (instanceDisposed || animInstId === null || parsed.animations.length === 0) return;
        let idx = -1;
        if (typeof indexOrName === 'number') {
          idx = indexOrName;
        } else {
          const lower = indexOrName.toLowerCase();
          idx = parsed.animations.findIndex((a) => a.name.toLowerCase() === lower);
        }
        if (idx < 0 || idx >= parsed.animations.length) return;
        currentClipIndex = idx;
        scene.world.crossFadeAnimation(animInstId, parsed.animations[idx].clipId, durationSec, resetTime);
      },
      setTime(timeSec: number) {
        if (instanceDisposed || animInstId === null) return;
        scene.world.setAnimationTime(animInstId, timeSec);
      },
      setSpeed(speed: number) {
        if (instanceDisposed || animInstId === null) return;
        scene.world.setAnimationSpeed(animInstId, speed);
      },
      setPlaying(playing: boolean) {
        if (instanceDisposed || animInstId === null) return;
        scene.world.setAnimationPlaying(animInstId, playing);
      },
      computeWorldBounds(): WorldBounds | null {
        if (instanceDisposed || meshBindings.length === 0) return null;
        scene.world.step();
        const wm = scene.world.views().worldMatrices;
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        let found = false;

        for (let i = 0; i < meshBindings.length; i++) {
          const b = meshBindings[i];
          if (!b.handle.alive) continue;
          const prim = parsed.primitives[b.primIndex];
          if (!prim) continue;
          const lMin = prim.aabbMin;
          const lMax = prim.aabbMax;
          if (
            !Number.isFinite(lMin[0]) ||
            !Number.isFinite(lMax[0]) ||
            lMin[0] > lMax[0]
          ) {
            continue;
          }
          // Exact Arvo (1990) affine-transformed AABB bounds in column-major 4x4 matrix
          const o = b.handle.slot * 16;
          const tx = wm[o + 12];
          const ty = wm[o + 13];
          const tz = wm[o + 14];
          let bMinX = tx;
          let bMaxX = tx;
          let bMinY = ty;
          let bMaxY = ty;
          let bMinZ = tz;
          let bMaxZ = tz;

          for (let col = 0; col < 3; col++) {
            const lo = lMin[col];
            const hi = lMax[col];
            const mx = wm[o + col * 4];
            const my = wm[o + col * 4 + 1];
            const mz = wm[o + col * 4 + 2];
            const ax = mx * lo;
            const bx = mx * hi;
            bMinX += ax < bx ? ax : bx;
            bMaxX += ax < bx ? bx : ax;
            const ay = my * lo;
            const by = my * hi;
            bMinY += ay < by ? ay : by;
            bMaxY += ay < by ? by : ay;
            const az = mz * lo;
            const bz = mz * hi;
            bMinZ += az < bz ? az : bz;
            bMaxZ += az < bz ? bz : az;
          }

          if (bMinX < minX) minX = bMinX;
          if (bMinY < minY) minY = bMinY;
          if (bMinZ < minZ) minZ = bMinZ;
          if (bMaxX > maxX) maxX = bMaxX;
          if (bMaxY > maxY) maxY = bMaxY;
          if (bMaxZ > maxZ) maxZ = bMaxZ;
          found = true;
        }

        if (!found) return null;
        const sx = maxX - minX;
        const sy = maxY - minY;
        const sz = maxZ - minZ;
        return {
          min: [minX, minY, minZ],
          max: [maxX, maxY, maxZ],
          center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
          size: [sx, sy, sz],
          radius: Math.hypot(sx, sy, sz) * 0.5,
        };
      },
      setVisible(visible: boolean) {
        if (instanceDisposed) return;
        for (let i = 0; i < meshBindings.length; i++) {
          const h = meshBindings[i].handle;
          if (h.alive) h.setVisible(visible);
        }
      },
      setCastShadow(cast: boolean) {
        if (instanceDisposed) return;
        for (let i = 0; i < meshBindings.length; i++) {
          const h = meshBindings[i].handle;
          if (h.alive) h.setCastShadow(cast);
        }
      },
      setMaterialOverride(materialId: number) {
        if (instanceDisposed) return;
        for (let i = 0; i < meshBindings.length; i++) {
          const h = meshBindings[i].handle;
          if (h.alive) h.setMaterial(materialId);
        }
      },
      restoreMaterials() {
        if (instanceDisposed) return;
        for (let i = 0; i < meshBindings.length; i++) {
          const b = meshBindings[i];
          if (b.handle.alive) b.handle.setMaterial(b.originalMaterialId);
        }
      },
      dispose() {
        if (instanceDisposed) return;
        instanceDisposed = true;
        if (animInstId !== null) {
          scene.world.removeAnimationInstance(animInstId);
        }
        for (const sid of skinInstIds) {
          scene.world.removeSkinInstance(sid);
        }
        for (let i = entities.length - 1; i >= 0; i--) {
          entities[i].destroy();
        }
      },
    };

    return instance;
  }
}

/**
 * Loads, Draco-decodes, uploads textures/geometry/animations/skins of a `.glb` once into a reusable `GLBAsset`.
 */
export async function loadGLBAssetIntoScene(
  scene: Scene,
  source: string | URL | ArrayBuffer | Uint8Array,
): Promise<GLBAsset> {
  let bytes: Uint8Array;
  if (source instanceof Uint8Array) {
    bytes = source;
  } else if (source instanceof ArrayBuffer) {
    bytes = new Uint8Array(source);
  } else {
    const res = await fetch(source);
    if (!res.ok) {
      throw new BaryAssetError('GLB_PARSE_FAILED', `HTTP ${res.status} fetching GLB: ${String(source)}`);
    }
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  const parseStart = performance.now();
  const parsed = scene.world.parseGLB(bytes, true);
  const nodeNames = extractGlbNodeNames(bytes);
  const specGlossOverrides = extractGlbSpecGlossMaterials(bytes);
  const materialExtras = extractGlbMaterialExtras(bytes);
  for (const [matIdx, sg] of specGlossOverrides) {
    const m = parsed.materials[matIdx];
    if (!m) continue;
    m.baseColor = sg.baseColor;
    m.metallic = sg.metallic;
    m.roughness = sg.roughness;
    if (sg.diffuseImageIndex >= 0 && m.baseColorImage < 0) {
      m.baseColorImage = sg.diffuseImageIndex;
    }
  }
  const parseTimeMs = performance.now() - parseStart;

  const gpuStart = performance.now();

  // 1. Deduplicate embedded images by (imageIndex, srgb) with strict semantic color-space enforcement
  const neededTextures = new Map<string, { index: number; semantic: PBRTextureSemantic }>();
  const markImg = (idx: number, semantic: PBRTextureSemantic) => {
    if (idx >= 0 && idx < parsed.images.length && parsed.images[idx].data.byteLength > 0) {
      const srgbBit = isSrgbTextureSemantic(semantic) ? 1 : 0;
      const k = `${idx}:${srgbBit}`;
      if (!neededTextures.has(k)) neededTextures.set(k, { index: idx, semantic });
    }
  };
  for (const m of parsed.materials) {
    markImg(m.baseColorImage, 'baseColor');
    markImg(m.emissiveImage, 'emissive');
    markImg(m.normalImage, 'normal');
    markImg(m.metallicRoughnessImage, 'metallicRoughness');
    markImg(m.occlusionImage, 'occlusion');
  }

  const gpuTextureMap = new Map<string, GPUTexture>();
  await Promise.all(
    Array.from(neededTextures.entries()).map(async ([key, req]) => {
      const img = parsed.images[req.index];
      const tex = await scene.renderer.textures.createTextureForSemantic(img.data, img.mimeType, req.semantic);
      gpuTextureMap.set(key, tex);
    }),
  );

  // 2. Register full glTF 2.0 PBR materials & deduplicated 5-texture bind groups
  const materialIds: number[] = [];
  const texGroupCache = new Map<string, number>();

  for (let matIdx = 0; matIdx < parsed.materials.length; matIdx++) {
    const m = parsed.materials[matIdx];
    const extra = materialExtras.get(matIdx);
    let texFlags = 0;
    const baseTex = m.baseColorImage >= 0 ? gpuTextureMap.get(`${m.baseColorImage}:1`) : undefined;
    const normTex = m.normalImage >= 0 ? gpuTextureMap.get(`${m.normalImage}:0`) : undefined;
    const mrTex = m.metallicRoughnessImage >= 0 ? gpuTextureMap.get(`${m.metallicRoughnessImage}:0`) : undefined;
    const occTex = m.occlusionImage >= 0 ? gpuTextureMap.get(`${m.occlusionImage}:0`) : undefined;
    const emTex = m.emissiveImage >= 0 ? gpuTextureMap.get(`${m.emissiveImage}:1`) : undefined;

    if (baseTex) texFlags |= MAT_TEX_BASE_COLOR;
    if (normTex) texFlags |= MAT_TEX_NORMAL;
    if (mrTex) texFlags |= MAT_TEX_METALLIC_ROUGHNESS;
    if (occTex) texFlags |= MAT_TEX_OCCLUSION;
    if (emTex) texFlags |= MAT_TEX_EMISSIVE;

    let textureGroupId = 0;
    if (texFlags !== 0) {
      const key = `${m.baseColorImage}:${m.normalImage}:${m.metallicRoughnessImage}:${m.occlusionImage}:${m.emissiveImage}`;
      const cached = texGroupCache.get(key);
      if (cached !== undefined) {
        textureGroupId = cached;
      } else {
        textureGroupId = scene.renderer.textures.registerTextureGroup({
          baseColor: baseTex,
          normal: normTex,
          metallicRoughness: mrTex,
          occlusion: occTex,
          emissive: emTex,
        });
        texGroupCache.set(key, textureGroupId);
      }
    }

    const matId = scene.registerMaterial({
      baseColor: m.baseColor,
      metallic: m.metallic,
      roughness: m.roughness,
      emissive: m.emissive,
      emissiveStrength: m.emissiveStrength,
      ior: m.ior,
      unlit: m.unlit,
      clearcoat: m.clearcoat,
      clearcoatRoughness: m.clearcoatRoughness,
      sheenColor: m.sheenColor,
      sheenRoughness: m.sheenRoughness,
      specularFactor: m.specularFactor,
      specularColor: m.specularColor,
      iridescence: m.iridescence,
      iridescenceIor: m.iridescenceIor,
      iridescenceThickness: m.iridescenceThickness,
      anisotropy: m.anisotropy,
      anisotropyRotation: m.anisotropyRotation,
      transmission: m.transmission,
      thicknessFactor: m.thicknessFactor,
      attenuationDistance: m.attenuationDistance,
      attenuationColor: m.attenuationColor,
      dispersion: m.dispersion,
      aoStrength: m.occlusionStrength,
      alphaMode: m.alphaMode,
      alphaCutoff: m.alphaCutoff,
      doubleSided: m.doubleSided,
      occlusionTexCoord: m.occlusionTexCoord,
      normalScale: extra?.normalScale,
      subsurface: extra?.subsurface,
      subsurfaceColor: extra?.subsurfaceColor,
      subsurfaceRadius: extra?.subsurfaceRadius,
      texFlags,
      textureGroupId,
    });
    materialIds.push(matId);
  }

  // 3. Upload 56-byte GPU primitives (and lazily decode KHR_draco_mesh_compression if present)
  const primMeshIds: number[] = [];
  const primMatIds: number[] = [];
  const primHasSkinData: boolean[] = [];
  let dracoPrimitiveCount = 0;

  for (const p of parsed.primitives) {
    let geo: GeometryData;
    if (p.draco) {
      dracoPrimitiveCount++;
      geo = await decodeDracoPrimitive(p.draco);
    } else {
      const hasSkin = p.skinJoints.length > 0 && p.skinWeights.length > 0;
      geo = {
        vertices: p.vertices,
        indices: p.indices,
        bounds: p.bounds,
        vertexCount: p.vertices.length / VERTEX_FLOATS,
        indexCount: p.indices.length,
        colors: p.colors.length > 0 ? p.colors : undefined,
        skinJoints: hasSkin ? p.skinJoints : undefined,
        skinWeights: hasSkin ? p.skinWeights : undefined,
      };
    }
    const meshId = scene.registerGeometry(geo);
    const matId = p.materialIndex >= 0 && p.materialIndex < materialIds.length ? materialIds[p.materialIndex] : 0;
    primMeshIds.push(meshId);
    primMatIds.push(matId);
    primHasSkinData.push(Boolean(geo.skinJoints && geo.skinWeights));
  }

  const gpuUploadTimeMs = performance.now() - gpuStart;

  return new GLBAsset(scene, parsed, primMeshIds, primMatIds, primHasSkinData, {
    textureCount: gpuTextureMap.size,
    dracoPrimitiveCount,
    parseTimeMs,
    gpuUploadTimeMs,
    nodeNames,
  });
}

/**
 * Convenience helper: loads a binary glTF 2.0 (`.glb`) asset and spawns 1 instance immediately.
 */
export async function loadGLBIntoScene(
  scene: Scene,
  source: string | URL | ArrayBuffer | Uint8Array,
  options: LoadGLBOptions = {},
): Promise<LoadedGLBResult> {
  const asset = await loadGLBAssetIntoScene(scene, source);
  const inst = asset.instantiate(options);
  return {
    root: inst.root,
    entities: inst.entities,
    animations: inst.animations,
    nodeNames: inst.nodeNames,
    get currentClipIndex() {
      return inst.currentClipIndex;
    },
    setClip: inst.setClip,
    crossFadeTo: inst.crossFadeTo,
    setTime: inst.setTime,
    setSpeed: inst.setSpeed,
    setPlaying: inst.setPlaying,
    getNodeByName: inst.getNodeByName,
    getNodesByName: inst.getNodesByName,
    setNodeMaterial: inst.setNodeMaterial,
    restoreNodeMaterial: inst.restoreNodeMaterial,
    setNodeVisible: inst.setNodeVisible,
    computeWorldBounds: inst.computeWorldBounds,
    setVisible: inst.setVisible,
    setCastShadow: inst.setCastShadow,
    setMaterialOverride: inst.setMaterialOverride,
    restoreMaterials: inst.restoreMaterials,
    dispose: inst.dispose,
    asset,
    meshCount: asset.meshCount,
    materialCount: asset.materialCount,
    textureCount: asset.textureCount,
    dracoPrimitiveCount: asset.dracoPrimitiveCount,
    animationCount: asset.animationCount,
    skinCount: asset.skinCount,
    lightCount: asset.lightCount,
    lights: asset.lights,
    cameraCount: inst.cameras.length,
    cameras: inst.cameras,
    parseTimeMs: asset.parseTimeMs,
    gpuUploadTimeMs: asset.gpuUploadTimeMs,
  };
}
