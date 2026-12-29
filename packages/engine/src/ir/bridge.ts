import { BaryError } from '../errors.js';
import {
  Geometries,
  VERTEX_FLOATS,
  computeBoundingSphereFromVertices,
  type GeometryData,
} from '../geometry/primitives.js';
import { normalize3, type ColorRGB, type ColorRGBA, type QuatTuple, type Vec3Tuple } from '../math/types.js';
import type { PerspectiveCamera } from '../scene/camera.js';
import type { EntityHandle } from '../scene/entity.js';
import { computeNishitaSunLight, type LightRig } from '../scene/lights.js';
import { MATERIAL_FLOATS, type MaterialTable, type PBRMaterialDescriptor } from '../scene/material.js';
import type { ToneMappingMode } from '../renderer/tonemap.js';
import type { Scene, SceneMoodPreset, SpawnGroupOptions, SpawnOptions } from '../scene/scene.js';
import { ALPHA_BLEND, ALPHA_MASK, ALPHA_OPAQUE, type WasmWorld } from '../wasm/kernel.js';
import {
  BARY_SCENE_IR_SCHEMA,
  BARY_SCENE_IR_VERSION,
  cloneCanonicalIR,
  computeGeometryLocalBounds,
  irLightEffectiveRadiometricIntensity,
  type BarySceneIR,
  type IRAlphaMode,
  type IRAnimationChannel,
  type IRAnimationClip,
  type IRCamera,
  type IREnvironment,
  type IRGeometry,
  type IRLight,
  type IRMaterial,
  type IRMeta,
  type IRNode,
  type IRTexture,
} from './schema.js';

export const BARY_SCENE_PATCH_SCHEMA = 'bary.scene.patch.v1' as const;

export interface IRPatchOp {
  op: 'add' | 'remove' | 'replace';
  /** ID-addressed semantic pointer, e.g. `/nodes/node_floor/position` or `/environment/exposure`. */
  path: string;
  value?: unknown;
  oldValue?: unknown;
}

export interface BarySceneIRPatch {
  schema: typeof BARY_SCENE_PATCH_SCHEMA;
  baseVersion: string;
  ops: IRPatchOp[];
  summary: {
    added: number;
    removed: number;
    replaced: number;
    touchedNodes: string[];
    touchedMaterials: string[];
    touchedCameras: string[];
    touchedLights: string[];
  };
}

/**
 * Structural subset of `Scene` needed by `importSceneIR` and `exportSceneIR`,
 * allowing both real WebGPU `Scene` instances and headless WASM test adapters.
 */
export interface IRSceneLike {
  readonly world: WasmWorld;
  readonly camera: PerspectiveCamera;
  readonly materials: MaterialTable;
  readonly lights: LightRig;
  readonly renderer?: {
    exposure: number;
    skyHorizon?: ColorRGB;
    skyZenith?: ColorRGB;
    toneMapping?: ToneMappingMode;
    fogColor?: ColorRGB;
    fogDensity?: number;
    fogHeightFalloff?: number;
    fogAnisotropy?: number;
    bloomIntensity?: number;
    bloomThreshold?: number;
    vignette?: number;
    chromaticAberration?: number;
    filmGrain?: number;
    backgroundRotation?: number;
    dofEnabled?: boolean;
    dofFocusDistance?: number;
    dofAperture?: number;
  };
  readonly physics?: {
    addBody(
      entity: EntityHandle | number,
      options: { position: Vec3Tuple; radius?: number; mass?: number },
    ): number;
  };
  setMood?(preset: SceneMoodPreset): unknown;
  uploadIRTextures?(
    textures: readonly IRTexture[],
    materials: readonly IRMaterial[],
    materialIds: ReadonlyMap<string, number>,
  ): void;
  registerMaterial(desc: PBRMaterialDescriptor): number;
  spawn(options: SpawnOptions): EntityHandle;
  spawnGroup(options?: SpawnGroupOptions): EntityHandle;
}

/**
 * Live bidirectional binding returned by `importSceneIR()` so `exportSceneIR()`
 * preserves all IR IDs, geometry parameters, physics metadata, and tags losslessly.
 */
export interface SceneIRBinding {
  readonly sourceIR: BarySceneIR;
  readonly nodeHandles: Map<string, EntityHandle>;
  readonly materialIds: Map<string, number>;
  readonly nodeMetadata: Map<string, IRNode>;
  readonly materialMetadata: Map<string, IRMaterial>;
  readonly textureMetadata: Map<string, IRTexture>;
  readonly activeCameraId: string | null;
}

export interface ImportSceneIROptions {
  /** Also register dynamic physics bodies on `scene.physics` when available (default: false). */
  enablePhysics?: boolean;
  /** Apply `scene.setMood(...)` from `ir.environment.hdriPreset` if present (default: true). */
  applyMoodPreset?: boolean;
}

export interface ExportSceneIROptions {
  name?: string;
  generator?: 'bary' | 'bary-studio';
  binding?: SceneIRBinding;
}

function alphaModeToNumber(mode?: IRAlphaMode): number {
  if (mode === 'mask') return ALPHA_MASK;
  if (mode === 'blend') return ALPHA_BLEND;
  return ALPHA_OPAQUE;
}

function numberToAlphaMode(mode: number): IRAlphaMode {
  if (mode === ALPHA_MASK) return 'mask';
  if (mode === ALPHA_BLEND) return 'blend';
  return 'opaque';
}

