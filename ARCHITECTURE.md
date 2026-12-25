# Bary Architecture & Three-Layer Open-Core Governance

Bary (`v2.4.0`) is the **Layer 1 Open Runtime & AI-Native 3D Protocol** of the [Bary Lab](https://github.com/bary-lab) ecosystem. It is engineered around one guiding thesis:

> **AI agents should never generate brittle, unverifiable 3D spaghetti.** Instead, AI, visual editors, and game/web runtimes collaborate through a deterministic, Git-diffable Scene IR (`bary.scene.v1`), audited by a pure geometric verification engine (`verify-3d`), orchestrated over standard MCP (`bary-mcp`), and shipped as either a `78 KB` gzip WebGPU WASM runtime or a zero-CDN `~36 KB` (`~10 KB` gzip) single-file HTML deliverable.

---

## 1. Three-Layer Open-Core Ecosystem Boundaries

| Layer | Repository / Product | License | Scope & Responsibilities |
| :--- | :--- | :--- | :--- |
| **Layer 1 — Open Runtime, IR & AI Protocol** | `bary` (`bary-lab/bary`) | **MIT / Apache-2.0** | Zero-dependency Rust WASM SoA ECS, 3D rigid-body physics, keyframe animation, skeletal skinning, binary glTF 2.0/Draco parser, Dual-Path WebGPU HDR/Direct-SDR renderer, `bary/three` drop-in compatibility, canonical **`bary.scene.v1`** IR + bidirectional Scene bridge + diff/patch, deterministic **`verify-3d`** & MTV/grounding auto-fix, built-in zero-dependency **`bary-mcp`** stdio server, and single-file interactive HTML exporter. |
| **Layer 2 — Open Source AI Creation Studio** | `bary-studio` (`bary-lab/bary-studio`) | **AGPLv3 / Commercial Dual License** | Pure-Rust desktop `wgpu` authoring studio, real-time visual viewport synchronized losslessly with `bary.scene.v1` code, interactive gizmos producing minimal semantic patches (`bary.scene.patch.v1`), live `verify-3d` overlays, and native MCP agent orchestration. |
| **Layer 3 — Commercial Pro & Enterprise Cloud** | Bary Cloud / Enterprise Add-ons | **Commercial License** | Enterprise SSO/RBAC, managed cloud GPU render & bake farms, proprietary CAD/BIM/USD connectors, multi-user real-time CRDT scene editing, audit logs, and enterprise SLA support. |

### Open-Core Boundary Guarantees
1. **Layer 1 (`bary`) stays permanently permissive (MIT) and self-sufficient**: Developers can author, validate, verify, auto-fix, render via WebGPU, serve MCP tools, and export offline single-file HTML scenes without needing any Layer 2 or Layer 3 license.
2. **100% Shared Contract (`bary.scene.v1`)**: `bary` and `bary-studio` share the exact `bary.scene.v1` JSON schema and canonical key-sorted formatting so visual edits in `bary-studio` and programmatic/AI edits in `bary` round-trip losslessly with clean Git diffs.
3. **Zero-External-Crate WASM Kernel**: `crates/bary-core` and `crates/bary-wasm` maintain **zero external Cargo dependencies**, keeping the gzipped WASM binary ultra-compact (`78.00 KB` gzip) and auditable.

---

## 2. Closed-Loop AI-Native 3D Dataflow

```mermaid
flowchart LR
    AI["AI Agent / IDE (Claude, Cursor, Windsurf)"] <-->|"JSON-RPC 2.0 stdio (7 tools)"| MCP["bary-mcp (packages/engine/src/mcp)"]
    MCP <-->|"bary.scene.v1 + bary.scene.patch.v1"| IR["BarySceneIR v1 (packages/engine/src/ir)"]
    IR --> VER["verify-3d Audit (SAT OBB, Grounding, Frustum, Exposure)"]
    VER -->|"Issues + MTV / Grounding Patches"| FIX["autoFixSceneIR"]
    FIX -->|"Verified Score 100/100 IR"| IR
    IR <-->|"importSceneIR / exportSceneIR"| ENG["Bary WebGPU Engine + Rust WASM SoA"]
    IR <-->|"Shared Contract"| STU["Bary Studio (Layer 2 Rust/wgpu)"]
    IR -->|"exportSceneToHTML (< 40 KB)"| HTML["Zero-CDN Single-File Interactive HTML"]
```

---

## 3. Repository Module Map

### Rust Workspace (`crates/`) — Zero External Crate Dependencies
- `crates/bary-core/src/math.rs`: Column-major WebGPU NDC `[0, 1]` math (`Vec3`, `Quat`, `Mat4`, `Frustum`, `Ray`, TRS).
- `crates/bary-core/src/handle.rs`: Generational `EntityId(u32)` with ABA protection and `O(1)` slot reuse.
- `crates/bary-core/src/world.rs`: Structure-of-Arrays (SoA) `World`, depth-bucketed hierarchy solver, 256-entity dirty-chunk bitsets, and `O(1)` draw batch accounting.
- `crates/bary-core/src/physics.rs`: Zero-allocation spatial-hash 3D rigid-body physics solver.
- `crates/bary-core/src/animation.rs`: Keyframe evaluator (`STEP`/`LINEAR`/`CUBICSPLINE`) + glTF 2.0 world-space skeletal skinning.
- `crates/bary-core/src/gltf.rs`: Spec-compliant zero-dependency binary GLB 2.0 & Draco metadata parser.
- `crates/bary-core/src/raycast.rs` & `kernels.rs`: World bounding-sphere raycaster & bulk swarm simulation kernels.
- `crates/bary-wasm/src/lib.rs`: C-ABI WebAssembly export layer compiled to `packages/engine/dist/bary.wasm`.

### TypeScript Engine (`packages/engine/src/`) — Subpath Exports
- **`bary` (`src/index.ts`)**: Unified entry point (`createEngine`, `BaryEngine`, `Scene`, `WasmWorld`, plus re-exports of `ir`, `verify`, `export`, `mcp`).
- **`bary/three` (`src/compat/three.ts`)**: Drop-in Three.js OOP API adapter backed by Bary's Rust SoA + WebGPU indirect auto-batching.
- **`bary/ir` (`src/ir/`)**:
  - `schema.ts`: `BarySceneIR` (`bary.scene.v1`) TypeScript definitions, strict validator/parser (`validateSceneIR`, `parseSceneIR`, `safeParseSceneIR`), local bounds calculator, and deterministic canonical JSON serializer (`serializeSceneIR`).
  - `bridge.ts`: Lossless `importSceneIR` / `exportSceneIR` live scene bridge + ID-addressed semantic diff/patch (`diffSceneIR`, `applySceneIRPatch`).
- **`bary/verify` (`src/verify/`)**:
  - `math3d.ts`: World TRS/OBB/AABB propagation and exact 15-axis SAT OBB-vs-OBB + sphere penetration solver.
  - `verify3d.ts`: Deterministic `verifySceneIR` detecting `HIERARCHY_CYCLE`, `DANGLING_PARENT`, `DANGLING_MATERIAL`, `NON_FINITE`, `DEGENERATE_TRANSFORM`, `UNNORMALIZED_QUATERNION`, `NEGATIVE_DETERMINANT`, `PENETRATION`, `FLOATING`, `OUT_OF_FRUSTUM`, `NEAR_PLANE_CLIP`, `NO_ACTIVE_CAMERA`, `DARK_SCENE`, and `OVEREXPOSED_SCENE`.
  - `autofix.ts`: Iterative minimal-patch `autoFixSceneIR` (floor lift, SAT MTV separation, bottom-up support grounding, quaternion normalization, light/exposure repair, and bounding-sphere camera framing).
  - `demoScene.ts`: Flagship 30-second Killer Demo industrial robotic pedestal (`clean` and `broken` variants).
- **`bary/export` (`src/export/htmlExporter.ts`)**: Zero-CDN single-file interactive HTML exporter featuring real WebGPU Cook-Torrance PBR rendering + Canvas3D software fallback, interactive orbit/zoom/pan, live FPS/verify badge, and collapsible canonical IR code drawer.
- **`bary/mcp` (`src/mcp/server.ts` & `bin/bary-mcp.mjs`)**: Zero-dependency JSON-RPC 2.0 MCP server (NDJSON & `Content-Length` stdio framing) exposing 7 deterministic AI tools (`bary_validate_ir`, `bary_verify_scene`, `bary_autofix_scene`, `bary_diff_ir`, `bary_patch_ir`, `bary_export_html`, `bary_generate_demo_scene`).
