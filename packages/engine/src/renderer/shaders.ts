/**
 * WGSL Shaders for Ferrum 2.0 Photorealistic HDR GPU-Driven WebGPU Renderer:
 * 1. CULL_WGSL:             Parallel 6-plane frustum culling + atomic indirect compaction
 * 2. SHADOW_STATIC_WGSL:    Static directional depth shadow map pass
 * 3. SHADOW_SKINNED_WGSL:   GPU-skinned directional depth shadow map pass
 * 4. SKY_WGSL:              Linear HDR procedural studio/sky backdrop
 * 5. PBR_UNTEXTURED_WGSL:   Fast-path PBR + PMREM IBL + 4-tap PCF (100k swarm)
 * 6. PBR_WGSL:              Full 5-texture glTF 2.0 PBR (UV0+UV1 AO, emissive, normal, MASK/BLEND, doubleSided, PMREM IBL)
 * 7. PBR_SKINNED_WGSL:      GPU 4-bone skeletal-skinned full 5-texture glTF 2.0 PBR
 */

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
  // Negative radius signals unculled (e.g. skinned mesh whose bounds deform dynamically)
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
  dirLightDir: vec4<f32>,    // xyz: dir from light, w: shadowEnabled
  dirLightColor: vec4<f32>,  // rgb * intensity, w: shadowBias
  hemiSky: vec4<f32>,        // rgb, w: hemiIntensity
  hemiGround: vec4<f32>,     // rgb, w: pointLightCount
  skyHorizon: vec4<f32>,     // rgb, w: backdropMode (0 = sky gradient, 1 = studio mint/clean)
  skyZenith: vec4<f32>,      // rgb, w: invShadowMapSize
  invViewProj: mat4x4<f32>,
};
`;

export const SHADOW_STATIC_WGSL = /* wgsl */ `
${SCENE_UNIFORMS_WGSL}

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var<storage, read> worldMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> visibleInstances: array<u32>;
@group(0) @binding(3) var<uniform> drawBatch: vec4<u32>; // x: visibleOffset, y: skinDataOffset, z: baseVertex

struct ShadowVertexIn {
  @location(0) position: vec3<f32>,
};

@vertex
fn vs_shadow(in: ShadowVertexIn, @builtin(instance_index) instIdx: u32) -> @builtin(position) vec4<f32> {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let model = worldMatrices[slot];
  let worldPos = model * vec4<f32>(in.position, 1.0);
  return scene.shadowViewProj * worldPos;
}
`;

export const SHADOW_SKINNED_WGSL = /* wgsl */ `
${SCENE_UNIFORMS_WGSL}
${SKIN_TYPES_WGSL}

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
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
  let model = worldMatrices[slot];
  let skinBase = instanceMeta[slot].w;

  let localVert = vertIdx - drawBatch.z;
  let sv = skinVertices[drawBatch.y + localVert];
  let skinMat =
      jointMatrices[skinBase + sv.joints.x] * sv.weights.x
    + jointMatrices[skinBase + sv.joints.y] * sv.weights.y
    + jointMatrices[skinBase + sv.joints.z] * sv.weights.z
    + jointMatrices[skinBase + sv.joints.w] * sv.weights.w;

  let skinnedPos = skinMat * vec4<f32>(in.position, 1.0);
  let worldPos = model * skinnedPos;
  return scene.shadowViewProj * worldPos;
}
`;

export const SKY_WGSL = /* wgsl */ `
${SCENE_UNIFORMS_WGSL}

@group(0) @binding(0) var<uniform> scene: SceneUniforms;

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

