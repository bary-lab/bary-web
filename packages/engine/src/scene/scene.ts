import type { GeometryData } from '../geometry/primitives.js';
import { quatFromEulerYXZ, type QuatTuple, type Vec3Tuple } from '../math/types.js';
import type { WebGPURenderer } from '../renderer/pipeline.js';
import { BATCH_NONE, type WasmWorld, type WorldZeroCopyViews } from '../wasm/kernel.js';
import { PerspectiveCamera, type CameraOptions } from './camera.js';
import { EntityHandle } from './entity.js';
import {
  GLBAsset,
  loadGLBAssetIntoScene,
  loadGLBIntoScene,
  type LoadGLBOptions,
  type LoadedGLBResult,
} from './gltf.js';
import { LightRig } from './lights.js';
import { MaterialTable, type PBRMaterialDescriptor } from './material.js';

export interface SpawnOptions {
  /** Pre-registered mesh ID from `scene.registerGeometry()`. */
  meshId?: number;
  /** Convenience geometry data (auto-registered & cached by reference). */
  geometry?: GeometryData;
  /** Pre-registered material ID from `scene.registerMaterial()`. */
  materialId?: number;
  /** Convenience inline PBR material descriptor. */
  material?: PBRMaterialDescriptor;
  position?: Vec3Tuple;
  rotation?: QuatTuple;
  euler?: Vec3Tuple;
  scale?: Vec3Tuple | number;
  parent?: EntityHandle;
  castShadow?: boolean;
  visible?: boolean;
  /** Route entity into GPU skeletal-skinned pipeline (requires `mesh.skinned === true` and `world.setSkinOffset`). */
  skinned?: boolean;
  name?: string;
}

export interface SpawnGroupOptions {
  position?: Vec3Tuple;
  rotation?: QuatTuple;
  euler?: Vec3Tuple;
  scale?: Vec3Tuple | number;
  parent?: EntityHandle;
  name?: string;
}

export interface SceneRaycastHit {
  entity: EntityHandle;
  entityId: number;
  distance: number;
  point: Vec3Tuple;
}

export class Scene {
  readonly world: WasmWorld;
  readonly renderer: WebGPURenderer;
  readonly camera: PerspectiveCamera;
  readonly materials: MaterialTable;
  readonly lights: LightRig;

  private readonly geoCache = new WeakMap<GeometryData, number>();
  private readonly entityRegistry = new Map<number, EntityHandle>();

  constructor(world: WasmWorld, renderer: WebGPURenderer, cameraOptions?: CameraOptions) {
    this.world = world;
    this.renderer = renderer;
    this.camera = new PerspectiveCamera(cameraOptions);
    this.materials = new MaterialTable();
    this.lights = new LightRig();
  }

  get entityCount(): number {
    return this.world.activeCount;
  }

  registerGeometry(geo: GeometryData): number {
    const cached = this.geoCache.get(geo);
    if (cached !== undefined) return cached;
    const rec = this.renderer.registerGeometry(geo);
    this.geoCache.set(geo, rec.id);
    return rec.id;
  }

  registerMaterial(desc: PBRMaterialDescriptor): number {
    return this.materials.register(desc);
  }

  updateMaterial(materialId: number, desc: Partial<PBRMaterialDescriptor>): void {
    this.materials.update(materialId, desc);
  }

  spawnGroup(options: SpawnGroupOptions = {}): EntityHandle {
    const id = this.world.spawn(BATCH_NONE, 0, 0);
    const handle = new EntityHandle(this.world, id, options.name);
    this.entityRegistry.set(id, handle);

    if (options.position) handle.setPosition(options.position[0], options.position[1], options.position[2]);
    if (options.rotation) {
      handle.setRotation(options.rotation[0], options.rotation[1], options.rotation[2], options.rotation[3]);
    } else if (options.euler) {
      const q = quatFromEulerYXZ(options.euler[0], options.euler[1], options.euler[2]);
      handle.setRotation(q[0], q[1], q[2], q[3]);
    }
    if (options.scale !== undefined) {
      if (typeof options.scale === 'number') handle.setScale(options.scale);
      else handle.setScale(options.scale[0], options.scale[1], options.scale[2]);
    }
    if (options.parent) handle.setParent(options.parent);
    return handle;
  }

