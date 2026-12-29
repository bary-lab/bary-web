import { BaryError } from '../errors.js';
import type { ColorRGB, ColorRGBA, QuatTuple, Vec3Tuple } from '../math/types.js';

export const BARY_SCENE_IR_SCHEMA = 'bary.scene.v1' as const;
export const BARY_SCENE_IR_VERSION = '1.0.0' as const;

export type IRGenerator = 'bary' | 'bary-studio';
export type IRHdriPreset =
  | 'studio'
  | 'sunset'
  | 'night'
  | 'neutral'
  | 'studio_gradient'
  | 'nishita_physical'
  | 'studio_softbox_dome'
  | 'night_city_glow'
  | 'black_studio'
  | (string & {});
export type IRLightKind = 'directional' | 'point' | 'spot' | 'rectArea' | 'diskArea';
export type IRLightUnit = 'legacy' | 'watts' | 'candela' | 'lux';
export type IRAlphaMode = 'opaque' | 'mask' | 'blend';
export type IRToneMapping = 'agx-punchy' | 'agx' | 'aces' | 'neutral';
export type IRGeometryKind =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'plane'
  | 'torus'
  | 'gltfRef'
  | 'meshInline';
export type IRGeometryParamValue = number | boolean | string | number[];
export type IRPhysicsBodyType = 'static' | 'dynamic' | 'kinematic';
export type IRAnimationPath = 'translation' | 'rotation' | 'scale';
export type IRAnimationInterpolation = 'linear' | 'step' | 'cubic';

export interface IRAnimationChannel {
  nodeId: string;
  path: IRAnimationPath;
  interpolation?: IRAnimationInterpolation;
  times: number[];
  /** Flattened keyframe values (stride 3 for `translation`/`scale`, stride 4 unit quaternion for `rotation`). */
  values: number[];
}

export interface IRAnimationClip {
  id: string;
  name: string;
  duration: number;
  loop?: boolean;
  channels: IRAnimationChannel[];
}

export interface IRMeta {
  name: string;
  generator: IRGenerator;
  upAxis: 'Y';
  units: 'meters';
  createdAt?: string;
}

export interface IREnvironment {
  background: ColorRGB;
  ambientIntensity: number;
  exposure: number;
  hdriPreset?: IRHdriPreset;
  toneMapping?: IRToneMapping;
  fogColor?: ColorRGB;
  fogDensity?: number;
  fogHeightFalloff?: number;
  fogAnisotropy?: number;
  bloomIntensity?: number;
  bloomThreshold?: number;
  vignette?: number;
  chromaticAberration?: number;
  filmGrain?: number;
  backgroundRotation?: number;
  sunElevationDeg?: number;
  sunAzimuthDeg?: number;
}

export type IRCameraProjection = 'perspective' | 'orthographic';

export interface IRCamera {
  id: string;
  name: string;
  position: Vec3Tuple;
  target: Vec3Tuple;
  up: Vec3Tuple;
  fovDeg: number;
  near: number;
  far: number;
  projection?: IRCameraProjection;
  orthoHalfHeight?: number;
  shiftX?: number;
  shiftY?: number;
  /** Thin-lens depth-of-field focus plane distance in meters (`> 0`). */
  dofFocusDistance?: number;
  /** Thin-lens depth-of-field aperture f-stop (`[0.5, 64]`, e.g. `1.8`, `2.8`). */
  dofFStop?: number;
  active: boolean;
}

export interface IRLight {
  id: string;
  name: string;
  kind: IRLightKind;
  color: ColorRGB;
  intensity: number;
  /** Physical photometric/radiometric unit matching native `bary` (`'legacy'` when omitted). */
  unit?: IRLightUnit;
  position?: Vec3Tuple;
  direction?: Vec3Tuple;
  range?: number;
  innerConeDeg?: number;
  outerConeDeg?: number;
  /** Physical emitter `[width, height]` in meters for `rectArea` or `[diameter, diameter]` for `diskArea`. */
  size?: [number, number];
  /** Local up orientation hint for `rectArea` lights. */
  up?: Vec3Tuple;
  /** Gridded softbox beam spread angle in degrees (`5..180`, default `180`). */
  spreadDeg?: number;
  castShadow?: boolean;
}

export interface IRTexture {
  id: string;
  name: string;
  width: number;
  height: number;
  srgb: boolean;
  dataUri: string;
}

export interface IRMaterial {
  id: string;
  name: string;
  baseColor: ColorRGBA;
  metallic: number;
  roughness: number;
  emissive?: ColorRGB;
  emissiveStrength?: number;
  ior?: number;
  transmission?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  unlit?: boolean;
  sheen?: number;
  sheenColor?: ColorRGB;
  sheenRoughness?: number;
  anisotropy?: number;
  anisotropyRotation?: number;
  specularFactor?: number;
  specularColor?: ColorRGB;
  iridescence?: number;
  iridescenceIor?: number;
  iridescenceThickness?: number;
  thicknessFactor?: number;
  attenuationDistance?: number;
  attenuationColor?: ColorRGB;
  dispersion?: number;
  subsurface?: number;
  subsurfaceColor?: ColorRGB;
  subsurfaceRadius?: Vec3Tuple;
  normalScale?: number;
  alphaMode?: IRAlphaMode;
  alphaCutoff?: number;
  doubleSided?: boolean;
  albedoTextureId?: string;
  normalTextureId?: string;
  metallicRoughnessTextureId?: string;
  emissiveTextureId?: string;
  anisotropyTextureId?: string;
}

export interface IRGeometry {
  kind: IRGeometryKind;
  params?: Record<string, IRGeometryParamValue>;
  uri?: string;
  boundsMin?: Vec3Tuple;
  boundsMax?: Vec3Tuple;
}

export interface IRPhysics {
  bodyType: IRPhysicsBodyType;
  mass: number;
}

export interface IRNode {
  id: string;
  name: string;
  parentId: string | null;
  position: Vec3Tuple;
  rotationQuat: QuatTuple;
  scale: Vec3Tuple;
  visible: boolean;
  grounded?: boolean;
  materialId?: string | null;
  geometry?: IRGeometry;
  physics?: IRPhysics;
  tags?: string[];
}

export interface BarySceneIR {
  schema: typeof BARY_SCENE_IR_SCHEMA;
  version: string;
  meta: IRMeta;
  environment: IREnvironment;
  cameras: IRCamera[];
  lights: IRLight[];
  materials: IRMaterial[];
  textures?: IRTexture[];
  nodes: IRNode[];
  animations?: IRAnimationClip[];
}

