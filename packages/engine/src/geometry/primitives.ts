import type { BoundingSphereTuple } from '../math/types.js';

/**
 * Unified 56-byte GPU vertex layout (14 floats):
 * - position: vec3f (offset 0)
 * - normal:   vec3f (offset 12)
 * - uv0:      vec2f (offset 24)
 * - uv1:      vec2f (offset 32)  // baked lightmap / occlusion TEXCOORD_1
 * - tangent:  vec4f (offset 40)
 */
export const VERTEX_FLOATS = 14;
export const VERTEX_STRIDE_BYTES = VERTEX_FLOATS * 4;

export interface GeometryData {
  vertices: Float32Array;
  indices: Uint32Array;
  bounds: BoundingSphereTuple;
  vertexCount: number;
  indexCount: number;
  /** Optional linear per-vertex RGBA colors (`COLOR_0`, 4 floats per vertex, or 3 floats RGB). */
  colors?: Float32Array;
  /** Optional skeletal skinning joint indices (4 x u16 per vertex). */
  skinJoints?: Uint16Array;
  /** Optional skeletal skinning weights (4 x f32 per vertex). */
  skinWeights?: Float32Array;
}

/**
 * Packs optional linear glTF 2.0 `COLOR_0` per-vertex colors (RGB or RGBA) into tightly aligned
 * 4-byte `unorm8x4` GPU vertex buffer data (defaulting to `[255, 255, 255, 255]` multiplicative identity).
 */
export function packVertexColorsUnorm8(
  colors: Float32Array | ArrayLike<number> | undefined,
  vertexCount: number,
): Uint8Array {
  const count = Math.max(0, Math.floor(vertexCount));
  const out = new Uint8Array(count * 4);
  if (!colors || colors.length === 0) {
    out.fill(255);
    return out;
  }
  const stride = colors.length >= count * 4 ? 4 : colors.length >= count * 3 ? 3 : 0;
  if (stride === 0) {
    out.fill(255);
    return out;
  }
  const toU8 = (v: number) => (Number.isFinite(v) ? Math.round(Math.max(0, Math.min(1, v)) * 255) : 255);
  for (let i = 0; i < count; i++) {
    const src = i * stride;
    const dst = i * 4;
    out[dst] = toU8(colors[src]);
    out[dst + 1] = toU8(colors[src + 1]);
    out[dst + 2] = toU8(colors[src + 2]);
    out[dst + 3] = stride === 4 ? toU8(colors[src + 3]) : 255;
  }
  return out;
}

