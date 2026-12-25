# Ferrum `v2.0.0`

**Photorealistic WebGPU-first HDR 3D engine powered by a zero-dependency Rust WebAssembly SoA, animation, skeletal skinning & glTF 2.0 kernel.**

Built from the ground up without legacy WebGL or OOP scene-graph baggage, Ferrum pairs a **56.1 KB gzipped** Rust WASM compute/animation/glTF kernel with parallel WGSL compute frustum culling, `drawIndexedIndirect`, GPU-precomputed **PMREM IBL**, **2048px 4-tap PCF shadows**, **Screen-Space Depth SSAO**, **4-mip Dual-Filter HDR Bloom + ACES Filmic**, full 5-texture glTF 2.0 PBR (`OPAQUE`/`MASK`/`BLEND`, `doubleSided`, `UV0`+`UV1` AO, `KHR_draco_mesh_compression`), and zero-GC Rust keyframe animation + 4-bone GPU skeletal skinning.

---

## Side-by-Side vs Three.js Official `webgl_animation_keyframes` (`LittlestTokyo.glb`)

![Side-by-side comparison of Three.js 0.188 official webgl_animation_keyframes (left) vs Ferrum 2.0 WebGPU HDR (right) rendering identical LittlestTokyo.glb](./docs/assets/tokyo-split-1x.png)

