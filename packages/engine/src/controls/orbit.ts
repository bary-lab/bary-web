import type { PerspectiveCamera } from '../scene/camera.js';
import type { Vec3Tuple } from '../math/types.js';

export interface OrbitControlsOptions {
  minDistance?: number;
  maxDistance?: number;
  minOrthoHalfHeight?: number;
  maxOrthoHalfHeight?: number;
  /** Minimum polar angle from `+Y` in radians (clamped to `[0.001, PI - 0.002]`, default `0.08`). */
  minPolarAngle?: number;
  /** Maximum polar angle from `+Y` in radians (clamped to `[minPolarAngle, PI - 0.001]`, default `PI - 0.08`). */
  maxPolarAngle?: number;
  /** Minimum horizontal azimuth angle in radians (default `-Infinity`, unbounded). */
  minAzimuthAngle?: number;
  /** Maximum horizontal azimuth angle in radians (default `Infinity`, unbounded). */
  maxAzimuthAngle?: number;
  /** Master input toggle for pointer/wheel interactions (default `true`). */
  enabled?: boolean;
  /** Enable left-drag orbit rotation (default `true`). */
  enableRotate?: boolean;
  /** Enable wheel and 2-finger pinch zoom (default `true`). */
  enableZoom?: boolean;
  /** Enable right-drag, shift-drag, and 2-finger pinch pan (default `true`). */
  enablePan?: boolean;
  /** Enable smooth velocity damping (`false` snaps immediately on `update()`; default `true`). */
  enableDamping?: boolean;
  /** Keep the 3D target-plane point beneath the mouse cursor fixed while wheel-zooming (default `false`). */
  zoomToCursor?: boolean;
  /** Pixels of screen-basis pan per arrow key press when `listenToKeyEvents()` is active (default `18`). */
  keyPanSpeed?: number;
  damping?: number;
  /** Three.js-compatible alias for `damping`. */
  dampingFactor?: number;
  rotateSpeed?: number;
  zoomSpeed?: number;
  panSpeed?: number;
  autoRotate?: boolean;
  autoRotateSpeed?: number;
  /** Optional callback fired whenever the camera pose changes (idle frames do not spam). */
  onChange?: () => void;
}

export type OrbitViewPreset =
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'iso'
  | 'isoBack';

export interface OrbitViewPresetOptions {
  /** Flight duration in seconds (`<= 0` snaps immediately; default `0.45`). */
  durationSec?: number;
  /** Optional orbit radius override. */
  radius?: number;
  /** Optional orbit target override. */
  target?: Vec3Tuple;
  /** Optional orthographic half-height transition target. */
  orthoHalfHeight?: number;
  /** Invoked once when the camera reaches the preset view. */
  onComplete?: () => void;
}

export interface OrbitFlyToOptions {
  /** Destination camera eye position (derives `radius`, `theta`, `phi` relative to `target`). */
  position?: Vec3Tuple;
  /** Destination orbit target point. */
  target?: Vec3Tuple;
  /** Explicit spherical distance from `target` (used when `position` is omitted). */
  radius?: number;
  /** Explicit azimuth angle in radians (used when `position` is omitted). */
  theta?: number;
  /** Explicit polar angle in radians from `+Y` (used when `position` is omitted). */
  phi?: number;
  /** Optional orthographic half-height transition target. */
  orthoHalfHeight?: number;
  /** Flight duration in seconds (`<= 0` snaps immediately; default `0.75`). */
  durationSec?: number;
  /** Invoked once when the camera arrives at the destination. */
  onComplete?: () => void;
}

interface ActiveFlyTo {
  elapsed: number;
  duration: number;
  startTarget: Vec3Tuple;
  endTarget: Vec3Tuple;
  startRadius: number;
  endRadius: number;
  startTheta: number;
  deltaTheta: number;
  startPhi: number;
  endPhi: number;
  startOrtho: number;
  endOrtho: number;
  onComplete?: () => void;
}

function shortestAngleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) * 0.5;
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
  minPolarAngle: number;
  maxPolarAngle: number;
  minAzimuthAngle: number;
  maxAzimuthAngle: number;
  enabled: boolean;
  enableRotate: boolean;
  enableZoom: boolean;
  enablePan: boolean;
  enableDamping: boolean;
  zoomToCursor: boolean;
  keyPanSpeed: number;
  keys: { LEFT: string; UP: string; RIGHT: string; BOTTOM: string };
  damping: number;
  rotateSpeed: number;
  zoomSpeed: number;
  panSpeed: number;
  autoRotate: boolean;
  autoRotateSpeed: number;
  onChange?: () => void;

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

  private savedState: {
    target: Vec3Tuple;
    radius: number;
    theta: number;
    phi: number;
    orthoHalfHeight: number;
  };
  private lastApplied: [number, number, number, number, number, number, number] | null = null;

  private dragging = false;
  private mode: 'orbit' | 'pan' = 'orbit';
  private lastX = 0;
  private lastY = 0;
  private readonly activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private lastPinchMidX = 0;
  private lastPinchMidY = 0;
  private activeFly: ActiveFlyTo | null = null;
  private keyTarget: EventTarget | null = null;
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
    this.minPolarAngle = options.minPolarAngle ?? 0.08;
    this.maxPolarAngle = options.maxPolarAngle ?? Math.PI - 0.08;
    this.minAzimuthAngle = options.minAzimuthAngle ?? -Infinity;
    this.maxAzimuthAngle = options.maxAzimuthAngle ?? Infinity;
    this.enabled = options.enabled ?? true;
    this.enableRotate = options.enableRotate ?? true;
    this.enableZoom = options.enableZoom ?? true;
    this.enablePan = options.enablePan ?? true;
    this.enableDamping = options.enableDamping ?? true;
    this.zoomToCursor = options.zoomToCursor ?? false;
    this.keyPanSpeed = options.keyPanSpeed ?? 18;
    this.keys = {
      LEFT: 'ArrowLeft',
      UP: 'ArrowUp',
      RIGHT: 'ArrowRight',
      BOTTOM: 'ArrowDown',
    };
    this.damping = options.damping ?? options.dampingFactor ?? 0.12;
    this.rotateSpeed = options.rotateSpeed ?? 0.006;
    this.zoomSpeed = options.zoomSpeed ?? 0.0012;
    this.panSpeed = options.panSpeed ?? 0.002;
    this.autoRotate = options.autoRotate ?? false;
    this.autoRotateSpeed = options.autoRotateSpeed ?? 0.22;
    this.onChange = options.onChange;

    this.target = [...camera.target];
    this.targetGoal = [...camera.target];
    const dx = camera.position[0] - this.target[0];
    const dy = camera.position[1] - this.target[1];
    const dz = camera.position[2] - this.target[2];
    this.radius = Math.max(this.minDistance, Math.min(this.maxDistance, Math.hypot(dx, dy, dz)));
    this.theta = this.clampAzimuth(Math.atan2(dx, dz));
    this.phi = this.clampPolar(
      Math.acos(Math.max(-0.999, Math.min(0.999, dy / Math.max(this.radius, 1e-5)))),
    );

    this.targetRadius = this.radius;
    this.targetTheta = this.theta;
    this.targetPhi = this.phi;
    this.orthoHalfHeight = Math.max(
      this.minOrthoHalfHeight,
      Math.min(this.maxOrthoHalfHeight, camera.orthoHalfHeight || 5),
    );
    this.targetOrthoHalfHeight = this.orthoHalfHeight;
    this.savedState = {
      target: [this.target[0], this.target[1], this.target[2]],
      radius: this.radius,
      theta: this.theta,
      phi: this.phi,
      orthoHalfHeight: this.orthoHalfHeight,
    };

    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.onPointerMove);
      window.addEventListener('pointerup', this.onPointerUp);
      window.addEventListener('pointercancel', this.onPointerUp);
    }
    this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  private clampPolar(phi: number): number {
    const lo = Math.max(
      0.001,
      Math.min(Math.PI - 0.002, Number.isFinite(this.minPolarAngle) ? this.minPolarAngle : 0.08),
    );
    const hi = Math.max(
      lo,
      Math.min(Math.PI - 0.001, Number.isFinite(this.maxPolarAngle) ? this.maxPolarAngle : Math.PI - 0.08),
    );
    return Math.max(lo, Math.min(hi, phi));
  }

  private clampAzimuth(theta: number): number {
    const lo = Number.isNaN(this.minAzimuthAngle) ? -Infinity : this.minAzimuthAngle;
    const hi = Number.isNaN(this.maxAzimuthAngle) ? Infinity : this.maxAzimuthAngle;
    if (lo <= hi) {
      return Math.max(lo, Math.min(hi, theta));
    }
    return theta;
  }

  /** Three.js-compatible alias for `damping`. */
  get dampingFactor(): number {
    return this.damping;
  }

  set dampingFactor(v: number) {
    if (Number.isFinite(v)) this.damping = Math.max(0.001, Math.min(1, v));
  }

  /** Returns the current vertical polar angle from `+Y` in radians (`[0, PI]`). */
  getPolarAngle(): number {
    return this.phi;
  }

  /** Returns the current horizontal azimuth angle around `+Y` in radians. */
  getAzimuthalAngle(): number {
    return this.theta;
  }

  /** Returns the current spherical distance from the camera to `target`. */
  getDistance(): number {
    return this.radius;
  }

  /** Attaches keyboard pan (`Arrow*`) and zoom (`+`/`-`) controls to `target` (typically `window`). */
  listenToKeyEvents(target: EventTarget): void {
    this.stopListenToKeyEvents();
    this.keyTarget = target;
    target.addEventListener('keydown', this.onKeyDown as EventListener);
  }

  /** Detaches keyboard listeners registered by `listenToKeyEvents()`. */
  stopListenToKeyEvents(): void {
    if (this.keyTarget) {
      this.keyTarget.removeEventListener('keydown', this.onKeyDown as EventListener);
      this.keyTarget = null;
    }
  }

  /** Captures the current orbit target, angles, distance, and ortho scale for later `reset()`. */
  saveState(): void {
    this.savedState = {
      target: [this.target[0], this.target[1], this.target[2]],
      radius: this.radius,
      theta: this.theta,
      phi: this.phi,
      orthoHalfHeight: this.orthoHalfHeight,
    };
  }

  /**
   * Restores the state captured at construction or by the last `saveState()` call.
   * Pass `durationSec > 0` for a smooth cubic ease-in-out return; `0` (default) snaps immediately.
   */
  reset(durationSec = 0): void {
    const s = this.savedState;
    this.flyTo({
      target: [s.target[0], s.target[1], s.target[2]],
      radius: s.radius,
      theta: s.theta,
      phi: s.phi,
      orthoHalfHeight: s.orthoHalfHeight,
      durationSec,
    });
  }

  setOrbit(radius: number, theta: number, phi: number, target?: Vec3Tuple): void {
    this.activeFly = null;
    this.targetRadius = Math.max(this.minDistance, Math.min(this.maxDistance, radius));
    this.targetTheta = this.clampAzimuth(theta);
    this.targetPhi = this.clampPolar(phi);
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
    this.theta = this.clampAzimuth(Math.atan2(dx, dz));
    this.phi = this.clampPolar(
      Math.acos(Math.max(-0.999, Math.min(0.999, dy / Math.max(this.radius, 1e-5)))),
    );
    this.targetRadius = this.radius;
    this.targetTheta = this.theta;
    this.targetPhi = this.phi;
    this.orthoHalfHeight = Math.max(
      this.minOrthoHalfHeight,
      Math.min(this.maxOrthoHalfHeight, this.camera.orthoHalfHeight || 5),
    );
    this.targetOrthoHalfHeight = this.orthoHalfHeight;
  }

  get isFlying(): boolean {
    return this.activeFly !== null;
  }

  /** Cancels any active `flyTo()` transition cleanly without elastic snapback. */
  cancelFlyTo(): void {
    if (!this.activeFly) return;
    this.activeFly = null;
    this.targetGoal[0] = this.target[0];
    this.targetGoal[1] = this.target[1];
    this.targetGoal[2] = this.target[2];
    this.targetRadius = this.radius;
    this.targetTheta = this.theta;
    this.targetPhi = this.phi;
    this.targetOrthoHalfHeight = this.orthoHalfHeight;
  }

  /**
   * Smoothly transitions (or snaps when `durationSec <= 0`) to a standard CAD ViewCube orientation:
   * `'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso' | 'isoBack'`.
   */
  setViewPreset(preset: OrbitViewPreset, options: OrbitViewPresetOptions = {}): void {
    const isoPhi = Math.acos(1 / Math.sqrt(3)); // ~54.7356° from +Y (exact 35.264° CAD isometric elevation)
    let theta = 0;
    let phi = Math.PI * 0.5;
    switch (preset) {
      case 'front':
        theta = 0;
        phi = Math.PI * 0.5;
        break;
      case 'back':
        theta = Math.PI;
        phi = Math.PI * 0.5;
        break;
      case 'right':
        theta = Math.PI * 0.5;
        phi = Math.PI * 0.5;
        break;
      case 'left':
        theta = -Math.PI * 0.5;
        phi = Math.PI * 0.5;
        break;
      case 'top':
        theta = 0;
        phi = 0.08;
        break;
      case 'bottom':
        theta = 0;
        phi = Math.PI - 0.08;
        break;
      case 'iso':
        theta = Math.PI * 0.25;
        phi = isoPhi;
        break;
      case 'isoBack':
        theta = -Math.PI * 0.75;
        phi = isoPhi;
        break;
    }
    this.flyTo({
      theta,
      phi,
      radius: options.radius,
      target: options.target,
      orthoHalfHeight: options.orthoHalfHeight,
      durationSec: options.durationSec ?? 0.45,
      onComplete: options.onComplete,
    });
  }

  /**
   * Smoothly animates the camera to a target viewpoint over `durationSec` using cubic ease-in-out
   * along the shortest azimuth arc (`[-pi, pi]`). Cancelled immediately on manual pointer or wheel input.
   */
  flyTo(options: OrbitFlyToOptions): void {
    if (this.disposed) return;
    const endTarget: Vec3Tuple = options.target
      ? [options.target[0], options.target[1], options.target[2]]
      : [this.target[0], this.target[1], this.target[2]];

    let endRadius = this.radius;
    let endTheta = this.theta;
    let endPhi = this.phi;
    if (options.position) {
      const dx = options.position[0] - endTarget[0];
      const dy = options.position[1] - endTarget[1];
      const dz = options.position[2] - endTarget[2];
      const dist = Math.hypot(dx, dy, dz);
      endRadius = Math.max(this.minDistance, Math.min(this.maxDistance, dist));
      endTheta = Math.atan2(dx, dz);
      endPhi = Math.acos(Math.max(-0.999, Math.min(0.999, dy / Math.max(dist, 1e-5))));
    } else {
      if (options.radius !== undefined && Number.isFinite(options.radius)) {
        endRadius = Math.max(this.minDistance, Math.min(this.maxDistance, options.radius));
      }
      if (options.theta !== undefined && Number.isFinite(options.theta)) {
        endTheta = options.theta;
      }
      if (options.phi !== undefined && Number.isFinite(options.phi)) {
        endPhi = options.phi;
      }
    }
    endTheta = this.clampAzimuth(endTheta);
    endPhi = this.clampPolar(endPhi);

    const endOrtho =
      options.orthoHalfHeight !== undefined && Number.isFinite(options.orthoHalfHeight)
        ? Math.max(this.minOrthoHalfHeight, Math.min(this.maxOrthoHalfHeight, options.orthoHalfHeight))
        : this.orthoHalfHeight;

    const duration =
      options.durationSec !== undefined && Number.isFinite(options.durationSec)
        ? Math.max(0, options.durationSec)
        : 0.75;

    if (duration <= 0) {
      this.activeFly = null;
      this.target[0] = endTarget[0];
      this.target[1] = endTarget[1];
      this.target[2] = endTarget[2];
      this.targetGoal[0] = endTarget[0];
      this.targetGoal[1] = endTarget[1];
      this.targetGoal[2] = endTarget[2];
      this.radius = endRadius;
      this.targetRadius = endRadius;
      this.theta = endTheta;
      this.targetTheta = endTheta;
      this.phi = endPhi;
      this.targetPhi = endPhi;
      this.orthoHalfHeight = endOrtho;
      this.targetOrthoHalfHeight = endOrtho;
      this.applyToCamera();
      options.onComplete?.();
      return;
    }

    const boundedAzimuth =
      Number.isFinite(this.minAzimuthAngle) || Number.isFinite(this.maxAzimuthAngle);
    this.activeFly = {
      elapsed: 0,
      duration,
      startTarget: [this.target[0], this.target[1], this.target[2]],
      endTarget,
      startRadius: this.radius,
      endRadius,
      startTheta: this.theta,
      deltaTheta: boundedAzimuth
        ? endTheta - this.theta
        : shortestAngleDelta(this.theta, endTheta),
      startPhi: this.phi,
      endPhi,
      startOrtho: this.orthoHalfHeight,
      endOrtho,
      onComplete: options.onComplete,
    };
  }

  update(dt: number): void {
    if (this.disposed) return;
    if (this.activeFly) {
      const fly = this.activeFly;
      fly.elapsed += Math.max(0, dt);
      const t = Math.min(1, fly.elapsed / fly.duration);
      const e = easeInOutCubic(t);
      this.target[0] = fly.startTarget[0] + (fly.endTarget[0] - fly.startTarget[0]) * e;
      this.target[1] = fly.startTarget[1] + (fly.endTarget[1] - fly.startTarget[1]) * e;
      this.target[2] = fly.startTarget[2] + (fly.endTarget[2] - fly.startTarget[2]) * e;
      this.targetGoal[0] = this.target[0];
      this.targetGoal[1] = this.target[1];
      this.targetGoal[2] = this.target[2];
      this.radius = fly.startRadius + (fly.endRadius - fly.startRadius) * e;
      this.targetRadius = this.radius;
      this.theta = fly.startTheta + fly.deltaTheta * e;
      this.targetTheta = this.theta;
      this.phi = fly.startPhi + (fly.endPhi - fly.startPhi) * e;
      this.targetPhi = this.phi;
      this.orthoHalfHeight = fly.startOrtho + (fly.endOrtho - fly.startOrtho) * e;
      this.targetOrthoHalfHeight = this.orthoHalfHeight;
      this.applyToCamera();
      if (t >= 1) {
        this.activeFly = null;
        fly.onComplete?.();
      }
      return;
    }
    if (this.autoRotate && !this.dragging && this.activePointers.size === 0) {
      this.targetTheta = this.clampAzimuth(this.targetTheta + this.autoRotateSpeed * dt);
    }
    this.targetTheta = this.clampAzimuth(this.targetTheta);
    this.targetPhi = this.clampPolar(this.targetPhi);
    const alpha = this.enableDamping ? 1 - Math.pow(1 - this.damping, Math.min(dt * 60, 4)) : 1;
    this.radius += (this.targetRadius - this.radius) * alpha;
    this.theta = this.clampAzimuth(this.theta + (this.targetTheta - this.theta) * alpha);
    this.phi = this.clampPolar(this.phi + (this.targetPhi - this.phi) * alpha);
    this.orthoHalfHeight += (this.targetOrthoHalfHeight - this.orthoHalfHeight) * alpha;
    this.target[0] += (this.targetGoal[0] - this.target[0]) * alpha;
    this.target[1] += (this.targetGoal[1] - this.target[1]) * alpha;
    this.target[2] += (this.targetGoal[2] - this.target[2]) * alpha;
    this.applyToCamera();
  }

  private applyZoomFactor(factor: number, cursorClient?: { x: number; y: number }): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const isOrtho = this.camera.projection === 'orthographic';
    const prevScale = isOrtho ? this.targetOrthoHalfHeight : this.targetRadius;
    if (isOrtho) {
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
    const nextScale = isOrtho ? this.targetOrthoHalfHeight : this.targetRadius;
    const actualRatio = prevScale > 1e-6 ? nextScale / prevScale : 1;

    if (this.zoomToCursor && cursorClient && Math.abs(1 - actualRatio) > 1e-6) {
      const rect =
        typeof this.domElement.getBoundingClientRect === 'function'
          ? this.domElement.getBoundingClientRect()
          : null;
      if (rect && rect.width > 0 && rect.height > 0) {
        const ndcX = ((cursorClient.x - rect.left) / rect.width) * 2 - 1;
        const ndcY = 1 - ((cursorClient.y - rect.top) / rect.height) * 2;
        const aspect = rect.width / rect.height;
        const halfH = isOrtho
          ? prevScale
          : prevScale * Math.tan((Math.max(5, Math.min(150, this.camera.fov || 45)) * Math.PI) / 360);
        const halfW = halfH * aspect;
        const sinT = Math.sin(this.theta);
        const cosT = Math.cos(this.theta);
        const sinP = Math.sin(this.phi);
        const cosP = Math.cos(this.phi);
        const shift = 1 - actualRatio;
        const dxWorld = ndcX * halfW * shift;
        const dyWorld = ndcY * halfH * shift;
        this.targetGoal[0] += cosT * dxWorld - cosP * sinT * dyWorld;
        this.targetGoal[1] += sinP * dyWorld;
        this.targetGoal[2] += -sinT * dxWorld - cosP * cosT * dyWorld;
      }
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
    const posX = this.target[0] + this.radius * sinP * sinT;
    const posY = this.target[1] + this.radius * cosP;
    const posZ = this.target[2] + this.radius * sinP * cosT;
    this.camera.setPosition(posX, posY, posZ);
    this.camera.lookAt(this.target[0], this.target[1], this.target[2]);
    this.camera.updateMatrices();

    const prev = this.lastApplied;
    const changed =
      !prev ||
      Math.abs(prev[0] - posX) > 1e-7 ||
      Math.abs(prev[1] - posY) > 1e-7 ||
      Math.abs(prev[2] - posZ) > 1e-7 ||
      Math.abs(prev[3] - this.target[0]) > 1e-7 ||
      Math.abs(prev[4] - this.target[1]) > 1e-7 ||
      Math.abs(prev[5] - this.target[2]) > 1e-7 ||
      Math.abs(prev[6] - this.orthoHalfHeight) > 1e-7;
    if (changed) {
      this.lastApplied = [
        posX,
        posY,
        posZ,
        this.target[0],
        this.target[1],
        this.target[2],
        this.orthoHalfHeight,
      ];
      this.onChange?.();
    }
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
    if (!this.enabled) return;
    this.cancelFlyTo();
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
    if (!this.enabled) {
      this.dragging = false;
      this.activePointers.clear();
      this.lastPinchDist = 0;
      return;
    }
    const pid = e.pointerId ?? 0;
    if (this.activePointers.has(pid)) {
      this.activePointers.set(pid, { x: e.clientX, y: e.clientY });
    }
    if (this.activePointers.size >= 2) {
      const pinch = this.computePinchState()!;
      if (this.lastPinchDist > 0) {
        if (this.enableZoom) {
          this.applyZoomFactor(this.lastPinchDist / pinch.dist);
        }
        if (this.enablePan) {
          this.panByPixels(pinch.midX - this.lastPinchMidX, pinch.midY - this.lastPinchMidY);
        }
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
      if (this.enableRotate) {
        this.targetTheta = this.clampAzimuth(this.targetTheta - dx * this.rotateSpeed);
        this.targetPhi = this.clampPolar(this.targetPhi - dy * this.rotateSpeed);
      }
    } else if (this.enablePan) {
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
    if (!this.enabled || !this.enableZoom) return;
    e.preventDefault();
    this.cancelFlyTo();
    const factor = Math.exp(e.deltaY * this.zoomSpeed);
    const cursor =
      this.zoomToCursor && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)
        ? { x: e.clientX, y: e.clientY }
        : undefined;
    this.applyZoomFactor(factor, cursor);
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (!this.enabled) return;
    const code = e.code || e.key;
    let handled = false;
    if (this.enablePan) {
      if (code === this.keys.LEFT) {
        this.cancelFlyTo();
        this.panByPixels(this.keyPanSpeed, 0);
        handled = true;
      } else if (code === this.keys.RIGHT) {
        this.cancelFlyTo();
        this.panByPixels(-this.keyPanSpeed, 0);
        handled = true;
      } else if (code === this.keys.UP) {
        this.cancelFlyTo();
        this.panByPixels(0, this.keyPanSpeed);
        handled = true;
      } else if (code === this.keys.BOTTOM) {
        this.cancelFlyTo();
        this.panByPixels(0, -this.keyPanSpeed);
        handled = true;
      }
    }
    if (!handled && this.enableZoom) {
      if (code === 'Equal' || code === 'NumpadAdd' || e.key === '+') {
        this.cancelFlyTo();
        this.applyZoomFactor(0.85);
        handled = true;
      } else if (code === 'Minus' || code === 'NumpadSubtract' || e.key === '-') {
        this.cancelFlyTo();
        this.applyZoomFactor(1 / 0.85);
        handled = true;
      }
    }
    if (handled) {
      e.preventDefault?.();
    }
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopListenToKeyEvents();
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