function numParam(p: Record<string, unknown>, key: string): number | undefined {
  const v = p[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function numArrayParam(p: Record<string, unknown>, key: string): number[] | undefined {
  const v = p[key];
  return Array.isArray(v) ? (v as number[]) : undefined;
}

/**
 * Builds procedural or inline `GeometryData` from an `IRGeometry` specification,
 * supporting both `bary` and `bary-studio` parameter conventions (`size`, `icosphere`,
 * `majorRadius`/`minorRadius`, and full `meshInline` vertex/index reconstruction).
 */
export function buildGeometryFromIR(geometry: IRGeometry): GeometryData {
  const p = (geometry.params ?? {}) as Record<string, unknown>;
  switch (geometry.kind) {
    case 'box': {
      const sizeArr = numArrayParam(p, 'size');
      const w = numParam(p, 'width') ?? (sizeArr && sizeArr.length >= 3 ? sizeArr[0] : 1);
      const h = numParam(p, 'height') ?? (sizeArr && sizeArr.length >= 3 ? sizeArr[1] : 1);
      const d = numParam(p, 'depth') ?? (sizeArr && sizeArr.length >= 3 ? sizeArr[2] : 1);
      return Geometries.box(w, h, d);
    }
    case 'sphere': {
      const r = numParam(p, 'radius') ?? 0.5;
      if (p.icosphere === true) {
        return Geometries.icosahedron(r, numParam(p, 'subdivisions') ?? 2);
      }
      return Geometries.sphere(
        r,
        numParam(p, 'widthSegments') ?? numParam(p, 'segments') ?? 24,
        numParam(p, 'heightSegments') ?? numParam(p, 'rings') ?? 16,
      );
    }
    case 'cylinder': {
      const r = numParam(p, 'radius') ?? 0.5;
      return Geometries.cylinder(
        numParam(p, 'radiusTop') ?? r,
        numParam(p, 'radiusBottom') ?? r,
        numParam(p, 'height') ?? 1,
        numParam(p, 'radialSegments') ?? numParam(p, 'segments') ?? 24,
      );
    }
    case 'plane':
      return Geometries.plane(
        numParam(p, 'width') ?? 10,
        numParam(p, 'depth') ?? numParam(p, 'height') ?? 10,
      );
    case 'torus':
      return Geometries.torus(
        numParam(p, 'majorRadius') ?? numParam(p, 'radius') ?? 0.7,
        numParam(p, 'minorRadius') ?? numParam(p, 'tube') ?? 0.24,
        numParam(p, 'minorSegments') ?? numParam(p, 'radialSegments') ?? 16,
        numParam(p, 'majorSegments') ?? numParam(p, 'tubularSegments') ?? 32,
      );
    case 'meshInline': {
      const positions = numArrayParam(p, 'positions');
      if (positions && positions.length >= 9) {
        const normals = numArrayParam(p, 'normals');
        const uvs = numArrayParam(p, 'uvs');
        const rawColors = numArrayParam(p, 'colors');
        const rawIndices = numArrayParam(p, 'indices');
        const vCount = Math.floor(positions.length / 3);
        const vertices = new Float32Array(vCount * VERTEX_FLOATS);
        const hasNormals = Boolean(normals && normals.length >= vCount * 3);
        let indices: Uint32Array;
        if (rawIndices && rawIndices.length > 0) {
          const valid: number[] = [];
          for (let t = 0; t + 2 < rawIndices.length; t += 3) {
            const a = rawIndices[t] | 0;
            const b = rawIndices[t + 1] | 0;
            const c = rawIndices[t + 2] | 0;
            if (a >= 0 && b >= 0 && c >= 0 && a < vCount && b < vCount && c < vCount) {
              valid.push(a, b, c);
            }
          }
          indices = new Uint32Array(valid);
        } else {
          indices = Uint32Array.from({ length: vCount }, (_, idx) => idx);
        }

        for (let i = 0; i < vCount; i++) {
          const o = i * VERTEX_FLOATS;
          vertices[o] = positions[i * 3];
          vertices[o + 1] = positions[i * 3 + 1];
          vertices[o + 2] = positions[i * 3 + 2];
          if (hasNormals && normals) {
            const [nx, ny, nz] = normalize3(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]);
            vertices[o + 3] = nx;
            vertices[o + 4] = ny;
            vertices[o + 5] = nz;
          }
          const u = uvs && uvs.length >= (i + 1) * 2 ? uvs[i * 2] : 0;
          const v = uvs && uvs.length >= (i + 1) * 2 ? uvs[i * 2 + 1] : 0;
          vertices[o + 6] = u;
          vertices[o + 7] = v;
          vertices[o + 8] = u;
          vertices[o + 9] = v;
        }
        if (!hasNormals) {
          for (let t = 0; t + 2 < indices.length; t += 3) {
            const i0 = indices[t] * VERTEX_FLOATS;
            const i1 = indices[t + 1] * VERTEX_FLOATS;
            const i2 = indices[t + 2] * VERTEX_FLOATS;
            const e1x = vertices[i1] - vertices[i0];
            const e1y = vertices[i1 + 1] - vertices[i0 + 1];
            const e1z = vertices[i1 + 2] - vertices[i0 + 2];
            const e2x = vertices[i2] - vertices[i0];
            const e2y = vertices[i2 + 1] - vertices[i0 + 1];
            const e2z = vertices[i2 + 2] - vertices[i0 + 2];
            const fx = e1y * e2z - e1z * e2y;
            const fy = e1z * e2x - e1x * e2z;
            const fz = e1x * e2y - e1y * e2x;
            vertices[i0 + 3] += fx; vertices[i0 + 4] += fy; vertices[i0 + 5] += fz;
            vertices[i1 + 3] += fx; vertices[i1 + 4] += fy; vertices[i1 + 5] += fz;
            vertices[i2 + 3] += fx; vertices[i2 + 4] += fy; vertices[i2 + 5] += fz;
          }
          for (let i = 0; i < vCount; i++) {
            const o = i * VERTEX_FLOATS;
            const len = Math.hypot(vertices[o + 3], vertices[o + 4], vertices[o + 5]);
            if (len > 1e-8) {
              vertices[o + 3] /= len;
              vertices[o + 4] /= len;
              vertices[o + 5] /= len;
            } else {
              vertices[o + 3] = 0;
              vertices[o + 4] = 1;
              vertices[o + 5] = 0;
            }
          }
        }
        // Synthesize unit orthonormal tangents perpendicular to every vertex normal
        for (let i = 0; i < vCount; i++) {
          const o = i * VERTEX_FLOATS;
          const nx = vertices[o + 3];
          const ny = vertices[o + 4];
          const nz = vertices[o + 5];
          const ux = Math.abs(ny) < 0.9 ? 0 : 1;
          const uy = Math.abs(ny) < 0.9 ? 1 : 0;
          const uz = 0;
          const [tx, ty, tz] = normalize3(
            uy * nz - uz * ny,
            uz * nx - ux * nz,
            ux * ny - uy * nx,
          );
          vertices[o + 10] = tx;
          vertices[o + 11] = ty;
          vertices[o + 12] = tz;
          vertices[o + 13] = 1;
        }
        let colors: Float32Array | undefined;
        if (rawColors && rawColors.length >= vCount * 3) {
          const stride = rawColors.length >= vCount * 4 ? 4 : 3;
          colors = new Float32Array(vCount * 4);
          for (let i = 0; i < vCount; i++) {
            const co = i * 4;
            const ro = i * stride;
            colors[co] = Math.max(0, Math.min(1, rawColors[ro]));
            colors[co + 1] = Math.max(0, Math.min(1, rawColors[ro + 1]));
            colors[co + 2] = Math.max(0, Math.min(1, rawColors[ro + 2]));
            colors[co + 3] = stride === 4 ? Math.max(0, Math.min(1, rawColors[ro + 3])) : 1.0;
          }
        }
        return {
          vertices,
          indices,
          ...(colors ? { colors } : {}),
          bounds: computeBoundingSphereFromVertices(vertices),
          vertexCount: vCount,
          indexCount: indices.length,
        };
      }
      const bounds = computeGeometryLocalBounds(geometry);
      const w = Math.max(0.01, bounds.max[0] - bounds.min[0]);
      const h = Math.max(0.01, bounds.max[1] - bounds.min[1]);
      const d = Math.max(0.01, bounds.max[2] - bounds.min[2]);
      return Geometries.box(w, h, d);
    }
    case 'gltfRef':
    default: {
      const bounds = computeGeometryLocalBounds(geometry);
      const w = Math.max(0.01, bounds.max[0] - bounds.min[0]);
      const h = Math.max(0.01, bounds.max[1] - bounds.min[1]);
      const d = Math.max(0.01, bounds.max[2] - bounds.min[2]);
      return Geometries.box(w, h, d);
    }
  }
}

function materialToDescriptor(mat: IRMaterial): PBRMaterialDescriptor {
  const emStrength = mat.emissiveStrength ?? 1.0;
  const em = mat.emissive ?? [0, 0, 0];
  const sheenColor: ColorRGB | undefined = mat.sheenColor
    ? [...mat.sheenColor] as ColorRGB
    : mat.sheen && mat.sheen > 0
      ? [mat.sheen, mat.sheen, mat.sheen]
      : undefined;
  return {
    baseColor: [...mat.baseColor] as ColorRGBA,
    metallic: mat.metallic,
    roughness: Math.max(0.04, mat.roughness),
    emissive: [em[0], em[1], em[2]],
    emissiveStrength: emStrength,
    ior: mat.ior,
    unlit: mat.unlit ?? false,
    clearcoat: mat.clearcoat,
    clearcoatRoughness: mat.clearcoatRoughness,
    sheenColor,
    sheenRoughness: mat.sheenRoughness,
    specularFactor: mat.specularFactor,
    specularColor: mat.specularColor ? ([...mat.specularColor] as ColorRGB) : undefined,
    iridescence: mat.iridescence,
    iridescenceIor: mat.iridescenceIor,
    iridescenceThickness: mat.iridescenceThickness,
    anisotropy: mat.anisotropy,
    anisotropyRotation: mat.anisotropyRotation,
    transmission: mat.transmission,
    thicknessFactor: mat.thicknessFactor,
    attenuationDistance: mat.attenuationDistance,
    attenuationColor: mat.attenuationColor ? ([...mat.attenuationColor] as ColorRGB) : undefined,
    dispersion: mat.dispersion,
    subsurface: mat.subsurface,
    subsurfaceColor: mat.subsurfaceColor ? ([...mat.subsurfaceColor] as ColorRGB) : undefined,
    subsurfaceRadius: mat.subsurfaceRadius ? ([...mat.subsurfaceRadius] as Vec3Tuple) : undefined,
    normalScale: mat.normalScale,
    alphaMode: alphaModeToNumber(mat.alphaMode),
    alphaCutoff: mat.alphaCutoff ?? 0.5,
    doubleSided: mat.doubleSided ?? false,
  };
}

/**
 * Imports a `BarySceneIR` into a live Bary `Scene` (or headless `IRSceneLike` adapter),
 * creating materials, lights, active camera, hierarchical entities, and optional physics bodies.
 */
export function importSceneIR(
  ir: BarySceneIR,
  scene: Scene | IRSceneLike,
  options: ImportSceneIROptions = {},
): SceneIRBinding {
  const snapshot = cloneCanonicalIR(ir, false);

  // 1. Environment & mood
  if (options.applyMoodPreset !== false && snapshot.environment.hdriPreset && scene.setMood) {
    const presetMap: Record<string, SceneMoodPreset> = {
      studio: 'studio',
      studio_gradient: 'studio',
      studio_softbox_dome: 'studio',
      black_studio: 'studio',
      sunset: 'sunset',
      night: 'tokyo-night',
      night_city_glow: 'tokyo-night',
      neutral: 'day',
      nishita_physical: 'day',
    };
    const mood = presetMap[snapshot.environment.hdriPreset];
    if (mood) scene.setMood(mood);
  }
  if (scene.renderer) {
    scene.renderer.exposure = snapshot.environment.exposure;
    if (scene.renderer.skyHorizon) {
      scene.renderer.skyHorizon = [...snapshot.environment.background] as ColorRGB;
    }
    if (snapshot.environment.toneMapping) {
      scene.renderer.toneMapping = snapshot.environment.toneMapping;
    }
    if (snapshot.environment.fogColor) {
      scene.renderer.fogColor = [...snapshot.environment.fogColor] as ColorRGB;
    }
    if (snapshot.environment.fogDensity !== undefined) {
      scene.renderer.fogDensity = Math.max(0, snapshot.environment.fogDensity);
    } else if ('fogDensity' in scene.renderer) {
      scene.renderer.fogDensity = 0;
    }
    if (snapshot.environment.fogHeightFalloff !== undefined) {
      scene.renderer.fogHeightFalloff = Math.max(0, snapshot.environment.fogHeightFalloff);
    }
    if (snapshot.environment.fogAnisotropy !== undefined) {
      scene.renderer.fogAnisotropy = Math.max(-0.85, Math.min(0.92, snapshot.environment.fogAnisotropy));
    }
    if (snapshot.environment.bloomIntensity !== undefined) {
      scene.renderer.bloomIntensity = Math.max(0, snapshot.environment.bloomIntensity);
    }
    if (snapshot.environment.bloomThreshold !== undefined) {
      scene.renderer.bloomThreshold = Math.max(0, snapshot.environment.bloomThreshold);
    }
    if (snapshot.environment.vignette !== undefined) {
      scene.renderer.vignette = Math.max(0, Math.min(1, snapshot.environment.vignette));
    }
    if (snapshot.environment.chromaticAberration !== undefined) {
      scene.renderer.chromaticAberration = Math.max(0, Math.min(0.05, snapshot.environment.chromaticAberration));
    }
    if (snapshot.environment.filmGrain !== undefined) {
      scene.renderer.filmGrain = Math.max(0, Math.min(1, snapshot.environment.filmGrain));
    }
    if (snapshot.environment.backgroundRotation !== undefined) {
      scene.renderer.backgroundRotation = snapshot.environment.backgroundRotation;
    }
  }

  // 2. Active Camera
  const activeCam = snapshot.cameras.find((c) => c.active) ?? snapshot.cameras[0] ?? null;
  if (activeCam) {
    scene.camera.projection = activeCam.projection === 'orthographic' ? 'orthographic' : 'perspective';
    if (activeCam.orthoHalfHeight && activeCam.orthoHalfHeight > 1e-3) {
      scene.camera.orthoHalfHeight = activeCam.orthoHalfHeight;
    }
    scene.camera.fov = activeCam.fovDeg;
    scene.camera.near = activeCam.near;
    scene.camera.far = activeCam.far;
    scene.camera.shiftX = activeCam.shiftX ?? 0;
    scene.camera.shiftY = activeCam.shiftY ?? 0;
    scene.camera.setPosition(activeCam.position[0], activeCam.position[1], activeCam.position[2]);
    scene.camera.lookAt(activeCam.target[0], activeCam.target[1], activeCam.target[2]);
    scene.camera.up[0] = activeCam.up[0];
    scene.camera.up[1] = activeCam.up[1];
    scene.camera.up[2] = activeCam.up[2];
    scene.camera.updateMatrices();
    if (scene.renderer) {
      if (activeCam.dofFStop !== undefined) {
        const autoFocus = Math.max(
          0.15,
          Math.hypot(
            activeCam.target[0] - activeCam.position[0],
            activeCam.target[1] - activeCam.position[1],
            activeCam.target[2] - activeCam.position[2],
          ),
        );
        scene.renderer.dofEnabled = true;
        scene.renderer.dofAperture = Math.max(0.5, Math.min(64, activeCam.dofFStop));
        scene.renderer.dofFocusDistance = activeCam.dofFocusDistance ?? autoFocus;
      } else {
        if (scene.renderer.dofEnabled !== undefined) {
          scene.renderer.dofEnabled = false;
        }
        if (activeCam.dofFocusDistance !== undefined) {
          scene.renderer.dofFocusDistance = activeCam.dofFocusDistance;
        }
      }
    }
  }

  // 3. Lights
  scene.lights.clearPointLights();
  scene.lights.setHemisphereLight({
    intensity: snapshot.environment.ambientIntensity,
  });
  let primaryDirectionalSet = false;
  for (const light of snapshot.lights) {
    const radIntensity = irLightEffectiveRadiometricIntensity(light);
    if (light.kind === 'directional' && !primaryDirectionalSet) {
      primaryDirectionalSet = true;
      scene.lights.setDirectionalLight({
        direction: light.direction ? ([...light.direction] as Vec3Tuple) : [-0.4, -0.8, -0.4],
        color: [...light.color] as ColorRGB,
        intensity: radIntensity,
        castShadow: light.castShadow ?? true,
      });
    } else if (light.kind === 'spot') {
      const innerDeg = light.innerConeDeg ?? 25;
      const outerDeg = Math.max(innerDeg + 0.5, light.outerConeDeg ?? 42);
      scene.lights.addSpotLight({
        position: light.position ? ([...light.position] as Vec3Tuple) : [0, 5, 0],
        direction: light.direction ? ([...light.direction] as Vec3Tuple) : [0, -1, 0],
        color: [...light.color] as ColorRGB,
        intensity: radIntensity,
        range: light.range ?? 30,
        innerConeAngle: (innerDeg * Math.PI) / 180,
        outerConeAngle: (outerDeg * Math.PI) / 180,
        castShadow: light.castShadow ?? false,
      });
    } else if (light.kind === 'rectArea') {
      const sz = light.size ?? [1.5, 1.0];
      scene.lights.addRectAreaLight({
        position: light.position ? ([...light.position] as Vec3Tuple) : [0, 5, 0],
        direction: light.direction ? ([...light.direction] as Vec3Tuple) : [0, -1, 0],
        color: [...light.color] as ColorRGB,
        intensity: radIntensity,
        width: sz[0],
        height: sz[1],
        range: light.range ?? 60,
        up: light.up ? ([...light.up] as Vec3Tuple) : undefined,
        spreadDeg: light.spreadDeg ?? 180,
      });
    } else if (light.kind === 'diskArea') {
      const sz = light.size ?? [1.2, 1.2];
      scene.lights.addDiskAreaLight({
        position: light.position ? ([...light.position] as Vec3Tuple) : [0, 5, 0],
        direction: light.direction ? ([...light.direction] as Vec3Tuple) : [0, -1, 0],
        color: [...light.color] as ColorRGB,
        intensity: radIntensity,
        diameter: sz[0],
        range: light.range ?? 60,
        spreadDeg: light.spreadDeg ?? 180,
      });
    } else {
      scene.lights.addPointLight({
        position: light.position ? ([...light.position] as Vec3Tuple) : [0, 5, 0],
        color: [...light.color] as ColorRGB,
        intensity: radIntensity,
        range: light.range ?? 30,
      });
    }
  }
  if (!primaryDirectionalSet) {
    const wantsNishitaSun =
      snapshot.environment.hdriPreset === 'nishita_physical' ||
      snapshot.environment.sunElevationDeg !== undefined ||
      snapshot.environment.sunAzimuthDeg !== undefined;
    if (wantsNishitaSun) {
      const sun = computeNishitaSunLight(
        snapshot.environment.sunElevationDeg ?? 32,
        snapshot.environment.sunAzimuthDeg ?? 38,
        { ambientIntensity: snapshot.environment.ambientIntensity },
      );
      scene.lights.setDirectionalLight({
        direction: sun.direction,
        color: sun.color,
        intensity: sun.intensity,
        castShadow: sun.intensity > 0,
      });
    } else {
      scene.lights.setDirectionalLight({ intensity: 0, castShadow: false });
    }
  }

  // 4. Materials & embedded textures
  const textureMetadata = new Map<string, IRTexture>();
  if (snapshot.textures) {
    for (const tex of snapshot.textures) {
      textureMetadata.set(tex.id, tex);
    }
  }
  const materialIds = new Map<string, number>();
  const materialMetadata = new Map<string, IRMaterial>();
  for (const mat of snapshot.materials) {
    const numericId = scene.registerMaterial(materialToDescriptor(mat));
    materialIds.set(mat.id, numericId);
    materialMetadata.set(mat.id, mat);
  }
  if (snapshot.textures && snapshot.textures.length > 0 && 'uploadIRTextures' in scene && typeof scene.uploadIRTextures === 'function') {
    scene.uploadIRTextures(snapshot.textures, snapshot.materials, materialIds);
  }

  // 5. Nodes (topological order: parents before children)
  const nodeHandles = new Map<string, EntityHandle>();
  const nodeMetadata = new Map<string, IRNode>();
  const nodeById = new Map<string, IRNode>();
  for (const node of snapshot.nodes) {
    nodeById.set(node.id, node);
    nodeMetadata.set(node.id, node);
  }

  const spawned = new Set<string>();
  const spawnNodeRecursive = (node: IRNode, visiting: Set<string>): EntityHandle => {
    const existing = nodeHandles.get(node.id);
    if (existing) return existing;
    if (visiting.has(node.id)) {
      throw new BaryError('INVALID_STATE', `Cycle detected while importing node "${node.id}".`);
    }
    visiting.add(node.id);

    let parentHandle: EntityHandle | undefined;
    if (node.parentId && nodeById.has(node.parentId)) {
      parentHandle = spawnNodeRecursive(nodeById.get(node.parentId)!, visiting);
    }

    let handle: EntityHandle;
    if (node.geometry) {
      const geo = buildGeometryFromIR(node.geometry);
      const numericMatId = node.materialId ? materialIds.get(node.materialId) ?? 0 : 0;
      handle = scene.spawn({
        geometry: geo,
        materialId: numericMatId,
        position: [...node.position] as Vec3Tuple,
        rotation: [...node.rotationQuat] as QuatTuple,
        scale: [...node.scale] as Vec3Tuple,
        visible: node.visible,
        parent: parentHandle,
        name: node.name,
      });
    } else {
      handle = scene.spawnGroup({
        position: [...node.position] as Vec3Tuple,
        rotation: [...node.rotationQuat] as QuatTuple,
        scale: [...node.scale] as Vec3Tuple,
        parent: parentHandle,
        name: node.name,
      });
      handle.setVisible(node.visible);
    }

    if (options.enablePhysics && node.physics?.bodyType === 'dynamic' && scene.physics) {
      const bounds = node.geometry
        ? computeGeometryLocalBounds(node.geometry)
        : { min: [-0.5, -0.5, -0.5] as Vec3Tuple, max: [0.5, 0.5, 0.5] as Vec3Tuple };
      const rx = (bounds.max[0] - bounds.min[0]) * 0.5 * Math.abs(node.scale[0]);
      const ry = (bounds.max[1] - bounds.min[1]) * 0.5 * Math.abs(node.scale[1]);
      const rz = (bounds.max[2] - bounds.min[2]) * 0.5 * Math.abs(node.scale[2]);
      scene.physics.addBody(handle, {
        position: [...node.position] as Vec3Tuple,
        radius: Math.max(0.05, Math.max(rx, ry, rz)),
        mass: Math.max(0.01, node.physics.mass || 1),
      });
    }

    nodeHandles.set(node.id, handle);
    spawned.add(node.id);
    visiting.delete(node.id);
    return handle;
  };

  for (const node of snapshot.nodes) {
    if (!spawned.has(node.id)) {
      spawnNodeRecursive(node, new Set());
    }
  }

  scene.world.step();

  return {
    sourceIR: snapshot,
    nodeHandles,
    materialIds,
    nodeMetadata,
    materialMetadata,
    textureMetadata,
    activeCameraId: activeCam ? activeCam.id : null,
  };
}

function roundClean(n: number): number {
  const v = Math.abs(n) < 1e-7 ? 0 : Math.round(n * 1e6) / 1e6;
  return Object.is(v, -0) ? 0 : v;
}

/**
 * Exports a live Bary `Scene` (optionally paired with its `SceneIRBinding`) back to a canonical `BarySceneIR`.
 * When `options.binding` is provided, live WASM TRS transforms, camera edits, material edits, and lighting edits
 * are read back while preserving all IR IDs, tags, geometry params, and metadata losslessly.
 */
export function exportSceneIR(
  scene: Scene | IRSceneLike,
  options: ExportSceneIROptions = {},
): BarySceneIR {
  const binding = options.binding;
  const views = scene.world.views();
  const matData = scene.materials.dataView();

  const meta: IRMeta = binding
    ? { ...binding.sourceIR.meta, name: options.name ?? binding.sourceIR.meta.name }
    : {
        name: options.name ?? 'Untitled Bary Scene',
        generator: options.generator ?? 'bary',
        upAxis: 'Y',
        units: 'meters',
      };

  const liveToneMapping = scene.renderer?.toneMapping;
  const liveFogDensity = scene.renderer?.fogDensity;
  const liveFogColor = scene.renderer?.fogColor;
  const liveFogFalloff = scene.renderer?.fogHeightFalloff;
  const liveFogAniso = scene.renderer?.fogAnisotropy;
  const liveBloomInt = scene.renderer?.bloomIntensity;
  const liveBloomThresh = scene.renderer?.bloomThreshold;
  const liveVignette = scene.renderer?.vignette;
  const liveCA = scene.renderer?.chromaticAberration;
  const liveGrain = scene.renderer?.filmGrain;
  const liveBgRot = scene.renderer?.backgroundRotation;
  const fogPatch: Partial<
    Pick<
      IREnvironment,
      | 'fogColor'
      | 'fogDensity'
      | 'fogHeightFalloff'
      | 'fogAnisotropy'
      | 'bloomIntensity'
      | 'bloomThreshold'
      | 'vignette'
      | 'chromaticAberration'
      | 'filmGrain'
      | 'backgroundRotation'
    >
  > = {
    ...(liveFogDensity !== undefined && liveFogDensity > 0
      ? {
          fogDensity: roundClean(liveFogDensity),
          ...(liveFogColor
            ? {
                fogColor: [
                  roundClean(liveFogColor[0]),
                  roundClean(liveFogColor[1]),
                  roundClean(liveFogColor[2]),
                ] as ColorRGB,
              }
            : {}),
          ...(liveFogFalloff !== undefined && liveFogFalloff > 0 ? { fogHeightFalloff: roundClean(liveFogFalloff) } : {}),
          ...(liveFogAniso !== undefined && Math.abs(liveFogAniso) > 1e-4 ? { fogAnisotropy: roundClean(liveFogAniso) } : {}),
        }
      : {}),
    ...(liveBloomInt !== undefined ? { bloomIntensity: roundClean(Math.max(0, liveBloomInt)) } : {}),
    ...(liveBloomThresh !== undefined ? { bloomThreshold: roundClean(Math.max(0, liveBloomThresh)) } : {}),
    ...(liveVignette !== undefined ? { vignette: roundClean(Math.max(0, Math.min(1, liveVignette))) } : {}),
    ...(liveCA !== undefined ? { chromaticAberration: roundClean(Math.max(0, Math.min(0.05, liveCA))) } : {}),
    ...(liveGrain !== undefined ? { filmGrain: roundClean(Math.max(0, Math.min(1, liveGrain))) } : {}),
    ...(liveBgRot !== undefined && Math.abs(liveBgRot) > 1e-5 ? { backgroundRotation: roundClean(liveBgRot) } : {}),
  };
  const environment: IREnvironment = binding
    ? {
        ...binding.sourceIR.environment,
        ambientIntensity: roundClean(scene.lights.hemisphere.intensity),
        exposure: roundClean(scene.renderer?.exposure ?? binding.sourceIR.environment.exposure),
        ...(liveToneMapping ? { toneMapping: liveToneMapping } : {}),
        ...(liveFogDensity !== undefined
          ? {
              fogDensity: liveFogDensity > 0 ? roundClean(liveFogDensity) : undefined,
              fogColor:
                liveFogDensity > 0 && liveFogColor
                  ? ([
                      roundClean(liveFogColor[0]),
                      roundClean(liveFogColor[1]),
                      roundClean(liveFogColor[2]),
                    ] as ColorRGB)
                  : undefined,
              fogHeightFalloff:
                liveFogDensity > 0 && liveFogFalloff !== undefined && liveFogFalloff > 0
                  ? roundClean(liveFogFalloff)
                  : undefined,
              fogAnisotropy:
                liveFogDensity > 0 && liveFogAniso !== undefined && Math.abs(liveFogAniso) > 1e-4
                  ? roundClean(liveFogAniso)
                  : undefined,
            }
          : {}),
        ...(liveBloomInt !== undefined ? { bloomIntensity: roundClean(Math.max(0, liveBloomInt)) } : {}),
        ...(liveBloomThresh !== undefined ? { bloomThreshold: roundClean(Math.max(0, liveBloomThresh)) } : {}),
        ...(liveVignette !== undefined ? { vignette: roundClean(Math.max(0, Math.min(1, liveVignette))) } : {}),
        ...(liveCA !== undefined ? { chromaticAberration: roundClean(Math.max(0, Math.min(0.05, liveCA))) } : {}),
        ...(liveGrain !== undefined ? { filmGrain: roundClean(Math.max(0, Math.min(1, liveGrain))) } : {}),
        ...(liveBgRot !== undefined && Math.abs(liveBgRot) > 1e-5 ? { backgroundRotation: roundClean(liveBgRot) } : {}),
      }
    : {
        background: scene.renderer?.skyHorizon
          ? ([
              roundClean(scene.renderer.skyHorizon[0]),
              roundClean(scene.renderer.skyHorizon[1]),
              roundClean(scene.renderer.skyHorizon[2]),
            ] as ColorRGB)
          : [0.05, 0.06, 0.08],
        ambientIntensity: roundClean(scene.lights.hemisphere.intensity),
        exposure: roundClean(scene.renderer?.exposure ?? 1.0),
        ...(liveToneMapping ? { toneMapping: liveToneMapping } : {}),
        ...fogPatch,
      };
  if (environment.fogDensity === undefined) delete environment.fogDensity;
  if (environment.fogColor === undefined) delete environment.fogColor;
  if (environment.fogHeightFalloff === undefined) delete environment.fogHeightFalloff;
  if (environment.fogAnisotropy === undefined) delete environment.fogAnisotropy;

  // Cameras
  const liveCamState: Omit<IRCamera, 'id' | 'name' | 'active'> = {
    position: [
      roundClean(scene.camera.position[0]),
      roundClean(scene.camera.position[1]),
      roundClean(scene.camera.position[2]),
    ],
    target: [
      roundClean(scene.camera.target[0]),
      roundClean(scene.camera.target[1]),
      roundClean(scene.camera.target[2]),
    ],
    up: [
      roundClean(scene.camera.up[0]),
      roundClean(scene.camera.up[1]),
      roundClean(scene.camera.up[2]),
    ],
    fovDeg: roundClean(scene.camera.fov),
    near: roundClean(scene.camera.near),
    far: roundClean(scene.camera.far),
    ...(scene.camera.projection === 'orthographic'
      ? {
          projection: 'orthographic' as const,
          orthoHalfHeight: roundClean(scene.camera.orthoHalfHeight),
        }
      : {}),
    ...(Math.abs(scene.camera.shiftX) > 1e-6 ? { shiftX: roundClean(scene.camera.shiftX) } : {}),
    ...(Math.abs(scene.camera.shiftY) > 1e-6 ? { shiftY: roundClean(scene.camera.shiftY) } : {}),
    ...(scene.renderer?.dofEnabled
      ? {
          dofFocusDistance: roundClean(
            Math.max(
              0.05,
              scene.renderer.dofFocusDistance ??
                Math.max(
                  0.15,
                  Math.hypot(
                    scene.camera.target[0] - scene.camera.position[0],
                    scene.camera.target[1] - scene.camera.position[1],
                    scene.camera.target[2] - scene.camera.position[2],
                  ),
                ),
            ),
          ),
          dofFStop: roundClean(Math.max(0.5, Math.min(64, scene.renderer.dofAperture ?? 2.8))),
        }
      : {}),
  };

  const cameras: IRCamera[] = binding
    ? binding.sourceIR.cameras.map((cam) =>
        cam.id === binding.activeCameraId ? { ...cam, ...liveCamState } : { ...cam },
      )
    : [
        {
          id: 'cam_main',
          name: 'MainCamera',
          active: true,
          ...liveCamState,
        },
      ];

  // Lights
  let lights: IRLight[];
  if (binding) {
    let seenDirectional = false;
    let ptIdx = 0;
    lights = binding.sourceIR.lights.map((light) => {
      if (light.kind === 'directional' && !seenDirectional) {
        seenDirectional = true;
        const liveDir: Vec3Tuple = [
          roundClean(scene.lights.directional.direction[0]),
          roundClean(scene.lights.directional.direction[1]),
          roundClean(scene.lights.directional.direction[2]),
        ];
        let exportedDir: Vec3Tuple = liveDir;
        if (light.direction) {
          const origNorm = normalize3(light.direction[0], light.direction[1], light.direction[2]);
          if (
            Math.abs(origNorm[0] - scene.lights.directional.direction[0]) < 1e-5 &&
            Math.abs(origNorm[1] - scene.lights.directional.direction[1]) < 1e-5 &&
            Math.abs(origNorm[2] - scene.lights.directional.direction[2]) < 1e-5
          ) {
            exportedDir = [...light.direction] as Vec3Tuple;
          }
        }
        const origRad = irLightEffectiveRadiometricIntensity(light);
        const liveRad = scene.lights.directional.intensity;
        const preserveUnit =
          light.unit !== undefined &&
          light.unit !== 'legacy' &&
          Math.abs(liveRad - origRad) <= Math.max(1e-4, origRad * 1e-4);
        const { unit: _oldUnit, ...lightRest } = light;
        return {
          ...lightRest,
          ...(preserveUnit ? { unit: light.unit } : {}),
          color: [
            roundClean(scene.lights.directional.color[0]),
            roundClean(scene.lights.directional.color[1]),
            roundClean(scene.lights.directional.color[2]),
          ],
          intensity: preserveUnit ? light.intensity : roundClean(liveRad),
          direction: exportedDir,
          castShadow: scene.lights.directional.castShadow,
        };
      }
      const pl = scene.lights.pointLights[ptIdx++];
      if (pl) {
        const origRad = irLightEffectiveRadiometricIntensity(light);
        const liveRad = pl.intensity;
        const preserveUnit =
          light.unit !== undefined &&
          light.unit !== 'legacy' &&
          Math.abs(liveRad - origRad) <= Math.max(1e-4, origRad * 1e-4);
        const { unit: _oldUnit, ...lightRest } = light;
        return {
          ...lightRest,
          ...(preserveUnit ? { unit: light.unit } : {}),
          position: [roundClean(pl.position[0]), roundClean(pl.position[1]), roundClean(pl.position[2])],
          color: [roundClean(pl.color[0]), roundClean(pl.color[1]), roundClean(pl.color[2])],
          intensity: preserveUnit ? light.intensity : roundClean(liveRad),
          range: roundClean(pl.range),
          ...(pl.kind === 'spot' && pl.castShadow !== undefined ? { castShadow: pl.castShadow } : {}),
        };
      }
      return { ...light };
    });
  } else {
    lights = [];
    if (scene.lights.directional.intensity > 0) {
      lights.push({
        id: 'light_directional_0',
        name: 'KeyLight',
        kind: 'directional',
        color: [
          roundClean(scene.lights.directional.color[0]),
          roundClean(scene.lights.directional.color[1]),
          roundClean(scene.lights.directional.color[2]),
        ],
        intensity: roundClean(scene.lights.directional.intensity),
        direction: [
          roundClean(scene.lights.directional.direction[0]),
          roundClean(scene.lights.directional.direction[1]),
          roundClean(scene.lights.directional.direction[2]),
        ],
        castShadow: scene.lights.directional.castShadow,
      });
    }
    scene.lights.pointLights.forEach((pl, idx) => {
      if (pl.kind === 'rectArea' || pl.kind === 'diskArea') {
        const w = roundClean(pl.width ?? 1.0);
        const h = roundClean(pl.kind === 'diskArea' ? (pl.width ?? 1.0) : (pl.height ?? 1.0));
        lights.push({
          id: `light_${pl.kind === 'rectArea' ? 'rect' : 'disk'}_${idx}`,
          name: `${pl.kind === 'rectArea' ? 'RectAreaLight' : 'DiskAreaLight'}_${idx}`,
          kind: pl.kind,
          color: [roundClean(pl.color[0]), roundClean(pl.color[1]), roundClean(pl.color[2])],
          intensity: roundClean(pl.intensity),
          position: [roundClean(pl.position[0]), roundClean(pl.position[1]), roundClean(pl.position[2])],
          direction: pl.direction
            ? [roundClean(pl.direction[0]), roundClean(pl.direction[1]), roundClean(pl.direction[2])]
            : [0, -1, 0],
          range: roundClean(pl.range),
          size: [w, h],
          ...(pl.up ? { up: [roundClean(pl.up[0]), roundClean(pl.up[1]), roundClean(pl.up[2])] as Vec3Tuple } : {}),
          ...(pl.spreadDeg !== undefined && pl.spreadDeg < 179.9 ? { spreadDeg: roundClean(pl.spreadDeg) } : {}),
        });
      } else if (pl.kind === 'spot') {
        lights.push({
          id: `light_spot_${idx}`,
          name: `SpotLight_${idx}`,
          kind: 'spot',
          color: [roundClean(pl.color[0]), roundClean(pl.color[1]), roundClean(pl.color[2])],
          intensity: roundClean(pl.intensity),
          position: [roundClean(pl.position[0]), roundClean(pl.position[1]), roundClean(pl.position[2])],
          direction: pl.direction
            ? [roundClean(pl.direction[0]), roundClean(pl.direction[1]), roundClean(pl.direction[2])]
            : [0, -1, 0],
          range: roundClean(pl.range),
          innerConeDeg: roundClean(((pl.innerConeAngle ?? 0.4363) * 180) / Math.PI),
          outerConeDeg: roundClean(((pl.outerConeAngle ?? 0.7330) * 180) / Math.PI),
          ...(pl.castShadow ? { castShadow: true } : {}),
        });
      } else {
        lights.push({
          id: `light_point_${idx}`,
          name: `PointLight_${idx}`,
          kind: 'point',
          color: [roundClean(pl.color[0]), roundClean(pl.color[1]), roundClean(pl.color[2])],
          intensity: roundClean(pl.intensity),
          position: [roundClean(pl.position[0]), roundClean(pl.position[1]), roundClean(pl.position[2])],
          range: roundClean(pl.range),
        });
      }
    });
  }

  // Materials
  let materials: IRMaterial[];
  if (binding) {
    materials = binding.sourceIR.materials.map((orig) => {
      const numericId = binding.materialIds.get(orig.id);
      if (numericId === undefined) return { ...orig };
      const o = numericId * MATERIAL_FLOATS;
      const sc = scene.materials.sheenColorOf(numericId);
      const hasSheen = sc[0] > 1e-4 || sc[1] > 1e-4 || sc[2] > 1e-4;
      const cc = roundClean(scene.materials.clearcoatOf(numericId));
      const spf = roundClean(scene.materials.specularFactorOf(numericId));
      const spc = scene.materials.specularColorOf(numericId);
      const hasSpecCol = spc[0] < 0.999 || spc[1] < 0.999 || spc[2] < 0.999;
      const irid = roundClean(scene.materials.iridescenceOf(numericId));
      const aniso = roundClean(scene.materials.anisotropyOf(numericId));
      const thick = roundClean(scene.materials.thicknessOf(numericId));
      const attDist = scene.materials.attenuationDistanceOf(numericId);
      const attCol = scene.materials.attenuationColorOf(numericId);
      const hasAttCol = attCol[0] < 0.999 || attCol[1] < 0.999 || attCol[2] < 0.999;
      const disp = roundClean(scene.materials.dispersionOf(numericId));
      const sss = roundClean(scene.materials.subsurfaceOf(numericId));
      const sssCol = scene.materials.subsurfaceColorOf(numericId);
      const sssRad = scene.materials.subsurfaceRadiusOf(numericId);
      const nScale = roundClean(matData[o + 7]);
      return {
        ...orig,
        baseColor: [
          roundClean(matData[o]),
          roundClean(matData[o + 1]),
          roundClean(matData[o + 2]),
          roundClean(matData[o + 3]),
        ],
        metallic: roundClean(matData[o + 4]),
        roughness: roundClean(matData[o + 5]),
        emissive: [
          roundClean(matData[o + 8]),
          roundClean(matData[o + 9]),
          roundClean(matData[o + 10]),
        ],
        emissiveStrength: roundClean(scene.materials.emissiveStrengthOf(numericId)),
        ior: roundClean(scene.materials.iorOf(numericId)),
        transmission: roundClean(scene.materials.transmissionOf(numericId)),
        ...(cc > 0 ? { clearcoat: cc, clearcoatRoughness: roundClean(scene.materials.clearcoatRoughnessOf(numericId)) } : {}),
        ...(scene.materials.isUnlit(numericId) ? { unlit: true } : {}),
        ...(hasSheen
          ? {
              sheenColor: [roundClean(sc[0]), roundClean(sc[1]), roundClean(sc[2])] as ColorRGB,
              sheenRoughness: roundClean(scene.materials.sheenRoughnessOf(numericId)),
            }
          : {}),
        ...(Math.abs(spf - 1.0) > 1e-4 ? { specularFactor: spf } : {}),
        ...(hasSpecCol ? { specularColor: [roundClean(spc[0]), roundClean(spc[1]), roundClean(spc[2])] as ColorRGB } : {}),
        ...(irid > 0
          ? {
              iridescence: irid,
              iridescenceIor: roundClean(scene.materials.iridescenceIorOf(numericId)),
              iridescenceThickness: roundClean(scene.materials.iridescenceThicknessOf(numericId)),
            }
          : {}),
        ...(aniso > 0
          ? {
              anisotropy: aniso,
              anisotropyRotation: roundClean(scene.materials.anisotropyRotationOf(numericId)),
            }
          : {}),
        ...(thick > 0 ? { thicknessFactor: thick } : {}),
        ...(Number.isFinite(attDist) && attDist > 0 ? { attenuationDistance: roundClean(attDist) } : {}),
        ...(hasAttCol ? { attenuationColor: [roundClean(attCol[0]), roundClean(attCol[1]), roundClean(attCol[2])] as ColorRGB } : {}),
        ...(disp > 0 ? { dispersion: disp } : {}),
        ...(sss > 0
          ? {
              subsurface: sss,
              subsurfaceColor: [roundClean(sssCol[0]), roundClean(sssCol[1]), roundClean(sssCol[2])] as ColorRGB,
              subsurfaceRadius: [roundClean(sssRad[0]), roundClean(sssRad[1]), roundClean(sssRad[2])] as Vec3Tuple,
            }
          : {}),
        ...(Math.abs(nScale - 1.0) > 1e-4 ? { normalScale: nScale } : {}),
        alphaCutoff: roundClean(matData[o + 12]),
        alphaMode: numberToAlphaMode(scene.materials.alphaModeOf(numericId)),
        doubleSided: scene.materials.isDoubleSided(numericId),
      };
    });
  } else {
    materials = [];
    for (let i = 0; i < scene.materials.materialCount; i++) {
      const o = i * MATERIAL_FLOATS;
      const sc = scene.materials.sheenColorOf(i);
      const hasSheen = sc[0] > 1e-4 || sc[1] > 1e-4 || sc[2] > 1e-4;
      const cc = roundClean(scene.materials.clearcoatOf(i));
      const spf = roundClean(scene.materials.specularFactorOf(i));
      const spc = scene.materials.specularColorOf(i);
      const hasSpecCol = spc[0] < 0.999 || spc[1] < 0.999 || spc[2] < 0.999;
      const irid = roundClean(scene.materials.iridescenceOf(i));
      const aniso = roundClean(scene.materials.anisotropyOf(i));
      const thick = roundClean(scene.materials.thicknessOf(i));
      const attDist = scene.materials.attenuationDistanceOf(i);
      const attCol = scene.materials.attenuationColorOf(i);
      const hasAttCol = attCol[0] < 0.999 || attCol[1] < 0.999 || attCol[2] < 0.999;
      const disp = roundClean(scene.materials.dispersionOf(i));
      const sss = roundClean(scene.materials.subsurfaceOf(i));
      const sssCol = scene.materials.subsurfaceColorOf(i);
      const sssRad = scene.materials.subsurfaceRadiusOf(i);
      const nScale = roundClean(matData[o + 7]);
      materials.push({
        id: `mat_${i}`,
        name: i === 0 ? 'DefaultMaterial' : `Material_${i}`,
        baseColor: [
          roundClean(matData[o]),
          roundClean(matData[o + 1]),
          roundClean(matData[o + 2]),
          roundClean(matData[o + 3]),
        ],
        metallic: roundClean(matData[o + 4]),
        roughness: roundClean(matData[o + 5]),
        emissive: [roundClean(matData[o + 8]), roundClean(matData[o + 9]), roundClean(matData[o + 10])],
        emissiveStrength: roundClean(scene.materials.emissiveStrengthOf(i)),
        ior: roundClean(scene.materials.iorOf(i)),
        transmission: roundClean(scene.materials.transmissionOf(i)),
        ...(cc > 0 ? { clearcoat: cc, clearcoatRoughness: roundClean(scene.materials.clearcoatRoughnessOf(i)) } : {}),
        ...(scene.materials.isUnlit(i) ? { unlit: true } : {}),
        ...(hasSheen
          ? {
              sheenColor: [roundClean(sc[0]), roundClean(sc[1]), roundClean(sc[2])] as ColorRGB,
              sheenRoughness: roundClean(scene.materials.sheenRoughnessOf(i)),
            }
          : {}),
        ...(Math.abs(spf - 1.0) > 1e-4 ? { specularFactor: spf } : {}),
        ...(hasSpecCol ? { specularColor: [roundClean(spc[0]), roundClean(spc[1]), roundClean(spc[2])] as ColorRGB } : {}),
        ...(irid > 0
          ? {
              iridescence: irid,
              iridescenceIor: roundClean(scene.materials.iridescenceIorOf(i)),
              iridescenceThickness: roundClean(scene.materials.iridescenceThicknessOf(i)),
            }
          : {}),
        ...(aniso > 0
          ? {
              anisotropy: aniso,
              anisotropyRotation: roundClean(scene.materials.anisotropyRotationOf(i)),
            }
          : {}),
        ...(thick > 0 ? { thicknessFactor: thick } : {}),
        ...(Number.isFinite(attDist) && attDist > 0 ? { attenuationDistance: roundClean(attDist) } : {}),
        ...(hasAttCol ? { attenuationColor: [roundClean(attCol[0]), roundClean(attCol[1]), roundClean(attCol[2])] as ColorRGB } : {}),
        ...(disp > 0 ? { dispersion: disp } : {}),
        ...(sss > 0
          ? {
              subsurface: sss,
              subsurfaceColor: [roundClean(sssCol[0]), roundClean(sssCol[1]), roundClean(sssCol[2])] as ColorRGB,
              subsurfaceRadius: [roundClean(sssRad[0]), roundClean(sssRad[1]), roundClean(sssRad[2])] as Vec3Tuple,
            }
          : {}),
        ...(Math.abs(nScale - 1.0) > 1e-4 ? { normalScale: nScale } : {}),
        alphaMode: numberToAlphaMode(scene.materials.alphaModeOf(i)),
        alphaCutoff: roundClean(matData[o + 12]),
        doubleSided: scene.materials.isDoubleSided(i),
      });
    }
  }

  // Nodes
  let nodes: IRNode[];
  if (binding) {
    nodes = [];
    for (const orig of binding.sourceIR.nodes) {
      const handle = binding.nodeHandles.get(orig.id);
      if (!handle || !handle.alive) continue;
      const slot = handle.slot;
      const p4 = slot * 4;
      const flags = views.instanceMeta[p4 + 2];
      const visible = (flags & 1) !== 0;
      nodes.push({
        ...orig,
        position: [
          roundClean(views.positions[p4]),
          roundClean(views.positions[p4 + 1]),
          roundClean(views.positions[p4 + 2]),
        ],
        rotationQuat: [
          roundClean(views.rotations[p4]),
          roundClean(views.rotations[p4 + 1]),
          roundClean(views.rotations[p4 + 2]),
          roundClean(views.rotations[p4 + 3]),
        ],
        scale: [
          roundClean(views.scales[p4]),
          roundClean(views.scales[p4 + 1]),
          roundClean(views.scales[p4 + 2]),
        ],
        visible,
      });
    }
  } else {
    nodes = [];
    const maxSlot = scene.world.maxSlot;
    for (let slot = 0; slot < maxSlot; slot++) {
      const p4 = slot * 4;
      const flags = views.instanceMeta[p4 + 2];
      if ((flags & 4) === 0 && views.scales[p4] === 0 && views.scales[p4 + 1] === 0 && views.scales[p4 + 2] === 0) {
        continue;
      }
      const matId = views.instanceMeta[p4 + 1];
      nodes.push({
        id: `node_${slot}`,
        name: `Entity_${slot}`,
        parentId: null,
        position: [
          roundClean(views.positions[p4]),
          roundClean(views.positions[p4 + 1]),
          roundClean(views.positions[p4 + 2]),
        ],
        rotationQuat: [
          roundClean(views.rotations[p4]),
          roundClean(views.rotations[p4 + 1]),
          roundClean(views.rotations[p4 + 2]),
          roundClean(views.rotations[p4 + 3]),
        ],
        scale: [
          roundClean(views.scales[p4]),
          roundClean(views.scales[p4 + 1]),
          roundClean(views.scales[p4 + 2]),
        ],
        visible: (flags & 1) !== 0,
        materialId: `mat_${matId}`,
      });
    }
  }

  return cloneCanonicalIR(
    {
      schema: BARY_SCENE_IR_SCHEMA,
      version: binding?.sourceIR.version ?? BARY_SCENE_IR_VERSION,
      meta,
      environment,
      cameras,
      lights,
      materials,
      ...(binding?.sourceIR.textures ? { textures: binding.sourceIR.textures } : {}),
      nodes,
      ...(binding?.sourceIR.animations ? { animations: binding.sourceIR.animations } : {}),
    },
    false,
  );
}

/**
 * Deterministically evaluates a single `IRAnimationChannel` at `timeSec` with exact
 * `step`, `linear`, or Hermite `cubic` (`u^2 (3 - 2u)`) interpolation and shortest-path
 * normalized quaternion SLERP for `rotation` channels.
 */
export function evaluateIRAnimationChannel(channel: IRAnimationChannel, timeSec: number): number[] {
  const stride = channel.path === 'rotation' ? 4 : 3;
  const times = channel.times;
  const values = channel.values;
  const n = times.length;
  if (n === 0 || values.length < stride) {
    return stride === 4 ? [0, 0, 0, 1] : [0, 0, 0];
  }
  if (n === 1 || timeSec <= times[0]) {
    return values.slice(0, stride);
  }
  if (timeSec >= times[n - 1]) {
    return values.slice((n - 1) * stride, n * stride);
  }

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= timeSec) lo = mid;
    else hi = mid;
  }

  const dt = times[hi] - times[lo];
  const interp = channel.interpolation ?? 'linear';
  if (interp === 'step' || dt <= 1e-7) {
    return values.slice(lo * stride, (lo + 1) * stride);
  }
  const u = Math.min(1, Math.max(0, (timeSec - times[lo]) / dt));
  const t = interp === 'cubic' ? u * u * (3 - 2 * u) : u;
  const o0 = lo * stride;
  const o1 = hi * stride;

  if (stride === 4) {
    let x0 = values[o0], y0 = values[o0 + 1], z0 = values[o0 + 2], w0 = values[o0 + 3];
    let x1 = values[o1], y1 = values[o1 + 1], z1 = values[o1 + 2], w1 = values[o1 + 3];
    let cosTheta = x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1;
    if (cosTheta < 0) {
      x1 = -x1; y1 = -y1; z1 = -z1; w1 = -w1;
      cosTheta = -cosTheta;
    }
    let rx: number, ry: number, rz: number, rw: number;
    if (cosTheta > 0.9995) {
      rx = x0 + (x1 - x0) * t;
      ry = y0 + (y1 - y0) * t;
      rz = z0 + (z1 - z0) * t;
      rw = w0 + (w1 - w0) * t;
    } else {
      const theta = Math.acos(Math.min(1, Math.max(-1, cosTheta)));
      const sinTheta = Math.sin(theta);
      const s0 = Math.sin((1 - t) * theta) / sinTheta;
      const s1 = Math.sin(t * theta) / sinTheta;
      rx = x0 * s0 + x1 * s1;
      ry = y0 * s0 + y1 * s1;
      rz = z0 * s0 + z1 * s1;
      rw = w0 * s0 + w1 * s1;
    }
    const len = Math.hypot(rx, ry, rz, rw) || 1;
    return [rx / len, ry / len, rz / len, rw / len];
  }

  return [
    values[o0] + (values[o1] - values[o0]) * t,
    values[o0 + 1] + (values[o1 + 1] - values[o0 + 1]) * t,
    values[o0 + 2] + (values[o1 + 2] - values[o0 + 2]) * t,
  ];
}

