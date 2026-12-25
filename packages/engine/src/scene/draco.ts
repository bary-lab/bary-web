import { BaryAssetError } from '../errors.js';
import {
  computeBoundingSphereFromVertices,
  VERTEX_FLOATS,
  type GeometryData,
} from '../geometry/primitives.js';
import type { ParsedDracoInfo } from '../wasm/kernel.js';

export interface DracoDecoderOptions {
  /** Base URL directory containing `draco_wasm_wrapper.js` and `draco_decoder.wasm` (default `/draco/`). */
  decoderPath?: string;
}

let dracoBasePath = '/draco/';
let dracoModulePromise: Promise<any> | null = null;

/**
 * Configures the path where Google's official Apache-2.0 Draco WASM decoder files
 * (`draco_wasm_wrapper.js` & `draco_decoder.wasm`) are hosted. Loaded lazily on demand.
 */
export function configureDracoDecoder(options: DracoDecoderOptions): void {
  if (options.decoderPath) {
    dracoBasePath = options.decoderPath.endsWith('/') ? options.decoderPath : `${options.decoderPath}/`;
    dracoModulePromise = null;
  }
}

async function getDracoModule(): Promise<any> {
  if (dracoModulePromise) return dracoModulePromise;

  dracoModulePromise = (async () => {
    const wrapperUrl = `${dracoBasePath}draco_wasm_wrapper.js`;
    const wasmUrl = `${dracoBasePath}draco_decoder.wasm`;
    const [jsRes, wasmRes] = await Promise.all([fetch(wrapperUrl), fetch(wasmUrl)]);
    if (!jsRes.ok || !wasmRes.ok) {
      throw new BaryAssetError(
        'GLB_PARSE_FAILED',
        `Failed to fetch Draco decoder from "${dracoBasePath}" (HTTP ${jsRes.status}/${wasmRes.status}). Call configureDracoDecoder({ decoderPath }) with your decoder directory.`,
      );
    }
    const [wrapperSource, wasmBinary] = await Promise.all([jsRes.text(), wasmRes.arrayBuffer()]);
    const factory = new Function(`${wrapperSource}\nreturn DracoDecoderModule;`)();
    return await new Promise((resolve) => {
      factory({
        wasmBinary,
        onModuleLoaded: (mod: any) => resolve(mod),
      });
    });
  })();

  return dracoModulePromise;
}

function computeSmoothNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const vcount = positions.length / 3;
  const normals = new Float32Array(vcount * 3);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i], i1 = indices[i + 1], i2 = indices[i + 2];
    if (i0 >= vcount || i1 >= vcount || i2 >= vcount || i0 === i1 || i1 === i2 || i2 === i0) continue;
    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
    const bx = positions[i1 * 3] - ax, by = positions[i1 * 3 + 1] - ay, bz = positions[i1 * 3 + 2] - az;
    const cx = positions[i2 * 3] - ax, cy = positions[i2 * 3 + 1] - ay, cz = positions[i2 * 3 + 2] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    const lenSq = nx * nx + ny * ny + nz * nz;
    if (!Number.isFinite(lenSq) || lenSq <= 1e-20) continue;
    for (const idx of [i0, i1, i2]) {
      normals[idx * 3] += nx;
      normals[idx * 3 + 1] += ny;
      normals[idx * 3 + 2] += nz;
    }
  }
  for (let v = 0; v < vcount; v++) {
    const x = normals[v * 3], y = normals[v * 3 + 1], z = normals[v * 3 + 2];
    const len = Math.hypot(x, y, z);
    if (Number.isFinite(len) && len > 1e-6) {
      normals[v * 3] = x / len;
      normals[v * 3 + 1] = y / len;
      normals[v * 3 + 2] = z / len;
    } else {
      normals[v * 3] = 0;
      normals[v * 3 + 1] = 1;
      normals[v * 3 + 2] = 0;
    }
  }
  return normals;
}

