/**
 * True Linear HDR (`rgba16float`) Post-Processing & Cinema Pipeline:
 * - Screen-Space Contact Ambient Occlusion (GTAO-style 8-tap spiral noise over depth + bilateral blur)
 * - Real-Time Screen-Space Reflections (SSR) for rain-slicked roads & glossy floors
 * - Volumetric Sun Shafts (Screen-Space Radial Crepuscular God Rays)
 * - Resolution-Independent Adaptive HDR Bloom Pyramid (Karis anti-firefly prefilter -> 13-tap Jimenez
 *   downsample across 4–7 adaptive mip levels -> energy-normalized 9-tap tent upsample)
 * - Exact Blender 5.3.1 25-Stop AgX (Punchy/Base) / ACES Filmic / Neutral Tone Mapping + IEC sRGB output
 * - Zero-overhead Direct-SDR MSAA target support when all post-FX are disabled!
 */

import { TONE_MAP_WGSL_LIB, toneMapModeToId, type ToneMappingMode } from './tonemap.js';

export const MIN_BLOOM_MIPS = 4;
export const MAX_BLOOM_MIPS = 7;

export type SsrSurfaceMode = 'wet-asphalt' | 'studio-floor' | 'all-surfaces';

/** Maps `SsrSurfaceMode` to its WGSL uniform integer ID (`0` wet-asphalt, `1` studio-floor, `2` all-surfaces). */
export function ssrSurfaceModeToId(mode?: SsrSurfaceMode): number {
  if (mode === 'studio-floor') return 1;
  if (mode === 'all-surfaces') return 2;
  return 0;
}

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Pure CPU mirror of the SSR surface eligibility mask in `fs_atmos_ssr`:
 * - `'wet-asphalt'` (default): horizontal dark wet streets/asphalt (`abs(N.y)` + dark luma gate)
 * - `'studio-floor'`: any horizontal polished floor/marble/porcelain plinth (no dark luma gate)
 * - `'all-surfaces'`: glossy reflection across arbitrary 3D surface orientations
 */
export function evaluateSsrSurfaceWeight(
  normalY: number,
  baseLuma: number,
  intensity: number,
  mode: SsrSurfaceMode = 'wet-asphalt',
): number {
  if (!Number.isFinite(normalY) || !Number.isFinite(baseLuma) || !Number.isFinite(intensity) || intensity <= 0) {
    return 0;
  }
  const s = Math.max(0, Math.min(2, intensity));
  if (mode === 'all-surfaces') {
    return s;
  }
  const upMask = smoothstepCpu(0.86, 0.97, Math.abs(normalY));
  if (mode === 'studio-floor') {
    return upMask * s;
  }
  const darkAsphalt = smoothstepCpu(0.38, 0.06, Math.max(0, baseLuma));
  return upMask * darkAsphalt * s;
}

/**
 * Pure CPU mirror of the projection-agnostic world-space slab intersection test in `fs_atmos_ssr`.
 * Compares reconstructed world-space separation against physical `thicknessMeters` so SSR works
 * identically under both perspective and orthographic cameras without non-linear NDC bias bugs.
 */
export function evaluateSsrHit(
  rayNdcZ: number,
  sceneDepth: number,
  worldSepMeters: number,
  thicknessMeters = 0.35,
): boolean {
  if (
    !Number.isFinite(rayNdcZ) ||
    !Number.isFinite(sceneDepth) ||
    !Number.isFinite(worldSepMeters) ||
    sceneDepth >= 0.9994 ||
    rayNdcZ <= sceneDepth
  ) {
    return false;
  }
  const thick = Math.max(0.04, Math.min(4.0, Number.isFinite(thicknessMeters) ? thicknessMeters : 0.35));
  return worldSepMeters > 0.004 && worldSepMeters < thick;
}

/**
 * Physical thin-lens signed Circle-of-Confusion (CoC) radius in pixels (35mm full-frame 24 mm sensor height).
 * Negative values indicate foreground out-of-focus (`linearDepth < focusDistance`);
 * positive values indicate background out-of-focus (`linearDepth > focusDistance`);
 * exact `0.0` at the focal plane (`linearDepth === focusDistance`).
 */
export function computeCircleOfConfusionPx(
  linearDepth: number,
  focusDistance = 10.0,
  fStop = 2.8,
  focalLengthMm = 50.0,
  maxBlurPx = 12.0,
  viewportHeight = 1080,
): number {
  if (!Number.isFinite(linearDepth) || linearDepth <= 0) return 0;
  const fM = Math.max(8, Math.min(400, Number.isFinite(focalLengthMm) ? focalLengthMm : 50)) * 0.001;
  const n = Math.max(0.7, Math.min(32, Number.isFinite(fStop) ? fStop : 2.8));
  const focus = Math.max(fM + 0.05, Number.isFinite(focusDistance) ? focusDistance : 10);
  const maxB = Math.max(0, Math.min(32, Number.isFinite(maxBlurPx) ? maxBlurPx : 12));
  const h = Math.max(1, Number.isFinite(viewportHeight) ? viewportHeight : 1080);
  const cocSensorM = ((linearDepth - focus) / Math.max(linearDepth, 1e-4)) * ((fM * fM) / (n * (focus - fM)));
  const cocPx = (cocSensorM / 0.024) * h * 0.5;
  return Math.max(-maxB, Math.min(maxB, cocPx));
}

/**
 * Computes Rec.601 sRGB perceptual luminance (`0.299 R + 0.587 G + 0.114 B`, clamped `[0, 1]`)
 * packed into the LDR alpha channel for Timothy Lottes FXAA 3.11 edge detection.
 */
export function computePerceptualLuma(r: number, g: number, b: number): number {
  const cr = Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0;
  const cg = Number.isFinite(g) ? Math.min(1, Math.max(0, g)) : 0;
  const cb = Number.isFinite(b) ? Math.min(1, Math.max(0, b)) : 0;
  return 0.299 * cr + 0.587 * cg + 0.114 * cb;
}

/**
 * Computes radial optical chromatic aberration UV shift `[du, dv]` for a given normalized screen UV
 * and lens dispersion strength (`0..1`). Exact `[0, 0]` at screen center `(0.5, 0.5)`, growing
 * quadratically toward lens corners (`dir * r^2 * strength * 0.015`, matching `bary`'s `postprocess.wgsl`).
 */
export function computeChromaticAberrationOffset(
  uvX: number,
  uvY: number,
  strength: number,
): [number, number] {
  if (!Number.isFinite(uvX) || !Number.isFinite(uvY) || !Number.isFinite(strength)) {
    return [0, 0];
  }
  const s = Math.max(0, Math.min(1, strength));
  if (s <= 0.0005) return [0, 0];
  const dx = uvX - 0.5;
  const dy = uvY - 0.5;
  const r2 = dx * dx + dy * dy;
  const scale = r2 * s * 0.015;
  return [dx * scale, dy * scale];
}

/**
 * Edge-stopping depth weight for the 3x3 Joint Bilateral SSAO filter:
 * `exp(-|zSample - zCenter| / max(zCenter * 0.045, 0.08))`.
 * Preserves crisp silhouette edges between foreground objects and background/sky.
 */
export function computeBilateralDepthWeight(zCenter: number, zSample: number): number {
  if (!Number.isFinite(zCenter) || !Number.isFinite(zSample)) return 0.0;
  const dz = Math.abs(zSample - zCenter);
  const sigma = Math.max(Math.abs(zCenter) * 0.045, 0.08);
  return Math.exp(-dz / sigma);
}

/**
 * Pure CPU mirror of the projection-agnostic screen-space contact-shadow hit predicate
 * in `fs_atmos_ssr`. Evaluates whether a world-space shadow ray point (`rayNdcZ` in WebGPU `[0, 1]`)
 * lies strictly behind the visible depth-buffer surface (`sceneDepth`) within the physical
 * `[minBias, maxThickness]` occluder slab — works identically under perspective and orthographic cameras.
 */
export function evaluateContactShadowHit(
  rayNdcZ: number,
  sceneDepth: number,
  worldSepMeters: number,
  contactLengthMeters = 0.35,
  minBiasMeters = 0.012,
): boolean {
  if (
    !Number.isFinite(rayNdcZ) ||
    !Number.isFinite(sceneDepth) ||
    !Number.isFinite(worldSepMeters) ||
    sceneDepth >= 0.9998 ||
    rayNdcZ <= sceneDepth
  ) {
    return false;
  }
  const len = Math.max(0.05, Number.isFinite(contactLengthMeters) ? contactLengthMeters : 0.35);
  const minBias = Math.max(0.002, Number.isFinite(minBiasMeters) ? minBiasMeters : 0.012);
  const maxThick = Math.max(len * 0.85, 0.12);
  return worldSepMeters > minBias && worldSepMeters < maxThick;
}

/**
 * Computes the adaptive bloom mipmap pyramid depth (`4..7`) so the coarsest mip
 * converges to the same ~`60×33` physical grid across 1080p, 4K Retina, and 8K displays,
 * keeping bloom halo radius resolution-independent.
 */
export function computeBloomMipLevels(width: number, height: number): number {
  let bw = Math.max(1, width >> 1);
  let bh = Math.max(1, height >> 1);
  let levels = 1;
  while (levels < MAX_BLOOM_MIPS && Math.min(bw, bh) > 48) {
    bw = Math.max(1, bw >> 1);
    bh = Math.max(1, bh >> 1);
    levels++;
  }
  return Math.max(MIN_BLOOM_MIPS, Math.min(MAX_BLOOM_MIPS, levels));
}

