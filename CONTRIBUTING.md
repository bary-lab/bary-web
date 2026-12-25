# Contributing to Bary

Thank you for contributing to **Bary** (`bary-lab/bary`)!

## Development Prerequisites

- **Node.js**: `v24.x` (minimum supported runtime for `bary` is Node `>= 18`, but development & CI target Node 24)
- **Rust**: stable toolchain + `wasm32-unknown-unknown` target:
  ```bash
  rustup target add wasm32-unknown-unknown
  ```

## Quick Start

```bash
npm install
cargo test --workspace       # Run all Rust unit tests in bary-core / bary-wasm
npm test -w bary             # Run TypeScript, WASM, IR, verify-3d, HTML export & MCP tests
npm run build                # Compile bary.wasm + packages/engine + apps/benchmark
npm run dev                  # Launch interactive benchmark & showcase lab
```

## Engineering Invariants

1. **Zero External Dependencies in Rust WASM (`crates/bary-core`, `crates/bary-wasm`)**:
   - Do not add external crates to `crates/bary-core/Cargo.toml` or `crates/bary-wasm/Cargo.toml`.
   - Keep the gzipped `bary.wasm` footprint compact and zero-allocation on hot simulation loops.
2. **Browser + Node Portability in `packages/engine/src/`**:
   - Runtime library files under `packages/engine/src/` must use standard ES2022 + Web APIs (no `node:*` imports in non-test source files).
   - Node-specific stdio/CLI adapters belong in `packages/engine/bin/`.
3. **Cross-Repo `bary.scene.v1` Schema Compatibility**:
   - Never make breaking changes to `bary.scene.v1` fields without coordinating across `bary` and `bary-studio` and bumping the schema version.
   - Maintain deterministic canonical JSON serialization (`serializeSceneIR`) so round-trips remain Git-diff clean.
4. **Verification & Tests Before PR**:
   - Every PR touching IR, `verify-3d`, `bary-mcp`, `export`, or rendering must include deterministic unit tests.
   - Confirm `cargo test --workspace`, `npm test -w bary`, and `npm run build` all pass with zero warnings/errors.

## Commit Style

Use Conventional Commits:
- `feat(...)`: new capability or API
- `fix(...)`: bug fix
- `perf(...)`: measurable CPU/GPU/WASM size improvement
- `docs(...)`: documentation or architecture guides
- `test(...)`: test coverage additions

## Licensing

By contributing to `bary`, you agree that your contributions will be licensed under the repository's [MIT License](./LICENSE).
