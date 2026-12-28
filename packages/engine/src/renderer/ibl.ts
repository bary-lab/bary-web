import {
  downsampleHdrToMaxDimension,
  packRgbaFloat32ToFloat16,
  type DecodedHDRImage,
} from './hdr.js';

/**
 * GPU Precomputed Physically-Based Image-Based Lighting (IBL):
 * 1. Split-Sum GGX BRDF Integration LUT (128x128 rgba16float)
 * 2. Prefiltered Environment Cubemap (128x128x6, 6 roughness mips)
 * 3. Cosine-Convolved Diffuse Irradiance Cubemap (32x32x6)
 * Supports both instant zero-download procedural studio lighting (~3ms) and runtime
 * Radiance `.hdr` (RGBE) equirectangular HDRI prefiltering into the exact same GPU cubemaps.
 */

export type ProceduralIBLPreset = 'day' | 'studio' | 'sunset' | 'tokyo-night';

/** Maps a named procedural IBL preset to its WGSL `EnvParams.preset` u32 ID. */
export function proceduralIBLPresetToId(preset: ProceduralIBLPreset): number {
  switch (preset) {
    case 'studio':
      return 1;
    case 'sunset':
      return 2;
    case 'tokyo-night':
      return 3;
    case 'day':
    default:
      return 0;
  }
}

export interface SetEnvironmentHDROptions {
  /** Linear radiance multiplier applied during PMREM & irradiance baking (default `1.0`). */
  exposureScale?: number;
  /** Horizontal yaw rotation of the HDRI environment in radians (default `0.0`). */
  rotation?: number;
  /** When `true`, also switches the renderer backdrop to `'hdri'` skybox mode (default `false`). */
  asBackground?: boolean;
  /** Skybox mip-blur factor in `[0, 1]` applied when `asBackground` is `true`. */
  backgroundBlurriness?: number;
  /** Linear radiance multiplier for the HDRI skybox when `asBackground` is `true`. */
  backgroundIntensity?: number;
  /** Real-time Y-axis yaw rotation (radians) for the HDRI skybox when `asBackground` is `true`. */
  backgroundRotation?: number;
}

const BRDF_LUT_WGSL = /* wgsl */ `
const PI: f32 = 3.14159265359;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  let pos = p[vid];
  var out: VSOut;
  out.pos = vec4<f32>(pos, 0.0, 1.0);
  out.uv = vec2<f32>(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  return out;
}

fn radicalInverseVdC(bitsIn: u32) -> f32 {
  var bits = bitsIn;
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}

fn hammersley(i: u32, N: u32) -> vec2<f32> {
  return vec2<f32>(f32(i) / f32(N), radicalInverseVdC(i));
}

fn importanceSampleGGX(Xi: vec2<f32>, N: vec3<f32>, roughness: f32) -> vec3<f32> {
  let a = roughness * roughness;
  let phi = 2.0 * PI * Xi.x;
  let cosTheta = sqrt((1.0 - Xi.y) / (1.0 + (a * a - 1.0) * Xi.y));
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let H = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
  let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(N.z) < 0.999);
  let tangent = normalize(cross(up, N));
  let bitangent = cross(N, tangent);
  return normalize(tangent * H.x + bitangent * H.y + N * H.z);
}

fn geometrySchlickGGX_IBL(NdotV: f32, roughness: f32) -> f32 {
  let a = roughness;
  let k = (a * a) * 0.5;
  return NdotV / max(NdotV * (1.0 - k) + k, 1e-6);
}

fn geometrySmith_IBL(N: vec3<f32>, V: vec3<f32>, L: vec3<f32>, roughness: f32) -> f32 {
  return geometrySchlickGGX_IBL(max(dot(N, V), 0.0), roughness)
       * geometrySchlickGGX_IBL(max(dot(N, L), 0.0), roughness);
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let NdotV = max(in.uv.x, 0.001);
  let roughness = max(in.uv.y, 0.001);
  let V = vec3<f32>(sqrt(max(1.0 - NdotV * NdotV, 0.0)), 0.0, NdotV);
  let N = vec3<f32>(0.0, 0.0, 1.0);

  var A = 0.0;
  var B = 0.0;
  const SAMPLES: u32 = 128u;
  for (var i = 0u; i < SAMPLES; i = i + 1u) {
    let Xi = hammersley(i, SAMPLES);
    let H = importanceSampleGGX(Xi, N, roughness);
    let L = normalize(2.0 * dot(V, H) * H - V);
    let NdotL = max(L.z, 0.0);
    let NdotH = max(H.z, 0.0);
    let VdotH = max(dot(V, H), 0.0);
    if (NdotL > 0.0) {
      let G = geometrySmith_IBL(N, V, L, roughness);
      let GVis = (G * VdotH) / max(NdotH * NdotV, 1e-5);
      let Fc = pow(1.0 - VdotH, 5.0);
      A = A + (1.0 - Fc) * GVis;
      B = B + Fc * GVis;
    }
  }
  return vec4<f32>(A / f32(SAMPLES), B / f32(SAMPLES), 0.0, 1.0);
}
`;