const FULLSCREEN_VS = /* wgsl */ `
struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fs(@builtin(vertex_index) vid: u32) -> VSOut {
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
`;

function makeSsaoWGSL(msaa: boolean): string {
  const depthDecl = msaa
    ? `@group(0) @binding(1) var depthTex: texture_depth_multisampled_2d;`
    : `@group(0) @binding(1) var depthTex: texture_depth_2d;`;
  const loadDepth = (coordExpr: string) =>
    `textureLoad(depthTex, clamp(${coordExpr}, vec2<i32>(0), maxCoord), 0)`;

  return /* wgsl */ `
${FULLSCREEN_VS}

struct SsaoUniforms {
  params: vec4<f32>, // x: fullW, y: fullH, z: near, w: far
  tuning: vec4<f32>, // x: radiusPx, y: intensity, z: bias, w: pad
};

@group(0) @binding(0) var<uniform> u: SsaoUniforms;
${depthDecl}

fn linearizeDepth(d: f32) -> f32 {
  let near = u.params.z;
  let far = u.params.w;
  return (near * far) / max(far - d * (far - near), 1e-4);
}

@fragment
fn fs_ssao(in: VSOut) -> @location(0) vec4<f32> {
  let fullSize = vec2<i32>(i32(u.params.x), i32(u.params.y));
  let maxCoord = fullSize - vec2<i32>(1);
  let baseCoord = vec2<i32>(in.uv * u.params.xy);

  let d0 = ${loadDepth('baseCoord')};
  if (d0 >= 0.9998) {
    return vec4<f32>(1.0, u.params.w, 0.0, 1.0);
  }
  let z0 = linearizeDepth(d0);

  // One-sided min-slope tangent-plane reconstruction prevents self-occlusion on tilted floors/ramps
  // while remaining immune to depth jumps across silhouette edges.
  let zL = linearizeDepth(${loadDepth('baseCoord + vec2<i32>(-2, 0)')});
  let zR = linearizeDepth(${loadDepth('baseCoord + vec2<i32>( 2, 0)')});
  let zU = linearizeDepth(${loadDepth('baseCoord + vec2<i32>( 0,-2)')});
  let zD = linearizeDepth(${loadDepth('baseCoord + vec2<i32>( 0, 2)')});
  let dzdx = select(zR - z0, z0 - zL, abs(z0 - zL) < abs(zR - z0)) * 0.5;
  let dzdy = select(zD - z0, z0 - zU, abs(z0 - zU) < abs(zD - z0)) * 0.5;

  let noise = fract(52.9829189 * fract(dot(in.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
  let baseAngle = noise * 6.2831853;
  let radiusPx = clamp(u.tuning.x * (8.0 / max(z0, 1.5)), 4.0, 28.0);
  let bias = u.tuning.z * max(z0 * 0.015, 0.012);
  let maxRange = max(z0 * 0.16, 0.45);

  var occ = 0.0;
  const TAPS: i32 = 12;
  for (var i = 0; i < TAPS; i = i + 1) {
    let fi = (f32(i) + 0.5) / f32(TAPS);
    let ang = baseAngle + f32(i) * 2.39996323;
    let r = radiusPx * sqrt(fi);
    let ox = cos(ang) * r;
    let oy = sin(ang) * r;
    let coord = baseCoord + vec2<i32>(i32(ox), i32(oy));
    let ds = ${loadDepth('coord')};
    let zs = linearizeDepth(ds);
    let zPlane = z0 + dzdx * ox + dzdy * oy;
    let dz = zPlane - zs;
    let rangeFade = smoothstep(0.0, 1.0, 1.0 - abs(z0 - zs) / maxRange);
    let horizon = smoothstep(bias, bias + maxRange * 0.35, dz);
    occ = occ + horizon * rangeFade;
  }

  let ao = clamp(1.0 - (occ / f32(TAPS)) * u.tuning.y * 1.25, 0.22, 1.0);
  return vec4<f32>(ao, z0, 0.0, 1.0);
}
`;
}

