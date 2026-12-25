#!/usr/bin/env node
/**
 * Bary v2.4.0 — Reproducible 30-Second Killer Demo
 *
 * Demonstrates the complete closed-loop AI-Native 3D pipeline in < 1 second:
 *   1. Generate intentionally broken Robotic Display Pedestal IR (`bary.scene.v1`)
 *   2. Run deterministic `verifySceneIR` (penetration depth, floating gap, camera clipping, score)
 *   3. Run `autoFixSceneIR` + `diffSceneIR` and print compact Git-diffable JSON patch
 *   4. Re-verify repaired scene (`passed: true`, score `100/100`)
 *   5. Export zero-CDN single-file interactive WebGPU + Canvas3D HTML to `examples/out/bary-killer-demo.html`
 *
 * Usage: npm run demo:30s  (or `node examples/killer-demo-30s.mjs` after `npm run build`)
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { exportSceneToHTMLWithMetrics } from '../packages/engine/dist/export/index.js';
import { diffSceneIR, parseSceneIR, serializeSceneIR } from '../packages/engine/dist/ir/index.js';
import { autoFixSceneIR, generateDemoSceneIR, verifySceneIR } from '../packages/engine/dist/verify/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(__dirname, 'out/bary-killer-demo.html');

const totalStart = performance.now();

console.log('========================================================================');
console.log(' Bary v2.4.0 — 30-Second AI-Native 3D Killer Demo');
console.log('========================================================================\n');

// Stage 1: Generate broken robotic display pedestal
console.log('[Stage 1/5] Generating intentionally broken Robotic Display Pedestal (bary.scene.v1)...');
const brokenIR = generateDemoSceneIR('broken');
console.log(
  `  Scene: "${brokenIR.meta.name}" | schema=${brokenIR.schema} | ${brokenIR.nodes.length} nodes | ${brokenIR.materials.length} materials | ${brokenIR.lights.length} lights\n`,
);

// Stage 2: Deterministic verifySceneIR audit
console.log('[Stage 2/5] Running deterministic verifySceneIR audit...');
const tVerify0 = performance.now();
const beforeReport = verifySceneIR(brokenIR);
const verifyBeforeMs = performance.now() - tVerify0;

const penIssues = beforeReport.issues.filter((i) => i.code === 'PENETRATION');
const floatIssues = beforeReport.issues.filter((i) => i.code === 'FLOATING');
const nearClipIssues = beforeReport.issues.filter((i) => i.code === 'NEAR_PLANE_CLIP');
const frustumIssues = beforeReport.issues.filter((i) => i.code === 'OUT_OF_FRUSTUM');
const otherIssues = beforeReport.issues.filter(
  (i) =>
    i.code !== 'PENETRATION' &&
    i.code !== 'FLOATING' &&
    i.code !== 'NEAR_PLANE_CLIP' &&
    i.code !== 'OUT_OF_FRUSTUM',
);

console.log(
  `  Initial Audit: passed=${beforeReport.passed} | score=${beforeReport.score}/100 | issues=${beforeReport.issues.length} | latency=${verifyBeforeMs.toFixed(2)} ms`,
);
for (const p of penIssues) {
  console.log(
    `    • [PENETRATION] ${p.nodeIds.join(' <-> ')}: depth=${p.metrics?.depth ?? 0}m, overlapVol=${p.metrics?.overlapVolume ?? 0}m³`,
  );
}
for (const f of floatIssues) {
  console.log(
    `    • [FLOATING]    ${f.nodeIds[0]} above ${f.nodeIds[1] ?? 'support'}: gap=${f.metrics?.gap ?? 0}m (supportY=${f.metrics?.supportY ?? 0}m)`,
  );
}
for (const o of otherIssues) {
  console.log(`    • [${o.code}] ${o.message}`);
}
console.log(
  `    • [CAMERA CLIP] outOfFrustum=${frustumIssues.length}, nearPlaneClip=${nearClipIssues.length}\n`,
);

if (beforeReport.passed) {
  throw new Error('Expected broken demo scene to fail verifySceneIR.');
}

// Stage 3: autoFixSceneIR + compact Git-diffable JSON patch
console.log('[Stage 3/5] Running autoFixSceneIR + diffSceneIR...');
const tFix0 = performance.now();
const fixResult = autoFixSceneIR(brokenIR);
const fixMs = performance.now() - tFix0;
const patch = diffSceneIR(brokenIR, fixResult.ir);

console.log(
  `  Repaired in ${fixResult.iterations} iteration(s) (${fixMs.toFixed(2)} ms) | ${patch.ops.length} semantic patch ops | touchedNodes=[${patch.summary.touchedNodes.join(', ')}]`,
);
console.log('  Compact Git-diffable patch (bary.scene.patch.v1):');
console.log(
  JSON.stringify(
    {
      schema: patch.schema,
      ops: patch.ops.map(({ op, path, oldValue, value }) => ({ op, path, oldValue, value })),
    },
    null,
    2,
  ),
);
console.log('');

// Stage 4: Re-verify repaired scene
console.log('[Stage 4/5] Re-verifying repaired IR (schema + verifySceneIR)...');
const validatedIR = parseSceneIR(serializeSceneIR(fixResult.ir));
const tReverify0 = performance.now();
const afterReport = verifySceneIR(validatedIR);
const reverifyMs = performance.now() - tReverify0;

console.log(
  `  Final Audit: passed=${afterReport.passed} | score=${afterReport.score}/100 | issues=${afterReport.issues.length} | penetrations=${afterReport.stats.penetrationPairs} | floating=${afterReport.stats.floatingNodes} | outOfFrustum=${afterReport.stats.outOfFrustumNodes} | latency=${reverifyMs.toFixed(2)} ms\n`,
);

if (!afterReport.passed || afterReport.score !== 100 || afterReport.issues.length !== 0) {
  throw new Error(`Expected verified 100/100 scene after autoFixSceneIR, got ${afterReport.score}/100`);
}

// Stage 5: Export standalone zero-CDN HTML
console.log('[Stage 5/5] Exporting zero-CDN single-file interactive HTML viewer...');
const tExport0 = performance.now();
const exported = await exportSceneToHTMLWithMetrics(validatedIR, {
  title: 'Bary v2.4.0 — Verified Robotic Pedestal',
});
const exportMs = performance.now() - tExport0;

const hasExternalUrl = /<(?:script|link)[^>]+(?:src|href)\s*=\s*["']https?:\/\//i.test(exported.html);
if (hasExternalUrl) {
  throw new Error('Generated HTML contains external CDN script/stylesheet URL!');
}
if (exported.rawBytes >= 45_000) {
  throw new Error(`Generated HTML exceeded 45 KB raw budget: ${exported.rawBytes} bytes`);
}
if (exported.gzipBytes >= 15_000) {
  throw new Error(`Generated HTML exceeded 15 KB gzip budget: ${exported.gzipBytes} bytes`);
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, exported.html, 'utf8');

const totalMs = performance.now() - totalStart;
console.log(`  Output: ${outPath}`);
console.log(
  `  Size:   ${(exported.rawBytes / 1024).toFixed(2)} KB raw (${exported.rawBytes} B) | ${(exported.gzipBytes / 1024).toFixed(2)} KB gzip (${exported.gzipBytes} B) | external CDN URLs: 0`,
);
console.log(`  Timing: verify=${verifyBeforeMs.toFixed(2)} ms | autofix=${fixMs.toFixed(2)} ms | re-verify=${reverifyMs.toFixed(2)} ms | export=${exportMs.toFixed(2)} ms | total=${totalMs.toFixed(2)} ms`);
console.log('\n[PASS] 30-Second Killer Demo completed cleanly.');
