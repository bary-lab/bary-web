/**
 * WGSL Shaders for Bary 2.3 — Dual-Path (Direct SDR Fast-Path + Photorealistic Cinema HDR) WebGPU Renderer:
 * 1. CULL_WGSL:             Parallel 6-plane frustum culling + atomic indirect compaction
 * 2. SHADOW_STATIC_WGSL:    Static directional depth shadow map pass
 * 3. SHADOW_SKINNED_WGSL:   World-space 4-bone GPU-skinned directional shadow pass (glTF 2.0 §3.7.3.1)
 * 4. SKY_WGSL:              Linear HDR + Direct SDR atmospheric sky / golden sunset / Tokyo night backdrop
 * 5. PBR_UNTEXTURED_WGSL:   Ultra-fast untextured PBR (exact inverse-transpose normals, normalBias, doubleSided parity, alphaCutoff)
 * 6. PBR_WGSL:              Full 5-texture glTF 2.0 PBR (12-tap Vogel Disk soft shadows w/ slope-scaled normalBias, PMREM IBL, MikkTSpace B = cross(N,T)*w)
 * 7. PBR_SKINNED_WGSL:      World-space 4-bone GPU-skinned full 5-texture glTF 2.0 PBR
 */

import { TONE_MAP_WGSL_LIB } from './tonemap.js';

export const CULL_WGSL = /* wgsl */ `
struct CullUniforms {
  planes: array<vec4<f32>, 6>,
  params: vec4<u32>, // x: maxSlot, y: numBatches, z: requiredFlagsMask, w: pad
};

struct DrawIndexedIndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> cull: CullUniforms;
@group(0) @binding(1) var<storage, read> worldBounds: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> instanceMeta: array<vec4<u32>>;
@group(0) @binding(3) var<storage, read_write> indirectArgs: array<DrawIndexedIndirectArgs>;
@group(0) @binding(4) var<storage, read_write> visibleInstances: array<u32>;
@group(0) @binding(5) var<storage, read> batchOffsets: array<u32>;

@compute @workgroup_size(64)
fn cs_cull(@builtin(global_invocation_id) gid: vec3<u32>) {
  let slot = gid.x;
  if (slot >= cull.params.x) {
    return;
  }

  let instMeta = instanceMeta[slot];
  let reqMask = cull.params.z;
  if ((instMeta.z & reqMask) != reqMask) {
    return;
  }

  let batchId = instMeta.x;
  if (batchId >= cull.params.y) {
    return;
  }

  let sphere = worldBounds[slot];
  let radius = sphere.w;
  if (radius >= 0.0) {
    for (var i = 0u; i < 6u; i = i + 1u) {
      let p = cull.planes[i];
      if (dot(p.xyz, sphere.xyz) + p.w < -radius) {
        return;
      }
    }
  }

  let localIdx = atomicAdd(&indirectArgs[batchId].instanceCount, 1u);
  let outIdx = batchOffsets[batchId] + localIdx;
  visibleInstances[outIdx] = slot;
}
`;

const SKIN_TYPES_WGSL = /* wgsl */ `
struct SkinVertex {
  joints: vec4<u32>,
  weights: vec4<f32>,
};
`;

const SCENE_UNIFORMS_WGSL = /* wgsl */ `
struct SceneUniforms {
  viewProj: mat4x4<f32>,
  shadowViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,      // xyz: pos, w: iblIntensity
  dirLightDir: vec4<f32>,    // xyz: dir from light, w: 0 = shadows off, >0 = PCSS softness (0.05..4.0, default 1.0)
  dirLightColor: vec4<f32>,  // rgb * intensity, w: shadowBias
  hemiSky: vec4<f32>,        // rgb, w: hemiIntensity
  hemiGround: vec4<f32>,     // rgb, w: pointLightCount
  skyHorizon: vec4<f32>,     // rgb, w: backdropMode (0 = sky gradient, 1 = studio/diorama, 2 = hdri PMREM skybox)
  skyZenith: vec4<f32>,      // rgb, w: invShadowMapSize
  invViewProj: mat4x4<f32>,
  weather: vec4<f32>,        // x: wetness (0..1), y: nightGlow (0..1), z: exposure (for direct SDR), w: timeSec
  fogParams: vec4<f32>,      // rgb: fogColor, w: fogDensity
  shadowParams: vec4<f32>,   // x: normalBias, y: texelScale, z: slopeBiasScale, w: toneMapMode (0=AgxPunchy,1=Agx,2=Aces,3=Neutral)
  backgroundParams: vec4<f32>, // x: blurriness (0..1), y: intensity, z: cos(rotY), w: sin(rotY)
  shadowViewProjNear: mat4x4<f32>, // Cascade 0 (near hero 0.28x tight shadow frustum, left half of 4096x2048 atlas)
  fogHeightParams: vec4<f32>,      // x: heightFalloff, y: baseHeight, z: anisotropy (-0.85..0.92), w: maxOpacity (0..1)
};
`;

const TONE_MAP_WGSL = /* wgsl */ `
${TONE_MAP_WGSL_LIB}

fn toSdrDisplay(hdr: vec3<f32>, alpha: f32) -> vec4<f32> {
  let mapped = applyToneMap(hdr * scene.weather.z, scene.shadowParams.w);
  return vec4<f32>(linearToSrgb(mapped), alpha);
}
`;

const SHADOW_CAMERA_UNIFORM_WGSL = /* wgsl */ `
struct ShadowCameraUniform {
  viewProj: mat4x4<f32>,
};
`;

const MATERIAL_GPU_STRUCT_WGSL = /* wgsl */ `
struct MaterialGPU {
  baseColor: vec4<f32>,      // r, g, b, alpha
  pbrParams: vec4<f32>,      // x: metallic, y: roughness, z: texFlags (bit 5 = KHR_materials_unlit), w: normalScale
  emissive: vec4<f32>,       // rgb: emissive factor, w: aoStrength
  extra: vec4<f32>,          // x: alphaCutoff, y: occTexCoord, z: doubleSided, w: alphaMode
  extParams: vec4<f32>,      // x: ior (KHR_materials_ior), y: emissiveStrength, z: clearcoat, w: clearcoatRoughness
  sheenParams: vec4<f32>,    // rgb: linear sheenColor (KHR_materials_sheen), w: sheenRoughness
  specularParams: vec4<f32>, // rgb: linear specularColor (KHR_materials_specular), w: specularFactor
  iridescenceParams: vec4<f32>, // x: iridescenceFactor, y: iridescenceIor, z: thicknessNm, w: transmission (KHR_materials_transmission)
  anisotropyParams: vec4<f32>, // x: strength (0..1), y: cos(rot), z: sin(rot), w: dispersion (KHR_materials_dispersion, 20/Abbe)
  volumeParams: vec4<f32>, // rgb: linear attenuationColor (KHR_materials_volume), w: opticalDepth (thickness/attenuationDistance, 0=thin)
  sssParams: vec4<f32>, // rgb: linear subsurfaceColor * normalized mfp, w: subsurface weight (0..1)
};
`;

const SHADOW_MASK_FRAGMENT_WGSL = /* wgsl */ `
@group(1) @binding(0) var baseColorTex: texture_2d<f32>;
@group(1) @binding(5) var linearSampler: sampler;

struct ShadowMaskOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv0: vec2<f32>,
  @location(1) vertAlpha: f32,
  @location(2) @interpolate(flat) matId: u32,
};

@fragment
fn fs_shadow_mask(in: ShadowMaskOut) {
  let bcSample = textureSample(baseColorTex, linearSampler, in.uv0);
  let mat = materials[in.matId];
  let texFlags = u32(mat.pbrParams.z);
  let useBaseTex = (texFlags & 1u) != 0u;
  let alpha = mat.baseColor.a * in.vertAlpha * select(1.0, bcSample.a, useBaseTex);
  if (alpha < mat.extra.x) {
    discard;
  }
}
`;

export const SHADOW_STATIC_WGSL = /* wgsl */ `
${SHADOW_CAMERA_UNIFORM_WGSL}

@group(0) @binding(0) var<uniform> shadowCam: ShadowCameraUniform;
@group(0) @binding(1) var<storage, read> worldMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> visibleInstances: array<u32>;
@group(0) @binding(3) var<uniform> drawBatch: vec4<u32>; // x: visibleOffset, y: skinDataOffset, z: baseVertex, w: windingFlipped

struct ShadowVertexIn {
  @location(0) position: vec3<f32>,
};

@vertex
fn vs_shadow(in: ShadowVertexIn, @builtin(instance_index) instIdx: u32) -> @builtin(position) vec4<f32> {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let model = worldMatrices[slot];
  let worldPos = model * vec4<f32>(in.position, 1.0);
  return shadowCam.viewProj * worldPos;
}
`;

export const SHADOW_SKINNED_WGSL = /* wgsl */ `
${SHADOW_CAMERA_UNIFORM_WGSL}
${SKIN_TYPES_WGSL}

@group(0) @binding(0) var<uniform> shadowCam: ShadowCameraUniform;
@group(0) @binding(1) var<storage, read> worldMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> visibleInstances: array<u32>;
@group(0) @binding(3) var<uniform> drawBatch: vec4<u32>;
@group(0) @binding(4) var<storage, read> instanceMeta: array<vec4<u32>>;
@group(0) @binding(5) var<storage, read> skinVertices: array<SkinVertex>;
@group(0) @binding(6) var<storage, read> jointMatrices: array<mat4x4<f32>>;

struct ShadowVertexIn {
  @location(0) position: vec3<f32>,
};

@vertex
fn vs_shadow(
  in: ShadowVertexIn,
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32
) -> @builtin(position) vec4<f32> {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let skinBase = instanceMeta[slot].w;

  let localVert = vertIdx - drawBatch.z;
  let sv = skinVertices[drawBatch.y + localVert];
  let skinMat =
      jointMatrices[skinBase + sv.joints.x] * sv.weights.x
    + jointMatrices[skinBase + sv.joints.y] * sv.weights.y
    + jointMatrices[skinBase + sv.joints.z] * sv.weights.z
    + jointMatrices[skinBase + sv.joints.w] * sv.weights.w;

  // World-space joint matrices directly per glTF 2.0 §3.7.3.1
  let worldPos = skinMat * vec4<f32>(in.position, 1.0);
  return shadowCam.viewProj * worldPos;
}
`;

export const SHADOW_STATIC_MASK_WGSL = /* wgsl */ `
${SHADOW_CAMERA_UNIFORM_WGSL}
${MATERIAL_GPU_STRUCT_WGSL}

@group(0) @binding(0) var<uniform> shadowCam: ShadowCameraUniform;
@group(0) @binding(1) var<storage, read> worldMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> visibleInstances: array<u32>;
@group(0) @binding(3) var<uniform> drawBatch: vec4<u32>;
@group(0) @binding(4) var<storage, read> instanceMeta: array<vec4<u32>>;
@group(0) @binding(5) var<storage, read> materials: array<MaterialGPU>;

${SHADOW_MASK_FRAGMENT_WGSL}

struct ShadowMaskVertexIn {
  @location(0) position: vec3<f32>,
  @location(2) uv0: vec2<f32>,
  @location(5) vertColor: vec4<f32>,
};

@vertex
fn vs_shadow_mask(in: ShadowMaskVertexIn, @builtin(instance_index) instIdx: u32) -> ShadowMaskOut {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let model = worldMatrices[slot];
  let worldPos = model * vec4<f32>(in.position, 1.0);
  var out: ShadowMaskOut;
  out.clipPos = shadowCam.viewProj * worldPos;
  out.uv0 = in.uv0;
  out.vertAlpha = in.vertColor.a;
  out.matId = instanceMeta[slot].y;
  return out;
}
`;

export const SHADOW_SKINNED_MASK_WGSL = /* wgsl */ `
${SHADOW_CAMERA_UNIFORM_WGSL}
${SKIN_TYPES_WGSL}
${MATERIAL_GPU_STRUCT_WGSL}

@group(0) @binding(0) var<uniform> shadowCam: ShadowCameraUniform;
@group(0) @binding(1) var<storage, read> worldMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> visibleInstances: array<u32>;
@group(0) @binding(3) var<uniform> drawBatch: vec4<u32>;
@group(0) @binding(4) var<storage, read> instanceMeta: array<vec4<u32>>;
@group(0) @binding(5) var<storage, read> materials: array<MaterialGPU>;
@group(0) @binding(6) var<storage, read> skinVertices: array<SkinVertex>;
@group(0) @binding(7) var<storage, read> jointMatrices: array<mat4x4<f32>>;

${SHADOW_MASK_FRAGMENT_WGSL}

struct ShadowMaskVertexIn {
  @location(0) position: vec3<f32>,
  @location(2) uv0: vec2<f32>,
  @location(5) vertColor: vec4<f32>,
};

@vertex
fn vs_shadow_mask(
  in: ShadowMaskVertexIn,
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32
) -> ShadowMaskOut {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let inst = instanceMeta[slot];
  let localVert = vertIdx - drawBatch.z;
  let sv = skinVertices[drawBatch.y + localVert];
  let skinMat =
      jointMatrices[inst.w + sv.joints.x] * sv.weights.x
    + jointMatrices[inst.w + sv.joints.y] * sv.weights.y
    + jointMatrices[inst.w + sv.joints.z] * sv.weights.z
    + jointMatrices[inst.w + sv.joints.w] * sv.weights.w;
  let worldPos = skinMat * vec4<f32>(in.position, 1.0);
  var out: ShadowMaskOut;
  out.clipPos = shadowCam.viewProj * worldPos;
  out.uv0 = in.uv0;
  out.vertAlpha = in.vertColor.a;
  out.matId = inst.y;
  return out;
}
`;