function makeAtmosSsrWGSL(msaa: boolean): string {
  const depthDecl = msaa
    ? `@group(0) @binding(2) var depthTex: texture_depth_multisampled_2d;`
    : `@group(0) @binding(2) var depthTex: texture_depth_2d;`;
  const loadDepth = (coordExpr: string) =>
    `textureLoad(depthTex, clamp(${coordExpr}, vec2<i32>(0), maxCoord), 0)`;

  return /* wgsl */ `
${FULLSCREEN_VS}

struct AtmosUniforms {
  invViewProj: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,     // xyz: pos, w: ssrIntensity
  sunScreen: vec4<f32>,     // xy: sunUV, z: godRayIntensity, w: fullW
  sunColor: vec4<f32>,      // rgb: shaftTint, w: fullH
  contactParams: vec4<f32>, // xyz: normalized dirToSun (-dirLightDir), w: contactLengthMeters (0 = off)
  ssrParams: vec4<f32>,     // x: ssrSurfaceMode (0=wet-asphalt, 1=studio-floor, 2=all-surfaces), y: maxDist, z: thicknessM, w: pad
};

@group(0) @binding(0) var<uniform> a: AtmosUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
${depthDecl}
@group(0) @binding(3) var linSamp: sampler;

fn reconstructWorldPos(uv: vec2<f32>, depth: f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  let wp = a.invViewProj * ndc;
  return wp.xyz / max(abs(wp.w), 1e-5);
}

@fragment
fn fs_atmos_ssr(in: VSOut) -> @location(0) vec4<f32> {
  let fullSize = vec2<i32>(i32(a.sunScreen.w), i32(a.sunColor.w));
  let maxCoord = fullSize - vec2<i32>(1);
  let pix = vec2<i32>(in.uv * vec2<f32>(a.sunScreen.w, a.sunColor.w));
  let d0 = ${loadDepth('pix')};

  var outRgb = vec3<f32>(0.0);

  // 1. Volumetric Screen-Space God Rays (16-tap radial sky-occlusion scattering)
  if (a.sunScreen.z > 0.005) {
    let sunUV = a.sunScreen.xy;
    let delta = (sunUV - in.uv) / 16.0;
    var uv = in.uv;
    let noise = fract(52.9829189 * fract(dot(in.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
    uv = uv + delta * noise;
    var decay = 1.0;
    var rays = 0.0;
    for (var s = 0; s < 16; s = s + 1) {
      uv = uv + delta;
      let inScreen = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
      let c = vec2<i32>(clamp(uv, vec2<f32>(0.0), vec2<f32>(0.999)) * vec2<f32>(a.sunScreen.w, a.sunColor.w));
      let ds = ${loadDepth('c')};
      let isSky = step(0.9994, ds);
      rays = rays + isSky * decay * inScreen;
      decay = decay * 0.90;
    }
    let distFade = exp(-length(in.uv - sunUV) * 1.45);
    outRgb = outRgb + a.sunColor.rgb * (rays / 16.0) * a.sunScreen.z * distFade;
  }

  // 2. Projection-Agnostic Binary-Refined Screen-Space Reflections (SSR)
  //    Supports wet-asphalt (0), polished studio-floor (1), and arbitrary 3D glossy surfaces (2)
  //    with silhouette-safe normal reconstruction, IGN ray jitter, world-space thickness, and 4-step binary refinement.
  if (a.cameraPos.w > 0.01 && d0 < 0.9994) {
    let wp = reconstructWorldPos(in.uv, d0);
    let invW = 1.0 / max(a.sunScreen.w, 1.0);
    let invH = 1.0 / max(a.sunColor.w, 1.0);
    let dL = ${loadDepth('pix + vec2<i32>(-2, 0)')};
    let dR = ${loadDepth('pix + vec2<i32>( 2, 0)')};
    let dU = ${loadDepth('pix + vec2<i32>( 0,-2)')};
    let dD = ${loadDepth('pix + vec2<i32>( 0, 2)')};
    let useL = abs(d0 - dL) < abs(dR - d0);
    let useU = abs(d0 - dU) < abs(dD - d0);
    let wpX = select(
      reconstructWorldPos(in.uv + vec2<f32>( 2.0 * invW, 0.0), dR) - wp,
      wp - reconstructWorldPos(in.uv + vec2<f32>(-2.0 * invW, 0.0), dL),
      useL,
    );
    let wpY = select(
      reconstructWorldPos(in.uv + vec2<f32>(0.0,  2.0 * invH), dD) - wp,
      wp - reconstructWorldPos(in.uv + vec2<f32>(0.0, -2.0 * invH), dU),
      useU,
    );
    let rawN = cross(wpY, wpX);
    let rawNLen2 = dot(rawN, rawN);
    let V = normalize(wp - a.cameraPos.xyz);
    var nEst = select(vec3<f32>(0.0, 1.0, 0.0), rawN * inverseSqrt(max(rawNLen2, 1e-12)), rawNLen2 > 1e-12);
    if (dot(nEst, -V) < 0.0) {
      nEst = -nEst;
    }

    let ssrMode = u32(a.ssrParams.x + 0.5);
    let upMask = smoothstep(0.86, 0.97, abs(nEst.y));
    var reflWeight = a.cameraPos.w;
    if (ssrMode == 0u) {
      let baseCol = textureSampleLevel(hdrTex, linSamp, in.uv, 0.0).rgb;
      let baseLum = dot(baseCol, vec3<f32>(0.299, 0.587, 0.114));
      let darkAsphalt = smoothstep(0.38, 0.06, baseLum);
      reflWeight = upMask * darkAsphalt * a.cameraPos.w;
    } else if (ssrMode == 1u) {
      reflWeight = upMask * a.cameraPos.w;
    }

    if (reflWeight > 0.01) {
      let reflN = select(
        normalize(mix(vec3<f32>(0.0, 1.0, 0.0), nEst, 0.35)),
        nEst,
        ssrMode == 2u,
      );
      let reflDir = normalize(reflect(V, reflN));
      let maxDist = max(a.ssrParams.y, 1.0);
      let thickM = max(a.ssrParams.z, 0.04);
      let noiseR = fract(52.9829189 * fract(dot(in.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
      let baseStep = maxDist / 28.0;
      var prevPos = wp + reflN * 0.025;
      var marchPos = prevPos + reflDir * (baseStep * noiseR);
      var hitUv = vec2<f32>(0.0);
      var hitDist = maxDist;
      var hitFound = 0.0;

      for (var stepIdx = 0; stepIdx < 16; stepIdx = stepIdx + 1) {
        let stepLen = baseStep * (1.0 + f32(stepIdx) * 0.12);
        prevPos = marchPos;
        marchPos = marchPos + reflDir * stepLen;
        let clip = a.viewProj * vec4<f32>(marchPos, 1.0);
        if (clip.w <= 1e-4) { break; }
        let ndc = clip.xyz / clip.w;
        let suv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
        if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995 || ndc.z < 0.0 || ndc.z > 1.0) {
          break;
        }
        let sc = vec2<i32>(suv * vec2<f32>(a.sunScreen.w, a.sunColor.w));
        let sceneD = ${loadDepth('sc')};
        if (sceneD < 0.9994 && ndc.z > sceneD) {
          let sceneWp = reconstructWorldPos(suv, sceneD);
          let sep = length(marchPos - sceneWp);
          if (sep > 0.004 && sep < thickM * (1.0 + f32(stepIdx) * 0.10)) {
            // 4-step binary search refinement between prevPos and marchPos eliminates banding streaks
            var loPos = prevPos;
            var hiPos = marchPos;
            var bestUv = suv;
            for (var bi = 0; bi < 4; bi = bi + 1) {
              let midPos = (loPos + hiPos) * 0.5;
              let mClip = a.viewProj * vec4<f32>(midPos, 1.0);
              if (mClip.w <= 1e-4) { break; }
              let mNdc = mClip.xyz / mClip.w;
              let mUv = vec2<f32>(mNdc.x * 0.5 + 0.5, 0.5 - mNdc.y * 0.5);
              let mCoord = vec2<i32>(clamp(mUv, vec2<f32>(0.0), vec2<f32>(0.999)) * vec2<f32>(a.sunScreen.w, a.sunColor.w));
              let mDepth = ${loadDepth('mCoord')};
              if (mDepth < 0.9994 && mNdc.z > mDepth) {
                hiPos = midPos;
                bestUv = mUv;
              } else {
                loPos = midPos;
              }
            }
            hitUv = bestUv;
            hitDist = length(hiPos - wp);
            hitFound = 1.0;
            break;
          }
        }
      }

      if (hitFound > 0.5) {
        let edgeFade = smoothstep(0.0, 0.10, hitUv.x) * smoothstep(1.0, 0.90, hitUv.x)
                     * smoothstep(0.0, 0.10, hitUv.y) * smoothstep(1.0, 0.90, hitUv.y);
        let distFade = clamp(1.0 - hitDist / maxDist, 0.0, 1.0);
        let camFade = smoothstep(-0.90, -0.25, dot(reflDir, V));
        let hitCol = textureSampleLevel(hdrTex, linSamp, hitUv, 0.0).rgb * edgeFade * distFade * camFade;
        let ndotv = clamp(dot(-V, reflN), 0.0, 1.0);
        let fresnelBoost = select(
          0.12 + 0.88 * pow(1.0 - ndotv, 5.0),
          0.45 + 0.85 * pow(1.0 - ndotv, 3.0),
          ssrMode == 0u,
        );
        outRgb = outRgb + hitCol * reflWeight * fresnelBoost;
      }
    }
  }

  // 3. Projection-Agnostic Screen-Space Contact Shadows (8-step IGN-jittered depth raymarch toward sun)
  // Closes sub-centimeter shadow-map bias gaps under macro parts, tires, bolts & moldings (perspective + ortho).
  var contactVis = 1.0;
  let contactLen = a.contactParams.w;
  if (contactLen > 0.001 && d0 < 0.9994) {
    let wp = reconstructWorldPos(in.uv, d0);
    let sunL = normalize(a.contactParams.xyz);
    let noiseC = fract(52.9829189 * fract(dot(in.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
    let stepM = contactLen / 8.0;
    let camDist = length(wp - a.cameraPos.xyz);
    let minBias = clamp(camDist * 0.0035, 0.008, 0.06);
    let maxThick = max(contactLen * 0.85, 0.12);
    var hitOcc = 0.0;

    for (var cs = 0; cs < 8; cs = cs + 1) {
      let fi = (f32(cs) + 0.35 + noiseC * 0.65) / 8.0;
      let samplePos = wp + sunL * (fi * contactLen);
      let clip = a.viewProj * vec4<f32>(samplePos, 1.0);
      if (clip.w <= 1e-4) { break; }
      let ndc = clip.xyz / clip.w;
      let suv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
      if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995 || ndc.z < 0.0 || ndc.z > 1.0) {
        break;
      }
      let sc = vec2<i32>(suv * vec2<f32>(a.sunScreen.w, a.sunColor.w));
      let sceneD = ${loadDepth('sc')};
      if (sceneD < 0.9998 && ndc.z > sceneD) {
        let sceneWp = reconstructWorldPos(suv, sceneD);
        let sep = length(samplePos - sceneWp);
        if (sep > minBias && sep < maxThick) {
          let edgeFade = smoothstep(0.0, 0.06, suv.x) * smoothstep(1.0, 0.94, suv.x)
                       * smoothstep(0.0, 0.06, suv.y) * smoothstep(1.0, 0.94, suv.y);
          let distFade = 1.0 - fi * 0.55;
          hitOcc = max(hitOcc, edgeFade * distFade);
          break;
        }
      }
    }
    contactVis = clamp(1.0 - hitOcc * 0.85, 0.15, 1.0);
  }

  return vec4<f32>(outRgb, contactVis);
}
`;
}

