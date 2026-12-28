import { describe, expect, it } from 'vitest';
import {
  LightRig,
  MaterialTable,
  PerspectiveCamera,
  WasmWorld,
  exportSceneIR,
  exportSceneToHTML,
  importSceneIR,
  loadBaryWasm,
  safeParseSceneIR,
  type BarySceneIR,
  type IRSceneLike,
  type IRToneMapping,
  type ToneMappingMode,
} from './index.js';

function makeBaseIR(toneMapping?: IRToneMapping): BarySceneIR {
  return {
    schema: 'bary.scene.v1',
    version: '1.0.0',
    meta: { name: 'ToneMapParityScene', generator: 'bary', upAxis: 'Y', units: 'meters' },
    environment: {
      background: [0.05, 0.06, 0.08],
      ambientIntensity: 0.35,
      exposure: 1.2,
      ...(toneMapping ? { toneMapping } : {}),
    },
    cameras: [
      {
        id: 'cam_0',
        name: 'Main',
        position: [0, 2, 5],
        target: [0, 0, 0],
        up: [0, 1, 0],
        fovDeg: 45,
        near: 0.1,
        far: 100,
        active: true,
      },
    ],
    lights: [
      {
        id: 'sun',
        name: 'Key',
        kind: 'directional',
        color: [1, 0.96, 0.9],
        intensity: 3.0,
        direction: [-0.4, -0.8, -0.4],
        castShadow: true,
      },
    ],
    materials: [
      {
        id: 'mat_0',
        name: 'RedMetal',
        baseColor: [0.9, 0.15, 0.1, 1],
        metallic: 0.7,
        roughness: 0.25,
      },
    ],
    nodes: [
      {
        id: 'box_0',
        name: 'Hero',
        parentId: null,
        position: [0, 0.5, 0],
        rotationQuat: [0, 0, 0, 1],
        scale: [1, 1, 1],
        visible: true,
        materialId: 'mat_0',
        geometry: { kind: 'box', params: { width: 1, height: 1, depth: 1 } },
      },
    ],
  };
}

describe('BarySceneIR v1 environment.toneMapping & Standalone HTML 4-Mode Tone-Mapper (v2.4.40)', () => {
  it('validates all 4 toneMapping modes and rejects unknown modes cleanly', () => {
    for (const tm of ['agx-punchy', 'agx', 'aces', 'neutral'] as IRToneMapping[]) {
      const parsed = safeParseSceneIR(makeBaseIR(tm));
      expect(parsed.ok).toBe(true);
      expect(parsed.value?.environment.toneMapping).toBe(tm);
    }

    const bad = makeBaseIR('agx-punchy') as unknown as Record<string, unknown>;
    (bad.environment as Record<string, unknown>).toneMapping = 'bogus-filmic';
    const invalid = safeParseSceneIR(bad);
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.some((e) => e.code === 'INVALID_TONE_MAPPING')).toBe(true);
  });

  it('round-trips environment.toneMapping losslessly through importSceneIR and exportSceneIR', async () => {
    const wasm = await loadBaryWasm();
    const world = new WasmWorld(wasm, 32);
    const materials = new MaterialTable();
    const camera = new PerspectiveCamera();
    const lights = new LightRig();
    const renderer = { exposure: 1.0, toneMapping: 'agx-punchy' as ToneMappingMode };
    const sceneLike: IRSceneLike = {
      world,
      camera,
      materials,
      lights,
      renderer,
      registerMaterial: (d) => materials.register(d),
      spawn: () => ({ slot: 0, alive: true, setVisible() {} }) as never,
      spawnGroup: () => ({ slot: 0, alive: true, setVisible() {} }) as never,
    };

    const binding = importSceneIR(makeBaseIR('aces'), sceneLike);
    expect(renderer.toneMapping).toBe('aces');

    const exportedAces = exportSceneIR(sceneLike, { binding });
    expect(exportedAces.environment.toneMapping).toBe('aces');

    renderer.toneMapping = 'neutral';
    const exportedNeutral = exportSceneIR(sceneLike, { name: 'ToneMapParityScene' });
    expect(exportedNeutral.environment.toneMapping).toBe('neutral');
    world.dispose();
  });

  it('embeds valid 4-mode tone-mapper switcher (AgX Punchy/AgX/ACES/Neutral) in zero-CDN HTML under 40 KB', () => {
    const res = exportSceneToHTML(makeBaseIR('aces'));
    expect(res.rawBytes).toBeLessThan(40 * 1024);
    expect(res.html).toContain('id="btn-tm"');
    expect(res.html).toContain('fn agxPunchy(');
    expect(res.html).toContain('fn toneMap(');
    expect(res.html).toContain("tmModes=['agx-punchy','agx','aces','neutral']");
    expect(res.html).toContain('"toneMapping":"aces"');
    expect(res.html).toContain('fog:vec4f');
    expect(res.html).toContain('nishSun');

    // Verify embedded JS parses with zero syntax errors
    const matches = [...res.html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(matches.length).toBeGreaterThan(0);
    expect(() => new Function(matches[matches.length - 1][1])).not.toThrow();
  });
});
