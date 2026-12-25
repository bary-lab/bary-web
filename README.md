# Ferrum `v1.0.0`

**WebGPU-first 3D engine powered by a zero-dependency Rust WebAssembly SoA kernel and a thin, zero-copy TypeScript WebGPU GPU-driven renderer.**

Built from the ground up without legacy WebGL or OOP scene-graph baggage, Ferrum combines a **46.3 KB gzipped** Rust WASM data/compute/glTF kernel with parallel WGSL compute frustum culling, `drawIndexedIndirect`, Cook-Torrance PBR lighting, and 2048px hardware PCF shadows.

---

## Measured Benchmarks vs Three.js `0.188.0`

All runtime benchmarks were captured in live Chrome (`Apple Metal 3` hardware WebGPU, 1440×900, 4× MSAA, 2048×2048 directional PCF shadows, 3 dynamic point lights, identical 5-arm orbital PBR galaxy math). Reproducible locally via `npm run test:e2e`.

### 1. Dynamic PBR Scene Throughput (10k / 50k / 100k Entities)

| Dynamic Entities | Engine | Avg FPS | CPU Step (ms) | CPU Speedup | P99 Frame (ms) | Draw Calls | JS Heap |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **10,000** | **Ferrum 1.0 (Rust WASM + WebGPU)** | **60.0** | **0.45 ms** | **1.0×** | **16.8 ms** | **4** | **7.8 MB** |
| 10,000 | Three.js 0.188 (WebGPU Instanced) | 60.0 | 1.42 ms | 3.2× slower | 16.8 ms | 4 | 12.2 MB |
| 10,000 | Three.js 0.188 (WebGL2 Instanced) | 60.0 | 1.55 ms | 3.4× slower | 16.8 ms | 3 | 12.8 MB |
| 10,000 | Three.js 0.188 (WebGL2 OOP Meshes) | 40.0 | 24.85 ms | **55.2× slower** | 33.4 ms | 19,118 | 54.3 MB |
| **50,000** | **Ferrum 1.0 (Rust WASM + WebGPU)** | **60.0** | **1.49 ms** | **1.0×** | **16.8 ms** | **4** | **6.0 MB** |
| 50,000 | Three.js 0.188 (WebGPU Instanced) | 60.0 | 4.76 ms | **3.2× slower** | 16.8 ms | 4 | 30.4 MB |
| 50,000 | Three.js 0.188 (WebGL2 Instanced) | 52.7 | 5.53 ms | **3.7× slower** | 33.4 ms | 3 | 19.2 MB |
| **100,000** | **Ferrum 1.0 (Rust WASM + WebGPU)** | **47.8** | **3.01 ms** | **1.0×** | **33.4 ms** | **4** | **14.4 MB** |
| 100,000 | Three.js 0.188 (WebGPU Instanced) | 47.0 | 9.27 ms | **3.1× slower** | 33.4 ms | 4 | 20.0 MB |
| 100,000 | Three.js 0.188 (WebGL2 Instanced) | 39.7 | 24.88 ms | **8.3× slower** | 33.4 ms | 3 | 26.7 MB |

### 2. Binary glTF 2.0 (`.glb`) Parsing & Bundle Footprint

| Metric | Ferrum `1.0.0` | Three.js `0.188.0` | Advantage |
| :--- | ---: | ---: | :--- |
| **Engine Bundle Size (gzip)** | **~72.7 KB** (unminified JS + 46.3 KB Rust WASM, incl. GLB parser & OrbitControls) | ~421 KB unmin / ~218 KB+ min (WebGPU chunk alone, excl. GLTFLoader & Controls) | **3×–5× smaller** |
| **1.88 MB / 64.5k-tri GLB Parse** | **3.34 ms** (Rust WASM zero-copy interleaved 48B GPU buffers + tangents) | 3.94 ms (`GLTFLoader`) | **1.18× faster** |
| **WebGPU Validation Errors** | **0** (verified via `GPUDevice.popErrorScope()`) | — | 100% WebGPU Core spec |

---

## Architecture

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  User TypeScript / JavaScript Application (@ferrum/engine@1.0.0)           │
│  Ergonomic API: createEngine, scene.spawn, scene.loadGLB, raycast, Orbit   │
│  Zero-Copy Batch API: scene.spawnBatch(100_000), scene.views(), kernels    │
└───────────────────────────────┬──────────────────────┬─────────────────────┘
                                │ O(1) C-ABI calls     │ Zero-copy Float32Array
                                ▼                      ▼ (WasmMemoryGuard)