export function computeBoundingSphereFromVertices(vertices: Float32Array): BoundingSphereTuple {
  const vCount = Math.floor(vertices.length / VERTEX_FLOATS);
  if (vCount === 0) return [0, 0, 0, 0];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const o = i * VERTEX_FLOATS;
    const x = vertices[o], y = vertices[o + 1], z = vertices[o + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  let maxR2 = 0;
  for (let i = 0; i < vCount; i++) {
    const o = i * VERTEX_FLOATS;
    const dx = vertices[o] - cx;
    const dy = vertices[o + 1] - cy;
    const dz = vertices[o + 2] - cz;
    const r2 = dx * dx + dy * dy + dz * dz;
    if (r2 > maxR2) maxR2 = r2;
  }
  return [cx, cy, cz, Math.sqrt(maxR2)];
}

function finalizeGeometry(verts: number[], indices: number[]): GeometryData {
  const vertices = new Float32Array(verts);
  const idx = new Uint32Array(indices);
  return {
    vertices,
    indices: idx,
    bounds: computeBoundingSphereFromVertices(vertices),
    vertexCount: vertices.length / VERTEX_FLOATS,
    indexCount: idx.length,
  };
}

function pushVertex(
  out: number[],
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number,
  u: number, v: number,
  tx: number, ty: number, tz: number, tw = 1,
): void {
  // uv1 mirrors uv0 for procedural primitives
  out.push(px, py, pz, nx, ny, nz, u, v, u, v, tx, ty, tz, tw);
}

export const Geometries = {
  box(width = 1, height = 1, depth = 1): GeometryData {
    const hx = width * 0.5;
    const hy = height * 0.5;
    const hz = depth * 0.5;
    const verts: number[] = [];
    const indices: number[] = [];

    const addFace = (
      corners: [number, number, number][],
      n: [number, number, number],
      t: [number, number, number],
    ) => {
      const base = verts.length / VERTEX_FLOATS;
      const uvs: [number, number][] = [[0, 1], [1, 1], [1, 0], [0, 0]];
      for (let i = 0; i < 4; i++) {
        const c = corners[i];
        pushVertex(verts, c[0], c[1], c[2], n[0], n[1], n[2], uvs[i][0], uvs[i][1], t[0], t[1], t[2], 1);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    addFace([[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]], [0, 0, 1], [1, 0, 0]);
    addFace([[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]], [0, 0, -1], [-1, 0, 0]);
    addFace([[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]], [1, 0, 0], [0, 0, -1]);
    addFace([[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]], [-1, 0, 0], [0, 0, 1]);
    addFace([[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]], [0, 1, 0], [1, 0, 0]);
    addFace([[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]], [0, -1, 0], [1, 0, 0]);

    return finalizeGeometry(verts, indices);
  },

  plane(width = 10, depth = 10): GeometryData {
    const hx = width * 0.5;
    const hz = depth * 0.5;
    const verts: number[] = [];
    pushVertex(verts, -hx, 0, hz, 0, 1, 0, 0, 1, 1, 0, 0, 1);
    pushVertex(verts, hx, 0, hz, 0, 1, 0, 1, 1, 1, 0, 0, 1);
    pushVertex(verts, hx, 0, -hz, 0, 1, 0, 1, 0, 1, 0, 0, 1);
    pushVertex(verts, -hx, 0, -hz, 0, 1, 0, 0, 0, 1, 0, 0, 1);
    return finalizeGeometry(verts, [0, 1, 2, 0, 2, 3]);
  },

  sphere(radius = 0.5, widthSegments = 24, heightSegments = 16): GeometryData {
    const ws = Math.max(3, Math.floor(widthSegments));
    const hs = Math.max(2, Math.floor(heightSegments));
    const verts: number[] = [];
    const indices: number[] = [];

    for (let y = 0; y <= hs; y++) {
      const v = y / hs;
      const theta = v * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      for (let x = 0; x <= ws; x++) {
        const u = x / ws;
        const phi = u * Math.PI * 2;
        const sinP = Math.sin(phi);
        const cosP = Math.cos(phi);
        const nx = -cosP * sinT;
        const ny = cosT;
        const nz = sinP * sinT;
        pushVertex(verts, nx * radius, ny * radius, nz * radius, nx, ny, nz, u, v, sinP, 0, cosP, 1);
      }
    }

    const row = ws + 1;
    for (let y = 0; y < hs; y++) {
      for (let x = 0; x < ws; x++) {
        const a = y * row + x;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        if (y !== 0) indices.push(a, c, b);
        if (y !== hs - 1) indices.push(b, c, d);
      }
    }
    return finalizeGeometry(verts, indices);
  },

  cylinder(radiusTop = 0.5, radiusBottom = 0.5, height = 1, radialSegments = 24): GeometryData {
    const segs = Math.max(3, Math.floor(radialSegments));
    const halfH = height * 0.5;
    const verts: number[] = [];
    const indices: number[] = [];
    const slope = (radiusBottom - radiusTop) / Math.max(height, 1e-5);

    for (let y = 0; y <= 1; y++) {
      const r = y === 0 ? radiusTop : radiusBottom;
      const py = y === 0 ? halfH : -halfH;
      for (let x = 0; x <= segs; x++) {
        const u = x / segs;
        const theta = u * Math.PI * 2;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);
        const nLen = Math.hypot(sinT, slope, cosT);
        pushVertex(
          verts,
          r * sinT, py, r * cosT,
          sinT / nLen, slope / nLen, cosT / nLen,
          u, y,
          cosT, 0, -sinT, 1,
        );
      }
    }
    const stride = segs + 1;
    for (let x = 0; x < segs; x++) {
      const a = x;
      const b = x + stride;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, b, d, b, c, d);
    }

    const addCap = (top: boolean, radius: number) => {
      if (radius <= 1e-6) return;
      const centerIdx = verts.length / VERTEX_FLOATS;
      const py = top ? halfH : -halfH;
      const ny = top ? 1 : -1;
      pushVertex(verts, 0, py, 0, 0, ny, 0, 0.5, 0.5, 1, 0, 0, 1);
      const ringStart = centerIdx + 1;
      for (let x = 0; x <= segs; x++) {
        const theta = (x / segs) * Math.PI * 2;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);
        pushVertex(verts, radius * sinT, py, radius * cosT, 0, ny, 0, sinT * 0.5 + 0.5, cosT * 0.5 + 0.5, 1, 0, 0, 1);
      }
      for (let x = 0; x < segs; x++) {
        if (top) indices.push(centerIdx, ringStart + x, ringStart + x + 1);
        else indices.push(centerIdx, ringStart + x + 1, ringStart + x);
      }
    };
    addCap(true, radiusTop);
    addCap(false, radiusBottom);
    return finalizeGeometry(verts, indices);
  },

  torus(radius = 0.7, tube = 0.24, radialSegments = 16, tubularSegments = 32): GeometryData {
    const rs = Math.max(3, Math.floor(radialSegments));
    const ts = Math.max(3, Math.floor(tubularSegments));
    const verts: number[] = [];
    const indices: number[] = [];

    for (let j = 0; j <= rs; j++) {
      const v = (j / rs) * Math.PI * 2;
      const cosV = Math.cos(v);
      const sinV = Math.sin(v);
      for (let i = 0; i <= ts; i++) {
        const u = (i / ts) * Math.PI * 2;
        const cosU = Math.cos(u);
        const sinU = Math.sin(u);
        const px = (radius + tube * cosV) * cosU;
        const py = tube * sinV;
        const pz = (radius + tube * cosV) * sinU;
        const nx = cosV * cosU;
        const ny = sinV;
        const nz = cosV * sinU;
        pushVertex(verts, px, py, pz, nx, ny, nz, i / ts, j / rs, -sinU, 0, cosU, 1);
      }
    }
    const row = ts + 1;
    for (let j = 0; j < rs; j++) {
      for (let i = 0; i < ts; i++) {
        const a = j * row + i;
        const b = a + row;
        const c = b + 1;
        const d = a + 1;
        indices.push(a, b, d, b, c, d);
      }
    }
    return finalizeGeometry(verts, indices);
  },

  icosahedron(radius = 0.6, detail = 0): GeometryData {
    const t = (1 + Math.sqrt(5)) * 0.5;
    const baseVerts: [number, number, number][] = [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
      [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
      [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
    ];
    let tris: [number, number, number][] = [
      [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
      [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
      [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
    ];

    const normPt = (p: [number, number, number]): [number, number, number] => {
      const l = Math.hypot(p[0], p[1], p[2]);
      return [p[0] / l, p[1] / l, p[2] / l];
    };
    const pts = baseVerts.map(normPt);

    for (let d = 0; d < Math.min(detail, 3); d++) {
      const next: [number, number, number][] = [];
      const midCache = new Map<string, number>();
      const mid = (a: number, b: number) => {
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        const hit = midCache.get(key);
        if (hit !== undefined) return hit;
        const pa = pts[a], pb = pts[b];
        const idx = pts.length;
        pts.push(normPt([(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5, (pa[2] + pb[2]) * 0.5]));
        midCache.set(key, idx);
        return idx;
      };
      for (const [a, b, c] of tris) {
        const ab = mid(a, b);
        const bc = mid(b, c);
        const ca = mid(c, a);
        next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
      }
      tris = next;
    }

    const verts: number[] = [];
    const indices: number[] = [];
    if (detail === 0) {
      for (const [ia, ib, ic] of tris) {
        const a = pts[ia], b = pts[ib], c = pts[ic];
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
        const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
        const fn = normPt([uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]);
        const helper: [number, number, number] = Math.abs(fn[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        const tn = normPt([
          helper[1] * fn[2] - helper[2] * fn[1],
          helper[2] * fn[0] - helper[0] * fn[2],
          helper[0] * fn[1] - helper[1] * fn[0],
        ]);
        const base = verts.length / VERTEX_FLOATS;
        pushVertex(verts, a[0] * radius, a[1] * radius, a[2] * radius, fn[0], fn[1], fn[2], 0, 0, tn[0], tn[1], tn[2], 1);
        pushVertex(verts, b[0] * radius, b[1] * radius, b[2] * radius, fn[0], fn[1], fn[2], 1, 0, tn[0], tn[1], tn[2], 1);
        pushVertex(verts, c[0] * radius, c[1] * radius, c[2] * radius, fn[0], fn[1], fn[2], 0.5, 1, tn[0], tn[1], tn[2], 1);
        indices.push(base, base + 1, base + 2);
      }
    } else {
      for (const p of pts) {
        const u = Math.atan2(p[2], p[0]) / (Math.PI * 2) + 0.5;
        const v = Math.acos(Math.max(-1, Math.min(1, p[1]))) / Math.PI;
        const helper: [number, number, number] = Math.abs(p[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        const tn = normPt([
          helper[1] * p[2] - helper[2] * p[1],
          helper[2] * p[0] - helper[0] * p[2],
          helper[0] * p[1] - helper[1] * p[0],
        ]);
        pushVertex(verts, p[0] * radius, p[1] * radius, p[2] * radius, p[0], p[1], p[2], u, v, tn[0], tn[1], tn[2], 1);
      }
      for (const [a, b, c] of tris) {
        indices.push(a, b, c);
      }
    }
    return finalizeGeometry(verts, indices);
  },

  cone(radius = 0.5, height = 1, radialSegments = 24): GeometryData {
    return this.cylinder(0, radius, height, radialSegments);
  },

  /** Watertight smooth capsule along +Y (`totalHeight = length + 2 * radius`) with UVs & MikkTSpace tangents. */
  capsule(radius = 0.35, length = 0.8, capSegments = 8, radialSegments = 24): GeometryData {
    const r = Math.max(1e-4, radius);
    const halfLen = Math.max(0, length) * 0.5;
    const cs = Math.max(2, Math.floor(capSegments));
    const rs = Math.max(3, Math.floor(radialSegments));
    const verts: number[] = [];
    const indices: number[] = [];

    // Profile rings from top pole (+Y) to bottom pole (-Y)
    const rings: Array<{ y: number; rad: number; ny: number; nr: number; v: number }> = [];
    const arcLen = Math.PI * r;
    const totalLen = Math.max(arcLen + length, 1e-4);
    for (let i = 0; i <= cs; i++) {
      const a = (i / cs) * (Math.PI * 0.5);
      rings.push({
        y: halfLen + Math.cos(a) * r,
        rad: Math.sin(a) * r,
        ny: Math.cos(a),
        nr: Math.sin(a),
        v: ((i / cs) * (arcLen * 0.5)) / totalLen,
      });
    }
    for (let i = 0; i <= cs; i++) {
      const a = (i / cs) * (Math.PI * 0.5);
      rings.push({
        y: -halfLen - Math.sin(a) * r,
        rad: Math.cos(a) * r,
        ny: -Math.sin(a),
        nr: Math.cos(a),
        v: (arcLen * 0.5 + length + (i / cs) * (arcLen * 0.5)) / totalLen,
      });
    }

    for (const ring of rings) {
      for (let x = 0; x <= rs; x++) {
        const u = x / rs;
        const phi = u * Math.PI * 2;
        const s = Math.sin(phi);
        const c = Math.cos(phi);
        pushVertex(
          verts,
          ring.rad * s, ring.y, ring.rad * c,
          ring.nr * s, ring.ny, ring.nr * c,
          u, ring.v,
          c, 0, -s, 1,
        );
      }
    }

    const row = rs + 1;
    for (let y = 0; y < rings.length - 1; y++) {
      for (let x = 0; x < rs; x++) {
        const a = y * row + x;
        const b = a + row;
        const c = b + 1;
        const d = a + 1;
        if (y > 0) indices.push(a, b, d);
        if (y < rings.length - 2) indices.push(b, c, d);
      }
    }
    return finalizeGeometry(verts, indices);
  },

  /** Flat circular disk in the XZ plane facing +Y. */
  circle(radius = 0.5, segments = 32): GeometryData {
    const r = Math.max(1e-4, radius);
    const segs = Math.max(3, Math.floor(segments));
    const verts: number[] = [];
    const indices: number[] = [];
    pushVertex(verts, 0, 0, 0, 0, 1, 0, 0.5, 0.5, 1, 0, 0, 1);
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const s = Math.sin(a);
      const c = Math.cos(a);
      pushVertex(verts, r * s, 0, r * c, 0, 1, 0, s * 0.5 + 0.5, c * 0.5 + 0.5, 1, 0, 0, 1);
    }
    for (let i = 0; i < segs; i++) {
      indices.push(0, 1 + i, 2 + i);
    }
    return finalizeGeometry(verts, indices);
  },

  /** Flat annular ring in the XZ plane facing +Y. */
  ring(innerRadius = 0.35, outerRadius = 0.7, thetaSegments = 32): GeometryData {
    const rIn = Math.max(0, Math.min(innerRadius, outerRadius));
    const rOut = Math.max(rIn + 1e-4, outerRadius);
    const segs = Math.max(3, Math.floor(thetaSegments));
    const verts: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const a = u * Math.PI * 2;
      const s = Math.sin(a);
      const c = Math.cos(a);
      pushVertex(verts, rIn * s, 0, rIn * c, 0, 1, 0, (rIn / rOut) * s * 0.5 + 0.5, (rIn / rOut) * c * 0.5 + 0.5, 1, 0, 0, 1);
      pushVertex(verts, rOut * s, 0, rOut * c, 0, 1, 0, s * 0.5 + 0.5, c * 0.5 + 0.5, 1, 0, 0, 1);
    }
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, d, a, d, c);
    }
    return finalizeGeometry(verts, indices);
  },
};

/**
 * Merges multiple `GeometryData` meshes into one unified GPU vertex/index buffer for single-draw-call batching,
 * preserving optional `COLOR_0` per-vertex colors (padding uncolored parts with `[1, 1, 1, 1]`).
 */
export function mergeGeometries(geometries: readonly GeometryData[]): GeometryData {
  let totalVerts = 0;
  let totalIndices = 0;
  let anyColors = false;
  for (const g of geometries) {
    totalVerts += g.vertexCount;
    totalIndices += g.indexCount;
    if (g.colors && g.colors.length >= g.vertexCount * 3) anyColors = true;
  }
  const vertices = new Float32Array(totalVerts * VERTEX_FLOATS);
  const indices = new Uint32Array(totalIndices);
  const colors = anyColors ? new Float32Array(totalVerts * 4) : undefined;

  let vOffset = 0;
  let iOffset = 0;
  for (const g of geometries) {
    vertices.set(g.vertices.subarray(0, g.vertexCount * VERTEX_FLOATS), vOffset * VERTEX_FLOATS);
    for (let k = 0; k < g.indexCount; k++) {
      indices[iOffset + k] = g.indices[k] + vOffset;
    }
    if (colors) {
      const dstBase = vOffset * 4;
      if (g.colors && g.colors.length >= g.vertexCount * 4) {
        colors.set(g.colors.subarray(0, g.vertexCount * 4), dstBase);
      } else if (g.colors && g.colors.length >= g.vertexCount * 3) {
        for (let v = 0; v < g.vertexCount; v++) {
          colors[dstBase + v * 4] = g.colors[v * 3];
          colors[dstBase + v * 4 + 1] = g.colors[v * 3 + 1];
          colors[dstBase + v * 4 + 2] = g.colors[v * 3 + 2];
          colors[dstBase + v * 4 + 3] = 1.0;
        }
      } else {
        colors.fill(1.0, dstBase, dstBase + g.vertexCount * 4);
      }
    }
    vOffset += g.vertexCount;
    iOffset += g.indexCount;
  }
  return {
    vertices,
    indices,
    bounds: computeBoundingSphereFromVertices(vertices),
    vertexCount: totalVerts,
    indexCount: totalIndices,
    ...(colors ? { colors } : {}),
  };
}
