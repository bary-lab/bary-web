import { FerrumAssetError, FerrumError } from '../errors.js';
import type { BoundingSphereTuple, ColorRGB, ColorRGBA, QuatTuple, Vec3Tuple } from '../math/types.js';

export const ENTITY_NONE = 0xffff_ffff;
export const BATCH_NONE = 0xffff_ffff;
export const CHUNK_SIZE = 256;

export interface FerrumWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  ferrum_alloc(len: number): number;
  ferrum_dealloc(ptr: number, len: number): void;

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
  world_set_position(ptr: number, entityId: number, x: number, y: number, z: number): number;
  world_set_rotation(ptr: number, entityId: number, x: number, y: number, z: number, w: number): number;
  world_rotate_euler_delta(ptr: number, entityId: number, dyaw: number, dpitch: number, droll: number): number;
  world_set_scale(ptr: number, entityId: number, x: number, y: number, z: number): number;
  world_set_local_bounds(ptr: number, entityId: number, cx: number, cy: number, cz: number, r: number): number;
  world_set_material(ptr: number, entityId: number, materialId: number): number;
  world_set_batch(ptr: number, entityId: number, batchId: number): number;
  world_set_visible(ptr: number, entityId: number, visible: number): number;
  world_set_cast_shadow(ptr: number, entityId: number, cast: number): number;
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

  world_raycast(
    ptr: number,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    outF32Ptr: number,
  ): number;

  glb_parse(dataPtr: number, dataLen: number): number;
  glb_free(ptr: number): void;
  glb_primitive_count(ptr: number): number;
  glb_primitive_vertices_ptr(ptr: number, idx: number): number;
  glb_primitive_vertices_len(ptr: number, idx: number): number;
  glb_primitive_indices_ptr(ptr: number, idx: number): number;
  glb_primitive_indices_len(ptr: number, idx: number): number;
  glb_primitive_bounds_ptr(ptr: number, idx: number): number;
  glb_primitive_material_index(ptr: number, idx: number): number;
  glb_material_count(ptr: number): number;
  glb_material_copy_f32(ptr: number, idx: number, outPtr: number): void;
  glb_material_copy_images(ptr: number, idx: number, outPtr: number): void;
  glb_image_count(ptr: number): number;
  glb_image_data_ptr(ptr: number, idx: number): number;
  glb_image_data_len(ptr: number, idx: number): number;
  glb_image_mime_ptr(ptr: number, idx: number): number;
  glb_image_mime_len(ptr: number, idx: number): number;
  glb_node_count(ptr: number): number;
  glb_node_copy_meta(ptr: number, idx: number, outI32Ptr: number, outF32Ptr: number): void;
}

export interface RaycastResult {
  entityId: number;
  distance: number;
  point: Vec3Tuple;
}

export interface ParsedGlbPrimitive {
  vertices: Float32Array;
  indices: Uint32Array;
  bounds: BoundingSphereTuple;
  materialIndex: number;
}

export interface ParsedGlbMaterial {
  baseColor: ColorRGBA;
  metallic: number;
  roughness: number;
  emissive: ColorRGB;
  baseColorImage: number;
  normalImage: number;
  metallicRoughnessImage: number;
}

export interface ParsedGlbImage {
  data: Uint8Array<ArrayBuffer>;
  mimeType: string;
}

export interface ParsedGlbNode {
  parent: number;
  primitiveStart: number;
  primitiveCount: number;
  translation: Vec3Tuple;
  rotation: QuatTuple;
  scale: Vec3Tuple;
}

export interface ParsedGlbAsset {
  primitives: ParsedGlbPrimitive[];
  materials: ParsedGlbMaterial[];
  images: ParsedGlbImage[];
  nodes: ParsedGlbNode[];
}

export interface WorldZeroCopyViews {
  /** Stride 4 floats per slot: `[x, y, z, 0]`. Call `markAllDirty()` or `markSlotDirty(slot)` after mutating. */
  positions: Float32Array;
  /** Stride 4 floats per slot: `[qx, qy, qz, qw]`. */
  rotations: Float32Array;
  /** Stride 4 floats per slot: `[sx, sy, sz, 1]`. */
  scales: Float32Array;
  /** Stride 16 floats per slot: column-major GPU `mat4x4f`. Read-only snapshot of current frame. */
  worldMatrices: Float32Array;
  /** Stride 4 floats per slot: `[cx, cy, cz, radius]`. */
  worldBounds: Float32Array;
  /** Stride 4 u32 per slot: `[batchId, materialId, flags, entityId]`. */
  instanceMeta: Uint32Array;
}

