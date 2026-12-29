const MIPMAP_WGSL = /* wgsl */ `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_mip(@builtin(vertex_index) vid: u32) -> VSOut {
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

@fragment
fn fs_mip(in: VSOut) -> @location(0) vec4<f32> {
  return textureSample(srcTex, srcSampler, in.uv);
}
`;

export type PBRTextureSemantic =
  | 'baseColor'
  | 'albedo'
  | 'emissive'
  | 'normal'
  | 'metallicRoughness'
  | 'occlusion'
  | 'data';

/**
 * Strict glTF 2.0 / WebGPU color space policy:
 * - Color textures (`baseColor`, `albedo`, `emissive`) MUST use hardware sRGB decode (`rgba8unorm-srgb`).
 * - Linear data textures (`normal`, `metallicRoughness`, `occlusion`, `data`) MUST use linear (`rgba8unorm`).
 */
export function resolveTextureFormatForSemantic(semantic: PBRTextureSemantic): GPUTextureFormat {
  switch (semantic) {
    case 'baseColor':
    case 'albedo':
    case 'emissive':
      return 'rgba8unorm-srgb';
    case 'normal':
    case 'metallicRoughness':
    case 'occlusion':
    case 'data':
      return 'rgba8unorm';
  }
}

export function isSrgbTextureSemantic(semantic: PBRTextureSemantic): boolean {
  return resolveTextureFormatForSemantic(semantic) === 'rgba8unorm-srgb';
}

export interface TextureGroupBinding {
  id: number;
  bindGroup: GPUBindGroup;
  textures: GPUTexture[];
}

export class TextureManager {
  readonly sampler: GPUSampler;
  readonly whiteTexture: GPUTexture;
  readonly flatNormalTexture: GPUTexture;
  readonly blackTexture: GPUTexture;
  readonly groups: TextureGroupBinding[] = [];

  private readonly mipSampler: GPUSampler;
  private readonly mipLayout: GPUBindGroupLayout;
  private readonly mipPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private readonly mipModule: GPUShaderModule;
  private readonly ownedTextures = new Set<GPUTexture>();
  private disposed = false;

