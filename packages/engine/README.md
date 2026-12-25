# `@ferrum/engine` (`v2.1.0`)

Next-generation WebGPU-first 3D engine backed by a **67.7 KB gzipped** zero-dependency Rust WebAssembly kernel (SoA ECS + 3D Rigid-Body Physics + Keyframe Animation + World-Space Skeletal Skinning + glTF 2.0/Draco) with **Dual-Path HDR/Direct-SDR Rendering** and a **drop-in Three.js compatibility adapter (`@ferrum/engine/three`)**.

## Highlights

- **Drop-In Three.js Compatibility (`@ferrum/engine/three`)**: Change `from 'three'` to `from '@ferrum/engine/three'` and classic 10,000-mesh `new THREE.Mesh()` OOP scenes auto-batch into **4 WebGPU `drawIndexedIndirect` draw calls** (**11× faster CPU, 4,238× fewer draws, 60 FPS**).
- **Dual-Path WebGPU Renderer**:
  - **Cinema HDR Path (`rgba16float`)**: GPU-precomputed PMREM IBL, 12-tap Vogel Disk soft shadows, GTAO-style depth SSAO, real-time wet-asphalt **Screen-Space Reflections (SSR)**, **Volumetric Sun Shafts (God Rays)**, 4-mip Dual-Filter HDR Bloom, ACES Filmic, and one-line `scene.setMood('day' | 'sunset' | 'tokyo-night')`.
  - **Direct-to-Swapchain Fast Path**: Zero-overhead 8-bit MSAA path when post-FX are disabled — outperforming Three.js WebGPU on FPS, CPU, and JS Heap across 10k–100k dynamic entities and 36× animated `LittlestTokyo` cities.
- **Built-In Rust 3D Spatial-Hash Rigid-Body Physics (`scene.physics`)**: Zero external physics packages; thousands of colliding PBR bodies + 3D shockwave explosions & vortex fields inside the same 67.7 KB WASM core.
- **Built-In WGSL GPU-Compute Particle Engine (`scene.createGPUParticles`)**: 500,000–1,000,000 live 3D curl-noise/vortex/bouncing particles in **1 single GPU draw call**.
- **Full glTF 2.0 + Draco + 8× Deduplicated Skeletal Skinning**: Shared `GLBAsset` instancing, `OPAQUE/MASK/BLEND`, `doubleSided`, `UV0`/`UV1` AO, mipmapped sRGB/linear textures, and zero-GC Rust animation clip switching (`setClip`).

## Install

```bash
npm install @ferrum/engine
```

## License

MIT