export const SKY_WGSL = /* wgsl */ `
${SCENE_UNIFORMS_WGSL}
${TONE_MAP_WGSL}

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var envMap: texture_cube<f32>;
@group(0) @binding(2) var envSampler: sampler;

struct SkyOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs_sky(@builtin(vertex_index) vid: u32) -> SkyOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  let p = positions[vid];
  var out: SkyOut;
  out.pos = vec4<f32>(p, 0.99999, 1.0);
  out.ndc = p;
  return out;
}

fn applySkyHorizonFog(baseSky: vec3<f32>, dir: vec3<f32>) -> vec3<f32> {
  let density = scene.fogParams.w;
  if (density <= 0.0001) {
    return baseSky;
  }
  let falloff = max(scene.fogHeightParams.x, 0.0);
  let maxOpacity = clamp(scene.fogHeightParams.w, 0.0, 1.0);
  var fogFactor = 0.0;
  if (falloff > 1e-5) {
    let baseH = scene.fogHeightParams.y;
    let h0 = clamp(falloff * (scene.cameraPos.y - baseH), -40.0, 40.0);
    let baseExp = exp(-h0);
    var tau = 0.0;
    if (dir.y > 1e-4) {
      tau = clamp(density * baseExp / max(falloff * dir.y, 1e-4), 0.0, 12.0);
    } else {
      tau = clamp(density * 120.0 * baseExp, 0.0, 12.0);
    }
    fogFactor = 1.0 - exp(-tau);
  } else {
    let horizonMask = exp(-max(dir.y, 0.0) * 8.0);
    fogFactor = (1.0 - exp(-10000.0 * density * density)) * horizonMask;
  }
  fogFactor = clamp(fogFactor, 0.0, maxOpacity);

  var fogCol = scene.fogParams.rgb;
  let g = clamp(scene.fogHeightParams.z, -0.85, 0.92);
  if (abs(g) > 1e-4) {
    let sunDir = normalize(-scene.dirLightDir.xyz);
    let cosTheta = clamp(dot(dir, sunDir), -1.0, 1.0);
    let g2 = g * g;
    let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.02);
    let phase = (1.0 - g2) / (denom * sqrt(denom));
    let minPhase = (1.0 - g2) / pow(1.0 + abs(g), 3.0);
    let scatter = clamp((phase - minPhase) * 0.12, 0.0, 1.0) * abs(g);
    let sunTint = min(scene.dirLightColor.rgb, vec3<f32>(2.5));
    fogCol = fogCol + sunTint * (scatter * 0.65);
  }
  return mix(baseSky, fogCol, fogFactor);
}

fn evalSkyRadiance(ndc: vec2<f32>) -> vec3<f32> {
  let clipNear = scene.invViewProj * vec4<f32>(ndc, 0.0, 1.0);
  let clipFar = scene.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let worldNear = clipNear.xyz / max(abs(clipNear.w), 1e-5);
  let worldFar = clipFar.xyz / max(abs(clipFar.w), 1e-5);
  let dir = normalize(worldFar - worldNear);

  // Mode 2: Live PMREM HDRI Environment Cubemap Skybox (with continuous mip blur & yaw rotation)
  if (scene.skyHorizon.w > 1.5) {
    let cosR = scene.backgroundParams.z;
    let sinR = scene.backgroundParams.w;
    let rotDir = normalize(vec3<f32>(
      dir.x * cosR + dir.z * sinR,
      dir.y,
      -dir.x * sinR + dir.z * cosR
    ));
    let lod = clamp(scene.backgroundParams.x, 0.0, 1.0) * 5.0;
    let envCol = textureSampleLevel(envMap, envSampler, rotDir, lod).rgb;
    let hdrSky = max(envCol, vec3<f32>(0.0)) * max(scene.backgroundParams.y, 0.0);
    return applySkyHorizonFog(hdrSky, dir);
  }

  let upFactor = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  let horizonCurve = pow(1.0 - abs(dir.y), 3.2);
  let baseSky = mix(scene.hemiGround.rgb * 0.65, scene.skyZenith.rgb, smoothstep(0.24, 0.95, upFactor));
  var color = mix(baseSky, scene.skyHorizon.rgb, horizonCurve * 0.72);

  if (scene.skyHorizon.w > 0.5) {
    let softGrad = mix(scene.skyHorizon.rgb * 0.94, scene.skyZenith.rgb, smoothstep(-0.28, 0.82, dir.y));
    color = softGrad;
  }

  let sunDir = normalize(-scene.dirLightDir.xyz);
  let sunAmt = max(dot(dir, sunDir), 0.0);
  let sunScale = select(1.0, 0.12, scene.skyHorizon.w > 0.5 && scene.weather.y < 0.05);
  color = color + scene.dirLightColor.rgb * (pow(sunAmt, 140.0) * 0.65 + pow(sunAmt, 14.0) * 0.09) * sunScale;

  if (scene.weather.y > 0.3) {
    let horizonBand = exp(-abs(dir.y) * 5.5) * smoothstep(-0.18, 0.08, dir.y);
    let neonHorizon = vec3<f32>(0.16, 0.06, 0.24) * horizonBand * scene.weather.y;
    color = color + neonHorizon;
  }
  return applySkyHorizonFog(color, dir);
}

@fragment
fn fs_sky(in: SkyOut) -> @location(0) vec4<f32> {
  return vec4<f32>(evalSkyRadiance(in.ndc), 1.0);
}

@fragment
fn fs_sky_sdr(in: SkyOut) -> @location(0) vec4<f32> {
  return toSdrDisplay(evalSkyRadiance(in.ndc), 1.0);
}
`;