export interface IRValidationIssue {
  path: string;
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface IRParseResult {
  ok: boolean;
  value?: BarySceneIR;
  errors: IRValidationIssue[];
  warnings: IRValidationIssue[];
}

export interface SerializeSceneIROptions {
  /** Number of spaces for indentation (default: 2). */
  indent?: number;
  /** Sort `cameras`, `lights`, `materials`, and `nodes` arrays by `id` for canonical Git diffs (default: false). */
  sortCollectionsById?: boolean;
}

const VALID_GENERATORS = new Set<string>(['bary', 'bary-studio']);
const VALID_HDRI_PRESETS = new Set<string>([
  'studio',
  'sunset',
  'night',
  'neutral',
  'studio_gradient',
  'nishita_physical',
  'studio_softbox_dome',
  'night_city_glow',
  'black_studio',
]);
const VALID_LIGHT_KINDS = new Set<string>(['directional', 'point', 'spot', 'rectArea', 'diskArea']);
const VALID_LIGHT_UNITS = new Set<string>(['legacy', 'watts', 'candela', 'lux']);
const IR_LUMENS_PER_WATT = 683.0;
const VALID_ALPHA_MODES = new Set<string>(['opaque', 'mask', 'blend']);
const VALID_TONE_MAPPINGS = new Set<string>(['agx-punchy', 'agx', 'aces', 'neutral']);
const VALID_GEOMETRY_KINDS = new Set<string>([
  'box',
  'sphere',
  'cylinder',
  'plane',
  'torus',
  'gltfRef',
  'meshInline',
]);
const VALID_BODY_TYPES = new Set<string>(['static', 'dynamic', 'kinematic']);
const VALID_ANIM_PATHS = new Set<string>(['translation', 'rotation', 'scale']);
const VALID_ANIM_INTERP = new Set<string>(['linear', 'step', 'cubic']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function checkTuple(
  v: unknown,
  len: number,
  path: string,
  errors: IRValidationIssue[],
): v is number[] {
  if (!Array.isArray(v) || v.length !== len) {
    errors.push({
      path,
      code: 'INVALID_TUPLE',
      message: `Expected tuple of ${len} finite numbers.`,
      severity: 'error',
    });
    return false;
  }
  let ok = true;
  for (let i = 0; i < len; i++) {
    if (!isFiniteNumber(v[i])) {
      errors.push({
        path: `${path}[${i}]`,
        code: 'NON_FINITE',
        message: `Expected finite number, got ${String(v[i])}.`,
        severity: 'error',
      });
      ok = false;
    }
  }
  return ok;
}

/**
 * Converts a `BarySceneIR` light's `(intensity, unit, kind, size)` into the exact radiometric
 * quantity used by both native `bary` (`Light::effective_radiometric_intensity`) and `bary-web`:
 * - `directional`: irradiance (`W/m²`)
 * - `point` / `spot`: radiant intensity (`W/sr`)
 * - `rectArea` / `diskArea`: surface radiance (`W/(sr·m²)`)
 */
export function irLightEffectiveRadiometricIntensity(
  light: Pick<IRLight, 'kind' | 'intensity' | 'unit' | 'size'>,
): number {
  const v = isFiniteNumber(light.intensity) ? Math.max(0, light.intensity) : 0;
  const unit = light.unit ?? 'legacy';
  if (unit === 'legacy') return v;
  const area =
    light.kind === 'rectArea'
      ? Math.max(0.02, light.size?.[0] ?? 1.5) * Math.max(0.02, light.size?.[1] ?? 1.0)
      : light.kind === 'diskArea'
        ? Math.PI * (Math.max(0.02, light.size?.[0] ?? 1.2) * 0.5) ** 2
        : 1.0;
  if (unit === 'watts') {
    if (light.kind === 'directional') return v;
    if (light.kind === 'rectArea' || light.kind === 'diskArea') return v / (Math.PI * area);
    return v / (4 * Math.PI);
  }
  if (unit === 'candela') {
    if (light.kind === 'rectArea' || light.kind === 'diskArea') return v / (IR_LUMENS_PER_WATT * area);
    return v / IR_LUMENS_PER_WATT;
  }
  if (unit === 'lux') {
    if (light.kind === 'rectArea' || light.kind === 'diskArea') return v / (IR_LUMENS_PER_WATT * Math.PI);
    return v / IR_LUMENS_PER_WATT;
  }
  return v;
}

/**
 * Computes deterministic local-space AABB bounds for any `IRGeometry`.
 */
export function computeGeometryLocalBounds(geometry: IRGeometry): { min: Vec3Tuple; max: Vec3Tuple } {
  if (
    geometry.boundsMin &&
    geometry.boundsMax &&
    geometry.boundsMin.every(Number.isFinite) &&
    geometry.boundsMax.every(Number.isFinite)
  ) {
    return {
      min: [geometry.boundsMin[0], geometry.boundsMin[1], geometry.boundsMin[2]],
      max: [geometry.boundsMax[0], geometry.boundsMax[1], geometry.boundsMax[2]],
    };
  }

  const p = geometry.params ?? {};
  switch (geometry.kind) {
    case 'box': {
      const sizeArr = Array.isArray(p.size) && p.size.length >= 3 && p.size.every(isFiniteNumber) ? p.size : null;
      const hx = (isFiniteNumber(p.width) ? Math.abs(p.width) : sizeArr ? Math.abs(sizeArr[0]) : 1) * 0.5;
      const hy = (isFiniteNumber(p.height) ? Math.abs(p.height) : sizeArr ? Math.abs(sizeArr[1]) : 1) * 0.5;
      const hz = (isFiniteNumber(p.depth) ? Math.abs(p.depth) : sizeArr ? Math.abs(sizeArr[2]) : 1) * 0.5;
      return { min: [-hx, -hy, -hz], max: [hx, hy, hz] };
    }
    case 'sphere': {
      const r = isFiniteNumber(p.radius) ? Math.abs(p.radius) : 0.5;
      return { min: [-r, -r, -r], max: [r, r, r] };
    }
    case 'cylinder': {
      const rFallback = isFiniteNumber(p.radius) ? Math.abs(p.radius) : 0.5;
      const rTop = isFiniteNumber(p.radiusTop) ? Math.abs(p.radiusTop) : rFallback;
      const rBot = isFiniteNumber(p.radiusBottom) ? Math.abs(p.radiusBottom) : rFallback;
      const r = Math.max(rTop, rBot);
      const hy = (isFiniteNumber(p.height) ? Math.abs(p.height) : 1) * 0.5;
      return { min: [-r, -hy, -r], max: [r, hy, r] };
    }
    case 'plane': {
      const hx = (isFiniteNumber(p.width) ? Math.abs(p.width) : 10) * 0.5;
      const hz = (isFiniteNumber(p.depth) ? Math.abs(p.depth) : isFiniteNumber(p.height) ? Math.abs(p.height) : 10) * 0.5;
      return { min: [-hx, 0, -hz], max: [hx, 0, hz] };
    }
    case 'torus': {
      const radius = isFiniteNumber(p.majorRadius)
        ? Math.abs(p.majorRadius)
        : isFiniteNumber(p.radius)
          ? Math.abs(p.radius)
          : 0.7;
      const tube = isFiniteNumber(p.minorRadius)
        ? Math.abs(p.minorRadius)
        : isFiniteNumber(p.tube)
          ? Math.abs(p.tube)
          : 0.24;
      const outer = radius + tube;
      return { min: [-outer, -tube, -outer], max: [outer, tube, outer] };
    }
    case 'meshInline': {
      if (Array.isArray(p.positions) && p.positions.length >= 3) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let i = 0; i + 2 < p.positions.length; i += 3) {
          const x = p.positions[i], y = p.positions[i + 1], z = p.positions[i + 2];
          if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) continue;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
        if (Number.isFinite(minX)) {
          return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
        }
      }
      return { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
    }
    case 'gltfRef':
    default:
      return { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
  }
}

/**
 * Strictly validates an unknown input against the `bary.scene.v1` contract.
 * Catches missing references, duplicate IDs, NaN/Inf values, invalid camera near/far planes,
 * and hierarchy cycles.
 */
export function validateSceneIR(input: unknown): IRParseResult {
  const errors: IRValidationIssue[] = [];
  const warnings: IRValidationIssue[] = [];

  if (!isPlainObject(input)) {
    errors.push({
      path: '$',
      code: 'INVALID_ROOT',
      message: 'Scene IR root must be a JSON object.',
      severity: 'error',
    });
    return { ok: false, errors, warnings };
  }

  if (input.schema !== BARY_SCENE_IR_SCHEMA) {
    errors.push({
      path: '$.schema',
      code: 'INVALID_SCHEMA',
      message: `Expected schema "${BARY_SCENE_IR_SCHEMA}", got ${JSON.stringify(input.schema)}.`,
      severity: 'error',
    });
  }

  if (typeof input.version !== 'string' || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(input.version)) {
    errors.push({
      path: '$.version',
      code: 'INVALID_VERSION',
      message: `Expected semver string (e.g. "1.0.0"), got ${JSON.stringify(input.version)}.`,
      severity: 'error',
    });
  }

  // meta
  if (!isPlainObject(input.meta)) {
    errors.push({ path: '$.meta', code: 'MISSING_META', message: 'Missing meta object.', severity: 'error' });
  } else {
    const m = input.meta;
    if (typeof m.name !== 'string' || m.name.trim().length === 0) {
      errors.push({ path: '$.meta.name', code: 'INVALID_META_NAME', message: 'meta.name must be a non-empty string.', severity: 'error' });
    }
    if (typeof m.generator !== 'string' || !VALID_GENERATORS.has(m.generator)) {
      errors.push({
        path: '$.meta.generator',
        code: 'INVALID_GENERATOR',
        message: `meta.generator must be "bary" or "bary-studio", got ${JSON.stringify(m.generator)}.`,
        severity: 'error',
      });
    }
    if (m.upAxis !== 'Y') {
      errors.push({ path: '$.meta.upAxis', code: 'INVALID_UP_AXIS', message: 'meta.upAxis must be "Y".', severity: 'error' });
    }
    if (m.units !== 'meters') {
      errors.push({ path: '$.meta.units', code: 'INVALID_UNITS', message: 'meta.units must be "meters".', severity: 'error' });
    }
    if (m.createdAt !== undefined && typeof m.createdAt !== 'string') {
      errors.push({ path: '$.meta.createdAt', code: 'INVALID_CREATED_AT', message: 'meta.createdAt must be an ISO-8601 string.', severity: 'error' });
    }
  }

  // environment
  if (!isPlainObject(input.environment)) {
    errors.push({ path: '$.environment', code: 'MISSING_ENVIRONMENT', message: 'Missing environment object.', severity: 'error' });
  } else {
    const env = input.environment;
    checkTuple(env.background, 3, '$.environment.background', errors);
    if (!isFiniteNumber(env.ambientIntensity) || env.ambientIntensity < 0) {
      errors.push({
        path: '$.environment.ambientIntensity',
        code: 'INVALID_AMBIENT',
        message: 'environment.ambientIntensity must be a finite number >= 0.',
        severity: 'error',
      });
    }
    if (!isFiniteNumber(env.exposure) || env.exposure <= 0) {
      errors.push({
        path: '$.environment.exposure',
        code: 'INVALID_EXPOSURE',
        message: 'environment.exposure must be a finite number > 0.',
        severity: 'error',
      });
    }
    if (env.hdriPreset !== undefined) {
      const validPreset =
        typeof env.hdriPreset === 'string' &&
        (VALID_HDRI_PRESETS.has(env.hdriPreset) || /\.(hdr|exr|ktx2|png|jpg|jpeg|webp)$/i.test(env.hdriPreset));
      if (!validPreset) {
        errors.push({
          path: '$.environment.hdriPreset',
          code: 'INVALID_HDRI_PRESET',
          message: `environment.hdriPreset must be a known preset or HDRI asset path.`,
          severity: 'error',
        });
      }
    }
    if (env.toneMapping !== undefined) {
      if (typeof env.toneMapping !== 'string' || !VALID_TONE_MAPPINGS.has(env.toneMapping)) {
        errors.push({
          path: '$.environment.toneMapping',
          code: 'INVALID_TONE_MAPPING',
          message: `environment.toneMapping must be agx-punchy|agx|aces|neutral, got ${JSON.stringify(env.toneMapping)}.`,
          severity: 'error',
        });
      }
    }
    if (env.fogColor !== undefined) {
      checkTuple(env.fogColor, 3, '$.environment.fogColor', errors);
    }
    if (env.fogDensity !== undefined && (!isFiniteNumber(env.fogDensity) || env.fogDensity < 0)) {
      errors.push({
        path: '$.environment.fogDensity',
        code: 'INVALID_FOG_DENSITY',
        message: 'environment.fogDensity must be a finite number >= 0.',
        severity: 'error',
      });
    }
    if (env.fogHeightFalloff !== undefined && (!isFiniteNumber(env.fogHeightFalloff) || env.fogHeightFalloff < 0)) {
      errors.push({
        path: '$.environment.fogHeightFalloff',
        code: 'INVALID_FOG_HEIGHT_FALLOFF',
        message: 'environment.fogHeightFalloff must be a finite number >= 0.',
        severity: 'error',
      });
    }
    if (env.fogAnisotropy !== undefined && (!isFiniteNumber(env.fogAnisotropy) || env.fogAnisotropy < -0.95 || env.fogAnisotropy > 0.95)) {
      errors.push({
        path: '$.environment.fogAnisotropy',
        code: 'INVALID_FOG_ANISOTROPY',
        message: 'environment.fogAnisotropy must be a finite number in [-0.95, 0.95].',
        severity: 'error',
      });
    }
    if (env.bloomIntensity !== undefined && (!isFiniteNumber(env.bloomIntensity) || env.bloomIntensity < 0)) {
      errors.push({
        path: '$.environment.bloomIntensity',
        code: 'INVALID_BLOOM_INTENSITY',
        message: 'environment.bloomIntensity must be a finite number >= 0.',
        severity: 'error',
      });
    }
    if (env.bloomThreshold !== undefined && (!isFiniteNumber(env.bloomThreshold) || env.bloomThreshold < 0)) {
      errors.push({
        path: '$.environment.bloomThreshold',
        code: 'INVALID_BLOOM_THRESHOLD',
        message: 'environment.bloomThreshold must be a finite number >= 0.',
        severity: 'error',
      });
    }
    if (env.vignette !== undefined && (!isFiniteNumber(env.vignette) || env.vignette < 0 || env.vignette > 1)) {
      errors.push({
        path: '$.environment.vignette',
        code: 'INVALID_VIGNETTE',
        message: 'environment.vignette must be a finite number in [0, 1].',
        severity: 'error',
      });
    }
    if (
      env.chromaticAberration !== undefined &&
      (!isFiniteNumber(env.chromaticAberration) || env.chromaticAberration < 0 || env.chromaticAberration > 0.05)
    ) {
      errors.push({
        path: '$.environment.chromaticAberration',
        code: 'INVALID_CHROMATIC_ABERRATION',
        message: 'environment.chromaticAberration must be a finite number in [0, 0.05].',
        severity: 'error',
      });
    }
    if (env.filmGrain !== undefined && (!isFiniteNumber(env.filmGrain) || env.filmGrain < 0 || env.filmGrain > 1)) {
      errors.push({
        path: '$.environment.filmGrain',
        code: 'INVALID_FILM_GRAIN',
        message: 'environment.filmGrain must be a finite number in [0, 1].',
        severity: 'error',
      });
    }
    if (env.backgroundRotation !== undefined && !isFiniteNumber(env.backgroundRotation)) {
      errors.push({
        path: '$.environment.backgroundRotation',
        code: 'INVALID_BACKGROUND_ROTATION',
        message: 'environment.backgroundRotation must be a finite number (radians).',
        severity: 'error',
      });
    }
    if (
      env.sunElevationDeg !== undefined &&
      (!isFiniteNumber(env.sunElevationDeg) || env.sunElevationDeg < -15 || env.sunElevationDeg > 90)
    ) {
      errors.push({
        path: '$.environment.sunElevationDeg',
        code: 'INVALID_SUN_ELEVATION',
        message: 'environment.sunElevationDeg must be a finite number in [-15, 90].',
        severity: 'error',
      });
    }
    if (
      env.sunAzimuthDeg !== undefined &&
      (!isFiniteNumber(env.sunAzimuthDeg) || env.sunAzimuthDeg < -360 || env.sunAzimuthDeg > 360)
    ) {
      errors.push({
        path: '$.environment.sunAzimuthDeg',
        code: 'INVALID_SUN_AZIMUTH',
        message: 'environment.sunAzimuthDeg must be a finite number in [-360, 360].',
        severity: 'error',
      });
    }
  }

  // cameras
  const cameraIds = new Set<string>();
  if (!Array.isArray(input.cameras)) {
    errors.push({ path: '$.cameras', code: 'INVALID_CAMERAS', message: 'cameras must be an array.', severity: 'error' });
  } else {
    let activeCount = 0;
    for (let i = 0; i < input.cameras.length; i++) {
      const c = input.cameras[i];
      const base = `$.cameras[${i}]`;
      if (!isPlainObject(c)) {
        errors.push({ path: base, code: 'INVALID_CAMERA', message: 'Camera entry must be an object.', severity: 'error' });
        continue;
      }
      if (typeof c.id !== 'string' || c.id.length === 0) {
        errors.push({ path: `${base}.id`, code: 'INVALID_ID', message: 'Camera id must be a non-empty string.', severity: 'error' });
      } else if (cameraIds.has(c.id)) {
        errors.push({ path: `${base}.id`, code: 'DUPLICATE_ID', message: `Duplicate camera id "${c.id}".`, severity: 'error' });
      } else {
        cameraIds.add(c.id);
      }
      if (typeof c.name !== 'string') {
        errors.push({ path: `${base}.name`, code: 'INVALID_NAME', message: 'Camera name must be a string.', severity: 'error' });
      }
      checkTuple(c.position, 3, `${base}.position`, errors);
      checkTuple(c.target, 3, `${base}.target`, errors);
      if (checkTuple(c.up, 3, `${base}.up`, errors)) {
        const len = Math.hypot(c.up[0], c.up[1], c.up[2]);
        if (len < 1e-6) {
          errors.push({ path: `${base}.up`, code: 'DEGENERATE_UP', message: 'Camera up vector cannot be zero.', severity: 'error' });
        }
      }
      if (!isFiniteNumber(c.fovDeg) || c.fovDeg <= 0 || c.fovDeg >= 180) {
        errors.push({ path: `${base}.fovDeg`, code: 'INVALID_FOV', message: 'Camera fovDeg must be in (0, 180).', severity: 'error' });
      }
      if (!isFiniteNumber(c.near) || c.near <= 0) {
        errors.push({ path: `${base}.near`, code: 'INVALID_NEAR', message: 'Camera near plane must be > 0.', severity: 'error' });
      }
      if (!isFiniteNumber(c.far) || (isFiniteNumber(c.near) && c.far <= c.near)) {
        errors.push({ path: `${base}.far`, code: 'INVALID_FAR', message: 'Camera far plane must be finite and > near.', severity: 'error' });
      }
      if (c.projection !== undefined && c.projection !== 'perspective' && c.projection !== 'orthographic') {
        errors.push({ path: `${base}.projection`, code: 'INVALID_PROJECTION', message: 'Camera projection must be perspective|orthographic.', severity: 'error' });
      }
      if (c.orthoHalfHeight !== undefined && (!isFiniteNumber(c.orthoHalfHeight) || c.orthoHalfHeight <= 0)) {
        errors.push({ path: `${base}.orthoHalfHeight`, code: 'INVALID_ORTHO_SIZE', message: 'Camera orthoHalfHeight must be finite > 0.', severity: 'error' });
      }
      if (c.shiftX !== undefined && (!isFiniteNumber(c.shiftX) || Math.abs(c.shiftX) > 2)) {
        errors.push({ path: `${base}.shiftX`, code: 'INVALID_SHIFT', message: 'Camera shiftX must be finite in [-2, 2].', severity: 'error' });
      }
      if (c.shiftY !== undefined && (!isFiniteNumber(c.shiftY) || Math.abs(c.shiftY) > 2)) {
        errors.push({ path: `${base}.shiftY`, code: 'INVALID_SHIFT', message: 'Camera shiftY must be finite in [-2, 2].', severity: 'error' });
      }
      if (c.dofFocusDistance !== undefined && (!isFiniteNumber(c.dofFocusDistance) || c.dofFocusDistance <= 0)) {
        errors.push({ path: `${base}.dofFocusDistance`, code: 'INVALID_DOF_FOCUS', message: 'Camera dofFocusDistance must be finite > 0.', severity: 'error' });
      }
      if (c.dofFStop !== undefined && (!isFiniteNumber(c.dofFStop) || c.dofFStop < 0.5 || c.dofFStop > 64)) {
        errors.push({ path: `${base}.dofFStop`, code: 'INVALID_DOF_FSTOP', message: 'Camera dofFStop must be finite in [0.5, 64].', severity: 'error' });
      }
      if (typeof c.active !== 'boolean') {
        errors.push({ path: `${base}.active`, code: 'INVALID_ACTIVE', message: 'Camera active must be boolean.', severity: 'error' });
      } else if (c.active) {
        activeCount++;
      }
    }
    if (input.cameras.length > 0 && activeCount === 0) {
      warnings.push({ path: '$.cameras', code: 'NO_ACTIVE_CAMERA', message: 'No camera is marked active.', severity: 'warning' });
    } else if (activeCount > 1) {
      warnings.push({ path: '$.cameras', code: 'MULTIPLE_ACTIVE_CAMERAS', message: `${activeCount} cameras are marked active.`, severity: 'warning' });
    }
  }

  // lights
  const lightIds = new Set<string>();
  if (!Array.isArray(input.lights)) {
    errors.push({ path: '$.lights', code: 'INVALID_LIGHTS', message: 'lights must be an array.', severity: 'error' });
  } else {
    for (let i = 0; i < input.lights.length; i++) {
      const l = input.lights[i];
      const base = `$.lights[${i}]`;
      if (!isPlainObject(l)) {
        errors.push({ path: base, code: 'INVALID_LIGHT', message: 'Light entry must be an object.', severity: 'error' });
        continue;
      }
      if (typeof l.id !== 'string' || l.id.length === 0) {
        errors.push({ path: `${base}.id`, code: 'INVALID_ID', message: 'Light id must be a non-empty string.', severity: 'error' });
      } else if (lightIds.has(l.id)) {
        errors.push({ path: `${base}.id`, code: 'DUPLICATE_ID', message: `Duplicate light id "${l.id}".`, severity: 'error' });
      } else {
        lightIds.add(l.id);
      }
      if (typeof l.name !== 'string') {
        errors.push({ path: `${base}.name`, code: 'INVALID_NAME', message: 'Light name must be a string.', severity: 'error' });
      }
      if (typeof l.kind !== 'string' || !VALID_LIGHT_KINDS.has(l.kind)) {
        errors.push({ path: `${base}.kind`, code: 'INVALID_LIGHT_KIND', message: 'Light kind must be directional|point|spot|rectArea|diskArea.', severity: 'error' });
      }
      if (checkTuple(l.color, 3, `${base}.color`, errors)) {
        if (l.color[0] < 0 || l.color[1] < 0 || l.color[2] < 0) {
          errors.push({ path: `${base}.color`, code: 'NEGATIVE_COLOR', message: 'Light color channels must be >= 0.', severity: 'error' });
        }
      }
      if (!isFiniteNumber(l.intensity) || l.intensity < 0) {
        errors.push({ path: `${base}.intensity`, code: 'INVALID_INTENSITY', message: 'Light intensity must be a finite number >= 0.', severity: 'error' });
      }
      if (l.unit !== undefined && (typeof l.unit !== 'string' || !VALID_LIGHT_UNITS.has(l.unit))) {
        errors.push({ path: `${base}.unit`, code: 'INVALID_LIGHT_UNIT', message: 'Light unit must be legacy|watts|candela|lux.', severity: 'error' });
      }
      if (l.position !== undefined) checkTuple(l.position, 3, `${base}.position`, errors);
      if (l.direction !== undefined) checkTuple(l.direction, 3, `${base}.direction`, errors);
      if (l.range !== undefined) {
        if (!isFiniteNumber(l.range) || (l.kind === 'directional' ? l.range < 0 : l.range <= 0)) {
          errors.push({
            path: `${base}.range`,
            code: 'INVALID_RANGE',
            message: l.kind === 'directional' ? 'Directional light range must be >= 0.' : 'Light range must be > 0.',
            severity: 'error',
          });
        }
      }
      if (l.innerConeDeg !== undefined && (!isFiniteNumber(l.innerConeDeg) || l.innerConeDeg < 0 || l.innerConeDeg >= 90)) {
        errors.push({ path: `${base}.innerConeDeg`, code: 'INVALID_CONE', message: 'Light innerConeDeg must be in [0, 90).', severity: 'error' });
      }
      if (l.outerConeDeg !== undefined && (!isFiniteNumber(l.outerConeDeg) || l.outerConeDeg <= 0 || l.outerConeDeg > 90)) {
        errors.push({ path: `${base}.outerConeDeg`, code: 'INVALID_CONE', message: 'Light outerConeDeg must be in (0, 90].', severity: 'error' });
      }
      if (
        isFiniteNumber(l.innerConeDeg) &&
        isFiniteNumber(l.outerConeDeg) &&
        l.innerConeDeg > l.outerConeDeg
      ) {
        errors.push({ path: `${base}.innerConeDeg`, code: 'INVALID_CONE_ORDER', message: 'innerConeDeg must be <= outerConeDeg.', severity: 'error' });
      }
      if (l.size !== undefined) {
        if (checkTuple(l.size, 2, `${base}.size`, errors) && (l.size[0] <= 0 || l.size[1] <= 0)) {
          errors.push({ path: `${base}.size`, code: 'INVALID_SIZE', message: 'Area light size dimensions must be > 0.', severity: 'error' });
        }
      }
      if (l.up !== undefined) checkTuple(l.up, 3, `${base}.up`, errors);
      if (l.spreadDeg !== undefined && (!isFiniteNumber(l.spreadDeg) || l.spreadDeg < 5 || l.spreadDeg > 180)) {
        errors.push({ path: `${base}.spreadDeg`, code: 'INVALID_SPREAD', message: 'Area light spreadDeg must be in [5, 180].', severity: 'error' });
      }
      if (l.castShadow !== undefined && typeof l.castShadow !== 'boolean') {
        errors.push({ path: `${base}.castShadow`, code: 'INVALID_CAST_SHADOW', message: 'castShadow must be boolean.', severity: 'error' });
      }
    }
  }

  // textures (optional embedded data-URI PBR maps matching native bary BaryTexture 1:1)
  const textureIds = new Set<string>();
  if (input.textures !== undefined) {
    if (!Array.isArray(input.textures)) {
      errors.push({ path: '$.textures', code: 'INVALID_TEXTURES', message: 'textures must be an array.', severity: 'error' });
    } else {
      for (let i = 0; i < input.textures.length; i++) {
        const tex = input.textures[i];
        const base = `$.textures[${i}]`;
        if (!isPlainObject(tex)) {
          errors.push({ path: base, code: 'INVALID_TEXTURE', message: 'Texture entry must be an object.', severity: 'error' });
          continue;
        }
        if (typeof tex.id !== 'string' || tex.id.length === 0) {
          errors.push({ path: `${base}.id`, code: 'INVALID_ID', message: 'Texture id must be a non-empty string.', severity: 'error' });
        } else if (textureIds.has(tex.id)) {
          errors.push({ path: `${base}.id`, code: 'DUPLICATE_ID', message: `Duplicate texture id "${tex.id}".`, severity: 'error' });
        } else {
          textureIds.add(tex.id);
        }
        if (typeof tex.name !== 'string') {
          errors.push({ path: `${base}.name`, code: 'INVALID_NAME', message: 'Texture name must be a string.', severity: 'error' });
        }
        if (
          !isFiniteNumber(tex.width) ||
          !Number.isInteger(tex.width) ||
          tex.width < 1 ||
          tex.width > 16384 ||
          !isFiniteNumber(tex.height) ||
          !Number.isInteger(tex.height) ||
          tex.height < 1 ||
          tex.height > 16384
        ) {
          errors.push({
            path: `${base}.width`,
            code: 'INVALID_TEXTURE_DIMENSIONS',
            message: 'Texture width and height must be integers in [1, 16384].',
            severity: 'error',
          });
        }
        if (typeof tex.srgb !== 'boolean') {
          errors.push({ path: `${base}.srgb`, code: 'INVALID_SRGB', message: 'Texture srgb must be boolean.', severity: 'error' });
        }
        if (typeof tex.dataUri !== 'string' || !tex.dataUri.startsWith('data:image/')) {
          errors.push({
            path: `${base}.dataUri`,
            code: 'INVALID_DATA_URI',
            message: 'Texture dataUri must be a data:image/* URI string.',
            severity: 'error',
          });
        }
      }
    }
  }

  // materials
  const materialIds = new Set<string>();
  if (!Array.isArray(input.materials)) {
    errors.push({ path: '$.materials', code: 'INVALID_MATERIALS', message: 'materials must be an array.', severity: 'error' });
  } else {
    for (let i = 0; i < input.materials.length; i++) {
      const mat = input.materials[i];
      const base = `$.materials[${i}]`;
      if (!isPlainObject(mat)) {
        errors.push({ path: base, code: 'INVALID_MATERIAL', message: 'Material entry must be an object.', severity: 'error' });
        continue;
      }
      if (typeof mat.id !== 'string' || mat.id.length === 0) {
        errors.push({ path: `${base}.id`, code: 'INVALID_ID', message: 'Material id must be a non-empty string.', severity: 'error' });
      } else if (materialIds.has(mat.id)) {
        errors.push({ path: `${base}.id`, code: 'DUPLICATE_ID', message: `Duplicate material id "${mat.id}".`, severity: 'error' });
      } else {
        materialIds.add(mat.id);
      }
      if (typeof mat.name !== 'string') {
        errors.push({ path: `${base}.name`, code: 'INVALID_NAME', message: 'Material name must be a string.', severity: 'error' });
      }
      checkTuple(mat.baseColor, 4, `${base}.baseColor`, errors);
      if (!isFiniteNumber(mat.metallic) || mat.metallic < 0 || mat.metallic > 1) {
        errors.push({ path: `${base}.metallic`, code: 'INVALID_METALLIC', message: 'Material metallic must be in [0, 1].', severity: 'error' });
      }
      if (!isFiniteNumber(mat.roughness) || mat.roughness < 0 || mat.roughness > 1) {
        errors.push({ path: `${base}.roughness`, code: 'INVALID_ROUGHNESS', message: 'Material roughness must be in [0, 1].', severity: 'error' });
      }
      if (mat.emissive !== undefined) checkTuple(mat.emissive, 3, `${base}.emissive`, errors);
      if (mat.emissiveStrength !== undefined && (!isFiniteNumber(mat.emissiveStrength) || mat.emissiveStrength < 0)) {
        errors.push({ path: `${base}.emissiveStrength`, code: 'INVALID_EMISSIVE_STRENGTH', message: 'emissiveStrength must be >= 0.', severity: 'error' });
      }
      if (mat.ior !== undefined && (!isFiniteNumber(mat.ior) || (mat.ior !== 0 && mat.ior < 1))) {
        errors.push({ path: `${base}.ior`, code: 'INVALID_IOR', message: 'Material ior must be 0 or >= 1.0.', severity: 'error' });
      }
      if (mat.clearcoat !== undefined && (!isFiniteNumber(mat.clearcoat) || mat.clearcoat < 0 || mat.clearcoat > 1)) {
        errors.push({ path: `${base}.clearcoat`, code: 'INVALID_CLEARCOAT', message: 'Material clearcoat must be in [0, 1].', severity: 'error' });
      }
      if (mat.clearcoatRoughness !== undefined && (!isFiniteNumber(mat.clearcoatRoughness) || mat.clearcoatRoughness < 0 || mat.clearcoatRoughness > 1)) {
        errors.push({ path: `${base}.clearcoatRoughness`, code: 'INVALID_CLEARCOAT_ROUGHNESS', message: 'Material clearcoatRoughness must be in [0, 1].', severity: 'error' });
      }
      if (mat.unlit !== undefined && typeof mat.unlit !== 'boolean') {
        errors.push({ path: `${base}.unlit`, code: 'INVALID_UNLIT', message: 'Material unlit must be boolean.', severity: 'error' });
      }
      if (mat.sheenColor !== undefined) checkTuple(mat.sheenColor, 3, `${base}.sheenColor`, errors);
      if (mat.sheenRoughness !== undefined && (!isFiniteNumber(mat.sheenRoughness) || mat.sheenRoughness < 0 || mat.sheenRoughness > 1)) {
        errors.push({ path: `${base}.sheenRoughness`, code: 'INVALID_SHEEN_ROUGHNESS', message: 'Material sheenRoughness must be in [0, 1].', severity: 'error' });
      }
      if (mat.anisotropy !== undefined && (!isFiniteNumber(mat.anisotropy) || mat.anisotropy < 0 || mat.anisotropy > 1)) {
        errors.push({ path: `${base}.anisotropy`, code: 'INVALID_ANISOTROPY', message: 'Material anisotropy must be in [0, 1].', severity: 'error' });
      }
      if (mat.specularFactor !== undefined && (!isFiniteNumber(mat.specularFactor) || mat.specularFactor < 0 || mat.specularFactor > 1)) {
        errors.push({ path: `${base}.specularFactor`, code: 'INVALID_SPECULAR_FACTOR', message: 'Material specularFactor must be in [0, 1].', severity: 'error' });
      }
      if (mat.specularColor !== undefined) checkTuple(mat.specularColor, 3, `${base}.specularColor`, errors);
      if (mat.iridescence !== undefined && (!isFiniteNumber(mat.iridescence) || mat.iridescence < 0 || mat.iridescence > 1)) {
        errors.push({ path: `${base}.iridescence`, code: 'INVALID_IRIDESCENCE', message: 'Material iridescence must be in [0, 1].', severity: 'error' });
      }
      if (mat.iridescenceIor !== undefined && (!isFiniteNumber(mat.iridescenceIor) || mat.iridescenceIor < 1)) {
        errors.push({ path: `${base}.iridescenceIor`, code: 'INVALID_IRIDESCENCE_IOR', message: 'Material iridescenceIor must be >= 1.0.', severity: 'error' });
      }
      if (mat.transmission !== undefined && (!isFiniteNumber(mat.transmission) || mat.transmission < 0 || mat.transmission > 1)) {
        errors.push({ path: `${base}.transmission`, code: 'INVALID_TRANSMISSION', message: 'Material transmission must be in [0, 1].', severity: 'error' });
      }
      if (mat.thicknessFactor !== undefined && (!isFiniteNumber(mat.thicknessFactor) || mat.thicknessFactor < 0)) {
        errors.push({ path: `${base}.thicknessFactor`, code: 'INVALID_THICKNESS_FACTOR', message: 'Material thicknessFactor must be >= 0.', severity: 'error' });
      }
      if (mat.attenuationDistance !== undefined && (!isFiniteNumber(mat.attenuationDistance) || mat.attenuationDistance <= 0)) {
        errors.push({ path: `${base}.attenuationDistance`, code: 'INVALID_ATTENUATION_DISTANCE', message: 'Material attenuationDistance must be > 0.', severity: 'error' });
      }
      if (mat.attenuationColor !== undefined) checkTuple(mat.attenuationColor, 3, `${base}.attenuationColor`, errors);
      if (mat.dispersion !== undefined && (!isFiniteNumber(mat.dispersion) || mat.dispersion < 0 || mat.dispersion > 20)) {
        errors.push({ path: `${base}.dispersion`, code: 'INVALID_DISPERSION', message: 'Material dispersion must be in [0, 20].', severity: 'error' });
      }
      if (mat.subsurface !== undefined && (!isFiniteNumber(mat.subsurface) || mat.subsurface < 0 || mat.subsurface > 1)) {
        errors.push({ path: `${base}.subsurface`, code: 'INVALID_SUBSURFACE', message: 'Material subsurface must be in [0, 1].', severity: 'error' });
      }
      if (mat.subsurfaceColor !== undefined) checkTuple(mat.subsurfaceColor, 3, `${base}.subsurfaceColor`, errors);
      if (mat.subsurfaceRadius !== undefined) {
        if (checkTuple(mat.subsurfaceRadius, 3, `${base}.subsurfaceRadius`, errors)) {
          if (mat.subsurfaceRadius[0] < 0 || mat.subsurfaceRadius[1] < 0 || mat.subsurfaceRadius[2] < 0) {
            errors.push({ path: `${base}.subsurfaceRadius`, code: 'INVALID_SUBSURFACE_RADIUS', message: 'Material subsurfaceRadius components must be >= 0.', severity: 'error' });
          }
        }
      }
      if (mat.normalScale !== undefined && (!isFiniteNumber(mat.normalScale) || mat.normalScale < 0 || mat.normalScale > 10)) {
        errors.push({ path: `${base}.normalScale`, code: 'INVALID_NORMAL_SCALE', message: 'Material normalScale must be in [0, 10].', severity: 'error' });
      }
      if (mat.alphaMode !== undefined && (typeof mat.alphaMode !== 'string' || !VALID_ALPHA_MODES.has(mat.alphaMode))) {
        errors.push({ path: `${base}.alphaMode`, code: 'INVALID_ALPHA_MODE', message: 'alphaMode must be opaque|mask|blend.', severity: 'error' });
      }
      if (mat.alphaCutoff !== undefined && (!isFiniteNumber(mat.alphaCutoff) || mat.alphaCutoff < 0 || mat.alphaCutoff > 1)) {
        errors.push({ path: `${base}.alphaCutoff`, code: 'INVALID_ALPHA_CUTOFF', message: 'alphaCutoff must be in [0, 1].', severity: 'error' });
      }
      if (mat.doubleSided !== undefined && typeof mat.doubleSided !== 'boolean') {
        errors.push({ path: `${base}.doubleSided`, code: 'INVALID_DOUBLE_SIDED', message: 'doubleSided must be boolean.', severity: 'error' });
      }
      for (const texKey of [
        'albedoTextureId',
        'normalTextureId',
        'metallicRoughnessTextureId',
        'emissiveTextureId',
        'anisotropyTextureId',
      ] as const) {
        const ref = mat[texKey];
        if (ref !== undefined && ref !== null) {
          if (typeof ref !== 'string' || ref.length === 0) {
            errors.push({ path: `${base}.${texKey}`, code: 'INVALID_TEXTURE_REF', message: `Material ${texKey} must be a non-empty string.`, severity: 'error' });
          } else if (!textureIds.has(ref)) {
            errors.push({ path: `${base}.${texKey}`, code: 'MISSING_TEXTURE_REF', message: `Material ${texKey} references missing texture "${ref}".`, severity: 'error' });
          }
        }
      }
    }
  }

  // nodes
  const nodeIds = new Set<string>();
  const parentMap = new Map<string, string | null>();
  if (!Array.isArray(input.nodes)) {
    errors.push({ path: '$.nodes', code: 'INVALID_NODES', message: 'nodes must be an array.', severity: 'error' });
  } else {
    for (let i = 0; i < input.nodes.length; i++) {
      const n = input.nodes[i];
      const base = `$.nodes[${i}]`;
      if (!isPlainObject(n)) {
        errors.push({ path: base, code: 'INVALID_NODE', message: 'Node entry must be an object.', severity: 'error' });
        continue;
      }
      if (typeof n.id !== 'string' || n.id.length === 0) {
        errors.push({ path: `${base}.id`, code: 'INVALID_ID', message: 'Node id must be a non-empty string.', severity: 'error' });
      } else if (nodeIds.has(n.id)) {
        errors.push({ path: `${base}.id`, code: 'DUPLICATE_ID', message: `Duplicate node id "${n.id}".`, severity: 'error' });
      } else {
        nodeIds.add(n.id);
        parentMap.set(n.id, typeof n.parentId === 'string' ? n.parentId : null);
      }
      if (typeof n.name !== 'string') {
        errors.push({ path: `${base}.name`, code: 'INVALID_NAME', message: 'Node name must be a string.', severity: 'error' });
      }
      if (n.parentId !== null && typeof n.parentId !== 'string') {
        errors.push({ path: `${base}.parentId`, code: 'INVALID_PARENT_ID', message: 'Node parentId must be a string or null.', severity: 'error' });
      }
      checkTuple(n.position, 3, `${base}.position`, errors);
      if (checkTuple(n.rotationQuat, 4, `${base}.rotationQuat`, errors)) {
        const qLen = Math.hypot(n.rotationQuat[0], n.rotationQuat[1], n.rotationQuat[2], n.rotationQuat[3]);
        if (qLen < 1e-6) {
          errors.push({ path: `${base}.rotationQuat`, code: 'ZERO_QUATERNION', message: 'rotationQuat norm cannot be zero.', severity: 'error' });
        } else if (Math.abs(qLen - 1) > 1e-2) {
          warnings.push({ path: `${base}.rotationQuat`, code: 'UNNORMALIZED_QUATERNION', message: `rotationQuat norm is ${qLen.toFixed(4)} (expected 1.0).`, severity: 'warning' });
        }
      }
      checkTuple(n.scale, 3, `${base}.scale`, errors);
      if (typeof n.visible !== 'boolean') {
        errors.push({ path: `${base}.visible`, code: 'INVALID_VISIBLE', message: 'Node visible must be boolean.', severity: 'error' });
      }
      if (n.grounded !== undefined && typeof n.grounded !== 'boolean') {
        errors.push({ path: `${base}.grounded`, code: 'INVALID_GROUNDED', message: 'Node grounded must be boolean.', severity: 'error' });
      }
      if (n.materialId !== undefined && n.materialId !== null) {
        if (typeof n.materialId !== 'string') {
          errors.push({ path: `${base}.materialId`, code: 'INVALID_MATERIAL_REF', message: 'Node materialId must be string or null.', severity: 'error' });
        } else if (!materialIds.has(n.materialId)) {
          errors.push({ path: `${base}.materialId`, code: 'MISSING_MATERIAL_REF', message: `Node references missing material "${n.materialId}".`, severity: 'error' });
        }
      }
      if (n.geometry !== undefined) {
        if (!isPlainObject(n.geometry)) {
          errors.push({ path: `${base}.geometry`, code: 'INVALID_GEOMETRY', message: 'Node geometry must be an object.', severity: 'error' });
        } else {
          const g = n.geometry;
          if (typeof g.kind !== 'string' || !VALID_GEOMETRY_KINDS.has(g.kind)) {
            errors.push({ path: `${base}.geometry.kind`, code: 'INVALID_GEOMETRY_KIND', message: `Invalid geometry kind ${JSON.stringify(g.kind)}.`, severity: 'error' });
          }
          if (g.params !== undefined) {
            if (!isPlainObject(g.params)) {
              errors.push({ path: `${base}.geometry.params`, code: 'INVALID_GEOMETRY_PARAMS', message: 'geometry.params must be an object of finite numbers, booleans, strings, or finite numeric arrays.', severity: 'error' });
            } else {
              for (const [k, v] of Object.entries(g.params)) {
                if (typeof v === 'boolean' || typeof v === 'string') {
                  continue;
                }
                if (Array.isArray(v)) {
                  for (let ai = 0; ai < v.length; ai++) {
                    if (!isFiniteNumber(v[ai])) {
                      errors.push({ path: `${base}.geometry.params.${k}[${ai}]`, code: 'NON_FINITE', message: `geometry.params.${k}[${ai}] must be a finite number.`, severity: 'error' });
                    }
                  }
                } else if (!isFiniteNumber(v)) {
                  errors.push({ path: `${base}.geometry.params.${k}`, code: 'NON_FINITE', message: `geometry.params.${k} must be a finite number, boolean, string, or numeric array.`, severity: 'error' });
                }
              }
            }
          }
          if (g.uri !== undefined && typeof g.uri !== 'string') {
            errors.push({ path: `${base}.geometry.uri`, code: 'INVALID_URI', message: 'geometry.uri must be a string.', severity: 'error' });
          }
          const minOk = g.boundsMin !== undefined ? checkTuple(g.boundsMin, 3, `${base}.geometry.boundsMin`, errors) : false;
          const maxOk = g.boundsMax !== undefined ? checkTuple(g.boundsMax, 3, `${base}.geometry.boundsMax`, errors) : false;
          if (minOk && maxOk) {
            const bMin = g.boundsMin as number[];
            const bMax = g.boundsMax as number[];
            if (bMin[0] > bMax[0] || bMin[1] > bMax[1] || bMin[2] > bMax[2]) {
              errors.push({ path: `${base}.geometry.boundsMin`, code: 'INVERTED_BOUNDS', message: 'geometry.boundsMin must be <= geometry.boundsMax on all axes.', severity: 'error' });
            }
          }
        }
      }
      if (n.physics !== undefined) {
        if (!isPlainObject(n.physics)) {
          errors.push({ path: `${base}.physics`, code: 'INVALID_PHYSICS', message: 'Node physics must be an object.', severity: 'error' });
        } else {
          if (typeof n.physics.bodyType !== 'string' || !VALID_BODY_TYPES.has(n.physics.bodyType)) {
            errors.push({ path: `${base}.physics.bodyType`, code: 'INVALID_BODY_TYPE', message: 'physics.bodyType must be static|dynamic|kinematic.', severity: 'error' });
          }
          if (!isFiniteNumber(n.physics.mass) || n.physics.mass < 0) {
            errors.push({ path: `${base}.physics.mass`, code: 'INVALID_MASS', message: 'physics.mass must be a finite number >= 0.', severity: 'error' });
          }
        }
      }
      if (n.tags !== undefined) {
        if (!Array.isArray(n.tags) || !n.tags.every((t) => typeof t === 'string')) {
          errors.push({ path: `${base}.tags`, code: 'INVALID_TAGS', message: 'Node tags must be an array of strings.', severity: 'error' });
        }
      }
    }

    // Validate parentId references and detect hierarchy cycles
    for (let i = 0; i < input.nodes.length; i++) {
      const n = input.nodes[i];
      if (!isPlainObject(n) || typeof n.id !== 'string') continue;
      if (typeof n.parentId === 'string') {
        if (n.parentId === n.id) {
          errors.push({
            path: `$.nodes[${i}].parentId`,
            code: 'HIERARCHY_CYCLE',
            message: `Node "${n.id}" cannot be its own parent.`,
            severity: 'error',
          });
        } else if (!nodeIds.has(n.parentId)) {
          errors.push({
            path: `$.nodes[${i}].parentId`,
            code: 'MISSING_PARENT_REF',
            message: `Node "${n.id}" references missing parent "${n.parentId}".`,
            severity: 'error',
          });
        }
      }
    }

    // DFS cycle check across parent pointers
    const visitState = new Map<string, 1 | 2>(); // 1 = visiting, 2 = visited
    const reportedCycleNodes = new Set<string>();
    for (const id of parentMap.keys()) {
      if (visitState.get(id) === 2) continue;
      const chain: string[] = [];
      let curr: string | null = id;
      while (curr !== null && parentMap.has(curr)) {
        const state = visitState.get(curr);
        if (state === 1) {
          const cycleStart = chain.indexOf(curr);
          const cycle = chain.slice(cycleStart);
          const key = [...cycle].sort().join('->');
          if (!reportedCycleNodes.has(key)) {
            reportedCycleNodes.add(key);
            errors.push({
              path: '$.nodes',
              code: 'HIERARCHY_CYCLE',
              message: `Hierarchy cycle detected: ${cycle.join(' -> ')} -> ${curr}.`,
              severity: 'error',
            });
          }
          break;
        }
        if (state === 2) break;
        visitState.set(curr, 1);
        chain.push(curr);
        curr = parentMap.get(curr) ?? null;
      }
      for (const visited of chain) {
        visitState.set(visited, 2);
      }
    }
  }

  // animations (optional keyframe animation clips)
  if (input.animations !== undefined) {
    if (!Array.isArray(input.animations)) {
      errors.push({ path: '$.animations', code: 'INVALID_ANIMATIONS', message: 'animations must be an array.', severity: 'error' });
    } else {
      const clipIds = new Set<string>();
      for (let ci = 0; ci < input.animations.length; ci++) {
        const clip = input.animations[ci];
        const cBase = `$.animations[${ci}]`;
        if (!isPlainObject(clip)) {
          errors.push({ path: cBase, code: 'INVALID_ANIMATION_CLIP', message: 'Animation clip must be an object.', severity: 'error' });
          continue;
        }
        if (typeof clip.id !== 'string' || clip.id.length === 0) {
          errors.push({ path: `${cBase}.id`, code: 'INVALID_ID', message: 'Animation clip id must be a non-empty string.', severity: 'error' });
        } else if (clipIds.has(clip.id)) {
          errors.push({ path: `${cBase}.id`, code: 'DUPLICATE_ID', message: `Duplicate animation clip id "${clip.id}".`, severity: 'error' });
        } else {
          clipIds.add(clip.id);
        }
        if (typeof clip.name !== 'string') {
          errors.push({ path: `${cBase}.name`, code: 'INVALID_NAME', message: 'Animation clip name must be a string.', severity: 'error' });
        }
        if (!isFiniteNumber(clip.duration) || clip.duration < 0) {
          errors.push({ path: `${cBase}.duration`, code: 'INVALID_DURATION', message: 'Animation clip duration must be >= 0.', severity: 'error' });
        }
        if (clip.loop !== undefined && typeof clip.loop !== 'boolean') {
          errors.push({ path: `${cBase}.loop`, code: 'INVALID_LOOP', message: 'Animation clip loop must be boolean.', severity: 'error' });
        }
        if (!Array.isArray(clip.channels)) {
          errors.push({ path: `${cBase}.channels`, code: 'INVALID_CHANNELS', message: 'Animation clip channels must be an array.', severity: 'error' });
        } else {
          for (let ki = 0; ki < clip.channels.length; ki++) {
            const ch = clip.channels[ki];
            const kBase = `${cBase}.channels[${ki}]`;
            if (!isPlainObject(ch)) {
              errors.push({ path: kBase, code: 'INVALID_CHANNEL', message: 'Animation channel must be an object.', severity: 'error' });
              continue;
            }
            if (typeof ch.nodeId !== 'string' || !nodeIds.has(ch.nodeId)) {
              errors.push({ path: `${kBase}.nodeId`, code: 'MISSING_NODE_REF', message: `Animation channel references unknown node "${String(ch.nodeId)}".`, severity: 'error' });
            }
            if (typeof ch.path !== 'string' || !VALID_ANIM_PATHS.has(ch.path)) {
              errors.push({ path: `${kBase}.path`, code: 'INVALID_ANIM_PATH', message: 'Animation channel path must be translation|rotation|scale.', severity: 'error' });
              continue;
            }
            if (ch.interpolation !== undefined && (typeof ch.interpolation !== 'string' || !VALID_ANIM_INTERP.has(ch.interpolation))) {
              errors.push({ path: `${kBase}.interpolation`, code: 'INVALID_INTERPOLATION', message: 'Animation interpolation must be linear|step|cubic.', severity: 'error' });
            }
            const stride = ch.path === 'rotation' ? 4 : 3;
            if (!Array.isArray(ch.times) || ch.times.length === 0 || !ch.times.every(isFiniteNumber)) {
              errors.push({ path: `${kBase}.times`, code: 'INVALID_TIMES', message: 'Animation channel times must be a non-empty array of finite numbers.', severity: 'error' });
            } else {
              for (let ti = 1; ti < ch.times.length; ti++) {
                if ((ch.times[ti] as number) < (ch.times[ti - 1] as number)) {
                  errors.push({ path: `${kBase}.times[${ti}]`, code: 'UNSORTED_TIMES', message: 'Animation channel times must be monotonically non-decreasing.', severity: 'error' });
                  break;
                }
              }
            }
            if (!Array.isArray(ch.values) || !ch.values.every(isFiniteNumber)) {
              errors.push({ path: `${kBase}.values`, code: 'INVALID_VALUES', message: 'Animation channel values must be an array of finite numbers.', severity: 'error' });
            } else if (Array.isArray(ch.times) && ch.values.length !== ch.times.length * stride) {
              errors.push({ path: `${kBase}.values`, code: 'INVALID_VALUES_LENGTH', message: `Expected ${ch.times.length * stride} values for ${ch.path} (stride ${stride}), got ${ch.values.length}.`, severity: 'error' });
            }
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  return {
    ok: true,
    value: cloneCanonicalIR(input as unknown as BarySceneIR, false),
    errors,
    warnings,
  };
}

/**
 * Non-throwing parser for JSON strings or plain JS objects into `BarySceneIR`.
 */
export function safeParseSceneIR(input: string | unknown): IRParseResult {
  let parsed: unknown = input;
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input);
    } catch (err) {
      return {
        ok: false,
        errors: [
          {
            path: '$',
            code: 'JSON_PARSE_ERROR',
            message: err instanceof Error ? err.message : 'Invalid JSON input.',
            severity: 'error',
          },
        ],
        warnings: [],
      };
    }
  }
  return validateSceneIR(parsed);
}

/**
 * Strictly parses and validates a `bary.scene.v1` JSON string or object.
 * Throws `BaryError('INVALID_STATE', ...)` on validation failure.
 */
export function parseSceneIR(input: string | unknown): BarySceneIR {
  const result = safeParseSceneIR(input);
  if (!result.ok || !result.value) {
    const summary = result.errors.map((e) => `${e.path} [${e.code}]: ${e.message}`).join('; ');
    throw new BaryError('INVALID_STATE', `Invalid BarySceneIR: ${summary}`);
  }
  return result.value;
}

function canonicalizeValue(value: unknown): unknown {
  if (typeof value === 'number') {
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      const v = value[key];
      if (v !== undefined) {
        out[key] = canonicalizeValue(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Produces a deep-cloned, key-sorted canonical copy of a `BarySceneIR`.
 */
export function cloneCanonicalIR(ir: BarySceneIR, sortCollectionsById = false): BarySceneIR {
  const cloned = canonicalizeValue(ir) as BarySceneIR;
  if (sortCollectionsById) {
    cloned.cameras = [...cloned.cameras].sort((a, b) => a.id.localeCompare(b.id));
    cloned.lights = [...cloned.lights].sort((a, b) => a.id.localeCompare(b.id));
    cloned.materials = [...cloned.materials].sort((a, b) => a.id.localeCompare(b.id));
    if (cloned.textures) {
      cloned.textures = [...cloned.textures].sort((a, b) => a.id.localeCompare(b.id));
    }
    cloned.nodes = [...cloned.nodes].sort((a, b) => a.id.localeCompare(b.id));
    if (cloned.animations) {
      cloned.animations = [...cloned.animations].sort((a, b) => a.id.localeCompare(b.id));
    }
  }
  return cloned;
}

/**
 * Deterministic canonical JSON serializer designed for clean Git diffs across `bary` and `bary-studio`.
 * Recursively sorts all object keys lexicographically, normalizes `-0` to `0`, and omits `undefined` keys.
 */
export function serializeSceneIR(ir: BarySceneIR, options: SerializeSceneIROptions = {}): string {
  const indent = options.indent ?? 2;
  const canonical = cloneCanonicalIR(ir, options.sortCollectionsById ?? false);
  return JSON.stringify(canonical, null, indent);
}