const BLUR_WGSL = /* wgsl */ `
${FULLSCREEN_VS}

struct BlurParams {
  texelSize: vec4<f32>, // x: 1/w, y: 1/h, z: threshold, w: knee
};

@group(0) @binding(0) var<uniform> u: BlurParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var linSamp: sampler;

@fragment
fn fs_ssao_blur(in: VSOut) -> @location(0) vec4<f32> {
  // 3x3 Joint Bilateral Depth-Aware Filter (eliminates SSAO halo bleeding across silhouettes)
  let dims = vec2<i32>(textureDimensions(srcTex));
  let maxCoord = max(dims - vec2<i32>(1), vec2<i32>(0));
  let pix = clamp(vec2<i32>(in.uv * vec2<f32>(dims)), vec2<i32>(0), maxCoord);
  let center = textureLoad(srcTex, pix, 0);
  let z0 = center.g;
  let invSigma = 1.0 / max(abs(z0) * 0.045, 0.08);

  var sumAo = center.r * 4.0;
  var sumW = 4.0;
  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
      if (dx == 0 && dy == 0) { continue; }
      let c = clamp(pix + vec2<i32>(dx, dy), vec2<i32>(0), maxCoord);
      let s = textureLoad(srcTex, c, 0);
      let spatial = select(1.0, 2.0, dx == 0 || dy == 0);
      let w = spatial * exp(-abs(s.g - z0) * invSigma);
      sumAo = sumAo + s.r * w;
      sumW = sumW + w;
    }
  }
  let ao = sumAo / max(sumW, 1e-4);
  return vec4<f32>(ao, ao, ao, 1.0);
}

fn karisWeight(c: vec3<f32>) -> f32 {
  return 1.0 / (1.0 + max(c.r, max(c.g, c.b)));
}

@fragment
fn fs_bloom_prefilter(in: VSOut) -> @location(0) vec4<f32> {
  // Karis 4-quadrant luminance-weighted prefilter eliminates sub-pixel specular firefly shimmer
  let t = u.texelSize.xy;
  let c0 = max(textureSample(srcTex, linSamp, in.uv + vec2<f32>(-t.x, -t.y)).rgb, vec3<f32>(0.0));
  let c1 = max(textureSample(srcTex, linSamp, in.uv + vec2<f32>( t.x, -t.y)).rgb, vec3<f32>(0.0));
  let c2 = max(textureSample(srcTex, linSamp, in.uv + vec2<f32>(-t.x,  t.y)).rgb, vec3<f32>(0.0));
  let c3 = max(textureSample(srcTex, linSamp, in.uv + vec2<f32>( t.x,  t.y)).rgb, vec3<f32>(0.0));
  let w0 = karisWeight(c0);
  let w1 = karisWeight(c1);
  let w2 = karisWeight(c2);
  let w3 = karisWeight(c3);
  let col = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-4);
  let lum = max(col.r, max(col.g, col.b));
  let thresh = u.texelSize.z;
  let knee = max(u.texelSize.w, 0.001);
  let soft = clamp(lum - thresh + knee, 0.0, 2.0 * knee);
  let contrib = max(lum - thresh, (soft * soft) / (4.0 * knee)) / max(lum, 1e-4);
  return vec4<f32>(col * max(contrib, 0.0), 1.0);
}

@fragment
fn fs_bloom_down(in: VSOut) -> @location(0) vec4<f32> {
  // 13-tap Jimenez (SIGGRAPH 2014) dual-box downsample: energy-preserving & artifact-free
  let t = u.texelSize.xy;
  let a = textureSample(srcTex, linSamp, in.uv + vec2<f32>(-2.0 * t.x,  2.0 * t.y)).rgb;
  let b = textureSample(srcTex, linSamp, in.uv + vec2<f32>( 0.0,        2.0 * t.y)).rgb;
  let c = textureSample(srcTex, linSamp, in.uv + vec2<f32>( 2.0 * t.x,  2.0 * t.y)).rgb;
  let d = textureSample(srcTex, linSamp, in.uv + vec2<f32>(-2.0 * t.x,  0.0      )).rgb;
  let e = textureSample(srcTex, linSamp, in.uv).rgb;
  let f = textureSample(srcTex, linSamp, in.uv + vec2<f32>( 2.0 * t.x,  0.0      )).rgb;
  let g = textureSample(srcTex, linSamp, in.uv + vec2<f32>(-2.0 * t.x, -2.0 * t.y)).rgb;
  let h = textureSample(srcTex, linSamp, in.uv + vec2<f32>( 0.0,       -2.0 * t.y)).rgb;
  let i = textureSample(srcTex, linSamp, in.uv + vec2<f32>( 2.0 * t.x, -2.0 * t.y)).rgb;
  let j = textureSample(srcTex, linSamp, in.uv + vec2<f32>(-t.x,        t.y      )).rgb;
  let k = textureSample(srcTex, linSamp, in.uv + vec2<f32>( t.x,        t.y      )).rgb;
  let l = textureSample(srcTex, linSamp, in.uv + vec2<f32>(-t.x,       -t.y      )).rgb;
  let m = textureSample(srcTex, linSamp, in.uv + vec2<f32>( t.x,       -t.y      )).rgb;

  var col = e * 0.125;
  col = col + (a + c + g + i) * 0.03125;
  col = col + (b + d + f + h) * 0.0625;
  col = col + (j + k + l + m) * 0.125;
  return vec4<f32>(max(col, vec3<f32>(0.0)), 1.0);
}

@fragment
fn fs_bloom_up(in: VSOut) -> @location(0) vec4<f32> {
  let t = u.texelSize.xy * 1.35;
  var col = textureSample(srcTex, linSamp, in.uv).rgb * 4.0;
  col = col + (
    textureSample(srcTex, linSamp, in.uv + vec2<f32>(-t.x,  0.0)).rgb +
    textureSample(srcTex, linSamp, in.uv + vec2<f32>( t.x,  0.0)).rgb +
    textureSample(srcTex, linSamp, in.uv + vec2<f32>( 0.0, -t.y)).rgb +
    textureSample(srcTex, linSamp, in.uv + vec2<f32>( 0.0,  t.y)).rgb
  ) * 2.0;
  col = col + (
    textureSample(srcTex, linSamp, in.uv + vec2<f32>(-t.x, -t.y)).rgb +
    textureSample(srcTex, linSamp, in.uv + vec2<f32>( t.x, -t.y)).rgb +
    textureSample(srcTex, linSamp, in.uv + vec2<f32>(-t.x,  t.y)).rgb +
    textureSample(srcTex, linSamp, in.uv + vec2<f32>( t.x,  t.y)).rgb
  );
  return vec4<f32>(col / 16.0, 1.0);
}
`;

const COMPOSITE_WGSL = /* wgsl */ `
${FULLSCREEN_VS}
${TONE_MAP_WGSL_LIB}

struct CompositeParams {
  settings: vec4<f32>, // x: exposure, y: bloomIntensity, z: ssaoStrength, w: vignette
  extras: vec4<f32>,   // x: atmosStrength, y: contrast, z: saturation, w: toneMapMode (0=AgxPunchy,1=Agx,2=Aces,3=Neutral)
  optics: vec4<f32>,   // x: chromaticAberration (0..1), y: filmGrain (0..1), z: frameSeed, w: contactShadowIntensity (0..1)
};

@group(0) @binding(0) var<uniform> u: CompositeParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var aoTex: texture_2d<f32>;
@group(0) @binding(4) var atmosTex: texture_2d<f32>;
@group(0) @binding(5) var linSamp: sampler;

fn evalCompositeSrgb(uv: vec2<f32>, fragXy: vec2<f32>) -> vec3<f32> {
  let d = uv - vec2<f32>(0.5);
  let r2 = dot(d, d);
  var hdr = textureSampleLevel(hdrTex, linSamp, uv, 0.0).rgb;
  if (u.optics.x > 0.0005) {
    let caOff = d * (r2 * u.optics.x * 0.015);
    let rCh = textureSampleLevel(hdrTex, linSamp, clamp(uv + caOff, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
    let bCh = textureSampleLevel(hdrTex, linSamp, clamp(uv - caOff, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).b;
    hdr = vec3<f32>(rCh, hdr.g, bCh);
  }
  let bloom = textureSampleLevel(bloomTex, linSamp, uv, 0.0).rgb;
  let ao = textureSampleLevel(aoTex, linSamp, uv, 0.0).r;
  let atmosSample = textureSampleLevel(atmosTex, linSamp, uv, 0.0);
  let contactVis = mix(1.0, atmosSample.a, u.optics.w);

  var col = hdr * (mix(1.0, ao, u.settings.z) * contactVis) + atmosSample.rgb * u.extras.x + bloom * u.settings.y;

  let vig = 1.0 - r2 * u.settings.w;
  col = col * max(vig, 0.70);

  var mapped = applyToneMap(col * u.settings.x, u.extras.w);
  // Cinematic contrast around perceptual mid-grey pivot (1.0 = exact identity)
  if (abs(u.extras.y - 1.0) > 0.0005) {
    mapped = clamp((mapped - vec3<f32>(0.5)) * u.extras.y + vec3<f32>(0.5), vec3<f32>(0.0), vec3<f32>(1.0));
  }
  // Subtle cinematic saturation lift
  let luma = dot(mapped, vec3<f32>(0.2126, 0.7152, 0.0722));
  let graded = clamp(mix(vec3<f32>(luma), mapped, u.extras.z), vec3<f32>(0.0), vec3<f32>(1.0));
  var srgb = linearToSrgb(graded);
  // Luminance-adaptive temporal 35mm cinema film grain (peaks in midtones, breaks 8-bit banding)
  if (u.optics.y > 0.0005) {
    let seed = vec2<f32>(u.optics.z * 0.61803399, u.optics.z * 0.75487767);
    let ign = fract(52.9829189 * fract(dot(fragXy + seed * 64.0, vec2<f32>(0.06711056, 0.00583715)))) - 0.5;
    let sLuma = dot(srgb, vec3<f32>(0.299, 0.587, 0.114));
    let midWeight = clamp(4.0 * sLuma * (1.0 - sLuma), 0.15, 1.0);
    srgb = clamp(srgb + vec3<f32>(ign * u.optics.y * 0.075 * midWeight), vec3<f32>(0.0), vec3<f32>(1.0));
  }
  return srgb;
}

@fragment
fn fs_composite(in: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(evalCompositeSrgb(in.uv, in.pos.xy), 1.0);
}

@fragment
fn fs_composite_luma(in: VSOut) -> @location(0) vec4<f32> {
  let srgb = evalCompositeSrgb(in.uv, in.pos.xy);
  let luma = dot(srgb, vec3<f32>(0.299, 0.587, 0.114));
  return vec4<f32>(srgb, luma);
}
`;

