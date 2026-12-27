import { describe, expect, it } from 'vitest';
import {
  PerspectiveCamera,
  WasmWorld,
  applyGlbCamera,
  loadBaryWasm,
  type LoadedGlbCamera,
} from './index.js';

function buildMinimalGlb(jsonObj: unknown): Uint8Array {
  const jsonStr = JSON.stringify(jsonObj);
  const rawJson = new TextEncoder().encode(jsonStr);
  const padLen = (4 - (rawJson.length % 4)) % 4;
  const jsonChunk = new Uint8Array(rawJson.length + padLen);
  jsonChunk.set(rawJson);
  for (let i = rawJson.length; i < jsonChunk.length; i++) jsonChunk[i] = 0x20;

  const totalLen = 12 + 8 + jsonChunk.length;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonChunk.length, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonChunk, 20);
  return out;
}

describe('Standard glTF 2.0 cameras interop (v2.4.17)', () => {
  it('parses perspective (finite & infinite zfar) and orthographic cameras with node bindings through Rust WASM', async () => {
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 64);

    const glb = buildMinimalGlb({
      asset: { version: '2.0' },
      cameras: [
        {
          name: 'StudioHeroCam',
          type: 'perspective',
          perspective: {
            aspectRatio: 16 / 9,
            yfov: (50 * Math.PI) / 180,
            znear: 0.1,
            zfar: 320.0,
          },
        },
        {
          name: 'InfiniteCam',
          type: 'perspective',
          perspective: { yfov: (35 * Math.PI) / 180, znear: 0.05 },
        },
        {
          name: 'BlueprintOrtho',
          type: 'orthographic',
          orthographic: { xmag: 5.5, ymag: 3.0, znear: 0.02, zfar: 150.0 },
        },
      ],
      nodes: [
        { name: 'HeroNode', translation: [3, 2.5, 6], camera: 0 },
        { name: 'OrthoNode', translation: [0, 12, 0], camera: 2 },
        { name: 'OutOfBoundsCam', camera: 42 },
      ],
      scenes: [{ nodes: [0, 1, 2] }],
      scene: 0,
    });

    const parsed = world.parseGLB(glb, true);
    expect(parsed.cameras).toHaveLength(3);

    expect(parsed.cameras[0].name).toBe('StudioHeroCam');
    expect(parsed.cameras[0].type).toBe('perspective');
    expect(parsed.cameras[0].fovDeg).toBeCloseTo(50, 3);
    expect(parsed.cameras[0].aspectRatio).toBeCloseTo(16 / 9, 4);
    expect(parsed.cameras[0].znear).toBeCloseTo(0.1, 4);
    expect(parsed.cameras[0].zfar).toBeCloseTo(320, 2);

    expect(parsed.cameras[1].name).toBe('InfiniteCam');
    expect(parsed.cameras[1].fovDeg).toBeCloseTo(35, 3);
    expect(parsed.cameras[1].zfar).toBe(0);

    expect(parsed.cameras[2].name).toBe('BlueprintOrtho');
    expect(parsed.cameras[2].type).toBe('orthographic');
    expect(parsed.cameras[2].xmag).toBeCloseTo(5.5, 4);
    expect(parsed.cameras[2].ymag).toBeCloseTo(3.0, 4);

    expect(parsed.nodes[0].cameraIndex).toBe(0);
    expect(parsed.nodes[1].cameraIndex).toBe(2);
    expect(parsed.nodes[2].cameraIndex).toBe(-1);

    world.dispose();
  });

  it('applies LoadedGlbCamera pose and lens cleanly onto PerspectiveCamera (including infinite zfar)', () => {
    const cam = new PerspectiveCamera({ fov: 45, aspect: 1.5, near: 0.1, far: 100 });
    const glbCam: LoadedGlbCamera = {
      name: 'BaryV2515Cam',
      type: 'perspective',
      yfov: (38 * Math.PI) / 180,
      fovDeg: 38,
      aspectRatio: 16 / 9,
      xmag: 0,
      ymag: 0,
      znear: 0.08,
      zfar: 0, // infinite glTF perspective -> mapped safely to >= 500
      nodeIndex: 0,
      position: [4, 3, 8],
      forward: [0, 0, -1],
      up: [0, 1, 0],
      target: [4, 3, -1],
    };

    applyGlbCamera(cam, glbCam);
    expect(cam.position).toEqual([4, 3, 8]);
    expect(cam.target).toEqual([4, 3, -1]);
    expect(cam.fov).toBeCloseTo(38, 4);
    expect(cam.near).toBeCloseTo(0.08, 4);
    expect(cam.far).toBeGreaterThanOrEqual(500);
    expect(cam.aspect).toBeCloseTo(16 / 9, 4);
  });
});
