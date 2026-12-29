/**
 * `bary/three` — Zero-Friction Three.js Compatibility Adapter (`v2.4.0`)!
 *
 * Change ONE import line from `import * as THREE from 'three'` to
 * `import * as THREE from 'bary/three'` and existing Three.js OOP scenes
 * (including `MeshPhysicalMaterial`, `InstancedMesh`, `Box3`, `Matrix4`, `Raycaster`,
 * and 10,000+ individual `new THREE.Mesh(geo, mat)` objects) are automatically
 * routed into Bary's Rust WASM SoA kernel + WebGPU `drawIndexedIndirect` GPU-driven
 * auto-batching (19,000+ draw calls -> 4 draw calls, 20x–50x faster CPU!).
 */

import { createEngine, type BaryEngine } from '../engine.js';
import {
  OrbitControls as EngineOrbitControls,
  type OrbitControlsOptions,
  type OrbitFlyToOptions,
  type OrbitViewPreset,
  type OrbitViewPresetOptions,
} from '../controls/orbit.js';
import { PerspectiveCamera as EngineCamera } from '../scene/camera.js';
import {
  Geometries,
  VERTEX_FLOATS,
  computeBoundingSphereFromVertices,
  type GeometryData,
} from '../geometry/primitives.js';
import {
  applyCameraLensShift,
  mat4Invert,
  mat4LookAtRH,
  mat4Multiply,
  mat4OrthoWebGPU,
  mat4PerspectiveWebGPU,
  normalize3,
  quatFromEulerYXZ,
  type ColorRGB,
  type Vec3Tuple,
} from '../math/types.js';
import type { EntityHandle } from '../scene/entity.js';
import {
  MAT_TEX_BASE_COLOR,
  MAT_TEX_EMISSIVE,
  MAT_TEX_METALLIC_ROUGHNESS,
  MAT_TEX_NORMAL,
  MAT_TEX_OCCLUSION,
  normalizeAlphaMode,
  type AlphaModeInput,
} from '../scene/material.js';
import type { PBRTextureSemantic, TextureManager } from '../renderer/textures.js';
import type { ToneMappingMode } from '../renderer/tonemap.js';
import { ALPHA_BLEND, ALPHA_MASK, ALPHA_OPAQUE } from '../wasm/kernel.js';

let _seededState = 1234567;

/** Three.js-compatible scalar math utilities (`THREE.MathUtils`). */
export const MathUtils = {
  DEG2RAD: Math.PI / 180,
  RAD2DEG: 180 / Math.PI,
  clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
  },
  euclideanModulo(n: number, m: number): number {
    return ((n % m) + m) % m;
  },
  mapLinear(x: number, a1: number, a2: number, b1: number, b2: number): number {
    return b1 + ((x - a1) * (b2 - b1)) / (a2 - a1);
  },
  inverseLerp(x: number, y: number, value: number): number {
    return x !== y ? (value - x) / (y - x) : 0;
  },
  lerp(x: number, y: number, t: number): number {
    return (1 - t) * x + t * y;
  },
  damp(x: number, y: number, lambda: number, dt: number): number {
    return MathUtils.lerp(x, y, 1 - Math.exp(-lambda * dt));
  },
  pingpong(x: number, length = 1): number {
    return length - Math.abs(MathUtils.euclideanModulo(x, length * 2) - length);
  },
  smoothstep(x: number, min: number, max: number): number {
    if (x <= min) return 0;
    if (x >= max) return 1;
    const t = (x - min) / (max - min);
    return t * t * (3 - 2 * t);
  },
  smootherstep(x: number, min: number, max: number): number {
    if (x <= min) return 0;
    if (x >= max) return 1;
    const t = (x - min) / (max - min);
    return t * t * t * (t * (t * 6 - 15) + 10);
  },
  randInt(low: number, high: number): number {
    return low + Math.floor(Math.random() * (high - low + 1));
  },
  randFloat(low: number, high: number): number {
    return low + Math.random() * (high - low);
  },
  randFloatSpread(range: number): number {
    return range * (0.5 - Math.random());
  },
  seededRandom(s?: number): number {
    if (s !== undefined) _seededState = s % 2147483647;
    if (_seededState <= 0) _seededState += 2147483646;
    _seededState = (_seededState * 16807) % 2147483647;
    return (_seededState - 1) / 2147483646;
  },
  degToRad(degrees: number): number {
    return degrees * MathUtils.DEG2RAD;
  },
  radToDeg(radians: number): number {
    return radians * MathUtils.RAD2DEG;
  },
  isPowerOfTwo(value: number): boolean {
    return (value & (value - 1)) === 0 && value !== 0;
  },
  ceilPowerOfTwo(value: number): number {
    return Math.pow(2, Math.ceil(Math.log(value) / Math.LN2));
  },
  floorPowerOfTwo(value: number): number {
    return Math.pow(2, Math.floor(Math.log(value) / Math.LN2));
  },
  generateUUID(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().toUpperCase();
    }
    const hex = (n: number) => Math.floor(Math.random() * n).toString(16);
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'
      .replace(/[xy]/g, (c) => {
        const r = Math.floor(Math.random() * 16);
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      })
      .toUpperCase() || hex(16);
  },
};

export const NoToneMapping = 0;
export const LinearToneMapping = 1;
export const ReinhardToneMapping = 2;
export const CineonToneMapping = 3;
export const ACESFilmicToneMapping = 4;
export const CustomToneMapping = 5;
export const AgXToneMapping = 6;
export const NeutralToneMapping = 7;

function threeToneMappingToBary(tm: number): ToneMappingMode {
  if (tm === AgXToneMapping) return 'agx-punchy';
  if (tm === ACESFilmicToneMapping) return 'aces';
  if (tm === NeutralToneMapping || tm === ReinhardToneMapping || tm === NoToneMapping || tm === LinearToneMapping) {
    return 'neutral';
  }
  return 'agx-punchy';
}
export const PCFShadowMap = 1;
export const PCFSoftShadowMap = 2;

export const FrontSide = 0;
export const BackSide = 1;
export const DoubleSide = 2;

export const SRGBColorSpace = 'srgb';
export const LinearSRGBColorSpace = 'srgb-linear';
export const NoColorSpace = '';

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

const CSS_COLOR_NAMES: Record<string, number> = {
  black: 0x000000, white: 0xffffff, red: 0xff0000, green: 0x008000, blue: 0x0000ff,
  yellow: 0xffff00, cyan: 0x00ffff, magenta: 0xff00ff, silver: 0xc0c0c0, gray: 0x808080,
  grey: 0x808080, maroon: 0x800000, olive: 0x808000, lime: 0x00ff00, aqua: 0x00ffff,
  teal: 0x008080, navy: 0x000080, fuchsia: 0xff00ff, purple: 0x800080, orange: 0xffa500,
  gold: 0xffd700, coral: 0xff7f50, crimson: 0xdc143c, indigo: 0x4b0082, violet: 0xee82ee,
  pink: 0xffc0cb, brown: 0xa52a2a, beige: 0xf5f5dc, ivory: 0xfffff0, skyblue: 0x87ceeb,
  steelblue: 0x4682b4, slategray: 0x708090, darkgray: 0xa9a9a9, lightgray: 0xd3d3d3,
};

function hue2rgb(p: number, q: number, t: number): number {
  let u = t;
  if (u < 0) u += 1;
  if (u > 1) u -= 1;
  if (u < 1 / 6) return p + (q - p) * 6 * u;
  if (u < 1 / 2) return q;
  if (u < 2 / 3) return p + (q - p) * 6 * (2 / 3 - u);
  return p;
}

export class Color {
  r = 1;
  g = 1;
  b = 1;

  constructor(rOrValue?: number | string | Color, g?: number, b?: number) {
    if (g !== undefined && b !== undefined && typeof rOrValue === 'number') {
      this.setRGB(rOrValue, g, b);
    } else if (rOrValue !== undefined) {
      this.set(rOrValue);
    }
  }

  set(value: number | string | Color): this {
    if (value instanceof Color) {
      return this.copy(value);
    }
    if (typeof value === 'number') {
      return this.setHex(value);
    }
    if (typeof value === 'string') {
      return this.setStyle(value);
    }
    return this;
  }

  setHex(hex: number): this {
    const h = Math.floor(hex);
    this.r = srgbToLinear(((h >> 16) & 255) / 255);
    this.g = srgbToLinear(((h >> 8) & 255) / 255);
    this.b = srgbToLinear((h & 255) / 255);
    return this;
  }

  setStyle(style: string): this {
    const s = style.trim().toLowerCase();
    if (s.startsWith('#')) {
      const hexStr = s.slice(1);
      if (hexStr.length === 3) {
        const r = parseInt(hexStr[0] + hexStr[0], 16);
        const g = parseInt(hexStr[1] + hexStr[1], 16);
        const b = parseInt(hexStr[2] + hexStr[2], 16);
        return this.setHex((r << 16) | (g << 8) | b);
      }
      if (hexStr.length >= 6) {
        return this.setHex(parseInt(hexStr.slice(0, 6), 16));
      }
      return this;
    }
    const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(s);
    if (rgbMatch) {
      this.r = srgbToLinear(MathUtils.clamp(parseFloat(rgbMatch[1]) / 255, 0, 1));
      this.g = srgbToLinear(MathUtils.clamp(parseFloat(rgbMatch[2]) / 255, 0, 1));
      this.b = srgbToLinear(MathUtils.clamp(parseFloat(rgbMatch[3]) / 255, 0, 1));
      return this;
    }
    if (s in CSS_COLOR_NAMES) {
      return this.setHex(CSS_COLOR_NAMES[s]);
    }
    return this;
  }

  setRGB(r: number, g: number, b: number): this {
    this.r = r;
    this.g = g;
    this.b = b;
    return this;
  }

  setHSL(h: number, s: number, l: number): this {
    const hue = MathUtils.euclideanModulo(h, 1);
    const sat = MathUtils.clamp(s, 0, 1);
    const lig = MathUtils.clamp(l, 0, 1);
    if (sat === 0) {
      this.r = this.g = this.b = lig;
    } else {
      const p = lig <= 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
      const q = 2 * lig - p;
      this.r = hue2rgb(q, p, hue + 1 / 3);
      this.g = hue2rgb(q, p, hue);
      this.b = hue2rgb(q, p, hue - 1 / 3);
    }
    return this;
  }

  getHSL(target: { h: number; s: number; l: number }): { h: number; s: number; l: number } {
    const r = this.r, g = this.g, b = this.b;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s = 0;
    const l = (min + max) * 0.5;
    if (min !== max) {
      const d = max - min;
      s = l <= 0.5 ? d / (max + min) : d / (2 - max - min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    target.h = h;
    target.s = s;
    target.l = l;
    return target;
  }

  offsetHSL(h: number, s: number, l: number): this {
    const hsl = this.getHSL({ h: 0, s: 0, l: 0 });
    return this.setHSL(hsl.h + h, hsl.s + s, hsl.l + l);
  }

  copy(color: Color): this {
    this.r = color.r;
    this.g = color.g;
    this.b = color.b;
    return this;
  }

  clone(): Color {
    const c = new Color();
    c.r = this.r;
    c.g = this.g;
    c.b = this.b;
    return c;
  }

  add(color: Color): this {
    this.r += color.r;
    this.g += color.g;
    this.b += color.b;
    return this;
  }

  multiply(color: Color): this {
    this.r *= color.r;
    this.g *= color.g;
    this.b *= color.b;
    return this;
  }

  multiplyScalar(s: number): this {
    this.r *= s;
    this.g *= s;
    this.b *= s;
    return this;
  }

  equals(c: Color): boolean {
    return this.r === c.r && this.g === c.g && this.b === c.b;
  }

  getHex(): number {
    const r = Math.round(linearToSrgb(this.r) * 255) & 255;
    const g = Math.round(linearToSrgb(this.g) * 255) & 255;
    const b = Math.round(linearToSrgb(this.b) * 255) & 255;
    return (r << 16) | (g << 8) | b;
  }

  getHexString(): string {
    return this.getHex().toString(16).padStart(6, '0');
  }

  getStyle(): string {
    const r = Math.round(linearToSrgb(this.r) * 255);
    const g = Math.round(linearToSrgb(this.g) * 255);
    const b = Math.round(linearToSrgb(this.b) * 255);
    return `rgb(${r},${g},${b})`;
  }

  toLinearTuple(): ColorRGB {
    return [this.r, this.g, this.b];
  }

  lerp(color: Color, alpha: number): this {
    this.r += (color.r - this.r) * alpha;
    this.g += (color.g - this.g) * alpha;
    this.b += (color.b - this.b) * alpha;
    return this;
  }
}

export class Vector2 {
  x: number;
  y: number;

  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }

  set(x: number, y: number): this {
    this.x = x;
    this.y = y;
    return this;
  }

  setScalar(s: number): this {
    this.x = s;
    this.y = s;
    return this;
  }

  copy(v: Vector2): this {
    this.x = v.x;
    this.y = v.y;
    return this;
  }

  clone(): Vector2 {
    return new Vector2(this.x, this.y);
  }

  add(v: Vector2): this {
    this.x += v.x;
    this.y += v.y;
    return this;
  }

  sub(v: Vector2): this {
    this.x -= v.x;
    this.y -= v.y;
    return this;
  }

  multiply(v: Vector2): this {
    this.x *= v.x;
    this.y *= v.y;
    return this;
  }

  multiplyScalar(s: number): this {
    this.x *= s;
    this.y *= s;
    return this;
  }

  divideScalar(s: number): this {
    return this.multiplyScalar(s !== 0 ? 1 / s : 0);
  }

  negate(): this {
    this.x = -this.x;
    this.y = -this.y;
    return this;
  }

  dot(v: Vector2): number {
    return this.x * v.x + this.y * v.y;
  }

  cross(v: Vector2): number {
    return this.x * v.y - this.y * v.x;
  }

  lengthSq(): number {
    return this.x * this.x + this.y * this.y;
  }

  length(): number {
    return Math.hypot(this.x, this.y);
  }

  normalize(): this {
    const l = this.length();
    return l > 0 ? this.divideScalar(l) : this;
  }

  distanceToSquared(v: Vector2): number {
    const dx = this.x - v.x;
    const dy = this.y - v.y;
    return dx * dx + dy * dy;
  }

  distanceTo(v: Vector2): number {
    return Math.hypot(this.x - v.x, this.y - v.y);
  }

  lerp(v: Vector2, alpha: number): this {
    this.x += (v.x - this.x) * alpha;
    this.y += (v.y - this.y) * alpha;
    return this;
  }

  equals(v: Vector2): boolean {
    return this.x === v.x && this.y === v.y;
  }

  fromArray(arr: ArrayLike<number>, offset = 0): this {
    this.x = arr[offset];
    this.y = arr[offset + 1];
    return this;
  }

  toArray(arr: number[] = [], offset = 0): number[] {
    arr[offset] = this.x;
    arr[offset + 1] = this.y;
    return arr;
  }
}

export interface BaseEvent {
  type: string;
  target?: unknown;
  [key: string]: unknown;
}

export type EventListener<E extends BaseEvent = BaseEvent> = (event: E) => void;

/**
 * Three.js-compatible `EventDispatcher` (`addEventListener` / `removeEventListener` / `dispatchEvent`),
 * used by `OrbitControls` (`'change'`), custom controllers, and scene event buses.
 */
export class EventDispatcher {
  private _listeners?: Record<string, Array<EventListener<BaseEvent>>>;

  addEventListener<E extends BaseEvent = BaseEvent>(type: string, listener: EventListener<E>): void {
    if (!this._listeners) this._listeners = {};
    const list = this._listeners[type] ?? (this._listeners[type] = []);
    if (!list.includes(listener as EventListener<BaseEvent>)) {
      list.push(listener as EventListener<BaseEvent>);
    }
  }

  hasEventListener<E extends BaseEvent = BaseEvent>(type: string, listener: EventListener<E>): boolean {
    return !!this._listeners?.[type]?.includes(listener as EventListener<BaseEvent>);
  }

  removeEventListener<E extends BaseEvent = BaseEvent>(type: string, listener: EventListener<E>): void {
    const list = this._listeners?.[type];
    if (!list) return;
    const idx = list.indexOf(listener as EventListener<BaseEvent>);
    if (idx !== -1) list.splice(idx, 1);
  }

  dispatchEvent<E extends BaseEvent>(event: E): void {
    const list = this._listeners?.[event.type];
    if (!list || list.length === 0) return;
    const snapshot = list.slice();
    const payload = { ...event, target: this };
    for (let i = 0; i < snapshot.length; i++) {
      snapshot[i].call(this, payload);
    }
  }
}

export class Box2 {
  readonly min: Vector2;
  readonly max: Vector2;

  constructor(
    min = new Vector2(Infinity, Infinity),
    max = new Vector2(-Infinity, -Infinity),
  ) {
    this.min = min.clone();
    this.max = max.clone();
  }

  set(min: Vector2, max: Vector2): this {
    this.min.copy(min);
    this.max.copy(max);
    return this;
  }

  setFromPoints(points: Vector2[]): this {
    this.makeEmpty();
    for (let i = 0; i < points.length; i++) this.expandByPoint(points[i]);
    return this;
  }

  makeEmpty(): this {
    this.min.set(Infinity, Infinity);
    this.max.set(-Infinity, -Infinity);
    return this;
  }

  isEmpty(): boolean {
    return this.max.x < this.min.x || this.max.y < this.min.y;
  }

  copy(box: Box2): this {
    this.min.copy(box.min);
    this.max.copy(box.max);
    return this;
  }

  clone(): Box2 {
    return new Box2(this.min, this.max);
  }

  expandByPoint(point: Vector2): this {
    this.min.x = Math.min(this.min.x, point.x);
    this.min.y = Math.min(this.min.y, point.y);
    this.max.x = Math.max(this.max.x, point.x);
    this.max.y = Math.max(this.max.y, point.y);
    return this;
  }

  union(box: Box2): this {
    this.min.x = Math.min(this.min.x, box.min.x);
    this.min.y = Math.min(this.min.y, box.min.y);
    this.max.x = Math.max(this.max.x, box.max.x);
    this.max.y = Math.max(this.max.y, box.max.y);
    return this;
  }

  containsPoint(point: Vector2): boolean {
    if (this.isEmpty()) return false;
    return point.x >= this.min.x && point.x <= this.max.x && point.y >= this.min.y && point.y <= this.max.y;
  }

  intersectsBox(box: Box2): boolean {
    if (this.isEmpty() || box.isEmpty()) return false;
    return !(box.max.x < this.min.x || box.min.x > this.max.x || box.max.y < this.min.y || box.min.y > this.max.y);
  }

  clampPoint(point: Vector2, target = new Vector2()): Vector2 {
    return target.set(
      MathUtils.clamp(point.x, this.min.x, this.max.x),
      MathUtils.clamp(point.y, this.min.y, this.max.y),
    );
  }

  distanceToPoint(point: Vector2): number {
    if (this.isEmpty()) return Infinity;
    return this.clampPoint(point, new Vector2()).distanceTo(point);
  }

  getCenter(target = new Vector2()): Vector2 {
    return this.isEmpty()
      ? target.set(0, 0)
      : target.set((this.min.x + this.max.x) * 0.5, (this.min.y + this.max.y) * 0.5);
  }

  getSize(target = new Vector2()): Vector2 {
    return this.isEmpty()
      ? target.set(0, 0)
      : target.set(this.max.x - this.min.x, this.max.y - this.min.y);
  }
}

export class Vector3 {
  private _x: number;
  private _y: number;
  private _z: number;
  /** @internal */
  _onChange?: () => void;

  constructor(x = 0, y = 0, z = 0) {
    this._x = x;
    this._y = y;
    this._z = z;
  }

  get x(): number { return this._x; }
  set x(v: number) { if (v !== this._x) { this._x = v; this._onChange?.(); } }
  get y(): number { return this._y; }
  set y(v: number) { if (v !== this._y) { this._y = v; this._onChange?.(); } }
  get z(): number { return this._z; }
  set z(v: number) { if (v !== this._z) { this._z = v; this._onChange?.(); } }

  set(x: number, y: number, z: number): this {
    this._x = x;
    this._y = y;
    this._z = z;
    this._onChange?.();
    return this;
  }

  setScalar(s: number): this {
    return this.set(s, s, s);
  }

  copy(v: Vector3): this {
    return this.set(v._x, v._y, v._z);
  }

  clone(): Vector3 {
    return new Vector3(this._x, this._y, this._z);
  }

  add(v: Vector3): this {
    return this.set(this._x + v._x, this._y + v._y, this._z + v._z);
  }

  addVectors(a: Vector3, b: Vector3): this {
    return this.set(a._x + b._x, a._y + b._y, a._z + b._z);
  }

  sub(v: Vector3): this {
    return this.set(this._x - v._x, this._y - v._y, this._z - v._z);
  }

  subVectors(a: Vector3, b: Vector3): this {
    return this.set(a._x - b._x, a._y - b._y, a._z - b._z);
  }

  multiply(v: Vector3): this {
    return this.set(this._x * v._x, this._y * v._y, this._z * v._z);
  }

  multiplyScalar(s: number): this {
    return this.set(this._x * s, this._y * s, this._z * s);
  }

  dot(v: Vector3): number {
    return this._x * v._x + this._y * v._y + this._z * v._z;
  }

  cross(v: Vector3): this {
    return this.crossVectors(this, v);
  }

  crossVectors(a: Vector3, b: Vector3): this {
    const ax = a._x, ay = a._y, az = a._z;
    const bx = b._x, by = b._y, bz = b._z;
    return this.set(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  }

  lengthSq(): number {
    return this._x * this._x + this._y * this._y + this._z * this._z;
  }

  length(): number {
    return Math.hypot(this._x, this._y, this._z);
  }

  normalize(): this {
    const len = this.length();
    return len > 1e-12 ? this.multiplyScalar(1 / len) : this.set(0, 0, 0);
  }

  distanceTo(v: Vector3): number {
    return Math.hypot(this._x - v._x, this._y - v._y, this._z - v._z);
  }

  distanceToSquared(v: Vector3): number {
    const dx = this._x - v._x;
    const dy = this._y - v._y;
    const dz = this._z - v._z;
    return dx * dx + dy * dy + dz * dz;
  }

  addScaledVector(v: Vector3, s: number): this {
    return this.set(this._x + v._x * s, this._y + v._y * s, this._z + v._z * s);
  }

  divideScalar(s: number): this {
    return this.multiplyScalar(Math.abs(s) > 1e-12 ? 1 / s : 0);
  }

  negate(): this {
    return this.set(-this._x, -this._y, -this._z);
  }

  min(v: Vector3): this {
    return this.set(Math.min(this._x, v._x), Math.min(this._y, v._y), Math.min(this._z, v._z));
  }

  max(v: Vector3): this {
    return this.set(Math.max(this._x, v._x), Math.max(this._y, v._y), Math.max(this._z, v._z));
  }

  applyMatrix4(m: Matrix4): this {
    const x = this._x, y = this._y, z = this._z;
    const e = m.elements;
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    const invW = Math.abs(w) > 1e-12 ? 1 / w : 1;
    return this.set(
      (e[0] * x + e[4] * y + e[8] * z + e[12]) * invW,
      (e[1] * x + e[5] * y + e[9] * z + e[13]) * invW,
      (e[2] * x + e[6] * y + e[10] * z + e[14]) * invW,
    );
  }

  applyQuaternion(q: Quaternion): this {
    const x = this._x, y = this._y, z = this._z;
    const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    const ix = qw * x + qy * z - qz * y;
    const iy = qw * y + qz * x - qx * z;
    const iz = qw * z + qx * y - qy * x;
    const iw = -qx * x - qy * y - qz * z;
    return this.set(
      ix * qw + iw * -qx + iy * -qz - iz * -qy,
      iy * qw + iw * -qy + iz * -qx - ix * -qz,
      iz * qw + iw * -qz + ix * -qy - iy * -qx,
    );
  }

  setFromMatrixPosition(m: Matrix4): this {
    const e = m.elements;
    return this.set(e[12], e[13], e[14]);
  }

  equals(v: Vector3): boolean {
    return this._x === v._x && this._y === v._y && this._z === v._z;
  }

  lerp(v: Vector3, alpha: number): this {
    return this.set(
      this._x + (v._x - this._x) * alpha,
      this._y + (v._y - this._y) * alpha,
      this._z + (v._z - this._z) * alpha,
    );
  }

  setFromSpherical(s: Spherical): this {
    return this.setFromSphericalCoords(s.radius, s.phi, s.theta);
  }

  setFromSphericalCoords(radius: number, phi: number, theta: number): this {
    const sinPhiRadius = Math.sin(phi) * radius;
    return this.set(
      sinPhiRadius * Math.sin(theta),
      Math.cos(phi) * radius,
      sinPhiRadius * Math.cos(theta),
    );
  }

  setFromCylindrical(c: Cylindrical): this {
    return this.setFromCylindricalCoords(c.radius, c.theta, c.y);
  }

  setFromCylindricalCoords(radius: number, theta: number, y: number): this {
    return this.set(radius * Math.sin(theta), y, radius * Math.cos(theta));
  }
}

/** Three.js-compatible spherical coordinates `(radius, phi from +Y, theta around +Y)`. */
export class Spherical {
  radius: number;
  phi: number;
  theta: number;

