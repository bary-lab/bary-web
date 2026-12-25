/**
 * 100% GPU-Compute Driven Particle & Fluid/Vortex Engine (up to 1,000,000+ live 3D particles).
 * Zero CPU per-particle updates, zero per-frame CPU->GPU uploads, 1 single GPU draw call.
 */

const PARTICLE_COMPUTE_WGSL = /* wgsl */ `
struct Particle {
  posLife: vec4<f32>, // xyz: world position, w: hue/seed (0..1)
  velSize: vec4<f32>, // xyz: velocity, w: particle size
};

struct SimParams {
  timeDtCount: vec4<f32>,    // x: time, y: dt, z: count, w: floorY
  attractor: vec4<f32>,      // xyz: attractor target, w: attractStrength
  burst: vec4<f32>,          // xyz: burst center, w: burstImpulse
  tuning: vec4<f32>,         // x: gravity, y: curlStrength, z: drag, w: boundsRadius
};

@group(0) @binding(0) var<uniform> sim: SimParams;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;

fn hash11(p: f32) -> f32 {
  var x = fract(p * 0.1031);
  x = x * (x + 33.33);
  x = x * (x + x);
  return fract(x);
}

fn curlField(p: vec3<f32>, t: f32) -> vec3<f32> {
  let q = p * 0.14 + vec3<f32>(t * 0.35, -t * 0.22, t * 0.28);
  let cx = sin(q.y * 2.1 + cos(q.z * 1.7)) - cos(q.z * 1.9 + sin(q.x * 1.3));
  let cy = sin(q.z * 2.0 + cos(q.x * 1.8)) - cos(q.x * 2.2 + sin(q.y * 1.5));
  let cz = sin(q.x * 1.9 + cos(q.y * 2.1)) - cos(q.y * 1.7 + sin(q.z * 1.6));
  return vec3<f32>(cx, cy, cz);
}

@compute @workgroup_size(128)
fn cs_particles(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let total = u32(sim.timeDtCount.z);
  if (idx >= total) {
    return;
  }

  var p = particles[idx];
  let dt = clamp(sim.timeDtCount.y, 0.001, 0.033);
  let t = sim.timeDtCount.x;
  let floorY = sim.timeDtCount.w;

  var pos = p.posLife.xyz;
  var vel = p.velSize.xyz;

  // 1. 3D Curl-Noise turbulence + gentle gravity
  let curl = curlField(pos, t) * sim.tuning.y;
  vel = vel + (curl + vec3<f32>(0.0, sim.tuning.x, 0.0)) * dt;

  // 2. Interactive 3D orbital vortex attractor
  let toAttr = sim.attractor.xyz - pos;
  let dAttr = length(toAttr) + 0.35;
  let pullDir = toAttr / dAttr;
  let swirlDir = normalize(vec3<f32>(-toAttr.z, 0.18 * (sim.attractor.y - pos.y), toAttr.x) + vec3<f32>(1e-4, 0.0, 0.0));
  let pullForce = sim.attractor.w / (1.0 + dAttr * 0.14);
  vel = vel + (pullDir * pullForce + swirlDir * (pullForce * 0.85)) * dt;

  // 3. One-shot radial shockwave explosion
  if (sim.burst.w > 0.01) {
    let diff = pos - sim.burst.xyz;
    let d = length(diff) + 0.15;
    if (d < 24.0) {
      let fall = 1.0 - d / 24.0;
      vel = vel + (diff / d) * (sim.burst.w * fall * fall) + vec3<f32>(0.0, sim.burst.w * 0.25 * fall, 0.0);
    }
  }

  // 4. Damping & integration
  vel = vel * max(0.0, 1.0 - sim.tuning.z * dt);
  pos = pos + vel * dt;

  // 5. Floor bounce + arena containment
  if (pos.y < floorY) {
    pos.y = floorY;
    vel.y = abs(vel.y) * 0.58;
    vel.x = vel.x * 0.92;
    vel.z = vel.z * 0.92;
  }

  let maxR = sim.tuning.w;
  let r2 = pos.x * pos.x + pos.z * pos.z;
  if (r2 > maxR * maxR || pos.y > maxR * 1.4) {
    let fi = f32(idx);
    let ang = hash11(fi + t * 0.01) * 6.2831853;
    let rad = 2.0 + hash11(fi * 1.37) * (maxR * 0.55);
    pos = vec3<f32>(cos(ang) * rad, floorY + 2.0 + hash11(fi * 2.71) * 14.0, sin(ang) * rad);
    vel = vec3<f32>(-sin(ang) * 4.0, 1.0, cos(ang) * 4.0);
  }

  p.posLife = vec4<f32>(pos, p.posLife.w);
  p.velSize = vec4<f32>(vel, p.velSize.w);
  particles[idx] = p;
}
`;

