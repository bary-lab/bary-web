# Bary `v2.4.0`

**English** | [简体中文](./README.zh-CN.md) | [Release Notes (`v2.4.0`)](./docs/RELEASE_NOTES_v2.4.0.md) | [Architecture](./ARCHITECTURE.md) | [Changelog](./CHANGELOG.md)

**AI-native, WebGPU-first 3D engine backed by a `78.00 KB` gzipped zero-dependency Rust WebAssembly kernel (SoA ECS + 3D Rigid-Body Physics + Keyframe Animation + Skeletal Skinning + Khronos-hardened glTF 2.0/Draco) + Bi-Directional `bary.scene.v1` IR + Deterministic `verify-3d` & Auto-Fix + Built-In `bary-mcp` Server + `35.84 KB` (`10.08 KB` gzip) Single-File HTML Exporter + Production Drop-In Three.js Compatibility (`bary/three`).**

> **Part of the [Bary Lab](https://github.com/bary-lab) Ecosystem** (see [`ARCHITECTURE.md`](./ARCHITECTURE.md)) — Author and GPU path-trace headlessly with AI in [**Bary**](https://github.com/bary-lab/bary) (MIT/Apache-2.0 pure-Rust engine) and verify, review, and ship to the Web with **Bary Web** (`bary-lab/bary-web`, MIT WebGPU/WASM runtime).

---

## Try the 30-Second Killer Demo Locally

```bash
npm install && npm run build && npm run demo:30s
```

In **~24 ms**, [`examples/killer-demo-30s.mjs`](./examples/killer-demo-30s.mjs) runs the complete 5-stage AI-native 3D closed loop:
1. Generates an intentionally broken Industrial Robotic Display Pedestal in `bary.scene.v1` (`9` nodes, `6` materials, `3` lights).
2. Runs deterministic `verifySceneIR` — catches penetration (`0.18 m` floor, `0.50 m` pedestal), floating gaps (`1.35 m`, `0.42 m`), unnormalized quaternion (`norm = 2.5000`), and camera clipping diagnostics (`score: 10/100`).
3. Runs `autoFixSceneIR` + `diffSceneIR` — repairs in **1 iteration (`2.54 ms`)** with a **4-op Git-diffable `bary.scene.patch.v1` JSON patch**.
4. Re-verifies (`passed: true`, **`score: 100/100`**, `0` issues, `0.15 ms` warm verify).
5. Exports a standalone, **zero-CDN** interactive WebGPU + Canvas3D HTML file (`examples/out/bary-killer-demo.html`: **`35.84 KB` raw / `10.08 KB` gzip**, `0` external URLs).

```ts
import { generateDemoSceneIR, verifySceneIR, autoFixSceneIR } from 'bary/verify';
import { diffSceneIR } from 'bary/ir';
import { exportSceneToHTMLWithMetrics } from 'bary/export';

const broken = generateDemoSceneIR('broken');
const audit = verifySceneIR(broken);              // passed: false, score: 10/100
const { ir: fixed, after } = autoFixSceneIR(broken); // passed: true,  score: 100/100
const patch = diffSceneIR(broken, fixed);         // 4 minimal semantic ops
const { html, rawBytes, gzipBytes } = await exportSceneToHTMLWithMetrics(fixed);
```

Or connect any MCP-compatible AI agent (Claude, Cursor, Windsurf, etc.) directly to Bary's built-in zero-dependency stdio server:

```bash
npx bary-mcp   # JSON-RPC 2.0 stdio server with 7 deterministic tools
```

---

## What's New in `v2.4.0`

- **Production-Hardened `bary/three` Compatibility Layer**:
  - Constants: `FrontSide`, `BackSide`, `DoubleSide`, `SRGBColorSpace`, `LinearSRGBColorSpace`, `NoColorSpace`.
  - Full `MeshPhysicalMaterial` (`transmission`, `ior`, `emissiveIntensity`, `alphaMode`, `alphaTest`, `side: DoubleSide` → `doubleSided`).
  - `InstancedMesh` (`count`, `setMatrixAt`/`getMatrixAt`, `setColorAt`/`getColorAt`, `instanceMatrix`, `dispose`).
  - `Box3` (`min`/`max`, `isEmpty`/`makeEmpty`, `expandByPoint`, `expandByObject`/`setFromObject`, `intersectsBox`, `getSize`, `getCenter`, `clone`).
  - `Matrix4` (`elements`, `identity`, `determinant`, `compose`, `decompose` with **exact negative-scale parity preservation**, `multiply`, `invert`, `makeTranslation`, `makeScale`, `makeRotationFromQuaternion`).
  - `Raycaster` (`setFromCamera`, `intersectObject`, `intersectObjects` with exact Ray-vs-OBB & `InstancedMesh` `instanceId` support).
  - `Object3D.traverse()`, recursive `Object3D.remove()` handle cleanup, idempotent `dispose()`, and `DirectionalLight.shadow.normalBias`.
- **100% Cross-Repo `bary-studio` ↔ `bary` (`bary.scene.v1`) Contract Parity**:
  - Verified lossless round-trip of `bary-studio` camelCase payloads (`generator: "bary-studio"`, `hdriPreset` sky presets, `BTreeMap`-ordered `params`, `meshInline` vertex/index reconstruction, `gltfRef`, `alphaMode`/`alphaCutoff`/`doubleSided`, `emissiveStrength`, `ior`, `transmission`, `boundsMin`/`boundsMax`).
- **Khronos glTF 2.0 Conformance & WebGPU Stability (from `v2.3.0`)**:
  - Negative-scale determinant parity, `accessor.sparse`, `TANGENT` handedness + MikkTSpace tangents, morph targets (`primitive.targets`), `KHR_texture_transform`, 70-case malformed GLB zero-panic defense, normal-biased tight shadow frustums, back-to-front transparent pass, strict sRGB/linear texture policy, `0×0` resize guard, and `device.lost` recovery.
- **Automated GitHub Actions CI (`.github/workflows/ci.yml`)**:
  - Enforces `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `bary.wasm` gzip size gate (`< 90 KB`, currently `78.00 KB`), `npm test -w bary` (`40/40`), `bary-mcp` stdio JSON-RPC smoke test, and `npm run demo:30s`.

---

## Why Switch from Three.js? (Visual & Performance Knockout)

### 1. Cinema HDR Realism vs Three.js Official `webgl_animation_keyframes` (`LittlestTokyo.glb`)

![Side-by-side comparison: Three.js 0.188 official webgl_animation_keyframes (left) vs Bary Cyber Tokyo Rain Night with real-time Wet-Asphalt SSR, 8 practical neon lights, 12-tap Vogel soft shadows, SSAO & HDR Bloom (right)](./docs/assets/tokyo-night-split.png)

![Golden Sunset mode with Volumetric God Rays, 12-tap Vogel Disk soft shadows & wet-road Screen-Space Reflections](./docs/assets/tokyo-sunset-split.png)

> *Identical 3.9 MB Draco-compressed `LittlestTokyo.glb` by Glen Fox (CC-BY-4.0) rendered simultaneously from a synchronized camera. Right pane runs at locked **60 FPS / 0.31 ms CPU** (**2.7× faster CPU than Three.js's unlit flat official example**) while adding real-time wet-asphalt SSR reflections, 12-tap Vogel soft shadows, SSAO, 8 practical neon/lantern lights, 4-mip HDR Bloom, and 6,000 GPU-computed night rain motes.*

### 2. Change ONE Line of Code — Make Classic Three.js OOP Scenes **11× Faster** (`bary/three`)

![1-Line Three.js migration side-by-side: identical 10,000 new THREE.Mesh() loop running on three@0.188 (left: 36.4 FPS, 16,950 draws) vs bary/three (right: 60.0 FPS, 4 draws)](./docs/assets/compat-1line-duel.png)

```diff
- import * as THREE from 'three';
+ import * as THREE from 'bary/three';
```

| 10,000 Standard `new THREE.Mesh()` Loop | Avg FPS | CPU Time | Draw Calls | Advantage |
| :--- | ---: | ---: | ---: | :--- |
| `import * as THREE from 'three'` (WebGL2) | 36.4 FPS | 27.36 ms | 16,950 | Baseline |
| **`import * as THREE from 'bary/three'`** | **60.0 FPS** | **2.45 ms** | **4** | **11.2× faster CPU · 4,238× fewer draws · +65% FPS** |

### 3. Built-In 500,000 GPU-Compute Particles + 2,000 Rust 3D Colliding Rigid Bodies (0 External Physics Libs!)

![500,000 live GPU Compute glowing sparks + 2,000 Rust WASM colliding metallic PBR rigid bodies over a wet obsidian SSR floor](./docs/assets/physics-500k-arena.png)

- **2,000 colliding metallic PBR spheres & cubes** simulated inside Bary's built-in zero-allocation **Rust Spatial-Hash 3D Rigid-Body Physics** kernel (no 650 KB+ Rapier/Ammo download!).
- **500,000 live 3D glowing GPU-Compute sparks** with 3D curl-noise turbulence, floor bounce, vortex attractor, and double-click shockwave blast rendered in **1 single draw call**.
- **Total simulated: 502,000 live objects in 11 draw calls, 3.0 ms CPU, 49–60 FPS** with wet-floor SSR + soft shadows + HDR Bloom!

---

## Measured Head-to-Head Benchmarks vs Three.js `0.188.0`

All measurements captured in real Chrome (`Apple Metal 3` hardware WebGPU, 1440×900, 4× MSAA, **20/20 WebGPU checks passed, 0 console errors, 0 console warnings, 0 WebGPU validation errors** via `GPUDevice.popErrorScope()`). Reproducible locally via `npm run test:e2e`.

### A. Same-Pipeline Animated & Skinned `LittlestTokyo.glb` Scaling (`1×` to `36×`)

| Animated City Scale | Nodes / Skeletal Joints | Three.js `0.188` FPS / CPU | **Bary FPS / CPU** | CPU Speedup | Draws (`Three → Bary`) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **1×** Official | 214 / 32 | 60.0 FPS / 0.86 ms | **60.0 FPS / 0.30 ms** | **2.9× faster** | `78 → 71` |
| **9×** City | 1,926 / 288 | 60.0 FPS / 3.48 ms | **60.0 FPS / 0.49 ms** | **7.1× faster** | `696 → 71` (**9.8× fewer**) |
| **16×** District | 3,424 / 512 | 58.5 FPS / 5.98 ms | **54.7 FPS / 0.96 ms** | **6.2× faster** | `1,236 → 71` (**17.4× fewer**) |
| **36×** Mega City | 7,704 / 1,152 | 38.5 FPS / 25.66 ms | **39.5 FPS / 1.51 ms** | **17.0× faster** | `2,780 → 71` (**39.2× fewer**) |

### B. 10k / 50k / 100k Dynamic PBR Swarm (Direct-to-Swapchain 1-to-1 Parity, 2048px Shadows)

| Entities | Engine | Avg FPS | CPU Step | CPU Speedup | Draw Calls | JS Heap |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **10,000** | **Bary (Rust + WebGPU)** | **60.0** | **0.32 ms** | **1.0×** | **4** | — |
| 10,000 | Three.js 0.188 (WebGPU Instanced) | 60.0 | 0.99 ms | **3.1× slower** | 4 | 26.3 MB |
| 10,000 | Three.js 0.188 (WebGL2 Instanced) | 60.0 | 1.44 ms | **4.4× slower** | 3 | 12.0 MB |
| 10,000 | Three.js 0.188 (WebGL2 OOP Meshes) | 38.2 | 25.87 ms | **79.8× slower** | 19,119 | 47.0 MB |
| **50,000** | **Bary (Rust + WebGPU)** | **60.0** | **1.34 ms** | **1.0×** | **4** | — |
| 50,000 | Three.js 0.188 (WebGPU Instanced) | 60.0 | 4.57 ms | **3.4× slower** | 4 | 29.7 MB |
| 50,000 | Three.js 0.188 (WebGL2 Instanced) | 53.1 | 5.58 ms | **4.2× slower** | 3 | 18.6 MB |
| **100,000** | **Bary (Rust + WebGPU)** | **48.2** | **2.84 ms** | **1.0×** | **4** | **16.1 MB** |
| 100,000 | Three.js 0.188 (WebGPU Instanced) | 47.4 | 9.15 ms | **3.2× slower** | 4 | 21.0 MB |
| 100,000 | Three.js 0.188 (WebGL2 Instanced) | 43.6 | 22.67 ms | **8.0× slower** | 3 | 28.1 MB |

### C. Official Khronos & Three.js Model Gallery

| `DamagedHelmet.glb` (5-Texture PBR + PMREM IBL + Bloom) | `RobotExpressive.glb` (9× Dancing Squad, 14 Clips, 18 Skins) |
| :---: | :---: |
| ![DamagedHelmet rendered in Bary](./docs/assets/gallery-helmet.png) | ![RobotExpressive 9x squad rendered in Bary](./docs/assets/gallery-robot-9x.png) |

---

## Dual-Layer Ergonomic API

### Option A — Modern Native Bary API (Zero Bitmasks, Built-in Moods, Physics & GPU Particles)

```ts
import { configureDracoDecoder, createEngine, Geometries } from 'bary';

configureDracoDecoder({ decoderPath: '/draco/' });

const engine = await createEngine({ canvas: document.querySelector('canvas')! });
const { scene } = engine;

// 1. One-line Cinema HDR mood (Wet SSR + Soft Shadows + SSAO + Bloom + Night Neon Glow!)
scene.setMood('tokyo-night');
const tokyo = await scene.loadGLB('/models/LittlestTokyo.glb', { position: [1, 1, 0], scale: 0.01 });

// 2. Or spawn 500,000 GPU-Compute particles + Rust 3D rigid-body physics in 3 lines!
const sparks = scene.createGPUParticles({ count: 500_000, boundsRadius: 24 });
const ball = scene.spawn({ geometry: Geometries.sphere(0.5), position: [0, 8, 0] });
scene.physics.addBody(ball, { position: [0, 8, 0], radius: 0.5, restitution: 0.7 });

const controls = engine.createOrbitControls();
engine.loop((dt) => controls.update(dt));
```

### Option B — Drop-In Three.js Migration (`bary/three`)

```ts
import * as THREE from 'bary/three'; // <-- Change ONLY this line!

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.outputColorSpace = THREE.SRGBColorSpace;
await renderer.init();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 200);
camera.position.set(0, 18, 32);
camera.lookAt(0, 0, 0);

