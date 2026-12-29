import { describe, expect, it, vi } from 'vitest';
import { OrbitControls } from './controls/orbit.js';
import { PerspectiveCamera } from './scene/camera.js';
import {
  convertSpecGlossToMetalRough,
  extractGlbMaterialExtras,
  extractGlbNodeNames,
  extractGlbSpecGlossMaterials,
  GLBAsset,
} from './scene/gltf.js';
import type { Scene } from './scene/scene.js';
import { WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';

function createMockElement() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  return {
    addEventListener(type: string, fn: (e: unknown) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    emit(type: string, event: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
}

describe('GLBInstance ergonomics & OrbitControls.flyTo (v2.4.43)', () => {
  it('computes tight world-space bounds via Arvo transform and toggles visibility, shadow casting, and material overrides cleanly', async () => {
    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 64);

    // Lightweight Scene facade backed by real Rust WasmWorld
    const fakeScene = {
      world,
      spawn(opts: {
        meshId: number;
        materialId: number;
        position?: [number, number, number];
        rotation?: [number, number, number, number];
        scale?: [number, number, number];
        parent?: { id: number };
        castShadow?: boolean;
      }) {
        const id = world.spawn(opts.meshId, opts.materialId, 1.0);
        if (opts.position) world.setPosition(id, opts.position[0], opts.position[1], opts.position[2]);
        if (opts.rotation) world.setRotation(id, opts.rotation[0], opts.rotation[1], opts.rotation[2], opts.rotation[3]);
        if (opts.scale) world.setScale(id, opts.scale[0], opts.scale[1], opts.scale[2]);
        if (opts.parent) world.setParent(id, opts.parent.id);
        if (opts.castShadow !== undefined) world.setCastShadow(id, opts.castShadow);
        const slot = id & 0x000f_ffff;
        return {
          id,
          slot,
          get alive() { return world.isAlive(id); },
          setPosition(x: number, y: number, z: number) { world.setPosition(id, x, y, z); return this; },
          setRotation(x: number, y: number, z: number, w: number) { world.setRotation(id, x, y, z, w); return this; },
          setScale(x: number, y = x, z = x) { world.setScale(id, x, y, z); return this; },
          setVisible(v: boolean) { world.setVisible(id, v); return this; },
          setCastShadow(c: boolean) { world.setCastShadow(id, c); return this; },
          setMaterial(m: number) { world.setMaterial(id, m); return this; },
          setParent(p: { id: number } | null) { world.setParent(id, p ? p.id : 0xffff_ffff); return this; },
          destroy() { return world.despawn(id); },
        };
      },
      spawnGroup(opts: { position?: [number, number, number]; scale?: [number, number, number] }) {
        return this.spawn({ meshId: 0xffff_ffff, materialId: 0, position: opts.position, scale: opts.scale });
      },
    } as unknown as Scene;

    const parsed = {
      primitives: [
        {
          vertices: new Float32Array(0),
          indices: new Uint32Array(0),
          colors: new Float32Array(0),
          skinJoints: new Uint16Array(0),
          skinWeights: new Float32Array(0),
          bounds: [0, 0, 0, 1] as [number, number, number, number],
          aabbMin: [-1, 0, -0.5] as [number, number, number],
          aabbMax: [1, 2, 0.5] as [number, number, number],
          materialIndex: 0,
          draco: null,
        },
      ],
      materials: [],
      images: [],
      nodes: [
        {
          parent: -1,
          primitiveStart: 0,
          primitiveCount: 1,
          skinIndex: -1,
          lightIndex: -1,
          cameraIndex: -1,
          negativeScale: false,
          translation: [0, 0, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
          scale: [1, 1, 1] as [number, number, number],
        },
      ],
      lights: [],
      cameras: [],
      animations: [],
      skins: [],
    };

    const asset = new GLBAsset(fakeScene, parsed, [10], [7], [false], {
      textureCount: 0,
      dracoPrimitiveCount: 0,
      parseTimeMs: 0.1,
      gpuUploadTimeMs: 0.1,
    });
    const inst = asset.instantiate({ position: [10, 0, -4], scale: [2, 3, 1] });

    const b = inst.computeWorldBounds()!;
    expect(b).not.toBeNull();
    // Local X [-1, 1] * 2 + 10 = [8, 12]; Y [0, 2] * 3 = [0, 6]; Z [-0.5, 0.5] * 1 - 4 = [-4.5, -3.5]
    expect(b.min[0]).toBeCloseTo(8, 4);
    expect(b.max[0]).toBeCloseTo(12, 4);
    expect(b.min[1]).toBeCloseTo(0, 4);
    expect(b.max[1]).toBeCloseTo(6, 4);
    expect(b.min[2]).toBeCloseTo(-4.5, 4);
    expect(b.max[2]).toBeCloseTo(-3.5, 4);
    expect(b.center).toEqual([10, 3, -4]);

    // Toggle material override & restore original PBR material ID (7)
    const meshSlot = inst.entities[1].slot;
    const meta = () => world.views().instanceMeta;
    expect(meta()[meshSlot * 4 + 1]).toBe(7);
    inst.setMaterialOverride(42);
    expect(meta()[meshSlot * 4 + 1]).toBe(42);
    inst.restoreMaterials();
    expect(meta()[meshSlot * 4 + 1]).toBe(7);

    // Toggle visibility & castShadow flags in Rust SoA meta buffer (`[batchId, materialId, flags, skinOffset]`)
    inst.setVisible(false);
    expect((meta()[meshSlot * 4 + 2] & 2) === 0).toBe(true);
    inst.setVisible(true);
    expect((meta()[meshSlot * 4 + 2] & 2) !== 0).toBe(true);
    inst.setCastShadow(false);
    expect((meta()[meshSlot * 4 + 2] & 4) === 0).toBe(true);

    inst.dispose();
    expect(inst.computeWorldBounds()).toBeNull();
    world.dispose();
  });

  it('smoothly flies OrbitControls along the shortest azimuth arc, honors orthoHalfHeight, and cancels on user input', () => {
    const cam = new PerspectiveCamera({
      position: [0, 0, 10],
      target: [0, 0, 0],
      projection: 'orthographic',
      orthoHalfHeight: 8,
    });
    const el = createMockElement();
    const controls = new OrbitControls(cam, el as unknown as HTMLElement);
    // Start near +170 deg azimuth
    controls.setOrbit(10, (170 * Math.PI) / 180, Math.PI / 2, [0, 0, 0]);

    const onDone = vi.fn();
    // Fly across +-pi seam to -170 deg (shortest arc is +20 deg, NOT -340 deg!)
    controls.flyTo({
      target: [4, 2, 0],
      radius: 20,
      theta: (-170 * Math.PI) / 180,
      phi: Math.PI / 2,
      orthoHalfHeight: 4,
      durationSec: 1.0,
      onComplete: onDone,
    });

    expect(controls.isFlying).toBe(true);
    // Halfway through cubic ease-in-out: exact midpoint (e = 0.5)
    controls.update(0.5);
    expect(controls.target[0]).toBeCloseTo(2, 4);
    expect(controls.target[1]).toBeCloseTo(1, 4);
    expect(cam.orthoHalfHeight).toBeCloseTo(6, 4);
    // At midpoint of +170 -> +190 deg, camera must be on the -Z side (z < 0), proving shortest arc!
    expect(cam.position[2]).toBeLessThan(-10);
    expect(onDone).not.toHaveBeenCalled();

    controls.update(0.5);
    expect(controls.isFlying).toBe(false);
    expect(controls.target[0]).toBeCloseTo(4, 4);
    expect(cam.orthoHalfHeight).toBeCloseTo(4, 4);
    expect(onDone).toHaveBeenCalledTimes(1);

    // Manual pointerdown immediately cancels an active flight without firing onComplete
    const cancelledDone = vi.fn();
    controls.flyTo({ target: [100, 0, 0], durationSec: 2.0, onComplete: cancelledDone });
    expect(controls.isFlying).toBe(true);
    controls.update(0.25);
    el.emit('pointerdown', { pointerId: 1, button: 0, clientX: 10, clientY: 10, shiftKey: false });
    expect(controls.isFlying).toBe(false);
    controls.update(2.0);
    expect(cancelledDone).not.toHaveBeenCalled();
    expect(controls.target[0]).toBeLessThan(20);

    controls.dispose();
  });

  it('extracts GLB node names with zero WASM overhead and resolves named nodes & per-node material overrides (v2.4.49)', async () => {
    // 1. Build a minimal valid GLB header + JSON chunk with named and unnamed nodes
    const jsonText = JSON.stringify({
      asset: { version: '2.0' },
      nodes: [{ name: 'WatchBezel' }, {}, { name: 'SapphireCrown' }, { name: 'WatchBezel' }],
    });
    const jsonRaw = new TextEncoder().encode(jsonText);
    const pad = (4 - (jsonRaw.byteLength % 4)) % 4;
    const chunkLen = jsonRaw.byteLength + pad;
    const glb = new Uint8Array(20 + chunkLen);
    const dv = new DataView(glb.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, glb.byteLength, true);
    dv.setUint32(12, chunkLen, true);
    dv.setUint32(16, 0x4e4f534a, true);
    glb.set(jsonRaw, 20);
    for (let i = 0; i < pad; i++) glb[20 + jsonRaw.byteLength + i] = 0x20;

    expect(extractGlbNodeNames(glb)).toEqual(['WatchBezel', '', 'SapphireCrown', 'WatchBezel']);
    expect(extractGlbNodeNames(new Uint8Array([1, 2, 3]))).toEqual([]);

    // 2. Verify GLBInstance.getNodeByName / getNodesByName / setNodeMaterial on live WasmWorld
    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 64);
    const fakeScene = {
      world,
      spawn(opts: {
        meshId: number;
        materialId: number;
        position?: [number, number, number];
        rotation?: [number, number, number, number];
        scale?: [number, number, number];
        parent?: { id: number };
        castShadow?: boolean;
      }) {
        const id = world.spawn(opts.meshId, opts.materialId, 1.0);
        if (opts.parent) world.setParent(id, opts.parent.id);
        const slot = id & 0x000f_ffff;
        return {
          id,
          slot,
          get alive() { return world.isAlive(id); },
          setPosition(x: number, y: number, z: number) { world.setPosition(id, x, y, z); return this; },
          setRotation(x: number, y: number, z: number, w: number) { world.setRotation(id, x, y, z, w); return this; },
          setScale(x: number, y = x, z = x) { world.setScale(id, x, y, z); return this; },
          setVisible(v: boolean) { world.setVisible(id, v); return this; },
          setCastShadow(c: boolean) { world.setCastShadow(id, c); return this; },
          setMaterial(m: number) { world.setMaterial(id, m); return this; },
          setParent(p: { id: number } | null) { world.setParent(id, p ? p.id : 0xffff_ffff); return this; },
          destroy() { return world.despawn(id); },
        };
      },
      spawnGroup(opts: { position?: [number, number, number]; scale?: [number, number, number] }) {
        return this.spawn({ meshId: 0xffff_ffff, materialId: 0, position: opts.position, scale: opts.scale });
      },
    } as unknown as Scene;

    const dummyPrim = {
      vertices: new Float32Array(0),
      indices: new Uint32Array(0),
      colors: new Float32Array(0),
      skinJoints: new Uint16Array(0),
      skinWeights: new Uint16Array(0),
      bounds: [0, 0, 0, 1] as [number, number, number, number],
      aabbMin: [-1, -1, -1] as [number, number, number],
      aabbMax: [1, 1, 1] as [number, number, number],
      materialIndex: 0,
      draco: null,
    };
    const parsed = {
      primitives: [dummyPrim, dummyPrim, dummyPrim],
      materials: [],
      images: [],
      nodes: [
        {
          parent: -1, primitiveStart: 0, primitiveCount: 2, skinIndex: -1, lightIndex: -1, cameraIndex: -1,
          negativeScale: false, translation: [0, 0, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number],
        },
        {
          parent: -1, primitiveStart: 2, primitiveCount: 1, skinIndex: -1, lightIndex: -1, cameraIndex: -1,
          negativeScale: false, translation: [2, 0, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number],
        },
      ],
      lights: [],
      cameras: [],
      animations: [],
      skins: [],
    };

    const asset = new GLBAsset(fakeScene, parsed, [10, 11, 12], [3, 4, 5], [false, false, false], {
      textureCount: 0,
      dracoPrimitiveCount: 0,
      parseTimeMs: 0.1,
      gpuUploadTimeMs: 0.1,
      nodeNames: ['BezelAssembly', 'Crown'],
    });
    const inst = asset.instantiate();

    expect(inst.nodeNames).toEqual(['BezelAssembly', 'Crown']);
    expect(inst.getNodeByName('BezelAssembly')).not.toBeNull();
    // Case-insensitive fallback
    const crown = inst.getNodeByName('crown');
    expect(crown).not.toBeNull();
    expect(inst.getNodeByName('MissingNode')).toBeNull();

    // Multi-primitive group node 'BezelAssembly' updates both its mesh primitives (2) without touching 'Crown'
    expect(inst.setNodeMaterial('BezelAssembly', 88)).toBe(2);
    const meta = () => world.views().instanceMeta;
    expect(meta()[crown!.slot * 4 + 1]).toBe(5);
    expect(inst.setNodeMaterial('crown', 99)).toBe(1);
    expect(meta()[crown!.slot * 4 + 1]).toBe(99);

    inst.restoreMaterials();
    expect(meta()[crown!.slot * 4 + 1]).toBe(5);

    inst.dispose();
    expect(inst.getNodeByName('Crown')).toBeNull();
    world.dispose();
  });

  it('converts KHR_materials_pbrSpecularGlossiness factors & diffuseTexture with zero WASM growth', () => {
    const gold = convertSpecGlossToMetalRough([0, 0, 0, 1], [1.0, 0.78, 0.34], 0.85);
    expect(gold.metallic).toBeGreaterThan(0.95);
    expect(gold.roughness).toBeCloseTo(0.15, 4);
    expect(gold.baseColor[0]).toBeGreaterThan(0.95);

    const plastic = convertSpecGlossToMetalRough([0.8, 0.05, 0.05, 1], [0.04, 0.04, 0.04], 0.3);
    expect(plastic.metallic).toBeLessThan(0.05);
    expect(plastic.roughness).toBeCloseTo(0.7, 4);
    expect(plastic.baseColor[0]).toBeGreaterThan(0.75);

    const json = JSON.stringify({
      asset: { version: '2.0' },
      textures: [{ source: 2 }],
      materials: [
        {
          name: 'LegacyGold',
          extensions: {
            KHR_materials_pbrSpecularGlossiness: {
              diffuseFactor: [0, 0, 0, 1],
              specularFactor: [0.95, 0.75, 0.3],
              glossinessFactor: 0.9,
              diffuseTexture: { index: 0 },
            },
          },
        },
      ],
    });
    const jb = new TextEncoder().encode(json);
    const padded = (jb.byteLength + 3) & ~3;
    const glb = new Uint8Array(20 + padded);
    const dv = new DataView(glb.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, glb.byteLength, true);
    dv.setUint32(12, padded, true);
    dv.setUint32(16, 0x4e4f534a, true);
    glb.set(jb, 20);
    for (let i = jb.byteLength; i < padded; i++) glb[20 + i] = 0x20;

    const overrides = extractGlbSpecGlossMaterials(glb);
    expect(overrides.size).toBe(1);
    const entry = overrides.get(0)!;
    expect(entry.metallic).toBeGreaterThan(0.95);
    expect(entry.roughness).toBeCloseTo(0.1, 4);
    expect(entry.diffuseImageIndex).toBe(2);
  });

  it('extracts normalTexture.scale & subsurface metadata from GLB and supports hierarchical setNodeVisible / restoreNodeMaterial (v2.4.73)', async () => {
    const json = JSON.stringify({
      asset: { version: '2.0' },
      materials: [
        {
          name: 'BrushedSteel',
          normalTexture: { index: 0, scale: 2.25 },
        },
        {
          name: 'ImperialJade',
          normalTexture: { index: 1, scale: 0.6 },
          extras: {
            bary: {
              subsurface: 0.78,
              subsurfaceColor: [0.22, 0.85, 0.42],
              subsurfaceRadius: [0.3, 1.0, 0.35],
            },
          },
        },
        {
          name: 'KhrWax',
          extensions: {
            KHR_materials_subsurface: {
              subsurfaceFactor: 0.65,
              subsurfaceColor: [0.95, 0.82, 0.6],
              subsurfaceRadius: [1.2, 0.5, 0.2],
            },
          },
        },
        { name: 'PlainMat' },
      ],
    });
    const jb = new TextEncoder().encode(json);
    const padded = (jb.byteLength + 3) & ~3;
    const glb = new Uint8Array(20 + padded);
    const dv = new DataView(glb.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, glb.byteLength, true);
    dv.setUint32(12, padded, true);
    dv.setUint32(16, 0x4e4f534a, true);
    glb.set(jb, 20);
    for (let i = jb.byteLength; i < padded; i++) glb[20 + i] = 0x20;

    const extras = extractGlbMaterialExtras(glb);
    expect(extras.size).toBe(3);
    expect(extras.get(0)?.normalScale).toBeCloseTo(2.25, 5);
    expect(extras.get(1)?.normalScale).toBeCloseTo(0.6, 5);
    expect(extras.get(1)?.subsurface).toBeCloseTo(0.78, 5);
    expect(extras.get(1)?.subsurfaceColor).toEqual([0.22, 0.85, 0.42]);
    expect(extras.get(1)?.subsurfaceRadius).toEqual([0.3, 1.0, 0.35]);
    expect(extras.get(2)?.subsurface).toBeCloseTo(0.65, 5);
    expect(extras.get(2)?.subsurfaceRadius).toEqual([1.2, 0.5, 0.2]);
    expect(extras.has(3)).toBe(false);

    // Hierarchical setNodeVisible & restoreNodeMaterial on parent + child + multi-primitive nodes
    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 64);
    const fakeScene = {
      world,
      spawn(opts: {
        meshId: number;
        materialId: number;
        position?: [number, number, number];
        rotation?: [number, number, number, number];
        scale?: [number, number, number];
        parent?: { id: number };
        castShadow?: boolean;
      }) {
        const id = world.spawn(opts.meshId, opts.materialId, 1.0);
        if (opts.parent) world.setParent(id, opts.parent.id);
        const slot = id & 0x000f_ffff;
        return {
          id,
          slot,
          get alive() { return world.isAlive(id); },
          setPosition(x: number, y: number, z: number) { world.setPosition(id, x, y, z); return this; },
          setRotation(x: number, y: number, z: number, w: number) { world.setRotation(id, x, y, z, w); return this; },
          setScale(x: number, y = x, z = x) { world.setScale(id, x, y, z); return this; },
          setVisible(v: boolean) { world.setVisible(id, v); return this; },
          setCastShadow(c: boolean) { world.setCastShadow(id, c); return this; },
          setMaterial(m: number) { world.setMaterial(id, m); return this; },
          setParent(p: { id: number } | null) { world.setParent(id, p ? p.id : 0xffff_ffff); return this; },
          destroy() { return world.despawn(id); },
        };
      },
      spawnGroup(opts: { position?: [number, number, number]; scale?: [number, number, number] }) {
        return this.spawn({ meshId: 0xffff_ffff, materialId: 0, position: opts.position, scale: opts.scale });
      },
    } as unknown as Scene;

    const dummyPrim = {
      vertices: new Float32Array(0),
      indices: new Uint32Array(0),
      colors: new Float32Array(0),
      skinJoints: new Uint16Array(0),
      skinWeights: new Uint16Array(0),
      bounds: [0, 0, 0, 1] as [number, number, number, number],
      aabbMin: [-1, -1, -1] as [number, number, number],
      aabbMax: [1, 1, 1] as [number, number, number],
      materialIndex: 0,
      draco: null,
    };
    const parsed = {
      primitives: [dummyPrim, dummyPrim, dummyPrim],
      materials: [],
      images: [],
      nodes: [
        // Node 0: parent group with 0 meshes ('RoofAssembly')
        {
          parent: -1, primitiveStart: 0, primitiveCount: 0, skinIndex: -1, lightIndex: -1, cameraIndex: -1,
          negativeScale: false, translation: [0, 0, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number],
        },
        // Node 1: child multi-primitive mesh under RoofAssembly ('Skylight')
        {
          parent: 0, primitiveStart: 0, primitiveCount: 2, skinIndex: -1, lightIndex: -1, cameraIndex: -1,
          negativeScale: false, translation: [0, 1, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number],
        },
        // Node 2: sibling standalone mesh ('Base')
        {
          parent: -1, primitiveStart: 2, primitiveCount: 1, skinIndex: -1, lightIndex: -1, cameraIndex: -1,
          negativeScale: false, translation: [0, 0, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number],
        },
      ],
      lights: [],
      cameras: [],
      animations: [],
      skins: [],
    };

    const asset = new GLBAsset(fakeScene, parsed, [10, 11, 12], [3, 4, 5], [false, false, false], {
      textureCount: 0,
      dracoPrimitiveCount: 0,
      parseTimeMs: 0.1,
      gpuUploadTimeMs: 0.1,
      nodeNames: ['RoofAssembly', 'Skylight', 'Base'],
    });
    const inst = asset.instantiate();
    const meta = () => world.views().instanceMeta;
    const baseHandle = inst.getNodeByName('Base')!;

    // Recursive hide on parent group hides both primitives of child 'Skylight' without touching 'Base'
    expect(inst.setNodeVisible('RoofAssembly', false)).toBe(2);
    expect((meta()[baseHandle.slot * 4 + 2] & 2) !== 0).toBe(true);
    // Non-recursive on group with 0 own primitives updates 0
    expect(inst.setNodeVisible('RoofAssembly', true, false)).toBe(0);
    // Recursive show restores both child primitives
    expect(inst.setNodeVisible('RoofAssembly', true, true)).toBe(2);

    // Override all materials then restore only 'Skylight' subtree cleanly
    inst.setMaterialOverride(77);
    expect(inst.restoreNodeMaterial('RoofAssembly', true)).toBe(2);
    expect(meta()[baseHandle.slot * 4 + 1]).toBe(77);
    expect(inst.restoreNodeMaterial('Base')).toBe(1);
    expect(meta()[baseHandle.slot * 4 + 1]).toBe(5);

    inst.dispose();
    world.dispose();
  });
});
