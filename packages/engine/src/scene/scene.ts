import type { GPUParticleOptions, GPUParticleSystem } from '../compute/gpuParticles.js';
import type { GeometryData } from '../geometry/primitives.js';
import { quatFromEulerYXZ, type QuatTuple, type Vec3Tuple } from '../math/types.js';
import type { DecodedHDRImage, ParseHDROptions } from '../renderer/hdr.js';
import type { SetEnvironmentHDROptions } from '../renderer/ibl.js';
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
import { computeNishitaSunLight, LightRig, type NishitaSunLightResult } from './lights.js';
import { MaterialTable, type PBRMaterialDescriptor } from './material.js';

export type SceneMoodPreset = 'day' | 'sunset' | 'tokyo-night' | 'studio';

export interface SpawnOptions {
  meshId?: number;
  geometry?: GeometryData;
  materialId?: number;
  material?: PBRMaterialDescriptor;
  position?: Vec3Tuple;
  rotation?: QuatTuple;
  euler?: Vec3Tuple;
  scale?: Vec3Tuple | number;
  parent?: EntityHandle;
  castShadow?: boolean;
  visible?: boolean;
  skinned?: boolean;
  /** Override winding parity for mirrored/negative-scale geometry (auto-detected from `scale` & parent if omitted). */
  negativeScale?: boolean;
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

export interface SwarmHandle {
  readonly count: number;
  readonly entityIds: Uint32Array;
  stepOrbital(timeSec: number, dtSec: number): void;
  stepWave(timeSec: number): void;
  dispose(): void;
}

export interface RigidBodyOptions {
  position: Vec3Tuple;
  velocity?: Vec3Tuple;
  radius?: number;
  mass?: number;
  restitution?: number;
}

export interface ScenePhysicsAPI {
  readonly bodyCount: number;
  setBounds(floorY: number, arenaHalfExtent: number): void;
  setGravity(gx: number, gy: number, gz: number): void;
  addBody(entity: EntityHandle | number, options: RigidBodyOptions): number;
  explode(center: Vec3Tuple, radius?: number, strength?: number): void;
  vortex(center: Vec3Tuple, strength: number, dtSec: number): void;
  clear(): void;
}

export interface SceneRaycastHit {
  entity: EntityHandle;
  entityId: number;
  distance: number;
  point: Vec3Tuple;
  /** World-space geometric surface normal facing the ray at the hit point. */
  normal: Vec3Tuple;
  /** Zero-based triangle index when resolved by exact SAH-BVH2, or `-1` for sphere fallback. */
  triangleIndex: number;
}

export class Scene {
  readonly world: WasmWorld;
  readonly camera: PerspectiveCamera;
  readonly materials: MaterialTable;
  readonly lights: LightRig;
  readonly physics: ScenePhysicsAPI;

  private _renderer: WebGPURenderer;
  private readonly geoCache = new WeakMap<GeometryData, number>();
  private readonly entityRegistry = new Map<number, EntityHandle>();

  constructor(world: WasmWorld, renderer: WebGPURenderer, cameraOptions?: CameraOptions) {
    this.world = world;
    this._renderer = renderer;
    this.camera = new PerspectiveCamera(cameraOptions);
    this.materials = new MaterialTable();
    this.lights = new LightRig();

    this.physics = {
      get bodyCount() {
        return world.physicsBodyCount;
      },
      setBounds: (floorY, arenaHalfExtent) => world.setPhysicsBounds(floorY, arenaHalfExtent),
      setGravity: (gx, gy, gz) => world.setPhysicsGravity(gx, gy, gz),
      addBody: (entity, opts) => {
        const id = typeof entity === 'number' ? entity : entity.id;
        return world.addPhysicsBody(
          id,
          opts.position,
          opts.velocity ?? [0, 0, 0],
          opts.radius ?? 0.5,
          opts.mass ?? 1.0,
          opts.restitution ?? 0.52,
        );
      },
      explode: (center, radius = 14, strength = 26) => world.applyPhysicsExplosion(center, radius, strength),
      vortex: (center, strength, dtSec) => world.applyPhysicsVortex(center, strength, dtSec),
      clear: () => world.clearPhysics(),
    };
  }

  get renderer(): WebGPURenderer {
    return this._renderer;
  }

  /** @internal Updates renderer reference after automatic `device.lost` recovery. */
  _setRenderer(renderer: WebGPURenderer): void {
    this._renderer = renderer;
  }

  get entityCount(): number {
    return this.world.activeCount;
  }

