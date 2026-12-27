import { BaryAssetError } from '../errors.js';

/**
 * Zero-dependency Radiance RGBE (`.hdr`) decoder, encoder, and IEEE-754 binary16
 * (`rgba16float`) texture packer for physically-based WebGPU IBL environments.
 *
 * Supports:
 * - `#?RADIANCE` and `#?RGBE` headers with `EXPOSURE=` scaling & `FORMAT=32-bit_rle_rgbe`
 * - All standard orientation headers (`-Y H +X W`, `+Y H +X W`, `-Y H -X W`, `+Y H -X W`)
 * - New-style adaptive 4-channel RLE (`[2, 2, hi, lo]`), legacy RLE (`[1, 1, 1, count]`),
 *   and uncompressed raw RGBE scanlines
 * - Universal `rgba16float` packing (compatible with every WebGPU adapter without
 *   requiring the optional `float32-filterable` GPU feature)
 */

export interface DecodedHDRImage {
  readonly width: number;
  readonly height: number;
  /** Header exposure divisor reported in the Radiance file (`1.0` if omitted). */
  readonly exposure: number;
  /** Top-down, left-to-right linear HDR RGBA pixels (`width * height * 4`, alpha = `1.0`). */
  readonly data: Float32Array;
}

export interface ParseHDROptions {
  /** Maximum linear channel radiance clamp (default `65504`, exact IEEE-754 `f16` max). */
  maxRadiance?: number;
}

export interface EncodeHDROptions {
  /** Use standard Radiance adaptive 4-channel RLE when `8 <= width <= 32767` (default `true`). */
  rle?: boolean;
  /** Optional Radiance header `EXPOSURE=` factor (default `1.0`). */
  exposure?: number;
}

const MAX_HDR_DIMENSION = 16384;
const HALF_MAX = 65504.0;

// Precomputed 2^(e - 136) LUT for Greg Ward RGBE exponent decoding (e = 0 => 0.0).
const RGBE_SCALE_LUT = new Float32Array(256);
for (let e = 1; e < 256; e++) {
  RGBE_SCALE_LUT[e] = Math.pow(2, e - 128 - 8);
}

const F32_SCRATCH = new Float32Array(1);
const U32_SCRATCH = new Uint32Array(F32_SCRATCH.buffer);

/**
 * Converts a JS number (IEEE-754 float32) to an IEEE-754 binary16 bit pattern (`0..65535`).
 * Non-finite inputs clamp cleanly (`NaN` -> `0`, `+Inf` -> `+65504`, `-Inf` -> `-65504`).
 */
export function float32ToFloat16(val: number): number {
  if (!Number.isFinite(val)) {
    if (Number.isNaN(val)) return 0;
    return val > 0 ? 0x7bff : 0xfbff;
  }
  const clamped = val > HALF_MAX ? HALF_MAX : val < -HALF_MAX ? -HALF_MAX : val;
  F32_SCRATCH[0] = clamped;
  const x = U32_SCRATCH[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x007fffff;

  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - exp);
    if ((mant & 0x00001000) !== 0) mant += 0x00002000;
    return sign | (mant >>> 13);
  }
  if (exp >= 31) {
    return sign | 0x7bff;
  }
  if ((mant & 0x00001000) !== 0) {
    mant += 0x00002000;
    if ((mant & 0x00800000) !== 0) {
      mant = 0;
      exp += 1;
      if (exp >= 31) return sign | 0x7bff;
    }
  }
  return sign | (exp << 10) | (mant >>> 13);
}

/**
 * Packs a linear HDR `Float32Array` RGBA image into a `Uint16Array` suitable for
 * WebGPU `rgba16float` texture upload (clamping non-finite/negative RGB to `[0, 65504]`).
 */
export function packRgbaFloat32ToFloat16(rgba: Float32Array): Uint16Array {
  const out = new Uint16Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    out[i] = float32ToFloat16(Number.isFinite(r) && r > 0 ? Math.min(r, HALF_MAX) : 0);
    out[i + 1] = float32ToFloat16(Number.isFinite(g) && g > 0 ? Math.min(g, HALF_MAX) : 0);
    out[i + 2] = float32ToFloat16(Number.isFinite(b) && b > 0 ? Math.min(b, HALF_MAX) : 0);
    out[i + 3] = float32ToFloat16(Number.isFinite(a) ? Math.max(0, Math.min(a, 1.0)) : 1.0);
  }
  return out;
}

/**
 * 2x2 box-filters an HDR RGBA image to fit within `maxDim` (used when uploading 8K HDRIs
 * to WebGPU adapters with `maxTextureDimension2D == 4096`).
 */
