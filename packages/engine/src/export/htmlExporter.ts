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

const VIEWER_CSS = [
  '*{box-sizing:border-box;margin:0;padding:0}',
  'html,body,#app,canvas{width:100%;height:100%}',
  'html,body{overflow:hidden;background:#0b0e14;color:#e6edf7;font:12px system-ui,sans-serif}',
  '#app{position:relative}',
  'canvas{display:block;cursor:grab;touch-action:none}canvas:active{cursor:grabbing}',
  '.hud{position:fixed;top:14px;left:14px;display:flex;flex-direction:column;gap:8px;pointer-events:none;z-index:10;max-width:360px}',
  '.card{background:#0c1018c7;backdrop-filter:blur(10px);border:1px solid #94a3b838;border-radius:10px;padding:10px 13px;pointer-events:auto;box-shadow:0 8px 28px #0006}',
  '.title{font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px}',
  '.sub{font:11px monospace;color:#94a3b8;margin-top:4px;display:flex;gap:10px;flex-wrap:wrap}',
  '.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:999px;font:700 10px monospace}',
  '.pass{background:#10b9812e;color:#34d399;border:1px solid #34d39966}',
  '.fail{background:#f43f5e2e;color:#fb7185;border:1px solid #fb718566}',
  '.mode{background:#38bdf829;color:#38bdf8;border:1px solid #38bdf859}',
  '.toolbar{position:fixed;top:14px;right:14px;display:flex;gap:6px;z-index:20}',
  'button{background:#0f172ad1;color:#e2e8f0;border:1px solid #94a3b847;border-radius:8px;padding:7px 11px;font:600 11px system-ui,sans-serif;cursor:pointer;backdrop-filter:blur(8px)}',
  'button:hover{border-color:#38bdf8;color:#fff;background:#1e293beb}button.active{background:#0ea5e938;border-color:#38bdf8;color:#7dd3fc}',
  '.hint{position:fixed;left:14px;bottom:14px;font-size:11px;color:#94a3b8;background:#0c1018ad;border:1px solid #94a3b82e;border-radius:8px;padding:6px 10px;pointer-events:none}',
  '.drawer{position:fixed;top:54px;right:14px;bottom:14px;width:min(460px,calc(100vw - 28px));background:#0a0e16f0;backdrop-filter:blur(14px);border:1px solid #94a3b840;border-radius:12px;display:flex;flex-direction:column;z-index:18;transform:translateX(calc(100% + 24px));transition:transform .2s ease;overflow:hidden}',
  '.drawer.open{transform:translateX(0)}',
  '.drawer-head{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid #94a3b82e;font-weight:600}',
  '.drawer pre{flex:1;overflow:auto;padding:12px;font:11px/1.45 monospace;color:#cbd5e1;white-space:pre}',
].join('');

