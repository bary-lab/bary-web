/**
 * Exact Blender 5.3.1 OCIO 25-Stop AgX (Base & Punchy) + ACES Filmic + Neutral Tone Mapping
 * and IEC 61966-2-1 sRGB Display Encoding — 1:1 color-matched with `bary` (`postprocess.wgsl`
 * and `cpu_pathtrace.rs`) for seamless headless-to-WebGPU parity.
 */

export type ToneMappingMode = 'agx-punchy' | 'agx' | 'aces' | 'neutral';

export const TONE_MAP_ID_AGX_PUNCHY = 0;
export const TONE_MAP_ID_AGX = 1;
export const TONE_MAP_ID_ACES = 2;
export const TONE_MAP_ID_NEUTRAL = 3;

export function toneMapModeToId(mode?: ToneMappingMode): number {
  switch (mode) {
    case 'agx':
      return TONE_MAP_ID_AGX;
    case 'aces':
      return TONE_MAP_ID_ACES;
    case 'neutral':
      return TONE_MAP_ID_NEUTRAL;
    case 'agx-punchy':
    default:
      return TONE_MAP_ID_AGX_PUNCHY;
  }
}

export const TONE_MAP_WGSL_LIB = /* wgsl */ `
fn isFiniteF32(x: f32) -> bool {
  return (bitcast<u32>(x) & 0x7F800000u) != 0x7F800000u;
}

fn sanitizeF32(x: f32, fallback: f32) -> f32 {
  return select(fallback, x, isFiniteF32(x));
}

fn sanitizeRadiance(c: vec3<f32>) -> vec3<f32> {
  return max(
    vec3<f32>(sanitizeF32(c.x, 0.0), sanitizeF32(c.y, 0.0), sanitizeF32(c.z, 0.0)),
    vec3<f32>(0.0),
  );
}

fn agxCurve1dScalar(x25In: f32) -> f32 {
  let tbl = array<f32, 23>(
    0.00000, 0.00814, 0.01773, 0.02914, 0.04354, 0.06090, 0.07903, 0.10555,
    0.13984, 0.18287, 0.23837, 0.31058, 0.40412, 0.51161, 0.61686, 0.70833,
    0.78577, 0.84625, 0.89479, 0.93620, 0.96856, 0.99790, 1.00000,
  );
  let u = clamp(x25In * 32.0, 0.0, 22.0);
  let i0 = min(u32(u), 21u);
  let f = u - f32(i0);
  return mix(tbl[i0], tbl[i0 + 1u], f);
}

fn agxToneMap(valIn: vec3<f32>, punchy: bool) -> vec3<f32> {
  let agxMat = mat3x3<f32>(
    vec3<f32>(0.6285, 0.1105, 0.0885),
    vec3<f32>(0.2785, 0.7785, 0.1880),
    vec3<f32>(0.0930, 0.1110, 0.7235),
  );
  let agxOutset = mat3x3<f32>(
    vec3<f32>( 1.6095, -0.1755, -0.1560),
    vec3<f32>(-0.4510,  1.2025, -0.2915),
    vec3<f32>(-0.1585, -0.0270,  1.4475),
  );
  let minEv = -12.47393;
  let spanEv = 25.0;

  var v = max(sanitizeRadiance(valIn), vec3<f32>(1e-6));
  v = max(agxMat * v, vec3<f32>(1e-6));
  var x25 = clamp((log2(v) - minEv) / spanEv, vec3<f32>(0.0), vec3<f32>(1.0));

  if (punchy) {
    let shE = 0.3930;
    let t = clamp((vec3<f32>(shE) - x25) / shE, vec3<f32>(0.0), vec3<f32>(1.0));
    x25 = clamp(x25 - 1.7115 * pow(t, vec3<f32>(2.1950)) * x25, vec3<f32>(0.0), vec3<f32>(1.0));
    x25 = pow(max(x25, vec3<f32>(0.0)), vec3<f32>(1.0937));
  }

  let y = vec3<f32>(
    agxCurve1dScalar(x25.r),
    agxCurve1dScalar(x25.g),
    agxCurve1dScalar(x25.b),
  );
  let yLin = pow(max(y, vec3<f32>(0.0)), vec3<f32>(2.4));
  let outRgb = agxOutset * yLin;
  return clamp(
    vec3<f32>(sanitizeF32(outRgb.x, 0.0), sanitizeF32(outRgb.y, 0.0), sanitizeF32(outRgb.z, 0.0)),
    vec3<f32>(0.0),
    vec3<f32>(1.0),
  );
}

fn acesFilmicToneMap(xIn: vec3<f32>) -> vec3<f32> {
  let x = sanitizeRadiance(xIn);
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn applyToneMap(hdr: vec3<f32>, modeF: f32) -> vec3<f32> {
  let mode = u32(max(modeF + 0.5, 0.0));
  if (mode == 0u) {
    return agxToneMap(hdr, true);
  } else if (mode == 1u) {
    return agxToneMap(hdr, false);
  } else if (mode == 2u) {
    return acesFilmicToneMap(hdr);
  }
  let x = sanitizeRadiance(hdr);
  return x / (x + vec3<f32>(1.0));
}

fn linearToSrgbChannel(cIn: f32) -> f32 {
  let c = clamp(sanitizeF32(cIn, 0.0), 0.0, 1.0);
  if (c <= 0.0031308) {
    return 12.92 * c;
  }
  return 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

fn linearToSrgb(c: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    linearToSrgbChannel(c.r),
    linearToSrgbChannel(c.g),
    linearToSrgbChannel(c.b),
  );
}
`;

