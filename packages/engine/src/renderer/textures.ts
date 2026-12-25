export interface TextureGroupBinding {
  id: number;
  bindGroup: GPUBindGroup;
  textures: GPUTexture[];
}

export class TextureManager {
  readonly sampler: GPUSampler;
  readonly whiteTexture: GPUTexture;
  readonly flatNormalTexture: GPUTexture;
  readonly groups: TextureGroupBinding[] = [];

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
      maxAnisotropy: 4,
    });

    this.whiteTexture = this.createSolidTexture([255, 255, 255, 255]);
    this.flatNormalTexture = this.createSolidTexture([128, 128, 255, 255]);

    // Group 0: default untextured PBR bind group shared by all untextured materials
    const defaultBG = device.createBindGroup({
      layout: groupLayout,
      entries: [
        { binding: 0, resource: this.whiteTexture.createView() },
        { binding: 1, resource: this.flatNormalTexture.createView() },
        { binding: 2, resource: this.whiteTexture.createView() },
        { binding: 3, resource: this.sampler },
      ],
    });
    this.groups.push({ id: 0, bindGroup: defaultBG, textures: [] });
  }

  private createSolidTexture(rgba: [number, number, number, number]): GPUTexture {
    const tex = this.device.createTexture({
      size: [1, 1, 1],
      format: 'rgba8unorm',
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

  async createTextureFromBytes(bytes: Uint8Array<ArrayBuffer>, mimeType: string): Promise<GPUTexture> {
    const blob = new Blob([bytes], { type: mimeType || 'image/png' });
    const bitmap = await createImageBitmap(blob);
    try {
      const tex = this.device.createTexture({
        size: [bitmap.width, bitmap.height, 1],
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.device.queue.copyExternalImageToTexture(
        { source: bitmap },
        { texture: tex },
        [bitmap.width, bitmap.height],
      );
      return tex;
    } finally {
      bitmap.close();
    }
  }

  registerTextureGroup(textures: {
    baseColor?: GPUTexture;
    normal?: GPUTexture;
    metallicRoughness?: GPUTexture;
  }): number {
    const id = this.groups.length;
    const owned: GPUTexture[] = [];
    if (textures.baseColor) owned.push(textures.baseColor);
    if (textures.normal) owned.push(textures.normal);
    if (textures.metallicRoughness) owned.push(textures.metallicRoughness);

    const bindGroup = this.device.createBindGroup({
      layout: this.groupLayout,
      entries: [
        { binding: 0, resource: (textures.baseColor ?? this.whiteTexture).createView() },
        { binding: 1, resource: (textures.normal ?? this.flatNormalTexture).createView() },
        { binding: 2, resource: (textures.metallicRoughness ?? this.whiteTexture).createView() },
        { binding: 3, resource: this.sampler },
      ],
    });
    this.groups.push({ id, bindGroup, textures: owned });
    return id;
  }

  dispose(): void {
    const seen = new Set<GPUTexture>();
    for (const g of this.groups) {
      for (const t of g.textures) {
        if (!seen.has(t)) {
          seen.add(t);
          t.destroy();
        }
      }
    }
    this.whiteTexture.destroy();
    this.flatNormalTexture.destroy();
  }
}