> *Model: ["Littlest Tokyo"](https://sketchfab.com/3d-models/littlest-tokyo-94b24a60dc1b48248de50bf087c0f042) by Glen Fox (CC-BY-4.0) — identical 3.9 MB Draco-compressed GLB (214 nodes, 71 Draco primitives, 15 materials, 96-channel keyframe animation, 32-bone skeleton) rendered simultaneously by both engines from a synchronized camera.*

- **Left — Three.js `0.188.0` official setup**: `WebGLRenderer` + `RoomEnvironment` PMREM + `GLTFLoader` + `DRACOLoader` + `AnimationMixer` (flat ambient fill, no real-time shadows, no SSAO, no HDR Bloom; draw calls multiply linearly `×N` with clones).
- **Right — Ferrum `2.0.0` WebGPU HDR**: `rgba16float` linear HDR pipeline + GPU PMREM IBL + 2048px PCF real-time sun shadows + depth SSAO + 4-mip HDR Bloom + ACES Filmic + Rust WASM animation & GPU skeletal skinning + **constant draw calls across any number of city-block instances**.

---

## Measured Benchmarks vs Three.js `0.188.0`

All measurements were executed in live Chrome (`Apple Metal 3` hardware WebGPU, 1440×900, 4× MSAA, **0 console errors / 0 console warnings / 0 WebGPU validation errors** via `GPUDevice.popErrorScope()`). Reproducible locally via `npm run test:e2e`.

### 1. Official Animated & Skinned `LittlestTokyo.glb` Multi-Block Scaling (`1×` to `16×`)

| City Scale | Animated Nodes / Joints | Three.js `0.188` CPU | **Ferrum `2.0` CPU** | CPU Speedup | Three.js Draws | **Ferrum Draws** | Draw Call Reduction |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **1×** (`webgl_animation_keyframes`) | 214 nodes / 32 joints | 0.81 ms | **0.49 ms** | **1.67×** | 78 | **135** *(incl. 2048px shadow pass)* | — |
| **4×** Animated District | 856 nodes / 128 joints | 1.82 ms | **0.62 ms** | **2.93×** | 312 | **135** | **2.3× fewer** |
| **9×** Animated City | 1,926 nodes / 288 joints | 3.44 ms | **0.89 ms** | **3.84×** | 697 | **135** | **5.2× fewer** |
| **16×** Mega City | 3,424 nodes / 512 joints | 5.44 ms | **1.54 ms** | **3.53×** | 1,236 | **135** | **9.2× fewer** |

*Ferrum 2.0 runs at locked **60.0 FPS** across 1×, 4×, and 9× while executing real-time 2048px shadows + SSAO + HDR Bloom that Three.js's official example omits, and keeps draw calls strictly constant (`135`) at 16× while Three.js explodes to `1,236` draw calls.*

### 2. Dynamic PBR Scene Throughput (`10k` / `50k` / `100k` Entities)

| Dynamic Entities | Engine | Avg FPS | CPU Step (ms) | CPU Speedup | P99 Frame (ms) | Draw Calls | JS Heap |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **10,000** | **Ferrum 2.0 (Rust WASM + WebGPU HDR)** | **60.0** | **0.36 ms** | **1.0×** | **16.8 ms** | **4** | **—** |
| 10,000 | Three.js 0.188 (WebGPU Instanced) | 60.0 | 1.27 ms | **3.5× slower** | 16.8 ms | 4 | 25.2 MB |
| 10,000 | Three.js 0.188 (WebGL2 Instanced) | 60.0 | 1.48 ms | **4.1× slower** | 16.8 ms | 3 | 10.9 MB |
| 10,000 | Three.js 0.188 (WebGL2 OOP Meshes) | 41.9 | 23.70 ms | **65.6× slower** | 33.4 ms | 19,111 | 56.3 MB |
| **50,000** | **Ferrum 2.0 (Rust WASM + WebGPU HDR)** | **60.0** | **1.34 ms** | **1.0×** | **16.8 ms** | **4** | **14.8 MB** |
| 50,000 | Three.js 0.188 (WebGPU Instanced) | 60.0 | 4.61 ms | **3.4× slower** | 16.8 ms | 4 | 16.7 MB |
| 50,000 | Three.js 0.188 (WebGL2 Instanced) | 54.7 | 5.43 ms | **4.0× slower** | 33.4 ms | 3 | 25.0 MB |
| **100,000** | **Ferrum 2.0 (Rust WASM + WebGPU HDR)** | **47.8** | **2.84 ms** | **1.0×** | **33.4 ms** | **4** | **19.3 MB** |
| 100,000 | Three.js 0.188 (WebGPU Instanced) | 52.7 | 9.11 ms | **3.2× slower** | 33.4 ms | 4 | 25.2 MB |
| 100,000 | Three.js 0.188 (WebGL2 Instanced) | 43.2 | 22.92 ms | **8.1× slower** | 33.4 ms | 3 | 26.6 MB |

### 3. Binary glTF 2.0 (`.glb`) Parsing & Bundle Footprint

| Metric | Ferrum `2.0.0` | Three.js `0.188.0` | Advantage |
| :--- | ---: | ---: | :--- |
| **Rust WASM Core (gzip)** | **56.1 KB** (ECS + math + hierarchy + animation + skinning + raycast + GLB parser) | ~218 KB+ min (WebGPU bundle alone, excl. GLTFLoader/Controls/Animation) | **3.5×+ smaller** |
| **1.88 MB / 64.5k-tri GLB Parse** | **3.24 ms** (Rust WASM zero-copy 56B GPU vertices + tangents) | 6.46 ms (`GLTFLoader`) | **1.99× faster** |
| **WebGPU Validation Errors** | **0** (17/17 checks verified via `GPUDevice.popErrorScope()`) | — | 100% WebGPU Core spec |

---

## Official Khronos & Three.js Model Gallery

| `DamagedHelmet.glb` (5-Texture PBR + PMREM IBL + Bloom) | `RobotExpressive.glb` (9× Dancing Squad, 14 Clips, 18 Skins) |
| :---: | :---: |
| ![DamagedHelmet rendered in Ferrum 2.0](./docs/assets/gallery-helmet.png) | ![RobotExpressive 9x squad rendered in Ferrum 2.0](./docs/assets/gallery-robot-9x.png) |

---

## Architecture

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  User TypeScript / JavaScript Application (@ferrum/engine@2.0.0)           │
│  createEngine · scene.loadGLBAsset · asset.instantiate · setClip · raycast │
│  Zero-Copy Batch API: scene.spawnBatch(100_000) · scene.views() · kernels  │
└───────────────────────────────┬──────────────────────┬─────────────────────┘
                                │ O(1) C-ABI calls     │ Zero-copy TypedArrays
                                ▼                      ▼ (WasmMemoryGuard)
┌─────────────────────────────────────────┐  ┌───────────────────────────────┐
│ crates/ferrum-core + ferrum-wasm        │  │ packages/engine (WebGPU HDR)  │
│ • SoA Linear Memory (1M+ entities)      │  │ • Coalesced Dirty-Chunk Sync  │
│ • Generational EntityId (ABA-safe)      │  │ • WGSL Compute Frustum Cull   │
│ • Depth-Bucketed Hierarchy Propagation  │  │ • drawIndexedIndirect (Core)  │
│ • Zero-GC Keyframe Animation System     │  │ • GPU PMREM IBL + BRDF LUT    │
│   (STEP / LINEAR / CUBICSPLINE + Slerp) │  │ • 2048px 4-Tap Hardware PCF   │
│ • Multi-Instance Skeletal Skinning      │  │ • Static + 4-Bone Skinned PBR │
│ • Zero-Dep Binary GLB 2.0 + Draco Meta  │  │ • 5-Tex Mipmapped glTF 2.0    │
│ • Spatial Bounding-Sphere Raycaster     │  │ • rgba16float HDR + SSAO +    │
│ • Fast Bulk Swarm/Wave Kernels          │  │   4-Mip Dual-Filter Bloom +   │
│   (56.1 KB gzip, 0 crate dependencies)  │  │   ACES Filmic + 4x MSAA       │
└─────────────────────────────────────────┘  └───────────────────────────────┘
```

---

## Quick Start

```bash
npm install @ferrum/engine
```

### Load & Animate Official Draco/Skinned glTF 2.0 Models (`LittlestTokyo.glb`)

```ts
import { configureDracoDecoder, createEngine } from '@ferrum/engine';

configureDracoDecoder({ decoderPath: '/draco/' });

const canvas = document.querySelector('canvas')!;
const engine = await createEngine({
  canvas,
  antialias: true,
  shadows: true,
  bloomEnabled: true,
  ssaoEnabled: true,
  camera: { fov: 40, position: [5, 2, 8], target: [0, 0.5, 0] },
});

// Upload geometry, mipmapped textures, animation clips & skins ONCE
const asset = await engine.scene.loadGLBAsset('/models/LittlestTokyo.glb');

// Spawn 1 or 16 animated instances with constant GPU-driven draw calls!
const tokyo = asset.instantiate({ position: [1, 1, 0], scale: 0.01, autoPlayAnimation: 0 });
const controls = engine.createOrbitControls();

engine.loop((dt) => {
  controls.update(dt);
});
```

### Switch Skeletal Animation Clips (`RobotExpressive.glb`)

```ts
const robot = await engine.scene.loadGLB('/models/RobotExpressive.glb', { scale: 0.55 });
robot.setClip('Dance'); // Instantly resets rest pose & switches clip inside Rust WASM
```

### Zero-Copy Batch Mode (`100,000` Dynamic Entities)

```ts
import { Geometries } from '@ferrum/engine';

const matIds = [
  engine.scene.registerMaterial({ baseColor: [0.96, 0.62, 0.14, 1], metallic: 0.88, roughness: 0.22 }),
  engine.scene.registerMaterial({ baseColor: [0.24, 0.68, 0.92, 1], metallic: 0.80, roughness: 0.24 }),
];
const ids = engine.scene.spawnBatch(100_000, {
  geometry: Geometries.icosahedron(0.6, 0),
  materialIds: matIds,
});
const startSlot = ids[0] & 0x000f_ffff;

let t = 0;
engine.loop((dt) => {
  t += dt;
  engine.scene.stepOrbitalSwarm(startSlot, 100_000, t, dt);
});
```

---

## Development & Reproducing Benchmarks

Requirements: Rust (`wasm32-unknown-unknown` target), Node.js 18+, and a WebGPU-capable browser (Chrome/Edge/Safari/Firefox).

```bash
# Install dependencies
npm install

# Run Rust unit tests (24 tests incl. LittlestTokyo, DamagedHelmet, RobotExpressive)
npm run test:rust

# Compile Rust WASM + @ferrum/engine + Benchmark app
npm run build

# Run @ferrum/engine Vitest real-WASM integration suite (8 tests)
npm run test:engine

# Launch interactive LittlestTokyo Comparison, Gallery, 100k Benchmark & 17-Point Verification Suite
npm run dev

# Run automated real-Chrome WebGPU verification & Three.js benchmark suite
npm run preview &
npm run test:e2e
```

---

## Credits & License

- Code licensed under [MIT](./LICENSE).
- Demo model `LittlestTokyo.glb` by [Glen Fox](https://www.artstation.com/glenatron) (CC-BY-4.0), `DamagedHelmet.glb` by the Khronos Group (CC-BY-4.0), `RobotExpressive.glb` by Tomás Laulhé (CC0), and Google Draco WASM decoder (Apache-2.0) are included in `apps/benchmark/public/` for reproducible side-by-side benchmarking against Three.js official examples.
