# Bary `v2.2.0`

**AI-native WebGPU-first 3D engine backed by a 67.7 KB gzipped zero-dependency Rust WebAssembly kernel (SoA ECS + 3D Rigid-Body Physics + Keyframe Animation + Skeletal Skinning + glTF 2.0/Draco) + Bi-Directional `bary.scene.v1` IR + Deterministic `verify-3d` & Auto-Fix + Built-In `bary-mcp` Server + `< 40 KB` Single-File HTML Exporter + Drop-In Three.js Compatibility (`bary/three`).**

> **Part of the [Bary Lab](https://github.com/bary-lab) Open-Core Ecosystem** (see [`ARCHITECTURE.md`](./ARCHITECTURE.md)) — Create with AI in [**Bary Studio**](https://github.com/bary-lab/bary-studio) (Layer 2 pure-Rust `wgpu` studio) and verify, patch, and ship to the Web with **Bary** (Layer 1 MIT runtime & AI protocol).

---

## New in `v2.2.0`: Closed-Loop AI-Native 3D Workflow

```ts
import { generateDemoSceneIR, verifySceneIR, autoFixSceneIR } from 'bary/verify';
import { exportSceneToHTMLWithMetrics } from 'bary/export';

// 1. Start from an AI-generated scene with penetration & floating errors
const broken = generateDemoSceneIR('broken');
const audit = verifySceneIR(broken); // passed: false (PENETRATION, FLOATING, UNNORMALIZED_QUATERNION)

// 2. Deterministically repair with minimal semantic patches (MTV + grounding + quaternion norm)
const { ir: fixed, after } = autoFixSceneIR(broken); // after.passed === true, after.score === 100

// 3. Export a zero-CDN, < 40 KB single-file interactive WebGPU + Canvas3D HTML viewer
const { html, rawBytes, gzipBytes } = await exportSceneToHTMLWithMetrics(fixed);
```

Or connect any MCP-compatible AI agent directly to Bary's built-in zero-dependency stdio server:

```bash
npx bary-mcp   # Exposes 7 deterministic tools: validate, verify, autofix, diff, patch, export_html, demo
```

---

## Why Switch from Three.js? (Visual & Performance Knockout)

### 1. Cinema HDR Realism vs Three.js Official `webgl_animation_keyframes` (`LittlestTokyo.glb`)

![Side-by-side comparison: Three.js 0.188 official webgl_animation_keyframes (left) vs Bary 2.1 Cyber Tokyo Rain Night with real-time Wet-Asphalt SSR, 8 practical neon lights, 12-tap Vogel soft shadows, SSAO & HDR Bloom (right)](./docs/assets/tokyo-night-split.png)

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

| Animated City Scale | Nodes / Skeletal Joints | Three.js `0.188` FPS / CPU | **Bary `2.1` FPS / CPU** | CPU Speedup | Draws (`Three → Bary`) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **1×** Official | 214 / 32 | 60.0 FPS / 0.86 ms | **60.0 FPS / 0.30 ms** | **2.9× faster** | `78 → 71` |
| **9×** City | 1,926 / 288 | 60.0 FPS / 3.48 ms | **60.0 FPS / 0.49 ms** | **7.1× faster** | `696 → 71` (**9.8× fewer**) |
| **16×** District | 3,424 / 512 | 58.5 FPS / 5.98 ms | **54.7 FPS / 0.96 ms** | **6.2× faster** | `1,236 → 71` (**17.4× fewer**) |
| **36×** Mega City | 7,704 / 1,152 | 38.5 FPS / 25.66 ms | **39.5 FPS / 1.51 ms** | **17.0× faster** | `2,780 → 71` (**39.2× fewer**) |

### B. 10k / 50k / 100k Dynamic PBR Swarm (Direct-to-Swapchain 1-to-1 Parity, 2048px Shadows)

| Entities | Engine | Avg FPS | CPU Step | CPU Speedup | Draw Calls | JS Heap |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **10,000** | **Bary 2.1 (Rust + WebGPU)** | **60.0** | **0.32 ms** | **1.0×** | **4** | — |
| 10,000 | Three.js 0.188 (WebGPU Instanced) | 60.0 | 0.99 ms | **3.1× slower** | 4 | 26.3 MB |
| 10,000 | Three.js 0.188 (WebGL2 Instanced) | 60.0 | 1.44 ms | **4.4× slower** | 3 | 12.0 MB |
| 10,000 | Three.js 0.188 (WebGL2 OOP Meshes) | 38.2 | 25.87 ms | **79.8× slower** | 19,119 | 47.0 MB |
| **50,000** | **Bary 2.1 (Rust + WebGPU)** | **60.0** | **1.34 ms** | **1.0×** | **4** | — |
| 50,000 | Three.js 0.188 (WebGPU Instanced) | 60.0 | 4.57 ms | **3.4× slower** | 4 | 29.7 MB |
| 50,000 | Three.js 0.188 (WebGL2 Instanced) | 53.1 | 5.58 ms | **4.2× slower** | 3 | 18.6 MB |
| **100,000** | **Bary 2.1 (Rust + WebGPU)** | **48.2** | **2.84 ms** | **1.0×** | **4** | **16.1 MB** |
| 100,000 | Three.js 0.188 (WebGPU Instanced) | 47.4 | 9.15 ms | **3.2× slower** | 4 | 21.0 MB |
| 100,000 | Three.js 0.188 (WebGL2 Instanced) | 43.6 | 22.67 ms | **8.0× slower** | 3 | 28.1 MB |

### C. Official Khronos & Three.js Model Gallery

| `DamagedHelmet.glb` (5-Texture PBR + PMREM IBL + Bloom) | `RobotExpressive.glb` (9× Dancing Squad, 14 Clips, 18 Skins) |
| :---: | :---: |
| ![DamagedHelmet rendered in Bary](./docs/assets/gallery-helmet.png) | ![RobotExpressive 9x squad rendered in Bary](./docs/assets/gallery-robot-9x.png) |

---

## Dual-Layer Ergonomic API

### Option A — Modern Native Bary 2.1 API (Zero Bitmasks, Built-in Moods, Physics & GPU Particles)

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
await renderer.init();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 200);
camera.position.set(0, 18, 32);
camera.lookAt(0, 0, 0);

const geo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.85, roughness: 0.2 });

// 10,000 standard OOP Meshes -> automatically GPU-batched into 1 drawIndexedIndirect call!
for (let i = 0; i < 10_000; i++) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set((i % 100) - 50, 0, Math.floor(i / 100) - 50);
  scene.add(m);
}
renderer.render(scene, camera);
```

---

## Development & Reproducing Benchmarks

```bash
npm install
npm run test        # 26 Rust unit tests + 9 real-WASM Vitest tests
npm run build       # Compiles bary.wasm (67.7 KB gz) + bary + benchmark showcase
npm run dev         # Opens all 6 live showcases (Tokyo Night/36x, 500k Physics, 1-Line Compat, Gallery, 100k, Verify)
npm run preview &
npm run test:e2e    # Automated real-Chrome WebGPU verification & Three.js benchmark runner
```

## Credits & License

- Code licensed under [MIT](./LICENSE).
- Showcase models `LittlestTokyo.glb` by [Glen Fox](https://www.artstation.com/glenatron) (CC-BY-4.0), `DamagedHelmet.glb` by Khronos Group (CC-BY-4.0), `RobotExpressive.glb` by Tomás Laulhé (CC0), and Google Draco WASM decoder (Apache-2.0) are included in `apps/benchmark/public/`.