  constructor(
    private readonly device: GPUDevice,
    private readonly groupLayout: GPUBindGroupLayout,
  ) {
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      maxAnisotropy: 8,
    });

    this.mipSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.mipModule = device.createShaderModule({ code: MIPMAP_WGSL });
    this.mipLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    this.whiteTexture = this.createSolidTexture([255, 255, 255, 255], 'rgba8unorm');
    this.flatNormalTexture = this.createSolidTexture([128, 128, 255, 255], 'rgba8unorm');
    this.blackTexture = this.createSolidTexture([0, 0, 0, 255], 'rgba8unorm');

    // Group 0: default untextured bind group
    const defaultBG = device.createBindGroup({
      layout: groupLayout,
      entries: [
        { binding: 0, resource: this.whiteTexture.createView() },
        { binding: 1, resource: this.flatNormalTexture.createView() },
        { binding: 2, resource: this.whiteTexture.createView() },
        { binding: 3, resource: this.whiteTexture.createView() },
        { binding: 4, resource: this.blackTexture.createView() },
        { binding: 5, resource: this.sampler },
      ],
    });
    this.groups.push({ id: 0, bindGroup: defaultBG, textures: [] });
  }

  private getMipPipeline(format: GPUTextureFormat): GPURenderPipeline {
    let pipe = this.mipPipelines.get(format);
    if (!pipe) {
      pipe = this.device.createRenderPipeline({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.mipLayout] }),
        vertex: { module: this.mipModule, entryPoint: 'vs_mip' },
        fragment: { module: this.mipModule, entryPoint: 'fs_mip', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
      this.mipPipelines.set(format, pipe);
    }
    return pipe;
  }

  private createSolidTexture(rgba: [number, number, number, number], format: GPUTextureFormat): GPUTexture {
    const tex = this.device.createTexture({
      size: [1, 1, 1],
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: tex },
      new Uint8Array(rgba),
      { bytesPerRow: 4 },
      { width: 1, height: 1, depthOrArrayLayers: 1 },
    );
    return tex;
  }

  private resolveFormat(srgbOrSemantic: boolean | PBRTextureSemantic): GPUTextureFormat {
    return typeof srgbOrSemantic === 'string'
      ? resolveTextureFormatForSemantic(srgbOrSemantic)
      : srgbOrSemantic
        ? 'rgba8unorm-srgb'
        : 'rgba8unorm';
  }

  private generateMipmaps(tex: GPUTexture, format: GPUTextureFormat, mipLevelCount: number): void {
    if (mipLevelCount <= 1) return;
    const pipe = this.getMipPipeline(format);
    const enc = this.device.createCommandEncoder();
    for (let level = 1; level < mipLevelCount; level++) {
      const bg = this.device.createBindGroup({
        layout: this.mipLayout,
        entries: [
          { binding: 0, resource: tex.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) },
          { binding: 1, resource: this.mipSampler },
        ],
      });
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: tex.createView({ baseMipLevel: level, mipLevelCount: 1 }),
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bg);
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([enc.finish()]);
  }

  /**
   * Uploads raw procedural RGBA8 (or RGB8, auto-expanded to opaque RGBA8) pixel data to a GPU texture
   * with a full mipmap chain and strict semantic sRGB/linear format selection.
   */
  createTextureFromData(
    data: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    srgbOrSemantic: boolean | PBRTextureSemantic = false,
  ): GPUTexture {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const pixelCount = w * h;
    let rgba: Uint8Array;
    if (data.byteLength >= pixelCount * 4) {
      rgba = new Uint8Array(data.buffer, data.byteOffset, pixelCount * 4);
    } else if (data.byteLength >= pixelCount * 3) {
      rgba = new Uint8Array(pixelCount * 4);
      for (let i = 0; i < pixelCount; i++) {
        rgba[i * 4] = data[i * 3];
        rgba[i * 4 + 1] = data[i * 3 + 1];
        rgba[i * 4 + 2] = data[i * 3 + 2];
        rgba[i * 4 + 3] = 255;
      }
    } else {
      throw new Error(
        `createTextureFromData expected at least ${pixelCount * 3} bytes for ${w}x${h}, got ${data.byteLength}`,
      );
    }

    const format = this.resolveFormat(srgbOrSemantic);
    const mipLevelCount = Math.floor(Math.log2(Math.max(w, h))) + 1;
    const tex = this.device.createTexture({
      size: [w, h, 1],
      mipLevelCount,
      format,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.writeTexture(
      { texture: tex, mipLevel: 0 },
      rgba as Uint8Array<ArrayBuffer>,
      { bytesPerRow: w * 4, rowsPerImage: h },
      { width: w, height: h, depthOrArrayLayers: 1 },
    );
    this.generateMipmaps(tex, format, mipLevelCount);
    this.ownedTextures.add(tex);
    return tex;
  }

  /**
   * Uploads an `ImageBitmap`, `HTMLCanvasElement`, `OffscreenCanvas`, `HTMLImageElement`, or `ImageData`
   * directly to a GPU texture with full mipmap generation.
   */
  createTextureFromSource(
    source: ImageBitmap | HTMLCanvasElement | OffscreenCanvas | HTMLImageElement | ImageData,
    srgbOrSemantic: boolean | PBRTextureSemantic = true,
  ): GPUTexture {
    if ('data' in source && source.data instanceof Uint8ClampedArray) {
      return this.createTextureFromData(source.data, source.width, source.height, srgbOrSemantic);
    }
    const imgSource = source as ImageBitmap | HTMLCanvasElement | OffscreenCanvas | HTMLImageElement;
    const w = Math.max(
      1,
      Math.floor(
        ('naturalWidth' in imgSource && imgSource.naturalWidth > 0 ? imgSource.naturalWidth : imgSource.width) || 1,
      ),
    );
    const h = Math.max(
      1,
      Math.floor(
        ('naturalHeight' in imgSource && imgSource.naturalHeight > 0 ? imgSource.naturalHeight : imgSource.height) || 1,
      ),
    );
    const format = this.resolveFormat(srgbOrSemantic);
    const mipLevelCount = Math.floor(Math.log2(Math.max(w, h))) + 1;
    const tex = this.device.createTexture({
      size: [w, h, 1],
      mipLevelCount,
      format,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture(
      { source: imgSource as GPUCopyExternalImageSource },
      { texture: tex, mipLevel: 0 },
      [w, h],
    );
    this.generateMipmaps(tex, format, mipLevelCount);
    this.ownedTextures.add(tex);
    return tex;
  }

  /**
   * Decodes PNG/JPEG/WebP bytes with strict semantic color-space enforcement:
   * `'baseColor' | 'albedo' | 'emissive'` -> `rgba8unorm-srgb`,
   * `'normal' | 'metallicRoughness' | 'occlusion' | 'data'` -> `rgba8unorm`.
   */
  async createTextureForSemantic(
    bytes: Uint8Array<ArrayBuffer>,
    mimeType: string,
    semantic: PBRTextureSemantic,
  ): Promise<GPUTexture> {
    return this.createTextureFromBytes(bytes, mimeType, isSrgbTextureSemantic(semantic));
  }

  /**
   * Decodes PNG/JPEG/WebP bytes via `createImageBitmap`, uploads to GPU with full mipmap chain.
   * Accepts either a boolean `srgb` flag or an explicit `PBRTextureSemantic`.
   */
  async createTextureFromBytes(
    bytes: Uint8Array<ArrayBuffer>,
    mimeType: string,
    srgbOrSemantic: boolean | PBRTextureSemantic = false,
  ): Promise<GPUTexture> {
    const format = this.resolveFormat(srgbOrSemantic);
    const blob = new Blob([bytes], { type: mimeType || 'image/png' });
    const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
    try {
      const w = bitmap.width;
      const h = bitmap.height;
      const mipLevelCount = Math.floor(Math.log2(Math.max(w, h))) + 1;
      const tex = this.device.createTexture({
        size: [w, h, 1],
        mipLevelCount,
        format,
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.device.queue.copyExternalImageToTexture(
        { source: bitmap },
        { texture: tex, mipLevel: 0 },
        [w, h],
      );
      this.generateMipmaps(tex, format, mipLevelCount);
      this.ownedTextures.add(tex);
      return tex;
    } finally {
      bitmap.close();
    }
  }

  registerTextureGroup(textures: {
    baseColor?: GPUTexture;
    normal?: GPUTexture;
    metallicRoughness?: GPUTexture;
    occlusion?: GPUTexture;
    emissive?: GPUTexture;
  }): number {
    const id = this.groups.length;
    const refs: GPUTexture[] = [];
    if (textures.baseColor) refs.push(textures.baseColor);
    if (textures.normal) refs.push(textures.normal);
    if (textures.metallicRoughness) refs.push(textures.metallicRoughness);
    if (textures.occlusion) refs.push(textures.occlusion);
    if (textures.emissive) refs.push(textures.emissive);

    const bindGroup = this.device.createBindGroup({
      layout: this.groupLayout,
      entries: [
        { binding: 0, resource: (textures.baseColor ?? this.whiteTexture).createView() },
        { binding: 1, resource: (textures.normal ?? this.flatNormalTexture).createView() },
        { binding: 2, resource: (textures.metallicRoughness ?? this.whiteTexture).createView() },
        { binding: 3, resource: (textures.occlusion ?? this.whiteTexture).createView() },
        { binding: 4, resource: (textures.emissive ?? this.blackTexture).createView() },
        { binding: 5, resource: this.sampler },
      ],
    });
    this.groups.push({ id, bindGroup, textures: refs });
    return id;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.ownedTextures) {
      t.destroy();
    }
    this.ownedTextures.clear();
    this.groups.length = 0;
    this.whiteTexture.destroy();
    this.flatNormalTexture.destroy();
    this.blackTexture.destroy();
  }
}