/**
 * Guards zero-copy TypedArray views against `WebAssembly.Memory.grow()` buffer detachment.
 * Every access automatically refreshes views whenever `memory.buffer` identity changes.
 */
export class WasmMemoryGuard {
  private lastBuffer: ArrayBuffer;
  private u8View: Uint8Array;
  private f32View: Float32Array;
  private u32View: Uint32Array;
  private i32View: Int32Array;

  constructor(private readonly memory: WebAssembly.Memory) {
    this.lastBuffer = memory.buffer;
    this.u8View = new Uint8Array(this.lastBuffer);
    this.f32View = new Float32Array(this.lastBuffer);
    this.u32View = new Uint32Array(this.lastBuffer);
    this.i32View = new Int32Array(this.lastBuffer);
  }

  private sync(): void {
    const buf = this.memory.buffer;
    if (buf !== this.lastBuffer) {
      this.lastBuffer = buf;
      this.u8View = new Uint8Array(buf);
      this.f32View = new Float32Array(buf);
      this.u32View = new Uint32Array(buf);
      this.i32View = new Int32Array(buf);
    }
  }

  get buffer(): ArrayBuffer {
    this.sync();
    return this.lastBuffer;
  }

  get u8(): Uint8Array {
    this.sync();
    return this.u8View;
  }

  get f32(): Float32Array {
    this.sync();
    return this.f32View;
  }

  get u32(): Uint32Array {
    this.sync();
    return this.u32View;
  }

  get i32(): Int32Array {
    this.sync();
    return this.i32View;
  }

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
}

export class WasmWorld {
  readonly exports: FerrumWasmExports;
  readonly guard: WasmMemoryGuard;
  private ptr: number;
  private readonly scratchPtr: number;
  private readonly scratchBytes = 128;
  private disposed = false;

  constructor(module: WebAssembly.Module, initialCapacity = 1024) {
    const instance = new WebAssembly.Instance(module, {});
    this.exports = instance.exports as FerrumWasmExports;
    this.guard = new WasmMemoryGuard(this.exports.memory);
    this.ptr = this.exports.world_create(initialCapacity);
    this.scratchPtr = this.exports.ferrum_alloc(this.scratchBytes);
  }

  private assertAlive(): void {
    if (this.disposed || this.ptr === 0) {
      throw new FerrumError('INVALID_STATE', 'WasmWorld has been disposed.');
    }
  }

  get activeCount(): number {
    this.assertAlive();
    return this.exports.world_active_count(this.ptr) >>> 0;
  }

  get maxSlot(): number {
    this.assertAlive();
    return this.exports.world_max_slot(this.ptr) >>> 0;
  }

  get capacity(): number {
    this.assertAlive();
    return this.exports.world_capacity(this.ptr) >>> 0;
  }

  get dirtyChunkCount(): number {
    this.assertAlive();
    return this.exports.world_dirty_chunk_count(this.ptr) >>> 0;
  }

  get metaDirty(): boolean {
    this.assertAlive();
    return this.exports.world_meta_dirty(this.ptr) !== 0;
  }

  clearMetaDirty(): void {
    this.assertAlive();
    this.exports.world_clear_meta_dirty(this.ptr);
  }

  spawn(batchId: number, materialId: number, localRadius = 1.0): number {
    this.assertAlive();
    return this.exports.world_spawn(this.ptr, batchId >>> 0, materialId >>> 0, localRadius) >>> 0;
  }

