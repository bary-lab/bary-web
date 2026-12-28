import { describe, expect, it, vi } from 'vitest';
import {
  Geometries,
  LightRig,
  MaterialTable,
  PerspectiveCamera,
  SPOT_SHADOW_MAP_SIZE,
  SPOT_SHADOW_UNIFORM_BYTES,
  WasmWorld,
  computeSpotShadowMatrix,
  exportSceneIR,
  importSceneIR,
  loadBaryWasm,
  type BarySceneIR,
  type IRSceneLike,
} from './index.js';
import { WebGPURenderer } from './renderer/pipeline.js';
import { PBR_SKINNED_WGSL, PBR_UNTEXTURED_WGSL, PBR_WGSL } from './renderer/shaders.js';
import * as THREE from './compat/three.js';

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

function createTrackingMockDevice() {
  installMockWebGpuGlobals();
  const createdTextures: Array<{ size: number[]; format: string }> = [];
  let renderPassCount = 0;

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createSampler: vi.fn(() => ({ kind: 'sampler' })),
    createShaderModule: vi.fn((desc: { code: string }) => ({ code: desc.code })),
    createBindGroupLayout: vi.fn((desc: unknown) => ({ kind: 'bgl', desc })),
    createPipelineLayout: vi.fn(() => ({ kind: 'pl' })),
    createComputePipeline: vi.fn(() => ({ kind: 'cp' })),
    createRenderPipeline: vi.fn(() => ({ kind: 'rp' })),
    createBindGroup: vi.fn((desc: unknown) => ({ kind: 'bg', desc })),
    createTexture: vi.fn((desc: { size: number[]; format: string }) => {
      createdTextures.push(desc);
      return {
        desc,
        createView: vi.fn(() => ({ kind: 'view', desc })),
        destroy: vi.fn(),
      };
    }),
    createBuffer: vi.fn((desc: { size: number }) => ({ desc, destroy: vi.fn() })),
    createCommandEncoder: vi.fn(() => ({
      copyBufferToBuffer: vi.fn(),
      copyTextureToTexture: vi.fn(),
      beginComputePass: vi.fn(() => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      })),
      beginRenderPass: vi.fn(() => {
        renderPassCount++;
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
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
    getRenderPassCount: () => renderPassCount,
    resetRenderPassCount: () => {
      renderPassCount = 0;
    },
  };
}

describe('Real-Time Perspective Spot-Light Shadow Maps (v2.4.39)', () => {
  it('computes a tight WebGPU [0, 1] perspective spot frustum enclosing points inside the beam cone', () => {
    expect(SPOT_SHADOW_MAP_SIZE).toBe(1024);
    expect(SPOT_SHADOW_UNIFORM_BYTES).toBe(80);
    expect(SPOT_SHADOW_UNIFORM_BYTES % 16).toBe(0);

    const res = computeSpotShadowMatrix({
      position: [0, 8, 0],
      direction: [0, -1, 0],
      outerConeAngle: Math.PI / 6, // 30 deg half-angle
      range: 20,
    });

    expect(res.fovYRad).toBeGreaterThan(Math.PI / 3);
    expect(res.near).toBeGreaterThanOrEqual(0.05);
    expect(res.far).toBe(20);

    // Point straight below the spotlight at y = 0 (distance = 8) projects to NDC (0, 0, z in (0, 1))
    const m = res.viewProjMatrix;
    const cx = m[12];
    const cy = m[13];
    const cz = m[14];
    const cw = m[15];
    expect(cw).toBeGreaterThan(0);
    expect(cx / cw).toBeCloseTo(0, 5);
    expect(cy / cw).toBeCloseTo(0, 5);
    expect(cz / cw).toBeGreaterThan(0.5);
    expect(cz / cw).toBeLessThan(1.0);

    // Point behind the spotlight at y = 12 has negative clip.w
    const cwBehind = m[7] * 12 + m[15];
    expect(cwBehind).toBeLessThan(0);
  });

  it('keeps sampleSpotShadowPCF8 in strict WebGPU uniform control flow across all 3 PBR shaders', () => {
    for (const src of [PBR_UNTEXTURED_WGSL, PBR_WGSL, PBR_SKINNED_WGSL]) {
      expect(src).toContain('@group(0) @binding(14) var<uniform> spotShadow: SpotShadowUniform;');
      expect(src).toContain('@group(0) @binding(15) var spotShadowMap: texture_depth_2d;');
      expect(src).toContain('fn sampleSpotShadowPCF8(');
      expect(src).toContain('let spotShadowVis = sampleSpotShadowPCF8(');

      const fnStart = src.indexOf('fn sampleSpotShadowPCF8(');
      const fnEnd = src.indexOf('fn evaluateAreaLight(', fnStart);
      expect(fnStart).toBeGreaterThan(-1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const body = src.slice(fnStart, fnEnd);
      // Only early return is the uniform guard on spotShadow.params.w <= 0.5
      expect(body).toContain('if (spotShadow.params.w <= 0.5) {\n    return 1.0;\n  }');
      expect(body).toContain('textureSampleCompare(spotShadowMap, shadowSampler, sUV, refDepth)');
    }
    expect(PBR_SKINNED_WGSL).toContain('@group(0) @binding(16) var<storage, read> skinVertices');
    expect(PBR_SKINNED_WGSL).toContain('@group(0) @binding(17) var<storage, read> jointMatrices');
  });

  it('lazily allocates the 1024x1024 spot depth map and render pass only when a shadow-casting spotlight exists', async () => {
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 64);
    const materials = new MaterialTable();
    const camera = new PerspectiveCamera({ position: [0, 4, 8], target: [0, 0, 0] });
    const lights = new LightRig();
    lights.setDirectionalLight({ castShadow: false });

    const { device, context, createdTextures, getRenderPassCount, resetRenderPassCount } =
      createTrackingMockDevice();
    const renderer = new WebGPURenderer(device, context, 'bgra8unorm', {
      antialias: false,
      shadows: true,
      bloomEnabled: false,
      ssaoEnabled: false,
      fxaaEnabled: false,
    });

    const box = renderer.registerGeometry(Geometries.box(1, 1, 1));
    const batchId = renderer.getOrCreateBatch(box.id, 0, 0, false, false, false);
    const slot = world.spawn(batchId, 0, 1.0);
    world.setPosition(slot, 0, 0.5, 0);
    world.step();

    // Frame 1: No shadow-casting spotlight -> zero 1024x1024 depth32float allocation & only main render pass
    lights.addSpotLight({
      position: [0, 6, 0],
      direction: [0, -1, 0],
      color: [1, 0.95, 0.85],
      intensity: 15,
      range: 20,
      castShadow: false,
    });
    expect(lights.findShadowCastingSpotIndex()).toBe(-1);
    resetRenderPassCount();
    renderer.renderFrame(world, camera, materials, lights, 0.016, 640, 360);
    const hasSpotTexBefore = createdTextures.some(
      (t) => t.format === 'depth32float' && t.size[0] === SPOT_SHADOW_MAP_SIZE && t.size[1] === SPOT_SHADOW_MAP_SIZE,
    );
    expect(hasSpotTexBefore).toBe(false);
    expect(getRenderPassCount()).toBe(1);

    // Frame 2: Enable castShadow on a SpotLight -> lazily allocates 1024x1024 depth32float & runs spot shadow pass!
    lights.clearPointLights();
    lights.addSpotLight({
      position: [2, 7, 2],
      direction: [-0.25, -1, -0.25],
      color: [1, 0.9, 0.7],
      intensity: 24,
      range: 25,
      outerConeAngle: Math.PI / 5,
      castShadow: true,
    });
    expect(lights.findShadowCastingSpotIndex()).toBe(0);
    resetRenderPassCount();
    renderer.renderFrame(world, camera, materials, lights, 0.032, 640, 360);
    const spotTextures = createdTextures.filter(
      (t) => t.format === 'depth32float' && t.size[0] === SPOT_SHADOW_MAP_SIZE && t.size[1] === SPOT_SHADOW_MAP_SIZE,
    );
    expect(spotTextures.length).toBe(1);
    expect(getRenderPassCount()).toBe(2); // 1 spot shadow pass + 1 main pass

    renderer.dispose();
    world.dispose();
  });

  it('exposes SpotLight.castShadow in bary/three and round-trips spot castShadow through BarySceneIR v1', async () => {
    const threeSpot = new THREE.SpotLight(0xfff0dd, 18, 30, Math.PI / 5, 0.3);
    expect(threeSpot.castShadow).toBe(false);
    threeSpot.castShadow = true;
    expect(threeSpot.castShadow).toBe(true);

    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 64);
    const materials = new MaterialTable();
    const camera = new PerspectiveCamera();
    const lights = new LightRig();
    const sceneLike: IRSceneLike = {
      world,
      camera,
      materials,
      lights,
      registerMaterial: (d) => materials.register(d),
      spawn: () => ({ slot: 0, alive: true, setVisible() {} }) as never,
      spawnGroup: () => ({ slot: 0, alive: true, setVisible() {} }) as never,
    };

    const ir: BarySceneIR = {
      schema: 'bary.scene.v1',
      version: '1.0.0',
      meta: { name: 'SpotShadowStage', generator: 'bary', upAxis: 'Y', units: 'meters' },
      environment: { background: [0.02, 0.02, 0.03], ambientIntensity: 0.2, exposure: 1.0 },
      cameras: [
        {
          id: 'cam_0',
          name: 'Main',
          position: [0, 3, 6],
          target: [0, 0, 0],
          up: [0, 1, 0],
          fovDeg: 45,
          near: 0.1,
          far: 100,
          active: true,
        },
      ],
      lights: [
        {
          id: 'spot_key',
          name: 'StageSpot',
          kind: 'spot',
          color: [1, 0.92, 0.8],
          intensity: 20,
          position: [0, 6, 3],
          direction: [0, -0.9, -0.45],
          range: 25,
          innerConeDeg: 18,
          outerConeDeg: 32,
          castShadow: true,
        },
      ],
      materials: [],
      nodes: [],
    };

    importSceneIR(ir, sceneLike);
    expect(lights.findShadowCastingSpotIndex()).toBe(0);
    expect(lights.pointLights[0].castShadow).toBe(true);

    const exported = exportSceneIR(sceneLike, { name: 'SpotShadowStage' });
    const exportedSpot = exported.lights.find((l) => l.kind === 'spot');
    expect(exportedSpot?.castShadow).toBe(true);
    world.dispose();
  });
});
