import {
  applyCameraLensShift,
  extractFrustumPlanesWebGPU,
  mat4Invert,
  mat4LookAtRH,
  mat4Multiply,
  mat4PerspectiveWebGPU,
  normalize3,
  type Ray3,
  type Vec3Tuple,
} from '../math/types.js';

export interface CameraOptions {
  /** Vertical field of view in degrees (default 50). */
  fov?: number;
  aspect?: number;
  near?: number;
  far?: number;
  /** Horizontal optical lens shift in fractions of the larger sensor dimension (`[-2, 2]`, Blender `shift_x`). */
  shiftX?: number;
  /** Vertical optical lens shift in fractions of the larger sensor dimension (`[-2, 2]`, Blender `shift_y`). */
  shiftY?: number;
  position?: Vec3Tuple;
  target?: Vec3Tuple;
  up?: Vec3Tuple;
}

export class PerspectiveCamera {
  fov: number;
  aspect: number;
  near: number;
  far: number;
  shiftX: number;
  shiftY: number;
  readonly position: Vec3Tuple;
  readonly target: Vec3Tuple;
  readonly up: Vec3Tuple;

  readonly viewMatrix = new Float32Array(16);
  readonly projMatrix = new Float32Array(16);
  readonly viewProjMatrix = new Float32Array(16);
  readonly invViewProjMatrix = new Float32Array(16);
  readonly frustumPlanes = new Float32Array(24);

  constructor(options: CameraOptions = {}) {
    this.fov = options.fov ?? 50;
    this.aspect = options.aspect ?? 16 / 9;
    this.near = options.near ?? 0.1;
    this.far = options.far ?? 500;
    this.shiftX = options.shiftX ?? 0;
    this.shiftY = options.shiftY ?? 0;
    this.position = options.position ? [...options.position] : [0, 12, 28];
    this.target = options.target ? [...options.target] : [0, 0, 0];
    this.up = options.up ? [...options.up] : [0, 1, 0];
    this.updateMatrices();
  }

  setPosition(x: number, y: number, z: number): this {
    this.position[0] = x;
    this.position[1] = y;
    this.position[2] = z;
    return this;
  }

  lookAt(x: number, y: number, z: number): this {
    this.target[0] = x;
    this.target[1] = y;
    this.target[2] = z;
    return this;
  }

  setLensShift(shiftX: number, shiftY: number): this {
    this.shiftX = Number.isFinite(shiftX) ? Math.max(-2, Math.min(2, shiftX)) : 0;
    this.shiftY = Number.isFinite(shiftY) ? Math.max(-2, Math.min(2, shiftY)) : 0;
    this.updateMatrices();
    return this;
  }

  updateMatrices(): void {
    mat4LookAtRH(this.viewMatrix, this.position, this.target, this.up);
    mat4PerspectiveWebGPU(this.projMatrix, (this.fov * Math.PI) / 180, this.aspect, this.near, this.far);
    applyCameraLensShift(this.projMatrix, this.aspect, this.shiftX, this.shiftY);
    mat4Multiply(this.viewProjMatrix, this.projMatrix, this.viewMatrix);
    mat4Invert(this.invViewProjMatrix, this.viewProjMatrix);
    extractFrustumPlanesWebGPU(this.frustumPlanes, this.viewProjMatrix);
  }

  /**
   * Unprojects normalized device coordinates `ndcX in [-1, 1]` (left->right)
   * and `ndcY in [-1, 1]` (bottom->top) into a world-space ray.
   */
  screenPointToRay(ndcX: number, ndcY: number): Ray3 {
    const m = this.invViewProjMatrix;
    const unproject = (x: number, y: number, z: number): Vec3Tuple => {
      const rx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const ry = m[1] * x + m[5] * y + m[9] * z + m[13];
      const rz = m[2] * x + m[6] * y + m[10] * z + m[14];
      const rw = m[3] * x + m[7] * y + m[11] * z + m[15];
      const invW = Math.abs(rw) > 1e-8 ? 1 / rw : 1;
      return [rx * invW, ry * invW, rz * invW];
    };
    const nearPt = unproject(ndcX, ndcY, 0.0);
    const farPt = unproject(ndcX, ndcY, 1.0);
    return {
      origin: [this.position[0], this.position[1], this.position[2]],
      direction: normalize3(farPt[0] - nearPt[0], farPt[1] - nearPt[1], farPt[2] - nearPt[2]),
    };
  }
}