export function downsampleHdrToMaxDimension(hdr: DecodedHDRImage, maxDim: number): DecodedHDRImage {
  let width = hdr.width;
  let height = hdr.height;
  let data = hdr.data;
  const limit = Math.max(64, Math.floor(maxDim));

  while (width > limit || height > limit) {
    const nw = Math.max(1, Math.floor(width / 2));
    const nh = Math.max(1, Math.floor(height / 2));
    const next = new Float32Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const sy0 = Math.min(y * 2, height - 1);
      const sy1 = Math.min(y * 2 + 1, height - 1);
      for (let x = 0; x < nw; x++) {
        const sx0 = Math.min(x * 2, width - 1);
        const sx1 = Math.min(x * 2 + 1, width - 1);
        const i00 = (sy0 * width + sx0) * 4;
        const i10 = (sy0 * width + sx1) * 4;
        const i01 = (sy1 * width + sx0) * 4;
        const i11 = (sy1 * width + sx1) * 4;
        const dst = (y * nw + x) * 4;
        next[dst] = 0.25 * (data[i00] + data[i10] + data[i01] + data[i11]);
        next[dst + 1] = 0.25 * (data[i00 + 1] + data[i10 + 1] + data[i01 + 1] + data[i11 + 1]);
        next[dst + 2] = 0.25 * (data[i00 + 2] + data[i10 + 2] + data[i01 + 2] + data[i11 + 2]);
        next[dst + 3] = 1.0;
      }
    }
    width = nw;
    height = nh;
    data = next;
  }

  return { width, height, exposure: hdr.exposure, data };
}

function readAsciiLine(bytes: Uint8Array, pos: number): { line: string; nextPos: number } | null {
  if (pos >= bytes.length) return null;
  let end = pos;
  while (end < bytes.length && bytes[end] !== 0x0a) {
    end++;
  }
  if (end >= bytes.length) return null;
  let strEnd = end;
  if (strEnd > pos && bytes[strEnd - 1] === 0x0d) strEnd--;
  let line = '';
  for (let i = pos; i < strEnd; i++) {
    line += String.fromCharCode(bytes[i]);
  }
  return { line, nextPos: end + 1 };
}

/**
 * Parses a Radiance RGBE (`.hdr`) binary payload into linear HDR `Float32Array` RGBA pixels.
 */
