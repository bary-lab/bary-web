import { GPUParticleSystem, type GPUParticleOptions } from '../compute/gpuParticles.js';
import { VERTEX_FLOATS, VERTEX_STRIDE_BYTES, type GeometryData } from '../geometry/primitives.js';
import type { ColorRGB } from '../math/types.js';
import type { PerspectiveCamera } from '../scene/camera.js';
import { LightRig, MAX_POINT_LIGHTS } from '../scene/lights.js';
import { MATERIAL_STRIDE_BYTES, MaterialTable, MAX_MATERIALS } from '../scene/material.js';
import { ALPHA_BLEND, CHUNK_SIZE, type WasmWorld } from '../wasm/kernel.js';
import { IBLResources } from './ibl.js';
import { PostProcessor } from './postprocess.js';
import {
  CULL_WGSL,
  PBR_SKINNED_WGSL,
  PBR_UNTEXTURED_WGSL,
  PBR_WGSL,
  SHADOW_SKINNED_WGSL,
  SHADOW_STATIC_WGSL,
  SKY_WGSL,
} from './shaders.js';
import { TextureManager } from './textures.js';

const SHADOW_MAP_SIZE = 2048;
const SCENE_UNIFORM_FLOATS = 84; // 336 bytes = 21 x vec4f
const CULL_UNIFORM_BYTES = 112;
const INDIRECT_STRIDE_BYTES = 20; // 5 x u32
const SKIN_VERTEX_STRIDE_BYTES = 32; // vec4<u32> joints + vec4<f32> weights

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
  ssrEnabled?: boolean;
  ssrIntensity?: number;
  godRaysEnabled?: boolean;
  godRaysIntensity?: number;
  sunShaftColor?: ColorRGB;
  wetness?: number;
  nightGlow?: number;
  fogColor?: ColorRGB;
  fogDensity?: number;
  saturation?: number;
  vignette?: number;
  skyHorizon?: ColorRGB;
  skyZenith?: ColorRGB;
  backdropMode?: 'sky' | 'studio';
}

interface PipelineSet {
  sky: GPURenderPipeline;
  untexturedBack: GPURenderPipeline;
  untexturedDouble: GPURenderPipeline;
  opaqueBack: GPURenderPipeline;
  opaqueDouble: GPURenderPipeline;
  blendDouble: GPURenderPipeline;
  skinnedBack: GPURenderPipeline;
  skinnedDouble: GPURenderPipeline;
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
  ssrEnabled: boolean;
  ssrIntensity: number;
  godRaysEnabled: boolean;
  godRaysIntensity: number;
  sunShaftColor: ColorRGB;
  wetness: number;
  nightGlow: number;
  fogColor: ColorRGB;
  fogDensity: number;
  saturation: number;
  vignette: number;
  skyHorizon: ColorRGB;
  skyZenith: ColorRGB;
  backdropMode: 'sky' | 'studio';

  private readonly gpuParticles = new Set<GPUParticleSystem>();

  // Unified growable mega geometry arena
  private vertexBuffer: GPUBuffer;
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

  // Indirect args buffers & WebGPU Core batch offsets (firstInstance is ALWAYS 0!)
  private batchCapacity = 256;
  private cameraIndirectBuffer: GPUBuffer;
  private shadowIndirectBuffer: GPUBuffer;
  private batchOffsetsBuffer: GPUBuffer;
  private drawBatchUniformBuffer: GPUBuffer;
  private indirectTemplate = new Uint32Array(256 * 5);
  private batchOffsetsData = new Uint32Array(256);
  private drawBatchUniformData = new Uint32Array(256 * 64);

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

  // Layouts & Pipelines (HDR rgba16float + Direct-Swapchain Fast-Path SDR)
  private readonly cullLayout: GPUBindGroupLayout;
  private readonly cullPipeline: GPUComputePipeline;
  private readonly shadowStaticLayout: GPUBindGroupLayout;
  private readonly shadowSkinnedLayout: GPUBindGroupLayout;
  private readonly shadowStaticBackPipeline: GPURenderPipeline;
  private readonly shadowStaticDoublePipeline: GPURenderPipeline;
  private readonly shadowSkinnedPipeline: GPURenderPipeline;
  private readonly skyLayout: GPUBindGroupLayout;
  private readonly pbrGlobalLayout: GPUBindGroupLayout;
  private readonly pbrSkinnedGlobalLayout: GPUBindGroupLayout;
  private readonly pbrTextureLayout: GPUBindGroupLayout;