const PBR_SHARED_FUNCTIONS = /* wgsl */ `
const PI: f32 = 3.14159265359;
const MAX_IBL_LOD: f32 = 5.0;

${SCENE_UNIFORMS_WGSL}
${TONE_MAP_WGSL}
${MATERIAL_GPU_STRUCT_WGSL}

struct PointLightGPU {
  posRange: vec4<f32>,   // xyz: world position, w: range
  colorInt: vec4<f32>,   // rgb: linear color, w: intensity
  dirInner: vec4<f32>,   // xyz: normalized world beam/emitter dir, w: cos(innerCone) for Spot OR halfWidth/radius for Area
  spotParams: vec4<f32>, // x: cos(outerCone) for Spot OR halfHeight/radius for Area, y: kind (0=point, 1=spot, 2=rectArea, 3=diskArea), z: cos(halfSpread), w: rollRad
};

struct SpotShadowUniform {
  viewProj: mat4x4<f32>,
  params: vec4<f32>, // x: spotLightIndex, y: depthBias, z: invSpotShadowMapSize, w: enabled (>0.5)
};

struct NormalFrame3x3 {
  normalMat: mat3x3<f32>,
  detSign: f32,
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var<storage, read> worldMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> instanceMeta: array<vec4<u32>>;
@group(0) @binding(3) var<storage, read> visibleInstances: array<u32>;
@group(0) @binding(4) var<storage, read> materials: array<MaterialGPU>;
@group(0) @binding(5) var<storage, read> pointLights: array<PointLightGPU>;
@group(0) @binding(6) var shadowMap: texture_depth_2d;
@group(0) @binding(7) var shadowSampler: sampler_comparison;
@group(0) @binding(8) var<uniform> drawBatch: vec4<u32>; // x: visibleOffset, y: skinDataOffset, z: baseVertex, w: bit0=windingFlipped, bit1=hasOpaqueBackdrop
@group(0) @binding(9) var envCubemap: texture_cube<f32>;
@group(0) @binding(10) var irradianceCubemap: texture_cube<f32>;
@group(0) @binding(11) var brdfLut: texture_2d<f32>;
@group(0) @binding(12) var iblSampler: sampler;
@group(0) @binding(13) var opaqueSceneTex: texture_2d<f32>;
@group(0) @binding(14) var<uniform> spotShadow: SpotShadowUniform;
@group(0) @binding(15) var spotShadowMap: texture_depth_2d;

fn projectRefractedUV(worldPos: vec3<f32>, refrDir: vec3<f32>, V: vec3<f32>, refrDist: f32) -> vec3<f32> {
  let refrPt = worldPos + (refrDir + V) * refrDist;
  let clip = scene.viewProj * vec4<f32>(refrPt, 1.0);
  if (clip.w <= 1e-4) {
    return vec3<f32>(0.5, 0.5, 0.0);
  }
  let ndc = clip.xy / clip.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let edgeDist = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, 0.06, edgeDist);
  return vec3<f32>(clamp(uv, vec2<f32>(0.001), vec2<f32>(0.999)), fade);
}

fn sampleOpaqueSceneBlurred(uv: vec2<f32>, roughness: f32) -> vec3<f32> {
  let blurR = roughness * roughness * 0.018;
  let c0 = textureSampleLevel(opaqueSceneTex, iblSampler, uv, 0.0).rgb;
  if (blurR <= 0.0004) {
    return c0;
  }
  let dims = vec2<f32>(max(textureDimensions(opaqueSceneTex), vec2<u32>(1u)));
  let aspect = dims.y / dims.x;
  let ox = blurR * aspect;
  let oy = blurR;
  let c1 = textureSampleLevel(opaqueSceneTex, iblSampler, clamp(uv + vec2<f32>( ox,  oy), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  let c2 = textureSampleLevel(opaqueSceneTex, iblSampler, clamp(uv + vec2<f32>(-ox,  oy), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  let c3 = textureSampleLevel(opaqueSceneTex, iblSampler, clamp(uv + vec2<f32>( ox, -oy), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  let c4 = textureSampleLevel(opaqueSceneTex, iblSampler, clamp(uv + vec2<f32>(-ox, -oy), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  return c0 * 0.28 + (c1 + c2 + c3 + c4) * 0.18;
}

fn safeNormalize3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let lenSq = dot(v, v);
  return select(fallback, v * inverseSqrt(lenSq), lenSq > 1e-10);
}

// Exact inverse-transpose upper-3x3 normal matrix + determinant sign (handles non-uniform scale, shear & negative scale).
fn computeNormalFrame(m: mat4x4<f32>) -> NormalFrame3x3 {
  let c0 = m[0].xyz;
  let c1 = m[1].xyz;
  let c2 = m[2].xyz;
  let adj0 = cross(c1, c2);
  let adj1 = cross(c2, c0);
  let adj2 = cross(c0, c1);
  let det = dot(c0, adj0);
  let detSign = select(1.0, -1.0, det < 0.0);
  let safeDet = select(detSign * 1e-8, det, abs(det) > 1e-8);
  let invDet = 1.0 / safeDet;
  var res: NormalFrame3x3;
  res.normalMat = mat3x3<f32>(adj0 * invDet, adj1 * invDet, adj2 * invDet);
  res.detSign = detSign;
  return res;
}

// Normal-offset shadow projection scaled by surface slope and cascade texel size (eliminates acne without Peter Panning).
fn computeNormalBiasedShadowCoordFor(
  vp: mat4x4<f32>,
  worldPos: vec3<f32>,
  N: vec3<f32>,
  Ldir: vec3<f32>,
  cascadeScale: f32
) -> vec4<f32> {
  let cosTheta = clamp(dot(N, Ldir), 0.0, 1.0);
  let slopeFactor = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let texelScale = max(scene.shadowParams.y * cascadeScale, 0.08);
  let normalOffset = scene.shadowParams.x * (0.35 + slopeFactor * 0.65) * texelScale;
  return vp * vec4<f32>(worldPos + N * normalOffset, 1.0);
}

fn computeNormalBiasedShadowCoord(worldPos: vec3<f32>, N: vec3<f32>, Ldir: vec3<f32>) -> vec4<f32> {
  return computeNormalBiasedShadowCoordFor(scene.shadowViewProj, worldPos, N, Ldir, 1.0);
}

fn computeNormalBiasedNearShadowCoord(worldPos: vec3<f32>, N: vec3<f32>, Ldir: vec3<f32>) -> vec4<f32> {
  return computeNormalBiasedShadowCoordFor(scene.shadowViewProjNear, worldPos, N, Ldir, 0.28);
}

fn distributionGGX(N: vec3<f32>, H: vec3<f32>, roughness: f32) -> f32 {
  let a = roughness * roughness;
  let a2 = a * a;
  let NdotH = max(dot(N, H), 0.0);
  let denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 1e-6);
}

fn geometrySchlickGGX(NdotV: f32, roughness: f32) -> f32 {
  let r = roughness + 1.0;
  let k = (r * r) / 8.0;
  return NdotV / max(NdotV * (1.0 - k) + k, 1e-6);
}

fn geometrySmith(N: vec3<f32>, V: vec3<f32>, L: vec3<f32>, roughness: f32) -> f32 {
  return geometrySchlickGGX(max(dot(N, V), 0.0), roughness)
       * geometrySchlickGGX(max(dot(N, L), 0.0), roughness);
}

fn fresnelSchlick(cosTheta: f32, F0: vec3<f32>) -> vec3<f32> {
  let x = clamp(1.0 - cosTheta, 0.0, 1.0);
  let x2 = x * x;
  return F0 + (vec3<f32>(1.0) - F0) * (x2 * x2 * x);
}

fn fresnelSchlickF90(cosTheta: f32, F0: vec3<f32>, F90: vec3<f32>) -> vec3<f32> {
  let x = clamp(1.0 - cosTheta, 0.0, 1.0);
  let x2 = x * x;
  return F0 + (F90 - F0) * (x2 * x2 * x);
}

fn fresnelSchlickRoughness(cosTheta: f32, F0: vec3<f32>, roughness: f32) -> vec3<f32> {
  let x = clamp(1.0 - cosTheta, 0.0, 1.0);
  let x2 = x * x;
  return F0 + (max(vec3<f32>(1.0 - roughness), F0) - F0) * (x2 * x2 * x);
}

// Khronos KHR_materials_ior: F0 = ((ior - 1) / (ior + 1))^2, with special ior == 0 -> F0 = 0.
fn dielectricF0FromIor(ior: f32) -> f32 {
  if (ior <= 0.001) {
    return 0.0;
  }
  let c = max(ior, 1.0);
  let r = (c - 1.0) / (c + 1.0);
  return clamp(r * r, 0.0, 1.0);
}

// Turquin (2019) / Fdez-Aguera multi-scattering GGX compensation for direct lights (recovers rough-metal flux)
fn ggxMultiscatterComp(F0: vec3<f32>, ess: f32) -> vec3<f32> {
  let e = clamp(ess, 0.25, 1.0);
  let fAvg = F0 + (vec3<f32>(1.0) - F0) * (1.0 / 21.0);
  return clamp(vec3<f32>(1.0) + fAvg * ((1.0 - e) / e), vec3<f32>(1.0), vec3<f32>(4.0));
}

// Estevez & Kulla (SIGGRAPH 2017) Charlie microfiber sheen NDF + Neubelt-Pettineo visibility (KHR_materials_sheen)
fn charlieSheenAlbedo(mu: f32, alpha: f32) -> f32 {
  let c = clamp(mu, 0.0, 1.0);
  let g = pow(1.0 - c, 2.5);
  return clamp(0.14 + 0.16 * alpha + (0.52 - 0.20 * alpha) * g, 0.0, 0.90);
}

fn evaluateSheenBRDF(
  N: vec3<f32>,
  V: vec3<f32>,
  L: vec3<f32>,
  radiance: vec3<f32>,
  sheenColor: vec3<f32>,
  sheenRoughness: f32
) -> vec3<f32> {
  let maxSheen = max(sheenColor.r, max(sheenColor.g, sheenColor.b));
  if (maxSheen <= 0.001) {
    return vec3<f32>(0.0);
  }
  let NdotL = max(dot(N, L), 0.0);
  if (NdotL <= 0.0) {
    return vec3<f32>(0.0);
  }
  let NdotV = max(dot(N, V), 0.001);
  let H = normalize(V + L);
  let NdotH = clamp(dot(N, H), 0.0, 1.0);
  let r = clamp(sheenRoughness, 0.07, 1.0);
  let alpha = clamp(r * r, 0.05, 1.0);
  let invA = 1.0 / alpha;
  let sin2H = max(1.0 - NdotH * NdotH, 0.0078125);
  let dCharlie = (2.0 + invA) * pow(sin2H, invA * 0.5) / (2.0 * PI);
  let vis = 1.0 / max(4.0 * (NdotL + NdotV - NdotL * NdotV), 0.15);
  return sheenColor * min(dCharlie * vis, 8.0) * radiance * NdotL;
}

// Belcour & Barla (2017) / Khronos KHR_materials_iridescence analytical thin-film Airy interference
// (1:1 physical parity with headless bary v2.5+ GPU path tracer).
fn evalIridSensitivity(opdNm: f32, shift: vec3<f32>) -> vec3<f32> {
  let ph = 6.2831853 * opdNm * 0.001;
  let ph2 = ph * ph;
  let amp = vec3<f32>(0.846590, 1.000222, 1.001122);
  let posU = vec3<f32>(1.6810, 1.7953, 2.2084);
  let vrU = vec3<f32>(0.0043278, 0.0093046, 0.0066121);
  var xyz = amp * cos(posU * ph + shift) * exp(-ph2 * vrU);
  xyz.x = xyz.x + 0.153868 * cos(2.2399 * ph + shift.x) * exp(-0.0045282 * ph2);
  return vec3<f32>(
     3.2404542 * xyz.x - 1.5371385 * xyz.y - 0.4985314 * xyz.z,
    -0.9692660 * xyz.x + 1.8760108 * xyz.y + 0.0415560 * xyz.z,
     0.0556434 * xyz.x - 0.2040259 * xyz.y + 1.0572252 * xyz.z
  );
}

fn evalIridescence(outsideIor: f32, eta2: f32, cosTheta1: f32, thickNm: f32, baseF0: vec3<f32>) -> vec3<f32> {
  let iridIor = mix(outsideIor, max(eta2, 1.01), smoothstep(0.0, 30.0, thickNm));
  let sin2T2 = (outsideIor / iridIor) * (outsideIor / iridIor) * max(1.0 - cosTheta1 * cosTheta1, 0.0);
  let cos2T2 = 1.0 - sin2T2;
  if (cos2T2 <= 0.0) {
    return vec3<f32>(1.0);
  }
  let cosT2 = sqrt(cos2T2);
  let r0 = ((iridIor - outsideIor) / (iridIor + outsideIor)) * ((iridIor - outsideIor) / (iridIor + outsideIor));
  let r12 = r0 + (1.0 - r0) * pow(clamp(1.0 - cosTheta1, 0.0, 1.0), 5.0);
  let t121 = 1.0 - r12;
  let phi12 = select(0.0, PI, iridIor < outsideIor);
  let phi21 = PI - phi12;

  let sf0 = sqrt(clamp(baseF0, vec3<f32>(0.0), vec3<f32>(0.995)));
  let baseIor = (vec3<f32>(1.0) + sf0) / max(vec3<f32>(1.0) - sf0, vec3<f32>(0.005));
  let r1Ratio = (baseIor - vec3<f32>(iridIor)) / (baseIor + vec3<f32>(iridIor));
  let r1 = r1Ratio * r1Ratio;
  let r23 = r1 + (vec3<f32>(1.0) - r1) * pow(clamp(1.0 - cosT2, 0.0, 1.0), 5.0);
  let phi23 = select(vec3<f32>(0.0), vec3<f32>(PI), baseIor < vec3<f32>(iridIor));

  let opd = 2.0 * iridIor * thickNm * cosT2;
  let phi = vec3<f32>(phi21) + phi23;
  let r123 = clamp(r12 * r23, vec3<f32>(1e-5), vec3<f32>(0.9999));
  let r123S = sqrt(r123);
  let rs = (t121 * t121) * r23 / max(vec3<f32>(1.0) - r123, vec3<f32>(1e-4));
  let c0 = vec3<f32>(r12) + rs;
  var refl = c0;
  var cm = (rs - vec3<f32>(t121)) * r123S;
  refl = refl + 2.0 * cm * evalIridSensitivity(opd, phi);
  cm = cm * r123S;
  refl = refl + 2.0 * cm * evalIridSensitivity(2.0 * opd, 2.0 * phi);
  return clamp(refl, vec3<f32>(0.0), vec3<f32>(1.0));
}

// Burley (2012) / Heitz (2014) / Khronos KHR_materials_anisotropy GGX NDF & height-correlated Smith visibility
fn distributionGGXAniso(at: f32, ab: f32, NdotH: f32, TdotH: f32, BdotH: f32) -> f32 {
  let a2 = at * ab;
  let f = vec3<f32>(ab * TdotH, at * BdotH, a2 * NdotH);
  let w2 = a2 / max(dot(f, f), 1e-7);
  return a2 * w2 * w2 / PI;
}

fn visibilityGGXAniso(
  at: f32,
  ab: f32,
  NdotV: f32,
  TdotV: f32,
  BdotV: f32,
  NdotL: f32,
  TdotL: f32,
  BdotL: f32
) -> f32 {
  let lambdaV = NdotL * length(vec3<f32>(at * TdotV, ab * BdotV, NdotV));
  let lambdaL = NdotV * length(vec3<f32>(at * TdotL, ab * BdotL, NdotL));
  return 0.5 / max(lambdaV + lambdaL, 1e-5);
}

// Filament / Khronos bent-normal anisotropic PMREM IBL reflection direction
fn anisoBentReflect(V: vec3<f32>, N: vec3<f32>, aB: vec3<f32>, anisotropy: f32, roughness: f32) -> vec3<f32> {
  if (anisotropy <= 0.001) {
    return reflect(-V, N);
  }
  let anisoTan = cross(aB, V);
  let anisoNorm = safeNormalize3(cross(anisoTan, aB), N);
  let bendFactor = anisotropy * clamp(1.5 * roughness, 0.0, 1.0);
  let bentN = safeNormalize3(mix(N, anisoNorm, bendFactor), N);
  return reflect(-V, bentN);
}

fn evaluateBRDF(
  N: vec3<f32>,
  aT: vec3<f32>,
  aB: vec3<f32>,
  V: vec3<f32>,
  L: vec3<f32>,
  radiance: vec3<f32>,
  albedo: vec3<f32>,
  metallic: f32,
  roughness: f32,
  F0: vec3<f32>,
  F90: vec3<f32>,
  msComp: vec3<f32>,
  iridParams: vec3<f32>,
  anisotropy: f32
) -> vec3<f32> {
  let NdotL = max(dot(N, L), 0.0);
  if (NdotL <= 0.0) {
    return vec3<f32>(0.0);
  }
  let H = normalize(V + L);
  let NdotV = max(dot(N, V), 0.001);
  let VdotH = max(dot(H, V), 0.0);
  var F = fresnelSchlickF90(VdotH, F0, F90);
  if (iridParams.x > 0.001) {
    let iridF = evalIridescence(1.0, iridParams.y, VdotH, iridParams.z, F0);
    F = mix(F, iridF, iridParams.x);
  }

  var specTerm: vec3<f32>;
  if (anisotropy > 0.001) {
    let alpha = roughness * roughness;
    let at = max(mix(alpha, 1.0, anisotropy * anisotropy), 0.0016);
    let ab = max(alpha, 0.0016);
    let D = distributionGGXAniso(at, ab, max(dot(N, H), 0.0), dot(aT, H), dot(aB, H));
    let Vis = visibilityGGXAniso(at, ab, NdotV, dot(aT, V), dot(aB, V), NdotL, dot(aT, L), dot(aB, L));
    specTerm = (D * Vis * F) * msComp;
  } else {
    let D = distributionGGX(N, H, roughness);
    let G = geometrySmith(N, V, L, roughness);
    specTerm = ((D * G * F) / max(4.0 * NdotV * NdotL, 1e-5)) * msComp;
  }

  let kD = (vec3<f32>(1.0) - F) * (1.0 - metallic);
  return (kD * albedo / PI + specTerm) * radiance * NdotL;
}

// Fast 2-Cascade 4-tap PCF over 4096x2048 side-by-side shadow atlas (left = Near 0.28x hero, right = Far 1.0x world)
fn sampleShadowPCF4(nearCoord: vec4<f32>, farCoord: vec4<f32>, NdotL: f32) -> f32 {
  let p0 = nearCoord.xyz / max(abs(nearCoord.w), 1e-5);
  let uv0 = vec2<f32>(p0.x * 0.5 + 0.5, 0.5 - p0.y * 0.5);
  let nearEdge = min(min(uv0.x, 1.0 - uv0.x), min(uv0.y, 1.0 - uv0.y));
  let useNear = nearEdge > 0.03 && p0.z >= 0.0 && p0.z <= 1.0;

  let p1 = farCoord.xyz / max(abs(farCoord.w), 1e-5);
  let uv1 = vec2<f32>(p1.x * 0.5 + 0.5, 0.5 - p1.y * 0.5);
  let farInBounds =
      step(0.002, uv1.x) * step(uv1.x, 0.998)
    * step(0.002, uv1.y) * step(uv1.y, 0.998)
    * step(0.0, p1.z) * step(p1.z, 1.0);

  let inBounds = select(farInBounds, 1.0, useNear);
  let uMin = select(0.5005, 0.0005, useNear);
  let uMax = select(0.9995, 0.4995, useNear);
  let activeU = select(0.5 + uv1.x * 0.5, uv0.x * 0.5, useNear);
  let activeV = select(uv1.y, uv0.y, useNear);
  let activeZ = select(p1.z, p0.z, useNear);
  let clampedUV = vec2<f32>(clamp(activeU, uMin, uMax), clamp(activeV, 0.001, 0.999));

  let biasScale = select(1.0, 0.55, useNear);
  let bias = scene.dirLightColor.w * biasScale * (0.55 + (1.0 - NdotL) * scene.shadowParams.z);
  let depth = clamp(activeZ - bias, 0.0, 1.0);
  let tx = scene.skyZenith.w * 0.55;
  let ty = scene.skyZenith.w * 1.1;

  let shadowEnabled = step(0.001, scene.dirLightDir.w);
  let s0 = textureSampleCompare(shadowMap, shadowSampler, vec2<f32>(clamp(clampedUV.x - tx, uMin, uMax), clamp(clampedUV.y - ty * 0.5, 0.001, 0.999)), depth);
  let s1 = textureSampleCompare(shadowMap, shadowSampler, vec2<f32>(clamp(clampedUV.x + tx, uMin, uMax), clamp(clampedUV.y + ty * 0.5, 0.001, 0.999)), depth);
  let s2 = textureSampleCompare(shadowMap, shadowSampler, vec2<f32>(clamp(clampedUV.x - tx * 0.5, uMin, uMax), clamp(clampedUV.y + ty, 0.001, 0.999)), depth);
  let s3 = textureSampleCompare(shadowMap, shadowSampler, vec2<f32>(clamp(clampedUV.x + tx * 0.5, uMin, uMax), clamp(clampedUV.y - ty, 0.001, 0.999)), depth);
  return mix(1.0, (s0 + s1 + s2 + s3) * 0.25, inBounds * shadowEnabled);
}

// Film-grade 2-Cascade Contact-Hardening PCSS (Fernando 2005) over 4096x2048 side-by-side shadow atlas:
// IGN-dithered Cascade 0/1 border transition + 8-tap Vogel blocker search + variable penumbra + 12-tap Vogel Disk PCF.
// Keeps all textureSampleCompare calls in strict WebGPU uniform control flow.
fn sampleShadowVogel12(nearCoord: vec4<f32>, farCoord: vec4<f32>, NdotL: f32, fragXY: vec2<f32>) -> f32 {
  let shadowEnabled = step(0.001, scene.dirLightDir.w);
  let noise = fract(52.9829189 * fract(dot(fragXY, vec2<f32>(0.06711056, 0.00583715))));
  let baseAngle = noise * 6.2831853;

  let p0 = nearCoord.xyz / max(abs(nearCoord.w), 1e-5);
  let uv0 = vec2<f32>(p0.x * 0.5 + 0.5, 0.5 - p0.y * 0.5);
  let nearEdge = min(min(uv0.x, 1.0 - uv0.x), min(uv0.y, 1.0 - uv0.y));
  let cascadeThresh = 0.03 + noise * 0.10;
  let useNear = nearEdge > cascadeThresh && p0.z >= 0.0 && p0.z <= 1.0;

  let p1 = farCoord.xyz / max(abs(farCoord.w), 1e-5);
  let uv1 = vec2<f32>(p1.x * 0.5 + 0.5, 0.5 - p1.y * 0.5);
  let farInBounds =
      step(0.002, uv1.x) * step(uv1.x, 0.998)
    * step(0.002, uv1.y) * step(uv1.y, 0.998)
    * step(0.0, p1.z) * step(p1.z, 1.0);

  let inBounds = select(farInBounds, 1.0, useNear);
  let uMin = select(0.5005, 0.0005, useNear);
  let uMax = select(0.9995, 0.4995, useNear);
  let activeU = select(0.5 + uv1.x * 0.5, uv0.x * 0.5, useNear);
  let activeV = select(uv1.y, uv0.y, useNear);
  let activeZ = select(p1.z, p0.z, useNear);
  let clampedUV = vec2<f32>(clamp(activeU, uMin, uMax), clamp(activeV, 0.001, 0.999));

  let biasScale = select(1.0, 0.55, useNear);
  let bias = scene.dirLightColor.w * biasScale * (0.50 + (1.0 - NdotL) * scene.shadowParams.z);
  let depth = clamp(activeZ - bias, 0.0, 1.0);
  let texel = scene.skyZenith.w;
  let softness = clamp(scene.dirLightDir.w, 0.05, 4.0);
  let atlasScale = vec2<f32>(0.5, 1.0);

  // Stage 1: 8-tap IGN-rotated Vogel blocker search strictly clamped inside the active cascade tile
  let mapDims = vec2<i32>(textureDimensions(shadowMap));
  let maxCoord = max(mapDims - vec2<i32>(1, 1), vec2<i32>(0, 0));
  let searchRadius = texel * (8.0 * softness);
  var blockerSum = 0.0;
  var blockerCount = 0.0;
  for (var b = 0; b < 8; b = b + 1) {
    let br = sqrt((f32(b) + 0.5) / 8.0) * searchRadius;
    let bTheta = f32(b) * 2.39996323 + baseAngle;
    let bOff = vec2<f32>(cos(bTheta), sin(bTheta)) * br * atlasScale;
    let bUV = vec2<f32>(clamp(clampedUV.x + bOff.x, uMin, uMax), clamp(clampedUV.y + bOff.y, 0.001, 0.999));
    let bCoord = clamp(vec2<i32>(bUV * vec2<f32>(mapDims)), vec2<i32>(0, 0), maxCoord);
    let bDepth = textureLoad(shadowMap, bCoord, 0);
    if (bDepth < depth) {
      blockerSum = blockerSum + bDepth;
      blockerCount = blockerCount + 1.0;
    }
  }

  // Stage 2: Contact-hardening orthographic penumbra radius (matches computePcssPenumbraTexels)
  let avgBlocker = select(depth, blockerSum / max(blockerCount, 1.0), blockerCount > 0.5);
  let receiverDelta = max(depth - avgBlocker, 0.0);
  let maxPenumbraTexels = max(0.85, 11.0 * softness);
  let penumbraTexels = clamp(0.85 + receiverDelta * 135.0 * softness, 0.85, maxPenumbraTexels);
  let radius = texel * penumbraTexels;

  // Stage 3: 12-tap IGN-rotated Vogel Disk PCF in uniform control flow
  var sum = 0.0;
  for (var i = 0; i < 12; i = i + 1) {
    let r = sqrt((f32(i) + 0.5) / 12.0) * radius;
    let theta = f32(i) * 2.39996323 + baseAngle + 1.1999816;
    let offset = vec2<f32>(cos(theta), sin(theta)) * r * atlasScale;
    let sUV = vec2<f32>(clamp(clampedUV.x + offset.x, uMin, uMax), clamp(clampedUV.y + offset.y, 0.001, 0.999));
    sum = sum + textureSampleCompare(shadowMap, shadowSampler, sUV, depth);
  }
  let pcss = select(1.0, sum / 12.0, blockerCount > 0.5);
  return mix(1.0, pcss, inBounds * shadowEnabled);
}

fn puddleNoise(p: vec2<f32>) -> f32 {
  let a = sin(p.x * 1.9 + sin(p.y * 1.4)) * cos(p.y * 2.1 + cos(p.x * 1.7));
  let b = sin(p.x * 4.3 - p.y * 3.1) * 0.45;
  return clamp((a + b) * 0.45 + 0.52, 0.0, 1.0);
}

// Perspective Spot-Light 8-tap IGN-rotated Vogel Disk PCF shadow lookup.
// Guarded solely by uniform spotShadow.params.w so textureSampleCompare stays in strict WebGPU uniform control flow.
fn sampleSpotShadowPCF8(worldPos: vec3<f32>, N: vec3<f32>, fragXY: vec2<f32>) -> f32 {
  if (spotShadow.params.w <= 0.5) {
    return 1.0;
  }
  let spotIdx = u32(spotShadow.params.x + 0.5);
  let toSpot = pointLights[spotIdx].posRange.xyz - worldPos;
  let spotDist = max(length(toSpot), 0.05);
  let lSpot = toSpot / spotDist;
  let cosT = clamp(dot(N, lSpot), 0.0, 1.0);
  let slope = sqrt(max(1.0 - cosT * cosT, 0.0));
  let normalOff = clamp(spotDist * 0.006, 0.004, 0.08) * (0.35 + slope * 0.65);

  let clip = spotShadow.viewProj * vec4<f32>(worldPos + N * normalOff, 1.0);
  let safeW = max(abs(clip.w), 1e-4);
  let ndc = clip.xyz / safeW;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let inBounds =
      step(1e-4, clip.w)
    * step(0.002, uv.x) * step(uv.x, 0.998)
    * step(0.002, uv.y) * step(uv.y, 0.998)
    * step(0.0, ndc.z) * step(ndc.z, 1.0);

  let depthBias = spotShadow.params.y * (0.4 + (1.0 - cosT) * 1.6);
  let refDepth = clamp(ndc.z - depthBias, 0.0, 1.0);
  let noise = fract(52.9829189 * fract(dot(fragXY, vec2<f32>(0.06711056, 0.00583715))));
  let baseAngle = noise * 6.2831853;
  let radius = spotShadow.params.z * 2.2;

  var sum = 0.0;
  for (var k = 0; k < 8; k = k + 1) {
    let r = sqrt((f32(k) + 0.5) / 8.0) * radius;
    let theta = f32(k) * 2.39996323 + baseAngle;
    let sUV = clamp(uv + vec2<f32>(cos(theta), sin(theta)) * r, vec2<f32>(0.001), vec2<f32>(0.999));
    sum = sum + textureSampleCompare(spotShadowMap, shadowSampler, sUV, refDepth);
  }
  return mix(1.0, sum * 0.125, inBounds);
}

// Physical RectArea (kind=2) & DiskArea (kind=3) studio softbox evaluation:
// Strict emitter front-side masking, Frostbite bounded solid-angle diffuse irradiance,
// gridded softbox spread cone, and Karis (2013) Representative Point specular highlights.
fn evaluateAreaLight(
  pl: PointLightGPU,
  worldPos: vec3<f32>,
  N: vec3<f32>,
  aT: vec3<f32>,
  aB: vec3<f32>,
  V: vec3<f32>,
  albedo: vec3<f32>,
  metallic: f32,
  roughness: f32,
  F0: vec3<f32>,
  F90: vec3<f32>,
  msComp: vec3<f32>,
  iridParams: vec3<f32>,
  anisotropy: f32,
  sheenColor: vec3<f32>,
  sheenRough: f32,
  sheenScale: f32,
  clearcoat: f32,
  ccRough: f32,
  coatAtten: f32
) -> vec3<f32> {
  let lPos = pl.posRange.xyz;
  let lN = safeNormalize3(pl.dirInner.xyz, vec3<f32>(0.0, -1.0, 0.0));
  let rel = worldPos - lPos;
  if (dot(rel, lN) <= 0.001) {
    return vec3<f32>(0.0);
  }

  let isDisk = pl.spotParams.y > 2.5;
  let hw = max(pl.dirInner.w, 0.01);
  let hh = max(pl.spotParams.x, 0.01);
  let area = select(4.0 * hw * hh, PI * hw * hw, isDisk);

  let canonUp = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(lN.y) > 0.99);
  let u0 = safeNormalize3(cross(canonUp, lN), vec3<f32>(1.0, 0.0, 0.0));
  let v0 = safeNormalize3(cross(lN, u0), vec3<f32>(0.0, 1.0, 0.0));
  let cr = cos(pl.spotParams.w);
  let sr = sin(pl.spotParams.w);
  let uAx = safeNormalize3(u0 * cr + v0 * sr, u0);
  let vAx = safeNormalize3(cross(lN, uAx), v0);

  // Closest point on emitter for diffuse solid-angle direction
  var du = dot(rel, uAx);
  var dv = dot(rel, vAx);
  if (isDisk) {
    let rLen = length(vec2<f32>(du, dv));
    if (rLen > hw) {
      let sc = hw / rLen;
      du = du * sc;
      dv = dv * sc;
    }
  } else {
    du = clamp(du, -hw, hw);
    dv = clamp(dv, -hh, hh);
  }
  let pDiff = lPos + uAx * du + vAx * dv;
  let toDiff = pDiff - worldPos;
  let distD = max(length(toDiff), 0.05);
  let lDiff = toDiff / distD;

  let cosEmit = max(dot(-lDiff, lN), 0.0);
  if (cosEmit <= 1e-4) {
    return vec3<f32>(0.0);
  }
  let maxR = max(pl.posRange.w, 0.1);
  let rAtt = clamp(1.0 - pow(distD / maxR, 4.0), 0.0, 1.0);
  let cosHalfSpread = pl.spotParams.z;
  let spreadAtt = select(
    1.0,
    smoothstep(cosHalfSpread, min(cosHalfSpread + 0.15, 0.999), cosEmit),
    cosHalfSpread > -0.99
  );
  let solidAngle = (area * cosEmit) / (distD * distD + area * 0.31830989);
  let rad = pl.colorInt.rgb * (pl.colorInt.w * solidAngle * (rAtt * rAtt) * spreadAtt);

  // Karis (2013) Representative Point intersection for studio softbox specular
  let R = reflect(-V, N);
  let rDotLn = dot(R, lN);
  var hitP = lPos + R * distD;
  if (rDotLn < -1e-4) {
    let tHit = max(dot(lPos - worldPos, lN) / rDotLn, 0.0);
    hitP = worldPos + R * tHit;
  }
  let relS = hitP - lPos;
  var su = dot(relS, uAx);
  var sv = dot(relS, vAx);
  if (isDisk) {
    let sl = length(vec2<f32>(su, sv));
    if (sl > hw) {
      let sc = hw / sl;
      su = su * sc;
      sv = sv * sc;
    }
  } else {
    su = clamp(su, -hw, hw);
    sv = clamp(sv, -hh, hh);
  }
  let pSpec = lPos + uAx * su + vAx * sv;
  let toSpec = pSpec - worldPos;
  let distS = max(length(toSpec), 0.05);
  let lSpec = toSpec / distS;

  let eqR = sqrt(area * 0.31830989);
  let aOrig = max(roughness * roughness, 0.0016);
  let aPrime = clamp(aOrig + eqR / (2.0 * distS), 0.0016, 1.0);
  let specRough = sqrt(aPrime);
  let aRatio = aOrig / aPrime;
  let specNorm = aRatio * aRatio;

  let ndotlD = max(dot(N, lDiff), 0.0);
  let ndotlS = max(dot(N, lSpec), 0.0);
  if (ndotlD <= 0.0 && ndotlS <= 0.0) {
    return vec3<f32>(0.0);
  }

  let H = safeNormalize3(V + lSpec, N);
  let NdotV = max(dot(N, V), 0.001);
  let VdotH = max(dot(H, V), 0.0);
  var F = fresnelSchlickF90(VdotH, F0, F90);
  if (iridParams.x > 0.001) {
    F = mix(F, evalIridescence(1.0, iridParams.y, VdotH, iridParams.z, F0), iridParams.x);
  }
  var spec = vec3<f32>(0.0);
  if (ndotlS > 0.0) {
    if (anisotropy > 0.001) {
      let at = max(mix(aPrime, 1.0, anisotropy * anisotropy), 0.0016);
      let ab = aPrime;
      let D = distributionGGXAniso(at, ab, max(dot(N, H), 0.0), dot(aT, H), dot(aB, H));
      let Vis = visibilityGGXAniso(at, ab, NdotV, dot(aT, V), dot(aB, V), ndotlS, dot(aT, lSpec), dot(aB, lSpec));
      spec = (D * Vis * F) * msComp * specNorm;
    } else {
      let D = distributionGGX(N, H, specRough);
      let G = geometrySmith(N, V, lSpec, specRough);
      spec = ((D * G * F) / max(4.0 * NdotV * ndotlS, 1e-5)) * msComp * specNorm;
    }
  }
  let kD = (vec3<f32>(1.0) - F) * (1.0 - metallic);
  let diffTerm = (kD * albedo / PI) * rad * ndotlD * sheenScale
               + evaluateSheenBRDF(N, V, lDiff, rad, sheenColor, sheenRough);
  let specTerm = spec * rad * ndotlS * sheenScale;
  let ccTerm = evaluateClearcoatBRDF(N, V, lSpec, rad, clearcoat, ccRough) * specNorm;
  return (diffTerm + specTerm) * coatAtten + ccTerm;
}

fn evaluateClearcoatBRDF(
  N: vec3<f32>,
  V: vec3<f32>,
  L: vec3<f32>,
  radiance: vec3<f32>,
  clearcoat: f32,
  ccRoughness: f32
) -> vec3<f32> {
  if (clearcoat <= 0.001) {
    return vec3<f32>(0.0);
  }
  let NdotL = max(dot(N, L), 0.0);
  if (NdotL <= 0.0) {
    return vec3<f32>(0.0);
  }
  let H = normalize(V + L);
  let NdotV = max(dot(N, V), 0.001);
  let r = clamp(ccRoughness, 0.03, 1.0);
  let D = distributionGGX(N, H, r);
  let G = geometrySmith(N, V, L, r);
  let F = fresnelSchlick(max(dot(H, V), 0.0), vec3<f32>(0.04));
  let spec = (D * G * F) / max(4.0 * NdotV * NdotL, 1e-5);
  return spec * clearcoat * radiance * NdotL;
}

fn applyAtmosphericFog(baseColor: vec3<f32>, worldPos: vec3<f32>) -> vec3<f32> {
  let density = scene.fogParams.w;
  if (density <= 0.0001) {
    return baseColor;
  }
  let toFrag = worldPos - scene.cameraPos.xyz;
  let dist = length(toFrag);
  if (dist <= 1e-4) {
    return baseColor;
  }
  let falloff = max(scene.fogHeightParams.x, 0.0);
  let maxOpacity = clamp(scene.fogHeightParams.w, 0.0, 1.0);
  var fogFactor = 0.0;
  if (falloff > 1e-5) {
    let baseH = scene.fogHeightParams.y;
    let h0 = clamp(falloff * (scene.cameraPos.y - baseH), -40.0, 40.0);
    let dh = falloff * (worldPos.y - scene.cameraPos.y);
    var heightTerm = 1.0 - 0.5 * dh + (dh * dh) * 0.16666667;
    if (abs(dh) > 1e-4) {
      heightTerm = (1.0 - exp(-clamp(dh, -40.0, 40.0))) / dh;
    }
    let opticalDepth = max(density * dist * exp(-h0) * max(heightTerm, 0.0), 0.0);
    fogFactor = 1.0 - exp(-opticalDepth);
  } else {
    fogFactor = 1.0 - exp(-dist * dist * density * density);
  }
  fogFactor = clamp(fogFactor, 0.0, maxOpacity);

  var fogCol = scene.fogParams.rgb;
  let g = clamp(scene.fogHeightParams.z, -0.85, 0.92);
  if (abs(g) > 1e-4) {
    let rayDir = toFrag / dist;
    let sunDir = safeNormalize3(-scene.dirLightDir.xyz, vec3<f32>(0.0, 1.0, 0.0));
    let cosTheta = clamp(dot(rayDir, sunDir), -1.0, 1.0);
    let g2 = g * g;
    let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.02);
    let phase = (1.0 - g2) / (denom * sqrt(denom));
    let minPhase = (1.0 - g2) / pow(1.0 + abs(g), 3.0);
    let scatter = clamp((phase - minPhase) * 0.12, 0.0, 1.0) * abs(g);
    let sunTint = min(scene.dirLightColor.rgb, vec3<f32>(2.5));
    fogCol = fogCol + sunTint * (scatter * 0.65);
  }
  return mix(baseColor, fogCol, fogFactor);
}

fn evaluateSubsurface(
  N: vec3<f32>,
  V: vec3<f32>,
  L: vec3<f32>,
  radiance: vec3<f32>,
  sssTint: vec3<f32>,
  sssWeight: f32,
  coatAtten: f32,
  vis: f32
) -> vec3<f32> {
  if (sssWeight <= 0.001) {
    return vec3<f32>(0.0);
  }
  let rawNdotL = dot(N, L);
  let NdotL = max(rawNdotL, 0.0);
  let wrap = sssWeight * 0.65;
  let wrapNdotL = clamp((rawNdotL + wrap) / ((1.0 + wrap) * (1.0 + wrap)), 0.0, 1.0);
  let hBack = safeNormalize3(L + N * 0.45, -V);
  let backLobe = pow(clamp(dot(V, -hBack), 0.0, 1.0), 3.0) * (1.0 - NdotL * 0.5);
  let sssVis = mix(0.35, 1.0, vis);
  return sssTint * (wrapNdotL * 0.55 + backLobe * 0.85) * (sssWeight / PI) * coatAtten * radiance * sssVis;
}

fn shadePBR_HDR(
  worldPos: vec3<f32>,
  N: vec3<f32>,
  T: vec3<f32>,
  B: vec3<f32>,
  fragXY: vec2<f32>,
  albedoIn: vec3<f32>,
  metallicIn: f32,
  roughnessIn: f32,
  emissiveIn: vec3<f32>,
  ao: f32,
  alpha: f32,
  ior: f32,
  clearcoatIn: f32,
  ccRoughIn: f32,
  sheenColorIn: vec3<f32>,
  sheenRoughIn: f32,
  specColorIn: vec3<f32>,
  specFactorIn: f32,
  iridParamsIn: vec3<f32>,
  transmissionIn: f32,
  anisoParamsIn: vec4<f32>,
  volumeParamsIn: vec4<f32>,
  sssParamsIn: vec4<f32>,
  isUnlit: bool,
  softShadows: bool
) -> vec4<f32> {
  if (isUnlit) {
    let unlitColor = applyAtmosphericFog(albedoIn + emissiveIn, worldPos);
    return vec4<f32>(unlitColor, alpha);
  }

  var albedo = albedoIn;
  var metallic = metallicIn;
  var roughness = roughnessIn;
  var emissive = emissiveIn;

  let wetness = scene.weather.x;
  if (wetness > 0.02 && N.y > 0.84) {
    let lum = dot(albedo, vec3<f32>(0.299, 0.587, 0.114));
    let darkRoadMask = smoothstep(0.32, 0.08, lum);
    let puddle = smoothstep(0.28, 0.72, puddleNoise(worldPos.xz * 0.85));
    let wetAmt = wetness * darkRoadMask * (0.45 + 0.55 * puddle);
    albedo = albedo * mix(1.0, 0.52, wetAmt);
    roughness = mix(roughness, 0.06, wetAmt);
    metallic = max(metallic, wetAmt * 0.22);
  }

  let nightGlow = scene.weather.y;
  if (nightGlow > 0.02) {
    let maxC = max(albedo.r, max(albedo.g, albedo.b));
    let minC = min(albedo.r, min(albedo.g, albedo.b));
    let sat = (maxC - minC) / max(maxC, 0.001);
    let vividNeonSign = smoothstep(0.42, 0.82, maxC) * smoothstep(0.45, 0.80, sat);
    let warmLantern = smoothstep(0.55, 0.88, albedo.r) * (1.0 - smoothstep(0.32, 0.62, albedo.b)) * smoothstep(0.35, 0.70, sat);
    let signBoost = (vividNeonSign * 0.75 + warmLantern * 0.65) * nightGlow;
    emissive = emissive + albedo * signBoost;
  }

  let V = safeNormalize3(scene.cameraPos.xyz - worldPos, vec3<f32>(0.0, 0.0, 1.0));
  let NdotV = max(dot(N, V), 0.001);
  // Khronos KHR_materials_ior + KHR_materials_specular exact dielectric F0 & F90
  let specFactor = clamp(specFactorIn, 0.0, 1.0);
  let dielectricF0 = min(vec3<f32>(dielectricF0FromIor(ior)) * max(specColorIn, vec3<f32>(0.0)), vec3<f32>(1.0)) * specFactor;
  let F0 = mix(dielectricF0, albedo, metallic);
  let F90 = mix(vec3<f32>(specFactor), vec3<f32>(1.0), metallic);
  let iridParams = vec3<f32>(clamp(iridParamsIn.x, 0.0, 1.0), clamp(iridParamsIn.y, 1.0, 3.0), max(iridParamsIn.z, 0.0));
  let effF0 = select(F0, mix(F0, evalIridescence(1.0, iridParams.y, NdotV, iridParams.z, F0), iridParams.x), iridParams.x > 0.001);
  let clearcoat = clamp(clearcoatIn, 0.0, 1.0);
  let ccRough = clamp(ccRoughIn, 0.03, 1.0);
  let ccFresnelV = fresnelSchlick(NdotV, vec3<f32>(0.04)).x;
  let coatAtten = 1.0 - clearcoat * ccFresnelV;

  // Sample Split-Sum BRDF LUT once and share exact directional albedo Ess across IBL & direct multi-scatter GGX
  let brdf = textureSampleLevel(brdfLut, iblSampler, vec2<f32>(NdotV, roughness), 0.0).rg;
  let Ess = clamp(brdf.x + brdf.y, 0.05, 1.0);
  let Ems = 1.0 - Ess;
  let msComp = ggxMultiscatterComp(effF0, Ess);

  // KHR_materials_sheen directional-albedo energy conservation
  let sheenColor = clamp(sheenColorIn, vec3<f32>(0.0), vec3<f32>(1.0));
  let sheenRough = clamp(sheenRoughIn, 0.07, 1.0);
  let maxSheen = max(sheenColor.r, max(sheenColor.g, sheenColor.b));
  let sheenAlpha = clamp(sheenRough * sheenRough, 0.05, 1.0);
  let sheenAlbedoV = select(0.0, charlieSheenAlbedo(NdotV, sheenAlpha), maxSheen > 0.001);
  let sheenScale = clamp(1.0 - maxSheen * sheenAlbedoV, 0.05, 1.0);

  let anisotropy = clamp(anisoParamsIn.x, 0.0, 1.0);
  let transmission = clamp(transmissionIn, 0.0, 1.0) * (1.0 - metallic);
  let sssWeight = clamp(sssParamsIn.w, 0.0, 1.0) * (1.0 - metallic) * (1.0 - transmission);
  let sssTint = mix(albedo, max(sssParamsIn.rgb, vec3<f32>(0.0)), 0.55);
  let aT = safeNormalize3(T * anisoParamsIn.y + B * anisoParamsIn.z, T);
  let aB = safeNormalize3(cross(N, aT), B);

  // 1. Directional sun/moon light + 2-Cascade normal-biased Soft Vogel Disk PCSS or fast PCF shadows
  let Ldir = safeNormalize3(-scene.dirLightDir.xyz, vec3<f32>(0.0, 1.0, 0.0));
  let NdotL = max(dot(N, Ldir), 0.0);
  let nearShadowCoord = computeNormalBiasedNearShadowCoord(worldPos, N, Ldir);
  let shadowCoord = computeNormalBiasedShadowCoord(worldPos, N, Ldir);
  let shadow = select(sampleShadowPCF4(nearShadowCoord, shadowCoord, NdotL), sampleShadowVogel12(nearShadowCoord, shadowCoord, NdotL, fragXY), softShadows);
  let dirBase = evaluateBRDF(N, aT, aB, V, Ldir, scene.dirLightColor.rgb, albedo, metallic, roughness, F0, F90, msComp, iridParams, anisotropy) * sheenScale
              + evaluateSheenBRDF(N, V, Ldir, scene.dirLightColor.rgb, sheenColor, sheenRough);
  var Lo = (dirBase * coatAtten + evaluateClearcoatBRDF(N, V, Ldir, scene.dirLightColor.rgb, clearcoat, ccRough)) * shadow
         + evaluateSubsurface(N, V, Ldir, scene.dirLightColor.rgb, sssTint, sssWeight, coatAtten, shadow);

  // 2. Dynamic point, spot & oriented physical RectArea/DiskArea studio lights (up to 32)
  let spotShadowVis = sampleSpotShadowPCF8(worldPos, N, fragXY);
  let spotShadowIdx = u32(spotShadow.params.x + 0.5);
  let hasSpotShadow = spotShadow.params.w > 0.5;
  let lightCount = u32(scene.hemiGround.w);
  for (var i = 0u; i < lightCount; i = i + 1u) {
    let pl = pointLights[i];
    if (pl.spotParams.y > 1.5) {
      Lo = Lo + evaluateAreaLight(
        pl, worldPos, N, aT, aB, V, albedo, metallic, roughness, F0, F90, msComp,
        iridParams, anisotropy, sheenColor, sheenRough, sheenScale, clearcoat, ccRough, coatAtten
      );
      continue;
    }
    let toLight = pl.posRange.xyz - worldPos;
    let distSq = dot(toLight, toLight);
    let maxR = pl.posRange.w;
    if (distSq < maxR * maxR) {
      let dist = sqrt(distSq);
      let L = toLight / max(dist, 1e-4);
      let ratio = clamp(1.0 - dist / maxR, 0.0, 1.0);
      var atten = (ratio * ratio) / (1.0 + distSq * 0.10);
      if (pl.spotParams.y > 0.5) {
        let spotDir = safeNormalize3(pl.dirInner.xyz, vec3<f32>(0.0, -1.0, 0.0));
        let cosInner = pl.dirInner.w;
        let cosOuter = pl.spotParams.x;
        let angleScale = 1.0 / max(cosInner - cosOuter, 1e-4);
        let cd = dot(spotDir, -L);
        let angular = clamp(cd * angleScale - cosOuter * angleScale, 0.0, 1.0);
        atten = atten * angular * angular * select(1.0, spotShadowVis, hasSpotShadow && i == spotShadowIdx);
      }
      if (atten > 1e-5) {
        let rad = pl.colorInt.rgb * (pl.colorInt.w * atten);
        let ptBase = evaluateBRDF(N, aT, aB, V, L, rad, albedo, metallic, roughness, F0, F90, msComp, iridParams, anisotropy) * sheenScale
                   + evaluateSheenBRDF(N, V, L, rad, sheenColor, sheenRough);
        Lo = Lo + ptBase * coatAtten + evaluateClearcoatBRDF(N, V, L, rad, clearcoat, ccRough)
           + evaluateSubsurface(N, V, L, rad, sssTint, sssWeight, coatAtten, 1.0);
      }
    }
  }

  // 3. Fdez-Aguera (2019) Multi-Scattering Split-Sum PMREM Cubemap IBL (+ Sheen + Clearcoat + Specular F90 + Iridescence + Anisotropy)
  let FssEss = effF0 * brdf.x + F90 * brdf.y;
  let Favg = effF0 + (vec3<f32>(1.0) - effF0) * (1.0 / 21.0);
  let Fms = FssEss * Favg / max(vec3<f32>(1.0) - Favg * Ems, vec3<f32>(0.01));
  let FmsEms = Fms * Ems;
  let kD = (1.0 - metallic) * clamp(vec3<f32>(1.0) - (FssEss + FmsEms), vec3<f32>(0.0), vec3<f32>(1.0));

  let cosEnvR = scene.backgroundParams.z;
  let sinEnvR = scene.backgroundParams.w;
  let envN = normalize(vec3<f32>(N.x * cosEnvR + N.z * sinEnvR, N.y, -N.x * sinEnvR + N.z * cosEnvR));
  let irradiance = textureSampleLevel(irradianceCubemap, iblSampler, envN, 0.0).rgb;
  let diffuseIBL = irradiance * albedo * (1.0 - transmission);

  let iblIntensity = scene.cameraPos.w;
  let R = anisoBentReflect(V, N, aB, anisotropy, roughness);
  let Rcc = reflect(-V, N);
  let envR = normalize(vec3<f32>(R.x * cosEnvR + R.z * sinEnvR, R.y, -R.x * sinEnvR + R.z * cosEnvR));
  let envRcc = normalize(vec3<f32>(Rcc.x * cosEnvR + Rcc.z * sinEnvR, Rcc.y, -Rcc.x * sinEnvR + Rcc.z * cosEnvR));
  let prefilteredSpec = textureSampleLevel(envCubemap, iblSampler, envR, roughness * MAX_IBL_LOD).rgb;
  let specularIBL = prefilteredSpec * (FssEss + FmsEms);
  let hasOpaqueBackdrop = (drawBatch.w & 2u) != 0u;
  var refractIBL = vec3<f32>(0.0);
  var refractScreen = vec3<f32>(0.0);
  if (transmission > 0.005) {
    let baseIor = max(ior, 1.01);
    let disp = max(anisoParamsIn.w, 0.0);
    let refrLod = roughness * MAX_IBL_LOD * 0.65;
    var volAtten = vec3<f32>(1.0);
    if (volumeParamsIn.w > 1e-5) {
      let safeAtt = clamp(volumeParamsIn.rgb, vec3<f32>(1e-4), vec3<f32>(1.0));
      let effDepth = min(volumeParamsIn.w / max(NdotV, 0.35), 24.0);
      volAtten = exp(log(safeAtt) * effDepth);
    }
    let transWeight = albedo * volAtten * transmission * clamp(vec3<f32>(1.0) - FssEss, vec3<f32>(0.0), vec3<f32>(1.0));
    let camDist = length(scene.cameraPos.xyz - worldPos);
    let refrDist = clamp(camDist * select(0.12, 0.16, volumeParamsIn.w > 1e-5), 0.08, 1.8);
    if (disp > 1e-4) {
      let halfSpread = (baseIor - 1.0) * 0.025 * disp;
      let dR = refract(-V, N, 1.0 / max(baseIor - halfSpread, 1.01));
      let dG = refract(-V, N, 1.0 / baseIor);
      let dB = refract(-V, N, 1.0 / (baseIor + halfSpread));
      let tR = select(dR, Rcc, dot(dR, dR) < 1e-4);
      let tG = select(dG, Rcc, dot(dG, dG) < 1e-4);
      let tB = select(dB, Rcc, dot(dB, dB) < 1e-4);
      let envTR = normalize(vec3<f32>(tR.x * cosEnvR + tR.z * sinEnvR, tR.y, -tR.x * sinEnvR + tR.z * cosEnvR));
      let envTG = normalize(vec3<f32>(tG.x * cosEnvR + tG.z * sinEnvR, tG.y, -tG.x * sinEnvR + tG.z * cosEnvR));
      let envTB = normalize(vec3<f32>(tB.x * cosEnvR + tB.z * sinEnvR, tB.y, -tB.x * sinEnvR + tB.z * cosEnvR));
      let refrSpec = vec3<f32>(
        textureSampleLevel(envCubemap, iblSampler, envTR, refrLod).r,
        textureSampleLevel(envCubemap, iblSampler, envTG, refrLod).g,
        textureSampleLevel(envCubemap, iblSampler, envTB, refrLod).b
      );
      if (hasOpaqueBackdrop) {
        let pR = projectRefractedUV(worldPos, tR, V, refrDist);
        let pG = projectRefractedUV(worldPos, tG, V, refrDist);
        let pB = projectRefractedUV(worldPos, tB, V, refrDist);
        let bgCol = vec3<f32>(
          sampleOpaqueSceneBlurred(pR.xy, roughness).r,
          sampleOpaqueSceneBlurred(pG.xy, roughness).g,
          sampleOpaqueSceneBlurred(pB.xy, roughness).b
        );
        let envScaled = refrSpec * iblIntensity * ao;
        let blended = vec3<f32>(
          mix(envScaled.r, bgCol.r, pR.z),
          mix(envScaled.g, bgCol.g, pG.z),
          mix(envScaled.b, bgCol.b, pB.z)
        );
        refractScreen = blended * transWeight;
      } else {
        refractIBL = refrSpec * transWeight;
      }
    } else {
      let refractDir = refract(-V, N, 1.0 / baseIor);
      let tDir = select(refractDir, Rcc, dot(refractDir, refractDir) < 1e-4);
      let envTDir = normalize(vec3<f32>(tDir.x * cosEnvR + tDir.z * sinEnvR, tDir.y, -tDir.x * sinEnvR + tDir.z * cosEnvR));
      let refrSpec = textureSampleLevel(envCubemap, iblSampler, envTDir, refrLod).rgb;
      if (hasOpaqueBackdrop) {
        let proj = projectRefractedUV(worldPos, tDir, V, refrDist);
        let bgCol = sampleOpaqueSceneBlurred(proj.xy, roughness);
        refractScreen = mix(refrSpec * iblIntensity * ao, bgCol, proj.z) * transWeight;
      } else {
        refractIBL = refrSpec * transWeight;
      }
    }
  }
  let sheenIBL = select(
    vec3<f32>(0.0),
    textureSampleLevel(envCubemap, iblSampler, envRcc, sheenRough * MAX_IBL_LOD).rgb * sheenColor * sheenAlbedoV,
    maxSheen > 0.001
  );

  var clearcoatIBL = vec3<f32>(0.0);
  if (clearcoat > 0.001) {
    let ccPrefiltered = textureSampleLevel(envCubemap, iblSampler, envRcc, ccRough * MAX_IBL_LOD).rgb;
    let ccBrdf = textureSampleLevel(brdfLut, iblSampler, vec2<f32>(NdotV, ccRough), 0.0).rg;
    let ccF = fresnelSchlickRoughness(NdotV, vec3<f32>(0.04), ccRough);
    clearcoatIBL = ccPrefiltered * (ccF * ccBrdf.x + ccBrdf.y) * clearcoat;
  }

  let hemiFill = mix(scene.hemiGround.rgb, scene.hemiSky.rgb, N.y * 0.5 + 0.5) * (scene.hemiSky.w * 0.28);
  let backIrrad = select(vec3<f32>(0.0), textureSampleLevel(irradianceCubemap, iblSampler, -envN, 0.0).rgb * sssTint * (sssWeight * 0.35), sssWeight > 0.001);
  let baseIBL = (kD * (diffuseIBL * (1.0 - sssWeight * 0.25) + hemiFill * albedo * (1.0 - transmission)) + backIrrad + specularIBL + refractIBL) * sheenScale + sheenIBL;
  let ambient = ((baseIBL * coatAtten + clearcoatIBL) * iblIntensity) * ao;

  let color = applyAtmosphericFog(ambient + refractScreen * sheenScale * coatAtten + Lo + emissive, worldPos);

  let specFresnelMax = max(FssEss.r, max(FssEss.g, FssEss.b));
  let finalAlpha = select(
    alpha,
    select(
      clamp(max(alpha * (1.0 - transmission), specFresnelMax + transmission * 0.14), 0.08, 1.0),
      alpha,
      hasOpaqueBackdrop
    ),
    transmission > 0.005
  );
  return vec4<f32>(color, finalAlpha);
}
`;