const FXAA_WGSL = /* wgsl */ `
${FULLSCREEN_VS}

struct FxaaParams {
  invSize: vec4<f32>, // x: 1/w, y: 1/h, z: subpixQuality (0.75), w: edgeThreshold (0.125)
};

@group(0) @binding(0) var<uniform> u: FxaaParams;
@group(0) @binding(1) var ldrTex: texture_2d<f32>;
@group(0) @binding(2) var linSamp: sampler;

@fragment
fn fs_fxaa(in: VSOut) -> @location(0) vec4<f32> {
  let px = u.invSize.xy;
  let rgbaM = textureSampleLevel(ldrTex, linSamp, in.uv, 0.0);
  let lumaM = rgbaM.a;
  let lumaN = textureSampleLevel(ldrTex, linSamp, in.uv + vec2<f32>( 0.0, -px.y), 0.0).a;
  let lumaS = textureSampleLevel(ldrTex, linSamp, in.uv + vec2<f32>( 0.0,  px.y), 0.0).a;
  let lumaW = textureSampleLevel(ldrTex, linSamp, in.uv + vec2<f32>(-px.x,  0.0), 0.0).a;
  let lumaE = textureSampleLevel(ldrTex, linSamp, in.uv + vec2<f32>( px.x,  0.0), 0.0).a;

  let lumaMin = min(lumaM, min(min(lumaN, lumaS), min(lumaW, lumaE)));
  let lumaMax = max(lumaM, max(max(lumaN, lumaS), max(lumaW, lumaE)));
  let lumaRange = lumaMax - lumaMin;

  if (lumaRange < max(0.0312, lumaMax * u.invSize.w)) {
    return vec4<f32>(rgbaM.rgb, 1.0);
  }

  let lumaNW = textureSampleLevel(ldrTex, linSamp, in.uv + vec2<f32>(-px.x, -px.y), 0.0).a;
  let lumaNE = textureSampleLevel(ldrTex, linSamp, in.uv + vec2<f32>( px.x, -px.y), 0.0).a;
  let lumaSW = textureSampleLevel(ldrTex, linSamp, in.uv + vec2<f32>(-px.x,  px.y), 0.0).a;
  let lumaSE = textureSampleLevel(ldrTex, linSamp, in.uv + vec2<f32>( px.x,  px.y), 0.0).a;

  let lumaNS = lumaN + lumaS;
  let lumaWE = lumaW + lumaE;
  let edgeH = abs(lumaNW + lumaNE - 2.0 * lumaN) + 2.0 * abs(lumaW + lumaE - 2.0 * lumaM) + abs(lumaSW + lumaSE - 2.0 * lumaS);
  let edgeV = abs(lumaNW + lumaSW - 2.0 * lumaW) + 2.0 * abs(lumaN + lumaS - 2.0 * lumaM) + abs(lumaNE + lumaSE - 2.0 * lumaE);
  let isHorz = edgeH >= edgeV;

  let luma1 = select(lumaW, lumaN, isHorz);
  let luma2 = select(lumaE, lumaS, isHorz);
  let grad1 = abs(luma1 - lumaM);
  let grad2 = abs(luma2 - lumaM);
  let is1Steep = grad1 >= grad2;
  let gradScaled = 0.25 * max(grad1, grad2);

  var stepLen = select(px.x, px.y, isHorz);
  var lumaLocalAvg = 0.5 * (luma2 + lumaM);
  if (is1Steep) {
    stepLen = -stepLen;
    lumaLocalAvg = 0.5 * (luma1 + lumaM);
  }

  var curUv = in.uv;
  if (isHorz) {
    curUv.y = curUv.y + stepLen * 0.5;
  } else {
    curUv.x = curUv.x + stepLen * 0.5;
  }
  let off = select(vec2<f32>(0.0, px.y), vec2<f32>(px.x, 0.0), isHorz);

  var uv1 = curUv - off;
  var uv2 = curUv + off;
  var end1 = textureSampleLevel(ldrTex, linSamp, uv1, 0.0).a - lumaLocalAvg;
  var end2 = textureSampleLevel(ldrTex, linSamp, uv2, 0.0).a - lumaLocalAvg;
  var reached1 = abs(end1) >= gradScaled;
  var reached2 = abs(end2) >= gradScaled;

  var steps = array<f32, 4>(1.5, 2.0, 4.0, 8.0);
  for (var s = 0; s < 4; s = s + 1) {
    if (reached1 && reached2) { break; }
    let mul = steps[s];
    if (!reached1) {
      uv1 = uv1 - off * mul;
      end1 = textureSampleLevel(ldrTex, linSamp, uv1, 0.0).a - lumaLocalAvg;
      reached1 = abs(end1) >= gradScaled;
    }
    if (!reached2) {
      uv2 = uv2 + off * mul;
      end2 = textureSampleLevel(ldrTex, linSamp, uv2, 0.0).a - lumaLocalAvg;
      reached2 = abs(end2) >= gradScaled;
    }
  }

  let dist1 = select(in.uv.y - uv1.y, in.uv.x - uv1.x, isHorz);
  let dist2 = select(uv2.y - in.uv.y, uv2.x - in.uv.x, isHorz);
  let isDir1 = dist1 < dist2;
  let distFinal = min(dist1, dist2);
  let edgeThick = max(dist1 + dist2, 1e-4);
  let isCenterSmall = lumaM < lumaLocalAvg;
  let correctVar = (select(end2, end1, isDir1) < 0.0) != isCenterSmall;
  let pixelOffset = select(0.0, 0.5 - distFinal / edgeThick, correctVar);

  // Sub-pixel aliasing factor (smoothstep^2 * subpixQuality)
  let lumaAvg = (2.0 * (lumaNS + lumaWE) + lumaNW + lumaNE + lumaSW + lumaSE) / 12.0;
  let sub1 = clamp(abs(lumaAvg - lumaM) / max(lumaRange, 1e-4), 0.0, 1.0);
  let sub2 = (-2.0 * sub1 + 3.0) * sub1 * sub1;
  let subOffset = sub2 * sub2 * u.invSize.z;

  let finalOffset = max(pixelOffset, subOffset);
  var finalUv = in.uv;
  if (isHorz) {
    finalUv.y = finalUv.y + finalOffset * stepLen;
  } else {
    finalUv.x = finalUv.x + finalOffset * stepLen;
  }
  return vec4<f32>(textureSampleLevel(ldrTex, linSamp, finalUv, 0.0).rgb, 1.0);
}
`;

export interface SanitizedSurfaceSize {
  width: number;
  height: number;
  valid: boolean;
}

function makeDofWGSL(msaa: boolean): string {
  const depthDecl = msaa
    ? `@group(0) @binding(2) var depthTex: texture_depth_multisampled_2d;`
    : `@group(0) @binding(2) var depthTex: texture_depth_2d;`;
  const loadDepth = (coordExpr: string) =>
    `textureLoad(depthTex, clamp(${coordExpr}, vec2<i32>(0), maxCoord), 0)`;

  return /* wgsl */ `
${FULLSCREEN_VS}

struct DofUniforms {
  params: vec4<f32>, // x: fullW, y: fullH, z: near, w: far
  lens: vec4<f32>,   // x: focusDist, y: cocScalePx, z: maxBlurPx, w: pad
};

@group(0) @binding(0) var<uniform> d: DofUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
${depthDecl}
@group(0) @binding(3) var linSamp: sampler;

fn linearizeDepthDof(depth: f32) -> f32 {
  let near = d.params.z;
  let far = d.params.w;
  return (near * far) / max(far - depth * (far - near), 1e-4);
}

fn signedCocPx(z: f32) -> f32 {
  let focus = d.lens.x;
  let raw = ((z - focus) / max(z, 1e-4)) * d.lens.y;
  return clamp(raw, -d.lens.z, d.lens.z);
}

@fragment
fn fs_dof(in: VSOut) -> @location(0) vec4<f32> {
  let fullSize = vec2<i32>(i32(d.params.x), i32(d.params.y));
  let maxCoord = max(fullSize - vec2<i32>(1), vec2<i32>(0));
  let invSize = vec2<f32>(1.0 / max(d.params.x, 1.0), 1.0 / max(d.params.y, 1.0));
  let baseCoord = clamp(vec2<i32>(in.uv * d.params.xy), vec2<i32>(0), maxCoord);

  let centerCol = textureSampleLevel(hdrTex, linSamp, in.uv, 0.0).rgb;
  let z0 = linearizeDepthDof(${loadDepth('baseCoord')});
  let coc0 = signedCocPx(z0);
  let absCoc0 = abs(coc0);
  let maxR = max(d.lens.z, 0.5);

  let noise = fract(52.9829189 * fract(dot(in.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
  let baseAngle = noise * 6.2831853;

  var accum = centerCol;
  var weightSum = 1.0;

  const TAPS: i32 = 16;
  for (var i = 0; i < TAPS; i = i + 1) {
    let fi = (f32(i) + 0.5) / f32(TAPS);
    let ang = baseAngle + f32(i) * 2.39996323;
    let rPx = maxR * sqrt(fi);
    let offPx = vec2<f32>(cos(ang) * rPx, sin(ang) * rPx);
    let sUv = clamp(in.uv + offPx * invSize, vec2<f32>(0.0), vec2<f32>(1.0));
    let sCoord = clamp(vec2<i32>(sUv * d.params.xy), vec2<i32>(0), maxCoord);

    let zs = linearizeDepthDof(${loadDepth('sCoord')});
    let cocs = signedCocPx(zs);
    let absCocs = abs(cocs);

    // Depth-aware gather: foreground bokeh naturally bleeds over sharp background,
    // while background blur is strictly masked from bleeding onto sharp foreground silhouettes.
    let fgMask = select(0.0, 1.0, zs < z0 - 0.05 && absCocs >= rPx * 0.85);
    let bgMask = select(0.0, 1.0, zs >= z0 - 0.15 && absCoc0 >= rPx * 0.85);
    let tapW = max(fgMask, bgMask) * smoothstep(0.35, 1.25, max(absCoc0, absCocs));

    let sCol = textureSampleLevel(hdrTex, linSamp, sUv, 0.0).rgb;
    accum = accum + sCol * tapW;
    weightSum = weightSum + tapW;
  }

  return vec4<f32>(accum / max(weightSum, 1e-4), 1.0);
}
`;
}

/**
 * Guards WebGPU surface/attachment dimensions against `0x0`, negative, `NaN`/`Infinity`,
 * and dimensions exceeding `device.limits.maxTextureDimension2D`.
 */
export function sanitizeSurfaceDimensions(
  width: number,
  height: number,
  maxTextureDimension2D = 8192,
): SanitizedSurfaceSize {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0, valid: false };
  }
  const maxDim = Math.max(1, Math.floor(Number.isFinite(maxTextureDimension2D) ? maxTextureDimension2D : 8192));
  const w = Math.min(maxDim, Math.floor(width));
  const h = Math.min(maxDim, Math.floor(height));
  if (w <= 0 || h <= 0) {
    return { width: 0, height: 0, valid: false };
  }
  return { width: w, height: h, valid: true };
}

export function getPostProcessShaderSources(): Record<string, string> {
  return {
    ssaoSingle: makeSsaoWGSL(false),
    ssaoMsaa: makeSsaoWGSL(true),
    atmosSsrSingle: makeAtmosSsrWGSL(false),
    atmosSsrMsaa: makeAtmosSsrWGSL(true),
    blur: BLUR_WGSL,
    dofSingle: makeDofWGSL(false),
    dofMsaa: makeDofWGSL(true),
    composite: COMPOSITE_WGSL,
    fxaa: FXAA_WGSL,
  };
}

