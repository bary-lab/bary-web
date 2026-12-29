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
  '.hud,.toolbar,.hint,.drawer{position:fixed}',
  '.card,button,.drawer{backdrop-filter:blur(10px);border:1px solid #94a3b840}',
  '.hud,.drawer,.toolbar,.title,.sub,.drawer-head{display:flex}',
  '.hud,.drawer{flex-direction:column}',
  '.hud{top:14px;left:14px;gap:8px;pointer-events:none;z-index:10;max-width:360px}',
  '.card{background:#0c1018c7;border-radius:10px;padding:10px 13px;pointer-events:auto}',
  '.title{font-size:13px;font-weight:600;align-items:center;gap:8px}',
  '.sub{font:11px monospace;color:#94a3b8;margin-top:4px;gap:10px;flex-wrap:wrap}',
  '.badge{padding:2px 7px;border-radius:999px;font:700 10px monospace}',
  '.pass{background:#10b9812e;color:#34d399;border:1px solid #34d39966}',
  '.fail{background:#f43f5e2e;color:#fb7185;border:1px solid #fb718566}',
  '.mode{background:#38bdf829;color:#38bdf8;border:1px solid #38bdf859}',
  '.toolbar{top:14px;right:14px;gap:6px;z-index:20}',
  'button{background:#0f172ad1;color:#e2e8f0;border-radius:8px;padding:7px 11px;font:600 11px inherit;cursor:pointer}',
  'button:hover{border-color:#38bdf8;color:#fff}button.active{background:#0ea5e938;border-color:#38bdf8;color:#7dd3fc}',
  '.hint{left:14px;bottom:14px;font-size:11px;color:#94a3b8;background:#0c1018ad;border:1px solid #94a3b82e;border-radius:8px;padding:6px 10px;pointer-events:none}',
  '.drawer{top:54px;right:14px;bottom:14px;width:min(460px,calc(100vw - 28px));background:#0a0e16f0;border-radius:12px;z-index:18;transform:translateX(calc(100% + 24px));transition:.2s;overflow:hidden}',
  '.drawer.open{transform:none}',
  '.drawer-head{align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid #94a3b82e;font-weight:600}',
  '.drawer pre{flex:1;overflow:auto;padding:12px;font:11px/1.45 monospace;color:#cbd5e1;white-space:pre}',
].join('');

