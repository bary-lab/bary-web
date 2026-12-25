# `bary` (`v2.4.0`)

AI-native, WebGPU-first 3D engine backed by a **`78.00 KB` gzipped** (`196.37 KB` raw) zero-dependency Rust WebAssembly kernel (SoA ECS + 3D Rigid-Body Physics + Keyframe Animation + World-Space Skeletal Skinning + Khronos-hardened glTF 2.0/Draco), **Bi-Directional `bary.scene.v1` IR (`bary/ir`)**, deterministic **`verify-3d` & auto-fix (`bary/verify`)**, built-in zero-dependency **MCP server (`bary/mcp` / `bary-mcp`)**, **zero-CDN single-file HTML exporter (`bary/export`)**, **Dual-Path HDR/Direct-SDR Rendering**, and a **production-hardened drop-in Three.js compatibility adapter (`bary/three`)**.

## Subpath Exports

| Subpath | Purpose |
| :--- | :--- |
| `bary` | Core WebGPU engine (`createEngine`, `Scene`, `WasmWorld`, `Geometries`, `LightRig`, `MaterialTable`, `GLBAsset`) + unified re-exports |
| `bary/three` | Drop-in Three.js compatibility (`Scene`, `PerspectiveCamera`, `WebGLRenderer`/`WebGPURenderer`, `Mesh`, `InstancedMesh`, `MeshStandardMaterial`, `MeshPhysicalMaterial`, `Box3`, `Matrix4` with negative-scale parity `decompose`, `Raycaster`, `DirectionalLight.shadow.normalBias`, `FrontSide`/`BackSide`/`DoubleSide`, `SRGBColorSpace`/`LinearSRGBColorSpace`/`NoColorSpace`) |
| `bary/ir` | Canonical key-sorted `bary.scene.v1` IR (`parseSceneIR`, `serializeSceneIR`, `importSceneIR`, `exportSceneIR`, `diffSceneIR`, `applySceneIRPatch`) with 100% `bary-studio` field parity |
| `bary/verify` | Deterministic `verifySceneIR` (15-axis SAT OBB penetration, bottom-up support grounding, hierarchy cycles, NaN/quaternion guards, WebGPU frustum & near-plane clipping, exposure checks) + `autoFixSceneIR` + `generateDemoSceneIR` |
| `bary/mcp` | Zero-dependency JSON-RPC 2.0 stdio MCP server (`BaryMcpServer` & `npx bary-mcp` CLI) exposing 7 deterministic 3D tools |
| `bary/export` | Zero-CDN single-file interactive HTML exporter (`35.84 KB` raw / `10.08 KB` gzip on the flagship robotic pedestal demo) with WebGPU PBR + Canvas3D fallback |

## Highlights

- **Drop-In Three.js Compatibility (`bary/three`)**: Change `from 'three'` to `from 'bary/three'` and classic 10,000-mesh `new THREE.Mesh()` OOP scenes auto-batch into **4 WebGPU `drawIndexedIndirect` draw calls** (**11.2× faster CPU, 4,238× fewer draws, 60 FPS**).
- **100% `bary-studio` ↔ `bary` Cross-Repo Interop**: Round-trips `bary-studio` camelCase payloads (`generator: "bary-studio"`, `meshInline`, `gltfRef`, `BTreeMap`-ordered params, `alphaMode`/`alphaCutoff`/`doubleSided`, `ior`, `transmission`, `emissiveStrength`) with zero semantic diff.
- **Khronos glTF 2.0 Conformance & Zero-Panic Rust Parser**: Negative-scale determinant parity, `accessor.sparse`, `TANGENT` handedness + MikkTSpace tangents, morph targets, `KHR_texture_transform`, normal-biased tight shadow frustums, back-to-front transparent pass, and 0 panics across 70 adversarial malformed GLB mutations.
- **Dual-Path WebGPU Renderer**: Cinema HDR (`rgba16float` PMREM IBL, 12-tap Vogel soft shadows, SSAO, wet SSR, volumetric God Rays, 4-mip HDR Bloom) + zero-overhead Direct-to-Swapchain 8-bit MSAA fast path.
- **Built-In Rust 3D Spatial-Hash Rigid-Body Physics (`scene.physics`) & 500k+ GPU-Compute Particles (`scene.createGPUParticles`)**: Zero external physics packages inside the same `78.00 KB` gzip WASM core.

## Install

```bash
npm install bary
```

## License

MIT