/**
 * Ultra-fast untextured PBR shader for 100k–500k swarms & procedural geometry:
 * - Exact inverse-transpose 3x3 normal matrix (handles non-uniform & negative scale cleanly)
 * - Parity-aware `@builtin(front_facing)` doubleSided normal flip (never double-flips on negative scale!)
 * - `alphaMode == 1` (`mask`) discard + `alphaMode == 2` (`blend`) alpha passthrough
 */
export const PBR_UNTEXTURED_WGSL = /* wgsl */ `
${PBR_SHARED_FUNCTIONS}

struct VertexInFast {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(5) color: vec4<f32>,
};

struct VertexOutFast {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) detParity: f32,
  @location(3) @interpolate(flat) materialId: u32,
  @location(4) vertColor: vec4<f32>,
};

@vertex
fn vs_main(in: VertexInFast, @builtin(instance_index) instIdx: u32) -> VertexOutFast {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let model = worldMatrices[slot];
  let instMeta = instanceMeta[slot];

  let worldPos4 = model * vec4<f32>(in.position, 1.0);
  let nf = computeNormalFrame(model);
  let worldN = safeNormalize3(nf.normalMat * in.normal, vec3<f32>(0.0, 1.0, 0.0));
  let detParity = select(1.0, -1.0, nf.detSign < 0.0 && (drawBatch.w & 1u) == 0u);

  var out: VertexOutFast;
  out.clipPos = scene.viewProj * worldPos4;
  out.worldPos = worldPos4.xyz;
  out.worldNormal = worldN;
  out.detParity = detParity;
  out.materialId = instMeta.y;
  out.vertColor = in.color;
  return out;
}

@fragment
fn fs_main(in: VertexOutFast, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let mat = materials[in.materialId];
  let alpha = mat.baseColor.a * in.vertColor.a;
  let alphaMode = u32(mat.extra.w);
  if (alphaMode == 1u && alpha < mat.extra.x) {
    discard;
  }

  let rawN = safeNormalize3(in.worldNormal, vec3<f32>(0.0, 1.0, 0.0));
  let effectiveFront = select(!isFront, isFront, in.detParity > 0.0);
  let isDoubleSided = mat.extra.z > 0.5;
  let N = select(rawN, -rawN, isDoubleSided && !effectiveFront);
  let fbAxis = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(N.y) > 0.99);
  let T = safeNormalize3(cross(fbAxis, N), vec3<f32>(1.0, 0.0, 0.0));
  let B = cross(N, T);
  let isUnlit = (u32(mat.pbrParams.z) & 32u) != 0u;

  return shadePBR_HDR(
    in.worldPos,
    N,
    T,
    B,
    in.clipPos.xy,
    mat.baseColor.rgb * in.vertColor.rgb,
    clamp(mat.pbrParams.x, 0.0, 1.0),
    clamp(mat.pbrParams.y, 0.04, 1.0),
    mat.emissive.rgb * mat.extParams.y,
    mat.emissive.w,
    select(1.0, alpha, alphaMode == 2u),
    mat.extParams.x,
    mat.extParams.z,
    mat.extParams.w,
    mat.sheenParams.rgb,
    mat.sheenParams.w,
    mat.specularParams.rgb,
    mat.specularParams.w,
    mat.iridescenceParams.xyz,
    mat.iridescenceParams.w,
    mat.anisotropyParams,
    mat.volumeParams,
    mat.sssParams,
    isUnlit,
    false
  );
}

@fragment
fn fs_main_sdr(in: VertexOutFast, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let mat = materials[in.materialId];
  let alpha = mat.baseColor.a * in.vertColor.a;
  let alphaMode = u32(mat.extra.w);
  if (alphaMode == 1u && alpha < mat.extra.x) {
    discard;
  }

  let outAlpha = select(1.0, alpha, alphaMode == 2u);
  let emissive = mat.emissive.rgb * mat.extParams.y;
  let isUnlit = (u32(mat.pbrParams.z) & 32u) != 0u;
  if (isUnlit) {
    return toSdrDisplay(mat.baseColor.rgb * in.vertColor.rgb + emissive, outAlpha);
  }

  let rawN = safeNormalize3(in.worldNormal, vec3<f32>(0.0, 1.0, 0.0));
  let effectiveFront = select(!isFront, isFront, in.detParity > 0.0);
  let isDoubleSided = mat.extra.z > 0.5;
  let N = select(rawN, -rawN, isDoubleSided && !effectiveFront);
  let fbAxis = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(N.y) > 0.99);
  let T = safeNormalize3(cross(fbAxis, N), vec3<f32>(1.0, 0.0, 0.0));
  let B = cross(N, T);
  let anisotropy = clamp(mat.anisotropyParams.x, 0.0, 1.0);
  let aT = safeNormalize3(T * mat.anisotropyParams.y + B * mat.anisotropyParams.z, T);
  let aB = safeNormalize3(cross(N, aT), B);

  let V = safeNormalize3(scene.cameraPos.xyz - in.worldPos, vec3<f32>(0.0, 0.0, 1.0));
  let NdotV = max(dot(N, V), 0.001);
  let albedo = mat.baseColor.rgb * in.vertColor.rgb;
  let metallic = clamp(mat.pbrParams.x, 0.0, 1.0);
  let roughness = clamp(mat.pbrParams.y, 0.04, 1.0);
  let specFactor = clamp(mat.specularParams.w, 0.0, 1.0);
  let dielectricF0 = min(vec3<f32>(dielectricF0FromIor(mat.extParams.x)) * max(mat.specularParams.rgb, vec3<f32>(0.0)), vec3<f32>(1.0)) * specFactor;
  let F0 = mix(dielectricF0, albedo, metallic);
  let F90 = mix(vec3<f32>(specFactor), vec3<f32>(1.0), metallic);
  let iridParams = vec3<f32>(clamp(mat.iridescenceParams.x, 0.0, 1.0), clamp(mat.iridescenceParams.y, 1.0, 3.0), max(mat.iridescenceParams.z, 0.0));
  let effF0 = select(F0, mix(F0, evalIridescence(1.0, iridParams.y, NdotV, iridParams.z, F0), iridParams.x), iridParams.x > 0.001);
  let clearcoat = clamp(mat.extParams.z, 0.0, 1.0);
  let ccRough = clamp(mat.extParams.w, 0.03, 1.0);
  let ccFresnelV = fresnelSchlick(NdotV, vec3<f32>(0.04)).x;
  let coatAtten = 1.0 - clearcoat * ccFresnelV;
  let sheenColor = clamp(mat.sheenParams.rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  let sheenRough = clamp(mat.sheenParams.w, 0.07, 1.0);
  let maxSheen = max(sheenColor.r, max(sheenColor.g, sheenColor.b));
  let sheenAlbedoV = select(0.0, charlieSheenAlbedo(NdotV, clamp(sheenRough * sheenRough, 0.05, 1.0)), maxSheen > 0.001);
  let sheenScale = clamp(1.0 - maxSheen * sheenAlbedoV, 0.05, 1.0);
  let essSdr = clamp(1.0 - roughness * roughness * 0.42 * (1.0 - 0.5 * NdotV), 0.35, 1.0);
  let msComp = ggxMultiscatterComp(effF0, essSdr);

  let transmission = clamp(mat.iridescenceParams.w, 0.0, 1.0) * (1.0 - metallic);
  let sssWeight = clamp(mat.sssParams.w, 0.0, 1.0) * (1.0 - metallic) * (1.0 - transmission);
  let sssTint = mix(albedo, max(mat.sssParams.rgb, vec3<f32>(0.0)), 0.55);

  let Ldir = safeNormalize3(-scene.dirLightDir.xyz, vec3<f32>(0.0, 1.0, 0.0));
  let NdotL = max(dot(N, Ldir), 0.0);
  let nearShadowCoord = computeNormalBiasedNearShadowCoord(in.worldPos, N, Ldir);
  let shadowCoord = computeNormalBiasedShadowCoord(in.worldPos, N, Ldir);
  let shadow = sampleShadowPCF4(nearShadowCoord, shadowCoord, NdotL);
  let dirBase = evaluateBRDF(N, aT, aB, V, Ldir, scene.dirLightColor.rgb, albedo, metallic, roughness, F0, F90, msComp, iridParams, anisotropy) * sheenScale
              + evaluateSheenBRDF(N, V, Ldir, scene.dirLightColor.rgb, sheenColor, sheenRough);
  var Lo = (dirBase * coatAtten + evaluateClearcoatBRDF(N, V, Ldir, scene.dirLightColor.rgb, clearcoat, ccRough)) * shadow
         + evaluateSubsurface(N, V, Ldir, scene.dirLightColor.rgb, sssTint, sssWeight, coatAtten, shadow);

  let spotShadowVis = sampleSpotShadowPCF8(in.worldPos, N, in.clipPos.xy);
  let spotShadowIdx = u32(spotShadow.params.x + 0.5);
  let hasSpotShadow = spotShadow.params.w > 0.5;
  let lightCount = u32(scene.hemiGround.w);
  for (var i = 0u; i < lightCount; i = i + 1u) {
    let pl = pointLights[i];
    if (pl.spotParams.y > 1.5) {
      Lo = Lo + evaluateAreaLight(
        pl, in.worldPos, N, aT, aB, V, albedo, metallic, roughness, F0, F90, msComp,
        iridParams, anisotropy, sheenColor, sheenRough, sheenScale, clearcoat, ccRough, coatAtten
      );
      continue;
    }
    let toLight = pl.posRange.xyz - in.worldPos;
    let distSq = dot(toLight, toLight);
    let maxR = pl.posRange.w;
    if (distSq < maxR * maxR) {
      let dist = sqrt(distSq);
      let L = toLight / max(dist, 1e-4);
      let ratio = clamp(1.0 - dist / maxR, 0.0, 1.0);
      var atten = (ratio * ratio) / (1.0 + distSq * 0.08);
      if (pl.spotParams.y > 0.5) {
        let spotDir = safeNormalize3(pl.dirInner.xyz, vec3<f32>(0.0, -1.0, 0.0));
        let cosInner = pl.dirInner.w;
        let cosOuter = pl.spotParams.x;
        let angleScale = 1.0 / max(cosInner - cosOuter, 1e-4);
        let cd = dot(spotDir, -L);
        let angular = clamp(cd * angleScale - cosOuter * angleScale, 0.0, 1.0);
        atten = atten * angular * angular * select(1.0, spotShadowVis, hasSpotShadow && i == spotShadowIdx);
      }
      if (atten > 1e-5) {
        let rad = pl.colorInt.rgb * (pl.colorInt.w * atten);
        let ptBase = evaluateBRDF(N, aT, aB, V, L, rad, albedo, metallic, roughness, F0, F90, msComp, iridParams, anisotropy) * sheenScale
                   + evaluateSheenBRDF(N, V, L, rad, sheenColor, sheenRough);
        Lo = Lo + ptBase * coatAtten + evaluateClearcoatBRDF(N, V, L, rad, clearcoat, ccRough)
           + evaluateSubsurface(N, V, L, rad, sssTint, sssWeight, coatAtten, 1.0);
      }
    }
  }

  let R = anisoBentReflect(V, N, aB, anisotropy, roughness);
  let hemiDiff = mix(scene.hemiGround.rgb, scene.hemiSky.rgb, N.y * 0.5 + 0.5) * scene.hemiSky.w;
  let hemiBack = mix(scene.hemiGround.rgb, scene.hemiSky.rgb, -N.y * 0.5 + 0.5) * scene.hemiSky.w;
  let sssEnvSdr = select(vec3<f32>(0.0), hemiBack * sssTint * (sssWeight * 0.35), sssWeight > 0.001);
  let hemiSpec = mix(scene.hemiGround.rgb * 1.4, scene.skyHorizon.rgb * 1.8, clamp(R.y * 0.5 + 0.5, 0.0, 1.0));
  let F = fresnelSchlickF90(NdotV, effF0, F90 * vec3<f32>(1.0 - roughness * 0.5));
  var volAttenSdr = vec3<f32>(1.0);
  if (mat.volumeParams.w > 1e-5) {
    let safeAttSdr = clamp(mat.volumeParams.rgb, vec3<f32>(1e-4), vec3<f32>(1.0));
    volAttenSdr = exp(log(safeAttSdr) * min(mat.volumeParams.w / max(NdotV, 0.35), 24.0));
  }
  var refrEnvSdr = hemiSpec;
  if (transmission > 0.005 && mat.anisotropyParams.w > 1e-4) {
    let baseIorSdr = max(mat.extParams.x, 1.01);
    let hsSdr = (baseIorSdr - 1.0) * 0.025 * mat.anisotropyParams.w;
    let dR = refract(-V, N, 1.0 / max(baseIorSdr - hsSdr, 1.01));
    let dG = refract(-V, N, 1.0 / baseIorSdr);
    let dB = refract(-V, N, 1.0 / (baseIorSdr + hsSdr));
    let yR = select(dR.y, R.y, dot(dR, dR) < 1e-4);
    let yG = select(dG.y, R.y, dot(dG, dG) < 1e-4);
    let yB = select(dB.y, R.y, dot(dB, dB) < 1e-4);
    refrEnvSdr = vec3<f32>(
      mix(scene.hemiGround.r * 1.4, scene.skyHorizon.r * 1.8, clamp(yR * 0.5 + 0.5, 0.0, 1.0)),
      mix(scene.hemiGround.g * 1.4, scene.skyHorizon.g * 1.8, clamp(yG * 0.5 + 0.5, 0.0, 1.0)),
      mix(scene.hemiGround.b * 1.4, scene.skyHorizon.b * 1.8, clamp(yB * 0.5 + 0.5, 0.0, 1.0))
    );
  }
  let refrSdr = select(vec3<f32>(0.0), refrEnvSdr * albedo * volAttenSdr * transmission * (vec3<f32>(1.0) - F), transmission > 0.005);
  let ccEnv = select(vec3<f32>(0.0), hemiSpec * (clearcoat * ccFresnelV * (1.0 - ccRough * 0.72)), clearcoat > 0.001);
  let sheenEnv = select(vec3<f32>(0.0), hemiSpec * sheenColor * sheenAlbedoV, maxSheen > 0.001);
  let ambient = ((((1.0 - metallic) * (1.0 - transmission) * albedo * hemiDiff * (1.0 - sssWeight * 0.25) + sssEnvSdr + F * msComp * hemiSpec * (1.0 - roughness * 0.72) + refrSdr) * sheenScale + sheenEnv) * coatAtten + ccEnv) * mat.emissive.w;
  let fMax = max(F.r, max(F.g, F.b));
  let finalOutAlpha = select(
    outAlpha,
    clamp(max(outAlpha * (1.0 - transmission), fMax + transmission * 0.14), 0.08, 1.0),
    transmission > 0.005
  );

  return toSdrDisplay(ambient + Lo + emissive, finalOutAlpha);
}
`;