export interface PostProcessConfig {
  exposure: number;
  bloomEnabled: boolean;
  bloomThreshold: number;
  bloomIntensity: number;
  ssaoEnabled: boolean;
  ssaoIntensity: number;
  contactShadowsEnabled?: boolean;
  contactShadowLength?: number;
  contactShadowIntensity?: number;
  sunDirToLight?: [number, number, number];
  ssrEnabled: boolean;
  ssrIntensity: number;
  ssrSurfaceMode?: SsrSurfaceMode;
  ssrMaxDistance?: number;
  ssrThickness?: number;
  godRaysEnabled: boolean;
  godRaysIntensity: number;
  sunScreenUV: [number, number];
  sunShaftColor: [number, number, number];
  cameraPos: [number, number, number];
  viewProj: Float32Array;
  invViewProj: Float32Array;
  vignette: number;
  saturation: number;
  contrast?: number;
  chromaticAberration?: number;
  filmGrain?: number;
  toneMapping?: ToneMappingMode;
  fxaaEnabled?: boolean;
  dofEnabled?: boolean;
  dofFocusDistance?: number;
  dofAperture?: number;
  dofFocalLength?: number;
  dofMaxBlur?: number;
}

export class PostProcessor {
  hdrMsaaTex: GPUTexture | null = null;
  sdrMsaaTex: GPUTexture | null = null;
  hdrColorTex: GPUTexture | null = null;
  depthTex: GPUTexture | null = null;
  opaqueSceneTex: GPUTexture | null = null;
  opaqueSceneView: GPUTextureView | null = null;

  private ssaoTex: GPUTexture | null = null;
  private ssaoBlurTex: GPUTexture | null = null;
  private atmosTex: GPUTexture | null = null;
  private dofTex: GPUTexture | null = null;
  private ldrFxaaTex: GPUTexture | null = null;
  private bloomMips: GPUTexture[] = [];
  private bloomMipDims: Array<[number, number]> = [];
  private width = 0;
  private height = 0;
  private frameCounter = 0;
  private disposed = false;

  private readonly sampler: GPUSampler;
  private readonly ssaoUniformBuf: GPUBuffer;
  private readonly atmosUniformBuf: GPUBuffer;
  private readonly blurUniformBuf: GPUBuffer;
  private readonly dofUniformBuf: GPUBuffer;
  private readonly compositeUniformBuf: GPUBuffer;
  private readonly fxaaUniformBuf: GPUBuffer;
  private readonly ssaoData = new Float32Array(8);
  private readonly atmosData = new Float32Array(52); // 2x mat4 + 5x vec4 = 208 bytes
  private readonly blurData = new Float32Array(16 * 64); // 16 x 256B dynamic slots (up to 7 bloom mips)
  private readonly dofData = new Float32Array(8);
  private readonly compositeData = new Float32Array(12);
  private readonly fxaaData = new Float32Array(4);

  private readonly ssaoLayout: GPUBindGroupLayout;
  private readonly atmosLayout: GPUBindGroupLayout;
  private readonly blurLayout: GPUBindGroupLayout;
  private readonly compositeLayout: GPUBindGroupLayout;
  private readonly fxaaLayout: GPUBindGroupLayout;

  private readonly ssaoPipe: GPURenderPipeline;
  private readonly atmosPipe: GPURenderPipeline;
  private readonly dofPipe: GPURenderPipeline;
  private readonly ssaoBlurPipe: GPURenderPipeline;
  private readonly bloomPrefilterPipe: GPURenderPipeline;
  private readonly bloomDownPipe: GPURenderPipeline;
  private readonly bloomUpPipe: GPURenderPipeline;
  private readonly compositePipe: GPURenderPipeline;
  private readonly compositeLdrPipe: GPURenderPipeline;
  private readonly fxaaPipe: GPURenderPipeline;

  private ssaoBG!: GPUBindGroup;
  private atmosBG!: GPUBindGroup;
  private dofBG: GPUBindGroup | null = null;
  private ssaoBlurBG!: GPUBindGroup;
  private bloomPrefilterBG!: GPUBindGroup;
  private bloomDownBGs: GPUBindGroup[] = [];
  private bloomUpBGs: GPUBindGroup[] = [];
  private compositeBG!: GPUBindGroup;
  private compositeDofBG: GPUBindGroup | null = null;
  private fxaaBG: GPUBindGroup | null = null;