@fragment
fn fs_sky(in: SkyOut) -> @location(0) vec4<f32> {
  let clipFar = scene.invViewProj * vec4<f32>(in.ndc, 1.0, 1.0);
  let worldFar = clipFar.xyz / max(abs(clipFar.w), 1e-5);
  let dir = normalize(worldFar - scene.cameraPos.xyz);

  // Outputs linear HDR radiance (tone mapping happens in PostProcessor!)
  let upFactor = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  let horizonCurve = pow(1.0 - abs(dir.y), 3.6);
  let baseSky = mix(scene.hemiGround.rgb * 0.65, scene.skyZenith.rgb, smoothstep(0.28, 0.95, upFactor));
  var color = mix(baseSky, scene.skyHorizon.rgb, horizonCurve * 0.65);

  if (scene.skyHorizon.w > 0.5) {
    // Clean sunlit diorama gradient (e.g. LittlestTokyo mint/daylight sky)
    let softGrad = mix(scene.skyHorizon.rgb * 0.92, scene.skyZenith.rgb, smoothstep(-0.35, 0.85, dir.y));
    color = softGrad;
  } else {
    let sunDir = normalize(-scene.dirLightDir.xyz);
    let sunAmt = max(dot(dir, sunDir), 0.0);
    color = color + scene.dirLightColor.rgb * (pow(sunAmt, 96.0) * 0.14 + pow(sunAmt, 12.0) * 0.03);
  }

  return vec4<f32>(color, 1.0);
}
`;

const PBR_SHARED_FUNCTIONS = /* wgsl */ `
const PI: f32 = 3.14159265359;
const MAX_IBL_LOD: f32 = 5.0;

${SCENE_UNIFORMS_WGSL}

struct MaterialGPU {
  baseColor: vec4<f32>, // r, g, b, alpha
  pbrParams: vec4<f32>, // x: metallic, y: roughness, z: texFlags, w: normalScale
  emissive: vec4<f32>,  // rgb: emissive, w: aoStrength
  extra: vec4<f32>,     // x: alphaCutoff, y: occTexCoord, z: doubleSided, w: alphaMode
};

