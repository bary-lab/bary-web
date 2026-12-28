import { describe, expect, it } from 'vitest';
import * as THREE from './compat/three.js';
import { PerspectiveCamera } from './scene/camera.js';
import { SKY_WGSL } from './renderer/shaders.js';
import { WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';

function unprojectRayDir(invVP: Float32Array, ndcX: number, ndcY: number): [number, number, number] {
  const mul = (z: number): [number, number, number] => {
    const x = invVP[0] * ndcX + invVP[4] * ndcY + invVP[8] * z + invVP[12];
    const y = invVP[1] * ndcX + invVP[5] * ndcY + invVP[9] * z + invVP[13];
    const zz = invVP[2] * ndcX + invVP[6] * ndcY + invVP[10] * z + invVP[14];
    const w = invVP[3] * ndcX + invVP[7] * ndcY + invVP[11] * z + invVP[15];
    const iw = 1 / Math.max(Math.abs(w), 1e-5);
    return [x * iw, y * iw, zz * iw];
  };
  const nearPt = mul(0);
  const farPt = mul(1);
  const dx = farPt[0] - nearPt[0];
  const dy = farPt[1] - nearPt[1];
  const dz = farPt[2] - nearPt[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  return [dx / len, dy / len, dz / len];
}

describe('Orthographic SKY_WGSL rays, bary/three Fog/FogExp2, and live visible/castShadow sync (v2.4.44)', () => {
  it('reconstructs parallel sky rays via worldFar - worldNear for orthographic cameras without radial warping', () => {
    expect(SKY_WGSL).toContain('let clipNear = scene.invViewProj * vec4<f32>(ndc, 0.0, 1.0);');
    expect(SKY_WGSL).toContain('let dir = normalize(worldFar - worldNear);');

    const ortho = new PerspectiveCamera({
      position: [0, 3, 10],
      target: [0, 0, 0],
      projection: 'orthographic',
      orthoHalfHeight: 5,
    });
    ortho.updateMatrices();
    const d0 = unprojectRayDir(ortho.invViewProjMatrix, -1, -1);
    const d1 = unprojectRayDir(ortho.invViewProjMatrix, 1, 1);
    // All screen corners must share the exact same parallel forward direction under orthographic projection
    expect(d0[0]).toBeCloseTo(d1[0], 4);
    expect(d0[1]).toBeCloseTo(d1[1], 4);
    expect(d0[2]).toBeCloseTo(d1[2], 4);

    // Perspective camera must still diverge across corners as expected
    const persp = new PerspectiveCamera({
      position: [0, 3, 10],
      target: [0, 0, 0],
      projection: 'perspective',
      fov: 60,
    });
    persp.updateMatrices();
    const p0 = unprojectRayDir(persp.invViewProjMatrix, -1, -1);
    const p1 = unprojectRayDir(persp.invViewProjMatrix, 1, 1);
    expect(Math.abs(p1[0] - p0[0])).toBeGreaterThan(0.5);
  });

  it('syncs THREE.Fog, THREE.FogExp2, Scene environment props, and live Mesh.visible / castShadow mutations', async () => {
    const fogLin = new THREE.Fog(0x336699, 10, 100);
    expect(fogLin.isFog).toBe(true);
    expect(fogLin.clone().far).toBe(100);

    const fogExp = new THREE.FogExp2(0x112233, 0.025);
    expect(fogExp.isFogExp2).toBe(true);
    expect(fogExp.clone().density).toBe(0.025);

    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);

    const rendererState = {
      shadowsEnabled: true,
      exposure: 1,
      toneMapping: 'agx-punchy',
      skyHorizon: [0, 0, 0] as [number, number, number],
      skyZenith: [0, 0, 0] as [number, number, number],
      backgroundBlurriness: 0,
      backgroundIntensity: 1,
      iblIntensity: 1,
      fogColor: [0, 0, 0] as [number, number, number],
      fogDensity: 0,
    };

    const fakeEngine = {
      world,
      renderer: rendererState,
      stats: { drawCalls: 1, frameCount: 1 },
      render: () => {
        world.step();
      },
      scene: {
        camera: new PerspectiveCamera(),
        lights: { clearPointLights: () => {}, setDirectionalLight: () => {}, addPointLight: () => {}, addSpotLight: () => {}, pointLights: [] },
        registerMaterial: () => 0,
        spawn(opts: { visible?: boolean; castShadow?: boolean }) {
          const id = world.spawn(0, 0, 1);
          if (opts.visible !== undefined) world.setVisible(id, opts.visible);
          if (opts.castShadow !== undefined) world.setCastShadow(id, opts.castShadow);
          const slot = id & 0x000f_ffff;
          return {
            id,
            slot,
            get alive() { return world.isAlive(id); },
            setVisible(v: boolean) { world.setVisible(id, v); },
            setCastShadow(c: boolean) { world.setCastShadow(id, c); },
            destroy() { world.despawn(id); },
          };
        },
        spawnGroup() {
          return this.spawn({});
        },
      },
    };

    const canvas = { width: 800, height: 600, style: {} } as unknown as HTMLCanvasElement;
    const renderer = new THREE.WebGPURenderer({ canvas });
    // Attach mocked BaryEngine so render() executes its full sync pipeline in Node
    (renderer as unknown as { engine: unknown }).engine = fakeEngine;

    const scene = new THREE.Scene();
    scene.fog = fogExp;
    scene.backgroundBlurriness = 0.4;
    scene.backgroundIntensity = 1.5;
    scene.environmentIntensity = 0.8;

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    scene.add(mesh);
    const cam = new THREE.PerspectiveCamera(50, 800 / 600, 0.1, 200);
    cam.position.set(0, 2, 6);

    renderer.render(scene, cam);
    expect(rendererState.fogDensity).toBeCloseTo(0.025, 5);
    expect(rendererState.backgroundBlurriness).toBeCloseTo(0.4, 5);
    expect(rendererState.backgroundIntensity).toBeCloseTo(1.5, 5);
    expect(rendererState.iblIntensity).toBeCloseTo(0.8, 5);

    // Mutate mesh.visible & mesh.castShadow AFTER initial spawn and verify flags update in Rust WASM SoA!
    const slot = mesh._entityHandle!.slot;
    expect((world.views().instanceMeta[slot * 4 + 2] & 2) !== 0).toBe(true);
    expect((world.views().instanceMeta[slot * 4 + 2] & 4) !== 0).toBe(true);

    mesh.visible = false;
    mesh.castShadow = false;
    scene.fog = fogLin;
    renderer.render(scene, cam);

    expect((world.views().instanceMeta[slot * 4 + 2] & 2) === 0).toBe(true);
    expect((world.views().instanceMeta[slot * 4 + 2] & 4) === 0).toBe(true);
    expect(rendererState.fogDensity).toBeCloseTo(1.8 / 90, 5);

    // Clearing scene.fog resets fogDensity to 0
    scene.fog = null;
    renderer.render(scene, cam);
    expect(rendererState.fogDensity).toBe(0);

    world.dispose();
  });
});
