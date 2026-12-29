import { describe, expect, it, vi } from 'vitest';
import {
  Geometries,
  packVertexColorsUnorm8,
} from './index.js';
import { PBR_SKINNED_WGSL, PBR_UNTEXTURED_WGSL, PBR_WGSL } from './renderer/shaders.js';
import { WebGPURenderer } from './renderer/pipeline.js';
import { BARY_SCENE_IR_SCHEMA, BARY_SCENE_IR_VERSION, validateSceneIR, type BarySceneIR } from './ir/schema.js';
import { buildGeometryFromIR } from './ir/bridge.js';
import { exportSceneToHTML } from './export/htmlExporter.js';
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

describe('glTF 2.0 COLOR_0 Per-Vertex Color Pipeline (v2.4.33)', () => {
  it('packs default identity, RGB, RGBA, clamped, and NaN vertex colors into unorm8x4 bytes', () => {
    const def = packVertexColorsUnorm8(undefined, 3);
    expect(Array.from(def)).toEqual([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255]);

    const rgb = packVertexColorsUnorm8(new Float32Array([1.0, 0.5, 0.0, -0.5, 1.5, Number.NaN]), 2);
    expect(Array.from(rgb)).toEqual([255, 128, 0, 255, 0, 255, 255, 255]);

    const rgba = packVertexColorsUnorm8(new Float32Array([0.2, 0.4, 0.6, 0.5]), 1);
    expect(Array.from(rgba)).toEqual([51, 102, 153, 128]);
  });

  it('wires slot-1 unorm8x4 COLOR_0 attribute into all 3 WebGPU PBR pipelines and uploads packed colors', () => {
    installMockWebGpuGlobals();
    const renderPipelines: Array<{ vertex?: { buffers?: Array<{ arrayStride: number; attributes: Array<{ shaderLocation: number; format: string }> }> } }> = [];
    const writeBufferCalls: Array<{ buf: unknown; offset: number; len: number }> = [];

    const device = {
      limits: { maxTextureDimension2D: 8192 },
      createSampler: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createComputePipeline: vi.fn(() => ({})),
      createRenderPipeline: vi.fn((desc: { vertex?: { buffers?: Array<{ arrayStride: number; attributes: Array<{ shaderLocation: number; format: string }> }> } }) => {
        renderPipelines.push(desc);
        return {};
      }),
      createBindGroup: vi.fn(() => ({})),
      createTexture: vi.fn(() => ({ createView: vi.fn(() => ({})), destroy: vi.fn() })),
      createBuffer: vi.fn((desc: { size: number }) => ({ size: desc.size, destroy: vi.fn() })),
      createCommandEncoder: vi.fn(() => ({
        copyBufferToBuffer: vi.fn(),
        beginComputePass: vi.fn(() => ({ setPipeline: vi.fn(), setBindGroup: vi.fn(), dispatchWorkgroups: vi.fn(), end: vi.fn() })),
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
        finish: vi.fn(() => ({})),
      })),
      queue: {
        writeBuffer: vi.fn((buf: unknown, offset: number, _data: ArrayBufferLike, _byteOff?: number, len?: number) => {
          writeBufferCalls.push({ buf, offset, len: len ?? 0 });
        }),
        writeTexture: vi.fn(),
        submit: vi.fn(),
      },
    } as unknown as GPUDevice;
    const context = {
      getCurrentTexture: vi.fn(() => ({ createView: vi.fn(() => ({})) })),
    } as unknown as GPUCanvasContext;

    const renderer = new WebGPURenderer(device, context, 'bgra8unorm');
    const colorSlotPipes = renderPipelines.filter(
      (p) =>
        p.vertex?.buffers?.length === 2 &&
        p.vertex.buffers[1].arrayStride === 4 &&
        p.vertex.buffers[1].attributes[0]?.shaderLocation === 5 &&
        p.vertex.buffers[1].attributes[0]?.format === 'unorm8x4',
    );
    // All 15 HDR + 15 SDR PBR + 2 ALPHA_MASK cutout shadow pipelines bind slot-1 unorm8x4 COLOR_0
    expect(colorSlotPipes.length).toBe(32);

    const box = new THREE.BoxGeometry(1, 1, 1);
    const vCount = box._baryGeo.vertexCount;
    const rgb = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      rgb[i * 3] = 0.8;
      rgb[i * 3 + 1] = 0.2;
      rgb[i * 3 + 2] = 0.4;
    }
    box.setVertexColors(rgb);
    expect(box._baryGeo.colors?.length).toBe(vCount * 4);
    expect(box._baryGeo.colors?.[3]).toBe(1.0);

    const beforeWrites = writeBufferCalls.length;
    renderer.registerGeometry(box._baryGeo);
    // registerGeometry writes vertexBuffer, vertexColorBuffer (vCount * 4 B), and indexBuffer
    const added = writeBufferCalls.slice(beforeWrites);
    expect(added.some((w) => w.len === vCount * 4)).toBe(true);
    renderer.dispose();

    // Verify all 3 PBR WGSL shaders multiply baseColor & alpha by @location(5) color
    for (const src of [PBR_UNTEXTURED_WGSL, PBR_WGSL, PBR_SKINNED_WGSL]) {
      expect(src).toContain('@location(5) color: vec4<f32>');
      expect(src).toContain('out.vertColor = in.color;');
      expect(src).toContain('mat.baseColor.a * in.vertColor.a');
      expect(src).toContain('mat.baseColor.rgb * in.vertColor.rgb');
    }

    // Default GeometryData without colors still works seamlessly
    const plain = Geometries.plane(2, 2);
    expect(plain.colors).toBeUndefined();
  });

  it('round-trips meshInline params.colors (RGB & RGBA) through BarySceneIR v1 and zero-CDN HTML viewer (v2.4.35)', () => {
    const geoRgb = buildGeometryFromIR({
      kind: 'meshInline',
      params: {
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        colors: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        indices: [0, 1, 2],
      },
    });
    expect(geoRgb.colors).toBeInstanceOf(Float32Array);
    expect(Array.from(geoRgb.colors!)).toEqual([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]);

    const geoRgba = buildGeometryFromIR({
      kind: 'meshInline',
      params: {
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        colors: [1.5, -0.2, 0.5, 0.75, 0.2, 0.8, 0.4, 0.5, 0.1, 0.2, 0.9, 1.0],
      },
    });
    expect(geoRgba.colors?.length).toBe(12);
    expect(geoRgba.colors?.[0]).toBe(1);
    expect(geoRgba.colors?.[1]).toBe(0);
    expect(geoRgba.colors?.[3]).toBeCloseTo(0.75, 5);

    const geoNoCol = buildGeometryFromIR({
      kind: 'meshInline',
      params: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] },
    });
    expect(geoNoCol.colors).toBeUndefined();
    // Missing normals synthesize exact triangle normal (+Z) and unit orthonormal tangent (v2.4.81)
    expect(geoNoCol.vertices[3]).toBeCloseTo(0, 5);
    expect(geoNoCol.vertices[4]).toBeCloseTo(0, 5);
    expect(geoNoCol.vertices[5]).toBeCloseTo(1, 5);
    const dotNT =
      geoNoCol.vertices[3] * geoNoCol.vertices[10] +
      geoNoCol.vertices[4] * geoNoCol.vertices[11] +
      geoNoCol.vertices[5] * geoNoCol.vertices[12];
    expect(Math.abs(dotNT)).toBeLessThan(1e-5);
    expect(Math.hypot(geoNoCol.vertices[10], geoNoCol.vertices[11], geoNoCol.vertices[12])).toBeCloseTo(1, 5);

    // +X facing triangle also receives a non-degenerate tangent perpendicular to +X, and OOB indices are filtered
    const geoXFace = buildGeometryFromIR({
      kind: 'meshInline',
      params: {
        positions: [0, 0, 0, 0, 1, 0, 0, 0, -1],
        indices: [0, 1, 2, 0, 1, 999],
      },
    });
    expect(geoXFace.indexCount).toBe(3);
    expect(geoXFace.vertices[3]).toBeCloseTo(-1, 5);
    expect(Math.abs(geoXFace.vertices[10])).toBeLessThan(1e-5);
    expect(Math.hypot(geoXFace.vertices[10], geoXFace.vertices[11], geoXFace.vertices[12])).toBeCloseTo(1, 5);

    // BufferGeometry.scale() invalidates cached boundingSphere
    const scaledBox = new THREE.BoxGeometry(1, 1, 1);
    const sBefore = scaledBox.computeBoundingSphere().radius;
    scaledBox.scale(3, 3, 3);
    expect(scaledBox.boundingSphere).toBeNull();
    expect(scaledBox.computeBoundingSphere().radius).toBeCloseTo(sBefore * 3, 4);

    const ir: BarySceneIR = {
      schema: BARY_SCENE_IR_SCHEMA,
      version: BARY_SCENE_IR_VERSION,
      meta: { name: 'VertexColorIR', generator: 'bary', upAxis: 'Y', units: 'meters' },
      environment: { background: [0.05, 0.06, 0.08], ambientIntensity: 0.35, exposure: 1.0 },
      cameras: [
        {
          id: 'cam_main',
          name: 'MainCam',
          position: [0, 0.5, 3],
          target: [0.3, 0.3, 0],
          up: [0, 1, 0],
          fovDeg: 45,
          near: 0.1,
          far: 100,
          active: true,
        },
      ],
      lights: [
        { id: 'sun', name: 'Sun', kind: 'directional', color: [1, 1, 1], intensity: 2.5, direction: [-0.3, -0.8, -0.5], castShadow: true },
      ],
      materials: [
        { id: 'mat_white', name: 'White', baseColor: [1, 1, 1, 1], metallic: 0.0, roughness: 0.4 },
      ],
      nodes: [
        {
          id: 'tri_vc',
          name: 'ColoredTri',
          parentId: null,
          position: [0, 0, 0],
          rotationQuat: [0, 0, 0, 1],
          scale: [1, 1, 1],
          visible: true,
          materialId: 'mat_white',
          geometry: {
            kind: 'meshInline',
            params: {
              positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
              normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
              colors: [1, 0.1, 0.1, 1, 0.1, 1, 0.1, 1, 0.1, 0.1, 1, 1],
              indices: [0, 1, 2],
            },
          },
        },
      ],
    };
    const val = validateSceneIR(ir);
    expect(val.ok).toBe(true);
    expect(val.errors).toEqual([]);

    const exported = exportSceneToHTML(ir);
    expect(exported.rawBytes).toBeLessThan(40960);
    expect(exported.html).toContain('"colors":[1,0.1,0.1,1');
    expect(exported.html).toContain('bc[0]*(vc?vc[0]:1)');
    expect(exported.html).toContain('const vc0=d.col?d.col[i0]:null');

    // Verify embedded JS compiles cleanly with zero syntax errors
    const scripts = [...exported.html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThan(0);
    const viewerJs = scripts[scripts.length - 1][1];
    expect(() => new Function(viewerJs)).not.toThrow();
  });
});