struct PointLightGPU {
  posRange: vec4<f32>,
  colorInt: vec4<f32>,
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var<storage, read> worldMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> instanceMeta: array<vec4<u32>>;
@group(0) @binding(3) var<storage, read> visibleInstances: array<u32>;
@group(0) @binding(4) var<storage, read> materials: array<MaterialGPU>;
@group(0) @binding(5) var<storage, read> pointLights: array<PointLightGPU>;
@group(0) @binding(6) var shadowMap: texture_depth_2d;
@group(0) @binding(7) var shadowSampler: sampler_comparison;
@group(0) @binding(8) var<uniform> drawBatch: vec4<u32>;
@group(0) @binding(9) var envCubemap: texture_cube<f32>;
@group(0) @binding(10) var irradianceCubemap: texture_cube<f32>;
@group(0) @binding(11) var brdfLut: texture_2d<f32>;
@group(0) @binding(12) var iblSampler: sampler;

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

fn fresnelSchlickRoughness(cosTheta: f32, F0: vec3<f32>, roughness: f32) -> vec3<f32> {
  let x = clamp(1.0 - cosTheta, 0.0, 1.0);
  let x2 = x * x;
  return F0 + (max(vec3<f32>(1.0 - roughness), F0) - F0) * (x2 * x2 * x);
}

fn evaluateBRDF(
  N: vec3<f32>,
  V: vec3<f32>,
  L: vec3<f32>,
  radiance: vec3<f32>,
  albedo: vec3<f32>,
  metallic: f32,
  roughness: f32,
  F0: vec3<f32>
) -> vec3<f32> {
  let NdotL = max(dot(N, L), 0.0);
  if (NdotL <= 0.0) {
    return vec3<f32>(0.0);
  }
  let H = normalize(V + L);
  let NdotV = max(dot(N, V), 0.001);
  let D = distributionGGX(N, H, roughness);
  let G = geometrySmith(N, V, L, roughness);
  let F = fresnelSchlick(max(dot(H, V), 0.0), F0);

  let specular = (D * G * F) / max(4.0 * NdotV * NdotL, 1e-5);
  let kD = (vec3<f32>(1.0) - F) * (1.0 - metallic);
  return (kD * albedo / PI + specular) * radiance * NdotL;
}

// 4-tap rotated hardware bilinear PCF with normal-offset slope bias (eliminates acne & Peter-Panning)
fn sampleShadowPCF4(shadowCoord: vec4<f32>, NdotL: f32) -> f32 {
  let proj = shadowCoord.xyz / max(shadowCoord.w, 1e-5);
  let uv = vec2<f32>(proj.x * 0.5 + 0.5, 0.5 - proj.y * 0.5);
  let inBounds =
      step(0.002, uv.x) * step(uv.x, 0.998)
    * step(0.002, uv.y) * step(uv.y, 0.998)
    * step(0.0, proj.z) * step(proj.z, 1.0);

  let clampedUV = clamp(uv, vec2<f32>(0.002), vec2<f32>(0.998));
  let bias = scene.dirLightColor.w * (0.7 + (1.0 - NdotL) * 2.2);
  let depth = clamp(proj.z - bias, 0.0, 1.0);
  let t = scene.skyZenith.w * 1.1;

  let s0 = textureSampleCompare(shadowMap, shadowSampler, clampedUV + vec2<f32>(-t, -t * 0.5), depth);
  let s1 = textureSampleCompare(shadowMap, shadowSampler, clampedUV + vec2<f32>( t,  t * 0.5), depth);
  let s2 = textureSampleCompare(shadowMap, shadowSampler, clampedUV + vec2<f32>(-t * 0.5,  t), depth);
  let s3 = textureSampleCompare(shadowMap, shadowSampler, clampedUV + vec2<f32>( t * 0.5, -t), depth);
  return mix(1.0, (s0 + s1 + s2 + s3) * 0.25, inBounds * scene.dirLightDir.w);
}

// Physically-based Linear HDR shading (PMREM Cubemap IBL + Split-Sum BRDF LUT + PCF Shadows + 32 Point Lights)
fn shadePBR_HDR(
  worldPos: vec3<f32>,
  N: vec3<f32>,
  shadowCoord: vec4<f32>,
  albedo: vec3<f32>,
  metallic: f32,
  roughness: f32,
  emissive: vec3<f32>,
  ao: f32,
  alpha: f32
) -> vec4<f32> {
  let V = normalize(scene.cameraPos.xyz - worldPos);
  let NdotV = max(dot(N, V), 0.001);
  let F0 = mix(vec3<f32>(0.04), albedo, metallic);

  // 1. Directional sun light + 4-tap hardware PCF shadows
  let Ldir = normalize(-scene.dirLightDir.xyz);
  let NdotL = max(dot(N, Ldir), 0.0);
  let shadow = sampleShadowPCF4(shadowCoord, NdotL);
  var Lo = evaluateBRDF(N, V, Ldir, scene.dirLightColor.rgb, albedo, metallic, roughness, F0) * shadow;

  // 2. Dynamic point lights (up to 32)
  let lightCount = u32(scene.hemiGround.w);
  for (var i = 0u; i < lightCount; i = i + 1u) {
    let pl = pointLights[i];
    let toLight = pl.posRange.xyz - worldPos;
    let distSq = dot(toLight, toLight);
    let maxR = pl.posRange.w;
    if (distSq < maxR * maxR) {
      let dist = sqrt(distSq);
      let L = toLight / max(dist, 1e-4);
      let ratio = clamp(1.0 - dist / maxR, 0.0, 1.0);
      let atten = (ratio * ratio) / (1.0 + distSq * 0.08);
      let rad = pl.colorInt.rgb * (pl.colorInt.w * atten);
      Lo = Lo + evaluateBRDF(N, V, L, rad, albedo, metallic, roughness, F0);
    }
  }

  // 3. True Split-Sum PMREM Cubemap IBL (Diffuse Irradiance + Prefiltered Specular + BRDF LUT)
  let F = fresnelSchlickRoughness(NdotV, F0, roughness);
  let kD = (vec3<f32>(1.0) - F) * (1.0 - metallic);
  let irradiance = textureSampleLevel(irradianceCubemap, iblSampler, N, 0.0).rgb;
  let diffuseIBL = irradiance * albedo;

  let R = reflect(-V, N);
  let prefilteredSpec = textureSampleLevel(envCubemap, iblSampler, R, roughness * MAX_IBL_LOD).rgb;
  let brdf = textureSampleLevel(brdfLut, iblSampler, vec2<f32>(NdotV, roughness), 0.0).rg;
  let specularIBL = prefilteredSpec * (F * brdf.x + brdf.y);

  let iblIntensity = scene.cameraPos.w;
  // Blend subtle hemisphere fill with true PMREM IBL
  let hemiFill = mix(scene.hemiGround.rgb, scene.hemiSky.rgb, N.y * 0.5 + 0.5) * (scene.hemiSky.w * 0.25);
  let ambient = ((kD * (diffuseIBL + hemiFill * albedo) + specularIBL) * iblIntensity) * ao;

  // Output linear HDR (ACES tone mapping + bloom happen in PostProcessor!)
  return vec4<f32>(ambient + Lo + emissive, alpha);
}
`;

/** Fast-path PBR variant for untextured batches (100k swarm): zero material texture fetches, zero TBN. */
export const PBR_UNTEXTURED_WGSL = /* wgsl */ `
${PBR_SHARED_FUNCTIONS}

struct VertexInFast {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
};

struct VertexOutFast {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) shadowCoord: vec4<f32>,
  @location(3) @interpolate(flat) materialId: u32,
};