  constructor(radius = 1, phi = 0, theta = 0) {
    this.radius = radius;
    this.phi = phi;
    this.theta = theta;
  }

  set(radius: number, phi: number, theta: number): this {
    this.radius = radius;
    this.phi = phi;
    this.theta = theta;
    return this;
  }

  copy(other: Spherical): this {
    return this.set(other.radius, other.phi, other.theta);
  }

  makeSafe(): this {
    const EPS = 0.000001;
    this.phi = Math.max(EPS, Math.min(Math.PI - EPS, this.phi));
    return this;
  }

  setFromVector3(v: Vector3): this {
    return this.setFromCartesianCoords(v.x, v.y, v.z);
  }

  setFromCartesianCoords(x: number, y: number, z: number): this {
    this.radius = Math.hypot(x, y, z);
    if (this.radius === 0) {
      this.theta = 0;
      this.phi = 0;
    } else {
      this.theta = Math.atan2(x, z);
      this.phi = Math.acos(MathUtils.clamp(y / this.radius, -1, 1));
    }
    return this;
  }

  clone(): Spherical {
    return new Spherical(this.radius, this.phi, this.theta);
  }
}

/** Three.js-compatible cylindrical coordinates `(radius, theta around +Y, y)`. */
export class Cylindrical {
  radius: number;
  theta: number;
  y: number;

  constructor(radius = 1, theta = 0, y = 0) {
    this.radius = radius;
    this.theta = theta;
    this.y = y;
  }

  set(radius: number, theta: number, y: number): this {
    this.radius = radius;
    this.theta = theta;
    this.y = y;
    return this;
  }

  copy(other: Cylindrical): this {
    return this.set(other.radius, other.theta, other.y);
  }

  setFromVector3(v: Vector3): this {
    return this.setFromCartesianCoords(v.x, v.y, v.z);
  }

  setFromCartesianCoords(x: number, y: number, z: number): this {
    this.radius = Math.hypot(x, z);
    this.theta = Math.atan2(x, z);
    this.y = y;
    return this;
  }

  clone(): Cylindrical {
    return new Cylindrical(this.radius, this.theta, this.y);
  }
}

export class Euler {
  private _x: number;
  private _y: number;
  private _z: number;
  order: string;
  /** @internal */
  _onChange?: () => void;

  constructor(x = 0, y = 0, z = 0, order = 'YXZ') {
    this._x = x;
    this._y = y;
    this._z = z;
    this.order = order;
  }

  get x(): number { return this._x; }
  set x(v: number) { if (v !== this._x) { this._x = v; this._onChange?.(); } }
  get y(): number { return this._y; }
  set y(v: number) { if (v !== this._y) { this._y = v; this._onChange?.(); } }
  get z(): number { return this._z; }
  set z(v: number) { if (v !== this._z) { this._z = v; this._onChange?.(); } }

  set(x: number, y: number, z: number, order?: string): this {
    this._x = x;
    this._y = y;
    this._z = z;
    if (order !== undefined) this.order = order;
    this._onChange?.();
    return this;
  }

  copy(e: Euler): this {
    return this.set(e._x, e._y, e._z, e.order);
  }

  clone(): Euler {
    return new Euler(this._x, this._y, this._z, this.order);
  }
}

export class Quaternion {
  private _x: number;
  private _y: number;
  private _z: number;
  private _w: number;
  /** @internal */
  _onChange?: () => void;

  constructor(x = 0, y = 0, z = 0, w = 1) {
    this._x = x;
    this._y = y;
    this._z = z;
    this._w = w;
  }

  get x(): number { return this._x; }
  set x(v: number) { if (v !== this._x) { this._x = v; this._onChange?.(); } }
  get y(): number { return this._y; }
  set y(v: number) { if (v !== this._y) { this._y = v; this._onChange?.(); } }
  get z(): number { return this._z; }
  set z(v: number) { if (v !== this._z) { this._z = v; this._onChange?.(); } }
  get w(): number { return this._w; }
  set w(v: number) { if (v !== this._w) { this._w = v; this._onChange?.(); } }

  set(x: number, y: number, z: number, w: number): this {
    this._x = x;
    this._y = y;
    this._z = z;
    this._w = w;
    this._onChange?.();
    return this;
  }

  /** @internal Sets components without firing `_onChange`. */
  _setSilent(x: number, y: number, z: number, w: number): void {
    this._x = x;
    this._y = y;
    this._z = z;
    this._w = w;
  }

  identity(): this {
    return this.set(0, 0, 0, 1);
  }

  copy(q: Quaternion): this {
    return this.set(q._x, q._y, q._z, q._w);
  }

  clone(): Quaternion {
    return new Quaternion(this._x, this._y, this._z, this._w);
  }

  length(): number {
    return Math.hypot(this._x, this._y, this._z, this._w);
  }

  normalize(): this {
    const l = this.length();
    if (l < 1e-12) return this.identity();
    const inv = 1 / l;
    return this.set(this._x * inv, this._y * inv, this._z * inv, this._w * inv);
  }

  setFromEuler(euler: Euler): this {
    const q = quatFromEulerYXZ(euler.y, euler.x, euler.z);
    return this.set(q[0], q[1], q[2], q[3]);
  }

  setFromAxisAngle(axis: Vector3, angle: number): this {
    const half = angle * 0.5;
    const s = Math.sin(half);
    const len = axis.length();
    const inv = len > 1e-12 ? s / len : 0;
    return this.set(axis.x * inv, axis.y * inv, axis.z * inv, Math.cos(half));
  }

  setFromRotationMatrix(m: Matrix4): this {
    const te = m.elements;
    const m11 = te[0], m12 = te[4], m13 = te[8];
    const m21 = te[1], m22 = te[5], m23 = te[9];
    const m31 = te[2], m32 = te[6], m33 = te[10];
    const trace = m11 + m22 + m33;

    if (trace > 0) {
      const s = 0.5 / Math.sqrt(trace + 1.0);
      return this.set((m32 - m23) * s, (m13 - m31) * s, (m21 - m12) * s, 0.25 / s);
    } else if (m11 > m22 && m11 > m33) {
      const s = 2.0 * Math.sqrt(Math.max(1e-12, 1.0 + m11 - m22 - m33));
      return this.set(0.25 * s, (m12 + m21) / s, (m13 + m31) / s, (m32 - m23) / s);
    } else if (m22 > m33) {
      const s = 2.0 * Math.sqrt(Math.max(1e-12, 1.0 + m22 - m11 - m33));
      return this.set((m12 + m21) / s, 0.25 * s, (m23 + m32) / s, (m13 - m31) / s);
    } else {
      const s = 2.0 * Math.sqrt(Math.max(1e-12, 1.0 + m33 - m11 - m22));
      return this.set((m13 + m31) / s, (m23 + m32) / s, 0.25 * s, (m21 - m12) / s);
    }
  }

  multiply(q: Quaternion): this {
    const qax = this._x, qay = this._y, qaz = this._z, qaw = this._w;
    const qbx = q._x, qby = q._y, qbz = q._z, qbw = q._w;
    return this.set(
      qax * qbw + qaw * qbx + qay * qbz - qaz * qby,
      qay * qbw + qaw * qby + qaz * qbx - qax * qbz,
      qaz * qbw + qaw * qbz + qax * qby - qay * qbx,
      qaw * qbw - qax * qbx - qay * qby - qaz * qbz,
    );
  }

  invert(): this {
    const lenSq = this._x * this._x + this._y * this._y + this._z * this._z + this._w * this._w;
    if (lenSq < 1e-12) return this.identity();
    const inv = 1 / lenSq;
    return this.set(-this._x * inv, -this._y * inv, -this._z * inv, this._w * inv);
  }

  slerp(qb: Quaternion, t: number): this {
    if (t <= 0) return this;
    if (t >= 1) return this.copy(qb);
    let x = this._x, y = this._y, z = this._z, w = this._w;
    let qbx = qb._x, qby = qb._y, qbz = qb._z, qbw = qb._w;
    let cosHalf = x * qbx + y * qby + z * qbz + w * qbw;
    if (cosHalf < 0) {
      qbx = -qbx; qby = -qby; qbz = -qbz; qbw = -qbw;
      cosHalf = -cosHalf;
    }
    if (cosHalf >= 0.9995) {
      return this.set(
        x + (qbx - x) * t,
        y + (qby - y) * t,
        z + (qbz - z) * t,
        w + (qbw - w) * t,
      ).normalize();
    }
    const halfTheta = Math.acos(Math.min(1, cosHalf));
    const sinHalf = Math.sqrt(Math.max(1e-12, 1 - cosHalf * cosHalf));
    const rA = Math.sin((1 - t) * halfTheta) / sinHalf;
    const rB = Math.sin(t * halfTheta) / sinHalf;
    return this.set(
      x * rA + qbx * rB,
      y * rA + qby * rB,
      z * rA + qbz * rB,
      w * rA + qbw * rB,
    );
  }
}

export class Matrix4 {
  readonly elements = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);

  set(
    n11: number, n12: number, n13: number, n14: number,
    n21: number, n22: number, n23: number, n24: number,
    n31: number, n32: number, n33: number, n34: number,
    n41: number, n42: number, n43: number, n44: number,
  ): this {
    const e = this.elements;
    e[0] = n11; e[4] = n12; e[8] = n13; e[12] = n14;
    e[1] = n21; e[5] = n22; e[9] = n23; e[13] = n24;
    e[2] = n31; e[6] = n32; e[10] = n33; e[14] = n34;
    e[3] = n41; e[7] = n42; e[11] = n43; e[15] = n44;
    return this;
  }

  identity(): this {
    return this.set(
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    );
  }

  copy(m: Matrix4): this {
    this.elements.set(m.elements);
    return this;
  }

  clone(): Matrix4 {
    return new Matrix4().copy(this);
  }

  determinant(): number {
    const te = this.elements;
    const n11 = te[0], n12 = te[4], n13 = te[8], n14 = te[12];
    const n21 = te[1], n22 = te[5], n23 = te[9], n24 = te[13];
    const n31 = te[2], n32 = te[6], n33 = te[10], n34 = te[14];
    const n41 = te[3], n42 = te[7], n43 = te[11], n44 = te[15];

    return (
      n41 * (+n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34) +
      n42 * (+n11 * n23 * n34 - n11 * n24 * n33 + n14 * n21 * n33 - n13 * n21 * n34 + n13 * n24 * n31 - n14 * n23 * n31) +
      n43 * (+n11 * n24 * n32 - n11 * n22 * n34 - n14 * n21 * n32 + n12 * n21 * n34 + n14 * n22 * n31 - n12 * n24 * n31) +
      n44 * (-n13 * n22 * n31 - n11 * n23 * n32 + n11 * n22 * n33 + n13 * n21 * n32 - n12 * n21 * n33 + n12 * n23 * n31)
    );
  }

  compose(position: Vector3, quaternion: Quaternion, scale: Vector3): this {
    const te = this.elements;
    const x = quaternion.x, y = quaternion.y, z = quaternion.z, w = quaternion.w;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const sx = scale.x, sy = scale.y, sz = scale.z;

    te[0] = (1 - (yy + zz)) * sx;
    te[1] = (xy + wz) * sx;
    te[2] = (xz - wy) * sx;
    te[3] = 0;

    te[4] = (xy - wz) * sy;
    te[5] = (1 - (xx + zz)) * sy;
    te[6] = (yz + wx) * sy;
    te[7] = 0;

    te[8] = (xz + wy) * sz;
    te[9] = (yz - wx) * sz;
    te[10] = (1 - (xx + yy)) * sz;
    te[11] = 0;

    te[12] = position.x;
    te[13] = position.y;
    te[14] = position.z;
    te[15] = 1;
    return this;
  }

  /**
   * Decomposes an affine TRS matrix into `(position, quaternion, scale)` while strictly preserving
   * negative-scale parity (`det < 0 => sx < 0`, ensuring extracted `quaternion` is a valid SO(3)
   * rotation with `det(R) = +1` and `compose(pos, quat, scale)` reconstructs the exact reflection).
   */
  decompose(position: Vector3, quaternion: Quaternion, scale: Vector3): this {
    const te = this.elements;
    let sx = Math.hypot(te[0], te[1], te[2]);
    const sy = Math.hypot(te[4], te[5], te[6]);
    const sz = Math.hypot(te[8], te[9], te[10]);

    const det3 =
      te[0] * (te[5] * te[10] - te[6] * te[9]) -
      te[4] * (te[1] * te[10] - te[2] * te[9]) +
      te[8] * (te[1] * te[6] - te[2] * te[5]);
    if (det3 < 0) sx = -sx;

    position.set(te[12], te[13], te[14]);

    const rot = _tmpMat4.copy(this);
    const re = rot.elements;
    const invSX = Math.abs(sx) > 1e-12 ? 1 / sx : 0;
    const invSY = Math.abs(sy) > 1e-12 ? 1 / sy : 0;
    const invSZ = Math.abs(sz) > 1e-12 ? 1 / sz : 0;

    re[0] *= invSX; re[1] *= invSX; re[2] *= invSX; re[3] = 0;
    re[4] *= invSY; re[5] *= invSY; re[6] *= invSY; re[7] = 0;
    re[8] *= invSZ; re[9] *= invSZ; re[10] *= invSZ; re[11] = 0;
    re[12] = 0; re[13] = 0; re[14] = 0; re[15] = 1;

    if (invSX === 0 || invSY === 0 || invSZ === 0) {
      quaternion.identity();
    } else {
      quaternion.setFromRotationMatrix(rot).normalize();
    }

    scale.set(sx, sy, sz);
    return this;
  }

  multiply(m: Matrix4): this {
    return this.multiplyMatrices(this, m);
  }

  premultiply(m: Matrix4): this {
    return this.multiplyMatrices(m, this);
  }

  multiplyMatrices(a: Matrix4, b: Matrix4): this {
    const ae = a.elements;
    const be = b.elements;
    if (this === a || this === b) {
      const out = new Float32Array(16);
      mat4Multiply(out, ae, be);
      this.elements.set(out);
    } else {
      mat4Multiply(this.elements, ae, be);
    }
    return this;
  }

  invert(): this {
    const out = new Float32Array(16);
    if (!mat4Invert(out, this.elements)) {
      this.elements.fill(0);
    } else {
      this.elements.set(out);
    }
    return this;
  }

  makeTranslation(x: number | Vector3, y = 0, z = 0): this {
    if (x instanceof Vector3) {
      return this.set(
        1, 0, 0, x.x,
        0, 1, 0, x.y,
        0, 0, 1, x.z,
        0, 0, 0, 1,
      );
    }
    return this.set(
      1, 0, 0, x,
      0, 1, 0, y,
      0, 0, 1, z,
      0, 0, 0, 1,
    );
  }

  makeScale(x: number, y: number, z: number): this {
    return this.set(
      x, 0, 0, 0,
      0, y, 0, 0,
      0, 0, z, 0,
      0, 0, 0, 1,
    );
  }

  makeRotationFromQuaternion(q: Quaternion): this {
    return this.compose(_zeroVec3, q, _oneVec3);
  }

  makeRotationX(theta: number): this {
    const c = Math.cos(theta), s = Math.sin(theta);
    return this.set(
      1, 0, 0, 0,
      0, c, -s, 0,
      0, s, c, 0,
      0, 0, 0, 1,
    );
  }

  makeRotationY(theta: number): this {
    const c = Math.cos(theta), s = Math.sin(theta);
    return this.set(
      c, 0, s, 0,
      0, 1, 0, 0,
      -s, 0, c, 0,
      0, 0, 0, 1,
    );
  }

  makeRotationZ(theta: number): this {
    const c = Math.cos(theta), s = Math.sin(theta);
    return this.set(
      c, -s, 0, 0,
      s, c, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    );
  }
}

const _zeroVec3 = new Vector3(0, 0, 0);
const _oneVec3 = new Vector3(1, 1, 1);
const _tmpMat4 = new Matrix4();
const _tmpVec3 = new Vector3();

export class Box3 {
  readonly min: Vector3;
  readonly max: Vector3;

  constructor(
    min = new Vector3(Infinity, Infinity, Infinity),
    max = new Vector3(-Infinity, -Infinity, -Infinity),
  ) {
    this.min = min.clone();
    this.max = max.clone();
  }

  set(min: Vector3, max: Vector3): this {
    this.min.copy(min);
    this.max.copy(max);
    return this;
  }

  makeEmpty(): this {
    this.min.set(Infinity, Infinity, Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);
    return this;
  }

  isEmpty(): boolean {
    return this.max.x < this.min.x || this.max.y < this.min.y || this.max.z < this.min.z;
  }

  copy(box: Box3): this {
    this.min.copy(box.min);
    this.max.copy(box.max);
    return this;
  }

  clone(): Box3 {
    return new Box3(this.min, this.max);
  }

  expandByPoint(point: Vector3): this {
    this.min.min(point);
    this.max.max(point);
    return this;
  }

  union(box: Box3): this {
    if (box.isEmpty()) return this;
    this.min.min(box.min);
    this.max.max(box.max);
    return this;
  }

  applyMatrix4(matrix: Matrix4): this {
    if (this.isEmpty()) return this;
    const minX = this.min.x, minY = this.min.y, minZ = this.min.z;
    const maxX = this.max.x, maxY = this.max.y, maxZ = this.max.z;
    this.makeEmpty();
    const xs = [minX, maxX];
    const ys = [minY, maxY];
    const zs = [minZ, maxZ];
    for (let ix = 0; ix < 2; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        for (let iz = 0; iz < 2; iz++) {
          _tmpVec3.set(xs[ix], ys[iy], zs[iz]).applyMatrix4(matrix);
          this.expandByPoint(_tmpVec3);
        }
      }
    }
    return this;
  }

  expandByObject(object: Object3D): this {
    object.updateWorldMatrix(true, true);
    const instMat = new Matrix4();
    const worldInst = new Matrix4();
    const localBox = new Box3();

    object.traverse((node) => {
      if (node instanceof InstancedMesh) {
        const geoBox = node.geometry.computeBoundingBox();
        if (geoBox.isEmpty()) return;
        for (let i = 0; i < node.count; i++) {
          node.getMatrixAt(i, instMat);
          worldInst.multiplyMatrices(node.matrixWorld, instMat);
          localBox.copy(geoBox).applyMatrix4(worldInst);
          this.union(localBox);
        }
      } else if (node instanceof Mesh) {
        const verts = node.geometry._baryGeo.vertices;
        const vCount = Math.floor(verts.length / VERTEX_FLOATS);
        if (vCount === 0) return;
        if (vCount <= 2048) {
          for (let i = 0; i < vCount; i++) {
            const o = i * VERTEX_FLOATS;
            _tmpVec3.set(verts[o], verts[o + 1], verts[o + 2]).applyMatrix4(node.matrixWorld);
            this.expandByPoint(_tmpVec3);
          }
        } else {
          const geoBox = node.geometry.computeBoundingBox();
          localBox.copy(geoBox).applyMatrix4(node.matrixWorld);
          this.union(localBox);
        }
      }
    });
    return this;
  }

  setFromObject(object: Object3D): this {
    return this.makeEmpty().expandByObject(object);
  }

  intersectsBox(box: Box3): boolean {
    if (this.isEmpty() || box.isEmpty()) return false;
    return !(
      box.max.x < this.min.x || box.min.x > this.max.x ||
      box.max.y < this.min.y || box.min.y > this.max.y ||
      box.max.z < this.min.z || box.min.z > this.max.z
    );
  }

  containsPoint(point: Vector3): boolean {
    if (this.isEmpty()) return false;
    return (
      point.x >= this.min.x && point.x <= this.max.x &&
      point.y >= this.min.y && point.y <= this.max.y &&
      point.z >= this.min.z && point.z <= this.max.z
    );
  }

  getSize(target = new Vector3()): Vector3 {
    return this.isEmpty()
      ? target.set(0, 0, 0)
      : target.subVectors(this.max, this.min);
  }

  getCenter(target = new Vector3()): Vector3 {
    return this.isEmpty()
      ? target.set(0, 0, 0)
      : target.addVectors(this.min, this.max).multiplyScalar(0.5);
  }

  getBoundingSphere(target = new Sphere()): Sphere {
    if (this.isEmpty()) {
      target.makeEmpty();
      return target;
    }
    this.getCenter(target.center);
    target.radius = this.getSize(_tmpVec3).length() * 0.5;
    return target;
  }

  clampPoint(point: Vector3, target = new Vector3()): Vector3 {
    return target.set(
      Math.max(this.min.x, Math.min(this.max.x, point.x)),
      Math.max(this.min.y, Math.min(this.max.y, point.y)),
      Math.max(this.min.z, Math.min(this.max.z, point.z)),
    );
  }

  distanceToPoint(point: Vector3): number {
    if (this.isEmpty()) return Infinity;
    const clamped = this.clampPoint(point, _tmpVec3);
    return clamped.distanceTo(point);
  }

  intersectsSphere(sphere: Sphere): boolean {
    if (this.isEmpty() || sphere.isEmpty()) return false;
    this.clampPoint(sphere.center, _tmpVec3);
    return _tmpVec3.distanceToSquared(sphere.center) <= sphere.radius * sphere.radius;
  }
}

export class Sphere {
  readonly center: Vector3;
  radius: number;

  constructor(center = new Vector3(0, 0, 0), radius = -1) {
    this.center = center.clone();
    this.radius = radius;
  }

  set(center: Vector3, radius: number): this {
    this.center.copy(center);
    this.radius = radius;
    return this;
  }

  makeEmpty(): this {
    this.center.set(0, 0, 0);
    this.radius = -1;
    return this;
  }

  isEmpty(): boolean {
    return this.radius < 0;
  }

  copy(sphere: Sphere): this {
    this.center.copy(sphere.center);
    this.radius = sphere.radius;
    return this;
  }

  clone(): Sphere {
    return new Sphere(this.center, this.radius);
  }

  containsPoint(point: Vector3): boolean {
    if (this.isEmpty()) return false;
    return point.distanceToSquared(this.center) <= this.radius * this.radius;
  }

  distanceToPoint(point: Vector3): number {
    return point.distanceTo(this.center) - this.radius;
  }

  intersectsSphere(sphere: Sphere): boolean {
    if (this.isEmpty() || sphere.isEmpty()) return false;
    const r = this.radius + sphere.radius;
    return sphere.center.distanceToSquared(this.center) <= r * r;
  }

  intersectsBox(box: Box3): boolean {
    return box.intersectsSphere(this);
  }

  intersectsPlane(plane: Plane): boolean {
    if (this.isEmpty()) return false;
    return Math.abs(plane.distanceToPoint(this.center)) <= this.radius;
  }