/**
 * Evaluates a `BarySceneIR` animation clip (selected by 0-based index or `clip.id`) at `timeSec`
 * and applies evaluated transforms directly to live WASM `EntityHandle`s in `binding`.
 * Returns the number of channels applied.
 */
export function applyIRAnimationAt(
  ir: BarySceneIR,
  binding: SceneIRBinding,
  clipIndexOrId: number | string,
  timeSec: number,
  world?: WasmWorld,
): number {
  const clips: IRAnimationClip[] = ir.animations ?? [];
  const clip =
    typeof clipIndexOrId === 'number'
      ? clips[clipIndexOrId]
      : clips.find((c) => c.id === clipIndexOrId);
  if (!clip) return 0;

  let t = Number.isFinite(timeSec) ? timeSec : 0;
  if (clip.duration > 0) {
    if (clip.loop !== false) {
      t = ((t % clip.duration) + clip.duration) % clip.duration;
    } else {
      t = Math.min(clip.duration, Math.max(0, t));
    }
  }

  let applied = 0;
  for (const ch of clip.channels) {
    const handle = binding.nodeHandles.get(ch.nodeId);
    if (!handle || !handle.alive) continue;
    const v = evaluateIRAnimationChannel(ch, t);
    if (ch.path === 'translation') {
      handle.setPosition(v[0], v[1], v[2]);
    } else if (ch.path === 'rotation') {
      handle.setRotation(v[0], v[1], v[2], v[3]);
    } else if (ch.path === 'scale') {
      handle.setScale(v[0], v[1], v[2]);
    }
    applied++;
  }
  if (world && applied > 0) {
    world.step();
  }
  return applied;
}

