import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  exportSceneToHTML,
  exportSceneToHTMLWithMetrics,
} from './export/index.js';
import {
  applySceneIRPatch,
  diffSceneIR,
  exportSceneIR,
  importSceneIR,
  parseSceneIR,
  safeParseSceneIR,
  serializeSceneIR,
  type BarySceneIR,
  type IRSceneLike,
} from './ir/index.js';
import {
  BaryMcpServer,
  McpStreamFramingParser,
  formatMcpResponse,
  type JsonRpcResponse,
} from './mcp/index.js';
import { PerspectiveCamera } from './scene/camera.js';
import { EntityHandle } from './scene/entity.js';
import { LightRig } from './scene/lights.js';
import { MaterialTable } from './scene/material.js';
import { autoFixSceneIR, generateDemoSceneIR, verifySceneIR } from './verify/index.js';
import { BATCH_NONE, WasmWorld } from './wasm/kernel.js';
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

describe('bary v2.2.0 — BarySceneIR v1, verify-3d, HTML exporter & MCP server', () => {
  describe('BarySceneIR v1 schema, canonical serialization, validation & bridge', () => {
    it('serializes deterministically regardless of key insertion order (Git-diff stable)', () => {
      const clean = generateDemoSceneIR('clean');
      const reordered = {
        nodes: [...clean.nodes].map((n) => ({
          tags: n.tags,
          visible: n.visible,
          scale: [...n.scale],
          rotationQuat: [...n.rotationQuat],
          position: [...n.position],
          parentId: n.parentId,
          name: n.name,
          id: n.id,
          grounded: n.grounded,
          materialId: n.materialId,
          geometry: n.geometry,
          physics: n.physics,
        })),
        materials: clean.materials,
        lights: clean.lights,
        cameras: clean.cameras,
        environment: {
          exposure: clean.environment.exposure,
          hdriPreset: clean.environment.hdriPreset,
          ambientIntensity: clean.environment.ambientIntensity,
          background: [...clean.environment.background],
        },
        meta: {
          units: clean.meta.units,
          upAxis: clean.meta.upAxis,
          createdAt: clean.meta.createdAt,
          generator: clean.meta.generator,
          name: clean.meta.name,
        },
        version: clean.version,
        schema: clean.schema,
      } as unknown as BarySceneIR;

      const jsonA = serializeSceneIR(clean);
      const jsonB = serializeSceneIR(reordered);
      expect(jsonB).toBe(jsonA);

      // Parse round-trip must be byte-identical
      const reparsed = parseSceneIR(jsonA);
      expect(serializeSceneIR(reparsed)).toBe(jsonA);
    });

    it('strictly rejects missing refs, NaN/Inf, invalid near/far planes, and hierarchy cycles', () => {
      const broken = generateDemoSceneIR('clean');
      broken.cameras[0].near = 0;
      broken.cameras[0].far = -5;
      broken.nodes[1].materialId = 'mat_does_not_exist';
      broken.nodes[2].parentId = 'node_missing_parent';
      broken.nodes[3].position = [Number.NaN, 1, Number.POSITIVE_INFINITY];
      // Create 2-node cycle: node_turret <-> node_arm_mast
      broken.nodes[3].parentId = 'node_arm_mast';
      broken.nodes[4].parentId = 'node_turret';

      const res = safeParseSceneIR(broken);
      expect(res.ok).toBe(false);
      const codes = new Set(res.errors.map((e) => e.code));
      expect(codes.has('INVALID_NEAR')).toBe(true);
      expect(codes.has('INVALID_FAR')).toBe(true);
      expect(codes.has('MISSING_MATERIAL_REF')).toBe(true);
      expect(codes.has('MISSING_PARENT_REF')).toBe(true);
      expect(codes.has('NON_FINITE')).toBe(true);
      expect(codes.has('HIERARCHY_CYCLE')).toBe(true);
      expect(() => parseSceneIR(broken)).toThrow(/Invalid BarySceneIR/);
    });

    it('round-trips losslessly with live WASM Scene and emits minimal semantic diff/patch', async () => {
      const wasm = await loadBaryWasm();
      const world = new WasmWorld(wasm, 128);
      const scene = createHeadlessScene(world);

      const original = generateDemoSceneIR('clean');
      const binding = importSceneIR(original, scene);
      expect(binding.nodeHandles.size).toBe(original.nodes.length);

      // Without edits, export matches original identically
      const exportedClean = exportSceneIR(scene, { binding });
      expect(diffSceneIR(original, exportedClean).ops.length).toBe(0);

      // Mutate a single node transform and camera target in live WASM scene
      const crateHandle = binding.nodeHandles.get('node_crate_left')!;
      crateHandle.setPosition(-2.75, 0.4, 1.25);
      scene.camera.lookAt(0, 1.5, 0);
      world.step();

      const exportedEdited = exportSceneIR(scene, { binding });
      const patch = diffSceneIR(original, exportedEdited);
      expect(patch.schema).toBe('bary.scene.patch.v1');
      expect(patch.summary.touchedNodes).toEqual(['node_crate_left']);
      expect(patch.summary.touchedCameras).toEqual(['cam_main']);
      expect(patch.ops.map((o) => o.path).sort()).toEqual([
        '/cameras/cam_main/target',
        '/nodes/node_crate_left/position',
      ]);

      // Applying the patch to original reproduces exportedEdited byte-for-byte
      const patched = applySceneIRPatch(original, patch);
      expect(serializeSceneIR(patched)).toBe(serializeSceneIR(exportedEdited));

      world.dispose();
    });
  });

  describe('verify-3d deterministic audit & autoFixSceneIR', () => {
    it('passes the clean flagship demo scene with score 100 and 0 issues', () => {
      const clean = generateDemoSceneIR('clean');
      const report = verifySceneIR(clean);
      expect(report.passed).toBe(true);
      expect(report.score).toBe(100);
      expect(report.issues).toEqual([]);
      expect(report.stats.penetrationPairs).toBe(0);
      expect(report.stats.floatingNodes).toBe(0);
      expect(report.stats.outOfFrustumNodes).toBe(0);
    });

    it('detects penetration, floating, and unnormalized quaternion in broken demo and auto-fixes to 100/100', () => {
      const broken = generateDemoSceneIR('broken');
      const audit = verifySceneIR(broken);
      expect(audit.passed).toBe(false);
      const codes = new Set(audit.issues.map((i) => i.code));
      expect(codes.has('PENETRATION')).toBe(true);
      expect(codes.has('FLOATING')).toBe(true);
      expect(codes.has('UNNORMALIZED_QUATERNION')).toBe(true);

      const fix = autoFixSceneIR(broken);
      expect(fix.fixed).toBe(true);
      expect(fix.after.passed).toBe(true);
      expect(fix.after.score).toBe(100);
      expect(fix.after.issues).toEqual([]);
      expect(fix.patches.length).toBeGreaterThan(0);

      // Fixed IR must also strictly pass schema validation
      expect(safeParseSceneIR(fix.ir).ok).toBe(true);
    });

    it('detects and auto-fixes hierarchy cycle, out-of-frustum, near-clip, zero lights, overexposure, and NaN/zero-scale', () => {
      // Case A: hierarchy cycle + NaN + zero scale + negative determinant + zero lights + out-of-frustum
      const sceneA = generateDemoSceneIR('clean');
      sceneA.lights = [];
      sceneA.cameras[0].position = [0, 2, -25];
      sceneA.cameras[0].target = [0, 2, -35]; // looking away from scene
      sceneA.nodes[3].parentId = 'node_arm_mast';
      sceneA.nodes[4].parentId = 'node_turret';
      sceneA.nodes[6].position = [Number.NaN, 0.4, 0.8];
      sceneA.nodes[7].scale = [0, 1, 1];
      sceneA.nodes[8].scale = [-1, 1, 1];

      const beforeA = verifySceneIR(sceneA);
      expect(beforeA.passed).toBe(false);
      const codesA = new Set(beforeA.issues.map((i) => i.code));
      expect(codesA.has('HIERARCHY_CYCLE')).toBe(true);
      expect(codesA.has('NON_FINITE')).toBe(true);
      expect(codesA.has('DEGENERATE_TRANSFORM')).toBe(true);
      expect(codesA.has('NEGATIVE_DETERMINANT')).toBe(true);
      expect(codesA.has('DARK_SCENE')).toBe(true);
      expect(codesA.has('OUT_OF_FRUSTUM')).toBe(true);

      const fixA = autoFixSceneIR(sceneA);
      expect(fixA.fixed).toBe(true);
      expect(fixA.after.passed).toBe(true);
      expect(fixA.after.issues).toEqual([]);
      expect(fixA.after.score).toBe(100);

      // Case B: overexposure + near-plane clipping
      const sceneB = generateDemoSceneIR('clean');
      sceneB.environment.exposure = 15;
      sceneB.cameras[0].position = [0, 1.325, 0.4]; // right inside turret
      sceneB.cameras[0].target = [0, 1.325, -5];
      sceneB.cameras[0].near = 0.2;

      const beforeB = verifySceneIR(sceneB);
      expect(beforeB.passed).toBe(false);
      const codesB = new Set(beforeB.issues.map((i) => i.code));
      expect(codesB.has('OVEREXPOSED_SCENE')).toBe(true);
      expect(codesB.has('NEAR_PLANE_CLIP')).toBe(true);

      const fixB = autoFixSceneIR(sceneB);
      expect(fixB.fixed).toBe(true);
      expect(fixB.after.passed).toBe(true);
      expect(fixB.after.issues).toEqual([]);
    });
  });

  describe('Single-file lightweight interactive HTML exporter', () => {
    it('exports a zero-CDN, XSS-safe, compact (< 40 KB) interactive WebGPU + Canvas3D HTML file', async () => {
      const ir = generateDemoSceneIR('clean');
      ir.meta.name = 'Robotic Pedestal </script><script>alert(1)</script>';

      const exported = await exportSceneToHTMLWithMetrics(ir);
      expect(exported.html.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(exported.html).toContain('id="bary-scene-ir"');
      expect(exported.html).toContain('navigator.gpu');
      expect(exported.html).toContain('Canvas3D Fallback');
      expect(exported.html).toContain('VERIFY PASS');
      expect(exported.verifyReport.passed).toBe(true);

      // Zero external CDN scripts or stylesheets
      expect(exported.html).not.toMatch(/<script[^>]+src\s*=\s*["']https?:\/\//i);
      expect(exported.html).not.toMatch(/<link[^>]+href\s*=\s*["']https?:\/\//i);

      // XSS safety: raw </script><script>alert(1)</script> must never appear unescaped
      expect(exported.html).not.toContain('<script>alert(1)</script>');

      // Compact payload requirement (< 40 KB raw, and way below 150 KB ceiling)
      expect(exported.rawBytes).toBeLessThan(40_000);
      expect(exported.gzipBytes).toBeGreaterThan(1_000);
      expect(exported.gzipBytes).toBeLessThan(exported.rawBytes);

      // Sync variant matches identical HTML
      const syncResult = exportSceneToHTML(ir);
      expect(syncResult.rawBytes).toBe(exported.rawBytes);
    });

    it('embeds Cook-Torrance GGX, Blender 5.3.1 AgX Punchy, multi-light (point/spot) & KHR PBR shaders within compact budget', async () => {
      const ir = generateDemoSceneIR('clean');
      ir.lights.push(
        {
          id: 'pt_accent',
          name: 'Accent Point',
          kind: 'point',
          color: [1.0, 0.72, 0.35],
          intensity: 4.5,
          position: [1.5, 2.2, 1.5],
          range: 12,
        },
        {
          id: 'spot_hero',
          name: 'Hero Spot',
          kind: 'spot',
          color: [0.4, 0.85, 1.0],
          intensity: 6.0,
          position: [-1.8, 3.0, 1.2],
          direction: [0.4, -0.8, -0.4],
          range: 18,
          innerConeDeg: 18,
          outerConeDeg: 34,
        },
      );
      ir.materials.push(
        {
          id: 'mat_glass_coat',
          name: 'Crystal Coated Glass',
          baseColor: [0.92, 0.97, 1.0, 1.0],
          metallic: 0.0,
          roughness: 0.08,
          ior: 1.52,
          transmission: 0.9,
          clearcoat: 0.85,
          clearcoatRoughness: 0.05,
          doubleSided: true,
        },
        {
          id: 'mat_velvet_hud',
          name: 'Velvet Trim',
          baseColor: [0.65, 0.08, 0.14, 1.0],
          metallic: 0.0,
          roughness: 0.82,
          sheenColor: [0.95, 0.55, 0.6],
          sheenRoughness: 0.32,
          alphaMode: 'mask',
          alphaCutoff: 0.5,
        },
      );

      const res = await exportSceneToHTMLWithMetrics(ir);
      expect(res.html).toContain('WebGPU GGX·AgX');
      expect(res.html).toContain('fn agxPunchy(');
      expect(res.html).toContain('fn lin2srgb(');
      expect(res.html).toContain('fn evalPbr(');
      expect(res.html).toContain('lights: array<Lgt, 8>');
      expect(res.html).toContain('refract(-V, N, eta)');
      expect(res.html).not.toContain('specPow');
      expect(res.rawBytes).toBeLessThan(40_000);
      expect(res.gzipBytes).toBeLessThan(15_000);
    });

    it('embeds KHR_materials_dispersion RGB refraction and live BarySceneIR keyframe animation playback cleanly', async () => {
      const ir = generateDemoSceneIR('clean');
      ir.materials.push({
        id: 'mat_diamond',
        name: 'Dispersive Diamond',
        baseColor: [0.99, 0.99, 1.0, 1.0],
        metallic: 0.0,
        roughness: 0.04,
        ior: 2.417,
        transmission: 0.98,
        dispersion: 0.88,
      });
      ir.animations = [
        {
          id: 'anim_turret_spin',
          name: 'TurretSpin',
          duration: 3.0,
          loop: true,
          channels: [
            {
              nodeId: ir.nodes[0].id,
              path: 'rotation',
              interpolation: 'linear',
              times: [0, 3],
              values: [0, 0, 0, 1, 0, 0.707107, 0, 0.707107],
            },
          ],
        },
      ];

      const res = await exportSceneToHTMLWithMetrics(ir);
      expect(res.html).toContain('let disp = f32(flags >> 2u) * 0.01;');
      expect(res.html).toContain('id="btn-anim"');
      expect(res.html).toContain('anim_turret_spin');
      expect(res.html).toContain('stepAnim(');
      expect(res.rawBytes).toBeLessThan(40_000);
      expect(res.gzipBytes).toBeLessThan(15_000);

      // Verify embedded JS parses with zero syntax errors
      const scriptMatch = res.html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
      expect(scriptMatch).toBeTruthy();
      expect(() => new Function(scriptMatch![1])).not.toThrow();
    });
  });

  describe('Zero-dependency MCP JSON-RPC 2.0 server & stdio round-trip', () => {
    it('executes full initialize -> tools/list -> demo -> verify -> autofix -> export_html workflow', async () => {
      const server = new BaryMcpServer();

      const init = await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05' },
      });
      expect(init?.error).toBeUndefined();
      expect((init?.result as { serverInfo: { name: string } }).serverInfo.name).toBe('bary-mcp');

      // Notification returns null
      const notif = await server.handleMessage({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      expect(notif).toBeNull();

      // List all 7 tools
      const list = await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const tools = (list?.result as { tools: Array<{ name: string }> }).tools;
      expect(tools.map((t) => t.name)).toEqual([
        'bary_validate_ir',
        'bary_verify_scene',
        'bary_autofix_scene',
        'bary_diff_ir',
        'bary_patch_ir',
        'bary_export_html',
        'bary_generate_demo_scene',
        'bary_inspect_scene',
      ]);

      // 1. Generate broken demo scene
      const genRes = await server.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'bary_generate_demo_scene', arguments: { variant: 'broken' } },
      });
      const brokenPayload = (genRes?.result as { structuredContent: { ir: BarySceneIR } }).structuredContent;
      expect(brokenPayload.ir.schema).toBe('bary.scene.v1');

      // 2. Verify broken scene
      const verRes = await server.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'bary_verify_scene', arguments: { ir: brokenPayload.ir } },
      });
      const verPayload = (verRes?.result as { structuredContent: { passed: boolean; issues: unknown[] } })
        .structuredContent;
      expect(verPayload.passed).toBe(false);
      expect(verPayload.issues.length).toBeGreaterThanOrEqual(3);

      // 3. Auto-fix broken scene
      const fixRes = await server.handleMessage({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'bary_autofix_scene', arguments: { ir: brokenPayload.ir } },
      });
      const fixPayload = (
        fixRes?.result as {
          structuredContent: { fixed: boolean; after: { passed: boolean; score: number }; ir: BarySceneIR };
        }
      ).structuredContent;
      expect(fixPayload.fixed).toBe(true);
      expect(fixPayload.after.passed).toBe(true);
      expect(fixPayload.after.score).toBe(100);

      // 4. Diff & Patch tools
      const diffRes = await server.handleMessage({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'bary_diff_ir', arguments: { before: brokenPayload.ir, after: fixPayload.ir } },
      });
      const diffPayload = (diffRes?.result as { structuredContent: { ops: unknown[] } }).structuredContent;
      expect(diffPayload.ops.length).toBeGreaterThan(0);

      const patchRes = await server.handleMessage({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'bary_patch_ir', arguments: { ir: brokenPayload.ir, patch: diffPayload } },
      });
      const patchPayload = (
        patchRes?.result as { structuredContent: { validation: { ok: boolean }; canonicalJson: string } }
      ).structuredContent;
      expect(patchPayload.validation.ok).toBe(true);
      expect(patchPayload.canonicalJson).toBe(serializeSceneIR(fixPayload.ir));

      // 5. Validate IR tool
      const valRes = await server.handleMessage({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'bary_validate_ir', arguments: { ir: fixPayload.ir } },
      });
      expect((valRes?.result as { structuredContent: { valid: boolean } }).structuredContent.valid).toBe(true);

      // 6. Export single-file HTML
      const htmlRes = await server.handleMessage({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'bary_export_html', arguments: { ir: fixPayload.ir } },
      });
      const htmlPayload = (
        htmlRes?.result as {
          structuredContent: { html: string; rawBytes: number; gzipBytes: number; verifyPassed: boolean };
        }
      ).structuredContent;
      expect(htmlPayload.verifyPassed).toBe(true);
      expect(htmlPayload.rawBytes).toBeLessThan(40_000);
      expect(htmlPayload.gzipBytes).toBeGreaterThan(0);
      expect(htmlPayload.html).toContain('<!DOCTYPE html>');
    });

    it('supports both NDJSON and Content-Length stdio framing cleanly', async () => {
      const parser = new McpStreamFramingParser();
      const body = JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' });
      const framed = `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`;
      const msgs = parser.feed(framed);
      expect(parser.detectedMode).toBe('content-length');
      expect(msgs).toEqual([body]);

      const server = new BaryMcpServer();
      const resp = await server.handleMessage(msgs[0]);
      const encoded = formatMcpResponse(resp!, 'content-length');
      expect(encoded).toMatch(/^Content-Length: \d+\r\n\r\n\{/);
    });

    it('completes real stdio child-process JSON-RPC round-trip against bin/bary-mcp.mjs when dist is built', () => {
      const engineDir = path.resolve(import.meta.dirname, '..');
      const distMcp = path.join(engineDir, 'dist/mcp/index.js');
      const binMcp = path.join(engineDir, 'bin/bary-mcp.mjs');
      if (!fs.existsSync(distMcp)) {
        // Fresh checkout before `npm run build` — covered by in-process protocol test above.
        return;
      }

      const broken = generateDemoSceneIR('broken');
      const stdinPayload = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'bary_generate_demo_scene', arguments: { variant: 'broken' } },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'bary_verify_scene', arguments: { ir: broken } },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'bary_autofix_scene', arguments: { ir: broken } },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'bary_export_html', arguments: { ir: generateDemoSceneIR('clean') } },
        }),
      ].join('\n') + '\n';

      const proc = spawnSync(process.execPath, [binMcp], {
        input: stdinPayload,
        encoding: 'utf8',
        timeout: 15_000,
      });

      expect(proc.status).toBe(0);
      expect(proc.stderr).toBe('');

      const lines = proc.stdout
        .trim()
        .split('\n')
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as JsonRpcResponse);

      expect(lines.length).toBe(6);
      expect(lines.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
      expect((lines[1].result as { tools: unknown[] }).tools.length).toBe(8);
      expect((lines[3].result as { structuredContent: { passed: boolean } }).structuredContent.passed).toBe(false);
      expect((lines[4].result as { structuredContent: { fixed: boolean; after: { score: number } } }).structuredContent.fixed).toBe(true);
      expect((lines[4].result as { structuredContent: { after: { score: number } } }).structuredContent.after.score).toBe(100);
      expect((lines[5].result as { structuredContent: { rawBytes: number; verifyPassed: boolean } }).structuredContent.verifyPassed).toBe(true);
      expect((lines[5].result as { structuredContent: { rawBytes: number } }).structuredContent.rawBytes).toBeLessThan(40_000);
    });

    it('accurately verifies orthographic frustums, lens-shift framing, ortho autoFix & Nishita physical auto-sun (v2.4.63)', () => {
      // 1. Orthographic camera with tight orthoHalfHeight catches out-of-frustum CAD object & autoFix enlarges orthoHalfHeight
      const orthoIR = generateDemoSceneIR('clean');
      orthoIR.cameras[0].projection = 'orthographic';
      orthoIR.cameras[0].orthoHalfHeight = 0.25; // far too tight for the pedestal showcase!
      const badOrtho = verifySceneIR(orthoIR);
      expect(badOrtho.issues.some((i) => i.code === 'OUT_OF_FRUSTUM')).toBe(true);

      const fixedOrtho = autoFixSceneIR(orthoIR);
      expect(fixedOrtho.fixed).toBe(true);
      expect(fixedOrtho.ir.cameras[0].projection).toBe('orthographic');
      expect(fixedOrtho.ir.cameras[0].orthoHalfHeight!).toBeGreaterThan(2.0);
      expect(fixedOrtho.after.passed).toBe(true);

      // 2. Architectural vertical lens shift moves a high object cleanly into frustum (no false OUT_OF_FRUSTUM!)
      const shiftedIR = generateDemoSceneIR('clean');
      shiftedIR.nodes = shiftedIR.nodes.filter((n) => n.id === 'node_floor' || n.id === 'node_pedestal_base');
      const hero = shiftedIR.nodes.find((n) => n.id === 'node_pedestal_base')!;
      hero.position = [0, 7.5, 0];
      hero.grounded = false;
      shiftedIR.cameras[0].position = [0, 1.5, 8];
      shiftedIR.cameras[0].target = [0, 1.5, 0];
      shiftedIR.cameras[0].fovDeg = 45;
      shiftedIR.cameras[0].shiftY = 0;
      expect(verifySceneIR(shiftedIR).issues.some((i) => i.code === 'OUT_OF_FRUSTUM')).toBe(true);
      shiftedIR.cameras[0].shiftY = 0.75; // tilt-shift upward brings high tower into view!
      expect(verifySceneIR(shiftedIR).issues.some((i) => i.code === 'OUT_OF_FRUSTUM')).toBe(false);

      // 3. Nishita physical sky with 0 explicit lights passes daytime lighting audit, but flags DARK_SCENE at night
      const nishitaIR = generateDemoSceneIR('clean');
      nishitaIR.lights = [];
      nishitaIR.environment.hdriPreset = 'nishita_physical';
      nishitaIR.environment.sunElevationDeg = 28;
      nishitaIR.environment.sunAzimuthDeg = 120;
      const dayAudit = verifySceneIR(nishitaIR);
      expect(dayAudit.issues.some((i) => i.code === 'DARK_SCENE')).toBe(false);
      expect(dayAudit.passed).toBe(true);

      nishitaIR.environment.sunElevationDeg = -10; // below horizon -> dark night
      const nightAudit = verifySceneIR(nishitaIR);
      expect(nightAudit.issues.some((i) => i.code === 'DARK_SCENE')).toBe(true);
    });

    it('supports bary_inspect_scene, MCP resources/list & resources/read, and multi-header Content-Length framing (v2.4.71)', async () => {
      const server = new BaryMcpServer();

      // 1. resources/list & resources/read
      const resList = await server.handleMessage({ jsonrpc: '2.0', id: 10, method: 'resources/list' });
      const resources = (resList?.result as { resources: Array<{ uri: string }> }).resources;
      expect(resources.map((r) => r.uri)).toEqual(['bary://server/info', 'bary://schema/ir-v1']);

      const schemaRead = await server.handleMessage({
        jsonrpc: '2.0',
        id: 11,
        method: 'resources/read',
        params: { uri: 'bary://schema/ir-v1' },
      });
      const schemaContent = JSON.parse(
        (schemaRead?.result as { contents: Array<{ text: string }> }).contents[0].text,
      ) as { lightUnits: string[]; materialTextureSlots: string[] };
      expect(schemaContent.lightUnits).toContain('watts');
      expect(schemaContent.materialTextureSlots).toContain('anisotropyTextureId');

      const missingRead = await server.handleMessage({
        jsonrpc: '2.0',
        id: 12,
        method: 'resources/read',
        params: { uri: 'bary://does/not/exist' },
      });
      expect(missingRead?.error?.code).toBe(-32002);

      // 2. bary_inspect_scene tool returns accurate counts, worldBounds, activeCamera, lights & textures
      const ir = generateDemoSceneIR('clean');
      const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
      ir.textures = [{ id: 'tex_0', name: 'Plate', width: 64, height: 64, srgb: true, dataUri: png1x1 }];
      ir.materials[0].albedoTextureId = 'tex_0';
      ir.lights[0].unit = 'lux';

      const inspect = await server.handleMessage({
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: { name: 'bary_inspect_scene', arguments: { ir } },
      });
      const manifest = (
        inspect?.result as {
          structuredContent: {
            counts: { nodes: number; textures: number; materials: number; lights: number };
            worldBounds: { min: number[]; max: number[] };
            lights: Array<{ unit: string }>;
            materials: Array<{ hasTextures: boolean }>;
          };
        }
      ).structuredContent;
      expect(manifest.counts.nodes).toBe(ir.nodes.length);
      expect(manifest.counts.textures).toBe(1);
      expect(manifest.worldBounds.max[1]).toBeGreaterThan(manifest.worldBounds.min[1]);
      expect(manifest.lights[0].unit).toBe('lux');
      expect(manifest.materials[0].hasTextures).toBe(true);

      // 3. Multi-header LSP/MCP Content-Type + Content-Length framing parses cleanly across split chunks
      const parser = new McpStreamFramingParser();
      const body = JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' });
      const frame =
        `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n` +
        `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n` +
        body;
      expect(parser.feed(frame.slice(0, 35))).toEqual([]);
      const parsedMsgs = parser.feed(frame.slice(35));
      expect(parser.detectedMode).toBe('content-length');
      expect(parsedMsgs).toEqual([body]);
    });

    it('detects & auto-repairs dangling material textures and orphan animation targets, and honors physical HDRI domes (v2.4.74)', () => {
      const ir = generateDemoSceneIR('clean');
      const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
      ir.textures = [{ id: 'tex_valid', name: 'ValidMap', width: 4, height: 4, srgb: true, dataUri: png1x1 }];
      ir.materials[0].albedoTextureId = 'tex_valid';
      ir.materials[0].normalTextureId = 'tex_missing_norm';
      ir.materials[0].anisotropyTextureId = 'tex_missing_aniso';
      ir.animations = [
        {
          id: 'anim_orphan',
          name: 'MixedClip',
          duration: 1.0,
          channels: [
            { nodeId: 'node_deleted_ghost', path: 'translation', times: [0, 1], values: [0, 0, 0, 1, 0, 0] },
            { nodeId: ir.nodes[1].id, path: 'translation', times: [0, 1], values: [0, 0, 0, 0, 0.2, 0] },
          ],
        },
        {
          id: 'anim_all_dead',
          name: 'DeadClip',
          duration: 1.0,
          channels: [
            { nodeId: 'node_gone', path: 'scale', times: [0, 1], values: [1, 1, 1, 2, 2, 2] },
          ],
        },
      ];

      const before = verifySceneIR(ir);
      expect(before.passed).toBe(false);
      expect(before.issues.filter((i) => i.code === 'DANGLING_TEXTURE')).toHaveLength(2);
      expect(before.issues.filter((i) => i.code === 'DANGLING_ANIMATION_NODE')).toHaveLength(2);

      const fix = autoFixSceneIR(ir);
      expect(fix.fixed).toBe(true);
      expect(fix.after.passed).toBe(true);
      expect(fix.after.score).toBe(100);
      expect(fix.ir.materials[0].albedoTextureId).toBe('tex_valid');
      expect(fix.ir.materials[0].normalTextureId).toBeUndefined();
      expect(fix.ir.materials[0].anisotropyTextureId).toBeUndefined();
      expect(fix.ir.animations).toHaveLength(1);
      expect(fix.ir.animations![0].channels).toHaveLength(1);
      expect(fix.ir.animations![0].channels[0].nodeId).toBe(ir.nodes[1].id);
      expect(safeParseSceneIR(fix.ir).ok).toBe(true);

      // Physical HDRI domes (studio_softbox_dome or explicit .hdr map) illuminate zero-light scenes
      const domeIR = generateDemoSceneIR('clean');
      domeIR.lights = [];
      domeIR.environment.hdriPreset = 'studio_softbox_dome';
      domeIR.environment.ambientIntensity = 0.6;
      expect(verifySceneIR(domeIR).issues.some((i) => i.code === 'DARK_SCENE')).toBe(false);

      domeIR.environment.hdriPreset = 'assets/studio_4k.hdr';
      expect(verifySceneIR(domeIR).issues.some((i) => i.code === 'DARK_SCENE')).toBe(false);

      domeIR.environment.ambientIntensity = 0.04; // too dim even with dome -> still flags DARK_SCENE
      expect(verifySceneIR(domeIR).issues.some((i) => i.code === 'DARK_SCENE')).toBe(true);
    });
  });
});
