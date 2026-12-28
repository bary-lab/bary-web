import { describe, expect, it, vi } from 'vitest';
import {
  MaterialTable,
  PerspectiveCamera,
  computeDispersionIors,
  computeScreenSpaceRefractionUV,
} from './index.js';
import { PBR_SKINNED_WGSL, PBR_UNTEXTURED_WGSL, PBR_WGSL } from './renderer/shaders.js';
import { PostProcessor } from './renderer/postprocess.js';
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

function createMockDeviceForRefraction() {
  installMockWebGpuGlobals();
  const createdTextures: Array<{ size: number[]; format: string; usage: number; sampleCount?: number }> = [];
  const createdBindGroupLayouts: Array<{ entries: Array<{ binding: number; visibility: number; texture?: unknown }> }> = [];
  const copyCalls: Array<{ src: unknown; dst: unknown; size: unknown }> = [];
  const renderPassDescs: Array<GPURenderPassDescriptor> = [];

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createSampler: vi.fn(() => ({ kind: 'sampler' })),
    createShaderModule: vi.fn((desc: { code: string }) => ({ code: desc.code })),
    createBindGroupLayout: vi.fn((desc: { entries: Array<{ binding: number; visibility: number; texture?: unknown }> }) => {
      createdBindGroupLayouts.push(desc);
      return { kind: 'bgl', desc };
    }),
    createPipelineLayout: vi.fn(() => ({ kind: 'pl' })),
    createComputePipeline: vi.fn(() => ({ kind: 'cp' })),
    createRenderPipeline: vi.fn(() => ({ kind: 'rp' })),
    createBindGroup: vi.fn((desc: unknown) => ({ kind: 'bg', desc })),
    createTexture: vi.fn((desc: { size: number[]; format: string; usage: number; sampleCount?: number }) => {
      createdTextures.push(desc);
      return {
        desc,
        createView: vi.fn(() => ({ kind: 'view', tex: desc })),
        destroy: vi.fn(),
      };
    }),
    createBuffer: vi.fn((desc: { size: number }) => ({ desc, destroy: vi.fn() })),
    createCommandEncoder: vi.fn(() => ({
      copyBufferToBuffer: vi.fn(),
      copyTextureToTexture: vi.fn((src: unknown, dst: unknown, size: unknown) => {
        copyCalls.push({ src, dst, size });
      }),
      beginComputePass: vi.fn(() => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      })),
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        renderPassDescs.push(desc);
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          draw: vi.fn(),
          drawIndexed: vi.fn(),
          drawIndexedIndirect: vi.fn(),
          end: vi.fn(),
        };
      }),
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
    copyCalls,
    renderPassDescs,
  };
}

