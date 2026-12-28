import { BaryAssetError, BaryError } from '../errors.js';
import type { BoundingSphereTuple, ColorRGB, ColorRGBA, QuatTuple, Vec3Tuple } from '../math/types.js';

export const ENTITY_NONE = 0xffff_ffff;
export const BATCH_NONE = 0xffff_ffff;
export const SKIN_NONE = 0xffff_ffff;
export const CHUNK_SIZE = 256;

export const ALPHA_OPAQUE = 0;
export const ALPHA_MASK = 1;
export const ALPHA_BLEND = 2;

export const FLAG_ALIVE = 1 << 0;
export const FLAG_VISIBLE = 1 << 1;
export const FLAG_CAST_SHADOW = 1 << 2;
export const FLAG_NEGATIVE_SCALE = 1 << 3;

export interface BaryWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  bary_alloc(len: number): number;
  bary_dealloc(ptr: number, len: number): void;

  world_create(initialCapacity: number): number;
  world_destroy(ptr: number): void;
  world_spawn(ptr: number, batchId: number, materialId: number, localRadius: number): number;
  world_spawn_batch(
    ptr: number,
    count: number,
    batchId: number,
    materialId: number,
    localRadius: number,
    outIdsPtr: number,
  ): number;
  world_despawn(ptr: number, entityId: number): number;
  world_is_alive(ptr: number, entityId: number): number;
  world_is_negative_scale(ptr: number, entityId: number): number;
  world_set_position(ptr: number, entityId: number, x: number, y: number, z: number): number;
  world_set_rotation(ptr: number, entityId: number, x: number, y: number, z: number, w: number): number;
  world_rotate_euler_delta(ptr: number, entityId: number, dyaw: number, dpitch: number, droll: number): number;
  world_set_scale(ptr: number, entityId: number, x: number, y: number, z: number): number;
  world_set_local_bounds(ptr: number, entityId: number, cx: number, cy: number, cz: number, r: number): number;
  world_set_material(ptr: number, entityId: number, materialId: number): number;
  world_set_batch(ptr: number, entityId: number, batchId: number): number;
  world_set_visible(ptr: number, entityId: number, visible: number): number;
  world_set_cast_shadow(ptr: number, entityId: number, cast: number): number;
  world_set_skin_offset(ptr: number, entityId: number, skinOffset: number): number;
  world_set_parent(ptr: number, childId: number, parentId: number): number;
  world_mark_slot_dirty(ptr: number, slot: number): void;
  world_mark_all_dirty(ptr: number): void;
  world_clear_dirty_chunks(ptr: number): void;
  world_step(ptr: number): number;
  world_step_orbital_swarm(ptr: number, startSlot: number, count: number, time: number, dt: number): void;
  world_step_wave_grid(ptr: number, startSlot: number, count: number, time: number): void;

  world_active_count(ptr: number): number;
  world_max_slot(ptr: number): number;
  world_capacity(ptr: number): number;
  world_dirty_chunk_count(ptr: number): number;
  world_meta_dirty(ptr: number): number;
  world_clear_meta_dirty(ptr: number): void;
  world_dirty_chunks_len(ptr: number): number;
  world_dirty_chunks_ptr(ptr: number): number;
  world_positions_ptr(ptr: number): number;
  world_rotations_ptr(ptr: number): number;
  world_scales_ptr(ptr: number): number;
  world_matrices_ptr(ptr: number): number;
  world_bounds_ptr(ptr: number): number;
  world_meta_ptr(ptr: number): number;
  world_batch_counts_len(ptr: number): number;
  world_batch_counts_ptr(ptr: number): number;

  world_register_mesh_bvh(
    ptr: number,
    meshId: number,
    vertsPtr: number,
    vertsLen: number,
    strideFloats: number,
    indicesPtr: number,
    indicesLen: number,
  ): number;
  world_set_mesh(ptr: number, entityId: number, meshId: number): number;
  world_raycast(
    ptr: number,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    outF32Ptr: number,
  ): number;

  anim_create(): number;
  anim_destroy(ptr: number): void;
  anim_add_instance(animPtr: number, clipId: number, nodeEntitiesPtr: number, nodeCount: number): number;
  anim_set_clip(animPtr: number, instId: number, clipId: number, resetTime: number): void;
  anim_cross_fade(animPtr: number, instId: number, clipId: number, duration: number, resetTime: number): void;
  anim_set_time(animPtr: number, instId: number, time: number): void;
  anim_set_speed(animPtr: number, instId: number, speed: number): void;
  anim_set_playing(animPtr: number, instId: number, playing: number): void;
  anim_remove_instance(animPtr: number, instId: number): void;
  anim_add_skin_instance(
    animPtr: number,
    defId: number,
    meshEntity: number,
    jointEntitiesPtr: number,
    jointCount: number,
    outGpuOffsetPtr: number,
  ): number;
  anim_remove_skin_instance(animPtr: number, skinInstId: number): void;
  anim_step_animations(animPtr: number, worldPtr: number, dt: number): void;
  anim_step_skins(animPtr: number, worldPtr: number): void;
  anim_joint_matrices_ptr(animPtr: number): number;
  anim_total_joints(animPtr: number): number;

  glb_parse(dataPtr: number, dataLen: number): number;
  glb_free(ptr: number): void;
  glb_register_animations(glbPtr: number, animPtr: number, outClipIdsPtr: number): number;
  glb_register_skins(glbPtr: number, animPtr: number, outDefIdsPtr: number): number;
  glb_primitive_count(ptr: number): number;
  glb_primitive_vertices_ptr(ptr: number, idx: number): number;
  glb_primitive_vertices_len(ptr: number, idx: number): number;
  glb_primitive_indices_ptr(ptr: number, idx: number): number;
  glb_primitive_indices_len(ptr: number, idx: number): number;
  glb_primitive_skin_joints_ptr(ptr: number, idx: number): number;
  glb_primitive_skin_joints_len(ptr: number, idx: number): number;
  glb_primitive_skin_weights_ptr(ptr: number, idx: number): number;
  glb_primitive_skin_weights_len(ptr: number, idx: number): number;
  glb_primitive_is_draco(ptr: number, idx: number): number;
  glb_primitive_draco_data_ptr(ptr: number, idx: number): number;
  glb_primitive_draco_data_len(ptr: number, idx: number): number;
  glb_primitive_draco_copy_attrs(ptr: number, idx: number, outI32Ptr: number): void;
  glb_primitive_bounds_ptr(ptr: number, idx: number): number;
  glb_primitive_copy_aabb(ptr: number, idx: number, outF32Ptr: number): void;
  glb_primitive_colors_ptr(ptr: number, idx: number): number;
  glb_primitive_colors_len(ptr: number, idx: number): number;
  glb_primitive_material_index(ptr: number, idx: number): number;
  glb_material_count(ptr: number): number;
  glb_material_copy_f32(ptr: number, idx: number, outPtr: number): void;
  glb_material_copy_i32(ptr: number, idx: number, outPtr: number): void;
  glb_image_count(ptr: number): number;
  glb_image_data_ptr(ptr: number, idx: number): number;
  glb_image_data_len(ptr: number, idx: number): number;
  glb_image_mime_ptr(ptr: number, idx: number): number;
  glb_image_mime_len(ptr: number, idx: number): number;
  glb_node_count(ptr: number): number;
  glb_node_copy_meta(ptr: number, idx: number, outI32Ptr: number, outF32Ptr: number): void;
  glb_node_world_det(ptr: number, idx: number): number;
  glb_light_count(ptr: number): number;
  glb_light_copy_f32(ptr: number, idx: number, outPtr: number): void;
  glb_camera_count(ptr: number): number;
  glb_camera_copy_f32(ptr: number, idx: number, outPtr: number): void;
  glb_camera_name_ptr(ptr: number, idx: number): number;
  glb_camera_name_len(ptr: number, idx: number): number;
  glb_animation_count(ptr: number): number;
  glb_animation_name_ptr(ptr: number, idx: number): number;
  glb_animation_name_len(ptr: number, idx: number): number;
  glb_animation_duration(ptr: number, idx: number): number;
  glb_skin_count(ptr: number): number;
  glb_skin_joints_ptr(ptr: number, idx: number): number;
  glb_skin_joints_len(ptr: number, idx: number): number;

  physics_create(initialCapacity: number): number;
  physics_destroy(ptr: number): void;
  physics_clear(ptr: number): void;
  physics_body_count(ptr: number): number;
  physics_set_bounds(ptr: number, floorY: number, arenaHalfExtent: number): void;
  physics_set_gravity(ptr: number, gx: number, gy: number, gz: number): void;
  physics_add_body(
    ptr: number,
    entityId: number,
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    radius: number, mass: number, restitution: number,
  ): number;
  physics_apply_explosion(ptr: number, cx: number, cy: number, cz: number, radius: number, strength: number): void;
  physics_apply_vortex(ptr: number, cx: number, cy: number, cz: number, strength: number, dt: number): void;
  physics_step(ptr: number, worldPtr: number, dt: number): void;
}

