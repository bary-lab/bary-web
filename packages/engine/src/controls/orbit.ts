import type { PerspectiveCamera } from '../scene/camera.js';
import type { Vec3Tuple } from '../math/types.js';

export interface OrbitControlsOptions {
  minDistance?: number;
  maxDistance?: number;
  damping?: number;
  rotateSpeed?: number;
  zoomSpeed?: number;
  panSpeed?: number;
  autoRotate?: boolean;
  autoRotateSpeed?: number;
}

/**
 * Smooth damped spherical orbit controller with mouse drag, pan, and wheel zoom.
 */
export class OrbitControls {
  minDistance: number;
  maxDistance: number;
  damping: number;
  rotateSpeed: number;
  zoomSpeed: number;
  panSpeed: number;
  autoRotate: boolean;
  autoRotateSpeed: number;

  readonly target: Vec3Tuple;
  private radius: number;
  private theta: number;
  private phi: number;

  private targetRadius: number;
  private targetTheta: number;
  private targetPhi: number;

  private dragging = false;
  private mode: 'orbit' | 'pan' = 'orbit';
  private lastX = 0;
  private lastY = 0;
  private disposed = false;

  constructor(
    private readonly camera: PerspectiveCamera,
    private readonly domElement: HTMLElement,
    options: OrbitControlsOptions = {},
  ) {
    this.minDistance = options.minDistance ?? 1.5;
    this.maxDistance = options.maxDistance ?? 240;
    this.damping = options.damping ?? 0.12;
    this.rotateSpeed = options.rotateSpeed ?? 0.006;
    this.zoomSpeed = options.zoomSpeed ?? 0.0012;
    this.panSpeed = options.panSpeed ?? 0.002;
    this.autoRotate = options.autoRotate ?? false;
    this.autoRotateSpeed = options.autoRotateSpeed ?? 0.22;

    this.target = [...camera.target];
    const dx = camera.position[0] - this.target[0];
    const dy = camera.position[1] - this.target[1];
    const dz = camera.position[2] - this.target[2];
    this.radius = Math.max(this.minDistance, Math.hypot(dx, dy, dz));
    this.theta = Math.atan2(dx, dz);
    this.phi = Math.acos(Math.max(-0.999, Math.min(0.999, dy / this.radius)));

    this.targetRadius = this.radius;
    this.targetTheta = this.theta;
    this.targetPhi = this.phi;

    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  setOrbit(radius: number, theta: number, phi: number, target?: Vec3Tuple): void {
    this.targetRadius = Math.max(this.minDistance, Math.min(this.maxDistance, radius));
    this.targetTheta = theta;
    this.targetPhi = Math.max(0.08, Math.min(Math.PI - 0.08, phi));
    this.radius = this.targetRadius;
    this.theta = this.targetTheta;
    this.phi = this.targetPhi;
    if (target) {
      this.target[0] = target[0];
      this.target[1] = target[1];
      this.target[2] = target[2];
    }
    this.applyToCamera();
  }

  /** Re-reads the camera's current `position` and `target` into spherical orbit coordinates. */
  syncFromCamera(): void {
    this.target[0] = this.camera.target[0];
    this.target[1] = this.camera.target[1];
    this.target[2] = this.camera.target[2];
    const dx = this.camera.position[0] - this.target[0];
    const dy = this.camera.position[1] - this.target[1];
    const dz = this.camera.position[2] - this.target[2];
    this.radius = Math.max(this.minDistance, Math.min(this.maxDistance, Math.hypot(dx, dy, dz)));
    this.theta = Math.atan2(dx, dz);
    this.phi = Math.acos(Math.max(-0.999, Math.min(0.999, dy / Math.max(this.radius, 1e-5))));
    this.targetRadius = this.radius;
    this.targetTheta = this.theta;
    this.targetPhi = this.phi;
  }

  update(dt: number): void {
    if (this.disposed) return;
    if (this.autoRotate && !this.dragging) {
      this.targetTheta += this.autoRotateSpeed * dt;
    }
    const alpha = 1 - Math.pow(1 - this.damping, Math.min(dt * 60, 4));
    this.radius += (this.targetRadius - this.radius) * alpha;
    this.theta += (this.targetTheta - this.theta) * alpha;
    this.phi += (this.targetPhi - this.phi) * alpha;
    this.applyToCamera();
  }

  private applyToCamera(): void {
    const sinP = Math.sin(this.phi);
    const cosP = Math.cos(this.phi);
    const sinT = Math.sin(this.theta);
    const cosT = Math.cos(this.theta);

    this.camera.setPosition(
      this.target[0] + this.radius * sinP * sinT,
      this.target[1] + this.radius * cosP,
      this.target[2] + this.radius * sinP * cosT,
    );
    this.camera.lookAt(this.target[0], this.target[1], this.target[2]);
    this.camera.updateMatrices();
  }

  private readonly onContextMenu = (e: Event) => {
    e.preventDefault();
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    this.dragging = true;
    this.mode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;

    if (this.mode === 'orbit') {
      this.targetTheta -= dx * this.rotateSpeed;
      this.targetPhi = Math.max(0.08, Math.min(Math.PI - 0.08, this.targetPhi - dy * this.rotateSpeed));
    } else {
      const scale = this.radius * this.panSpeed;
      const rightX = Math.cos(this.theta);
      const rightZ = -Math.sin(this.theta);
      this.target[0] -= rightX * dx * scale;
      this.target[2] -= rightZ * dx * scale;
      this.target[1] += dy * scale;
    }
  };

  private readonly onPointerUp = () => {
    this.dragging = false;
  };

  private readonly onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * this.zoomSpeed);
    this.targetRadius = Math.max(this.minDistance, Math.min(this.maxDistance, this.targetRadius * factor));
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.domElement.removeEventListener('wheel', this.onWheel);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
  }
}