  applyMatrix4(matrix: Matrix4): this {
    this.center.applyMatrix4(matrix);
    const e = matrix.elements;
    const sx = Math.hypot(e[0], e[1], e[2]);
    const sy = Math.hypot(e[4], e[5], e[6]);
    const sz = Math.hypot(e[8], e[9], e[10]);
    this.radius *= Math.max(sx, sy, sz);
    return this;
  }

  getBoundingBox(target = new Box3()): Box3 {
    if (this.isEmpty()) return target.makeEmpty();
    target.min.set(this.center.x - this.radius, this.center.y - this.radius, this.center.z - this.radius);
    target.max.set(this.center.x + this.radius, this.center.y + this.radius, this.center.z + this.radius);
    return target;
  }
}

export class Plane {
  readonly normal: Vector3;
  constant: number;

  constructor(normal = new Vector3(1, 0, 0), constant = 0) {
    this.normal = normal.clone();
    this.constant = constant;
  }

  set(normal: Vector3, constant: number): this {
    this.normal.copy(normal);
    this.constant = constant;
    return this;
  }

  setComponents(x: number, y: number, z: number, w: number): this {
    this.normal.set(x, y, z);
    this.constant = w;
    return this;
  }

  setFromNormalAndCoplanarPoint(normal: Vector3, point: Vector3): this {
    this.normal.copy(normal);
    this.constant = -point.dot(this.normal);
    return this;
  }

  normalize(): this {
    const len = this.normal.length();
    if (len > 1e-8) {
      const inv = 1 / len;
      this.normal.multiplyScalar(inv);
      this.constant *= inv;
    }
    return this;
  }

  distanceToPoint(point: Vector3): number {
    return this.normal.dot(point) + this.constant;
  }

  distanceToSphere(sphere: Sphere): number {
    return this.distanceToPoint(sphere.center) - sphere.radius;
  }

  projectPoint(point: Vector3, target = new Vector3()): Vector3 {
    return target.copy(point).addScaledVector(this.normal, -this.distanceToPoint(point));
  }

  copy(plane: Plane): this {
    this.normal.copy(plane.normal);
    this.constant = plane.constant;
    return this;
  }

  clone(): Plane {
    return new Plane(this.normal, this.constant);
  }
}

export class Ray {
  readonly origin: Vector3;
  readonly direction: Vector3;

  constructor(origin = new Vector3(0, 0, 0), direction = new Vector3(0, 0, -1)) {
    this.origin = origin.clone();
    this.direction = direction.clone();
  }

  set(origin: Vector3, direction: Vector3): this {
    this.origin.copy(origin);
    this.direction.copy(direction);
    return this;
  }

  copy(ray: Ray): this {
    this.origin.copy(ray.origin);
    this.direction.copy(ray.direction);
    return this;
  }

  clone(): Ray {
    return new Ray(this.origin, this.direction);
  }

  at(t: number, target = new Vector3()): Vector3 {
    return target.copy(this.origin).addScaledVector(this.direction, t);
  }

  distanceSqToPoint(point: Vector3): number {
    const dx = point.x - this.origin.x;
    const dy = point.y - this.origin.y;
    const dz = point.z - this.origin.z;
    const proj = dx * this.direction.x + dy * this.direction.y + dz * this.direction.z;
    if (proj < 0) return dx * dx + dy * dy + dz * dz;
    const px = this.origin.x + this.direction.x * proj - point.x;
    const py = this.origin.y + this.direction.y * proj - point.y;
    const pz = this.origin.z + this.direction.z * proj - point.z;
    return px * px + py * py + pz * pz;
  }

  distanceToPoint(point: Vector3): number {
    return Math.sqrt(this.distanceSqToPoint(point));
  }

  distanceToPlane(plane: Plane): number | null {
    const denom = plane.normal.dot(this.direction);
    if (Math.abs(denom) < 1e-8) {
      return Math.abs(plane.distanceToPoint(this.origin)) < 1e-8 ? 0 : null;
    }
    const t = -(this.origin.dot(plane.normal) + plane.constant) / denom;
    return t >= 0 ? t : null;
  }

  intersectPlane(plane: Plane, target = new Vector3()): Vector3 | null {
    const t = this.distanceToPlane(plane);
    return t === null ? null : this.at(t, target);
  }

  intersectsPlane(plane: Plane): boolean {
    const dist = plane.distanceToPoint(this.origin);
    if (Math.abs(dist) < 1e-8) return true;
    return plane.normal.dot(this.direction) * dist < 0;
  }

  intersectSphere(sphere: Sphere, target = new Vector3()): Vector3 | null {
    if (sphere.isEmpty()) return null;
    const ocx = sphere.center.x - this.origin.x;
    const ocy = sphere.center.y - this.origin.y;
    const ocz = sphere.center.z - this.origin.z;
    const tca = ocx * this.direction.x + ocy * this.direction.y + ocz * this.direction.z;
    const d2 = ocx * ocx + ocy * ocy + ocz * ocz - tca * tca;
    const r2 = sphere.radius * sphere.radius;
    if (d2 > r2) return null;
    const thc = Math.sqrt(r2 - d2);
    const t0 = tca - thc;
    const t1 = tca + thc;
    if (t1 < 0) return null;
    return this.at(t0 < 0 ? t1 : t0, target);
  }

  intersectsSphere(sphere: Sphere): boolean {
    if (sphere.isEmpty()) return false;
    return this.distanceSqToPoint(sphere.center) <= sphere.radius * sphere.radius;
  }

  intersectBox(box: Box3, target = new Vector3()): Vector3 | null {
    if (box.isEmpty()) return null;
    let tmin = -Infinity;
    let tmax = Infinity;
    const ox = this.origin.x, oy = this.origin.y, oz = this.origin.z;
    const dx = this.direction.x, dy = this.direction.y, dz = this.direction.z;
    const axes: Array<[number, number, number, number]> = [
      [ox, dx, box.min.x, box.max.x],
      [oy, dy, box.min.y, box.max.y],
      [oz, dz, box.min.z, box.max.z],
    ];
    for (const [o, d, bMin, bMax] of axes) {
      if (Math.abs(d) < 1e-10) {
        if (o < bMin || o > bMax) return null;
      } else {
        const inv = 1 / d;
        let t1 = (bMin - o) * inv;
        let t2 = (bMax - o) * inv;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
      }
    }
    if (tmax < 0) return null;
    return this.at(tmin >= 0 ? tmin : tmax, target);
  }

  intersectsBox(box: Box3): boolean {
    return this.intersectBox(box, _tmpVec3) !== null;
  }

  /** Exact Möller–Trumbore ray-triangle intersection (returns hit point or `null`). */
  intersectTriangle(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    backfaceCulling = false,
    target = new Vector3(),
  ): Vector3 | null {
    const e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z;
    const e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z;
    const dx = this.direction.x, dy = this.direction.y, dz = this.direction.z;
    // pvec = direction x e2
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (backfaceCulling) {
      if (det < 1e-10) return null;
    } else if (Math.abs(det) < 1e-10) {
      return null;
    }
    const invDet = 1 / det;
    const tx = this.origin.x - a.x, ty = this.origin.y - a.y, tz = this.origin.z - a.z;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < 0 || u > 1) return null;
    // qvec = tvec x e1
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * invDet;
    if (v < 0 || u + v > 1) return null;
    const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (t < 0) return null;
    return this.at(t, target);
  }
}

export class Line3 {
  readonly start: Vector3;
  readonly end: Vector3;

  constructor(start = new Vector3(), end = new Vector3()) {
    this.start = start.clone();
    this.end = end.clone();
  }

  set(start: Vector3, end: Vector3): this {
    this.start.copy(start);
    this.end.copy(end);
    return this;
  }

  copy(line: Line3): this {
    this.start.copy(line.start);
    this.end.copy(line.end);
    return this;
  }

  clone(): Line3 {
    return new Line3(this.start, this.end);
  }

  getCenter(target = new Vector3()): Vector3 {
    return target.addVectors(this.start, this.end).multiplyScalar(0.5);
  }

  delta(target = new Vector3()): Vector3 {
    return target.subVectors(this.end, this.start);
  }

  distanceSq(): number {
    return this.start.distanceToSquared(this.end);
  }

  distance(): number {
    return this.start.distanceTo(this.end);
  }

  at(t: number, target = new Vector3()): Vector3 {
    return this.delta(target).multiplyScalar(t).add(this.start);
  }

  closestPointToPointParameter(point: Vector3, clampToLine = false): number {
    const sx = point.x - this.start.x, sy = point.y - this.start.y, sz = point.z - this.start.z;
    const ex = this.end.x - this.start.x, ey = this.end.y - this.start.y, ez = this.end.z - this.start.z;
    const lenSq = ex * ex + ey * ey + ez * ez;
    let t = lenSq > 1e-12 ? (sx * ex + sy * ey + sz * ez) / lenSq : 0;
    if (clampToLine) t = MathUtils.clamp(t, 0, 1);
    return t;
  }

  closestPointToPoint(point: Vector3, clampToLine = false, target = new Vector3()): Vector3 {
    return this.at(this.closestPointToPointParameter(point, clampToLine), target);
  }

  applyMatrix4(matrix: Matrix4): this {
    this.start.applyMatrix4(matrix);
    this.end.applyMatrix4(matrix);
    return this;
  }
}

export class Triangle {
  readonly a: Vector3;
  readonly b: Vector3;
  readonly c: Vector3;

  constructor(a = new Vector3(), b = new Vector3(), c = new Vector3()) {
    this.a = a.clone();
    this.b = b.clone();
    this.c = c.clone();
  }

  set(a: Vector3, b: Vector3, c: Vector3): this {
    this.a.copy(a);
    this.b.copy(b);
    this.c.copy(c);
    return this;
  }

  copy(tri: Triangle): this {
    this.a.copy(tri.a);
    this.b.copy(tri.b);
    this.c.copy(tri.c);
    return this;
  }

  clone(): Triangle {
    return new Triangle(this.a, this.b, this.c);
  }

  getArea(): number {
    const e1x = this.b.x - this.a.x, e1y = this.b.y - this.a.y, e1z = this.b.z - this.a.z;
    const e2x = this.c.x - this.a.x, e2y = this.c.y - this.a.y, e2z = this.c.z - this.a.z;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    return 0.5 * Math.hypot(cx, cy, cz);
  }

  getMidpoint(target = new Vector3()): Vector3 {
    return target.set(
      (this.a.x + this.b.x + this.c.x) / 3,
      (this.a.y + this.b.y + this.c.y) / 3,
      (this.a.z + this.b.z + this.c.z) / 3,
    );
  }

  getNormal(target = new Vector3()): Vector3 {
    const e1x = this.b.x - this.a.x, e1y = this.b.y - this.a.y, e1z = this.b.z - this.a.z;
    const e2x = this.c.x - this.a.x, e2y = this.c.y - this.a.y, e2z = this.c.z - this.a.z;
    target.set(
      e1y * e2z - e1z * e2y,
      e1z * e2x - e1x * e2z,
      e1x * e2y - e1y * e2x,
    );
    const len = target.length();
    return len > 1e-10 ? target.multiplyScalar(1 / len) : target.set(0, 0, 0);
  }

  getBarycoord(point: Vector3, target = new Vector3()): Vector3 | null {
    const v0x = this.c.x - this.a.x, v0y = this.c.y - this.a.y, v0z = this.c.z - this.a.z;
    const v1x = this.b.x - this.a.x, v1y = this.b.y - this.a.y, v1z = this.b.z - this.a.z;
    const v2x = point.x - this.a.x, v2y = point.y - this.a.y, v2z = point.z - this.a.z;
    const dot00 = v0x * v0x + v0y * v0y + v0z * v0z;
    const dot01 = v0x * v1x + v0y * v1y + v0z * v1z;
    const dot02 = v0x * v2x + v0y * v2y + v0z * v2z;
    const dot11 = v1x * v1x + v1y * v1y + v1z * v1z;
    const dot12 = v1x * v2x + v1y * v2y + v1z * v2z;
    const denom = dot00 * dot11 - dot01 * dot01;
    if (Math.abs(denom) < 1e-12) return null;
    const inv = 1 / denom;
    const u = (dot11 * dot02 - dot01 * dot12) * inv; // weight for c
    const v = (dot00 * dot12 - dot01 * dot02) * inv; // weight for b
    return target.set(1 - u - v, v, u);
  }

  containsPoint(point: Vector3): boolean {
    const bary = this.getBarycoord(point, _tmpVec3);
    if (!bary) return false;
    return bary.x >= -1e-6 && bary.y >= -1e-6 && bary.z >= -1e-6 && bary.x + bary.y + bary.z <= 1 + 1e-6;
  }

  closestPointToPoint(point: Vector3, target = new Vector3()): Vector3 {
    const a = this.a, b = this.b, c = this.c;
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
    const apx = point.x - a.x, apy = point.y - a.y, apz = point.z - a.z;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return target.copy(a);

    const bpx = point.x - b.x, bpy = point.y - b.y, bpz = point.z - b.z;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return target.copy(b);

    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      return target.set(a.x + v * abx, a.y + v * aby, a.z + v * abz);
    }

    const cpx = point.x - c.x, cpy = point.y - c.y, cpz = point.z - c.z;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return target.copy(c);

    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      return target.set(a.x + w * acx, a.y + w * acy, a.z + w * acz);
    }

    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      return target.set(b.x + w * (c.x - b.x), b.y + w * (c.y - b.y), b.z + w * (c.z - b.z));
    }

    const denom = 1 / (va + vb + vc);
    const v = vb * denom;
    const w = vc * denom;
    return target.set(a.x + abx * v + acx * w, a.y + aby * v + acy * w, a.z + abz * v + acz * w);
  }
}

export class Frustum {
  readonly planes: [Plane, Plane, Plane, Plane, Plane, Plane];

  constructor(
    p0 = new Plane(),
    p1 = new Plane(),
    p2 = new Plane(),
    p3 = new Plane(),
    p4 = new Plane(),
    p5 = new Plane(),
  ) {
    this.planes = [p0, p1, p2, p3, p4, p5];
  }

  /** Extracts 6 normalized inward frustum planes from a WebGPU `[0, 1]` clip-space projection*view matrix. */
  setFromProjectionMatrix(m: Matrix4): this {
    const me = m.elements;
    const me0 = me[0], me1 = me[1], me2 = me[2], me3 = me[3];
    const me4 = me[4], me5 = me[5], me6 = me[6], me7 = me[7];
    const me8 = me[8], me9 = me[9], me10 = me[10], me11 = me[11];
    const me12 = me[12], me13 = me[13], me14 = me[14], me15 = me[15];
    this.planes[0].setComponents(me3 - me0, me7 - me4, me11 - me8, me15 - me12).normalize();
    this.planes[1].setComponents(me3 + me0, me7 + me4, me11 + me8, me15 + me12).normalize();
    this.planes[2].setComponents(me3 + me1, me7 + me5, me11 + me9, me15 + me13).normalize();
    this.planes[3].setComponents(me3 - me1, me7 - me5, me11 - me9, me15 - me13).normalize();
    this.planes[4].setComponents(me3 - me2, me7 - me6, me11 - me10, me15 - me14).normalize();
    // WebGPU [0, 1] near plane (z >= 0)
    this.planes[5].setComponents(me2, me6, me10, me14).normalize();
    return this;
  }

  containsPoint(point: Vector3): boolean {
    for (let i = 0; i < 6; i++) {
      if (this.planes[i].distanceToPoint(point) < 0) return false;
    }
    return true;
  }

  intersectsSphere(sphere: Sphere): boolean {
    if (sphere.isEmpty()) return false;
    const negR = -sphere.radius;
    for (let i = 0; i < 6; i++) {
      if (this.planes[i].distanceToPoint(sphere.center) < negR) return false;
    }
    return true;
  }

  intersectsBox(box: Box3): boolean {
    if (box.isEmpty()) return false;
    for (let i = 0; i < 6; i++) {
      const plane = this.planes[i];
      _tmpVec3.set(
        plane.normal.x > 0 ? box.max.x : box.min.x,
        plane.normal.y > 0 ? box.max.y : box.min.y,
        plane.normal.z > 0 ? box.max.z : box.min.z,
      );
      if (plane.distanceToPoint(_tmpVec3) < 0) return false;
    }
    return true;
  }

  clone(): Frustum {
    return new Frustum(
      this.planes[0].clone(),
      this.planes[1].clone(),
      this.planes[2].clone(),
      this.planes[3].clone(),
      this.planes[4].clone(),
      this.planes[5].clone(),
    );
  }
}

export class BufferAttribute {
  array: ArrayLike<number> & { [index: number]: number };
  itemSize: number;
  normalized: boolean;
  needsUpdate = false;

  constructor(array: ArrayLike<number> & { [index: number]: number }, itemSize: number, normalized = false) {
    this.array = array;
    this.itemSize = Math.max(1, itemSize | 0);
    this.normalized = normalized;
  }

  get count(): number {
    return Math.floor(this.array.length / this.itemSize);
  }

  getX(index: number): number { return this.array[index * this.itemSize] ?? 0; }
  getY(index: number): number { return this.array[index * this.itemSize + 1] ?? 0; }
  getZ(index: number): number { return this.array[index * this.itemSize + 2] ?? 0; }
  getW(index: number): number { return this.array[index * this.itemSize + 3] ?? 0; }

  setXYZ(index: number, x: number, y: number, z: number): this {
    const o = index * this.itemSize;
    this.array[o] = x;
    if (this.itemSize > 1) this.array[o + 1] = y;
    if (this.itemSize > 2) this.array[o + 2] = z;
    this.needsUpdate = true;
    return this;
  }

  clone(): BufferAttribute {
    const src = this.array;
    const copy =
      src instanceof Float32Array
        ? new Float32Array(src)
        : src instanceof Uint32Array
          ? new Uint32Array(src)
          : src instanceof Uint16Array
            ? new Uint16Array(src)
            : new Float32Array(src);
    return new BufferAttribute(copy, this.itemSize, this.normalized);
  }
}

export class Float32BufferAttribute extends BufferAttribute {
  constructor(array: ArrayLike<number>, itemSize: number, normalized = false) {
    super(array instanceof Float32Array ? array : new Float32Array(array), itemSize, normalized);
  }
}

export class Uint16BufferAttribute extends BufferAttribute {
  constructor(array: ArrayLike<number>, itemSize: number, normalized = false) {
    super(array instanceof Uint16Array ? array : new Uint16Array(array), itemSize, normalized);
  }
}

export class Uint32BufferAttribute extends BufferAttribute {
  constructor(array: ArrayLike<number>, itemSize: number, normalized = false) {
    super(array instanceof Uint32Array ? array : new Uint32Array(array), itemSize, normalized);
  }
}

export class BufferGeometry {
  /** @internal */
  _baryGeo: GeometryData;
  attributes: Record<string, BufferAttribute> = {};
  index: BufferAttribute | null = null;
  boundingBox: Box3 | null = null;
  boundingSphere: Sphere | null = null;
  private _disposed = false;

  constructor(geo?: GeometryData) {
    this._baryGeo = geo ?? {
      vertices: new Float32Array(0),
      indices: new Uint32Array(0),
      bounds: [0, 0, 0, 0],
      vertexCount: 0,
      indexCount: 0,
    };
  }

  private _ensureVertexCount(vCount: number): void {
    const cur = this._baryGeo.vertexCount;
    if (vCount === cur) return;
    const nextVerts = new Float32Array(vCount * VERTEX_FLOATS);
    const keep = Math.min(cur, vCount);
    if (keep > 0) {
      nextVerts.set(this._baryGeo.vertices.subarray(0, keep * VERTEX_FLOATS));
    }
    for (let i = keep; i < vCount; i++) {
      const o = i * VERTEX_FLOATS;
      nextVerts[o + 4] = 1; // default normal +Y
      nextVerts[o + 10] = 1; // default tangent +X
      nextVerts[o + 13] = 1; // handedness +1
    }
    this._baryGeo.vertices = nextVerts;
    this._baryGeo.vertexCount = vCount;
    if (!this.index) {
      const seq = new Uint32Array(vCount);
      for (let i = 0; i < vCount; i++) seq[i] = i;
      this._baryGeo.indices = seq;
      this._baryGeo.indexCount = vCount;
    }
  }

  setAttribute(name: string, attribute: BufferAttribute): this {
    this.attributes[name] = attribute;
    const vCount = attribute.count;
    if (name === 'position') {
      this._ensureVertexCount(vCount);
      const verts = this._baryGeo.vertices;
      for (let i = 0; i < vCount; i++) {
        const o = i * VERTEX_FLOATS;
        verts[o] = attribute.getX(i);
        verts[o + 1] = attribute.getY(i);
        verts[o + 2] = attribute.getZ(i);
      }
      this._baryGeo.bounds = computeBoundingSphereFromVertices(verts);
      this.boundingBox = null;
      this.boundingSphere = null;
    } else if (name === 'normal') {
      if (this._baryGeo.vertexCount < vCount) this._ensureVertexCount(vCount);
      const verts = this._baryGeo.vertices;
      const n = Math.min(vCount, this._baryGeo.vertexCount);
      for (let i = 0; i < n; i++) {
        const o = i * VERTEX_FLOATS;
        verts[o + 3] = attribute.getX(i);
        verts[o + 4] = attribute.getY(i);
        verts[o + 5] = attribute.getZ(i);
      }
    } else if (name === 'uv') {
      if (this._baryGeo.vertexCount < vCount) this._ensureVertexCount(vCount);
      const verts = this._baryGeo.vertices;
      const n = Math.min(vCount, this._baryGeo.vertexCount);
      for (let i = 0; i < n; i++) {
        const o = i * VERTEX_FLOATS;
        verts[o + 6] = attribute.getX(i);
        verts[o + 7] = attribute.getY(i);
      }
    } else if (name === 'uv1') {
      if (this._baryGeo.vertexCount < vCount) this._ensureVertexCount(vCount);
      const verts = this._baryGeo.vertices;
      const n = Math.min(vCount, this._baryGeo.vertexCount);
      for (let i = 0; i < n; i++) {
        const o = i * VERTEX_FLOATS;
        verts[o + 8] = attribute.getX(i);
        verts[o + 9] = attribute.getY(i);
      }
    } else if (name === 'color') {
      if (this._baryGeo.vertexCount < vCount) this._ensureVertexCount(vCount);
      this.setVertexColors(attribute.array);
    }
    return this;
  }

  getAttribute(name: string): BufferAttribute | undefined {
    return this.attributes[name];
  }

  setIndex(index: number[] | Uint16Array | Uint32Array | BufferAttribute | null): this {
    if (index === null) {
      this.index = null;
      const vCount = this._baryGeo.vertexCount;
      const seq = new Uint32Array(vCount);
      for (let i = 0; i < vCount; i++) seq[i] = i;
      this._baryGeo.indices = seq;
      this._baryGeo.indexCount = vCount;
      return this;
    }
    const attr = index instanceof BufferAttribute ? index : new Uint32BufferAttribute(index, 1);
    this.index = attr;
    const u32 = attr.array instanceof Uint32Array ? attr.array : new Uint32Array(attr.array);
    this._baryGeo.indices = u32;
    this._baryGeo.indexCount = u32.length;
    return this;
  }