export interface RaycastResult {
  entityId: number;
  distance: number;
  point: Vec3Tuple;
  /** World-space surface normal facing the ray at the hit point. */
  normal: Vec3Tuple;
  /** Zero-based mesh triangle index for exact SAH-BVH2 hits, or `-1` for bounding-sphere fallback. */
  triangleIndex: number;
}

export interface ParsedDracoInfo {
  compressedBytes: Uint8Array<ArrayBuffer>;
  attrPosition: number;
  attrNormal: number;
  attrUv0: number;
  attrUv1: number;
  attrTangent: number;
  attrJoints: number;
  attrWeights: number;
}

export interface ParsedGlbPrimitive {
  vertices: Float32Array;
  indices: Uint32Array;
  colors: Float32Array;
  skinJoints: Uint16Array;
  skinWeights: Float32Array;
  bounds: BoundingSphereTuple;
  aabbMin: Vec3Tuple;
  aabbMax: Vec3Tuple;
  materialIndex: number;
  draco: ParsedDracoInfo | null;
}

export interface ParsedGlbMaterial {
  baseColor: ColorRGBA;
  metallic: number;
  roughness: number;
  emissive: ColorRGB;
  /** `KHR_materials_emissive_strength` multiplier (`>= 0`, default `1.0`). */
  emissiveStrength: number;
  /** `KHR_materials_ior` index of refraction (`0` = zero-F0 matte, or `>= 1.0`, default `1.5`). */
  ior: number;
  /** `KHR_materials_unlit` constant-color shading flag (default `false`). */
  unlit: boolean;
  /** `KHR_materials_clearcoat` clearcoat layer intensity (`0..1`, default `0`). */
  clearcoat: number;
  /** `KHR_materials_clearcoat` clearcoat roughness (`0..1`, default `0`). */
  clearcoatRoughness: number;
  /** `KHR_materials_sheen` linear microfiber sheen color (`[0,0,0]` = disabled). */
  sheenColor: ColorRGB;
  /** `KHR_materials_sheen` microfiber roughness (`0..1`, default `0`). */
  sheenRoughness: number;
  /** `KHR_materials_specular` dielectric specular intensity (`0..1`, default `1.0`). */
  specularFactor: number;
  /** `KHR_materials_specular` dielectric specular RGB tint (`>= 0`, default `[1, 1, 1]`). */
  specularColor: ColorRGB;
  /** `KHR_materials_iridescence` thin-film interference strength (`0..1`, default `0`). */
  iridescence: number;
  /** `KHR_materials_iridescence` thin-film IOR (`1..3`, default `1.3`). */
  iridescenceIor: number;
  /** `KHR_materials_iridescence` film thickness in nanometers (`0..1200`, default `400`). */
  iridescenceThickness: number;
  /** `KHR_materials_anisotropy` brushed-surface strength (`0..1`, default `0`). */
  anisotropy: number;
  /** `KHR_materials_anisotropy` tangent-space rotation angle in radians (default `0`). */
  anisotropyRotation: number;
  /** `KHR_materials_transmission` dielectric glass transmission (`0..1`, default `0`). */
  transmission: number;
  /** `KHR_materials_volume` solid volume thickness in meters (`>= 0`, `0` = thin-walled). */
  thicknessFactor: number;
  /** `KHR_materials_volume` Beer-Lambert attenuation distance in meters (`Infinity` = none). */
  attenuationDistance: number;
  /** `KHR_materials_volume` linear RGB absorption tint at `attenuationDistance`. */
  attenuationColor: ColorRGB;
  /** `KHR_materials_dispersion` chromatic dispersion strength (`20 / Abbe`, default `0`). */
  dispersion: number;
  alphaMode: number;
  alphaCutoff: number;
  doubleSided: boolean;
  occlusionStrength: number;
  occlusionTexCoord: number;
  baseColorImage: number;
  normalImage: number;
  metallicRoughnessImage: number;
  occlusionImage: number;
  emissiveImage: number;
}