// ============================================================================
// Declarative Semantic Diff & Patch (`diffSceneIR` & `applySceneIRPatch`)
// ============================================================================

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return a === b;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const ka = Object.keys(a as Record<string, unknown>).filter(
      (k) => (a as Record<string, unknown>)[k] !== undefined,
    );
    const kb = Object.keys(b as Record<string, unknown>).filter(
      (k) => (b as Record<string, unknown>)[k] !== undefined,
    );
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
    }
    return true;
  }
  return false;
}

function escapePointerSegment(seg: string): string {
  return seg.replace(/~/g, '~0').replace(/\//g, '~1');
}

function unescapePointerSegment(seg: string): string {
  return seg.replace(/~1/g, '/').replace(/~0/g, '~');
}

function cloneSafe<T>(val: T): T {
  if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean' || val === null || val === undefined) {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => cloneSafe(item)) as unknown as T;
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(val as Record<string, unknown>)) {
      const v = (val as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = cloneSafe(v);
    }
    return out as T;
  }
  return val;
}

function diffRecord(
  basePath: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  ops: IRPatchOp[],
): void {
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
  for (const key of keys) {
    const bv = before[key];
    const av = after[key];
    const p = `${basePath}/${escapePointerSegment(key)}`;
    if (bv === undefined && av !== undefined) {
      ops.push({ op: 'add', path: p, value: cloneSafe(av) });
    } else if (bv !== undefined && av === undefined) {
      ops.push({ op: 'remove', path: p, oldValue: cloneSafe(bv) });
    } else if (!deepEqual(bv, av)) {
      if (
        typeof bv === 'object' &&
        bv !== null &&
        !Array.isArray(bv) &&
        typeof av === 'object' &&
        av !== null &&
        !Array.isArray(av)
      ) {
        diffRecord(p, bv as Record<string, unknown>, av as Record<string, unknown>, ops);
      } else {
        ops.push({ op: 'replace', path: p, oldValue: cloneSafe(bv), value: cloneSafe(av) });
      }
    }
  }
}