function computeMikkTangents(
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array,
  indices: Uint32Array,
): Float32Array {
  const vcount = normals.length / 3;
  const tan1 = new Float32Array(vcount * 3);
  const tan2 = new Float32Array(vcount * 3);

  if (uvs.length === vcount * 2) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const i0 = indices[i], i1 = indices[i + 1], i2 = indices[i + 2];
      if (i0 >= vcount || i1 >= vcount || i2 >= vcount || i0 === i1 || i1 === i2 || i2 === i0) continue;
      const p0x = positions[i0 * 3], p0y = positions[i0 * 3 + 1], p0z = positions[i0 * 3 + 2];
      const e1x = positions[i1 * 3] - p0x, e1y = positions[i1 * 3 + 1] - p0y, e1z = positions[i1 * 3 + 2] - p0z;
      const e2x = positions[i2 * 3] - p0x, e2y = positions[i2 * 3 + 1] - p0y, e2z = positions[i2 * 3 + 2] - p0z;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const area = Math.hypot(cx, cy, cz);
      if (!Number.isFinite(area) || area <= 1e-10) continue;

      const du1 = uvs[i1 * 2] - uvs[i0 * 2];
      const dv1 = uvs[i1 * 2 + 1] - uvs[i0 * 2 + 1];
      const du2 = uvs[i2 * 2] - uvs[i0 * 2];
      const dv2 = uvs[i2 * 2 + 1] - uvs[i0 * 2 + 1];
      const det = du1 * dv2 - du2 * dv1;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-8) continue;

      const invDet = area / det;
      const sx = (dv2 * e1x - dv1 * e2x) * invDet;
      const sy = (dv2 * e1y - dv1 * e2y) * invDet;
      const sz = (dv2 * e1z - dv1 * e2z) * invDet;
      const tx = (du1 * e2x - du2 * e1x) * invDet;
      const ty = (du1 * e2y - du2 * e1y) * invDet;
      const tz = (du1 * e2z - du2 * e1z) * invDet;
      for (const idx of [i0, i1, i2]) {
        tan1[idx * 3] += sx;
        tan1[idx * 3 + 1] += sy;
        tan1[idx * 3 + 2] += sz;
        tan2[idx * 3] += tx;
        tan2[idx * 3 + 1] += ty;
        tan2[idx * 3 + 2] += tz;
      }
    }
  }

  const out = new Float32Array(vcount * 4);
  for (let v = 0; v < vcount; v++) {
    let nx = normals[v * 3], ny = normals[v * 3 + 1], nz = normals[v * 3 + 2];
    const nlen = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(nlen) || nlen <= 1e-6) {
      nx = 0; ny = 1; nz = 0;
    } else {
      nx /= nlen; ny /= nlen; nz /= nlen;
    }
    const tx = tan1[v * 3], ty = tan1[v * 3 + 1], tz = tan1[v * 3 + 2];
    const ndt = nx * tx + ny * ty + nz * tz;
    let ox = tx - nx * ndt;
    let oy = ty - ny * ndt;
    let oz = tz - nz * ndt;
    const olen = Math.hypot(ox, oy, oz);
    if (Number.isFinite(olen) && olen > 1e-5) {
      ox /= olen; oy /= olen; oz /= olen;
      const bx = ny * oz - nz * oy;
      const by = nz * ox - nx * oz;
      const bz = nx * oy - ny * ox;
      const dotB = bx * tan2[v * 3] + by * tan2[v * 3 + 1] + bz * tan2[v * 3 + 2];
      out[v * 4] = ox;
      out[v * 4 + 1] = oy;
      out[v * 4 + 2] = oz;
      out[v * 4 + 3] = dotB < 0 ? -1 : 1;
    } else {
      const hx = Math.abs(ny) < 0.99 ? 0 : 1;
      const hy = Math.abs(ny) < 0.99 ? 1 : 0;
      const fx = hy * nz;
      const fy = -hx * nz;
      const fz = hx * ny - hy * nx;
      const flen = Math.hypot(fx, fy, fz) || 1;
      out[v * 4] = fx / flen;
      out[v * 4 + 1] = fy / flen;
      out[v * 4 + 2] = fz / flen;
      out[v * 4 + 3] = 1;
    }
  }
  return out;
}

/**
 * Decodes a `KHR_draco_mesh_compression` primitive into Bary's 56-byte GPU vertex layout
 * plus optional skeletal skinning `JOINTS_0` / `WEIGHTS_0` arrays.
 */