const ENV_PREFILTER_WGSL = /* wgsl */ `
const PI: f32 = 3.14159265359;

struct EnvParams {
  face: u32,
  mode: u32,      // 0 = specular prefilter, 1 = diffuse irradiance
  roughness: f32,
  preset: u32,    // 0 = day, 1 = studio softbox dome, 2 = sunset, 3 = tokyo-night neon
};

@group(0) @binding(0) var<uniform> params: EnvParams;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  let pos = p[vid];
  var out: VSOut;
  out.pos = vec4<f32>(pos, 0.0, 1.0);
  out.uv = vec2<f32>(pos.x, pos.y); // [-1, 1]
  return out;
}

fn cubeFaceDir(face: u32, uv: vec2<f32>) -> vec3<f32> {
  let u = uv.x;
  let v = uv.y;
  switch face {
    case 0u: { return normalize(vec3<f32>( 1.0,  v, -u)); } // +X
    case 1u: { return normalize(vec3<f32>(-1.0,  v,  u)); } // -X
    case 2u: { return normalize(vec3<f32>( u,  1.0, -v)); } // +Y
    case 3u: { return normalize(vec3<f32>( u, -1.0,  v)); } // -Y
    case 4u: { return normalize(vec3<f32>( u,  v,  1.0)); } // +Z
    default: { return normalize(vec3<f32>(-u,  v, -1.0)); } // -Z
  }
}

// Multi-preset procedural HDR environment (0=day, 1=studio softbox dome, 2=sunset, 3=tokyo-night)
fn sampleStudioEnv(dir: vec3<f32>, preset: u32) -> vec3<f32> {
  let y = dir.y;
  if (preset == 1u) {
    // Luxury commercial studio softbox dome (dark charcoal cyc + 3 crisp rectangular softboxes)
    let cyc = mix(vec3<f32>(0.035, 0.038, 0.045), vec3<f32>(0.09, 0.095, 0.11), smoothstep(-0.2, 0.6, y));
    var col = cyc;
    // Overhead main bank softbox
    let topBank = smoothstep(0.66, 0.80, y) * smoothstep(0.58, 0.42, abs(dir.x)) * smoothstep(0.42, 0.28, abs(dir.z));
    col = col + vec3<f32>(4.6, 4.45, 4.2) * topBank;
    // Warm right-front key strip softbox
    let keyStrip = smoothstep(0.52, 0.68, dir.x) * smoothstep(0.52, 0.25, abs(dir.z - 0.30)) * smoothstep(-0.05, 0.12, y) * smoothstep(0.76, 0.56, y);
    col = col + vec3<f32>(4.2, 3.75, 3.15) * keyStrip;
    // Cool left-back rim strip softbox
    let rimStrip = smoothstep(0.50, 0.68, -dir.x) * smoothstep(0.55, 0.28, abs(dir.z + 0.25)) * smoothstep(0.0, 0.16, y) * smoothstep(0.72, 0.52, y);
    col = col + vec3<f32>(2.5, 3.1, 4.0) * rimStrip;
    return col;
  }
  if (preset == 2u) {
    // Golden sunset: deep indigo zenith, fiery crimson-amber horizon, low sun disk
    let skyGrad = mix(vec3<f32>(1.15, 0.42, 0.18), vec3<f32>(0.10, 0.15, 0.36), pow(clamp(y, 0.0, 1.0), 0.55));
    let groundGrad = mix(vec3<f32>(0.24, 0.12, 0.09), vec3<f32>(0.06, 0.04, 0.05), clamp(-y, 0.0, 1.0));
    var col = mix(groundGrad, skyGrad, smoothstep(-0.12, 0.14, y));
    let sunDir = normalize(vec3<f32>(-0.58, 0.24, -0.72));
    let sunDot = max(dot(dir, sunDir), 0.0);
    col = col + vec3<f32>(8.5, 4.4, 1.5) * pow(sunDot, 48.0);
    col = col + vec3<f32>(2.1, 0.95, 0.35) * pow(sunDot, 6.0) * 0.65;
    return col;
  }
  if (preset == 3u) {
    // Tokyo night neon glow: deep midnight zenith + cyan/magenta/amber urban horizon skyline
    let skyGrad = mix(vec3<f32>(0.06, 0.09, 0.22), vec3<f32>(0.012, 0.018, 0.055), pow(clamp(y, 0.0, 1.0), 0.6));
    let groundGrad = mix(vec3<f32>(0.04, 0.035, 0.07), vec3<f32>(0.015, 0.015, 0.025), clamp(-y, 0.0, 1.0));
    var col = mix(groundGrad, skyGrad, smoothstep(-0.12, 0.12, y));
    let horizonBand = exp(-abs(y - 0.05) * 9.5);
    let cyanGlow = smoothstep(-0.1, 0.7, dir.x) * horizonBand;
    let magentaGlow = smoothstep(-0.1, 0.7, -dir.x) * horizonBand;
    let amberGlow = smoothstep(0.1, 0.85, -dir.z) * horizonBand;
    col = col + vec3<f32>(0.15, 1.85, 2.65) * cyanGlow;
    col = col + vec3<f32>(2.45, 0.22, 1.55) * magentaGlow;
    col = col + vec3<f32>(2.2, 1.15, 0.25) * amberGlow * 0.7;
    let moonDir = normalize(vec3<f32>(0.42, 0.78, 0.46));
    col = col + vec3<f32>(0.55, 0.72, 1.2) * pow(max(dot(dir, moonDir), 0.0), 28.0);
    return col;
  }

  // Preset 0 (day): Rich sunlit architectural studio environment
  let skyGrad = mix(vec3<f32>(0.55, 0.72, 0.86), vec3<f32>(0.24, 0.44, 0.74), clamp(y, 0.0, 1.0));
  let groundGrad = mix(vec3<f32>(0.22, 0.21, 0.23), vec3<f32>(0.10, 0.11, 0.14), clamp(-y, 0.0, 1.0));
  var col = mix(groundGrad, skyGrad, smoothstep(-0.15, 0.18, y));

  // Overhead warm studio skylight softbox
  let topPanel = smoothstep(0.62, 0.85, y) * smoothstep(0.55, 0.15, abs(dir.x)) * smoothstep(0.65, 0.20, abs(dir.z));
  col = col + vec3<f32>(2.6, 2.5, 2.35) * topPanel;

  // Warm key sun light panel (+X, +Y, +Z)
  let keyDir = normalize(vec3<f32>(0.58, 0.72, 0.42));
  let keyDot = max(dot(dir, keyDir), 0.0);
  col = col + vec3<f32>(3.8, 3.25, 2.55) * pow(keyDot, 22.0);
  col = col + vec3<f32>(1.4, 1.25, 1.05) * pow(keyDot, 5.0) * 0.45;

  // Cool sky fill softbox (-X, +Y, -Z)
  let fillDir = normalize(vec3<f32>(-0.72, 0.45, -0.52));
  let fillDot = max(dot(dir, fillDir), 0.0);
  col = col + vec3<f32>(0.95, 1.45, 2.15) * pow(fillDot, 12.0);

  // Subtle amber architectural rim bounce on horizon
  let rimDir = normalize(vec3<f32>(0.25, 0.12, -0.95));
  let rimDot = max(dot(dir, rimDir), 0.0);
  col = col + vec3<f32>(1.5, 0.92, 0.45) * pow(rimDot, 18.0);

  return col;
}

fn radicalInverseVdC(bitsIn: u32) -> f32 {
  var bits = bitsIn;
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}

fn hammersley(i: u32, N: u32) -> vec2<f32> {
  return vec2<f32>(f32(i) / f32(N), radicalInverseVdC(i));
}

fn importanceSampleGGX(Xi: vec2<f32>, N: vec3<f32>, roughness: f32) -> vec3<f32> {
  let a = roughness * roughness;
  let phi = 2.0 * PI * Xi.x;
  let cosTheta = sqrt((1.0 - Xi.y) / (1.0 + (a * a - 1.0) * Xi.y));
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let H = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
  let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(N.z) < 0.999);
  let tangent = normalize(cross(up, N));
  let bitangent = cross(N, tangent);
  return normalize(tangent * H.x + bitangent * H.y + N * H.z);
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let N = cubeFaceDir(params.face, in.uv);

  if (params.mode == 1u) {
    // Cosine-weighted diffuse irradiance integral
    let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(N.y) < 0.999);
    let right = normalize(cross(up, N));
    let forward = cross(N, right);
    var accum = vec3<f32>(0.0);
    const SAMPLES: u32 = 64u;
    for (var i = 0u; i < SAMPLES; i = i + 1u) {
      let Xi = hammersley(i, SAMPLES);
      let phi = 2.0 * PI * Xi.x;
      let cosTheta = sqrt(1.0 - Xi.y);
      let sinTheta = sqrt(Xi.y);
      let sampleDir = normalize(right * (cos(phi) * sinTheta) + forward * (sin(phi) * sinTheta) + N * cosTheta);
      accum = accum + sampleStudioEnv(sampleDir, params.preset);
    }
    return vec4<f32>(accum / f32(SAMPLES), 1.0);
  }

  // Mip 0: direct studio lookup preserves crisp softbox highlights for mirrors & HDRI skybox
  if (params.roughness <= 0.005) {
    return vec4<f32>(sampleStudioEnv(N, params.preset), 1.0);
  }

  let roughness = max(params.roughness, 0.02);
  let V = N;
  var prefiltered = vec3<f32>(0.0);
  var totalWeight = 0.0;
  const SAMPLES: u32 = 48u;
  for (var i = 0u; i < SAMPLES; i = i + 1u) {
    let Xi = hammersley(i, SAMPLES);
    let H = importanceSampleGGX(Xi, N, roughness);
    let L = normalize(2.0 * dot(V, H) * H - V);
    let NdotL = max(dot(N, L), 0.0);
    if (NdotL > 0.0) {
      prefiltered = prefiltered + sampleStudioEnv(L, params.preset) * NdotL;
      totalWeight = totalWeight + NdotL;
    }
  }
  return vec4<f32>(prefiltered / max(totalWeight, 1e-4), 1.0);
}
`;