const geo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
const mat = new THREE.MeshPhysicalMaterial({
  color: 0xf59e0b,
  metalness: 0.85,
  roughness: 0.2,
  side: THREE.DoubleSide,
});

// 10,000 standard OOP Meshes -> automatically GPU-batched into 1 drawIndexedIndirect call!
for (let i = 0; i < 10_000; i++) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set((i % 100) - 50, 0, Math.floor(i / 100) - 50);
  scene.add(m);
}
renderer.render(scene, camera);
```

---

## Development, Testing & Reproducing Benchmarks

```bash
npm install
npm run build       # Compiles bary.wasm (196.37 KB raw / 78.00 KB gz) + bary + benchmark showcase
npm run test        # 35 Rust unit tests + 40 real-WASM Vitest tests (5 test files)
npm run demo:30s    # Runs the 5-stage 30-second Killer Demo & exports standalone HTML (< 36 KB raw / 10 KB gz)
npm run dev         # Opens all 6 live showcases (Tokyo Night/36x, 500k Physics, 1-Line Compat, Gallery, 100k, Verify)
npm run preview &
npm run test:e2e    # Automated real-Chrome WebGPU verification & Three.js benchmark runner
```

## Credits & License

- Code licensed under [MIT](./LICENSE).
- Showcase models `LittlestTokyo.glb` by [Glen Fox](https://www.artstation.com/glenatron) (CC-BY-4.0), `DamagedHelmet.glb` by Khronos Group (CC-BY-4.0), `RobotExpressive.glb` by Tomás Laulhé (CC0), and Google Draco WASM decoder (Apache-2.0) are included in `apps/benchmark/public/`.