const TEXTURED_FRAGMENT_BODY = /* wgsl */ `
@group(1) @binding(0) var baseColorTex: texture_2d<f32>;
@group(1) @binding(1) var normalTex: texture_2d<f32>;
@group(1) @binding(2) var metallicRoughnessTex: texture_2d<f32>;
@group(1) @binding(3) var occlusionTex: texture_2d<f32>;
@group(1) @binding(4) var emissiveTex: texture_2d<f32>;
@group(1) @binding(5) var linearSampler: sampler;

struct VertexOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) worldTangent: vec3<f32>,
  @location(3) tangentSign: f32,
  @location(4) uv0: vec2<f32>,
  @location(5) uv1: vec2<f32>,
  @location(6) detParity: f32,
  @location(7) @interpolate(flat) materialId: u32,
  @location(8) vertColor: vec4<f32>,
};

fn evalTexturedHDR(in: VertexOut, isFront: bool, softShadows: bool) -> vec4<f32> {
  let mat = materials[in.materialId];
  let texFlags = u32(mat.pbrParams.z);
  let occUV = select(in.uv0, in.uv1, mat.extra.y > 0.5);

  let bcSample = textureSample(baseColorTex, linearSampler, in.uv0);
  let nSample = textureSample(normalTex, linearSampler, in.uv0);
  let mrSample = textureSample(metallicRoughnessTex, linearSampler, in.uv0);
  let occSample = textureSample(occlusionTex, linearSampler, occUV);
  let emisSample = textureSample(emissiveTex, linearSampler, in.uv0);

  let useBaseTex = (texFlags & 1u) != 0u;
  let useNormTex = (texFlags & 2u) != 0u;
  let useMrTex   = (texFlags & 4u) != 0u;
  let useOccTex  = (texFlags & 8u) != 0u;
  let useEmisTex = (texFlags & 16u) != 0u;
  let isUnlit    = (texFlags & 32u) != 0u;

  let alpha = mat.baseColor.a * in.vertColor.a * select(1.0, bcSample.a, useBaseTex);
  let alphaMode = u32(mat.extra.w);
  if (alphaMode == 1u && alpha < mat.extra.x) {
    discard;
  }

  let albedo = mat.baseColor.rgb * in.vertColor.rgb * select(vec3<f32>(1.0), bcSample.rgb, useBaseTex);
  let metallic = clamp(mat.pbrParams.x * select(1.0, mrSample.b, useMrTex), 0.0, 1.0);
  let roughness = clamp(mat.pbrParams.y * select(1.0, mrSample.g, useMrTex), 0.04, 1.0);
  let ao = mix(1.0, select(1.0, occSample.r, useOccTex), mat.emissive.w);
  let emissive = mat.emissive.rgb * mat.extParams.y * select(vec3<f32>(1.0), emisSample.rgb, useEmisTex);

  // MikkTSpace/glTF 2.0 tangent frame: B = cross(N, T) * tangentSign (tangentSign incorporates tangent.w * detSign)
  let rawN = safeNormalize3(in.worldNormal, vec3<f32>(0.0, 1.0, 0.0));
  let fallbackAxis = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(rawN.y) > 0.99);
  let fallbackT = safeNormalize3(cross(fallbackAxis, rawN), vec3<f32>(1.0, 0.0, 0.0));
  let T = safeNormalize3(in.worldTangent - rawN * dot(rawN, in.worldTangent), fallbackT);
  let B = cross(rawN, T) * in.tangentSign;
  let mapN = (nSample.xyz * 2.0 - vec3<f32>(1.0)) * vec3<f32>(mat.pbrParams.w, mat.pbrParams.w, 1.0);
  let perturbedN = safeNormalize3(T * mapN.x + B * mapN.y + rawN * mapN.z, rawN);
  let frontN = select(rawN, perturbedN, useNormTex);

  // Parity-aware doubleSided backface flip (glTF 2.0 §3.7.2.1): never double-flips on negative-scale transforms!
  let effectiveFront = select(!isFront, isFront, in.detParity > 0.0);
  let isDoubleSided = mat.extra.z > 0.5;
  let N = select(frontN, -frontN, isDoubleSided && !effectiveFront);
  let orthoT = safeNormalize3(T - N * dot(N, T), fallbackT);
  let orthoB = cross(N, orthoT) * in.tangentSign;

  return shadePBR_HDR(
    in.worldPos,
    N,
    orthoT,
    orthoB,
    in.clipPos.xy,
    albedo,
    metallic,
    roughness,
    emissive,
    ao,
    select(1.0, alpha, alphaMode == 2u),
    mat.extParams.x,
    mat.extParams.z,
    mat.extParams.w,
    mat.sheenParams.rgb,
    mat.sheenParams.w,
    mat.specularParams.rgb,
    mat.specularParams.w,
    mat.iridescenceParams.xyz,
    mat.iridescenceParams.w,
    mat.anisotropyParams,
    mat.volumeParams,
    mat.sssParams,
    isUnlit,
    softShadows
  );
}

@fragment
fn fs_main(in: VertexOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  return evalTexturedHDR(in, isFront, true);
}

@fragment
fn fs_main_sdr(in: VertexOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let hdr = evalTexturedHDR(in, isFront, false);
  return toSdrDisplay(hdr.rgb, hdr.a);
}
`;