  spawnBatch(count: number, batchId: number, materialId: number, localRadius = 1.0): Uint32Array {
    this.assertAlive();
    if (count <= 0) return new Uint32Array(0);
    const bytes = count * 4;
    const outPtr = this.exports.ferrum_alloc(bytes);
    try {
      const spawned = this.exports.world_spawn_batch(
        this.ptr,
        count >>> 0,
        batchId >>> 0,
        materialId >>> 0,
        localRadius,
        outPtr,
      ) >>> 0;
      const view = this.guard.sliceU32(outPtr, spawned);
      return new Uint32Array(view);
    } finally {
      this.exports.ferrum_dealloc(outPtr, bytes);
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

  setParent(childId: number, parentId: number): boolean {
    this.assertAlive();
    return this.exports.world_set_parent(this.ptr, childId >>> 0, parentId >>> 0) !== 0;
  }

  markSlotDirty(slot: number): void {
    this.assertAlive();
    this.exports.world_mark_slot_dirty(this.ptr, slot >>> 0);
  }

  markAllDirty(): void {
    this.assertAlive();
    this.exports.world_mark_all_dirty(this.ptr);
  }

  clearDirtyChunks(): void {
    this.assertAlive();
    this.exports.world_clear_dirty_chunks(this.ptr);
  }

  step(): number {
    this.assertAlive();
    return this.exports.world_step(this.ptr) >>> 0;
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

  raycast(origin: Vec3Tuple, direction: Vec3Tuple): RaycastResult | null {
    this.assertAlive();
    const hitId = this.exports.world_raycast(
      this.ptr,
      origin[0], origin[1], origin[2],
      direction[0], direction[1], direction[2],
      this.scratchPtr,
    ) >>> 0;
    if (hitId === ENTITY_NONE) return null;
    const out = this.guard.sliceF32(this.scratchPtr, 4);
    return {
      entityId: hitId,
      distance: out[0],
      point: [out[1], out[2], out[3]],
    };
  }

  parseGLB(bytes: Uint8Array): ParsedGlbAsset {
    this.assertAlive();
    if (bytes.byteLength < 20) {
      throw new FerrumAssetError('GLB_PARSE_FAILED', 'GLB buffer is smaller than 20-byte header.');
    }
    const inPtr = this.exports.ferrum_alloc(bytes.byteLength);
    let glbPtr = 0;
    try {
      this.guard.u8.set(bytes, inPtr);
      glbPtr = this.exports.glb_parse(inPtr, bytes.byteLength) >>> 0;
    } finally {
      this.exports.ferrum_dealloc(inPtr, bytes.byteLength);
    }

    if (glbPtr === 0) {
      throw new FerrumAssetError('GLB_PARSE_FAILED', 'Failed to parse binary GLB 2.0 payload.');
    }

    try {
      const primCount = this.exports.glb_primitive_count(glbPtr) >>> 0;
      const primitives: ParsedGlbPrimitive[] = [];
      for (let i = 0; i < primCount; i++) {
        const vPtr = this.exports.glb_primitive_vertices_ptr(glbPtr, i) >>> 0;
        const vLen = this.exports.glb_primitive_vertices_len(glbPtr, i) >>> 0;
        const iPtr = this.exports.glb_primitive_indices_ptr(glbPtr, i) >>> 0;
        const iLen = this.exports.glb_primitive_indices_len(glbPtr, i) >>> 0;
        const bPtr = this.exports.glb_primitive_bounds_ptr(glbPtr, i) >>> 0;
        const matIdx = this.exports.glb_primitive_material_index(glbPtr, i) | 0;

        const bView = this.guard.sliceF32(bPtr, 4);
        primitives.push({
          vertices: new Float32Array(this.guard.sliceF32(vPtr, vLen)),
          indices: new Uint32Array(this.guard.sliceU32(iPtr, iLen)),
          bounds: [bView[0], bView[1], bView[2], bView[3]],
          materialIndex: matIdx,
        });
      }

      const matCount = this.exports.glb_material_count(glbPtr) >>> 0;
      const materials: ParsedGlbMaterial[] = [];
      const f32Out = this.scratchPtr;
      const i32Out = this.scratchPtr + 64;
      for (let i = 0; i < matCount; i++) {
        this.exports.glb_material_copy_f32(glbPtr, i, f32Out);
        this.exports.glb_material_copy_images(glbPtr, i, i32Out);
        const f = this.guard.sliceF32(f32Out, 9);
        const im = this.guard.i32.subarray(i32Out >>> 2, (i32Out >>> 2) + 3);
        materials.push({
          baseColor: [f[0], f[1], f[2], f[3]],
          metallic: f[4],
          roughness: f[5],
          emissive: [f[6], f[7], f[8]],
          baseColorImage: im[0],
          normalImage: im[1],
          metallicRoughnessImage: im[2],
        });
      }

      const imgCount = this.exports.glb_image_count(glbPtr) >>> 0;
      const images: ParsedGlbImage[] = [];
      const decoder = new TextDecoder();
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
        const ni = this.guard.i32.subarray(i32Out >>> 2, (i32Out >>> 2) + 3);
        const nf = this.guard.sliceF32(f32Out, 10);
        nodes.push({
          parent: ni[0],
          primitiveStart: ni[1],
          primitiveCount: ni[2],
          translation: [nf[0], nf[1], nf[2]],
          rotation: [nf[3], nf[4], nf[5], nf[6]],
          scale: [nf[7], nf[8], nf[9]],
        });
      }

      return { primitives, materials, images, nodes };
    } finally {
      this.exports.glb_free(glbPtr);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.scratchPtr !== 0) {
      this.exports.ferrum_dealloc(this.scratchPtr, this.scratchBytes);
    }
    if (this.ptr !== 0) {
      this.exports.world_destroy(this.ptr);
      this.ptr = 0;
    }
  }
}