const PARTICLE_RENDER_WGSL = /* wgsl */ `
struct Particle {
  posLife: vec4<f32>,
  velSize: vec4<f32>,
};

struct RenderUniforms {
  viewProj: mat4x4<f32>,
  camRight: vec4<f32>, // xyz: camera right, w: baseSize
  camUp: vec4<f32>,    // xyz: camera up, w: brightness
  params: vec4<f32>,   // x: exposure (for SDR), yzw: pad
};

@group(0) @binding(0) var<uniform> u: RenderUniforms;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localUV: vec2<f32>,
  @location(1) color: vec3<f32>,
};

@vertex
fn vs_particle(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32
) -> VSOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0,  1.0)
  );
  let corner = quad[vid];
  let p = particles[iid];
  let speed = length(p.velSize.xyz);
  let size = p.velSize.w * u.camRight.w * (0.75 + min(speed * 0.04, 0.8));

  let worldPos = p.posLife.xyz
    + u.camRight.xyz * (corner.x * size)
    + u.camUp.xyz * (corner.y * size);

  // Velocity-driven plasma/amber/cyan energy palette
  let h = p.posLife.w;
  let cool = vec3<f32>(0.14, 0.62, 1.0);
  let warm = vec3<f32>(1.0, 0.56, 0.14);
  let magenta = vec3<f32>(0.96, 0.24, 0.68);
  let baseCol = mix(mix(cool, warm, smoothstep(0.0, 0.65, h)), magenta, smoothstep(0.65, 1.0, h));
  let energy = 0.55 + min(speed * 0.11, 2.2);

  var out: VSOut;
  out.clipPos = u.viewProj * vec4<f32>(worldPos, 1.0);
  out.localUV = corner;
  out.color = baseCol * (energy * u.camUp.w);
  return out;
}

@fragment
fn fs_particle_hdr(in: VSOut) -> @location(0) vec4<f32> {
  let d2 = dot(in.localUV, in.localUV);
  if (d2 > 1.0) { discard; }
  let glow = pow(1.0 - d2, 2.2);
  return vec4<f32>(in.color * glow, glow);
}

@fragment
fn fs_particle_sdr(in: VSOut) -> @location(0) vec4<f32> {
  let d2 = dot(in.localUV, in.localUV);
  if (d2 > 1.0) { discard; }
  let glow = pow(1.0 - d2, 2.2);
  let c = in.color * glow * u.params.x;
  let mapped = c / (vec3<f32>(1.0) + c);
  return vec4<f32>(pow(mapped, vec3<f32>(1.0 / 2.2)), glow);
}
`;

export const PARTICLE_SHADER_SOURCES = {
  compute: PARTICLE_COMPUTE_WGSL,
  render: PARTICLE_RENDER_WGSL,
} as const;

export interface GPUParticleOptions {
  count: number;
  boundsRadius?: number;
  floorY?: number;
  gravity?: number;
  curlStrength?: number;
  attractStrength?: number;
  particleSize?: number;
  brightness?: number;
}

export class GPUParticleSystem {
  readonly count: number;
  attractor: [number, number, number] = [0, 5.5, 0];
  attractStrength: number;
  gravity: number;
  curlStrength: number;
  drag = 0.72;
  floorY: number;
  boundsRadius: number;
  particleSize: number;
  brightness: number;

  private pendingBurst: { pos: [number, number, number]; impulse: number } | null = null;
  private readonly particleBuffer: GPUBuffer;
  private readonly simUniformBuffer: GPUBuffer;
  private readonly renderUniformBuffer: GPUBuffer;
  private readonly simData = new Float32Array(16);
  private readonly renderData = new Float32Array(28);

  private readonly computePipeline: GPUComputePipeline;
  private readonly computeBG: GPUBindGroup;
  private readonly renderHdrPipeline: GPURenderPipeline;
  private readonly renderSdrPipeline: GPURenderPipeline;
  private readonly renderBG: GPUBindGroup;
  private disposed = false;

