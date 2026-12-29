import { describe, expect, it, vi } from 'vitest';
import {
  BARY_VERSION,
  IBLResources,
  IBL_SHADER_SOURCES,
  SCENE_UNIFORM_BYTES,
  SCENE_UNIFORM_FLOATS,
  computeBackgroundMipLod,
  packBackdropModeId,
  rotateEnvDirection,
} from './index.js';
import { PBR_WGSL, SKY_WGSL } from './renderer/shaders.js';
import { WebGPURenderer } from './renderer/pipeline.js';
import { encodeRadianceHDR } from './renderer/hdr.js';

function installMockWebGpuGlobals() {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.GPUTextureUsage) {
    g.GPUTextureUsage = {
      COPY_SRC: 0x01,
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      STORAGE_BINDING: 0x08,
      RENDER_ATTACHMENT: 0x10,
    };
  }
  if (!g.GPUBufferUsage) {
    g.GPUBufferUsage = {
      COPY_SRC: 0x04,
      COPY_DST: 0x08,
      INDEX: 0x10,
      VERTEX: 0x20,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      INDIRECT: 0x100,
    };
  }
  if (!g.GPUShaderStage) {
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  }
}

function createFullMockDevice() {
  installMockWebGpuGlobals();
  const createdTextures: Array<{ size: number[]; format: string; mipLevelCount?: number }> = [];
  const createdBindGroupLayouts: Array<{ entries: Array<{ binding: number; texture?: unknown; sampler?: unknown }> }> = [];

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createSampler: vi.fn(() => ({ kind: 'sampler' })),
    createShaderModule: vi.fn((desc: { code: string }) => ({ code: desc.code })),
    createBindGroupLayout: vi.fn((desc: { entries: Array<{ binding: number; texture?: unknown; sampler?: unknown }> }) => {
      createdBindGroupLayouts.push(desc);
      return { kind: 'bgl', desc };
    }),
    createPipelineLayout: vi.fn(() => ({ kind: 'pl' })),
    createComputePipeline: vi.fn(() => ({ kind: 'cp' })),
    createRenderPipeline: vi.fn(() => ({ kind: 'rp' })),
    createBindGroup: vi.fn((desc: unknown) => ({ kind: 'bg', desc })),
    createTexture: vi.fn((desc: { size: number[]; format: string; mipLevelCount?: number }) => {
      createdTextures.push(desc);
      return {
        desc,
        createView: vi.fn(() => ({ kind: 'view' })),
        destroy: vi.fn(),
      };
    }),
    createBuffer: vi.fn((desc: { size: number }) => ({ desc, destroy: vi.fn() })),
    createCommandEncoder: vi.fn(() => ({
      copyBufferToBuffer: vi.fn(),
      beginComputePass: vi.fn(() => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      })),
      beginRenderPass: vi.fn(() => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        draw: vi.fn(),
        drawIndexedIndirect: vi.fn(),
        end: vi.fn(),
      })),
      finish: vi.fn(() => ({ kind: 'cmdbuf' })),
    })),
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(),
      submit: vi.fn(),
    },
  };

  const context = {
    getCurrentTexture: vi.fn(() => ({ createView: vi.fn(() => ({ kind: 'swapView' })) })),
  };

  return {
    device: device as unknown as GPUDevice,
    context: context as unknown as GPUCanvasContext,
    createdTextures,
    createdBindGroupLayouts,
  };
}