const ENV_EQUIRECT_PREFILTER_WGSL = /* wgsl */ `
const PI: f32 = 3.14159265359;
const TWO_PI: f32 = 6.28318530718;

struct EnvEquirectParams {
  face: u32,
  mode: u32,          // 0 = GGX specular PMREM, 1 = cosine diffuse irradiance
  roughness: f32,
  exposureScale: f32,
  rotation: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

@group(0) @binding(0) var<uniform> params: EnvEquirectParams;
@group(0) @binding(1) var envEquirect: texture_2d<f32>;
@group(0) @binding(2) var envSampler: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  let pos = p[vid];
  var out: VSOut;
  out.pos = vec4<f32>(pos, 0.0, 1.0);
  out.uv = vec2<f32>(pos.x, pos.y);
  return out;
}

fn cubeFaceDir(face: u32, uv: vec2<f32>) -> vec3<f32> {
  let u = uv.x;
  let v = uv.y;
  switch face {
    case 0u: { return normalize(vec3<f32>( 1.0,  v, -u)); } // +X
    case 1u: { return normalize(vec3<f32>(-1.0,  v,  u)); } // -X
    case 2u: { return normalize(vec3<f32>( u,  1.0, -v)); } // +Y
    case 3u: { return normalize(vec3<f32>( u, -1.0,  v)); } // -Y
    case 4u: { return normalize(vec3<f32>( u,  v,  1.0)); } // +Z
    default: { return normalize(vec3<f32>(-u,  v, -1.0)); } // -Z
  }
}

fn sampleEquirect(dir: vec3<f32>) -> vec3<f32> {
  let phi = atan2(dir.z, dir.x) + params.rotation;
  let u = fract(phi / TWO_PI + 0.5);
  let v = acos(clamp(dir.y, -1.0, 1.0)) / PI;
  let raw = textureSampleLevel(envEquirect, envSampler, vec2<f32>(u, v), 0.0).rgb;
  return min(max(raw, vec3<f32>(0.0)) * params.exposureScale, vec3<f32>(65504.0));
}

fn radicalInverseVdC(bitsIn: u32) -> f32 {
  var bits = bitsIn;
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}

fn hammersley(i: u32, N: u32) -> vec2<f32> {
  return vec2<f32>(f32(i) / f32(N), radicalInverseVdC(i));
}

fn importanceSampleGGX(Xi: vec2<f32>, N: vec3<f32>, roughness: f32) -> vec3<f32> {
  let a = roughness * roughness;
  let phi = TWO_PI * Xi.x;
  let cosTheta = sqrt((1.0 - Xi.y) / (1.0 + (a * a - 1.0) * Xi.y));
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let H = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
  let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(N.z) < 0.999);
  let tangent = normalize(cross(up, N));
  let bitangent = cross(N, tangent);
  return normalize(tangent * H.x + bitangent * H.y + N * H.z);
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let N = cubeFaceDir(params.face, in.uv);

  if (params.mode == 1u) {
    let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(N.y) < 0.999);
    let right = normalize(cross(up, N));
    let forward = cross(N, right);
    var accum = vec3<f32>(0.0);
    const IRR_SAMPLES: u32 = 128u;
    for (var i = 0u; i < IRR_SAMPLES; i = i + 1u) {
      let Xi = hammersley(i, IRR_SAMPLES);
      let phi = TWO_PI * Xi.x;
      let cosTheta = sqrt(1.0 - Xi.y);
      let sinTheta = sqrt(Xi.y);
      let sampleDir = normalize(right * (cos(phi) * sinTheta) + forward * (sin(phi) * sinTheta) + N * cosTheta);
      accum = accum + sampleEquirect(sampleDir);
    }
    return vec4<f32>(accum / f32(IRR_SAMPLES), 1.0);
  }

  // Mip 0: direct high-resolution mirror lookup preserves sharp HDRI sun & studio softbox edges
  if (params.roughness <= 0.005) {
    return vec4<f32>(sampleEquirect(N), 1.0);
  }

  let roughness = max(params.roughness, 0.02);
  let V = N;
  var prefiltered = vec3<f32>(0.0);
  var totalWeight = 0.0;
  const SPEC_SAMPLES: u32 = 64u;
  for (var i = 0u; i < SPEC_SAMPLES; i = i + 1u) {
    let Xi = hammersley(i, SPEC_SAMPLES);
    let H = importanceSampleGGX(Xi, N, roughness);
    let L = normalize(2.0 * dot(V, H) * H - V);
    let NdotL = max(dot(N, L), 0.0);
    if (NdotL > 0.0) {
      prefiltered = prefiltered + sampleEquirect(L) * NdotL;
      totalWeight = totalWeight + NdotL;
    }
  }
  return vec4<f32>(prefiltered / max(totalWeight, 1e-4), 1.0);
}
`;