  computeVertexNormals(): this {
    const verts = this._baryGeo.vertices;
    const idx = this._baryGeo.indices;
    const vCount = this._baryGeo.vertexCount;
    const acc = new Float32Array(vCount * 3);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
      if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
      const o0 = i0 * VERTEX_FLOATS, o1 = i1 * VERTEX_FLOATS, o2 = i2 * VERTEX_FLOATS;
      const ax = verts[o1] - verts[o0], ay = verts[o1 + 1] - verts[o0 + 1], az = verts[o1 + 2] - verts[o0 + 2];
      const bx = verts[o2] - verts[o0], by = verts[o2 + 1] - verts[o0 + 1], bz = verts[o2 + 2] - verts[o0 + 2];
      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;
      acc[i0 * 3] += nx; acc[i0 * 3 + 1] += ny; acc[i0 * 3 + 2] += nz;
      acc[i1 * 3] += nx; acc[i1 * 3 + 1] += ny; acc[i1 * 3 + 2] += nz;
      acc[i2 * 3] += nx; acc[i2 * 3 + 1] += ny; acc[i2 * 3 + 2] += nz;
    }
    for (let i = 0; i < vCount; i++) {
      let nx = acc[i * 3], ny = acc[i * 3 + 1], nz = acc[i * 3 + 2];
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-10) {
        nx /= len; ny /= len; nz /= len;
      } else {
        nx = 0; ny = 1; nz = 0;
      }
      const o = i * VERTEX_FLOATS;
      verts[o + 3] = nx; verts[o + 4] = ny; verts[o + 5] = nz;
      acc[i * 3] = nx; acc[i * 3 + 1] = ny; acc[i * 3 + 2] = nz;
    }
    this.attributes['normal'] = new Float32BufferAttribute(acc, 3);
    return this;
  }

  applyMatrix4(m: Matrix4): this {
    const verts = this._baryGeo.vertices;
    const vCount = this._baryGeo.vertexCount;
    const e = m.elements;
    // Upper 3x3 determinant and cofactor matrix (inverse-transpose * det) for accurate non-uniform & mirrored normals
    const a00 = e[0], a01 = e[4], a02 = e[8];
    const a10 = e[1], a11 = e[5], a12 = e[9];
    const a20 = e[2], a21 = e[6], a22 = e[10];
    const c00 = a11 * a22 - a12 * a21;
    const c01 = -(a10 * a22 - a12 * a20);
    const c02 = a10 * a21 - a11 * a20;
    const c10 = -(a01 * a22 - a02 * a21);
    const c11 = a00 * a22 - a02 * a20;
    const c12 = -(a00 * a21 - a01 * a20);
    const c20 = a01 * a12 - a02 * a11;
    const c21 = -(a00 * a12 - a02 * a10);
    const c22 = a00 * a11 - a01 * a10;
    const det = a00 * c00 + a01 * c01 + a02 * c02;
    const nSign = det < 0 ? -1 : 1;

    for (let i = 0; i < vCount; i++) {
      const o = i * VERTEX_FLOATS;
      const x = verts[o], y = verts[o + 1], z = verts[o + 2];
      verts[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
      verts[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      verts[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];

      const nx = verts[o + 3], ny = verts[o + 4], nz = verts[o + 5];
      const tnx = (c00 * nx + c01 * ny + c02 * nz) * nSign;
      const tny = (c10 * nx + c11 * ny + c12 * nz) * nSign;
      const tnz = (c20 * nx + c21 * ny + c22 * nz) * nSign;
      const nLen = Math.hypot(tnx, tny, tnz);
      if (nLen > 1e-10) {
        verts[o + 3] = tnx / nLen;
        verts[o + 4] = tny / nLen;
        verts[o + 5] = tnz / nLen;
      }
    }
    if (det < 0) {
      const idx = this._baryGeo.indices;
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const tmp = idx[t + 1];
        idx[t + 1] = idx[t + 2];
        idx[t + 2] = tmp;
      }
    }
    this._baryGeo.bounds = computeBoundingSphereFromVertices(verts);
    this.boundingBox = null;
    this.boundingSphere = null;
    return this;
  }

  translate(x: number, y: number, z: number): this {
    return this.applyMatrix4(new Matrix4().makeTranslation(x, y, z));
  }

  rotateX(angle: number): this {
    return this.applyMatrix4(new Matrix4().makeRotationX(angle));
  }

  rotateY(angle: number): this {
    return this.applyMatrix4(new Matrix4().makeRotationY(angle));
  }

  rotateZ(angle: number): this {
    return this.applyMatrix4(new Matrix4().makeRotationZ(angle));
  }

  scale(x: number, y: number, z: number): this {
    return this.applyMatrix4(new Matrix4().makeScale(x, y, z));
  }

  center(): this {
    const box = this.computeBoundingBox();
    if (!box.isEmpty()) {
      const c = box.getCenter(new Vector3());
      this.translate(-c.x, -c.y, -c.z);
    }
    return this;
  }

  clone(): BufferGeometry {
    const g = this._baryGeo;
    const copy: GeometryData = {
      vertices: new Float32Array(g.vertices),
      indices: new Uint32Array(g.indices),
      bounds: [g.bounds[0], g.bounds[1], g.bounds[2], g.bounds[3]],
      vertexCount: g.vertexCount,
      indexCount: g.indexCount,
      ...(g.colors ? { colors: new Float32Array(g.colors) } : {}),
    };
    return new BufferGeometry(copy);
  }

  computeBoundingBox(): Box3 {
    if (!this.boundingBox) {
      this.boundingBox = new Box3();
    } else {
      this.boundingBox.makeEmpty();
    }
    const verts = this._baryGeo.vertices;
    const vCount = Math.floor(verts.length / VERTEX_FLOATS);
    for (let i = 0; i < vCount; i++) {
      const o = i * VERTEX_FLOATS;
      _tmpVec3.set(verts[o], verts[o + 1], verts[o + 2]);
      this.boundingBox.expandByPoint(_tmpVec3);
    }
    return this.boundingBox;
  }

  computeBoundingSphere(): Sphere {
    const [cx, cy, cz, r] = computeBoundingSphereFromVertices(this._baryGeo.vertices);
    if (!this.boundingSphere) {
      this.boundingSphere = new Sphere();
    }
    this.boundingSphere.center.set(cx, cy, cz);
    this.boundingSphere.radius = this._baryGeo.vertexCount > 0 ? r : -1;
    return this.boundingSphere;
  }

  /** Attaches linear per-vertex `COLOR_0` attributes (3-component RGB or 4-component RGBA per vertex). */
  setVertexColors(colors: Float32Array | ArrayLike<number>): this {
    const vCount = this._baryGeo.vertexCount;
    const stride = colors.length >= vCount * 4 ? 4 : colors.length >= vCount * 3 ? 3 : 0;
    if (stride === 0) {
      this._baryGeo.colors = undefined;
      return this;
    }
    const rgba = new Float32Array(vCount * 4);
    for (let i = 0; i < vCount; i++) {
      rgba[i * 4] = colors[i * stride];
      rgba[i * 4 + 1] = colors[i * stride + 1];
      rgba[i * 4 + 2] = colors[i * stride + 2];
      rgba[i * 4 + 3] = stride === 4 ? colors[i * stride + 3] : 1.0;
    }
    this._baryGeo.colors = rgba;
    return this;
  }

  get disposed(): boolean {
    return this._disposed;
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.boundingBox = null;
    this.boundingSphere = null;
  }
}

export class BoxGeometry extends BufferGeometry {
  constructor(width = 1, height = 1, depth = 1) {
    super(Geometries.box(width, height, depth));
  }
}

export class SphereGeometry extends BufferGeometry {
  constructor(radius = 1, widthSegments = 24, heightSegments = 16) {
    super(Geometries.sphere(radius, widthSegments, heightSegments));
  }
}

export class PlaneGeometry extends BufferGeometry {
  constructor(width = 1, height = 1) {
    super(Geometries.plane(width, height));
  }
}

export class CylinderGeometry extends BufferGeometry {
  constructor(radiusTop = 1, radiusBottom = 1, height = 1, radialSegments = 24) {
    super(Geometries.cylinder(radiusTop, radiusBottom, height, radialSegments));
  }
}

export class ConeGeometry extends BufferGeometry {
  constructor(radius = 1, height = 1, radialSegments = 24) {
    super(Geometries.cylinder(0, radius, height, radialSegments));
  }
}

export class TorusGeometry extends BufferGeometry {
  constructor(radius = 1, tube = 0.4, radialSegments = 16, tubularSegments = 32) {
    super(Geometries.torus(radius, tube, radialSegments, tubularSegments));
  }
}

export class IcosahedronGeometry extends BufferGeometry {
  constructor(radius = 1, detail = 0) {
    super(Geometries.icosahedron(radius, detail));
  }
}

export class CapsuleGeometry extends BufferGeometry {
  constructor(radius = 1, length = 1, capSegments = 8, radialSegments = 24) {
    super(Geometries.capsule(radius, length, capSegments, radialSegments));
  }
}

export class CircleGeometry extends BufferGeometry {
  constructor(radius = 1, segments = 32) {
    super(Geometries.circle(radius, segments));
  }
}

export class RingGeometry extends BufferGeometry {
  constructor(innerRadius = 0.5, outerRadius = 1, thetaSegments = 32) {
    super(Geometries.ring(innerRadius, outerRadius, thetaSegments));
  }
}

export class LatheGeometry extends BufferGeometry {
  constructor(
    points: ReadonlyArray<Vector2 | readonly [number, number]> = [new Vector2(0.5, -0.5), new Vector2(0.5, 0.5)],
    segments = 24,
    phiStart = 0,
    phiLength = Math.PI * 2,
  ) {
    super(Geometries.lathe(points, segments, phiStart, phiLength));
  }
}

export class TorusKnotGeometry extends BufferGeometry {
  constructor(radius = 1, tube = 0.4, tubularSegments = 64, radialSegments = 8, p = 2, q = 3) {
    super(Geometries.torusKnot(radius, tube, tubularSegments, radialSegments, p, q));
  }
}

export class OctahedronGeometry extends BufferGeometry {
  constructor(radius = 1, detail = 0) {
    super(Geometries.octahedron(radius, detail));
  }
}

export class TetrahedronGeometry extends BufferGeometry {
  constructor(radius = 1, detail = 0) {
    super(Geometries.tetrahedron(radius, detail));
  }
}

export type ThreeTextureImage =
  | ImageBitmap
  | HTMLCanvasElement
  | OffscreenCanvas
  | HTMLImageElement
  | ImageData
  | { data: Uint8Array | Uint8ClampedArray; width: number; height: number }
  | null;

/** Three.js-compatible base `Texture` (`new THREE.Texture(image)`). */
export class Texture {
  readonly isTexture = true;
  image: ThreeTextureImage;
  colorSpace: string = NoColorSpace;
  flipY = true;
  generateMipmaps = true;
  version = 0;
  private _needsUpdate = false;
  private _disposed = false;
  /** @internal Cached GPU textures keyed by TextureManager + semantic + version. */
  _gpuCache = new WeakMap<TextureManager, Map<string, { version: number; tex: GPUTexture }>>();

  constructor(image: ThreeTextureImage = null) {
    this.image = image;
  }

  get needsUpdate(): boolean {
    return this._needsUpdate;
  }

  set needsUpdate(v: boolean) {
    if (v) {
      this._needsUpdate = true;
      this.version += 1;
    }
  }

  get disposed(): boolean {
    return this._disposed;
  }

  /** @internal Uploads or retrieves the cached `GPUTexture` for the requested PBR semantic. */
  _upload(textures: TextureManager, semantic: PBRTextureSemantic): GPUTexture | undefined {
    if (this._disposed || !this.image) return undefined;
    let bySem = this._gpuCache.get(textures);
    if (!bySem) {
      bySem = new Map();
      this._gpuCache.set(textures, bySem);
    }
    const cached = bySem.get(semantic);
    if (cached && cached.version === this.version) {
      return cached.tex;
    }
    let gpuTex: GPUTexture | undefined;
    if ('data' in this.image && (this.image.data instanceof Uint8Array || this.image.data instanceof Uint8ClampedArray)) {
      if (typeof textures.createTextureFromData === 'function') {
        gpuTex = textures.createTextureFromData(
          this.image.data,
          this.image.width,
          this.image.height,
          semantic,
        );
      }
    } else if (typeof textures.createTextureFromSource === 'function') {
      gpuTex = textures.createTextureFromSource(
        this.image as ImageBitmap | HTMLCanvasElement | OffscreenCanvas | HTMLImageElement,
        semantic,
      );
    }
    if (gpuTex) {
      bySem.set(semantic, { version: this.version, tex: gpuTex });
      this._needsUpdate = false;
    }
    return gpuTex;
  }

  clone(): Texture {
    const out = new Texture(this.image);
    out.colorSpace = this.colorSpace;
    out.flipY = this.flipY;
    out.generateMipmaps = this.generateMipmaps;
    return out;
  }

  dispose(): void {
    this._disposed = true;
    this._gpuCache = new WeakMap();
  }
}

/** Three.js-compatible procedural raw-pixel `DataTexture` (`new THREE.DataTexture(data, width, height)`). */
export class DataTexture extends Texture {
  readonly isDataTexture = true;

  constructor(
    data: Uint8Array | Uint8ClampedArray | null = null,
    width = 1,
    height = 1,
  ) {
    super(data ? { data, width, height } : null);
    this.flipY = false;
  }

  override clone(): DataTexture {
    const img = this.image as { data: Uint8Array | Uint8ClampedArray; width: number; height: number } | null;
    const out = new DataTexture(img ? img.data : null, img?.width ?? 1, img?.height ?? 1);
    out.colorSpace = this.colorSpace;
    out.flipY = this.flipY;
    out.generateMipmaps = this.generateMipmaps;
    return out;
  }
}

/** Three.js-compatible live 2D `CanvasTexture` (`new THREE.CanvasTexture(canvas)`). */
export class CanvasTexture extends Texture {
  readonly isCanvasTexture = true;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    super(canvas);
    this.colorSpace = SRGBColorSpace;
    this.needsUpdate = true;
  }

  override clone(): CanvasTexture {
    const out = new CanvasTexture(this.image as HTMLCanvasElement | OffscreenCanvas);
    out.colorSpace = this.colorSpace;
    out.flipY = this.flipY;
    out.generateMipmaps = this.generateMipmaps;
    return out;
  }
}

/** Three.js-compatible asynchronous image URL loader (`new THREE.TextureLoader().load(url)`). */
export class TextureLoader {
  path = '';
  crossOrigin = 'anonymous';

  setPath(path: string): this {
    this.path = path;
    return this;
  }

  setCrossOrigin(crossOrigin: string): this {
    this.crossOrigin = crossOrigin;
    return this;
  }

  load(
    url: string,
    onLoad?: (texture: Texture) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ): Texture {
    const texture = new Texture();
    const resolved = this.path ? `${this.path}${url}` : url;
    this.fetchImage(resolved)
      .then((img) => {
        texture.image = img;
        texture.needsUpdate = true;
        onLoad?.(texture);
      })
      .catch((err) => {
        onError?.(err);
      });
    return texture;
  }

  async loadAsync(url: string): Promise<Texture> {
    const resolved = this.path ? `${this.path}${url}` : url;
    const texture = new Texture();
    texture.image = await this.fetchImage(resolved);
    texture.needsUpdate = true;
    return texture;
  }

