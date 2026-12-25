export const FERRUM_VERSION = '1.0.0';

export { createEngine, FerrumEngine, type EngineOptions, type EngineStats } from './engine.js';
export {
  FerrumError,
  FerrumWebGPUError,
  FerrumAssetError,
  type FerrumErrorCode,
} from './errors.js';
export {
  Geometries,
  VERTEX_FLOATS,
  VERTEX_STRIDE_BYTES,
  computeBoundingSphereFromVertices,
  type GeometryData,
} from './geometry/primitives.js';
export { OrbitControls, type OrbitControlsOptions } from './controls/orbit.js';
export { PerspectiveCamera, type CameraOptions } from './scene/camera.js';
export { EntityHandle } from './scene/entity.js';
export {
  LightRig,
  MAX_POINT_LIGHTS,
  type DirectionalLightConfig,
  type HemisphereLightConfig,
  type PointLightConfig,
} from './scene/lights.js';
export {
  MaterialTable,
  MATERIAL_FLOATS,
  MATERIAL_STRIDE_BYTES,
  MAX_MATERIALS,
  MAT_TEX_BASE_COLOR,
  MAT_TEX_NORMAL,
  MAT_TEX_METALLIC_ROUGHNESS,
  type PBRMaterialDescriptor,
} from './scene/material.js';
export {
  Scene,
  type SpawnOptions,
  type SpawnGroupOptions,
  type SceneRaycastHit,
} from './scene/scene.js';
export type { LoadedGLBResult, LoadGLBOptions } from './scene/gltf.js';
export {
  loadFerrumWasm,
  FERRUM_WASM_META,
  type WasmLoadOptions,
} from './wasm/loader.js';
export {
  WasmWorld,
  WasmMemoryGuard,
  ENTITY_NONE,
  BATCH_NONE,
  CHUNK_SIZE,
  type WorldZeroCopyViews,
  type RaycastResult,
  type ParsedGlbAsset,
  type ParsedGlbPrimitive,
  type ParsedGlbMaterial,
  type ParsedGlbImage,
  type ParsedGlbNode,
} from './wasm/kernel.js';
export {
  normalize3,
  cross3,
  dot3,
  quatFromEulerYXZ,
  mat4Multiply,
  mat4PerspectiveWebGPU,
  mat4OrthoWebGPU,
  mat4LookAtRH,
  mat4Invert,
  extractFrustumPlanesWebGPU,
  type Vec3Tuple,
  type QuatTuple,
  type ColorRGB,
  type ColorRGBA,
  type BoundingSphereTuple,
  type Ray3,
} from './math/types.js';