  constructor(
    private readonly device: GPUDevice,
    private readonly swapFormat: GPUTextureFormat,
    private readonly sampleCount: number,
  ) {
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.ssaoUniformBuf = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.atmosUniformBuf = device.createBuffer({
      size: 52 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.blurUniformBuf = device.createBuffer({
      size: 16 * 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.dofUniformBuf = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.compositeUniformBuf = device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.fxaaUniformBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const isMsaa = sampleCount > 1;
    this.ssaoLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', multisampled: isMsaa } },
      ],
    });

    this.atmosLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', multisampled: isMsaa } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    this.blurLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    this.compositeLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.fxaaLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const ssaoMod = device.createShaderModule({ code: makeSsaoWGSL(isMsaa) });
    this.ssaoPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.ssaoLayout] }),
      vertex: { module: ssaoMod, entryPoint: 'vs_fs' },
      fragment: { module: ssaoMod, entryPoint: 'fs_ssao', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    const atmosMod = device.createShaderModule({ code: makeAtmosSsrWGSL(isMsaa) });
    this.atmosPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.atmosLayout] }),
      vertex: { module: atmosMod, entryPoint: 'vs_fs' },
      fragment: { module: atmosMod, entryPoint: 'fs_atmos_ssr', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    const dofMod = device.createShaderModule({ code: makeDofWGSL(isMsaa) });
    this.dofPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.atmosLayout] }),
      vertex: { module: dofMod, entryPoint: 'vs_fs' },
      fragment: { module: dofMod, entryPoint: 'fs_dof', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    const blurMod = device.createShaderModule({ code: BLUR_WGSL });
    const blurPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.blurLayout] });

    this.ssaoBlurPipe = device.createRenderPipeline({
      layout: blurPipeLayout,
      vertex: { module: blurMod, entryPoint: 'vs_fs' },
      fragment: { module: blurMod, entryPoint: 'fs_ssao_blur', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });

    this.bloomPrefilterPipe = device.createRenderPipeline({
      layout: blurPipeLayout,
      vertex: { module: blurMod, entryPoint: 'vs_fs' },
      fragment: { module: blurMod, entryPoint: 'fs_bloom_prefilter', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    this.bloomDownPipe = device.createRenderPipeline({
      layout: blurPipeLayout,
      vertex: { module: blurMod, entryPoint: 'vs_fs' },
      fragment: { module: blurMod, entryPoint: 'fs_bloom_down', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    this.bloomUpPipe = device.createRenderPipeline({
      layout: blurPipeLayout,
      vertex: { module: blurMod, entryPoint: 'vs_fs' },
      fragment: {
        module: blurMod,
        entryPoint: 'fs_bloom_up',
        targets: [
          {
            format: 'rgba16float',
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    });

    const compMod = device.createShaderModule({ code: COMPOSITE_WGSL });
    const compPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.compositeLayout] });
    this.compositePipe = device.createRenderPipeline({
      layout: compPipeLayout,
      vertex: { module: compMod, entryPoint: 'vs_fs' },
      fragment: { module: compMod, entryPoint: 'fs_composite', targets: [{ format: this.swapFormat }] },
      primitive: { topology: 'triangle-list' },
    });
    this.compositeLdrPipe = device.createRenderPipeline({
      layout: compPipeLayout,
      vertex: { module: compMod, entryPoint: 'vs_fs' },
      fragment: { module: compMod, entryPoint: 'fs_composite_luma', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
    const fxaaMod = device.createShaderModule({ code: FXAA_WGSL });
    this.fxaaPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.fxaaLayout] }),
      vertex: { module: fxaaMod, entryPoint: 'vs_fs' },
      fragment: { module: fxaaMod, entryPoint: 'fs_fxaa', targets: [{ format: this.swapFormat }] },
      primitive: { topology: 'triangle-list' },
    });
  }

  ensureSize(width: number, height: number): boolean {
    if (this.disposed) return false;
    const maxDim = this.device.limits?.maxTextureDimension2D ?? 8192;
    const safe = sanitizeSurfaceDimensions(width, height, maxDim);
    if (!safe.valid) {
      return false;
    }
    const w = safe.width;
    const h = safe.height;
    if (w === this.width && h === this.height && this.hdrColorTex) return true;
    this.width = w;
    this.height = h;

    this.destroyTargets();

    if (this.sampleCount > 1) {
      this.hdrMsaaTex = this.device.createTexture({
        size: [w, h, 1],
        sampleCount: this.sampleCount,
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.sdrMsaaTex = this.device.createTexture({
        size: [w, h, 1],
        sampleCount: this.sampleCount,
        format: this.swapFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    } else {
      this.hdrMsaaTex = null;
      this.sdrMsaaTex = null;
    }

    this.hdrColorTex = this.device.createTexture({
      size: [w, h, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });

    this.depthTex = this.device.createTexture({
      size: [w, h, 1],
      sampleCount: this.sampleCount,
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    const hw = Math.max(1, w >> 1);
    const hh = Math.max(1, h >> 1);
    this.ssaoTex = this.device.createTexture({
      size: [hw, hh, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.ssaoBlurTex = this.device.createTexture({
      size: [hw, hh, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.atmosTex = this.device.createTexture({
      size: [hw, hh, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    this.bloomMips = [];
    this.bloomMipDims = [];
    const mipLevels = computeBloomMipLevels(w, h);
    let bw = hw;
    let bh = hh;
    for (let i = 0; i < mipLevels; i++) {
      const mw = Math.max(1, bw);
      const mh = Math.max(1, bh);
      this.bloomMipDims.push([mw, mh]);
      this.bloomMips.push(
        this.device.createTexture({
          size: [mw, mh, 1],
          format: 'rgba16float',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        }),
      );
      bw = Math.max(1, bw >> 1);
      bh = Math.max(1, bh >> 1);
    }

    this.ssaoBG = this.device.createBindGroup({
      layout: this.ssaoLayout,
      entries: [
        { binding: 0, resource: { buffer: this.ssaoUniformBuf } },
        { binding: 1, resource: this.depthTex.createView() },
      ],
    });
    this.atmosBG = this.device.createBindGroup({
      layout: this.atmosLayout,
      entries: [
        { binding: 0, resource: { buffer: this.atmosUniformBuf } },
        { binding: 1, resource: this.hdrColorTex.createView() },
        { binding: 2, resource: this.depthTex.createView() },
        { binding: 3, resource: this.sampler },
      ],
    });
    this.ssaoBlurBG = this.device.createBindGroup({
      layout: this.blurLayout,
      entries: [
        { binding: 0, resource: { buffer: this.blurUniformBuf, offset: 0, size: 16 } },
        { binding: 1, resource: this.ssaoTex.createView() },
        { binding: 2, resource: this.sampler },
      ],
    });
    this.bloomPrefilterBG = this.device.createBindGroup({
      layout: this.blurLayout,
      entries: [
        { binding: 0, resource: { buffer: this.blurUniformBuf, offset: 0, size: 16 } },
        { binding: 1, resource: this.hdrColorTex.createView() },
        { binding: 2, resource: this.sampler },
      ],
    });
    const mipCount = this.bloomMips.length;
    this.bloomDownBGs = [];
    for (let i = 0; i < mipCount - 1; i++) {
      this.bloomDownBGs.push(
        this.device.createBindGroup({
          layout: this.blurLayout,
          entries: [
            { binding: 0, resource: { buffer: this.blurUniformBuf, offset: 0, size: 16 } },
            { binding: 1, resource: this.bloomMips[i].createView() },
            { binding: 2, resource: this.sampler },
          ],
        }),
      );
    }
    this.bloomUpBGs = [];
    for (let i = mipCount - 1; i >= 1; i--) {
      this.bloomUpBGs.push(
        this.device.createBindGroup({
          layout: this.blurLayout,
          entries: [
            { binding: 0, resource: { buffer: this.blurUniformBuf, offset: 0, size: 16 } },
            { binding: 1, resource: this.bloomMips[i].createView() },
            { binding: 2, resource: this.sampler },
          ],
        }),
      );
    }
    this.compositeBG = this.device.createBindGroup({
      layout: this.compositeLayout,
      entries: [
        { binding: 0, resource: { buffer: this.compositeUniformBuf } },
        { binding: 1, resource: this.hdrColorTex.createView() },
        { binding: 2, resource: this.bloomMips[0].createView() },
        { binding: 3, resource: this.ssaoBlurTex.createView() },
        { binding: 4, resource: this.atmosTex.createView() },
        { binding: 5, resource: this.sampler },
      ],
    });
    return true;
  }

  encodePostProcess(
    encoder: GPUCommandEncoder,
    swapView: GPUTextureView,
    near: number,
    far: number,
    cfg: PostProcessConfig,
  ): void {
    const hw = Math.max(1, this.width >> 1);
    const hh = Math.max(1, this.height >> 1);

    const mipCount = this.bloomMips.length;
    const steps = Math.max(0, mipCount - 1);
    const setSlot = (slot: number, x: number, y: number, z = 0, w = 0) => {
      const o = slot * 64;
      this.blurData[o] = x;
      this.blurData[o + 1] = y;
      this.blurData[o + 2] = z;
      this.blurData[o + 3] = w;
    };
    setSlot(0, 1 / hw, 1 / hh);
    setSlot(1, 1 / this.width, 1 / this.height, cfg.bloomThreshold, 0.35);
    for (let i = 0; i < steps; i++) {
      const [mw, mh] = this.bloomMipDims[i];
      setSlot(2 + i, 1 / mw, 1 / mh);
    }
    for (let i = 0; i < steps; i++) {
      const srcIdx = mipCount - 1 - i;
      const [mw, mh] = this.bloomMipDims[srcIdx];
      setSlot(2 + steps + i, 1 / mw, 1 / mh);
    }
    this.device.queue.writeBuffer(this.blurUniformBuf, 0, this.blurData);

    // 1. SSAO pass + blur
    if (cfg.ssaoEnabled) {
      this.ssaoData[0] = this.width;
      this.ssaoData[1] = this.height;
      this.ssaoData[2] = near;
      this.ssaoData[3] = far;
      this.ssaoData[4] = 14.0;
      this.ssaoData[5] = cfg.ssaoIntensity;
      this.ssaoData[6] = 0.08;
      this.ssaoData[7] = 0;
      this.device.queue.writeBuffer(this.ssaoUniformBuf, 0, this.ssaoData);

      const pSsao = encoder.beginRenderPass({
        colorAttachments: [{ view: this.ssaoTex!.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      pSsao.setPipeline(this.ssaoPipe);
      pSsao.setBindGroup(0, this.ssaoBG);
      pSsao.draw(3);
      pSsao.end();

      const pBlur = encoder.beginRenderPass({
        colorAttachments: [{ view: this.ssaoBlurTex!.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      pBlur.setPipeline(this.ssaoBlurPipe);
      pBlur.setBindGroup(0, this.ssaoBlurBG, [0]);
      pBlur.draw(3);
      pBlur.end();
    }

    // 2. Volumetric God Rays + Real-Time Wet-Asphalt SSR + Projection-Agnostic Contact Shadows
    const runAtmosVisual = cfg.ssrEnabled || cfg.godRaysEnabled;
    const runContactShadows = Boolean(cfg.contactShadowsEnabled);
    const runAtmos = runAtmosVisual || runContactShadows;
    if (runAtmos) {
      const sd = cfg.sunDirToLight ?? [0.55, 0.85, 0.45];
      const sdLen = Math.hypot(sd[0], sd[1], sd[2]) || 1;
      const contactLen =
        runContactShadows && Number.isFinite(cfg.contactShadowLength)
          ? Math.max(0.05, Math.min(4.0, cfg.contactShadowLength!))
          : runContactShadows
            ? 0.35
            : 0.0;
      this.atmosData.set(cfg.invViewProj, 0);
      this.atmosData.set(cfg.viewProj, 16);
      this.atmosData[32] = cfg.cameraPos[0];
      this.atmosData[33] = cfg.cameraPos[1];
      this.atmosData[34] = cfg.cameraPos[2];
      this.atmosData[35] = cfg.ssrEnabled ? cfg.ssrIntensity : 0.0;
      this.atmosData[36] = cfg.sunScreenUV[0];
      this.atmosData[37] = cfg.sunScreenUV[1];
      this.atmosData[38] = cfg.godRaysEnabled ? cfg.godRaysIntensity : 0.0;
      this.atmosData[39] = this.width;
      this.atmosData[40] = cfg.sunShaftColor[0];
      this.atmosData[41] = cfg.sunShaftColor[1];
      this.atmosData[42] = cfg.sunShaftColor[2];
      this.atmosData[43] = this.height;
      this.atmosData[44] = sd[0] / sdLen;
      this.atmosData[45] = sd[1] / sdLen;
      this.atmosData[46] = sd[2] / sdLen;
      this.atmosData[47] = contactLen;
      this.atmosData[48] = ssrSurfaceModeToId(cfg.ssrSurfaceMode);
      this.atmosData[49] =
        cfg.ssrMaxDistance !== undefined && Number.isFinite(cfg.ssrMaxDistance)
          ? Math.max(1.0, Math.min(200.0, cfg.ssrMaxDistance))
          : 24.0;
      this.atmosData[50] =
        cfg.ssrThickness !== undefined && Number.isFinite(cfg.ssrThickness)
          ? Math.max(0.04, Math.min(4.0, cfg.ssrThickness))
          : 0.35;
      this.atmosData[51] = 0.0;
      this.device.queue.writeBuffer(this.atmosUniformBuf, 0, this.atmosData);

      const pAtmos = encoder.beginRenderPass({
        colorAttachments: [{ view: this.atmosTex!.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      pAtmos.setPipeline(this.atmosPipe);
      pAtmos.setBindGroup(0, this.atmosBG);
      pAtmos.draw(3);
      pAtmos.end();
    }

    // 3. Adaptive Resolution-Independent Multi-Mip HDR Bloom Pyramid (4..7 levels)
    if (cfg.bloomEnabled && mipCount >= 2) {
      const pPre = encoder.beginRenderPass({
        colorAttachments: [{ view: this.bloomMips[0].createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      pPre.setPipeline(this.bloomPrefilterPipe);
      pPre.setBindGroup(0, this.bloomPrefilterBG, [256]);
      pPre.draw(3);
      pPre.end();

      for (let i = 0; i < steps; i++) {
        const pDown = encoder.beginRenderPass({
          colorAttachments: [{ view: this.bloomMips[i + 1].createView(), loadOp: 'clear', storeOp: 'store' }],
        });
        pDown.setPipeline(this.bloomDownPipe);
        pDown.setBindGroup(0, this.bloomDownBGs[i], [(2 + i) * 256]);
        pDown.draw(3);
        pDown.end();
      }

      for (let i = 0; i < steps; i++) {
        const dstIdx = mipCount - 2 - i;
        const pUp = encoder.beginRenderPass({
          colorAttachments: [
            { view: this.bloomMips[dstIdx].createView(), loadOp: 'load', storeOp: 'store' },
          ],
        });
        pUp.setPipeline(this.bloomUpPipe);
        pUp.setBindGroup(0, this.bloomUpBGs[i], [(2 + steps + i) * 256]);
        pUp.draw(3);
        pUp.end();
      }
    }

    // 3b. Optional Physical Thin-Lens Linear HDR Bokeh Depth of Field (lazy VRAM allocation)
    let activeCompositeBG = this.compositeBG;
    if (cfg.dofEnabled) {
      if (!this.dofTex || !this.dofBG || !this.compositeDofBG) {
        this.dofTex = this.device.createTexture({
          size: [this.width, this.height, 1],
          format: 'rgba16float',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
        this.dofBG = this.device.createBindGroup({
          layout: this.atmosLayout,
          entries: [
            { binding: 0, resource: { buffer: this.dofUniformBuf } },
            { binding: 1, resource: this.hdrColorTex!.createView() },
            { binding: 2, resource: this.depthTex!.createView() },
            { binding: 3, resource: this.sampler },
          ],
        });
        this.compositeDofBG = this.device.createBindGroup({
          layout: this.compositeLayout,
          entries: [
            { binding: 0, resource: { buffer: this.compositeUniformBuf } },
            { binding: 1, resource: this.dofTex.createView() },
            { binding: 2, resource: this.bloomMips[0].createView() },
            { binding: 3, resource: this.ssaoBlurTex!.createView() },
            { binding: 4, resource: this.atmosTex!.createView() },
            { binding: 5, resource: this.sampler },
          ],
        });
      }
      const fM = Math.max(8, Math.min(400, cfg.dofFocalLength ?? 50)) * 0.001;
      const nStop = Math.max(0.7, Math.min(32, cfg.dofAperture ?? 2.8));
      const focusDist = Math.max(fM + 0.05, cfg.dofFocusDistance ?? 10.0);
      const maxBlurPx = Math.max(0.5, Math.min(32, cfg.dofMaxBlur ?? 12.0));
      const cocScalePx = ((fM * fM) / (nStop * (focusDist - fM))) * (this.height / 0.048);

      this.dofData[0] = this.width;
      this.dofData[1] = this.height;
      this.dofData[2] = near;
      this.dofData[3] = far;
      this.dofData[4] = focusDist;
      this.dofData[5] = cocScalePx;
      this.dofData[6] = maxBlurPx;
      this.dofData[7] = 0;
      this.device.queue.writeBuffer(this.dofUniformBuf, 0, this.dofData);

      const pDof = encoder.beginRenderPass({
        colorAttachments: [{ view: this.dofTex.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      pDof.setPipeline(this.dofPipe);
      pDof.setBindGroup(0, this.dofBG);
      pDof.draw(3);
      pDof.end();

      activeCompositeBG = this.compositeDofBG;
    }

    // 4. Final Blender AgX / ACES / Neutral Tone Mapping + Lens Optics + IEC sRGB Composite -> Swapchain
    // Normalize additive mip energy across adaptive pyramid depths (3.0/steps matches 4-mip baseline)
    const bloomEnergyScale = steps > 0 ? 3.0 / steps : 1.0;
    const contrast = cfg.contrast !== undefined && Number.isFinite(cfg.contrast) ? Math.max(0.25, Math.min(2.5, cfg.contrast)) : 1.0;
    const chromaticAberration = cfg.chromaticAberration !== undefined && Number.isFinite(cfg.chromaticAberration)
      ? Math.max(0.0, Math.min(1.0, cfg.chromaticAberration))
      : 0.0;
    const filmGrain = cfg.filmGrain !== undefined && Number.isFinite(cfg.filmGrain)
      ? Math.max(0.0, Math.min(1.0, cfg.filmGrain))
      : 0.0;
    this.frameCounter = (this.frameCounter + 1) & 1023;
    this.compositeData[0] = cfg.exposure;
    this.compositeData[1] = cfg.bloomEnabled ? cfg.bloomIntensity * bloomEnergyScale : 0.0;
    this.compositeData[2] = cfg.ssaoEnabled ? 1.0 : 0.0;
    this.compositeData[3] = cfg.vignette;
    this.compositeData[4] = runAtmosVisual ? 1.0 : 0.0;
    this.compositeData[5] = contrast;
    this.compositeData[6] = cfg.saturation;
    this.compositeData[7] = toneMapModeToId(cfg.toneMapping);
    this.compositeData[8] = chromaticAberration;
    this.compositeData[9] = filmGrain;
    this.compositeData[10] = this.frameCounter;
    this.compositeData[11] = runContactShadows
      ? Math.max(0.0, Math.min(1.0, Number.isFinite(cfg.contactShadowIntensity) ? cfg.contactShadowIntensity! : 0.72))
      : 0.0;
    this.device.queue.writeBuffer(this.compositeUniformBuf, 0, this.compositeData);

    if (cfg.fxaaEnabled) {
      if (!this.ldrFxaaTex || !this.fxaaBG) {
        this.ldrFxaaTex = this.device.createTexture({
          size: [this.width, this.height, 1],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
        this.fxaaBG = this.device.createBindGroup({
          layout: this.fxaaLayout,
          entries: [
            { binding: 0, resource: { buffer: this.fxaaUniformBuf } },
            { binding: 1, resource: this.ldrFxaaTex.createView() },
            { binding: 2, resource: this.sampler },
          ],
        });
      }
      const pComp = encoder.beginRenderPass({
        colorAttachments: [{ view: this.ldrFxaaTex.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      pComp.setPipeline(this.compositeLdrPipe);
      pComp.setBindGroup(0, activeCompositeBG);
      pComp.draw(3);
      pComp.end();

      this.fxaaData[0] = 1 / this.width;
      this.fxaaData[1] = 1 / this.height;
      this.fxaaData[2] = 0.75;
      this.fxaaData[3] = 0.125;
      this.device.queue.writeBuffer(this.fxaaUniformBuf, 0, this.fxaaData);

      const pFxaa = encoder.beginRenderPass({
        colorAttachments: [{ view: swapView, loadOp: 'clear', storeOp: 'store' }],
      });
      pFxaa.setPipeline(this.fxaaPipe);
      pFxaa.setBindGroup(0, this.fxaaBG);
      pFxaa.draw(3);
      pFxaa.end();
    } else {
      const pComp = encoder.beginRenderPass({
        colorAttachments: [{ view: swapView, loadOp: 'clear', storeOp: 'store' }],
      });
      pComp.setPipeline(this.compositePipe);
      pComp.setBindGroup(0, activeCompositeBG);
      pComp.draw(3);
      pComp.end();
    }
  }

  private destroyTargets(): void {
    this.hdrMsaaTex?.destroy();
    this.hdrMsaaTex = null;
    this.sdrMsaaTex?.destroy();
    this.sdrMsaaTex = null;
    this.hdrColorTex?.destroy();
    this.hdrColorTex = null;
    this.opaqueSceneTex?.destroy();
    this.opaqueSceneTex = null;
    this.opaqueSceneView = null;
    this.depthTex?.destroy();
    this.depthTex = null;
    this.ssaoTex?.destroy();
    this.ssaoTex = null;
    this.ssaoBlurTex?.destroy();
    this.ssaoBlurTex = null;
    this.atmosTex?.destroy();
    this.atmosTex = null;
    this.dofTex?.destroy();
    this.dofTex = null;
    this.dofBG = null;
    this.compositeDofBG = null;
    this.ldrFxaaTex?.destroy();
    this.ldrFxaaTex = null;
    this.fxaaBG = null;
    for (const m of this.bloomMips) m.destroy();
    this.bloomMips = [];
    this.bloomMipDims = [];
  }

  /** Lazily allocates the full-resolution HDR opaque backdrop copy texture for `KHR_materials_transmission` screen-space refraction. */
  ensureOpaqueSceneTex(): { texture: GPUTexture; view: GPUTextureView; recreated: boolean } {
    if (this.opaqueSceneTex && this.opaqueSceneView) {
      return { texture: this.opaqueSceneTex, view: this.opaqueSceneView, recreated: false };
    }
    const w = Math.max(1, this.width);
    const h = Math.max(1, this.height);
    this.opaqueSceneTex = this.device.createTexture({
      size: [w, h, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.opaqueSceneView = this.opaqueSceneTex.createView();
    return { texture: this.opaqueSceneTex, view: this.opaqueSceneView, recreated: true };
  }

  /** Active offscreen render target width in physical pixels. */
  get targetWidth(): number {
    return this.width;
  }

  /** Active offscreen render target height in physical pixels. */
  get targetHeight(): number {
    return this.height;
  }

  /** Number of active resolution-independent bloom pyramid mip levels (`4..7`). */
  get bloomMipCount(): number {
    return this.bloomMips.length;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.destroyTargets();
    this.ssaoUniformBuf.destroy();
    this.atmosUniformBuf.destroy();
    this.blurUniformBuf.destroy();
    this.dofUniformBuf.destroy();
    this.compositeUniformBuf.destroy();
    this.fxaaUniformBuf.destroy();
  }
}
