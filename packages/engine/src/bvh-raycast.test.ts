import { describe, expect, it } from 'vitest';
import { Geometries, WasmWorld, loadBaryWasm } from './index.js';

describe('Rust WASM Exact Triangle-Level SAH-BVH2 Mesh Raycaster (v2.4.6)', () => {
  it('passes cleanly through the center hole of a torus and hits a target behind it, while hitting the solid torus ring with exact normal & triangleIndex', async () => {
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 32);

    // Torus in XZ plane by default or XY plane — check orientation and rotate so hole faces +Z
    const torus = Geometries.torus(2.0, 0.45, 32, 16);
    const box = Geometries.box(1.0, 1.0, 1.0);

    expect(world.registerMeshBvh(0, torus.vertices, torus.indices)).toBe(true);
    expect(world.registerMeshBvh(1, box.vertices, box.indices)).toBe(true);

    // Place torus centered at (0, 0, -6) (Geometries.torus lies in XZ plane -> rotate 90deg around X so ring lies in XY plane!)
    const torusId = world.spawn(0, 0, torus.bounds[3]);
    world.setMeshId(torusId, 0);
    world.setPosition(torusId, 0, 0, -6);
    const s45 = Math.SQRT1_2;
    world.setRotation(torusId, s45, 0, 0, s45);

    // Place solid unit cube behind torus at (0, 0, -12)
    const boxId = world.spawn(1, 0, box.bounds[3]);
    world.setMeshId(boxId, 1);
    world.setPosition(boxId, 0, 0, -12);
    world.step();

    // 1. Ray through center of torus hole (0, 0, 0) -> (0, 0, -1): MUST MISS torus ring and hit cube front face at z = -11.5!
    const centerHit = world.raycast([0, 0, 0], [0, 0, -1]);
    expect(centerHit).not.toBeNull();
    expect(centerHit!.entityId).toBe(boxId);
    expect(centerHit!.distance).toBeCloseTo(11.5, 3);
    expect(centerHit!.triangleIndex).toBeGreaterThanOrEqual(0);
    expect(centerHit!.normal[2]).toBeCloseTo(1.0, 3);

    // 2. Ray aimed at solid right side of torus ring (x = 2.0, y = 0, z = 0) -> (0, 0, -1):
    //    MUST hit torus front surface at z = -6 + 0.45 = -5.55 (distance ~5.55) with +Z normal!
    const ringHit = world.raycast([2.0, 0, 0], [0, 0, -1]);
    expect(ringHit).not.toBeNull();
    expect(ringHit!.entityId).toBe(torusId);
    expect(ringHit!.distance).toBeGreaterThan(5.45);
    expect(ringHit!.distance).toBeLessThan(5.65);
    expect(ringHit!.triangleIndex).toBeGreaterThanOrEqual(0);
    expect(ringHit!.normal[2]).toBeGreaterThan(0.95);

    // 3. Ray aimed just outside the torus outer radius (x = 2.6, y = 0) inside bounding sphere corner -> MUST MISS both!
    const miss = world.raycast([2.6, 0, 0], [0, 0, -1]);
    expect(miss).toBeNull();

    world.dispose();
  });

  it('handles non-uniform scale & negative scale transforms accurately and falls back cleanly to spheres without BVH', async () => {
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 32);

    const box = Geometries.box(1.0, 1.0, 1.0);
    expect(world.registerMeshBvh(0, box.vertices, box.indices)).toBe(true);

    // Stretched 4x along X and mirrored (-2x along Z) at z = -10 => front face sits at z = -9.0
    const scaledBox = world.spawn(0, 0, 4.0);
    world.setMeshId(scaledBox, 0);
    world.setPosition(scaledBox, 0, 0, -10);
    world.setScale(scaledBox, 4.0, 1.0, -2.0);
    world.step();

    const hit = world.raycast([1.8, 0, 0], [0, 0, -1]);
    expect(hit).not.toBeNull();
    expect(hit!.entityId).toBe(scaledBox);
    expect(hit!.distance).toBeCloseTo(9.0, 3);
    expect(hit!.normal[2]).toBeCloseTo(1.0, 3); // faces camera (+Z) even under negative Z scale!
    expect(hit!.triangleIndex).toBeGreaterThanOrEqual(0);

    // Entity with no registered mesh BVH still falls back to sphere intersection (triangleIndex == -1)
    const sphereFallback = world.spawn(1, 0, 1.0);
    world.setPosition(sphereFallback, 10, 0, -5);
    world.step();

    const sfHit = world.raycast([10, 0, 0], [0, 0, -1]);
    expect(sfHit).not.toBeNull();
    expect(sfHit!.entityId).toBe(sphereFallback);
    expect(sfHit!.distance).toBeCloseTo(4.0, 3);
    expect(sfHit!.triangleIndex).toBe(-1);

    world.dispose();
  });
});
