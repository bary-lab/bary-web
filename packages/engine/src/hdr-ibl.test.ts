import { describe, expect, it, vi } from 'vitest';
import {
  BaryAssetError,
  IBLResources,
  IBL_SHADER_SOURCES,
  downsampleHdrToMaxDimension,
  encodeRadianceHDR,
  float32ToFloat16,
  packRgbaFloat32ToFloat16,
  parseRadianceHDR,
  proceduralIBLPresetToId,
} from './index.js';

function createMockGpuDevice(maxDim = 8192) {
  const destroyedTextures: unknown[] = [];
  const destroyedBuffers: unknown[] = [];
  const writtenTextures: Array<{ width: number; height: number; bytesPerRow: number }> = [];
  let renderPasses = 0;
  let submissions = 0;

  // Provide WebGPU enum globals if running under Node Vitest
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.GPUTextureUsage) {
    g.GPUTextureUsage = {
      COPY_SRC: 0x01,
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      STORAGE_BINDING: 0x08,
      RENDER_ATTACHMENT: 0x10,
    };
  }
  if (!g.GPUBufferUsage) {
    g.GPUBufferUsage = {
      COPY_SRC: 0x04,
      COPY_DST: 0x08,
      UNIFORM: 0x40,
      STORAGE: 0x80,
    };
  }
  if (!g.GPUShaderStage) {
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  }

  const device = {
    limits: { maxTextureDimension2D: maxDim },
    createSampler: vi.fn(() => ({ kind: 'sampler' })),
    createShaderModule: vi.fn((desc: { code: string }) => ({ code: desc.code })),
    createBindGroupLayout: vi.fn(() => ({ kind: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ kind: 'pl' })),
    createRenderPipeline: vi.fn(() => ({ kind: 'pipe' })),
    createBindGroup: vi.fn(() => ({ kind: 'bg' })),
    createTexture: vi.fn((desc: { size: number[]; format: string }) => {
      const tex = {
        desc,
        createView: vi.fn(() => ({ kind: 'view' })),
        destroy: vi.fn(() => {
          destroyedTextures.push(tex);
        }),
      };
      return tex;
    }),
    createBuffer: vi.fn((desc: { size: number }) => {
      const buf = {
        desc,
        destroy: vi.fn(() => {
          destroyedBuffers.push(buf);
        }),
      };
      return buf;
    }),
    createCommandEncoder: vi.fn(() => ({
      beginRenderPass: vi.fn(() => {
        renderPasses++;
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        };
      }),
      finish: vi.fn(() => ({ kind: 'cmdbuf' })),
    })),
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(
        (
          _dst: unknown,
          _data: ArrayBuffer,
          layout: { bytesPerRow: number },
          size: { width: number; height: number },
        ) => {
          writtenTextures.push({
            width: size.width,
            height: size.height,
            bytesPerRow: layout.bytesPerRow,
          });
        },
      ),
      submit: vi.fn(() => {
        submissions++;
      }),
    },
  };

  return {
    device: device as unknown as GPUDevice,
    getStats: () => ({
      destroyedTextures: destroyedTextures.length,
      destroyedBuffers: destroyedBuffers.length,
      writtenTextures,
      renderPasses,
      submissions,
    }),
  };
}

