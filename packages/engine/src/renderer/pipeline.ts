import { VERTEX_FLOATS, VERTEX_STRIDE_BYTES, type GeometryData } from '../geometry/primitives.js';
import type { ColorRGB } from '../math/types.js';
import type { PerspectiveCamera } from '../scene/camera.js';
import { LightRig, MAX_POINT_LIGHTS } from '../scene/lights.js';
import { MATERIAL_STRIDE_BYTES, MaterialTable, MAX_MATERIALS } from '../scene/material.js';
import { CHUNK_SIZE, type WasmWorld } from '../wasm/kernel.js';
import { CULL_WGSL, PBR_UNTEXTURED_WGSL, PBR_WGSL, SHADOW_WGSL, SKY_WGSL } from './shaders.js';
import { TextureManager } from './textures.js';

const SHADOW_MAP_SIZE = 2048;
const SCENE_UNIFORM_FLOATS = 76; // 304 bytes
const CULL_UNIFORM_BYTES = 112;
const INDIRECT_STRIDE_BYTES = 20; // 5 x u32

export interface MeshRecord {
  id: number;
  indexCount: number;
  firstIndex: number;
  baseVertex: number;
  bounds: [number, number, number, number];
}

export interface BatchRecord {
  batchId: number;
  meshId: number;
  textureGroupId: number;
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
  skyHorizon?: ColorRGB;
  skyZenith?: ColorRGB;
}

export class WebGPURenderer {
  readonly device: GPUDevice;
  readonly context: GPUCanvasContext;
  readonly format: GPUTextureFormat;
  readonly sampleCount: number;
  readonly textures: TextureManager;

  shadowsEnabled: boolean;
  exposure: number;
  skyHorizon: ColorRGB;
  skyZenith: ColorRGB;

  // Unified growable mega geometry arena
  private vertexBuffer: GPUBuffer;
  private indexBuffer: GPUBuffer;
  private vertexCapacityFloats = 65_536 * VERTEX_FLOATS;
  private indexCapacityU32 = 131_072;
  private vertexUsedFloats = 0;
  private indexUsedU32 = 0;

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

  // Indirect args buffers & WebGPU-core batch offsets (firstInstance is ALWAYS 0!)
  private batchCapacity = 64;
  private cameraIndirectBuffer: GPUBuffer;
  private shadowIndirectBuffer: GPUBuffer;
  private batchOffsetsBuffer: GPUBuffer;
  private drawBatchUniformBuffer: GPUBuffer;
  private indirectTemplate = new Uint32Array(64 * 5);
  private batchOffsetsData = new Uint32Array(64);
  private drawBatchUniformData = new Uint32Array(64 * 64); // 256 bytes (64 u32s) per batch for dynamic offset

  // Uniforms & lighting/materials
  private readonly sceneUniformData = new Float32Array(SCENE_UNIFORM_FLOATS);
  private readonly sceneUniformBuffer: GPUBuffer;
  private readonly cameraCullUniformBuffer: GPUBuffer;
  private readonly shadowCullUniformBuffer: GPUBuffer;
  private readonly cullUniformScratch = new ArrayBuffer(CULL_UNIFORM_BYTES);
  private readonly cullUniformF32 = new Float32Array(this.cullUniformScratch);
  private readonly cullUniformU32 = new Uint32Array(this.cullUniformScratch);
  private readonly materialsBuffer: GPUBuffer;
  private readonly pointLightsBuffer: GPUBuffer;

  // Pipelines & layouts
  private readonly cullLayout: GPUBindGroupLayout;
  private readonly cullPipeline: GPUComputePipeline;
  private readonly shadowLayout: GPUBindGroupLayout;
  private readonly shadowPipeline: GPURenderPipeline;
  private readonly skyLayout: GPUBindGroupLayout;
  private readonly skyPipeline: GPURenderPipeline;
  private readonly pbrGlobalLayout: GPUBindGroupLayout;
  private readonly pbrTextureLayout: GPUBindGroupLayout;
  private readonly pbrUntexturedPipeline: GPURenderPipeline;
  private readonly pbrPipeline: GPURenderPipeline;

  // Cached bind groups (rebuilt on capacity resize)
  private cameraCullBG!: GPUBindGroup;
  private shadowCullBG!: GPUBindGroup;
  private shadowPassBG!: GPUBindGroup;
  private skyBG: GPUBindGroup;
  private pbrGlobalBG!: GPUBindGroup;

