/**
 * Automated Real-Chrome WebGPU E2E Verification & Flagship Showcase Benchmark Runner (Ferrum 2.1).
 * Verifies 0 console, 0 page, and 0 WebGPU validation errors across:
 * 1. LittlestTokyo.glb Cinema Moods (Tokyo Rain Night SSR + 24k GPU Rain, Golden Sunset God Rays) + 1x/9x/16x/36x Speed Parity Benchmark
 * 2. 500,000 GPU Compute Particles + 2,000 Rust 3D Colliding Rigid Bodies Physics Arena
 * 3. 1-Line Three.js Migration Duel (`from 'three'` vs `from '@ferrum/engine/three'` on 10,000 OOP Meshes!)
 * 4. Official Khronos/Three.js GLB Gallery (DamagedHelmet.glb, RobotExpressive.glb, Foundry Core)
 * 5. 20-Point 2.1.0 WebGPU Verification Suite + 10k / 50k / 100k Direct-SDR Swarm Benchmark
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const URL = process.env.FERRUM_URL || 'http://127.0.0.1:4175/';
const OUT_DIR = process.env.FERRUM_OUT_DIR || resolve(process.cwd(), 'e2e-results');
mkdirSync(OUT_DIR, { recursive: true });

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

async function launchWebGPUChrome() {
  const executablePath = findChromeExecutable();
  const baseArgs = [
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
    '--disable-gpu-sandbox',
    '--no-sandbox',
  ];

  const probeAdapter = async (browser) => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await p.goto(URL, { waitUntil: 'domcontentloaded' });
    const info = await p.evaluate(async () => {
      if (!navigator.gpu) return { ok: false, reason: `no navigator.gpu (secure=${window.isSecureContext})` };
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return { ok: false, reason: 'null adapter' };
      const ai = adapter.info || {};
      return {
        ok: true,
        vendor: ai.vendor || 'unknown',
        architecture: ai.architecture || 'unknown',
        device: ai.device || 'unknown',
        description: ai.description || 'unknown',
        isFallbackAdapter: Boolean(adapter.isFallbackAdapter),
      };
    });
    await p.close();
    return info;
  };

  let browser = await chromium.launch({
    executablePath,
    headless: false,
    args: ['--headless=new', '--window-size=1440,900', ...baseArgs],
  });
  const adapterInfo = await probeAdapter(browser);
  if (adapterInfo.ok) return { browser, adapterInfo, mode: 'headless-new' };

  await browser.close();
  browser = await chromium.launch({
    executablePath,
    headless: false,
    args: ['--window-size=1440,900', ...baseArgs],
  });
  return { browser, adapterInfo: await probeAdapter(browser), mode: 'headed' };
}

async function main() {
  const { browser, adapterInfo, mode } = await launchWebGPUChrome();
  console.log(`[e2e] Chrome launched (${mode}), WebGPU adapter:`, JSON.stringify(adapterInfo));
  if (!adapterInfo.ok) {
    await browser.close();
    throw new Error(`WebGPU adapter unavailable: ${adapterInfo.reason}`);
  }

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  const consoleWarnings = [];
  const pageErrors = [];

  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error') consoleErrors.push(text);
    else if (msg.type() === 'warning') consoleWarnings.push(text);
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__FERRUM_APP__), { timeout: 20000 });

  // Wait for LittlestTokyo split-screen to render
  await page.waitForFunction(
    () => {
      const st = window.__FERRUM_APP__.getState();
      return st.tokyoStats && st.tokyoStats.ferrum.drawCalls > 0 && st.tokyoStats.three.drawCalls > 0;
    },
    { timeout: 30000 },
  );
  await page.waitForTimeout(1600);

  // 1. Cyber Tokyo Rain Night Split-Screen vs Three.js Official
  await page.screenshot({ path: resolve(OUT_DIR, '01-tokyo-night-split.png') });
  const tokyoNightStats = await page.evaluate(() => window.__FERRUM_APP__.getState().tokyoStats);
  console.log('[e2e] Tokyo Rain Night split stats:', JSON.stringify(tokyoNightStats));

  // 2. Golden Sunset (Volumetric God Rays + 12-tap Soft Shadows + SSR) Split-Screen
  await page.evaluate(() => window.__FERRUM_APP__.setTokyoConfig(1, 'split', 'sunset'));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: resolve(OUT_DIR, '02-tokyo-sunset-split.png') });

  // 3. Same-Pipeline LittlestTokyo Benchmark across 1x / 9x / 16x / 36x (7,704 nodes!)
  console.log('[e2e] Running fair Same-Pipeline LittlestTokyo benchmark (1x, 9x, 16x, 36x)...');
  const tokyoBench = await page.evaluate(async () => {
    return await window.__FERRUM_APP__.runTokyoBenchmark([1, 9, 16, 36]);
  });
  console.log('[e2e] LittlestTokyo 1x–36x benchmark:', JSON.stringify(tokyoBench, null, 2));

  // 4. 500,000 GPU Compute Particles + 2,000 Rust 3D Colliding Rigid Bodies Physics Arena
  console.log('[e2e] Testing 500k GPU Compute Particles + 2,000 Rust 3D Physics Arena...');
  await page.evaluate(() => window.__FERRUM_APP__.switchMode('physics'));
  await page.waitForTimeout(1600);
  const physicsStats = await page.evaluate(() => window.__FERRUM_APP__.getState().physicsStats);
  await page.screenshot({ path: resolve(OUT_DIR, '03-physics-500k-arena.png') });
  console.log('[e2e] Physics + 500k GPU Particles live stats:', JSON.stringify(physicsStats));

  // 5. 1-Line Three.js Migration Duel (`from 'three'` vs `from '@ferrum/engine/three'`, 10,000 OOP Meshes)
  console.log('[e2e] Running 1-Line Three.js Migration Duel (10,000 OOP Meshes)...');
  const compatDuel = await page.evaluate(async () => {
    return await window.__FERRUM_APP__.runCompatDuel(10_000);
  });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: resolve(OUT_DIR, '04-compat-1line-duel.png') });
  console.log('[e2e] 1-Line Three.js Migration Duel:', JSON.stringify(compatDuel, null, 2));

  // 6. 20-Point 2.1.0 Verification Suite
  console.log('[e2e] Running 20-Point Ferrum 2.1.0 Verification Suite...');
  const verifyReport = await page.evaluate(async () => {
    await window.__FERRUM_APP__.switchMode('verify');
    for (let i = 0; i < 200; i++) {
      const st = window.__FERRUM_APP__.getState();
      if (st.lastVerifyReport) return st.lastVerifyReport;
      await new Promise((r) => setTimeout(r, 150));
    }
    return null;
  });
  await page.waitForTimeout(800);
  await page.screenshot({ path: resolve(OUT_DIR, '05-verify-suite-20.png') });
  console.log(
    '[e2e] Verification summary:',
    `${verifyReport?.passedCount}/${verifyReport?.totalCount} passed | GPU errors: ${verifyReport?.webgpuValidationErrors?.length}`,
  );

  // 7. 10k / 50k / 100k Direct-SDR Dynamic PBR Swarm Benchmark vs Three.js WebGPU / WebGL2
  const runTier = async (count) => {
    console.log(`[e2e] Running Direct-SDR swarm head-to-head @ ${count.toLocaleString()} entities...`);
    return await page.evaluate(async (n) => {
      await window.__FERRUM_APP__.setBenchmarkConfig('ferrum', n, true);
      return await window.__FERRUM_APP__.runAutomatedSuite();
    }, count);
  };
  const bench10k = await runTier(10_000);
  const bench50k = await runTier(50_000);
  const bench100k = await runTier(100_000);
  await page.waitForTimeout(800);
  await page.screenshot({ path: resolve(OUT_DIR, '06-swarm-100k-results.png') });

  const summary = {
    timestamp: new Date().toISOString(),
    adapterInfo,
    tokyoNightStats,
    tokyoBench,
    physicsStats,
    compatDuel,
    verifyReport,
    swarmBenchmarks: { '10k': bench10k, '50k': bench50k, '100k': bench100k },
    consoleErrors,
    consoleWarnings,
    pageErrors,
  };

  const reportPath = resolve(OUT_DIR, 'e2e-report.json');
  writeFileSync(reportPath, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`[e2e] Saved full report to ${reportPath}`);

  const webgpuWarnings = consoleWarnings.filter((w) =>
    /WGSL|Invalid ShaderModule|Invalid ComputePipeline|Invalid RenderPipeline|Invalid CommandBuffer/i.test(w),
  );
  console.log(
    '[e2e] Console errors:',
    consoleErrors.length,
    '| Page errors:',
    pageErrors.length,
    '| WebGPU warnings:',
    webgpuWarnings.length,
  );

  await browser.close();

  if (!verifyReport?.allPassed || consoleErrors.length > 0 || pageErrors.length > 0 || webgpuWarnings.length > 0) {
    console.error('[e2e] FAILED:', {
      verifyPassed: verifyReport?.allPassed,
      passedCount: verifyReport?.passedCount,
      totalCount: verifyReport?.totalCount,
      failedChecks: verifyReport?.checks?.filter((c) => !c.passed),
      consoleErrors,
      pageErrors,
      webgpuWarnings: webgpuWarnings.slice(0, 6),
    });
    process.exit(1);
  }
  console.log('[e2e] ALL 2.1.0 VERIFICATION & FLAGSHIP BENCHMARK CHECKS PASSED!');
}

main().catch((err) => {
  console.error('[e2e] Fatal error:', err);
  process.exit(1);
});