const VIEWER_SCRIPT = `
(()=>{
const M=Math,F=Float32Array,P=M.PI,ir=JSON.parse(document.getElementById('bary-scene-ir').textContent);
const report=JSON.parse(document.getElementById('bary-verify-report').textContent);
const $=id=>document.getElementById(id);
const canvas=$('viewport'),fpsEl=$('hud-fps'),modeEl=$('hud-mode'),statsEl=$('hud-stats'),drawer=$('ir-drawer'),codePre=$('ir-code'),btnDrawer=$('btn-drawer'),btnOrbit=$('btn-orbit'),btnReset=$('btn-reset'),btnAnim=$('btn-anim'),btnProj=$('btn-proj'),btnTm=$('btn-tm'),btnCopy=$('btn-copy');
codePre.textContent=JSON.stringify(ir,null,2);
btnDrawer.onclick=()=>{drawer.classList.toggle('open');btnDrawer.classList.toggle('active');};
btnCopy.onclick=()=>{navigator.clipboard?.writeText(codePre.textContent);btnCopy.textContent='Copied';setTimeout(()=>(btnCopy.textContent='Copy IR'),1200);};
const norm3=v=>{const l=M.hypot(v[0],v[1],v[2])||1;return[v[0]/l,v[1]/l,v[2]/l];};
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const mul4=(a,b)=>{const o=new F(16);for(let c=0;c<4;c++){const b0=b[c*4],b1=b[c*4+1],b2=b[c*4+2],b3=b[c*4+3];o[c*4]=a[0]*b0+a[4]*b1+a[8]*b2+a[12]*b3;o[c*4+1]=a[1]*b0+a[5]*b1+a[9]*b2+a[13]*b3;o[c*4+2]=a[2]*b0+a[6]*b1+a[10]*b2+a[14]*b3;o[c*4+3]=a[3]*b0+a[7]*b1+a[11]*b2+a[15]*b3;}return o;};
const trsMat=(p,q,s)=>{const ql=M.hypot(q[0],q[1],q[2],q[3])||1,x=q[0]/ql,y=q[1]/ql,z=q[2]/ql,w=q[3]/ql,x2=x+x,y2=y+y,z2=z+z,xx=x*x2,xy=x*y2,xz=x*z2,yy=y*y2,yz=y*z2,zz=z*z2,wx=w*x2,wy=w*y2,wz=w*z2;return new F([(1-(yy+zz))*s[0],(xy+wz)*s[0],(xz-wy)*s[0],0,(xy-wz)*s[1],(1-(xx+zz))*s[1],(yz+wx)*s[1],0,(xz+wy)*s[2],(yz-wx)*s[2],(1-(xx+yy))*s[2],0,p[0],p[1],p[2],1]);};
const lookAt=(eye,tgt,up)=>{const f=norm3([tgt[0]-eye[0],tgt[1]-eye[1],tgt[2]-eye[2]]),s=norm3(cross(f,up)),u=cross(s,f);return new F([s[0],u[0],-f[0],0,s[1],u[1],-f[1],0,s[2],u[2],-f[2],0,-dot(s,eye),-dot(u,eye),dot(f,eye),1]);};
const persp=(fovDeg,aspect,near,far,sx=0,sy=0)=>{const a=M.max(aspect,1e-4),f=1/M.tan((fovDeg*P)/360),nf=1/(near-far),o=new F(16);o[0]=f/a;o[5]=f;o[10]=far*nf;o[11]=-1;o[14]=far*near*nf;if(M.abs(sx)>1e-6||M.abs(sy)>1e-6){o[8]+=a>=1?2*sx:2*sx/a;o[9]+=a>=1?2*sy*a:2*sy;}return o;};
const ortho=(hh,aspect,near,far,sx=0,sy=0)=>{const a=M.max(aspect,1e-4),h=M.max(1e-3,hh),w=h*a,nf=1/(near-far),o=new F(16);o[0]=1/w;o[5]=1/h;o[10]=nf;o[14]=near*nf;o[15]=1;if(M.abs(sx)>1e-6||M.abs(sy)>1e-6){o[12]-=a>=1?2*sx:2*sx/a;o[13]-=a>=1?2*sy*a:2*sy;}return o;};
const xformPt=(m,p)=>[m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12],m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13],m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]];
const xformDir=(m,d)=>norm3([m[0]*d[0]+m[4]*d[1]+m[8]*d[2],m[1]*d[0]+m[5]*d[1]+m[9]*d[2],m[2]*d[0]+m[6]*d[1]+m[10]*d[2]]);
function buildMesh(g){
const p=g.params||{},pos=[],norm=[],idx=[];let col=null;
const pushQuad=(c,n)=>{const b=pos.length;for(const v of c){pos.push(v);norm.push(n);}idx.push(b,b+1,b+2,b,b+2,b+3);};
if(g.kind==='meshInline'&&Array.isArray(p.positions)&&p.positions.length>=9){
const vc=M.floor(p.positions.length/3),rc=Array.isArray(p.colors)?p.colors:null,cs=rc&&rc.length>=vc*4?4:(rc&&rc.length>=vc*3?3:0);
if(cs)col=[];
for(let i=0;i<vc;i++){pos.push([p.positions[i*3],p.positions[i*3+1],p.positions[i*3+2]]);norm.push(Array.isArray(p.normals)&&p.normals.length>=(i+1)*3?[p.normals[i*3],p.normals[i*3+1],p.normals[i*3+2]]:[0,1,0]);if(cs)col.push([rc[i*cs],rc[i*cs+1],rc[i*cs+2],cs===4?rc[i*4+3]:1]);}
if(Array.isArray(p.indices)&&p.indices.length>=3){for(let i=0;i<p.indices.length;i++)idx.push(p.indices[i]);}else{for(let i=0;i<vc;i++)idx.push(i);}
}else if(g.kind==='box'||g.kind==='gltfRef'||g.kind==='meshInline'){
const bMin=g.boundsMin,bMax=g.boundsMax,sz=Array.isArray(p.size)?p.size:null;
const hx=(p.width??(sz?sz[0]:(bMin&&bMax?bMax[0]-bMin[0]:1)))/2,hy=(p.height??(sz?sz[1]:(bMin&&bMax?bMax[1]-bMin[1]:1)))/2,hz=(p.depth??(sz?sz[2]:(bMin&&bMax?bMax[2]-bMin[2]:1)))/2;
pushQuad([[-hx,-hy,hz],[hx,-hy,hz],[hx,hy,hz],[-hx,hy,hz]],[0,0,1]);pushQuad([[hx,-hy,-hz],[-hx,-hy,-hz],[-hx,hy,-hz],[hx,hy,-hz]],[0,0,-1]);
pushQuad([[hx,-hy,hz],[hx,-hy,-hz],[hx,hy,-hz],[hx,hy,hz]],[1,0,0]);pushQuad([[-hx,-hy,-hz],[-hx,-hy,hz],[-hx,hy,hz],[-hx,hy,-hz]],[-1,0,0]);
pushQuad([[-hx,hy,hz],[hx,hy,hz],[hx,hy,-hz],[-hx,hy,-hz]],[0,1,0]);pushQuad([[-hx,-hy,-hz],[hx,-hy,-hz],[hx,-hy,hz],[-hx,-hy,hz]],[0,-1,0]);
}else if(g.kind==='plane'){
const hx=(p.width??10)/2,hz=(p.depth??p.height??10)/2;pushQuad([[-hx,0,hz],[hx,0,hz],[hx,0,-hz],[-hx,0,-hz]],[0,1,0]);
}else if(g.kind==='sphere'){
const r=p.radius??.5,ws=18,hs=12;
for(let y=0;y<=hs;y++){const th=(y/hs)*P,st=M.sin(th),ct=M.cos(th);for(let x=0;x<=ws;x++){const ph=(x/ws)*P*2,nx=-M.cos(ph)*st,ny=ct,nz=M.sin(ph)*st;pos.push([nx*r,ny*r,nz*r]);norm.push([nx,ny,nz]);}}
const row=ws+1;for(let y=0;y<hs;y++)for(let x=0;x<ws;x++){const a=y*row+x,b=a+1,c=a+row,d=c+1;if(y)idx.push(a,c,b);if(y!==hs-1)idx.push(b,c,d);}
}else if(g.kind==='cylinder'){
const rt=p.radiusTop??p.radius??.5,rb=p.radiusBottom??p.radius??.5,hh=(p.height??1)/2,seg=20,sl=(rb-rt)/M.max(hh*2,1e-4);
for(let y=0;y<=1;y++){const r=y?rb:rt,py=y?-hh:hh;for(let i=0;i<=seg;i++){const a=(i/seg)*P*2,s=M.sin(a),c=M.cos(a);pos.push([r*s,py,r*c]);norm.push(norm3([s,sl,c]));}}
const st=seg+1;for(let i=0;i<seg;i++)idx.push(i,i+st,i+1,i+st,i+st+1,i+1);
const cap=(top,r)=>{if(r<=1e-5)return;const ci=pos.length,py=top?hh:-hh,ny=top?1:-1;pos.push([0,py,0]);norm.push([0,ny,0]);const rs=ci+1;for(let i=0;i<=seg;i++){const a=(i/seg)*P*2;pos.push([r*M.sin(a),py,r*M.cos(a)]);norm.push([0,ny,0]);}for(let i=0;i<seg;i++)idx.push(ci,top?rs+i:rs+i+1,top?rs+i+1:rs+i);};
cap(true,rt);cap(false,rb);
}else if(g.kind==='torus'){
const R=p.majorRadius??p.radius??.7,t=p.minorRadius??p.tube??.24,rs=12,ts=24;
for(let j=0;j<=rs;j++){const v=(j/rs)*P*2,cv=M.cos(v),sv=M.sin(v);for(let i=0;i<=ts;i++){const u=(i/ts)*P*2,cu=M.cos(u),su=M.sin(u);pos.push([(R+t*cv)*cu,t*sv,(R+t*cv)*su]);norm.push([cv*cu,sv,cv*su]);}}
const row=ts+1;for(let j=0;j<rs;j++)for(let i=0;i<ts;i++){const a=j*row+i,b=a+row,c=b+1,d=a+1;idx.push(a,b,d,b,c,d);}
}
return{pos,norm,idx,col};
}
const matMap=new Map(ir.materials.map(m=>[m.id,m])),nodeMap=new Map(ir.nodes.map(n=>[n.id,n])),wmCache=new Map();
const getWM=(id,seen=new Set())=>{if(wmCache.has(id))return wmCache.get(id);if(seen.has(id))return new F([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);seen.add(id);const n=nodeMap.get(id),lm=trsMat(n.position,n.rotationQuat,n.scale),wm=n.parentId&&nodeMap.has(n.parentId)?mul4(getWM(n.parentId,seen),lm):lm;wmCache.set(id,wm);return wm;};
const drawables=[];let totalTris=0;
for(const n of ir.nodes){
if(!n.visible||!n.geometry)continue;
const wm=getWM(n.id),mesh=buildMesh(n.geometry),mat=matMap.get(n.materialId)||{baseColor:[.75,.78,.84,1],metallic:.2,roughness:.5,emissive:[0,0,0],emissiveStrength:1};
totalTris+=mesh.idx.length/3;
drawables.push({node:n,mat,wm,localPos:mesh.pos,localNorm:mesh.norm,worldPos:mesh.pos.map(v=>xformPt(wm,v)),worldNorm:mesh.norm.map(v=>xformDir(wm,v)),idx:mesh.idx,col:mesh.col});
}
const animClip=Array.isArray(ir.animations)&&ir.animations.length>0?ir.animations[0]:null,animState={playing:!!animClip,t:0};
if(btnAnim){if(!animClip)btnAnim.style.display='none';else{btnAnim.classList.add('active');btnAnim.onclick=()=>{animState.playing=!animState.playing;btnAnim.textContent=animState.playing?'Pause':'Play';btnAnim.classList.toggle('active',animState.playing);};}}
const evalChan=(ch,t)=>{
const ts=ch.times,vs=ch.values,st=ch.path==='rotation'?4:3,n=ts.length;
if(!n)return null;if(n===1||t<=ts[0])return vs.slice(0,st);if(t>=ts[n-1])return vs.slice((n-1)*st,n*st);
let lo=0,hi=n-1;while(lo+1<hi){const m=(lo+hi)>>1;if(ts[m]<=t)lo=m;else hi=m;}
if(ch.interpolation==='step')return vs.slice(lo*st,(lo+1)*st);
let u=M.max(0,M.min(1,(t-ts[lo])/M.max(ts[hi]-ts[lo],1e-6)));
if(ch.interpolation==='cubic')u=u*u*(3-2*u);
const a=lo*st,b=hi*st;
if(st===4){
let ax=vs[a],ay=vs[a+1],az=vs[a+2],aw=vs[a+3],bx=vs[b],by=vs[b+1],bz=vs[b+2],bw=vs[b+3],d=ax*bx+ay*by+az*bz+aw*bw;
if(d<0){d=-d;bx=-bx;by=-by;bz=-bz;bw=-bw;}
let s0=1-u,s1=u;if(d<.9995){const th=M.acos(M.min(1,d)),sn=M.sin(th);s0=M.sin((1-u)*th)/sn;s1=M.sin(u*th)/sn;}
const rx=ax*s0+bx*s1,ry=ay*s0+by*s1,rz=az*s0+bz*s1,rw=aw*s0+bw*s1,rl=M.hypot(rx,ry,rz,rw)||1;return[rx/rl,ry/rl,rz/rl,rw/rl];
}
return[vs[a]+(vs[b]-vs[a])*u,vs[a+1]+(vs[b+1]-vs[a+1])*u,vs[a+2]+(vs[b+2]-vs[a+2])*u];
};
const stepAnim=dt=>{
if(!animClip||!animState.playing)return false;
const dur=M.max(animClip.duration||0,1e-4);animState.t+=dt;
const st=animClip.loop===false?M.min(animState.t,dur):(animState.t%dur);
for(const ch of animClip.channels){const n=nodeMap.get(ch.nodeId);if(!n)continue;const v=evalChan(ch,st);if(!v)continue;if(ch.path==='translation')n.position=v;else if(ch.path==='rotation')n.rotationQuat=v;else if(ch.path==='scale')n.scale=v;}
wmCache.clear();
for(const d of drawables){const wm=getWM(d.node.id);d.wm=wm;for(let i=0;i<d.localPos.length;i++){d.worldPos[i]=xformPt(wm,d.localPos[i]);d.worldNorm[i]=xformDir(wm,d.localNorm[i]);}}
return true;
};
statsEl.textContent=ir.nodes.length+' nodes · '+M.round(totalTris)+' tris'+(animClip?' · anim '+animClip.duration.toFixed(1)+'s':'')+' · verify '+report.score+'/100';
const initCam=ir.cameras.find(c=>c.active)||ir.cameras[0]||{position:[4,3,5],target:[0,1,0],up:[0,1,0],fovDeg:45,near:.05,far:200};
const camState={target:[...initCam.target],yaw:0,pitch:.35,dist:6,ortho:initCam.projection==='orthographic',orthoH:initCam.orthoHalfHeight||5,autoOrbit:false};
const syncProjBtn=()=>{if(btnProj){btnProj.textContent=camState.ortho?'Ortho':'Persp';btnProj.classList.toggle('active',camState.ortho);}};
function resetCamera(){camState.target=[...initCam.target];const dx=initCam.position[0]-initCam.target[0],dy=initCam.position[1]-initCam.target[1],dz=initCam.position[2]-initCam.target[2];camState.dist=M.max(.5,M.hypot(dx,dy,dz));camState.yaw=M.atan2(dx,dz);camState.pitch=M.asin(M.max(-.98,M.min(.98,dy/camState.dist)));camState.ortho=initCam.projection==='orthographic';camState.orthoH=initCam.orthoHalfHeight||M.max(1,camState.dist*M.tan((initCam.fovDeg||45)*P/360));syncProjBtn();}
resetCamera();btnReset.onclick=resetCamera;btnOrbit.onclick=()=>{camState.autoOrbit=!camState.autoOrbit;btnOrbit.classList.toggle('active',camState.autoOrbit);};
if(btnProj)btnProj.onclick=()=>{camState.ortho=!camState.ortho;syncProjBtn();};
const getProj=asp=>camState.ortho?ortho(camState.orthoH,asp,initCam.near||.05,initCam.far||200,initCam.shiftX||0,initCam.shiftY||0):persp(initCam.fovDeg||45,asp,initCam.near||.05,initCam.far||200,initCam.shiftX||0,initCam.shiftY||0);
const getEye=()=>{const cp=M.cos(camState.pitch);return[camState.target[0]+camState.dist*cp*M.sin(camState.yaw),camState.target[1]+camState.dist*M.sin(camState.pitch),camState.target[2]+camState.dist*cp*M.cos(camState.yaw)];};
let drag=null;
canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY,pan:e.button===2||e.shiftKey};};
canvas.onpointermove=e=>{if(!drag)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag.x=e.clientX;drag.y=e.clientY;if(drag.pan){const sc=(camState.ortho?camState.orthoH*2:camState.dist)*.002,rx=M.cos(camState.yaw),rz=-M.sin(camState.yaw);camState.target[0]-=dx*rx*sc;camState.target[2]-=dx*rz*sc;camState.target[1]+=dy*sc;}else{camState.yaw-=dx*.007;camState.pitch=M.max(-1.48,M.min(1.48,camState.pitch+dy*.007));}};
canvas.onpointerup=()=>{drag=null;};canvas.oncontextmenu=e=>e.preventDefault();
canvas.addEventListener('wheel',e=>{e.preventDefault();const f=1+e.deltaY*.001;if(camState.ortho)camState.orthoH=M.max(.2,M.min(120,camState.orthoH*f));else camState.dist=M.max(.8,M.min(120,camState.dist*f));},{passive:false});
canvas.ondblclick=resetCamera;
const lRad=l=>{const v=M.max(0,l.intensity??0),u=l.unit;if(!u||u==='legacy')return v;const sz=l.size||(l.kind==='diskArea'?[1.2,1.2]:[1.5,1]),a=l.kind==='rectArea'?M.max(.02,sz[0])*M.max(.02,sz[1]):l.kind==='diskArea'?P*(M.max(.02,sz[0])*.5)**2:1;return u==='watts'?(l.kind==='directional'?v:l.kind==='rectArea'||l.kind==='diskArea'?v/(P*a):v/(4*P)):u==='candela'?(l.kind==='rectArea'||l.kind==='diskArea'?v/(683*a):v/683):u==='lux'?(l.kind==='rectArea'||l.kind==='diskArea'?v/(683*P):v/683):v;};
const explDir=ir.lights.find(l=>l.kind==='directional'),ev=ir.environment;
const nishSun=!explDir&&(ev.hdriPreset==='nishita_physical'||ev.sunElevationDeg!==undefined||ev.sunAzimuthDeg!==undefined)?(()=>{const el=(ev.sunElevationDeg??32)*P/180,az=(ev.sunAzimuthDeg??38)*P/180,se=M.sin(el),am=se>-.05?1/(M.max(se,.01)+.50572*M.pow(M.max(el*180/P,0)+6.08,-1.636)):40;return{direction:[M.cos(el)*M.cos(az),-se,-M.cos(el)*M.sin(az)],color:[M.exp(-am*.11),M.exp(-am*.21),M.exp(-am*.44)],intensity:se>-.03?M.max(1.2,3.4*M.max(se,.15)):0};})():null;
const dirLight=explDir||nishSun||{direction:[-.45,-.8,-.4],color:[1,.98,.95],intensity:2.6};
const dirInt=lRad(dirLight);
const keyDir=norm3([-(dirLight.direction||[-.4,-.8,-.4])[0],-(dirLight.direction||[-.4,-.8,-.4])[1],-(dirLight.direction||[-.4,-.8,-.4])[2]]);
const localLights=ir.lights.filter(l=>l.kind==='point'||l.kind==='spot'||l.kind==='rectArea'||l.kind==='diskArea').slice(0,8).map(l=>{const c=l.color||[1,1,1],isA=l.kind==='rectArea'||l.kind==='diskArea',sz=l.size||[1,1],ar=l.kind==='diskArea'?P*(sz[0]*.5)**2:sz[0]*sz[1],it=lRad(l)*(isA?M.max(.25,ar):1),sp=l.kind==='spot'||isA,outD=isA?M.min(89,(l.spreadDeg??180)*.5):M.max((l.innerConeDeg??22)+.5,l.outerConeDeg??38),inD=isA?outD*.6:(l.innerConeDeg??22);return{pos:l.position||[0,3,0],range:l.range>0?l.range:25,ci:[c[0]*it,c[1]*it,c[2]*it],dir:norm3(l.direction||[0,-1,0]),inCos:sp?M.cos(inD*P/180):-2,outCos:sp?M.cos(outD*P/180):-2};});
const bg=ev.background||[.05,.06,.09],amb=ev.ambientIntensity??.3,exp=ev.exposure??1,fogD=M.max(0,ev.fogDensity??0),fogK=M.max(0,ev.fogHeightFalloff??0),fogC=ev.fogColor||bg;
const tmModes=['agx-punchy','agx','aces','neutral'],tmLabels=['AgX Punchy','AgX','ACES','Neutral'];
let tmIdx=M.max(0,tmModes.indexOf(ev.toneMapping||'agx-punchy'));
const syncTmBtn=()=>{if(btnTm){btnTm.textContent=tmLabels[tmIdx];btnTm.classList.toggle('active',tmIdx!==0);}};
syncTmBtn();if(btnTm)btnTm.onclick=()=>{tmIdx=(tmIdx+1)%4;syncTmBtn();};
const resize=()=>{const dpr=M.min(window.devicePixelRatio||1,2),w=M.max(1,M.floor(canvas.clientWidth*dpr)),h=M.max(1,M.floor(canvas.clientHeight*dpr));if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}};
let frames=0,lastFps=performance.now(),lastTs=performance.now();
const tickFps=now=>{frames++;if(now-lastFps>=400){fpsEl.textContent=M.round(frames*1000/(now-lastFps))+' FPS';frames=0;lastFps=now;}};
async function tryWebGPU(){
if(!navigator.gpu)return false;
const adapter=await navigator.gpu.requestAdapter();if(!adapter)return false;
const device=await adapter.requestDevice(),ctx=canvas.getContext('webgpu');if(!ctx)return false;
const format=navigator.gpu.getPreferredCanvasFormat();ctx.configure({device,format,alphaMode:'opaque'});
const buildVerts=()=>{
const opVerts=[],trVerts=[];
for(const d of drawables){
const m=d.mat,bc=m.baseColor||[.8,.8,.8,1],em=m.emissive||[0,0,0],es=m.emissiveStrength??1,tr=m.transmission??0,shA=m.sheen??0,shC=m.sheenColor||(shA>0?[shA,shA,shA]:[0,0,0]),ac=m.attenuationColor||[1,1,1],th=m.thicknessFactor??0,ad=m.attenuationDistance??0,optD=th>0&&ad>0?th/ad:0;
const flags=(m.unlit?1:0)|(m.doubleSided?2:0)|(M.min(2000,M.round(M.max(0,m.dispersion??0)*100))<<2);
const cut=m.alphaMode==='mask'?(m.alphaCutoff??.5):-1,dst=(m.alphaMode==='blend'||tr>.01||bc[3]<.999)?trVerts:opVerts;
for(const vi of d.idx){const p=d.worldPos[vi],n=d.worldNorm[vi],vc=d.col?d.col[vi]:null;dst.push(p[0],p[1],p[2],n[0],n[1],n[2],bc[0]*(vc?vc[0]:1),bc[1]*(vc?vc[1]:1),bc[2]*(vc?vc[2]:1),bc[3]*(vc?vc[3]:1),em[0]*es,em[1]*es,em[2]*es,m.specularFactor??1,m.metallic??.2,M.max(.045,m.roughness??.5),m.ior??1.5,tr,m.clearcoat??0,M.max(.04,m.clearcoatRoughness??.08),cut,flags,shC[0],shC[1],shC[2],M.max(.08,m.sheenRoughness??.5),ac[0],ac[1],ac[2],optD);}
}
return{opVerts,trVerts};
};
const initV=buildVerts();
const mkBuf=arr=>{const f=new F(arr),b=device.createBuffer({size:M.max(120,f.byteLength),usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});if(f.byteLength)device.queue.writeBuffer(b,0,f);return{buf:b,count:arr.length/30};};
const opMesh=mkBuf(initV.opVerts),trMesh=mkBuf(initV.trVerts),uBuf=device.createBuffer({size:544,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
const shader=device.createShaderModule({code:\`struct Lgt{posR:vec4f,colIn:vec4f,dirOut:vec4f};
struct U{vp:mat4x4f,eye:vec4f,ldir:vec4f,lcol:vec4f,env:vec4f,bg:vec4f,fog:vec4f,lights: array<Lgt, 8>};
@group(0) @binding(0) var<uniform> u:U;
struct VO{@builtin(position) pos:vec4f,@location(0) wp:vec3f,@location(1) wn:vec3f,@location(2) col:vec4f,@location(3) ems:vec4f,@location(4) mr:vec4f,@location(5) cc:vec4f,@location(6) sh:vec4f,@location(7) vol:vec4f};
@vertex fn vs(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) c:vec4f,@location(3) e:vec4f,@location(4) mr:vec4f,@location(5) cc:vec4f,@location(6) sh:vec4f,@location(7) vol:vec4f)->VO{return VO(u.vp*vec4f(p,1.),p,n,c,e,mr,cc,sh,vol);}
fn agxC(x:f32)->f32{var t=array<f32,23>(0.,.00814,.01773,.02914,.04354,.0609,.07903,.10555,.13984,.18287,.23837,.31058,.40412,.51161,.61686,.70833,.78577,.84625,.89479,.9362,.96856,.9979,1.);let s=clamp(x*32.,0.,22.);let i0=min(u32(s),21u);return mix(t[i0],t[i0+1u],s-f32(i0));}
fn agxT(c:vec3f,p:bool)->vec3f{let mI=mat3x3f(vec3f(.6285,.1105,.0885),vec3f(.2785,.7785,.188),vec3f(.093,.111,.7235));let mO=mat3x3f(vec3f(1.6095,-.1755,-.156),vec3f(-.451,1.2025,-.2915),vec3f(-.1585,-.027,1.4475));var v=max(mI*max(c,vec3f(1e-6)),vec3f(1e-6));var x=clamp((log2(v)+12.47393)/25.,vec3f(0.),vec3f(1.));if(p){let sh=clamp((vec3f(.393)-x)/.393,vec3f(0.),vec3f(1.));x=pow(clamp(x-1.7115*pow(sh,vec3f(2.195))*x,vec3f(0.),vec3f(1.)),vec3f(1.0937));}return clamp(mO*pow(vec3f(agxC(x.r),agxC(x.g),agxC(x.b)),vec3f(2.4)),vec3f(0.),vec3f(1.));}
fn agxPunchy(c:vec3f)->vec3f{return agxT(c,true);}
fn toneMap(c:vec3f,m:u32)->vec3f{if(m==0u){return agxPunchy(c);}if(m==1u){return agxT(c,false);}let x=max(c,vec3f(0.));if(m==2u){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),vec3f(0.),vec3f(1.));}return clamp(x/(x+vec3f(1.)),vec3f(0.),vec3f(1.));}
fn lin2srgb(c:vec3f)->vec3f{let v=clamp(c,vec3f(0.),vec3f(1.));return select(1.055*pow(v,vec3f(1./2.4))-.055,12.92*v,v<=vec3f(.0031308));}
fn envD(R:vec3f,r:f32)->vec3f{let h=clamp(R.y*.5+.5,0.,1.);return mix(max(u.bg.rgb*.7,vec3f(.06,.07,.09)),mix(vec3f(.42,.5,.62),vec3f(.75,.86,1.),h),smoothstep(.15,.85,h))+vec3f(pow(max(R.y,0.),mix(14.,1.5,r))*mix(1.15,.25,r));}
fn evalPbr(N:vec3f,V:vec3f,L:vec3f,lc:vec3f,bs:vec3f,met:f32,r:f32,F0:vec3f,F90:f32,cc:f32,ccR:f32,shC:vec3f,shR:f32,ms:vec3f)->vec3f{
let ndl=max(dot(N,L),0.);if(ndl<=0.){return vec3f(0.);}
let H=normalize(V+L);let ndh=max(dot(N,H),0.);let vdh=max(dot(V,H),0.);let ndv=max(dot(N,V),1e-4);
let a=r*r;let a2=max(a*a,1e-5);let d=ndh*ndh*(a2-1.)+1.;let D=a2/(3.14159265*d*d);
let Vis=.5/max(ndl*sqrt(ndv*ndv*(1.-a2)+a2)+ndv*sqrt(ndl*ndl*(1.-a2)+a2),1e-5);
let omv=clamp(1.-vdh,0.,1.);let o5=omv*omv*omv*omv*omv;let F=F0+(vec3f(F90)-F0)*o5;
var at=1.;var ct=vec3f(0.);
if(cc>.001){let ca=max(ccR*ccR,.002);let ca2=ca*ca;let cd=ndh*ndh*(ca2-1.)+1.;let cF=.04+.96*o5;ct=vec3f(cc*(ca2/(3.14159265*cd*cd))*(.25/max(vdh*vdh,.01))*cF);at*=1.-cc*cF;}
var sh=vec3f(0.);let shM=max(shC.r,max(shC.g,shC.b));
if(shM>.001){let ir=1./max(shR*shR,.04);sh=shC*((2.+ir)*pow(max(1.-ndh*ndh,1e-4),ir*.5)*.15915494)*(.25/max(ndl+ndv-ndl*ndv,.1));at*=1.-shM*.15;}
return(((1.-F)*(1.-met)*bs*.31830989+D*Vis*F*ms)*at+ct+sh)*lc*ndl;}
@fragment fn fs(i:VO,@builtin(front_facing) ff:bool)->@location(0) vec4f{
let flags=u32(i.cc.w+.5);let disp = f32(flags >> 2u) * 0.01;
if(!ff&&(flags&2u)==0u){discard;}if(i.cc.z>=0.&&i.col.a<i.cc.z){discard;}
if((flags&1u)!=0u){return vec4f(lin2srgb(toneMap((i.col.rgb+i.ems.xyz)*u.env.y,u32(u.env.z+.5))),i.col.a);}
let N=select(-normalize(i.wn),normalize(i.wn),ff);let V=normalize(u.eye.xyz-i.wp);let ndv=max(dot(N,V),1e-4);
let met=clamp(i.mr.x,0.,1.);let r=clamp(i.mr.y,.045,1.);let ior=max(i.mr.z,0.);let tr=clamp(i.mr.w,0.,1.);
let r0=(ior-1.)/max(ior+1.,1e-4);let dF0=select(0.,r0*r0,ior>.001)*i.ems.w;let F0=mix(vec3f(dF0),i.col.rgb,met);let F90=mix(i.ems.w,1.,met);
let ms=vec3f(1.)+F0*(1./max(1.-r*.45,.4)-1.);let bs=i.col.rgb*(1.-tr*(1.-met));
var col=evalPbr(N,V,normalize(u.ldir.xyz),u.lcol.rgb*u.lcol.w,bs,met,r,F0,F90,i.cc.x,i.cc.y,i.sh.xyz,i.sh.w,ms);
let lc=min(u32(u.eye.w+.5),8u);
for(var li=0u;li<lc;li=li+1u){let lg=u.lights[li];let toL=lg.posR.xyz-i.wp;let dist=length(toL);let L=toL/max(dist,1e-4);let rt=dist/max(lg.posR.w,1e-3);let w1=clamp(1.-rt*rt*rt*rt,0.,1.);var att=(w1*w1)/(dist*dist+.01);if(lg.colIn.w>-1.5){att*=smoothstep(lg.dirOut.w,max(lg.colIn.w,lg.dirOut.w+1e-4),dot(-L,normalize(lg.dirOut.xyz)));}if(att>1e-4){col+=evalPbr(N,V,L,lg.colIn.xyz*att,bs,met,r,F0,F90,i.cc.x,i.cc.y,i.sh.xyz,i.sh.w,ms);}}
let R=reflect(-V,N);let omn=clamp(1.-ndv,0.,1.);let o5=omn*omn*omn*omn*omn;
let Fv=F0+(max(vec3f(1.-r),F0)-F0)*o5;
var ibl=envD(N,.92)*(.25+u.env.x*1.25)*bs*(1.-Fv)*(1.-met)+envD(R,r)*(.35+u.env.x*1.45)*Fv*ms;
if(i.cc.x>.001){let cFv=.04+.96*o5;ibl=ibl*(1.-i.cc.x*cFv)+envD(R,i.cc.y)*(.35+u.env.x*1.45)*i.cc.x*cFv;}
var outA=i.col.a;
if(tr>.01){let eta=1./max(ior,1.);let refr=refract(-V, N, eta);let tD=select(R,normalize(refr),dot(refr,refr)>1e-4);let fGl=dF0+(1.-dF0)*o5;var volAtt=vec3f(1.);if(i.vol.w>1e-4){let ac=clamp(i.vol.rgb,vec3f(1e-4),vec3f(1.));volAtt = exp(log(ac)*min(i.vol.w/max(ndv,.35),24.));}var eT=envD(tD,r*.7);if(disp>.001){let hs=(max(ior,1.)-1.)*.025*disp;let rR=refract(-V,N,1./max(1.001,ior-hs));let rB=refract(-V,N,1./max(1.001,ior+hs));eT=vec3f(envD(select(R,normalize(rR),dot(rR,rR)>1e-4),r*.7).r,eT.g,envD(select(R,normalize(rB),dot(rB,rB)>1e-4),r*.7).b);}ibl+=eT*i.col.rgb*volAtt*tr*(1.-fGl)*(.55+u.env.x);outA=clamp(fGl+(1.-tr)*(1.-fGl),.14,1.);}
var hdr=col+ibl+i.ems.xyz;
if(u.env.w>1e-5){let d=length(i.wp-u.eye.xyz);let k=u.fog.w;let dy=i.wp.y-u.eye.y;let b=exp(-k*max(u.eye.y,0.));let tau=select(u.env.w*d*b,u.env.w*d*b*(1.-exp(-k*dy))/(k*dy),k>1e-4&&abs(k*dy)>1e-4);hdr=mix(u.fog.rgb,hdr,exp(-clamp(tau,0.,12.)));}
return vec4f(lin2srgb(toneMap(hdr*u.env.y,u32(u.env.z+.5))),outA);}\`});
const vLayout=[{arrayStride:120,attributes:[0,12,24,40,56,72,88,104].map((o,i)=>({shaderLocation:i,offset:o,format:i<2?'float32x3':'float32x4'}))}];
const opPipe=device.createRenderPipeline({layout:'auto',vertex:{module:shader,entryPoint:'vs',buffers:vLayout},fragment:{module:shader,entryPoint:'fs',targets:[{format}]},primitive:{topology:'triangle-list',cullMode:'none'},depthStencil:{format:'depth24plus',depthWriteEnabled:true,depthCompare:'less'}});
const trPipe=device.createRenderPipeline({layout:'auto',vertex:{module:shader,entryPoint:'vs',buffers:vLayout},fragment:{module:shader,entryPoint:'fs',targets:[{format,blend:{color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha',operation:'add'},alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'}}}]},primitive:{topology:'triangle-list',cullMode:'none'},depthStencil:{format:'depth24plus',depthWriteEnabled:false,depthCompare:'less'}});
const opBind=device.createBindGroup({layout:opPipe.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uBuf}}]}),trBind=device.createBindGroup({layout:trPipe.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uBuf}}]});
let depthTex=null;
const ensureDepth=()=>{if(!depthTex||depthTex.width!==canvas.width||depthTex.height!==canvas.height){depthTex?.destroy();depthTex=device.createTexture({size:[canvas.width,canvas.height],format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT});}};
modeEl.textContent='WebGPU GGX·AgX';
function frame(now){
const dt=M.min(.05,(now-lastTs)/1000);lastTs=now;
if(camState.autoOrbit)camState.yaw+=dt*.45;
if(stepAnim(dt)){const nv=buildVerts();if(nv.opVerts.length)device.queue.writeBuffer(opMesh.buf,0,new F(nv.opVerts));if(nv.trVerts.length)device.queue.writeBuffer(trMesh.buf,0,new F(nv.trVerts));}
resize();ensureDepth();
const eye=getEye(),vp=mul4(getProj(canvas.width/canvas.height),lookAt(eye,camState.target,initCam.up||[0,1,0]));
const u=new F(136);u.set(vp,0);u.set([eye[0],eye[1],eye[2],localLights.length],16);u.set([keyDir[0],keyDir[1],keyDir[2],0],20);u.set([dirLight.color[0],dirLight.color[1],dirLight.color[2],dirInt],24);u.set([amb,exp,tmIdx,fogD],28);u.set([bg[0],bg[1],bg[2],0],32);u.set([fogC[0],fogC[1],fogC[2],fogK],36);
for(let li=0;li<localLights.length;li++){const lg=localLights[li],o=40+li*12;u.set([lg.pos[0],lg.pos[1],lg.pos[2],lg.range],o);u.set([lg.ci[0],lg.ci[1],lg.ci[2],lg.inCos],o+4);u.set([lg.dir[0],lg.dir[1],lg.dir[2],lg.outCos],o+8);}
device.queue.writeBuffer(uBuf,0,u);
const enc=device.createCommandEncoder(),pass=enc.beginRenderPass({colorAttachments:[{view:ctx.getCurrentTexture().createView(),clearValue:{r:bg[0],g:bg[1],b:bg[2],a:1},loadOp:'clear',storeOp:'store'}],depthStencilAttachment:{view:depthTex.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'}});
if(opMesh.count>0){pass.setPipeline(opPipe);pass.setBindGroup(0,opBind);pass.setVertexBuffer(0,opMesh.buf);pass.draw(opMesh.count);}
if(trMesh.count>0){pass.setPipeline(trPipe);pass.setBindGroup(0,trBind);pass.setVertexBuffer(0,trMesh.buf);pass.draw(trMesh.count);}
pass.end();device.queue.submit([enc.finish()]);tickFps(now);requestAnimationFrame(frame);
}
requestAnimationFrame(frame);return true;
}
function startCanvas2D(){
modeEl.textContent='Canvas3D Fallback';const ctx=canvas.getContext('2d');
const srgbByte=v=>{const c=M.min(1,M.max(0,v));return M.round(M.min(1,M.max(0,c<=.0031308?12.92*c:1.055*M.pow(c,1/2.4)-.055))*255);};
const bgHex='rgb('+bg.map(srgbByte).join(',')+')',tone=v=>{const x=M.max(0,v*exp);if(tmIdx===2)return srgbByte((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14));if(tmIdx===3)return srgbByte(x/(x+1));const l=M.min(1,M.max(0,(M.log2(M.max(x,1e-6))+12.47393)/25)),m=tmIdx===0?M.pow(l,1.0937):l;return srgbByte(m*m*(3-2*m));};
function frame(now){
const dt=M.min(.05,(now-lastTs)/1000);lastTs=now;if(camState.autoOrbit)camState.yaw+=dt*.45;stepAnim(dt);resize();
const W=canvas.width,H=canvas.height;ctx.fillStyle=bgHex;ctx.fillRect(0,0,W,H);
const eye=getEye(),vp=mul4(getProj(W/H),lookAt(eye,camState.target,initCam.up||[0,1,0]));
const proj=p=>{const w=vp[3]*p[0]+vp[7]*p[1]+vp[11]*p[2]+vp[15];if(w<=.05)return null;return[((vp[0]*p[0]+vp[4]*p[1]+vp[8]*p[2]+vp[12])/w*.5+.5)*W,(.5-(vp[1]*p[0]+vp[5]*p[1]+vp[9]*p[2]+vp[13])/w*.5)*H,(vp[2]*p[0]+vp[6]*p[1]+vp[10]*p[2]+vp[14])/w];};
const tris=[];
for(const d of drawables){
const m=d.mat,bc=m.baseColor||[.8,.8,.8,1];if(m.alphaMode==='mask'&&!d.col&&bc[3]<(m.alphaCutoff??.5))continue;
const em=m.emissive||[0,0,0],es=m.emissiveStrength??1;
for(let i=0;i<d.idx.length;i+=3){
const i0=d.idx[i],i1=d.idx[i+1],i2=d.idx[i+2],p0=d.worldPos[i0],p1=d.worldPos[i1],p2=d.worldPos[i2],s0=proj(p0),s1=proj(p1),s2=proj(p2);if(!s0||!s1||!s2)continue;
const area=(s1[0]-s0[0])*(s2[1]-s0[1])-(s1[1]-s0[1])*(s2[0]-s0[0]);if(area>=0&&!m.doubleSided)continue;
const vc0=d.col?d.col[i0]:null,vc1=d.col?d.col[i1]:null,vc2=d.col?d.col[i2]:null;
const br=bc[0]*(vc0?(vc0[0]+vc1[0]+vc2[0])/3:1),bgc=bc[1]*(vc0?(vc0[1]+vc1[1]+vc2[1])/3:1),bb=bc[2]*(vc0?(vc0[2]+vc1[2]+vc2[2])/3:1),ba=bc[3]*(vc0?(vc0[3]+vc1[3]+vc2[3])/3:1);
if(m.alphaMode==='mask'&&ba<(m.alphaCutoff??.5))continue;
let r=br+em[0]*es,g=bgc+em[1]*es,b=bb+em[2]*es;
if(!m.unlit){
let fn=norm3(cross([p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]],[p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]]));if(area>=0)fn=[-fn[0],-fn[1],-fn[2]];
const ndl=M.max(0,dot(fn,keyDir));let lr=amb+ndl*dirLight.color[0]*dirInt*.45,lg=amb+ndl*dirLight.color[1]*dirInt*.45,lb=amb+ndl*dirLight.color[2]*dirInt*.45;
const cx=(p0[0]+p1[0]+p2[0])/3,cy=(p0[1]+p1[1]+p2[1])/3,cz=(p0[2]+p1[2]+p2[2])/3;
for(const lt of localLights){const dx=lt.pos[0]-cx,dy=lt.pos[1]-cy,dz=lt.pos[2]-cz,dist=M.hypot(dx,dy,dz)||1e-4;if(lt.inCos>-1.5&&-(dx*lt.dir[0]+dy*lt.dir[1]+dz*lt.dir[2])/dist<lt.outCos)continue;const lnd=M.max(0,(fn[0]*dx+fn[1]*dy+fn[2]*dz)/dist),att=M.pow(M.max(0,1-M.pow(dist/lt.range,4)),2)/(dist*dist+.01);lr+=lnd*lt.ci[0]*att*.45;lg+=lnd*lt.ci[1]*att*.45;lb+=lnd*lt.ci[2]*att*.45;}
r=br*lr+em[0]*es;g=bgc*lg+em[1]*es;b=bb*lb+em[2]*es;
}
const alpha=m.transmission>.01?M.max(.22,1-m.transmission*.72):ba;
if(m.transmission>.01&&m.thicknessFactor>0&&m.attenuationDistance>0&&m.attenuationColor){const od=M.min(m.thicknessFactor/m.attenuationDistance,24);r*=M.exp(M.log(M.max(1e-4,m.attenuationColor[0]))*od);g*=M.exp(M.log(M.max(1e-4,m.attenuationColor[1]))*od);b*=M.exp(M.log(M.max(1e-4,m.attenuationColor[2]))*od);}
if(fogD>1e-5){const fd=M.hypot((p0[0]+p1[0]+p2[0])/3-eye[0],(p0[1]+p1[1]+p2[1])/3-eye[1],(p0[2]+p1[2]+p2[2])/3-eye[2]),tr=M.exp(-M.min(12,fogD*fd*M.exp(-fogK*M.max(eye[1],0))));r=fogC[0]+(r-fogC[0])*tr;g=fogC[1]+(g-fogC[1])*tr;b=fogC[2]+(b-fogC[2])*tr;}
tris.push({z:(s0[2]+s1[2]+s2[2])/3,s0,s1,s2,col:alpha<.99?'rgba('+tone(r)+','+tone(g)+','+tone(b)+','+alpha.toFixed(2)+')':'rgb('+tone(r)+','+tone(g)+','+tone(b)+')'});
}
}
tris.sort((a,b)=>b.z-a.z);
for(const t of tris){ctx.fillStyle=t.col;ctx.beginPath();ctx.moveTo(t.s0[0],t.s0[1]);ctx.lineTo(t.s1[0],t.s1[1]);ctx.lineTo(t.s2[0],t.s2[1]);ctx.closePath();ctx.fill();}
tickFps(now);requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
}
tryWebGPU().then(ok=>{if(!ok)startCanvas2D();}).catch(startCanvas2D);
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

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Bary 3D</title><style>${VIEWER_CSS}</style></head><body><div id="app"><canvas id="viewport"></canvas><div class="hud"><div class="card"><div class="title"><span>${title}</span>${badgeHtml}<span id="hud-mode" class="badge mode">Initializing</span></div><div class="sub"><span id="hud-fps">-- FPS</span><span id="hud-stats">Loading scene…</span></div></div></div><div class="toolbar"><button id="btn-anim" type="button">Pause</button><button id="btn-proj" type="button">Persp</button><button id="btn-tm" type="button">AgX Punchy</button><button id="btn-reset" type="button">Reset Cam</button><button id="btn-orbit" type="button">Auto-Orbit</button><button id="btn-drawer" class="${activeBtnClass.trim()}" type="button">IR Code</button></div><aside id="ir-drawer" class="drawer${openClass}"><div class="drawer-head"><span>bary.scene.v1 (Canonical IR)</span><button id="btn-copy" type="button">Copy IR</button></div><pre id="ir-code"></pre></aside><div class="hint">Drag: Orbit · Scroll: Zoom · Right-Drag / Shift: Pan · Double-Click: Reset</div></div><script id="bary-scene-ir" type="application/json">${irJson}</script><script id="bary-verify-report" type="application/json">${reportJson}</script><script>${VIEWER_SCRIPT}</script></body></html>`;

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