@vertex
fn vs_main(in: VertexInFast, @builtin(instance_index) instIdx: u32) -> VertexOutFast {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let model = worldMatrices[slot];
  let instMeta = instanceMeta[slot];

  let worldPos4 = model * vec4<f32>(in.position, 1.0);
  let nMat = mat3x3<f32>(model[0].xyz, model[1].xyz, model[2].xyz);
  let worldN = normalize(nMat * in.normal);
  let shadowPos = vec4<f32>(worldPos4.xyz + worldN * 0.04, 1.0);

  var out: VertexOutFast;
  out.clipPos = scene.viewProj * worldPos4;
  out.worldPos = worldPos4.xyz;
  out.worldNormal = worldN;
  out.shadowCoord = scene.shadowViewProj * shadowPos;
  out.materialId = instMeta.y;
  return out;
}

@fragment
fn fs_main(in: VertexOutFast, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let mat = materials[in.materialId];
  let N = select(-normalize(in.worldNormal), normalize(in.worldNormal), isFront);
  return shadePBR_HDR(
    in.worldPos,
    N,
    in.shadowCoord,
    mat.baseColor.rgb,
    clamp(mat.pbrParams.x, 0.0, 1.0),
    clamp(mat.pbrParams.y, 0.04, 1.0),
    mat.emissive.rgb,
    mat.emissive.w,
    mat.baseColor.a
  );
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
  @location(6) shadowCoord: vec4<f32>,
  @location(7) @interpolate(flat) materialId: u32,
};

@fragment
fn fs_main(in: VertexOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let mat = materials[in.materialId];
  let texFlags = u32(mat.pbrParams.z);
  let occUV = select(in.uv0, in.uv1, mat.extra.y > 0.5);

  // Sample all 5 textures unconditionally (strictly uniform control flow)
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

  let alpha = mat.baseColor.a * select(1.0, bcSample.a, useBaseTex);
  let alphaMode = u32(mat.extra.w);
  if (alphaMode == 1u && alpha < mat.extra.x) {
    discard;
  }

  // baseColorTex & emissiveTex use rgba8unorm-srgb -> already decoded to exact linear on GPU!
  let albedo = mat.baseColor.rgb * select(vec3<f32>(1.0), bcSample.rgb, useBaseTex);
  let metallic = clamp(mat.pbrParams.x * select(1.0, mrSample.b, useMrTex), 0.0, 1.0);
  let roughness = clamp(mat.pbrParams.y * select(1.0, mrSample.g, useMrTex), 0.04, 1.0);
  let ao = mix(1.0, select(1.0, occSample.r, useOccTex), mat.emissive.w);
  let emissive = mat.emissive.rgb * select(vec3<f32>(1.0), emisSample.rgb, useEmisTex);

  let rawN = normalize(in.worldNormal);
  let Ngeom = select(-rawN, rawN, isFront);
  let T = normalize(in.worldTangent - Ngeom * dot(Ngeom, in.worldTangent));
  let B = cross(Ngeom, T) * in.tangentSign;
  let mapN = (nSample.xyz * 2.0 - vec3<f32>(1.0)) * vec3<f32>(mat.pbrParams.w, mat.pbrParams.w, 1.0);
  let perturbedN = normalize(T * mapN.x + B * mapN.y + Ngeom * mapN.z);
  let N = select(Ngeom, perturbedN, useNormTex);

  return shadePBR_HDR(
    in.worldPos,
    N,
    in.shadowCoord,
    albedo,
    metallic,
    roughness,
    emissive,
    ao,
    select(1.0, alpha, alphaMode == 2u)
  );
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
};

