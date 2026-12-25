# Changelog

All notable changes to Ferrum will be documented in this file.

## [1.0.0] - 2026-12-25

First production release of **`@ferrum/engine`** and **`ferrum-core` / `ferrum-wasm`**.

### Added
- **`ferrum-core` (Pure Rust, zero external crate dependencies)**:
  - Column-major WebGPU NDC `[0, 1]` 3D math library (`Vec3`, `Quat`, `Mat4`, `Frustum`, `BoundingSphere`, `Ray`, TRS composition & decomposition).
  - Generational `EntityId(u32)` handles with ABA stale-reference safety and `O(1)` slot reuse (`child_counts` tracked for `O(1)` flat/leaf despawn).
  - Structure-of-Arrays (SoA) `World` with depth-bucketed non-recursive hierarchy propagation, 256-entity dirty-chunk bitsets, separate metadata dirty tracking, and `O(1)` `DrawGroup` batch accounting.
  - Fast branchless minimax `fast_sin_cos` bulk simulation kernels (`step_orbital_swarm`, `step_wave_grid`).
  - Spatial world bounding-sphere raycaster (`raycast_nearest`).
  - Spec-compliant zero-dependency binary `glTF 2.0 / GLB` parser outputting 48-byte interleaved GPU vertices, auto-generated normals/tangents, local bounding spheres, PBR materials, embedded PNG/JPEG/WebP slices, and node hierarchies.
- **`ferrum-wasm` (46.3 KB gzip C-ABI WebAssembly binary)**:
  - Zero `wasm-bindgen` glue; direct `extern "C"` linear-memory ABI for world CRUD, batch spawning, raycasting, and binary GLB parsing.
- **`@ferrum/engine@1.0.0` (Publishable TypeScript WebGPU Engine)**:
  - `WasmMemoryGuard` transparently refreshing zero-copy `Float32Array`/`Uint32Array` views across `WebAssembly.Memory.grow()`.
  - 100% WebGPU Core spec GPU-driven pipeline: parallel WGSL compute frustum culling + `drawIndexedIndirect` with 256-byte dynamic uniform batch offsets (`firstInstance = 0`).
  - Specialized untextured fast-path PBR pipeline + full textured PBR pipeline (albedo, normal map, metallicRoughness), 2048×2048 4-tap hardware PCF directional shadows, up to 32 point lights, procedural studio sky, ACES Filmic tone mapping, and 4× MSAA.
  - Built-in procedural `Geometries` (`box`, `sphere`, `plane`, `cylinder`, `torus`, `icosahedron`), `PerspectiveCamera`, `OrbitControls`, `loadGLB()`, `raycastCanvas()`, typed `FerrumWebGPUError`, and clean `dispose()`.
- **`apps/benchmark` (Interactive Benchmark Lab, GLB Studio & 1.0.0 Verification Suite)**:
  - Head-to-head real-time benchmark comparing Ferrum 1.0 against Three.js `0.188.0` (`WebGL2 Instanced`, `WebGPU Instanced`, `WebGL2 OOP Meshes`) across 10k / 50k / 100k dynamic PBR entities.
  - Interactive GLB PBR Studio with Rust WASM raycast picking and GLB parse speed benchmark vs Three.js `GLTFLoader`.
  - Automated 12-check 1.0.0 verification suite with `GPUDevice.popErrorScope()` zero-validation-error enforcement and reproducible `npm run test:e2e`.
