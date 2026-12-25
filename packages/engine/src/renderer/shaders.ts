/**
 * WGSL Shaders for Ferrum 1.0 WebGPU GPU-Driven PBR Renderer:
 * 1. CULL_WGSL:             Parallel 6-plane frustum culling + atomic indirect compaction
 * 2. SHADOW_WGSL:           Directional depth-only shadow map pass
 * 3. SKY_WGSL:              Full-screen procedural studio gradient + sun halo backdrop
 * 4. PBR_UNTEXTURED_WGSL:   Specialized fast-path PBR shader (zero texture fetches, zero TBN)
 * 5. PBR_TEXTURED_WGSL:     Full PBR shader with albedo, normal map & metallicRoughness textures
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
  for (var i = 0u; i < 6u; i = i + 1u) {
    let p = cull.planes[i];
    if (dot(p.xyz, sphere.xyz) + p.w < -radius) {
      return;
    }
  }

  let localIdx = atomicAdd(&indirectArgs[batchId].instanceCount, 1u);
  let outIdx = batchOffsets[batchId] + localIdx;
  visibleInstances[outIdx] = slot;
}
`;

export const SHADOW_WGSL = /* wgsl */ `
struct SceneUniforms {
  viewProj: mat4x4<f32>,
  shadowViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  dirLightDir: vec4<f32>,
  dirLightColor: vec4<f32>,
  hemiSky: vec4<f32>,
  hemiGround: vec4<f32>,
  skyHorizon: vec4<f32>,
  skyZenith: vec4<f32>,
  invViewProj: mat4x4<f32>,
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var<storage, read> worldMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> visibleInstances: array<u32>;
@group(0) @binding(3) var<uniform> drawBatch: vec4<u32>;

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

export const SKY_WGSL = /* wgsl */ `
struct SceneUniforms {
  viewProj: mat4x4<f32>,
  shadowViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  dirLightDir: vec4<f32>,
  dirLightColor: vec4<f32>,
  hemiSky: vec4<f32>,
  hemiGround: vec4<f32>,
  skyHorizon: vec4<f32>,
  skyZenith: vec4<f32>,
  invViewProj: mat4x4<f32>,
};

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