export interface ParsedGlbImage {
  data: Uint8Array<ArrayBuffer>;
  mimeType: string;
}

export interface ParsedGlbLight {
  kind: 'directional' | 'point' | 'spot';
  color: [number, number, number];
  /** Raw Khronos `KHR_lights_punctual` photometric intensity (`lx` for directional, `cd` for point/spot). */
  intensity: number;
  /** Cutoff range (`0` = unbounded). */
  range: number;
  /** Spot inner cone half-angle in radians. */
  innerConeAngle: number;
  /** Spot outer cone half-angle in radians. */
  outerConeAngle: number;
}

export interface ParsedGlbCamera {
  name: string;
  type: 'perspective' | 'orthographic';
  /** Vertical FOV in radians (`perspective.yfov`) or `orthographic.ymag`. */
  yfov: number;
  /** Vertical FOV in degrees for perspective cameras. */
  fovDeg: number;
  /** Explicit aspect ratio (`0` = inherit viewport aspect) for perspective cameras. */
  aspectRatio: number;
  /** Horizontal magnification (`xmag`) for orthographic cameras. */
  xmag: number;
  /** Vertical magnification (`ymag`) for orthographic cameras. */
  ymag: number;
  znear: number;
  /** Far clip plane (`0` indicates glTF 2.0 infinite perspective far plane). */
  zfar: number;
}

export interface ParsedGlbNode {
  parent: number;
  primitiveStart: number;
  primitiveCount: number;
  skinIndex: number;
  /** Index into `ParsedGlbAsset.lights` via `KHR_lights_punctual`, or `-1`. */
  lightIndex: number;
  /** Index into `ParsedGlbAsset.cameras` via glTF 2.0 node `camera`, or `-1`. */
  cameraIndex: number;
  translation: Vec3Tuple;
  rotation: QuatTuple;
  scale: Vec3Tuple;
  worldDeterminant: number;
  negativeScale: boolean;
}

export interface ParsedGlbAnimation {
  clipId: number;
  name: string;
  duration: number;
}

export interface ParsedGlbSkin {
  defId: number;
  joints: Uint32Array;
}

export interface ParsedGlbAsset {
  primitives: ParsedGlbPrimitive[];
  materials: ParsedGlbMaterial[];
  images: ParsedGlbImage[];
  nodes: ParsedGlbNode[];
  animations: ParsedGlbAnimation[];
  skins: ParsedGlbSkin[];
  lights: ParsedGlbLight[];
  cameras: ParsedGlbCamera[];
}

export interface WorldZeroCopyViews {
  positions: Float32Array;
  rotations: Float32Array;
  scales: Float32Array;
  worldMatrices: Float32Array;
  worldBounds: Float32Array;
  instanceMeta: Uint32Array;
}

/**
 * Guards zero-copy TypedArray views against `WebAssembly.Memory.grow()` buffer detachment.
 */
export class WasmMemoryGuard {
  private lastBuffer: ArrayBuffer;
  private u8View: Uint8Array;
  private u16View: Uint16Array;
  private f32View: Float32Array;
  private u32View: Uint32Array;
  private i32View: Int32Array;

  constructor(private readonly memory: WebAssembly.Memory) {
    this.lastBuffer = memory.buffer;
    this.u8View = new Uint8Array(this.lastBuffer);
    this.u16View = new Uint16Array(this.lastBuffer);
    this.f32View = new Float32Array(this.lastBuffer);
    this.u32View = new Uint32Array(this.lastBuffer);
    this.i32View = new Int32Array(this.lastBuffer);
  }

  private sync(): void {
    const buf = this.memory.buffer;
    if (buf !== this.lastBuffer) {
      this.lastBuffer = buf;
      this.u8View = new Uint8Array(buf);
      this.u16View = new Uint16Array(buf);
      this.f32View = new Float32Array(buf);
      this.u32View = new Uint32Array(buf);
      this.i32View = new Int32Array(buf);
    }
  }

  get buffer(): ArrayBuffer { this.sync(); return this.lastBuffer; }
  get u8(): Uint8Array { this.sync(); return this.u8View; }
  get u16(): Uint16Array { this.sync(); return this.u16View; }
  get f32(): Float32Array { this.sync(); return this.f32View; }
  get u32(): Uint32Array { this.sync(); return this.u32View; }
  get i32(): Int32Array { this.sync(); return this.i32View; }

  sliceF32(bytePtr: number, floatCount: number): Float32Array {
    this.sync();
    const start = bytePtr >>> 2;
    return this.f32View.subarray(start, start + floatCount);
  }

  sliceU32(bytePtr: number, u32Count: number): Uint32Array {
    this.sync();
    const start = bytePtr >>> 2;
    return this.u32View.subarray(start, start + u32Count);
  }

  sliceU16(bytePtr: number, u16Count: number): Uint16Array {
    this.sync();
    const start = bytePtr >>> 1;
    return this.u16View.subarray(start, start + u16Count);
  }
}

export class WasmWorld {
  readonly exports: BaryWasmExports;
  readonly guard: WasmMemoryGuard;
  private ptr: number;
  private animPtr: number;
  private physicsPtr: number;
  private readonly scratchPtr: number;
  private readonly scratchBytes = 256;
  private disposed = false;

