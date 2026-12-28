import type { PerspectiveCamera } from '../scene/camera.js';
import type { Vec3Tuple } from '../math/types.js';

export interface OrbitControlsOptions {
  minDistance?: number;
  maxDistance?: number;
  minOrthoHalfHeight?: number;
  maxOrthoHalfHeight?: number;
  damping?: number;
  rotateSpeed?: number;
  zoomSpeed?: number;
  panSpeed?: number;
  autoRotate?: boolean;
  autoRotateSpeed?: number;
}

/**
 * Smooth damped spherical orbit controller with mouse drag, true camera-basis pan,
 * perspective & orthographic wheel zoom, 2-finger touch pinch/pan, and AABB `focusBounds()`.
 */
export class OrbitControls {
  minDistance: number;
  maxDistance: number;
  minOrthoHalfHeight: number;
  maxOrthoHalfHeight: number;
  damping: number;
  rotateSpeed: number;
  zoomSpeed: number;
  panSpeed: number;
  autoRotate: boolean;
  autoRotateSpeed: number;

  readonly target: Vec3Tuple;
  private readonly targetGoal: Vec3Tuple;
  private radius: number;
  private theta: number;
  private phi: number;

  private targetRadius: number;
  private targetTheta: number;
  private targetPhi: number;
  private orthoHalfHeight: number;
  private targetOrthoHalfHeight: number;

  private dragging = false;
  private mode: 'orbit' | 'pan' = 'orbit';
  private lastX = 0;
  private lastY = 0;
  private readonly activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private lastPinchMidX = 0;
  private lastPinchMidY = 0;
  private disposed = false;

