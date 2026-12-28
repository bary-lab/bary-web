import {
  extractFrustumPlanesWebGPU,
  mat4LookAtRH,
  mat4Multiply,
  mat4OrthoWebGPU,
  mat4PerspectiveWebGPU,
  normalize3,
  type ColorRGB,
  type Vec3Tuple,
} from '../math/types.js';

export const MAX_POINT_LIGHTS = 32;
export const POINT_LIGHT_STRIDE_BYTES = 64; // 4 x vec4f (packs Point, Spot, RectArea & DiskArea in zero extra bytes)
export const SPOT_SHADOW_MAP_SIZE = 1024;
export const SPOT_SHADOW_UNIFORM_BYTES = 80; // mat4x4f (64 B) + vec4f params (16 B), 16-byte WGSL aligned
/** Near-cascade frustum extent ratio relative to the far directional shadow extent (`3.57×` sharper hero shadows). */
export const SHADOW_NEAR_CASCADE_RATIO = 0.28;

/** CIE 1979 luminous efficacy (683 lm/W), matching Khronos `KHR_lights_punctual`, Blender 5.x Cycles, and `bary` v2.5.4+. */
export const KHR_LUMENS_PER_WATT = 683.0;

/**
 * Converts a Khronos `KHR_lights_punctual` photometric intensity (`cd` for Point/Spot,
 * `lx` for Directional) into linear radiometric intensity (`W/sr` or `W/m²`), matching `bary` 1:1.
 */
export function khrPunctualToRadiometric(photometricIntensity: number): number {
  if (!Number.isFinite(photometricIntensity) || photometricIntensity <= 0) return 0;
  return photometricIntensity / KHR_LUMENS_PER_WATT;
}

/**
 * Physical radiometric lighting unit converters matching Blender Cycles, glTF `KHR_lights_punctual`,
 * and `bary` native engine units (`Watts`, `Lumens`, `Candela`, `Lux`) 1:1.
 */
export function wattsToPointCandela(watts: number): number {
  const w = Number.isFinite(watts) ? Math.max(0, watts) : 0;
  return w / (4 * Math.PI);
}

/** Converts radiant power in Watts over an area emitter (`width * height` or `pi * r^2`) into radiance (`W / (sr * m^2)`). */
export function wattsToAreaRadiance(watts: number, areaM2: number): number {
  const w = Number.isFinite(watts) ? Math.max(0, watts) : 0;
  const a = Number.isFinite(areaM2) ? Math.max(1e-4, areaM2) : 1;
  return w / (Math.PI * a);
}

/** Converts isotropic luminous flux in Lumens (`lm`) into luminous intensity in Candela (`cd = lm / 4π`). */
export function lumensToCandela(lumens: number): number {
  const lm = Number.isFinite(lumens) ? Math.max(0, lumens) : 0;
  return lm / (4 * Math.PI);
}

/** Converts solar/directional illuminance in Lux (`lx`) into physical directional irradiance. */
export function luxToDirectionalIntensity(lux: number, efficacyLmPerW = 100): number {
  const lx = Number.isFinite(lux) ? Math.max(0, lux) : 0;
  const eff = Number.isFinite(efficacyLmPerW) ? Math.max(1, efficacyLmPerW) : 100;
  return lx / eff;
}

export interface NishitaSunLightResult {
  /** World-space light travel direction FROM sun TOWARD scene (unit vector). */
  direction: Vec3Tuple;
  /** World-space unit vector pointing TOWARD the sun disk. */
  toSun: Vec3Tuple;
  /** Rayleigh + Mie + Ozone air-mass attenuated linear RGB transmittance color. */
  color: ColorRGB;
  /** Physical directional irradiance scaled by `ambientIntensity` and horizon fade. */
  intensity: number;
  /** Atmospheric optical air mass (Kasten & Young approximation). */
  airMass: number;
}

/**
 * Computes physical Nishita Rayleigh/Mie/Ozone solar direction, air-mass color transmittance,
 * and directional intensity matching native `bary` (`crates/bary-render/src/types.rs`) 1:1.
 */
export function computeNishitaSunLight(
  elevationDeg = 32,
  azimuthDeg = 38,
  options: { turbidity?: number; ozone?: number; ambientIntensity?: number } = {},
): NishitaSunLightResult {
  const el = Number.isFinite(elevationDeg) ? Math.max(-15, Math.min(90, elevationDeg)) : 32;
  const az = Number.isFinite(azimuthDeg) ? azimuthDeg : 38;
  const elRad = (el * Math.PI) / 180;
  const azRad = (az * Math.PI) / 180;
  const toSun = normalize3(
    -Math.cos(elRad) * Math.cos(azRad),
    Math.sin(elRad),
    Math.cos(elRad) * Math.sin(azRad),
  );
  const direction: Vec3Tuple = [-toSun[0], -toSun[1], -toSun[2]];
  const sunY = Math.max(0.02, toSun[1]);
  const airMass = 1 / (sunY + 0.15 * Math.pow(Math.max(0.5, sunY * 90 + 3.885), -1.253));
  const turb = Number.isFinite(options.turbidity) ? Math.max(1.2, Math.min(10, options.turbidity!)) : 2.4;
  const oz = Number.isFinite(options.ozone) ? Math.max(0, Math.min(3, options.ozone!)) : 1.0;
  const betaR = 0.058 + 0.021 * turb * 0.55 + 0.006 * oz;
  const betaG = 0.135 + 0.021 * turb * 0.55 + 0.018 * oz;
  const betaB = 0.331 + 0.021 * turb * 0.55 + 0.001 * oz;
  const color: ColorRGB = [
    Math.exp(-betaR * airMass * 0.88),
    Math.exp(-betaG * airMass * 0.88),
    Math.exp(-betaB * airMass * 0.88),
  ];
  const amb = Number.isFinite(options.ambientIntensity) ? Math.max(0.25, options.ambientIntensity!) : 0.58;
  const horizonFade = el <= -2 ? 0 : el < 2 ? (el + 2) / 4 : 1;
  const intensity = 3.8 * amb * horizonFade;
  return { direction, toSun, color, intensity, airMass };
}