  constructor(module: WebAssembly.Module, initialCapacity = 1024) {
    const instance = new WebAssembly.Instance(module, {});
    this.exports = instance.exports as BaryWasmExports;
    this.guard = new WasmMemoryGuard(this.exports.memory);
    this.ptr = this.exports.world_create(initialCapacity);
    this.animPtr = this.exports.anim_create();
    this.physicsPtr = this.exports.physics_create(256);
    this.scratchPtr = this.exports.bary_alloc(this.scratchBytes);
  }

  private assertAlive(): void {
    if (this.disposed || this.ptr === 0) {
      throw new BaryError('INVALID_STATE', 'WasmWorld has been disposed.');
    }
  }

  get activeCount(): number { this.assertAlive(); return this.exports.world_active_count(this.ptr) >>> 0; }
  get maxSlot(): number { this.assertAlive(); return this.exports.world_max_slot(this.ptr) >>> 0; }
  get capacity(): number { this.assertAlive(); return this.exports.world_capacity(this.ptr) >>> 0; }
  get dirtyChunkCount(): number { this.assertAlive(); return this.exports.world_dirty_chunk_count(this.ptr) >>> 0; }
  get metaDirty(): boolean { this.assertAlive(); return this.exports.world_meta_dirty(this.ptr) !== 0; }
  get totalJoints(): number { this.assertAlive(); return this.exports.anim_total_joints(this.animPtr) >>> 0; }
  get physicsBodyCount(): number { this.assertAlive(); return this.exports.physics_body_count(this.physicsPtr) >>> 0; }

  setPhysicsBounds(floorY: number, arenaHalfExtent: number): void {
    this.assertAlive();
    this.exports.physics_set_bounds(this.physicsPtr, floorY, arenaHalfExtent);
  }

  setPhysicsGravity(gx: number, gy: number, gz: number): void {
    this.assertAlive();
    this.exports.physics_set_gravity(this.physicsPtr, gx, gy, gz);
  }

  addPhysicsBody(
    entityId: number,
    pos: Vec3Tuple,
    vel: Vec3Tuple = [0, 0, 0],
    radius = 0.5,
    mass = 1.0,
    restitution = 0.52,
  ): number {
    this.assertAlive();
    return (
      this.exports.physics_add_body(
        this.physicsPtr,
        entityId >>> 0,
        pos[0], pos[1], pos[2],
        vel[0], vel[1], vel[2],
        radius, mass, restitution,
      ) >>> 0
    );
  }

  applyPhysicsExplosion(center: Vec3Tuple, radius: number, strength: number): void {
    this.assertAlive();
    this.exports.physics_apply_explosion(this.physicsPtr, center[0], center[1], center[2], radius, strength);
  }

  applyPhysicsVortex(center: Vec3Tuple, strength: number, dtSec: number): void {
    this.assertAlive();
    this.exports.physics_apply_vortex(this.physicsPtr, center[0], center[1], center[2], strength, dtSec);
  }

  clearPhysics(): void {
    this.assertAlive();
    this.exports.physics_clear(this.physicsPtr);
  }

  stepPhysics(dtSec: number): void {
    this.assertAlive();
    if (dtSec > 0 && this.exports.physics_body_count(this.physicsPtr) > 0) {
      this.exports.physics_step(this.physicsPtr, this.ptr, dtSec);
    }
  }

  clearMetaDirty(): void { this.assertAlive(); this.exports.world_clear_meta_dirty(this.ptr); }

  spawn(batchId: number, materialId: number, localRadius = 1.0): number {
    this.assertAlive();
    return this.exports.world_spawn(this.ptr, batchId >>> 0, materialId >>> 0, localRadius) >>> 0;
  }

  spawnBatch(count: number, batchId: number, materialId: number, localRadius = 1.0): Uint32Array {
    this.assertAlive();
    if (count <= 0) return new Uint32Array(0);
    const bytes = count * 4;
    const outPtr = this.exports.bary_alloc(bytes);
    try {
      const spawned = this.exports.world_spawn_batch(
        this.ptr, count >>> 0, batchId >>> 0, materialId >>> 0, localRadius, outPtr,
      ) >>> 0;
      return new Uint32Array(this.guard.sliceU32(outPtr, spawned));
    } finally {
      this.exports.bary_dealloc(outPtr, bytes);
    }
  }

  despawn(entityId: number): boolean {
    this.assertAlive();
    return this.exports.world_despawn(this.ptr, entityId >>> 0) !== 0;
  }

  isAlive(entityId: number): boolean {
    if (this.disposed || this.ptr === 0) return false;
    return this.exports.world_is_alive(this.ptr, entityId >>> 0) !== 0;
  }

  isNegativeScale(entityId: number): boolean {
    if (this.disposed || this.ptr === 0) return false;
    return this.exports.world_is_negative_scale(this.ptr, entityId >>> 0) !== 0;
  }

  setPosition(entityId: number, x: number, y: number, z: number): boolean {
    this.assertAlive();
    return this.exports.world_set_position(this.ptr, entityId >>> 0, x, y, z) !== 0;
  }

  setRotation(entityId: number, x: number, y: number, z: number, w: number): boolean {
    this.assertAlive();
    return this.exports.world_set_rotation(this.ptr, entityId >>> 0, x, y, z, w) !== 0;
  }

  rotateEulerDelta(entityId: number, dyaw: number, dpitch: number, droll: number): boolean {
    this.assertAlive();
    return this.exports.world_rotate_euler_delta(this.ptr, entityId >>> 0, dyaw, dpitch, droll) !== 0;
  }

  setScale(entityId: number, x: number, y: number, z: number): boolean {
    this.assertAlive();
    return this.exports.world_set_scale(this.ptr, entityId >>> 0, x, y, z) !== 0;
  }

  setLocalBounds(entityId: number, cx: number, cy: number, cz: number, radius: number): boolean {
    this.assertAlive();
    return this.exports.world_set_local_bounds(this.ptr, entityId >>> 0, cx, cy, cz, radius) !== 0;
  }

