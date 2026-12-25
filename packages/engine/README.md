# `bary` (`v2.2.0`)

AI-native, WebGPU-first 3D engine backed by a **67.7 KB gzipped** zero-dependency Rust WebAssembly kernel (SoA ECS + 3D Rigid-Body Physics + Keyframe Animation + World-Space Skeletal Skinning + glTF 2.0/Draco), **Bi-Directional `bary.scene.v1` IR (`bary/ir`)**, deterministic **`verify-3d` & auto-fix (`bary/verify`)**, built-in zero-dependency **MCP server (`bary/mcp` / `bary-mcp`)**, **zero-CDN single-file HTML exporter (`bary/export`)**, **Dual-Path HDR/Direct-SDR Rendering**, and a **drop-in Three.js compatibility adapter (`bary/three`)**.

## Highlights

- **Bi-Directional `bary.scene.v1` IR (`bary/ir`)**: Canonical key-sorted Git-diffable JSON IR shared 100% with `bary-studio`, lossless `importSceneIR` / `exportSceneIR`, and ID-addressed semantic `diffSceneIR` / `applySceneIRPatch`.
- **Deterministic `verify-3d` + `autoFixSceneIR` (`bary/verify`)**: Pure geometric audit (15-axis SAT OBB penetration, bottom-up support grounding, hierarchy cycles, NaN/quaternion guards, WebGPU frustum & near-plane clipping, lighting/exposure sanity) with automatic minimal-patch repair.
- **Built-In Zero-Dependency MCP Server (`bary/mcp` & `npx bary-mcp`)**: JSON-RPC 2.0 stdio server exposing 7 deterministic AI tools (`bary_validate_ir`, `bary_verify_scene`, `bary_autofix_scene`, `bary_diff_ir`, `bary_patch_ir`, `bary_export_html`, `bary_generate_demo_scene`).
- **Zero-CDN Single-File Interactive HTML Exporter (`bary/export`)**: Compiles any `BarySceneIR` into a `< 40 KB` offline HTML viewer with real WebGPU PBR + Canvas3D fallback, orbit/zoom/pan, live FPS/verify badge, and IR code drawer.

- **Drop-In Three.js Compatibility (`bary/three`)**: Change `from 'three'` to `from 'bary/three'` and classic 10,000-mesh `new THREE.Mesh()` OOP scenes auto-batch into **4 WebGPU `drawIndexedIndirect` draw calls** (**11× faster CPU, 4,238× fewer draws, 60 FPS**).
- **Dual-Path WebGPU Renderer**:
  - **Cinema HDR Path (`rgba16float`)**: GPU-precomputed PMREM IBL, 12-tap Vogel Disk soft shadows, GTAO-style depth SSAO, real-time wet-asphalt **Screen-Space Reflections (SSR)**, **Volumetric Sun Shafts (God Rays)**, 4-mip Dual-Filter HDR Bloom, ACES Filmic, and one-line `scene.setMood('day' | 'sunset' | 'tokyo-night')`.
  - **Direct-to-Swapchain Fast Path**: Zero-overhead 8-bit MSAA path when post-FX are disabled — outperforming Three.js WebGPU on FPS, CPU, and JS Heap across 10k–100k dynamic entities and 36× animated `LittlestTokyo` cities.
- **Built-In Rust 3D Spatial-Hash Rigid-Body Physics (`scene.physics`)**: Zero external physics packages; thousands of colliding PBR bodies + 3D shockwave explosions & vortex fields inside the same 67.7 KB WASM core.
- **Built-In WGSL GPU-Compute Particle Engine (`scene.createGPUParticles`)**: 500,000–1,000,000 live 3D curl-noise/vortex/bouncing particles in **1 single GPU draw call**.
- **Full glTF 2.0 + Draco + 8× Deduplicated Skeletal Skinning**: Shared `GLBAsset` instancing, `OPAQUE/MASK/BLEND`, `doubleSided`, `UV0`/`UV1` AO, mipmapped sRGB/linear textures, and zero-GC Rust animation clip switching (`setClip`).

## Install

```bash
npm install bary
```

## License

MIT