/** Full 5-texture glTF 2.0 PBR shader (static meshes). */
export const PBR_WGSL = /* wgsl */ `
${PBR_SHARED_FUNCTIONS}
${TEXTURED_FRAGMENT_BODY}

struct VertexIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv0: vec2<f32>,
  @location(3) uv1: vec2<f32>,
  @location(4) tangent: vec4<f32>,
  @location(5) color: vec4<f32>,
};

@vertex
fn vs_main(in: VertexIn, @builtin(instance_index) instIdx: u32) -> VertexOut {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let model = worldMatrices[slot];
  let instMeta = instanceMeta[slot];

  let worldPos4 = model * vec4<f32>(in.position, 1.0);
  let nf = computeNormalFrame(model);
  let worldN = safeNormalize3(nf.normalMat * in.normal, vec3<f32>(0.0, 1.0, 0.0));
  let worldT = safeNormalize3((model * vec4<f32>(in.tangent.xyz, 0.0)).xyz, vec3<f32>(1.0, 0.0, 0.0));
  let detParity = select(1.0, -1.0, nf.detSign < 0.0 && (drawBatch.w & 1u) == 0u);

  var out: VertexOut;
  out.clipPos = scene.viewProj * worldPos4;
  out.worldPos = worldPos4.xyz;
  out.worldNormal = worldN;
  out.worldTangent = worldT;
  out.tangentSign = in.tangent.w * nf.detSign;
  out.uv0 = in.uv0;
  out.uv1 = in.uv1;
  out.detParity = detParity;
  out.materialId = instMeta.y;
  out.vertColor = in.color;
  return out;
}
`;

