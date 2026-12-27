import { describe, expect, it, vi } from 'vitest';
import {
  MAX_BLOOM_MIPS,
  MIN_BLOOM_MIPS,
  PostProcessor,
  computeBloomMipLevels,
  getPostProcessShaderSources,
} from './index.js';

function createMockPostDevice() {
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
    g.GPUBufferUsage = { COPY_SRC: 0x04, COPY_DST: 0x08, UNIFORM: 0x40, STORAGE: 0x80 };
  }
  if (!g.GPUShaderStage) {
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  }

  let maxDynamicOffset = 0;
  let renderPasses = 0;
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createSampler: vi.fn(() => ({ kind: 'sampler' })),
    createShaderModule: vi.fn((desc: { code: string }) => ({ code: desc.code })),
    createBindGroupLayout: vi.fn(() => ({ kind: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ kind: 'pl' })),
    createRenderPipeline: vi.fn(() => ({ kind: 'rp' })),
    createBindGroup: vi.fn(() => ({ kind: 'bg' })),
    createTexture: vi.fn((desc: { size: number[]; format: string }) => ({
      desc,
      createView: vi.fn(() => ({ kind: 'view' })),
      destroy: vi.fn(),
    })),
    createBuffer: vi.fn((desc: { size: number }) => ({ desc, destroy: vi.fn() })),
    queue: { writeBuffer: vi.fn(), submit: vi.fn() },
  };
  const encoder = {
    beginRenderPass: vi.fn(() => {
      renderPasses++;
      return {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn((_idx: number, _bg: unknown, dyn?: number[]) => {
          if (dyn && dyn[0] !== undefined) {
            maxDynamicOffset = Math.max(maxDynamicOffset, dyn[0]);
          }
        }),
        draw: vi.fn(),
        end: vi.fn(),
      };
    }),
  };

  return {
    device: device as unknown as GPUDevice,
    encoder: encoder as unknown as GPUCommandEncoder,
    getStats: () => ({ maxDynamicOffset, renderPasses }),
  };
}

describe('Resolution-Independent Adaptive Cinema Bloom Pyramid (v2.4.8)', () => {
  it('converges to identical ~60x33 coarsest mip grid across 1080p, 4K, and 8K', () => {
    expect(MIN_BLOOM_MIPS).toBe(4);
    expect(MAX_BLOOM_MIPS).toBe(7);

    expect(computeBloomMipLevels(1280, 720)).toBe(4);
    expect(computeBloomMipLevels(1920, 1080)).toBe(5);
    expect(computeBloomMipLevels(3840, 2160)).toBe(6);
    expect(computeBloomMipLevels(7680, 4320)).toBe(7);

    // Coarsest grid dimensions across 1080p, 4K, and 8K are bit-identical (60x33)
    const coarsest = (w: number, h: number) => {
      const mips = computeBloomMipLevels(w, h);
      let bw = Math.max(1, w >> 1);
      let bh = Math.max(1, h >> 1);
      for (let i = 1; i < mips; i++) {
        bw = Math.max(1, bw >> 1);
        bh = Math.max(1, bh >> 1);
      }
      return [bw, bh];
    };
    expect(coarsest(1920, 1080)).toEqual([60, 33]);
    expect(coarsest(3840, 2160)).toEqual([60, 33]);
    expect(coarsest(7680, 4320)).toEqual([60, 33]);
  });

  it('emits Karis luminance prefilter and 13-tap Jimenez downsample kernels in WGSL', () => {
    const shaders = getPostProcessShaderSources();
    expect(shaders.blur).toContain('fn karisWeight(');
    expect(shaders.blur).toContain('13-tap Jimenez');
    expect(shaders.blur).toContain('0.03125');
    expect(shaders.blur).toContain('0.0625');
    expect(shaders.blur).toContain('0.125');
  });

  it('allocates 6 mips at 4K and executes all down/up passes inside 16x256B uniform buffer bounds', () => {
    const { device, encoder, getStats } = createMockPostDevice();
    const post = new PostProcessor(device, 'bgra8unorm', 4);
    expect(post.ensureSize(3840, 2160)).toBe(true);
    expect(post.bloomMipCount).toBe(6);

    const idMat = new Float32Array(16);
    idMat[0] = idMat[5] = idMat[10] = idMat[15] = 1;
    post.encodePostProcess(encoder, { kind: 'swap' } as unknown as GPUTextureView, 0.1, 500, {
      exposure: 1.0,
      bloomEnabled: true,
      bloomThreshold: 1.0,
      bloomIntensity: 0.3,
      ssaoEnabled: true,
      ssaoIntensity: 0.6,
      ssrEnabled: false,
      ssrIntensity: 0.0,
      godRaysEnabled: false,
      godRaysIntensity: 0.0,
      sunScreenUV: [0.5, 0.5],
      sunShaftColor: [1, 1, 1],
      cameraPos: [0, 2, 5],
      viewProj: idMat,
      invViewProj: idMat,
      vignette: 0.15,
      saturation: 1.05,
      toneMapping: 'agx-punchy',
    });

    const stats = getStats();
    // 2 SSAO + 1 prefilter + 5 down + 5 up + 1 composite = 14 passes
    expect(stats.renderPasses).toBe(14);
    // Max dynamic uniform slot for 6 mips is slot 2 + 5 + 4 = 11 -> offset 11*256 = 2816 < 4096
    expect(stats.maxDynamicOffset).toBe(11 * 256);
    expect(stats.maxDynamicOffset + 256).toBeLessThanOrEqual(16 * 256);

    post.dispose();
  });
});