  /**
   * One-line cinematic atmosphere preset switching sun lighting, sky gradient,
   * wet-asphalt SSR reflections, volumetric god rays, neon glow, SSAO, and HDR Bloom.
   */
  setMood(preset: SceneMoodPreset): this {
    const r = this.renderer;
    if (preset === 'day') {
      r.backdropMode = 'studio';
      r.skyHorizon = [0.56, 0.82, 0.78];
      r.skyZenith = [0.36, 0.62, 0.68];
      r.exposure = 1.15;
      r.iblIntensity = 1.12;
      r.wetness = 0.0;
      r.nightGlow = 0.0;
      r.fogDensity = 0.0;
      r.ssrEnabled = false;
      r.godRaysEnabled = false;
      r.bloomEnabled = true;
      r.bloomThreshold = 1.05;
      r.bloomIntensity = 0.26;
      r.ssaoEnabled = true;
      r.ssaoIntensity = 0.58;
      r.saturation = 1.05;
      r.vignette = 0.12;
      this.lights.setDirectionalLight({
        direction: [-0.46, -0.72, -0.52],
        color: [1.0, 0.95, 0.86],
        intensity: 2.95,
        castShadow: true,
      });
      this.lights.setHemisphereLight({
        skyColor: [0.64, 0.80, 0.86],
        groundColor: [0.28, 0.24, 0.21],
        intensity: 0.78,
      });
    } else if (preset === 'sunset') {
      r.backdropMode = 'sky';
      r.skyHorizon = [0.95, 0.42, 0.22];
      r.skyZenith = [0.14, 0.20, 0.42];
      r.exposure = 1.04;
      r.iblIntensity = 0.74;
      r.wetness = 0.48;
      r.nightGlow = 0.18;
      r.fogColor = [0.42, 0.23, 0.18];
      r.fogDensity = 0.015;
      r.ssrEnabled = true;
      r.ssrIntensity = 0.92;
      r.godRaysEnabled = true;
      r.godRaysIntensity = 0.48;
      r.sunShaftColor = [1.15, 0.62, 0.28];
      r.bloomEnabled = true;
      r.bloomThreshold = 1.15;
      r.bloomIntensity = 0.28;
      r.ssaoEnabled = true;
      r.ssaoIntensity = 0.66;
      r.saturation = 1.12;
      r.vignette = 0.22;
      this.lights.setDirectionalLight({
        direction: [0.58, -0.34, 0.72],
        color: [1.0, 0.64, 0.30],
        intensity: 2.75,
        castShadow: true,
      });
      this.lights.setHemisphereLight({
        skyColor: [0.46, 0.34, 0.52],
        groundColor: [0.18, 0.11, 0.09],
        intensity: 0.62,
      });
    } else if (preset === 'tokyo-night') {
      r.backdropMode = 'sky';
      r.skyHorizon = [0.065, 0.088, 0.20];
      r.skyZenith = [0.010, 0.016, 0.048];
      r.exposure = 1.06;
      r.iblIntensity = 0.24;
      r.wetness = 0.96;
      r.nightGlow = 0.72;
      r.fogColor = [0.028, 0.042, 0.095];
      r.fogDensity = 0.018;
      r.ssrEnabled = true;
      r.ssrIntensity = 1.35;
      r.godRaysEnabled = false;
      r.bloomEnabled = true;
      r.bloomThreshold = 1.18;
      r.bloomIntensity = 0.36;
      r.ssaoEnabled = true;
      r.ssaoIntensity = 0.74;
      r.saturation = 1.16;
      r.vignette = 0.26;
      this.lights.setDirectionalLight({
        direction: [-0.42, -0.78, -0.46],
        color: [0.42, 0.58, 1.0],
        intensity: 0.72,
        castShadow: true,
      });
      this.lights.setHemisphereLight({
        skyColor: [0.12, 0.18, 0.38],
        groundColor: [0.05, 0.04, 0.08],
        intensity: 0.35,
      });
    } else {
      r.backdropMode = 'sky';
      r.skyHorizon = [0.16, 0.22, 0.32];
      r.skyZenith = [0.025, 0.04, 0.075];
      r.exposure = 1.08;
      r.iblIntensity = 1.2;
      r.wetness = 0.0;
      r.nightGlow = 0.0;
      r.fogDensity = 0.0;
      r.ssrEnabled = false;
      r.godRaysEnabled = false;
      r.bloomEnabled = true;
      r.bloomThreshold = 1.1;
      r.bloomIntensity = 0.32;
      r.ssaoEnabled = true;
      r.ssaoIntensity = 0.62;
      r.saturation = 1.05;
      r.vignette = 0.2;
    }
    if (!r.hasCustomHDRI) {
      r.setProceduralEnvironment(preset);
    }
    return this;
  }

