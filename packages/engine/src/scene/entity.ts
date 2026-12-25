import { quatFromEulerYXZ, type QuatTuple, type Vec3Tuple } from '../math/types.js';
import { ENTITY_NONE, type WasmWorld } from '../wasm/kernel.js';

/**
 * Lightweight zero-duplication handle referencing a Rust SoA entity slot via generational `EntityId`.
 */
export class EntityHandle {
  readonly id: number;
  readonly slot: number;
  readonly name?: string;

  constructor(
    private readonly world: WasmWorld,
    id: number,
    name?: string,
  ) {
    this.id = id >>> 0;
    this.slot = id & 0x000f_ffff;
    this.name = name;
  }

  get alive(): boolean {
    return this.world.isAlive(this.id);
  }

  setPosition(x: number, y: number, z: number): this {
    this.world.setPosition(this.id, x, y, z);
    return this;
  }

  setRotation(x: number, y: number, z: number, w: number): this {
    this.world.setRotation(this.id, x, y, z, w);
    return this;
  }

  setEuler(yaw: number, pitch: number, roll: number): this {
    const q = quatFromEulerYXZ(yaw, pitch, roll);
    this.world.setRotation(this.id, q[0], q[1], q[2], q[3]);
    return this;
  }

  rotateY(radians: number): this {
    this.world.rotateEulerDelta(this.id, radians, 0, 0);
    return this;
  }

  rotateEuler(dyaw: number, dpitch: number, droll: number): this {
    this.world.rotateEulerDelta(this.id, dyaw, dpitch, droll);
    return this;
  }

  setScale(x: number, y = x, z = x): this {
    this.world.setScale(this.id, x, y, z);
    return this;
  }

  setVisible(visible: boolean): this {
    this.world.setVisible(this.id, visible);
    return this;
  }

  setCastShadow(castShadow: boolean): this {
    this.world.setCastShadow(this.id, castShadow);
    return this;
  }

  setMaterial(materialId: number): this {
    this.world.setMaterial(this.id, materialId);
    return this;
  }

  setParent(parent: EntityHandle | null): this {
    this.world.setParent(this.id, parent ? parent.id : ENTITY_NONE);
    return this;
  }

  getWorldPosition(): Vec3Tuple {
    const mats = this.world.matricesView();
    const o = this.slot * 16;
    return [mats[o + 12], mats[o + 13], mats[o + 14]];
  }

  setRotationQuat(q: QuatTuple): this {
    this.world.setRotation(this.id, q[0], q[1], q[2], q[3]);
    return this;
  }

  destroy(): boolean {
    return this.world.despawn(this.id);
  }
}