function diffIdCollection<T extends { id: string }>(
  collectionName: 'cameras' | 'lights' | 'materials' | 'textures' | 'nodes',
  before: T[],
  after: T[],
  ops: IRPatchOp[],
  touched: Set<string>,
): void {
  const beforeMap = new Map<string, T>();
  const afterMap = new Map<string, T>();
  for (const item of before) beforeMap.set(item.id, item);
  for (const item of after) afterMap.set(item.id, item);

  const allIds = Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()])).sort();
  for (const id of allIds) {
    const b = beforeMap.get(id);
    const a = afterMap.get(id);
    const base = `/${collectionName}/${escapePointerSegment(id)}`;
    if (!b && a) {
      ops.push({ op: 'add', path: base, value: cloneSafe(a) });
      touched.add(id);
    } else if (b && !a) {
      ops.push({ op: 'remove', path: base, oldValue: cloneSafe(b) });
      touched.add(id);
    } else if (b && a && !deepEqual(b, a)) {
      const startLen = ops.length;
      diffRecord(
        base,
        b as unknown as Record<string, unknown>,
        a as unknown as Record<string, unknown>,
        ops,
      );
      if (ops.length > startLen) touched.add(id);
    }
  }
}

/**
 * Computes a minimal, deterministic, ID-addressed semantic diff between two `BarySceneIR` snapshots.
 * Visual edits (moving one node, tweaking one material roughness) produce targeted field-level ops.
 */