export function parseRadianceHDR(
  input: ArrayBuffer | Uint8Array,
  options?: ParseHDROptions,
): DecodedHDRImage {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 16) {
    throw new BaryAssetError('HDR_PARSE_FAILED', 'HDR payload is empty or truncated (< 16 bytes).');
  }

  const maxRad =
    options?.maxRadiance !== undefined && Number.isFinite(options.maxRadiance) && options.maxRadiance > 0
      ? options.maxRadiance
      : HALF_MAX;

  let pos = 0;
  const first = readAsciiLine(bytes, pos);
  if (!first || (!first.line.startsWith('#?RADIANCE') && !first.line.startsWith('#?RGBE'))) {
    throw new BaryAssetError(
      'HDR_PARSE_FAILED',
      `Invalid Radiance HDR magic header: "${first?.line.slice(0, 24) ?? ''}" (expected #?RADIANCE or #?RGBE).`,
    );
  }
  pos = first.nextPos;

  let exposure = 1.0;
  let formatSeen = '';
  let foundBlank = false;
  let headerLines = 0;

  while (pos < bytes.length && headerLines < 256) {
    const res = readAsciiLine(bytes, pos);
    if (!res) break;
    pos = res.nextPos;
    headerLines++;
    const trimmed = res.line.trim();
    if (trimmed.length === 0) {
      foundBlank = true;
      break;
    }
    if (trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('FORMAT=')) {
      formatSeen = trimmed.slice(7).trim();
    } else if (trimmed.startsWith('EXPOSURE=')) {
      const expVal = Number.parseFloat(trimmed.slice(9).trim());
      if (Number.isFinite(expVal) && expVal > 1e-6) {
        exposure *= expVal;
      }
    }
  }

  if (!foundBlank) {
    throw new BaryAssetError('HDR_PARSE_FAILED', 'Malformed Radiance HDR header: missing blank terminator line.');
  }
  if (formatSeen && formatSeen !== '32-bit_rle_rgbe') {
    throw new BaryAssetError(
      'HDR_PARSE_FAILED',
      `Unsupported Radiance HDR format "${formatSeen}" (only 32-bit_rle_rgbe is supported).`,
    );
  }

  const dimLine = readAsciiLine(bytes, pos);
  if (!dimLine) {
    throw new BaryAssetError('HDR_PARSE_FAILED', 'Malformed Radiance HDR: missing resolution string.');
  }
  pos = dimLine.nextPos;

  const dimMatch = /^([+-])Y\s+(\d+)\s+([+-])X\s+(\d+)$/.exec(dimLine.line.trim());
  if (!dimMatch) {
    throw new BaryAssetError(
      'HDR_PARSE_FAILED',
      `Unsupported Radiance HDR resolution string: "${dimLine.line.trim()}".`,
    );
  }
  const flipY = dimMatch[1] === '+';
  const height = Number.parseInt(dimMatch[2], 10);
  const flipX = dimMatch[3] === '-';
  const width = Number.parseInt(dimMatch[4], 10);

  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_HDR_DIMENSION ||
    height > MAX_HDR_DIMENSION
  ) {
    throw new BaryAssetError(
      'HDR_PARSE_FAILED',
      `Radiance HDR dimensions out of supported range (1..${MAX_HDR_DIMENSION}): ${width}x${height}.`,
    );
  }

  const data = new Float32Array(width * height * 4);
  const scanline = new Uint8Array(width * 4);
  const invExposure = 1.0 / exposure;

  for (let row = 0; row < height; row++) {
    if (pos + 4 > bytes.length) {
      throw new BaryAssetError(
        'HDR_PARSE_FAILED',
        `Truncated Radiance HDR pixel stream at scanline ${row}/${height}.`,
      );
    }

    const b0 = bytes[pos];
    const b1 = bytes[pos + 1];
    const b2 = bytes[pos + 2];
    const b3 = bytes[pos + 3];

    const isNewRle =
      width >= 8 &&
      width <= 0x7fff &&
      b0 === 2 &&
      b1 === 2 &&
      (b2 & 0x80) === 0 &&
      ((b2 << 8) | b3) === width;

    if (isNewRle) {
      pos += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width) {
          if (pos >= bytes.length) {
            throw new BaryAssetError(
              'HDR_PARSE_FAILED',
              `Truncated RLE scanline ${row}, channel ${ch} at x=${x}/${width}.`,
            );
          }
          const code = bytes[pos++];
          if (code > 128) {
            const count = code - 128;
            if (pos >= bytes.length || x + count > width) {
              throw new BaryAssetError(
                'HDR_PARSE_FAILED',
                `Corrupt RLE run (count=${count}, x=${x}, width=${width}) on scanline ${row}.`,
              );
            }
            const val = bytes[pos++];
            for (let k = 0; k < count; k++) {
              scanline[(x + k) * 4 + ch] = val;
            }
            x += count;
          } else {
            const count = code;
            if (count === 0 || pos + count > bytes.length || x + count > width) {
              throw new BaryAssetError(
                'HDR_PARSE_FAILED',
                `Corrupt RLE literal run (count=${count}, x=${x}, width=${width}) on scanline ${row}.`,
              );
            }
            for (let k = 0; k < count; k++) {
              scanline[(x + k) * 4 + ch] = bytes[pos++];
            }
            x += count;
          }
        }
      }
    } else {
      // Uncompressed or legacy RLE scanline
      let x = 0;
      let rshift = 0;
      while (x < width) {
        if (pos + 4 > bytes.length) {
          throw new BaryAssetError(
            'HDR_PARSE_FAILED',
            `Truncated raw/legacy RGBE scanline ${row} at x=${x}/${width}.`,
          );
        }
        const r = bytes[pos++];
        const g = bytes[pos++];
        const b = bytes[pos++];
        const e = bytes[pos++];

        if (r === 1 && g === 1 && b === 1) {
          if (x === 0) {
            throw new BaryAssetError(
              'HDR_PARSE_FAILED',
              `Invalid legacy RLE repeat marker at start of scanline ${row}.`,
            );
          }
          const count = e << rshift;
          if (x + count > width) {
            throw new BaryAssetError(
              'HDR_PARSE_FAILED',
              `Legacy RLE run overflow (count=${count}, x=${x}, width=${width}) on scanline ${row}.`,
            );
          }
          const prevOff = (x - 1) * 4;
          const pr = scanline[prevOff];
          const pg = scanline[prevOff + 1];
          const pb = scanline[prevOff + 2];
          const pe = scanline[prevOff + 3];
          for (let k = 0; k < count; k++) {
            const o = (x + k) * 4;
            scanline[o] = pr;
            scanline[o + 1] = pg;
            scanline[o + 2] = pb;
            scanline[o + 3] = pe;
          }
          x += count;
          rshift += 8;
        } else {
          const o = x * 4;
          scanline[o] = r;
          scanline[o + 1] = g;
          scanline[o + 2] = b;
          scanline[o + 3] = e;
          x++;
          rshift = 0;
        }
      }
    }

    const dstRow = flipY ? height - 1 - row : row;
    const rowBase = dstRow * width;
    for (let x = 0; x < width; x++) {
      const s = x * 4;
      const e = scanline[s + 3];
      const dstX = flipX ? width - 1 - x : x;
      const d = (rowBase + dstX) * 4;
      if (e === 0) {
        data[d] = 0;
        data[d + 1] = 0;
        data[d + 2] = 0;
        data[d + 3] = 1;
      } else {
        const scale = RGBE_SCALE_LUT[e] * invExposure;
        const rf = (scanline[s] + 0.5) * scale;
        const gf = (scanline[s + 1] + 0.5) * scale;
        const bf = (scanline[s + 2] + 0.5) * scale;
        data[d] = rf > maxRad ? maxRad : rf;
        data[d + 1] = gf > maxRad ? maxRad : gf;
        data[d + 2] = bf > maxRad ? maxRad : bf;
        data[d + 3] = 1;
      }
    }
  }

  return { width, height, exposure, data };
}

