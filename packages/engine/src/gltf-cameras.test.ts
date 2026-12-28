import { describe, expect, it } from 'vitest';
import {
  LightRig,
  MaterialTable,
  PerspectiveCamera,
  WasmWorld,
  applyCameraLensShift,
  applyGlbCamera,
  exportSceneIR,
  exportSceneToHTML,
  generateDemoSceneIR,
  importSceneIR,
  loadBaryWasm,
  safeParseSceneIR,
  type IRSceneLike,
  type LoadedGlbCamera,
} from './index.js';
import * as THREE from './compat/three.js';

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

  it('supports Blender/Bary architectural optical lens shift (shiftX/shiftY) across PerspectiveCamera, BarySceneIR, HTML & bary/three (v2.4.26)', async () => {
    const cam = new PerspectiveCamera({
      fov: 45,
      aspect: 16 / 9,
      near: 0.1,
      far: 200,
      position: [0, 1.8, 10],
      target: [0, 1.8, 0],
      shiftX: 0.05,
      shiftY: 0.18,
    });
    // Exact Blender / bary-scene landscape formula: proj[8] = 2*shiftX, proj[9] = 2*shiftY*aspect
    expect(cam.projMatrix[8]).toBeCloseTo(2 * 0.05, 5);
    expect(cam.projMatrix[9]).toBeCloseTo(2 * 0.18 * (16 / 9), 5);

    // Center-screen ray tilts upward in world Y when shiftY > 0 without pitching the camera
    const centerRay = cam.screenPointToRay(0, 0);
    expect(centerRay.direction[1]).toBeGreaterThan(0.18);
    expect(centerRay.direction[0]).toBeGreaterThan(0.03);

    // Portrait aspect formula: proj[8] = 2*shiftX/aspect, proj[9] = 2*shiftY
    const portraitProj = new Float32Array(16);
    applyCameraLensShift(portraitProj, 0.5, 0.1, 0.25);
    expect(portraitProj[8]).toBeCloseTo(0.4, 5);
    expect(portraitProj[9]).toBeCloseTo(0.5, 5);

    // BarySceneIR v1 validation + lossless import/export round-trip + standalone HTML
    const ir = generateDemoSceneIR('clean');
    ir.cameras[0].shiftX = -0.04;
    ir.cameras[0].shiftY = 0.22;
    expect(safeParseSceneIR(ir).ok).toBe(true);

    const badIr = structuredClone(ir);
    badIr.cameras[0].shiftY = 5.0;
    expect(safeParseSceneIR(badIr).ok).toBe(false);

    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 64);
    const materials = new MaterialTable();
    const lights = new LightRig();
    const sceneCam = new PerspectiveCamera();
    const adapter: IRSceneLike = {
      world,
      camera: sceneCam,
      materials,
      lights,
      registerMaterial: (d) => materials.register(d),
      spawn: (opts) => {
        const slot = world.spawn(0, opts.materialId ?? 0, 0.5);
        return {
          slot,
          setPosition: (x: number, y: number, z: number) => world.setPosition(slot, x, y, z),
          setRotation: (x: number, y: number, z: number, w: number) => world.setRotation(slot, x, y, z, w),
          setScale: (x: number, y: number, z: number) => world.setScale(slot, x, y, z),
          setVisible: (v: boolean) => world.setVisible(slot, v),
        } as unknown as ReturnType<IRSceneLike['spawn']>;
      },
      spawnGroup: () => {
        const slot = world.spawn(0, 0, 0);
        return { slot, setVisible: (v: boolean) => world.setVisible(slot, v) } as unknown as ReturnType<IRSceneLike['spawnGroup']>;
      },
    };
    const binding = importSceneIR(ir, adapter);
    expect(sceneCam.shiftX).toBeCloseTo(-0.04, 5);
    expect(sceneCam.shiftY).toBeCloseTo(0.22, 5);
    const exported = exportSceneIR(adapter, { binding });
    expect(exported.cameras[0].shiftX).toBeCloseTo(-0.04, 5);
    expect(exported.cameras[0].shiftY).toBeCloseTo(0.22, 5);
    world.dispose();

    const html = exportSceneToHTML(ir).html;
    expect(html).toContain('initCam.shiftX');
    expect(html).toContain('initCam.shiftY');

    // bary/three PerspectiveCamera + Raycaster parity
    const tCam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    tCam.position.set(0, 1.8, 10);
    tCam.lookAt(0, 1.8, 0);
    tCam.setLensShift(0.05, 0.18);
    const rc = new THREE.Raycaster();
    rc.setFromCamera({ x: 0, y: 0 }, tCam);
    expect(rc.ray.direction.x).toBeCloseTo(centerRay.direction[0], 4);
    expect(rc.ray.direction.y).toBeCloseTo(centerRay.direction[1], 4);
    expect(rc.ray.direction.z).toBeCloseTo(centerRay.direction[2], 4);
  });
});
