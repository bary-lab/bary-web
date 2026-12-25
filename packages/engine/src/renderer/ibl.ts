/**
 * GPU Precomputed Physically-Based Image-Based Lighting (IBL):
 * 1. Split-Sum GGX BRDF Integration LUT (128x128 rgba16float)
 * 2. Prefiltered Studio/Sunlit Room Environment Cubemap (128x128x6, 6 roughness mips)
 * 3. Cosine-Convolved Diffuse Irradiance Cubemap (32x32x6)
 * Computed once on GPU in ~3ms with zero external HDR asset downloads.
 */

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
  pad: f32,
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

// Rich procedural sunlit architectural studio environment (softboxes + warm sun + cool sky + bounce)
fn sampleStudioEnv(dir: vec3<f32>) -> vec3<f32> {
  let y = dir.y;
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
      accum = accum + sampleStudioEnv(sampleDir);
    }
    return vec4<f32>(accum / f32(SAMPLES), 1.0);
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
      prefiltered = prefiltered + sampleStudioEnv(L) * NdotL;
      totalWeight = totalWeight + NdotL;
    }
  }
  return vec4<f32>(prefiltered / max(totalWeight, 1e-4), 1.0);
}
`;

export const IBL_SHADER_SOURCES = {
  brdfLut: BRDF_LUT_WGSL,
  envPrefilter: ENV_PREFILTER_WGSL,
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
  private disposed = false;

  constructor(device: GPUDevice) {
    const envSize = 128;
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

    // 1. Render BRDF LUT
    const brdfMod = device.createShaderModule({ code: BRDF_LUT_WGSL });
    const brdfPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: brdfMod, entryPoint: 'vs_main' },
      fragment: { module: brdfMod, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    // 2. Render Prefiltered Env Cubemap (6 faces x 6 mips) + Irradiance (6 faces)
    const envMod = device.createShaderModule({ code: ENV_PREFILTER_WGSL });
    const envLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } }],
    });
    const envPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [envLayout] }),
      vertex: { module: envMod, entryPoint: 'vs_main' },
      fragment: { module: envMod, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    const totalSlots = this.mipCount * 6 + 6;
    const uniformBuf = device.createBuffer({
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
        slot++;
      }
    }
    for (let face = 0; face < 6; face++) {
      const base = slot * 64;
      u32View[base] = face;
      u32View[base + 1] = 1; // diffuse irradiance
      f32View[base + 2] = 1.0;
      slot++;
    }
    device.queue.writeBuffer(uniformBuf, 0, uArr);

    const envBG = device.createBindGroup({
      layout: envLayout,
      entries: [{ binding: 0, resource: { buffer: uniformBuf, offset: 0, size: 16 } }],
    });

    const enc = device.createCommandEncoder();

    // BRDF pass
    const bPass = enc.beginRenderPass({
      colorAttachments: [{ view: this.brdfLutView, loadOp: 'clear', storeOp: 'store' }],
    });
    bPass.setPipeline(brdfPipe);
    bPass.draw(3);
    bPass.end();

    // Prefiltered specular mips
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
        pass.setPipeline(envPipe);
        pass.setBindGroup(0, envBG, [curSlot * 256]);
        pass.draw(3);
        pass.end();
        curSlot++;
      }
    }

    // Diffuse irradiance faces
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
      pass.setPipeline(envPipe);
      pass.setBindGroup(0, envBG, [curSlot * 256]);
      pass.draw(3);
      pass.end();
      curSlot++;
    }

    device.queue.submit([enc.finish()]);
    uniformBuf.destroy();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.envCubemap.destroy();
    this.irradianceCubemap.destroy();
    this.brdfLut.destroy();
  }
}