export interface DirectionalLightConfig {
  /** World-space direction FROM light TOWARD scene (normalized internally). */
  direction: Vec3Tuple;
  color: ColorRGB;
  intensity: number;
  castShadow: boolean;
  shadowExtent: number;
  /** Depth-space bias for shadow comparison (prevents acne on shallow slopes). */
  shadowBias: number;
  /** World-space normal offset bias scaled by slope & shadow texel factor (prevents acne without Peter Panning). */
  normalBias: number;
  /** PCSS contact-hardening penumbra softness multiplier (`0` = crisp, `1` = natural sun, `2..4` = soft studio, default `1.0`). */
  shadowSoftness?: number;
}

export interface HemisphereLightConfig {
  skyColor: ColorRGB;
  groundColor: ColorRGB;
  intensity: number;
}

export interface PointLightConfig {
  position: Vec3Tuple;
  color: ColorRGB;
  intensity: number;
  range: number;
  /** Optional light subtype (`'point'` default, `'spot'`, `'rectArea'`, or `'diskArea'`). */
  kind?: 'point' | 'spot' | 'rectArea' | 'diskArea';
  /** World-space forward beam/emitter direction FROM light TOWARD target (normalized internally). */
  direction?: Vec3Tuple;
  /** Spot inner cone half-angle in radians (full intensity inside this cone, default `0`). */
  innerConeAngle?: number;
  /** Spot outer cone half-angle in radians (zero intensity beyond this cone, default `PI/4`). */
  outerConeAngle?: number;
  /** Physical emitter width in meters (`RectArea`) or diameter (`DiskArea`). */
  width?: number;
  /** Physical emitter height in meters (`RectArea`, defaults to `width` for `DiskArea`). */
  height?: number;
  /** Optional local up orientation hint for `RectArea` lights (default `[0, 1, 0]`). */
  up?: Vec3Tuple;
  /** Gridded softbox beam spread angle in degrees (`5..180`, default `180` = full cosine hemisphere). */
  spreadDeg?: number;
  /** Whether this spotlight casts a real-time perspective depth shadow map (default `false`). */
  castShadow?: boolean;
}

export interface SpotLightConfig {
  position: Vec3Tuple;
  /** World-space forward beam direction FROM spot light TOWARD target (normalized internally). */
  direction: Vec3Tuple;
  color: ColorRGB;
  intensity: number;
  range: number;
  /** Inner cone half-angle in radians (`0..outerConeAngle`, default `0`). */
  innerConeAngle?: number;
  /** Outer cone half-angle in radians (`innerConeAngle..PI/2`, default `PI/4`). */
  outerConeAngle?: number;
  /** Cast a real-time `1024×1024` perspective depth shadow map (8-tap IGN Vogel PCF, default `false`). */
  castShadow?: boolean;
}

export interface RectAreaLightConfig {
  position: Vec3Tuple;
  /** World-space direction the softbox emits toward (normalized internally). */
  direction: Vec3Tuple;
  color: ColorRGB;
  /** Surface radiance in `W / (sr · m²)` (matching `bary` v2.5+ `LightKind::RectArea`). */
  intensity: number;
  /** Softbox width in meters (min `0.02`, default `1.0`). */
  width: number;
  /** Softbox height in meters (min `0.02`, default `1.0`). */
  height: number;
  /** Attenuation range in meters (default `60`). */
  range?: number;
  /** Optional local up orientation hint (default `[0, 1, 0]`). */
  up?: Vec3Tuple;
  /** Gridded softbox beam spread cone in degrees (`5..180`, default `180`). */
  spreadDeg?: number;
}

export interface DiskAreaLightConfig {
  position: Vec3Tuple;
  /** World-space direction the beauty dish emits toward (normalized internally). */
  direction: Vec3Tuple;
  color: ColorRGB;
  /** Surface radiance in `W / (sr · m²)` (matching `bary` v2.5+ `LightKind::DiskArea`). */
  intensity: number;
  /** Emitter disk diameter in meters (min `0.02`, default `1.0`). */
  diameter: number;
  /** Attenuation range in meters (default `60`). */
  range?: number;
  /** Gridded softbox beam spread cone in degrees (`5..180`, default `180`). */
  spreadDeg?: number;
}