  setMaterial(entityId: number, materialId: number): boolean {
    this.assertAlive();
    return this.exports.world_set_material(this.ptr, entityId >>> 0, materialId >>> 0) !== 0;
  }

  setBatch(entityId: number, batchId: number): boolean {
    this.assertAlive();
    return this.exports.world_set_batch(this.ptr, entityId >>> 0, batchId >>> 0) !== 0;
  }

  setVisible(entityId: number, visible: boolean): boolean {
    this.assertAlive();
    return this.exports.world_set_visible(this.ptr, entityId >>> 0, visible ? 1 : 0) !== 0;
  }

  setCastShadow(entityId: number, castShadow: boolean): boolean {
    this.assertAlive();
    return this.exports.world_set_cast_shadow(this.ptr, entityId >>> 0, castShadow ? 1 : 0) !== 0;
  }

  setSkinOffset(entityId: number, skinOffset: number): boolean {
    this.assertAlive();
    return this.exports.world_set_skin_offset(this.ptr, entityId >>> 0, skinOffset >>> 0) !== 0;
  }

  setParent(childId: number, parentId: number): boolean {
    this.assertAlive();
    return this.exports.world_set_parent(this.ptr, childId >>> 0, parentId >>> 0) !== 0;
  }

  markSlotDirty(slot: number): void { this.assertAlive(); this.exports.world_mark_slot_dirty(this.ptr, slot >>> 0); }
  markAllDirty(): void { this.assertAlive(); this.exports.world_mark_all_dirty(this.ptr); }
  clearDirtyChunks(): void { this.assertAlive(); this.exports.world_clear_dirty_chunks(this.ptr); }

  step(): number {
    this.assertAlive();
    return this.exports.world_step(this.ptr) >>> 0;
  }

  stepAnimations(dtSec: number): void {
    this.assertAlive();
    this.exports.anim_step_animations(this.animPtr, this.ptr, dtSec);
  }

  stepSkins(): void {
    this.assertAlive();
    if (this.exports.anim_total_joints(this.animPtr) > 0) {
      this.exports.anim_step_skins(this.animPtr, this.ptr);
    }
  }

  addAnimationInstance(clipId: number, nodeEntityIds: Uint32Array | number[]): number {
    this.assertAlive();
    const len = nodeEntityIds.length;
    const bytes = Math.max(4, len * 4);
    const bufPtr = this.exports.bary_alloc(bytes);
    try {
      const dst = this.guard.sliceU32(bufPtr, len);
      for (let i = 0; i < len; i++) dst[i] = nodeEntityIds[i] >>> 0;
      return this.exports.anim_add_instance(this.animPtr, clipId >>> 0, bufPtr, len >>> 0) >>> 0;
    } finally {
      this.exports.bary_dealloc(bufPtr, bytes);
    }
  }

  setAnimationClip(instId: number, clipId: number, resetTime = true): void {
    this.assertAlive();
    this.exports.anim_set_clip(this.animPtr, instId >>> 0, clipId >>> 0, resetTime ? 1 : 0);
  }

  /** Smoothly crossfades an active animation instance into `clipId` over `durationSec` seconds (cubic smoothstep + SLERP). */
  crossFadeAnimation(instId: number, clipId: number, durationSec = 0.25, resetTime = true): void {
    this.assertAlive();
    this.exports.anim_cross_fade(
      this.animPtr,
      instId >>> 0,
      clipId >>> 0,
      Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0,
      resetTime ? 1 : 0,
    );
  }

  setAnimationTime(instId: number, timeSec: number): void {
    this.assertAlive();
    this.exports.anim_set_time(this.animPtr, instId >>> 0, timeSec);
  }

  setAnimationSpeed(instId: number, speed: number): void {
    this.assertAlive();
    this.exports.anim_set_speed(this.animPtr, instId >>> 0, speed);
  }

  setAnimationPlaying(instId: number, playing: boolean): void {
    this.assertAlive();
    this.exports.anim_set_playing(this.animPtr, instId >>> 0, playing ? 1 : 0);
  }

  removeAnimationInstance(instId: number): void {
    if (!this.disposed && this.animPtr !== 0) {
      this.exports.anim_remove_instance(this.animPtr, instId >>> 0);
    }
  }

  addSkinInstance(
    defId: number,
    meshEntityId: number,
    jointEntityIds: Uint32Array | number[],
  ): { skinInstId: number; gpuOffset: number } {
    this.assertAlive();
    const len = jointEntityIds.length;
    const bytes = Math.max(4, len * 4);
    const bufPtr = this.exports.bary_alloc(bytes);
    try {
      const dst = this.guard.sliceU32(bufPtr, len);
      for (let i = 0; i < len; i++) dst[i] = jointEntityIds[i] >>> 0;
      const skinInstId = this.exports.anim_add_skin_instance(
        this.animPtr,
        defId >>> 0,
        meshEntityId >>> 0,
        bufPtr,
        len >>> 0,
        this.scratchPtr,
      ) >>> 0;
      const gpuOffset = this.guard.sliceU32(this.scratchPtr, 1)[0] >>> 0;
      return { skinInstId, gpuOffset };
    } finally {
      this.exports.bary_dealloc(bufPtr, bytes);
    }
  }

  removeSkinInstance(skinInstId: number): void {
    if (!this.disposed && this.animPtr !== 0) {
      this.exports.anim_remove_skin_instance(this.animPtr, skinInstId >>> 0);
    }
  }

  jointMatricesView(): Float32Array {
    this.assertAlive();
    const total = this.exports.anim_total_joints(this.animPtr) >>> 0;
    if (total === 0) return new Float32Array(0);
    const ptr = this.exports.anim_joint_matrices_ptr(this.animPtr) >>> 0;
    return this.guard.sliceF32(ptr, total * 16);
  }

  stepOrbitalSwarm(startSlot: number, count: number, time: number, dt: number): void {
    this.assertAlive();
    this.exports.world_step_orbital_swarm(this.ptr, startSlot >>> 0, count >>> 0, time, dt);
  }