export function diffSceneIR(before: BarySceneIR, after: BarySceneIR): BarySceneIRPatch {
  const ops: IRPatchOp[] = [];
  const touchedNodes = new Set<string>();
  const touchedMaterials = new Set<string>();
  const touchedTextures = new Set<string>();
  const touchedCameras = new Set<string>();
  const touchedLights = new Set<string>();

  if (before.version !== after.version) {
    ops.push({ op: 'replace', path: '/version', oldValue: before.version, value: after.version });
  }
  diffRecord(
    '/meta',
    before.meta as unknown as Record<string, unknown>,
    after.meta as unknown as Record<string, unknown>,
    ops,
  );
  diffRecord(
    '/environment',
    before.environment as unknown as Record<string, unknown>,
    after.environment as unknown as Record<string, unknown>,
    ops,
  );
  diffIdCollection('cameras', before.cameras, after.cameras, ops, touchedCameras);
  diffIdCollection('lights', before.lights, after.lights, ops, touchedLights);
  diffIdCollection('materials', before.materials, after.materials, ops, touchedMaterials);
  if (before.textures || after.textures) {
    diffIdCollection('textures', before.textures ?? [], after.textures ?? [], ops, touchedTextures);
  }
  diffIdCollection('nodes', before.nodes, after.nodes, ops, touchedNodes);

  let added = 0;
  let removed = 0;
  let replaced = 0;
  for (const op of ops) {
    if (op.op === 'add') added++;
    else if (op.op === 'remove') removed++;
    else replaced++;
  }

  return {
    schema: BARY_SCENE_PATCH_SCHEMA,
    baseVersion: before.version,
    ops,
    summary: {
      added,
      removed,
      replaced,
      touchedNodes: Array.from(touchedNodes).sort(),
      touchedMaterials: Array.from(touchedMaterials).sort(),
      touchedCameras: Array.from(touchedCameras).sort(),
      touchedLights: Array.from(touchedLights).sort(),
    },
  };
}

