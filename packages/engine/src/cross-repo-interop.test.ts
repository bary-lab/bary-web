import { describe, expect, it } from 'vitest';
import { exportSceneToHTMLWithMetrics } from './export/index.js';
import {
  buildGeometryFromIR,
  diffSceneIR,
  exportSceneIR,
  importSceneIR,
  parseSceneIR,
  serializeSceneIR,
  type BarySceneIR,
  type IRSceneLike,
} from './ir/index.js';
import { PerspectiveCamera } from './scene/camera.js';
import { EntityHandle } from './scene/entity.js';
import { LightRig } from './scene/lights.js';
import { MaterialTable } from './scene/material.js';
import { autoFixSceneIR, verifySceneIR } from './verify/index.js';
import { ALPHA_BLEND, ALPHA_MASK, ALPHA_OPAQUE, BATCH_NONE, WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';

function createHeadlessScene(world: WasmWorld): IRSceneLike {
  const camera = new PerspectiveCamera();
  const materials = new MaterialTable();
  const lights = new LightRig();
  const renderer = {
    exposure: 1.0,
    skyHorizon: [0.05, 0.06, 0.08] as [number, number, number],
    skyZenith: [0.01, 0.02, 0.04] as [number, number, number],
  };

  return {
    world,
    camera,
    materials,
    lights,
    renderer,
    registerMaterial: (desc) => materials.register(desc),
    spawnGroup: (opts = {}) => {
      const id = world.spawn(BATCH_NONE, 0, 0);
      const handle = new EntityHandle(world, id, opts.name);
      if (opts.position) handle.setPosition(...opts.position);
      if (opts.rotation) handle.setRotation(...opts.rotation);
      if (opts.scale !== undefined) {
        if (typeof opts.scale === 'number') handle.setScale(opts.scale);
        else handle.setScale(...opts.scale);
      }
      if (opts.parent) handle.setParent(opts.parent);
      return handle;
    },
    spawn: (opts) => {
      const matId = opts.materialId ?? (opts.material ? materials.register(opts.material) : 0);
      const radius = opts.geometry?.bounds[3] ?? 1.0;
      const id = world.spawn(0, matId, radius);
      const handle = new EntityHandle(world, id, opts.name);
      if (opts.position) handle.setPosition(...opts.position);
      if (opts.rotation) handle.setRotation(...opts.rotation);
      if (opts.scale !== undefined) {
        if (typeof opts.scale === 'number') handle.setScale(opts.scale);
        else handle.setScale(...opts.scale);
      }
      if (opts.visible !== undefined) handle.setVisible(opts.visible);
      if (opts.parent) handle.setParent(opts.parent);
      return handle;
    },
  };
}

/**
 * Exact wire payload emitted by `bary-studio/crates/bary-io/src/bary_ir.rs`
 * (`#[serde(rename_all = "camelCase")]`, `BTreeMap`-ordered `params`, `generator: "bary-studio"`,
 * `alphaMode`, `alphaCutoff`, `doubleSided`, `emissiveStrength`, `ior`, `transmission`,
 * `boundsMin`/`boundsMax`, `meshInline`, and `gltfRef`).
 */
function buildBaryStudioCanonicalPayload(): string {
  return JSON.stringify(
    {
      schema: 'bary.scene.v1',
      version: '1.0.0',
      meta: {
        name: 'Bary Studio Showcase',
        generator: 'bary-studio',
        upAxis: 'Y',
        units: 'meters',
      },
      environment: {
        background: [0.06, 0.08, 0.12],
        ambientIntensity: 0.35,
        exposure: 1.1,
        hdriPreset: 'studio_softbox_dome',
      },
      cameras: [
        {
          id: 'cam_1',
          name: 'ViewportCamera',
          position: [5.5, 3.6, 6.2],
          target: [0, 0.9, 0],
          up: [0, 1, 0],
          fovDeg: 45,
          near: 0.05,
          far: 250,
          active: true,
        },
      ],
      lights: [
        {
          id: 'light_1',
          name: 'StudioKey',
          kind: 'directional',
          color: [1.0, 0.96, 0.92],
          intensity: 3.0,
          position: [6, 10, 6],
          direction: [-0.45, -0.82, -0.35],
          range: 0,
          castShadow: true,
        },
        {
          id: 'light_2',
          name: 'AccentSpot',
          kind: 'spot',
          color: [0.35, 0.85, 1.0],
          intensity: 4.5,
          position: [-3.5, 4.0, 2.5],
          direction: [0.55, -0.72, -0.42],
          range: 25,
          innerConeDeg: 18,
          outerConeDeg: 36,
          castShadow: false,
        },
      ],
      materials: [
        {
          id: 'mat_1',
          name: 'StudioFloor',
          baseColor: [0.14, 0.16, 0.2, 1.0],
          metallic: 0.2,
          roughness: 0.65,
          emissive: [0, 0, 0],
          emissiveStrength: 1.0,
          ior: 1.5,
          transmission: 0.0,
          alphaMode: 'opaque',
          alphaCutoff: 0.5,
          doubleSided: false,
        },
        {
          id: 'mat_2',
          name: 'OpticalGlass',
          baseColor: [0.85, 0.94, 1.0, 0.35],
          metallic: 0.0,
          roughness: 0.08,
          emissive: [0.05, 0.22, 0.35],
          emissiveStrength: 1.8,
          ior: 1.52,
          transmission: 0.92,
          thicknessFactor: 1.25,
          attenuationDistance: 0.65,
          attenuationColor: [0.18, 0.88, 0.48],
          dispersion: 0.42,
          alphaMode: 'blend',
          alphaCutoff: 0.5,
          doubleSided: true,
        },
        {
          id: 'mat_3',
          name: 'PerforatedDecal',
          baseColor: [0.95, 0.55, 0.15, 1.0],
          metallic: 0.65,
          roughness: 0.32,
          emissive: [0.2, 0.08, 0.0],
          emissiveStrength: 1.25,
          ior: 1.48,
          transmission: 0.0,
          alphaMode: 'mask',
          alphaCutoff: 0.42,
          doubleSided: true,
        },
      ],
      nodes: [
        {
          id: 'node_1',
          name: 'StudioFloor',
          parentId: null,
          position: [0, -0.1, 0],
          rotationQuat: [0, 0, 0, 1],
          scale: [1, 1, 1],
          visible: true,
          grounded: true,
          materialId: 'mat_1',
          geometry: {
            kind: 'box',
            // BTreeMap lexicographical key order emitted by Rust bary-studio
            params: { depth: 12, height: 0.2, size: [12, 0.2, 12], width: 12 },
            boundsMin: [-6, -0.1, -6],
            boundsMax: [6, 0.1, 6],
          },
          physics: { bodyType: 'static', mass: 0 },
          tags: ['floor', 'structural'],
        },
        {
          id: 'node_2',
          name: 'SculptedPrism',
          parentId: null,
          position: [-1.4, 0.5, 0],
          rotationQuat: [0, 0, 0, 1],
          scale: [1, 1, 1],
          visible: true,
          grounded: true,
          materialId: 'mat_2',
          geometry: {
            kind: 'meshInline',
            params: {
              indices: [0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2],
              normals: [0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0],
              positions: [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.0, -0.5, 0.5, 0.0, 0.5, 0.0],
              uvs: [0, 0, 1, 0, 0.5, 1, 0.5, 0.5],
            },
            boundsMin: [-0.5, -0.5, -0.5],
            boundsMax: [0.5, 0.5, 0.5],
          },
          physics: { bodyType: 'dynamic', mass: 4.5 },
          tags: ['hero', 'inline-mesh'],
        },
        {
          id: 'node_3',
          name: 'ExternalGltfAsset',
          parentId: null,
          position: [1.4, 0.5, 0],
          rotationQuat: [0, 0, 0, 1],
          scale: [1, 1, 1],
          visible: true,
          grounded: true,
          materialId: 'mat_3',
          geometry: {
            kind: 'gltfRef',
            uri: 'assets/DamagedHelmet.glb',
            boundsMin: [-0.5, -0.5, -0.5],
            boundsMax: [0.5, 0.5, 0.5],
          },
          tags: ['external-asset'],
        },
        {
          id: 'node_4',
          name: 'TorusSculpt',
          parentId: null,
          position: [0, 0.2, 1.8],
          rotationQuat: [0, 0, 0, 1],
          scale: [1, 1, 1],
          visible: true,
          grounded: true,
          materialId: 'mat_3',
          geometry: {
            kind: 'torus',
            params: { majorRadius: 0.5, majorSegments: 32, minorRadius: 0.2, minorSegments: 16 },
            boundsMin: [-0.7, -0.2, -0.7],
            boundsMax: [0.7, 0.2, 0.7],
          },
          tags: ['prop'],
        },
        {
          id: 'node_5',
          name: 'IcoBeacon',
          parentId: null,
          position: [0, 0.4, -1.6],
          rotationQuat: [0, 0, 0, 1],
          scale: [1, 1, 1],
          visible: true,
          grounded: true,
          materialId: 'mat_2',
          geometry: {
            kind: 'sphere',
            params: { icosphere: true, radius: 0.4, subdivisions: 2 },
            boundsMin: [-0.4, -0.4, -0.4],
            boundsMax: [0.4, 0.4, 0.4],
          },
          tags: ['prop'],
        },
      ],
    },
    null,
    2,
  );
}

describe('Cross-Repo bary-studio <-> bary (bary.scene.v1) Contract Parity', () => {
  it('round-trips a full bary-studio scene through parse -> verify -> import -> export -> HTML losslessly', async () => {
    const rawJson = buildBaryStudioCanonicalPayload();

    // 1. Strict parseSceneIR against bary-studio wire payload
    const parsed: BarySceneIR = parseSceneIR(rawJson);
    expect(parsed.schema).toBe('bary.scene.v1');
    expect(parsed.meta.generator).toBe('bary-studio');
    expect(parsed.environment.hdriPreset).toBe('studio_softbox_dome');

    // Verify BTreeMap lexicographical key preservation in serialized output
    const canonicalJson = serializeSceneIR(parsed, { sortCollectionsById: true });
    expect(canonicalJson).toContain('"depth": 12');
    expect(canonicalJson).toContain('"indices": [');
    expect(canonicalJson).toContain('"uri": "assets/DamagedHelmet.glb"');

    // 2. Deterministic verifySceneIR passes 100/100
    const report = verifySceneIR(parsed);
    expect(report.passed).toBe(true);
    expect(report.score).toBe(100);
    expect(report.issues).toEqual([]);

    // 3. Reconstruct inline mesh geometry faithfully (not collapsed to a box!)
    const inlineGeo = buildGeometryFromIR(parsed.nodes[1].geometry!);
    expect(inlineGeo.vertexCount).toBe(4);
    expect(inlineGeo.indexCount).toBe(12);

    // 4. Import into real Rust WASM Scene and verify PBR material flags
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 64);
    const scene = createHeadlessScene(world);

    const binding = importSceneIR(parsed, scene);
    expect(binding.nodeHandles.size).toBe(5);

    const mat1 = binding.materialIds.get('mat_1')!;
    const mat2 = binding.materialIds.get('mat_2')!;
    const mat3 = binding.materialIds.get('mat_3')!;

    expect(scene.materials.alphaModeOf(mat1)).toBe(ALPHA_OPAQUE);
    expect(scene.materials.isDoubleSided(mat1)).toBe(false);

    expect(scene.materials.alphaModeOf(mat2)).toBe(ALPHA_BLEND);
    expect(scene.materials.isDoubleSided(mat2)).toBe(true);

    expect(scene.materials.alphaModeOf(mat3)).toBe(ALPHA_MASK);
    expect(scene.materials.alphaCutoffOf(mat3)).toBeCloseTo(0.42, 4);
    expect(scene.materials.isDoubleSided(mat3)).toBe(true);

    // 5. Export back to BarySceneIR: ZERO semantic drift across all fields!
    const exported = exportSceneIR(scene, { binding });
    const diff = diffSceneIR(parsed, exported);
    expect(diff.ops).toEqual([]);

    // Confirm all bary-studio extended fields survived intact
    const exportedGlass = exported.materials.find((m) => m.id === 'mat_2')!;
    expect(exportedGlass.ior).toBeCloseTo(1.52, 5);
    expect(exportedGlass.transmission).toBeCloseTo(0.92, 5);
    expect(exportedGlass.thicknessFactor).toBeCloseTo(1.25, 5);
    expect(exportedGlass.attenuationDistance).toBeCloseTo(0.65, 5);
    expect(exportedGlass.attenuationColor).toEqual([0.18, 0.88, 0.48]);
    expect(exportedGlass.dispersion).toBeCloseTo(0.42, 5);
    expect(exportedGlass.emissiveStrength).toBeCloseTo(1.8, 5);
    expect(exportedGlass.alphaMode).toBe('blend');
    expect(exportedGlass.doubleSided).toBe(true);

    const exportedGltf = exported.nodes.find((n) => n.id === 'node_3')!;
    expect(exportedGltf.geometry?.kind).toBe('gltfRef');
    expect(exportedGltf.geometry?.uri).toBe('assets/DamagedHelmet.glb');
    expect(exportedGltf.geometry?.boundsMin).toEqual([-0.5, -0.5, -0.5]);
    expect(exportedGltf.geometry?.boundsMax).toEqual([0.5, 0.5, 0.5]);

    // 6. Export to standalone zero-CDN HTML
    const htmlRes = await exportSceneToHTMLWithMetrics(exported);
    expect(htmlRes.verifyReport.passed).toBe(true);
    expect(htmlRes.rawBytes).toBeLessThan(45_000);
    expect(htmlRes.gzipBytes).toBeLessThan(15_000);
    expect(htmlRes.html).toContain('bary-studio');
    expect(htmlRes.html).toContain('VERIFY PASS');
    expect(htmlRes.html).toContain('volAtt = exp(log(ac)');
    expect(htmlRes.html).not.toMatch(/<(?:script|link)[^>]+(?:src|href)\s*=\s*["']https?:\/\//i);

    world.dispose();
  });

  it('auto-fixes a broken bary-studio scene (floating inline mesh + sunken gltfRef) back to score 100/100', () => {
    const broken = parseSceneIR(buildBaryStudioCanonicalPayload());
    broken.nodes[1].position = [-1.4, 2.25, 0]; // floating meshInline
    broken.nodes[2].position = [1.4, 0.25, 0]; // penetrating floor gltfRef

    const audit = verifySceneIR(broken);
    expect(audit.passed).toBe(false);
    const codes = new Set(audit.issues.map((i) => i.code));
    expect(codes.has('FLOATING')).toBe(true);
    expect(codes.has('PENETRATION')).toBe(true);

    const repaired = autoFixSceneIR(broken);
    expect(repaired.fixed).toBe(true);
    expect(repaired.after.passed).toBe(true);
    expect(repaired.after.score).toBe(100);
    expect(repaired.ir.meta.generator).toBe('bary-studio');
  });

  it('preserves full KHR PBR materials (unlit, clearcoat, sheen, ior, emissiveStrength) & SpotLights losslessly', async () => {
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 64);
    const scene = createHeadlessScene(world);

    const ir = parseSceneIR(buildBaryStudioCanonicalPayload());
    ir.materials.push(
      {
        id: 'mat_velvet',
        name: 'RoyalVelvet',
        baseColor: [0.18, 0.04, 0.24, 1.0],
        metallic: 0.0,
        roughness: 0.78,
        ior: 1.5,
        clearcoat: 0.65,
        clearcoatRoughness: 0.08,
        sheenColor: [0.92, 0.76, 1.0],
        sheenRoughness: 0.45,
        specularFactor: 0.65,
        specularColor: [1.0, 0.5, 0.25],
        iridescence: 0.85,
        iridescenceIor: 1.55,
        iridescenceThickness: 480,
        anisotropy: 0.72,
        anisotropyRotation: 0.65,
      },
      {
        id: 'mat_hud',
        name: 'UnlitTelemetry',
        baseColor: [0.1, 0.95, 0.75, 1.0],
        metallic: 0.0,
        roughness: 1.0,
        emissive: [0.1, 0.95, 0.75],
        emissiveStrength: 3.5,
        unlit: true,
      },
    );

    const binding = importSceneIR(ir, scene);
    // SpotLight imported as true SpotLight (not downgraded to PointLight!)
    const spot = scene.lights.pointLights.find((l) => l.kind === 'spot');
    expect(spot).toBeDefined();
    expect(spot?.outerConeAngle).toBeGreaterThan(spot?.innerConeAngle ?? 0);

    const velvetId = binding.materialIds.get('mat_velvet')!;
    const hudId = binding.materialIds.get('mat_hud')!;
    expect(scene.materials.clearcoatOf(velvetId)).toBeCloseTo(0.65, 4);
    expect(scene.materials.clearcoatRoughnessOf(velvetId)).toBeCloseTo(0.08, 4);
    expect(scene.materials.sheenColorOf(velvetId)[0]).toBeCloseTo(0.92, 4);
    expect(scene.materials.sheenRoughnessOf(velvetId)).toBeCloseTo(0.45, 4);
    expect(scene.materials.isUnlit(hudId)).toBe(true);
    expect(scene.materials.emissiveStrengthOf(hudId)).toBeCloseTo(3.5, 4);

    // Export without binding (raw scene export) still preserves spot light & all KHR PBR fields!
    const rawExport = exportSceneIR(scene);
    const exportedSpot = rawExport.lights.find((l) => l.kind === 'spot');
    expect(exportedSpot).toBeDefined();
    expect(exportedSpot?.outerConeDeg).toBeGreaterThan(exportedSpot?.innerConeDeg ?? 0);
    const exportedUnlit = rawExport.materials.find((m) => m.unlit === true);
    expect(exportedUnlit?.emissiveStrength).toBeCloseTo(3.5, 4);
    const exportedVelvet = rawExport.materials.find((m) => (m.clearcoat ?? 0) > 0.5);
    expect(exportedVelvet?.sheenColor?.[0]).toBeCloseTo(0.92, 4);
    expect(exportedVelvet?.specularFactor).toBeCloseTo(0.65, 4);
    expect(exportedVelvet?.specularColor?.[1]).toBeCloseTo(0.5, 4);
    expect(exportedVelvet?.iridescence).toBeCloseTo(0.85, 4);
    expect(exportedVelvet?.iridescenceIor).toBeCloseTo(1.55, 4);
    expect(exportedVelvet?.iridescenceThickness).toBeCloseTo(480, 2);
    expect(exportedVelvet?.anisotropy).toBeCloseTo(0.72, 4);
    expect(exportedVelvet?.anisotropyRotation).toBeCloseTo(0.65, 4);

    // Confirm KHR_materials_volume round-trips cleanly in raw (unbound) export as well
    const rawGlass = rawExport.materials.find((m) => (m.transmission ?? 0) > 0.5);
    expect(rawGlass?.thicknessFactor).toBeCloseTo(1.25, 4);
    expect(rawGlass?.attenuationDistance).toBeCloseTo(0.65, 4);
    expect(rawGlass?.attenuationColor?.[1]).toBeCloseTo(0.88, 4);
    expect(rawGlass?.dispersion).toBeCloseTo(0.42, 4);

    // v2.4.75: Verify standalone single-file HTML embeds zero-stride WebGPU subsurface scattering (< 40 KB, 0 CDN)
    ir.materials.push({
      id: 'mat_jade',
      name: 'ImperialJade',
      baseColor: [0.22, 0.72, 0.42, 1.0],
      metallic: 0.0,
      roughness: 0.24,
      subsurface: 0.85,
      subsurfaceColor: [0.25, 0.92, 0.48],
      subsurfaceRadius: [0.35, 1.0, 0.4],
    });
    const htmlRes = await exportSceneToHTMLWithMetrics(ir);
    expect(htmlRes.html).toContain('fn evalSss(');
    expect(htmlRes.html).toContain('"subsurface":0.85');
    expect(htmlRes.rawBytes).toBeLessThan(40_000);
    expect(htmlRes.html).not.toMatch(/https?:\/\/(cdn|unpkg|jsdelivr)/i);

    world.dispose();
  });
});