/** World-space GPU 4-bone skeletal-skinned 5-texture glTF 2.0 PBR shader (glTF 2.0 §3.7.3.1). */
export const PBR_SKINNED_WGSL = /* wgsl */ `
${PBR_SHARED_FUNCTIONS}
${SKIN_TYPES_WGSL}

@group(0) @binding(16) var<storage, read> skinVertices: array<SkinVertex>;
@group(0) @binding(17) var<storage, read> jointMatrices: array<mat4x4<f32>>;

${TEXTURED_FRAGMENT_BODY}

struct VertexIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv0: vec2<f32>,
  @location(3) uv1: vec2<f32>,
  @location(4) tangent: vec4<f32>,
  @location(5) color: vec4<f32>,
};

@vertex
fn vs_main(
  in: VertexIn,
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32
) -> VertexOut {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let instMeta = instanceMeta[slot];
  let skinBase = instMeta.w;

  let localVert = vertIdx - drawBatch.z;
  let sv = skinVertices[drawBatch.y + localVert];
  let skinMat =
      jointMatrices[skinBase + sv.joints.x] * sv.weights.x
    + jointMatrices[skinBase + sv.joints.y] * sv.weights.y
    + jointMatrices[skinBase + sv.joints.z] * sv.weights.z
    + jointMatrices[skinBase + sv.joints.w] * sv.weights.w;

  let worldPos4 = skinMat * vec4<f32>(in.position, 1.0);
  let nf = computeNormalFrame(skinMat);
  let worldN = safeNormalize3(nf.normalMat * in.normal, vec3<f32>(0.0, 1.0, 0.0));
  let worldT = safeNormalize3((skinMat * vec4<f32>(in.tangent.xyz, 0.0)).xyz, vec3<f32>(1.0, 0.0, 0.0));
  let detParity = select(1.0, -1.0, nf.detSign < 0.0 && (drawBatch.w & 1u) == 0u);

  var out: VertexOut;
  out.clipPos = scene.viewProj * worldPos4;
  out.worldPos = worldPos4.xyz;
  out.worldNormal = worldN;
  out.worldTangent = worldT;
  out.tangentSign = in.tangent.w * nf.detSign;
  out.uv0 = in.uv0;
  out.uv1 = in.uv1;
  out.detParity = detParity;
  out.materialId = instMeta.y;
  out.vertColor = in.color;
  return out;
}
`;