const ID_COLLECTIONS = new Set(['cameras', 'lights', 'materials', 'textures', 'nodes']);

function setNestedField(target: Record<string, unknown>, segments: string[], op: IRPatchOp): void {
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const key = segments[i];
    if (typeof cursor[key] !== 'object' || cursor[key] === null || Array.isArray(cursor[key])) {
      if (op.op === 'remove') return;
      cursor[key] = {};
    }
    cursor = cursor[key] as Record<string, unknown>;
  }
  const leaf = segments[segments.length - 1];
  if (op.op === 'remove') {
    delete cursor[leaf];
  } else {
    cursor[leaf] = cloneSafe(op.value);
  }
}

/**
 * Immutably applies a `BarySceneIRPatch` (or raw `IRPatchOp[]`) to a `BarySceneIR`.
 * Only updates explicitly referenced fields/entities; untouched entries remain byte-stable.
 */
export function applySceneIRPatch(
  ir: BarySceneIR,
  patch: BarySceneIRPatch | { ops: IRPatchOp[] } | IRPatchOp[],
): BarySceneIR {
  const ops = Array.isArray(patch) ? patch : patch.ops;
  const draft = cloneSafe(ir) as unknown as Record<string, unknown>;

  for (const op of ops) {
    if (!op.path.startsWith('/')) {
      throw new BaryError('INVALID_STATE', `Patch path must start with "/": "${op.path}".`);
    }
    const rawSegs = op.path.slice(1).split('/').map(unescapePointerSegment);
    const rootKey = rawSegs[0];

    if (ID_COLLECTIONS.has(rootKey)) {
      if (rootKey === 'textures' && draft[rootKey] === undefined && op.op === 'add') {
        draft[rootKey] = [];
      }
      const list = draft[rootKey] as Array<Record<string, unknown>>;
      if (!Array.isArray(list)) {
        throw new BaryError('INVALID_STATE', `Collection "${rootKey}" is missing on target IR.`);
      }
      if (rawSegs.length === 1) {
        if (op.op === 'replace' && Array.isArray(op.value)) {
          draft[rootKey] = cloneSafe(op.value);
        }
        continue;
      }
      const entityId = rawSegs[1];
      const idx = list.findIndex((item) => item && item.id === entityId);

      if (rawSegs.length === 2) {
        if (op.op === 'add') {
          if (idx >= 0) list[idx] = cloneSafe(op.value) as Record<string, unknown>;
          else list.push(cloneSafe(op.value) as Record<string, unknown>);
        } else if (op.op === 'remove') {
          if (idx >= 0) list.splice(idx, 1);
        } else if (op.op === 'replace') {
          if (idx < 0) {
            throw new BaryError('INVALID_STATE', `Cannot replace missing ${rootKey} entity "${entityId}".`);
          }
          list[idx] = cloneSafe(op.value) as Record<string, unknown>;
        }
      } else {
        if (idx < 0) {
          throw new BaryError('INVALID_STATE', `Cannot patch field on missing ${rootKey} entity "${entityId}".`);
        }
        setNestedField(list[idx], rawSegs.slice(2), op);
      }
    } else if (rawSegs.length === 1) {
      if (op.op === 'remove') delete draft[rootKey];
      else draft[rootKey] = cloneSafe(op.value);
    } else {
      setNestedField(draft, rawSegs, op);
    }
  }

  return cloneCanonicalIR(draft as unknown as BarySceneIR, false);
}
