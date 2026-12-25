# Bary `v2.4.0` Release Notes

**Release Date:** 2026-12-25  
**Tag:** `v2.4.0`  
**License:** MIT (Layer 1 Open Runtime, IR & AI Protocol)

`v2.4.0` marks Bary's **public-release-ready milestone**, combining our zero-dependency Rust/WebAssembly + WebGPU HDR engine, Khronos glTF 2.0 conformance (`v2.3.0`), AI-native `bary.scene.v1` / `verify-3d` / `bary-mcp` stack (`v2.2.0`), production-hardened `bary/three` drop-in compatibility, verified `bary-studio` cross-repo parity, an executable 30-second Killer Demo, and automated GitHub Actions CI.

---

## Key Highlights

### 1. Production-Hardened `bary/three` Drop-In Three.js Compatibility
Switching `from 'three'` to `from 'bary/three'` now covers the core Three.js APIs encountered in production migration codebases without bloating Bary's core:
- **Constants**: `FrontSide`, `BackSide`, `DoubleSide`, `SRGBColorSpace`, `LinearSRGBColorSpace`, `NoColorSpace`.
- **PBR & Physical Materials**: `MeshPhysicalMaterial` (`transmission`, `ior`, `thickness`, `clearcoat`, `clearcoatRoughness`, `emissiveIntensity`, `alphaMode`, `alphaTest`, and `side: DoubleSide` → `doubleSided: true`).
- **GPU-Batched Instancing**: `InstancedMesh` (`count`, `setMatrixAt`, `getMatrixAt`, `setColorAt`, `getColorAt`, `instanceMatrix`, `instanceColor`, idempotent `dispose`).
- **3D Bounds & Transforms**: `Box3` (`isEmpty`, `makeEmpty`, `expandByPoint`, `expandByObject`/`setFromObject` across nested hierarchies & `InstancedMesh`, `intersectsBox`, `getSize`, `getCenter`, `clone`), `Quaternion`, and `Matrix4` (`elements`, `identity`, `determinant`, `compose`, `decompose` with **exact negative-scale parity preservation** across 1, 2, and 3 negative axes, `multiply`, `invert`, `makeTranslation`, `makeScale`, `makeRotationFromQuaternion`).
- **Picking & Scene Graph Ergonomics**: `Raycaster` (`setFromCamera`, `intersectObject`, `intersectObjects` with exact Ray-vs-OBB + `InstancedMesh` `instanceId` support), `Object3D.traverse()`, recursive handle teardown in `Object3D.remove()`, idempotent `dispose()`, and `DirectionalLight.shadow.normalBias`.

### 2. 100% Cross-Repo `bary-studio` ↔ `bary` (`bary.scene.v1`) Contract Parity
Verified field-by-field against `bary-studio/crates/bary-io/src/bary_ir.rs` in `packages/engine/src/cross-repo-interop.test.ts`:
- Losslessly parses, verifies, imports into live Rust WASM `WasmWorld`, exports with zero semantic diff, and compiles to standalone HTML for `bary-studio` camelCase payloads (`generator: "bary-studio"`, `studio_softbox_dome` / `nishita_physical` / `night_city_glow` / `studio_gradient` / `black_studio` HDRI presets, `BTreeMap`-ordered params, `alphaMode`/`alphaCutoff`/`doubleSided`, `emissiveStrength`, `ior`, `transmission`, `boundsMin`/`boundsMax`, `gltfRef`, and full `meshInline` vertex/index reconstruction).

### 3. Reproducible 30-Second Killer Demo (`npm run demo:30s`)
Run `npm run build && npm run demo:30s` to execute [`examples/killer-demo-30s.mjs`](../examples/killer-demo-30s.mjs):
1. **Generate** intentionally broken Robotic Display Pedestal (`bary.scene.v1`, 9 nodes, 6 materials, 3 lights).
2. **Verify** (`verifySceneIR`): `passed: false`, `score: 10/100` — detects `0.18 m` floor penetration, `0.50 m` pedestal penetration, `1.35 m` & `0.42 m` floating gaps, `norm=2.5000` unnormalized quaternion, and reports camera frustum/near-clip status (`outOfFrustum=0, nearPlaneClip=0`).
3. **Auto-Fix + Diff** (`autoFixSceneIR` + `diffSceneIR`): repairs in **1 iteration (`2.54 ms`)** producing **4 minimal semantic patch ops** (`bary.scene.patch.v1`).
4. **Re-Verify**: `passed: true`, **`score: 100/100`**, `0` issues (`0.15 ms` warm latency).
5. **Export Zero-CDN HTML**: writes `examples/out/bary-killer-demo.html` — **`35.84 KB` raw (`36,699 B`) | `10.08 KB` gzip (`10,323 B`)**, **0 external CDN URLs**.

### 4. Production CI & Bilingual Release Docs
- Added `.github/workflows/ci.yml` enforcing Rust tests, Clippy (`-D warnings`), `< 90 KB` gzip `bary.wasm` size gate, TypeScript build + Vitest suite, `bary-mcp` JSON-RPC stdio smoke test, and `npm run demo:30s`.
- Added Simplified Chinese documentation (`README.zh-CN.md`) alongside updated `README.md`, `packages/engine/README.md`, `ARCHITECTURE.md`, and `CHANGELOG.md`.

---

## Verified Release Measurements

| Check | Command | Measured Result |
| :--- | :--- | :--- |
| Rust Unit Tests | `cargo test --workspace` | **35 passed, 0 failed** (`0.05 s`) |
| Rust Clippy | `cargo clippy --workspace --all-targets -- -D warnings` | **0 warnings** |
| WASM Release Binary | `npm run build:wasm` | **`196.37 KB` raw · `78.00 KB` gzip** (`< 85 KB` target, 0 Rust crate deps) |
| Engine Vitest Suite | `npm test -w bary` | **40 passed, 0 failed** across **5 test files** (`0.80 s`) |
| 30s Killer Demo | `npm run demo:30s` | **Pass** (`10/100 → 100/100`, `4` ops, **`35.84 KB` raw / `10.08 KB` gzip** HTML, `0` CDNs, `24.32 ms` total) |
| MCP CLI Smoke Test | `echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \| node packages/engine/bin/bary-mcp.mjs` | **Exit 0**, all **7** deterministic tools exposed (`bary-mcp v2.4.0`) |