@vertex
fn vs_main(in: VertexIn, @builtin(instance_index) instIdx: u32) -> VertexOut {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let model = worldMatrices[slot];
  let instMeta = instanceMeta[slot];

  let worldPos4 = model * vec4<f32>(in.position, 1.0);
  let c0 = model[0].xyz;
  let c1 = model[1].xyz;
  let c2 = model[2].xyz;
  let invScale2 = vec3<f32>(
    1.0 / max(dot(c0, c0), 1e-6),
    1.0 / max(dot(c1, c1), 1e-6),
    1.0 / max(dot(c2, c2), 1e-6)
  );
  let normalMat = mat3x3<f32>(c0 * invScale2.x, c1 * invScale2.y, c2 * invScale2.z);
  let worldN = normalize(normalMat * in.normal);
  let shadowPos = vec4<f32>(worldPos4.xyz + worldN * 0.03, 1.0);

  var out: VertexOut;
  out.clipPos = scene.viewProj * worldPos4;
  out.worldPos = worldPos4.xyz;
  out.worldNormal = worldN;
  out.worldTangent = normalize((model * vec4<f32>(in.tangent.xyz, 0.0)).xyz);
  out.tangentSign = in.tangent.w;
  out.uv0 = in.uv0;
  out.uv1 = in.uv1;
  out.shadowCoord = scene.shadowViewProj * shadowPos;
  out.materialId = instMeta.y;
  return out;
}
`;

/** GPU 4-bone skeletal-skinned 5-texture glTF 2.0 PBR shader. */
export const PBR_SKINNED_WGSL = /* wgsl */ `
${PBR_SHARED_FUNCTIONS}
${SKIN_TYPES_WGSL}

@group(0) @binding(13) var<storage, read> skinVertices: array<SkinVertex>;
@group(0) @binding(14) var<storage, read> jointMatrices: array<mat4x4<f32>>;

${TEXTURED_FRAGMENT_BODY}

struct VertexIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv0: vec2<f32>,
  @location(3) uv1: vec2<f32>,
  @location(4) tangent: vec4<f32>,
};

@vertex
fn vs_main(
  in: VertexIn,
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32
) -> VertexOut {
  let slot = visibleInstances[drawBatch.x + instIdx];
  let model = worldMatrices[slot];
  let instMeta = instanceMeta[slot];
  let skinBase = instMeta.w;

  let localVert = vertIdx - drawBatch.z;
  let sv = skinVertices[drawBatch.y + localVert];
  let skinMat =
      jointMatrices[skinBase + sv.joints.x] * sv.weights.x
    + jointMatrices[skinBase + sv.joints.y] * sv.weights.y
    + jointMatrices[skinBase + sv.joints.z] * sv.weights.z
    + jointMatrices[skinBase + sv.joints.w] * sv.weights.w;

  let composed = model * skinMat;
  let worldPos4 = composed * vec4<f32>(in.position, 1.0);
  let c0 = composed[0].xyz;
  let c1 = composed[1].xyz;
  let c2 = composed[2].xyz;
  let invScale2 = vec3<f32>(
    1.0 / max(dot(c0, c0), 1e-6),
    1.0 / max(dot(c1, c1), 1e-6),
    1.0 / max(dot(c2, c2), 1e-6)
  );
  let normalMat = mat3x3<f32>(c0 * invScale2.x, c1 * invScale2.y, c2 * invScale2.z);
  let worldN = normalize(normalMat * in.normal);
  let shadowPos = vec4<f32>(worldPos4.xyz + worldN * 0.03, 1.0);

  var out: VertexOut;
  out.clipPos = scene.viewProj * worldPos4;
  out.worldPos = worldPos4.xyz;
  out.worldNormal = worldN;
  out.worldTangent = normalize((composed * vec4<f32>(in.tangent.xyz, 0.0)).xyz);
  out.tangentSign = in.tangent.w;
  out.uv0 = in.uv0;
  out.uv1 = in.uv1;
  out.shadowCoord = scene.shadowViewProj * shadowPos;
  out.materialId = instMeta.y;
  return out;
}
`;