fn acesToneMap(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs_sky(in: SkyOut) -> @location(0) vec4<f32> {
  let clipFar = scene.invViewProj * vec4<f32>(in.ndc, 1.0, 1.0);
  let worldFar = clipFar.xyz / max(abs(clipFar.w), 1e-5);
  let dir = normalize(worldFar - scene.cameraPos.xyz);

  let upFactor = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  let horizonCurve = pow(1.0 - abs(dir.y), 4.0);
  let baseSky = mix(scene.hemiGround.rgb * 0.55, scene.skyZenith.rgb, smoothstep(0.32, 0.95, upFactor));
  var color = mix(baseSky, scene.skyHorizon.rgb, horizonCurve * 0.52);

  let sunDir = normalize(-scene.dirLightDir.xyz);
  let sunAmt = max(dot(dir, sunDir), 0.0);
  color = color + scene.dirLightColor.rgb * (pow(sunAmt, 96.0) * 0.18 + pow(sunAmt, 12.0) * 0.04);

  let mapped = acesToneMap(color * scene.cameraPos.w);
  return vec4<f32>(pow(mapped, vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

const PBR_SHARED_FUNCTIONS = /* wgsl */ `
const PI: f32 = 3.14159265359;

struct SceneUniforms {
  viewProj: mat4x4<f32>,
  shadowViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  dirLightDir: vec4<f32>,
  dirLightColor: vec4<f32>,
  hemiSky: vec4<f32>,
  hemiGround: vec4<f32>,
  skyHorizon: vec4<f32>,
  skyZenith: vec4<f32>,
  invViewProj: mat4x4<f32>,
};

struct MaterialGPU {
  baseColor: vec4<f32>,
  pbrParams: vec4<f32>, // x: metallic, y: roughness, z: texFlags, w: normalScale
  emissive: vec4<f32>,  // rgb: emissive, w: aoStrength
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

// 4-tap rotated hardware bilinear PCF (16 effective depth comparisons, 2.25x faster than 3x3)
fn sampleShadowPCF4(shadowCoord: vec4<f32>, NdotL: f32) -> f32 {
  let proj = shadowCoord.xyz / max(shadowCoord.w, 1e-5);
  let uv = vec2<f32>(proj.x * 0.5 + 0.5, 0.5 - proj.y * 0.5);
  let inBounds =
      step(0.002, uv.x) * step(uv.x, 0.998)
    * step(0.002, uv.y) * step(uv.y, 0.998)
    * step(0.0, proj.z) * step(proj.z, 1.0);

  let clampedUV = clamp(uv, vec2<f32>(0.002), vec2<f32>(0.998));
  let bias = scene.dirLightColor.w * (1.0 + (1.0 - NdotL) * 2.0);
  let depth = clamp(proj.z - bias, 0.0, 1.0);
  let t = scene.skyZenith.w * 0.95;

  let s0 = textureSampleCompare(shadowMap, shadowSampler, clampedUV + vec2<f32>(-t, -t * 0.5), depth);
  let s1 = textureSampleCompare(shadowMap, shadowSampler, clampedUV + vec2<f32>( t,  t * 0.5), depth);
  let s2 = textureSampleCompare(shadowMap, shadowSampler, clampedUV + vec2<f32>(-t * 0.5,  t), depth);
  let s3 = textureSampleCompare(shadowMap, shadowSampler, clampedUV + vec2<f32>( t * 0.5, -t), depth);
  return mix(1.0, (s0 + s1 + s2 + s3) * 0.25, inBounds * scene.dirLightDir.w);
}

fn acesToneMap(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn shadePBR(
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
  let F0 = mix(vec3<f32>(0.04), albedo, metallic);

  let Ldir = normalize(-scene.dirLightDir.xyz);
  let NdotL = max(dot(N, Ldir), 0.0);
  let shadow = sampleShadowPCF4(shadowCoord, NdotL);
  var Lo = evaluateBRDF(N, V, Ldir, scene.dirLightColor.rgb, albedo, metallic, roughness, F0) * shadow;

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

  let hemiMix = N.y * 0.5 + 0.5;
  let envDiffuse = mix(scene.hemiGround.rgb, scene.hemiSky.rgb, hemiMix) * scene.hemiSky.w;
  let R = reflect(-V, N);
  let envSpecColor = mix(
    scene.hemiGround.rgb,
    mix(scene.skyHorizon.rgb, scene.skyZenith.rgb, clamp(R.y * 0.5 + 0.5, 0.0, 1.0)),
    smoothstep(-0.2, 0.6, R.y)
  );
  let Fenv = fresnelSchlick(max(dot(N, V), 0.0), F0);
  let kDenv = (vec3<f32>(1.0) - Fenv) * (1.0 - metallic);
  let specFade = (1.0 - roughness * 0.72) * scene.hemiSky.w * 1.15;
  let ambient = (kDenv * albedo * envDiffuse + Fenv * envSpecColor * specFade) * ao;

  let color = ambient + Lo + emissive;
  let mapped = acesToneMap(color * scene.cameraPos.w);
  return vec4<f32>(pow(mapped, vec3<f32>(1.0 / 2.2)), alpha);
}
`;

/** Fast-path PBR variant for untextured batches: zero texture samples, zero TBN overhead. */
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

  var out: VertexOutFast;
  out.clipPos = scene.viewProj * worldPos4;
  out.worldPos = worldPos4.xyz;
  out.worldNormal = normalize(nMat * in.normal);
  out.shadowCoord = scene.shadowViewProj * worldPos4;
  out.materialId = instMeta.y;
  return out;
}

@fragment
fn fs_main(in: VertexOutFast) -> @location(0) vec4<f32> {
  let mat = materials[in.materialId];
  return shadePBR(
    in.worldPos,
    normalize(in.worldNormal),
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

/** Full textured PBR variant for GLB and custom textured materials. */
export const PBR_WGSL = /* wgsl */ `
${PBR_SHARED_FUNCTIONS}

@group(1) @binding(0) var baseColorTex: texture_2d<f32>;
@group(1) @binding(1) var normalTex: texture_2d<f32>;
@group(1) @binding(2) var metallicRoughnessTex: texture_2d<f32>;
@group(1) @binding(3) var linearSampler: sampler;

struct VertexIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) tangent: vec4<f32>,
};

struct VertexOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) worldTangent: vec3<f32>,
  @location(3) tangentSign: f32,
  @location(4) uv: vec2<f32>,
  @location(5) shadowCoord: vec4<f32>,
  @location(6) @interpolate(flat) materialId: u32,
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

  var out: VertexOut;
  out.clipPos = scene.viewProj * worldPos4;
  out.worldPos = worldPos4.xyz;
  out.worldNormal = normalize(normalMat * in.normal);
  out.worldTangent = normalize((model * vec4<f32>(in.tangent.xyz, 0.0)).xyz);
  out.tangentSign = in.tangent.w;
  out.uv = in.uv;
  out.shadowCoord = scene.shadowViewProj * worldPos4;
  out.materialId = instMeta.y;
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  let mat = materials[in.materialId];
  let texFlags = u32(mat.pbrParams.z);

  let bcSample = textureSample(baseColorTex, linearSampler, in.uv);
  let nSample = textureSample(normalTex, linearSampler, in.uv);
  let mrSample = textureSample(metallicRoughnessTex, linearSampler, in.uv);

  let useBaseTex = (texFlags & 1u) != 0u;
  let useNormTex = (texFlags & 2u) != 0u;
  let useMrTex   = (texFlags & 4u) != 0u;

  let sampledAlbedo = pow(bcSample.rgb, vec3<f32>(2.2));
  let albedo = mat.baseColor.rgb * select(vec3<f32>(1.0), sampledAlbedo, useBaseTex);
  let metallic = clamp(mat.pbrParams.x * select(1.0, mrSample.b, useMrTex), 0.0, 1.0);
  let roughness = clamp(mat.pbrParams.y * select(1.0, mrSample.g, useMrTex), 0.04, 1.0);

  let Ngeom = normalize(in.worldNormal);
  let T = normalize(in.worldTangent - Ngeom * dot(Ngeom, in.worldTangent));
  let B = cross(Ngeom, T) * in.tangentSign;
  let mapN = (nSample.xyz * 2.0 - vec3<f32>(1.0)) * vec3<f32>(mat.pbrParams.w, mat.pbrParams.w, 1.0);
  let perturbedN = normalize(T * mapN.x + B * mapN.y + Ngeom * mapN.z);
  let N = select(Ngeom, perturbedN, useNormTex);

  return shadePBR(
    in.worldPos,
    N,
    in.shadowCoord,
    albedo,
    metallic,
    roughness,
    mat.emissive.rgb,
    mat.emissive.w,
    mat.baseColor.a
  );
}
`;