describe('Radiance .hdr (RGBE) Decoder, Float16 Packer & GPU Equirectangular PMREM IBL', () => {
  it('round-trips new-style RLE Radiance .hdr with HDR sun radiance > 100 and EXPOSURE scaling', () => {
    const w = 32;
    const h = 16;
    const src = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (x >= 10 && x < 18 && y === 2) {
          // Constant bright sun run -> exercises RLE repeat packets + high dynamic range
          src[i] = 140.0;
          src[i + 1] = 112.0;
          src[i + 2] = 64.0;
        } else if (y === h - 1 && x < 4) {
          // Exact zero black pixels -> exercises exponent == 0 path
          src[i] = 0;
          src[i + 1] = 0;
          src[i + 2] = 0;
        } else {
          // Smooth sky gradient -> exercises literal packets + mixed runs
          src[i] = 0.25 + (x / w) * 1.5;
          src[i + 1] = 0.45 + ((h - y) / h) * 1.2;
          src[i + 2] = 0.8 + (y / h) * 2.0;
        }
        src[i + 3] = 1.0;
      }
    }

    const encoded = encodeRadianceHDR(w, h, src, { rle: true, exposure: 2.0 });
    const decoded = parseRadianceHDR(encoded);

    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);
    expect(decoded.exposure).toBeCloseTo(2.0, 4);
    expect(decoded.data.length).toBe(w * h * 4);

    // Check high-intensity sun pixel (RGBE 8-bit mantissa precision ~1%)
    const sunOff = (2 * w + 12) * 4;
    expect(decoded.data[sunOff]).toBeGreaterThan(135);
    expect(decoded.data[sunOff]).toBeLessThan(145);
    expect(decoded.data[sunOff + 1]).toBeGreaterThan(108);
    expect(decoded.data[sunOff + 2]).toBeGreaterThan(61);
    expect(decoded.data[sunOff + 3]).toBe(1.0);

    // Check zero pixels stay exact 0
    const blkOff = ((h - 1) * w + 1) * 4;
    expect(decoded.data[blkOff]).toBe(0);
    expect(decoded.data[blkOff + 1]).toBe(0);
    expect(decoded.data[blkOff + 2]).toBe(0);
    expect(decoded.data[blkOff + 3]).toBe(1.0);

    // Check shared-exponent RGBE accuracy: peak channel <= 1% (0.5/128 LSB), all channels <= 4%
    let maxPeakRelErr = 0;
    let maxChRelErr = 0;
    for (let i = 0; i < src.length; i += 4) {
      const peak = Math.max(src[i], src[i + 1], src[i + 2]);
      if (peak > 0.01) {
        const dPeak = Math.max(decoded.data[i], decoded.data[i + 1], decoded.data[i + 2]);
        maxPeakRelErr = Math.max(maxPeakRelErr, Math.abs(dPeak - peak) / peak);
      }
      for (let c = 0; c < 3; c++) {
        const expected = src[i + c];
        const actual = decoded.data[i + c];
        if (expected > 0.01) {
          maxChRelErr = Math.max(maxChRelErr, Math.abs(actual - expected) / expected);
        }
      }
    }
    expect(maxPeakRelErr).toBeLessThan(0.01);
    expect(maxChRelErr).toBeLessThan(0.04);
  });

  it('decodes uncompressed RGBE and honors flipped +Y -X orientation headers', () => {
    const w = 4;
    const h = 2;
    // Build a raw uncompressed +Y 2 -X 4 .hdr (bottom-to-top, right-to-left)
    const header = '#?RGBE\nFORMAT=32-bit_rle_rgbe\n\n+Y 2 -X 4\n';
    const bytes = new Uint8Array(header.length + w * h * 4);
    for (let i = 0; i < header.length; i++) bytes[i] = header.charCodeAt(i);

    // First pixel in file corresponds to (row=0 -> dstRow=1, x=0 -> dstX=3): bright red (R=128,E=129 => ~1.0)
    const p0 = header.length;
    bytes[p0] = 128;
    bytes[p0 + 1] = 0;
    bytes[p0 + 2] = 0;
    bytes[p0 + 3] = 129; // (128.5) * 2^(129-136) = 128.5 / 128 ~= 1.0039

    const decoded = parseRadianceHDR(bytes);
    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(2);
    const dst = (1 * 4 + 3) * 4;
    expect(decoded.data[dst]).toBeCloseTo(1.0039, 2);
    expect(decoded.data[dst + 1]).toBeLessThan(0.01);
    expect(decoded.data[0]).toBe(0);
  });

  it('rejects malformed, unsupported, and truncated HDR payloads cleanly with BaryAssetError', () => {
    expect(() => parseRadianceHDR(new Uint8Array(4))).toThrow(BaryAssetError);
    expect(() => parseRadianceHDR(new TextEncoder().encode('NOT_A_HDR_FILE_AT_ALL\n\n'))).toThrow(
      BaryAssetError,
    );
    expect(() =>
      parseRadianceHDR(
        new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_xyze\n\n-Y 2 +X 2\n00000000'),
      ),
    ).toThrow(BaryAssetError);
    // Truncated pixel body
    expect(() =>
      parseRadianceHDR(new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4 +X 4\n1234')),
    ).toThrow(BaryAssetError);
  });

  it('converts IEEE-754 float32 to binary16 accurately and sanitizes NaN/Inf/negative values', () => {
    expect(float32ToFloat16(0.0)).toBe(0x0000);
    expect(float32ToFloat16(1.0)).toBe(0x3c00);
    expect(float32ToFloat16(0.5)).toBe(0x3800);
    expect(float32ToFloat16(2.0)).toBe(0x4000);
    expect(float32ToFloat16(65504.0)).toBe(0x7bff);
    expect(float32ToFloat16(999999.0)).toBe(0x7bff);
    expect(float32ToFloat16(Number.POSITIVE_INFINITY)).toBe(0x7bff);
    expect(float32ToFloat16(Number.NaN)).toBe(0x0000);

    const packed = packRgbaFloat32ToFloat16(
      new Float32Array([-5.0, Number.NaN, 1e9, 1.0, 0.5, 1.0, 2.0, 1.0]),
    );
    expect(packed[0]).toBe(0x0000); // negative clamped to 0
    expect(packed[1]).toBe(0x0000); // NaN clamped to 0
    expect(packed[2]).toBe(0x7bff); // overflow clamped to 65504
    expect(packed[3]).toBe(0x3c00); // alpha 1.0
    expect(packed[4]).toBe(0x3800); // 0.5
    expect(packed[5]).toBe(0x3c00); // 1.0
    expect(packed[6]).toBe(0x4000); // 2.0
  });

  it('downsamples oversized HDR textures cleanly to adapter maxTextureDimension2D', () => {
    const w = 16;
    const h = 8;
    const data = new Float32Array(w * h * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 4.0;
      data[i + 1] = 8.0;
      data[i + 2] = 12.0;
      data[i + 3] = 1.0;
    }
    const fitted = downsampleHdrToMaxDimension({ width: w, height: h, exposure: 1.0, data }, 64);
    expect(fitted.width).toBe(16);
    expect(fitted.height).toBe(8);

    // 128x64 -> clamped to 64x32 preserving exact average radiance
    const bigData = new Float32Array(128 * 64 * 4);
    for (let i = 0; i < bigData.length; i += 4) {
      bigData[i] = 6.0;
      bigData[i + 1] = 10.0;
      bigData[i + 2] = 14.0;
      bigData[i + 3] = 1.0;
    }
    const ds = downsampleHdrToMaxDimension({ width: 128, height: 64, exposure: 1.0, data: bigData }, 64);
    expect(ds.width).toBe(64);
    expect(ds.height).toBe(32);
    expect(ds.data[0]).toBeCloseTo(6.0, 4);
    expect(ds.data[1]).toBeCloseTo(10.0, 4);
    expect(ds.data[2]).toBeCloseTo(14.0, 4);
  });

  it('prefilters equirectangular HDR into PMREM & irradiance cubemaps with zero GPU resource leaks', () => {
    expect(IBL_SHADER_SOURCES.envEquirectPrefilter).toContain('sampleEquirect');
    expect(IBL_SHADER_SOURCES.envEquirectPrefilter).toContain('importanceSampleGGX');

    const { device, getStats } = createMockGpuDevice(128);
    const ibl = new IBLResources(device);
    const initStats = getStats();
    // Constructor runs 1 BRDF pass + 36 specular mip/face passes + 6 irradiance passes = 43
    expect(initStats.renderPasses).toBe(43);
    expect(initStats.destroyedBuffers).toBe(1);

    const w = 256;
    const h = 128;
    const data = new Float32Array(w * h * 4).fill(1.5);
    const hdr = { width: w, height: h, exposure: 1.0, data };
    ibl.setEnvironmentFromHDR(hdr, { exposureScale: 1.25, rotation: Math.PI * 0.5 });

    const afterHdr = getStats();
    // Automatically downsampled 256x128 -> 128x64 for maxDim=128 adapter
    expect(afterHdr.writtenTextures.length).toBe(1);
    expect(afterHdr.writtenTextures[0]).toEqual({ width: 128, height: 64, bytesPerRow: 128 * 8 });
    // Temporary equirect texture & uniform buffer immediately destroyed (zero VRAM leak)
    expect(afterHdr.destroyedTextures).toBe(1);
    expect(afterHdr.destroyedBuffers).toBe(2);
    // 36 specular + 6 irradiance passes added
    expect(afterHdr.renderPasses).toBe(43 + 42);

    // Reset back to procedural studio studio dome
    ibl.resetStudioEnvironment();
    const afterReset = getStats();
    expect(afterReset.renderPasses).toBe(43 + 42 + 42);
    expect(afterReset.destroyedBuffers).toBe(3);

    ibl.dispose();
    // Dispose cleans envCubemap, irradianceCubemap, brdfLut
    expect(getStats().destroyedTextures).toBe(4);
  });

  it('guards equirectangular WGSL against undefined symbols and bakes all 4 procedural IBL mood presets (v2.4.36)', () => {
    // Regression guard: ENV_EQUIRECT_PREFILTER_WGSL must NEVER reference undefined sampleStudioEnv()
    expect(IBL_SHADER_SOURCES.envEquirectPrefilter).not.toContain('sampleStudioEnv');
    expect(IBL_SHADER_SOURCES.envPrefilter).toContain('preset: u32');
    expect(IBL_SHADER_SOURCES.envPrefilter).toContain('if (preset == 1u)');
    expect(IBL_SHADER_SOURCES.envPrefilter).toContain('if (preset == 2u)');
    expect(IBL_SHADER_SOURCES.envPrefilter).toContain('if (preset == 3u)');

    expect(proceduralIBLPresetToId('day')).toBe(0);
    expect(proceduralIBLPresetToId('studio')).toBe(1);
    expect(proceduralIBLPresetToId('sunset')).toBe(2);
    expect(proceduralIBLPresetToId('tokyo-night')).toBe(3);

    const { device, getStats } = createMockGpuDevice(128);
    const ibl = new IBLResources(device);
    expect(ibl.activePreset).toBe('day');
    expect(ibl.hasCustomHDRI).toBe(false);
    expect(getStats().renderPasses).toBe(43);

    // Calling setProceduralEnvironment with already-active preset is a zero-cost no-op
    ibl.setProceduralEnvironment('day');
    expect(getStats().renderPasses).toBe(43);

    // Switching to luxury studio softbox dome re-bakes 36 specular + 6 irradiance passes in-place
    ibl.setProceduralEnvironment('studio');
    expect(ibl.activePreset).toBe('studio');
    expect(getStats().renderPasses).toBe(43 + 42);

    // Switching to tokyo-night neon glow re-bakes again; verify preset u32=3 written into uniform buffer
    ibl.setProceduralEnvironment('tokyo-night');
    expect(ibl.activePreset).toBe('tokyo-night');
    expect(getStats().renderPasses).toBe(43 + 42 + 42);
    const writeCalls = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls;
    const lastBuf = writeCalls[writeCalls.length - 1][2] as ArrayBuffer;
    expect(new Uint32Array(lastBuf)[3]).toBe(3);

    // Loading a custom HDRI sets hasCustomHDRI = true; resetting clears it back
    ibl.setEnvironmentFromHDR({ width: 8, height: 4, exposure: 1, data: new Float32Array(8 * 4 * 4).fill(1) });
    expect(ibl.hasCustomHDRI).toBe(true);
    ibl.setProceduralEnvironment('sunset');
    expect(ibl.hasCustomHDRI).toBe(false);
    expect(ibl.activePreset).toBe('sunset');
    ibl.dispose();
  });
});