  registerGeometry(geo: GeometryData): number {
    const cached = this.geoCache.get(geo);
    if (cached !== undefined) return cached;
    const rec = this.renderer.registerGeometry(geo);
    this.geoCache.set(geo, rec.id);
    this.world.registerMeshBvh(rec.id, geo.vertices, geo.indices);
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

    let negativeScale: boolean;
    if (options.negativeScale !== undefined) {
      negativeScale = options.negativeScale;
    } else {
      const localNeg =
        typeof options.scale === 'number'
          ? options.scale < 0
          : options.scale !== undefined
            ? options.scale[0] * options.scale[1] * options.scale[2] < 0
            : false;
      const parentNeg = options.parent ? this.world.isNegativeScale(options.parent.id) : false;
      negativeScale = localNeg !== parentNeg;
    }

    const batchId = this.renderer.getOrCreateBatch(meshId, texGroup, alphaMode, doubleSided, skinned, negativeScale);
    const bounds = mesh.bounds;

    const id = this.world.spawn(batchId, materialId, bounds[3]);
    this.world.setMeshId(id, meshId);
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
   * Ergonomic high-level batch spawner (no raw bitmasks needed!).
   * Spawns `count` GPU-batched dynamic entities and returns a clean `SwarmHandle`.
   */
  spawnSwarm(
    count: number,
    options: {
      geometry: GeometryData;
      materials?: PBRMaterialDescriptor[];
      materialIds?: number[];
      castShadow?: boolean;
    },
  ): SwarmHandle {
    const materialIds =
      options.materialIds ??
      (options.materials ? options.materials.map((m) => this.registerMaterial(m)) : [0]);
    const entityIds = this.spawnBatch(count, {
      geometry: options.geometry,
      materialIds,
      castShadow: options.castShadow,
    });
    const startSlot = entityIds.length > 0 ? entityIds[0] & 0x000f_ffff : 0;
    let disposed = false;

    return {
      count: entityIds.length,
      entityIds,
      stepOrbital: (timeSec, dtSec) => {
        if (!disposed) this.world.stepOrbitalSwarm(startSlot, entityIds.length, timeSec, dtSec);
      },
      stepWave: (timeSec) => {
        if (!disposed) this.world.stepWaveGrid(startSlot, entityIds.length, timeSec);
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        for (let i = 0; i < entityIds.length; i++) {
          this.world.despawn(entityIds[i]);
        }
      },
    };
  }

  /** Low-level bulk spawner returning raw `Uint32Array` of `EntityId`s without JS wrapper allocations. */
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
    for (let i = 0; i < ids.length; i++) {
      this.world.setMeshId(ids[i], meshId);
    }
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

  /** Creates a 100% GPU-Compute driven interactive 3D particle system (up to 1M+ particles in 1 draw call). */
  createGPUParticles(options: GPUParticleOptions): GPUParticleSystem {
    return this.renderer.createGPUParticles(options);
  }

  removeGPUParticles(system: GPUParticleSystem): void {
    this.renderer.removeGPUParticles(system);
  }

  views(): WorldZeroCopyViews {
    return this.world.views();
  }

  markAllDirty(): void {
    this.world.markAllDirty();
  }

  stepOrbitalSwarm(startSlot: number, count: number, timeSec: number, dtSec: number): void {
    this.world.stepOrbitalSwarm(startSlot, count, timeSec, dtSec);
  }

  stepWaveGrid(startSlot: number, count: number, timeSec: number): void {
    this.world.stepWaveGrid(startSlot, count, timeSec);
  }

  loadGLBAsset(source: string | URL | ArrayBuffer | Uint8Array): Promise<GLBAsset> {
    return loadGLBAssetIntoScene(this, source);
  }

  loadGLB(
    source: string | URL | ArrayBuffer | Uint8Array,
    options?: LoadGLBOptions,
  ): Promise<LoadedGLBResult> {
    return loadGLBIntoScene(this, source, options);
  }

  /** Decodes a Radiance `.hdr` buffer or `DecodedHDRImage` into active PMREM specular & diffuse IBL. */
  setHDRI(
    source: ArrayBuffer | Uint8Array | DecodedHDRImage,
    options?: SetEnvironmentHDROptions & ParseHDROptions,
  ): DecodedHDRImage {
    return this._renderer.setEnvironmentHDR(source, options);
  }

  /** Fetches and prefilters an equirectangular Radiance `.hdr` environment from a URL. */
  loadHDRI(
    url: string | URL,
    options?: SetEnvironmentHDROptions & ParseHDROptions,
  ): Promise<DecodedHDRImage> {
    return this._renderer.loadEnvironmentHDR(url, options);
  }

  /** Restores the built-in zero-download procedural studio IBL environment. */
  resetHDRI(): void {
    this._renderer.resetEnvironment();
  }

  /**
   * Configures the primary directional sun light using the physical Nishita Rayleigh/Mie/Ozone
   * air-mass transmittance model matching native `bary` 1:1.
   */
  setNishitaSun(
    elevationDeg = 32,
    azimuthDeg = 38,
    options: { turbidity?: number; ozone?: number; ambientIntensity?: number; castShadow?: boolean } = {},
  ): NishitaSunLightResult {
    const sun = computeNishitaSunLight(elevationDeg, azimuthDeg, options);
    this.lights.setDirectionalLight({
      direction: sun.direction,
      color: sun.color,
      intensity: sun.intensity,
      castShadow: options.castShadow ?? sun.intensity > 0,
    });
    return sun;
  }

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
      normal: hit.normal,
      triangleIndex: hit.triangleIndex,
    };
  }
}
