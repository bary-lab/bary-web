# Changelog

All notable changes to Ferrum will be documented in this file.

## [2.0.0] - 2026-12-25

Major photorealistic HDR, animation, skeletal skinning, and official Three.js parity release.

### Added
- **Rust Keyframe Animation & Skeletal Skinning Engine (`ferrum-core/src/animation.rs` & `ferrum-wasm`)**:
  - Zero-GC keyframe animation evaluator supporting `STEP`, `LINEAR`, and `CUBICSPLINE` interpolation across `translation`, `rotation` (shortest-arc quaternion `slerp`), and `scale` channels.
  - Multi-instance skeletal skinning engine computing `inv(meshWorld) * jointWorld[j] * inverseBindMatrix[j]` into a contiguous GPU-ready joint matrix buffer.
  - Added `Quat::slerp` and general 4×4 `Mat4::inverse` to `ferrum-core/src/math.rs`.
- **Full glTF 2.0 PBR, Draco & Shared `GLBAsset` Instancing (`ferrum-core/src/gltf.rs`, `scene/draco.ts`, `scene/gltf.ts`)**:
  - Upgraded GPU vertex layout to 56 bytes (`pos3, normal3, uv0_2, uv1_2, tangent4`) and GPU material struct to 64 bytes (`alphaMode: OPAQUE/MASK/BLEND`, `alphaCutoff`, `doubleSided`, `occlusionTexture` + `TEXCOORD_0/1`, `emissiveTexture`).
  - Added `KHR_draco_mesh_compression` metadata extraction in Rust and lazy official Apache-2.0 Draco WASM decoding via `configureDracoDecoder()`.
  - Added `scene.loadGLBAsset()` + `GLBAsset.instantiate()` sharing GPU buffers, deduplicated sRGB/linear mipmapped textures, animation clips, and inverse bind matrices across clones with constant GPU-driven draw calls.
  - Added `GLBInstance` controls (`setClip`, `setTime`, `setSpeed`, `setPlaying`, `dispose`) with automatic rest-pose reset on clip switch.
- **Photorealistic Linear HDR WebGPU Pipeline (`renderer/ibl.ts`, `renderer/postprocess.ts`, `renderer/textures.ts`, `renderer/shaders.ts`, `renderer/pipeline.ts`)**:
  - GPU-precomputed **PMREM IBL** (`128×128 rgba16float` Split-Sum GGX BRDF LUT + 6-mip specular environment cubemap + `32×32×6` diffuse irradiance cubemap).
  - True **`rgba16float` linear HDR** rendering with **Screen-Space Depth SSAO** (8-tap spiral noise + bilateral blur), **4-mip Dual-Filter HDR Bloom**, **ACES Filmic tone mapping**, and vignette.
  - Hardware `rgba8unorm-srgb` vs `rgba8unorm` texture separation, GPU full mipmap generation, and 8× anisotropic filtering.
  - Opaque/Mask vs Alpha-Blend two-phase rendering, `front_facing` double-sided normal flipping, and dedicated 4-bone GPU-skinned PBR & Shadow pipelines.
  - Added `OrbitControls.syncFromCamera()`.
- **Official Three.js Parity Comparison Suite (`apps/benchmark`)**:
  - Side-by-side synchronized-camera `LittlestTokyo.glb` comparison against Three.js `0.188.0` official `webgl_animation_keyframes` (`1× / 4× / 9× / 16×` animated city scaling & exclusive benchmark).
  - Official GLB Gallery featuring `DamagedHelmet.glb`, `RobotExpressive.glb` (all 14 named animation clips + `1× / 9× / 25×` dancing robot squads), and `ferrum-foundry-core.glb`.
  - Expanded automated WebGPU verification suite to **17 checks** covering Draco, animation, skinning, shared-asset batching, PMREM IBL, SSAO, Bloom, raycast, 50k swarm, and `GPUDevice.popErrorScope()` zero-error validation.

### Verified Performance (Apple Metal 3 Chrome WebGPU)
- `16× LittlestTokyo.glb` (3,424 nodes / 512 joints): Ferrum `1.54 ms` CPU / `135` draws vs Three.js `5.44 ms` CPU / `1,236` draws (**3.5× faster CPU, 9.2× fewer draw calls**).
- `100,000` Dynamic PBR Entities: Ferrum `2.84 ms` CPU / `4` draws vs Three.js WebGPU `9.11 ms` (**3.2× faster**) and Three.js WebGL2 `22.92 ms` (**8.1× faster**).
- `1.88 MB` GLB Parse: Ferrum Rust WASM `3.24 ms` vs Three.js `GLTFLoader` `6.46 ms` (**1.99× faster**).
- WASM Core Footprint: **56.1 KB gzip** (`131.1 KB` raw, zero Rust crate dependencies).

---

## [1.0.0] - 2026-12-25

First production release of **`@ferrum/engine`** and **`ferrum-core` / `ferrum-wasm`**.

### Added
- **`ferrum-core` (Pure Rust, zero external crate dependencies)**:
  - Column-major WebGPU NDC `[0, 1]` 3D math library (`Vec3`, `Quat`, `Mat4`, `Frustum`, `BoundingSphere`, `Ray`, TRS composition & decomposition).
  - Generational `EntityId(u32)` handles with ABA stale-reference safety and `O(1)` slot reuse (`child_counts` tracked for `O(1)` flat/leaf despawn).
  - Structure-of-Arrays (SoA) `World` with depth-bucketed non-recursive hierarchy propagation, 256-entity dirty-chunk bitsets, separate metadata dirty tracking, and `O(1)` `DrawGroup` batch accounting.
  - Fast branchless minimax `fast_sin_cos` bulk simulation kernels (`step_orbital_swarm`, `step_wave_grid`).
  - Spatial world bounding-sphere raycaster (`raycast_nearest`).
  - Spec-compliant zero-dependency binary `glTF 2.0 / GLB` parser.
- **`ferrum-wasm` (46.3 KB gzip C-ABI WebAssembly binary)**.
- **`@ferrum/engine@1.0.0` (Publishable TypeScript WebGPU Engine)**.
- **`apps/benchmark` (Interactive Benchmark Lab, GLB Studio & 1.0.0 Verification Suite)**.
