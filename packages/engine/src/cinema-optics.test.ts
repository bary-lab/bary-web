import { describe, expect, it, vi } from 'vitest';
import {
  computeChromaticAberrationOffset,
  getPostProcessShaderSources,
  PostProcessor,
} from './renderer/postprocess.js';

function installMockGpuGlobals() {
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
      UNIFORM: 0x40,
      STORAGE: 0x80,
    };
  }
  if (!g.GPUShaderStage) {
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  }
}

describe('Cinema Lens Optics: Chromatic Aberration, Film Grain & Contrast Grading (v2.4.37)', () => {
  it('computes symmetric radial chromatic aberration UV shifts with exact zero at screen center', () => {
    expect(computeChromaticAberrationOffset(0.5, 0.5, 0.8)).toEqual([0, 0]);
    expect(computeChromaticAberrationOffset(1.0, 1.0, 0.0)).toEqual([0, 0]);
    expect(computeChromaticAberrationOffset(Number.NaN, 0.5, 0.5)).toEqual([0, 0]);

    const [duMid, dvMid] = computeChromaticAberrationOffset(0.75, 0.5, 1.0);
    const [duEdge, dvEdge] = computeChromaticAberrationOffset(1.0, 0.5, 1.0);
    expect(dvMid).toBe(0);
    expect(dvEdge).toBe(0);
    expect(duMid).toBeGreaterThan(0);
    // Cubic radial scaling (dx * r^2) -> edge at dx=0.5 is 8x shift of midpoint at dx=0.25
    expect(duEdge / duMid).toBeCloseTo(8.0, 5);

    const [duNeg, dvNeg] = computeChromaticAberrationOffset(0.0, 0.0, 0.5);
    const [duPos, dvPos] = computeChromaticAberrationOffset(1.0, 1.0, 0.5);
    expect(duNeg).toBeCloseTo(-duPos, 6);
    expect(dvNeg).toBeCloseTo(-dvPos, 6);
  });

  it('allocates 48-byte CompositeParams and uploads contrast, chromatic aberration, film grain & advancing frame seed', () => {
    installMockGpuGlobals();
    const createdBuffers: Array<{ size: number }> = [];
    const compositeWrites: Float32Array[] = [];
    let compositeBufRef: unknown = null;

    const device = {
      limits: { maxTextureDimension2D: 8192 },
      createSampler: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createTexture: vi.fn(() => ({ createView: vi.fn(() => ({})), destroy: vi.fn() })),
      createBuffer: vi.fn((desc: { size: number }) => {
        const b = { size: desc.size, destroy: vi.fn() };
        createdBuffers.push(desc);
        if (desc.size === 48) compositeBufRef = b;
        return b;
      }),
      queue: {
        writeBuffer: vi.fn((buf: unknown, _offset: number, data: ArrayBufferView) => {
          if (buf === compositeBufRef && data instanceof Float32Array) {
            compositeWrites.push(new Float32Array(data));
          }
        }),
      },
    } as unknown as GPUDevice;

    const post = new PostProcessor(device, 'bgra8unorm', 1);
    expect(createdBuffers.some((b) => b.size === 48)).toBe(true);
    post.ensureSize(320, 180, true);

    const enc = {
      beginRenderPass: vi.fn(() => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
        end: vi.fn(),
      })),
    } as unknown as GPUCommandEncoder;
    const swapView = {} as GPUTextureView;
    const idMat = new Float32Array(16);

    const cfg = {
      exposure: 1.1,
      bloomEnabled: false,
      bloomThreshold: 1.0,
      bloomIntensity: 0.2,
      ssaoEnabled: false,
      ssaoIntensity: 0.5,
      ssrEnabled: false,
      ssrIntensity: 0.0,
      godRaysEnabled: false,
      godRaysIntensity: 0.0,
      sunScreenUV: [0.5, 0.2] as [number, number],
      sunShaftColor: [1, 1, 1] as [number, number, number],
      cameraPos: [0, 2, 5] as [number, number, number],
      viewProj: idMat,
      invViewProj: idMat,
      vignette: 0.2,
      saturation: 1.08,
      contrast: 1.14,
      chromaticAberration: 0.35,
      filmGrain: 0.22,
    };

    post.encodePostProcess(enc, swapView, 0.1, 100, cfg);
    post.encodePostProcess(enc, swapView, 0.1, 100, cfg);
    expect(compositeWrites.length).toBe(2);
    expect(compositeWrites[0][5]).toBeCloseTo(1.14, 5);
    expect(compositeWrites[0][8]).toBeCloseTo(0.35, 5);
    expect(compositeWrites[0][9]).toBeCloseTo(0.22, 5);
    expect(compositeWrites[1][10]).toBe(compositeWrites[0][10] + 1);

    const shaders = getPostProcessShaderSources();
    expect(shaders.composite).toContain('optics: vec4<f32>');
    expect(shaders.composite).toContain('let caOff = d * (r2 * u.optics.x * 0.015);');
    expect(shaders.composite).toContain('let midWeight = clamp(4.0 * sLuma * (1.0 - sLuma), 0.15, 1.0);');
    expect(shaders.composite).toContain('abs(u.extras.y - 1.0) > 0.0005');
    post.dispose();
  });
});
