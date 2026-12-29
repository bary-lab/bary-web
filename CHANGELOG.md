# Changelog

All notable changes to Bary will be documented in this file.

## [2.4.86] - 2026-12-29

### Added — Procedural `Lathe`, `TorusKnot`, `Octahedron`, `Tetrahedron` & `MeshLambertMaterial` / `MeshPhongMaterial` (`0 B` WASM Growth)
- **Procedural Geometry Primitives (`packages/engine/src/geometry/primitives.ts`)**:
  - Added `Geometries.lathe(points, segments, phiStart, phiLength)` (revolved 2D profiles around `+Y` with smooth profile normals & UVs), `Geometries.torusKnot(radius, tube, tubularSegments, radialSegments, p, q)` (analytic Frenet-frame `(p, q)` knots), plus `Geometries.octahedron()` and `Geometries.tetrahedron()` with optional geodesic subdivision (`detail`).
- **`bary/three` Drop-In Parity (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Exported `LatheGeometry`, `TorusKnotGeometry`, `OctahedronGeometry`, `TetrahedronGeometry`, `MeshLambertMaterial`, and `MeshPhongMaterial` (mapping `shininess` to physically-calibrated GGX PBR roughness, **0 B WASM growth**).

## [2.4.85] - 2026-12-29

### Added — Official 85th-Patch Release: Standalone HTML 2-Finger Touch Pinch/Pan & Synchronous PNG Snapshot (`v2.4.81 → v2.4.85` Milestone, `0 B` WASM Growth)
- **Mobile Multi-Touch & Instant PNG Capture (`packages/engine/src/export/htmlExporter.ts`, `ortho-camera.test.ts`)**:
  - Upgraded the zero-CDN `<40 KB` standalone HTML viewer from single-pointer drag to full multi-pointer tracking (`Map`), enabling smooth 2-finger pinch-zoom (both perspective distance and orthographic half-height) and 2-finger camera-basis pan on iOS/Android/touch devices plus clean `pointercancel` cleanup.
  - Added synchronous post-render PNG screenshot capture (`PNG` toolbar button & hotkey `S`) triggered right after `dev.queue.submit()` (WebGPU) and `ctx.fill()` (Canvas3D fallback) so WebGPU canvases never export blank frames — achieving 1:1 parity with native `bary v2.5.85` (`0` CDN, **0 B WASM growth**).
- **Cumulative `v2.4.81 → v2.4.85` Official 85th-Patch Release Highlights**:
  - **`BarySceneIR` Inline Normal/Tangent Synthesis & `BufferGeometry` Bounds Fix (`v2.4.81`)**: Area-weighted normal synthesis for `meshInline` omitting `normals`, unit orthonormal tangents (`dot(N,T)=0`), OOB index filtering, and `applyMatrix4()` `boundingSphere` invalidation.
  - **`bary/three` Math & Coordinate Parity (`v2.4.82`)**: `MathUtils`, `Spherical`, `Cylindrical`, `Vector3.setFromSpherical*`/`setFromCylindrical*`, and unlit `MeshBasicMaterial.map`.
  - **`Color(r,g,b)`/CSS/HSL, Full `Vector2` Algebra & `TextureLoader` (`v2.4.83`)**: Fixed 3-arg `Color(r,g,b)`, added `#rgb`/`rgb()`/named CSS colors, HSL ops, full `Vector2` methods, and `TextureLoader`.
  - **`EventDispatcher`, `Box2`, `Line3`, `Triangle` & `Ray.intersectTriangle()` (`v2.4.84`)**: Wired `EventDispatcher` (`'change'`) on `THREE.OrbitControls`, added `Box2`, `Line3`, `Triangle`, Möller–Trumbore `Ray.intersectTriangle()`, and fixed `BufferGeometry.setAttribute('position')` `boundingSphere` invalidation.

## [2.4.84] - 2026-12-29

### Fixed & Added — `bary/three` `EventDispatcher` (`OrbitControls` `'change'`), `Box2`, `Line3`, `Triangle` & Möller–Trumbore `Ray.intersectTriangle()` (`0 B` WASM Growth)
- **Event System & Camera Controls (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Added Three.js-compatible `EventDispatcher` (`addEventListener`, `hasEventListener`, `removeEventListener`, `dispatchEvent`) and extended `THREE.OrbitControls` from it so `controls.addEventListener('change', fn)` fires cleanly on camera pose updates for on-demand rendering and CAD HUDs.
- **2D/3D Computational Geometry Primitives**:
  - Added `Box2`, `Line3`, `Triangle` (`getArea`, `getMidpoint`, `getNormal`, `getBarycoord`, `containsPoint`, `closestPointToPoint`), and exact Möller–Trumbore `Ray.intersectTriangle(a, b, c, backfaceCulling, target)` with optional backface culling.
- **Cached Bounds Fix**:
  - Fixed `BufferGeometry.setAttribute('position', ...)` leaving a stale `boundingSphere` cached after dynamic vertex updates (**0 B WASM growth**).

## [2.4.83] - 2026-12-29

### Fixed & Added — `bary/three` `Color(r,g,b)`/HSL/CSS Parsing, Full `Vector2` Math & `TextureLoader` (`0 B` WASM Growth)
- **`THREE.Color` Drop-In Fix (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Fixed `new THREE.Color(r, g, b)` 3-argument constructor (previously misinterpreted `r` as a packed hex integer), added 3-char `#rgb` shorthand, `rgb(...)` / named CSS colors, `setHSL()` / `getHSL()` / `offsetHSL()`, `setHex()`, `getHexString()`, `getStyle()`, `add()`, `multiply()`, `multiplyScalar()`, and `equals()`.
- **`THREE.Vector2` & `THREE.TextureLoader`**:
  - Completed `Vector2` algebra (`add`, `sub`, `multiply`, `multiplyScalar`, `divideScalar`, `dot`, `cross`, `length`, `lengthSq`, `distanceTo`, `distanceToSquared`, `normalize`, `negate`, `lerp`, `equals`, `setScalar`, `fromArray`, `toArray`).
  - Added drop-in `TextureLoader` (`load()`, `loadAsync()`, `setPath()`, `setCrossOrigin()`) populating `THREE.Texture` with automatic `needsUpdate = true` refresh (**0 B WASM growth**).

## [2.4.82] - 2026-12-29

### Added — `bary/three` `MathUtils`, `Spherical`, `Cylindrical` & `MeshBasicMaterial.map` (`0 B` WASM Growth)
- **Three.js Math & Coordinate Utilities (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Added `MathUtils` (`DEG2RAD`, `RAD2DEG`, `clamp`, `euclideanModulo`, `mapLinear`, `inverseLerp`, `lerp`, `damp`, `pingpong`, `smoothstep`, `smootherstep`, `randInt`, `randFloat`, `randFloatSpread`, `seededRandom`, `degToRad`, `radToDeg`, `isPowerOfTwo`, `ceilPowerOfTwo`, `floorPowerOfTwo`, `generateUUID`).
  - Added `Spherical` and `Cylindrical` coordinate classes plus `Vector3.setFromSpherical()`, `setFromSphericalCoords()`, `setFromCylindrical()`, and `setFromCylindricalCoords()`.
- **Unlit Textured Billboards (`MeshBasicMaterial`)**:
  - Wired `map` texture parameter on `MeshBasicMaterial` so unlit signage, HUD planes, and decals render their attached `Texture`/`DataTexture`/`CanvasTexture` directly (**0 B WASM growth**).

## [2.4.81] - 2026-12-29

### Fixed — `BarySceneIR` `meshInline` Missing-Normal Synthesis, Orthonormal Tangents & `BufferGeometry` Stale `boundingSphere` (`0 B` WASM Growth)
- **Inline Mesh Normal & Tangent Frame Fix (`packages/engine/src/ir/bridge.ts`, `vertex-colors.test.ts`)**:
  - Fixed `buildGeometryFromIR()` hardcoding `[0, 1, 0]` normals whenever `meshInline` omits `params.normals` — now computes area-weighted vertex normals from triangle geometry, filters out-of-bounds indices safely, and generates unit orthonormal tangents perpendicular to every vertex normal (fixing degenerate TBN frames on `±X`-facing surfaces).
- **`bary/three` `BufferGeometry.applyMatrix4()` Fix (`packages/engine/src/compat/three.ts`)**:
  - Invalidated `this.boundingSphere = null` alongside `this.boundingBox = null` on `applyMatrix4()` so cached bounding spheres never go stale after `translate()`, `rotate*()`, `scale()`, or `center()` (**0 B WASM growth**).

## [2.4.80] - 2026-12-29

### Fixed & Added — Official 80th-Patch Release: Standalone HTML Camera-Basis Top-Down Pan & CAD ViewCube Hotkeys (`v2.4.76 → v2.4.80` Milestone, `0 B` WASM Growth)
- **Standalone `<40 KB` HTML Viewer Camera Ergonomics (`packages/engine/src/export/htmlExporter.ts`, `ortho-camera.test.ts`)**:
  - Fixed top-down pan bug in the offline single-file HTML viewer where vertical Shift/Right-drag pan moved world `+Y` instead of the camera's true screen-up axis (`[-sin(pt)*sin(yw), cos(pt), -sin(pt)*cos(yw)]`), enabling smooth XZ floor-plane panning from Top view.
  - Added standard CAD ViewCube keyboard hotkeys (`1` Front, `2` Right, `3` Top, `0` Isometric, `P` Persp/Ortho, `T` Tone Mapper, `O` Auto-Orbit, `R` Reset, `Space` Play/Pause), achieving 1:1 parity with native `bary v2.5.80` HTML export while staying well under `40 KB` raw (`0` CDN, **0 B WASM growth**).
- **Cumulative `v2.4.76 → v2.4.80` Official 80th-Patch Release Highlights**:
  - **Three.js Spatial Math & CI MCP Gate (`v2.4.76`)**: Added `Sphere`, `Plane`, `Ray`, WebGPU `[0, 1]` `Frustum`, real `Raycaster.ray`, real camera projection/inverse matrices, and fixed CI MCP stdio smoke check for 8 tools + `resources/list`.
  - **Procedural Primitives & Static Batching (`v2.4.77`)**: Added `Geometries.capsule()`, `cone()`, `circle()`, `ring()`, `mergeGeometries()` (with `COLOR_0` preservation), plus `CapsuleGeometry`, `CircleGeometry`, `RingGeometry`, and `BufferGeometry.computeBoundingSphere()` in `bary/three`.
  - **CAD `OrbitControls` & `THREE.OrbitControls` (`v2.4.78`)**: Added CAD `zoomToCursor` in perspective & orthographic modes, keyboard navigation (`listenToKeyEvents`/`stopListenToKeyEvents`), `getPolarAngle()`/`getAzimuthalAngle()`/`getDistance()`, `enableDamping`/`dampingFactor`, and drop-in `THREE.OrbitControls`.
  - **Procedural/Canvas Textures & `THREE.Texture` PBR Maps (`v2.4.79`)**: Added `TextureManager.createTextureFromData()` & `createTextureFromSource()` plus `Texture`, `DataTexture`, `CanvasTexture`, and full 5-slot PBR texture wiring (`map`, `normalMap`, `roughnessMap`, `metalnessMap`, `aoMap`, `emissiveMap`) with automatic G/B ORM channel packing & live `texture.needsUpdate` sync in `bary/three`.

## [2.4.79] - 2026-12-29

### Added — `TextureManager` Procedural/Canvas Uploads & `bary/three` `Texture`/`DataTexture`/`CanvasTexture` PBR Maps (`0 B` WASM Growth)
- **Procedural & Live-Canvas GPU Texture Uploads (`packages/engine/src/renderer/textures.ts`)**:
  - Added `TextureManager.createTextureFromData(data, width, height, srgbOrSemantic)` (supporting RGBA8 and automatic 3-channel RGB8 -> RGBA8 expansion with full GPU mipmap chain generation) and `TextureManager.createTextureFromSource(source, srgbOrSemantic)` for `HTMLCanvasElement`, `OffscreenCanvas`, `ImageBitmap`, `HTMLImageElement`, and `ImageData`.
- **`bary/three` PBR Texture Maps (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Added `Texture`, `DataTexture`, and `CanvasTexture` classes plus full PBR texture-slot wiring (`map`, `normalMap`, `roughnessMap`, `metalnessMap`, `aoMap`, `aoMapIntensity`, `emissiveMap`) on `MeshStandardMaterial` & `MeshPhysicalMaterial`, including automatic G/B channel packing when separate `roughnessMap` + `metalnessMap` buffers are supplied and strict sRGB/linear semantic uploads (**0 B WASM growth**).

## [2.4.78] - 2026-12-29

### Added — `OrbitControls` CAD Zoom-to-Cursor, Keyboard Navigation, Inspection Getters & `bary/three` `OrbitControls` Adapter (`0 B` WASM Growth)
- **`OrbitControls` Ergonomics & Three.js Parity (`packages/engine/src/controls/orbit.ts`, `orbit-controls.test.ts`)**:
  - Added CAD-grade `zoomToCursor` wheel zooming (keeping the 3D point beneath the pointer locked in screen space in both perspective & orthographic modes with zero drift at distance limits).
  - Added keyboard navigation (`listenToKeyEvents(target)` / `stopListenToKeyEvents()`, `keyPanSpeed`, arrow-key camera-basis panning and `+/-` zooming, auto-cleaned on `dispose()`).
  - Added standard Three.js inspection getters (`getPolarAngle()`, `getAzimuthalAngle()`, `getDistance()`) plus `enableDamping` and `dampingFactor` properties.
- **`bary/three` `OrbitControls` (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Added drop-in `OrbitControls` in `bary/three` accepting `THREE.PerspectiveCamera` and `THREE.OrthographicCamera` directly (`target: Vector3`, `update()`, `saveState()`, `reset()`, `setViewPreset()`, `flyTo()`, `zoomToCursor`, `listenToKeyEvents()`, `dispose()`) (**0 B WASM growth**).

## [2.4.77] - 2026-12-29

### Added — `Geometries.capsule`/`cone`/`circle`/`ring`, `mergeGeometries()` & `bary/three` `CapsuleGeometry`/`CircleGeometry`/`RingGeometry`/`computeBoundingSphere()` (`0 B` WASM Growth)
- **Procedural Primitives & Static Batching (`packages/engine/src/{geometry/primitives.ts,compat/three.ts,index.ts}`, `compat-three.test.ts`)**:
  - Added watertight `Geometries.capsule()`, `Geometries.cone()`, `Geometries.circle()`, `Geometries.ring()`, and `mergeGeometries()` (preserving & white-padding optional `COLOR_0` per-vertex colors across merged meshes for single-draw-call static batching).
  - Added `CapsuleGeometry`, `CircleGeometry`, `RingGeometry`, and `BufferGeometry.boundingSphere` / `computeBoundingSphere()` in `bary/three` (**0 B WASM growth**).

## [2.4.76] - 2026-12-29

### Fixed & Added — `bary/three` `Sphere`, `Plane`, `Ray`, `Frustum` & Real `Raycaster.ray` + CI MCP Smoke Gate Fix (`0 B` WASM Growth)
- **Three.js Spatial Math Primitives (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Added `Sphere`, `Plane`, `Ray` (`at`, `intersectPlane`, `intersectSphere`, `intersectBox`, `distanceToPoint`), and WebGPU `[0, 1]` `Frustum` (`setFromProjectionMatrix`, `containsPoint`, `intersectsSphere`, `intersectsBox`), plus `Box3.getBoundingSphere()`, `clampPoint()`, `distanceToPoint()`, and `intersectsSphere()`.
  - Upgraded `Raycaster.ray` from a plain `{ origin, direction }` literal to a full `Ray` instance so Three.js ground-plane drag picking (`raycaster.ray.intersectPlane(...)`) works drop-in, and implemented real `projectionMatrix`, `projectionMatrixInverse`, `matrixWorldInverse`, and `updateProjectionMatrix()` on `PerspectiveCamera` & `OrthographicCamera` (**0 B WASM growth**).
- **CI MCP Smoke Test Fix (`.github/workflows/ci.yml`)**:
  - Updated the hardcoded `tools.length !== 7` assertion in CI to validate `>= 8` tools including `bary_inspect_scene` and added a `resources/list` JSON-RPC stdio smoke check.

## [2.4.75] - 2026-12-29

### Added — Official 75th-Patch Release: Zero-Stride Subsurface Scattering in `<40 KB` Standalone HTML Viewer (`v2.4.71 → v2.4.75` Milestone, `0 B` WASM Growth)
- **Standalone Interactive HTML Viewer Subsurface Scattering (`packages/engine/src/export/htmlExporter.ts`, `cross-repo-interop.test.ts`)**:
  - Packed MFP-weighted Principled Subsurface Scattering (`subsurface`, `subsurfaceColor`, `subsurfaceRadius`) into the unused negative-`w` half of `@location(7) vol` with **0 extra vertex bytes** (preserving the 120 B vertex stride and `< 40 KB` offline zero-CDN HTML budget).
  - Added `evalSss()` wrap-diffuse + view-dependent backlit translucency across directional and local lights plus back-hemisphere IBL scatter in the embedded WebGPU WGSL shader, achieving 1:1 parity with native `bary v2.5.75` HTML export (**0 B WASM growth**).
- **Cumulative `v2.4.71 → v2.4.75` Official 75th-Patch Release Highlights**:
  - **MCP `bary_inspect_scene`, `resources/list` + `resources/read` & Multi-Header `Content-Length` Framing Fix (`v2.4.71`)**: Compact scene manifest tool, `bary://server/info` & `bary://schema/ir-v1` resources, and LSP/MCP multi-header framing fix.
  - **Real-Time WebGPU Subsurface Scattering (`v2.4.72`)**: MFP-weighted wrap-diffuse + backlit translucency across HDR PMREM & Direct-SDR WebGPU pipelines (`MaterialTable` `176 B`) and `BarySceneIR v1`.
  - **glTF 2.0 `normalTexture.scale` & Subsurface `.glb` Import + Hierarchical `GLBInstance.setNodeVisible` + `bary/three` SSS Parity (`v2.4.73`)**: Zero-WASM `extractGlbMaterialExtras()`, recursive multi-primitive node visibility/material restoration, and `MeshStandardMaterial.normalScale` / `MeshPhysicalMaterial.subsurface`.
  - **`verify-3d` & `autoFixSceneIR` Dangling Texture / Orphan Animation Repair & Physical HDRI Dome Awareness (`v2.4.74`)**: Catches & repairs `DANGLING_TEXTURE` and `DANGLING_ANIMATION_NODE`, and honors physical HDRI domes without false `DARK_SCENE` errors.

## [2.4.74] - 2026-12-29

### Fixed & Added — `verify-3d` / `autoFixSceneIR` Dangling Texture & Orphan Animation Repair + Physical HDRI Dome Lighting Awareness (`0 B` WASM Growth)
- **Deterministic Scene Audit & Repair Hardening (`packages/engine/src/verify/{verify3d,autofix}.ts`, `ir-verify-mcp.test.ts`)**:
  - Added `DANGLING_TEXTURE` detection (across all 5 PBR texture slots with exact `remove` JSON patch ops) and automatic repair in `autoFixSceneIR()`, preventing broken material texture references from silently slipping past `verify-3d` into `parseSceneIR()` failures.
  - Added `DANGLING_ANIMATION_NODE` detection and automatic orphan channel / empty clip pruning in `autoFixSceneIR()`.
  - Fixed false-positive `DARK_SCENE` errors on zero-light scenes illuminated by physical HDRI domes (`studio_softbox_dome`, `night_city_glow`, or explicit `.hdr`/`.exr`/URL maps with `ambientIntensity >= 0.15`), achieving 1:1 parity with native `bary` `ai_audit_scene` (**0 B WASM growth**).

## [2.4.73] - 2026-12-29

### Fixed & Added — glTF 2.0 `normalTexture.scale` & Subsurface `.glb` Import, Hierarchical `GLBInstance.setNodeVisible` & `bary/three` SSS/NormalScale Parity (`0 B` WASM Growth)
- **glTF 2.0 `.glb` Material & Hierarchy Fidelity (`packages/engine/src/scene/gltf.ts`, `glb-ergonomics.test.ts`)**:
  - Fixed a real glTF 2.0 fidelity bug where `materials[i].normalTexture.scale` was dropped during `loadGLBAssetIntoScene()` instead of forwarding `normalScale` to `MaterialTable`.
  - Added zero-WASM `extractGlbMaterialExtras()` parsing `normalTexture.scale`, `KHR_materials_subsurface`, and `extras.bary` / `extras` subsurface properties (`subsurface`, `subsurfaceColor`, `subsurfaceRadius`) directly from `.glb` JSON chunks into WebGPU PBR materials.
  - Added `GLBInstance.setNodeVisible(name, visible, recursive?)` and `GLBInstance.restoreNodeMaterial(name, recursive?)` so hiding or restoring multi-primitive nodes and parent groups reliably updates all owned and descendant mesh primitives.
- **`bary/three` Parity & Version Constant Sync (`packages/engine/src/{compat/three.ts,index.ts,mcp/server.ts}`, `compat-three.test.ts`)**:
  - Added `normalScale` (`Vector2`, Three.js-compatible) on `MeshStandardMaterial` and `subsurface`, `subsurfaceColor`, and `subsurfaceRadius` on `MeshPhysicalMaterial` (with `toBaryDescriptor()`, `copy()`, and `clone()`).
  - Synced stale `BARY_VERSION` (`2.4.68 -> 2.4.73`) and `BARY_MCP_SERVER_VERSION` (`2.4.73`) (**0 B WASM growth**).

## [2.4.72] - 2026-12-29

### Added — Real-Time WebGPU Subsurface Scattering (`subsurface`, `subsurfaceColor`, `subsurfaceRadius`) & `BarySceneIR v1` Parity (`0 B` WASM Growth)
- **Principled Subsurface Scattering Across HDR & Direct-SDR WebGPU Shaders (`packages/engine/src/{scene/material.ts,renderer/shaders.ts,ir/schema.ts,ir/bridge.ts}`, `khr-materials.test.ts`)**:
  - Extended `MaterialTable` (`MATERIAL_FLOATS = 44`, `176 B` 16-byte WGSL-aligned `MaterialGPU`) with MFP-weighted `sssParams` (`subsurface`, `subsurfaceColor`, `subsurfaceRadius`) and live `update()` / getter APIs.
  - Added energy-conserving wrap-diffuse + view-dependent backlit translucency (`evaluateSubsurface`) across directional, point, and spot lights plus back-hemisphere IBL scatter in both HDR PMREM and Direct-SDR pipelines, matching native `bary v2.5.71` 1:1.
  - Wired `subsurface`, `subsurfaceColor`, and `subsurfaceRadius` validation and lossless round-trip into `BarySceneIR v1` (**0 B WASM growth**).

## [2.4.71] - 2026-12-29

### Fixed & Added — MCP `bary_inspect_scene` Tool, `resources/list` + `resources/read` & Multi-Header `Content-Length` Framing Fix (`0 B` WASM Growth)
- **MCP Server Ergonomics & Protocol Hardening (`packages/engine/src/mcp/{server,index}.ts`, `ir-verify-mcp.test.ts`)**:
  - Fixed a real framing bug in `McpStreamFramingParser` where LSP/MCP clients sending `Content-Type: ...` before `Content-Length: N\r\n\r\n` failed header detection and fell through to line splitting.
  - Added MCP `resources/list` and `resources/read` (`bary://server/info`, `bary://schema/ir-v1`) alongside the new `bary_inspect_scene` tool returning compact counts, world bounds, active camera, physical light units, and texture-binding summaries for LLM agents (**0 B WASM growth**).

## [2.4.70] - 2026-12-29

### Added — Official 70th-Patch Release: `BarySceneIR v1` Embedded PBR Textures & `normalScale` Wire Parity (`v2.4.66 → v2.4.70` Milestone, `0 B` WASM Growth)
- **`BarySceneIR v1` Embedded `IRTexture` & Material Map Bindings (`packages/engine/src/ir/{schema,bridge,index}.ts`, `ir-fog.test.ts`)**:
  - Added `IRTexture` (`{ id, name, width, height, srgb, dataUri }`), optional `textures?: IRTexture[]` on `BarySceneIR`, and `albedoTextureId`, `normalTextureId`, `metallicRoughnessTextureId`, `emissiveTextureId`, `anisotropyTextureId`, and `normalScale` on `IRMaterial`, matching native `bary` `BaryTexture` & `BaryMaterial` 1:1 on the wire.
  - Added strict validation in `validateSceneIR()` (`INVALID_TEXTURES`, `INVALID_TEXTURE_DIMENSIONS`, `INVALID_DATA_URI`, `INVALID_NORMAL_SCALE`, `MISSING_TEXTURE_REF`), lossless preservation across `importSceneIR` / `exportSceneIR({ binding })` + `uploadIRTextures` hook, and ID-addressed semantic `diffSceneIR()` / `applySceneIRPatch()` support for `textures` (**0 B WASM growth**).
- **Cumulative `v2.4.66 → v2.4.70` Official 70th-Patch Release Highlights**:
  - **Triangle-Accurate `bary/three` Möller–Trumbore `Raycaster` (`v2.4.66`)**: Replaced coarse OBB picking with OBB quick-reject + exact triangle intersection, `FrontSide`/`BackSide`/`DoubleSide` culling, `face`, `faceIndex`, and barycentric `uv`.
  - **`bary/three` `Object3D.attach()`, `clone()`/`copy()`, Traversal & Local-Axis Transforms (`v2.4.67`)**: World-preserving reparenting, `removeFromParent()`, `clear()`, `traverseVisible()`, `traverseAncestors()`, `getObjectByProperty()`, subclass-preserving `clone()`, and `rotateX/Y/Z`/`translateX/Y/Z`.
  - **Pixel-Accurate `ALPHA_MASK` Cutout Shadows Across Static & Skinned WebGPU Batches (`v2.4.68`)**: Dedicated `SHADOW_STATIC_MASK_WGSL` & `SHADOW_SKINNED_MASK_WGSL` pipelines across CSM & spot shadows while keeping opaque meshes on zero-fragment early-Z depth paths.
  - **Live `Group` Transform Flushing, Hierarchical Visibility, O(1) Reparenting & Material `clone()` (`v2.4.69`)**: Fixed frozen `Group`/`Object3D` pivots on frame 2+, propagated parent `visible` state, eliminated destroy/respawn churn on `add`/`attach`, and added `Material.clone()`/`copy()`.

## [2.4.69] - 2026-12-29

### Fixed & Added — `bary/three` Live `Group` Transform Flushing, Hierarchical Visibility, Live Reparenting, `scene.remove()` Sync & Material `clone()`/`copy()` (`0 B` WASM Growth)
- **Complete Dynamic Scene-Graph Sync in `WebGPURenderer.render()` (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Fixed a real runtime bug where animating `Group` / plain `Object3D` pivot transforms (`position`, `rotation`, `scale`) on frame 2+ never flushed into Rust WASM SoA memory (`syncedGroups` now flushes directly alongside meshes/instances).
  - Propagated hierarchical `visible` state from parent `Group` nodes to descendant `Mesh` and `InstancedMesh` entities (`effVis = parentVisible && node.visible`), synced live reparenting (`Object3D.add` / `attach` -> `EntityHandle.setParent`), and automatically hid detached nodes after `remove()` / `removeFromParent()` / `clear()` while seamlessly restoring them if re-added later.
  - Added full `copy()` and subclass-preserving `clone()` on `MeshStandardMaterial`, `MeshPhysicalMaterial`, and `MeshBasicMaterial` (**0 B WASM growth**).

## [2.4.68] - 2026-12-28

### Fixed — Pixel-Accurate `ALPHA_MASK` Cutout Shadows Across Static & Skinned WebGPU Batches (`0 B` WASM Growth)
- **Two-Tier Cutout Shadow Pipelines (`packages/engine/src/renderer/{shaders,pipeline}.ts`, `pcss-shadows.test.ts`)**:
  - Added dedicated `SHADOW_STATIC_MASK_WGSL` and `SHADOW_SKINNED_MASK_WGSL` (`vs_shadow_mask` / `fs_shadow_mask` with strict WebGPU uniform-control-flow `textureSample(baseColorTex)` + vertex `COLOR_0.a` + `baseColor.a` alpha cutoff discard) for `ALPHA_MASK` batches across both the 2-cascade directional shadow atlas and perspective spot-light shadow pass.
  - Preserved zero-fragment hardware early-Z depth-only shadow pipelines for `ALPHA_OPAQUE` batches, bringing `bary-web` cutout shadows to 1:1 parity with native `bary v2.5.66` (**0 B WASM growth**).

## [2.4.67] - 2026-12-28

### Added — `bary/three` `Object3D` World-Preserving `attach()`, `clone()`/`copy()`, Traversal & Local-Axis Transform Helpers (`0 B` WASM Growth)
- **Scene-Graph Manipulation Parity (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Added `Object3D.attach()` (reparenting while preserving exact world-space TRS), `removeFromParent()`, `clear()`, `traverseVisible()`, `traverseAncestors()`, `getObjectByProperty()`, `copy()`, and subclass-preserving `clone()` on `Object3D`, `Group`, and `Mesh`.
  - Added local-axis transform helpers `rotateOnAxis()`, `rotateX/Y/Z()`, `translateOnAxis()`, and `translateX/Y/Z()` (**0 B WASM growth**).

## [2.4.66] - 2026-12-28

### Improved — `bary/three` Exact Triangle-Accurate Möller–Trumbore `Raycaster` with `face`, `faceIndex`, `uv` & Side Culling (`0 B` WASM Growth)
- **Triangle-Accurate Ray Picking (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Upgraded `THREE.Raycaster` from coarse OBB bounding-box intersection to OBB quick-reject + exact Möller–Trumbore ray-triangle intersection across both `Mesh` and `InstancedMesh` (eliminating false bounding-box hits through concave voids such as `TorusGeometry` center holes).
  - Honored `material.side` (`FrontSide`, `BackSide`, `DoubleSide`) culling and returned exact Three.js-compatible `face: { a, b, c, normal, materialIndex }`, `faceIndex`, and barycentric interpolated `uv: Vector2` (**0 B WASM growth**).

## [2.4.65] - 2026-12-28

### Added — Official 65th-Patch Release: `BarySceneIR v1` Physical Light Units Parity (`v2.4.61 → v2.4.65` Milestone)
- **`BarySceneIR v1` Physical Photometric/Radiometric Light Units (`packages/engine/src/ir/{schema,bridge,index}.ts`, `verify/{verify3d,autofix}.ts`, `export/htmlExporter.ts`, `ir-fog.test.ts`)**:
  - Added validated optional `unit?: 'legacy' | 'watts' | 'candela' | 'lux'` (`IRLightUnit`) on `IRLight` and exported `irLightEffectiveRadiometricIntensity()`, matching native `bary` `Light::effective_radiometric_intensity()` 1:1 across all 5 light kinds (`directional`, `point`, `spot`, `rectArea`, `diskArea`).
  - Converted physical Blender Watts & glTF `KHR_lights_punctual` Candela/Lux intensities into true radiometric values during `importSceneIR()`, preserved original `(unit, intensity)` losslessly on untouched `exportSceneIR({ binding })` round-trips, fixed false `OVEREXPOSED_SCENE` flags in `verifySceneIR()` / unit-preserving proportional scaling in `autoFixSceneIR()`, and honored `light.unit` inside the `< 40 KB` zero-CDN standalone HTML exporter (**0 B WASM growth**).
- **Cumulative `v2.4.61 → v2.4.65` Official 65th-Patch Release Highlights**:
  - **`bary/three` `Object3D` World Transforms, `lookAt()`, `Clock`, `lerp`/`slerp` (`v2.4.61`)**: Added parent-compensated world-space helpers, camera `-Z` `getWorldDirection()`, `Clock`, and vector/color/quaternion interpolation.
  - **`bary/three` `BufferAttribute`, Procedural `BufferGeometry` & `ConeGeometry` (`v2.4.62`)**: Exported `BufferAttribute` typed subclasses, zero-arg custom `BufferGeometry` with `setAttribute`/`setIndex`/area-weighted `computeVertexNormals`/`applyMatrix4` (with cofactor normal matrix & negative-det winding flip), and `ConeGeometry`.
  - **`verify-3d` Orthographic/Lens-Shift Frustum, Ortho `autoFixSceneIR` & Nishita Sun Audit (`v2.4.63`)**: Fixed false `OUT_OF_FRUSTUM` on CAD orthographic/tilt-shift cameras, fixed orthographic `frameCameraToScene()` resizing `orthoHalfHeight`, and evaluated `computeNishitaSunLight()` inside `verifySceneIR()`.
  - **Analytical Exponential Height Fog & Nishita Auto-Sun in Zero-CDN Standalone HTML (`v2.4.64`)**: Brought closed-form exponential height fog and Nishita directional sun transmittance into both WebGPU WGSL & Canvas2D fallback paths inside the `< 40 KB` offline HTML exporter.

## [2.4.64] - 2026-12-28

### Added — Analytical Exponential Height Fog & Nishita Physical Auto-Sun in Zero-CDN `< 40 KB` Standalone HTML Exporter (`0 B` WASM Growth)
- **Standalone HTML Viewer Atmosphere Parity (`packages/engine/src/export/htmlExporter.ts`, `tonemap-ir-html.test.ts`)**:
  - Added closed-form analytical exponential height fog (`fogDensity`, `fogHeightFalloff`, `fogColor`) across both the embedded WebGPU WGSL shader (`u.fog`) and the Canvas2D fallback path.
  - Synthesized physical Nishita directional sun direction & air-mass golden-hour transmittance when exporting `nishita_physical` / `sunElevationDeg` / `sunAzimuthDeg` scenes with zero explicit directional lights, keeping `demo:30s` standalone HTML strictly `< 40 KB` raw with `0` CDN URLs (**0 B WASM growth**).

## [2.4.63] - 2026-12-28

### Fixed — `verify-3d` Orthographic/Lens-Shift Frustum Audit, Orthographic `autoFixSceneIR` Reframing & Nishita Auto-Sun Lighting Parity (`0 B` WASM Growth)
- **Fixed False `OUT_OF_FRUSTUM` on CAD Orthographic & Tilt-Shift Cameras (`packages/engine/src/verify/verify3d.ts`, `autofix.ts`, `ir-verify-mcp.test.ts`)**:
  - Updated `checkCameraFraming()` to build `mat4OrthoWebGPU` for `projection: 'orthographic'` cameras and apply `applyCameraLensShift(proj, shiftX, shiftY, aspect)` matching the GPU renderer 1:1.
  - Fixed `autoFixSceneIR` `frameCameraToScene()` to resize `orthoHalfHeight` (and reset stale shift) when reframing orthographic cameras instead of endlessly pushing camera position back.
- **Fixed False `DARK_SCENE` on Sunlit Nishita Physical Sky Scenes (`packages/engine/src/verify/verify3d.ts`)**:
  - Evaluated `computeNishitaSunLight()` inside the lighting audit when `hdriPreset === 'nishita_physical'` (or `sunElevationDeg`/`sunAzimuthDeg` is set) with zero explicit lights, passing sunlit scenes cleanly while still flagging below-horizon night scenes (**0 B WASM growth**).

## [2.4.62] - 2026-12-28

### Added — `bary/three` `BufferAttribute`, Custom Procedural `BufferGeometry` Transforms & `ConeGeometry` (`0 B` WASM Growth)
- **Custom Geometry Authoring (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Exported `BufferAttribute`, `Float32BufferAttribute`, `Uint16BufferAttribute`, and `Uint32BufferAttribute`, and upgraded `new THREE.BufferGeometry()` to support zero-arg construction, `setAttribute('position'|'normal'|'uv'|'uv1'|'color')`, `getAttribute()`, `setIndex()`, and area-weighted `computeVertexNormals()`.
  - Added geometry baking transforms (`applyMatrix4` with cofactor normal matrix and negative-determinant winding flip, `translate`, `rotateX/Y/Z`, `scale`, `center`, `clone`) and `ConeGeometry` (**0 B WASM growth**).

## [2.4.61] - 2026-12-28

### Added — `bary/three` `Object3D` World-Space Transform Helpers, `lookAt()`, `Clock`, & `lerp()`/`slerp()` (`0 B` WASM Growth)
- **`Object3D` World Transform & Aiming Parity (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Added `Object3D.{getWorldPosition, getWorldQuaternion, getWorldScale, getWorldDirection, localToWorld, worldToLocal, lookAt, up, userData}` with parent-compensated world transforms and `-Z` `getWorldDirection` overrides on `PerspectiveCamera` & `OrthographicCamera`.
- **Standard Three.js Utilities (`packages/engine/src/compat/three.ts`)**:
  - Exported `Clock` (`autoStart`, `start()`, `stop()`, `getDelta()`, `getElapsedTime()`) alongside `Vector3.lerp()`, `Color.lerp()`, and `Quaternion.slerp()` (**0 B WASM growth**).

## [2.4.60] - 2026-12-28

### Added — Official 60th-Patch Release: `BarySceneIR v1` Camera Thin-Lens DoF Parity (`v2.4.56 → v2.4.60` Milestone)
- **`BarySceneIR v1` Camera Thin-Lens Depth-of-Field Interop (`packages/engine/src/ir/{schema,bridge}.ts`, `ir-fog.test.ts`)**:
  - Added validated optional `dofFocusDistance` (`> 0` meters) and `dofFStop` (`[0.5, 64]` photography / OpenUSD f-stop) fields on `IRCamera`, syncing bidirectionally with `WebGPURenderer.{dofEnabled, dofFocusDistance, dofAperture}` during `importSceneIR` / `exportSceneIR`, auto-deriving focus distance from `|target - position|` when omitted, and resetting stale DoF on pinhole imports (**0 B WASM growth**, 1:1 cross-repo parity with `bary v2.5.60`).
- **Cumulative `v2.4.56 → v2.4.60` Official 60th-Patch Release Highlights**:
  - **Physical Nishita Atmospheric Auto-Sun & Air-Mass Transmittance Parity (`v2.4.56`)**: Exported `computeNishitaSunLight()` (exact Kasten–Young + Rayleigh/Mie/Ozone RGB transmittance matching native `bary` 1:1), added `scene.setNishitaSun()`, and fixed Nishita `BarySceneIR v1` auto-sun injection.
  - **`bary/three` `AnimationAction` & `AnimationMixer` Full Playback Parity (`v2.4.57`)**: Exported `LoopOnce`/`LoopRepeat`/`LoopPingPong`, `setLoop()`, `clampWhenFinished`, `paused`, `time`, `setDuration()`, `fadeIn()`, `mixer.setTime()`, and `'finished'`/`'loop'` event listeners.
  - **`MeshPhysicalMaterial` sRGB→Linear Parity & Parented Camera World-Pose Fix (`v2.4.58`)**: Fixed gamma washout on `sheenColor`/`specularColor`/`attenuationColor` and fixed world-space pose propagation for parented cameras across `WebGPURenderer.render()` and `Raycaster.setFromCamera()`.
  - **`OrbitControls` Angular Limits, Interaction Toggles, `saveState()`/`reset()` & Demand-Driven `onChange` (`v2.4.59`)**: Added `minPolarAngle`/`maxPolarAngle` (floor-lock), `minAzimuthAngle`/`maxAzimuthAngle` (with bounded `flyTo()` arc clamping), `enabled`/`enableRotate`/`enableZoom`/`enablePan`, `saveState()`/`reset()`, and change-filtered `onChange`.

## [2.4.59] - 2026-12-28

### Added — `OrbitControls` Polar/Azimuth Angle Limits, Interaction Toggles, `saveState()`/`reset()` & Demand-Driven `onChange` (`0 B` WASM Growth)
- **Production Viewer Constraints & State Control (`packages/engine/src/controls/orbit.ts`, `orbit-controls.test.ts`)**:
  - Added configurable `minPolarAngle`, `maxPolarAngle` (floor-lock), `minAzimuthAngle`, and `maxAzimuthAngle` enforced consistently across construction, pointer drag, `setOrbit()`, `syncFromCamera()`, `autoRotate`, and bounded `flyTo()` flights (automatically avoiding wrap-around outside finite azimuth arcs).
  - Added `enabled`, `enableRotate`, `enableZoom` (preserving native page scroll when disabled), and `enablePan` toggles, `saveState()` / `reset(durationSec = 0)`, and change-filtered `onChange` callback for demand-driven rendering (**0 B WASM growth**).

## [2.4.58] - 2026-12-28

### Fixed — `MeshPhysicalMaterial` sRGB→Linear Color-Space Parity & Parented Camera World-Pose Propagation (`0 B` WASM Growth)
- **Fixed Washed-Out Gamma-Encoded Optical Colors (`packages/engine/src/compat/three.ts`)**:
  - Converted `MeshPhysicalMaterial.{sheenColor, specularColor, attenuationColor}` through `.toLinearTuple()` inside `toBaryDescriptor()` (matching `baseColor`, `emissive`, and lights), eliminating ~2.2× sRGB washout on Beer-Lambert glass absorption, Charlie velvet sheen, and `KHR_materials_specular` tints.
- **Fixed Parented Camera World-Transform Propagation (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Added `resolveCameraWorldPose()` used by both `WebGPURenderer.render()` and `Raycaster.setFromCamera()` so cameras mounted inside translated/rotated `Group` rigs render and raycast from their true world eye/forward/up pose while honoring explicit world-space `camera.lookAt()` calls (**0 B WASM growth**).

## [2.4.57] - 2026-12-28

### Added — `bary/three` `AnimationAction` `LoopOnce`/`LoopRepeat`/`LoopPingPong`, `clampWhenFinished` & `AnimationMixer` Events (`0 B` WASM Growth)
- **Full Three.js Animation Playback Modes & Lifecycle Events (`packages/engine/src/compat/three.ts`, `compat-three.test.ts`)**:
  - Exported `LoopOnce`, `LoopRepeat`, and `LoopPingPong` constants and upgraded `AnimationAction` with `setLoop(mode, repetitions)`, `clampWhenFinished`, `paused`, `time`, `clipDuration`, `setDuration(sec)`, and `fadeIn(sec)`.
  - Upgraded `AnimationMixer` with `addEventListener`/`removeEventListener`/`dispatchEvent` for `'finished'` and `'loop'` events, `setTime()`, and exact playback advancement driving `target.setTime()`/`setSpeed()`/`setPlaying()` (**0 B WASM growth**).

## [2.4.56] - 2026-12-28

### Fixed & Added — Physical Nishita Atmospheric Auto-Sun & Air-Mass Transmittance Parity (`0 B` WASM Growth)
- **Fixed Missing Sun Lighting on Native `bary` Nishita `BarySceneIR v1` Imports (`packages/engine/src/ir/bridge.ts`, `scene/lights.ts`, `scene/scene.ts`, `index.ts`)**:
  - Previously, importing a `BarySceneIR v1` scene exported from `bary` with `hdriPreset: 'nishita_physical'` (or explicit `sunElevationDeg`/`sunAzimuthDeg`) and no explicit directional light zeroed `scene.lights.directional.intensity = 0`, dropping sun shadows and golden-hour illumination.
  - Exported `computeNishitaSunLight(elevationDeg, azimuthDeg, options?)` implementing the exact Kasten–Young air-mass + Rayleigh/Mie/Ozone RGB transmittance model matching native `bary` (`crates/bary-render/src/types.rs`) 1:1, added `scene.setNishitaSun()`, and automatically injected the physical shadow-casting sun during `importSceneIR()` while keeping explicit directional lights authoritative and preserving lossless `exportSceneIR()` round-trips (**0 B WASM growth**).

## [2.4.55] - 2026-12-28

### Added — Official 55th-Patch Release: `BarySceneIR v1` Cinema Optics, HDRI Yaw & Nishita Sun Parity (`v2.4.51 → v2.4.55` Milestone)
- **`BarySceneIR v1` Cinema Optics, HDRI Yaw & Physical Sun Interop (`packages/engine/src/ir/{schema,bridge}.ts`, `ir-fog.test.ts`)**:
  - Added validated optional `chromaticAberration`, `filmGrain`, `backgroundRotation`, `sunElevationDeg`, and `sunAzimuthDeg` fields on `IREnvironment` with lossless bidirectional `importSceneIR` / `exportSceneIR` sync into `WebGPURenderer` (**0 B WASM growth**, 1:1 cross-repo parity with `bary v2.5.55`).
- **Cumulative `v2.4.51 → v2.4.55` Official 55th-Patch Release Highlights**:
  - **Parented Light World Transforms, `setViewOffset` & Radiometric Units (`v2.4.51`)**: Fixed world-transform propagation for parented `bary/three` lights, added Perspective/Orthographic `setViewOffset`/`clearViewOffset`, and exported Blender/glTF physical Watts/Lumens/Lux unit converters.
  - **Synchronized HDRI Yaw Across PBR IBL & Skybox + CAD ViewCube Presets (`v2.4.52`)**: Fixed HDRI rotation desync across all 6 cubemap PBR IBL lookups (`irradiance`, GGX specular, dispersive & non-dispersive refraction, sheen, clearcoat), synced `THREE.Scene.environmentRotation`/`backgroundRotation`, and added 8-direction `OrbitControls.setViewPreset()`.
  - **Live `InstancedMesh` Color Palette Deduplication & `material.needsUpdate` GPU Sync (`v2.4.53`)**: Deduplicated per-instance tinted materials to prevent 256-material overflow and wired live `instanceColor.needsUpdate` & `material.needsUpdate` flushing into `WebGLRenderer.render()`.
  - **Zero-WASM `KHR_materials_pbrSpecularGlossiness` Converter (`v2.4.54`)**: Official Khronos analytical conversion from legacy Sketchfab/glTF Specular-Glossiness materials & `diffuseTexture` into Metallic-Roughness PBR (**0 B WASM growth**).
  - **End-to-End `BarySceneIR v1` Cinema Optics & Sun Parity (`v2.4.55`)**: Verified across `143/143` Vitest tests (`37/37` files), `49/49` Rust tests, `< 40 KB` zero-CDN HTML, and **`83.47 KB` gzip WASM** (`<= 85.00 KB` budget)!

## [2.4.54] - 2026-12-28

### Added — Zero-WASM Khronos `KHR_materials_pbrSpecularGlossiness` -> Metallic-Roughness PBR Conversion (1:1 Parity with `bary 2.5.53`)
- **Zero-WASM Specular-Glossiness GLB Importer (`packages/engine/src/scene/gltf.ts`, `index.ts`, `glb-ergonomics.test.ts`)**:
  - Exported `convertSpecGlossToMetalRough()` implementing the official Khronos analytical metallic-roughness solver and `extractGlbSpecGlossMaterials()` parsing `KHR_materials_pbrSpecularGlossiness` (`diffuseFactor`, `specularFactor`, `glossinessFactor`, `diffuseTexture` image resolution) directly from the `.glb` JSON chunk (**0 B WASM growth**).
  - Automatically applies converted PBR parameters and diffuse textures inside `loadGLBAssetIntoScene()` so legacy Sketchfab & Khronos Specular-Glossiness `.glb` assets render accurately instead of flat matte clay.

## [2.4.53] - 2026-12-28

### Fixed — `bary/three` Live `InstancedMesh.instanceColor` Flushing, Palette Deduplication & `material.needsUpdate` GPU Sync (Zero WASM Growth)
- **Fixed `InstancedMesh.instanceColor` Runtime Update & 256-Material Overflow Bug (`packages/engine/src/compat/three.ts`)**:
  - Replaced naive per-instance `registerMaterial` allocation (which overflowed `MAX_MATERIALS = 256` on 300+ colored instances) with quantized RGB palette deduplication (`_ensureTintedRegistered`) so thousands of instances sharing a color palette reuse GPU material slots cleanly.
  - Wired `inst.instanceColor.needsUpdate` flushing into `WebGLRenderer.render()` via `EntityHandle.setMaterial(matId)` so runtime `setColorAt()` updates (hover highlights, heatmaps, CAD selections) render immediately after frame 0.
- **Added Live `MeshStandardMaterial.needsUpdate` GPU Material Synchronization (`packages/engine/src/compat/three.ts`)**:
  - Tracked synced materials on `WebGLRenderer` and flushed live property changes (`color`, `roughness`, `metalness`, `opacity`, `emissiveIntensity`, etc.) into `scene.updateMaterial()` for both base materials and all cached tinted `InstancedMesh` variants (**0 B WASM growth**).

## [2.4.52] - 2026-12-28

### Fixed & Added — Synchronized HDRI Environment Rotation Across PBR IBL & Skybox + CAD ViewCube Presets (Zero WASM Growth)
- **Fixed HDRI Skybox vs PBR IBL Yaw Desynchronization (`packages/engine/src/renderer/{shaders,pipeline}.ts`, `compat/three.ts`, `index.ts`)**:
  - Fixed a rendering bug where rotating an HDRI via `renderer.backgroundRotation` rotated `SKY_WGSL` while leaving diffuse irradiance (`irradianceCubemap`), GGX specular reflections, chromatic-dispersed & non-dispersive glass refractions, Charlie sheen, and clearcoat IBL frozen at `0°` in `PBR_WGSL`.
  - Applied the exact shared Y-axis azimuth rotation (`scene.backgroundParams.zw`) across all 6 cubemap lookups in `PBR_WGSL` (**0 B `SceneUniforms` growth, 0 B WASM growth**), exported CPU mirror `rotateEnvDirection()`, and synced `THREE.Scene.environmentRotation` / `backgroundRotation` in `bary/three`.
- **CAD ViewCube Standard View Presets (`packages/engine/src/controls/orbit.ts`, `index.ts`)**:
  - Added `OrbitControls.setViewPreset('front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso' | 'isoBack', options)` with smooth shortest-arc cubic ease-in-out flight or instant snap (`durationSec <= 0`), including exact 35.264° CAD isometric elevation.

## [2.4.51] - 2026-12-28

### Added & Fixed — Parented Light World-Transform Fix, `setViewOffset` Sub-Frustum Cameras & Physical Radiometric Unit Converters (Zero WASM Growth)
- **Fixed Parented Light Hierarchy World Transforms in `bary/three` (`packages/engine/src/compat/three.ts`)**:
  - Fixed a bug where `PointLight`, `SpotLight`, `RectAreaLight`, and `DirectionalLight` mounted inside translated/rotated/scaled `Group` hierarchies emitted from local coordinates instead of accumulated world-space position & target orientation.
- **Three.js Sub-Frustum Camera `setViewOffset` / `clearViewOffset` (`packages/engine/src/compat/three.ts`)**:
  - Added `setViewOffset(fullWidth, fullHeight, x, y, width, height)` & `clearViewOffset()` on both `PerspectiveCamera` and `OrthographicCamera`, mapping tiled/multi-display sub-viewports directly onto `bary-web`'s `shiftX`/`shiftY` lens-shift projection.
- **Physical Radiometric Lighting Unit Converters (`packages/engine/src/scene/lights.ts`, `index.ts`)**:
  - Exported `wattsToPointCandela`, `wattsToAreaRadiance`, `lumensToCandela`, and `luxToDirectionalIntensity` for 1:1 Blender Cycles / `KHR_lights_punctual` / `bary` lighting parity (**0 B WASM growth**).

## [2.4.50] - 2026-12-28

### Added — Official 50th-Patch Release: `BarySceneIR v1` Post-Process Optics & Height-Fog Parity (`v2.4.46 → v2.4.50` Milestone)
- **`BarySceneIR v1` Optics & Height-Fog Interop (`packages/engine/src/ir/{schema,bridge}.ts`, `ir-fog.test.ts`)**:
  - Added validated optional `fogHeightFalloff`, `fogAnisotropy`, `bloomIntensity`, `bloomThreshold`, and `vignette` fields on `IREnvironment` with lossless bidirectional `importSceneIR` / `exportSceneIR` sync into `WebGPURenderer` (**0 B WASM growth**, 1:1 cross-repo parity with `bary v2.5.50`).
- **Cumulative `v2.4.46 → v2.4.50` Official 50th-Patch Release Highlights**:
  - **Analytical Height-Attenuated Atmospheric Fog & Henyey-Greenstein Sun Scattering (`v2.4.46`)**: Closed-form exponential height-fog integration with Taylor-continuous horizontal ray limit, configurable `fogMaxOpacity`, and warm Mie forward sun scattering (`SceneUniforms: 448 B`).
  - **Focus-Aware Closest SpotLight Shadow Selection & WebGPU Canvas Capture (`v2.4.47`)**: `LightRig.findShadowCastingSpotIndex(camera.target)` tracks the closest active shadow-casting spotlight across multi-room scenes; `BaryEngine.captureFrameBlob()` & `captureDataURL()` trigger synchronous fresh frames before readback so WebGPU screenshots are never blank.
  - **Seamless Sky Horizon Height Fog & `bary/three` `FogExp2` Extensions (`v2.4.48`)**: Infinite-distance height-fog integration in `SKY_WGSL` across procedural and HDRI cubemap skyboxes + `THREE.FogExp2` `heightFalloff`/`baseHeight`/`anisotropy` sync.
  - **Zero-WASM `GLBInstance` Named Node Lookup & Per-Node Material Control (`v2.4.49`)**: `extractGlbNodeNames()`, `nodeNames`, `getNodeByName()`, `getNodesByName()`, and `setNodeMaterial()` with zero WASM growth.
  - **End-to-End `BarySceneIR v1` Optics & Height-Fog Parity (`v2.4.50`)**: Verified across `136/136` Vitest tests (`36/36` files), `49/49` Rust tests, `< 40 KB` zero-CDN HTML, and **`83.46 KB` gzip WASM** (`<= 85.00 KB` budget)!

## [2.4.49] - 2026-12-28

### Added — `GLBInstance` Named Node Lookup & Per-Node Material Control (Zero WASM Growth)
- **Zero-WASM glTF 2.0 Node Name Introspection & Sub-Part Control (`packages/engine/src/scene/gltf.ts`, `index.ts`, `glb-ergonomics.test.ts`)**:
  - Added `extractGlbNodeNames(bytes)` reading the standard GLB JSON chunk directly in TypeScript (**0 B WASM growth**) and exposed `nodeNames`, `getNodeByName(name)`, `getNodesByName(name)`, and `setNodeMaterial(name, materialId)` on `GLBAsset`, `GLBInstance`, and `LoadedGLBResult`.
  - Supports exact-first with case-insensitive fallback, multi-primitive group nodes, and live `EntityHandle` sub-part animation/visibility/material swapping while `restoreMaterials()` cleanly reverts overrides.

## [2.4.48] - 2026-12-28

### Added — Seamless Analytical Sky Horizon Height Fog & `bary/three` `FogExp2` Height-Fog Sync (Zero WASM Growth)
- **Infinite-Distance Sky Horizon Height Fog (`packages/engine/src/renderer/{shaders,pipeline}.ts`, `index.ts`, `height-fog.test.ts`)**:
  - Wired `applySkyHorizonFog(baseSky, dir)` into `SKY_WGSL` across both procedural sky/studio and HDRI cubemap skybox modes, integrating exponential height fog to infinity ($\tau_\infty = d \cdot e^{-k (y_0 - y_{\text{base}})} / (k y)$) with Henyey-Greenstein solar aureole scattering so foggy terrain dissolves seamlessly into the horizon while overhead zenith sky remains clear (1:1 parity with `bary 2.5.47`).
  - Exported exact CPU mirror `evaluateSkyHorizonFog()` (`SkyHorizonFogParams`).
- **`bary/three` `FogExp2` Aerial-Perspective Extensions (`packages/engine/src/compat/three.ts`)**:
  - Added optional `heightFalloff`, `baseHeight`, and `anisotropy` fields on `THREE.FogExp2` with automatic renderer syncing & reset on fog clear (**0 B WASM growth**).

## [2.4.47] - 2026-12-28

### Added — Per-Camera Closest Shadow-Casting SpotLight Auto-Selection & WebGPU-Safe Canvas Snapshot API (Zero WASM Growth)
- **Focus-Aware Closest-Active SpotLight Shadow Selection (`packages/engine/src/scene/lights.ts`, `renderer/pipeline.ts`, `spot-selection-capture.test.ts`)**:
  - Upgraded `LightRig.findShadowCastingSpotIndex(focusPos?)` to rank all active shadow-casting spotlights by squared distance to `camera.target` (with deterministic lowest-index tie-breaking and backward-compatible first-match when `focusPos` is omitted), so multi-room/multi-hero scenes automatically shift the 1024×1024 perspective PCF8 spotlight shadow map as the camera navigates.
- **WebGPU-Safe Fresh-Frame Canvas Capture (`packages/engine/src/engine.ts`, `index.ts`, `spot-selection-capture.test.ts`)**:
  - Added `BaryEngine.captureFrameBlob(options?)` and `BaryEngine.captureDataURL(options?)` (`CaptureFrameOptions`), triggering a synchronous fresh `render(0)` right before canvas readback so WebGPU swapchain presentation clearing never yields blank transparent screenshots, with typed `BaryError` / `BaryWebGPUError` guards (**0 B WASM growth**).

## [2.4.46] - 2026-12-28

### Added — Analytical Height-Attenuated Atmospheric Fog & Henyey-Greenstein Sun In-Scattering (Zero WASM Growth)
- **Analytical Height Fog + Forward Sun In-Scattering (`packages/engine/src/renderer/{shaders,pipeline}.ts`, `engine.ts`, `index.ts`, `height-fog.test.ts`)**:
  - Upgraded `PBR_SHARED_FUNCTIONS` with a unified `applyAtmosphericFog(baseColor, worldPos)` pass shared across lit PBR and unlit surfaces, backed by a 16-byte aligned `SceneUniforms.fogHeightParams` (`SCENE_UNIFORM_BYTES: 432 → 448 B`).
  - Added exact closed-form exponential height-fog integration (`fogHeightFalloff`, `fogBaseHeight`) with a $C^2$-continuous 2nd-order Taylor limit for horizontal camera rays (`|dh| <= 1e-4`), configurable occlusion cap (`fogMaxOpacity`, default `0.85` for pixel-identical legacy `fogDensity` compatibility), and physically motivated Henyey-Greenstein Mie sun in-scattering (`fogAnisotropy` in `[-0.85, 0.92]`) aligned with `bary 2.5.43`.
  - Exported the exact CPU mirror `evaluateAtmosphericFog()` for deterministic validation and testing (**0 B WASM growth**).

## [2.4.45] - 2026-12-28

### Added — Official 45th-Patch Release: `BarySceneIR v1` Atmospheric Fog Parity (`v2.4.41 → v2.4.45` Milestone)
- **`BarySceneIR v1` Atmospheric Fog Interop (`packages/engine/src/ir/{schema,bridge}.ts`, `ir-fog.test.ts`)**:
  - Added validated optional `fogColor?: ColorRGB` and `fogDensity?: number` (`INVALID_FOG_DENSITY` guard) to `IREnvironment` with lossless bidirectional `importSceneIR` / `exportSceneIR` sync into `scene.renderer.{fogColor, fogDensity}` (**0 B WASM growth**, 1:1 cross-repo parity with `bary v2.5.45`).
- **Cumulative `v2.4.41 → v2.4.45` Official Release Highlights**:
  - **Projection-Agnostic Screen-Space Contact Shadows (`v2.4.41`)**: 8-step IGN-jittered world-space depth raymarch inside the existing `atmosTex` pass (`0` extra textures/VRAM, works identically under perspective & orthographic CAD cameras).
  - **Generalized Binary-Refined SSR (`v2.4.42`)**: Silhouette-safe normal reconstruction, viewer-oriented reflections, IGN dithering, projection-agnostic world-space thickness, 4-step binary search refinement, and `ssrSurfaceMode` (`wet-asphalt` | `studio-floor` | `all-surfaces`).
  - **`GLBInstance` Hierarchy Ergonomics & `OrbitControls.flyTo()` (`v2.4.43`)**: Tight Arvo world-bounds (`computeWorldBounds()`), `setVisible`, `setCastShadow`, `setMaterialOverride`/`restoreMaterials`, plus shortest-arc cubic camera `flyTo()` with instant user-input cancellation.
  - **Orthographic `SKY_WGSL` Parallel Rays, `bary/three` `Fog`/`FogExp2` & Live Flag Sync (`v2.4.44`)**: Eliminated perspective sky warping in ortho views, added `THREE.Fog`/`FogExp2` + `Scene` environment controls, and fixed live post-spawn `mesh.visible`/`castShadow` dirty syncing.
  - **End-to-End `BarySceneIR v1` Atmospheric Fog Parity (`v2.4.45`)**: Verified across `127/127` Vitest tests (`34/34` files), `49/49` Rust tests, `< 40 KB` zero-CDN HTML, and **`83.38 KB` gzip WASM** (`<= 85.00 KB` budget)!

## [2.4.44] - 2026-12-28

### Added & Fixed — Orthographic `SKY_WGSL` Parallel Ray Fix, `bary/three` `Fog`/`FogExp2` & Live `visible`/`castShadow` Runtime Sync
- **Orthographic Skybox Parallel Ray Fix (`packages/engine/src/renderer/shaders.ts`, `three-fog-sky.test.ts`)**:
  - Updated `SKY_WGSL` `evalSkyRadiance()` to reconstruct view directions via `normalize(worldFar - worldNear)` across WebGPU `[0, 1]` clip depth, eliminating perspective radial sky/HDRI warping in orthographic CAD views (1:1 parity with `bary 2.5.41`).
- **`bary/three` `Fog`, `FogExp2`, Environment Controls & Live `visible`/`castShadow` Sync (`packages/engine/src/compat/three.ts`, `three-fog-sky.test.ts`)**:
  - Added `Fog` (`near`/`far`), `FogExp2` (`density`), `Scene.fog`, `Scene.backgroundBlurriness`, `Scene.backgroundIntensity`, and `Scene.environmentIntensity` synced cleanly into `WebGPURenderer` every frame (clearing `fogDensity = 0` when `scene.fog === null`).
  - Fixed a runtime bug where mutating `mesh.visible` / `mesh.castShadow` or `instancedMesh.visible` / `castShadow` after initial spawn was ignored: added zero-overhead `_dirtyFlags` tracking on `Object3D` flushed directly into Rust WASM SoA entity flags (**0 B WASM growth**).

## [2.4.43] - 2026-12-28

### Added — `GLBInstance` World-Bounds & Material/Visibility Ergonomics + `OrbitControls.flyTo()` Smooth Camera Transitions (Zero WASM Growth)
- **`GLBInstance` Hierarchy Ergonomics (`packages/engine/src/scene/gltf.ts`, `index.ts`, `glb-ergonomics.test.ts`)**:
  - Added `computeWorldBounds(): WorldBounds | null` using exact Arvo (1990) affine-transformed AABBs across every alive primitive in the GLB hierarchy so callers can immediately frame any imported model (`controls.focusBounds(b.min, b.max)`).
  - Added `setVisible(visible)`, `setCastShadow(cast)`, `setMaterialOverride(materialId)`, and `restoreMaterials()` (restoring each mesh primitive's exact original PBR material ID).
- **Smooth Animated `OrbitControls.flyTo()` (`packages/engine/src/controls/orbit.ts`, `index.ts`, `glb-ergonomics.test.ts`)**:
  - Added `flyTo(options: OrbitFlyToOptions)`, `cancelFlyTo()`, and `readonly isFlying` with cubic ease-in-out interpolation across target, distance, spherical orbit, and orthographic `orthoHalfHeight`.
  - Takes the exact shortest azimuth arc across the `±π` seam (`shortestAngleDelta`) and cancels immediately without snapback on manual `pointerdown` or `wheel` interaction (**0 B WASM growth**).

## [2.4.42] - 2026-12-28

### Added & Fixed — Projection-Agnostic Binary-Refined Screen-Space Reflections (`ssrSurfaceMode`, True Normal Orientation & 4-Step Binary Search)
- **Generalized Binary-Refined SSR (`packages/engine/src/renderer/{postprocess,pipeline}.ts`, `engine.ts`, `index.ts`, `ssr.test.ts`)**:
  - Replaced the fixed `darkAsphalt` + `N=(0,1,0)` + non-linear NDC depth-bias SSR implementation in `fs_atmos_ssr` with silhouette-safe one-sided depth-gradient normal reconstruction, viewer-oriented reflection (`reflect(V, reflN)`), IGN ray-start dithering, projection-agnostic world-space thickness comparison (`length(marchPos - sceneWp)` — works identically in perspective and orthographic views), and **4-step binary search refinement** between `prevPos` and `marchPos` to eliminate stepped reflection banding.
  - Added `ssrSurfaceMode?: 'wet-asphalt' | 'studio-floor' | 'all-surfaces'` (`'wet-asphalt'` default for 100% backward compatibility, `'studio-floor'` for bright marble/porcelain/metal studio plinths without the dark-luminance gate, and `'all-surfaces'` for arbitrary 3D glossy surfaces), plus configurable `ssrMaxDistance` (default `24 m`) and `ssrThickness` (default `0.35 m`) packed into `AtmosUniforms.ssrParams` (`192 B -> 208 B`, 16-byte aligned; **0 B WASM growth**).
  - Exported `SsrSurfaceMode`, `ssrSurfaceModeToId()`, `evaluateSsrSurfaceWeight()`, and `evaluateSsrHit()`.

## [2.4.41] - 2026-12-28

### Added — Projection-Agnostic Real-Time Screen-Space Contact Shadows (`contactShadowsEnabled`, Zero Extra VRAM & Zero WASM Growth)
- **Screen-Space Contact Shadows (`packages/engine/src/renderer/{postprocess,pipeline}.ts`, `engine.ts`, `index.ts`, `contact-shadows.test.ts`)**:
  - Added an 8-step IGN-jittered projection-agnostic world-space depth raymarch toward the directional light inside the existing half-res `atmosTex` pass (`AtmosUniforms`: `176 B -> 192 B`, 16-byte aligned; writing visibility into the previously unused `atmosTex.a` channel and applying via the free `CompositeParams.optics.w` slot — **0 extra textures/VRAM, 0 B growth in `CompositeParams`, 0 B WASM growth**).
  - Reconstructs world-space surface separation (`length(samplePos - sceneWp)`) rather than assuming perspective linearization so micro-contact shadows work identically under both perspective and orthographic CAD cameras, closing sub-centimeter shadow-map bias gaps under macro parts, tires, bolts, and architectural moldings.
  - Exposed `contactShadowsEnabled`, `contactShadowLength` (default `0.35 m`), and `contactShadowIntensity` (default `0.72`) across `EngineOptions`, `RendererOptions`, `WebGPURenderer`, and `PostProcessConfig`, and exported `evaluateContactShadowHit()`.

## [2.4.40] - 2026-12-28

### Added — Official 40th-Patch Release: `BarySceneIR v1` `environment.toneMapping` & Standalone HTML 4-Mode Tone-Mapper Switcher (`v2.4.36 → v2.4.40` Milestone)
- **`BarySceneIR v1` `environment.toneMapping` & Zero-CDN HTML 4-Mode Tone-Mapper (`packages/engine/src/ir/{schema,bridge,index}.ts`, `export/htmlExporter.ts`, `tonemap-ir-html.test.ts`)**:
  - Added optional `toneMapping?: 'agx-punchy' | 'agx' | 'aces' | 'neutral'` to `IREnvironment` with strict schema validation (`INVALID_TONE_MAPPING`) and lossless bidirectional `importSceneIR` / `exportSceneIR` round-trip into `scene.renderer.toneMapping` (**0 B WASM growth**, 1:1 cross-repo interop with `bary v2.5.40`).
  - Upgraded the zero-CDN single-file HTML 3D viewer (`exportSceneToHTML`, `< 40 KB` raw) with an interactive `btn-tm` tone-mapper switcher (`AgX Punchy` / `AgX` / `ACES` / `Neutral`), packing the active mode into the free `u.env.z` uniform slot (0 extra uniform bytes) across both the WebGPU GGX·AgX shader and Canvas3D fallback.
- **Cumulative `v2.4.36 → v2.4.40` Official Release Highlights**:
  - **Equirectangular `.hdr` WGSL Fix & 4-Preset Procedural PMREM IBL (`v2.4.36`)**: Fixed stray undefined `sampleStudioEnv` bug in `ENV_EQUIRECT_PREFILTER_WGSL` and added `'day'` / `'studio'` / `'sunset'` / `'tokyo-night'` PMREM cubemap baking wired automatically to `scene.setMood()`.
  - **Cinema Lens Optics & Color Grading (`v2.4.37`)**: Linear HDR radial Chromatic Aberration, luminance-adaptive temporal 35mm IGN Film Grain, and perceptual mid-grey Contrast grading in `CompositeParams` (`48 B`, zero extra GPU passes/VRAM).
  - **`OrbitControls` Orthographic Zoom, Camera-Basis CAD Pan, Multi-Touch Pinch & `focusBounds()` (`v2.4.38`)**: Smooth damped `orthoHalfHeight` wheel zoom, orthonormal screen-right/up top-down CAD panning, 2-finger mobile pinch-to-zoom/pan, and AABB framing.
  - **Real-Time Perspective Spot-Light Shadow Maps (`v2.4.39`)**: Lazy `1024×1024 depth32float` perspective spot shadow pass, uniform-control-flow 8-tap IGN Vogel Disk PCF, `bary/three` `SpotLight.castShadow`, and `BarySceneIR v1` spot `castShadow` interop.
  - **End-to-End `BarySceneIR v1` & HTML 4-Mode Tone-Mapper Parity (`v2.4.40`)**: **`83.47 KB` gzip WASM** (`<= 85 KB` budget) and `< 40 KB` standalone zero-CDN HTML!

## [2.4.39] - 2026-12-28

### Added — Real-Time Perspective Spot-Light Shadow Maps (`castShadow: true`, Lazy `1024×1024` Depth Pass & 8-Tap IGN Vogel PCF)
- **Perspective Spot-Light Shadow Pipeline (`packages/engine/src/{scene/lights,renderer/shaders,renderer/pipeline}.ts`, `index.ts`)**:
  - Added `castShadow?: boolean` on `SpotLightConfig` / `PointLightConfig`, `LightRig.findShadowCastingSpotIndex()`, and `computeSpotShadowMatrix()` generating a tight WebGPU perspective (`Z ∈ [0, 1]`) frustum & 6 culling planes matching the spotlight's outer cone and range (**0 B WASM growth**, `SCENE_UNIFORM_BYTES` unchanged at `432 B`).
  - Added `SpotShadowUniform` (`80 B`, 16-byte WGSL aligned, `@binding(14)`) and `@binding(15) spotShadowMap` (shifting skinned vertex bindings to `@binding(16)/(17)`) across all HDR & Direct-SDR PBR shaders, with uniform-control-flow 8-tap IGN-rotated Vogel Disk PCF (`sampleSpotShadowPCF8`) evaluated once before the local light loop and normal-slope biased against perspective acne.
  - Lazily allocates the `1024×1024 depth32float` shadow texture and spot cull/indirect buffers on the first frame a shadow-casting spotlight is active (zero extra VRAM and zero extra render passes when unused), with full `dispose()` cleanup.
- **Three.js Compat & `BarySceneIR v1` Interop (`packages/engine/src/{compat/three,ir/bridge}.ts`, `spot-shadows.test.ts`)**:
  - Added `SpotLight.castShadow` in `bary/three` (forwarded automatically when `renderer.shadowMap.enabled` is true) and bidirectional `castShadow` import/export on `spot` lights in `BarySceneIR v1`.

## [2.4.38] - 2026-12-28

### Fixed & Added — `OrbitControls` Orthographic Zoom, True Camera-Basis Pan, Multi-Touch Pinch & `focusBounds()`
- **Fixed Orthographic Zoom & Top-Down CAD Panning (`packages/engine/src/controls/orbit.ts`)**:
  - Fixed `OrbitControls` mouse-wheel zoom in orthographic mode to smoothly scale and damp `camera.orthoHalfHeight` (`minOrthoHalfHeight..maxOrthoHalfHeight`) instead of pushing the camera forward through the near plane.
  - Upgraded panning from vertical-Y-only to true orthonormal camera screen-right & screen-up basis vectors with damped target interpolation, fixing top-down CAD floor panning (`phi ≈ 0.08`) and scaling automatically for both perspective distance and orthographic half-height.
- **Multi-Touch Pinch-to-Zoom & `focusBounds()` Framing (`packages/engine/src/controls/orbit.ts`, `orbit-controls.test.ts`)**:
  - Added multi-pointer tracking (`activePointers` + `pointercancel`) for smooth 2-finger touch pinch-to-zoom and 2-finger pan across mobile/tablet/touchscreen devices.
  - Added `OrbitControls.focusBounds(min, max, padding?, instant?)` to smoothly or instantly frame any 3D bounding box in both perspective and orthographic modes (**0 B WASM growth**).

## [2.4.37] - 2026-12-28

### Added — Cinema Lens Optics (Radial Chromatic Aberration, Temporal 35mm Film Grain & Contrast Grading)
- **Linear HDR Optical Chromatic Aberration, Film Grain & Contrast (`packages/engine/src/renderer/{postprocess,pipeline}.ts`, `engine.ts`, `index.ts`)**:
  - Extended `CompositeParams` (`32 B -> 48 B`, 16-byte aligned) with `optics: vec4<f32>` (**0 extra GPU passes, 0 extra VRAM, 0 B WASM growth**):
    - **Radial Chromatic Aberration (`chromaticAberration: 0..1`)**: Uniform-safe `textureSampleLevel` linear HDR R/G/B lens dispersion growing quadratically toward lens corners (`dir * r² * strength * 0.015`, exact `[0, 0]` at screen center, zero extra taps when `0` — 1:1 parity with `bary`'s `postprocess.wgsl`).
    - **Temporal Luminance-Adaptive Film Grain (`filmGrain: 0..1`)**: Per-frame advancing Interleaved Gradient Noise peaking in midtones (`4 · L · (1 - L)`) to break 8-bit sRGB gradient banding cleanly.
    - **Perceptual Mid-Grey Contrast (`contrast`, default `1.0`)**: Wired the previously unused `u.extras.y` slot around perceptual `0.5` pivot with bit-exact identity at `1.0`.
  - Forwarded `contrast`, `chromaticAberration`, and `filmGrain` through `EngineOptions`, `RendererOptions`, and `WebGPURenderer` (automatically engaging HDR composite when non-default), exported `computeChromaticAberrationOffset()`, and added unit coverage in `cinema-optics.test.ts`.

## [2.4.36] - 2026-12-28

### Fixed & Added — Equirectangular `.hdr` WGSL Compilation Bug Fix & Multi-Preset Procedural PMREM IBL (`day` / `studio` / `sunset` / `tokyo-night`)
- **Critical `.hdr` Equirectangular Prefilter WGSL Fix (`packages/engine/src/renderer/ibl.ts`)**:
  - Removed a stray dead-code reference to undefined `sampleStudioEnv(N)` inside `ENV_EQUIRECT_PREFILTER_WGSL` that caused WebGPU shader module compilation failure when loading equirectangular Radiance `.hdr` environments in live browsers, and added a permanent regression guard in `hdr-ibl.test.ts`.
- **4-Preset Procedural PMREM Specular & Diffuse IBL Baking (`packages/engine/src/renderer/{ibl,pipeline}.ts`, `scene/scene.ts`, `index.ts`)**:
  - Packed `preset: u32` (`0 = day`, `1 = studio`, `2 = sunset`, `3 = tokyo-night`) into the existing 16-byte `EnvParams` uniform (**0 extra uniform bytes, 0 extra VRAM, 0 B WASM growth**):
    - **`studio`**: Dark charcoal studio cyc with 3 crisp overhead/key/rim rectangular photographic softbox panels (matching `bary`'s `SkyModel::StudioSoftboxDome`) for razor-sharp metallic & glass reflections.
    - **`sunset`**: Deep indigo zenith, crimson-amber horizon, and low golden sun disk.
    - **`tokyo-night`**: Midnight zenith with cyan, magenta, and amber urban neon skyline bands (matching `bary`'s `SkyModel::NightCityGlow`) so night metals reflect neon instead of daytime blue sky.
  - Wired `scene.setMood(preset)` to automatically re-bake the matching PMREM & diffuse irradiance cubemaps in-place without overriding user-loaded `.hdr` environments (`renderer.hasCustomHDRI`), and exported `proceduralIBLPresetToId()` & `ProceduralIBLPreset`.

## [2.4.35] - 2026-12-28

### Added — Official 35th-Patch Release: `BarySceneIR v1` & Zero-CDN HTML Viewer Per-Vertex `COLOR_0` Parity (`v2.4.31 → v2.4.35` Milestone)
- **`BarySceneIR v1` `meshInline` `params.colors` (`COLOR_0`) Import & Standalone HTML Rendering (`packages/engine/src/ir/bridge.ts`, `packages/engine/src/export/htmlExporter.ts`, `packages/engine/src/vertex-colors.test.ts`)**:
  - Extended `buildGeometryFromIR()` for `meshInline` to parse optional linear RGB (`3 × vCount`) or RGBA (`4 × vCount`) `params.colors` into `GeometryData.colors` (clamped to `[0, 1]`, zero overhead when omitted, **0 B WASM growth**).
  - Upgraded the standalone zero-CDN HTML 3D viewer (`exportSceneToHTML`, `< 40 KB` raw) to multiply `baseColor * vertColor` per vertex in both the WebGPU GGX·AgX pipeline (keeping the exact 120-byte vertex layout) and the Canvas3D fallback (with per-triangle vertex alpha-mask support), achieving 1:1 `COLOR_0` interop with `bary v2.5.35`.
- **Cumulative `v2.4.31 → v2.4.35` Official Release Highlights**:
  - **Screen-Space Opaque Background Transmission Refraction (`v2.4.31`)**: Real linear HDR `opaqueSceneTex` (`rgba16float`) refraction with 3-channel RGB chromatic dispersion, 5-tap frosted glass blur, Beer-Lambert volume absorption, and lazy VRAM allocation (0 extra passes/VRAM on opaque scenes).
  - **2-Cascade Directional Shadow Atlas (`v2.4.32`)**: Single-pass `4096×2048` CSM with texel-snapped `0.28×` near hero cascade (`3.57×` sharper hero contact shadows), IGN-dithered cascade boundary transition, and strict half-atlas UV clamping.
  - **Full glTF 2.0 `COLOR_0` Per-Vertex Color Pipeline (`v2.4.33`)**: Slot-1 4-byte `unorm8x4` stream (`@location(5)`) across all 30 HDR/SDR PBR pipelines + `GLBAsset` + `bary/three` `BufferGeometry.setVertexColors()`.
  - **Smooth Zero-GC Keyframe Animation Clip Crossfading (`v2.4.34`)**: Rust WASM smoothstep + shortest-arc SLERP `anim_cross_fade`, `GLBInstance.crossFadeTo()`, and Three.js-compatible `AnimationMixer` / `AnimationAction`.
  - **End-to-End `BarySceneIR v1` + Zero-CDN HTML Viewer `COLOR_0` Parity (`v2.4.35`)**: Full bidirectional `COLOR_0` support in `< 40 KB` HTML and **`83.47 KB` gzip WASM** (`<= 85 KB` budget)!

## [2.4.34] - 2026-12-28

### Added — Smooth Zero-GC Keyframe Animation Clip Crossfading & `bary/three` `AnimationMixer` / `AnimationAction`
- **Rust WASM Smoothstep + SLERP Clip Crossfade (`crates/bary-core/src/{animation,world}.rs`, `crates/bary-wasm/src/lib.rs`, `packages/engine/src/{wasm/kernel,scene/gltf}.ts`)**:
  - Added zero-allocation `AnimationSystem::cross_fade_instance()` and `anim_cross_fade` WASM export blending outgoing and incoming glTF animation clips over a configurable transition duration via cubic smoothstep (`lerp` for translation/scale, shortest-arc `slerp` for quaternion rotation) — eliminating 1-frame pose snapping when switching clips on skinned characters & animated assemblies.
  - Exposed `GLBInstance.crossFadeTo(indexOrName, durationSec?, resetTime?)` and `WasmWorld.crossFadeAnimation(...)`.
- **Three.js Compatibility (`packages/engine/src/compat/three.ts`)**:
  - Added `AnimationMixer` and `AnimationAction` (`clipAction()`, `play()`, `stop()`, `reset()`, `crossFadeTo()`, `setEffectiveTimeScale()`, `stopAllAction()`, `update()`) backed directly by Bary's Rust WASM animation engine, with full unit coverage in `anim-crossfade.test.ts`.

## [2.4.33] - 2026-12-28

### Fixed & Added — Full glTF 2.0 `COLOR_0` Per-Vertex Color Rendering Across WebGPU PBR Pipelines, `GLBAsset` & `bary/three`
- **Zero-Stride-Breakage `COLOR_0` Vertex Color Stream (`packages/engine/src/{geometry/primitives,renderer/pipeline,renderer/shaders,scene/gltf,compat/three}.ts`, `index.ts`)**:
  - Fixed silent dropping of Rust-parsed glTF 2.0 `COLOR_0` vertex colors in `loadGLBAssetIntoScene`: added a compact 4-byte `unorm8x4` vertex buffer stream on WebGPU Slot 1 (`@location(5)`, defaulting to `[255, 255, 255, 255]` multiplicative identity while keeping the core 56-byte `VERTEX_STRIDE_BYTES` ABI 100% intact and **0 B WASM growth**!).
  - Multiplied `baseColor.rgb * vertColor.rgb` and `baseColor.a * vertColor.a` per **glTF 2.0 §3.7.2.1** across all 30 HDR & Direct-SDR PBR render pipelines (`PBR_UNTEXTURED_WGSL`, `PBR_WGSL`, `PBR_SKINNED_WGSL`) — fixing vertex-colored Blender sculpts, architectural massing models, and Khronos `VertexColorTest.glb`.
  - Added `BufferGeometry.setVertexColors()` in `bary/three`, exported `packVertexColorsUnorm8()`, and added unit coverage in `vertex-colors.test.ts`.

## [2.4.32] - 2026-12-28

### Added — 2-Cascade Directional Shadow Maps (CSM) with 4096×2048 Atlas, Texel-Snapping & IGN-Dithered Cascade Transition
- **2-Cascade Directional Shadow Atlas (`packages/engine/src/{scene/lights,renderer/pipeline,renderer/shaders}.ts`, `index.ts`)**:
  - Upgraded directional shadows from a single `2048×2048` frustum to a **2-Cascade `4096×2048` side-by-side `depth32float` atlas** rendered in a single GPU pass via `setViewport` / `setScissorRect`:
    - **Cascade 0 (Near Hero)**: Texel-snapped `0.28×` tight frustum around the camera focus target (**3.57× sharper contact-hardening PCSS shadows** with zero shadow-edge swimming on orbit/pan and scaled `0.28×` normal bias eliminating Peter Panning up close).
    - **Cascade 1 (Far World)**: Full-extent world frustum (preserving `fitShadowFrustumToAABB` when enabled) sharing the same GPU compute shadow cull with zero extra compute dispatch.
  - Added **IGN-dithered cascade boundary transition** in `sampleShadowVogel12` (zero extra shadow taps, strict WebGPU uniform control flow) and strict half-atlas UV clamping (`[0.0005, 0.4995]` vs `[0.5005, 0.9995]`) preventing mid-atlas seam bleed across both PCSS and fast 4-tap PCF (**0 B WASM growth**).
  - Exported `SHADOW_NEAR_CASCADE_RATIO`, `selectShadowCascadeAtlasUV()`, and `LightRig.computeShadowCascades()`, with unit coverage in `csm-shadows.test.ts`.

## [2.4.31] - 2026-12-28

### Added — Screen-Space Opaque Background Transmission Refraction (`KHR_materials_transmission` + `KHR_materials_volume` + `KHR_materials_dispersion`)
- **True Linear HDR Screen-Space Opaque Refraction (`packages/engine/src/renderer/{pipeline,postprocess,shaders}.ts`, `scene/material.ts`, `index.ts`)**:
  - Upgraded `KHR_materials_transmission` in the HDR WebGPU renderer from environment-only cubemap refraction to **real screen-space opaque scene refraction**: when visible transmissive drawables are present, the renderer splits the opaque and transparent passes, resolves the MSAA opaque HDR scene into a lazily allocated `rgba16float` `opaqueSceneTex` (`@group(0) @binding(13)`), and samples the live lit scene behind glass/lenses/crystal via `projectRefractedUV` (`worldPos + (refrDir + V) * refrDist`, preserving exact `ior = 1.0` zero-shift identity under both perspective and orthographic cameras).
  - Supports **3-channel Fraunhofer RGB chromatic dispersion** (`dispersion > 0`), **roughness-scaled 5-tap frosted glass blur** (`sampleOpaqueSceneBlurred`), **Beer-Lambert volume absorption** (`KHR_materials_volume`), smooth border fade-back to the PMREM cubemap, and clean single-image alpha replacement (`finalAlpha = alpha`) without double-image ghosting.
  - **Zero overhead on opaque / non-transmissive scenes**: `opaqueSceneTex` is lazily allocated only when `MaterialTable.hasTransmissiveMaterials()` is true, keeping opaque scenes at **0 extra VRAM, 0 extra passes, and 0 B WASM growth**.
  - Exported `computeScreenSpaceRefractionUV()` and added unit coverage in `transmission-refraction.test.ts`.

## [2.4.30] - 2026-12-28

### Added — Official 30th-Patch Release: Standalone HTML Orthographic View + Live `Persp/Ortho` Toggle (`v2.4.26 → v2.4.30` Milestone)
- **Standalone HTML Orthographic Projection & Interactive `Persp/Ortho` Toggle (`packages/engine/src/export/htmlExporter.ts`)**:
  - Added exact WebGPU `[0, 1]` `ortho(halfH, aspect, near, far, shiftX, shiftY)` projection alongside `persp(...)` in both the WebGPU GGX·AgX and Canvas3D fallback paths, automatically booting in orthographic mode when `initCam.projection === 'orthographic'`.
  - Added a one-click **`Persp / Ortho` toolbar toggle (`btn-proj`)** with automatic orthographic wheel-zoom & pan scaling while keeping standalone zero-CDN HTML cleanly `< 37 KB` raw (`< 14 KB` gzip) with verified JS compilation (`new Function()` PASS) and **0 B WASM growth**.
- **Cumulative `v2.4.26 → v2.4.30` Official Release Highlights**:
  - **Architectural Optical Lens Shift (`v2.4.26`)**: 1:1 Blender/`bary` off-axis `shiftX`/`shiftY` projection, frustum culling, ray picking, `BarySceneIR v1`, HTML export, and `bary/three`.
  - **Physical Thin-Lens Linear HDR Bokeh DoF (`v2.4.27`)**: 35mm thin-lens CoC (`computeCircleOfConfusionPx`) + 16-tap Golden-Angle Vogel Disk linear HDR gather (`fs_dof`, 1×/4× MSAA depth, lazy VRAM allocation -> 0 B VRAM when disabled).
  - **Physical Studio Area Lights (`v2.4.28`)**: Oriented `RectAreaLight` & `DiskAreaLight` packed in **0 extra GPU bytes** (`64 B` slot via signed tangent roll), Frostbite bounded solid-angle diffuse + Karis (2013) Representative Point specular + `BarySceneIR v1` + `bary/three` `RectAreaLight`.
  - **CAD Orthographic Camera Projection (`v2.4.29`)**: `PerspectiveCamera.setOrthographic()`, `applyGlbCamera()` glTF orthographic parity, parallel near-plane ray picking, `BarySceneIR v1`, and `bary/three` `OrthographicCamera`.
  - **Interactive Orthographic Standalone HTML Viewer (`v2.4.30`)**: Complete offline `< 37 KB` WebGPU PBR + Area Lights + Dispersion + Live Animation + `Persp/Ortho` viewer in **`82.57 KB` gzip WASM** (`<= 85 KB` budget)!

## [2.4.29] - 2026-12-28

### Added — Orthographic Camera Projection (`PerspectiveCamera` / glTF / `bary/three` `OrthographicCamera`) & Standalone HTML Area Lights
- **CAD / Architectural Orthographic Projection (`packages/engine/src/scene/{camera,gltf}.ts`, `ir/{schema,bridge}.ts`, `compat/three.ts`)**:
  - Added `projection: 'perspective' | 'orthographic'`, `orthoHalfHeight`, `setOrthographic()`, and `setPerspective()` to `PerspectiveCamera` using exact WebGPU `[0, 1]` orthographic matrices (`mat4OrthoWebGPU`), lens-shift support, GPU frustum culling, and parallel near-plane `screenPointToRay` picking.
  - Wired `applyGlbCamera()` to automatically apply glTF 2.0 `orthographic` (`xmag`/`ymag`) cameras, added `projection` & `orthoHalfHeight` validation/round-trip to `BarySceneIR v1`, and exported `OrthographicCamera` in `bary/three` with `Raycaster` and `WebGLRenderer` support (**0 B WASM growth**).
- **Standalone HTML Studio Area Lights (`packages/engine/src/export/htmlExporter.ts`)**:
  - Wired `rectArea` and `diskArea` IR softboxes into the zero-CDN `< 40 KB` HTML viewer with area-flux scaling and oriented spread cones (1:1 parity with `bary 2.5.28`).

## [2.4.28] - 2026-12-28

### Added — Physical Studio Area Lights (`RectAreaLight` & `DiskAreaLight`) with Zero-Growth 64-Byte GPU Packing
- **Zero-Growth Physical Area Lights (`packages/engine/src/scene/lights.ts`, `renderer/shaders.ts`, `index.ts`)**:
  - Packed `RectArea` (`kind = 2`) and `DiskArea` (`kind = 3`) emitters directly into the existing 64-byte `PointLightGPU` slot (`POINT_LIGHT_STRIDE_BYTES = 64` unchanged, **0 B WASM growth**) using signed tangent roll encoding (`computeAreaLightRollRad` / `reconstructAreaLightBasis`).
  - Added `evaluateAreaLight` across all WebGPU PBR shaders (HDR & Direct-SDR) with strict front-side emitter masking (zero back-bleed behind softboxes), Frostbite bounded solid-angle diffuse irradiance (`evaluateAreaLightIrradiance`), gridded softbox `spreadDeg` beam shaping, and Karis (2013) Representative Point specular highlights with energy-conserving roughness normalization — 1:1 physical parity with `bary 2.5.27`!
- **`BarySceneIR v1` & `bary/three` `RectAreaLight` Parity (`packages/engine/src/{ir/schema,ir/bridge,compat/three}.ts`)**:
  - Extended `IRLightKind` with `'rectArea'` and `'diskArea'` (`size`, `up`, `spreadDeg`) with full validation and lossless `importSceneIR` / `exportSceneIR` round-trip, and exposed `RectAreaLight` in `bary/three` with automatic `WebGLRenderer` sync.

## [2.4.27] - 2026-12-28

### Added — Physical Thin-Lens Linear HDR Bokeh Depth of Field (16-Tap Golden-Angle Gather)
- **Linear HDR Bokeh Depth of Field (`packages/engine/src/renderer/{postprocess,pipeline}.ts`, `engine.ts`, `index.ts`)**:
  - Implemented physical 35mm full-frame thin-lens Circle-of-Confusion optics (`computeCircleOfConfusionPx(linearDepth, focusDistance, fStop, focalLengthMm, maxBlurPx, viewportHeight)`) and a uniform-safe 16-tap Golden-Angle Vogel Disk bokeh gather pass (`fs_dof`, supporting both 1× and 4× MSAA depth buffers) operating in linear HDR before Blender 5.3.1 AgX tone mapping and FXAA 3.11.
  - Depth-aware foreground scatter / background silhouette masking prevents out-of-focus backgrounds from bleeding onto focused foreground edges; lazily allocates the `rgba16float` `dofTex` ONLY when `dofEnabled: true` (**0 extra VRAM & 0 GPU passes when disabled, 0 B WASM growth**).
  - Forwarded `dofEnabled`, `dofFocusDistance`, `dofAperture`, `dofFocalLength`, `dofMaxBlur`, and `fxaaEnabled` through `EngineOptions` and `RendererOptions`.

## [2.4.26] - 2026-12-28

### Added — Architectural Optical Lens Shift (`shiftX` / `shiftY`) — 1:1 Blender & `bary` Camera Parity
- **Off-Axis Tilt-Shift Projection, Frustum Culling & Picking (`packages/engine/src/{math/types,scene/camera}.ts`, `index.ts`)**:
  - Exported `applyCameraLensShift(proj, aspect, shiftX, shiftY)` matching Blender & `bary-scene`'s exact sensor-fraction optical shift formula for both landscape and portrait viewports, enabling 2-point vertical perspective correction (parallel skyscrapers/architecture) with accurate off-axis GPU frustum culling and `screenPointToRay` picking.
  - Added `shiftX` / `shiftY` and `setLensShift(shiftX, shiftY)` to `PerspectiveCamera` and `bary/three` (`PerspectiveCamera` + `Raycaster.setFromCamera` + `WebGLRenderer.render`).
- **`BarySceneIR v1` & Standalone HTML Camera Shift Parity (`packages/engine/src/{ir/schema,ir/bridge,export/htmlExporter}.ts`)**:
  - Added validated optional `shiftX?: number` / `shiftY?: number` (`[-2, 2]`) to `IRCamera` with lossless `importSceneIR` / `exportSceneIR` round-trip and live WebGPU + Canvas3D off-axis projection in zero-CDN single-file HTML exports (**0 B WASM growth**).

## [2.4.25] - 2026-12-28

### Added — Official 25th-Patch Release: Standalone HTML `KHR_materials_dispersion` & Live Keyframe Animation Playback (`v2.4.21 → v2.4.25` Milestone)
- **Zero-CDN Standalone HTML 11/11 Khronos PBR Next & Live Animation (`packages/engine/src/export/htmlExporter.ts`)**:
  - Packed `KHR_materials_dispersion` cleanly into the existing vertex flag integer (`(dispQ << 2) | flags`, **0 B vertex stride growth** — stays `120 B`) and wired physical 3-channel Fraunhofer RGB Snell refraction with TIR fallback into the embedded WebGPU Cook-Torrance GGX + Blender 5.3.1 AgX Punchy shader (zero extra sky evaluations when `dispersion == 0`).
  - Added built-in **live `BarySceneIR v1` Keyframe Animation Playback** (`step` / `linear` / Hermite `cubic` + shortest-path normalized quaternion SLERP, Play/Pause toolbar control, automatic hierarchical world-matrix recomputation & GPU vertex upload for both WebGPU and Canvas3D fallback; zero per-frame overhead on static scenes), staying cleanly under `< 40 KB` raw HTML (`< 15 KB` gzip) with **0 B WASM growth**.
- **Cumulative `v2.4.21 → v2.4.25` Release Highlights**:
  - **11/11 Khronos PBR Next (`v2.4.21`)**: `KHR_materials_dispersion` Rust WASM parser, zero-growth `160 B` `MaterialTable`, 3-channel chromatic refraction across all 3 WebGPU PBR shaders, `BarySceneIR v1`, and `bary/three`.
  - **Single-Draw-Call GPU Instancing (`v2.4.22`)**: glTF 2.0 `EXT_mesh_gpu_instancing` Rust WASM parser with parent-index preservation and `<= 250k` safety cap (1:1 interop with `bary 2.5.22`).
  - **FXAA 3.11 Post-Tonemap AA (`v2.4.23`)**: Timothy Lottes Rec.601 perceptual-luma FXAA 3.11 with lazy `rgba8unorm` LDR allocation (0 extra VRAM when disabled).
  - **`BarySceneIR v1` Keyframe Animation Tracks (`v2.4.24`)**: Validated `IRAnimationClip` / `IRAnimationChannel` schema + deterministic binary-search SLERP/Hermite evaluator (`evaluateIRAnimationChannel` & `applyIRAnimationAt`, 1:1 interop with `bary 2.5.24`).
  - **Standalone HTML Dispersion + Live Animation (`v2.4.25`)**: Complete offline `< 40 KB` animated 11/11 Khronos PBR WebGPU viewer in **`82.66 KB` gzip WASM** (`<= 85 KB` budget)!

## [2.4.24] - 2026-12-28

### Added — `BarySceneIR v1` Keyframe Animation Tracks (`IRAnimationClip` / `IRAnimationChannel`) & Deterministic SLERP Evaluator
- **Validated Keyframe Animation Schema (`packages/engine/src/ir/schema.ts`)**:
  - Added optional `animations?: IRAnimationClip[]` to `BarySceneIR v1` (`translation`, `rotation`, `scale` channels with `linear`, `step`, and Hermite `cubic` interpolation, monotonic timestamp validation, exact stride checking, valid `nodeId` enforcement, and canonical ID sorting).
- **Deterministic SLERP/Hermite Evaluator & Lossless Bridge (`packages/engine/src/ir/bridge.ts`, `index.ts`)**:
  - Exported `evaluateIRAnimationChannel` (binary-search keyframe lookup, exact smoothstep Hermite `cubic` matching `bary-scene`, and shortest-path normalized quaternion SLERP) and `applyIRAnimationAt` (writes evaluated transforms directly to live WASM `EntityHandle`s with looping support) while preserving `animations` losslessly across `exportSceneIR` (**0 B WASM growth**).

## [2.4.23] - 2026-12-28

### Added — FXAA 3.11 Post-Tonemap Sub-Pixel & Specular Edge Anti-Aliasing
- **Timothy Lottes FXAA 3.11 Pipeline (`packages/engine/src/renderer/{postprocess,pipeline}.ts`, `index.ts`)**:
  - Added post-tonemap **FXAA 3.11** (`fs_composite_luma` packing Rec.601 sRGB perceptual luminance into alpha + `fs_fxaa` uniform-safe `textureSampleLevel` 3×3 gradient orientation, quadratic sub-pixel blend `0.75`, and 4-step `1.5..8.0`-texel dual-direction end-of-edge search).
  - Lazily allocates the intermediate `rgba8unorm` LDR target ONLY when `fxaaEnabled` is `true` (0 extra VRAM when disabled; automatically enabled by default when `antialias: false` / `sampleCount === 1`, and optionally combinable with 4× MSAA to smooth specular/bloom/alpha-mask aliasing), exported `computePerceptualLuma`, with **0 B WASM growth** (`82.66 KB` gzip).

## [2.4.22] - 2026-12-28

### Added — glTF 2.0 `EXT_mesh_gpu_instancing` Rust WASM Parser & Single-Draw-Call GPU Instancing
- **Zero-ABI-Bloat `EXT_mesh_gpu_instancing` Support (`crates/bary-core/src/gltf.rs`)**:
  - Parsed Khronos `EXT_mesh_gpu_instancing` (`TRANSLATION`, `ROTATION`, `SCALE` flexible/normalized accessors with unit-quaternion normalization, attribute count validation, and `<= 250,000` instance safety cap).
  - Preserved the original glTF node index as a transform group parent (zero breakage to keyframe animations, skins, or child hierarchies) and appended `N` shared-primitive child `ParsedNode`s with exact accumulated `world_determinant` & `negative_scale` parity so `bary-web` batches all `N` instances into a **single WebGPU `drawIndexed` instanced call** with **0 new WASM exports**!

## [2.4.21] - 2026-12-28

### Added — glTF 2.0 `KHR_materials_dispersion` (Chromatic Glass Dispersion) — 11/11 Khronos PBR Next Extensions!
- **Rust WASM Parser & Zero-Growth Packing (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`, `scene/material.ts`, `wasm/kernel.ts`)**:
  - Parsed `KHR_materials_dispersion.dispersion` (`20 / AbbeNumber`, clamped `0..20`) in the Rust WASM GLB kernel using the reserved `out[35]` ABI slot and packed it directly into `MaterialGPU::anisotropyParams.w` (**0 B GPU struct growth** — stays `160 B = 10 × vec4<f32>`, while CPU-side `anisotropyRotations` preserves exact `anisotropyRotationOf()`).
  - Exported `computeDispersionIors(ior, dispersion)` and added `MaterialTable.dispersionOf(id)`.
- **3-Channel Chromatic Refraction Shaders, `BarySceneIR v1` & `bary/three` (`renderer/shaders.ts`, `scene/gltf.ts`, `ir/{schema,bridge}.ts`, `compat/three.ts`)**:
  - Added physical Fraunhofer RGB IOR dispersion (`halfSpread = (ior - 1) * 0.025 * dispersion`, per-channel Snell `refract` with TIR fallback and strictly achromatic reflection) across all 3 WebGPU PBR shaders (both Cinema HDR PMREM and Direct-SDR fast-path, zero extra texture samples when `dispersion == 0`).
  - Wired `IRMaterial.dispersion` lossless round-trip in `BarySceneIR v1` and `MeshPhysicalMaterial.dispersion` in `bary/three` — achieving **11/11 Khronos PBR Next extensions**!

## [2.4.20] - 2026-12-28

### Added — Official 20th-Patch Release: Full 10/10 Khronos PBR `BarySceneIR v1` + Standalone HTML Beer-Lambert Parity (`v2.4.16 → v2.4.20` Milestone)
- **`BarySceneIR v1` `KHR_materials_volume` Schema & Lossless Bridge (`packages/engine/src/ir/{schema,bridge}.ts`)**:
  - Added `thicknessFactor`, `attenuationDistance`, and `attenuationColor` to `IRMaterial` with strict finite/range validation and full bidirectional `importSceneIR` / `exportSceneIR` (both bound and raw modes) — completing **10/10 core Khronos PBR extensions** losslessly across BOTH `.glb` AND `.bary.json` (1:1 cross-repo parity with `bary v2.5.20`).
- **Standalone Zero-CDN HTML Viewer Beer-Lambert Colored Glass (`packages/engine/src/export/htmlExporter.ts`)**:
  - Added volumetric Beer-Lambert absorption (`exp(log(attenuationColor) * min(opticalDepth / max(ndv, 0.35), 24.0))`) to both the single-file WebGPU Cook-Torrance GGX + AgX Punchy shader (`@location(7) vol: vec4f`) and the Canvas3D fallback — **0 B WASM growth** (`81.51 KB` gzip) and `< 40 KB` raw standalone HTML.
- **Cumulative `v2.4.16 → v2.4.20` Release Highlights**:
  - **Standalone HTML Cinema Upgrade (`v2.4.16`)**: Cook-Torrance GGX + Multi-Scatter GGX + Blender 5.3.1 25-Stop AgX Punchy + 8 local Point/Spot lights + KHR PBR in `< 40 KB` zero-CDN single-file HTML.
  - **Standard glTF 2.0 `cameras` Interop (`v2.4.17`)**: Rust WASM `perspective`/`orthographic` camera parser + `applyGlbCamera` / `InstantiateGLBOptions.applyCamera` for 1:1 shot framing with Blender & headless `bary`.
  - **`KHR_materials_volume` Beer-Lambert Glass (`v2.4.18`)**: Rust WASM parser, 160 B `MaterialTable`, all 3 WebGPU PBR shaders, and `bary/three` `MeshPhysicalMaterial` volume parity (**10/10 core Khronos PBR extensions**).
  - **Tangent-Plane 12-Tap Horizon SSAO + 3×3 Joint Bilateral Depth Filter (`v2.4.19`)**: Eliminates sloped-surface self-occlusion striping and foreground/background silhouette halo bleeding (`rgba16float` depth-packed SSAO).
  - **Full 10/10 Khronos `BarySceneIR v1` & HTML Beer-Lambert Parity (`v2.4.20`)**: Lossless `.bary.json`, `.glb`, and zero-CDN `.html` volumetric glass parity in **`81.51 KB` gzip WASM** (`<= 85 KB` budget)!

## [2.4.19] - 2026-12-28

### Upgraded — Tangent-Plane 12-Tap Horizon SSAO & 3×3 Joint Bilateral Depth-Aware Filter (Zero Halo Bleeding)
- **Min-Slope Tangent-Plane 12-Tap Golden-Angle SSAO (`packages/engine/src/renderer/postprocess.ts`)**:
  - Upgraded `fs_ssao` (both single-sample and MSAA depth targets) from an 8-tap flat depth-step check to a **12-tap Golden-Angle spiral** horizon estimator with **one-sided min-slope tangent-plane reconstruction** (`zPlane = z0 + dzdx * ox + dzdy * oy`), eliminating self-occlusion striping on sloped floors/ramps while preserving crisp interior crevices.
  - Upgraded the half-resolution intermediate SSAO target (`ssaoTex`) to `rgba16float` packing `(ao, linearDepthMeters)` with zero extra bind-group slots and **0 B WASM growth**.
- **3×3 Joint Bilateral Depth-Aware Filter (`packages/engine/src/renderer/postprocess.ts`, `index.ts`)**:
  - Replaced the blind 5-tap box blur in `fs_ssao_blur` with an exact `textureLoad` **3×3 Gaussian-spatial × exponential-depth bilateral filter** (`exp(-|z_i - z_0| / max(|z_0| * 0.045, 0.08))`), eliminating dark SSAO halo bleeding across sharp foreground/background silhouettes, and exported `computeBilateralDepthWeight`.

## [2.4.18] - 2026-12-28

### Added — glTF 2.0 `KHR_materials_volume` (Beer-Lambert Volumetric Colored Glass Absorption) & `bary/three` Volume Parity
- **Rust WASM glTF Parser & 160 B `MaterialTable` (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`, `scene/material.ts`, `wasm/kernel.ts`)**:
  - Parsed `KHR_materials_volume` (`thicknessFactor`, `attenuationDistance`, `attenuationColor`) in the Rust WASM GLB kernel and packed precomputed Beer-Lambert optical depth (`thickness / attenuationDistance`) alongside linear `attenuationColor` into `MaterialGPU::volumeParams` (`160 B = 10 × vec4<f32>`, 16-byte WGSL aligned).
  - Exported `computeBeerLambertAttenuation(attenuationColor, thickness, attenuationDistance)` and added `MaterialTable` getters `thicknessOf`, `attenuationDistanceOf`, and `attenuationColorOf`.
- **Beer-Lambert Colored Glass Shaders & `bary/three` (`renderer/shaders.ts`, `scene/gltf.ts`, `compat/three.ts`)**:
  - Applied exact Khronos Beer-Lambert absorption `exp(log(attenuationColor) * (opticalDepth / max(NdotV, 0.35)))` (with physically deeper grazing saturation on curved gems/bottles) to refracted transmission across all 3 WebGPU PBR shaders (both Cinema HDR PMREM and Direct-SDR fast-path) and wired `MeshPhysicalMaterial.thickness`, `attenuationDistance`, and `attenuationColor` in `bary/three` — completing **10/10 core Khronos PBR extensions**!

## [2.4.17] - 2026-12-28

### Added — Standard glTF 2.0 `cameras` Bidirectional Interop (`perspective` & `orthographic`) + `applyCamera` Framing
- **Rust WASM glTF 2.0 Camera Parser (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`, `packages/engine/src/wasm/kernel.ts`)**:
  - Parsed standard glTF 2.0 `"cameras"` definitions (`perspective` `yfov`/`aspectRatio`/`znear`/`zfar` including infinite `zfar = 0`, and `orthographic` `xmag`/`ymag`/`znear`/`zfar`) plus per-node `"camera"` bindings with out-of-bounds index clamping (`cameraIndex`).
- **Scene GLB Camera Extraction & Framing (`packages/engine/src/scene/gltf.ts`, `packages/engine/src/index.ts`)**:
  - Extracted world-space `LoadedGlbCamera` poses (eye `position`, glTF 2.0 §3.7.3.1 `-Z` `forward`, `+Y` `up`, and `target`) on `GLBInstance.cameras` & `LoadedGLBResult.cameras`, exported `applyGlbCamera(camera, glbCam)`, and added `InstantiateGLBOptions.applyCamera?: boolean | number` for seamless 1:1 shot framing when importing `.glb` scenes exported from Blender, headless `bary v2.5.15+`, or Three.js.

## [2.4.16] - 2026-12-28

### Upgraded — Standalone Zero-CDN HTML Viewer Cinema Upgrade (`Cook-Torrance GGX` + `AgX Punchy` + Multi-Light + Full KHR PBR)
- **Physical WebGPU PBR Pipeline in Single-File HTML Exporter (`packages/engine/src/export/htmlExporter.ts`)**:
  - Replaced legacy Blinn-Phong (`specPow`) + ACES + `pow(1/2.2)` single-directional shader with **Cook-Torrance GGX PBR + Multi-Scatter GGX** energy compensation, **exact Blender 5.3.1 25-Stop AgX Punchy + IEC 61966-2-1 sRGB** tone mapping, and an analytical studio softbox dome IBL (`envDome`).
  - Added **multi-light shading** supporting the primary directional key light plus up to **8 local `point` and `spot` lights** with Khronos smooth inverse-square distance attenuation and spotlight cone falloff (`innerConeDeg`/`outerConeDeg`).
  - Added full standalone Khronos material support: `KHR_materials_unlit`, `KHR_materials_clearcoat` dual-lobe with base attenuation, `KHR_materials_sheen` (Charlie microfiber), `KHR_materials_specular` + `KHR_materials_ior`, `KHR_materials_transmission` (Snell `refract` glass pass with separate alpha-blended pipeline & Fresnel edge alpha), `alphaMode: 'mask'` (`discard`), and `doubleSided` normal flipping.
  - Upgraded the **Canvas3D fallback** with exact IEC sRGB, AgX tone mapping, `unlit`, `alphaMode: 'mask'`, `doubleSided`, transmission transparency, and multi-light point/spot shading — **0 B WASM growth** while keeping exported single-file HTML comfortably `< 40 KB` raw (`< 15 KB` gzip).

## [2.4.15] - 2026-12-28

### Added — Official 15th-Patch Release: `KHR_materials_transmission` (Snell-Refracted PMREM Glass IBL) + Cumulative `v2.4.11 → v2.4.15` Milestone
- **glTF 2.0 `KHR_materials_transmission` & Physical Glass Refraction (`crates/bary-core/src/gltf.rs`, `scene/material.ts`, `ir/bridge.ts`, `renderer/shaders.ts`)**:
  - Parsed `KHR_materials_transmission.transmissionFactor` in Rust WASM with automatic transparent-pass routing (`ALPHA_BLEND`), packed into `MaterialGPU::iridescenceParams.w` (**0 B GPU struct growth**, `144 B` unchanged), wired full `BarySceneIR v1` round-trip (`importSceneIR`/`exportSceneIR` & `bary/three` `MeshPhysicalMaterial.transmission`), and implemented physical Snell-law `refract(-V, N, 1/ior)` PMREM cubemap IBL with Total Internal Reflection fallback and Fresnel-driven edge opacity across all WebGPU PBR shaders.
- **Cumulative `v2.4.11 → v2.4.15` Release Highlights**:
  - **`KHR_materials_specular`** exact dielectric `F0`/`F90` tinting & intensity + `bary/three` sheen/specular parity (`v2.4.11`)
  - **Contact-Hardening PCSS Soft Shadows (Fernando 2005)** in strict uniform control flow + `shadowSoftness` / `DirectionalLight.shadow.radius` (`v2.4.12`)
  - **`KHR_materials_iridescence`** Belcour & Barla (2017) analytical thin-film Airy interference (`v2.4.13`)
  - **`KHR_materials_anisotropy`** Burley/Heitz anisotropic GGX + Filament bent-normal PMREM IBL & full 7-KHR `BarySceneIR v1` parity (`v2.4.14`)
  - **`KHR_materials_transmission`** physical dielectric glass refraction & Fresnel alpha — **all 9 core Khronos PBR extensions + 12 total glTF 2.0 extensions** in **`~80.7 KB` gzip WASM** (`<= 85 KB` budget)!

## [2.4.14] - 2026-12-28

### Added — glTF 2.0 `KHR_materials_anisotropy` (Burley/Heitz Anisotropic GGX + Bent-Normal IBL) & Full 7-KHR `BarySceneIR v1` Parity
- **Rust WASM glTF Parser & Material Table (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`, `scene/material.ts`, `wasm/kernel.ts`)**:
  - Parsed `KHR_materials_anisotropy` (`anisotropyStrength`, `anisotropyRotation`) in Rust WASM and packed precomputed `(strength, cos(rot), sin(rot), rot)` into `MaterialGPU::anisotropyParams` (`144 B = 9 × vec4<f32>`, zero per-fragment trig in WGSL).
- **Anisotropic GGX Microfacet BRDF & Bent-Normal PMREM IBL (`packages/engine/src/renderer/shaders.ts`)**:
  - Implemented Khronos/Burley anisotropic roughness (`at = mix(a, 1, s²)`, `ab = a`), `distributionGGXAniso`, height-correlated Smith `visibilityGGXAniso`, and Filament `anisoBentReflect` across `PBR_UNTEXTURED_WGSL`, `PBR_WGSL`, and `PBR_SKINNED_WGSL` using MikkTSpace `(T, B)` frames — authentic brushed titanium, satin gold, and watch-dial highlights with zero extra texture fetches.
- **`bary/three` & Full 7-KHR `BarySceneIR v1` Parity (`compat/three.ts`, `ir/{schema,bridge}.ts`)**:
  - Added `MeshPhysicalMaterial.anisotropy` & `anisotropyRotation` and wired full bidirectional `BarySceneIR v1` round-trip for `specularFactor`, `specularColor`, `iridescence`, `iridescenceIor`, `iridescenceThickness`, `anisotropy`, and `anisotropyRotation` (1:1 parity with `bary v2.5.13+`).

## [2.4.13] - 2026-12-28

### Added — glTF 2.0 `KHR_materials_iridescence` (Belcour & Barla 2017 Thin-Film Interference) & `bary/three` Iridescence Parity
- **Rust WASM glTF Parser & 128 B Cache-Line Material Table (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`, `scene/material.ts`, `wasm/kernel.ts`)**:
  - Parsed `KHR_materials_iridescence` (`iridescenceFactor`, `iridescenceIor`, `iridescenceThicknessMinimum/Maximum`) in the Rust WASM kernel and aligned `MaterialGPU` cleanly to `128 B` (`8 × vec4<f32>`, exact 64-byte GPU cache-line multiple).
- **Belcour & Barla (2017) Analytical Thin-Film Airy Interference (`packages/engine/src/renderer/shaders.ts`)**:
  - Implemented `evalIridSensitivity` and `evalIridescence` across both direct lighting (`VdotH` half-angle interference) and Fdez-Agüera split-sum PMREM IBL (`NdotV` thin-film reflectance) in all WebGPU PBR shaders (1:1 physical parity with headless `bary v2.5+`).
- **`bary/three` Drop-In Layer (`packages/engine/src/compat/three.ts`)**:
  - Added `MeshPhysicalMaterial.iridescence`, `iridescenceIOR`, and `iridescenceThicknessRange` mapped directly to `toBaryDescriptor()`.

## [2.4.12] - 2026-12-28

### Added — Contact-Hardening PCSS Soft Shadows (Fernando 2005) & `bary/three` `DirectionalLight.shadow.radius`
- **Contact-Hardening PCSS Pipeline (`packages/engine/src/renderer/shaders.ts`, `pipeline.ts`)**:
  - Upgraded `sampleShadowVogel12` across `PBR_UNTEXTURED_WGSL`, `PBR_WGSL`, and `PBR_SKINNED_WGSL` from fixed-radius PCF to a 3-stage **Percentage-Closer Soft Shadows (PCSS)** kernel: an 8-tap Interleaved-Gradient-Noise Vogel blocker search via `textureLoad(shadowMap, bCoord, 0)` (zero extra bindings), orthographic blocker-to-receiver penumbra estimation (`0.85` texels razor-sharp at contact, scaling smoothly to `11.0 * softness` texels at distance), and a 12-tap Vogel Disk PCF kept in strict WebGPU uniform control flow.
  - Added configurable `DirectionalLightConfig.shadowSoftness` (default `1.0`, `0..4`, packed into `dirLightDir.w` with **0 B uniform buffer growth** and **0 B WASM growth**), exported `computePcssPenumbraTexels`, and wired `DirectionalLight.shadow.radius` in `bary/three`.

## [2.4.11] - 2026-12-27

### Added — glTF 2.0 `KHR_materials_specular` (Exact Dielectric F0/F90 Tinting & Intensity) & `bary/three` `MeshPhysicalMaterial` Sheen/Specular Parity
- **Rust WASM glTF Parser & Material Table (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`, `scene/material.ts`, `wasm/kernel.ts`)**:
  - Parsed `KHR_materials_specular` (`specularFactor`, `specularColorFactor`) in the Rust WASM glTF kernel and expanded `MaterialGPU` cleanly to `112 B` (`7 × vec4<f32>`, 16-byte aligned).
- **Exact Khronos Specular F0/F90 BRDF & IBL (`packages/engine/src/renderer/shaders.ts`)**:
  - Implemented `fresnelSchlickF90` with `dielectricF0 = min(iorF0 * specularColor, 1.0) * specularFactor` and `F90 = mix(specularFactor, 1.0, metallic)` across both direct lighting and Fdez-Agüera split-sum PMREM IBL — accurately reproducing Blender 5.3.1 Principled BSDF `Specular IOR Level` & `Specular Tint` (including `specularFactor = 0` ultra-matte dielectrics with zero grazing plastic rim).
- **`bary/three` Drop-In Layer (`packages/engine/src/compat/three.ts`)**:
  - Wired `MeshPhysicalMaterial.specularIntensity`, `specularColor`, `sheen`, `sheenColor`, and `sheenRoughness` directly into `toBaryDescriptor()`.

## [2.4.10] - 2026-12-27

### Added & Fixed — Official 10th-Patch Release: Full KHR PBR & SpotLight `BarySceneIR v1` Bridge + Cumulative `v2.4.1 → v2.4.10` Milestone
- **Cross-Repo `BarySceneIR v1` Full KHR PBR & `SpotLight` Parity (`packages/engine/src/ir/{schema,bridge}.ts`)**:
  - Extended `IRMaterial` validation and `importSceneIR` / `exportSceneIR` to losslessly preserve `emissiveStrength`, `ior` (including Khronos `0`), `unlit`, `clearcoat`, `clearcoatRoughness`, `sheen` / `sheenColor`, and `sheenRoughness` cleanly between headless `bary v2.5.10` and `bary-web v2.4.10`.
  - Fixed `importSceneIR` / `exportSceneIR` silently downgrading `kind: 'spot'` lights to omnidirectional point lights; spot lights now preserve exact `direction`, `innerConeDeg`, and `outerConeDeg` end-to-end.
- **Cumulative `v2.4.1 → v2.4.10` Release Highlights**:
  - **Blender 5.3.1 25-Stop AgX / AgX Punchy / Neutral Tone Mapping + IEC sRGB** (`v2.4.1`)
  - **`KHR_materials_emissive_strength`, `KHR_materials_ior`, `KHR_materials_unlit`** (`v2.4.2`)
  - **`KHR_materials_clearcoat` Dual-Lobe BRDF + Secondary PMREM IBL** (`v2.4.3`)
  - **Zero-Dependency Radiance `.hdr` (RGBE) Decoder & In-Place GPU Equirectangular PMREM IBL** (`v2.4.4`)
  - **`KHR_lights_punctual` (`directional`/`point`/`spot`, CIE 683 lm/W) & `bary/three` `SpotLight`** (`v2.4.5`)
  - **Rust WASM Exact Triangle-Level Linear BVH2 Mesh Raycaster (`O(log N)` + Normal & Triangle Index)** (`v2.4.6`)
  - **Live PMREM HDRI Skybox (`backdropMode: 'hdri'`, blur/intensity/yaw) & 4× Sharper `256×256` Cubemaps** (`v2.4.7`)
  - **Resolution-Independent Adaptive Bloom Pyramid (Karis + 13-Tap Jimenez) & WASM Diet** (`v2.4.8`)
  - **Fdez-Agüera Multi-Scattering GGX Energy Compensation & `KHR_materials_sheen` (Charlie Microfiber)** (`v2.4.9`)
  - **WASM Footprint**: **`194.96 KB raw | 79.83 KB gzip`** (`<= 85 KB` budget, 40/40 Rust + 71/71 Vitest PASS).

## [2.4.9] - 2026-12-27

### Added & Fixed — Fdez-Agüera Multi-Scattering GGX Energy Compensation, `KHR_materials_sheen` (Charlie Microfiber) & Direct-SDR SpotLight Parity
- **Fdez-Agüera (2019) / Turquin Multi-Scattering GGX Energy Compensation (`packages/engine/src/renderer/shaders.ts`)**:
  - Upgraded Split-Sum PMREM IBL and direct-light GGX BRDF across all WebGPU PBR shaders to reuse the exact `brdfLut` single-scattering directional albedo `Ess = brdf.x + brdf.y` with zero extra texture fetches (`FmsEms = Fms * (1 - Ess)`), eliminating the ~40% dark-metal energy loss on rough gold, titanium, and copper surfaces (1:1 parity with `bary v2.5.9` and Blender Cycles).
- **glTF 2.0 `KHR_materials_sheen` (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`, `scene/material.ts`, `renderer/shaders.ts`)**:
  - Parsed `KHR_materials_sheen` (`sheenColorFactor`, `sheenRoughnessFactor`) in the Rust WASM glTF kernel, expanded `MaterialGPU` cleanly to `96 B` (`6 × vec4<f32>`, 16-byte aligned), and implemented the Estevez & Kulla (SIGGRAPH 2017) Charlie microfiber NDF + Neubelt visibility + directional-albedo energy conservation (`sheenScale`) across direct lights & PMREM IBL.
- **Direct-SDR Fast-Path `SpotLight` Fix (`packages/engine/src/renderer/shaders.ts`)**:
  - Fixed `PBR_UNTEXTURED_WGSL` `fs_main_sdr` omitting `KHR_lights_punctual` spot cone angular attenuation (`pl.spotParams.y > 0.5`).

## [2.4.8] - 2026-12-27

### Added & Optimized — Resolution-Independent Adaptive Cinema Bloom Pyramid (Karis + 13-Tap Jimenez) & Rust WASM Size Diet
- **Resolution-Independent Adaptive Bloom Pyramid (`packages/engine/src/renderer/postprocess.ts`)**:
  - Replaced the fixed 4-level 5-tap bloom chain (whose halo radius shrank 2× on 4K/Retina displays) with an adaptive `4..7`-level pyramid (`computeBloomMipLevels`) converging to the exact same `60×33` coarsest grid across 1080p, 4K, and 8K viewports (parity with headless `bary v2.5.2`).
  - Upgraded `fs_bloom_prefilter` with **Karis 4-quadrant luminance-weighted averaging** to eliminate sub-pixel specular firefly shimmer, upgraded `fs_bloom_down` to the **13-tap Jimenez (SIGGRAPH 2014) dual-box kernel** (eliminating diamond ringing artifacts), and normalized additive tent upsample energy (`3.0 / steps`) so perceptual glow brightness stays identical across resolutions.
- **Rust WASM Size Optimization (`Cargo.toml`)**:
  - Switched `[profile.release]` to `opt-level = "s"` with full LTO, reclaiming substantial gzip headroom well below the `85 KB` budget while preserving 39/39 Rust & 70/70 Vitest tests.
- **Tests (`packages/engine/src/bloom-pyramid.test.ts`)**:
  - Added Vitest tests verifying identical `60×33` coarsest mip grid across 1080p/4K/8K, Karis + 13-tap Jimenez shader emission, dynamic mip allocation (`4`/`5`/`6` levels), and full `encodePostProcess` uniform slot safety.

## [2.4.7] - 2026-12-27

### Added — Live PMREM HDRI Environment Skybox (`backdropMode: 'hdri'`) & 4× Sharper `256×256` PMREM Cubemaps
- **PMREM HDRI Environment Skybox (`packages/engine/src/renderer/{shaders.ts,pipeline.ts,ibl.ts}`)**:
  - Added `'hdri'` to `BackdropMode` (`'sky' | 'studio' | 'hdri'`) alongside `backgroundBlurriness` (`0..1` continuous PMREM mip LOD), `backgroundIntensity` (linear radiance scale), and `backgroundRotation` (real-time Y-axis yaw in radians) across both Linear HDR Cinema and Direct-SDR fast-path sky pipelines.
  - Bound `ibl.envView` (`texture_cube<f32>`) & `ibl.sampler` directly into `SKY_WGSL` so runtime `scene.setHDRI()` / `loadHDRI()` / `resetHDRI()` calls update the skybox in-place with zero bind-group rebuilds.
  - Added `asBackground`, `backgroundBlurriness`, `backgroundIntensity`, and `backgroundRotation` options on `SetEnvironmentHDROptions` (e.g. `scene.setHDRI(hdr, { asBackground: true, backgroundBlurriness: 0.15 })`) and preserved all background settings across automatic `device.lost` recovery (`getRendererOptionsSnapshot()`).
- **4× Sharper PMREM Specular Cubemap (`packages/engine/src/renderer/ibl.ts`)**:
  - Upgraded PMREM specular cubemap face resolution from `128×128×6` to `256×256×6` (6 mips: 256→8) and enabled direct sharp mip-0 lookup in the procedural studio prefilter too — giving 4× crisper mirror chrome reflections and crisp HDRI skyboxes with **0 B WASM footprint growth** (`83.52 KB` gzip).
- **Tests (`packages/engine/src/hdri-skybox.test.ts`)**:
  - Added Vitest tests verifying `SKY_WGSL` cubemap bindings, 16-byte aligned `SceneUniforms` (`368 B`), `packBackdropModeId` / `computeBackgroundMipLod`, `256×256×6` IBL texture creation, and `asBackground` state transitions.

## [2.4.6] - 2026-12-27

### Added — Rust WASM Exact Triangle-Level SAH-BVH2 Mesh Raycaster (`O(log N)` Picking + Surface Normal & Triangle Index)
- **Linear 8-Bin SAH-BVH2 & Möller–Trumbore Kernel (`crates/bary-core/src/{raycast,world}.rs`, `crates/bary-wasm/src/lib.rs`)**:
  - Replaced sphere-only raycasting with a two-stage broadphase (ray-inside-sphere safe SoA bounding spheres) + narrowphase compact flat Linear 8-bin SAH-BVH2 per `meshId`, transforming rays into entity local space via `Mat4::inverse()` (exact under arbitrary rotation, non-uniform & negative scale) and returning exact world-space hit point, facing surface normal, and zero-based `triangleIndex` (`-1` on sphere fallback).
  - Exposed `world_register_mesh_bvh` and `world_set_mesh` in WASM ABI and expanded `world_raycast` backward-compatibly from 4 → 8 floats (`[distance, px, py, pz, nx, ny, nz, triangleIndex]`).
- **Automatic Engine Integration (`packages/engine/src/wasm/kernel.ts`, `scene/scene.ts`)**:
  - `Scene.registerGeometry()` automatically builds and registers the Rust WASM SAH-BVH2 once per unique geometry (`Geometries.*` and loaded `.glb` meshes), and `Scene.spawn()` / `spawnBatch()` automatically associate entities with their mesh BVH — so clicking through a torus hole, archway, or concave shell picks objects behind it accurately instead of hitting the bounding sphere!
- **Tests (`crates/bary-core/src/raycast.rs`, `packages/engine/src/bvh-raycast.test.ts`)**:
  - Added Rust & Vitest end-to-end WASM tests verifying torus-center hole passthrough, exact solid-ring hit distance & normal, rotated/scaled cube triangle precision, and sphere fallback compatibility.

## [2.4.5] - 2026-12-27

### Added — glTF 2.0 `KHR_lights_punctual` Import (`directional`, `point`, `spot`) & Native GPU `SpotLight`
- **Rust glTF Parser & WASM ABI (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`, `wasm/kernel.ts`)**:
  - Parsed top-level `extensions.KHR_lights_punctual.lights[]` (`directional`, `point`, `spot`, linear `color`, photometric `intensity`, `range`, `spot.innerConeAngle`, `spot.outerConeAngle`) and per-node `extensions.KHR_lights_punctual.light` references with bounds clamping.
  - Exposed `glb_light_count`, `glb_light_copy_f32` (8 floats), and node `light_index` in `glb_node_copy_meta` with zero extra heap copies.
- **Physical CIE `683 lm/W` Unit Parity & GPU `SpotLight` (`packages/engine/src/scene/lights.ts`, `renderer/shaders.ts`, `scene/gltf.ts`)**:
  - Added `KHR_LUMENS_PER_WATT = 683.0` and `khrPunctualToRadiometric()` aligning Blender 5.3.1 Cycles & `bary v2.5.4+` photometric glTF exports 1:1 with `bary-web`.
  - Expanded `PointLightGPU` cleanly from `32 B → 64 B` (`4 × vec4<f32>`, 16-byte aligned) to support both omnidirectional point lights and physical `SpotLight`s with exact Khronos `KHR_lights_punctual` inner/outer quadratic cone attenuation across all HDR & SDR PBR shaders.
  - Wired `GLBAsset.instantiate()` (`applyLights?: boolean`, default `true`) to extract exact world-space positions and rotated local `-Z` beam directions from the Rust SoA hierarchy and automatically populate `scene.lights`.
- **`bary/three` Drop-In Layer (`packages/engine/src/compat/three.ts`)**:
  - Added `SpotLight` (`color`, `intensity`, `distance`, `angle`, `penumbra`, `position`, `target`) mapped directly to `LightRig.addSpotLight()`.
- **Tests (`crates/bary-core/src/gltf.rs`, `packages/engine/src/khr-lights.test.ts`)**:
  - Added Rust & Vitest end-to-end WASM GLB tests verifying `KHR_lights_punctual` parsing, CIE 683 lm/W conversion, 64-byte `PointLightGPU` packing, `SpotLight` shader codegen, and `bary/three` `SpotLight` mapping.

## [2.4.4] - 2026-12-27

### Added — Zero-Dependency Radiance `.hdr` (RGBE) Decoder & GPU Equirectangular-to-PMREM Cubemap IBL
- **Radiance `.hdr` (RGBE) Codec & `f16` Packer (`packages/engine/src/renderer/hdr.ts`)**:
  - Implemented zero-dependency `parseRadianceHDR` & `encodeRadianceHDR` supporting `#?RADIANCE` / `#?RGBE`, `EXPOSURE=` scaling, all 4 orientation flips (`±Y ±X`), new-style adaptive 4-channel RLE (`[2, 2, hi, lo]`), legacy RLE, and uncompressed scanlines, with precomputed Greg Ward exponent LUT (decodes 4K `4096×2048` Poly Haven HDRIs in `< 35 ms`).
  - Added IEEE-754 binary16 `float32ToFloat16`, `packRgbaFloat32ToFloat16`, and `downsampleHdrToMaxDimension` so uploaded equirectangular HDRIs use universally filterable `rgba16float` textures without requiring the optional `float32-filterable` WebGPU feature or overflowing adapter `maxTextureDimension2D`.
- **In-Place GPU Equirectangular PMREM & Diffuse Irradiance (`packages/engine/src/renderer/ibl.ts`, `pipeline.ts`, `scene/scene.ts`)**:
  - Added `ENV_EQUIRECT_PREFILTER_WGSL` (64-sample Hammersley GGX specular PMREM across 6 faces × 6 roughness mips with direct sharp mirror lookup at mip 0, plus 128-sample cosine-weighted diffuse irradiance across 6 faces of `32×32×6`).
  - Exposed `scene.setHDRI(bytesOrImg, opts)`, `scene.loadHDRI(url, opts)`, `scene.resetHDRI()` (plus `renderer.setEnvironmentHDR`, `renderer.loadEnvironmentHDR`, `renderer.resetEnvironment`, and `IBLResources.setEnvironmentFromHDR`). Updates existing GPU cubemaps in-place with zero bind-group rebuilds and immediately destroys temporary textures/buffers (zero VRAM leaks).
- **Tests (`packages/engine/src/hdr-ibl.test.ts`)**:
  - Added 6 Vitest tests covering RLE & uncompressed `.hdr` roundtrips, HDR sun radiance `> 100`, `EXPOSURE` scaling, `+Y -X` orientation flipping, malformed payload `BaryAssetError('HDR_PARSE_FAILED')` guards, IEEE-754 `f16` conversion, 2×2 HDR downsampling, and leak-free GPU PMREM baking.

## [2.4.3] - 2026-12-27

### Added — glTF 2.0 `KHR_materials_clearcoat` Dual-Lobe PBR & Cubemap IBL
- **Rust glTF Parser & WASM ABI (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`)**:
  - Parsed `KHR_materials_clearcoat` (`clearcoatFactor` & `clearcoatRoughnessFactor`, clamped `[0, 1]`) and exposed both via `glb_material_copy_f32` (16 floats / exact 64 bytes) with zero extra heap allocations.
- **WebGPU Dual-Lobe Clearcoat BRDF & PMREM IBL (`packages/engine/src/renderer/shaders.ts`, `scene/{material,gltf}.ts`)**:
  - Wired `clearcoat` & `clearcoatRoughness` directly into `MaterialGPU.extParams.zw` (zero GPU buffer stride increase!), implemented energy-conserving base-layer coat attenuation (`1 - clearcoat * F_cc`), dedicated GGX clearcoat specular lobe (`evaluateClearcoatBRDF`) for directional & point lights, and secondary cubemap IBL reflection lobe sampled at `ccRough * MAX_IBL_LOD` across HDR & SDR shaders.
- **`bary/three` Drop-In Layer (`packages/engine/src/compat/three.ts`)**:
  - Forwarded `MeshPhysicalMaterial.clearcoat` and `MeshPhysicalMaterial.clearcoatRoughness` into `MaterialTable`.

## [2.4.2] - 2026-12-27

### Added — glTF 2.0 Material Extensions: `KHR_materials_emissive_strength`, `KHR_materials_ior` & `KHR_materials_unlit`
- **Rust glTF Parser & WASM ABI (`crates/bary-core/src/gltf.rs`, `crates/bary-wasm/src/lib.rs`)**:
  - Parsed `KHR_materials_emissive_strength` (`emissiveStrength >= 0`, default `1.0`), `KHR_materials_ior` (`ior == 0.0` zero-F0 matte or `ior >= 1.0`, default `1.5`), and `KHR_materials_unlit` (constant-color shading flag) directly in the zero-dependency Rust GLB parser and exposed them via `glb_material_copy_f32` / `glb_material_copy_i32`.
- **WebGPU PBR Pipeline & `MaterialTable` (`packages/engine/src/scene/{material,gltf}.ts`, `renderer/shaders.ts`)**:
  - Extended `MaterialGPU` backward-compatibly (`16 → 20` floats, preserving offsets `0..15` bit-for-bit) with `extParams = vec4(ior, emissiveStrength, clearcoat, clearcoatRoughness)` and `MAT_FLAG_UNLIT = 1 << 5`.
  - Computed physical dielectric Fresnel `F0 = ((ior - 1) / (ior + 1))^2` (exact `0.04` at default `ior = 1.5`, `0.0` at `ior = 0`, `0.17` for diamond `ior = 2.417`), HDR emissive scaling `emissive * emissiveStrength`, and `KHR_materials_unlit` lighting bypass across untextured, textured, and skeletal-skinned HDR & SDR shaders.
- **`bary/three` Drop-In Layer (`packages/engine/src/compat/three.ts`)**:
  - Forwarded `MeshPhysicalMaterial.ior` into `MaterialTable` and added `MeshBasicMaterial` mapped to `unlit: true`.
- **Tests (`crates/bary-core/src/gltf.rs`, `packages/engine/src/khr-materials.test.ts`)**:
  - Added Rust & Vitest end-to-end WASM GLB conformance tests verifying parsing, GPU packing, Fresnel `F0(ior)`, and shader codegen.

## [2.4.1] - 2026-12-27

### Added — Blender 5.3.1 25-Stop AgX / AgX Punchy Tone Mapping & IEC sRGB Parity with `bary`
- **Unified Tone Mapping Library (`packages/engine/src/renderer/tonemap.ts`)**:
  - Implemented the exact 25-stop Blender 5.3.1 calibrated **AgX Punchy** (`0`), **AgX Base** (`1`), **ACES Filmic** (`2`), and **Neutral** (`3`) tone mappers + IEEE-754 finite radiance guards + exact **IEC 61966-2-1 sRGB** transfer function (replacing approximate `pow(x, 1/2.2)`), matching headless `bary` (`postprocess.wgsl` / `cpu_pathtrace.rs`) 1:1.
  - Wired `toneMapping: 'agx-punchy' | 'agx' | 'aces' | 'neutral'` cleanly through zero-overhead padding slots (`SceneUniforms.shadowParams.w` for Direct SDR Fast-Path and `CompositeParams.extras.w` for HDR Cinema PostProcess) with `agx-punchy` as default.
  - Exposed official Three.js tone mapping constants (`NoToneMapping`, `LinearToneMapping`, `ReinhardToneMapping`, `CineonToneMapping`, `ACESFilmicToneMapping`, `CustomToneMapping`, `AgXToneMapping`, `NeutralToneMapping`) in `bary/three` (`compat/three.ts`) synced automatically into `WebGPURenderer`.
  - Added 7 unit tests in `packages/engine/src/tonemap.test.ts` verifying 25-stop monotonicity, achromatic balance (`< 1e-4`), HDR primary highlight desaturation, NaN/Inf resilience, IEC sRGB continuity, and WGSL embedding.

## [2.4.0] - 2026-12-25

Public Release-Ready milestone — production-hardening the `bary/three` Three.js drop-in compatibility layer, locking 100% field-by-field `bary-studio` ↔ `bary` (`bary.scene.v1`) cross-repo interoperability, shipping the reproducible 5-stage 30-second Killer Demo CLI, adding GitHub Actions CI with automated WASM size gates, and publishing bilingual (`EN` / `zh-CN`) release documentation.

### Added & Hardened
- **Hardened `bary/three` Drop-In Three.js Compatibility Layer (`packages/engine/src/compat/three.ts`)**:
  - Added color space and face-culling constants: `FrontSide`, `BackSide`, `DoubleSide`, `SRGBColorSpace`, `LinearSRGBColorSpace`, `NoColorSpace` (plus `WebGPURenderer.outputColorSpace`).
  - Upgraded `MeshPhysicalMaterial` extending `MeshStandardMaterial` with `transmission`, `ior`, `thickness`, `clearcoat`, `clearcoatRoughness`, `emissiveIntensity`, `alphaMode`, `alphaTest`, and `side: DoubleSide` → `doubleSided: true` mapping into Bary's `MaterialTable`.
  - Added `InstancedMesh` (`count`, `maxCount`, `setMatrixAt`, `getMatrixAt`, `setColorAt`, `getColorAt`, `instanceMatrix`, `instanceColor`, and idempotent `dispose`) synced into Bary's Rust WASM SoA auto-batching pipeline.
  - Added `Box3` (`min`, `max`, `isEmpty`, `makeEmpty`, `expandByPoint`, `expandByObject` / `setFromObject` supporting nested hierarchies & `InstancedMesh`, `intersectsBox`, `containsPoint`, `getSize`, `getCenter`, `union`, `applyMatrix4`, `clone`).
  - Added `Quaternion` and `Matrix4` (`elements`, `identity`, `determinant`, `compose`, `decompose` with exact **negative-scale parity preservation** across 1/2/3 negative axes and zero-scale singular safety, `multiply`, `multiplyMatrices`, `premultiply`, `invert`, `makeTranslation`, `makeScale`, `makeRotationFromQuaternion`).
  - Added `Raycaster` (`set`, `setFromCamera`, `intersectObject`, `intersectObjects`) implementing exact Ray-vs-OBB local-space slab intersection with negative-scale, nested hierarchy, visibility, `near`/`far`, and `InstancedMesh` `instanceId` support.
  - Added `Object3D.traverse(cb)`, `Object3D.getObjectByName(name)`, recursive subtree handle cleanup on `Object3D.remove(...)`, idempotent `dispose()` across `BufferGeometry`, materials, `Object3D`/`InstancedMesh`, and `WebGPURenderer`, and `DirectionalLight.shadow.normalBias` / `shadow.bias` forwarding to `LightRig`.
  - Added comprehensive test suite `packages/engine/src/compat-three.test.ts` (7 test suites covering every class and edge case).
- **100% Cross-Repo `bary-studio` ↔ `bary` (`bary.scene.v1`) Contract Parity (`packages/engine/src/ir/`, `packages/engine/src/export/htmlExporter.ts`, `packages/engine/src/cross-repo-interop.test.ts`)**:
  - Aligned `validateSceneIR` and `buildGeometryFromIR` with `bary-studio/crates/bary-io/src/bary_ir.rs`: accepts `bary-studio` HDRI sky presets (`studio_gradient`, `nishita_physical`, `studio_softbox_dome`, `night_city_glow`, `black_studio`, and HDRI asset paths), `BTreeMap`-ordered mixed `geometry.params` (`size` array, `icosphere` bool, `majorRadius`/`minorRadius`, `meshInline` `positions`/`normals`/`uvs`/`indices` arrays), and `directional` light `range: 0`.
  - Upgraded `buildGeometryFromIR` and standalone HTML viewer to reconstruct `meshInline` vertex/index buffers directly rather than collapsing to bounding-box proxies.
  - Added `packages/engine/src/cross-repo-interop.test.ts` verifying zero-drift round-tripping (`parseSceneIR` → `verifySceneIR` → `importSceneIR` → `exportSceneIR` → `exportSceneToHTMLWithMetrics`) and auto-fix on `bary-studio` wire payloads.
- **Reproducible 30-Second Killer Demo (`examples/killer-demo-30s.mjs` & `npm run demo:30s`)**:
  - Executes all 5 stages end-to-end (broken pedestal generation → deterministic `verifySceneIR` penetration/floating/quaternion/camera diagnostics → `autoFixSceneIR` + compact `bary.scene.patch.v1` diff → `100/100` re-verification → zero-CDN HTML export to `examples/out/bary-killer-demo.html` with `< 45 KB` raw / `< 15 KB` gzip & zero external URL assertions).
- **Production CI & Bilingual Public Release Kit**:
  - Added `.github/workflows/ci.yml` with `rust-wasm` (unit tests, Clippy `-D warnings`, release WASM build, `< 90 KB` gzip gate) and `engine-mcp-demo` (build, Vitest, `bary-mcp` JSON-RPC stdio smoke test, `npm run demo:30s`).
  - Added Simplified Chinese `README.zh-CN.md`, updated `README.md`, `packages/engine/README.md`, `ARCHITECTURE.md`, and published `docs/RELEASE_NOTES_v2.4.0.md`.

### Verified Test & Build Metrics
- Rust Workspace: **35 passed, 0 failed** (`cargo test --workspace`), **0 warnings** (`cargo clippy --workspace --all-targets -- -D warnings`).
- Engine Vitest Suite: **40 passed, 0 failed** across 5 test files (`engine.core.test.ts`, `ir-verify-mcp.test.ts`, `edge-cases.test.ts`, `compat-three.test.ts`, `cross-repo-interop.test.ts`).
- Compiled WASM Core: **`196.37 KB` raw | `78.00 KB` gzip** (`< 85 KB` budget, zero external Rust crate dependencies).
- 30-Second Killer Demo (`npm run demo:30s`): end-to-end **`24.32 ms`** (`score 10/100 → 100/100` in 1 iteration / `4` semantic patch ops); exported standalone HTML **`35.84 KB` raw (`36,699 B`) | `10.08 KB` gzip (`10,323 B`)**, `0` external CDN URLs.

---

## [2.3.0] - 2026-12-25

Production Edge-Case Hardening & Khronos glTF 2.0 Conformance release — systematically closing historical Three.js, WebGPU, and glTF 2.0 edge cases across the Rust/WASM kernel and WebGPU renderer while maintaining zero external Rust crate dependencies and a `78.00 KB` gzip WASM binary.

### Added & Hardened
- **Khronos glTF 2.0 Conformance & Zero-Panic Rust WASM Parser (`crates/bary-core`, `crates/bary-wasm`, `packages/engine/src/scene/gltf.ts`)**:
  - **Negative-Scale Determinant (`NegativeScaleTest`)**: Added exact `Mat4::determinant3x3()`, inverse-transpose `Mat4::normal_matrix3x3()`, `Mat4::transform_normal()`, automatic `FLAG_NEGATIVE_SCALE` (`1 << 3`) parity tracking in SoA `World` (including direct, inherited, and double-reflection cancellation), `ParsedNode.world_determinant`/`negative_scale`, `flip_triangle_winding()`, and `'cw'` frontFace WebGPU batching so mirrored single-sided and double-sided meshes render accurately without inside-out culling or double-flipped black shading.
  - **Full `accessor.sparse` Support (`SimpleSparseAccessor`)**: Implemented glTF 2.0 §3.6.2.3 sparse accessors (`5121` U8 / `5123` U16 / `5125` U32 sparse indices) both with and without base `bufferView` (zero-filled base patched with sparse overrides), strict bounds & overflow checks rejecting out-of-range sparse indices without panicking.
  - **Normal-Tangent Mirror & MikkTSpace-Style Generation (`NormalTangentTest` / `NormalTangentMirrorTest`)**: Preserved `TANGENT` `VEC4` handedness (`±1.0`) end-to-end into WGSL `B = cross(rawN, T) * (tangent.w * detSign)` and hardened area-weighted Lengyel/MikkTSpace Gram-Schmidt tangent generation + orthonormal fallback (0 NaN, guaranteed unit length).
  - **Morph Targets (`SimpleMorph` / `MorphStressTest`)**: Added `primitive.targets` (`POSITION`, `NORMAL`, `TANGENT` VEC3 deltas — including sparse target accessors) with `mesh.weights` and per-node `node.weights` override, recomputing finite unit normals, tangents, bounding spheres, and `aabb_min`/`aabb_max` bounds.
  - **Degenerate Geometry, `KHR_texture_transform`, Normalized Attributes & Adversarial GLB Defense**: Added `KHR_texture_transform` (`offset`, `rotation`, `scale`, `texCoord`), normalized U8/U16 `TEXCOORD_0` and `COLOR_0`, non-indexed & triangle-strip/fan meshes, epsilon guards for zero-area/collinear/duplicate-vertex triangles, JSON depth limit (`128`), `checked_add`/`checked_mul` offset validation, cyclic node graph detection (`GltfError::CyclicNodeGraph`), and verified 0 panics across a 70-case deterministic malformed GLB mutation corpus.
- **WebGPU Production Renderer Hardening (`packages/engine/src/renderer/`, `packages/engine/src/scene/`, `packages/engine/src/engine.ts`)**:
  - **Shadow Acne vs. Peter Panning**: Added configurable `DirectionalLightConfig.normalBias` (default `0.025`), slope- & texel-scaled `computeNormalBiasedShadowCoord` in WGSL, and `LightRig.fitShadowFrustumToAABB()` / `computeTightShadowFrustum()` with texel snapping to tightly enclose scene AABBs.
  - **Double-Sided Materials, Alpha Modes & Back-to-Front Transparency**: Normalized `'opaque' | 'mask' | 'blend'` string & numeric alpha modes on `MaterialTable`, enforced parity-aware `@builtin(front_facing)` normal flipping (`detParity`) and `alphaCutoff` `discard` in WGSL, and implemented a dedicated per-frame back-to-front view-space depth-sorted transparent pass (`sortTransparentDrawablesBackToFront`) with `depthWriteEnabled: false` and standard alpha blending.
  - **Strict sRGB vs. Linear Texture Color Space Policy**: Added `resolveTextureFormatForSemantic` / `isSrgbTextureSemantic` / `TextureManager.createTextureForSemantic` locking `rgba8unorm-srgb` for `baseColor`/`albedo`/`emissive` and linear `rgba8unorm` for `normal`/`metallicRoughness`/`occlusion`/`data`.
  - **Zero-Size (`0×0`) Resize Guard, `device.lost` Recovery & Idempotent `dispose()`**: Added `sanitizeSurfaceDimensions` and `BaryEngine.resize(w, h)` gracefully suspending on `0×0`/negative/`NaN`/oversized surfaces, wired `device.lost` & `uncapturederror` listeners with `onDeviceLost`/`onDeviceRestored`/`onUncapturedError` hooks and `recoverDevice()`, and ensured 100% idempotent double-`dispose()` across Engine, Renderer, PostProcessor, TextureManager, IBLResources, and WasmWorld.
  - **Static WGSL 16-Byte Alignment & Reserved-Keyword Verification**: Verified all 13 uniform/storage structs against exact 16-byte WGSL alignment & 256-byte dynamic-offset constraints and scanned every WGSL shader in the engine against the full W3C reserved-keyword table.

### Verified Test & Build Metrics
- Rust Workspace: **35 passed, 0 failed** (`cargo test --workspace`), **0 warnings** (`cargo clippy --workspace --all-targets -- -D warnings`).
- Engine Vitest Suite: **31 passed, 0 failed** across `engine.core.test.ts`, `ir-verify-mcp.test.ts`, and `edge-cases.test.ts`.
- Compiled WASM Core: **`196.37 KB` raw | `78.00 KB` gzip** (`< 85 KB` budget, zero external Rust crate dependencies).

---

## [2.2.0] - 2026-12-25

AI-Native 3D Architecture release — introducing the bi-directional `bary.scene.v1` Scene IR, deterministic `verify-3d` geometric audit & auto-fix engine, built-in zero-dependency `bary-mcp` server, zero-CDN single-file interactive HTML exporter, and Three-Layer Open-Core governance.

### Added
- **Bi-Directional `BarySceneIR v1` (`bary/ir`, `packages/engine/src/ir/`)**:
  - Full TypeScript contract matching `bary-studio` (`schema: "bary.scene.v1"`, `version: "1.0.0"`), canonical key-sorted deterministic JSON serializer (`serializeSceneIR`) for clean Git diffs, and strict validator/parser (`validateSceneIR`, `safeParseSceneIR`, `parseSceneIR`) catching missing refs, duplicate IDs, `NaN`/`Infinity`, invalid camera planes, and hierarchy cycles.
  - Lossless bidirectional `importSceneIR` / `exportSceneIR` bridge with live Bary `Scene`, `LightRig`, `PerspectiveCamera`, and WASM SoA transforms.
  - Minimal ID-addressed semantic diff & immutable patch engine (`diffSceneIR`, `applySceneIRPatch`, `schema: "bary.scene.patch.v1"`).
- **Deterministic 3D Verification & Auto-Fix Engine (`bary/verify`, `packages/engine/src/verify/`)**:
  - Pure deterministic `verifySceneIR(ir, options?)` returning `{ passed, score, issues[], stats, suggestedPatches[] }` covering:
    - Exact 15-axis SAT OBB-vs-OBB & sphere **penetration detection** (`PENETRATION`) with MTV & overlap volume;
    - Support-surface **floating / ungrounded detection** (`FLOATING`);
    - **Hierarchy cycle & dangling parent/material detection** (`HIERARCHY_CYCLE`, `DANGLING_PARENT`, `DANGLING_MATERIAL`);
    - **Non-finite & degenerate transform guards** (`NON_FINITE`, `DEGENERATE_TRANSFORM`, `UNNORMALIZED_QUATERNION`, `NEGATIVE_DETERMINANT`);
    - **WebGPU camera frustum & near-plane clip auditing** (`OUT_OF_FRUSTUM`, `NEAR_PLANE_CLIP`, `NO_ACTIVE_CAMERA`);
    - **Lighting & exposure sanity checks** (`DARK_SCENE`, `OVEREXPOSED_SCENE`).
  - Iterative minimal-patch **`autoFixSceneIR`** that deterministically grounds floating objects bottom-up, separates penetrating bodies along MTV, normalizes quaternions, breaks hierarchy cycles, fixes lighting/exposure, and frames the active camera to `passed: true` (`100/100`).
  - Flagship 30-second Killer Demo generator **`generateDemoSceneIR('clean' | 'broken')`** (Industrial Robotic Pedestal).
- **Built-In Zero-Dependency MCP Server & CLI (`bary/mcp`, `packages/engine/src/mcp/`, `bin/bary-mcp.mjs`)**:
  - Transport-agnostic JSON-RPC 2.0 MCP server + executable `bary-mcp` CLI supporting both NDJSON and `Content-Length` stdio framing.
  - Exposes 7 deterministic tools: `bary_validate_ir`, `bary_verify_scene`, `bary_autofix_scene`, `bary_diff_ir`, `bary_patch_ir`, `bary_export_html`, and `bary_generate_demo_scene`.
- **Single-File Lightweight Interactive HTML Exporter (`bary/export`, `packages/engine/src/export/htmlExporter.ts`)**:
  - Compiles any `BarySceneIR` into a zero-CDN, XSS-safe, offline-ready `< 40 KB` single `.html` file featuring real WebGPU Cook-Torrance PBR rendering + Canvas3D software fallback, interactive orbit/zoom/pan controls, live FPS & `verify-3d` score badge, and collapsible canonical IR code drawer.
- **Open-Core Governance & Subpath Packaging**:
  - Added [`ARCHITECTURE.md`](./ARCHITECTURE.md), [`CONTRIBUTING.md`](./CONTRIBUTING.md), and [`SECURITY.md`](./SECURITY.md).
  - Exposed subpath exports `bary/ir`, `bary/verify`, `bary/mcp`, `bary/export`, and CLI bin `"bary-mcp"` in `packages/engine/package.json`.

---

## [2.1.0] - 2026-12-25

Major next-generation realism, GPU performance, built-in 3D physics, 500k GPU Compute particles, and drop-in Three.js compatibility release.

### Added
- **Built-In Rust Spatial-Hash 3D Rigid-Body Physics (`crates/bary-core/src/physics.rs` & `scene.physics`)**:
  - Zero-allocation fixed spatial-hash broadphase, multi-substep symplectic integration, pairwise impulse + rolling friction + Baumgarte separation, arena bounds, `explode()`, and `vortex()` directly updating `World` SoA memory inside the same 67.7 KB gzip WASM binary.
- **WGSL GPU-Compute 500k–1M Particle Engine (`packages/engine/src/compute/gpuParticles.ts` & `scene.createGPUParticles()`)**:
  - 100% GPU-simulated 3D curl-noise turbulence, gravity, floor bounce, interactive orbital vortex, radial burst shockwave, and velocity-mapped HDR additive sparks rendered in 1 draw call into the shared depth buffer.
- **Drop-In Three.js Compatibility Adapter (`bary/three`, `packages/engine/src/compat/three.ts`)**:
  - Exported subpath providing `Scene`, `PerspectiveCamera`, `WebGLRenderer`/`WebGPURenderer`, `Mesh`, `Group`, `Box/Sphere/Plane/Cylinder/Torus/IcosahedronGeometry`, `MeshStandardMaterial`, lights, `Color`, `Vector3`, `Euler` backed automatically by Bary's Rust SoA + WebGPU indirect auto-batching.
- **Next-Gen Cinema HDR & Dual-Path Direct-SDR WebGPU Renderer**:
  - Added **Direct-to-Swapchain 8-bit Fast Path** when post-FX are disabled, eliminating HDR bandwidth & fullscreen passes for maximum 100k+ / 36× throughput.
  - Added **Real-Time Wet-Asphalt Screen-Space Reflections (SSR)**, **Volumetric Sun Shafts (God Rays)**, **12-Tap Vogel Disk Soft Shadows**, procedural rain puddles, Tokyo night neon self-illumination, distance fog, and one-line `scene.setMood('day' | 'sunset' | 'tokyo-night' | 'studio')`.
  - Upgraded skeletal skinning to glTF 2.0 §3.7.3.1 world-space joint matrices (`jointWorld * IBM`) with per-skin deduplication (**8× less skinning CPU & GPU upload** on `LittlestTokyo.glb`) and back-face-culled single-sided shadow pipelines.
  - Added zero-bitmask `scene.spawnSwarm()` returning ergonomic `SwarmHandle`.
- **Flagship Showcases & 20-Point Verification Suite (`apps/benchmark`)**:
  - Cyber Tokyo Rain Night & Golden Sunset side-by-side vs Three.js official + fair `1× / 9× / 16× / 36×` Same-Pipeline benchmark.
  - Interactive 500k GPU Compute Particles + 2,000 Rust 3D Physics Foundry Arena.
  - Side-by-side 1-Line Three.js Migration Duel (`10,000` OOP `new THREE.Mesh()` objects).

### Verified Performance (Apple Metal 3 Chrome WebGPU, 20/20 Checks, 0 Errors/Warnings)
- **1-Line Three.js Migration (`10k` OOP Meshes)**: `60.0 FPS` / `2.45 ms` CPU / `4` draws vs Three.js `36.4 FPS` / `27.36 ms` CPU / `16,950` draws (**11.2× faster CPU, 4,238× fewer draws**).
- **`36× LittlestTokyo.glb` (7,704 nodes / 1,152 joints)**: `39.5 FPS` / `1.51 ms` CPU / `71` draws vs Three.js `38.5 FPS` / `25.66 ms` CPU / `2,780` draws (**17.0× faster CPU, 39.2× fewer draws**).
- **`100,000` Dynamic PBR Entities**: `48.2 FPS` / `2.84 ms` CPU / `16.1 MB` heap vs Three.js WebGPU `47.4 FPS` / `9.15 ms` (**3.2× faster**) and Three.js WebGL2 `43.6 FPS` / `22.67 ms` (**8.0× faster**).
- **`502,000` Simulated Objects (500k GPU Sparks + 2k Rust Rigid Bodies)**: `49 FPS` / `3.0 ms` CPU / `11` draws with wet SSR + shadows + HDR Bloom.

---

## [2.0.0] - 2026-12-25

Major photorealistic HDR, animation, skeletal skinning, and official Three.js parity release.

### Added
- **Rust Keyframe Animation & Skeletal Skinning Engine (`bary-core/src/animation.rs` & `bary-wasm`)**:
  - Zero-GC keyframe animation evaluator supporting `STEP`, `LINEAR`, and `CUBICSPLINE` interpolation across `translation`, `rotation` (shortest-arc quaternion `slerp`), and `scale` channels.
  - Multi-instance skeletal skinning engine computing `inv(meshWorld) * jointWorld[j] * inverseBindMatrix[j]` into a contiguous GPU-ready joint matrix buffer.
  - Added `Quat::slerp` and general 4×4 `Mat4::inverse` to `bary-core/src/math.rs`.
- **Full glTF 2.0 PBR, Draco & Shared `GLBAsset` Instancing (`bary-core/src/gltf.rs`, `scene/draco.ts`, `scene/gltf.ts`)**:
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
  - Official GLB Gallery featuring `DamagedHelmet.glb`, `RobotExpressive.glb` (all 14 named animation clips + `1× / 9× / 25×` dancing robot squads), and `bary-foundry-core.glb`.
  - Expanded automated WebGPU verification suite to **17 checks** covering Draco, animation, skinning, shared-asset batching, PMREM IBL, SSAO, Bloom, raycast, 50k swarm, and `GPUDevice.popErrorScope()` zero-error validation.

### Verified Performance (Apple Metal 3 Chrome WebGPU)
- `16× LittlestTokyo.glb` (3,424 nodes / 512 joints): Bary `1.54 ms` CPU / `135` draws vs Three.js `5.44 ms` CPU / `1,236` draws (**3.5× faster CPU, 9.2× fewer draw calls**).
- `100,000` Dynamic PBR Entities: Bary `2.84 ms` CPU / `4` draws vs Three.js WebGPU `9.11 ms` (**3.2× faster**) and Three.js WebGL2 `22.92 ms` (**8.1× faster**).
- `1.88 MB` GLB Parse: Bary Rust WASM `3.24 ms` vs Three.js `GLTFLoader` `6.46 ms` (**1.99× faster**).
- WASM Core Footprint: **56.1 KB gzip** (`131.1 KB` raw, zero Rust crate dependencies).

---

## [1.0.0] - 2026-12-25

First production release of **`bary`** and **`bary-core` / `bary-wasm`**.

### Added
- **`bary-core` (Pure Rust, zero external crate dependencies)**:
  - Column-major WebGPU NDC `[0, 1]` 3D math library (`Vec3`, `Quat`, `Mat4`, `Frustum`, `BoundingSphere`, `Ray`, TRS composition & decomposition).
  - Generational `EntityId(u32)` handles with ABA stale-reference safety and `O(1)` slot reuse (`child_counts` tracked for `O(1)` flat/leaf despawn).
  - Structure-of-Arrays (SoA) `World` with depth-bucketed non-recursive hierarchy propagation, 256-entity dirty-chunk bitsets, separate metadata dirty tracking, and `O(1)` `DrawGroup` batch accounting.
  - Fast branchless minimax `fast_sin_cos` bulk simulation kernels (`step_orbital_swarm`, `step_wave_grid`).
  - Spatial world bounding-sphere raycaster (`raycast_nearest`).
  - Spec-compliant zero-dependency binary `glTF 2.0 / GLB` parser.
- **`bary-wasm` (46.3 KB gzip C-ABI WebAssembly binary)**.
- **`bary@1.0.0` (Publishable TypeScript WebGPU Engine)**.
- **`apps/benchmark` (Interactive Benchmark Lab, GLB Studio & 1.0.0 Verification Suite)**.