const AGX_CURVE_TABLE = [
  0.00000, 0.00814, 0.01773, 0.02914, 0.04354, 0.06090, 0.07903, 0.10555,
  0.13984, 0.18287, 0.23837, 0.31058, 0.40412, 0.51161, 0.61686, 0.70833,
  0.78577, 0.84625, 0.89479, 0.93620, 0.96856, 0.99790, 1.00000,
] as const;

function sanitizeChannel(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

function clamp01(x: number): number {
  return !Number.isFinite(x) ? 0 : x < 0 ? 0 : x > 1 ? 1 : x;
}

function agxCurve1dCpu(x25In: number): number {
  const u = Math.max(0, Math.min(22, x25In * 32));
  const i0 = Math.min(Math.floor(u), 21);
  const f = u - i0;
  return AGX_CURVE_TABLE[i0] * (1 - f) + AGX_CURVE_TABLE[i0 + 1] * f;
}

/**
 * Pure-CPU reference implementation of Bary's Blender 5.3.1 calibrated tone mapping
 * (bit-for-bit identical math to `TONE_MAP_WGSL_LIB` and headless `bary` `postprocess.wgsl`).
 */
export function applyToneMapping(
  rgb: readonly [number, number, number],
  mode: ToneMappingMode = 'agx-punchy',
  exposure = 1.0,
): [number, number, number] {
  const exp = Number.isFinite(exposure) && exposure > 0 ? exposure : 0;
  const r = sanitizeChannel(rgb[0]) * exp;
  const g = sanitizeChannel(rgb[1]) * exp;
  const b = sanitizeChannel(rgb[2]) * exp;

  if (mode === 'aces') {
    const f = (x: number) => clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
    return [f(r), f(g), f(b)];
  }
  if (mode === 'neutral') {
    return [r / (r + 1), g / (g + 1), b / (b + 1)];
  }

  const punchy = mode === 'agx-punchy';
  const vr = Math.max(r, 1e-6);
  const vg = Math.max(g, 1e-6);
  const vb = Math.max(b, 1e-6);

  const m0 = Math.max(0.6285 * vr + 0.2785 * vg + 0.0930 * vb, 1e-6);
  const m1 = Math.max(0.1105 * vr + 0.7785 * vg + 0.1110 * vb, 1e-6);
  const m2 = Math.max(0.0885 * vr + 0.1880 * vg + 0.7235 * vb, 1e-6);

  const evalCh = (mv: number): number => {
    let x25 = clamp01((Math.log2(mv) + 12.47393) / 25.0);
    if (punchy) {
      const shE = 0.3930;
      const t = clamp01((shE - x25) / shE);
      x25 = clamp01(x25 - 1.7115 * Math.pow(t, 2.1950) * x25);
      x25 = Math.pow(Math.max(x25, 0), 1.0937);
    }
    return Math.pow(Math.max(agxCurve1dCpu(x25), 0), 2.4);
  };

  const y0 = evalCh(m0);
  const y1 = evalCh(m1);
  const y2 = evalCh(m2);

  return [
    clamp01(1.6095 * y0 - 0.4510 * y1 - 0.1585 * y2),
    clamp01(-0.1755 * y0 + 1.2025 * y1 - 0.0270 * y2),
    clamp01(-0.1560 * y0 - 0.2915 * y1 + 1.4475 * y2),
  ];
}

export function linearToSrgbChannel(c: number): number {
  const x = clamp01(c);
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

export function linearToSrgb(rgb: readonly [number, number, number]): [number, number, number] {
  return [
    linearToSrgbChannel(rgb[0]),
    linearToSrgbChannel(rgb[1]),
    linearToSrgbChannel(rgb[2]),
  ];
}
