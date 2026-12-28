import {
  applyCameraLensShift,
  extractFrustumPlanesWebGPU,
  mat4Invert,
  mat4LookAtRH,
  mat4Multiply,
  mat4OrthoWebGPU,
  mat4PerspectiveWebGPU,
  normalize3,
  type Ray3,
  type Vec3Tuple,
} from '../math/types.js';

export type CameraProjection = 'perspective' | 'orthographic';

export interface CameraOptions {
  /** Camera projection mode (`'perspective'` default, `'orthographic'` for CAD/architectural views). */
  projection?: CameraProjection;
  /** Vertical field of view in degrees (default 50, used when `projection === 'perspective'`). */
  fov?: number;
  /** Half-height in world meters for orthographic projection (default 5.0). */
  orthoHalfHeight?: number;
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
  projection: CameraProjection;
  fov: number;
  orthoHalfHeight: number;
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
    this.projection = options.projection === 'orthographic' ? 'orthographic' : 'perspective';
    this.fov = options.fov ?? 50;
    this.orthoHalfHeight = Math.max(1e-3, options.orthoHalfHeight ?? 5.0);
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

  /** Switches this camera into CAD/architectural orthographic projection with the given vertical half-height in meters. */
  setOrthographic(halfHeight: number): this {
    this.projection = 'orthographic';
    this.orthoHalfHeight = Number.isFinite(halfHeight) && halfHeight > 1e-3 ? halfHeight : 5.0;
    this.updateMatrices();
    return this;
  }

  /** Switches this camera back to perspective projection (optionally updating vertical `fov` in degrees). */
  setPerspective(fovDeg?: number): this {
    this.projection = 'perspective';
    if (fovDeg !== undefined && Number.isFinite(fovDeg) && fovDeg > 1 && fovDeg < 179) {
      this.fov = fovDeg;
    }
    this.updateMatrices();
    return this;
  }

  updateMatrices(): void {
    mat4LookAtRH(this.viewMatrix, this.position, this.target, this.up);
    if (this.projection === 'orthographic') {
      const safeAspect = Math.max(this.aspect, 1e-4);
      const halfH = Math.max(1e-3, this.orthoHalfHeight);
      const halfW = halfH * safeAspect;
      mat4OrthoWebGPU(this.projMatrix, -halfW, halfW, -halfH, halfH, this.near, this.far);
      if (Math.abs(this.shiftX) > 1e-6 || Math.abs(this.shiftY) > 1e-6) {
        this.projMatrix[12] -= safeAspect >= 1 ? 2 * this.shiftX : (2 * this.shiftX) / safeAspect;
        this.projMatrix[13] -= safeAspect >= 1 ? 2 * this.shiftY * safeAspect : 2 * this.shiftY;
      }
    } else {
      mat4PerspectiveWebGPU(this.projMatrix, (this.fov * Math.PI) / 180, this.aspect, this.near, this.far);
      applyCameraLensShift(this.projMatrix, this.aspect, this.shiftX, this.shiftY);
    }
    mat4Multiply(this.viewProjMatrix, this.projMatrix, this.viewMatrix);
    mat4Invert(this.invViewProjMatrix, this.viewProjMatrix);
    extractFrustumPlanesWebGPU(this.frustumPlanes, this.viewProjMatrix);
  }

  /**
   * Unprojects normalized device coordinates `ndcX in [-1, 1]` (left->right)
   * and `ndcY in [-1, 1]` (bottom->top) into a world-space ray (parallel near-plane origin for orthographic).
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
      origin:
        this.projection === 'orthographic'
          ? nearPt
          : [this.position[0], this.position[1], this.position[2]],
      direction: normalize3(farPt[0] - nearPt[0], farPt[1] - nearPt[1], farPt[2] - nearPt[2]),
    };
  }
}
