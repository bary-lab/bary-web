import { describe, expect, it, vi } from 'vitest';
import {
  LightRig,
  SCENE_UNIFORM_BYTES,
  SCENE_UNIFORM_FLOATS,
  SHADOW_MAP_SIZE,
  SHADOW_NEAR_CASCADE_RATIO,
  selectShadowCascadeAtlasUV,
} from './index.js';
import {
  PBR_SKINNED_WGSL,
  PBR_UNTEXTURED_WGSL,
  PBR_WGSL,
  SHADOW_SKINNED_WGSL,
  SHADOW_STATIC_WGSL,
} from './renderer/shaders.js';
import { WebGPURenderer } from './renderer/pipeline.js';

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

describe('2-Cascade Directional Shadow Maps (CSM) Atlas (v2.4.32)', () => {
  it('delivers 3.57x higher texel density in Cascade 0 with strict non-bleeding atlas UV partitioning', () => {
    expect(SCENE_UNIFORM_FLOATS).toBe(112);
    expect(SCENE_UNIFORM_BYTES).toBe(448);
    expect(SCENE_UNIFORM_BYTES % 16).toBe(0);

    const rig = new LightRig();
    rig.setDirectionalLight({ direction: [-0.45, -1.0, -0.35], shadowExtent: 60 });
    const csm = rig.computeShadowCascades([0, 0, 0], 60, SHADOW_MAP_SIZE);

    expect(csm.nearTexelWorldSize).toBeCloseTo(csm.farTexelWorldSize * SHADOW_NEAR_CASCADE_RATIO, 5);
    expect(csm.farTexelWorldSize / csm.nearTexelWorldSize).toBeGreaterThan(3.5);

    // Near hero subject inside 0.28x radius selects Cascade 0 (left atlas half u in [0.0005, 0.4995])
    const heroHit = selectShadowCascadeAtlasUV([2, 1, -2], csm.nearViewProj, csm.farViewProj, 0.5);
    expect(heroHit.cascade).toBe(0);
    expect(heroHit.u).toBeGreaterThanOrEqual(0.0005);
    expect(heroHit.u).toBeLessThanOrEqual(0.4995);

    // Distant world object outside Cascade 0 but inside Cascade 1 selects Cascade 1 (right half u in [0.5005, 0.9995])
    const farHit = selectShadowCascadeAtlasUV([35, 2, -20], csm.nearViewProj, csm.farViewProj, 0.5);
    expect(farHit.cascade).toBe(1);
    expect(farHit.u).toBeGreaterThanOrEqual(0.5005);
    expect(farHit.u).toBeLessThanOrEqual(0.9995);

    // Beyond far frustum returns cascade -1 (unshadowed)
    const outside = selectShadowCascadeAtlasUV([250, 0, 250], csm.nearViewProj, csm.farViewProj, 0.5);
    expect(outside.cascade).toBe(-1);
  });

  it('allocates a 4096x2048 side-by-side depth32float atlas and wires 2-cascade shaders cleanly', () => {
    installMockWebGpuGlobals();
    const createdTextures: Array<{ size: number[]; format: string }> = [];
    const device = {
      limits: { maxTextureDimension2D: 8192 },
      createSampler: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createComputePipeline: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createTexture: vi.fn((desc: { size: number[]; format: string }) => {
        createdTextures.push(desc);
        return { createView: vi.fn(() => ({})), destroy: vi.fn() };
      }),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createCommandEncoder: vi.fn(() => ({
        copyBufferToBuffer: vi.fn(),
        beginComputePass: vi.fn(() => ({ setPipeline: vi.fn(), setBindGroup: vi.fn(), dispatchWorkgroups: vi.fn(), end: vi.fn() })),
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
        finish: vi.fn(() => ({})),
      })),
      queue: { writeBuffer: vi.fn(), writeTexture: vi.fn(), submit: vi.fn() },
    } as unknown as GPUDevice;
    const context = {
      getCurrentTexture: vi.fn(() => ({ createView: vi.fn(() => ({})) })),
    } as unknown as GPUCanvasContext;

    const renderer = new WebGPURenderer(device, context, 'bgra8unorm');
    const shadowAtlas = createdTextures.find((t) => t.format === 'depth32float');
    expect(shadowAtlas).toBeDefined();
    expect(shadowAtlas!.size).toEqual([SHADOW_MAP_SIZE * 2, SHADOW_MAP_SIZE, 1]);
    renderer.dispose();

    expect(SHADOW_STATIC_WGSL).toContain('shadowCam.viewProj * worldPos');
    expect(SHADOW_SKINNED_WGSL).toContain('shadowCam.viewProj * worldPos');
    for (const src of [PBR_UNTEXTURED_WGSL, PBR_WGSL, PBR_SKINNED_WGSL]) {
      expect(src).toContain('shadowViewProjNear: mat4x4<f32>');
      expect(src).toContain('computeNormalBiasedNearShadowCoord(');
      expect(src).toContain('let atlasScale = vec2<f32>(0.5, 1.0);');
    }
  });
});