  spawn(options: SpawnOptions): EntityHandle {
    const meshId =
      options.meshId !== undefined
        ? options.meshId
        : options.geometry
          ? this.registerGeometry(options.geometry)
          : -1;
    if (meshId < 0 || meshId >= this.renderer.meshes.length) {
      throw new Error('scene.spawn() requires a valid `geometry` or registered `meshId`.');
    }

    const materialId =
      options.materialId !== undefined
        ? options.materialId
        : options.material
          ? this.registerMaterial(options.material)
          : 0;

    const mesh = this.renderer.meshes[meshId];
    const texGroup = this.materials.textureGroupOf(materialId);
    const alphaMode = this.materials.alphaModeOf(materialId);
    const doubleSided = this.materials.isDoubleSided(materialId);
    const skinned = Boolean(options.skinned && mesh.skinned);
    const batchId = this.renderer.getOrCreateBatch(meshId, texGroup, alphaMode, doubleSided, skinned);
    const bounds = mesh.bounds;

    const id = this.world.spawn(batchId, materialId, bounds[3]);
    if (bounds[0] !== 0 || bounds[1] !== 0 || bounds[2] !== 0) {
      this.world.setLocalBounds(id, bounds[0], bounds[1], bounds[2], bounds[3]);
    }

    const handle = new EntityHandle(this.world, id, options.name);
    this.entityRegistry.set(id, handle);

    if (options.position) handle.setPosition(options.position[0], options.position[1], options.position[2]);
    if (options.rotation) {
      handle.setRotation(options.rotation[0], options.rotation[1], options.rotation[2], options.rotation[3]);
    } else if (options.euler) {
      const q = quatFromEulerYXZ(options.euler[0], options.euler[1], options.euler[2]);
      handle.setRotation(q[0], q[1], q[2], q[3]);
    }
    if (options.scale !== undefined) {
      if (typeof options.scale === 'number') handle.setScale(options.scale);
      else handle.setScale(options.scale[0], options.scale[1], options.scale[2]);
    }
    if (options.castShadow !== undefined) handle.setCastShadow(options.castShadow);
    if (options.visible !== undefined) handle.setVisible(options.visible);
    if (options.parent) handle.setParent(options.parent);
    return handle;
  }

  /**
   * High-throughput batch spawner for 10k-100k+ dynamic entities in a single WASM call.
   * Returns raw `Uint32Array` of `EntityId`s without allocating JS wrapper objects.
   */
  spawnBatch(
    count: number,
    options: {
      geometry?: GeometryData;
      meshId?: number;
      materialIds?: number[];
      materialId?: number;
      castShadow?: boolean;
    },
  ): Uint32Array {
    const meshId =
      options.meshId !== undefined
        ? options.meshId
        : options.geometry
          ? this.registerGeometry(options.geometry)
          : -1;
    if (meshId < 0 || meshId >= this.renderer.meshes.length) {
      throw new Error('scene.spawnBatch() requires a valid `geometry` or `meshId`.');
    }
    const baseMatId = options.materialId ?? options.materialIds?.[0] ?? 0;
    const texGroup = this.materials.textureGroupOf(baseMatId);
    const alphaMode = this.materials.alphaModeOf(baseMatId);
    const doubleSided = this.materials.isDoubleSided(baseMatId);
    const batchId = this.renderer.getOrCreateBatch(meshId, texGroup, alphaMode, doubleSided, false);
    const radius = this.renderer.meshes[meshId].bounds[3];

    const ids = this.world.spawnBatch(count, batchId, baseMatId, radius);
    if (options.materialIds && options.materialIds.length > 1) {
      const mList = options.materialIds;
      const mLen = mList.length;
      for (let i = 0; i < ids.length; i++) {
        this.world.setMaterial(ids[i], mList[i % mLen]);
      }
    }
    if (options.castShadow === false) {
      for (let i = 0; i < ids.length; i++) {
        this.world.setCastShadow(ids[i], false);
      }
    }
    return ids;
  }

  /** Returns zero-copy `Float32Array`/`Uint32Array` views directly into WASM linear memory. */
  views(): WorldZeroCopyViews {
    return this.world.views();
  }

  markAllDirty(): void {
    this.world.markAllDirty();
  }

  /** Built-in SIMD-friendly Rust orbital galaxy swarm update kernel (zero JS GC). */
  stepOrbitalSwarm(startSlot: number, count: number, timeSec: number, dtSec: number): void {
    this.world.stepOrbitalSwarm(startSlot, count, timeSec, dtSec);
  }

  /** Built-in SIMD-friendly Rust 3D wave grid update kernel (zero JS GC). */
  stepWaveGrid(startSlot: number, count: number, timeSec: number): void {
    this.world.stepWaveGrid(startSlot, count, timeSec);
  }

  /**
   * Loads a binary glTF 2.0 (`.glb`) asset once into a reusable `GLBAsset` template
   * that can be instantiated multiple times with shared GPU buffers, textures, and batching.
   */
  loadGLBAsset(source: string | URL | ArrayBuffer | Uint8Array): Promise<GLBAsset> {
    return loadGLBAssetIntoScene(this, source);
  }

  /** Loads and immediately spawns one instance of a binary glTF 2.0 (`.glb`) asset. */
  loadGLB(
    source: string | URL | ArrayBuffer | Uint8Array,
    options?: LoadGLBOptions,
  ): Promise<LoadedGLBResult> {
    return loadGLBIntoScene(this, source, options);
  }

  /**
   * Projects canvas client coordinates `(clientX, clientY)` through the active camera
   * and raycasts against all visible entities inside the Rust WASM world.
   */
  raycastCanvas(canvas: HTMLCanvasElement, clientX: number, clientY: number): SceneRaycastHit | null {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    return this.raycastNDC(ndcX, ndcY);
  }

  raycastNDC(ndcX: number, ndcY: number): SceneRaycastHit | null {
    this.camera.updateMatrices();
    const ray = this.camera.screenPointToRay(ndcX, ndcY);
    const hit = this.world.raycast(ray.origin, ray.direction);
    if (!hit) return null;
    const handle = this.entityRegistry.get(hit.entityId) ?? new EntityHandle(this.world, hit.entityId);
    return {
      entity: handle,
      entityId: hit.entityId,
      distance: hit.distance,
      point: hit.point,
    };
  }
}