const VIEWER_SCRIPT = `
(()=>{
const M=Math,F=Float32Array,P=M.PI,S=M.sin,C=M.cos,A=Array.isArray,$=i=>document.getElementById(i),ir=JSON.parse($('bary-scene-ir').textContent),report=JSON.parse($('bary-verify-report').textContent);
const cv=$('viewport'),fE=$('hud-fps'),mE=$('hud-mode'),sE=$('hud-stats'),dw=$('ir-drawer'),cP=$('ir-code'),bD=$('btn-drawer'),bO=$('btn-orbit'),bR=$('btn-reset'),bA=$('btn-anim'),bP=$('btn-proj'),bT=$('btn-tm'),bS=$('btn-shot'),bC=$('btn-copy');
cP.textContent=JSON.stringify(ir,null,2);bD.onclick=()=>{dw.classList.toggle('open');bD.classList.toggle('active');};
bC.onclick=()=>{navigator.clipboard?.writeText(cP.textContent);bC.textContent='Copied';setTimeout(()=>(bC.textContent='Copy IR'),1200);};
const n3=v=>{const l=M.hypot(v[0],v[1],v[2])||1;return[v[0]/l,v[1]/l,v[2]/l];},cx=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dt3=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const m4=(a,b)=>{const o=new F(16);for(let c=0;c<4;c++){const b0=b[c*4],b1=b[c*4+1],b2=b[c*4+2],b3=b[c*4+3];o[c*4]=a[0]*b0+a[4]*b1+a[8]*b2+a[12]*b3;o[c*4+1]=a[1]*b0+a[5]*b1+a[9]*b2+a[13]*b3;o[c*4+2]=a[2]*b0+a[6]*b1+a[10]*b2+a[14]*b3;o[c*4+3]=a[3]*b0+a[7]*b1+a[11]*b2+a[15]*b3;}return o;};
const trs=(p,q,s)=>{const ql=M.hypot(q[0],q[1],q[2],q[3])||1,x=q[0]/ql,y=q[1]/ql,z=q[2]/ql,w=q[3]/ql,x2=x+x,y2=y+y,z2=z+z,xx=x*x2,xy=x*y2,xz=x*z2,yy=y*y2,yz=y*z2,zz=z*z2,wx=w*x2,wy=w*y2,wz=w*z2;return new F([(1-(yy+zz))*s[0],(xy+wz)*s[0],(xz-wy)*s[0],0,(xy-wz)*s[1],(1-(xx+zz))*s[1],(yz+wx)*s[1],0,(xz+wy)*s[2],(yz-wx)*s[2],(1-(xx+yy))*s[2],0,p[0],p[1],p[2],1]);};
const la=(e,t,u)=>{const f=n3([t[0]-e[0],t[1]-e[1],t[2]-e[2]]),s=n3(cx(f,u)),r=cx(s,f);return new F([s[0],r[0],-f[0],0,s[1],r[1],-f[1],0,s[2],r[2],-f[2],0,-dt3(s,e),-dt3(r,e),dt3(f,e),1]);};
const ps=(fv,ap,nr,fr,sx=0,sy=0)=>{const a=M.max(ap,1e-4),f=1/M.tan((fv*P)/360),nf=1/(nr-fr),o=new F(16);o[0]=f/a;o[5]=f;o[10]=fr*nf;o[11]=-1;o[14]=fr*nr*nf;if(M.abs(sx)>1e-6||M.abs(sy)>1e-6){o[8]+=a>=1?2*sx:2*sx/a;o[9]+=a>=1?2*sy*a:2*sy;}return o;};
const ortho=(hh,ap,nr,fr,sx=0,sy=0)=>{const a=M.max(ap,1e-4),h=M.max(1e-3,hh),w=h*a,nf=1/(nr-fr),o=new F(16);o[0]=1/w;o[5]=1/h;o[10]=nf;o[14]=nr*nf;o[15]=1;if(M.abs(sx)>1e-6||M.abs(sy)>1e-6){o[12]-=a>=1?2*sx:2*sx/a;o[13]-=a>=1?2*sy*a:2*sy;}return o;};
const xp=(m,p)=>[m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12],m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13],m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]];
const xd=(m,d)=>n3([m[0]*d[0]+m[4]*d[1]+m[8]*d[2],m[1]*d[0]+m[5]*d[1]+m[9]*d[2],m[2]*d[0]+m[6]*d[1]+m[10]*d[2]]);
function bM(g){
const p=g.params||{},po=[],nm=[],ix=[];let col=null;
const qd=(c,n)=>{const b=po.length;for(const v of c){po.push(v);nm.push(n);}ix.push(b,b+1,b+2,b,b+2,b+3);};
if(g.kind==='meshInline'&&A(p.positions)&&p.positions.length>=9){
const vc=M.floor(p.positions.length/3),rc=A(p.colors)?p.colors:null,cs=rc&&rc.length>=vc*4?4:(rc&&rc.length>=vc*3?3:0);if(cs)col=[];
for(let i=0;i<vc;i++){po.push([p.positions[i*3],p.positions[i*3+1],p.positions[i*3+2]]);nm.push(A(p.normals)&&p.normals.length>=(i+1)*3?[p.normals[i*3],p.normals[i*3+1],p.normals[i*3+2]]:[0,1,0]);if(cs)col.push([rc[i*cs],rc[i*cs+1],rc[i*cs+2],cs===4?rc[i*4+3]:1]);}
if(A(p.indices)&&p.indices.length>=3){for(let i=0;i<p.indices.length;i++)ix.push(p.indices[i]);}else{for(let i=0;i<vc;i++)ix.push(i);}
}else if(g.kind==='box'||g.kind==='gltfRef'||g.kind==='meshInline'){
const b0=g.boundsMin,b1=g.boundsMax,sz=A(p.size)?p.size:null,hx=(p.width??(sz?sz[0]:(b0&&b1?b1[0]-b0[0]:1)))/2,hy=(p.height??(sz?sz[1]:(b0&&b1?b1[1]-b0[1]:1)))/2,hz=(p.depth??(sz?sz[2]:(b0&&b1?b1[2]-b0[2]:1)))/2;
qd([[-hx,-hy,hz],[hx,-hy,hz],[hx,hy,hz],[-hx,hy,hz]],[0,0,1]);qd([[hx,-hy,-hz],[-hx,-hy,-hz],[-hx,hy,-hz],[hx,hy,-hz]],[0,0,-1]);
qd([[hx,-hy,hz],[hx,-hy,-hz],[hx,hy,-hz],[hx,hy,hz]],[1,0,0]);qd([[-hx,-hy,-hz],[-hx,-hy,hz],[-hx,hy,hz],[-hx,hy,-hz]],[-1,0,0]);
qd([[-hx,hy,hz],[hx,hy,hz],[hx,hy,-hz],[-hx,hy,-hz]],[0,1,0]);qd([[-hx,-hy,-hz],[hx,-hy,-hz],[hx,-hy,hz],[-hx,-hy,hz]],[0,-1,0]);
}else if(g.kind==='plane'){const hx=(p.width??10)/2,hz=(p.depth??p.height??10)/2;qd([[-hx,0,hz],[hx,0,hz],[hx,0,-hz],[-hx,0,-hz]],[0,1,0]);}
else if(g.kind==='sphere'){const r=p.radius??.5,ws=18,hs=12;for(let y=0;y<=hs;y++){const th=y*P/hs,st=S(th),ct=C(th);for(let x=0;x<=ws;x++){const ph=x*2*P/ws,nx=-C(ph)*st,ny=ct,nz=S(ph)*st;po.push([nx*r,ny*r,nz*r]);nm.push([nx,ny,nz]);}}for(let y=0,rw=ws+1;y<hs;y++)for(let x=0;x<ws;x++){const a=y*rw+x,b=a+1,c=a+rw,d=c+1;if(y)ix.push(a,c,b);if(y<hs-1)ix.push(b,c,d);}}
else if(g.kind==='cylinder'){const rt=p.radiusTop??p.radius??.5,rb=p.radiusBottom??p.radius??.5,hh=(p.height??1)/2,sg=20,sl=(rb-rt)/M.max(hh*2,1e-4);for(let y=0;y<=1;y++){const r=y?rb:rt,py=y?-hh:hh;for(let i=0;i<=sg;i++){const a=i*2*P/sg,s=S(a),c=C(a);po.push([r*s,py,r*c]);nm.push(n3([s,sl,c]));}}for(let i=0,st=sg+1;i<sg;i++)ix.push(i,i+st,i+1,i+st,i+st+1,i+1);const cp=(t,r)=>{if(r<=1e-5)return;const ci=po.length,py=t?hh:-hh,ny=t?1:-1;po.push([0,py,0]);nm.push([0,ny,0]);for(let i=0;i<=sg;i++){const a=i*2*P/sg;po.push([r*S(a),py,r*C(a)]);nm.push([0,ny,0]);}for(let i=0,rs=ci+1;i<sg;i++)ix.push(ci,t?rs+i:rs+i+1,t?rs+i+1:rs+i);};cp(1,rt);cp(0,rb);}
else if(g.kind==='torus'){const R=p.majorRadius??p.radius??.7,t=p.minorRadius??p.tube??.24,rs=12,ts=24;for(let j=0;j<=rs;j++){const v=j*2*P/rs,cv0=C(v),sv=S(v);for(let i=0;i<=ts;i++){const u=i*2*P/ts,cu=C(u),su=S(u);po.push([(R+t*cv0)*cu,t*sv,(R+t*cv0)*su]);nm.push([cv0*cu,sv,cv0*su]);}}for(let j=0,rw=ts+1;j<rs;j++)for(let i=0;i<ts;i++){const a=j*rw+i,b=a+rw,c=b+1,d=a+1;ix.push(a,b,d,b,c,d);}}
return{po,nm,ix,col};
}
const mM=new Map(ir.materials.map(m=>[m.id,m])),nM=new Map(ir.nodes.map(n=>[n.id,n])),wC=new Map();
const gW=(i,sn=new Set())=>{if(wC.has(i))return wC.get(i);if(sn.has(i))return new F([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);sn.add(i);const n=nM.get(i),lm=trs(n.position,n.rotationQuat,n.scale),wm=n.parentId&&nM.has(n.parentId)?m4(gW(n.parentId,sn),lm):lm;wC.set(i,wm);return wm;};
const dr=[];let tT=0;
for(const n of ir.nodes){if(!n.visible||!n.geometry)continue;const wm=gW(n.id),ms=bM(n.geometry),mt=mM.get(n.materialId)||{baseColor:[.75,.78,.84,1],metallic:.2,roughness:.5,emissive:[0,0,0],emissiveStrength:1};tT+=ms.ix.length/3;dr.push({n,mt,lp:ms.po,ln:ms.nm,wp:ms.po.map(v=>xp(wm,v)),wn:ms.nm.map(v=>xd(wm,v)),ix:ms.ix,col:ms.col});}
const aC=A(ir.animations)&&ir.animations.length>0?ir.animations[0]:null,aS={p:!!aC,t:0};
if(bA){if(!aC)bA.style.display='none';else{bA.classList.add('active');bA.onclick=()=>{aS.p=!aS.p;bA.textContent=aS.p?'Pause':'Play';bA.classList.toggle('active',aS.p);};}}
const eC=(ch,t)=>{const ts=ch.times,vs=ch.values,st=ch.path==='rotation'?4:3,n=ts.length;if(!n)return null;if(n===1||t<=ts[0])return vs.slice(0,st);if(t>=ts[n-1])return vs.slice((n-1)*st,n*st);let lo=0,hi=n-1;while(lo+1<hi){const m=(lo+hi)>>1;if(ts[m]<=t)lo=m;else hi=m;}if(ch.interpolation==='step')return vs.slice(lo*st,(lo+1)*st);let u=M.max(0,M.min(1,(t-ts[lo])/M.max(ts[hi]-ts[lo],1e-6)));if(ch.interpolation==='cubic')u=u*u*(3-2*u);const a=lo*st,b=hi*st;if(st===4){let ax=vs[a],ay=vs[a+1],az=vs[a+2],aw=vs[a+3],bx=vs[b],by=vs[b+1],bz=vs[b+2],bw=vs[b+3],d=ax*bx+ay*by+az*bz+aw*bw;if(d<0){d=-d;bx=-bx;by=-by;bz=-bz;bw=-bw;}let s0=1-u,s1=u;if(d<.9995){const th=M.acos(M.min(1,d)),sn=S(th);s0=S((1-u)*th)/sn;s1=S(u*th)/sn;}const rx=ax*s0+bx*s1,ry=ay*s0+by*s1,rz=az*s0+bz*s1,rw=aw*s0+bw*s1,rl=M.hypot(rx,ry,rz,rw)||1;return[rx/rl,ry/rl,rz/rl,rw/rl];}return[vs[a]+(vs[b]-vs[a])*u,vs[a+1]+(vs[b+1]-vs[a+1])*u,vs[a+2]+(vs[b+2]-vs[a+2])*u];};
const stepAnim=dt=>{if(!aC||!aS.p)return 0;const dur=M.max(aC.duration||0,1e-4);aS.t+=dt;const st=aC.loop===false?M.min(aS.t,dur):(aS.t%dur);for(const ch of aC.channels){const n=nM.get(ch.nodeId);if(!n)continue;const v=eC(ch,st);if(!v)continue;if(ch.path==='translation')n.position=v;else if(ch.path==='rotation')n.rotationQuat=v;else if(ch.path==='scale')n.scale=v;}wC.clear();for(const d of dr){const wm=gW(d.n.id);for(let i=0;i<d.lp.length;i++){d.wp[i]=xp(wm,d.lp[i]);d.wn[i]=xd(wm,d.ln[i]);}}return 1;};
sE.textContent=ir.nodes.length+' nodes · '+M.round(tT)+' tris'+(aC?' · anim '+aC.duration.toFixed(1)+'s':'')+' · verify '+report.score+'/100';
const initCam=ir.cameras.find(c=>c.active)||ir.cameras[0]||{position:[4,3,5],target:[0,1,0],up:[0,1,0],fovDeg:45,near:.05,far:200};
const cm={t:[...initCam.target],yw:0,pt:.35,ds:6,or:initCam.projection==='orthographic',oh:initCam.orthoHalfHeight||5,ao:0};
const sP=()=>{if(bP){bP.textContent=cm.or?'Ortho':'Persp';bP.classList.toggle('active',cm.or);}};
const rC=()=>{cm.t=[...initCam.target];const dx=initCam.position[0]-initCam.target[0],dy=initCam.position[1]-initCam.target[1],dz=initCam.position[2]-initCam.target[2];cm.ds=M.max(.5,M.hypot(dx,dy,dz));cm.yw=M.atan2(dx,dz);cm.pt=M.asin(M.max(-.98,M.min(.98,dy/cm.ds)));cm.or=initCam.projection==='orthographic';cm.oh=initCam.orthoHalfHeight||M.max(1,cm.ds*M.tan((initCam.fovDeg||45)*P/360));sP();};
rC();bR.onclick=rC;bO.onclick=()=>{cm.ao=!cm.ao;bO.classList.toggle('active',cm.ao);};if(bP)bP.onclick=()=>{cm.or=!cm.or;sP();};
const gP=a=>cm.or?ortho(cm.oh,a,initCam.near||.05,initCam.far||200,initCam.shiftX||0,initCam.shiftY||0):ps(initCam.fovDeg||45,a,initCam.near||.05,initCam.far||200,initCam.shiftX||0,initCam.shiftY||0);
const gE=()=>{const cp=C(cm.pt);return[cm.t[0]+cm.ds*cp*S(cm.yw),cm.t[1]+cm.ds*S(cm.pt),cm.t[2]+cm.ds*cp*C(cm.yw)];};
const pan=(dx,dy)=>{const sc=(cm.or?cm.oh*2:cm.ds)*.002,sy=S(cm.yw),cy=C(cm.yw),sp=S(cm.pt),cp=C(cm.pt);cm.t[0]+=(-dx*cy-dy*sp*sy)*sc;cm.t[1]+=dy*cp*sc;cm.t[2]+=(dx*sy-dy*sp*cy)*sc;};
const zm=f=>{if(cm.or)cm.oh=M.max(.2,M.min(120,cm.oh*f));else cm.ds=M.max(.8,M.min(120,cm.ds*f));};
const pts=new Map();let dg=null,pn=null,sh0=0;
const sn=()=>{sh0=0;const a=document.createElement('a');a.href=cv.toDataURL('image/png');a.download=(ir.meta.name||'bary')+'.png';a.click();};
if(bS)bS.onclick=()=>sh0=1;
const upP=()=>{if(pts.size===2){const[a,b]=[...pts.values()];pn=[M.hypot(b[0]-a[0],b[1]-a[1])||1,(a[0]+b[0])/2,(a[1]+b[1])/2];dg=null;}else pn=null;};
cv.onpointerdown=e=>{cv.setPointerCapture(e.pointerId);pts.set(e.pointerId,[e.clientX,e.clientY]);if(pts.size===1)dg=[e.pointerId,e.clientX,e.clientY,e.button===2||e.shiftKey];else upP();};
cv.onpointermove=e=>{if(!pts.has(e.pointerId))return;pts.set(e.pointerId,[e.clientX,e.clientY]);if(pts.size===2&&pn){const[a,b]=[...pts.values()],d=M.hypot(b[0]-a[0],b[1]-a[1])||1,x=(a[0]+b[0])/2,y=(a[1]+b[1])/2;zm(pn[0]/d);pan(x-pn[1],y-pn[2]);pn=[d,x,y];}else if(dg&&dg[0]===e.pointerId){const dx=e.clientX-dg[1],dy=e.clientY-dg[2];dg[1]=e.clientX;dg[2]=e.clientY;if(dg[3])pan(dx,dy);else{cm.yw-=dx*.007;cm.pt=M.max(-1.48,M.min(1.48,cm.pt+dy*.007));}}};
cv.onpointerup=cv.onpointercancel=e=>{pts.delete(e.pointerId);if(dg&&dg[0]===e.pointerId)dg=null;upP();};cv.oncontextmenu=e=>e.preventDefault();
cv.addEventListener('wheel',e=>{e.preventDefault();zm(1+e.deltaY*.001);},{passive:false});cv.ondblclick=rC;
addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey||e.altKey)return;const k=e.key.toLowerCase();if(k==='1'){cm.yw=0;cm.pt=0;}else if(k==='2'){cm.yw=P/2;cm.pt=0;}else if(k==='3'){cm.yw=0;cm.pt=1.48;}else if(k==='0'){cm.yw=P/4;cm.pt=.6155;}else if(k==='p')bP?.click();else if(k==='t')bT?.click();else if(k==='s')sh0=1;else if(k==='r')rC();else if(k==='o')bO?.click();else if(k===' '&&aC){e.preventDefault();bA?.click();}});
const lRad=l=>{const v=M.max(0,l.intensity??0),u=l.unit;if(!u||u==='legacy')return v;const iA=l.kind==='rectArea'||l.kind==='diskArea',sz=l.size||(l.kind==='diskArea'?[1.2,1.2]:[1.5,1]),a=l.kind==='rectArea'?M.max(.02,sz[0])*M.max(.02,sz[1]):l.kind==='diskArea'?P*(M.max(.02,sz[0])*.5)**2:1;return u==='watts'?(l.kind==='directional'?v:iA?v/(P*a):v/(4*P)):u==='candela'?(iA?v/(683*a):v/683):u==='lux'?(iA?v/(683*P):v/683):v;};
const eD=ir.lights.find(l=>l.kind==='directional'),ev=ir.environment;
const nishSun=!eD&&(ev.hdriPreset==='nishita_physical'||ev.sunElevationDeg!==undefined||ev.sunAzimuthDeg!==undefined)?(()=>{const el=(ev.sunElevationDeg??32)*P/180,az=(ev.sunAzimuthDeg??38)*P/180,se=S(el),am=se>-.05?1/(M.max(se,.01)+.50572*M.pow(M.max(el*180/P,0)+6.08,-1.636)):40;return{direction:[C(el)*C(az),-se,-C(el)*S(az)],color:[M.exp(-am*.11),M.exp(-am*.21),M.exp(-am*.44)],intensity:se>-.03?M.max(1.2,3.4*M.max(se,.15)):0};})():null;
const dL=eD||nishSun||{direction:[-.45,-.8,-.4],color:[1,.98,.95],intensity:2.6},dI=lRad(dL),kD=n3([-(dL.direction||[-.4,-.8,-.4])[0],-(dL.direction||[-.4,-.8,-.4])[1],-(dL.direction||[-.4,-.8,-.4])[2]]);
const lL=ir.lights.filter(l=>l.kind==='point'||l.kind==='spot'||l.kind==='rectArea'||l.kind==='diskArea').slice(0,8).map(l=>{const c=l.color||[1,1,1],iA=l.kind==='rectArea'||l.kind==='diskArea',sz=l.size||[1,1],ar=l.kind==='diskArea'?P*(sz[0]*.5)**2:sz[0]*sz[1],it=lRad(l)*(iA?M.max(.25,ar):1),sp=l.kind==='spot'||iA,oD=iA?M.min(89,(l.spreadDeg??180)*.5):M.max((l.innerConeDeg??22)+.5,l.outerConeDeg??38),iD=iA?oD*.6:(l.innerConeDeg??22);return{p:l.position||[0,3,0],r:l.range>0?l.range:25,ci:[c[0]*it,c[1]*it,c[2]*it],d:n3(l.direction||[0,-1,0]),iC:sp?C(iD*P/180):-2,oC:sp?C(oD*P/180):-2};});
const bg=ev.background||[.05,.06,.09],amb=ev.ambientIntensity??.3,exp=ev.exposure??1,fD=M.max(0,ev.fogDensity??0),fK=M.max(0,ev.fogHeightFalloff??0),fC=ev.fogColor||bg;
const tmModes=['agx-punchy','agx','aces','neutral'],tL=['AgX Punchy','AgX','ACES','Neutral'];let tI=M.max(0,tmModes.indexOf(ev.toneMapping||'agx-punchy'));
const sT=()=>{if(bT){bT.textContent=tL[tI];bT.classList.toggle('active',tI!==0);}};sT();if(bT)bT.onclick=()=>{tI=(tI+1)%4;sT();};
const rs=()=>{const d=M.min(devicePixelRatio||1,2),w=M.max(1,M.floor(cv.clientWidth*d)),h=M.max(1,M.floor(cv.clientHeight*d));if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;}};
let frs=0,lF=performance.now(),lT=performance.now();const tF=nw=>{frs++;if(nw-lF>=400){fE.textContent=M.round(frs*1000/(nw-lF))+' FPS';frs=0;lF=nw;}};
async function gpu(){
if(!navigator.gpu)return 0;const ad=await navigator.gpu.requestAdapter();if(!ad)return 0;
const dev=await ad.requestDevice(),ctx=cv.getContext('webgpu');if(!ctx)return 0;
const fmt=navigator.gpu.getPreferredCanvasFormat();ctx.configure({device:dev,format:fmt,alphaMode:'opaque'});
const bV=()=>{const oV=[],tV=[];for(const d of dr){const m=d.mt,bc=m.baseColor||[.8,.8,.8,1],em=m.emissive||[0,0,0],es=m.emissiveStrength??1,tr=m.transmission??0,sA=m.sheen??0,sC=m.sheenColor||(sA>0?[sA,sA,sA]:[0,0,0]),ac=m.attenuationColor||[1,1,1],th=m.thicknessFactor??0,ad=m.attenuationDistance??0,oD=th>0&&ad>0?th/ad:0,sss=tr>.01?0:M.max(0,M.min(1,m.subsurface??0)),sc=m.subsurfaceColor||[1,.88,.78],sr=m.subsurfaceRadius||[1,.35,.18],mr=M.max(sr[0],sr[1],sr[2],1e-4),v0=sss>.01?sc[0]*sr[0]/mr:ac[0],v1=sss>.01?sc[1]*sr[1]/mr:ac[1],v2=sss>.01?sc[2]*sr[2]/mr:ac[2],v3=sss>.01?-sss:oD,fl=(m.unlit?1:0)|(m.doubleSided?2:0)|(M.min(2000,M.round(M.max(0,m.dispersion??0)*100))<<2),ct=m.alphaMode==='mask'?(m.alphaCutoff??.5):-1,ds=(m.alphaMode==='blend'||tr>.01||bc[3]<.999)?tV:oV;for(const vi of d.ix){const p=d.wp[vi],n=d.wn[vi],vc=d.col?d.col[vi]:null;ds.push(p[0],p[1],p[2],n[0],n[1],n[2],bc[0]*(vc?vc[0]:1),bc[1]*(vc?vc[1]:1),bc[2]*(vc?vc[2]:1),bc[3]*(vc?vc[3]:1),em[0]*es,em[1]*es,em[2]*es,m.specularFactor??1,m.metallic??.2,M.max(.045,m.roughness??.5),m.ior??1.5,tr,m.clearcoat??0,M.max(.04,m.clearcoatRoughness??.08),ct,fl,sC[0],sC[1],sC[2],M.max(.08,m.sheenRoughness??.5),v0,v1,v2,v3);}}return{oV,tV};};
const iV=bV(),mk=a=>{const f=new F(a),b=dev.createBuffer({size:M.max(120,f.byteLength),usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});if(f.byteLength)dev.queue.writeBuffer(b,0,f);return{b,n:a.length/30};};
const oM=mk(iV.oV),tM0=mk(iV.tV),uB=dev.createBuffer({size:544,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
const sh=dev.createShaderModule({code:\`struct Lgt{posR:vec4f,colIn:vec4f,dirOut:vec4f};struct U{vp:mat4x4f,eye:vec4f,ldir:vec4f,lcol:vec4f,env:vec4f,bg:vec4f,fog:vec4f,lights: array<Lgt, 8>};@group(0) @binding(0) var<uniform> u:U;struct VO{@builtin(position) pos:vec4f,@location(0) wp:vec3f,@location(1) wn:vec3f,@location(2) col:vec4f,@location(3) ems:vec4f,@location(4) mr:vec4f,@location(5) cc:vec4f,@location(6) sh:vec4f,@location(7) vol:vec4f};@vertex fn vs(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) c:vec4f,@location(3) e:vec4f,@location(4) mr:vec4f,@location(5) cc:vec4f,@location(6) sh:vec4f,@location(7) vol:vec4f)->VO{return VO(u.vp*vec4f(p,1.),p,n,c,e,mr,cc,sh,vol);}fn agxC(x:f32)->f32{var t=array<f32,23>(0.,.00814,.01773,.02914,.04354,.0609,.07903,.10555,.13984,.18287,.23837,.31058,.40412,.51161,.61686,.70833,.78577,.84625,.89479,.9362,.96856,.9979,1.);let s=clamp(x*32.,0.,22.);let i0=min(u32(s),21u);return mix(t[i0],t[i0+1u],s-f32(i0));}fn agxT(c:vec3f,p:bool)->vec3f{let mI=mat3x3f(vec3f(.6285,.1105,.0885),vec3f(.2785,.7785,.188),vec3f(.093,.111,.7235));let mO=mat3x3f(vec3f(1.6095,-.1755,-.156),vec3f(-.451,1.2025,-.2915),vec3f(-.1585,-.027,1.4475));var v=max(mI*max(c,vec3f(1e-6)),vec3f(1e-6));var x=clamp((log2(v)+12.47393)/25.,vec3f(0.),vec3f(1.));if(p){let sh=clamp((vec3f(.393)-x)/.393,vec3f(0.),vec3f(1.));x=pow(clamp(x-1.7115*pow(sh,vec3f(2.195))*x,vec3f(0.),vec3f(1.)),vec3f(1.0937));}return clamp(mO*pow(vec3f(agxC(x.r),agxC(x.g),agxC(x.b)),vec3f(2.4)),vec3f(0.),vec3f(1.));}fn agxPunchy(c:vec3f)->vec3f{return agxT(c,true);}fn toneMap(c:vec3f,m:u32)->vec3f{if(m==0u){return agxPunchy(c);}if(m==1u){return agxT(c,false);}let x=max(c,vec3f(0.));if(m==2u){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),vec3f(0.),vec3f(1.));}return clamp(x/(x+vec3f(1.)),vec3f(0.),vec3f(1.));}fn lin2srgb(c:vec3f)->vec3f{let v=clamp(c,vec3f(0.),vec3f(1.));return select(1.055*pow(v,vec3f(1./2.4))-.055,12.92*v,v<=vec3f(.0031308));}fn envD(R:vec3f,r:f32)->vec3f{let h=clamp(R.y*.5+.5,0.,1.);return mix(max(u.bg.rgb*.7,vec3f(.06,.07,.09)),mix(vec3f(.42,.5,.62),vec3f(.75,.86,1.),h),smoothstep(.15,.85,h))+vec3f(pow(max(R.y,0.),mix(14.,1.5,r))*mix(1.15,.25,r));}fn evalPbr(N:vec3f,V:vec3f,L:vec3f,lc:vec3f,bs:vec3f,mt:f32,r:f32,F0:vec3f,F90:f32,cc:f32,cR:f32,sC:vec3f,sR:f32,ms:vec3f)->vec3f{let nl=max(dot(N,L),0.);if(nl<=0.){return vec3f(0.);}let H=normalize(V+L);let nh=max(dot(N,H),0.);let vh=max(dot(V,H),0.);let nv=max(dot(N,V),1e-4);let a=r*r;let a2=max(a*a,1e-5);let d=nh*nh*(a2-1.)+1.;let D=a2/(3.14159265*d*d);let Vi=.5/max(nl*sqrt(nv*nv*(1.-a2)+a2)+nv*sqrt(nl*nl*(1.-a2)+a2),1e-5);let ov=clamp(1.-vh,0.,1.);let o5=ov*ov*ov*ov*ov;let F=F0+(vec3f(F90)-F0)*o5;var at=1.;var ct=vec3f(0.);if(cc>.001){let ca=max(cR*cR,.002);let ca2=ca*ca;let cd=nh*nh*(ca2-1.)+1.;let cF=.04+.96*o5;ct=vec3f(cc*(ca2/(3.14159265*cd*cd))*(.25/max(vh*vh,.01))*cF);at*=1.-cc*cF;}var sh=vec3f(0.);let sM=max(sC.r,max(sC.g,sC.b));if(sM>.001){let ir=1./max(sR*sR,.04);sh=sC*((2.+ir)*pow(max(1.-nh*nh,1e-4),ir*.5)*.15915494)*(.25/max(nl+nv-nl*nv,.1));at*=1.-sM*.15;}return(((1.-F)*(1.-mt)*bs*.31830989+D*Vi*F*ms)*at+ct+sh)*lc*nl;}fn evalSss(N:vec3f,V:vec3f,L:vec3f,lc:vec3f,t:vec3f,w:f32)->vec3f{let wr=clamp((dot(N,L)+.5)/1.5,0.,1.);let bk=pow(max(dot(V,normalize(-L-N*.35)),0.),3.);return t*lc*(w*.31830989*(wr*.52+bk*.48));}@fragment fn fs(i:VO,@builtin(front_facing) ff:bool)->@location(0) vec4f{let flags=u32(i.cc.w+.5);let disp = f32(flags >> 2u) * 0.01;if(!ff&&(flags&2u)==0u){discard;}if(i.cc.z>=0.&&i.col.a<i.cc.z){discard;}if((flags&1u)!=0u){return vec4f(lin2srgb(toneMap((i.col.rgb+i.ems.xyz)*u.env.y,u32(u.env.z+.5))),i.col.a);}let N=select(-normalize(i.wn),normalize(i.wn),ff);let V=normalize(u.eye.xyz-i.wp);let nv=max(dot(N,V),1e-4);let mt=clamp(i.mr.x,0.,1.);let r=clamp(i.mr.y,.045,1.);let io=max(i.mr.z,0.);let tr=clamp(i.mr.w,0.,1.);let r0=(io-1.)/max(io+1.,1e-4);let dF=select(0.,r0*r0,io>.001)*i.ems.w;let F0=mix(vec3f(dF),i.col.rgb,mt);let F90=mix(i.ems.w,1.,mt);let ms=vec3f(1.)+F0*(1./max(1.-r*.45,.4)-1.);let bs=i.col.rgb*(1.-tr*(1.-mt));let sW=max(-i.vol.w,0.)*(1.-mt)*(1.-tr);let sT=mix(bs,max(i.vol.rgb,vec3f(0.)),.55);let kL=normalize(u.ldir.xyz);var col=evalPbr(N,V,kL,u.lcol.rgb*u.lcol.w,bs,mt,r,F0,F90,i.cc.x,i.cc.y,i.sh.xyz,i.sh.w,ms);if(sW>.01){col+=evalSss(N,V,kL,u.lcol.rgb*u.lcol.w,sT,sW);}let lc=min(u32(u.eye.w+.5),8u);for(var li=0u;li<lc;li=li+1u){let lg=u.lights[li];let tL=lg.posR.xyz-i.wp;let dt=length(tL);let L=tL/max(dt,1e-4);let rt=dt/max(lg.posR.w,1e-3);let w1=clamp(1.-rt*rt*rt*rt,0.,1.);var at=(w1*w1)/(dt*dt+.01);if(lg.colIn.w>-1.5){at*=smoothstep(lg.dirOut.w,max(lg.colIn.w,lg.dirOut.w+1e-4),dot(-L,normalize(lg.dirOut.xyz)));}if(at>1e-4){col+=evalPbr(N,V,L,lg.colIn.xyz*at,bs,mt,r,F0,F90,i.cc.x,i.cc.y,i.sh.xyz,i.sh.w,ms);if(sW>.01){col+=evalSss(N,V,L,lg.colIn.xyz*at,sT,sW);}}}let R=reflect(-V,N);let on=clamp(1.-nv,0.,1.);let o5=on*on*on*on*on;let Fv=F0+(max(vec3f(1.-r),F0)-F0)*o5;var ib=envD(N,.92)*(.25+u.env.x*1.25)*bs*(1.-Fv)*(1.-mt)+envD(R,r)*(.35+u.env.x*1.45)*Fv*ms;if(sW>.01){ib+=envD(-N,.92)*(.22+u.env.x*.9)*sT*sW*.32;}if(i.cc.x>.001){let cF=.04+.96*o5;ib=ib*(1.-i.cc.x*cF)+envD(R,i.cc.y)*(.35+u.env.x*1.45)*i.cc.x*cF;}var oA=i.col.a;if(tr>.01){let eta=1./max(io,1.);let rf=refract(-V, N, eta);let tD=select(R,normalize(rf),dot(rf,rf)>1e-4);let fG=dF+(1.-dF)*o5;var volAtt=vec3f(1.);if(i.vol.w>1e-4){let ac=clamp(i.vol.rgb,vec3f(1e-4),vec3f(1.));volAtt = exp(log(ac)*min(i.vol.w/max(nv,.35),24.));}var eT=envD(tD,r*.7);if(disp>.001){let hs=(max(io,1.)-1.)*.025*disp;let rR=refract(-V,N,1./max(1.001,io-hs));let rB=refract(-V,N,1./max(1.001,io+hs));eT=vec3f(envD(select(R,normalize(rR),dot(rR,rR)>1e-4),r*.7).r,eT.g,envD(select(R,normalize(rB),dot(rB,rB)>1e-4),r*.7).b);}ib+=eT*i.col.rgb*volAtt*tr*(1.-fG)*(.55+u.env.x);oA=clamp(fG+(1.-tr)*(1.-fG),.14,1.);}var hdr=col+ib+i.ems.xyz;if(u.env.w>1e-5){let d=length(i.wp-u.eye.xyz);let k=u.fog.w;let dy=i.wp.y-u.eye.y;let b=exp(-k*max(u.eye.y,0.));let tu=select(u.env.w*d*b,u.env.w*d*b*(1.-exp(-k*dy))/(k*dy),k>1e-4&&abs(k*dy)>1e-4);hdr=mix(u.fog.rgb,hdr,exp(-clamp(tu,0.,12.)));}return vec4f(lin2srgb(toneMap(hdr*u.env.y,u32(u.env.z+.5))),oA);}\`});
const vL=[{arrayStride:120,attributes:[0,12,24,40,56,72,88,104].map((o,i)=>({shaderLocation:i,offset:o,format:i<2?'float32x3':'float32x4'}))}];
const bl={color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha',operation:'add'},alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'}};
const mP=(dw,b0)=>dev.createRenderPipeline({layout:'auto',vertex:{module:sh,entryPoint:'vs',buffers:vL},fragment:{module:sh,entryPoint:'fs',targets:[b0?{format:fmt,blend:bl}:{format:fmt}]},primitive:{topology:'triangle-list',cullMode:'none'},depthStencil:{format:'depth24plus',depthWriteEnabled:dw,depthCompare:'less'}});
const oP=mP(true,0),tP=mP(false,1),oB=dev.createBindGroup({layout:oP.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uB}}]}),tB=dev.createBindGroup({layout:tP.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uB}}]});
let dT=null;mE.textContent='WebGPU GGX·AgX';
function fr(nw){
const dt=M.min(.05,(nw-lT)/1000);lT=nw;if(cm.ao)cm.yw+=dt*.45;
if(stepAnim(dt)){const nv=bV();if(nv.oV.length)dev.queue.writeBuffer(oM.b,0,new F(nv.oV));if(nv.tV.length)dev.queue.writeBuffer(tM0.b,0,new F(nv.tV));}
rs();if(!dT||dT.width!==cv.width||dT.height!==cv.height){dT?.destroy();dT=dev.createTexture({size:[cv.width,cv.height],format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT});}
const ey=gE(),vp=m4(gP(cv.width/cv.height),la(ey,cm.t,initCam.up||[0,1,0])),u=new F(136);
u.set(vp,0);u.set([ey[0],ey[1],ey[2],lL.length],16);u.set([kD[0],kD[1],kD[2],0],20);u.set([dL.color[0],dL.color[1],dL.color[2],dI],24);u.set([amb,exp,tI,fD],28);u.set([bg[0],bg[1],bg[2],0],32);u.set([fC[0],fC[1],fC[2],fK],36);
for(let i=0;i<lL.length;i++){const lg=lL[i],o=40+i*12;u.set([lg.p[0],lg.p[1],lg.p[2],lg.r],o);u.set([lg.ci[0],lg.ci[1],lg.ci[2],lg.iC],o+4);u.set([lg.d[0],lg.d[1],lg.d[2],lg.oC],o+8);}
dev.queue.writeBuffer(uB,0,u);
const en=dev.createCommandEncoder(),pa=en.beginRenderPass({colorAttachments:[{view:ctx.getCurrentTexture().createView(),clearValue:{r:bg[0],g:bg[1],b:bg[2],a:1},loadOp:'clear',storeOp:'store'}],depthStencilAttachment:{view:dT.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'}});
if(oM.n){pa.setPipeline(oP);pa.setBindGroup(0,oB);pa.setVertexBuffer(0,oM.b);pa.draw(oM.n);}
if(tM0.n){pa.setPipeline(tP);pa.setBindGroup(0,tB);pa.setVertexBuffer(0,tM0.b);pa.draw(tM0.n);}
pa.end();dev.queue.submit([en.finish()]);if(sh0)sn();tF(nw);requestAnimationFrame(fr);
}
requestAnimationFrame(fr);return 1;
}
function c2d(){
mE.textContent='Canvas3D Fallback';const ctx=cv.getContext('2d');
const sr=v=>{const c=M.min(1,M.max(0,v));return M.round(M.min(1,M.max(0,c<=.0031308?12.92*c:1.055*M.pow(c,1/2.4)-.055))*255);};
const bH='rgb('+bg.map(sr).join(',')+')',tn=v=>{const x=M.max(0,v*exp);if(tI===2)return sr((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14));if(tI===3)return sr(x/(x+1));const l=M.min(1,M.max(0,(M.log2(M.max(x,1e-6))+12.47393)/25)),m=tI===0?M.pow(l,1.0937):l;return sr(m*m*(3-2*m));};
function fr(nw){
const dt=M.min(.05,(nw-lT)/1000);lT=nw;if(cm.ao)cm.yw+=dt*.45;stepAnim(dt);rs();
const W=cv.width,H=cv.height;ctx.fillStyle=bH;ctx.fillRect(0,0,W,H);
const ey=gE(),vp=m4(gP(W/H),la(ey,cm.t,initCam.up||[0,1,0]));
const pr=p=>{const w=vp[3]*p[0]+vp[7]*p[1]+vp[11]*p[2]+vp[15];if(w<=.05)return null;return[((vp[0]*p[0]+vp[4]*p[1]+vp[8]*p[2]+vp[12])/w*.5+.5)*W,(.5-(vp[1]*p[0]+vp[5]*p[1]+vp[9]*p[2]+vp[13])/w*.5)*H,(vp[2]*p[0]+vp[6]*p[1]+vp[10]*p[2]+vp[14])/w];};
const ts=[];
for(const d of dr){
const m=d.mt,bc=m.baseColor||[.8,.8,.8,1];if(m.alphaMode==='mask'&&!d.col&&bc[3]<(m.alphaCutoff??.5))continue;
const em=m.emissive||[0,0,0],es=m.emissiveStrength??1;
for(let i=0;i<d.ix.length;i+=3){
const i0=d.ix[i],i1=d.ix[i+1],i2=d.ix[i+2],p0=d.wp[i0],p1=d.wp[i1],p2=d.wp[i2],s0=pr(p0),s1=pr(p1),s2=pr(p2);if(!s0||!s1||!s2)continue;
const ar=(s1[0]-s0[0])*(s2[1]-s0[1])-(s1[1]-s0[1])*(s2[0]-s0[0]);if(ar>=0&&!m.doubleSided)continue;
const vc0=d.col?d.col[i0]:null,vc1=d.col?d.col[i1]:null,vc2=d.col?d.col[i2]:null;
const br=bc[0]*(vc0?(vc0[0]+vc1[0]+vc2[0])/3:1),bgc=bc[1]*(vc0?(vc0[1]+vc1[1]+vc2[1])/3:1),bb=bc[2]*(vc0?(vc0[2]+vc1[2]+vc2[2])/3:1),ba=bc[3]*(vc0?(vc0[3]+vc1[3]+vc2[3])/3:1);
if(m.alphaMode==='mask'&&ba<(m.alphaCutoff??.5))continue;
let r=br+em[0]*es,g=bgc+em[1]*es,b=bb+em[2]*es;
const x0=(p0[0]+p1[0]+p2[0])/3,y0=(p0[1]+p1[1]+p2[1])/3,z0=(p0[2]+p1[2]+p2[2])/3;
if(!m.unlit){let fn=n3(cx([p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]],[p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]]));if(ar>=0)fn=[-fn[0],-fn[1],-fn[2]];const nd=M.max(0,dt3(fn,kD));let lr=amb+nd*dL.color[0]*dI*.45,lg=amb+nd*dL.color[1]*dI*.45,lb=amb+nd*dL.color[2]*dI*.45;for(const l of lL){const dx=l.p[0]-x0,dy=l.p[1]-y0,dz=l.p[2]-z0,dt=M.hypot(dx,dy,dz)||1e-4;if(l.iC>-1.5&&-(dx*l.d[0]+dy*l.d[1]+dz*l.d[2])/dt<l.oC)continue;const ln=M.max(0,(fn[0]*dx+fn[1]*dy+fn[2]*dz)/dt),at=M.pow(M.max(0,1-M.pow(dt/l.r,4)),2)/(dt*dt+.01);lr+=ln*l.ci[0]*at*.45;lg+=ln*l.ci[1]*at*.45;lb+=ln*l.ci[2]*at*.45;}r=br*lr+em[0]*es;g=bgc*lg+em[1]*es;b=bb*lb+em[2]*es;}
const al=m.transmission>.01?M.max(.22,1-m.transmission*.72):ba;
if(m.transmission>.01&&m.thicknessFactor>0&&m.attenuationDistance>0&&m.attenuationColor){const od=M.min(m.thicknessFactor/m.attenuationDistance,24);r*=M.exp(M.log(M.max(1e-4,m.attenuationColor[0]))*od);g*=M.exp(M.log(M.max(1e-4,m.attenuationColor[1]))*od);b*=M.exp(M.log(M.max(1e-4,m.attenuationColor[2]))*od);}
if(fD>1e-5){const fd=M.hypot(x0-ey[0],y0-ey[1],z0-ey[2]),tr=M.exp(-M.min(12,fD*fd*M.exp(-fK*M.max(ey[1],0))));r=fC[0]+(r-fC[0])*tr;g=fC[1]+(g-fC[1])*tr;b=fC[2]+(b-fC[2])*tr;}
ts.push({z:(s0[2]+s1[2]+s2[2])/3,s0,s1,s2,c:al<.99?'rgba('+tn(r)+','+tn(g)+','+tn(b)+','+al.toFixed(2)+')':'rgb('+tn(r)+','+tn(g)+','+tn(b)+')'});
}
}
ts.sort((a,b)=>b.z-a.z);for(const t of ts){ctx.fillStyle=t.c;ctx.beginPath();ctx.moveTo(t.s0[0],t.s0[1]);ctx.lineTo(t.s1[0],t.s1[1]);ctx.lineTo(t.s2[0],t.s2[1]);ctx.closePath();ctx.fill();}
if(sh0)sn();tF(nw);requestAnimationFrame(fr);
}
requestAnimationFrame(fr);
}
gpu().then(ok=>{if(!ok)c2d();}).catch(c2d);
})();
`
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l.length > 0 && !l.startsWith('//'))
  .join('');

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

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Bary 3D</title><style>${VIEWER_CSS}</style></head><body><div id="app"><canvas id="viewport"></canvas><div class="hud"><div class="card"><div class="title"><span>${title}</span>${badgeHtml}<span id="hud-mode" class="badge mode">Init</span></div><div class="sub"><span id="hud-fps">-- FPS</span><span id="hud-stats">Loading…</span></div></div></div><div class="toolbar"><button id="btn-anim">Pause</button><button id="btn-proj">Persp</button><button id="btn-tm">AgX Punchy</button><button id="btn-shot">PNG</button><button id="btn-reset">Reset</button><button id="btn-orbit">Auto-Orbit</button><button id="btn-drawer" class="${activeBtnClass.trim()}">IR Code</button></div><aside id="ir-drawer" class="drawer${openClass}"><div class="drawer-head"><span>bary.scene.v1</span><button id="btn-copy">Copy IR</button></div><pre id="ir-code"></pre></aside><div class="hint">Drag/Pinch: Orbit·Zoom · 2-Finger/Shift: Pan · 1/2/3/0: Views · P: Ortho · S: PNG</div></div><script id="bary-scene-ir" type="application/json">${irJson}</script><script id="bary-verify-report" type="application/json">${reportJson}</script><script>${VIEWER_SCRIPT}</script></body></html>`;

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