function cross3(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Encodes an arbitrary area-light `up` orientation hint into a single signed roll angle (`radians`)
 * relative to the canonical tangent basis around `direction`, matching WGSL reconstruction 1:1
 * so `RectArea` and `DiskArea` pack into the existing 64-byte `PointLightGPU` slot with zero growth.
 */
export function computeAreaLightRollRad(direction: Vec3Tuple, up?: Vec3Tuple): number {
  const dn = normalize3(direction[0], direction[1], direction[2]);
  const dir: Vec3Tuple = dn[0] === 0 && dn[1] === 0 && dn[2] === 0 ? [0, -1, 0] : dn;
  if (!up) return 0;
  const un = normalize3(up[0], up[1], up[2]);
  if ((un[0] === 0 && un[1] === 0 && un[2] === 0) || Math.abs(dot3(un, dir)) > 0.99) {
    return 0;
  }
  const canonUp: Vec3Tuple = Math.abs(dir[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  const u0Raw = cross3(canonUp, dir);
  const u0 = normalize3(u0Raw[0], u0Raw[1], u0Raw[2]);
  const v0Raw = cross3(dir, u0);
  const v0 = normalize3(v0Raw[0], v0Raw[1], v0Raw[2]);

  const uReqRaw = cross3(un, dir);
  const uReq = normalize3(uReqRaw[0], uReqRaw[1], uReqRaw[2]);
  return Math.atan2(dot3(uReq, v0), dot3(uReq, u0));
}

/**
 * Reconstructs the orthonormal `(U, V, N)` basis from a normalized emitter direction and `rollRad`,
 * mirroring the WGSL shader reconstruction 1:1.
 */
export function reconstructAreaLightBasis(
  direction: Vec3Tuple,
  rollRad = 0,
): { u: Vec3Tuple; v: Vec3Tuple; n: Vec3Tuple } {
  const dn = normalize3(direction[0], direction[1], direction[2]);
  const n: Vec3Tuple = dn[0] === 0 && dn[1] === 0 && dn[2] === 0 ? [0, -1, 0] : dn;
  const canonUp: Vec3Tuple = Math.abs(n[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  const u0Raw = cross3(canonUp, n);
  const u0 = normalize3(u0Raw[0], u0Raw[1], u0Raw[2]);
  const v0Raw = cross3(n, u0);
  const v0 = normalize3(v0Raw[0], v0Raw[1], v0Raw[2]);
  const c = Math.cos(rollRad);
  const s = Math.sin(rollRad);
  const u = normalize3(u0[0] * c + v0[0] * s, u0[1] * c + v0[1] * s, u0[2] * c + v0[2] * s);
  const vRaw = cross3(n, u);
  const v = normalize3(vRaw[0], vRaw[1], vRaw[2]);
  return { u, v, n };
}

/**
 * Evaluates Frostbite bounded solid-angle diffuse irradiance and emitter front-side masking for a
 * `RectArea` or `DiskArea` light, matching `shaders.ts` & `bary 2.5.27` `pbr.wgsl` 1:1.
 */
export function evaluateAreaLightIrradiance(
  kind: 'rectArea' | 'diskArea',
  worldPos: Vec3Tuple,
  lightPos: Vec3Tuple,
  direction: Vec3Tuple,
  width: number,
  height: number,
  spreadDeg = 180,
  range = 60,
  up?: Vec3Tuple,
): { solidAngle: number; frontFacing: boolean; closestDist: number } {
  const roll = computeAreaLightRollRad(direction, up);
  const { u, v, n } = reconstructAreaLightBasis(direction, roll);
  const rel: Vec3Tuple = [
    worldPos[0] - lightPos[0],
    worldPos[1] - lightPos[1],
    worldPos[2] - lightPos[2],
  ];
  const planeD = dot3(rel, n);
  if (planeD <= 0.001) {
    return { solidAngle: 0, frontFacing: false, closestDist: Math.hypot(rel[0], rel[1], rel[2]) };
  }
  const hw = Math.max(0.01, width * 0.5);
  const hh = Math.max(0.01, (kind === 'diskArea' ? width : height) * 0.5);
  const area = kind === 'diskArea' ? Math.PI * hw * hw : 4 * hw * hh;
  let du = dot3(rel, u);
  let dv = dot3(rel, v);
  if (kind === 'rectArea') {
    du = Math.max(-hw, Math.min(hw, du));
    dv = Math.max(-hh, Math.min(hh, dv));
  } else {
    const rLen = Math.hypot(du, dv);
    if (rLen > hw) {
      const sc = hw / rLen;
      du *= sc;
      dv *= sc;
    }
  }
  const px = lightPos[0] + u[0] * du + v[0] * dv;
  const py = lightPos[1] + u[1] * du + v[1] * dv;
  const pz = lightPos[2] + u[2] * du + v[2] * dv;
  const tx = px - worldPos[0];
  const ty = py - worldPos[1];
  const tz = pz - worldPos[2];
  const dist = Math.max(0.05, Math.hypot(tx, ty, tz));
  const cosEmit = Math.max(0, -(tx * n[0] + ty * n[1] + tz * n[2]) / dist);
  const rAtt = Math.max(0, Math.min(1, 1 - Math.pow(dist / Math.max(0.1, range), 4)));
  const clampedSpread = Math.max(5, Math.min(180, spreadDeg));
  const cosHalf = Math.cos(((clampedSpread * 0.5) * Math.PI) / 180);
  let spreadAtt = 1;
  if (cosHalf > -0.99) {
    const edge1 = Math.min(cosHalf + 0.15, 0.999);
    const t = Math.max(0, Math.min(1, (cosEmit - cosHalf) / Math.max(edge1 - cosHalf, 1e-5)));
    spreadAtt = t * t * (3 - 2 * t);
  }
  const solidAngle = ((area * cosEmit) / (dist * dist + area / Math.PI)) * (rAtt * rAtt) * spreadAtt;
  return { solidAngle, frontFacing: true, closestDist: dist };
}

export interface TightShadowFrustumResult {
  viewMatrix: Float32Array;
  projMatrix: Float32Array;
  viewProjMatrix: Float32Array;
  frustumPlanes: Float32Array;
  left: number;
  right: number;
  bottom: number;
  top: number;
  near: number;
  far: number;
  texelWorldSize: number;
}

/**
 * Computes a tight orthographic WebGPU shadow frustum enclosing a world-space scene AABB
 * with texel-snapping stabilization so shadow depth precision is never wasted across huge empty volumes.
 */
export function computeTightShadowFrustum(
  direction: Vec3Tuple,
  aabbMin: Vec3Tuple,
  aabbMax: Vec3Tuple,
  options: {
    padding?: number;
    shadowMapSize?: number;
    outView?: Float32Array;
    outProj?: Float32Array;
    outViewProj?: Float32Array;
    outPlanes?: Float32Array;
  } = {},
): TightShadowFrustumResult {
  const viewMatrix = options.outView ?? new Float32Array(16);
  const projMatrix = options.outProj ?? new Float32Array(16);
  const viewProjMatrix = options.outViewProj ?? new Float32Array(16);
  const frustumPlanes = options.outPlanes ?? new Float32Array(24);
  const shadowMapSize = Math.max(64, options.shadowMapSize ?? 2048);
  const padding = Math.max(0, options.padding ?? 0.05);

  const minX = Math.min(aabbMin[0], aabbMax[0]);
  const minY = Math.min(aabbMin[1], aabbMax[1]);
  const minZ = Math.min(aabbMin[2], aabbMax[2]);
  const maxX = Math.max(aabbMin[0], aabbMax[0]);
  const maxY = Math.max(aabbMin[1], aabbMax[1]);
  const maxZ = Math.max(aabbMin[2], aabbMax[2]);

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const halfDiag = Math.max(0.5, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5);

  const d = normalize3(direction[0], direction[1], direction[2]);
  const dir: Vec3Tuple = d[0] === 0 && d[1] === 0 && d[2] === 0 ? [0, -1, 0] : d;
  const backDist = halfDiag * 2.0 + 2.0;
  const focus: Vec3Tuple = [cx, cy, cz];
  const eye: Vec3Tuple = [
    cx - dir[0] * backDist,
    cy - dir[1] * backDist,
    cz - dir[2] * backDist,
  ];
  const up: Vec3Tuple = Math.abs(dir[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];
  mat4LookAtRH(viewMatrix, eye, focus, up);

  let lsMinX = Infinity;
  let lsMaxX = -Infinity;
  let lsMinY = Infinity;
  let lsMaxY = -Infinity;
  let lsMinZ = Infinity;
  let lsMaxZ = -Infinity;

  const xs = [minX, maxX];
  const ys = [minY, maxY];
  const zs = [minZ, maxZ];
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        const wx = xs[ix];
        const wy = ys[iy];
        const wz = zs[iz];
        const lx = viewMatrix[0] * wx + viewMatrix[4] * wy + viewMatrix[8] * wz + viewMatrix[12];
        const ly = viewMatrix[1] * wx + viewMatrix[5] * wy + viewMatrix[9] * wz + viewMatrix[13];
        const lz = viewMatrix[2] * wx + viewMatrix[6] * wy + viewMatrix[10] * wz + viewMatrix[14];
        if (lx < lsMinX) lsMinX = lx;
        if (lx > lsMaxX) lsMaxX = lx;
        if (ly < lsMinY) lsMinY = ly;
        if (ly > lsMaxY) lsMaxY = ly;
        if (lz < lsMinZ) lsMinZ = lz;
        if (lz > lsMaxZ) lsMaxZ = lz;
      }
    }
  }

  const spanX = Math.max(lsMaxX - lsMinX, 0.25);
  const spanY = Math.max(lsMaxY - lsMinY, 0.25);
  const spanZ = Math.max(lsMaxZ - lsMinZ, 0.25);
  const padX = spanX * padding;
  const padY = spanY * padding;
  const padZ = Math.max(spanZ * padding, 0.5);

  let left = lsMinX - padX;
  let right = lsMaxX + padX;
  let bottom = lsMinY - padY;
  let top = lsMaxY + padY;

  // Texel-snap XY bounds to eliminate shadow edge shimmer when scene bounds shift subtly
  const width = right - left;
  const height = top - bottom;
  const texelX = width / shadowMapSize;
  const texelY = height / shadowMapSize;
  left = Math.floor(left / texelX) * texelX;
  right = left + width;
  bottom = Math.floor(bottom / texelY) * texelY;
  top = bottom + height;

  // In right-handed lookAt space, points in front of light eye have negative Z
  const near = Math.max(0.05, -lsMaxZ - padZ);
  const far = Math.max(near + 0.5, -lsMinZ + padZ);

  mat4OrthoWebGPU(projMatrix, left, right, bottom, top, near, far);
  mat4Multiply(viewProjMatrix, projMatrix, viewMatrix);
  extractFrustumPlanesWebGPU(frustumPlanes, viewProjMatrix);

  const texelWorldSize = Math.max(width, height) / shadowMapSize;
  return {
    viewMatrix,
    projMatrix,
    viewProjMatrix,
    frustumPlanes,
    left,
    right,
    bottom,
    top,
    near,
    far,
    texelWorldSize,
  };
}

/**
 * Computes the orthographic PCSS (Percentage-Closer Soft Shadows, Fernando 2005)
 * variable penumbra radius in shadow-map texels, matching `sampleShadowVogel12` in WGSL 1:1.
 *
 * Right at contact (`receiverDepth ≈ avgBlockerDepth`), the filter tightens to `0.85` texels
 * for crisp contact shadows; as blocker-to-receiver separation grows, the penumbra widens smoothly
 * up to `max(0.85, 11.0 * softness)` texels.
 */
export function computePcssPenumbraTexels(
  receiverDepth: number,
  avgBlockerDepth: number,
  softness = 1.0,
): number {
  const s = Number.isFinite(softness) ? Math.max(0.0, Math.min(4.0, softness)) : 1.0;
  if (s <= 0.0 || !Number.isFinite(receiverDepth) || !Number.isFinite(avgBlockerDepth)) {
    return 0.85;
  }
  const receiverDelta = Math.max(receiverDepth - avgBlockerDepth, 0.0);
  const maxTexels = Math.max(0.85, 11.0 * s);
  return Math.max(0.85, Math.min(maxTexels, 0.85 + receiverDelta * 135.0 * s));
}

export interface ShadowCascadeMatrices {
  nearViewProj: Float32Array;
  farViewProj: Float32Array;
  nearTexelWorldSize: number;
  farTexelWorldSize: number;
}

export interface SpotShadowMatrixResult {
  viewMatrix: Float32Array;
  projMatrix: Float32Array;
  viewProjMatrix: Float32Array;
  frustumPlanes: Float32Array;
  fovYRad: number;
  near: number;
  far: number;
}

/**
 * Computes a tight WebGPU perspective (`Z ∈ [0, 1]`) shadow frustum & 6 culling planes
 * matching a physical spotlight's outer cone angle and attenuation range.
 */
export function computeSpotShadowMatrix(
  spot: Pick<PointLightConfig, 'position' | 'direction' | 'outerConeAngle' | 'range'>,
  out: {
    view?: Float32Array;
    proj?: Float32Array;
    viewProj?: Float32Array;
    planes?: Float32Array;
  } = {},
): SpotShadowMatrixResult {
  const viewMatrix = out.view ?? new Float32Array(16);
  const projMatrix = out.proj ?? new Float32Array(16);
  const viewProjMatrix = out.viewProj ?? new Float32Array(16);
  const frustumPlanes = out.planes ?? new Float32Array(24);

  const rawDir = spot.direction
    ? normalize3(spot.direction[0], spot.direction[1], spot.direction[2])
    : ([0, -1, 0] as Vec3Tuple);
  const dir: Vec3Tuple =
    rawDir[0] === 0 && rawDir[1] === 0 && rawDir[2] === 0 ? [0, -1, 0] : rawDir;
  const eye: Vec3Tuple = [spot.position[0], spot.position[1], spot.position[2]];
  const focus: Vec3Tuple = [eye[0] + dir[0], eye[1] + dir[1], eye[2] + dir[2]];
  const up: Vec3Tuple = Math.abs(dir[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];

  const outerHalf = Number.isFinite(spot.outerConeAngle)
    ? Math.max(0.04, Math.min(Math.PI * 0.46, spot.outerConeAngle!))
    : Math.PI * 0.25;
  const fovYRad = Math.min(Math.PI * 0.92, outerHalf * 2.04);
  const far = Math.max(1.0, Number.isFinite(spot.range) ? spot.range : 30.0);
  const near = Math.max(0.05, Math.min(0.5, far * 0.005));

  mat4LookAtRH(viewMatrix, eye, focus, up);
  mat4PerspectiveWebGPU(projMatrix, fovYRad, 1.0, near, far);
  mat4Multiply(viewProjMatrix, projMatrix, viewMatrix);
  extractFrustumPlanesWebGPU(frustumPlanes, viewProjMatrix);

  return { viewMatrix, projMatrix, viewProjMatrix, frustumPlanes, fovYRad, near, far };
}

/**
 * Pure CPU mirror of the 2-cascade side-by-side `4096×2048` shadow atlas selection in WGSL.
 * Maps Cascade 0 (near hero) strictly into `u ∈ [0.0005, 0.4995]` and Cascade 1 (far world)
 * strictly into `u ∈ [0.5005, 0.9995]` with zero mid-atlas seam bleed.
 */
export function selectShadowCascadeAtlasUV(
  worldPos: Vec3Tuple,
  nearViewProj: Float32Array,
  farViewProj: Float32Array,
  ditherNoise = 0.5,
): { cascade: 0 | 1 | -1; u: number; v: number; depth: number } {
  const project = (m: Float32Array) => {
    const cx = m[0] * worldPos[0] + m[4] * worldPos[1] + m[8] * worldPos[2] + m[12];
    const cy = m[1] * worldPos[0] + m[5] * worldPos[1] + m[9] * worldPos[2] + m[13];
    const cz = m[2] * worldPos[0] + m[6] * worldPos[1] + m[10] * worldPos[2] + m[14];
    const cw = m[3] * worldPos[0] + m[7] * worldPos[1] + m[11] * worldPos[2] + m[15];
    const invW = 1.0 / Math.max(Math.abs(cw), 1e-5);
    const px = cx * invW;
    const py = cy * invW;
    const pz = cz * invW;
    return { u: px * 0.5 + 0.5, v: 0.5 - py * 0.5, z: pz };
  };

  const p0 = project(nearViewProj);
  const nearEdge = Math.min(Math.min(p0.u, 1.0 - p0.u), Math.min(p0.v, 1.0 - p0.v));
  const thresh = 0.03 + Math.max(0.0, Math.min(1.0, ditherNoise)) * 0.10;
  if (nearEdge > thresh && p0.z >= 0.0 && p0.z <= 1.0) {
    return {
      cascade: 0,
      u: Math.max(0.0005, Math.min(0.4995, p0.u * 0.5)),
      v: Math.max(0.001, Math.min(0.999, p0.v)),
      depth: p0.z,
    };
  }

  const p1 = project(farViewProj);
  const farIn =
    p1.u >= 0.002 && p1.u <= 0.998 && p1.v >= 0.002 && p1.v <= 0.998 && p1.z >= 0.0 && p1.z <= 1.0;
  if (farIn) {
    return {
      cascade: 1,
      u: Math.max(0.5005, Math.min(0.9995, 0.5 + p1.u * 0.5)),
      v: Math.max(0.001, Math.min(0.999, p1.v)),
      depth: p1.z,
    };
  }
  return { cascade: -1, u: 0.5, v: 0.5, depth: 1.0 };
}

export class LightRig {
  directional: DirectionalLightConfig = {
    direction: normalize3(-0.55, -0.85, -0.45),
    color: [1.0, 0.96, 0.90],
    intensity: 2.8,
    castShadow: true,
    shadowExtent: 58,
    shadowBias: 0.0014,
    normalBias: 0.025,
    shadowSoftness: 1.0,
  };

  hemisphere: HemisphereLightConfig = {
    skyColor: [0.32, 0.45, 0.68],
    groundColor: [0.10, 0.09, 0.12],
    intensity: 0.95,
  };

  readonly pointLights: PointLightConfig[] = [];
  readonly pointLightsGPU = new Float32Array(MAX_POINT_LIGHTS * 16);
  readonly shadowViewMatrix = new Float32Array(16);
  readonly shadowProjMatrix = new Float32Array(16);
  readonly shadowViewProjMatrix = new Float32Array(16);
  readonly shadowFrustumPlanes = new Float32Array(24);
  readonly shadowNearViewMatrix = new Float32Array(16);
  readonly shadowNearProjMatrix = new Float32Array(16);
  readonly shadowNearViewProjMatrix = new Float32Array(16);

  /** Latest world-space shadow-map texel width (updated by `computeShadowMatrix` / `fitShadowFrustumToAABB`). */
  shadowTexelWorldSize = (58 * 2) / 2048;
  /** Latest world-space near-cascade texel width (updated by `computeShadowCascades`). */
  shadowNearTexelWorldSize = (58 * 2 * SHADOW_NEAR_CASCADE_RATIO) / 2048;

  private tightBounds: { min: Vec3Tuple; max: Vec3Tuple; padding: number } | null = null;

  setDirectionalLight(partial: Partial<DirectionalLightConfig>): this {
    Object.assign(this.directional, partial);
    if (partial.direction) {
      this.directional.direction = normalize3(
        partial.direction[0],
        partial.direction[1],
        partial.direction[2],
      );
    }
    return this;
  }

  setHemisphereLight(partial: Partial<HemisphereLightConfig>): this {
    Object.assign(this.hemisphere, partial);
    return this;
  }

  /** Pins shadow frustum fitting to a tight world-space scene AABB for maximum depth precision. */
  setShadowBoundsFromAABB(min: Vec3Tuple, max: Vec3Tuple, padding = 0.05): this {
    this.tightBounds = {
      min: [min[0], min[1], min[2]],
      max: [max[0], max[1], max[2]],
      padding,
    };
    return this;
  }

  clearShadowBounds(): this {
    this.tightBounds = null;
    return this;
  }

  /** Immediately computes a tight orthographic shadow frustum enclosing `[aabbMin, aabbMax]`. */
  fitShadowFrustumToAABB(
    aabbMin: Vec3Tuple,
    aabbMax: Vec3Tuple,
    padding = 0.05,
    shadowMapSize = 2048,
  ): TightShadowFrustumResult {
    const res = computeTightShadowFrustum(this.directional.direction, aabbMin, aabbMax, {
      padding,
      shadowMapSize,
      outView: this.shadowViewMatrix,
      outProj: this.shadowProjMatrix,
      outViewProj: this.shadowViewProjMatrix,
      outPlanes: this.shadowFrustumPlanes,
    });
    this.shadowTexelWorldSize = res.texelWorldSize;
    return res;
  }

  addPointLight(light: PointLightConfig): number {
    if (this.pointLights.length >= MAX_POINT_LIGHTS) {
      throw new Error(`Exceeded maximum local lights (${MAX_POINT_LIGHTS})`);
    }
    const kind = light.kind ?? 'point';
    const rawDir = light.direction
      ? normalize3(light.direction[0], light.direction[1], light.direction[2])
      : ([0, -1, 0] as Vec3Tuple);
    const dir: Vec3Tuple = rawDir[0] === 0 && rawDir[1] === 0 && rawDir[2] === 0 ? [0, -1, 0] : rawDir;
    const outer = Math.max(1e-3, Math.min(Math.PI * 0.5, light.outerConeAngle ?? Math.PI * 0.25));
    const inner = Math.max(0, Math.min(outer - 1e-4, light.innerConeAngle ?? 0));
    const width = Math.max(0.02, light.width ?? 1.0);
    const height = Math.max(0.02, light.height ?? width);
    const spreadDeg = Math.max(5, Math.min(180, light.spreadDeg ?? 180));
    this.pointLights.push({
      position: [...light.position],
      color: [...light.color],
      intensity: light.intensity,
      range: light.range,
      kind,
      direction: dir,
      innerConeAngle: inner,
      outerConeAngle: outer,
      width,
      height,
      up: light.up ? [...light.up] : undefined,
      spreadDeg,
      castShadow: Boolean(light.castShadow),
    });
    return this.pointLights.length - 1;
  }

  /** Adds a physical spotlight with Khronos `KHR_lights_punctual` inner/outer cone attenuation. */
  addSpotLight(light: SpotLightConfig): number {
    return this.addPointLight({
      position: light.position,
      direction: light.direction,
      color: light.color,
      intensity: light.intensity,
      range: light.range,
      kind: 'spot',
      innerConeAngle: light.innerConeAngle,
      outerConeAngle: light.outerConeAngle,
      castShadow: light.castShadow,
    });
  }

  /**
   * Returns the index of the active shadow-casting spotlight, or `-1` when none cast shadows.
   * When `focusPos` (e.g. `camera.target`) is provided, selects the active shadow-casting spotlight
   * closest to `focusPos` (breaking ties by lowest light index) so multi-room / multi-hero scenes
   * automatically track the viewer instead of locking onto spotlight index 0.
   */
  findShadowCastingSpotIndex(focusPos?: Vec3Tuple): number {
    const n = Math.min(this.pointLights.length, MAX_POINT_LIGHTS);
    const useFocus =
      focusPos !== undefined &&
      Number.isFinite(focusPos[0]) &&
      Number.isFinite(focusPos[1]) &&
      Number.isFinite(focusPos[2]);
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < n; i++) {
      const l = this.pointLights[i];
      if (l.kind === 'spot' && l.castShadow && l.intensity > 0 && l.range > 0) {
        if (!useFocus) return i;
        const dx = l.position[0] - focusPos[0];
        const dy = l.position[1] - focusPos[1];
        const dz = l.position[2] - focusPos[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }
    return bestIdx;
  }

  /** Adds a physical oriented rectangular softbox area light (Frostbite solid-angle + Karis 2013 specular). */
  addRectAreaLight(light: RectAreaLightConfig): number {
    return this.addPointLight({
      position: light.position,
      direction: light.direction,
      color: light.color,
      intensity: light.intensity,
      range: light.range ?? 60,
      kind: 'rectArea',
      width: Math.max(0.02, light.width),
      height: Math.max(0.02, light.height),
      up: light.up,
      spreadDeg: light.spreadDeg ?? 180,
    });
  }

  /** Adds a physical oriented circular disk softbox / beauty dish area light. */
  addDiskAreaLight(light: DiskAreaLightConfig): number {
    const d = Math.max(0.02, light.diameter);
    return this.addPointLight({
      position: light.position,
      direction: light.direction,
      color: light.color,
      intensity: light.intensity,
      range: light.range ?? 60,
      kind: 'diskArea',
      width: d,
      height: d,
      spreadDeg: light.spreadDeg ?? 180,
    });
  }

  clearPointLights(): void {
    this.pointLights.length = 0;
  }

  packPointLights(): Float32Array {
    this.pointLightsGPU.fill(0);
    const n = Math.min(this.pointLights.length, MAX_POINT_LIGHTS);
    for (let i = 0; i < n; i++) {
      const l = this.pointLights[i];
      const o = i * 16;
      const dir = l.direction ?? [0, -1, 0];
      this.pointLightsGPU[o] = l.position[0];
      this.pointLightsGPU[o + 1] = l.position[1];
      this.pointLightsGPU[o + 2] = l.position[2];
      this.pointLightsGPU[o + 3] = Math.max(0.1, l.range);
      this.pointLightsGPU[o + 4] = l.color[0];
      this.pointLightsGPU[o + 5] = l.color[1];
      this.pointLightsGPU[o + 6] = l.color[2];
      this.pointLightsGPU[o + 7] = l.intensity;
      this.pointLightsGPU[o + 8] = dir[0];
      this.pointLightsGPU[o + 9] = dir[1];
      this.pointLightsGPU[o + 10] = dir[2];
      if (l.kind === 'rectArea' || l.kind === 'diskArea') {
        const hw = Math.max(0.01, (l.width ?? 1.0) * 0.5);
        const hh = Math.max(0.01, (l.kind === 'diskArea' ? (l.width ?? 1.0) : (l.height ?? 1.0)) * 0.5);
        const spread = Math.max(5, Math.min(180, l.spreadDeg ?? 180));
        const cosHalfSpread = Math.cos(((spread * 0.5) * Math.PI) / 180);
        const rollRad = l.kind === 'rectArea' ? computeAreaLightRollRad(dir, l.up) : 0.0;
        this.pointLightsGPU[o + 11] = hw;
        this.pointLightsGPU[o + 12] = hh;
        this.pointLightsGPU[o + 13] = l.kind === 'rectArea' ? 2.0 : 3.0;
        this.pointLightsGPU[o + 14] = cosHalfSpread;
        this.pointLightsGPU[o + 15] = rollRad;
      } else {
        const isSpot = l.kind === 'spot';
        const outer = Math.max(1e-3, Math.min(Math.PI * 0.5, l.outerConeAngle ?? Math.PI * 0.25));
        const inner = Math.max(0, Math.min(outer - 1e-4, l.innerConeAngle ?? 0));
        this.pointLightsGPU[o + 11] = Math.cos(inner);
        this.pointLightsGPU[o + 12] = Math.cos(outer);
        this.pointLightsGPU[o + 13] = isSpot ? 1.0 : 0.0;
        this.pointLightsGPU[o + 14] = 0.0;
        this.pointLightsGPU[o + 15] = 0.0;
      }
    }
    return this.pointLightsGPU;
  }

  computeShadowMatrix(
    focus: Vec3Tuple = [0, 0, 0],
    extent = this.directional.shadowExtent,
    shadowMapSize = 2048,
  ): Float32Array {
    if (this.tightBounds) {
      return this.fitShadowFrustumToAABB(
        this.tightBounds.min,
        this.tightBounds.max,
        this.tightBounds.padding,
        shadowMapSize,
      ).viewProjMatrix;
    }

    const d = normalize3(
      this.directional.direction[0],
      this.directional.direction[1],
      this.directional.direction[2],
    );
    const dist = extent * 1.6;
    const eye: Vec3Tuple = [
      focus[0] - d[0] * dist,
      focus[1] - d[1] * dist,
      focus[2] - d[2] * dist,
    ];
    const up: Vec3Tuple = Math.abs(d[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];
    mat4LookAtRH(this.shadowViewMatrix, eye, focus, up);
    mat4OrthoWebGPU(this.shadowProjMatrix, -extent, extent, -extent, extent, 1.0, dist * 2.8);
    mat4Multiply(this.shadowViewProjMatrix, this.shadowProjMatrix, this.shadowViewMatrix);
    extractFrustumPlanesWebGPU(this.shadowFrustumPlanes, this.shadowViewProjMatrix);
    this.shadowTexelWorldSize = (extent * 2) / Math.max(64, shadowMapSize);
    return this.shadowViewProjMatrix;
  }

  /**
   * Computes both directional CSM cascades:
   * - Cascade 0 (`nearViewProj`): texel-snapped `0.28×` tight hero frustum (`3.57×` sharper shadows)
   * - Cascade 1 (`farViewProj`): full-scene far frustum (preserving `fitShadowFrustumToAABB` if set)
   */
  computeShadowCascades(
    focus: Vec3Tuple = [0, 0, 0],
    extent = this.directional.shadowExtent,
    shadowMapSize = 2048,
    nearRatio = SHADOW_NEAR_CASCADE_RATIO,
  ): ShadowCascadeMatrices {
    const farViewProj = this.computeShadowMatrix(focus, extent, shadowMapSize);
    const clampedRatio = Number.isFinite(nearRatio) ? Math.max(0.1, Math.min(0.6, nearRatio)) : SHADOW_NEAR_CASCADE_RATIO;
    const farHalfSpan = (this.shadowTexelWorldSize * Math.max(64, shadowMapSize)) * 0.5;
    const nearExtent = Math.max(1.5, farHalfSpan * clampedRatio);

    const d = normalize3(
      this.directional.direction[0],
      this.directional.direction[1],
      this.directional.direction[2],
    );
    const dist = Math.max(farHalfSpan, extent) * 1.6;
    const up: Vec3Tuple = Math.abs(d[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];

    // Texel-snap focus in light-view space to eliminate shadow swimming when panning/orbiting
    const eyeRaw: Vec3Tuple = [
      focus[0] - d[0] * dist,
      focus[1] - d[1] * dist,
      focus[2] - d[2] * dist,
    ];
    mat4LookAtRH(this.shadowNearViewMatrix, eyeRaw, focus, up);
    const texelWorld = (nearExtent * 2) / Math.max(64, shadowMapSize);
    const v = this.shadowNearViewMatrix;
    const lx = v[0] * focus[0] + v[4] * focus[1] + v[8] * focus[2] + v[12];
    const ly = v[1] * focus[0] + v[5] * focus[1] + v[9] * focus[2] + v[13];
    const snapX = Math.floor(lx / texelWorld) * texelWorld;
    const snapY = Math.floor(ly / texelWorld) * texelWorld;
    const ox = lx - snapX;
    const oy = ly - snapY;
    mat4OrthoWebGPU(
      this.shadowNearProjMatrix,
      -nearExtent + ox,
      nearExtent + ox,
      -nearExtent + oy,
      nearExtent + oy,
      1.0,
      dist * 2.8,
    );
    mat4Multiply(this.shadowNearViewProjMatrix, this.shadowNearProjMatrix, this.shadowNearViewMatrix);
    this.shadowNearTexelWorldSize = texelWorld;
    return {
      nearViewProj: this.shadowNearViewProjMatrix,
      farViewProj,
      nearTexelWorldSize: this.shadowNearTexelWorldSize,
      farTexelWorldSize: this.shadowTexelWorldSize,
    };
  }
}