  private readonly hdrPipes: PipelineSet;
  private readonly sdrPipes: PipelineSet;

  // Cached bind groups
  private cameraCullBG!: GPUBindGroup;
  private shadowCullBG!: GPUBindGroup;
  private shadowStaticBG!: GPUBindGroup;
  private shadowSkinnedBG!: GPUBindGroup;
  private skyBG: GPUBindGroup;
  private pbrGlobalBG!: GPUBindGroup;
  private pbrSkinnedGlobalBG!: GPUBindGroup;

  // Shadow map
  private shadowMapTexture: GPUTexture;
  private shadowMapView: GPUTextureView;
  private shadowSampler: GPUSampler;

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
    this.ssrEnabled = options.ssrEnabled ?? false;
    this.ssrIntensity = options.ssrIntensity ?? 0.85;
    this.godRaysEnabled = options.godRaysEnabled ?? false;
    this.godRaysIntensity = options.godRaysIntensity ?? 0.45;
    this.sunShaftColor = options.sunShaftColor ? [...options.sunShaftColor] : [1.0, 0.72, 0.36];
    this.wetness = options.wetness ?? 0.0;
    this.nightGlow = options.nightGlow ?? 0.0;
    this.fogColor = options.fogColor ? [...options.fogColor] : [0.06, 0.09, 0.16];
    this.fogDensity = options.fogDensity ?? 0.0;
    this.saturation = options.saturation ?? 1.06;
    this.vignette = options.vignette ?? 0.18;
    this.skyHorizon = options.skyHorizon ? [...options.skyHorizon] : [0.16, 0.21, 0.29];
    this.skyZenith = options.skyZenith ? [...options.skyZenith] : [0.03, 0.05, 0.09];
    this.backdropMode = options.backdropMode ?? 'sky';

    this.ibl = new IBLResources(device);
    this.post = new PostProcessor(device, format, this.sampleCount);