  constructor(
    private readonly device: GPUDevice,
    swapFormat: GPUTextureFormat,
    sampleCount: number,
    options: GPUParticleOptions,
  ) {
    this.count = Math.max(128, Math.floor(options.count));
    this.boundsRadius = options.boundsRadius ?? 28;
    this.floorY = options.floorY ?? 0.08;
    this.gravity = options.gravity ?? -3.8;
    this.curlStrength = options.curlStrength ?? 7.5;
    this.attractStrength = options.attractStrength ?? 14.0;
    this.particleSize = options.particleSize ?? 0.085;
    this.brightness = options.brightness ?? 1.25;

    // Initialize particles in a dramatic swirling 3D torus/galaxy cloud on GPU
    const init = new Float32Array(this.count * 8);
    for (let i = 0; i < this.count; i++) {
      const o = i * 8;
      const arm = i % 5;
      const t = (i / this.count);
      const radius = 2.2 + Math.pow(t, 0.72) * (this.boundsRadius * 0.72);
      const angle = arm * (Math.PI * 0.4) + t * 14.0 + Math.sin(i * 12.9898) * 0.5;
      const height = this.floorY + 1.5 + ((Math.sin(i * 78.233) * 0.5 + 0.5) * 14.0);

      init[o] = Math.cos(angle) * radius;
      init[o + 1] = height;
      init[o + 2] = Math.sin(angle) * radius;
      init[o + 3] = (arm / 5.0 + t * 0.35) % 1.0;

      init[o + 4] = -Math.sin(angle) * 5.2;
      init[o + 5] = (Math.cos(i * 3.17) * 2.0);
      init[o + 6] = Math.cos(angle) * 5.2;
      init[o + 7] = 0.65 + (i % 7) * 0.12;
    }

    this.particleBuffer = device.createBuffer({
      size: init.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.particleBuffer, 0, init);

    this.simUniformBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.renderUniformBuffer = device.createBuffer({
      size: 28 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const computeLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const compMod = device.createShaderModule({ code: PARTICLE_COMPUTE_WGSL });
    this.computePipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [computeLayout] }),
      compute: { module: compMod, entryPoint: 'cs_particles' },
    });
    this.computeBG = device.createBindGroup({
      layout: computeLayout,
      entries: [
        { binding: 0, resource: { buffer: this.simUniformBuffer } },
        { binding: 1, resource: { buffer: this.particleBuffer } },
      ],
    });

    const renderLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const renMod = device.createShaderModule({ code: PARTICLE_RENDER_WGSL });
    const additiveBlend: GPUBlendState = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    };
    const makePipe = (format: GPUTextureFormat, entry: string) =>
      device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [renderLayout] }),
        vertex: { module: renMod, entryPoint: 'vs_particle' },
        fragment: { module: renMod, entryPoint: entry, targets: [{ format, blend: additiveBlend }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
        multisample: { count: sampleCount },
      });

    this.renderHdrPipeline = makePipe('rgba16float', 'fs_particle_hdr');
    this.renderSdrPipeline = makePipe(swapFormat, 'fs_particle_sdr');
    this.renderBG = device.createBindGroup({
      layout: renderLayout,
      entries: [
        { binding: 0, resource: { buffer: this.renderUniformBuffer } },
        { binding: 1, resource: { buffer: this.particleBuffer } },
      ],
    });
  }

  triggerBurst(pos: [number, number, number], impulse = 28): void {
    this.pendingBurst = { pos: [...pos], impulse };
  }

  encodeCompute(encoder: GPUCommandEncoder, timeSec: number, dtSec: number): void {
    if (this.disposed) return;
    this.simData[0] = timeSec;
    this.simData[1] = dtSec > 0 ? dtSec : 0.016;
    this.simData[2] = this.count;
    this.simData[3] = this.floorY;
    this.simData[4] = this.attractor[0];
    this.simData[5] = this.attractor[1];
    this.simData[6] = this.attractor[2];
    this.simData[7] = this.attractStrength;
    if (this.pendingBurst) {
      this.simData[8] = this.pendingBurst.pos[0];
      this.simData[9] = this.pendingBurst.pos[1];
      this.simData[10] = this.pendingBurst.pos[2];
      this.simData[11] = this.pendingBurst.impulse;
      this.pendingBurst = null;
    } else {
      this.simData[11] = 0;
    }
    this.simData[12] = this.gravity;
    this.simData[13] = this.curlStrength;
    this.simData[14] = this.drag;
    this.simData[15] = this.boundsRadius;

    this.device.queue.writeBuffer(this.simUniformBuffer, 0, this.simData);

    const pass = encoder.beginComputePass();
    pass.setPipeline(this.computePipeline);
    pass.setBindGroup(0, this.computeBG);
    pass.dispatchWorkgroups(Math.ceil(this.count / 128));
    pass.end();
  }

  encodeRender(
    pass: GPURenderPassEncoder,
    viewMatrix: Float32Array,
    viewProjMatrix: Float32Array,
    exposure: number,
    hdr: boolean,
  ): void {
    if (this.disposed) return;
    this.renderData.set(viewProjMatrix, 0);
    // Extract camera Right (row 0) and Up (row 1) from column-major viewMatrix
    this.renderData[16] = viewMatrix[0];
    this.renderData[17] = viewMatrix[4];
    this.renderData[18] = viewMatrix[8];
    this.renderData[19] = this.particleSize;
    this.renderData[20] = viewMatrix[1];
    this.renderData[21] = viewMatrix[5];
    this.renderData[22] = viewMatrix[9];
    this.renderData[23] = this.brightness;
    this.renderData[24] = exposure;
    this.device.queue.writeBuffer(this.renderUniformBuffer, 0, this.renderData);

    pass.setPipeline(hdr ? this.renderHdrPipeline : this.renderSdrPipeline);
    pass.setBindGroup(0, this.renderBG);
    pass.draw(6, this.count);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.particleBuffer.destroy();
    this.simUniformBuffer.destroy();
    this.renderUniformBuffer.destroy();
  }
}