┌─────────────────────────────────────────┐  ┌───────────────────────────────┐
│ crates/ferrum-core + ferrum-wasm        │  │ packages/engine (WebGPU)      │
│ • SoA Linear Memory (1M+ entities)      │  │ • Coalesced Dirty-Chunk Sync  │
│ • Generational EntityId (ABA-safe)      │  │ • WGSL Compute Frustum Cull   │
│ • Depth-Bucketed Hierarchy Propagation  │  │ • drawIndexedIndirect (Core)  │
│ • 256-Entity Dirty Chunk Bitset         │  │ • 2048px 4-Tap Hardware PCF   │
│ • Fast Bulk Swarm/Wave Kernels          │  │ • Specialized PBR Fast-Path   │
│ • Zero-Dep Binary GLB 2.0 Parser        │  │ • Full Textured GLB PBR Pass  │
│ • Spatial Bounding-Sphere Raycaster     │  │ • Studio Sky + ACES + 4x MSAA │
└─────────────────────────────────────────┘  └───────────────────────────────┘
```

---

## Quick Start (15 Lines to PBR + Shadows)

```bash
npm install @ferrum/engine
```

```ts
import { createEngine, Geometries } from '@ferrum/engine';

const canvas = document.querySelector('canvas')!;
const engine = await createEngine({ canvas, antialias: true, shadows: true });
const { scene } = engine;

// 1. Studio floor & PBR cube
scene.spawn({
  geometry: Geometries.plane(24, 24),
  material: { baseColor: [0.05, 0.06, 0.09, 1], roughness: 0.75, metallic: 0.15 },
  castShadow: false,
});

const cube = scene.spawn({
  geometry: Geometries.box(1.4, 1.4, 1.4),
  material: { baseColor: [0.96, 0.62, 0.14, 1], metallic: 0.88, roughness: 0.22 },
  position: [0, 1.2, 0],
});

// 2. Load a binary glTF 2.0 model (parsed in Rust WASM)
const model = await scene.loadGLB('/models/ferrum-foundry-core.glb', { position: [3, 0, 0] });

// 3. Orbit controls, click raycasting & render loop
const controls = engine.createOrbitControls({ autoRotate: true });
canvas.addEventListener('click', (e) => {
  const hit = scene.raycastCanvas(canvas, e.clientX, e.clientY);
  if (hit) console.log('Hit entity:', hit.entityId, 'distance:', hit.distance);
});

engine.loop((dt) => {
  cube.rotateY(dt * 0.9);
  controls.update(dt);
});
```

### Zero-Copy Batch Mode (100,000 Dynamic Entities)

```ts
const matIds = [
  scene.registerMaterial({ baseColor: [0.96, 0.62, 0.14, 1], metallic: 0.88, roughness: 0.22 }),
  scene.registerMaterial({ baseColor: [0.24, 0.68, 0.92, 1], metallic: 0.80, roughness: 0.24 }),
];
const ids = scene.spawnBatch(100_000, {
  geometry: Geometries.icosahedron(0.6, 0),
  materialIds: matIds,
});
const startSlot = ids[0] & 0x000f_ffff;

let t = 0;
engine.loop((dt) => {
  t += dt;
  // Updates all 100,000 world matrices + bounds inside Rust WASM linear memory with zero JS GC
  scene.stepOrbitalSwarm(startSlot, 100_000, t, dt);
});
```

---

## Development & Reproducing Benchmarks

Requirements: Rust (`wasm32-unknown-unknown` target), Node.js 18+, and a WebGPU-capable browser (Chrome/Edge/Safari/Firefox).

```bash
# Install dependencies
npm install

# Run Rust unit tests (21 tests)
npm run test:rust

# Compile Rust WASM + @ferrum/engine + Benchmark app
npm run build

# Run @ferrum/engine Vitest real-WASM integration suite (7 tests)
npm run test:engine

# Launch interactive Benchmark, GLB Studio & 1.0.0 Verification Suite
npm run dev

# Run automated real-Chrome WebGPU verification & Three.js benchmark suite
npm run preview &
npm run test:e2e
```

---

## License

[MIT](./LICENSE)