  stepWaveGrid(startSlot: number, count: number, time: number): void {
    this.assertAlive();
    this.exports.world_step_wave_grid(this.ptr, startSlot >>> 0, count >>> 0, time);
  }

  matricesView(): Float32Array {
    this.assertAlive();
    const cap = this.exports.world_capacity(this.ptr) >>> 0;
    const ptr = this.exports.world_matrices_ptr(this.ptr) >>> 0;
    return this.guard.sliceF32(ptr, cap * 16);
  }

  boundsView(): Float32Array {
    this.assertAlive();
    const cap = this.exports.world_capacity(this.ptr) >>> 0;
    const ptr = this.exports.world_bounds_ptr(this.ptr) >>> 0;
    return this.guard.sliceF32(ptr, cap * 4);
  }

  metaView(): Uint32Array {
    this.assertAlive();
    const cap = this.exports.world_capacity(this.ptr) >>> 0;
    const ptr = this.exports.world_meta_ptr(this.ptr) >>> 0;
    return this.guard.sliceU32(ptr, cap * 4);
  }

  dirtyChunksView(): Uint32Array {
    this.assertAlive();
    const len = this.exports.world_dirty_chunks_len(this.ptr) >>> 0;
    const ptr = this.exports.world_dirty_chunks_ptr(this.ptr) >>> 0;
    return this.guard.sliceU32(ptr, len);
  }

  batchCountsView(): Uint32Array {
    this.assertAlive();
    const len = this.exports.world_batch_counts_len(this.ptr) >>> 0;
    const ptr = this.exports.world_batch_counts_ptr(this.ptr) >>> 0;
    return this.guard.sliceU32(ptr, len);
  }

  views(): WorldZeroCopyViews {
    this.assertAlive();
    const cap = this.exports.world_capacity(this.ptr) >>> 0;
    return {
      positions: this.guard.sliceF32(this.exports.world_positions_ptr(this.ptr) >>> 0, cap * 4),
      rotations: this.guard.sliceF32(this.exports.world_rotations_ptr(this.ptr) >>> 0, cap * 4),
      scales: this.guard.sliceF32(this.exports.world_scales_ptr(this.ptr) >>> 0, cap * 4),
      worldMatrices: this.guard.sliceF32(this.exports.world_matrices_ptr(this.ptr) >>> 0, cap * 16),
      worldBounds: this.guard.sliceF32(this.exports.world_bounds_ptr(this.ptr) >>> 0, cap * 4),
      instanceMeta: this.guard.sliceU32(this.exports.world_meta_ptr(this.ptr) >>> 0, cap * 4),
    };
  }

  /** Registers a triangle-level Linear SAH-BVH2 inside Rust WASM for exact `O(log N)` picking. */
  registerMeshBvh(
    meshId: number,
    vertices: Float32Array,
    indices: Uint32Array | Uint16Array,
    strideFloats = 14,
  ): boolean {
    this.assertAlive();
    if (vertices.length === 0 || indices.length < 3) return false;
    const u32Idx = indices instanceof Uint32Array ? indices : Uint32Array.from(indices);
    const vBytes = vertices.byteLength;
    const iBytes = u32Idx.byteLength;
    const vPtr = this.exports.bary_alloc(vBytes) >>> 0;
    const iPtr = this.exports.bary_alloc(iBytes) >>> 0;
    try {
      this.guard.sliceF32(vPtr, vertices.length).set(vertices);
      this.guard.sliceU32(iPtr, u32Idx.length).set(u32Idx);
      return (
        this.exports.world_register_mesh_bvh(
          this.ptr,
          meshId >>> 0,
          vPtr,
          vertices.length >>> 0,
          strideFloats >>> 0,
          iPtr,
          u32Idx.length >>> 0,
        ) !== 0
      );
    } finally {
      this.exports.bary_dealloc(vPtr, vBytes);
      this.exports.bary_dealloc(iPtr, iBytes);
    }
  }

  /** Associates a spawned entity with a registered `meshId` for exact BVH triangle raycasting. */
  setMeshId(entityId: number, meshId: number): boolean {
    this.assertAlive();
    return this.exports.world_set_mesh(this.ptr, entityId >>> 0, meshId >>> 0) !== 0;
  }

  raycast(origin: Vec3Tuple, direction: Vec3Tuple): RaycastResult | null {
    this.assertAlive();
    const hitId = this.exports.world_raycast(
      this.ptr,
      origin[0], origin[1], origin[2],
      direction[0], direction[1], direction[2],
      this.scratchPtr,
    ) >>> 0;
    if (hitId === ENTITY_NONE) return null;
    const out = this.guard.sliceF32(this.scratchPtr, 8);
    return {
      entityId: hitId,
      distance: out[0],
      point: [out[1], out[2], out[3]],
      normal: [out[4], out[5], out[6]],
      triangleIndex: Math.round(out[7]),
    };
  }

