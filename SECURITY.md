# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `2.2.x` | Yes |
| `2.1.x` | Security fixes only |
| `< 2.1` | No |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for suspected security vulnerabilities.

Instead, report vulnerabilities privately through GitHub Security Advisories on `bary-lab/bary` or email the maintainers with:
1. Affected package/version (`bary`, `bary-core`, `bary-wasm`, or `bary-mcp`).
2. Minimal reproduction payload (e.g. malformed `.glb`, malicious `bary.scene.v1` JSON, or crafted HTML export input).
3. Impact assessment and suggested remediation, if known.

We aim to acknowledge reports within **48 hours** and provide a fix timeline within **7 days**.

## Security Boundaries & Hardening

- **Rust WASM Parser (`bary-core/src/gltf.rs`)**: All binary `.glb` slice accesses are bounds-checked; malformed headers, truncated chunks, or invalid accessor ranges fail cleanly without panicking or leaking host memory.
- **Untrusted `bary.scene.v1` IR Inputs**: `validateSceneIR` / `parseSceneIR` and `verifySceneIR` reject non-finite numbers (`NaN`/`Infinity`), enforce bounded traversal against cyclic `parentId` graphs, and never execute dynamic code (`eval` / `Function`).
- **Single-File HTML Exporter (`bary/export`)**: All metadata strings are HTML-entity escaped and embedded IR JSON is script-escaped (`<`, `>`, `&`, `\u2028`, `\u2029`) to prevent `</script>` XSS injection when exporting untrusted scene names or tags. Exported HTML contains zero external CDN scripts or network beacons.
- **MCP Server (`bary-mcp`)**: `bary-mcp` operates strictly as a pure in-memory stdio JSON-RPC processor with **no filesystem writes, no shell execution, and no outbound network requests**.