    // Mega geometry & skin buffers
    this.vertexBuffer = device.createBuffer({
      size: this.vertexCapacityFloats * 4,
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

    this.skyLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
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
      { binding: 8, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
      { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
      { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
      { binding: 11, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 12, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ];

    this.pbrGlobalLayout = device.createBindGroupLayout({ entries: baseGlobalEntries });
    this.pbrSkinnedGlobalLayout = device.createBindGroupLayout({
      entries: [
        ...baseGlobalEntries,
        { binding: 13, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 14, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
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
    const makeShadowStatic = (cullMode: GPUCullMode) =>
      device.createRenderPipeline({
        layout: shadowStaticPipeLayout,
        vertex: {
          module: shadowStaticMod,
          entryPoint: 'vs_shadow',
          buffers: [{ arrayStride: VERTEX_STRIDE_BYTES, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
        },
        primitive: { topology: 'triangle-list', cullMode },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
      });
    this.shadowStaticBackPipeline = makeShadowStatic('back');
    this.shadowStaticDoublePipeline = makeShadowStatic('none');

    const shadowSkinnedMod = device.createShaderModule({ code: SHADOW_SKINNED_WGSL });
    this.shadowSkinnedPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.shadowSkinnedLayout] }),
      vertex: {
        module: shadowSkinnedMod,
        entryPoint: 'vs_shadow',
        buffers: [{ arrayStride: VERTEX_STRIDE_BYTES, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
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
      const makeFast = (cullMode: GPUCullMode) =>
        device.createRenderPipeline({
          layout: fastLayout,
          vertex: { module: pbrFastMod, entryPoint: 'vs_main', buffers: [fastVertLayout] },
          fragment: { module: pbrFastMod, entryPoint: fragEntry, targets: [{ format: targetFormat }] },
          primitive: { topology: 'triangle-list', cullMode },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
          multisample: { count: this.sampleCount },
        });
      const makeTex = (mod: GPUShaderModule, layout: GPUPipelineLayout, cullMode: GPUCullMode, blend: boolean) =>
        device.createRenderPipeline({
          layout,
          vertex: { module: mod, entryPoint: 'vs_main', buffers: [fullVertLayout] },
          fragment: {
            module: mod,
            entryPoint: fragEntry,
            targets: [{ format: targetFormat, blend: blend ? alphaBlend : undefined }],
          },
          primitive: { topology: 'triangle-list', cullMode },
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
        untexturedBack: makeFast('back'),
        untexturedDouble: makeFast('none'),
        opaqueBack: makeTex(pbrMod, texLayout, 'back', false),
        opaqueDouble: makeTex(pbrMod, texLayout, 'none', false),
        blendDouble: makeTex(pbrMod, texLayout, 'none', true),
        skinnedBack: makeTex(pbrSkinMod, skinTexLayout, 'back', false),
        skinnedDouble: makeTex(pbrSkinMod, skinTexLayout, 'none', false),
        skinnedBlendDouble: makeTex(pbrSkinMod, skinTexLayout, 'none', true),
      };
    };

    this.hdrPipes = buildPipelineSet('rgba16float', false);
    this.sdrPipes = buildPipelineSet(format, true);

    this.skyBG = device.createBindGroup({
      layout: this.skyLayout,
      entries: [{ binding: 0, resource: { buffer: this.sceneUniformBuffer } }],
    });

    this.ensureInstanceCapacity(1024);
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
  ): number {
    const key = `${meshId}:${textureGroupId}:${alphaMode}:${doubleSided ? 1 : 0}:${skinned ? 1 : 0}`;
    const existing = this.batchLookup.get(key);
    if (existing !== undefined) return existing;

    const batchId = this.batches.length;
    this.batches.push({ batchId, meshId, textureGroupId, alphaMode, doubleSided, skinned });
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
    this.shadowStaticBG = this.device.createBindGroup({
      layout: this.shadowStaticLayout,
      entries: [
        { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
        { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
        { binding: 2, resource: { buffer: this.shadowVisibleBuffer } },
        { binding: 3, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
      ],
    });
    this.shadowSkinnedBG = this.device.createBindGroup({
      layout: this.shadowSkinnedLayout,
      entries: [
        { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
        { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
        { binding: 2, resource: { buffer: this.shadowVisibleBuffer } },
        { binding: 3, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
        { binding: 4, resource: { buffer: this.instanceMetaBuffer } },
        { binding: 5, resource: { buffer: this.skinVertexBuffer } },
        { binding: 6, resource: { buffer: this.jointMatricesBuffer } },
      ],
    });

    const basePbrEntries: GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
      { binding: 1, resource: { buffer: this.worldMatricesBuffer } },
      { binding: 2, resource: { buffer: this.instanceMetaBuffer } },
      { binding: 3, resource: { buffer: this.cameraVisibleBuffer } },
      { binding: 4, resource: { buffer: this.materialsBuffer } },
      { binding: 5, resource: { buffer: this.pointLightsBuffer } },
      { binding: 6, resource: this.shadowMapView },
      { binding: 7, resource: this.shadowSampler },
      { binding: 8, resource: { buffer: this.drawBatchUniformBuffer, offset: 0, size: 16 } },
      { binding: 9, resource: this.ibl.envView },
      { binding: 10, resource: this.ibl.irradianceView },
      { binding: 11, resource: this.ibl.brdfLutView },
      { binding: 12, resource: this.ibl.sampler },
    ];
    this.pbrGlobalBG = this.device.createBindGroup({
      layout: this.pbrGlobalLayout,
      entries: basePbrEntries,
    });
    this.pbrSkinnedGlobalBG = this.device.createBindGroup({
      layout: this.pbrSkinnedGlobalLayout,
      entries: [
        ...basePbrEntries,
        { binding: 13, resource: { buffer: this.skinVertexBuffer } },
        { binding: 14, resource: { buffer: this.jointMatricesBuffer } },
      ],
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
    dtSec = 0.016,
  ): FrameUploadTelemetry {
    if (this.disposed) {
      return { uploadedBytes: 0, drawCalls: 0, gpuUploadMs: 0 };
    }

    this.post.ensureSize(canvasWidth, canvasHeight);
    const uploadStart = performance.now();
    let uploadedBytes = 0;

    const maxSlot = world.maxSlot;
    const resized = this.ensureInstanceCapacity(Math.max(1024, maxSlot));

    // 1. Coalesced zero-copy upload of dirty chunks
    if (maxSlot > 0) {
      const mats = world.matricesView();
      const bounds = world.boundsView();
      const meta = world.metaView();

      if (resized) {
        this.device.queue.writeBuffer(this.worldMatricesBuffer, 0, mats.buffer, mats.byteOffset, maxSlot * 64);
        this.device.queue.writeBuffer(this.worldBoundsBuffer, 0, bounds.buffer, bounds.byteOffset, maxSlot * 16);
        this.device.queue.writeBuffer(this.instanceMetaBuffer, 0, meta.buffer, meta.byteOffset, maxSlot * 16);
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

    // 2. Upload active GPU skeletal joint matrices (deduplicated per skin -> 8x smaller!)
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
      const plBytes = lights.pointLights.length * 32;
      this.device.queue.writeBuffer(this.pointLightsBuffer, 0, plData.buffer, plData.byteOffset, plBytes);
      uploadedBytes += plBytes;
    }

    // 4. Upload SceneUniforms
    camera.updateMatrices();
    const shadowVP = lights.computeShadowMatrix(camera.target);
    const useShadows = this.shadowsEnabled && lights.directional.castShadow;
    const useHdrPost = this.bloomEnabled || this.ssaoEnabled || this.ssrEnabled || this.godRaysEnabled;

    const su = this.sceneUniformData;
    su.set(camera.viewProjMatrix, 0);
    su.set(shadowVP, 16);
    su[32] = camera.position[0];
    su[33] = camera.position[1];
    su[34] = camera.position[2];
    su[35] = this.iblIntensity;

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
    su[55] = this.backdropMode === 'studio' ? 1.0 : 0.0;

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

    this.device.queue.writeBuffer(this.sceneUniformBuffer, 0, su.buffer, su.byteOffset, su.byteLength);
    uploadedBytes += su.byteLength;

    // 5. Partition active batches & upload indirect templates
    const numBatches = this.batches.length;
    const opaqueBatches: BatchRecord[] = [];
    const blendBatches: BatchRecord[] = [];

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
        this.drawBatchUniformData[uBase + 3] = 0;

        prefixOffset += count;
        if (count > 0) {
          if (rec.alphaMode === ALPHA_BLEND) blendBatches.push(rec);
          else opaqueBatches.push(rec);
        }
      }

      const indirectBytes = numBatches * INDIRECT_STRIDE_BYTES;
      this.device.queue.writeBuffer(this.cameraIndirectBuffer, 0, this.indirectTemplate.buffer, 0, indirectBytes);
      this.device.queue.writeBuffer(this.batchOffsetsBuffer, 0, this.batchOffsetsData.buffer, 0, numBatches * 4);
      this.device.queue.writeBuffer(this.drawBatchUniformBuffer, 0, this.drawBatchUniformData.buffer, 0, numBatches * 256);

      if (useShadows) {
        this.device.queue.writeBuffer(this.shadowIndirectBuffer, 0, this.indirectTemplate.buffer, 0, indirectBytes);
      }

      this.cullUniformF32.set(camera.frustumPlanes, 0);
      this.cullUniformU32[24] = maxSlot;
      this.cullUniformU32[25] = numBatches;
      this.cullUniformU32[26] = 3;
      this.cullUniformU32[27] = 0;
      this.device.queue.writeBuffer(this.cameraCullUniformBuffer, 0, this.cullUniformScratch);

      if (useShadows) {
        this.cullUniformF32.set(lights.shadowFrustumPlanes, 0);
        this.cullUniformU32[24] = maxSlot;
        this.cullUniformU32[25] = numBatches;
        this.cullUniformU32[26] = 7;
        this.cullUniformU32[27] = 0;
        this.device.queue.writeBuffer(this.shadowCullUniformBuffer, 0, this.cullUniformScratch);
      }
    }

    const gpuUploadMs = performance.now() - uploadStart;
    const totalActiveBatches = opaqueBatches.length + blendBatches.length;

    // 6. Encode GPU Command Buffer
    const encoder = this.device.createCommandEncoder();

    // 6a. GPU Compute Particle Systems (500k–1M live particles on GPU!)
    for (const ps of this.gpuParticles) {
      ps.encodeCompute(encoder, timeSec, dtSec);
    }

    // 6b. GPU Compute Frustum Culling
    const workgroups = Math.ceil(maxSlot / 64);
    if (totalActiveBatches > 0 && workgroups > 0) {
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

    // 6c. Directional Shadow Pass (uses back-face culling for single-sided opaque batches!)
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
        shadowPass.setIndexBuffer(this.indexBuffer, 'uint32');
        let lastPipe: GPURenderPipeline | null = null;
        for (const b of opaqueBatches) {
          const pipe = b.skinned
            ? this.shadowSkinnedPipeline
            : b.doubleSided
              ? this.shadowStaticDoublePipeline
              : this.shadowStaticBackPipeline;
          if (pipe !== lastPipe) {
            shadowPass.setPipeline(pipe);
            lastPipe = pipe;
          }
          shadowPass.setBindGroup(0, b.skinned ? this.shadowSkinnedBG : this.shadowStaticBG, [b.batchId * 256]);
          shadowPass.drawIndexedIndirect(this.shadowIndirectBuffer, b.batchId * INDIRECT_STRIDE_BYTES);
          drawCalls++;
        }
      }
      shadowPass.end();
    }

    // 6d. Main Pass: Dual-Path (Direct-to-Swapchain SDR Fast-Path vs Cinema HDR rgba16float)
    const swapView = this.context.getCurrentTexture().createView();
    const pipes = useHdrPost ? this.hdrPipes : this.sdrPipes;

    let colorAttachment: GPURenderPassColorAttachment;
    if (useHdrPost) {
      colorAttachment =
        this.sampleCount > 1 && this.post.hdrMsaaTex
          ? {
              view: this.post.hdrMsaaTex.createView(),
              resolveTarget: this.post.hdrColorTex!.createView(),
              clearValue: { r: 0.04, g: 0.06, b: 0.1, a: 1 },
              loadOp: 'clear',
              storeOp: 'discard',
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

    const drawBatchList = (list: BatchRecord[]) => {
      if (list.length === 0) return;
      mainPass.setVertexBuffer(0, this.vertexBuffer);
      mainPass.setIndexBuffer(this.indexBuffer, 'uint32');

      let activePipe: GPURenderPipeline | null = null;
      let boundTexGroup = -1;

      for (const b of list) {
        let pipe: GPURenderPipeline;
        const needsTexGroup = b.textureGroupId !== 0 || b.skinned || b.alphaMode !== 0;
        if (!needsTexGroup) {
          pipe = b.doubleSided ? pipes.untexturedDouble : pipes.untexturedBack;
        } else if (b.skinned) {
          if (b.alphaMode === ALPHA_BLEND) pipe = pipes.skinnedBlendDouble;
          else pipe = b.doubleSided ? pipes.skinnedDouble : pipes.skinnedBack;
        } else {
          if (b.alphaMode === ALPHA_BLEND) pipe = pipes.blendDouble;
          else pipe = b.doubleSided ? pipes.opaqueDouble : pipes.opaqueBack;
        }

        if (pipe !== activePipe) {
          mainPass.setPipeline(pipe);
          activePipe = pipe;
          boundTexGroup = -1;
        }

        mainPass.setBindGroup(0, b.skinned ? this.pbrSkinnedGlobalBG : this.pbrGlobalBG, [b.batchId * 256]);
        if (needsTexGroup && b.textureGroupId !== boundTexGroup) {
          const group = this.textures.groups[b.textureGroupId] ?? this.textures.groups[0];
          mainPass.setBindGroup(1, group.bindGroup);
          boundTexGroup = b.textureGroupId;
        }
        mainPass.drawIndexedIndirect(this.cameraIndirectBuffer, b.batchId * INDIRECT_STRIDE_BYTES);
        drawCalls++;
      }
    };

    drawBatchList(opaqueBatches);
    drawBatchList(blendBatches);

    // Render GPU-Compute particle systems into shared depth buffer (1 draw call per 500k particles!)
    for (const ps of this.gpuParticles) {
      ps.encodeRender(mainPass, camera.viewMatrix, camera.viewProjMatrix, this.exposure, useHdrPost);
      drawCalls++;
    }

    mainPass.end();

    // 6e. Cinema Post-Processing (SSAO + Wet SSR + Volumetric God Rays + 4-Mip Bloom + ACES)
    if (useHdrPost) {
      // Project directional sun position to screen UV for Volumetric God Rays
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
        ssrEnabled: this.ssrEnabled,
        ssrIntensity: this.ssrIntensity,
        godRaysEnabled: this.godRaysEnabled,
        godRaysIntensity: this.godRaysIntensity,
        sunScreenUV,
        sunShaftColor: this.sunShaftColor,
        cameraPos: [camera.position[0], camera.position[1], camera.position[2]],
        viewProj: camera.viewProjMatrix,
        invViewProj: camera.invViewProjMatrix,
        vignette: this.vignette,
        saturation: this.saturation,
      });
    }

    this.device.queue.submit([encoder.finish()]);
    return { uploadedBytes, drawCalls, gpuUploadMs };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const ps of this.gpuParticles) ps.dispose();
    this.gpuParticles.clear();
    this.vertexBuffer.destroy();
    this.indexBuffer.destroy();
    this.skinVertexBuffer.destroy();
    this.jointMatricesBuffer.destroy();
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
    this.ibl.dispose();
    this.post.dispose();
    this.textures.dispose();
  }
}