  parseGLB(bytes: Uint8Array, registerAnimationsAndSkins = true): ParsedGlbAsset {
    this.assertAlive();
    if (bytes.byteLength < 20) {
      throw new BaryAssetError('GLB_PARSE_FAILED', 'GLB buffer is smaller than 20-byte header.');
    }
    const inPtr = this.exports.bary_alloc(bytes.byteLength);
    let glbPtr = 0;
    try {
      this.guard.u8.set(bytes, inPtr);
      glbPtr = this.exports.glb_parse(inPtr, bytes.byteLength) >>> 0;
    } finally {
      this.exports.bary_dealloc(inPtr, bytes.byteLength);
    }

    if (glbPtr === 0) {
      throw new BaryAssetError('GLB_PARSE_FAILED', 'Failed to parse binary GLB 2.0 payload.');
    }

    try {
      const decoder = new TextDecoder();
      const primCount = this.exports.glb_primitive_count(glbPtr) >>> 0;
      const primitives: ParsedGlbPrimitive[] = [];
      const attrScratch = this.scratchPtr;

      for (let i = 0; i < primCount; i++) {
        const matIdx = this.exports.glb_primitive_material_index(glbPtr, i) | 0;
        const isDraco = this.exports.glb_primitive_is_draco(glbPtr, i) !== 0;

        if (isDraco) {
          const dPtr = this.exports.glb_primitive_draco_data_ptr(glbPtr, i) >>> 0;
          const dLen = this.exports.glb_primitive_draco_data_len(glbPtr, i) >>> 0;
          const copy = new Uint8Array(new ArrayBuffer(dLen));
          copy.set(this.guard.u8.subarray(dPtr, dPtr + dLen));
          this.exports.glb_primitive_draco_copy_attrs(glbPtr, i, attrScratch);
          const a = this.guard.i32.subarray(attrScratch >>> 2, (attrScratch >>> 2) + 7);
          primitives.push({
            vertices: new Float32Array(0),
            indices: new Uint32Array(0),
            colors: new Float32Array(0),
            skinJoints: new Uint16Array(0),
            skinWeights: new Float32Array(0),
            bounds: [0, 0, 0, 1],
            aabbMin: [-1, -1, -1],
            aabbMax: [1, 1, 1],
            materialIndex: matIdx,
            draco: {
              compressedBytes: copy,
              attrPosition: a[0],
              attrNormal: a[1],
              attrUv0: a[2],
              attrUv1: a[3],
              attrTangent: a[4],
              attrJoints: a[5],
              attrWeights: a[6],
            },
          });
        } else {
          const vPtr = this.exports.glb_primitive_vertices_ptr(glbPtr, i) >>> 0;
          const vLen = this.exports.glb_primitive_vertices_len(glbPtr, i) >>> 0;
          const iPtr = this.exports.glb_primitive_indices_ptr(glbPtr, i) >>> 0;
          const iLen = this.exports.glb_primitive_indices_len(glbPtr, i) >>> 0;
          const cPtr = this.exports.glb_primitive_colors_ptr(glbPtr, i) >>> 0;
          const cLen = this.exports.glb_primitive_colors_len(glbPtr, i) >>> 0;
          const sjPtr = this.exports.glb_primitive_skin_joints_ptr(glbPtr, i) >>> 0;
          const sjLen = this.exports.glb_primitive_skin_joints_len(glbPtr, i) >>> 0;
          const swPtr = this.exports.glb_primitive_skin_weights_ptr(glbPtr, i) >>> 0;
          const swLen = this.exports.glb_primitive_skin_weights_len(glbPtr, i) >>> 0;
          const bPtr = this.exports.glb_primitive_bounds_ptr(glbPtr, i) >>> 0;
          const bView = this.guard.sliceF32(bPtr, 4);
          this.exports.glb_primitive_copy_aabb(glbPtr, i, attrScratch);
          const ab = this.guard.sliceF32(attrScratch, 6);

          primitives.push({
            vertices: new Float32Array(this.guard.sliceF32(vPtr, vLen)),
            indices: new Uint32Array(this.guard.sliceU32(iPtr, iLen)),
            colors: cLen > 0 ? new Float32Array(this.guard.sliceF32(cPtr, cLen)) : new Float32Array(0),
            skinJoints: sjLen > 0 ? new Uint16Array(this.guard.sliceU16(sjPtr, sjLen)) : new Uint16Array(0),
            skinWeights: swLen > 0 ? new Float32Array(this.guard.sliceF32(swPtr, swLen)) : new Float32Array(0),
            bounds: [bView[0], bView[1], bView[2], bView[3]],
            aabbMin: [ab[0], ab[1], ab[2]],
            aabbMax: [ab[3], ab[4], ab[5]],
            materialIndex: matIdx,
            draco: null,
          });
        }
      }

      const matCount = this.exports.glb_material_count(glbPtr) >>> 0;
      const materials: ParsedGlbMaterial[] = [];
      const f32Out = this.scratchPtr;
      const i32Out = this.scratchPtr + 160;
      for (let i = 0; i < matCount; i++) {
        this.exports.glb_material_copy_f32(glbPtr, i, f32Out);
        this.exports.glb_material_copy_i32(glbPtr, i, i32Out);
        const f = this.guard.sliceF32(f32Out, 36);
        const im = this.guard.i32.subarray(i32Out >>> 2, (i32Out >>> 2) + 8);
        materials.push({
          baseColor: [f[0], f[1], f[2], f[3]],
          metallic: f[4],
          roughness: f[5],
          emissive: [f[6], f[7], f[8]],
          alphaCutoff: f[9],
          occlusionStrength: f[10],
          doubleSided: f[11] > 0.5,
          emissiveStrength: f[12],
          ior: f[13],
          clearcoat: f[14],
          clearcoatRoughness: f[15],
          sheenColor: [f[16], f[17], f[18]],
          sheenRoughness: f[19],
          specularColor: [f[20], f[21], f[22]],
          specularFactor: f[23],
          iridescence: f[24],
          iridescenceIor: f[25],
          iridescenceThickness: f[26],
          anisotropy: f[27],
          anisotropyRotation: f[28],
          transmission: f[29],
          thicknessFactor: f[30],
          attenuationDistance: f[31] > 0 ? f[31] : Infinity,
          attenuationColor: [f[32], f[33], f[34]],
          dispersion: f[35],
          baseColorImage: im[0],
          normalImage: im[1],
          metallicRoughnessImage: im[2],
          occlusionImage: im[3],
          emissiveImage: im[4],
          alphaMode: im[5],
          occlusionTexCoord: im[6],
          unlit: im[7] !== 0,
        });
      }

      const imgCount = this.exports.glb_image_count(glbPtr) >>> 0;
      const images: ParsedGlbImage[] = [];
      for (let i = 0; i < imgCount; i++) {
        const dPtr = this.exports.glb_image_data_ptr(glbPtr, i) >>> 0;
        const dLen = this.exports.glb_image_data_len(glbPtr, i) >>> 0;
        const mPtr = this.exports.glb_image_mime_ptr(glbPtr, i) >>> 0;
        const mLen = this.exports.glb_image_mime_len(glbPtr, i) >>> 0;
        const copy = new Uint8Array(new ArrayBuffer(dLen));
        copy.set(this.guard.u8.subarray(dPtr, dPtr + dLen));
        const mimeType = decoder.decode(this.guard.u8.subarray(mPtr, mPtr + mLen));
        images.push({ data: copy, mimeType });
      }

      const nodeCount = this.exports.glb_node_count(glbPtr) >>> 0;
      const nodes: ParsedGlbNode[] = [];
      for (let i = 0; i < nodeCount; i++) {
        this.exports.glb_node_copy_meta(glbPtr, i, i32Out, f32Out);
        const ni = this.guard.i32.subarray(i32Out >>> 2, (i32Out >>> 2) + 6);
        const nf = this.guard.sliceF32(f32Out, 10);
        const worldDet = this.exports.glb_node_world_det(glbPtr, i);
        nodes.push({
          parent: ni[0],
          primitiveStart: ni[1],
          primitiveCount: ni[2],
          skinIndex: ni[3],
          lightIndex: ni[4],
          cameraIndex: ni[5],
          translation: [nf[0], nf[1], nf[2]],
          rotation: [nf[3], nf[4], nf[5], nf[6]],
          scale: [nf[7], nf[8], nf[9]],
          worldDeterminant: worldDet,
          negativeScale: worldDet < 0,
        });
      }

      const lightCount = this.exports.glb_light_count(glbPtr) >>> 0;
      const lights: ParsedGlbLight[] = [];
      for (let i = 0; i < lightCount; i++) {
        this.exports.glb_light_copy_f32(glbPtr, i, f32Out);
        const lf = this.guard.sliceF32(f32Out, 8);
        const kindCode = Math.round(lf[0]);
        const kind: ParsedGlbLight['kind'] =
          kindCode === 0 ? 'directional' : kindCode === 2 ? 'spot' : 'point';
        lights.push({
          kind,
          color: [lf[1], lf[2], lf[3]],
          intensity: lf[4],
          range: lf[5],
          innerConeAngle: lf[6],
          outerConeAngle: lf[7],
        });
      }

      const camCount = this.exports.glb_camera_count(glbPtr) >>> 0;
      const cameras: ParsedGlbCamera[] = [];
      for (let i = 0; i < camCount; i++) {
        this.exports.glb_camera_copy_f32(glbPtr, i, f32Out);
        const cf = this.guard.sliceF32(f32Out, 5);
        const nPtr = this.exports.glb_camera_name_ptr(glbPtr, i) >>> 0;
        const nLen = this.exports.glb_camera_name_len(glbPtr, i) >>> 0;
        const name =
          nLen > 0 ? decoder.decode(this.guard.u8.subarray(nPtr, nPtr + nLen)) : `camera_${i}`;
        const isOrtho = Math.round(cf[0]) === 1;
        cameras.push({
          name,
          type: isOrtho ? 'orthographic' : 'perspective',
          yfov: cf[1],
          fovDeg: isOrtho ? 45 : (cf[1] * 180) / Math.PI,
          aspectRatio: isOrtho ? 0 : cf[2],
          xmag: isOrtho ? cf[2] : 0,
          ymag: isOrtho ? cf[1] : 0,
          znear: cf[3],
          zfar: cf[4],
        });
      }

      // Transfer animations directly into Rust AnimationSystem inside WASM
      const animCount = this.exports.glb_animation_count(glbPtr) >>> 0;
      const animations: ParsedGlbAnimation[] = [];
      if (animCount > 0) {
        const clipIds = new Uint32Array(animCount);
        if (registerAnimationsAndSkins) {
          const outPtr = this.exports.bary_alloc(animCount * 4);
          try {
            this.exports.glb_register_animations(glbPtr, this.animPtr, outPtr);
            clipIds.set(this.guard.sliceU32(outPtr, animCount));
          } finally {
            this.exports.bary_dealloc(outPtr, animCount * 4);
          }
        }
        for (let i = 0; i < animCount; i++) {
          const nPtr = this.exports.glb_animation_name_ptr(glbPtr, i) >>> 0;
          const nLen = this.exports.glb_animation_name_len(glbPtr, i) >>> 0;
          const name = decoder.decode(this.guard.u8.subarray(nPtr, nPtr + nLen));
          const duration = this.exports.glb_animation_duration(glbPtr, i);
          animations.push({ clipId: clipIds[i], name, duration });
        }
      }

      // Transfer skins (`inverseBindMatrices`) directly into Rust AnimationSystem inside WASM
      const skinCount = this.exports.glb_skin_count(glbPtr) >>> 0;
      const skins: ParsedGlbSkin[] = [];
      if (skinCount > 0) {
        const defIds = new Uint32Array(skinCount);
        if (registerAnimationsAndSkins) {
          const outPtr = this.exports.bary_alloc(skinCount * 4);
          try {
            this.exports.glb_register_skins(glbPtr, this.animPtr, outPtr);
            defIds.set(this.guard.sliceU32(outPtr, skinCount));
          } finally {
            this.exports.bary_dealloc(outPtr, skinCount * 4);
          }
        }
        for (let i = 0; i < skinCount; i++) {
          const jPtr = this.exports.glb_skin_joints_ptr(glbPtr, i) >>> 0;
          const jLen = this.exports.glb_skin_joints_len(glbPtr, i) >>> 0;
          skins.push({
            defId: defIds[i],
            joints: new Uint32Array(this.guard.sliceU32(jPtr, jLen)),
          });
        }
      }

      return { primitives, materials, images, nodes, animations, skins, lights, cameras };
    } finally {
      this.exports.glb_free(glbPtr);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.scratchPtr !== 0) {
      this.exports.bary_dealloc(this.scratchPtr, this.scratchBytes);
    }
    if (this.physicsPtr !== 0) {
      this.exports.physics_destroy(this.physicsPtr);
      this.physicsPtr = 0;
    }
    if (this.animPtr !== 0) {
      this.exports.anim_destroy(this.animPtr);
      this.animPtr = 0;
    }
    if (this.ptr !== 0) {
      this.exports.world_destroy(this.ptr);
      this.ptr = 0;
    }
  }
}
