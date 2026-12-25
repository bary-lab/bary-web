/**
 * Generates authentic, spec-compliant binary glTF 2.0 (.glb) assets with real zlib-compressed
 * embedded PNG albedo & normal textures and multi-node hierarchies for GLB Studio and
 * Ferrum vs Three.js GLTFLoader parse benchmarks.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(__dirname, '../public/models');
mkdirSync(outDir, { recursive: true });

// ============================================================================
// Minimal valid PNG encoder (RGBA 8-bit, real CRC32 + zlib IDAT)
// ============================================================================

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([len, typeBytes, data, crcBuf]);
}
function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeBrushedMetalAlbedoPNG(size = 256) {
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const panelX = Math.abs(((u * 4) % 1) - 0.5) > 0.47 ? 0.55 : 1.0;
      const panelY = Math.abs(((v * 4) % 1) - 0.5) > 0.47 ? 0.55 : 1.0;
      const seam = Math.min(panelX, panelY);
      const grain = 0.92 + 0.08 * Math.sin(y * 1.9 + Math.sin(x * 0.15) * 2.5);
      const stripe = ((Math.floor(u * 8) + Math.floor(v * 8)) & 1) === 0 ? 1.0 : 0.88;
      const accent = Math.abs(v - 0.5) < 0.045 ? 1 : 0;
      const i = (y * size + x) * 4;
      if (accent) {
        rgba[i] = Math.round(238 * seam);
        rgba[i + 1] = Math.round(145 * seam);
        rgba[i + 2] = Math.round(32 * seam);
      } else {
        const base = Math.round(196 * seam * grain * stripe);
        rgba[i] = Math.min(255, Math.round(base * 0.94));
        rgba[i + 1] = Math.min(255, Math.round(base * 0.98));
        rgba[i + 2] = Math.min(255, Math.round(base * 1.06));
      }
      rgba[i + 3] = 255;
    }
  }
  return encodePNG(size, size, rgba);
}

function makePanelNormalPNG(size = 256) {
  const rgba = Buffer.alloc(size * size * 4);
  const heightAt = (x, y) => {
    const u = (x % size) / size;
    const v = (y % size) / size;
    const gx = Math.abs(((u * 4) % 1) - 0.5);
    const gy = Math.abs(((v * 4) % 1) - 0.5);
    const groove = gx > 0.465 || gy > 0.465 ? -0.45 : 0.0;
    const micro = 0.06 * Math.sin(u * Math.PI * 32) * Math.cos(v * Math.PI * 32);
    return groove + micro;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (heightAt(x + 1, y) - heightAt(x - 1 + size, y)) * 2.8;
      const dy = (heightAt(x, y + 1) - heightAt(x, y - 1 + size)) * 2.8;
      const len = Math.hypot(-dx, -dy, 1);
      const nx = (-dx / len) * 0.5 + 0.5;
      const ny = (-dy / len) * 0.5 + 0.5;
      const nz = (1 / len) * 0.5 + 0.5;
      const i = (y * size + x) * 4;
      rgba[i] = Math.round(nx * 255);
      rgba[i + 1] = Math.round(ny * 255);
      rgba[i + 2] = Math.round(nz * 255);
      rgba[i + 3] = 255;
    }
  }
  return encodePNG(size, size, rgba);
}

// ============================================================================
// Geometry builders returning { positions: Float32Array, normals, uvs, indices: Uint32Array }
// ============================================================================

function makeTorusMesh(R, r, segU, segV) {
  const pos = [], norm = [], uv = [], idx = [];
  for (let j = 0; j <= segV; j++) {
    const v = (j / segV) * Math.PI * 2;
    const cv = Math.cos(v), sv = Math.sin(v);
    for (let i = 0; i <= segU; i++) {
      const u = (i / segU) * Math.PI * 2;
      const cu = Math.cos(u), su = Math.sin(u);
      pos.push((R + r * cv) * cu, r * sv, (R + r * cv) * su);
      norm.push(cv * cu, sv, cv * su);
      uv.push((i / segU) * 3, j / segV);
    }
  }
  const row = segU + 1;
  for (let j = 0; j < segV; j++) {
    for (let i = 0; i < segU; i++) {
      const a = j * row + i, b = a + row, c = b + 1, d = a + 1;
      idx.push(a, d, b, b, d, c);
    }
  }
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(norm),
    uvs: new Float32Array(uv),
    indices: new Uint32Array(idx),
  };
}

function makeSphereMesh(radius, ws, hs) {
  const pos = [], norm = [], uv = [], idx = [];
  for (let y = 0; y <= hs; y++) {
    const v = y / hs, theta = v * Math.PI;
    const st = Math.sin(theta), ct = Math.cos(theta);
    for (let x = 0; x <= ws; x++) {
      const u = x / ws, phi = u * Math.PI * 2;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      const nx = -cp * st, ny = ct, nz = sp * st;
      pos.push(nx * radius, ny * radius, nz * radius);
      norm.push(nx, ny, nz);
      uv.push(u * 2, v);
    }
  }
  const row = ws + 1;
  for (let y = 0; y < hs; y++) {
    for (let x = 0; x < ws; x++) {
      const a = y * row + x, b = a + 1, c = a + row, d = c + 1;
      if (y !== 0) idx.push(a, c, b);
      if (y !== hs - 1) idx.push(b, c, d);
    }
  }
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(norm),
    uvs: new Float32Array(uv),
    indices: new Uint32Array(idx),
  };
}

function makeCylinderMesh(rTop, rBot, h, segs) {
  const pos = [], norm = [], uv = [], idx = [];
  const half = h * 0.5;
  const slope = (rBot - rTop) / Math.max(h, 1e-5);
  for (let y = 0; y <= 1; y++) {
    const r = y === 0 ? rTop : rBot;
    const py = y === 0 ? half : -half;
    for (let x = 0; x <= segs; x++) {
      const u = x / segs, th = u * Math.PI * 2;
      const st = Math.sin(th), ct = Math.cos(th);
      const nl = Math.hypot(st, slope, ct);
      pos.push(r * st, py, r * ct);
      norm.push(st / nl, slope / nl, ct / nl);
      uv.push(u * 2, y);
    }
  }
  const row = segs + 1;
  for (let x = 0; x < segs; x++) {
    idx.push(x, x + row, x + 1, x + row, x + row + 1, x + 1);
  }
  const addCap = (top, r) => {
    const cIdx = pos.length / 3;
    const py = top ? half : -half, ny = top ? 1 : -1;
    pos.push(0, py, 0); norm.push(0, ny, 0); uv.push(0.5, 0.5);
    const start = cIdx + 1;
    for (let x = 0; x <= segs; x++) {
      const th = (x / segs) * Math.PI * 2;
      pos.push(r * Math.sin(th), py, r * Math.cos(th));
      norm.push(0, ny, 0);
      uv.push(Math.sin(th) * 0.5 + 0.5, Math.cos(th) * 0.5 + 0.5);
    }
    for (let x = 0; x < segs; x++) {
      if (top) idx.push(cIdx, start + x, start + x + 1);
      else idx.push(cIdx, start + x + 1, start + x);
    }
  };
  addCap(true, rTop);
  addCap(false, rBot);
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(norm),
    uvs: new Float32Array(uv),
    indices: new Uint32Array(idx),
  };
}

function makeBoxMesh(w, h, d) {
  const hx = w / 2, hy = h / 2, hz = d / 2;
  const pos = [], norm = [], uv = [], idx = [];
  const faces = [
    [[[-hx,-hy,hz],[hx,-hy,hz],[hx,hy,hz],[-hx,hy,hz]], [0,0,1]],
    [[[hx,-hy,-hz],[-hx,-hy,-hz],[-hx,hy,-hz],[hx,hy,-hz]], [0,0,-1]],
    [[[hx,-hy,hz],[hx,-hy,-hz],[hx,hy,-hz],[hx,hy,hz]], [1,0,0]],
    [[[-hx,-hy,-hz],[-hx,-hy,hz],[-hx,hy,hz],[-hx,hy,-hz]], [-1,0,0]],
    [[[-hx,hy,hz],[hx,hy,hz],[hx,hy,-hz],[-hx,hy,-hz]], [0,1,0]],
    [[[-hx,-hy,-hz],[hx,-hy,-hz],[hx,-hy,hz],[-hx,-hy,hz]], [0,-1,0]],
  ];
  const fuv = [[0,1],[1,1],[1,0],[0,0]];
  for (const [corners, n] of faces) {
    const base = pos.length / 3;
    for (let i = 0; i < 4; i++) {
      pos.push(...corners[i]);
      norm.push(...n);
      uv.push(...fuv[i]);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(norm),
    uvs: new Float32Array(uv),
    indices: new Uint32Array(idx),
  };
}

// ============================================================================
// GLB 2.0 Packer
// ============================================================================

function packGLB({ meshes, materials, images, nodes }) {
  const chunks = [];
  let binOffset = 0;
  const bufferViews = [];
  const accessors = [];

  const appendBuf = (buf) => {
    const pad = (4 - (buf.length % 4)) % 4;
    const aligned = pad ? Buffer.concat([buf, Buffer.alloc(pad)]) : buf;
    const bvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: binOffset, byteLength: buf.length });
    chunks.push(aligned);
    binOffset += aligned.length;
    return bvIdx;
  };

  const computeMinMax = (arr) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < arr.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (arr[i + k] < min[k]) min[k] = arr[i + k];
        if (arr[i + k] > max[k]) max[k] = arr[i + k];
      }
    }
    return { min, max };
  };

  const gltfMeshes = meshes.map((m) => {
    const posBV = appendBuf(Buffer.from(m.geo.positions.buffer, m.geo.positions.byteOffset, m.geo.positions.byteLength));
    const normBV = appendBuf(Buffer.from(m.geo.normals.buffer, m.geo.normals.byteOffset, m.geo.normals.byteLength));
    const uvBV = appendBuf(Buffer.from(m.geo.uvs.buffer, m.geo.uvs.byteOffset, m.geo.uvs.byteLength));
    const idxBV = appendBuf(Buffer.from(m.geo.indices.buffer, m.geo.indices.byteOffset, m.geo.indices.byteLength));

    const vCount = m.geo.positions.length / 3;
    const { min, max } = computeMinMax(m.geo.positions);

    const posAcc = accessors.length;
    accessors.push({ bufferView: posBV, componentType: 5126, count: vCount, type: 'VEC3', min, max });
    const normAcc = accessors.length;
    accessors.push({ bufferView: normBV, componentType: 5126, count: vCount, type: 'VEC3' });
    const uvAcc = accessors.length;
    accessors.push({ bufferView: uvBV, componentType: 5126, count: vCount, type: 'VEC2' });
    const idxAcc = accessors.length;
    accessors.push({ bufferView: idxBV, componentType: 5125, count: m.geo.indices.length, type: 'SCALAR' });

    return {
      name: m.name,
      primitives: [
        {
          attributes: { POSITION: posAcc, NORMAL: normAcc, TEXCOORD_0: uvAcc },
          indices: idxAcc,
          material: m.material,
        },
      ],
    };
  });

  const gltfImages = [];
  const gltfTextures = [];
  for (const img of images) {
    const bv = appendBuf(img.png);
    const imgIdx = gltfImages.length;
    gltfImages.push({ bufferView: bv, mimeType: 'image/png' });
    gltfTextures.push({ source: imgIdx });
  }

  const rootNodes = [];
  const childSet = new Set();
  for (const n of nodes) {
    if (n.children) for (const c of n.children) childSet.add(c);
  }
  for (let i = 0; i < nodes.length; i++) {
    if (!childSet.has(i)) rootNodes.push(i);
  }

  const gltfJson = {
    asset: { version: '2.0', generator: 'Ferrum 1.0 Asset Builder' },
    scene: 0,
    scenes: [{ nodes: rootNodes }],
    nodes,
    materials,
    textures: gltfTextures,
    images: gltfImages,
    meshes: gltfMeshes,
    buffers: [{ byteLength: binOffset }],
    bufferViews,
    accessors,
  };

  let jsonBuf = Buffer.from(JSON.stringify(gltfJson), 'utf8');
  const jPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jPad, 0x20)]);

  const binBuf = Buffer.concat(chunks);
  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4);

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);

  return Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
}

// ============================================================================
// 1. Build `ferrum-foundry-core.glb` (Studio Hero Asset)
// ============================================================================

const albedoPng = makeBrushedMetalAlbedoPNG(256);
const normalPng = makePanelNormalPNG(256);

const foundryGlb = packGLB({
  images: [{ png: albedoPng }, { png: normalPng }],
  materials: [
    // 0: Anodized titanium with brushed albedo + panel normal map
    {
      name: 'BrushedTitanium',
      pbrMetallicRoughness: {
        baseColorFactor: [0.95, 0.97, 1.0, 1.0],
        metallicFactor: 0.88,
        roughnessFactor: 0.28,
        baseColorTexture: { index: 0 },
      },
      normalTexture: { index: 1 },
    },
    // 1: Forged copper-bronze outer gimbal
    {
      name: 'ForgedBronze',
      pbrMetallicRoughness: {
        baseColorFactor: [0.92, 0.56, 0.26, 1.0],
        metallicFactor: 0.92,
        roughnessFactor: 0.22,
      },
      normalTexture: { index: 1 },
    },
    // 2: Matte obsidian base pedestal
    {
      name: 'MatteObsidian',
      pbrMetallicRoughness: {
        baseColorFactor: [0.16, 0.19, 0.24, 1.0],
        metallicFactor: 0.35,
        roughnessFactor: 0.62,
      },
    },
    // 3: Luminous amber plasma core
    {
      name: 'TungstenCore',
      pbrMetallicRoughness: {
        baseColorFactor: [1.0, 0.72, 0.28, 1.0],
        metallicFactor: 0.2,
        roughnessFactor: 0.15,
      },
      emissiveFactor: [1.4, 0.65, 0.12],
    },
  ],
  meshes: [
    { name: 'Pedestal', geo: makeCylinderMesh(2.5, 3.1, 0.65, 48), material: 2 },
    { name: 'OuterGimbal', geo: makeTorusMesh(2.65, 0.22, 64, 24), material: 1 },
    { name: 'InnerGimbal', geo: makeTorusMesh(1.92, 0.18, 56, 20), material: 0 },
    { name: 'CoreOrb', geo: makeSphereMesh(0.88, 40, 28), material: 3 },
    { name: 'TurbineVane', geo: makeBoxMesh(0.32, 1.55, 0.14), material: 0 },
    { name: 'PylonCap', geo: makeCylinderMesh(0.18, 0.28, 0.5, 20), material: 1 },
  ],
  nodes: [
    { name: 'Root', translation: [0, 0, 0], children: [1, 2, 3, 4] },
    { name: 'PedestalNode', mesh: 0, translation: [0, 0.325, 0] },
    { name: 'OuterGimbalNode', mesh: 1, translation: [0, 3.35, 0], rotation: [0.35, 0.15, 0.0, 0.924] },
    {
      name: 'InnerGimbalAssembly',
      mesh: 2,
      translation: [0, 3.35, 0],
      rotation: [-0.4, 0.45, 0.2, 0.774],
      children: [5, 6, 7, 8, 9, 10],
    },
    { name: 'CoreOrbNode', mesh: 3, translation: [0, 3.35, 0] },
    // 6 radially arrayed vanes parented to InnerGimbalAssembly
    ...Array.from({ length: 6 }, (_, i) => {
      const a = (i / 6) * Math.PI * 2;
      const r = 1.92;
      return {
        name: `Vane_${i}`,
        mesh: 4,
        translation: [Math.cos(a) * r, 0, Math.sin(a) * r],
        rotation: [0, Math.sin(-a * 0.5), 0, Math.cos(-a * 0.5)],
      };
    }),
  ],
});

writeFileSync(resolve(outDir, 'ferrum-foundry-core.glb'), foundryGlb);

// ============================================================================
// 2. Build `benchmark-complex.glb` (~65,000 triangles across 16 PBR meshes)
// ============================================================================

const complexMeshes = [];
const complexNodes = [];
const complexMats = [];
for (let m = 0; m < 8; m++) {
  const hue = m / 8;
  complexMats.push({
    name: `Alloy_${m}`,
    pbrMetallicRoughness: {
      baseColorFactor: [
        0.5 + 0.45 * Math.cos(hue * Math.PI * 2),
        0.5 + 0.45 * Math.cos((hue + 0.33) * Math.PI * 2),
        0.5 + 0.45 * Math.cos((hue + 0.66) * Math.PI * 2),
        1.0,
      ],
      metallicFactor: 0.75,
      roughnessFactor: 0.22 + (m % 4) * 0.15,
      baseColorTexture: { index: 0 },
    },
    normalTexture: { index: 1 },
  });
}

// 16 dense meshes (~4,096 tris each -> ~65,536 triangles total)
for (let i = 0; i < 16; i++) {
  const geo = i % 2 === 0 ? makeTorusMesh(1.2, 0.38, 64, 32) : makeSphereMesh(0.95, 64, 32);
  complexMeshes.push({ name: `DenseMesh_${i}`, geo, material: i % 8 });
  const a = (i / 16) * Math.PI * 2;
  complexNodes.push({
    name: `Node_${i}`,
    mesh: i,
    translation: [Math.cos(a) * 6, (i % 3 - 1) * 1.5, Math.sin(a) * 6],
  });
}

const complexGlb = packGLB({
  images: [{ png: albedoPng }, { png: normalPng }],
  materials: complexMats,
  meshes: complexMeshes,
  nodes: complexNodes,
});

writeFileSync(resolve(outDir, 'benchmark-complex.glb'), complexGlb);

console.log(
  `[assets] Generated ferrum-foundry-core.glb (${(foundryGlb.length / 1024).toFixed(1)} KB) and benchmark-complex.glb (${(complexGlb.length / 1024).toFixed(1)} KB)`,
);