function rgbToRgbe(r: number, g: number, b: number, out: Uint8Array, offset: number): void {
  const cr = Number.isFinite(r) && r > 0 ? r : 0;
  const cg = Number.isFinite(g) && g > 0 ? g : 0;
  const cb = Number.isFinite(b) && b > 0 ? b : 0;
  const maxC = Math.max(cr, cg, cb);
  if (maxC < 1e-32) {
    out[offset] = 0;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    out[offset + 3] = 0;
    return;
  }
  const exp = Math.floor(Math.log2(maxC)) + 1;
  const clampedExp = Math.max(-127, Math.min(127, exp));
  const scale = 256.0 / Math.pow(2, clampedExp);
  out[offset] = Math.min(255, Math.floor(cr * scale));
  out[offset + 1] = Math.min(255, Math.floor(cg * scale));
  out[offset + 2] = Math.min(255, Math.floor(cb * scale));
  out[offset + 3] = clampedExp + 128;
}

/**
 * Encodes a linear HDR RGBA `Float32Array` into a spec-compliant Radiance RGBE (`.hdr`) byte buffer.
 */
export function encodeRadianceHDR(
  width: number,
  height: number,
  rgba: Float32Array,
  options?: EncodeHDROptions,
): Uint8Array {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0 || rgba.length < w * h * 4) {
    throw new BaryAssetError('HDR_PARSE_FAILED', `Invalid HDR encode dimensions ${w}x${h}.`);
  }
  const exposure =
    options?.exposure !== undefined && Number.isFinite(options.exposure) && options.exposure > 1e-6
      ? options.exposure
      : 1.0;
  const useRle = (options?.rle ?? true) && w >= 8 && w <= 0x7fff;

  const headerLines = ['#?RADIANCE', 'FORMAT=32-bit_rle_rgbe'];
  if (Math.abs(exposure - 1.0) > 1e-6) {
    headerLines.push(`EXPOSURE=${exposure.toFixed(6)}`);
  }
  headerLines.push('', `-Y ${h} +X ${w}`, '');
  const headerStr = headerLines.join('\n');
  const out: number[] = [];
  for (let i = 0; i < headerStr.length; i++) {
    out.push(headerStr.charCodeAt(i));
  }

  const scan = new Uint8Array(w * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const src = (y * w + x) * 4;
      rgbToRgbe(
        rgba[src] * exposure,
        rgba[src + 1] * exposure,
        rgba[src + 2] * exposure,
        scan,
        x * 4,
      );
    }

    if (!useRle) {
      for (let i = 0; i < scan.length; i++) out.push(scan[i]);
      continue;
    }

    out.push(2, 2, (w >>> 8) & 0xff, w & 0xff);
    for (let ch = 0; ch < 4; ch++) {
      let x = 0;
      while (x < w) {
        // Measure identical run length
        let runLen = 1;
        const v0 = scan[x * 4 + ch];
        while (x + runLen < w && runLen < 127 && scan[(x + runLen) * 4 + ch] === v0) {
          runLen++;
        }
        if (runLen >= 4) {
          out.push(128 + runLen, v0);
          x += runLen;
        } else {
          // Emit non-run literal packet
          const litStart = x;
          let litLen = 0;
          while (x + litLen < w && litLen < 128) {
            const cur = scan[(x + litLen) * 4 + ch];
            let nextRun = 1;
            while (
              x + litLen + nextRun < w &&
              nextRun < 4 &&
              scan[(x + litLen + nextRun) * 4 + ch] === cur
            ) {
              nextRun++;
            }
            if (nextRun >= 4 && litLen > 0) break;
            litLen++;
          }
          out.push(litLen);
          for (let k = 0; k < litLen; k++) {
            out.push(scan[(litStart + k) * 4 + ch]);
          }
          x += litLen;
        }
      }
    }
  }

  return new Uint8Array(out);
}