export const IBL_SHADER_SOURCES = {
  brdfLut: BRDF_LUT_WGSL,
  envPrefilter: ENV_PREFILTER_WGSL,
  envEquirectPrefilter: ENV_EQUIRECT_PREFILTER_WGSL,
} as const;

export class IBLResources {
  readonly envCubemap: GPUTexture;
  readonly envView: GPUTextureView;
  readonly irradianceCubemap: GPUTexture;
  readonly irradianceView: GPUTextureView;
  readonly brdfLut: GPUTexture;
  readonly brdfLutView: GPUTextureView;
  readonly sampler: GPUSampler;
  readonly mipCount = 6;
  private readonly device: GPUDevice;
  private readonly studioLayout: GPUBindGroupLayout;
  private readonly studioPipe: GPURenderPipeline;
  private equirectLayout: GPUBindGroupLayout | null = null;
  private equirectPipe: GPURenderPipeline | null = null;
  private equirectSampler: GPUSampler | null = null;
  private _activePreset: ProceduralIBLPreset = 'day';
  private _hasCustomHDRI = false;
  private disposed = false;

  get activePreset(): ProceduralIBLPreset {
    return this._activePreset;
  }

  get hasCustomHDRI(): boolean {
    return this._hasCustomHDRI;
  }

  constructor(device: GPUDevice) {
    this.device = device;
    const envSize = 256;
    const irrSize = 32;
    const lutSize = 128;

    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      addressModeW: 'clamp-to-edge',
    });

    this.brdfLut = device.createTexture({
      size: [lutSize, lutSize, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.brdfLutView = this.brdfLut.createView();

    this.envCubemap = device.createTexture({
      size: [envSize, envSize, 6],
      mipLevelCount: this.mipCount,
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.envView = this.envCubemap.createView({ dimension: 'cube' });

    this.irradianceCubemap = device.createTexture({
      size: [irrSize, irrSize, 6],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.irradianceView = this.irradianceCubemap.createView({ dimension: 'cube' });

    // 1. Render BRDF LUT once
    const brdfMod = device.createShaderModule({ code: BRDF_LUT_WGSL });
    const brdfPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: brdfMod, entryPoint: 'vs_main' },
      fragment: { module: brdfMod, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    // 2. Build reusable Procedural Studio Prefilter pipeline
    const envMod = device.createShaderModule({ code: ENV_PREFILTER_WGSL });
    this.studioLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } }],
    });
    this.studioPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.studioLayout] }),
      vertex: { module: envMod, entryPoint: 'vs_main' },
      fragment: { module: envMod, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    const enc = device.createCommandEncoder();
    const bPass = enc.beginRenderPass({
      colorAttachments: [{ view: this.brdfLutView, loadOp: 'clear', storeOp: 'store' }],
    });
    bPass.setPipeline(brdfPipe);
    bPass.draw(3);
    bPass.end();

    const uniformBuf = this.encodeProceduralStudio(enc, 'day');
    device.queue.submit([enc.finish()]);
    uniformBuf.destroy();
  }

  private encodeProceduralStudio(enc: GPUCommandEncoder, preset: ProceduralIBLPreset): GPUBuffer {
    const presetId = proceduralIBLPresetToId(preset);
    const totalSlots = this.mipCount * 6 + 6;
    const uniformBuf = this.device.createBuffer({
      size: totalSlots * 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uArr = new ArrayBuffer(totalSlots * 256);
    const u32View = new Uint32Array(uArr);
    const f32View = new Float32Array(uArr);

    let slot = 0;
    for (let mip = 0; mip < this.mipCount; mip++) {
      const roughness = mip / (this.mipCount - 1);
      for (let face = 0; face < 6; face++) {
        const base = slot * 64;
        u32View[base] = face;
        u32View[base + 1] = 0; // specular prefilter
        f32View[base + 2] = roughness;
        u32View[base + 3] = presetId;
        slot++;
      }
    }
    for (let face = 0; face < 6; face++) {
      const base = slot * 64;
      u32View[base] = face;
      u32View[base + 1] = 1; // diffuse irradiance
      f32View[base + 2] = 1.0;
      u32View[base + 3] = presetId;
      slot++;
    }
    this.device.queue.writeBuffer(uniformBuf, 0, uArr);

    const envBG = this.device.createBindGroup({
      layout: this.studioLayout,
      entries: [{ binding: 0, resource: { buffer: uniformBuf, offset: 0, size: 16 } }],
    });

    this.encodeCubemapPasses(enc, this.studioPipe, envBG);
    return uniformBuf;
  }

  private encodeCubemapPasses(
    enc: GPUCommandEncoder,
    pipe: GPURenderPipeline,
    bg: GPUBindGroup,
  ): void {
    let curSlot = 0;
    for (let mip = 0; mip < this.mipCount; mip++) {
      for (let face = 0; face < 6; face++) {
        const view = this.envCubemap.createView({
          dimension: '2d',
          baseArrayLayer: face,
          arrayLayerCount: 1,
          baseMipLevel: mip,
          mipLevelCount: 1,
        });
        const pass = enc.beginRenderPass({
          colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bg, [curSlot * 256]);
        pass.draw(3);
        pass.end();
        curSlot++;
      }
    }

    for (let face = 0; face < 6; face++) {
      const view = this.irradianceCubemap.createView({
        dimension: '2d',
        baseArrayLayer: face,
        arrayLayerCount: 1,
        baseMipLevel: 0,
        mipLevelCount: 1,
      });
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bg, [curSlot * 256]);
      pass.draw(3);
      pass.end();
      curSlot++;
    }
  }

  /**
   * Prefilters a decoded equirectangular Radiance HDR image in-place into `envCubemap`
   * (6 faces x 6 GGX roughness mips) and `irradianceCubemap` (6 faces cosine irradiance).
   * All existing PBR bind groups update automatically with zero bind-group rebuilds.
   */
  setEnvironmentFromHDR(hdr: DecodedHDRImage, options?: SetEnvironmentHDROptions): void {
    if (this.disposed) return;

    const maxDim = this.device.limits?.maxTextureDimension2D ?? 8192;
    const fitted = downsampleHdrToMaxDimension(hdr, maxDim);
    const halfPixels = packRgbaFloat32ToFloat16(fitted.data);

    const exposureScale =
      options?.exposureScale !== undefined && Number.isFinite(options.exposureScale) && options.exposureScale >= 0
        ? options.exposureScale
        : 1.0;
    const rotation =
      options?.rotation !== undefined && Number.isFinite(options.rotation)
        ? options.rotation
        : 0.0;

    if (!this.equirectPipe || !this.equirectLayout || !this.equirectSampler) {
      const mod = this.device.createShaderModule({ code: ENV_EQUIRECT_PREFILTER_WGSL });
      this.equirectLayout = this.device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ],
      });
      this.equirectPipe = this.device.createRenderPipeline({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.equirectLayout] }),
        vertex: { module: mod, entryPoint: 'vs_main' },
        fragment: { module: mod, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list' },
      });
      this.equirectSampler = this.device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'repeat',
        addressModeV: 'clamp-to-edge',
      });
    }

    const equirectTex = this.device.createTexture({
      size: [fitted.width, fitted.height, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: equirectTex },
      halfPixels.buffer as ArrayBuffer,
      { bytesPerRow: fitted.width * 8, rowsPerImage: fitted.height },
      { width: fitted.width, height: fitted.height, depthOrArrayLayers: 1 },
    );

    const totalSlots = this.mipCount * 6 + 6;
    const uniformBuf = this.device.createBuffer({
      size: totalSlots * 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uArr = new ArrayBuffer(totalSlots * 256);
    const u32View = new Uint32Array(uArr);
    const f32View = new Float32Array(uArr);

    let slot = 0;
    for (let mip = 0; mip < this.mipCount; mip++) {
      const roughness = mip / (this.mipCount - 1);
      for (let face = 0; face < 6; face++) {
        const base = slot * 64;
        u32View[base] = face;
        u32View[base + 1] = 0;
        f32View[base + 2] = roughness;
        f32View[base + 3] = exposureScale;
        f32View[base + 4] = rotation;
        slot++;
      }
    }
    for (let face = 0; face < 6; face++) {
      const base = slot * 64;
      u32View[base] = face;
      u32View[base + 1] = 1;
      f32View[base + 2] = 1.0;
      f32View[base + 3] = exposureScale;
      f32View[base + 4] = rotation;
      slot++;
    }
    this.device.queue.writeBuffer(uniformBuf, 0, uArr);

    const bg = this.device.createBindGroup({
      layout: this.equirectLayout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuf, offset: 0, size: 32 } },
        { binding: 1, resource: equirectTex.createView() },
        { binding: 2, resource: this.equirectSampler },
      ],
    });

    const enc = this.device.createCommandEncoder();
    this.encodeCubemapPasses(enc, this.equirectPipe, bg);
    this.device.queue.submit([enc.finish()]);

    equirectTex.destroy();
    uniformBuf.destroy();
    this._hasCustomHDRI = true;
  }

  /**
   * Re-bakes the PMREM specular & diffuse irradiance cubemaps in-place for a named procedural
   * environment preset (`'day'`, `'studio'`, `'sunset'`, `'tokyo-night'`), skipping redundant
   * GPU work if already active without a custom HDRI override.
   */
  setProceduralEnvironment(preset: ProceduralIBLPreset = 'day'): void {
    if (this.disposed) return;
    if (!this._hasCustomHDRI && this._activePreset === preset) return;
    this.resetStudioEnvironment(preset);
  }

  /** Restores a built-in procedural cubemap preset in-place (defaults to `'day'`). */
  resetStudioEnvironment(preset: ProceduralIBLPreset = 'day'): void {
    if (this.disposed) return;
    const enc = this.device.createCommandEncoder();
    const uniformBuf = this.encodeProceduralStudio(enc, preset);
    this.device.queue.submit([enc.finish()]);
    uniformBuf.destroy();
    this._activePreset = preset;
    this._hasCustomHDRI = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.envCubemap.destroy();
    this.irradianceCubemap.destroy();
    this.brdfLut.destroy();
  }
}
