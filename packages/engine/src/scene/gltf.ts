import { FerrumAssetError } from '../errors.js';
import type { GeometryData } from '../geometry/primitives.js';
import type { Vec3Tuple } from '../math/types.js';
import {
  MAT_TEX_BASE_COLOR,
  MAT_TEX_METALLIC_ROUGHNESS,
  MAT_TEX_NORMAL,
} from './material.js';
import type { EntityHandle } from './entity.js';
import type { Scene } from './scene.js';

export interface LoadedGLBResult {
  root: EntityHandle;
  entities: EntityHandle[];
  meshCount: number;
  materialCount: number;
  textureCount: number;
  parseTimeMs: number;
  gpuUploadTimeMs: number;
}

export interface LoadGLBOptions {
  position?: Vec3Tuple;
  scale?: Vec3Tuple | number;
}

/**
 * Loads and spawns a binary glTF 2.0 (`.glb`) asset using Ferrum's zero-copy Rust WASM parser.
 */
export async function loadGLBIntoScene(
  scene: Scene,
  source: string | URL | ArrayBuffer | Uint8Array,
  options: LoadGLBOptions = {},
): Promise<LoadedGLBResult> {
  let bytes: Uint8Array;
  if (source instanceof Uint8Array) {
    bytes = source;
  } else if (source instanceof ArrayBuffer) {
    bytes = new Uint8Array(source);
  } else {
    const res = await fetch(source);
    if (!res.ok) {
      throw new FerrumAssetError('GLB_PARSE_FAILED', `HTTP ${res.status} fetching GLB: ${String(source)}`);
    }
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  const parseStart = performance.now();
  const parsed = scene.world.parseGLB(bytes);
  const parseTimeMs = performance.now() - parseStart;

  const gpuStart = performance.now();

  // 1. Decode embedded PNG/JPEG/WebP textures in parallel via browser createImageBitmap
  const gpuTextures: (GPUTexture | undefined)[] = await Promise.all(
    parsed.images.map(async (img) => {
      if (img.data.byteLength === 0) return undefined;
      return scene.renderer.textures.createTextureFromBytes(img.data, img.mimeType);
    }),
  );

  // 2. Register PBR materials & texture groups
  const materialIds: number[] = [];
  const texGroupCache = new Map<string, number>();

  for (const m of parsed.materials) {
    let texFlags = 0;
    const baseTex = m.baseColorImage >= 0 ? gpuTextures[m.baseColorImage] : undefined;
    const normTex = m.normalImage >= 0 ? gpuTextures[m.normalImage] : undefined;
    const mrTex = m.metallicRoughnessImage >= 0 ? gpuTextures[m.metallicRoughnessImage] : undefined;

    if (baseTex) texFlags |= MAT_TEX_BASE_COLOR;
    if (normTex) texFlags |= MAT_TEX_NORMAL;
    if (mrTex) texFlags |= MAT_TEX_METALLIC_ROUGHNESS;

    let textureGroupId = 0;
    if (texFlags !== 0) {
      const key = `${m.baseColorImage}:${m.normalImage}:${m.metallicRoughnessImage}`;
      const cached = texGroupCache.get(key);
      if (cached !== undefined) {
        textureGroupId = cached;
      } else {
        textureGroupId = scene.renderer.textures.registerTextureGroup({
          baseColor: baseTex,
          normal: normTex,
          metallicRoughness: mrTex,
        });
        texGroupCache.set(key, textureGroupId);
      }
    }

    const matId = scene.registerMaterial({
      baseColor: m.baseColor,
      metallic: m.metallic,
      roughness: m.roughness,
      emissive: m.emissive,
      texFlags,
      textureGroupId,
    });
    materialIds.push(matId);
  }

  // 3. Upload parsed GPU-aligned 48-byte primitives into Mega-Buffer
  const primMeshIds: number[] = [];
  const primMatIds: number[] = [];
  const primBounds: [number, number, number, number][] = [];

  for (const p of parsed.primitives) {
    const geo: GeometryData = {
      vertices: p.vertices,
      indices: p.indices,
      bounds: p.bounds,
      vertexCount: p.vertices.length / 12,
      indexCount: p.indices.length,
    };
    const meshId = scene.registerGeometry(geo);
    const matId = p.materialIndex >= 0 && p.materialIndex < materialIds.length ? materialIds[p.materialIndex] : 0;
    primMeshIds.push(meshId);
    primMatIds.push(matId);
    primBounds.push(p.bounds);
  }

  // 4. Spawn node hierarchy under a root container entity
  const root = scene.spawnGroup({
    position: options.position ?? [0, 0, 0],
    scale:
      typeof options.scale === 'number'
        ? [options.scale, options.scale, options.scale]
        : options.scale ?? [1, 1, 1],
  });

  const entities: EntityHandle[] = [root];
  const nodeHandles: EntityHandle[] = [];

  if (parsed.nodes.length === 0) {
    // Fallback if GLB has primitives but no nodes array
    for (let i = 0; i < primMeshIds.length; i++) {
      const handle = scene.spawn({
        meshId: primMeshIds[i],
        materialId: primMatIds[i],
        parent: root,
      });
      entities.push(handle);
    }
  } else {
    for (let i = 0; i < parsed.nodes.length; i++) {
      const n = parsed.nodes[i];
      if (n.primitiveCount === 1) {
        const pi = n.primitiveStart;
        const handle = scene.spawn({
          meshId: primMeshIds[pi],
          materialId: primMatIds[pi],
          position: n.translation,
          rotation: n.rotation,
          scale: n.scale,
        });
        nodeHandles.push(handle);
        entities.push(handle);
      } else {
        const group = scene.spawnGroup({
          position: n.translation,
          rotation: n.rotation,
          scale: n.scale,
        });
        nodeHandles.push(group);
        entities.push(group);
        for (let k = 0; k < n.primitiveCount; k++) {
          const pi = n.primitiveStart + k;
          const child = scene.spawn({
            meshId: primMeshIds[pi],
            materialId: primMatIds[pi],
            parent: group,
          });
          entities.push(child);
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
  }

  const gpuUploadTimeMs = performance.now() - gpuStart;
  return {
    root,
    entities,
    meshCount: primMeshIds.length,
    materialCount: materialIds.length,
    textureCount: gpuTextures.filter(Boolean).length,
    parseTimeMs,
    gpuUploadTimeMs,
  };
}