  // Render attachments
  private shadowMapTexture: GPUTexture;
  private shadowMapView: GPUTextureView;
  private shadowSampler: GPUSampler;
  private msaaColorTexture: GPUTexture | null = null;
  private depthTexture: GPUTexture | null = null;
  private rtWidth = 0;
  private rtHeight = 0;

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
    this.skyHorizon = options.skyHorizon ? [...options.skyHorizon] : [0.16, 0.21, 0.29];
    this.skyZenith = options.skyZenith ? [...options.skyZenith] : [0.03, 0.05, 0.09];

    // Mega geometry buffers
    this.vertexBuffer = device.createBuffer({
      size: this.vertexCapacityFloats * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.indexBuffer = device.createBuffer({
      size: this.indexCapacityU32 * 4,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    // Uniforms, materials, lights, indirect buffers
    this.sceneUniformBuffer = device.createBuffer({
      size: SCENE_UNIFORM_FLOATS * 4,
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
      size: MAX_POINT_LIGHTS * 32,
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
      size: this.batchCapacity * 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // Shadow depth texture + comparison sampler
    this.shadowMapTexture = device.createTexture({
      size: [SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, 1],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowMapView = this.shadowMapTexture.createView();
    this.shadowSampler = device.createSampler({
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });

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

    this.shadowLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
      ],
    });

    this.skyLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });

    this.pbrGlobalLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 8, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
      ],
    });

    this.pbrTextureLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    this.textures = new TextureManager(device, this.pbrTextureLayout);

