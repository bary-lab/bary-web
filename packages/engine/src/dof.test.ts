import { describe, expect, it, vi } from 'vitest';
import { computeCircleOfConfusionPx, getPostProcessShaderSources, PostProcessor } from './renderer/postprocess.js';

function ensureWebGpuGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  if (!g.GPUBufferUsage) g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
  if (!g.GPUShaderStage) g.GPUShaderStage = { FRAGMENT: 0x02 };
  if (!g.GPUTextureUsage) g.GPUTextureUsage = { RENDER_ATTACHMENT: 0x10, TEXTURE_BINDING: 0x04 };
}

function createMockDevice() {
  ensureWebGpuGlobals();
  const textures: Array<{ format: string; destroyed: boolean }> = [];
  const passes: Array<{ pipeline: unknown }> = [];
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createSampler: vi.fn(() => ({})),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createShaderModule: vi.fn(({ code }: { code: string }) => ({ code })),
    createRenderPipeline: vi.fn((desc: { fragment?: { entryPoint?: string } }) => ({
      entryPoint: desc.fragment?.entryPoint,
    })),
    createTexture: vi.fn((desc: { format: string }) => {
      const rec = { format: desc.format, destroyed: false };
      textures.push(rec);
      return {
        createView: vi.fn(() => ({})),
        destroy: vi.fn(() => {
          rec.destroyed = true;
        }),
      };
    }),
    createBindGroup: vi.fn(() => ({})),
    queue: { writeBuffer: vi.fn() },
  };
  const encoder = {
    beginRenderPass: vi.fn(() => {
      const p: { pipeline: unknown } = { pipeline: null };
      passes.push(p);
      return {
        setPipeline: vi.fn((pipe: unknown) => {
          p.pipeline = pipe;
        }),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
        end: vi.fn(),
      };
    }),
  };
  return {
    device: device as unknown as GPUDevice,
    encoder: encoder as unknown as GPUCommandEncoder,
    textures,
    passes,
  };
}

describe('Physical Thin-Lens Linear HDR Bokeh Depth of Field (v2.4.27)', () => {
  it('computes exact thin-lens Circle of Confusion radius with focus, aperture & focal-length monotonicity', () => {
    // Zero CoC at exact focus plane
    expect(computeCircleOfConfusionPx(10.0, 10.0, 2.8, 50, 12, 1080)).toBeCloseTo(0.0, 6);

    // Negative in foreground, positive in background
    const fg = computeCircleOfConfusionPx(4.0, 10.0, 2.8, 50, 12, 1080);
    const bg = computeCircleOfConfusionPx(25.0, 10.0, 2.8, 50, 12, 1080);
    expect(fg).toBeLessThan(0);
    expect(bg).toBeGreaterThan(0);

    // Wider aperture (f/1.4) yields strictly larger blur than stopped-down (f/11)
    const wide = computeCircleOfConfusionPx(25.0, 10.0, 1.4, 50, 32, 1080);
    const narrow = computeCircleOfConfusionPx(25.0, 10.0, 11.0, 50, 32, 1080);
    expect(wide).toBeGreaterThan(narrow);

    // Longer focal length (85mm) yields strictly shallower DoF than wide-angle (24mm)
    const tele = computeCircleOfConfusionPx(25.0, 10.0, 2.8, 85, 32, 1080);
    const wideAngle = computeCircleOfConfusionPx(25.0, 10.0, 2.8, 24, 32, 1080);
    expect(tele).toBeGreaterThan(wideAngle);

    // Safe clamping & non-finite guards
    expect(computeCircleOfConfusionPx(Number.NaN, 10, 2.8, 50, 12, 1080)).toBe(0);
    expect(Math.abs(computeCircleOfConfusionPx(0.05, 10, 1.4, 135, 12, 1080))).toBeLessThanOrEqual(12);
  });

  it('uses strict uniform-safe textureSampleLevel and allocates dofTex lazily only when dofEnabled is true', () => {
    const shaders = getPostProcessShaderSources();
    expect(shaders.dofSingle).toContain('fn fs_dof(');
    expect(shaders.dofSingle).toContain('textureSampleLevel(hdrTex, linSamp');
    expect(shaders.dofSingle).not.toMatch(/\btextureSample\(/);
    expect(shaders.dofMsaa).toContain('texture_depth_multisampled_2d');

    const { device, encoder, textures, passes } = createMockDevice();
    const post = new PostProcessor(device, 'bgra8unorm', 4);
    expect(post.ensureSize(1280, 720)).toBe(true);
    const baseTexCount = textures.length;

    const baseCfg = {
      exposure: 1.0,
      bloomEnabled: false,
      bloomThreshold: 1.0,
      bloomIntensity: 0.3,
      ssaoEnabled: false,
      ssaoIntensity: 0.5,
      ssrEnabled: false,
      ssrIntensity: 0.5,
      godRaysEnabled: false,
      godRaysIntensity: 0.3,
      sunScreenUV: [0.5, 0.2] as [number, number],
      sunShaftColor: [1, 0.8, 0.5] as [number, number, number],
      cameraPos: [0, 2, 10] as [number, number, number],
      viewProj: new Float32Array(16),
      invViewProj: new Float32Array(16),
      vignette: 0.1,
      saturation: 1.0,
      fxaaEnabled: false,
    };

    // Disabled -> zero extra texture allocation and zero fs_dof pass
    post.encodePostProcess(encoder, {} as GPUTextureView, 0.1, 200, { ...baseCfg, dofEnabled: false });
    expect(textures.length).toBe(baseTexCount);
    expect(passes.some((p) => (p.pipeline as { entryPoint?: string })?.entryPoint === 'fs_dof')).toBe(false);

    // Enabled -> lazily allocates 1 rgba16float dofTex and encodes fs_dof pass before composite
    post.encodePostProcess(encoder, {} as GPUTextureView, 0.1, 200, {
      ...baseCfg,
      dofEnabled: true,
      dofFocusDistance: 8.0,
      dofAperture: 1.8,
      dofFocalLength: 85,
      dofMaxBlur: 14,
    });
    expect(textures.length).toBe(baseTexCount + 1);
    expect(textures[textures.length - 1].format).toBe('rgba16float');
    expect(passes.some((p) => (p.pipeline as { entryPoint?: string })?.entryPoint === 'fs_dof')).toBe(true);

    post.dispose();
    expect(textures[textures.length - 1].destroyed).toBe(true);
  });
});