export async function decodeDracoPrimitive(info: ParsedDracoInfo): Promise<GeometryData> {
  const draco = await getDracoModule();
  const decoder = new draco.Decoder();
  const buffer = new draco.DecoderBuffer();
  buffer.Init(new Int8Array(info.compressedBytes.buffer, info.compressedBytes.byteOffset, info.compressedBytes.byteLength), info.compressedBytes.byteLength);

  let mesh: any = null;
  try {
    const geoType = decoder.GetEncodedGeometryType(buffer);
    if (geoType !== draco.TRIANGULAR_MESH) {
      throw new BaryAssetError('GLB_PARSE_FAILED', `Unsupported Draco geometry type: ${geoType}`);
    }
    mesh = new draco.Mesh();
    const status = decoder.DecodeBufferToMesh(buffer, mesh);
    if (!status.ok() || mesh.ptr === 0) {
      throw new BaryAssetError('GLB_PARSE_FAILED', `Draco decode failed: ${status.error_msg()}`);
    }

    const numFaces = mesh.num_faces();
    const numPoints = mesh.num_points();
    const indices = new Uint32Array(numFaces * 3);
    const face = new draco.DracoInt32Array();
    for (let f = 0; f < numFaces; f++) {
      decoder.GetFaceFromMesh(mesh, f, face);
      indices[f * 3] = face.GetValue(0);
      indices[f * 3 + 1] = face.GetValue(1);
      indices[f * 3 + 2] = face.GetValue(2);
    }
    draco.destroy(face);

    const readFloatAttr = (uniqueId: number, comps: number): Float32Array | null => {
      if (uniqueId < 0) return null;
      const attr = decoder.GetAttributeByUniqueId(mesh, uniqueId);
      if (!attr || attr.ptr === 0) return null;
      const numVals = numPoints * comps;
      const arr = new draco.DracoFloat32Array();
      decoder.GetAttributeFloatForAllPoints(mesh, attr, arr);
      const out = new Float32Array(numVals);
      for (let i = 0; i < numVals; i++) out[i] = arr.GetValue(i);
      draco.destroy(arr);
      return out;
    };

    const readJointsAttr = (uniqueId: number): Uint16Array | null => {
      if (uniqueId < 0) return null;
      const attr = decoder.GetAttributeByUniqueId(mesh, uniqueId);
      if (!attr || attr.ptr === 0) return null;
      const numVals = numPoints * 4;
      const arr = new draco.DracoUInt16Array();
      decoder.GetAttributeUInt16ForAllPoints(mesh, attr, arr);
      const out = new Uint16Array(numVals);
      for (let i = 0; i < numVals; i++) out[i] = arr.GetValue(i);
      draco.destroy(arr);
      return out;
    };

    const positions = readFloatAttr(info.attrPosition, 3);
    if (!positions) {
      throw new BaryAssetError('GLB_PARSE_FAILED', 'Draco primitive missing POSITION attribute');
    }
    const normals = readFloatAttr(info.attrNormal, 3) ?? computeSmoothNormals(positions, indices);
    const uv0 = readFloatAttr(info.attrUv0, 2) ?? new Float32Array(numPoints * 2);
    const uv1 = readFloatAttr(info.attrUv1, 2) ?? uv0;
    const tangents = readFloatAttr(info.attrTangent, 4) ?? computeMikkTangents(positions, normals, uv0, indices);

    const skinJoints = readJointsAttr(info.attrJoints) ?? undefined;
    const rawWeights = readFloatAttr(info.attrWeights, 4);
    let skinWeights: Float32Array | undefined;
    if (skinJoints && rawWeights) {
      for (let v = 0; v < numPoints; v++) {
        const o = v * 4;
        const sum = rawWeights[o] + rawWeights[o + 1] + rawWeights[o + 2] + rawWeights[o + 3];
        if (sum > 1e-6) {
          const inv = 1 / sum;
          rawWeights[o] *= inv;
          rawWeights[o + 1] *= inv;
          rawWeights[o + 2] *= inv;
          rawWeights[o + 3] *= inv;
        } else {
          rawWeights[o] = 1;
        }
      }
      skinWeights = rawWeights;
    }

    const vertices = new Float32Array(numPoints * VERTEX_FLOATS);
    for (let v = 0; v < numPoints; v++) {
      const o = v * VERTEX_FLOATS;
      vertices[o] = positions[v * 3];
      vertices[o + 1] = positions[v * 3 + 1];
      vertices[o + 2] = positions[v * 3 + 2];
      vertices[o + 3] = normals[v * 3];
      vertices[o + 4] = normals[v * 3 + 1];
      vertices[o + 5] = normals[v * 3 + 2];
      vertices[o + 6] = uv0[v * 2];
      vertices[o + 7] = uv0[v * 2 + 1];
      vertices[o + 8] = uv1[v * 2];
      vertices[o + 9] = uv1[v * 2 + 1];
      vertices[o + 10] = tangents[v * 4];
      vertices[o + 11] = tangents[v * 4 + 1];
      vertices[o + 12] = tangents[v * 4 + 2];
      vertices[o + 13] = tangents[v * 4 + 3];
    }

    return {
      vertices,
      indices,
      bounds: computeBoundingSphereFromVertices(vertices),
      vertexCount: numPoints,
      indexCount: indices.length,
      skinJoints,
      skinWeights,
    };
  } finally {
    if (mesh) draco.destroy(mesh);
    draco.destroy(buffer);
    draco.destroy(decoder);
  }
}