describe('Screen-Space Opaque Background Transmission Refraction (v2.4.31)', () => {
  it('enforces exact air-to-air identity (ior=1.0), convex Snell magnification, and RGB chromatic separation', () => {
    const cam = new PerspectiveCamera({
      position: [0, 0, 5],
      target: [0, 0, 0],
      fovDeg: 45,
      aspect: 16 / 9,
    });
    cam.updateMatrices();

    // 1. Air-to-air (ior = 1.0) at off-axis curved surface produces zero lateral deflection
    const pt: [number, number, number] = [0.6, 0.2, 0.8];
    const normal: [number, number, number] = [0.5, 0.0, 0.8660254];
    const air = computeScreenSpaceRefractionUV(pt, normal, cam.position, cam.viewProjMatrix, 1.0);
    // Project pt directly for exact reference screen UV
    const vp = cam.viewProjMatrix;
    const cx = vp[0] * pt[0] + vp[4] * pt[1] + vp[8] * pt[2] + vp[12];
    const cy = vp[1] * pt[0] + vp[5] * pt[1] + vp[9] * pt[2] + vp[13];
    const cw = vp[3] * pt[0] + vp[7] * pt[1] + vp[11] * pt[2] + vp[15];
    const refU = (cx / cw) * 0.5 + 0.5;
    const refV = 0.5 - (cy / cw) * 0.5;

    expect(air.u).toBeCloseTo(refU, 5);
    expect(air.v).toBeCloseTo(refV, 5);
    expect(air.fade).toBe(1.0);

    // 2. Crown glass (ior = 1.5) bends inward toward the optical axis (convex lens magnification: u < refU on +X edge)
    const glass = computeScreenSpaceRefractionUV(pt, normal, cam.position, cam.viewProjMatrix, 1.5);
    expect(glass.u).toBeLessThan(refU - 0.005);
    expect(glass.fade).toBe(1.0);

    // 3. Volume-backed crystal bends slightly more strongly than thin-walled glass
    const volumeGlass = computeScreenSpaceRefractionUV(pt, normal, cam.position, cam.viewProjMatrix, 1.5, true);
    expect(volumeGlass.u).toBeLessThan(glass.u);

    // 4. Fraunhofer RGB chromatic dispersion separates R < G < B deflection monotonically
    const [iorR, iorG, iorB] = computeDispersionIors(1.75, 1.2);
    const uvR = computeScreenSpaceRefractionUV(pt, normal, cam.position, cam.viewProjMatrix, iorR);
    const uvG = computeScreenSpaceRefractionUV(pt, normal, cam.position, cam.viewProjMatrix, iorG);
    const uvB = computeScreenSpaceRefractionUV(pt, normal, cam.position, cam.viewProjMatrix, iorB);
    expect(uvB.u).toBeLessThan(uvG.u);
    expect(uvG.u).toBeLessThan(uvR.u);

    // 5. Orthographic projection preserves exact ior=1.0 zero-shift and Snell bending
    cam.setOrthographic(2.0);
    cam.updateMatrices();
    const orthoAir = computeScreenSpaceRefractionUV(pt, normal, cam.position, cam.viewProjMatrix, 1.0);
    const orthoGlass = computeScreenSpaceRefractionUV(pt, normal, cam.position, cam.viewProjMatrix, 1.5);
    expect(orthoGlass.u).toBeLessThan(orthoAir.u - 0.005);
    expect(orthoAir.fade).toBe(1.0);
  });

  it('wires opaqueSceneTex @binding(13), drawBatch bit-1 backdrop flag, and bumped skinned bindings 14/15 into WGSL', () => {
    for (const src of [PBR_UNTEXTURED_WGSL, PBR_WGSL, PBR_SKINNED_WGSL]) {
      expect(src).toContain('@group(0) @binding(13) var opaqueSceneTex: texture_2d<f32>;');
      expect(src).toContain('fn projectRefractedUV(');
      expect(src).toContain('fn sampleOpaqueSceneBlurred(');
      expect(src).toContain('let hasOpaqueBackdrop = (drawBatch.w & 2u) != 0u;');
      expect(src).toContain('(drawBatch.w & 1u) == 0u');
    }
    expect(PBR_SKINNED_WGSL).toContain('@group(0) @binding(14) var<storage, read> skinVertices: array<SkinVertex>;');
    expect(PBR_SKINNED_WGSL).toContain('@group(0) @binding(15) var<storage, read> jointMatrices: array<mat4x4<f32>>;');
  });

  it('tracks transmissive materials on MaterialTable and lazily allocates opaqueSceneTex only on demand', () => {
    const mats = new MaterialTable();
    expect(mats.hasTransmissiveMaterials()).toBe(false);
    const glassId = mats.register({ baseColor: [0.95, 0.98, 1.0, 1.0], roughness: 0.06, transmission: 0.92, ior: 1.52 });
    expect(mats.hasTransmissiveMaterials()).toBe(true);
    mats.update(glassId, { transmission: 0.0 });
    expect(mats.hasTransmissiveMaterials()).toBe(false);

    const { device, context, createdTextures, createdBindGroupLayouts } = createMockDeviceForRefraction();
    const post = new PostProcessor(device, 'bgra8unorm', 4);
    expect(post.ensureSize(1280, 720)).toBe(true);
    // Opaque-only startup allocates ZERO opaqueSceneTex!
    expect(post.opaqueSceneTex).toBeNull();
    // hdrColorTex includes COPY_SRC for zero-recreation opaque copy
    const hdrColor = createdTextures.find(
      (t) => t.format === 'rgba16float' && t.size[0] === 1280 && t.size[1] === 720 && !t.sampleCount,
    );
    expect(hdrColor).toBeDefined();
    expect((hdrColor!.usage & GPUTextureUsage.COPY_SRC) !== 0).toBe(true);

    // Lazy allocation triggers on first transmissive frame and reuses on subsequent calls
    const first = post.ensureOpaqueSceneTex();
    expect(first.recreated).toBe(true);
    const second = post.ensureOpaqueSceneTex();
    expect(second.recreated).toBe(false);
    expect(second.texture).toBe(first.texture);

    // Resize cleanly destroys & invalidates opaqueSceneTex until next transmissive frame
    expect(post.ensureSize(1920, 1080)).toBe(true);
    expect(post.opaqueSceneTex).toBeNull();
    post.dispose();

    // Verify WebGPURenderer bind group layouts expose binding(13) opaqueSceneTex + fragment visibility on drawBatch binding(8)
    const renderer = new WebGPURenderer(device, context, 'bgra8unorm', { antialias: true });
    const pbrGlobal = createdBindGroupLayouts.find((bgl) => bgl.entries.length === 14);
    const pbrSkinned = createdBindGroupLayouts.find((bgl) => bgl.entries.length === 16);
    expect(pbrGlobal).toBeDefined();
    expect(pbrSkinned).toBeDefined();
    expect((pbrGlobal!.entries[8].visibility & GPUShaderStage.FRAGMENT) !== 0).toBe(true);
    expect(pbrGlobal!.entries[13].binding).toBe(13);
    expect(pbrSkinned!.entries[14].binding).toBe(14);
    expect(pbrSkinned!.entries[15].binding).toBe(15);
    renderer.dispose();
  });
});
