import { describe, expect, it } from 'vitest';
import * as THREE from './compat/three.js';
import { ALPHA_BLEND, ALPHA_MASK, ALPHA_OPAQUE } from './wasm/kernel.js';

describe('bary/three — v2.4.0 Drop-In Three.js Compatibility Layer', () => {
  it('exports standard side and color space constants', () => {
    expect(THREE.FrontSide).toBe(0);
    expect(THREE.BackSide).toBe(1);
    expect(THREE.DoubleSide).toBe(2);
    expect(THREE.SRGBColorSpace).toBe('srgb');
    expect(THREE.LinearSRGBColorSpace).toBe('srgb-linear');
    expect(THREE.NoColorSpace).toBe('');
    expect(THREE.ACESFilmicToneMapping).toBe(4);
  });

  it('supports MeshPhysicalMaterial transmission, ior, emissiveIntensity, alphaMode, DoubleSide & idempotent dispose', () => {
    const glass = new THREE.MeshPhysicalMaterial({
      color: 0x88ccff,
      metalness: 0.05,
      roughness: 0.1,
      transmission: 0.9,
      ior: 1.52,
      emissive: 0x224488,
      emissiveIntensity: 2.5,
      side: THREE.DoubleSide,
    });

    expect(glass.transmission).toBeCloseTo(0.9, 5);
    expect(glass.ior).toBeCloseTo(1.52, 5);
    expect(glass.side).toBe(THREE.DoubleSide);

    const desc = glass.toBaryDescriptor();
    expect(desc.doubleSided).toBe(true);
    expect(desc.alphaMode).toBe(ALPHA_BLEND);
    expect(desc.baseColor[3]).toBeLessThan(0.5);
    expect(desc.emissive[2]).toBeGreaterThan(desc.emissive[0]);

    const cutout = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      alphaMode: 'mask',
      alphaTest: 0.35,
      side: THREE.FrontSide,
    });
    const cutoutDesc = cutout.toBaryDescriptor();
    expect(cutoutDesc.alphaMode).toBe(ALPHA_MASK);
    expect(cutoutDesc.alphaCutoff).toBeCloseTo(0.35, 5);
    expect(cutoutDesc.doubleSided).toBe(false);

    const opaque = new THREE.MeshStandardMaterial({ color: '#ff8800', side: THREE.BackSide });
    expect(opaque.toBaryDescriptor().alphaMode).toBe(ALPHA_OPAQUE);
    expect(opaque.toBaryDescriptor().doubleSided).toBe(false);

    // Idempotent dispose
    expect(glass.disposed).toBe(false);
    glass.dispose();
    glass.dispose();
    expect(glass.disposed).toBe(true);
  });

  it('Matrix4 compose/decompose preserves negative-scale parity across 1, 2, and 3 negative axes and handles singular scale', () => {
    const cases: Array<{ pos: [number, number, number]; axis: [number, number, number]; angle: number; scale: [number, number, number]; expectNegDet: boolean }> = [
      { pos: [1.5, -2.0, 3.25], axis: [0, 1, 0], angle: 0.7, scale: [2, 3, 4], expectNegDet: false },
      { pos: [-4, 1, 2], axis: [1, 0, 0], angle: 1.1, scale: [-2, 3, 4], expectNegDet: true },
      { pos: [0, 5, -3], axis: [0, 0, 1], angle: -0.9, scale: [2, -3, 4], expectNegDet: true },
      { pos: [3, 2, 1], axis: [1, 1, 0], angle: 1.4, scale: [-2, -3, -4], expectNegDet: true },
      { pos: [-1, -2, -3], axis: [0, 1, 1], angle: 0.85, scale: [-2, -3, 4], expectNegDet: false },
    ];

    for (const tc of cases) {
      const pIn = new THREE.Vector3(...tc.pos);
      const qIn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...tc.axis).normalize(), tc.angle);
      const sIn = new THREE.Vector3(...tc.scale);

      const m = new THREE.Matrix4().compose(pIn, qIn, sIn);
      const det = m.determinant();
      expect(det < 0).toBe(tc.expectNegDet);

      const pOut = new THREE.Vector3();
      const qOut = new THREE.Quaternion();
      const sOut = new THREE.Vector3();
      m.decompose(pOut, qOut, sOut);

      expect(pOut.x).toBeCloseTo(tc.pos[0], 5);
      expect(pOut.y).toBeCloseTo(tc.pos[1], 5);
      expect(pOut.z).toBeCloseTo(tc.pos[2], 5);
      expect(qOut.length()).toBeCloseTo(1.0, 5);
      expect(sOut.x * sOut.y * sOut.z < 0).toBe(tc.expectNegDet);

      // Re-composing decomposed TRS must reproduce every element of the original matrix!
      const recomposed = new THREE.Matrix4().compose(pOut, qOut, sOut);
      for (let i = 0; i < 16; i++) {
        expect(recomposed.elements[i]).toBeCloseTo(m.elements[i], 4);
      }
    }

    // Multiplication & builders
    const t = new THREE.Matrix4().makeTranslation(4, 5, 6);
    const s = new THREE.Matrix4().makeScale(2, 3, 4);
    const r = new THREE.Matrix4().makeRotationFromQuaternion(
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
    );
    const trs = new THREE.Matrix4().copy(t).multiply(r).multiply(s);
    const pt = new THREE.Vector3(1, 0, 0).applyMatrix4(trs);
    // (1,0,0) * scale(2) = (2,0,0), rotated +90 deg Y -> (0,0,-2), translated +(4,5,6) -> (4,5,4)
    expect(pt.x).toBeCloseTo(4, 4);
    expect(pt.y).toBeCloseTo(5, 4);
    expect(pt.z).toBeCloseTo(4, 4);

    // Zero-scale singular matrix never produces NaN
    const singular = new THREE.Matrix4().makeScale(0, 2, 3);
    const sp = new THREE.Vector3();
    const sq = new THREE.Quaternion();
    const ss = new THREE.Vector3();
    singular.decompose(sp, sq, ss);
    expect(Number.isFinite(sq.w)).toBe(true);
    expect(ss.x).toBe(0);
    expect(ss.y).toBeCloseTo(2, 5);
  });

  it('supports InstancedMesh matrices, colors, count, bounds, and idempotent dispose', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const inst = new THREE.InstancedMesh(geo, mat, 4);

    expect(inst.count).toBe(4);
    expect(inst.instanceMatrix.count).toBe(4);
    expect(inst.instanceMatrix.array.length).toBe(64);

    const m0 = new THREE.Matrix4().makeTranslation(-3, 0, 0);
    const m1 = new THREE.Matrix4().makeTranslation(5, 2, -1);
    inst.setMatrixAt(0, m0);
    inst.setMatrixAt(1, m1);

    const readBack = new THREE.Matrix4();
    inst.getMatrixAt(1, readBack);
    expect(readBack.elements[12]).toBeCloseTo(5, 5);
    expect(readBack.elements[13]).toBeCloseTo(2, 5);
    expect(readBack.elements[14]).toBeCloseTo(-1, 5);

    const red = new THREE.Color(0xff0000);
    const blue = new THREE.Color(0x0044ff);
    inst.setColorAt(0, red);
    inst.setColorAt(1, blue);
    const cOut = new THREE.Color();
    inst.getColorAt(1, cOut);
    expect(cOut.r).toBeCloseTo(blue.r, 5);
    expect(cOut.g).toBeCloseTo(blue.g, 5);
    expect(cOut.b).toBeCloseTo(blue.b, 5);

    // Only first 2 instances active -> Box3 reflects [0..1] only
    inst.count = 2;
    const box = new THREE.Box3().setFromObject(inst);
    expect(box.min.x).toBeCloseTo(-3.5, 4);
    expect(box.max.x).toBeCloseTo(5.5, 4);
    expect(box.max.y).toBeCloseTo(2.5, 4);

    // Out-of-bounds indices are safely ignored
    inst.setMatrixAt(-1, m0);
    inst.setMatrixAt(99, m0);
    inst.setColorAt(99, red);

    // Idempotent dispose
    inst.dispose();
    inst.dispose();
    geo.dispose();
    geo.dispose();
    expect(geo.disposed).toBe(true);
  });

  it('computes accurate Box3 bounds, intersections, centers, sizes, and clones across hierarchies', () => {
    const empty = new THREE.Box3();
    expect(empty.isEmpty()).toBe(true);
    expect(empty.getSize().length()).toBe(0);
    expect(empty.getCenter().length()).toBe(0);

    const b1 = new THREE.Box3()
      .expandByPoint(new THREE.Vector3(-1, 0, -2))
      .expandByPoint(new THREE.Vector3(3, 4, 2));
    expect(b1.isEmpty()).toBe(false);
    expect(b1.getSize()).toMatchObject({ x: 4, y: 4, z: 4 });
    expect(b1.getCenter()).toMatchObject({ x: 1, y: 2, z: 0 });

    const b2 = b1.clone();
    expect(b1.intersectsBox(b2)).toBe(true);
    b2.makeEmpty();
    expect(b2.isEmpty()).toBe(true);
    expect(b1.intersectsBox(b2)).toBe(false);

    // Hierarchy expandByObject / setFromObject
    const root = new THREE.Group();
    root.position.set(10, 0, 0);
    const child = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2));
    child.position.set(0, 2, 0);
    root.add(child);

    const hierarchyBox = new THREE.Box3().setFromObject(root);
    expect(hierarchyBox.min.x).toBeCloseTo(9, 4);
    expect(hierarchyBox.max.x).toBeCloseTo(11, 4);
    expect(hierarchyBox.min.y).toBeCloseTo(0, 4);
    expect(hierarchyBox.max.y).toBeCloseTo(4, 4);
  });

  it('Raycaster hits nearest visible OBB, respects InstancedMesh instanceId, negative scale, and near/far', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);

    const nearBox = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    nearBox.name = 'near';
    nearBox.position.set(0, 0, 2);

    const farBox = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    farBox.name = 'far';
    farBox.position.set(0, 0, -4);
    farBox.scale.set(-1, 1, 1); // negative scale mirrored OBB

    const hiddenBox = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4));
    hiddenBox.name = 'hidden';
    hiddenBox.position.set(0, 0, 5);
    hiddenBox.visible = false;

    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), undefined, 2);
    inst.name = 'instanced';
    inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(10, 0, 0));
    inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, -1));

    scene.add(nearBox, farBox, hiddenBox, inst);

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);

    const hits = raycaster.intersectObjects([scene], true);
    expect(hits.length).toBe(3);
    expect(hits[0].object).toBe(nearBox);
    expect(hits[0].distance).toBeCloseTo(7.0, 3); // camera z=10, box front face z=3
    expect(hits[1].object).toBe(inst);
    expect(hits[1].instanceId).toBe(1);
    expect(hits[1].distance).toBeCloseTo(10.5, 3); // front face z=-0.5
    expect(hits[2].object).toBe(farBox);
    expect(hits[2].distance).toBeCloseTo(13.0, 3); // front face z=-3

    // Single object & far-clip filtering
    raycaster.far = 9.0;
    const clipped = raycaster.intersectObject(scene, true);
    expect(clipped.length).toBe(1);
    expect(clipped[0].object).toBe(nearBox);
  });

  it('supports Object3D.traverse, Object3D.remove subtree detachment, and DirectionalLight.shadow.normalBias', () => {
    const root = new THREE.Scene();
    root.name = 'root';
    const g = new THREE.Group();
    g.name = 'group';
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.5));
    leaf.name = 'leaf';
    g.add(leaf);
    root.add(g);

    const visited: string[] = [];
    root.traverse((obj) => visited.push(obj.name));
    expect(visited).toEqual(['root', 'group', 'leaf']);
    expect(root.getObjectByName('leaf')).toBe(leaf);

    // Track detach cleanup via mock handle
    let destroyed = false;
    leaf._entityHandle = {
      destroy: () => { destroyed = true; return true; },
    } as unknown as typeof leaf._entityHandle;

    root.remove(g);
    expect(g.parent).toBeNull();
    expect(root.children.length).toBe(0);
    expect(destroyed).toBe(true);

    // DirectionalLight.shadow.normalBias
    const sun = new THREE.DirectionalLight(0xfff4e0, 2.8);
    expect(sun.shadow.normalBias).toBeCloseTo(0.025, 5);
    sun.shadow.normalBias = 0.04;
    expect(sun.shadow.normalBias).toBeCloseTo(0.04, 5);

    // Renderer dispose idempotency (with mock canvas)
    const renderer = new THREE.WebGPURenderer({
      canvas: { width: 320, height: 180, style: {} } as unknown as HTMLCanvasElement,
    });
    expect(renderer.outputColorSpace).toBe(THREE.SRGBColorSpace);
    renderer.dispose();
    renderer.dispose();
  });

  it('deduplicates InstancedMesh color palettes and flushes live instanceColor & material.needsUpdate', () => {
    const registered: Array<{ baseColor: [number, number, number, number]; roughness: number }> = [];
    const updated: Array<{ id: number; roughness: number; r: number }> = [];
    const handleMatUpdates: Array<{ slot: number; matId: number }> = [];
    let nextSlot = 1;

    const fakeEng = {
      world: {
        views: () => ({
          positions: new Float32Array(64 * 4),
          rotations: new Float32Array(64 * 4),
          scales: new Float32Array(64 * 4),
        }),
        markSlotDirty() {},
      },
      scene: {
        camera: {
          projection: 'perspective',
          orthoHalfHeight: 5,
          fov: 45,
          near: 0.1,
          far: 100,
          shiftX: 0,
          shiftY: 0,
          aspect: 1,
          setPosition() {},
          lookAt() {},
        },
        lights: {
          clearPointLights() {},
          pointLights: [],
          setDirectionalLight() {},
          setHemisphereLight() {},
        },
        spawnGroup: () => ({ id: nextSlot++, slot: nextSlot - 1, alive: true, setPosition() {}, setRotation() {}, setScale() {} }),
        spawn: () => {
          const slot = nextSlot++;
          return {
            id: slot,
            slot,
            alive: true,
            setVisible() {},
            setCastShadow() {},
            setMaterial(matId: number) {
              handleMatUpdates.push({ slot, matId });
            },
          };
        },
        registerMaterial: (desc: { baseColor: [number, number, number, number]; roughness: number }) => {
          registered.push(desc);
          return registered.length - 1;
        },
        updateMaterial: (id: number, desc: { baseColor: [number, number, number, number]; roughness: number }) => {
          updated.push({ id, roughness: desc.roughness, r: desc.baseColor[0] });
        },
      },
      renderer: {
        shadowsEnabled: false,
        exposure: 1,
        toneMapping: 'aces',
        skyHorizon: [0, 0, 0],
        skyZenith: [0, 0, 0],
        fogColor: [0, 0, 0],
        fogDensity: 0,
        fogHeightFalloff: 0,
        fogBaseHeight: 0,
        fogAnisotropy: 0,
        backgroundBlurriness: 0,
        backgroundIntensity: 1,
        backgroundRotation: 0,
        iblIntensity: 1,
      },
      render() {},
      stats: { drawCalls: 1, frameCount: 1 },
    };

    const renderer = new THREE.WebGLRenderer({ canvas: { width: 640, height: 480 } as unknown as HTMLCanvasElement });
    (renderer as unknown as { engine: typeof fakeEng }).engine = fakeEng;

    const scene = new THREE.Scene();
    const sharedMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 });
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), sharedMat, 12);
    const palette = [new THREE.Color(0xff0000), new THREE.Color(0x00ff00), new THREE.Color(0x0000ff)];
    for (let i = 0; i < 12; i++) {
      inst.setColorAt(i, palette[i % 3]);
    }
    scene.add(inst);

    const cam = new THREE.PerspectiveCamera(45, 640 / 480, 0.1, 100);
    renderer.render(scene, cam);

    // 1 base material + ONLY 3 deduplicated palette colors (NOT 12 duplicates!)
    expect(registered.length).toBe(4);

    // Frame 2: live recolor instance 0 to yellow & mutate roughness via material.needsUpdate
    inst.setColorAt(0, new THREE.Color(0xffff00));
    sharedMat.roughness = 0.18;
    sharedMat.needsUpdate = true;
    renderer.render(scene, cam);

    expect(registered.length).toBe(5); // Only 1 new yellow palette slot created
    expect(handleMatUpdates.length).toBe(12);
    expect(handleMatUpdates[0].matId).toBe(4);
    expect(updated.length).toBe(5); // Base + all 4 palette variants updated to roughness 0.18!
    expect(updated[0].roughness).toBeCloseTo(0.18, 5);
    expect(sharedMat.needsUpdate).toBe(false);
  });

  it('supports LoopOnce clampWhenFinished, finite LoopRepeat, LoopPingPong, setDuration, and Mixer events (v2.4.57)', () => {
    let lastTime = 0;
    let lastSpeed = 1;
    let playing = false;
    let currentClip = 0;
    const target: THREE.AnimationMixerTarget = {
      animations: [
        { name: 'DoorOpen', duration: 2.0 },
        { name: 'Pulse', duration: 1.0 },
      ],
      get currentClipIndex() {
        return currentClip;
      },
      setClip(idx, reset) {
        currentClip = typeof idx === 'number' ? idx : 0;
        if (reset) lastTime = 0;
      },
      crossFadeTo(idx) {
        currentClip = typeof idx === 'number' ? idx : 0;
      },
      setTime(t) {
        lastTime = t;
      },
      setSpeed(s) {
        lastSpeed = s;
      },
      setPlaying(p) {
        playing = p;
      },
    };

    const mixer = new THREE.AnimationMixer(target);
    const events: string[] = [];
    mixer.addEventListener('loop', (e) => events.push(`loop:${e.action.clipName}:${e.loopDelta}`));
    mixer.addEventListener('finished', (e) => events.push(`finished:${e.action.clipName}:${e.direction}`));

    // 1. LoopOnce + clampWhenFinished holds final pose & fires 'finished'
    const open = mixer.clipAction('DoorOpen');
    open.setLoop(THREE.LoopOnce, 1);
    open.clampWhenFinished = true;
    open.play();
    expect(open.isRunning()).toBe(true);
    mixer.update(1.2);
    expect(lastTime).toBeCloseTo(1.2, 5);
    expect(playing).toBe(true);
    mixer.update(1.0);
    expect(open.isRunning()).toBe(false);
    expect(playing).toBe(false);
    expect(lastTime).toBeCloseTo(2.0, 5);
    expect(events).toEqual(['finished:DoorOpen:1']);

    // 2. LoopPingPong reverses direction at clip duration and fires 'loop' then 'finished' after 2 legs
    events.length = 0;
    const pulse = mixer.clipAction('Pulse');
    pulse.setLoop(THREE.LoopPingPong, 2);
    pulse.clampWhenFinished = false;
    pulse.setDuration(0.5); // 2x speed!
    pulse.fadeIn(0.1);
    expect(lastSpeed).toBeCloseTo(2.0, 5);
    mixer.update(0.35); // 0.7s along clip
    expect(lastTime).toBeCloseTo(0.7, 5);
    mixer.update(0.25); // 1.2s -> bounces back to 0.8s with direction -1!
    expect(lastTime).toBeCloseTo(0.8, 5);
    expect(lastSpeed).toBeCloseTo(-2.0, 5);
    expect(events).toEqual(['loop:Pulse:1']);
    mixer.update(0.5); // bounces past 0 -> hits 2nd repetition -> finishes cleanly at 0
    expect(pulse.isRunning()).toBe(false);
    expect(lastTime).toBeCloseTo(0.0, 5);
    expect(events).toEqual(['loop:Pulse:1', 'finished:Pulse:1']);
  });

  it('converts MeshPhysicalMaterial sheen/specular/attenuation colors sRGB->linear and propagates parented camera world transforms (v2.4.58)', () => {
    // 1. Mid-gray sRGB 0x808080 (~0.502) converts to ~0.216 linear (NOT raw 0.502!)
    const phys = new THREE.MeshPhysicalMaterial({
      color: 0x808080,
      sheen: 1.0,
      sheenColor: 0x808080,
      specularIntensity: 1.0,
      specularColor: 0x808080,
      transmission: 0.9,
      thickness: 0.5,
      attenuationColor: 0x808080,
    });
    const desc = phys.toBaryDescriptor();
    expect(desc.sheenColor[0]).toBeCloseTo(desc.baseColor[0], 4);
    expect(desc.specularColor[0]).toBeCloseTo(desc.baseColor[0], 4);
    expect(desc.attenuationColor[0]).toBeCloseTo(desc.baseColor[0], 4);
    expect(desc.attenuationColor[0]).toBeLessThan(0.25);

    // 2. Parented camera mounted inside a translated & rotated Group resolves world pose in Raycaster & WebGPURenderer
    const rig = new THREE.Group();
    rig.position.set(10, 2, 0);
    rig.rotation.y = Math.PI / 2; // local -Z rotates toward -X!
    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    cam.position.set(0, 0, 0);
    rig.add(cam);

    const rc = new THREE.Raycaster();
    rc.setFromCamera({ x: 0, y: 0 }, cam);
    expect(rc.ray.origin.x).toBeCloseTo(10, 4);
    expect(rc.ray.origin.y).toBeCloseTo(2, 4);
    expect(rc.ray.direction.x).toBeCloseTo(-1, 4);
    expect(Math.abs(rc.ray.direction.z)).toBeLessThan(1e-3);

    // And renderer syncs world eye/target into engine.scene.camera
    let syncedEye: [number, number, number] = [0, 0, 0];
    let syncedTarget: [number, number, number] = [0, 0, 0];
    const fakeEng = {
      world: { views: () => ({ positions: new Float32Array(16), rotations: new Float32Array(16), scales: new Float32Array(16) }), markSlotDirty() {} },
      scene: {
        camera: {
          projection: 'perspective',
          orthoHalfHeight: 5,
          fov: 45,
          near: 0.1,
          far: 100,
          shiftX: 0,
          shiftY: 0,
          aspect: 1,
          up: [0, 1, 0],
          setPosition(x: number, y: number, z: number) { syncedEye = [x, y, z]; },
          lookAt(x: number, y: number, z: number) { syncedTarget = [x, y, z]; },
        },
        lights: { clearPointLights() {}, pointLights: [], setDirectionalLight() {}, setHemisphereLight() {} },
        spawnGroup: () => ({ id: 0, slot: 0, alive: true, setPosition() {}, setRotation() {}, setScale() {} }),
        spawn: () => ({ id: 1, slot: 1, alive: true, setVisible() {}, setCastShadow() {} }),
        registerMaterial: () => 0,
      },
      renderer: {
        shadowsEnabled: false, exposure: 1, toneMapping: 'aces', skyHorizon: [0, 0, 0], skyZenith: [0, 0, 0],
        fogColor: [0, 0, 0], fogDensity: 0, fogHeightFalloff: 0, fogBaseHeight: 0, fogAnisotropy: 0,
        backgroundBlurriness: 0, backgroundIntensity: 1, backgroundRotation: 0, iblIntensity: 1,
      },
      render() {},
      stats: { drawCalls: 0, frameCount: 1 },
    };
    const renderer = new THREE.WebGLRenderer({ canvas: { width: 640, height: 480 } as unknown as HTMLCanvasElement });
    (renderer as unknown as { engine: typeof fakeEng }).engine = fakeEng;
    const scene = new THREE.Scene();
    scene.add(rig);
    renderer.render(scene, cam);
    expect(syncedEye[0]).toBeCloseTo(10, 4);
    expect(syncedEye[1]).toBeCloseTo(2, 4);
    expect(syncedTarget[0]).toBeCloseTo(9, 4);
  });

  it('supports Object3D world transform helpers, lookAt, userData, lerp/slerp & Clock (v2.4.61)', () => {
    const parent = new THREE.Group();
    parent.position.set(5, 0, 0);
    parent.rotation.set(0, Math.PI / 2, 0); // local +Z becomes +X in world
    parent.scale.set(2, 2, 2);

    const child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    child.position.set(0, 1, 3);
    child.userData = { tag: 'turret', id: 7 };
    parent.add(child);

    // getWorldPosition / getWorldScale / getWorldQuaternion / getWorldDirection
    const wp = child.getWorldPosition(new THREE.Vector3());
    expect(wp.x).toBeCloseTo(11, 4); // 5 + 3 * 2 along +X
    expect(wp.y).toBeCloseTo(2, 4);
    expect(wp.z).toBeCloseTo(0, 4);

    const ws = child.getWorldScale(new THREE.Vector3());
    expect(ws.x).toBeCloseTo(2, 4);
    expect(ws.y).toBeCloseTo(2, 4);
    expect(ws.z).toBeCloseTo(2, 4);

    const wd = child.getWorldDirection(new THREE.Vector3());
    expect(wd.x).toBeCloseTo(1, 4);
    expect(wd.z).toBeCloseTo(0, 4);

    // localToWorld <-> worldToLocal round-trip
    const localPt = new THREE.Vector3(0.5, -0.25, 1.0);
    const asWorld = child.localToWorld(localPt.clone());
    const backLocal = child.worldToLocal(asWorld.clone());
    expect(backLocal.x).toBeCloseTo(localPt.x, 4);
    expect(backLocal.y).toBeCloseTo(localPt.y, 4);
    expect(backLocal.z).toBeCloseTo(localPt.z, 4);

    // Parented Object3D.lookAt orients local +Z toward world target
    child.lookAt(11, 2, -10);
    const aimDir = child.getWorldDirection(new THREE.Vector3());
    expect(aimDir.x).toBeCloseTo(0, 4);
    expect(aimDir.y).toBeCloseTo(0, 4);
    expect(aimDir.z).toBeCloseTo(-1, 4);

    // Camera.getWorldDirection faces -Z in world space
    const camRig = new THREE.Group();
    camRig.rotation.set(0, Math.PI / 2, 0);
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    camRig.add(cam);
    const camDir = cam.getWorldDirection(new THREE.Vector3());
    expect(camDir.x).toBeCloseTo(-1, 4);
    expect(camDir.z).toBeCloseTo(0, 4);

    // Vector3.lerp, Color.lerp, Quaternion.slerp
    const v = new THREE.Vector3(0, 2, 4).lerp(new THREE.Vector3(10, 6, 0), 0.25);
    expect(v.x).toBeCloseTo(2.5, 5);
    expect(v.y).toBeCloseTo(3, 5);
    expect(v.z).toBeCloseTo(3, 5);

    const qa = new THREE.Quaternion();
    const qb = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    qa.slerp(qb, 0.5);
    const halfRot = new THREE.Vector3(0, 0, 1).applyQuaternion(qa);
    expect(halfRot.x).toBeCloseTo(Math.SQRT1_2, 4);
    expect(halfRot.z).toBeCloseTo(Math.SQRT1_2, 4);

    const col = new THREE.Color().setRGB(0, 0, 0).lerp(new THREE.Color().setRGB(1, 0.5, 0.2), 0.5);
    expect(col.r).toBeCloseTo(0.5, 5);
    expect(col.g).toBeCloseTo(0.25, 5);

    // Clock lifecycle
    const clock = new THREE.Clock(true);
    expect(clock.running).toBe(false);
    expect(clock.getDelta()).toBe(0);
    expect(clock.running).toBe(true);
    expect(clock.getElapsedTime()).toBeGreaterThanOrEqual(0);
    clock.stop();
    expect(clock.running).toBe(false);
    expect(clock.getDelta()).toBe(0);
  });

  it('builds custom BufferGeometry via BufferAttribute/setIndex/computeVertexNormals, transforms & ConeGeometry (v2.4.62)', () => {
    // Build a custom CCW quad in the XZ plane from scratch via THREE.BufferGeometry()
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 2, 2, 0, 2, 2, 0, 0], 3),
    );
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 1, 1, 0], 2));
    geo.setAttribute(
      'color',
      new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1], 3),
    );
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.computeVertexNormals();

    expect(geo._baryGeo.vertexCount).toBe(4);
    expect(geo._baryGeo.indexCount).toBe(6);
    expect(geo._baryGeo.colors?.length).toBe(16);
    // Computed normal of CCW quad on XZ plane points along +Y
    const nAttr = geo.getAttribute('normal')!;
    expect(nAttr.getY(0)).toBeCloseTo(1, 5);

    // center() shifts [0..2, 0, 0..2] -> [-1..1, 0, -1..1]
    geo.center();
    const box = geo.computeBoundingBox();
    expect(box.min.x).toBeCloseTo(-1, 5);
    expect(box.max.x).toBeCloseTo(1, 5);
    expect(box.min.z).toBeCloseTo(-1, 5);
    expect(box.max.z).toBeCloseTo(1, 5);

    // Negative X scale mirrors positions, flips winding to stay outward, and keeps +Y normal
    const mirrored = geo.clone().scale(-2, 1, 1).translate(3, 5, 0);
    const mBox = mirrored.computeBoundingBox();
    expect(mBox.min.x).toBeCloseTo(1, 5);
    expect(mBox.max.x).toBeCloseTo(5, 5);
    expect(mBox.min.y).toBeCloseTo(5, 5);
    expect(mirrored._baryGeo.vertices[4]).toBeCloseTo(1, 5); // normal.y remains +1
    expect(mirrored._baryGeo.indices[1]).toBe(2); // winding flipped from (0,1,2) -> (0,2,1)
    expect(mirrored._baryGeo.indices[2]).toBe(1);

    // ConeGeometry produces valid tapered primitive
    const cone = new THREE.ConeGeometry(1.5, 4, 16);
    const cBox = cone.computeBoundingBox();
    expect(cBox.max.y - cBox.min.y).toBeCloseTo(4, 3);
    expect(cone._baryGeo.vertexCount).toBeGreaterThan(20);
  });

  it('Raycaster performs exact Möller–Trumbore triangle picking with torus hole miss, face/uv, and side culling (v2.4.66)', () => {
    // 1. Torus centered at origin in XZ plane (majorRadius=1.2, tube=0.25): ray through center hole MUST miss!
    const torus = new THREE.Mesh(new THREE.TorusGeometry(1.2, 0.25, 16, 32));
    const rcHole = new THREE.Raycaster(new THREE.Vector3(0, 5, 0), new THREE.Vector3(0, -1, 0));
    expect(rcHole.intersectObject(torus)).toHaveLength(0);

    // Ray aimed straight at torus ring at x=1.2 hits top of tube (y ≈ +0.25 -> distance ≈ 4.75) with face + uv
    const rcRing = new THREE.Raycaster(new THREE.Vector3(1.2, 5, 0), new THREE.Vector3(0, -1, 0));
    const ringHits = rcRing.intersectObject(torus);
    expect(ringHits).toHaveLength(1);
    expect(ringHits[0].distance).toBeCloseTo(4.75, 1);
    expect(ringHits[0].point.y).toBeCloseTo(0.25, 1);
    expect(ringHits[0].faceIndex).toBeGreaterThanOrEqual(0);
    expect(ringHits[0].face?.normal.y).toBeGreaterThan(0.8);
    expect(ringHits[0].uv).toBeDefined();
    expect(Number.isFinite(ringHits[0].uv!.x)).toBe(true);

    // 2. Custom +Z-facing quad at z=0 with explicit UVs (0,0)-(1,1) tests barycentric UV + Front/Back/DoubleSide culling
    const quadGeo = new THREE.BufferGeometry();
    quadGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3),
    );
    quadGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    quadGeo.setIndex([0, 1, 2, 0, 2, 3]);

    const frontMat = new THREE.MeshStandardMaterial({ side: THREE.FrontSide });
    const quad = new THREE.Mesh(quadGeo, frontMat);

    // Ray from +Z hitting (0.5, -0.5, 0) -> UV should be (0.75, 0.25)
    const rcFront = new THREE.Raycaster(new THREE.Vector3(0.5, -0.5, 4), new THREE.Vector3(0, 0, -1));
    const frontHit = rcFront.intersectObject(quad);
    expect(frontHit).toHaveLength(1);
    expect(frontHit[0].distance).toBeCloseTo(4, 5);
    expect(frontHit[0].uv!.x).toBeCloseTo(0.75, 5);
    expect(frontHit[0].uv!.y).toBeCloseTo(0.25, 5);
    expect(frontHit[0].face!.normal.z).toBeCloseTo(1, 5);

    // Ray from -Z misses FrontSide, hits BackSide & DoubleSide
    const rcBack = new THREE.Raycaster(new THREE.Vector3(0.5, -0.5, -4), new THREE.Vector3(0, 0, 1));
    expect(rcBack.intersectObject(quad)).toHaveLength(0);

    frontMat.side = THREE.BackSide;
    expect(rcFront.intersectObject(quad)).toHaveLength(0);
    expect(rcBack.intersectObject(quad)).toHaveLength(1);

    frontMat.side = THREE.DoubleSide;
    expect(rcFront.intersectObject(quad)).toHaveLength(1);
    expect(rcBack.intersectObject(quad)).toHaveLength(1);

    // 3. InstancedMesh triangle accuracy: instance 0 centered at origin (hole misses), instance 1 shifted by (-1.2, 0, 0) (tube hits!)
    const inst = new THREE.InstancedMesh(new THREE.TorusGeometry(1.2, 0.25, 16, 32), undefined, 2);
    inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 0));
    inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(-1.2, 0, 0));
    const instHits = rcHole.intersectObject(inst);
    expect(instHits).toHaveLength(1);
    expect(instHits[0].instanceId).toBe(1);
    expect(instHits[0].distance).toBeCloseTo(4.75, 1);
    expect(instHits[0].face).toBeDefined();
  });

  it('supports Object3D attach, removeFromParent, clear, traverseVisible/Ancestors, rotate/translate, and Mesh.clone (v2.4.67)', () => {
    const scene = new THREE.Scene();
    scene.name = 'Root';
    const armA = new THREE.Group();
    armA.name = 'ArmA';
    armA.position.set(10, 0, 0);
    armA.rotation.y = Math.PI / 2;

    const armB = new THREE.Group();
    armB.name = 'ArmB';
    armB.position.set(-4, 3, 2);
    armB.scale.set(2, 2, 2);

    const payload = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    payload.name = 'Payload';
    payload.position.set(0, 0, 5); // under armA rotated +90 deg Y -> world pos = (15, 0, 0)
    payload.userData = { sku: 'BARY-42' };

    armA.add(payload);
    scene.add(armA, armB);

    const worldBefore = payload.getWorldPosition(new THREE.Vector3());
    expect(worldBefore.x).toBeCloseTo(15, 4);
    expect(worldBefore.y).toBeCloseTo(0, 4);
    expect(worldBefore.z).toBeCloseTo(0, 4);

    // attach() reparents payload under scaled & translated armB while preserving exact world position!
    armB.attach(payload);
    expect(payload.parent).toBe(armB);
    expect(armA.children).toHaveLength(0);
    const worldAfter = payload.getWorldPosition(new THREE.Vector3());
    expect(worldAfter.x).toBeCloseTo(15, 4);
    expect(worldAfter.y).toBeCloseTo(0, 4);
    expect(worldAfter.z).toBeCloseTo(0, 4);

    // traverseAncestors walks armB -> Root
    const ancestors: string[] = [];
    payload.traverseAncestors((a) => ancestors.push(a.name));
    expect(ancestors).toEqual(['ArmB', 'Root']);

    // traverseVisible skips hidden branch completely
    const hiddenBranch = new THREE.Group();
    hiddenBranch.name = 'Hidden';
    hiddenBranch.visible = false;
    const hiddenLeaf = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    hiddenLeaf.name = 'HiddenLeaf';
    hiddenBranch.add(hiddenLeaf);
    scene.add(hiddenBranch);

    const visNames: string[] = [];
    scene.traverseVisible((o) => visNames.push(o.name));
    expect(visNames).toContain('Payload');
    expect(visNames).not.toContain('Hidden');
    expect(visNames).not.toContain('HiddenLeaf');

    // getObjectByProperty finds node by castShadow/name
    expect(scene.getObjectByProperty('name', 'HiddenLeaf')).toBe(hiddenLeaf);

    // rotateY + translateZ moves along rotated local +Z (which points along +X after +90 deg Y)
    const mover = new THREE.Object3D();
    mover.rotateY(Math.PI / 2).translateZ(3).translateY(2);
    expect(mover.position.x).toBeCloseTo(3, 4);
    expect(mover.position.y).toBeCloseTo(2, 4);
    expect(mover.position.z).toBeCloseTo(0, 4);

    // Mesh.clone(true) preserves subclass, shares geometry/material, deep-clones children & detaches parent
    const cloned = payload.clone(true);
    expect(cloned).toBeInstanceOf(THREE.Mesh);
    expect(cloned.geometry).toBe(payload.geometry);
    expect(cloned.material).toBe(payload.material);
    expect(cloned.parent).toBeNull();
    expect(cloned.userData).toEqual({ sku: 'BARY-42' });
    expect(cloned.userData).not.toBe(payload.userData);

    // removeFromParent() & clear()
    payload.removeFromParent();
    expect(payload.parent).toBeNull();
    expect(armB.children).toHaveLength(0);
    scene.clear();
    expect(scene.children).toHaveLength(0);
    expect(armA.parent).toBeNull();
  });

  it('flushes live Group transforms, hierarchical visibility, reparenting, scene.remove/re-add, and Material.clone (v2.4.69)', () => {
    let nextSlot = 0;
    const positions = new Float32Array(32 * 4);
    const rotations = new Float32Array(32 * 4);
    const scales = new Float32Array(32 * 4);
    const dirtySlots: number[] = [];
    const visBySlot = new Map<number, boolean>();
    const parentBySlot = new Map<number, number | null>();

    const destroyedSlots: number[] = [];

    const makeHandle = (slot: number, initVis: boolean, initParent?: { slot: number }) => {
      visBySlot.set(slot, initVis);
      parentBySlot.set(slot, initParent ? initParent.slot : null);
      const handle = {
        id: slot,
        slot,
        alive: true,
        setVisible(v: boolean) {
          visBySlot.set(slot, v);
        },
        setCastShadow() {},
        setMaterial() {},
        setParent(p: { slot: number } | null) {
          parentBySlot.set(slot, p ? p.slot : null);
        },
        destroy() {
          handle.alive = false;
          destroyedSlots.push(slot);
          return true;
        },
      };
      return handle;
    };

    const fakeEng = {
      world: {
        views: () => ({ positions, rotations, scales }),
        markSlotDirty(slot: number) {
          dirtySlots.push(slot);
        },
      },
      scene: {
        camera: {
          projection: 'perspective',
          orthoHalfHeight: 5,
          fov: 45,
          near: 0.1,
          far: 100,
          shiftX: 0,
          shiftY: 0,
          aspect: 1,
          setPosition() {},
          lookAt() {},
        },
        lights: {
          clearPointLights() {},
          pointLights: [],
          setDirectionalLight() {},
          setHemisphereLight() {},
        },
        spawnGroup: (opts: { parent?: { slot: number } }) => makeHandle(nextSlot++, true, opts.parent),
        spawn: (opts: { visible?: boolean; parent?: { slot: number } }) =>
          makeHandle(nextSlot++, opts.visible !== false, opts.parent),
        registerMaterial: () => 0,
        updateMaterial() {},
      },
      renderer: {
        shadowsEnabled: false,
        exposure: 1,
        toneMapping: 'aces',
        skyHorizon: [0, 0, 0],
        skyZenith: [0, 0, 0],
        fogColor: [0, 0, 0],
        fogDensity: 0,
        fogHeightFalloff: 0,
        fogBaseHeight: 0,
        fogAnisotropy: 0,
        backgroundBlurriness: 0,
        backgroundIntensity: 1,
        backgroundRotation: 0,
        iblIntensity: 1,
      },
      render() {},
      stats: { drawCalls: 1, frameCount: 1 },
    };

    const renderer = new THREE.WebGLRenderer({ canvas: { width: 320, height: 240 } as unknown as HTMLCanvasElement });
    (renderer as unknown as { engine: typeof fakeEng }).engine = fakeEng;

    const scene = new THREE.Scene();
    const pivotA = new THREE.Group();
    const pivotB = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), undefined, 2);
    pivotA.add(box, inst);
    scene.add(pivotA, pivotB);
    const cam = new THREE.PerspectiveCamera(45, 320 / 240, 0.1, 100);

    // Frame 1: initial spawn
    renderer.render(scene, cam);
    const pivotASlot = pivotA._entityHandle!.slot;
    const pivotBSlot = pivotB._entityHandle!.slot;
    const boxSlot = box._entityHandle!.slot;
    const inst0Slot = inst._instanceHandles[0].slot;
    const inst1Slot = inst._instanceHandles[1].slot;
    expect(parentBySlot.get(boxSlot)).toBe(pivotASlot);
    expect(visBySlot.get(boxSlot)).toBe(true);
    expect(visBySlot.get(inst0Slot)).toBe(true);

    // Frame 2: animate pivotA Group transform -> MUST flush directly into SoA & markSlotDirty!
    dirtySlots.length = 0;
    pivotA.position.set(4, 2, -1);
    pivotA.rotation.y = Math.PI / 2;
    pivotA.scale.set(2, 2, 2);
    renderer.render(scene, cam);
    expect(dirtySlots).toContain(pivotASlot);
    expect(positions[pivotASlot * 4]).toBeCloseTo(4, 5);
    expect(positions[pivotASlot * 4 + 1]).toBeCloseTo(2, 5);
    expect(positions[pivotASlot * 4 + 2]).toBeCloseTo(-1, 5);
    expect(scales[pivotASlot * 4]).toBeCloseTo(2, 5);
    expect(Math.abs(rotations[pivotASlot * 4 + 1])).toBeCloseTo(Math.SQRT1_2, 4);

    // Frame 3: hiding parent Group MUST hide descendant Mesh & InstancedMesh instances!
    pivotA.visible = false;
    renderer.render(scene, cam);
    expect(visBySlot.get(boxSlot)).toBe(false);
    expect(visBySlot.get(inst0Slot)).toBe(false);
    expect(visBySlot.get(inst1Slot)).toBe(false);

    // Frame 4: live reparenting box under visible pivotB keeps the SAME WASM slot (zero destroy/respawn churn!),
    // restores visibility & updates WASM parent!
    pivotB.attach(box);
    renderer.render(scene, cam);
    expect(destroyedSlots).toHaveLength(0);
    expect(box._entityHandle!.slot).toBe(boxSlot);
    expect(parentBySlot.get(boxSlot)).toBe(pivotBSlot);
    expect(visBySlot.get(boxSlot)).toBe(true);
    expect(visBySlot.get(inst0Slot)).toBe(false); // still under hidden pivotA

    // Frame 5: parent.remove detaches & destroys WASM handle; re-adding respawns cleanly at root!
    pivotB.remove(box);
    expect(destroyedSlots).toEqual([boxSlot]);
    renderer.render(scene, cam);

    scene.add(box);
    renderer.render(scene, cam);
    const respawnedSlot = box._entityHandle!.slot;
    expect(respawnedSlot).not.toBe(boxSlot);
    expect(parentBySlot.get(respawnedSlot)).toBeNull();
    expect(visBySlot.get(respawnedSlot)).toBe(true);

    // Material copy() & clone() preserve subclass & all physical optics independently
    const origPhys = new THREE.MeshPhysicalMaterial({
      color: 0x3366ff,
      roughness: 0.15,
      metalness: 0.2,
      transmission: 0.85,
      ior: 1.54,
      clearcoat: 0.9,
      sheen: 0.5,
      sheenColor: 0xffaa88,
      iridescence: 0.7,
      iridescenceThicknessRange: [120, 480],
      anisotropy: 0.6,
      dispersion: 0.04,
      side: THREE.DoubleSide,
    });
    const clonedPhys = origPhys.clone();
    expect(clonedPhys).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(clonedPhys.transmission).toBeCloseTo(0.85, 5);
    expect(clonedPhys.ior).toBeCloseTo(1.54, 5);
    expect(clonedPhys.clearcoat).toBeCloseTo(0.9, 5);
    expect(clonedPhys.iridescenceThicknessRange).toEqual([120, 480]);
    expect(clonedPhys.dispersion).toBeCloseTo(0.04, 5);
    expect(clonedPhys.side).toBe(THREE.DoubleSide);
    clonedPhys.color.set(0xff0000);
    clonedPhys.iridescenceThicknessRange[1] = 900;
    expect(origPhys.color.getHex()).toBe(0x3366ff);
    expect(origPhys.iridescenceThicknessRange[1]).toBe(480);

    const basicClone = new THREE.MeshBasicMaterial({ color: 0x00ff88, opacity: 0.4, transparent: true }).clone();
    expect(basicClone).toBeInstanceOf(THREE.MeshBasicMaterial);
    expect(basicClone.toBaryDescriptor().unlit).toBe(true);
    expect(basicClone.opacity).toBeCloseTo(0.4, 5);

    // normalScale & real-time Subsurface Scattering (subsurface, subsurfaceColor, subsurfaceRadius) parity
    const jade = new THREE.MeshPhysicalMaterial({
      color: 0x33aa66,
      roughness: 0.25,
      normalScale: new THREE.Vector2(1.5, 2.5),
      subsurface: 0.8,
      subsurfaceColor: 0x44ee88,
      subsurfaceRadius: [0.35, 1.0, 0.4],
    });
    const jadeDesc = jade.toBaryDescriptor();
    expect(jadeDesc.normalScale).toBeCloseTo(2.0, 5);
    expect(jadeDesc.subsurface).toBeCloseTo(0.8, 5);
    expect(jadeDesc.subsurfaceColor[1]).toBeGreaterThan(jadeDesc.subsurfaceColor[0]);
    expect(jadeDesc.subsurfaceRadius).toEqual([0.35, 1.0, 0.4]);

    const jadeClone = jade.clone();
    expect(jadeClone.normalScale.x).toBeCloseTo(1.5, 5);
    expect(jadeClone.normalScale.y).toBeCloseTo(2.5, 5);
    expect(jadeClone.subsurface).toBeCloseTo(0.8, 5);
    jadeClone.normalScale.set(0.2, 0.2);
    jadeClone.subsurfaceRadius[0] = 9.0;
    expect(jade.normalScale.x).toBeCloseTo(1.5, 5);
    expect(jade.subsurfaceRadius[0]).toBeCloseTo(0.35, 5);
  });

  it('provides Sphere, Plane, Ray, Frustum, Box3.getBoundingSphere & real Ray on Raycaster (v2.4.76)', () => {
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
    cam.position.set(0, 4, 8);
    cam.lookAt(0, 0, 0);

    // Raycaster.ray is a real THREE.Ray supporting ground-plane drag picking!
    const rc = new THREE.Raycaster();
    rc.setFromCamera({ x: 0, y: 0 }, cam);
    expect(rc.ray).toBeInstanceOf(THREE.Ray);
    const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hitGround = rc.ray.intersectPlane(ground, new THREE.Vector3());
    expect(hitGround).not.toBeNull();
    expect(hitGround!.x).toBeCloseTo(0, 4);
    expect(hitGround!.y).toBeCloseTo(0, 4);
    expect(hitGround!.z).toBeCloseTo(0, 4);

    // Box3 <-> Sphere & Ray intersection
    const box = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const sphere = box.getBoundingSphere();
    expect(sphere.center.length()).toBeCloseTo(0, 5);
    expect(sphere.radius).toBeCloseTo(Math.sqrt(3), 4);
    expect(sphere.intersectsBox(box)).toBe(true);
    expect(sphere.intersectsPlane(ground)).toBe(true);
    expect(rc.ray.intersectsSphere(sphere)).toBe(true);
    expect(rc.ray.intersectsBox(box)).toBe(true);
    const hitBox = rc.ray.intersectBox(box, new THREE.Vector3())!;
    expect(hitBox.z).toBeCloseTo(1, 3);
    expect(hitBox.y).toBeCloseTo(0.5, 3);

    // Frustum extracted from camera projection*view matrix culls behind/outside points & boxes
    cam.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(vp);
    expect(frustum.containsPoint(new THREE.Vector3(0, 0, 0))).toBe(true);
    expect(frustum.containsPoint(new THREE.Vector3(0, 4, 20))).toBe(false);
    expect(frustum.intersectsBox(box)).toBe(true);
    expect(
      frustum.intersectsBox(new THREE.Box3(new THREE.Vector3(40, 40, 40), new THREE.Vector3(42, 42, 42))),
    ).toBe(false);
  });

  it('supports CapsuleGeometry, CircleGeometry, RingGeometry, BufferGeometry.computeBoundingSphere & mergeGeometries (v2.4.77)', async () => {
    const { Geometries, mergeGeometries } = await import('./geometry/primitives.js');

    const cap = new THREE.CapsuleGeometry(0.5, 2.0, 8, 16);
    const capBox = cap.computeBoundingBox();
    // Capsule total height = length (2.0) + 2*radius (1.0) = 3.0 -> [-1.5, +1.5]
    expect(capBox.min.y).toBeCloseTo(-1.5, 3);
    expect(capBox.max.y).toBeCloseTo(1.5, 3);
    expect(capBox.max.x).toBeCloseTo(0.5, 3);
    const capSphere = cap.computeBoundingSphere();
    expect(capSphere.radius).toBeCloseTo(1.5, 2);

    const circle = new THREE.CircleGeometry(2.0, 24);
    expect(circle.computeBoundingSphere().radius).toBeCloseTo(2.0, 3);

    const ring = new THREE.RingGeometry(1.0, 3.0, 24);
    expect(ring.computeBoundingBox().max.x).toBeCloseTo(3.0, 3);

    // mergeGeometries combines colored and uncolored meshes cleanly into one GPU buffer
    const g1 = Geometries.box(1, 1, 1);
    const colors1 = new Float32Array(g1.vertexCount * 4);
    for (let i = 0; i < g1.vertexCount; i++) {
      colors1[i * 4] = 0.9;
      colors1[i * 4 + 1] = 0.2;
      colors1[i * 4 + 2] = 0.1;
      colors1[i * 4 + 3] = 1.0;
    }
    g1.colors = colors1;
    const g2 = Geometries.cone(0.5, 1.5, 12);
    const merged = mergeGeometries([g1, g2]);
    expect(merged.vertexCount).toBe(g1.vertexCount + g2.vertexCount);
    expect(merged.indexCount).toBe(g1.indexCount + g2.indexCount);
    expect(merged.colors).toBeDefined();
    expect(merged.colors![0]).toBeCloseTo(0.9, 4);
    // Uncolored second mesh is padded to opaque white [1,1,1,1]
    expect(merged.colors![g1.vertexCount * 4]).toBeCloseTo(1.0, 4);
    expect(merged.colors![g1.vertexCount * 4 + 1]).toBeCloseTo(1.0, 4);
  });

  it('provides drop-in THREE.OrbitControls with Perspective & Orthographic cameras (v2.4.78)', () => {
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const mockEl = {
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    };
    const emit = (type: string, ev: unknown) => {
      for (const fn of listeners.get(type) ?? []) fn(ev);
    };

    const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 100);
    cam.position.set(0, 0, 10);
    const controls = new THREE.OrbitControls(cam, mockEl as unknown as HTMLElement, {
      enableDamping: false,
      zoomToCursor: true,
    });
    expect(controls.getDistance()).toBeCloseTo(10, 4);
    controls.setViewPreset('right', { durationSec: 0, radius: 10 });
    expect(cam.position.x).toBeCloseTo(10, 3);
    expect(cam.position.z).toBeCloseTo(0, 3);

    controls.target.set(2, 1, -1);
    controls.update(1 / 60);
    expect(controls.target.x).toBeCloseTo(2, 4);
    expect(cam.position.x).toBeCloseTo(12, 3);

    // Orthographic camera wheel zoom updates THREE.OrthographicCamera.zoom cleanly
    const ortho = new THREE.OrthographicCamera(-8, 8, 6, -6, 0.1, 100);
    ortho.position.set(0, 0, 10);
    const orthoCtrl = new THREE.OrbitControls(ortho, mockEl as unknown as HTMLElement, {
      enableDamping: false,
    });
    emit('wheel', { deltaY: -400, clientX: 400, clientY: 300, preventDefault() {} });
    orthoCtrl.update(1 / 60);
    expect(ortho.zoom).toBeGreaterThan(1.3);

    controls.dispose();
    orthoCtrl.dispose();
  });

  it('uploads THREE.DataTexture & CanvasTexture PBR maps with semantic formats and G/B MR packing (v2.4.79)', async () => {
    const {
      MAT_TEX_BASE_COLOR,
      MAT_TEX_EMISSIVE,
      MAT_TEX_METALLIC_ROUGHNESS,
      MAT_TEX_NORMAL,
      MAT_TEX_OCCLUSION,
    } = await import('./scene/material.js');

    const dataUploads: Array<{ data: Uint8Array; width: number; height: number; sem: unknown }> = [];
    const sourceUploads: Array<{ source: unknown; sem: unknown }> = [];
    const groups: Array<Record<string, unknown>> = [];
    const registeredMats: Array<Record<string, unknown>> = [];
    const updatedMats: Array<{ id: number; desc: Record<string, unknown> }> = [];

    const fakeTexMgr = {
      createTextureFromData(data: Uint8Array | Uint8ClampedArray, width: number, height: number, sem: unknown) {
        const copy = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        dataUploads.push({ data: new Uint8Array(copy), width, height, sem });
        return { kind: 'data', sem, idx: dataUploads.length };
      },
      createTextureFromSource(source: unknown, sem: unknown) {
        sourceUploads.push({ source, sem });
        return { kind: 'source', sem, idx: sourceUploads.length };
      },
      registerTextureGroup(textures: Record<string, unknown>) {
        groups.push(textures);
        return groups.length;
      },
    };

    const fakeEng = {
      scene: {
        registerMaterial(desc: Record<string, unknown>) {
          registeredMats.push(desc);
          return registeredMats.length;
        },
        updateMaterial(id: number, desc: Record<string, unknown>) {
          updatedMats.push({ id, desc });
        },
        registerMesh() { return 1; },
        spawn() {
          return {
            slot: 0,
            setPosition() {},
            setQuaternion() {},
            setScale() {},
            setVisible() {},
            setMaterial() {},
            setParent() {},
            dispose() {},
          };
        },
        camera: {
          projection: 'perspective',
          fov: 45,
          near: 0.1,
          far: 100,
          shiftX: 0,
          shiftY: 0,
          aspect: 1,
          orthoHalfHeight: 5,
          up: [0, 1, 0],
          setPosition() {},
          lookAt() {},
        },
        lights: {
          clearPointLights() {},
          setDirectionalLight() {},
          setAmbient() {},
          setHemisphere() {},
        },
      },
      world: {
        views() {
          return {
            positions: new Float32Array(32),
            rotations: new Float32Array(32),
            scales: new Float32Array(32),
          };
        },
        markDirty() {},
      },
      renderer: {
        textures: fakeTexMgr,
        shadowsEnabled: false,
        exposure: 1,
        toneMapping: 'agx-punchy',
        skyHorizon: [0, 0, 0],
        skyZenith: [0, 0, 0],
        fogColor: [0, 0, 0],
        fogDensity: 0,
        fogHeightFalloff: 0,
        fogBaseHeight: 0,
        fogAnisotropy: 0,
        backgroundBlurriness: 0,
        backgroundIntensity: 1,
        backgroundRotation: 0,
        iblIntensity: 1,
      },
      render() {},
      stats: { drawCalls: 1, frameCount: 1 },
    };

    const fakeCanvas = { width: 64, height: 64 } as unknown as HTMLCanvasElement;
    const albedoTex = new THREE.CanvasTexture(fakeCanvas);
    const normalTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
    // Separate roughness (G=180) and metalness (B=220) textures must pack into G=180, B=220!
    const roughTex = new THREE.DataTexture(new Uint8Array([0, 180, 0, 255]), 1, 1);
    const metalTex = new THREE.DataTexture(new Uint8Array([0, 0, 220, 255]), 1, 1);
    const aoTex = new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1);
    const emissiveTex = new THREE.DataTexture(new Uint8Array([255, 64, 0, 255]), 1, 1);

    const mat = new THREE.MeshStandardMaterial({
      map: albedoTex,
      normalMap: normalTex,
      roughnessMap: roughTex,
      metalnessMap: metalTex,
      aoMap: aoTex,
      aoMapIntensity: 0.75,
      emissiveMap: emissiveTex,
    });

    const renderer = new THREE.WebGLRenderer({ canvas: { width: 320, height: 240 } as unknown as HTMLCanvasElement });
    (renderer as unknown as { engine: typeof fakeEng }).engine = fakeEng;

    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
    const cam = new THREE.PerspectiveCamera(45, 320 / 240, 0.1, 100);
    renderer.render(scene, cam);

    expect(sourceUploads.length).toBe(1);
    expect(sourceUploads[0].sem).toBe('baseColor');
    expect(groups.length).toBe(1);
    expect(registeredMats.length).toBe(1);
    const expectedFlags =
      MAT_TEX_BASE_COLOR |
      MAT_TEX_NORMAL |
      MAT_TEX_METALLIC_ROUGHNESS |
      MAT_TEX_OCCLUSION |
      MAT_TEX_EMISSIVE;
    expect(registeredMats[0].texFlags).toBe(expectedFlags);
    expect(registeredMats[0].textureGroupId).toBe(1);
    expect(registeredMats[0].aoStrength).toBeCloseTo(0.75, 4);

    // Verify packed G/B metallicRoughness upload
    const mrUpload = dataUploads.find((u) => u.sem === 'metallicRoughness')!;
    expect(mrUpload.data[1]).toBe(180);
    expect(mrUpload.data[2]).toBe(220);

    // Live CanvasTexture update (`needsUpdate = true`) re-uploads and refreshes GPU material group!
    albedoTex.needsUpdate = true;
    renderer.render(scene, cam);
    expect(sourceUploads.length).toBe(2);
    expect(updatedMats.length).toBe(1);
    expect(updatedMats[0].desc.textureGroupId).toBe(2);
  });

  it('provides MathUtils, Spherical, Cylindrical, Vector3 coord setters & MeshBasicMaterial.map (v2.4.82)', () => {
    expect(THREE.MathUtils.clamp(5, 0, 2)).toBe(2);
    expect(THREE.MathUtils.lerp(10, 20, 0.25)).toBeCloseTo(12.5, 5);
    expect(THREE.MathUtils.degToRad(180)).toBeCloseTo(Math.PI, 6);
    expect(THREE.MathUtils.radToDeg(Math.PI * 0.5)).toBeCloseTo(90, 5);
    expect(THREE.MathUtils.smoothstep(0.5, 0, 1)).toBeCloseTo(0.5, 5);
    expect(THREE.MathUtils.damp(0, 10, 4, 0.5)).toBeGreaterThan(8);
    expect(THREE.MathUtils.isPowerOfTwo(256)).toBe(true);
    expect(THREE.MathUtils.ceilPowerOfTwo(300)).toBe(512);
    expect(THREE.MathUtils.seededRandom(42)).toBeCloseTo(THREE.MathUtils.seededRandom(42), 10);
    expect(THREE.MathUtils.generateUUID()).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);

    // Spherical <-> Vector3 round-trip
    const vOrig = new THREE.Vector3(3, 4, 5);
    const sph = new THREE.Spherical().setFromVector3(vOrig);
    const vFromSph = new THREE.Vector3().setFromSpherical(sph);
    expect(vFromSph.x).toBeCloseTo(3, 4);
    expect(vFromSph.y).toBeCloseTo(4, 4);
    expect(vFromSph.z).toBeCloseTo(5, 4);

    // Cylindrical <-> Vector3 round-trip
    const cyl = new THREE.Cylindrical().setFromVector3(vOrig);
    const vFromCyl = new THREE.Vector3().setFromCylindrical(cyl);
    expect(vFromCyl.x).toBeCloseTo(3, 4);
    expect(vFromCyl.y).toBeCloseTo(4, 4);
    expect(vFromCyl.z).toBeCloseTo(5, 4);

    // MeshBasicMaterial forwards `map` cleanly to unlit PBR descriptor
    const tex = new THREE.DataTexture(new Uint8Array([255, 128, 0, 255]), 1, 1);
    const basic = new THREE.MeshBasicMaterial({ color: 0xffffff, map: tex });
    expect(basic.map).toBe(tex);
    expect(basic.toBaryDescriptor().unlit).toBe(true);
  });

  it('supports Color(r,g,b)/#rgb/CSS/HSL, full Vector2 algebra & TextureLoader (v2.4.83)', async () => {
    // 3-arg linear RGB constructor (must NOT treat r=1 as hex 0x000001!)
    const cRgb = new THREE.Color(1, 0.5, 0.25);
    expect(cRgb.r).toBeCloseTo(1, 5);
    expect(cRgb.g).toBeCloseTo(0.5, 5);
    expect(cRgb.b).toBeCloseTo(0.25, 5);

    // 3-char hex shorthand, rgb() CSS string & named CSS color
    const cShort = new THREE.Color('#f0a');
    expect(cShort.getHexString()).toBe('ff00aa');
    const cCss = new THREE.Color('rgb(255, 0, 0)');
    expect(cCss.r).toBeCloseTo(1, 4);
    expect(cCss.g).toBeCloseTo(0, 4);
    const cNamed = new THREE.Color('gold');
    expect(cNamed.getHexString()).toBe('ffd700');

    // HSL round-trip & offsetHSL
    const cHsl = new THREE.Color().setHSL(0.25, 0.8, 0.5);
    const hslOut = cHsl.getHSL({ h: 0, s: 0, l: 0 });
    expect(hslOut.h).toBeCloseTo(0.25, 4);
    expect(hslOut.s).toBeCloseTo(0.8, 4);
    expect(hslOut.l).toBeCloseTo(0.5, 4);
    expect(cHsl.clone().multiplyScalar(0.5).r).toBeCloseTo(cHsl.r * 0.5, 5);

    // Vector2 full algebra
    const v2a = new THREE.Vector2(3, 4);
    expect(v2a.length()).toBeCloseTo(5, 5);
    expect(v2a.clone().normalize().length()).toBeCloseTo(1, 5);
    expect(v2a.dot(new THREE.Vector2(1, 2))).toBe(11);
    expect(v2a.cross(new THREE.Vector2(1, 2))).toBe(2);
    expect(v2a.distanceTo(new THREE.Vector2(0, 0))).toBeCloseTo(5, 5);
    expect(v2a.clone().lerp(new THREE.Vector2(13, 14), 0.5).toArray()).toEqual([8, 9]);

    // TextureLoader with mocked fetch + createImageBitmap
    const g = globalThis as unknown as Record<string, unknown>;
    const prevFetch = g.fetch;
    const prevBitmap = g.createImageBitmap;
    const fakeBitmap = { width: 32, height: 32, close() {} };
    g.fetch = async (url: string) => ({ ok: url === '/assets/wood.png', status: 200, blob: async () => new Blob() });
    g.createImageBitmap = async () => fakeBitmap;
    try {
      const loader = new THREE.TextureLoader().setPath('/assets/');
      const loaded = await loader.loadAsync('wood.png');
      expect(loaded.image).toBe(fakeBitmap);
      expect(loaded.version).toBeGreaterThan(0);
    } finally {
      g.fetch = prevFetch;
      g.createImageBitmap = prevBitmap;
    }
  });

  it('provides EventDispatcher on OrbitControls, Box2, Line3, Triangle & Ray.intersectTriangle (v2.4.84)', () => {
    // EventDispatcher standalone + OrbitControls 'change' event wiring
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const mockEl = {
      addEventListener(type: string, fn: (e: unknown) => void) {
        (listeners.get(type) ?? (listeners.set(type, []), listeners.get(type)!)).push(fn);
      },
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    };
    const cam = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 100);
    cam.position.set(0, 0, 10);
    const controls = new THREE.OrbitControls(cam, mockEl as unknown as HTMLElement, { enableDamping: false });
    let changeCount = 0;
    const onChange = (ev: THREE.BaseEvent) => {
      expect(ev.type).toBe('change');
      expect(ev.target).toBe(controls);
      changeCount++;
    };
    controls.addEventListener('change', onChange);
    expect(controls.hasEventListener('change', onChange)).toBe(true);
    controls.setViewPreset('top', { durationSec: 0, radius: 10 });
    controls.update(1 / 60);
    expect(changeCount).toBeGreaterThanOrEqual(1);
    const beforeRemove = changeCount;
    controls.removeEventListener('change', onChange);
    expect(controls.hasEventListener('change', onChange)).toBe(false);
    controls.setViewPreset('front', { durationSec: 0, radius: 10 });
    controls.update(1 / 60);
    expect(changeCount).toBe(beforeRemove);
    controls.dispose();

    // Box2
    const b2 = new THREE.Box2().setFromPoints([new THREE.Vector2(-2, 1), new THREE.Vector2(4, 5)]);
    expect(b2.getCenter().toArray()).toEqual([1, 3]);
    expect(b2.getSize().toArray()).toEqual([6, 4]);
    expect(b2.containsPoint(new THREE.Vector2(0, 2))).toBe(true);
    expect(b2.distanceToPoint(new THREE.Vector2(7, 5))).toBeCloseTo(3, 5);

    // Line3
    const line = new THREE.Line3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 0));
    expect(line.distance()).toBeCloseTo(10, 5);
    expect(line.getCenter().x).toBeCloseTo(5, 5);
    const closestOnLine = line.closestPointToPoint(new THREE.Vector3(3, 4, 0), true);
    expect(closestOnLine.x).toBeCloseTo(3, 5);
    expect(closestOnLine.y).toBeCloseTo(0, 5);

    // Triangle & Möller–Trumbore Ray.intersectTriangle
    const a = new THREE.Vector3(0, 0, 0);
    const b = new THREE.Vector3(4, 0, 0);
    const c = new THREE.Vector3(0, 4, 0);
    const tri = new THREE.Triangle(a, b, c);
    expect(tri.getArea()).toBeCloseTo(8, 5);
    expect(tri.getNormal().z).toBeCloseTo(1, 5);
    expect(tri.containsPoint(new THREE.Vector3(1, 1, 0))).toBe(true);
    expect(tri.containsPoint(new THREE.Vector3(3, 3, 0))).toBe(false);
    const clampedTri = tri.closestPointToPoint(new THREE.Vector3(3, 3, 2));
    expect(clampedTri.x).toBeCloseTo(2, 4);
    expect(clampedTri.y).toBeCloseTo(2, 4);
    expect(clampedTri.z).toBeCloseTo(0, 4);

    // Front-facing ray hits at z=0, back-facing culled when backfaceCulling=true
    const frontRay = new THREE.Ray(new THREE.Vector3(1, 1, 5), new THREE.Vector3(0, 0, -1));
    const hit = frontRay.intersectTriangle(a, b, c, true);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(1, 5);
    expect(hit!.y).toBeCloseTo(1, 5);
    expect(hit!.z).toBeCloseTo(0, 5);
    const backRay = new THREE.Ray(new THREE.Vector3(1, 1, -5), new THREE.Vector3(0, 0, 1));
    expect(backRay.intersectTriangle(a, b, c, true)).toBeNull();
    expect(backRay.intersectTriangle(a, b, c, false)).not.toBeNull();

    // BufferGeometry.setAttribute('position', ...) invalidates cached boundingSphere
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    expect(bg.computeBoundingSphere().radius).toBeLessThan(2);
    bg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 10, 0, 0, 0, 10, 0], 3));
    expect(bg.boundingSphere).toBeNull();
    expect(bg.computeBoundingSphere().radius).toBeGreaterThan(5);
  });

  it('supports LatheGeometry, TorusKnotGeometry, Octahedron/Tetrahedron & Lambert/Phong materials (v2.4.86)', () => {
    const vase = new THREE.LatheGeometry([
      new THREE.Vector2(0.3, 0),
      new THREE.Vector2(0.6, 0.5),
      new THREE.Vector2(0.4, 1.2),
    ], 16);
    const vaseBox = vase.computeBoundingBox();
    expect(vaseBox.min.y).toBeCloseTo(0, 4);
    expect(vaseBox.max.y).toBeCloseTo(1.2, 4);
    expect(vaseBox.max.x).toBeCloseTo(0.6, 2);

    const knot = new THREE.TorusKnotGeometry(1.0, 0.25, 48, 8, 2, 3);
    expect(knot._baryGeo.vertexCount).toBeGreaterThan(300);
    expect(knot._baryGeo.indexCount).toBe(48 * 8 * 6);
    expect(knot.computeBoundingSphere().radius).toBeGreaterThan(1.2);

    const oct = new THREE.OctahedronGeometry(2.0, 0);
    expect(oct._baryGeo.indexCount).toBe(8 * 3);
    expect(oct.computeBoundingSphere().radius).toBeCloseTo(2.0, 3);

    const tet = new THREE.TetrahedronGeometry(1.5, 1);
    expect(tet._baryGeo.indexCount).toBe(4 * 4 * 3);
    expect(tet.computeBoundingSphere().radius).toBeCloseTo(1.5, 3);

    const lambert = new THREE.MeshLambertMaterial({ color: 0xcc8844 });
    expect(lambert.metalness).toBe(0);
    expect(lambert.roughness).toBeCloseTo(0.92, 4);
    expect(lambert.clone()).toBeInstanceOf(THREE.MeshLambertMaterial);

    const phongGlossy = new THREE.MeshPhongMaterial({ color: 0x4488ff, shininess: 180 });
    const phongMatte = new THREE.MeshPhongMaterial({ color: 0x4488ff, shininess: 10 });
    expect(phongGlossy.roughness).toBeLessThan(phongMatte.roughness);
    expect(phongGlossy.clone()).toBeInstanceOf(THREE.MeshPhongMaterial);
  });
});
