# `@ferrum/engine` (`v2.0.0`)

Photorealistic WebGPU-first HDR 3D engine backed by a zero-dependency **56.1 KB gzipped** Rust WebAssembly SoA, animation, skeletal skinning & glTF 2.0 kernel.

## Highlights

- **GPU-Driven HDR Rendering**: `rgba16float` linear HDR pipeline, WGSL compute 6-plane frustum culling + `drawIndexedIndirect` (100% WebGPU Core spec), GPU-precomputed **PMREM IBL** (128×128 Split-Sum GGX BRDF LUT + 6-mip specular cubemap + diffuse irradiance cubemap), **2048px 4-tap hardware PCF shadows**, **Screen-Space Depth SSAO**, **4-mip Dual-Filter HDR Bloom**, **ACES Filmic tone mapping**, and **4× MSAA**.
- **Complete glTF 2.0 / GLB Pipeline**: Rust binary GLB parser + lazy `KHR_draco_mesh_compression` decoding (`configureDracoDecoder`), 56-byte GPU vertices (`pos`, `normal`, `uv0`, `uv1`, `tangent`), 64-byte materials (`OPAQUE`/`MASK`/`BLEND`, `doubleSided`, `UV0`/`UV1` baked AO, `emissiveTexture`), deduplicated sRGB/linear GPU-mipmapped textures with 8× anisotropy, and reusable `GLBAsset` templates (`loadGLBAsset` + `instantiate`) that keep draw calls constant across clones.
- **Zero-GC Rust Keyframe Animation & GPU Skeletal Skinning**: Full glTF 2.0 `STEP`/`LINEAR`/`CUBICSPLINE` keyframe evaluation with shortest-arc quaternion `slerp`, multi-clip switching (`setClip`), and 4-bone GPU vertex skinning across static & shadow passes.
- **Zero-GC Rust WASM SoA Core**: Linear memory for 1M+ entities, generational `EntityId` ABA protection, depth-bucketed hierarchy propagation, 256-entity coalesced dirty-chunk uploads, spatial raycasting, and automatic `WasmMemoryGuard` detachment protection.

## Install

```bash
npm install @ferrum/engine
```

## Quick Start

```ts
import { configureDracoDecoder, createEngine } from '@ferrum/engine';

configureDracoDecoder({ decoderPath: '/draco/' });

const engine = await createEngine({
  canvas: document.querySelector('canvas')!,
  shadows: true,
  bloomEnabled: true,
  ssaoEnabled: true,
});

const model = await engine.scene.loadGLB('/models/LittlestTokyo.glb', {
  position: [1, 1, 0],
  scale: 0.01,
});
const controls = engine.createOrbitControls();

engine.loop((dt) => controls.update(dt));
```

## License

MIT
