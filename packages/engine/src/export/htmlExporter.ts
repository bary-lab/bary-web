import { serializeSceneIR, type BarySceneIR } from '../ir/schema.js';
import { verifySceneIR, type VerifyReport } from '../verify/verify3d.js';

export interface ExportHTMLOptions {
  /** HTML `<title>` override (defaults to `ir.meta.name`). */
  title?: string;
  /** Run and embed `verify-3d` badge & report inside the viewer (default: true). */
  includeVerifyReport?: boolean;
  /** Start with the live IR Code drawer expanded (default: false). */
  initialCodeDrawerOpen?: boolean;
}

export interface ExportHTMLResult {
  html: string;
  rawBytes: number;
  verifyReport: VerifyReport;
}

export interface ExportHTMLMetricsResult extends ExportHTMLResult {
  gzipBytes: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely embeds JSON inside `<script type="application/json">` preventing `</script>` breakouts.
 */
function escapeScriptJson(json: string): string {
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Measures exact gzipped UTF-8 byte size using Web Standard `CompressionStream('gzip')`
 * (available natively in modern browsers and Node.js 18+).
 */
export async function measureGzipBytes(text: string): Promise<number> {
  const bytes = new TextEncoder().encode(text);
  const CS = (globalThis as unknown as { CompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array> })
    .CompressionStream;
  if (typeof CS !== 'function') {
    return bytes.byteLength;
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new CS('gzip'));
  const reader = stream.getReader();
  let total = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
  }
  return total;
}

const VIEWER_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden;background:#0b0e14;color:#e6edf7;font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
#app{position:relative;width:100%;height:100%}
canvas{display:block;width:100%;height:100%;cursor:grab;touch-action:none}
canvas:active{cursor:grabbing}
.hud{position:fixed;top:14px;left:14px;display:flex;flex-direction:column;gap:8px;pointer-events:none;z-index:10;max-width:360px}
.card{background:rgba(12,16,24,.78);backdrop-filter:blur(10px);border:1px solid rgba(148,163,184,.22);border-radius:10px;padding:10px 13px;pointer-events:auto;box-shadow:0 8px 28px rgba(0,0,0,.4)}
.title{font-size:13px;font-weight:600;letter-spacing:.01em;display:flex;align-items:center;gap:8px}
.sub{font-size:11px;color:#94a3b8;margin-top:4px;display:flex;gap:10px;flex-wrap:wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:700;letter-spacing:.03em;font-family:ui-monospace,monospace}
.pass{background:rgba(16,185,129,.18);color:#34d399;border:1px solid rgba(52,211,153,.4)}
.fail{background:rgba(244,63,94,.18);color:#fb7185;border:1px solid rgba(251,113,133,.4)}
.mode{background:rgba(56,189,248,.16);color:#38bdf8;border:1px solid rgba(56,189,248,.35)}
.toolbar{position:fixed;top:14px;right:14px;display:flex;gap:6px;z-index:20}
button{background:rgba(15,23,42,.82);color:#e2e8f0;border:1px solid rgba(148,163,184,.28);border-radius:8px;padding:7px 11px;font-size:11px;font-weight:600;cursor:pointer;backdrop-filter:blur(8px);transition:all .15s}
button:hover{border-color:#38bdf8;color:#fff;background:rgba(30,41,59,.92)}
button.active{background:rgba(14,165,233,.22);border-color:#38bdf8;color:#7dd3fc}
.hint{position:fixed;left:14px;bottom:14px;font-size:11px;color:#94a3b8;background:rgba(12,16,24,.68);border:1px solid rgba(148,163,184,.18);border-radius:8px;padding:6px 10px;pointer-events:none}
.drawer{position:fixed;top:54px;right:14px;bottom:14px;width:min(460px,calc(100vw - 28px));background:rgba(10,14,22,.94);backdrop-filter:blur(14px);border:1px solid rgba(148,163,184,.25);border-radius:12px;display:flex;flex-direction:column;z-index:18;transform:translateX(calc(100% + 24px));transition:transform .2s ease;overflow:hidden}
.drawer.open{transform:translateX(0)}
.drawer-head{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid rgba(148,163,184,.18);font-size:12px;font-weight:600}
.drawer pre{flex:1;overflow:auto;padding:12px;font-size:11px;line-height:1.45;color:#cbd5e1;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre}
`.trim();

const VIEWER_SCRIPT = `
(() => {
  const ir = JSON.parse(document.getElementById('bary-scene-ir').textContent);
  const report = JSON.parse(document.getElementById('bary-verify-report').textContent);
  const canvas = document.getElementById('viewport');
  const fpsEl = document.getElementById('hud-fps');
  const modeEl = document.getElementById('hud-mode');
  const statsEl = document.getElementById('hud-stats');
  const drawer = document.getElementById('ir-drawer');
  const codePre = document.getElementById('ir-code');
  const btnDrawer = document.getElementById('btn-drawer');
  const btnOrbit = document.getElementById('btn-orbit');
  const btnReset = document.getElementById('btn-reset');
  const btnCopy = document.getElementById('btn-copy');

  codePre.textContent = JSON.stringify(ir, null, 2);
  btnDrawer.onclick = () => { drawer.classList.toggle('open'); btnDrawer.classList.toggle('active'); };
  btnCopy.onclick = () => { navigator.clipboard?.writeText(codePre.textContent); btnCopy.textContent = 'Copied'; setTimeout(() => (btnCopy.textContent = 'Copy IR'), 1200); };

  // Math utilities
  const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0]/l, v[1]/l, v[2]/l]; };
  const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const mul4 = (a, b) => {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      const b0=b[c*4],b1=b[c*4+1],b2=b[c*4+2],b3=b[c*4+3];
      o[c*4]=a[0]*b0+a[4]*b1+a[8]*b2+a[12]*b3;
      o[c*4+1]=a[1]*b0+a[5]*b1+a[9]*b2+a[13]*b3;
      o[c*4+2]=a[2]*b0+a[6]*b1+a[10]*b2+a[14]*b3;
      o[c*4+3]=a[3]*b0+a[7]*b1+a[11]*b2+a[15]*b3;
    }
    return o;
  };
  const trsMat = (p, q, s) => {
    const ql = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    const x=q[0]/ql, y=q[1]/ql, z=q[2]/ql, w=q[3]/ql;
    const x2=x+x, y2=y+y, z2=z+z, xx=x*x2, xy=x*y2, xz=x*z2, yy=y*y2, yz=y*z2, zz=z*z2, wx=w*x2, wy=w*y2, wz=w*z2;
    return new Float32Array([
      (1-(yy+zz))*s[0], (xy+wz)*s[0], (xz-wy)*s[0], 0,
      (xy-wz)*s[1], (1-(xx+zz))*s[1], (yz+wx)*s[1], 0,
      (xz+wy)*s[2], (yz-wx)*s[2], (1-(xx+yy))*s[2], 0,
      p[0], p[1], p[2], 1
    ]);
  };
  const lookAt = (eye, tgt, up) => {
    const f = norm3([tgt[0]-eye[0], tgt[1]-eye[1], tgt[2]-eye[2]]);
    const s = norm3(cross(f, up));
    const u = cross(s, f);
    return new Float32Array([
      s[0], u[0], -f[0], 0,
      s[1], u[1], -f[1], 0,
      s[2], u[2], -f[2], 0,
      -dot(s, eye), -dot(u, eye), dot(f, eye), 1
    ]);
  };
  const persp = (fovDeg, aspect, near, far) => {
    const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
    const nf = 1 / (near - far);
    const o = new Float32Array(16);
    o[0] = f / Math.max(aspect, 1e-4); o[5] = f; o[10] = far * nf; o[11] = -1; o[14] = far * near * nf;
    return o;
  };
  const xformPt = (m, p) => [m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12], m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13], m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]];
  const xformDir = (m, d) => norm3([m[0]*d[0]+m[4]*d[1]+m[8]*d[2], m[1]*d[0]+m[5]*d[1]+m[9]*d[2], m[2]*d[0]+m[6]*d[1]+m[10]*d[2]]);

  // Procedural mesh generators -> { pos: [x,y,z][], norm: [x,y,z][], idx: number[] }
  function buildMesh(g) {
    const p = g.params || {};
    const pos = [], norm = [], idx = [];
    const pushQuad = (c, n) => {
      const b = pos.length;
      for (const v of c) { pos.push(v); norm.push(n); }
      idx.push(b, b+1, b+2, b, b+2, b+3);
    };
    if (g.kind === 'meshInline' && Array.isArray(p.positions) && p.positions.length >= 9) {
      const vc = Math.floor(p.positions.length / 3);
      for (let i = 0; i < vc; i++) {
        pos.push([p.positions[i*3], p.positions[i*3+1], p.positions[i*3+2]]);
        norm.push(Array.isArray(p.normals) && p.normals.length >= (i+1)*3 ? [p.normals[i*3], p.normals[i*3+1], p.normals[i*3+2]] : [0, 1, 0]);
      }
      if (Array.isArray(p.indices) && p.indices.length >= 3) {
        for (let i = 0; i < p.indices.length; i++) idx.push(p.indices[i]);
      } else {
        for (let i = 0; i < vc; i++) idx.push(i);
      }
    } else if (g.kind === 'box' || g.kind === 'gltfRef' || g.kind === 'meshInline') {
      const bMin = g.boundsMin, bMax = g.boundsMax, sz = Array.isArray(p.size) ? p.size : null;
      const w = p.width ?? (sz ? sz[0] : (bMin && bMax ? bMax[0]-bMin[0] : 1));
      const h = p.height ?? (sz ? sz[1] : (bMin && bMax ? bMax[1]-bMin[1] : 1));
      const d = p.depth ?? (sz ? sz[2] : (bMin && bMax ? bMax[2]-bMin[2] : 1));
      const hx=w/2, hy=h/2, hz=d/2;
      pushQuad([[-hx,-hy,hz],[hx,-hy,hz],[hx,hy,hz],[-hx,hy,hz]], [0,0,1]);
      pushQuad([[hx,-hy,-hz],[-hx,-hy,-hz],[-hx,hy,-hz],[hx,hy,-hz]], [0,0,-1]);
      pushQuad([[hx,-hy,hz],[hx,-hy,-hz],[hx,hy,-hz],[hx,hy,hz]], [1,0,0]);
      pushQuad([[-hx,-hy,-hz],[-hx,-hy,hz],[-hx,hy,hz],[-hx,hy,-hz]], [-1,0,0]);
      pushQuad([[-hx,hy,hz],[hx,hy,hz],[hx,hy,-hz],[-hx,hy,-hz]], [0,1,0]);
      pushQuad([[-hx,-hy,-hz],[hx,-hy,-hz],[hx,-hy,hz],[-hx,-hy,hz]], [0,-1,0]);
    } else if (g.kind === 'plane') {
      const hx=(p.width??10)/2, hz=(p.depth??p.height??10)/2;
      pushQuad([[-hx,0,hz],[hx,0,hz],[hx,0,-hz],[-hx,0,-hz]], [0,1,0]);
    } else if (g.kind === 'sphere') {
      const r=p.radius??0.5, ws=18, hs=12;
      for (let y=0; y<=hs; y++) {
        const th=(y/hs)*Math.PI, st=Math.sin(th), ct=Math.cos(th);
        for (let x=0; x<=ws; x++) {
          const ph=(x/ws)*Math.PI*2, nx=-Math.cos(ph)*st, ny=ct, nz=Math.sin(ph)*st;
          pos.push([nx*r, ny*r, nz*r]); norm.push([nx, ny, nz]);
        }
      }
      const row=ws+1;
      for (let y=0; y<hs; y++) for (let x=0; x<ws; x++) {
        const a=y*row+x, b=a+1, c=a+row, d=c+1;
        if (y!==0) idx.push(a,c,b);
        if (y!==hs-1) idx.push(b,c,d);
      }
    } else if (g.kind === 'cylinder') {
      const rt=p.radiusTop??p.radius??0.5, rb=p.radiusBottom??p.radius??0.5, hh=(p.height??1)/2, seg=20;
      const sl=(rb-rt)/Math.max(hh*2, 1e-4);
      for (let y=0; y<=1; y++) {
        const r=y?rb:rt, py=y?-hh:hh;
        for (let i=0; i<=seg; i++) {
          const a=(i/seg)*Math.PI*2, s=Math.sin(a), c=Math.cos(a), n=norm3([s,sl,c]);
          pos.push([r*s, py, r*c]); norm.push(n);
        }
      }
      const st=seg+1;
      for (let i=0; i<seg; i++) idx.push(i, i+st, i+1, i+st, i+st+1, i+1);
      const cap = (top, r) => {
        if (r<=1e-5) return;
        const ci=pos.length, py=top?hh:-hh, ny=top?1:-1;
        pos.push([0,py,0]); norm.push([0,ny,0]);
        const rs=ci+1;
        for (let i=0; i<=seg; i++) { const a=(i/seg)*Math.PI*2; pos.push([r*Math.sin(a), py, r*Math.cos(a)]); norm.push([0,ny,0]); }
        for (let i=0; i<seg; i++) idx.push(ci, top?rs+i:rs+i+1, top?rs+i+1:rs+i);
      };
      cap(true, rt); cap(false, rb);
    } else if (g.kind === 'torus') {
      const R=p.majorRadius??p.radius??0.7, t=p.minorRadius??p.tube??0.24, rs=12, ts=24;
      for (let j=0; j<=rs; j++) {
        const v=(j/rs)*Math.PI*2, cv=Math.cos(v), sv=Math.sin(v);
        for (let i=0; i<=ts; i++) {
          const u=(i/ts)*Math.PI*2, cu=Math.cos(u), su=Math.sin(u);
          pos.push([(R+t*cv)*cu, t*sv, (R+t*cv)*su]);
          norm.push([cv*cu, sv, cv*su]);
        }
      }
      const row=ts+1;
      for (let j=0; j<rs; j++) for (let i=0; i<ts; i++) {
        const a=j*row+i, b=a+row, c=b+1, d=a+1;
        idx.push(a,b,d,b,c,d);
      }
    }
    return { pos, norm, idx };
  }

  // World hierarchy & flat draw list
  const matMap = new Map(ir.materials.map((m) => [m.id, m]));
  const nodeMap = new Map(ir.nodes.map((n) => [n.id, n]));
  const wmCache = new Map();
  const getWM = (id, seen = new Set()) => {
    if (wmCache.has(id)) return wmCache.get(id);
    if (seen.has(id)) return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
    seen.add(id);
    const n = nodeMap.get(id);
    const lm = trsMat(n.position, n.rotationQuat, n.scale);
    const wm = n.parentId && nodeMap.has(n.parentId) ? mul4(getWM(n.parentId, seen), lm) : lm;
    wmCache.set(id, wm);
    return wm;
  };

  const drawables = [];
  let totalTris = 0;
  for (const n of ir.nodes) {
    if (!n.visible || !n.geometry) continue;
    const wm = getWM(n.id);
    const mesh = buildMesh(n.geometry);
    const mat = matMap.get(n.materialId) || { baseColor:[0.75,0.78,0.84,1], metallic:0.2, roughness:0.5, emissive:[0,0,0], emissiveStrength:1 };
    const worldPos = mesh.pos.map((v) => xformPt(wm, v));
    const worldNorm = mesh.norm.map((v) => xformDir(wm, v));
    totalTris += mesh.idx.length / 3;
    drawables.push({ node: n, mat, wm, worldPos, worldNorm, idx: mesh.idx });
  }
  statsEl.textContent = ir.nodes.length + ' nodes · ' + Math.round(totalTris) + ' tris · verify ' + report.score + '/100';

  // Camera orbit state
  const initCam = ir.cameras.find((c) => c.active) || ir.cameras[0] || { position:[4,3,5], target:[0,1,0], up:[0,1,0], fovDeg:45, near:0.05, far:200 };
  const camState = { target:[...initCam.target], yaw:0, pitch:0.35, dist:6, autoOrbit:false };
  function resetCamera() {
    camState.target = [...initCam.target];
    const dx = initCam.position[0] - initCam.target[0];
    const dy = initCam.position[1] - initCam.target[1];
    const dz = initCam.position[2] - initCam.target[2];
    camState.dist = Math.max(0.5, Math.hypot(dx, dy, dz));
    camState.yaw = Math.atan2(dx, dz);
    camState.pitch = Math.asin(Math.max(-0.98, Math.min(0.98, dy / camState.dist)));
  }
  resetCamera();
  btnReset.onclick = resetCamera;
  btnOrbit.onclick = () => { camState.autoOrbit = !camState.autoOrbit; btnOrbit.classList.toggle('active', camState.autoOrbit); };

  const getEye = () => {
    const cp = Math.cos(camState.pitch);
    return [
      camState.target[0] + camState.dist * cp * Math.sin(camState.yaw),
      camState.target[1] + camState.dist * Math.sin(camState.pitch),
      camState.target[2] + camState.dist * cp * Math.cos(camState.yaw),
    ];
  };

  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); drag = { x:e.clientX, y:e.clientY, pan:e.button===2||e.shiftKey }; });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.pan) {
      const scale = camState.dist * 0.002;
      const rx = Math.cos(camState.yaw), rz = -Math.sin(camState.yaw);
      camState.target[0] -= dx * rx * scale; camState.target[2] -= dx * rz * scale; camState.target[1] += dy * scale;
    } else {
      camState.yaw -= dx * 0.007;
      camState.pitch = Math.max(-1.48, Math.min(1.48, camState.pitch + dy * 0.007));
    }
  });
  canvas.addEventListener('pointerup', () => { drag = null; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); camState.dist = Math.max(0.8, Math.min(120, camState.dist * (1 + e.deltaY * 0.001))); }, { passive:false });
  canvas.addEventListener('dblclick', resetCamera);

  // Lights (directional key + up to 8 local point/spot lights)
  const dirLight = ir.lights.find((l) => l.kind === 'directional') || { direction:[-0.45,-0.8,-0.4], color:[1,0.98,0.95], intensity:2.6 };
  const keyDir = norm3([-(dirLight.direction||[-0.4,-0.8,-0.4])[0], -(dirLight.direction||[-0.4,-0.8,-0.4])[1], -(dirLight.direction||[-0.4,-0.8,-0.4])[2]]);
  const localLights = ir.lights.filter((l) => l.kind === 'point' || l.kind === 'spot').slice(0, 8).map((l) => {
    const pos = l.position || [0, 3, 0];
    const range = l.range && l.range > 0 ? l.range : 25;
    const col = l.color || [1, 1, 1];
    const inten = l.intensity ?? 1;
    const isSpot = l.kind === 'spot';
    const dir = norm3(l.direction || [0, -1, 0]);
    const inDeg = l.innerConeDeg ?? 22;
    const outDeg = Math.max(inDeg + 0.5, l.outerConeDeg ?? 38);
    return {
      pos, range,
      ci: [col[0]*inten, col[1]*inten, col[2]*inten],
      dir,
      inCos: isSpot ? Math.cos(inDeg * Math.PI / 180) : -2.0,
      outCos: isSpot ? Math.cos(outDeg * Math.PI / 180) : -2.0,
    };
  });
  const bg = ir.environment.background || [0.05, 0.06, 0.09];
  const amb = ir.environment.ambientIntensity ?? 0.3;
  const exp = ir.environment.exposure ?? 1.0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; return true; }
    return false;
  }

  let frames = 0, lastFps = performance.now(), lastTs = performance.now();
  function tickFps(now) {
    frames++;
    if (now - lastFps >= 400) {
      fpsEl.textContent = Math.round((frames * 1000) / (now - lastFps)) + ' FPS';
      frames = 0; lastFps = now;
    }
  }

  // Real WebGPU Cook-Torrance GGX PBR + Blender 5.3.1 25-Stop AgX Punchy Path
  async function tryWebGPU() {
    if (!navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return false;
    const device = await adapter.requestDevice();
    const ctx = canvas.getContext('webgpu');
    if (!ctx) return false;
    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'opaque' });

    // Interleaved vertex format (30 floats = 120 B):
    // pos3, norm3, col4, em3+specF1, mr(met,rough,ior,trans), cc(coat,coatR,cutoff,flags), sh(sheenRGB,sheenR), vol(attRGB,optDepth)
    const opVerts = [], trVerts = [];
    for (const d of drawables) {
      const m = d.mat;
      const bc = m.baseColor || [0.8,0.8,0.8,1];
      const em = m.emissive || [0,0,0];
      const es = m.emissiveStrength ?? 1;
      const specF = m.specularFactor ?? 1;
      const met = m.metallic ?? 0.2;
      const rgh = Math.max(0.045, m.roughness ?? 0.5);
      const ior = m.ior ?? 1.5;
      const tr = m.transmission ?? 0;
      const cc = m.clearcoat ?? 0;
      const ccR = Math.max(0.04, m.clearcoatRoughness ?? 0.08);
      const cutoff = m.alphaMode === 'mask' ? (m.alphaCutoff ?? 0.5) : -1.0;
      const flags = (m.unlit ? 1 : 0) | (m.doubleSided ? 2 : 0);
      const shAmt = m.sheen ?? 0;
      const shC = m.sheenColor || (shAmt > 0 ? [shAmt, shAmt, shAmt] : [0, 0, 0]);
      const shR = Math.max(0.08, m.sheenRoughness ?? 0.5);
      const ac = m.attenuationColor || [1, 1, 1];
      const th = m.thicknessFactor ?? 0;
      const ad = m.attenuationDistance ?? 0;
      const optD = th > 0 && ad > 0 ? th / ad : 0;
      const isBlend = m.alphaMode === 'blend' || tr > 0.01 || bc[3] < 0.999;
      const dst = isBlend ? trVerts : opVerts;
      for (const vi of d.idx) {
        const p = d.worldPos[vi], n = d.worldNorm[vi];
        dst.push(
          p[0],p[1],p[2], n[0],n[1],n[2], bc[0],bc[1],bc[2],bc[3],
          em[0]*es,em[1]*es,em[2]*es,specF,
          met,rgh,ior,tr, cc,ccR,cutoff,flags, shC[0],shC[1],shC[2],shR,
          ac[0],ac[1],ac[2],optD
        );
      }
    }
    const mkBuf = (arr) => {
      const f = new Float32Array(arr);
      const b = device.createBuffer({ size: Math.max(120, f.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      if (f.byteLength > 0) device.queue.writeBuffer(b, 0, f);
      return { buf: b, count: arr.length / 30 };
    };
    const opMesh = mkBuf(opVerts), trMesh = mkBuf(trVerts);
    const uBuf = device.createBuffer({ size: 528, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    const shader = device.createShaderModule({ code: \`
      struct Lgt { posR: vec4f, colIn: vec4f, dirOut: vec4f };
      struct U { vp: mat4x4f, eye: vec4f, ldir: vec4f, lcol: vec4f, env: vec4f, bg: vec4f, lights: array<Lgt, 8> };
      @group(0) @binding(0) var<uniform> u: U;
      struct VSOut {
        @builtin(position) pos: vec4f, @location(0) wp: vec3f, @location(1) wn: vec3f,
        @location(2) col: vec4f, @location(3) ems: vec4f, @location(4) mr: vec4f,
        @location(5) cc: vec4f, @location(6) sh: vec4f, @location(7) vol: vec4f
      };
      @vertex fn vs(
        @location(0) p: vec3f, @location(1) n: vec3f, @location(2) c: vec4f, @location(3) e: vec4f,
        @location(4) mr: vec4f, @location(5) cc: vec4f, @location(6) sh: vec4f, @location(7) vol: vec4f
      ) -> VSOut {
        var o: VSOut; o.pos = u.vp * vec4f(p, 1.0); o.wp = p; o.wn = n; o.col = c; o.ems = e; o.mr = mr; o.cc = cc; o.sh = sh; o.vol = vol; return o;
      }
      fn agxCurve(x: f32) -> f32 {
        var t = array<f32, 23>(0.0,0.00814,0.01773,0.02914,0.04354,0.0609,0.07903,0.10555,0.13984,0.18287,0.23837,0.31058,0.40412,0.51161,0.61686,0.70833,0.78577,0.84625,0.89479,0.9362,0.96856,0.9979,1.0);
        let s = clamp(x * 32.0, 0.0, 22.0);
        let i0 = min(u32(s), 21u);
        return mix(t[i0], t[i0 + 1u], s - f32(i0));
      }
      fn agxPunchy(c: vec3f) -> vec3f {
        let mIn = mat3x3f(vec3f(0.6285,0.1105,0.0885), vec3f(0.2785,0.7785,0.1880), vec3f(0.0930,0.1110,0.7235));
        let mOut = mat3x3f(vec3f(1.6095,-0.1755,-0.1560), vec3f(-0.4510,1.2025,-0.2915), vec3f(-0.1585,-0.0270,1.4475));
        var v = max(mIn * max(c, vec3f(1e-6)), vec3f(1e-6));
        var x = clamp((log2(v) + 12.47393) / 25.0, vec3f(0.0), vec3f(1.0));
        let sh = clamp((vec3f(0.393) - x) / 0.393, vec3f(0.0), vec3f(1.0));
        x = pow(clamp(x - 1.7115 * pow(sh, vec3f(2.195)) * x, vec3f(0.0), vec3f(1.0)), vec3f(1.0937));
        let y = pow(vec3f(agxCurve(x.r), agxCurve(x.g), agxCurve(x.b)), vec3f(2.4));
        return clamp(mOut * y, vec3f(0.0), vec3f(1.0));
      }
      fn lin2srgb(c: vec3f) -> vec3f {
        let v = clamp(c, vec3f(0.0), vec3f(1.0));
        return select(1.055 * pow(v, vec3f(1.0 / 2.4)) - 0.055, 12.92 * v, v <= vec3f(0.0031308));
      }
      fn envDome(R: vec3f, r: f32) -> vec3f {
        let h = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
        let gnd = max(u.bg.rgb * 0.7, vec3f(0.06, 0.07, 0.09));
        let sky = mix(vec3f(0.42, 0.50, 0.62), vec3f(0.75, 0.86, 1.0), h);
        let softbox = pow(max(R.y, 0.0), mix(14.0, 1.5, r)) * mix(1.15, 0.25, r);
        return mix(gnd, sky, smoothstep(0.15, 0.85, h)) + vec3f(softbox);
      }
      fn evalPbr(N: vec3f, V: vec3f, L: vec3f, lc: vec3f, base: vec3f, met: f32, r: f32, F0: vec3f, F90: f32, cc: f32, ccR: f32, shC: vec3f, shR: f32, ms: vec3f) -> vec3f {
        let ndl = max(dot(N, L), 0.0);
        if (ndl <= 0.0) { return vec3f(0.0); }
        let H = normalize(V + L);
        let ndh = max(dot(N, H), 0.0);
        let vdh = max(dot(V, H), 0.0);
        let ndv = max(dot(N, V), 1e-4);
        let a = r * r; let a2 = max(a * a, 1e-5);
        let d = ndh * ndh * (a2 - 1.0) + 1.0;
        let D = a2 / (3.14159265 * d * d);
        let gv = ndl * sqrt(ndv * ndv * (1.0 - a2) + a2);
        let gl = ndv * sqrt(ndl * ndl * (1.0 - a2) + a2);
        let Vis = 0.5 / max(gv + gl, 1e-5);
        let omv = clamp(1.0 - vdh, 0.0, 1.0);
        let omv5 = omv * omv * omv * omv * omv;
        let F = F0 + (vec3f(F90) - F0) * omv5;
        let spec = D * Vis * F * ms;
        let diff = (1.0 - F) * (1.0 - met) * base * 0.31830989;
        var atten = 1.0; var coat = vec3f(0.0);
        if (cc > 0.001) {
          let ca = max(ccR * ccR, 0.002); let ca2 = ca * ca;
          let cd = ndh * ndh * (ca2 - 1.0) + 1.0;
          let cD = ca2 / (3.14159265 * cd * cd);
          let cV = 0.25 / max(vdh * vdh, 0.01);
          let cF = 0.04 + 0.96 * omv5;
          coat = vec3f(cc * cD * cV * cF);
          atten *= 1.0 - cc * cF;
        }
        var sheen = vec3f(0.0);
        let shM = max(shC.r, max(shC.g, shC.b));
        if (shM > 0.001) {
          let invR = 1.0 / max(shR * shR, 0.04);
          let s2 = max(1.0 - ndh * ndh, 1e-4);
          let shD = (2.0 + invR) * pow(s2, invR * 0.5) * 0.15915494;
          sheen = shC * shD * (0.25 / max(ndl + ndv - ndl * ndv, 0.1));
          atten *= 1.0 - shM * 0.15;
        }
        return ((diff + spec) * atten + coat + sheen) * lc * ndl;
      }
      @fragment fn fs(i: VSOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
        let flags = u32(i.cc.w + 0.5);
        let dbl = (flags & 2u) != 0u;
        if (!ff && !dbl) { discard; }
        if (i.cc.z >= 0.0 && i.col.a < i.cc.z) { discard; }
        if ((flags & 1u) != 0u) {
          return vec4f(lin2srgb(agxPunchy((i.col.rgb + i.ems.xyz) * u.env.y)), i.col.a);
        }
        let N = select(-normalize(i.wn), normalize(i.wn), ff);
        let V = normalize(u.eye.xyz - i.wp);
        let ndv = max(dot(N, V), 1e-4);
        let met = clamp(i.mr.x, 0.0, 1.0);
        let r = clamp(i.mr.y, 0.045, 1.0);
        let ior = max(i.mr.z, 0.0);
        let tr = clamp(i.mr.w, 0.0, 1.0);
        let r0 = (ior - 1.0) / max(ior + 1.0, 1e-4);
        let dF0 = select(0.0, r0 * r0, ior > 0.001) * i.ems.w;
        let F0 = mix(vec3f(dF0), i.col.rgb, met);
        let F90 = mix(i.ems.w, 1.0, met);
        let ms = vec3f(1.0) + F0 * (1.0 / max(1.0 - r * 0.45, 0.4) - 1.0);
        let base = i.col.rgb * (1.0 - tr * (1.0 - met));
        var col = evalPbr(N, V, normalize(u.ldir.xyz), u.lcol.rgb * u.lcol.w, base, met, r, F0, F90, i.cc.x, i.cc.y, i.sh.xyz, i.sh.w, ms);
        let lcCount = min(u32(u.eye.w + 0.5), 8u);
        for (var li = 0u; li < lcCount; li = li + 1u) {
          let lg = u.lights[li];
          let toL = lg.posR.xyz - i.wp;
          let dist = length(toL);
          let L = toL / max(dist, 1e-4);
          let ratio = dist / max(lg.posR.w, 1e-3);
          let r2 = ratio * ratio;
          let w1 = clamp(1.0 - r2 * r2, 0.0, 1.0);
          var att = (w1 * w1) / (dist * dist + 0.01);
          if (lg.colIn.w > -1.5) {
            let cd = dot(-L, normalize(lg.dirOut.xyz));
            att *= smoothstep(lg.dirOut.w, max(lg.colIn.w, lg.dirOut.w + 1e-4), cd);
          }
          if (att > 1e-4) {
            col += evalPbr(N, V, L, lg.colIn.xyz * att, base, met, r, F0, F90, i.cc.x, i.cc.y, i.sh.xyz, i.sh.w, ms);
          }
        }
        let R = reflect(-V, N);
        let omn = clamp(1.0 - ndv, 0.0, 1.0);
        let omn5 = omn * omn * omn * omn * omn;
        let Fv = F0 + (max(vec3f(1.0 - r), F0) - F0) * omn5;
        let envS = envDome(R, r) * (0.35 + u.env.x * 1.45);
        let envD = envDome(N, 0.92) * (0.25 + u.env.x * 1.25);
        var ibl = envD * base * (1.0 - Fv) * (1.0 - met) + envS * Fv * ms;
        if (i.cc.x > 0.001) {
          let cFv = 0.04 + 0.96 * omn5;
          ibl = ibl * (1.0 - i.cc.x * cFv) + envDome(R, i.cc.y) * (0.35 + u.env.x * 1.45) * i.cc.x * cFv;
        }
        var outA = i.col.a;
        if (tr > 0.01) {
          let eta = 1.0 / max(ior, 1.0);
          let refr = refract(-V, N, eta);
          let tDir = select(R, normalize(refr), dot(refr, refr) > 1e-4);
          let fGl = dF0 + (1.0 - dF0) * omn5;
          var volAtt = vec3f(1.0);
          if (i.vol.w > 1e-4) {
            let ac = clamp(i.vol.rgb, vec3f(1e-4), vec3f(1.0));
            volAtt = exp(log(ac) * min(i.vol.w / max(ndv, 0.35), 24.0));
          }
          ibl += envDome(tDir, r * 0.7) * i.col.rgb * volAtt * tr * (1.0 - fGl) * (0.55 + u.env.x);
          outA = clamp(fGl + (1.0 - tr) * (1.0 - fGl), 0.14, 1.0);
        }
        col += ibl + i.ems.xyz;
        return vec4f(lin2srgb(agxPunchy(col * u.env.y)), outA);
      }
    \` });

    const vLayout = [{ arrayStride: 120, attributes: [
      { shaderLocation:0, offset:0, format:'float32x3' },
      { shaderLocation:1, offset:12, format:'float32x3' },
      { shaderLocation:2, offset:24, format:'float32x4' },
      { shaderLocation:3, offset:40, format:'float32x4' },
      { shaderLocation:4, offset:56, format:'float32x4' },
      { shaderLocation:5, offset:72, format:'float32x4' },
      { shaderLocation:6, offset:88, format:'float32x4' },
      { shaderLocation:7, offset:104, format:'float32x4' },
    ]}];
    const opPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shader, entryPoint: 'vs', buffers: vLayout },
      fragment: { module: shader, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' }
    });
    const trPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shader, entryPoint: 'vs', buffers: vLayout },
      fragment: { module: shader, entryPoint: 'fs', targets: [{ format, blend: {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      }}] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' }
    });
    const opBind = device.createBindGroup({ layout: opPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uBuf } }] });
    const trBind = device.createBindGroup({ layout: trPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uBuf } }] });

    let depthTex = null;
    const ensureDepth = () => {
      if (!depthTex || depthTex.width !== canvas.width || depthTex.height !== canvas.height) {
        depthTex?.destroy();
        depthTex = device.createTexture({ size: [canvas.width, canvas.height], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      }
    };

    modeEl.textContent = 'WebGPU GGX·AgX';
    function frame(now) {
      const dt = Math.min(0.05, (now - lastTs) / 1000); lastTs = now;
      if (camState.autoOrbit) camState.yaw += dt * 0.45;
      resize(); ensureDepth();
      const eye = getEye();
      const vp = mul4(persp(initCam.fovDeg || 45, canvas.width / canvas.height, initCam.near || 0.05, initCam.far || 200), lookAt(eye, camState.target, initCam.up || [0,1,0]));
      const u = new Float32Array(132);
      u.set(vp, 0);
      u.set([eye[0], eye[1], eye[2], localLights.length], 16);
      u.set([keyDir[0], keyDir[1], keyDir[2], 0], 20);
      u.set([dirLight.color[0], dirLight.color[1], dirLight.color[2], dirLight.intensity], 24);
      u.set([amb, exp, 0, 0], 28);
      u.set([bg[0], bg[1], bg[2], 0], 32);
      for (let li = 0; li < localLights.length; li++) {
        const lg = localLights[li], o = 36 + li * 12;
        u.set([lg.pos[0], lg.pos[1], lg.pos[2], lg.range], o);
        u.set([lg.ci[0], lg.ci[1], lg.ci[2], lg.inCos], o + 4);
        u.set([lg.dir[0], lg.dir[1], lg.dir[2], lg.outCos], o + 8);
      }
      device.queue.writeBuffer(uBuf, 0, u);
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: ctx.getCurrentTexture().createView(), clearValue: { r:bg[0], g:bg[1], b:bg[2], a:1 }, loadOp:'clear', storeOp:'store' }],
        depthStencilAttachment: { view: depthTex.createView(), depthClearValue: 1.0, depthLoadOp:'clear', depthStoreOp:'store' }
      });
      if (opMesh.count > 0) {
        pass.setPipeline(opPipe); pass.setBindGroup(0, opBind); pass.setVertexBuffer(0, opMesh.buf); pass.draw(opMesh.count);
      }
      if (trMesh.count > 0) {
        pass.setPipeline(trPipe); pass.setBindGroup(0, trBind); pass.setVertexBuffer(0, trMesh.buf); pass.draw(trMesh.count);
      }
      pass.end();
      device.queue.submit([enc.finish()]);
      tickFps(now);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    return true;
  }

  // Canvas2D Projected 3D Fallback (AgX + IEC sRGB + Multi-Light + Unlit)
  function startCanvas2D() {
    modeEl.textContent = 'Canvas3D Fallback';
    const ctx = canvas.getContext('2d');
    const srgbByte = (v) => {
      const c = Math.min(1, Math.max(0, v));
      const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
      return Math.round(Math.min(1, Math.max(0, s)) * 255);
    };
    const bgHex = 'rgb(' + bg.map(srgbByte).join(',') + ')';
    const tone = (v) => {
      const x = Math.max(0, v * exp);
      const l = Math.min(1, Math.max(0, (Math.log2(Math.max(x, 1e-6)) + 12.47393) / 25));
      const m = Math.pow(l, 1.0937);
      return srgbByte(m * m * (3 - 2 * m));
    };
    function frame(now) {
      const dt = Math.min(0.05, (now - lastTs) / 1000); lastTs = now;
      if (camState.autoOrbit) camState.yaw += dt * 0.45;
      resize();
      const W = canvas.width, H = canvas.height;
      ctx.fillStyle = bgHex;
      ctx.fillRect(0, 0, W, H);
      const eye = getEye();
      const vp = mul4(persp(initCam.fovDeg || 45, W / H, initCam.near || 0.05, initCam.far || 200), lookAt(eye, camState.target, initCam.up || [0,1,0]));
      const proj = (p) => {
        const w = vp[3]*p[0]+vp[7]*p[1]+vp[11]*p[2]+vp[15];
        if (w <= 0.05) return null;
        const x = (vp[0]*p[0]+vp[4]*p[1]+vp[8]*p[2]+vp[12]) / w;
        const y = (vp[1]*p[0]+vp[5]*p[1]+vp[9]*p[2]+vp[13]) / w;
        const z = (vp[2]*p[0]+vp[6]*p[1]+vp[10]*p[2]+vp[14]) / w;
        return [(x * 0.5 + 0.5) * W, (0.5 - y * 0.5) * H, z];
      };
      const tris = [];
      for (const d of drawables) {
        const m = d.mat;
        const bc = m.baseColor || [0.8,0.8,0.8,1];
        if (m.alphaMode === 'mask' && bc[3] < (m.alphaCutoff ?? 0.5)) continue;
        const em = m.emissive || [0,0,0];
        const es = m.emissiveStrength ?? 1;
        for (let i = 0; i < d.idx.length; i += 3) {
          const i0 = d.idx[i], i1 = d.idx[i+1], i2 = d.idx[i+2];
          const p0 = d.worldPos[i0], p1 = d.worldPos[i1], p2 = d.worldPos[i2];
          const s0 = proj(p0), s1 = proj(p1), s2 = proj(p2);
          if (!s0 || !s1 || !s2) continue;
          const area = (s1[0]-s0[0])*(s2[1]-s0[1]) - (s1[1]-s0[1])*(s2[0]-s0[0]);
          if (area >= 0 && !m.doubleSided) continue;
          let r = bc[0] + em[0]*es, g = bc[1] + em[1]*es, b = bc[2] + em[2]*es;
          if (!m.unlit) {
            let fn = norm3(cross([p1[0]-p0[0], p1[1]-p0[1], p1[2]-p0[2]], [p2[0]-p0[0], p2[1]-p0[1], p2[2]-p0[2]]));
            if (area >= 0) fn = [-fn[0], -fn[1], -fn[2]];
            const ndl = Math.max(0, dot(fn, keyDir));
            let lr = amb + ndl * dirLight.color[0] * dirLight.intensity * 0.45;
            let lg = amb + ndl * dirLight.color[1] * dirLight.intensity * 0.45;
            let lb = amb + ndl * dirLight.color[2] * dirLight.intensity * 0.45;
            const cx = (p0[0]+p1[0]+p2[0])/3, cy = (p0[1]+p1[1]+p2[1])/3, cz = (p0[2]+p1[2]+p2[2])/3;
            for (const lt of localLights) {
              const dx = lt.pos[0]-cx, dy = lt.pos[1]-cy, dz = lt.pos[2]-cz;
              const dist = Math.hypot(dx, dy, dz) || 1e-4;
              if (lt.inCos > -1.5) {
                const cd = -(dx*lt.dir[0] + dy*lt.dir[1] + dz*lt.dir[2]) / dist;
                if (cd < lt.outCos) continue;
              }
              const lnd = Math.max(0, (fn[0]*dx + fn[1]*dy + fn[2]*dz) / dist);
              const att = Math.pow(Math.max(0, 1 - Math.pow(dist / lt.range, 4)), 2) / (dist*dist + 0.01);
              lr += lnd * lt.ci[0] * att * 0.45; lg += lnd * lt.ci[1] * att * 0.45; lb += lnd * lt.ci[2] * att * 0.45;
            }
            r = bc[0]*lr + em[0]*es; g = bc[1]*lg + em[1]*es; b = bc[2]*lb + em[2]*es;
          }
          const alpha = m.transmission > 0.01 ? Math.max(0.22, 1 - m.transmission * 0.72) : bc[3];
          if (m.transmission > 0.01 && m.thicknessFactor > 0 && m.attenuationDistance > 0 && m.attenuationColor) {
            const od = Math.min(m.thicknessFactor / m.attenuationDistance, 24);
            r *= Math.exp(Math.log(Math.max(1e-4, m.attenuationColor[0])) * od);
            g *= Math.exp(Math.log(Math.max(1e-4, m.attenuationColor[1])) * od);
            b *= Math.exp(Math.log(Math.max(1e-4, m.attenuationColor[2])) * od);
          }
          const col = alpha < 0.99
            ? 'rgba(' + tone(r) + ',' + tone(g) + ',' + tone(b) + ',' + alpha.toFixed(2) + ')'
            : 'rgb(' + tone(r) + ',' + tone(g) + ',' + tone(b) + ')';
          tris.push({ z: (s0[2]+s1[2]+s2[2])/3, s0, s1, s2, col });
        }
      }
      tris.sort((a, b) => b.z - a.z);
      for (const t of tris) {
        ctx.fillStyle = t.col;
        ctx.beginPath();
        ctx.moveTo(t.s0[0], t.s0[1]);
        ctx.lineTo(t.s1[0], t.s1[1]);
        ctx.lineTo(t.s2[0], t.s2[1]);
        ctx.closePath();
        ctx.fill();
      }
      tickFps(now);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  tryWebGPU().then((ok) => { if (!ok) startCanvas2D(); }).catch(startCanvas2D);
})();
`
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l.length > 0 && !l.startsWith('//'))
  .join('\n');

/**
 * Compiles any `BarySceneIR` into a zero-CDN, offline-ready single-file interactive HTML 3D viewer
 * featuring real WebGPU Cook-Torrance GGX PBR + Blender 5.3.1 25-Stop AgX Punchy + Multi-Light
 * + KHR PBR + Canvas3D projected orbit fallback, interactive orbit/zoom/pan controls, live FPS
 * counter, `verify-3d` badge, and live IR drawer.
 */
export function exportSceneToHTML(
  ir: BarySceneIR,
  options: ExportHTMLOptions = {},
): ExportHTMLResult {
  const verifyReport = verifySceneIR(ir);
  const title = escapeHtml(options.title ?? ir.meta.name ?? 'Bary Scene');
  const includeVerify = options.includeVerifyReport !== false;
  const openClass = options.initialCodeDrawerOpen ? ' open' : '';
  const activeBtnClass = options.initialCodeDrawerOpen ? ' active' : '';
  const irJson = escapeScriptJson(serializeSceneIR(ir, { indent: 0 }));
  const reportJson = escapeScriptJson(
    JSON.stringify({
      passed: verifyReport.passed,
      score: verifyReport.score,
      errorCount: verifyReport.stats.errorCount,
      warningCount: verifyReport.stats.warningCount,
      issues: verifyReport.issues.map((i) => ({ code: i.code, severity: i.severity, message: i.message })),
    }),
  );

  const badgeHtml = includeVerify
    ? `<span class="badge ${verifyReport.passed ? 'pass' : 'fail'}">${
        verifyReport.passed ? 'VERIFY PASS' : `VERIFY ${verifyReport.stats.errorCount} ERR`
      } · ${verifyReport.score}/100</span>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — Bary 3D</title>
<style>${VIEWER_CSS}</style>
</head>
<body>
<div id="app">
  <canvas id="viewport"></canvas>
  <div class="hud">
    <div class="card">
      <div class="title"><span>${title}</span>${badgeHtml}<span id="hud-mode" class="badge mode">Initializing</span></div>
      <div class="sub"><span id="hud-fps">-- FPS</span><span id="hud-stats">Loading scene…</span></div>
    </div>
  </div>
  <div class="toolbar">
    <button id="btn-reset" type="button">Reset Cam</button>
    <button id="btn-orbit" type="button">Auto-Orbit</button>
    <button id="btn-drawer" class="${activeBtnClass.trim()}" type="button">IR Code</button>
  </div>
  <aside id="ir-drawer" class="drawer${openClass}">
    <div class="drawer-head"><span>bary.scene.v1 (Canonical IR)</span><button id="btn-copy" type="button">Copy IR</button></div>
    <pre id="ir-code"></pre>
  </aside>
  <div class="hint">Drag: Orbit · Scroll: Zoom · Right-Drag / Shift: Pan · Double-Click: Reset</div>
</div>
<script id="bary-scene-ir" type="application/json">${irJson}</script>
<script id="bary-verify-report" type="application/json">${reportJson}</script>
<script>${VIEWER_SCRIPT}</script>
</body>
</html>`;

  const rawBytes = new TextEncoder().encode(html).byteLength;
  return { html, rawBytes, verifyReport };
}

/**
 * Same as `exportSceneToHTML`, plus exact gzipped byte-size telemetry via `CompressionStream`.
 */
export async function exportSceneToHTMLWithMetrics(
  ir: BarySceneIR,
  options: ExportHTMLOptions = {},
): Promise<ExportHTMLMetricsResult> {
  const result = exportSceneToHTML(ir, options);
  const gzipBytes = await measureGzipBytes(result.html);
  return { ...result, gzipBytes };
}