  private async fetchImage(url: string): Promise<ThreeTextureImage> {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`TextureLoader failed to fetch "${url}" (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(blob, { colorSpaceConversion: 'none' });
    }
    throw new Error('TextureLoader requires createImageBitmap in the current runtime');
  }
}

/** Packs separate Three.js `roughnessMap` (G) and `metalnessMap` (B) raw pixel buffers into glTF ORM layout. */
function packRoughnessMetalnessData(
  roughImg: { data: Uint8Array | Uint8ClampedArray; width: number; height: number },
  metalImg: { data: Uint8Array | Uint8ClampedArray; width: number; height: number },
): { data: Uint8Array; width: number; height: number } | null {
  if (roughImg.width !== metalImg.width || roughImg.height !== metalImg.height) return null;
  const w = roughImg.width;
  const h = roughImg.height;
  const n = w * h;
  const rStride = roughImg.data.byteLength >= n * 4 ? 4 : roughImg.data.byteLength >= n * 3 ? 3 : 0;
  const mStride = metalImg.data.byteLength >= n * 4 ? 4 : metalImg.data.byteLength >= n * 3 ? 3 : 0;
  if (rStride === 0 || mStride === 0) return null;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = 255;
    out[i * 4 + 1] = roughImg.data[i * rStride + 1];
    out[i * 4 + 2] = metalImg.data[i * mStride + 2];
    out[i * 4 + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

export interface MeshStandardMaterialParameters {
  color?: number | string | Color;
  metalness?: number;
  roughness?: number;
  emissive?: number | string | Color;
  emissiveIntensity?: number;
  opacity?: number;
  transparent?: boolean;
  alphaTest?: number;
  alphaMode?: AlphaModeInput;
  side?: number;
  flatShading?: boolean;
  normalScale?: Vector2 | number | [number, number];
  map?: Texture | null;
  normalMap?: Texture | null;
  roughnessMap?: Texture | null;
  metalnessMap?: Texture | null;
  aoMap?: Texture | null;
  aoMapIntensity?: number;
  emissiveMap?: Texture | null;
}

export class MeshStandardMaterial {
  readonly color: Color;
  metalness: number;
  roughness: number;
  readonly emissive: Color;
  emissiveIntensity: number;
  opacity: number;
  transparent: boolean;
  alphaTest: number;
  alphaMode?: AlphaModeInput;
  side: number;
  flatShading: boolean;
  readonly normalScale: Vector2;
  map: Texture | null;
  normalMap: Texture | null;
  roughnessMap: Texture | null;
  metalnessMap: Texture | null;
  aoMap: Texture | null;
  aoMapIntensity: number;
  emissiveMap: Texture | null;
  needsUpdate = false;
  /** @internal */
  _baryMatIds = new WeakMap<BaryEngine, number>();
  /** @internal Quantized RGB tint cache so 10k colored instances reuse GPU material slots. */
  _tintedMatIds = new WeakMap<BaryEngine, Map<string, { id: number; color: Color }>>();
  /** @internal Cached resolved texture binding (signature -> groupId + texFlags) per engine. */
  _texBindingCache = new WeakMap<BaryEngine, { sig: string; textureGroupId: number; texFlags: number }>();
  private _disposed = false;

  constructor(params: MeshStandardMaterialParameters = {}) {
    this.color = new Color(params.color ?? 0xffffff);
    this.metalness = params.metalness ?? 0.0;
    this.roughness = params.roughness ?? 1.0;
    this.emissive = new Color(params.emissive ?? 0x000000);
    this.emissiveIntensity = params.emissiveIntensity ?? 1.0;
    this.opacity = params.opacity ?? 1.0;
    this.transparent = params.transparent ?? false;
    this.alphaTest = params.alphaTest ?? 0.0;
    this.alphaMode = params.alphaMode;
    this.side = params.side ?? FrontSide;
    this.flatShading = params.flatShading ?? false;
    this.map = params.map ?? null;
    this.normalMap = params.normalMap ?? null;
    this.roughnessMap = params.roughnessMap ?? null;
    this.metalnessMap = params.metalnessMap ?? null;
    this.aoMap = params.aoMap ?? null;
    this.aoMapIntensity = params.aoMapIntensity ?? 1.0;
    this.emissiveMap = params.emissiveMap ?? null;
    if (params.normalScale instanceof Vector2) {
      this.normalScale = params.normalScale.clone();
    } else if (typeof params.normalScale === 'number' && Number.isFinite(params.normalScale)) {
      this.normalScale = new Vector2(params.normalScale, params.normalScale);
    } else if (Array.isArray(params.normalScale) && params.normalScale.length >= 2) {
      this.normalScale = new Vector2(params.normalScale[0], params.normalScale[1]);
    } else {
      this.normalScale = new Vector2(1, 1);
    }
  }

  get disposed(): boolean {
    return this._disposed;
  }

  /** Computes the Bary PBR descriptor corresponding to this Three.js material. */
  toBaryDescriptor(tintColor?: Color) {
    const c = tintColor ? tintColor.toLinearTuple() : this.color.toLinearTuple();
    const e = this.emissive.toLinearTuple();
    const resolvedAlphaMode = this._resolveAlphaMode();
    const alpha = resolvedAlphaMode === ALPHA_BLEND ? this._resolveOpacity() : 1.0;
    return {
      baseColor: [c[0], c[1], c[2], alpha] as [number, number, number, number],
      metallic: this.metalness,
      roughness: Math.max(0.04, this.roughness),
      emissive: [
        e[0] * this.emissiveIntensity,
        e[1] * this.emissiveIntensity,
        e[2] * this.emissiveIntensity,
      ] as [number, number, number],
      alphaMode: resolvedAlphaMode,
      alphaCutoff: this.alphaTest > 0 ? this.alphaTest : 0.5,
      doubleSided: this.side === DoubleSide,
      normalScale: (Math.abs(this.normalScale.x) + Math.abs(this.normalScale.y)) * 0.5,
      aoStrength: Math.max(0, Math.min(1, Number.isFinite(this.aoMapIntensity) ? this.aoMapIntensity : 1.0)),
    };
  }

  /** @internal Uploads attached Three.js PBR textures into `engine.renderer.textures` if present. */
  private _resolveTextureBinding(engine: BaryEngine): { textureGroupId: number; texFlags: number } | null {
    const texMgr = (engine.renderer as { textures?: TextureManager } | undefined)?.textures;
    if (!texMgr || typeof texMgr.registerTextureGroup !== 'function') return null;
    if (!this.map && !this.normalMap && !this.roughnessMap && !this.metalnessMap && !this.aoMap && !this.emissiveMap) {
      return { textureGroupId: 0, texFlags: 0 };
    }
    const sig = [
      this.map ? `m:${this.map.version}` : '-',
      this.normalMap ? `n:${this.normalMap.version}` : '-',
      this.roughnessMap ? `r:${this.roughnessMap.version}` : '-',
      this.metalnessMap ? `k:${this.metalnessMap.version}` : '-',
      this.aoMap ? `a:${this.aoMap.version}` : '-',
      this.emissiveMap ? `e:${this.emissiveMap.version}` : '-',
    ].join('|');
    const prev = this._texBindingCache.get(engine);
    if (prev && prev.sig === sig) {
      return { textureGroupId: prev.textureGroupId, texFlags: prev.texFlags };
    }

    let texFlags = 0;
    const baseColor = this.map?._upload(texMgr, 'baseColor');
    if (baseColor) texFlags |= MAT_TEX_BASE_COLOR;
    const normal = this.normalMap?._upload(texMgr, 'normal');
    if (normal) texFlags |= MAT_TEX_NORMAL;

    let metallicRoughness: GPUTexture | undefined;
    if (this.roughnessMap && this.metalnessMap && this.roughnessMap !== this.metalnessMap) {
      const rImg = this.roughnessMap.image;
      const mImg = this.metalnessMap.image;
      if (
        rImg &&
        mImg &&
        'data' in rImg &&
        'data' in mImg &&
        (rImg.data instanceof Uint8Array || rImg.data instanceof Uint8ClampedArray) &&
        (mImg.data instanceof Uint8Array || mImg.data instanceof Uint8ClampedArray) &&
        typeof texMgr.createTextureFromData === 'function'
      ) {
        const packed = packRoughnessMetalnessData(rImg, mImg);
        if (packed) {
          metallicRoughness = texMgr.createTextureFromData(
            packed.data,
            packed.width,
            packed.height,
            'metallicRoughness',
          );
        }
      }
      if (!metallicRoughness) {
        metallicRoughness = this.roughnessMap._upload(texMgr, 'metallicRoughness');
      }
    } else if (this.roughnessMap) {
      metallicRoughness = this.roughnessMap._upload(texMgr, 'metallicRoughness');
    } else if (this.metalnessMap) {
      metallicRoughness = this.metalnessMap._upload(texMgr, 'metallicRoughness');
    }
    if (metallicRoughness) texFlags |= MAT_TEX_METALLIC_ROUGHNESS;

    const occlusion = this.aoMap?._upload(texMgr, 'occlusion');
    if (occlusion) texFlags |= MAT_TEX_OCCLUSION;
    const emissive = this.emissiveMap?._upload(texMgr, 'emissive');
    if (emissive) texFlags |= MAT_TEX_EMISSIVE;

    const textureGroupId =
      texFlags !== 0
        ? texMgr.registerTextureGroup({ baseColor, normal, metallicRoughness, occlusion, emissive })
        : 0;
    this._texBindingCache.set(engine, { sig, textureGroupId, texFlags });
    return { textureGroupId, texFlags };
  }

  private _hasDirtyTexture(engine: BaryEngine): boolean {
    if (!this.map && !this.normalMap && !this.roughnessMap && !this.metalnessMap && !this.aoMap && !this.emissiveMap) {
      return false;
    }
    const prev = this._texBindingCache.get(engine);
    if (!prev) return true;
    const sig = [
      this.map ? `m:${this.map.version}` : '-',
      this.normalMap ? `n:${this.normalMap.version}` : '-',
      this.roughnessMap ? `r:${this.roughnessMap.version}` : '-',
      this.metalnessMap ? `k:${this.metalnessMap.version}` : '-',
      this.aoMap ? `a:${this.aoMap.version}` : '-',
      this.emissiveMap ? `e:${this.emissiveMap.version}` : '-',
    ].join('|');
    return prev.sig !== sig;
  }

  private _descriptorWithTextures(engine: BaryEngine, tintColor?: Color) {
    const desc = this.toBaryDescriptor(tintColor);
    const texBinding = this._resolveTextureBinding(engine);
    return texBinding ? { ...desc, ...texBinding } : desc;
  }

  protected _resolveAlphaMode(): number {
    if (this.alphaMode !== undefined) return normalizeAlphaMode(this.alphaMode);
    if (this.transparent) return ALPHA_BLEND;
    if (this.alphaTest > 0) return ALPHA_MASK;
    return ALPHA_OPAQUE;
  }

  protected _resolveOpacity(): number {
    return this.opacity;
  }

  /** @internal */
  _ensureRegistered(engine: BaryEngine): number {
    let id = this._baryMatIds.get(engine);
    if (id !== undefined) return id;
    id = engine.scene.registerMaterial(this._descriptorWithTextures(engine));
    this._baryMatIds.set(engine, id);
    return id;
  }

  /** @internal Registers or reuses a palette-deduplicated tinted GPU material slot for `InstancedMesh`. */
  _ensureTintedRegistered(engine: BaryEngine, tintColor: Color): number {
    let cache = this._tintedMatIds.get(engine);
    if (!cache) {
      cache = new Map();
      this._tintedMatIds.set(engine, cache);
    }
    const r = Math.max(0, Math.min(255, Math.round(tintColor.r * 255)));
    const g = Math.max(0, Math.min(255, Math.round(tintColor.g * 255)));
    const b = Math.max(0, Math.min(255, Math.round(tintColor.b * 255)));
    const key = `${r},${g},${b}`;
    const existing = cache.get(key);
    if (existing !== undefined) return existing.id;
    const saved = tintColor.clone();
    const id = engine.scene.registerMaterial(this._descriptorWithTextures(engine, saved));
    cache.set(key, { id, color: saved });
    return id;
  }

  /** @internal Flushes live property or texture mutations (`needsUpdate = true`) into the GPU material table. */
  _flushUpdate(engine: BaryEngine): void {
    if (!this.needsUpdate && !this._hasDirtyTexture(engine)) return;
    this.needsUpdate = false;
    const baseId = this._baryMatIds.get(engine);
    if (baseId !== undefined && typeof engine.scene.updateMaterial === 'function') {
      engine.scene.updateMaterial(baseId, this._descriptorWithTextures(engine));
    }
    const cache = this._tintedMatIds.get(engine);
    if (cache && typeof engine.scene.updateMaterial === 'function') {
      for (const entry of cache.values()) {
        engine.scene.updateMaterial(entry.id, this._descriptorWithTextures(engine, entry.color));
      }
    }
  }

  copy(source: MeshStandardMaterial): this {
    this.color.copy(source.color);
    this.metalness = source.metalness;
    this.roughness = source.roughness;
    this.emissive.copy(source.emissive);
    this.emissiveIntensity = source.emissiveIntensity;
    this.opacity = source.opacity;
    this.transparent = source.transparent;
    this.alphaTest = source.alphaTest;
    this.alphaMode = source.alphaMode;
    this.side = source.side;
    this.flatShading = source.flatShading;
    this.normalScale.copy(source.normalScale);
    this.map = source.map;
    this.normalMap = source.normalMap;
    this.roughnessMap = source.roughnessMap;
    this.metalnessMap = source.metalnessMap;
    this.aoMap = source.aoMap;
    this.aoMapIntensity = source.aoMapIntensity;
    this.emissiveMap = source.emissiveMap;
    this.needsUpdate = true;
    return this;
  }

  clone(): MeshStandardMaterial {
    return new MeshStandardMaterial().copy(this);
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._baryMatIds = new WeakMap<BaryEngine, number>();
    this._tintedMatIds = new WeakMap<BaryEngine, Map<string, { id: number; color: Color }>>();
    this._texBindingCache = new WeakMap();
  }
}

export interface MeshPhysicalMaterialParameters extends MeshStandardMaterialParameters {
  transmission?: number;
  ior?: number;
  thickness?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  sheen?: number;
  sheenColor?: number | string | Color;
  sheenRoughness?: number;
  specularIntensity?: number;
  specularColor?: number | string | Color;
  iridescence?: number;
  iridescenceIOR?: number;
  iridescenceThicknessRange?: [number, number];
  anisotropy?: number;
  anisotropyRotation?: number;
  attenuationDistance?: number;
  attenuationColor?: number | string | Color;
  dispersion?: number;
  /** Real-time wrap-diffuse & backlit subsurface scattering weight (`0..1`, default `0`). */
  subsurface?: number;
  /** Subsurface scatter tint color (default `0xffe0c7`). */
  subsurfaceColor?: number | string | Color;
  /** RGB mean-free-path scatter radius `[R, G, B]` (default `[1.0, 0.35, 0.18]`). */
  subsurfaceRadius?: Vec3Tuple;
}

export class MeshPhysicalMaterial extends MeshStandardMaterial {
  transmission: number;
  ior: number;
  thickness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  sheen: number;
  readonly sheenColor: Color;
  sheenRoughness: number;
  specularIntensity: number;
  readonly specularColor: Color;
  iridescence: number;
  iridescenceIOR: number;
  iridescenceThicknessRange: [number, number];
  anisotropy: number;
  anisotropyRotation: number;
  attenuationDistance: number;
  readonly attenuationColor: Color;
  dispersion: number;
  subsurface: number;
  readonly subsurfaceColor: Color;
  subsurfaceRadius: Vec3Tuple;

  constructor(params: MeshPhysicalMaterialParameters = {}) {
    super(params);
    this.transmission = Math.max(0, Math.min(1, params.transmission ?? 0.0));
    this.ior = Math.max(1.0, params.ior ?? 1.5);
    this.thickness = Math.max(0, params.thickness ?? 0.0);
    this.clearcoat = Math.max(0, Math.min(1, params.clearcoat ?? 0.0));
    this.clearcoatRoughness = Math.max(0, Math.min(1, params.clearcoatRoughness ?? 0.0));
    this.sheen = Math.max(0, Math.min(1, params.sheen ?? 0.0));
    this.sheenColor = new Color(params.sheenColor ?? 0x000000);
    this.sheenRoughness = Math.max(0, Math.min(1, params.sheenRoughness ?? 1.0));
    this.specularIntensity = Math.max(0, Math.min(1, params.specularIntensity ?? 1.0));
    this.specularColor = new Color(params.specularColor ?? 0xffffff);
    this.iridescence = Math.max(0, Math.min(1, params.iridescence ?? 0.0));
    this.iridescenceIOR = Math.max(1.0, Math.min(3.0, params.iridescenceIOR ?? 1.3));
    this.iridescenceThicknessRange = params.iridescenceThicknessRange
      ? [params.iridescenceThicknessRange[0], params.iridescenceThicknessRange[1]]
      : [100, 400];
    this.anisotropy = Math.max(0, Math.min(1, params.anisotropy ?? 0.0));
    this.anisotropyRotation = Number.isFinite(params.anisotropyRotation) ? params.anisotropyRotation! : 0.0;
    this.attenuationDistance = params.attenuationDistance ?? Infinity;
    this.attenuationColor = new Color(params.attenuationColor ?? 0xffffff);
    this.dispersion = Number.isFinite(params.dispersion) ? Math.max(0, Math.min(20, params.dispersion!)) : 0.0;
    this.subsurface = Number.isFinite(params.subsurface) ? Math.max(0, Math.min(1, params.subsurface!)) : 0.0;
    this.subsurfaceColor = params.subsurfaceColor !== undefined
      ? new Color(params.subsurfaceColor)
      : new Color().setRGB(1.0, 0.88, 0.78);
    this.subsurfaceRadius = params.subsurfaceRadius
      ? [
          Math.max(0, params.subsurfaceRadius[0]),
          Math.max(0, params.subsurfaceRadius[1]),
          Math.max(0, params.subsurfaceRadius[2]),
        ]
      : [1.0, 0.35, 0.18];
  }

  protected override _resolveAlphaMode(): number {
    if (this.alphaMode !== undefined) return normalizeAlphaMode(this.alphaMode);
    if (this.transparent || this.transmission > 0) return ALPHA_BLEND;
    if (this.alphaTest > 0) return ALPHA_MASK;
    return ALPHA_OPAQUE;
  }

  protected override _resolveOpacity(): number {
    if (this.transmission > 0 && !this.transparent) {
      return Math.max(0.08, 1.0 - this.transmission * 0.85);
    }
    return this.opacity;
  }

  override toBaryDescriptor(tintColor?: Color) {
    const s = this.sheen;
    const sc = this.sheenColor.toLinearTuple();
    const sp = this.specularColor.toLinearTuple();
    const ac = this.attenuationColor.toLinearTuple();
    return {
      ...super.toBaryDescriptor(tintColor),
      ior: this.ior,
      clearcoat: this.clearcoat,
      clearcoatRoughness: this.clearcoatRoughness,
      sheenColor: s > 0
        ? ([sc[0] * s, sc[1] * s, sc[2] * s] as [number, number, number])
        : ([0, 0, 0] as [number, number, number]),
      sheenRoughness: this.sheenRoughness,
      specularFactor: this.specularIntensity,
      specularColor: sp,
      iridescence: this.iridescence,
      iridescenceIor: this.iridescenceIOR,
      iridescenceThickness: this.iridescenceThicknessRange[1],
      anisotropy: this.anisotropy,
      anisotropyRotation: this.anisotropyRotation,
      transmission: this.transmission,
      thicknessFactor: this.thickness,
      attenuationDistance: this.attenuationDistance,
      attenuationColor: ac,
      dispersion: this.dispersion,
      subsurface: this.subsurface,
      subsurfaceColor: this.subsurfaceColor.toLinearTuple(),
      subsurfaceRadius: [
        this.subsurfaceRadius[0],
        this.subsurfaceRadius[1],
        this.subsurfaceRadius[2],
      ] as Vec3Tuple,
    };
  }
  override copy(source: MeshStandardMaterial): this {
    super.copy(source);
    if (source instanceof MeshPhysicalMaterial) {
      this.transmission = source.transmission;
      this.ior = source.ior;
      this.thickness = source.thickness;
      this.clearcoat = source.clearcoat;
      this.clearcoatRoughness = source.clearcoatRoughness;
      this.sheen = source.sheen;
      this.sheenColor.copy(source.sheenColor);
      this.sheenRoughness = source.sheenRoughness;
      this.specularIntensity = source.specularIntensity;
      this.specularColor.copy(source.specularColor);
      this.iridescence = source.iridescence;
      this.iridescenceIOR = source.iridescenceIOR;
      this.iridescenceThicknessRange = [
        source.iridescenceThicknessRange[0],
        source.iridescenceThicknessRange[1],
      ];
      this.anisotropy = source.anisotropy;
      this.anisotropyRotation = source.anisotropyRotation;
      this.attenuationDistance = source.attenuationDistance;
      this.attenuationColor.copy(source.attenuationColor);
      this.dispersion = source.dispersion;
      this.subsurface = source.subsurface;
      this.subsurfaceColor.copy(source.subsurfaceColor);
      this.subsurfaceRadius = [
        source.subsurfaceRadius[0],
        source.subsurfaceRadius[1],
        source.subsurfaceRadius[2],
      ];
    }
    return this;
  }

  override clone(): MeshPhysicalMaterial {
    return new MeshPhysicalMaterial().copy(this);
  }
}

export interface MeshBasicMaterialParameters {
  color?: number | string | Color;
  opacity?: number;
  transparent?: boolean;
  alphaTest?: number;
  alphaMode?: AlphaModeInput;
  side?: number;
  map?: Texture | null;
}

/** Unlit constant-color material mapped directly to `KHR_materials_unlit` (`unlit: true`). */
export class MeshBasicMaterial extends MeshStandardMaterial {
  constructor(params: MeshBasicMaterialParameters = {}) {
    super({
      color: params.color,
      metalness: 0.0,
      roughness: 1.0,
      opacity: params.opacity,
      transparent: params.transparent,
      alphaTest: params.alphaTest,
      alphaMode: params.alphaMode,
      side: params.side,
      map: params.map,
    });
  }

  override toBaryDescriptor(tintColor?: Color) {
    return {
      ...super.toBaryDescriptor(tintColor),
      unlit: true,
    };
  }

  override clone(): MeshBasicMaterial {
    return new MeshBasicMaterial().copy(this) as MeshBasicMaterial;
  }
}

/** Drop-in matte diffuse material mapped to non-metallic PBR (`metalness: 0`, `roughness: 0.92`). */
export class MeshLambertMaterial extends MeshStandardMaterial {
  constructor(params: MeshStandardMaterialParameters = {}) {
    super({
      ...params,
      metalness: 0.0,
      roughness: params.roughness ?? 0.92,
    });
  }

  override clone(): MeshLambertMaterial {
    return new MeshLambertMaterial().copy(this) as MeshLambertMaterial;
  }
}

export interface MeshPhongMaterialParameters extends MeshStandardMaterialParameters {
  shininess?: number;
  specular?: number | string | Color;
}

/** Drop-in specular Blinn-Phong material mapped cleanly to GGX PBR via `shininess -> roughness`. */
export class MeshPhongMaterial extends MeshStandardMaterial {
  shininess: number;

  constructor(params: MeshPhongMaterialParameters = {}) {
    const shininess = params.shininess ?? 30;
    const derivedRoughness = params.roughness ?? MathUtils.clamp(1 - Math.sqrt(Math.max(0, shininess) / 256), 0.08, 0.92);
    super({
      ...params,
      metalness: params.metalness ?? 0.05,
      roughness: derivedRoughness,
    });
    this.shininess = shininess;
  }

  override clone(): MeshPhongMaterial {
    const out = new MeshPhongMaterial({ shininess: this.shininess });
    out.copy(this);
    return out;
  }
}

export class Object3D {
  readonly position = new Vector3(0, 0, 0);
  readonly rotation = new Euler(0, 0, 0);
  readonly quaternion = new Quaternion(0, 0, 0, 1);
  readonly scale = new Vector3(1, 1, 1);
  readonly up = new Vector3(0, 1, 0);
  readonly matrix = new Matrix4();
  readonly matrixWorld = new Matrix4();
  readonly children: Object3D[] = [];
  parent: Object3D | null = null;
  private _visible = true;
  private _castShadow = true;
  receiveShadow = true;
  name = '';
  userData: Record<string, unknown> = {};

  /** @internal */
  _dirtyTransform = true;
  /** @internal */
  _dirtyFlags = false;
  /** @internal */
  _entityHandle: EntityHandle | null = null;
  /** @internal */
  _boundEngine: BaryEngine | null = null;
  /** @internal */
  _disposed = false;

  get visible(): boolean {
    return this._visible;
  }

  set visible(v: boolean) {
    const b = Boolean(v);
    if (b !== this._visible) {
      this._visible = b;
      this._dirtyFlags = true;
    }
  }

  get castShadow(): boolean {
    return this._castShadow;
  }

  set castShadow(v: boolean) {
    const b = Boolean(v);
    if (b !== this._castShadow) {
      this._castShadow = b;
      this._dirtyFlags = true;
    }
  }

  constructor() {
    const mark = () => { this._dirtyTransform = true; };
    this.position._onChange = mark;
    this.scale._onChange = mark;
    this.rotation._onChange = () => {
      const q = quatFromEulerYXZ(this.rotation.y, this.rotation.x, this.rotation.z);
      this.quaternion._setSilent(q[0], q[1], q[2], q[3]);
      this._dirtyTransform = true;
    };
    this.quaternion._onChange = mark;
  }

  add(...objects: Object3D[]): this {
    for (const obj of objects) {
      if (obj === this) continue;
      if (obj.parent) {
        const idx = obj.parent.children.indexOf(obj);
        if (idx >= 0) obj.parent.children.splice(idx, 1);
      }
      obj.parent = this;
      this.children.push(obj);
      obj._dirtyTransform = true;
    }
    return this;
  }

  remove(...objects: Object3D[]): this {
    for (const obj of objects) {
      const idx = this.children.indexOf(obj);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        obj.parent = null;
        obj._detachSubtree();
      }
    }
    return this;
  }

  removeFromParent(): this {
    if (this.parent !== null) {
      this.parent.remove(this);
    }
    return this;
  }

  clear(): this {
    for (let i = 0; i < this.children.length; i++) {
      const child = this.children[i];
      child.parent = null;
      child._detachSubtree();
    }
    this.children.length = 0;
    return this;
  }

  /** Reparents `object` as a child of this node while preserving its world-space transform. */
  attach(object: Object3D): this {
    if (object === this) return this;
    this.updateWorldMatrix(true, false);
    object.updateWorldMatrix(true, false);
    const localMat = this.matrixWorld.clone().invert().multiply(object.matrixWorld);
    if (object.parent) {
      const idx = object.parent.children.indexOf(object);
      if (idx >= 0) object.parent.children.splice(idx, 1);
    }
    localMat.decompose(object.position, object.quaternion, object.scale);
    object._dirtyTransform = true;
    object.parent = this;
    this.children.push(object);
    object.updateWorldMatrix(false, true);
    return this;
  }

  traverse(callback: (object: Object3D) => void): void {
    callback(this);
    for (let i = 0; i < this.children.length; i++) {
      this.children[i].traverse(callback);
    }
  }

  traverseVisible(callback: (object: Object3D) => void): void {
    if (!this._visible) return;
    callback(this);
    for (let i = 0; i < this.children.length; i++) {
      this.children[i].traverseVisible(callback);
    }
  }

  traverseAncestors(callback: (object: Object3D) => void): void {
    const parent = this.parent;
    if (parent !== null) {
      callback(parent);
      parent.traverseAncestors(callback);
    }
  }

  getObjectByName(name: string): Object3D | undefined {
    return this.getObjectByProperty('name', name);
  }

  getObjectByProperty(name: string, value: unknown): Object3D | undefined {
    if ((this as unknown as Record<string, unknown>)[name] === value) return this;
    for (let i = 0; i < this.children.length; i++) {
      const found = this.children[i].getObjectByProperty(name, value);
      if (found) return found;
    }
    return undefined;
  }

  rotateOnAxis(axis: Vector3, angle: number): this {
    const q = new Quaternion().setFromAxisAngle(axis, angle);
    this.quaternion.multiply(q).normalize();
    this._dirtyTransform = true;
    return this;
  }

  rotateX(angle: number): this {
    return this.rotateOnAxis(new Vector3(1, 0, 0), angle);
  }

  rotateY(angle: number): this {
    return this.rotateOnAxis(new Vector3(0, 1, 0), angle);
  }

  rotateZ(angle: number): this {
    return this.rotateOnAxis(new Vector3(0, 0, 1), angle);
  }

  translateOnAxis(axis: Vector3, distance: number): this {
    const delta = axis.clone().applyQuaternion(this.quaternion).multiplyScalar(distance);
    this.position.add(delta);
    this._dirtyTransform = true;
    return this;
  }

  translateX(distance: number): this {
    return this.translateOnAxis(new Vector3(1, 0, 0), distance);
  }

  translateY(distance: number): this {
    return this.translateOnAxis(new Vector3(0, 1, 0), distance);
  }

  translateZ(distance: number): this {
    return this.translateOnAxis(new Vector3(0, 0, 1), distance);
  }

  copy(source: Object3D, recursive = true): this {
    this.name = source.name;
    this.up.copy(source.up);
    this.position.copy(source.position);
    this.rotation.copy(source.rotation);
    this.quaternion.copy(source.quaternion);
    this.scale.copy(source.scale);
    this.matrix.copy(source.matrix);
    this.matrixWorld.copy(source.matrixWorld);
    this.visible = source.visible;
    this.castShadow = source.castShadow;
    this.receiveShadow = source.receiveShadow;
    this.userData = { ...source.userData };
    this._dirtyTransform = true;
    if (recursive) {
      for (let i = 0; i < source.children.length; i++) {
        this.add(source.children[i].clone(true));
      }
    }
    return this;
  }

  clone(recursive = true): Object3D {
    return new Object3D().copy(this, recursive);
  }

  updateMatrix(): void {
    this.matrix.compose(this.position, this.quaternion, this.scale);
  }

  updateMatrixWorld(force = false): void {
    this.updateMatrix();
    if (this.parent === null) {
      this.matrixWorld.copy(this.matrix);
    } else {
      this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    }
    for (let i = 0; i < this.children.length; i++) {
      this.children[i].updateMatrixWorld(force);
    }
  }

  updateWorldMatrix(updateParents = false, updateChildren = false): void {
    if (updateParents && this.parent !== null) {
      this.parent.updateWorldMatrix(true, false);
    }
    this.updateMatrix();
    if (this.parent === null) {
      this.matrixWorld.copy(this.matrix);
    } else {
      this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    }
    if (updateChildren) {
      for (let i = 0; i < this.children.length; i++) {
        this.children[i].updateWorldMatrix(false, true);
      }
    }
  }

  getWorldPosition(target: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    return target.setFromMatrixPosition(this.matrixWorld);
  }

  getWorldQuaternion(target: Quaternion): Quaternion {
    this.updateWorldMatrix(true, false);
    const p = new Vector3();
    const s = new Vector3();
    this.matrixWorld.decompose(p, target, s);
    return target;
  }

  getWorldScale(target: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    const p = new Vector3();
    const q = new Quaternion();
    this.matrixWorld.decompose(p, q, target);
    return target;
  }

  /** Returns the world-space forward direction (`+Z` for general `Object3D`, `-Z` for cameras). */
  getWorldDirection(target: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    const e = this.matrixWorld.elements;
    return target.set(e[8], e[9], e[10]).normalize();
  }

  localToWorld(vector: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    return vector.applyMatrix4(this.matrixWorld);
  }

  worldToLocal(vector: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    const inv = this.matrixWorld.clone().invert();
    return vector.applyMatrix4(inv);
  }

  /** Orients this `Object3D` so its local `+Z` axis points toward the world-space target point. */
  lookAt(x: number | Vector3, y = 0, z = 0): void {
    const tx = x instanceof Vector3 ? x.x : x;
    const ty = x instanceof Vector3 ? x.y : y;
    const tz = x instanceof Vector3 ? x.z : z;
    this.updateWorldMatrix(true, false);
    const eye = new Vector3().setFromMatrixPosition(this.matrixWorld);
    const zAxis = new Vector3(tx - eye.x, ty - eye.y, tz - eye.z);
    if (zAxis.lengthSq() < 1e-12) {
      zAxis.set(0, 0, 1);
    } else {
      zAxis.normalize();
    }
    const up = this.up.clone().normalize();
    let xAxis = new Vector3().crossVectors(up, zAxis);
    if (xAxis.lengthSq() < 1e-10) {
      const altUp = Math.abs(zAxis.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
      xAxis = new Vector3().crossVectors(altUp, zAxis);
    }
    xAxis.normalize();
    const yAxis = new Vector3().crossVectors(zAxis, xAxis).normalize();
    const rotMat = new Matrix4().set(
      xAxis.x, yAxis.x, zAxis.x, 0,
      xAxis.y, yAxis.y, zAxis.y, 0,
      xAxis.z, yAxis.z, zAxis.z, 0,
      0, 0, 0, 1,
    );
    const worldQ = new Quaternion().setFromRotationMatrix(rotMat);
    if (this.parent) {
      const parentQ = this.parent.getWorldQuaternion(new Quaternion());
      this.quaternion.copy(parentQ.invert().multiply(worldQ)).normalize();
    } else {
      this.quaternion.copy(worldQ).normalize();
    }
    this._dirtyTransform = true;
  }

  /** @internal */
  _detachFromEngine(): void {
    if (this._entityHandle) {
      if (typeof this._entityHandle.destroy === 'function') {
        this._entityHandle.destroy();
      }
      this._entityHandle = null;
    }
    this._boundEngine = null;
  }

  /** @internal */
  _detachSubtree(): void {
    this.traverse((node) => node._detachFromEngine());
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._detachFromEngine();
  }
}

export class Group extends Object3D {
  override clone(recursive = true): Group {
    return new Group().copy(this, recursive);
  }
}

export class Mesh extends Object3D {
  geometry: BufferGeometry;
  material: MeshStandardMaterial;

  constructor(geometry: BufferGeometry, material?: MeshStandardMaterial) {
    super();
    this.geometry = geometry;
    this.material = material ?? new MeshStandardMaterial();
  }

  override clone(recursive = true): Mesh {
    return new Mesh(this.geometry, this.material).copy(this, recursive);
  }
}

export interface InstancedBufferAttributeLike {
  readonly array: Float32Array;
  readonly itemSize: number;
  readonly count: number;
  needsUpdate: boolean;
}

export class InstancedMesh extends Mesh {
  count: number;
  readonly maxCount: number;
  readonly instanceMatrix: InstancedBufferAttributeLike;
  instanceColor: InstancedBufferAttributeLike | null = null;

  /** @internal */
  _instanceHandles: EntityHandle[] = [];

  constructor(geometry: BufferGeometry, material: MeshStandardMaterial | undefined, count: number) {
    super(geometry, material);
    const safeCount = Math.max(0, Math.floor(count));
    this.count = safeCount;
    this.maxCount = safeCount;
    const matArray = new Float32Array(safeCount * 16);
    for (let i = 0; i < safeCount; i++) {
      const o = i * 16;
      matArray[o] = 1;
      matArray[o + 5] = 1;
      matArray[o + 10] = 1;
      matArray[o + 15] = 1;
    }
    this.instanceMatrix = {
      array: matArray,
      itemSize: 16,
      count: safeCount,
      needsUpdate: true,
    };
  }

  setMatrixAt(index: number, matrix: Matrix4): void {
    if (index < 0 || index >= this.maxCount) return;
    this.instanceMatrix.array.set(matrix.elements, index * 16);
    this.instanceMatrix.needsUpdate = true;
  }

  getMatrixAt(index: number, matrix: Matrix4): void {
    if (index < 0 || index >= this.maxCount) return;
    const o = index * 16;
    matrix.elements.set(this.instanceMatrix.array.subarray(o, o + 16));
  }

  setColorAt(index: number, color: Color): void {
    if (index < 0 || index >= this.maxCount) return;
    if (!this.instanceColor) {
      const arr = new Float32Array(this.maxCount * 3);
      arr.fill(1);
      this.instanceColor = {
        array: arr,
        itemSize: 3,
        count: this.maxCount,
        needsUpdate: true,
      };
    }
    const o = index * 3;
    this.instanceColor.array[o] = color.r;
    this.instanceColor.array[o + 1] = color.g;
    this.instanceColor.array[o + 2] = color.b;
    this.instanceColor.needsUpdate = true;
  }

  getColorAt(index: number, color: Color): void {
    if (index < 0 || index >= this.maxCount) return;
    if (!this.instanceColor) {
      color.copy(this.material.color);
      return;
    }
    const o = index * 3;
    color.setRGB(
      this.instanceColor.array[o],
      this.instanceColor.array[o + 1],
      this.instanceColor.array[o + 2],
    );
  }

  /** @internal */
  override _detachFromEngine(): void {
    for (let i = 0; i < this._instanceHandles.length; i++) {
      this._instanceHandles[i].destroy();
    }
    this._instanceHandles.length = 0;
    super._detachFromEngine();
  }

  override dispose(): void {
    if (this._disposed) return;
    this._detachFromEngine();
    super.dispose();
  }
}

export class DirectionalLight extends Object3D {
  readonly color: Color;
  intensity: number;
  readonly shadow = {
    mapSize: { width: 2048, height: 2048, set(w: number, h: number) { this.width = w; this.height = h; } },
    camera: { left: -50, right: 50, top: 50, bottom: -50, near: 1, far: 200 },
    bias: -0.0014,
    normalBias: 0.025,
    radius: 1.0,
  };

  constructor(color: number | string | Color = 0xffffff, intensity = 1) {
    super();
    this.color = new Color(color);
    this.intensity = intensity;
  }
}

export class HemisphereLight extends Object3D {
  readonly color: Color;
  readonly groundColor: Color;
  intensity: number;

  constructor(
    skyColor: number | string | Color = 0xffffff,
    groundColor: number | string | Color = 0x444444,
    intensity = 1,
  ) {
    super();
    this.color = new Color(skyColor);
    this.groundColor = new Color(groundColor);
    this.intensity = intensity;
  }
}

export class PointLight extends Object3D {
  readonly color: Color;
  intensity: number;
  distance: number;
  decay: number;

  constructor(color: number | string | Color = 0xffffff, intensity = 1, distance = 0, decay = 2) {
    super();
    this.color = new Color(color);
    this.intensity = intensity;
    this.distance = distance;
    this.decay = decay;
  }
}

export class SpotLight extends Object3D {
  readonly color: Color;
  intensity: number;
  distance: number;
  angle: number;
  penumbra: number;
  decay: number;
  readonly target = new Object3D();

  constructor(
    color: number | string | Color = 0xffffff,
    intensity = 1,
    distance = 0,
    angle = Math.PI / 3,
    penumbra = 0,
    decay = 2,
  ) {
    super();
    this.castShadow = false;
    this.color = new Color(color);
    this.intensity = intensity;
    this.distance = distance;
    this.angle = angle;
    this.penumbra = penumbra;
    this.decay = decay;
  }
}

export class RectAreaLight extends Object3D {
  readonly color: Color;
  intensity: number;
  width: number;
  height: number;
  distance: number;
  spreadDeg: number;
  readonly target = new Object3D();

  constructor(
    color: number | string | Color = 0xffffff,
    intensity = 1,
    width = 10,
    height = 10,
  ) {
    super();
    this.color = new Color(color);
    this.intensity = intensity;
    this.width = Math.max(0.02, width);
    this.height = Math.max(0.02, height);
    this.distance = 60;
    this.spreadDeg = 180;
    this.target.position.set(0, 0, -1);
  }

  lookAt(x: number | Vector3, y?: number, z?: number): this {
    if (x instanceof Vector3) {
      this.target.position.copy(x);
    } else {
      this.target.position.set(x, y ?? 0, z ?? 0);
    }
    return this;
  }
}

export class AmbientLight extends HemisphereLight {
  constructor(color: number | string | Color = 0xffffff, intensity = 0.5) {
    super(color, color, intensity);
  }
}

export class Fog {
  readonly isFog = true;
  name = '';
  color: Color;
  near: number;
  far: number;

  constructor(color: number | string | Color = 0xffffff, near = 1, far = 1000) {
    this.color = new Color(color);
    this.near = near;
    this.far = far;
  }

  clone(): Fog {
    return new Fog(this.color.clone(), this.near, this.far);
  }
}

export class FogExp2 {
  readonly isFogExp2 = true;
  name = '';
  color: Color;
  density: number;
  heightFalloff: number;
  baseHeight: number;
  anisotropy: number;

  constructor(
    color: number | string | Color = 0xffffff,
    density = 0.00025,
    heightFalloff = 0,
    baseHeight = 0,
    anisotropy = 0,
  ) {
    this.color = new Color(color);
    this.density = density;
    this.heightFalloff = heightFalloff;
    this.baseHeight = baseHeight;
    this.anisotropy = anisotropy;
  }

  clone(): FogExp2 {
    return new FogExp2(
      this.color.clone(),
      this.density,
      this.heightFalloff,
      this.baseHeight,
      this.anisotropy,
    );
  }
}

export class Scene extends Object3D {
  background: Color | null = new Color(0x0b111b);
  fog: Fog | FogExp2 | null = null;
  backgroundBlurriness?: number;
  backgroundIntensity?: number;
  backgroundRotation?: number | Euler;
  environmentIntensity?: number;
  environmentRotation?: number | Euler;
}

export class PerspectiveCamera extends Object3D {
  fov: number;
  aspect: number;
  near: number;
  far: number;
  shiftX = 0;
  shiftY = 0;
  readonly matrixWorldInverse = new Matrix4();
  readonly projectionMatrix = new Matrix4();
  readonly projectionMatrixInverse = new Matrix4();
  /** @internal */
  readonly _target = new Vector3(0, 0, 0);

  /** @internal */
  _hasExplicitLookAt = false;

  constructor(fov = 50, aspect = 1, near = 0.1, far = 2000) {
    super();
    this.fov = fov;
    this.aspect = aspect;
    this.near = near;
    this.far = far;
    this.updateProjectionMatrix();
  }

  override lookAt(x: number | Vector3, y = 0, z = 0): void {
    this._hasExplicitLookAt = true;
    if (x instanceof Vector3) {
      this._target.copy(x);
    } else {
      this._target.set(x, y, z);
    }
    this.updateMatrixWorld(true);
  }

  override updateMatrixWorld(force = false): void {
    super.updateMatrixWorld(force);
    const { eye, target, up } = resolveCameraWorldPose(this);
    mat4LookAtRH(this.matrixWorldInverse.elements, eye, target, up);
  }

  override getWorldDirection(target: Vector3): Vector3 {
    const pose = resolveCameraWorldPose(this);
    return target
      .set(pose.target[0] - pose.eye[0], pose.target[1] - pose.eye[1], pose.target[2] - pose.eye[2])
      .normalize();
  }

  setLensShift(shiftX: number, shiftY: number): this {
    this.shiftX = Number.isFinite(shiftX) ? Math.max(-2, Math.min(2, shiftX)) : 0;
    this.shiftY = Number.isFinite(shiftY) ? Math.max(-2, Math.min(2, shiftY)) : 0;
    return this;
  }

  view: {
    enabled: boolean;
    fullWidth: number;
    fullHeight: number;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
  } | null = null;
  private _baseFov: number | null = null;

  setViewOffset(
    fullWidth: number,
    fullHeight: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    const fw = Math.max(1, fullWidth);
    const fh = Math.max(1, fullHeight);
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (this._baseFov === null) this._baseFov = this.fov;
    this.view = { enabled: true, fullWidth: fw, fullHeight: fh, offsetX: x, offsetY: y, width: w, height: h };
    const halfRad = (this._baseFov * Math.PI) / 360;
    const subHalfRad = Math.atan(Math.tan(halfRad) * (h / fh));
    this.fov = (subHalfRad * 360) / Math.PI;
    this.aspect = w / h;
    const cx = (x + w * 0.5) / fw - 0.5;
    const cy = 0.5 - (y + h * 0.5) / fh;
    this.shiftX = Math.max(-2, Math.min(2, cx * (fw / w)));
    this.shiftY = Math.max(-2, Math.min(2, cy * (fh / h)));
  }

  clearViewOffset(): void {
    if (this.view) this.view.enabled = false;
    if (this._baseFov !== null) {
      this.fov = this._baseFov;
      this._baseFov = null;
    }
    this.shiftX = 0;
    this.shiftY = 0;
    this.updateProjectionMatrix();
  }

  updateProjectionMatrix(): void {
    mat4PerspectiveWebGPU(
      this.projectionMatrix.elements,
      (this.fov * Math.PI) / 180,
      Math.max(this.aspect, 1e-4),
      this.near,
      this.far,
    );
    applyCameraLensShift(this.projectionMatrix.elements, Math.max(this.aspect, 1e-4), this.shiftX, this.shiftY);
    mat4Invert(this.projectionMatrixInverse.elements, this.projectionMatrix.elements);
  }
}

export class OrthographicCamera extends Object3D {
  left: number;
  right: number;
  top: number;
  bottom: number;
  near: number;
  far: number;
  zoom = 1;
  shiftX = 0;
  shiftY = 0;
  readonly matrixWorldInverse = new Matrix4();
  readonly projectionMatrix = new Matrix4();
  readonly projectionMatrixInverse = new Matrix4();
  /** @internal */
  readonly _target = new Vector3(0, 0, 0);
  /** @internal */
  _hasExplicitLookAt = false;

  constructor(left = -1, right = 1, top = 1, bottom = -1, near = 0.1, far = 2000) {
    super();
    this.left = left;
    this.right = right;
    this.top = top;
    this.bottom = bottom;
    this.near = near;
    this.far = far;
    this.updateProjectionMatrix();
  }

  override lookAt(x: number | Vector3, y = 0, z = 0): void {
    this._hasExplicitLookAt = true;
    if (x instanceof Vector3) {
      this._target.copy(x);
    } else {
      this._target.set(x, y, z);
    }
    this.updateMatrixWorld(true);
  }

  override updateMatrixWorld(force = false): void {
    super.updateMatrixWorld(force);
    const { eye, target, up } = resolveCameraWorldPose(this);
    mat4LookAtRH(this.matrixWorldInverse.elements, eye, target, up);
  }

  override getWorldDirection(target: Vector3): Vector3 {
    const pose = resolveCameraWorldPose(this);
    return target
      .set(pose.target[0] - pose.eye[0], pose.target[1] - pose.eye[1], pose.target[2] - pose.eye[2])
      .normalize();
  }

  setLensShift(shiftX: number, shiftY: number): this {
    this.shiftX = Number.isFinite(shiftX) ? Math.max(-2, Math.min(2, shiftX)) : 0;
    this.shiftY = Number.isFinite(shiftY) ? Math.max(-2, Math.min(2, shiftY)) : 0;
    return this;
  }

  view: {
    enabled: boolean;
    fullWidth: number;
    fullHeight: number;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
  } | null = null;
  private _baseZoom: number | null = null;

  setViewOffset(
    fullWidth: number,
    fullHeight: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    const fw = Math.max(1, fullWidth);
    const fh = Math.max(1, fullHeight);
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (this._baseZoom === null) this._baseZoom = this.zoom;
    this.view = { enabled: true, fullWidth: fw, fullHeight: fh, offsetX: x, offsetY: y, width: w, height: h };
    this.zoom = this._baseZoom * (fh / h);
    const cx = (x + w * 0.5) / fw - 0.5;
    const cy = 0.5 - (y + h * 0.5) / fh;
    this.shiftX = Math.max(-2, Math.min(2, cx * (fw / w)));
    this.shiftY = Math.max(-2, Math.min(2, cy * (fh / h)));
  }

  clearViewOffset(): void {
    if (this.view) this.view.enabled = false;
    if (this._baseZoom !== null) {
      this.zoom = this._baseZoom;
      this._baseZoom = null;
    }
    this.shiftX = 0;
    this.shiftY = 0;
    this.updateProjectionMatrix();
  }

  updateProjectionMatrix(): void {
    const z = Math.max(this.zoom, 1e-4);
    const cx = (this.right + this.left) * 0.5;
    const cy = (this.top + this.bottom) * 0.5;
    const hw = ((this.right - this.left) * 0.5) / z;
    const hh = ((this.top - this.bottom) * 0.5) / z;
    mat4OrthoWebGPU(this.projectionMatrix.elements, cx - hw, cx + hw, cy - hh, cy + hh, this.near, this.far);
    const asp = Math.abs(hw / Math.max(Math.abs(hh), 1e-4));
    if (Math.abs(this.shiftX) > 1e-6 || Math.abs(this.shiftY) > 1e-6) {
      this.projectionMatrix.elements[12] -= asp >= 1 ? 2 * this.shiftX : (2 * this.shiftX) / Math.max(asp, 1e-4);
      this.projectionMatrix.elements[13] -= asp >= 1 ? 2 * this.shiftY * asp : 2 * this.shiftY;
    }
    mat4Invert(this.projectionMatrixInverse.elements, this.projectionMatrix.elements);
  }
}

export interface RaycasterFace {
  a: number;
  b: number;
  c: number;
  normal: Vector3;
  materialIndex: number;
}

export interface RaycasterIntersection {
  distance: number;
  point: Vector3;
  object: Object3D;
  face?: RaycasterFace;
  faceIndex?: number;
  uv?: Vector2;
  instanceId?: number;
}

function resolveCameraWorldPose(
  camera: PerspectiveCamera | OrthographicCamera,
): { eye: Vec3Tuple; target: Vec3Tuple; up: Vec3Tuple } {
  if (!camera.parent) {
    return {
      eye: [camera.position.x, camera.position.y, camera.position.z],
      target: [camera._target.x, camera._target.y, camera._target.z],
      up: [camera.up.x, camera.up.y, camera.up.z],
    };
  }
  camera.updateWorldMatrix(true, false);
  const e = camera.matrixWorld.elements;
  const eye: Vec3Tuple = [e[12], e[13], e[14]];
  const up = normalize3(e[4], e[5], e[6]);
  if (camera._hasExplicitLookAt) {
    return {
      eye,
      target: [camera._target.x, camera._target.y, camera._target.z],
      up: [camera.up.x, camera.up.y, camera.up.z],
    };
  }
  // Default camera view direction is local -Z transformed into world space
  const fwd = normalize3(-e[8], -e[9], -e[10]);
  return {
    eye,
    target: [eye[0] + fwd[0], eye[1] + fwd[1], eye[2] + fwd[2]],
    up,
  };
}

/**
 * Exact triangle-accurate Möller–Trumbore raycaster (with OBB quick-reject) compatible with
 * `THREE.Raycaster`. Works both headless (Node/Vitest) and alongside live `BaryEngine` WebGPU
 * scenes, supporting nested hierarchies, non-uniform & negative scales, `FrontSide`/`BackSide`/
 * `DoubleSide` culling, `face`/`faceIndex`/`uv`, and `InstancedMesh` (`instanceId`).
 */
export class Raycaster {
  readonly ray = new Ray(new Vector3(0, 0, 0), new Vector3(0, 0, -1));
  near: number;
  far: number;

  constructor(origin?: Vector3, direction?: Vector3, near = 0, far = Infinity) {
    if (origin) this.ray.origin.copy(origin);
    if (direction) this.ray.direction.copy(direction).normalize();
    this.near = near;
    this.far = far;
  }

  set(origin: Vector3, direction: Vector3): void {
    this.ray.origin.copy(origin);
    this.ray.direction.copy(direction).normalize();
  }

  setFromCamera(coords: { x: number; y: number }, camera: PerspectiveCamera | OrthographicCamera): void {
    const view = new Float32Array(16);
    const proj = new Float32Array(16);
    const vp = new Float32Array(16);
    const invVP = new Float32Array(16);

    const { eye, target, up } = resolveCameraWorldPose(camera);

    mat4LookAtRH(view, eye, target, up);
    const isOrtho = camera instanceof OrthographicCamera;
    if (isOrtho) {
      const z = Math.max(camera.zoom, 1e-4);
      const cx = (camera.right + camera.left) * 0.5;
      const cy = (camera.top + camera.bottom) * 0.5;
      const hw = ((camera.right - camera.left) * 0.5) / z;
      const hh = ((camera.top - camera.bottom) * 0.5) / z;
      mat4OrthoWebGPU(proj, cx - hw, cx + hw, cy - hh, cy + hh, camera.near, camera.far);
      const asp = Math.abs(hw / Math.max(Math.abs(hh), 1e-4));
      if (Math.abs(camera.shiftX) > 1e-6 || Math.abs(camera.shiftY) > 1e-6) {
        proj[12] -= asp >= 1 ? 2 * camera.shiftX : (2 * camera.shiftX) / Math.max(asp, 1e-4);
        proj[13] -= asp >= 1 ? 2 * camera.shiftY * asp : 2 * camera.shiftY;
      }
    } else {
      mat4PerspectiveWebGPU(proj, (camera.fov * Math.PI) / 180, camera.aspect, camera.near, camera.far);
      applyCameraLensShift(proj, camera.aspect, camera.shiftX, camera.shiftY);
    }
    mat4Multiply(vp, proj, view);
    mat4Invert(invVP, vp);

    const unproject = (x: number, y: number, z: number): Vec3Tuple => {
      const rx = invVP[0] * x + invVP[4] * y + invVP[8] * z + invVP[12];
      const ry = invVP[1] * x + invVP[5] * y + invVP[9] * z + invVP[13];
      const rz = invVP[2] * x + invVP[6] * y + invVP[10] * z + invVP[14];
      const rw = invVP[3] * x + invVP[7] * y + invVP[11] * z + invVP[15];
      const invW = Math.abs(rw) > 1e-8 ? 1 / rw : 1;
      return [rx * invW, ry * invW, rz * invW];
    };

    const nearPt = unproject(coords.x, coords.y, 0.0);
    const farPt = unproject(coords.x, coords.y, 1.0);
    const dir = normalize3(farPt[0] - nearPt[0], farPt[1] - nearPt[1], farPt[2] - nearPt[2]);
    if (isOrtho) {
      this.ray.origin.set(nearPt[0], nearPt[1], nearPt[2]);
    } else {
      this.ray.origin.set(eye[0], eye[1], eye[2]);
    }
    this.ray.direction.set(dir[0], dir[1], dir[2]);
  }

  intersectObject(
    object: Object3D,
    recursive = true,
    target: RaycasterIntersection[] = [],
  ): RaycasterIntersection[] {
    object.updateWorldMatrix(true, recursive);
    this._intersectNode(object, recursive, target);
    target.sort((a, b) => a.distance - b.distance);
    return target;
  }

  intersectObjects(
    objects: Object3D[],
    recursive = true,
    target: RaycasterIntersection[] = [],
  ): RaycasterIntersection[] {
    for (let i = 0; i < objects.length; i++) {
      objects[i].updateWorldMatrix(true, recursive);
      this._intersectNode(objects[i], recursive, target);
    }
    target.sort((a, b) => a.distance - b.distance);
    return target;
  }

  private _intersectNode(
    node: Object3D,
    recursive: boolean,
    out: RaycasterIntersection[],
  ): void {
    if (!node.visible) return;

    if (node instanceof InstancedMesh) {
      const localBox = node.geometry.computeBoundingBox();
      if (!localBox.isEmpty()) {
        const instMat = new Matrix4();
        const worldInst = new Matrix4();
        const side = node.material?.side ?? FrontSide;
        for (let i = 0; i < node.count; i++) {
          node.getMatrixAt(i, instMat);
          worldInst.multiplyMatrices(node.matrixWorld, instMat);
          const hit = this._intersectMeshGeometry(node.geometry, localBox, worldInst, side);
          if (hit) {
            out.push({
              distance: hit.distance,
              point: hit.point,
              object: node,
              face: hit.face,
              faceIndex: hit.faceIndex,
              uv: hit.uv,
              instanceId: i,
            });
          }
        }
      }
    } else if (node instanceof Mesh) {
      const localBox = node.geometry.computeBoundingBox();
      if (!localBox.isEmpty()) {
        const side = node.material?.side ?? FrontSide;
        const hit = this._intersectMeshGeometry(node.geometry, localBox, node.matrixWorld, side);
        if (hit) {
          out.push({
            distance: hit.distance,
            point: hit.point,
            object: node,
            face: hit.face,
            faceIndex: hit.faceIndex,
            uv: hit.uv,
          });
        }
      }
    }

    if (recursive) {
      for (let i = 0; i < node.children.length; i++) {
        this._intersectNode(node.children[i], true, out);
      }
    }
  }

  private _intersectMeshGeometry(
    geometry: BufferGeometry,
    localBox: Box3,
    worldMatrix: Matrix4,
    side: number,
  ): { distance: number; point: Vector3; face?: RaycasterFace; faceIndex?: number; uv?: Vector2 } | null {
    const inv = new Float32Array(16);
    if (!mat4Invert(inv, worldMatrix.elements)) return null;

    const ox = this.ray.origin.x, oy = this.ray.origin.y, oz = this.ray.origin.z;
    const dx = this.ray.direction.x, dy = this.ray.direction.y, dz = this.ray.direction.z;

    const lox = inv[0] * ox + inv[4] * oy + inv[8] * oz + inv[12];
    const loy = inv[1] * ox + inv[5] * oy + inv[9] * oz + inv[13];
    const loz = inv[2] * ox + inv[6] * oy + inv[10] * oz + inv[14];

    const ldx = inv[0] * dx + inv[4] * dy + inv[8] * dz;
    const ldy = inv[1] * dx + inv[5] * dy + inv[9] * dz;
    const ldz = inv[2] * dx + inv[6] * dy + inv[10] * dz;

    let tmin = -Infinity;
    let tmax = Infinity;

    const slab = (o: number, d: number, minB: number, maxB: number): boolean => {
      if (Math.abs(d) < 1e-12) {
        return o >= minB && o <= maxB;
      }
      let t1 = (minB - o) / d;
      let t2 = (maxB - o) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      return tmin <= tmax;
    };

    if (!slab(lox, ldx, localBox.min.x, localBox.max.x)) return null;
    if (!slab(loy, ldy, localBox.min.y, localBox.max.y)) return null;
    if (!slab(loz, ldz, localBox.min.z, localBox.max.z)) return null;
    if (tmax < 0 || !Number.isFinite(tmax)) return null;

    const verts = geometry._baryGeo.vertices;
    const indices = geometry._baryGeo.indices;
    const triCount = Math.floor(geometry._baryGeo.indexCount / 3);
    if (triCount <= 0 || verts.length < VERTEX_FLOATS) {
      const t = tmin >= 0 ? tmin : tmax;
      if (t < 0 || !Number.isFinite(t)) return null;
      const hitPt = new Vector3(ox + dx * t, oy + dy * t, oz + dz * t);
      const worldDist = hitPt.distanceTo(this.ray.origin);
      if (worldDist < this.near || worldDist > this.far) return null;
      return { distance: worldDist, point: hitPt };
    }

    const rayLen = Math.hypot(dx, dy, dz) || 1;
    const minT = Math.max(0, this.near) / rayLen;
    const maxT = Number.isFinite(this.far) ? this.far / rayLen : Infinity;
    if (tmin > maxT) return null;

    let bestT = Infinity;
    let bestFaceIdx = -1;
    let bestA = 0, bestB = 0, bestC = 0;
    let bestU = 0, bestV = 0;
    let bestNx = 0, bestNy = 0, bestNz = 1;

    const EPS = 1e-10;
    for (let f = 0; f < triCount; f++) {
      const i0 = indices[f * 3];
      const i1 = indices[f * 3 + 1];
      const i2 = indices[f * 3 + 2];
      const o0 = i0 * VERTEX_FLOATS;
      const o1 = i1 * VERTEX_FLOATS;
      const o2 = i2 * VERTEX_FLOATS;
      if (o0 + 7 >= verts.length || o1 + 7 >= verts.length || o2 + 7 >= verts.length) continue;

      const v0x = verts[o0], v0y = verts[o0 + 1], v0z = verts[o0 + 2];
      const e1x = verts[o1] - v0x, e1y = verts[o1 + 1] - v0y, e1z = verts[o1 + 2] - v0z;
      const e2x = verts[o2] - v0x, e2y = verts[o2 + 1] - v0y, e2z = verts[o2 + 2] - v0z;

      // Möller–Trumbore: pvec = ld × e2; det = e1 · pvec = -ld · (e1 × e2)
      const px = ldy * e2z - ldz * e2y;
      const py = ldz * e2x - ldx * e2z;
      const pz = ldx * e2y - ldy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;

      if (side === FrontSide) {
        if (det < EPS) continue;
      } else if (side === BackSide) {
        if (det > -EPS) continue;
      } else {
        if (Math.abs(det) < EPS) continue;
      }

      const invDet = 1 / det;
      const tx = lox - v0x, ty = loy - v0y, tz = loz - v0z;
      const u = (tx * px + ty * py + tz * pz) * invDet;
      if (u < -1e-6 || u > 1 + 1e-6) continue;

      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (ldx * qx + ldy * qy + ldz * qz) * invDet;
      if (v < -1e-6 || u + v > 1 + 1e-6) continue;

      const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
      if (t < minT || t > maxT || t >= bestT) continue;

      bestT = t;
      bestFaceIdx = f;
      bestA = i0;
      bestB = i1;
      bestC = i2;
      bestU = Math.max(0, Math.min(1, u));
      bestV = Math.max(0, Math.min(1 - bestU, v));
      bestNx = e1y * e2z - e1z * e2y;
      bestNy = e1z * e2x - e1x * e2z;
      bestNz = e1x * e2y - e1y * e2x;
    }

    if (bestFaceIdx < 0) return null;

    const hitPt = new Vector3(ox + dx * bestT, oy + dy * bestT, oz + dz * bestT);
    const worldDist = hitPt.distanceTo(this.ray.origin);
    if (worldDist < this.near || worldDist > this.far) return null;

    const nLen = Math.hypot(bestNx, bestNy, bestNz) || 1;
    const face: RaycasterFace = {
      a: bestA,
      b: bestB,
      c: bestC,
      normal: new Vector3(bestNx / nLen, bestNy / nLen, bestNz / nLen),
      materialIndex: 0,
    };

    const o0 = bestA * VERTEX_FLOATS;
    const o1 = bestB * VERTEX_FLOATS;
    const o2 = bestC * VERTEX_FLOATS;
    const w = 1 - bestU - bestV;
    const uv = new Vector2(
      w * verts[o0 + 6] + bestU * verts[o1 + 6] + bestV * verts[o2 + 6],
      w * verts[o0 + 7] + bestU * verts[o1 + 7] + bestV * verts[o2 + 7],
    );

    return { distance: worldDist, point: hitPt, face, faceIndex: bestFaceIdx, uv };
  }
}

export interface WebGLRendererParameters {
  canvas?: HTMLCanvasElement;
  antialias?: boolean;
  powerPreference?: GPUPowerPreference;
  /** Optional: disable HDR post-FX for raw Direct-SDR speed parity (default `false` -> ultra-fast Direct-SDR!). */
  hdrPostProcess?: boolean;
}

/**
 * Drop-in replacement for `THREE.WebGLRenderer` / `THREE.WebGPURenderer` powered by Bary's
 * Rust WASM SoA kernel + WebGPU GPU-driven `drawIndexedIndirect` renderer.
 */
export class WebGPURenderer {
  readonly domElement: HTMLCanvasElement;
  readonly shadowMap = { enabled: false, type: PCFShadowMap };
  outputColorSpace: string = SRGBColorSpace;
  toneMapping = ACESFilmicToneMapping;
  toneMappingExposure = 1.05;
  readonly info = { render: { calls: 0, triangles: 0, frame: 0 } };

  private readonly antialias: boolean;
  private readonly hdrPostProcess: boolean;
  private pixelRatio = 1;
  private engine: BaryEngine | null = null;
  private initPromise: Promise<BaryEngine> | null = null;
  private syncedMeshes: Mesh[] = [];
  private syncedInstanced: InstancedMesh[] = [];
  private syncedGroups: Object3D[] = [];
  private syncedMaterials = new Set<MeshStandardMaterial>();
  private syncedSet = new WeakSet<Object3D>();
  private syncedParent = new WeakMap<Object3D, EntityHandle | null>();
  private syncedEffVisible = new WeakMap<Object3D, boolean>();
  private visitedNodes = new Set<Object3D>();
  private disposed = false;

  constructor(params: WebGLRendererParameters = {}) {
    this.domElement = params.canvas ?? document.createElement('canvas');
    this.antialias = params.antialias !== false;
    this.hdrPostProcess = params.hdrPostProcess ?? false;
  }

  async init(): Promise<void> {
    if (this.engine) return;
    if (!this.initPromise) {
      this.initPromise = createEngine({
        canvas: this.domElement,
        antialias: this.antialias,
        shadows: this.shadowMap.enabled,
        exposure: this.toneMappingExposure,
        toneMapping: threeToneMappingToBary(this.toneMapping),
        bloomEnabled: this.hdrPostProcess,
        ssaoEnabled: this.hdrPostProcess,
        maxPixelRatio: Math.max(1, this.pixelRatio),
        initialCapacity: 16_384,
      });
    }
    this.engine = await this.initPromise;
  }

  setPixelRatio(ratio: number): void {
    this.pixelRatio = ratio;
  }

  setSize(width: number, height: number, updateStyle = true): void {
    const pw = Math.max(1, Math.floor(width * this.pixelRatio));
    const ph = Math.max(1, Math.floor(height * this.pixelRatio));
    this.domElement.width = pw;
    this.domElement.height = ph;
    if (updateStyle) {
      this.domElement.style.width = `${width}px`;
      this.domElement.style.height = `${height}px`;
    }
  }

  /**
   * Synchronizes the Three.js scene graph into Bary's Rust WASM SoA linear memory
   * (auto-batching thousands of individual `new THREE.Mesh` and `InstancedMesh` objects
   * into single indirect draw calls!) and executes one WebGPU GPU-driven frame.
   */
  render(scene: Scene, camera: PerspectiveCamera | OrthographicCamera): void {
    if (this.disposed) return;
    const eng = this.engine;
    if (!eng) {
      // Auto-boot lazily if user forgot `await renderer.init()`
      void this.init();
      return;
    }

    // 1. Sync renderer settings, sky background, fog & environment controls
    eng.renderer.shadowsEnabled = this.shadowMap.enabled;
    eng.renderer.exposure = this.toneMappingExposure;
    eng.renderer.toneMapping = threeToneMappingToBary(this.toneMapping);
    if (scene.background) {
      const bg = scene.background.toLinearTuple();
      eng.renderer.skyHorizon = [bg[0] * 1.25, bg[1] * 1.25, bg[2] * 1.25];
      eng.renderer.skyZenith = [bg[0] * 0.72, bg[1] * 0.72, bg[2] * 0.72];
    }
    if (scene.backgroundBlurriness !== undefined && Number.isFinite(scene.backgroundBlurriness)) {
      eng.renderer.backgroundBlurriness = Math.max(0, Math.min(1, scene.backgroundBlurriness));
    }
    if (scene.backgroundIntensity !== undefined && Number.isFinite(scene.backgroundIntensity)) {
      eng.renderer.backgroundIntensity = Math.max(0, scene.backgroundIntensity);
    }
    if (scene.environmentIntensity !== undefined && Number.isFinite(scene.environmentIntensity)) {
      eng.renderer.iblIntensity = Math.max(0, scene.environmentIntensity);
    }
    const envYawSrc = scene.environmentRotation ?? scene.backgroundRotation;
    if (envYawSrc !== undefined) {
      const yaw = typeof envYawSrc === 'number' ? envYawSrc : envYawSrc.y;
      if (Number.isFinite(yaw)) {
        eng.renderer.backgroundRotation = yaw;
      }
    }
    if (scene.fog instanceof FogExp2) {
      eng.renderer.fogColor = scene.fog.color.toLinearTuple();
      eng.renderer.fogDensity = Math.max(0, Number.isFinite(scene.fog.density) ? scene.fog.density : 0);
      eng.renderer.fogHeightFalloff = Math.max(0, Number.isFinite(scene.fog.heightFalloff) ? scene.fog.heightFalloff : 0);
      eng.renderer.fogBaseHeight = Number.isFinite(scene.fog.baseHeight) ? scene.fog.baseHeight : 0;
      eng.renderer.fogAnisotropy = Number.isFinite(scene.fog.anisotropy)
        ? Math.max(-0.85, Math.min(0.92, scene.fog.anisotropy))
        : 0;
    } else if (scene.fog instanceof Fog) {
      eng.renderer.fogColor = scene.fog.color.toLinearTuple();
      const span = Math.max(1e-3, (scene.fog.far || 1000) - (scene.fog.near || 0));
      eng.renderer.fogDensity = Math.max(0, 1.8 / span);
      eng.renderer.fogHeightFalloff = 0;
      eng.renderer.fogAnisotropy = 0;
    } else {
      eng.renderer.fogDensity = 0;
      eng.renderer.fogHeightFalloff = 0;
      eng.renderer.fogAnisotropy = 0;
    }

    // 2. Sync camera (perspective or orthographic)
    const fCam = eng.scene.camera;
    if (camera instanceof OrthographicCamera) {
      fCam.projection = 'orthographic';
      fCam.orthoHalfHeight = Math.max(1e-3, Math.abs(camera.top - camera.bottom) / (2 * Math.max(camera.zoom, 1e-4)));
    } else {
      fCam.projection = 'perspective';
      fCam.fov = camera.fov;
    }
    fCam.near = camera.near;
    fCam.far = camera.far;
    fCam.shiftX = camera.shiftX;
    fCam.shiftY = camera.shiftY;
    fCam.aspect = this.domElement.width / Math.max(1, this.domElement.height);
    const camPose = resolveCameraWorldPose(camera);
    fCam.setPosition(camPose.eye[0], camPose.eye[1], camPose.eye[2]);
    fCam.lookAt(camPose.target[0], camPose.target[1], camPose.target[2]);
    if (fCam.up) {
      fCam.up[0] = camPose.up[0];
      fCam.up[1] = camPose.up[1];
      fCam.up[2] = camPose.up[2];
    }

    // 3. Register newly added objects & sync lights (supports 10,000+ OOP Meshes & InstancedMesh!)
    eng.scene.lights.clearPointLights();
    const tmpInstMat = new Matrix4();
    const tmpPos = new Vector3();
    const tmpQuat = new Quaternion();
    const tmpScale = new Vector3();
    const tmpColor = new Color();
    const tmpLocalMat = new Matrix4();
    const identityMat = new Matrix4();
    const worldPosOf = (obj: Object3D, parentWorld: Matrix4): [number, number, number] => {
      const m = new Matrix4().multiplyMatrices(
        parentWorld,
        tmpLocalMat.compose(obj.position, obj.quaternion, obj.scale),
      );
      return [m.elements[12], m.elements[13], m.elements[14]];
    };
    const worldTargetOf = (target: Object3D, fallbackParentWorld: Matrix4): [number, number, number] => {
      const chain: Object3D[] = [];
      let cur: Object3D | null = target;
      while (cur && cur !== scene) {
        chain.push(cur);
        cur = cur.parent;
      }
      if (chain.length === 1 && !target.parent) {
        return [target.position.x, target.position.y, target.position.z];
      }
      let acc = new Matrix4();
      if (cur !== scene && target.parent) acc = fallbackParentWorld.clone();
      for (let i = chain.length - 1; i >= 0; i--) {
        const c = chain[i];
        acc.multiplyMatrices(acc, tmpLocalMat.compose(c.position, c.quaternion, c.scale));
      }
      return [acc.elements[12], acc.elements[13], acc.elements[14]];
    };

    const visited = this.visitedNodes;
    visited.clear();
    const syncParentAndVis = (node: Object3D, parentHandle: EntityHandle | undefined, effVis: boolean) => {
      visited.add(node);
      const nextParent = parentHandle ?? null;
      if (this.syncedParent.get(node) !== nextParent) {
        this.syncedParent.set(node, nextParent);
        if (node._entityHandle && typeof node._entityHandle.setParent === 'function') {
          node._entityHandle.setParent(nextParent);
        }
        node._dirtyTransform = true;
      }
      if (this.syncedEffVisible.get(node) !== effVis) {
        this.syncedEffVisible.set(node, effVis);
        node._dirtyFlags = true;
      }
    };

    const visit = (
      node: Object3D,
      parentHandle?: EntityHandle,
      parentWorld: Matrix4 = identityMat,
      parentVisible = true,
    ) => {
      const effVis = parentVisible && node.visible;
      const nodeWorld =
        node === scene
          ? identityMat
          : new Matrix4().multiplyMatrices(
              parentWorld,
              tmpLocalMat.compose(node.position, node.quaternion, node.scale),
            );
      if (node instanceof InstancedMesh) {
        if (!this.syncedSet.has(node) || node._boundEngine !== eng) {
          this.syncedSet.add(node);
          const groupHandle = eng.scene.spawnGroup({
            position: [node.position.x, node.position.y, node.position.z],
            rotation: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
            scale: [node.scale.x, node.scale.y, node.scale.z],
            parent: parentHandle,
          });
          node._entityHandle = groupHandle;
          node._boundEngine = eng;
          node._dirtyTransform = false;
          node._dirtyFlags = false;
          this.syncedParent.set(node, parentHandle ?? null);
          this.syncedEffVisible.set(node, effVis);
          visited.add(node);
          const baseMatId = node.material._ensureRegistered(eng);
          this.syncedMaterials.add(node.material);
          node._instanceHandles.length = 0;

          for (let i = 0; i < node.maxCount; i++) {
            node.getMatrixAt(i, tmpInstMat);
            tmpInstMat.decompose(tmpPos, tmpQuat, tmpScale);
            let matId = baseMatId;
            if (node.instanceColor) {
              node.getColorAt(i, tmpColor);
              matId = node.material._ensureTintedRegistered(eng, tmpColor);
            }
            const h = eng.scene.spawn({
              geometry: node.geometry._baryGeo,
              materialId: matId,
              position: [tmpPos.x, tmpPos.y, tmpPos.z],
              rotation: [tmpQuat.x, tmpQuat.y, tmpQuat.z, tmpQuat.w],
              scale: [tmpScale.x, tmpScale.y, tmpScale.z],
              castShadow: node.castShadow,
              visible: effVis && i < node.count,
              parent: groupHandle,
            });
            node._instanceHandles.push(h);
          }
          node.instanceMatrix.needsUpdate = false;
          if (node.instanceColor) node.instanceColor.needsUpdate = false;
          this.syncedInstanced.push(node);
        } else {
          syncParentAndVis(node, parentHandle, effVis);
        }
      } else if (node instanceof Mesh) {
        if (!this.syncedSet.has(node) || node._boundEngine !== eng) {
          this.syncedSet.add(node);
          const matId = node.material._ensureRegistered(eng);
          this.syncedMaterials.add(node.material);
          const handle = eng.scene.spawn({
            geometry: node.geometry._baryGeo,
            materialId: matId,
            position: [node.position.x, node.position.y, node.position.z],
            rotation: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
            scale: [node.scale.x, node.scale.y, node.scale.z],
            castShadow: node.castShadow,
            visible: effVis,
            parent: parentHandle,
          });
          node._entityHandle = handle;
          node._boundEngine = eng;
          node._dirtyTransform = false;
          node._dirtyFlags = false;
          this.syncedParent.set(node, parentHandle ?? null);
          this.syncedEffVisible.set(node, effVis);
          visited.add(node);
          this.syncedMeshes.push(node);
        } else {
          syncParentAndVis(node, parentHandle, effVis);
        }
      } else if (node instanceof DirectionalLight) {
        const wp = worldPosOf(node, parentWorld);
        const len = Math.hypot(wp[0], wp[1], wp[2]) || 1;
        eng.scene.lights.setDirectionalLight({
          direction: [-wp[0] / len, -wp[1] / len, -wp[2] / len],
          color: node.color.toLinearTuple(),
          intensity: node.intensity,
          castShadow: this.shadowMap.enabled && node.castShadow,
          shadowExtent: Math.max(Math.abs(node.shadow.camera.right), Math.abs(node.shadow.camera.top), 12),
          shadowBias: Math.abs(node.shadow.bias),
          normalBias: node.shadow.normalBias,
          shadowSoftness: Math.max(0.0, Math.min(4.0, node.shadow.radius)),
        });
      } else if (node instanceof HemisphereLight) {
        eng.scene.lights.setHemisphereLight({
          skyColor: node.color.toLinearTuple(),
          groundColor: node.groundColor.toLinearTuple(),
          intensity: node.intensity,
        });
      } else if (node instanceof RectAreaLight) {
        if (eng.scene.lights.pointLights.length < 32) {
          const wp = worldPosOf(node, parentWorld);
          const wt = worldTargetOf(node.target, parentWorld);
          const dx = wt[0] - wp[0];
          const dy = wt[1] - wp[1];
          const dz = wt[2] - wp[2];
          eng.scene.lights.addRectAreaLight({
            position: wp,
            direction: dx * dx + dy * dy + dz * dz > 1e-8 ? [dx, dy, dz] : [0, 0, -1],
            color: node.color.toLinearTuple(),
            intensity: node.intensity,
            width: node.width,
            height: node.height,
            range: node.distance > 0 ? node.distance : 60,
            spreadDeg: node.spreadDeg,
          });
        }
      } else if (node instanceof SpotLight) {
        if (eng.scene.lights.pointLights.length < 32) {
          const wp = worldPosOf(node, parentWorld);
          const wt = worldTargetOf(node.target, parentWorld);
          const dx = wt[0] - wp[0];
          const dy = wt[1] - wp[1];
          const dz = wt[2] - wp[2];
          const outer = Math.max(0.01, Math.min(Math.PI * 0.5, node.angle));
          const pen = Math.max(0, Math.min(1, node.penumbra));
          const inner = outer * (1 - pen);
          eng.scene.lights.addSpotLight({
            position: wp,
            direction: dx * dx + dy * dy + dz * dz > 1e-8 ? [dx, dy, dz] : [0, -1, 0],
            color: node.color.toLinearTuple(),
            intensity: node.intensity,
            range: node.distance > 0 ? node.distance : 60,
            innerConeAngle: inner,
            outerConeAngle: outer,
            castShadow: this.shadowMap.enabled && node.castShadow,
          });
        }
      } else if (node instanceof PointLight) {
        if (eng.scene.lights.pointLights.length < 32) {
          const wp = worldPosOf(node, parentWorld);
          eng.scene.lights.addPointLight({
            position: wp,
            color: node.color.toLinearTuple(),
            intensity: node.intensity,
            range: node.distance > 0 ? node.distance : 60,
          });
        }
      } else if (node !== scene) {
        if (!this.syncedSet.has(node) || node._boundEngine !== eng) {
          this.syncedSet.add(node);
          const grp = eng.scene.spawnGroup({
            position: [node.position.x, node.position.y, node.position.z],
            rotation: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
            scale: [node.scale.x, node.scale.y, node.scale.z],
            parent: parentHandle,
          });
          node._entityHandle = grp;
          node._boundEngine = eng;
          node._dirtyTransform = false;
          node._dirtyFlags = false;
          this.syncedParent.set(node, parentHandle ?? null);
          this.syncedEffVisible.set(node, effVis);
          visited.add(node);
          this.syncedGroups.push(node);
        } else {
          syncParentAndVis(node, parentHandle, effVis);
        }
      }

      const nextParent = node === scene ? undefined : node._entityHandle ?? parentHandle;
      for (let i = 0; i < node.children.length; i++) {
        visit(node.children[i], nextParent, nodeWorld, effVis);
      }
    };
    visit(scene);

    // 4. Ultra-fast zero-GC flush of dirty OOP group & mesh transforms directly into Rust WASM SoA memory!
    const views = eng.world.views();
    const posArr = views.positions;
    const rotArr = views.rotations;
    const sclArr = views.scales;
    const world = eng.world;

    // 4a. Flush dirty Group / plain Object3D pivot transforms so animated parent rigs update live!
    let grpWrite = 0;
    for (let i = 0; i < this.syncedGroups.length; i++) {
      const g = this.syncedGroups[i];
      if (!g._entityHandle || !g._entityHandle.alive) continue;
      this.syncedGroups[grpWrite++] = g;
      if (!visited.has(g)) {
        if (this.syncedEffVisible.get(g) !== false) {
          this.syncedEffVisible.set(g, false);
        }
        continue;
      }
      if (!g._dirtyTransform) continue;
      g._dirtyTransform = false;
      const slot = g._entityHandle.slot;
      const p4 = slot * 4;
      posArr[p4] = g.position.x;
      posArr[p4 + 1] = g.position.y;
      posArr[p4 + 2] = g.position.z;
      rotArr[p4] = g.quaternion.x;
      rotArr[p4 + 1] = g.quaternion.y;
      rotArr[p4 + 2] = g.quaternion.z;
      rotArr[p4 + 3] = g.quaternion.w;
      sclArr[p4] = g.scale.x;
      sclArr[p4 + 1] = g.scale.y;
      sclArr[p4 + 2] = g.scale.z;
      world.markSlotDirty(slot);
    }
    this.syncedGroups.length = grpWrite;

    const meshes = this.syncedMeshes;
    let writeIdx = 0;
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      if (!m._entityHandle || !m._entityHandle.alive) continue;
      meshes[writeIdx++] = m;
      const inScene = visited.has(m);
      if (!inScene) {
        if (this.syncedEffVisible.get(m) !== false) {
          this.syncedEffVisible.set(m, false);
          m._entityHandle.setVisible(false);
        }
        continue;
      }
      const effVis = this.syncedEffVisible.get(m) ?? m.visible;
      if (m._dirtyFlags) {
        m._dirtyFlags = false;
        m._entityHandle.setVisible(effVis);
        m._entityHandle.setCastShadow(m.castShadow);
      }
      if (!m._dirtyTransform) continue;
      m._dirtyTransform = false;
      const slot = m._entityHandle.slot;
      const p4 = slot * 4;
      posArr[p4] = m.position.x;
      posArr[p4 + 1] = m.position.y;
      posArr[p4 + 2] = m.position.z;

      rotArr[p4] = m.quaternion.x;
      rotArr[p4 + 1] = m.quaternion.y;
      rotArr[p4 + 2] = m.quaternion.z;
      rotArr[p4 + 3] = m.quaternion.w;

      sclArr[p4] = m.scale.x;
      sclArr[p4 + 1] = m.scale.y;
      sclArr[p4 + 2] = m.scale.z;

      world.markSlotDirty(slot);
    }
    meshes.length = writeIdx;

    // 5. Flush dirty InstancedMesh transforms & counts
    let instWrite = 0;
    for (let i = 0; i < this.syncedInstanced.length; i++) {
      const inst = this.syncedInstanced[i];
      if (!inst._entityHandle || !inst._entityHandle.alive) continue;
      this.syncedInstanced[instWrite++] = inst;

      const inScene = visited.has(inst);
      if (!inScene) {
        if (this.syncedEffVisible.get(inst) !== false) {
          this.syncedEffVisible.set(inst, false);
          for (let k = 0; k < inst._instanceHandles.length; k++) {
            const h = inst._instanceHandles[k];
            if (h.alive) h.setVisible(false);
          }
        }
        continue;
      }
      const effVis = this.syncedEffVisible.get(inst) ?? inst.visible;

      if (inst._dirtyTransform) {
        inst._dirtyTransform = false;
        const slot = inst._entityHandle.slot;
        const p4 = slot * 4;
        posArr[p4] = inst.position.x;
        posArr[p4 + 1] = inst.position.y;
        posArr[p4 + 2] = inst.position.z;
        rotArr[p4] = inst.quaternion.x;
        rotArr[p4 + 1] = inst.quaternion.y;
        rotArr[p4 + 2] = inst.quaternion.z;
        rotArr[p4 + 3] = inst.quaternion.w;
        sclArr[p4] = inst.scale.x;
        sclArr[p4 + 1] = inst.scale.y;
        sclArr[p4 + 2] = inst.scale.z;
        world.markSlotDirty(slot);
      }

      if (inst._dirtyFlags) {
        inst._dirtyFlags = false;
        for (let k = 0; k < inst._instanceHandles.length; k++) {
          const h = inst._instanceHandles[k];
          if (!h.alive) continue;
          h.setVisible(effVis && k < inst.count);
          h.setCastShadow(inst.castShadow);
        }
      }

      if (inst.instanceColor && inst.instanceColor.needsUpdate) {
        inst.instanceColor.needsUpdate = false;
        this.syncedMaterials.add(inst.material);
        for (let k = 0; k < inst._instanceHandles.length; k++) {
          const h = inst._instanceHandles[k];
          if (!h.alive) continue;
          inst.getColorAt(k, tmpColor);
          const matId = inst.material._ensureTintedRegistered(eng, tmpColor);
          if (typeof h.setMaterial === 'function') {
            h.setMaterial(matId);
          }
        }
      }

      if (inst.instanceMatrix.needsUpdate) {
        inst.instanceMatrix.needsUpdate = false;
        for (let k = 0; k < inst._instanceHandles.length; k++) {
          const h = inst._instanceHandles[k];
          if (!h.alive) continue;
          inst.getMatrixAt(k, tmpInstMat);
          tmpInstMat.decompose(tmpPos, tmpQuat, tmpScale);
          const slot = h.slot;
          const p4 = slot * 4;
          posArr[p4] = tmpPos.x;
          posArr[p4 + 1] = tmpPos.y;
          posArr[p4 + 2] = tmpPos.z;
          rotArr[p4] = tmpQuat.x;
          rotArr[p4 + 1] = tmpQuat.y;
          rotArr[p4 + 2] = tmpQuat.z;
          rotArr[p4 + 3] = tmpQuat.w;
          sclArr[p4] = tmpScale.x;
          sclArr[p4 + 1] = tmpScale.y;
          sclArr[p4 + 2] = tmpScale.z;
          h.setVisible(effVis && k < inst.count);
          world.markSlotDirty(slot);
        }
      }
    }
    this.syncedInstanced.length = instWrite;
    visited.clear();

    // 6. Flush any live material mutations (`mat.needsUpdate = true`) into GPU material storage
    for (const mat of this.syncedMaterials) {
      if (mat.disposed) {
        this.syncedMaterials.delete(mat);
      } else {
        mat._flushUpdate(eng);
      }
    }

    eng.render(0.016);
    this.info.render.calls = eng.stats.drawCalls;
    this.info.render.frame = eng.stats.frameCount;
  }

  /** Access the underlying native `BaryEngine` when combining Three compat code with Bary native features. */
  get baryEngine(): BaryEngine | null {
    return this.engine;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.syncedMeshes = [];
    this.syncedInstanced = [];
    this.syncedGroups = [];
    this.syncedMaterials.clear();
    this.visitedNodes.clear();
    this.engine?.dispose();
    this.engine = null;
  }
}

/** Drop-in alias so existing `new THREE.WebGLRenderer()` code runs on Bary WebGPU! */
export class WebGLRenderer extends WebGPURenderer {}

export interface AnimationMixerTarget {
  readonly animations: readonly { name: string; duration?: number }[];
  readonly currentClipIndex: number;
  setClip(indexOrName: number | string, resetTime?: boolean): void;
  crossFadeTo(indexOrName: number | string, durationSec?: number, resetTime?: boolean): void;
  setTime(timeSec: number): void;
  setSpeed(speed: number): void;
  setPlaying(playing: boolean): void;
}

/** Three.js-compatible animation loop constants. */
export const LoopOnce = 2200 as const;
export const LoopRepeat = 2201 as const;
export const LoopPingPong = 2202 as const;
export type AnimationActionLoopStyles = typeof LoopOnce | typeof LoopRepeat | typeof LoopPingPong;

export interface AnimationMixerEvent {
  type: 'finished' | 'loop';
  action: AnimationAction;
  direction?: 1 | -1;
  loopDelta?: number;
}

export type AnimationMixerListener = (event: AnimationMixerEvent) => void;

/** Three.js-compatible `AnimationAction` backed by Bary's zero-GC Rust WASM animation & crossfade engine. */
export class AnimationAction {
  readonly clipIndex: number;
  readonly clipName: string;
  readonly clipDuration: number;
  time = 0;
  timeScale = 1.0;
  weight = 1.0;
  loop: AnimationActionLoopStyles = LoopRepeat;
  repetitions = Infinity;
  clampWhenFinished = false;
  paused = false;
  private _running = false;
  private _loopCount = -1;
  private _direction: 1 | -1 = 1;

  constructor(
    private readonly mixer: AnimationMixer,
    clipIndex: number,
    clipName: string,
    clipDuration = 0,
  ) {
    this.clipIndex = clipIndex;
    this.clipName = clipName;
    this.clipDuration = Number.isFinite(clipDuration) && clipDuration > 0 ? clipDuration : 0;
  }

  play(): this {
    this._running = true;
    this.paused = false;
    this._loopCount = -1;
    this._direction = 1;
    this.mixer._activateAction(this, 0, false);
    return this;
  }

  stop(): this {
    this._running = false;
    this.paused = false;
    this.time = 0;
    this._loopCount = -1;
    this._direction = 1;
    if (this.mixer._activeAction === this) {
      this.mixer.target.setTime(0);
      this.mixer.target.setPlaying(false);
    }
    return this;
  }

  reset(): this {
    this.paused = false;
    this.time = 0;
    this._loopCount = -1;
    this._direction = 1;
    this.mixer.target.setTime(0);
    return this;
  }

  setLoop(mode: AnimationActionLoopStyles, repetitions = Infinity): this {
    this.loop = mode;
    this.repetitions = mode === LoopOnce ? 1 : Math.max(1, repetitions);
    return this;
  }

  setDuration(durationSec: number): this {
    if (this.clipDuration > 1e-6 && Number.isFinite(durationSec) && durationSec > 1e-6) {
      return this.setEffectiveTimeScale(this.clipDuration / durationSec);
    }
    return this;
  }

  fadeIn(durationSec = 0.25): this {
    this._running = true;
    this.paused = false;
    this._loopCount = -1;
    this._direction = 1;
    this.mixer._activateAction(this, Math.max(0, durationSec), true);
    return this;
  }

  setEffectiveTimeScale(timeScale: number): this {
    this.timeScale = Number.isFinite(timeScale) ? timeScale : 1.0;
    if (this.mixer._activeAction === this) {
      this.mixer.target.setSpeed(this.timeScale * this.mixer.timeScale * this._direction);
    }
    return this;
  }

  setEffectiveWeight(weight: number): this {
    this.weight = Math.max(0, Math.min(1, Number.isFinite(weight) ? weight : 1.0));
    return this;
  }

  crossFadeTo(fadeInAction: AnimationAction, durationSec = 0.25, resetTargetTime = true): this {
    this._running = false;
    fadeInAction._running = true;
    fadeInAction.paused = false;
    fadeInAction._loopCount = -1;
    fadeInAction._direction = 1;
    if (resetTargetTime) fadeInAction.time = 0;
    this.mixer._activateAction(fadeInAction, Math.max(0, durationSec), resetTargetTime);
    return this;
  }

  isRunning(): boolean {
    return this._running && !this.paused;
  }

  /** @internal Advances local action playback for `LoopOnce`, finite `LoopRepeat`, and `LoopPingPong`. */
  _step(deltaSec: number, mixerTimeScale: number): void {
    if (!this._running || this.paused) {
      if (this.paused) this.mixer.target.setPlaying(false);
      return;
    }
    const effScale = this.timeScale * mixerTimeScale;
    const dur = this.clipDuration;
    if (dur <= 1e-6) {
      this.time += deltaSec * effScale;
      return;
    }

    const signedDelta = deltaSec * effScale * this._direction;
    let nextTime = this.time + signedDelta;

    if (this.loop === LoopOnce) {
      if (nextTime >= dur || nextTime < 0) {
        const forward = signedDelta >= 0;
        const clamped = this.clampWhenFinished ? (forward ? dur : 0) : 0;
        this.time = clamped;
        this._running = false;
        this.mixer.target.setTime(clamped);
        this.mixer.target.setPlaying(false);
        this.mixer.dispatchEvent({ type: 'finished', action: this, direction: forward ? 1 : -1 });
        return;
      }
      this.time = nextTime;
      this.mixer.target.setTime(this.time);
      return;
    }

    if (this.loop === LoopPingPong) {
      let loops = 0;
      while (nextTime >= dur || nextTime < 0) {
        if (nextTime >= dur) {
          nextTime = 2 * dur - nextTime;
          this._direction = -1;
          loops++;
        } else if (nextTime < 0) {
          nextTime = -nextTime;
          this._direction = 1;
          loops++;
        }
      }
      this.time = Math.max(0, Math.min(dur, nextTime));
      if (loops > 0) {
        this._loopCount = (this._loopCount < 0 ? 0 : this._loopCount) + loops;
        if (this._loopCount >= this.repetitions) {
          const endT = this.clampWhenFinished ? (this._direction === -1 ? dur : 0) : 0;
          this.time = endT;
          this._running = false;
          this.mixer.target.setTime(endT);
          this.mixer.target.setPlaying(false);
          this.mixer.dispatchEvent({ type: 'finished', action: this, direction: this._direction });
          return;
        }
        this.mixer.target.setSpeed(effScale * this._direction);
        this.mixer.dispatchEvent({ type: 'loop', action: this, loopDelta: loops });
      }
      this.mixer.target.setTime(this.time);
      return;
    }

    // LoopRepeat
    if (nextTime >= dur || nextTime < 0) {
      const loopDelta = Math.floor(Math.abs(nextTime) / dur) + (nextTime < 0 ? 1 : 0);
      this._loopCount = (this._loopCount < 0 ? 0 : this._loopCount) + loopDelta;
      if (this._loopCount >= this.repetitions) {
        const forward = signedDelta >= 0;
        const endT = this.clampWhenFinished ? (forward ? dur : 0) : 0;
        this.time = endT;
        this._running = false;
        this.mixer.target.setTime(endT);
        this.mixer.target.setPlaying(false);
        this.mixer.dispatchEvent({ type: 'finished', action: this, direction: forward ? 1 : -1 });
        return;
      }
      this.time = ((nextTime % dur) + dur) % dur;
      this.mixer.target.setTime(this.time);
      this.mixer.dispatchEvent({ type: 'loop', action: this, loopDelta });
      return;
    }
    this.time = nextTime;
    this.mixer.target.setTime(this.time);
  }
}

/** Three.js-compatible `AnimationMixer` controlling a Bary `GLBInstance` with smooth Rust crossfading. */
export class AnimationMixer {
  readonly target: AnimationMixerTarget;
  time = 0;
  timeScale = 1.0;
  /** @internal */
  _activeAction: AnimationAction | null = null;
  private readonly actions = new Map<number, AnimationAction>();
  private readonly listeners = new Map<'finished' | 'loop', Set<AnimationMixerListener>>();

  constructor(target: AnimationMixerTarget) {
    this.target = target;
  }

  addEventListener(type: 'finished' | 'loop', listener: AnimationMixerListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: 'finished' | 'loop', listener: AnimationMixerListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: AnimationMixerEvent): void {
    const set = this.listeners.get(event.type);
    if (!set) return;
    for (const fn of set) fn(event);
  }

  clipAction(clip: number | string | { name: string }): AnimationAction {
    let idx = -1;
    if (typeof clip === 'number') {
      idx = clip;
    } else {
      const name = typeof clip === 'string' ? clip : clip.name;
      const lower = name.toLowerCase();
      idx = this.target.animations.findIndex((a) => a.name.toLowerCase() === lower);
    }
    if (idx < 0 || idx >= this.target.animations.length) {
      throw new Error(`Animation clip not found: ${String(clip)}`);
    }
    const existing = this.actions.get(idx);
    if (existing) return existing;
    const clipMeta = this.target.animations[idx];
    const action = new AnimationAction(this, idx, clipMeta.name, clipMeta.duration ?? 0);
    this.actions.set(idx, action);
    return action;
  }

  /** @internal */
  _activateAction(action: AnimationAction, fadeDurationSec: number, resetTime: boolean): void {
    const prev = this._activeAction;
    this._activeAction = action;
    this.target.setSpeed(action.timeScale * this.timeScale);
    if (fadeDurationSec > 1e-4 && prev && prev !== action) {
      this.target.crossFadeTo(action.clipIndex, fadeDurationSec, resetTime);
    } else {
      this.target.setClip(action.clipIndex, resetTime);
      this.target.setPlaying(true);
    }
  }

  setTime(timeInSeconds: number): this {
    if (!Number.isFinite(timeInSeconds)) return this;
    this.time = Math.max(0, timeInSeconds);
    if (this._activeAction) {
      this._activeAction.time = this.time;
      this.target.setTime(this.time);
    }
    return this;
  }

  stopAllAction(): this {
    for (const act of this.actions.values()) act.stop();
    this._activeAction = null;
    this.target.setPlaying(false);
    return this;
  }

  update(deltaSec: number): this {
    if (Number.isFinite(deltaSec) && deltaSec > 0) {
      this.time += deltaSec * this.timeScale;
      if (this._activeAction) {
        this._activeAction._step(deltaSec, this.timeScale);
      }
    }
    return this;
  }
}

/** Three.js-compatible high-resolution frame timer (`new THREE.Clock()`). */
export class Clock {
  autoStart: boolean;
  startTime = 0;
  oldTime = 0;
  elapsedTime = 0;
  running = false;

  constructor(autoStart = true) {
    this.autoStart = autoStart;
  }

  private nowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  start(): void {
    this.startTime = this.nowMs();
    this.oldTime = this.startTime;
    this.elapsedTime = 0;
    this.running = true;
  }

  stop(): void {
    this.getElapsedTime();
    this.running = false;
    this.autoStart = false;
  }

  getElapsedTime(): number {
    this.getDelta();
    return this.elapsedTime;
  }

  getDelta(): number {
    let diff = 0;
    if (this.autoStart && !this.running) {
      this.start();
      return 0;
    }
    if (this.running) {
      const newTime = this.nowMs();
      diff = Math.max(0, (newTime - this.oldTime) * 0.001);
      this.oldTime = newTime;
      this.elapsedTime += diff;
    }
    return diff;
  }
}

/**
 * Three.js-compatible `OrbitControls` adapter (`new THREE.OrbitControls(camera, domElement)`),
 * powered directly by Bary's spherical orbit controller with CAD zoom-to-cursor, ViewCube presets,
 * keyboard panning, and both `PerspectiveCamera` & `OrthographicCamera` support.
 */
export class OrbitControls extends EventDispatcher {
  readonly object: PerspectiveCamera | OrthographicCamera;
  readonly domElement: HTMLElement;
  readonly target = new Vector3();

  private readonly engineCam: EngineCamera;
  private readonly inner: EngineOrbitControls;
  private targetDirty = false;

  constructor(
    object: PerspectiveCamera | OrthographicCamera,
    domElement: HTMLElement,
    options: OrbitControlsOptions = {},
  ) {
    super();
    this.object = object;
    this.domElement = domElement;
    const isOrtho = object instanceof OrthographicCamera;
    const halfH = isOrtho
      ? Math.max(0.1, Math.abs(object.top - object.bottom) * 0.5 / Math.max(0.01, object.zoom))
      : 5;
    this.engineCam = new EngineCamera({
      position: [object.position.x, object.position.y, object.position.z],
      target: [0, 0, 0],
      fov: isOrtho ? 45 : object.fov,
      aspect: isOrtho
        ? Math.max(0.01, Math.abs(object.right - object.left) / Math.max(1e-5, Math.abs(object.top - object.bottom)))
        : object.aspect,
      near: object.near,
      far: object.far,
      projection: isOrtho ? 'orthographic' : 'perspective',
      orthoHalfHeight: halfH,
    });
    const userOnChange = options.onChange;
    this.inner = new EngineOrbitControls(this.engineCam, domElement, {
      ...options,
      onChange: () => {
        userOnChange?.();
        this.dispatchEvent({ type: 'change' });
      },
    });
    this.target._onChange = () => {
      this.targetDirty = true;
    };
    this.syncToThreeCamera();
  }

  get enabled(): boolean { return this.inner.enabled; }
  set enabled(v: boolean) { this.inner.enabled = v; }
  get enableDamping(): boolean { return this.inner.enableDamping; }
  set enableDamping(v: boolean) { this.inner.enableDamping = v; }
  get dampingFactor(): number { return this.inner.dampingFactor; }
  set dampingFactor(v: number) { this.inner.dampingFactor = v; }
  get enableRotate(): boolean { return this.inner.enableRotate; }
  set enableRotate(v: boolean) { this.inner.enableRotate = v; }
  get enableZoom(): boolean { return this.inner.enableZoom; }
  set enableZoom(v: boolean) { this.inner.enableZoom = v; }
  get enablePan(): boolean { return this.inner.enablePan; }
  set enablePan(v: boolean) { this.inner.enablePan = v; }
  get zoomToCursor(): boolean { return this.inner.zoomToCursor; }
  set zoomToCursor(v: boolean) { this.inner.zoomToCursor = v; }
  get autoRotate(): boolean { return this.inner.autoRotate; }
  set autoRotate(v: boolean) { this.inner.autoRotate = v; }
  get autoRotateSpeed(): number { return this.inner.autoRotateSpeed; }
  set autoRotateSpeed(v: number) { this.inner.autoRotateSpeed = v; }
  get minDistance(): number { return this.inner.minDistance; }
  set minDistance(v: number) { this.inner.minDistance = v; }
  get maxDistance(): number { return this.inner.maxDistance; }
  set maxDistance(v: number) { this.inner.maxDistance = v; }
  get minPolarAngle(): number { return this.inner.minPolarAngle; }
  set minPolarAngle(v: number) { this.inner.minPolarAngle = v; }
  get maxPolarAngle(): number { return this.inner.maxPolarAngle; }
  set maxPolarAngle(v: number) { this.inner.maxPolarAngle = v; }
  get minAzimuthAngle(): number { return this.inner.minAzimuthAngle; }
  set minAzimuthAngle(v: number) { this.inner.minAzimuthAngle = v; }
  get maxAzimuthAngle(): number { return this.inner.maxAzimuthAngle; }
  set maxAzimuthAngle(v: number) { this.inner.maxAzimuthAngle = v; }
  get keyPanSpeed(): number { return this.inner.keyPanSpeed; }
  set keyPanSpeed(v: number) { this.inner.keyPanSpeed = v; }
  get isFlying(): boolean { return this.inner.isFlying; }

  getPolarAngle(): number { return this.inner.getPolarAngle(); }
  getAzimuthalAngle(): number { return this.inner.getAzimuthalAngle(); }
  getDistance(): number { return this.inner.getDistance(); }

  saveState(): void { this.inner.saveState(); }

  reset(durationSec = 0): void {
    this.inner.reset(durationSec);
    if (durationSec <= 0) this.syncToThreeCamera();
  }

  setViewPreset(preset: OrbitViewPreset, options?: OrbitViewPresetOptions): void {
    this.inner.setViewPreset(preset, options);
    if ((options?.durationSec ?? 0.45) <= 0) this.syncToThreeCamera();
  }

  flyTo(options: OrbitFlyToOptions): void {
    this.inner.flyTo(options);
    if ((options.durationSec ?? 0.75) <= 0) this.syncToThreeCamera();
  }

  focusBounds(box: Box3, padding = 1.25, instant = false): void {
    this.inner.focusBounds(
      [box.min.x, box.min.y, box.min.z],
      [box.max.x, box.max.y, box.max.z],
      padding,
      instant,
    );
    if (instant) this.syncToThreeCamera();
  }

  listenToKeyEvents(target: EventTarget): void { this.inner.listenToKeyEvents(target); }
  stopListenToKeyEvents(): void { this.inner.stopListenToKeyEvents(); }

  update(deltaSec = 1 / 60): boolean {
    if (this.targetDirty) {
      this.targetDirty = false;
      this.inner.setOrbit(
        this.inner.getDistance(),
        this.inner.getAzimuthalAngle(),
        this.inner.getPolarAngle(),
        [this.target.x, this.target.y, this.target.z],
      );
    }
    this.inner.update(deltaSec);
    this.syncToThreeCamera();
    return true;
  }

  dispose(): void {
    this.inner.dispose();
  }

  private syncToThreeCamera(): void {
    const p = this.engineCam.position;
    const t = this.inner.target;
    this.target._onChange = undefined;
    this.target.set(t[0], t[1], t[2]);
    this.target._onChange = () => {
      this.targetDirty = true;
    };
    this.targetDirty = false;

    this.object.position.set(p[0], p[1], p[2]);
    this.object.lookAt(t[0], t[1], t[2]);
    if (this.object instanceof OrthographicCamera) {
      const baseHalfH = Math.max(1e-5, Math.abs(this.object.top - this.object.bottom) * 0.5);
      this.object.zoom = baseHalfH / Math.max(1e-5, this.engineCam.orthoHalfHeight);
      this.object.updateProjectionMatrix();
    }
    this.object.updateMatrixWorld();
  }
}
