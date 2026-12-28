import { describe, expect, it } from 'vitest';
import {
  PostProcessor,
  computePerceptualLuma,
  getPostProcessShaderSources,
} from './renderer/postprocess.js';

function createMockGpuDevice() {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.GPUBufferUsage) g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };
  if (!g.GPUShaderStage) g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  if (!g.GPUTextureUsage) g.GPUTextureUsage = { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 };
  const createdTextures: Array<{ format: string; size: number[]; destroyed: boolean }> = [];
  const createdBuffers: Array<{ size: number; destroyed: boolean }> = [];
  const passPipelines: string[] = [];

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createSampler: () => ({}),
    createBuffer: (desc: { size: number }) => {
      const b = { size: desc.size, destroyed: false, destroy() { this.destroyed = true; } };
      createdBuffers.push(b);
      return b;
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: (desc: { code: string }) => ({ code: desc.code }),
    createRenderPipeline: (desc: { fragment?: { entryPoint?: string } }) => ({
      entryPoint: desc.fragment?.entryPoint ?? 'unknown',
    }),
    createTexture: (desc: { format: string; size: number[] }) => {
      const t = {
        format: desc.format,
        size: desc.size,
        destroyed: false,
        createView: () => ({}),
        destroy() { this.destroyed = true; },
      };
      createdTextures.push(t);
      return t;
    },
    createBindGroup: () => ({}),
    queue: { writeBuffer: () => {} },
  };

  const encoder = {
    beginRenderPass: () => ({
      setPipeline(p: { entryPoint: string }) { passPipelines.push(p.entryPoint); },
      setBindGroup() {},
      draw() {},
      end() {},
    }),
  };

  return { device: device as unknown as GPUDevice, encoder: encoder as unknown as GPUCommandEncoder, createdTextures, createdBuffers, passPipelines };
}

describe('FXAA 3.11 Post-Tonemap Sub-Pixel & Edge Anti-Aliasing (v2.4.23)', () => {
  it('computes Rec.601 sRGB perceptual luma accurately and clamps out-of-range inputs', () => {
    expect(computePerceptualLuma(0, 0, 0)).toBe(0);
    expect(computePerceptualLuma(1, 1, 1)).toBeCloseTo(1, 6);
    expect(computePerceptualLuma(0, 1, 0)).toBeCloseTo(0.587, 6);
    expect(computePerceptualLuma(1, 0, 0)).toBeCloseTo(0.299, 6);
    expect(computePerceptualLuma(0, 0, 1)).toBeCloseTo(0.114, 6);
    expect(computePerceptualLuma(-2, 5, Number.NaN)).toBeCloseTo(0.587, 6);
  });

  it('embeds uniform-safe FXAA 3.11 WGSL and lazily allocates ldrFxaaTex only when fxaaEnabled is true', () => {
    const sources = getPostProcessShaderSources();
    expect(sources.composite).toContain('fn fs_composite_luma(');
    expect(sources.fxaa).toContain('fn fs_fxaa(');
    expect(sources.fxaa).toContain('textureSampleLevel(ldrTex, linSamp,');
    expect(sources.fxaa).toContain('var steps = array<f32, 4>(1.5, 2.0, 4.0, 8.0);');

    const { device, encoder, createdTextures, createdBuffers, passPipelines } = createMockGpuDevice();
    const post = new PostProcessor(device, 'bgra8unorm', 1);
    expect(post.ensureSize(1280, 720)).toBe(true);

    const baseCfg = {
      exposure: 1.0,
      bloomEnabled: false,
      bloomThreshold: 1.0,
      bloomIntensity: 0.3,
      ssaoEnabled: false,
      ssaoIntensity: 0.6,
      ssrEnabled: false,
      ssrIntensity: 0.5,
      godRaysEnabled: false,
      godRaysIntensity: 0.4,
      sunScreenUV: [0.5, 0.2] as [number, number],
      sunShaftColor: [1, 0.8, 0.5] as [number, number, number],
      cameraPos: [0, 2, 5] as [number, number, number],
      viewProj: new Float32Array(16),
      invViewProj: new Float32Array(16),
      vignette: 0.15,
      saturation: 1.05,
    };

    const texBefore = createdTextures.length;
    post.encodePostProcess(encoder, {} as GPUTextureView, 0.1, 200, { ...baseCfg, fxaaEnabled: false });
    expect(createdTextures.length).toBe(texBefore); // zero extra VRAM when FXAA disabled
    expect(passPipelines).toEqual(['fs_composite']);

    passPipelines.length = 0;
    post.encodePostProcess(encoder, {} as GPUTextureView, 0.1, 200, { ...baseCfg, fxaaEnabled: true });
    expect(createdTextures.length).toBe(texBefore + 1); // lazily allocates single rgba8unorm LDR target
    expect(createdTextures[createdTextures.length - 1].format).toBe('rgba8unorm');
    expect(passPipelines).toEqual(['fs_composite_luma', 'fs_fxaa']);

    post.dispose();
    expect(createdTextures.every((t) => t.destroyed)).toBe(true);
    expect(createdBuffers.every((b) => b.destroyed)).toBe(true);
  });
});
