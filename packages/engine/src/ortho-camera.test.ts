import { describe, expect, it } from 'vitest';
import {
  LightRig,
  MaterialTable,
  PerspectiveCamera,
  WasmWorld,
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

describe('Orthographic Camera Projection & HTML Area Lights (v2.4.29)', () => {
  it('computes parallel near-plane picking rays and WebGPU [0,1] ortho projection accurately', () => {
    const cam = new PerspectiveCamera({
      projection: 'orthographic',
      orthoHalfHeight: 4,
      aspect: 2,
      near: 0.5,
      far: 100.5,
      position: [0, 0, 10],
      target: [0, 0, 0],
    });
    expect(cam.projection).toBe('orthographic');
    expect(cam.projMatrix[15]).toBeCloseTo(1, 5);
    expect(cam.projMatrix[11]).toBeCloseTo(0, 5);

    // Parallel rays at left/right NDC edges share identical -Z direction with shifted world X origins
    const leftRay = cam.screenPointToRay(-0.5, 0);
    const rightRay = cam.screenPointToRay(0.5, 0);
    expect(leftRay.direction[2]).toBeCloseTo(-1, 5);
    expect(rightRay.direction[2]).toBeCloseTo(-1, 5);
    expect(leftRay.origin[0]).toBeCloseTo(-4, 4); // halfW = 4 * 2 = 8 -> -0.5 * 8 = -4
    expect(rightRay.origin[0]).toBeCloseTo(4, 4);
    expect(leftRay.origin[2]).toBeCloseTo(9.5, 4); // eye.z (10) - near (0.5)

    // applyGlbCamera switches cleanly between orthographic and perspective glTF cameras
    const glbOrtho: LoadedGlbCamera = {
      name: 'PlanView',
      type: 'orthographic',
      yfov: 0,
      fovDeg: 0,
      aspectRatio: 2,
      xmag: 10,
      ymag: 5,
      znear: 0.1,
      zfar: 200,
      nodeIndex: 0,
      position: [0, 20, 0],
      forward: [0, -1, 0],
      up: [0, 0, -1],
      target: [0, 0, 0],
    };
    cam.setPerspective(50);
    expect(cam.projection).toBe('perspective');
    applyGlbCamera(cam, glbOrtho);
    expect(cam.projection).toBe('orthographic');
    expect(cam.orthoHalfHeight).toBeCloseTo(5, 5);
    expect(cam.aspect).toBeCloseTo(2, 5);
  });

  it('round-trips orthographic cameras through BarySceneIR, exports area lights in standalone HTML, and supports bary/three OrthographicCamera picking', async () => {
    const ir = generateDemoSceneIR('clean');
    ir.cameras[0].projection = 'orthographic';
    ir.cameras[0].orthoHalfHeight = 6.5;
    ir.lights.push({
      id: 'softbox_html',
      name: 'StudioKey',
      kind: 'rectArea',
      color: [1, 0.96, 0.9],
      intensity: 8,
      position: [2, 3, 2],
      direction: [-0.5, -0.7, -0.5],
      size: [2.0, 1.2],
      spreadDeg: 110,
    });
    expect(safeParseSceneIR(ir).ok).toBe(true);

    const html = exportSceneToHTML(ir, { title: 'Area & Ortho Test' });
    expect(html.html.length).toBeLessThan(40_000);
    expect(html.html).toContain("l.kind==='rectArea'||l.kind==='diskArea'");
    expect(html.html).toContain('id="btn-proj"');
    expect(html.html).toContain('const ortho=');
    // Top-down camera-basis pan, CAD ViewCube hotkeys, 2-finger pinch/pan & PNG snapshot (v2.4.80–v2.4.85)
    expect(html.html).toContain('cm.t[1]+=dy*cp*sc');
    expect(html.html).toContain("k==='0'");
    expect(html.html).toContain('pts.size===2');
    expect(html.html).toContain('id="btn-shot"');
    expect(html.html).toContain("toDataURL('image/png')");
    expect(html.html).toContain("k==='s'");
    // Validate exported viewer JavaScript compiles cleanly with zero syntax errors
    const scriptMatch = html.html.match(/<script>\(\(\)=>\{[\s\S]*?<\/script>/);
    expect(scriptMatch).toBeTruthy();
    const jsBody = scriptMatch![0].replace(/^<script>/, '').replace(/<\/script>$/, '');
    expect(() => new Function(jsBody)).not.toThrow();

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
        } as never;
      },
      spawnGroup: () => ({ slot: world.spawn(0, 0, 0), setVisible: () => {} }) as never,
    };
    const binding = importSceneIR(ir, adapter);
    expect(sceneCam.projection).toBe('orthographic');
    expect(sceneCam.orthoHalfHeight).toBeCloseTo(6.5, 5);
    const exported = exportSceneIR(adapter, { binding });
    expect(exported.cameras[0].projection).toBe('orthographic');
    expect(exported.cameras[0].orthoHalfHeight).toBeCloseTo(6.5, 5);
    world.dispose();

    // bary/three OrthographicCamera + Raycaster parallel picking
    const orthoThree = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
    orthoThree.position.set(0, 0, 10);
    orthoThree.lookAt(0, 0, 0);
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    box.position.set(2.5, 0, 0);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera({ x: 0.5, y: 0 }, orthoThree);
    expect(raycaster.ray.origin.x).toBeCloseTo(2.5, 4);
    expect(raycaster.ray.direction.z).toBeCloseTo(-1, 5);
    const hits = raycaster.intersectObject(box);
    expect(hits.length).toBe(1);
    expect(hits[0].object).toBe(box);
  });
});
