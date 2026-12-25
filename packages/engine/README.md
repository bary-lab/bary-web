# `@ferrum/engine` (`v1.0.0`)

Ultra-fast WebGPU-first 3D engine backed by a zero-dependency **46.3 KB gzipped** Rust WebAssembly SoA kernel and a zero-copy TypeScript WebGPU GPU-driven renderer.

## Highlights

- **GPU-Driven Rendering**: WGSL compute 6-plane frustum culling + `drawIndexedIndirect` (100% WebGPU Core spec, no optional extensions required).
- **Zero-GC Rust WASM Core**: Structure-of-Arrays (SoA) linear memory for 1M+ entities, generational `EntityId` ABA protection, depth-bucketed hierarchy transforms, 256-entity coalesced dirty-chunk uploads, and automatic `WasmMemoryGuard` detachment protection.
- **Built-in PBR & Shadows**: Cook-Torrance Metallic-Roughness PBR (specialized untextured fast-path + textured albedo/normal/metallicRoughness variant), 2048×2048 4-tap hardware PCF directional shadows, up to 32 dynamic point lights, procedural studio sky, ACES Filmic tone mapping, and 4× MSAA.
- **Built-in Rust Binary `glTF 2.0 / GLB` Parser**: Zero external dependencies; outputs GPU-aligned 48-byte interleaved vertices, auto-generated normals/tangents, bounding spheres, PBR materials, embedded textures, and node hierarchies.
- **Zero-Config Packaging**: Embedded WASM fallback works out of the box across Vite, Webpack, Rollup, browsers, and Node.js (optional `wasmUrl` / `wasmBytes` overrides also supported).

## Install

```bash
npm install @ferrum/engine
```

## Quick Start

```ts
import { createEngine, Geometries } from '@ferrum/engine';

const engine = await createEngine({ canvas: document.querySelector('canvas')! });
const { scene } = engine;

const box = scene.spawn({
  geometry: Geometries.box(1, 1, 1),
  material: { baseColor: [0.96, 0.62, 0.14, 1], metallic: 0.85, roughness: 0.25 },
  position: [0, 1, 0],
});

const controls = engine.createOrbitControls({ autoRotate: true });
engine.loop((dt) => {
  box.rotateY(dt);
  controls.update(dt);
});
```

## License

MIT