describe('PMREM HDRI Environment Skybox & 256x256 Sharp Cubemaps (v2.4.7)', () => {
  it('maintains 16-byte WGSL uniform alignment and encodes backdrop modes accurately', () => {
    expect(BARY_VERSION).toMatch(/^2\.4\.\d+$/);
    expect(SCENE_UNIFORM_FLOATS).toBe(112);
    expect(SCENE_UNIFORM_BYTES).toBe(448);
    expect(SCENE_UNIFORM_BYTES % 16).toBe(0);

    expect(packBackdropModeId('sky')).toBe(0.0);
    expect(packBackdropModeId('studio')).toBe(1.0);
    expect(packBackdropModeId('hdri')).toBe(2.0);

    expect(computeBackgroundMipLod(0.0, 6)).toBe(0.0);
    expect(computeBackgroundMipLod(0.5, 6)).toBeCloseTo(2.5, 6);
    expect(computeBackgroundMipLod(1.0, 6)).toBe(5.0);
    expect(computeBackgroundMipLod(-2.0, 6)).toBe(0.0);
    expect(computeBackgroundMipLod(9.0, 6)).toBe(5.0);
    expect(computeBackgroundMipLod(Number.NaN, 6)).toBe(0.0);
  });

  it('wires cubemap bindings, blur LOD, intensity, and yaw rotation into SKY_WGSL', () => {
    expect(SKY_WGSL).toContain('@group(0) @binding(1) var envMap: texture_cube<f32>;');
    expect(SKY_WGSL).toContain('@group(0) @binding(2) var envSampler: sampler;');
    expect(SKY_WGSL).toContain('backgroundParams: vec4<f32>');
    expect(SKY_WGSL).toContain('if (scene.skyHorizon.w > 1.5)');
    expect(SKY_WGSL).toContain('textureSampleLevel(envMap, envSampler, rotDir, lod)');
    expect(IBL_SHADER_SOURCES.envPrefilter).toContain('if (params.roughness <= 0.005)');
    // PBR IBL must rotate irradiance, specular, refraction, sheen, and clearcoat identically to SKY_WGSL
    expect(PBR_WGSL).toContain('textureSampleLevel(irradianceCubemap, iblSampler, envN, 0.0)');
    expect(PBR_WGSL).toContain('textureSampleLevel(envCubemap, iblSampler, envR, roughness * MAX_IBL_LOD)');
    expect(PBR_WGSL).toContain('textureSampleLevel(envCubemap, iblSampler, envTDir, refrLod)');
    expect(PBR_WGSL).toContain('textureSampleLevel(envCubemap, iblSampler, envRcc, ccRough * MAX_IBL_LOD)');

    // Verify CPU mirror `rotateEnvDirection` matches +90 deg and 180 deg Y-axis HDRI yaw
    const d0 = rotateEnvDirection([1, 0, 0], 0);
    expect(d0[0]).toBeCloseTo(1, 6);
    expect(d0[2]).toBeCloseTo(0, 6);
    const d90 = rotateEnvDirection([1, 0, 0], Math.PI / 2);
    expect(d90[0]).toBeCloseTo(0, 6);
    expect(d90[2]).toBeCloseTo(-1, 6);
    const d180 = rotateEnvDirection([0, 0, 1], Math.PI);
    expect(d180[2]).toBeCloseTo(-1, 6);
  });

  it('allocates 256x256x6 sharp PMREM cubemaps in IBLResources', () => {
    const { device, createdTextures } = createFullMockDevice();
    const ibl = new IBLResources(device);
    const cubeTex = createdTextures.find((t) => t.size[2] === 6 && t.mipLevelCount === 6);
    expect(cubeTex).toBeDefined();
    expect(cubeTex?.size).toEqual([256, 256, 6]);
    ibl.dispose();
  });

  it('switches backdropMode to hdri on setEnvironmentHDR({ asBackground: true }) and preserves options snapshot', () => {
    const { device, context, createdBindGroupLayouts } = createFullMockDevice();
    const renderer = new WebGPURenderer(device, context, 'bgra8unorm', {
      backdropMode: 'sky',
      backgroundBlurriness: 0.1,
      backgroundIntensity: 1.25,
      backgroundRotation: 0.5,
    });

    // Confirm sky bind group layout binds uniform + cube texture + filtering sampler
    const skyLayoutDesc = createdBindGroupLayouts.find(
      (bgl) =>
        bgl.entries.length === 3 &&
        bgl.entries[1]?.texture &&
        (bgl.entries[1].texture as { viewDimension?: string }).viewDimension === 'cube',
    );
    expect(skyLayoutDesc).toBeDefined();

    // Verify initial snapshot preserves all background controls
    const snap0 = renderer.getRendererOptionsSnapshot();
    expect(snap0.backdropMode).toBe('sky');
    expect(snap0.backgroundBlurriness).toBeCloseTo(0.1, 6);
    expect(snap0.backgroundIntensity).toBeCloseTo(1.25, 6);
    expect(snap0.backgroundRotation).toBeCloseTo(0.5, 6);

    // Encode a small synthetic HDR and apply with asBackground: true
    const w = 8;
    const h = 4;
    const rgba = new Float32Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 2.0;
      rgba[i * 4 + 1] = 1.5;
      rgba[i * 4 + 2] = 1.0;
      rgba[i * 4 + 3] = 1.0;
    }
    const hdrBytes = encodeRadianceHDR(w, h, rgba);
    renderer.setEnvironmentHDR(hdrBytes, {
      asBackground: true,
      backgroundBlurriness: 0.35,
      backgroundIntensity: 0.9,
      backgroundRotation: Math.PI / 4,
    });

    const snap1 = renderer.getRendererOptionsSnapshot();
    expect(snap1.backdropMode).toBe('hdri');
    expect(snap1.backgroundBlurriness).toBeCloseTo(0.35, 6);
    expect(snap1.backgroundIntensity).toBeCloseTo(0.9, 6);
    expect(snap1.backgroundRotation).toBeCloseTo(Math.PI / 4, 6);

    renderer.dispose();
  });
});