    // Compile shader modules & pipelines
    const cullModule = device.createShaderModule({ code: CULL_WGSL });
    this.cullPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.cullLayout] }),
      compute: { module: cullModule, entryPoint: 'cs_cull' },
    });

    const shadowModule = device.createShaderModule({ code: SHADOW_WGSL });
    this.shadowPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.shadowLayout] }),
      vertex: {
        module: shadowModule,
        entryPoint: 'vs_shadow',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2.0,
      },
    });

    const skyModule = device.createShaderModule({ code: SKY_WGSL });
    this.skyPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.skyLayout] }),
      vertex: { module: skyModule, entryPoint: 'vs_sky' },
      fragment: { module: skyModule, entryPoint: 'fs_sky', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: this.sampleCount },
    });

    const pbrFastModule = device.createShaderModule({ code: PBR_UNTEXTURED_WGSL });
    this.pbrUntexturedPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [this.pbrGlobalLayout],
      }),
      vertex: {
        module: pbrFastModule,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          },
        ],
      },
      fragment: {
        module: pbrFastModule,
        entryPoint: 'fs_main',
        targets: [{ format }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: this.sampleCount },
    });

    const pbrModule = device.createShaderModule({ code: PBR_WGSL });
    this.pbrPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [this.pbrGlobalLayout, this.pbrTextureLayout],
      }),
      vertex: {
        module: pbrModule,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
              { shaderLocation: 3, offset: 32, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: pbrModule,
        entryPoint: 'fs_main',
        targets: [{ format }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: this.sampleCount },
    });

    this.skyBG = device.createBindGroup({
      layout: this.skyLayout,
      entries: [{ binding: 0, resource: { buffer: this.sceneUniformBuffer } }],
    });

    this.ensureInstanceCapacity(1024);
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
      if (this.vertexUsedFloats > 0) {
        const enc = this.device.createCommandEncoder();
        enc.copyBufferToBuffer(this.vertexBuffer, 0, nextBuf, 0, this.vertexUsedFloats * 4);
        this.device.queue.submit([enc.finish()]);
      }
      this.vertexBuffer.destroy();
      this.vertexBuffer = nextBuf;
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
    this.device.queue.writeBuffer(
      this.indexBuffer,
      this.indexUsedU32 * 4,
      geo.indices.buffer,
      geo.indices.byteOffset,
      geo.indices.byteLength,
    );

    this.vertexUsedFloats += geo.vertices.length;
    this.indexUsedU32 += geo.indices.length;

    const record: MeshRecord = {
      id: this.meshes.length,
      indexCount: geo.indexCount,
      firstIndex,
      baseVertex,
      bounds: [...geo.bounds],
    };
    this.meshes.push(record);
    return record;
  }

  getOrCreateBatch(meshId: number, textureGroupId = 0): number {
    const key = `${meshId}:${textureGroupId}`;
    const existing = this.batchLookup.get(key);
    if (existing !== undefined) return existing;

    const batchId = this.batches.length;
    this.batches.push({ batchId, meshId, textureGroupId });
    this.batchLookup.set(key, batchId);

    if (this.batches.length > this.batchCapacity) {
      this.batchCapacity *= 2;
      this.cameraIndirectBuffer.destroy();
      this.shadowIndirectBuffer.destroy();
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
      this.batchOffsetsBuffer = this.device.createBuffer({
        size: this.batchCapacity * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.drawBatchUniformBuffer = this.device.createBuffer({
        size: this.batchCapacity * 256,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.indirectTemplate = new Uint32Array(this.batchCapacity * 5);
      this.batchOffsetsData = new Uint32Array(this.batchCapacity);
      this.drawBatchUniformData = new Uint32Array(this.batchCapacity * 64);
      this.rebuildBindGroups();
    }
    return batchId;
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
    this.rebuildBindGroups();
    return true;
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
    this.shadowPassBG = this.device.createBindGroup({
      layout: this.shadowLayout,
      entries: [
        { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
        { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
        { binding: 2, resource: { buffer: this.shadowVisibleBuffer } },
        { binding: 3, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
      ],
    });
    this.pbrGlobalBG = this.device.createBindGroup({
      layout: this.pbrGlobalLayout,
      entries: [
        { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
        { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
        { binding: 2, resource: { buffer: this.instanceMetaBuffer } },
        { binding: 3, resource: { buffer: this.cameraVisibleBuffer } },
        { binding: 4, resource: { buffer: this.materialsBuffer } },
        { binding: 5, resource: { buffer: this.pointLightsBuffer } },
        { binding: 6, resource: this.shadowMapView },
        { binding: 7, resource: this.shadowSampler },
        { binding: 8, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
      ],
    });
  }

  ensureRenderTargets(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.rtWidth && h === this.rtHeight && this.depthTexture) return;
    this.rtWidth = w;
    this.rtHeight = h;

    this.msaaColorTexture?.destroy();
    this.depthTexture?.destroy();

    if (this.sampleCount > 1) {
      this.msaaColorTexture = this.device.createTexture({
        size: [w, h, 1],
        sampleCount: this.sampleCount,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    } else {
      this.msaaColorTexture = null;
    }

    this.depthTexture = this.device.createTexture({
      size: [w, h, 1],
      sampleCount: this.sampleCount,
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  renderFrame(
    world: WasmWorld,
    camera: PerspectiveCamera,
    materials: MaterialTable,
    lights: LightRig,
    timeSec: number,
    canvasWidth: number,
    canvasHeight: number,
  ): FrameUploadTelemetry {
    if (this.disposed) {
      return { uploadedBytes: 0, drawCalls: 0, gpuUploadMs: 0 };
    }

    this.ensureRenderTargets(canvasWidth, canvasHeight);
    const uploadStart = performance.now();
    let uploadedBytes = 0;

    const maxSlot = world.maxSlot;
    const resized = this.ensureInstanceCapacity(Math.max(1024, maxSlot));

    // 1. Coalesced zero-copy upload of dirty 256-entity chunks (or full active range on resize)
    if (maxSlot > 0) {
      const mats = world.matricesView();
      const bounds = world.boundsView();
      const meta = world.metaView();

      if (resized) {
        this.device.queue.writeBuffer(this.worldMatricesBuffer, 0, mats.buffer, mats.byteOffset, maxSlot * 64);
        this.device.queue.writeBuffer(this.worldBoundsBuffer, 0, bounds.buffer, bounds.byteOffset, maxSlot * 16);
        this.device.queue.writeBuffer(this.instanceMetaBuffer, 0, meta.buffer, meta.byteOffset, maxSlot * 16);
        uploadedBytes += maxSlot * (64 + 16 + 16);
        world.clearDirtyChunks();
        world.clearMetaDirty();
      } else if (world.dirtyChunkCount > 0) {
        const uploadMeta = world.metaDirty;
        const dirtyWords = world.dirtyChunksView();
        const totalChunks = Math.ceil(maxSlot / CHUNK_SIZE);
        let c = 0;
        while (c < totalChunks) {
          const isDirty = ((dirtyWords[c >>> 5] >>> (c & 31)) & 1) !== 0;
          if (!isDirty) {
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
              bounds.buffer,
              bounds.byteOffset + slotStart * 16,
              count * 16,
            );
            uploadedBytes += count * 80;
            if (uploadMeta) {
              this.device.queue.writeBuffer(
                this.instanceMetaBuffer,
                slotStart * 16,
                meta.buffer,
                meta.byteOffset + slotStart * 16,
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

    // 2. Upload materials (only when dirty) & point lights
    if (materials.dirty) {
      const mView = materials.dataView();
      this.device.queue.writeBuffer(
        this.materialsBuffer,
        0,
        mView.buffer,
        mView.byteOffset,
        mView.byteLength,
      );
      uploadedBytes += mView.byteLength;
      materials.dirty = false;
    }

    const plData = lights.packPointLights();
    if (lights.pointLights.length > 0) {
      const plBytes = lights.pointLights.length * 32;
      this.device.queue.writeBuffer(this.pointLightsBuffer, 0, plData.buffer, plData.byteOffset, plBytes);
      uploadedBytes += plBytes;
    }

    // 3. Upload SceneUniforms
    camera.updateMatrices();
    const shadowVP = lights.computeShadowMatrix(camera.target);
    const useShadows = this.shadowsEnabled && lights.directional.castShadow;

    const su = this.sceneUniformData;
    su.set(camera.viewProjMatrix, 0);
    su.set(shadowVP, 16);
    su[32] = camera.position[0];
    su[33] = camera.position[1];
    su[34] = camera.position[2];
    su[35] = this.exposure;

    su[36] = lights.directional.direction[0];
    su[37] = lights.directional.direction[1];
    su[38] = lights.directional.direction[2];
    su[39] = useShadows ? 1.0 : 0.0;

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
    su[55] = timeSec;

    su[56] = this.skyZenith[0];
    su[57] = this.skyZenith[1];
    su[58] = this.skyZenith[2];
    su[59] = 1.0 / SHADOW_MAP_SIZE;

    su.set(camera.invViewProjMatrix, 60);
    this.device.queue.writeBuffer(this.sceneUniformBuffer, 0, su.buffer, su.byteOffset, su.byteLength);
    uploadedBytes += su.byteLength;

    // 4. Build prefix-sum indirect templates & compute cull uniforms
    const numBatches = this.batches.length;
    const activeBatches: BatchRecord[] = [];
    if (numBatches > 0 && maxSlot > 0) {
      const batchCounts = world.batchCountsView();
      let prefixOffset = 0;
      for (let b = 0; b < numBatches; b++) {
        const rec = this.batches[b];
        const mesh = this.meshes[rec.meshId];
        const count = b < batchCounts.length ? batchCounts[b] : 0;
        const o = b * 5;
        this.indirectTemplate[o] = mesh.indexCount;
        this.indirectTemplate[o + 1] = 0; // instanceCount reset to 0 for atomicAdd
        this.indirectTemplate[o + 2] = mesh.firstIndex;
        this.indirectTemplate[o + 3] = mesh.baseVertex;
        this.indirectTemplate[o + 4] = 0; // WebGPU Core spec: firstInstance MUST be 0!
        this.batchOffsetsData[b] = prefixOffset;
        this.drawBatchUniformData[b * 64] = prefixOffset;
        prefixOffset += count;
        if (count > 0) {
          activeBatches.push(rec);
        }
      }
      const indirectBytes = numBatches * INDIRECT_STRIDE_BYTES;
      this.device.queue.writeBuffer(
        this.cameraIndirectBuffer,
        0,
        this.indirectTemplate.buffer,
        0,
        indirectBytes,
      );
      this.device.queue.writeBuffer(
        this.batchOffsetsBuffer,
        0,
        this.batchOffsetsData.buffer,
        0,
        numBatches * 4,
      );
      this.device.queue.writeBuffer(
        this.drawBatchUniformBuffer,
        0,
        this.drawBatchUniformData.buffer,
        0,
        numBatches * 256,
      );
      if (useShadows) {
        this.device.queue.writeBuffer(
          this.shadowIndirectBuffer,
          0,
          this.indirectTemplate.buffer,
          0,
          indirectBytes,
        );
      }

      // Camera frustum cull uniforms
      this.cullUniformF32.set(camera.frustumPlanes, 0);
      this.cullUniformU32[24] = maxSlot;
      this.cullUniformU32[25] = numBatches;
      this.cullUniformU32[26] = 3; // FLAG_ALIVE | FLAG_VISIBLE
      this.cullUniformU32[27] = 0;
      this.device.queue.writeBuffer(this.cameraCullUniformBuffer, 0, this.cullUniformScratch);

      if (useShadows) {
        this.cullUniformF32.set(lights.shadowFrustumPlanes, 0);
        this.cullUniformU32[24] = maxSlot;
        this.cullUniformU32[25] = numBatches;
        this.cullUniformU32[26] = 7; // FLAG_ALIVE | FLAG_VISIBLE | FLAG_CAST_SHADOW
        this.cullUniformU32[27] = 0;
        this.device.queue.writeBuffer(this.shadowCullUniformBuffer, 0, this.cullUniformScratch);
      }
    }

    const gpuUploadMs = performance.now() - uploadStart;

    // 5. Encode WebGPU Command Buffer: Compute Cull -> Shadow Pass -> Main PBR Pass
    const encoder = this.device.createCommandEncoder();
    const workgroups = Math.ceil(maxSlot / 64);

    if (activeBatches.length > 0 && workgroups > 0) {
      const cullPass = encoder.beginComputePass();
      cullPass.setPipeline(this.cullPipeline);
      cullPass.setBindGroup(0, this.cameraCullBG);
      cullPass.dispatchWorkgroups(workgroups);
      if (useShadows) {
        cullPass.setBindGroup(0, this.shadowCullBG);
        cullPass.dispatchWorkgroups(workgroups);
      }
      cullPass.end();
    }

    let drawCalls = 0;

    // Pass 2: Directional Shadow Map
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
      if (activeBatches.length > 0) {
        shadowPass.setPipeline(this.shadowPipeline);
        shadowPass.setVertexBuffer(0, this.vertexBuffer);
        shadowPass.setIndexBuffer(this.indexBuffer, 'uint32');
        for (const b of activeBatches) {
          shadowPass.setBindGroup(0, this.shadowPassBG, [b.batchId * 256]);
          shadowPass.drawIndexedIndirect(this.shadowIndirectBuffer, b.batchId * INDIRECT_STRIDE_BYTES);
          drawCalls++;
        }
      }
      shadowPass.end();
    }

    // Pass 3: Main PBR Forward Pass (with studio sky backdrop + 4x MSAA)
    const swapView = this.context.getCurrentTexture().createView();
    const colorAttachment: GPURenderPassColorAttachment =
      this.sampleCount > 1 && this.msaaColorTexture
        ? {
            view: this.msaaColorTexture.createView(),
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

    const mainPass = encoder.beginRenderPass({
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.depthTexture!.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    // Studio sky gradient backdrop
    mainPass.setPipeline(this.skyPipeline);
    mainPass.setBindGroup(0, this.skyBG);
    mainPass.draw(3);

    // GPU-driven indirect PBR geometry batches (specialized untextured fast-path vs textured variant)
    if (activeBatches.length > 0) {
      mainPass.setVertexBuffer(0, this.vertexBuffer);
      mainPass.setIndexBuffer(this.indexBuffer, 'uint32');

      let activeVariant: 'none' | 'fast' | 'textured' = 'none';
      let boundTexGroup = -1;
      for (const b of activeBatches) {
        if (b.textureGroupId === 0) {
          if (activeVariant !== 'fast') {
            mainPass.setPipeline(this.pbrUntexturedPipeline);
            activeVariant = 'fast';
          }
          mainPass.setBindGroup(0, this.pbrGlobalBG, [b.batchId * 256]);
        } else {
          if (activeVariant !== 'textured') {
            mainPass.setPipeline(this.pbrPipeline);
            activeVariant = 'textured';
            boundTexGroup = -1;
          }
          mainPass.setBindGroup(0, this.pbrGlobalBG, [b.batchId * 256]);
          if (b.textureGroupId !== boundTexGroup) {
            const group = this.textures.groups[b.textureGroupId] ?? this.textures.groups[0];
            mainPass.setBindGroup(1, group.bindGroup);
            boundTexGroup = b.textureGroupId;
          }
        }
        mainPass.drawIndexedIndirect(this.cameraIndirectBuffer, b.batchId * INDIRECT_STRIDE_BYTES);
        drawCalls++;
      }
    }

    mainPass.end();
    this.device.queue.submit([encoder.finish()]);

    return { uploadedBytes, drawCalls, gpuUploadMs };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.vertexBuffer.destroy();
    this.indexBuffer.destroy();
    this.sceneUniformBuffer.destroy();
    this.cameraCullUniformBuffer.destroy();
    this.shadowCullUniformBuffer.destroy();
    this.materialsBuffer.destroy();
    this.pointLightsBuffer.destroy();
    this.cameraIndirectBuffer.destroy();
    this.shadowIndirectBuffer.destroy();
    this.batchOffsetsBuffer.destroy();
    this.drawBatchUniformBuffer.destroy();
    if (this.instanceCapacity > 0) {
      this.worldMatricesBuffer.destroy();
      this.worldBoundsBuffer.destroy();
      this.instanceMetaBuffer.destroy();
      this.cameraVisibleBuffer.destroy();
      this.shadowVisibleBuffer.destroy();
    }
    this.shadowMapTexture.destroy();
    this.msaaColorTexture?.destroy();
    this.depthTexture?.destroy();
    this.textures.dispose();
  }
}