  constructor(
    private readonly camera: PerspectiveCamera,
    private readonly domElement: HTMLElement,
    options: OrbitControlsOptions = {},
  ) {
    this.minDistance = options.minDistance ?? 1.5;
    this.maxDistance = options.maxDistance ?? 240;
    this.minOrthoHalfHeight = options.minOrthoHalfHeight ?? 0.1;
    this.maxOrthoHalfHeight = options.maxOrthoHalfHeight ?? 500;
    this.damping = options.damping ?? 0.12;
    this.rotateSpeed = options.rotateSpeed ?? 0.006;
    this.zoomSpeed = options.zoomSpeed ?? 0.0012;
    this.panSpeed = options.panSpeed ?? 0.002;
    this.autoRotate = options.autoRotate ?? false;
    this.autoRotateSpeed = options.autoRotateSpeed ?? 0.22;

    this.target = [...camera.target];
    this.targetGoal = [...camera.target];
    const dx = camera.position[0] - this.target[0];
    const dy = camera.position[1] - this.target[1];
    const dz = camera.position[2] - this.target[2];
    this.radius = Math.max(this.minDistance, Math.hypot(dx, dy, dz));
    this.theta = Math.atan2(dx, dz);
    this.phi = Math.acos(Math.max(-0.999, Math.min(0.999, dy / this.radius)));

    this.targetRadius = this.radius;
    this.targetTheta = this.theta;
    this.targetPhi = this.phi;
    this.orthoHalfHeight = Math.max(
      this.minOrthoHalfHeight,
      Math.min(this.maxOrthoHalfHeight, camera.orthoHalfHeight || 5),
    );
    this.targetOrthoHalfHeight = this.orthoHalfHeight;

    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.onPointerMove);
      window.addEventListener('pointerup', this.onPointerUp);
      window.addEventListener('pointercancel', this.onPointerUp);
    }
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
      this.targetGoal[0] = target[0];
      this.targetGoal[1] = target[1];
      this.targetGoal[2] = target[2];
    }
    this.applyToCamera();
  }

  /**
   * Smoothly (or instantly) frames an axis-aligned bounding box `[min, max]` in both
   * perspective and orthographic camera modes.
   */
  focusBounds(min: Vec3Tuple, max: Vec3Tuple, padding = 1.25, instant = false): void {
    const cx = (min[0] + max[0]) * 0.5;
    const cy = (min[1] + max[1]) * 0.5;
    const cz = (min[2] + max[2]) * 0.5;
    const hx = Math.abs(max[0] - min[0]) * 0.5;
    const hy = Math.abs(max[1] - min[1]) * 0.5;
    const hz = Math.abs(max[2] - min[2]) * 0.5;
    const sphereR = Math.max(0.05, Math.hypot(hx, hy, hz));
    const pad = Number.isFinite(padding) && padding > 0.1 ? padding : 1.25;

    const halfFovRad = (Math.max(5, Math.min(150, this.camera.fov || 45)) * Math.PI) / 360;
    const perspDist = (sphereR / Math.max(Math.sin(halfFovRad), 0.05)) * pad;
    const orthoH = Math.max(hy, sphereR * 0.85) * pad;

    this.targetGoal[0] = cx;
    this.targetGoal[1] = cy;
    this.targetGoal[2] = cz;
    this.targetRadius = Math.max(this.minDistance, Math.min(this.maxDistance, perspDist));
    this.targetOrthoHalfHeight = Math.max(
      this.minOrthoHalfHeight,
      Math.min(this.maxOrthoHalfHeight, orthoH),
    );

    if (instant) {
      this.target[0] = cx;
      this.target[1] = cy;
      this.target[2] = cz;
      this.radius = this.targetRadius;
      this.orthoHalfHeight = this.targetOrthoHalfHeight;
      this.applyToCamera();
    }
  }

  /** Re-reads the camera's current `position`, `target`, and `orthoHalfHeight` into orbit coordinates. */
  syncFromCamera(): void {
    this.target[0] = this.camera.target[0];
    this.target[1] = this.camera.target[1];
    this.target[2] = this.camera.target[2];
    this.targetGoal[0] = this.target[0];
    this.targetGoal[1] = this.target[1];
    this.targetGoal[2] = this.target[2];
    const dx = this.camera.position[0] - this.target[0];
    const dy = this.camera.position[1] - this.target[1];
    const dz = this.camera.position[2] - this.target[2];
    this.radius = Math.max(this.minDistance, Math.min(this.maxDistance, Math.hypot(dx, dy, dz)));
    this.theta = Math.atan2(dx, dz);
    this.phi = Math.acos(Math.max(-0.999, Math.min(0.999, dy / Math.max(this.radius, 1e-5))));
    this.targetRadius = this.radius;
    this.targetTheta = this.theta;
    this.targetPhi = this.phi;
    this.orthoHalfHeight = Math.max(
      this.minOrthoHalfHeight,
      Math.min(this.maxOrthoHalfHeight, this.camera.orthoHalfHeight || 5),
    );
    this.targetOrthoHalfHeight = this.orthoHalfHeight;
  }

  update(dt: number): void {
    if (this.disposed) return;
    if (this.autoRotate && !this.dragging && this.activePointers.size === 0) {
      this.targetTheta += this.autoRotateSpeed * dt;
    }
    const alpha = 1 - Math.pow(1 - this.damping, Math.min(dt * 60, 4));
    this.radius += (this.targetRadius - this.radius) * alpha;
    this.theta += (this.targetTheta - this.theta) * alpha;
    this.phi += (this.targetPhi - this.phi) * alpha;
    this.orthoHalfHeight += (this.targetOrthoHalfHeight - this.orthoHalfHeight) * alpha;
    this.target[0] += (this.targetGoal[0] - this.target[0]) * alpha;
    this.target[1] += (this.targetGoal[1] - this.target[1]) * alpha;
    this.target[2] += (this.targetGoal[2] - this.target[2]) * alpha;
    this.applyToCamera();
  }

  private applyZoomFactor(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    if (this.camera.projection === 'orthographic') {
      this.targetOrthoHalfHeight = Math.max(
        this.minOrthoHalfHeight,
        Math.min(this.maxOrthoHalfHeight, this.targetOrthoHalfHeight * factor),
      );
    } else {
      this.targetRadius = Math.max(
        this.minDistance,
        Math.min(this.maxDistance, this.targetRadius * factor),
      );
    }
  }

  /** Pans the orbit target along the camera's true screen-right and screen-up axes (works even top-down). */
  private panByPixels(dx: number, dy: number): void {
    const scale =
      (this.camera.projection === 'orthographic' ? this.orthoHalfHeight * 2.0 : this.radius) *
      this.panSpeed;
    const sinT = Math.sin(this.theta);
    const cosT = Math.cos(this.theta);
    const sinP = Math.sin(this.phi);
    const cosP = Math.cos(this.phi);
    // Camera screen-right = (cosT, 0, -sinT)
    const rightX = cosT;
    const rightZ = -sinT;
    // Camera screen-up = (-cosP * sinT, sinP, -cosP * cosT)
    const upX = -cosP * sinT;
    const upY = sinP;
    const upZ = -cosP * cosT;

    this.targetGoal[0] += (-rightX * dx + upX * dy) * scale;
    this.targetGoal[1] += upY * dy * scale;
    this.targetGoal[2] += (-rightZ * dx + upZ * dy) * scale;
  }

  private applyToCamera(): void {
    const sinP = Math.sin(this.phi);
    const cosP = Math.cos(this.phi);
    const sinT = Math.sin(this.theta);
    const cosT = Math.cos(this.theta);

    if (this.camera.projection === 'orthographic') {
      this.camera.orthoHalfHeight = this.orthoHalfHeight;
    }
    this.camera.setPosition(
      this.target[0] + this.radius * sinP * sinT,
      this.target[1] + this.radius * cosP,
      this.target[2] + this.radius * sinP * cosT,
    );
    this.camera.lookAt(this.target[0], this.target[1], this.target[2]);
    this.camera.updateMatrices();
  }

  private computePinchState(): { dist: number; midX: number; midY: number } | null {
    if (this.activePointers.size < 2) return null;
    const it = this.activePointers.values();
    const p0 = it.next().value!;
    const p1 = it.next().value!;
    return {
      dist: Math.max(1, Math.hypot(p1.x - p0.x, p1.y - p0.y)),
      midX: (p0.x + p1.x) * 0.5,
      midY: (p0.y + p1.y) * 0.5,
    };
  }

  private readonly onContextMenu = (e: Event) => {
    e.preventDefault();
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    const pid = e.pointerId ?? 0;
    this.activePointers.set(pid, { x: e.clientX, y: e.clientY });
    if (this.activePointers.size >= 2) {
      const pinch = this.computePinchState()!;
      this.lastPinchDist = pinch.dist;
      this.lastPinchMidX = pinch.midX;
      this.lastPinchMidY = pinch.midY;
      this.dragging = true;
      return;
    }
    this.dragging = true;
    this.mode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    const pid = e.pointerId ?? 0;
    if (this.activePointers.has(pid)) {
      this.activePointers.set(pid, { x: e.clientX, y: e.clientY });
    }
    if (this.activePointers.size >= 2) {
      const pinch = this.computePinchState()!;
      if (this.lastPinchDist > 0) {
        this.applyZoomFactor(this.lastPinchDist / pinch.dist);
        this.panByPixels(pinch.midX - this.lastPinchMidX, pinch.midY - this.lastPinchMidY);
      }
      this.lastPinchDist = pinch.dist;
      this.lastPinchMidX = pinch.midX;
      this.lastPinchMidY = pinch.midY;
      return;
    }

    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;

    if (this.mode === 'orbit') {
      this.targetTheta -= dx * this.rotateSpeed;
      this.targetPhi = Math.max(0.08, Math.min(Math.PI - 0.08, this.targetPhi - dy * this.rotateSpeed));
    } else {
      this.panByPixels(dx, dy);
    }
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    const pid = e.pointerId ?? 0;
    this.activePointers.delete(pid);
    if (this.activePointers.size === 1) {
      const remaining = this.activePointers.values().next().value!;
      this.lastX = remaining.x;
      this.lastY = remaining.y;
      this.lastPinchDist = 0;
      this.mode = 'orbit';
      this.dragging = true;
    } else if (this.activePointers.size === 0) {
      this.dragging = false;
      this.lastPinchDist = 0;
    }
  };

  private readonly onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * this.zoomSpeed);
    this.applyZoomFactor(factor);
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activePointers.clear();
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', this.onPointerMove);
      window.removeEventListener('pointerup', this.onPointerUp);
      window.removeEventListener('pointercancel', this.onPointerUp);
    }
    this.domElement.removeEventListener('wheel', this.onWheel);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
  }
}
