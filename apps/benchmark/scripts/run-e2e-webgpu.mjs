/**
 * Automated Real-Chrome WebGPU E2E Verification & Three.js Official Benchmark Runner (Ferrum 2.0).
 * Verifies 0 console, 0 page, and 0 WebGPU validation errors across:
 * 1. Side-by-side LittlestTokyo.glb vs Three.js 0.188 official webgl_animation_keyframes (1x / 4x / 9x / 16x)
 * 2. Official Khronos/Three.js GLB Gallery (DamagedHelmet.glb, RobotExpressive.glb 14 clips, Foundry Core)
 * 3. 16-Point 2.0.0 WebGPU Verification Suite (Draco, Animation, Skinning, IBL, SSAO, Bloom, Raycast, 50k Swarm)
 * 4. 10k / 50k / 100k Dynamic PBR Swarm Benchmark vs Three.js WebGL2 / WebGPU / OOP
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const URL = process.env.FERRUM_URL || 'http://127.0.0.1:4173/';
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
  if (adapterInfo.ok) {
    return { browser, adapterInfo, mode: 'headless-new' };
  }

  await browser.close();
  browser = await chromium.launch({
    executablePath,
    headless: false,
    args: ['--window-size=1440,900', ...baseArgs],
  });
  const info2 = await probeAdapter(browser);
  return { browser, adapterInfo: info2, mode: 'headed' };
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

  // Wait for LittlestTokyo.glb to load on both panes
  await page.waitForFunction(
    () => {
      const st = window.__FERRUM_APP__.getState();
      return st.tokyoStats && st.tokyoStats.ferrum.drawCalls > 0 && st.tokyoStats.three.drawCalls > 0;
    },
    { timeout: 30000 },
  );
  await page.waitForTimeout(1800);

  // 1. LittlestTokyo 1x Split-Screen Screenshot (Three.js Official vs Ferrum 2.0 WebGPU HDR)
  const tokyoLive1x = await page.evaluate(() => window.__FERRUM_APP__.getState().tokyoStats);
  await page.screenshot({ path: resolve(OUT_DIR, '01-tokyo-split-1x.png') });
  console.log('[e2e] LittlestTokyo 1x split stats:', JSON.stringify(tokyoLive1x));

  // Full-width Ferrum 2.0 LittlestTokyo screenshot
  await page.evaluate(() => window.__FERRUM_APP__.setTokyoConfig(1, 'ferrum'));
  await page.waitForTimeout(1000);
  await page.screenshot({ path: resolve(OUT_DIR, '02-tokyo-ferrum-1x-full.png') });

  // 9x Animated LittlestTokyo Split-Screen Stress Screenshot
  await page.evaluate(() => window.__FERRUM_APP__.setTokyoConfig(9, 'split'));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: resolve(OUT_DIR, '03-tokyo-split-9x.png') });

  // Exclusive Head-to-Head LittlestTokyo Benchmark across 1x / 4x / 9x / 16x
  console.log('[e2e] Running exclusive LittlestTokyo benchmark (1x, 4x, 9x, 16x)...');
  const tokyoBench = await page.evaluate(async () => {
    return await window.__FERRUM_APP__.runTokyoBenchmark([1, 4, 9, 16]);
  });
  console.log('[e2e] LittlestTokyo benchmark rows:', JSON.stringify(tokyoBench, null, 2));

  // 2. Official GLB Gallery: DamagedHelmet.glb + RobotExpressive.glb (9x Dance squad) + GLB Parse Benchmark
  console.log('[e2e] Testing Official GLB Gallery (DamagedHelmet, RobotExpressive, Foundry)...');
  await page.evaluate(() => window.__FERRUM_APP__.selectGalleryModel('helmet'));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: resolve(OUT_DIR, '04-gallery-helmet.png') });

  await page.evaluate(() => window.__FERRUM_APP__.selectGalleryModel('robot', 'Dance', 9));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: resolve(OUT_DIR, '05-gallery-robot-9x.png') });

  const glbBench = await page.evaluate(async () => {
    return await window.__FERRUM_APP__.runGlbParseBenchmark();
  });
  console.log('[e2e] GLB Parse Benchmark:', JSON.stringify(glbBench, null, 2));

  // 3. 16-Point 2.0.0 Verification Suite (with GPUDevice.popErrorScope validation check)
  console.log('[e2e] Running 16-point Ferrum 2.0.0 Verification Suite...');
  const verifyReport = await page.evaluate(async () => {
    await window.__FERRUM_APP__.switchMode('verify');
    for (let i = 0; i < 180; i++) {
      const st = window.__FERRUM_APP__.getState();
      if (st.lastVerifyReport) return st.lastVerifyReport;
      await new Promise((r) => setTimeout(r, 150));
    }
    return null;
  });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: resolve(OUT_DIR, '06-verify-suite-16.png') });
  console.log('[e2e] Verification report:', JSON.stringify(verifyReport, null, 2));

  // 4. 100k Dynamic PBR Swarm Benchmark vs Three.js
  const runTier = async (count) => {
    console.log(`[e2e] Running 100k-swarm head-to-head @ ${count.toLocaleString()} entities...`);
    return await page.evaluate(async (n) => {
      await window.__FERRUM_APP__.setBenchmarkConfig('ferrum', n, true);
      return await window.__FERRUM_APP__.runAutomatedSuite();
    }, count);
  };

  const bench10k = await runTier(10_000);
  const bench50k = await runTier(50_000);
  const bench100k = await runTier(100_000);
  await page.waitForTimeout(800);
  await page.screenshot({ path: resolve(OUT_DIR, '07-benchmark-100k-results.png') });

  const summary = {
    timestamp: new Date().toISOString(),
    adapterInfo,
    tokyoLive1x,
    tokyoBench,
    glbBench,
    verifyReport,
    swarmBenchmarks: {
      '10k': bench10k,
      '50k': bench50k,
      '100k': bench100k,
    },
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
      consoleErrors,
      pageErrors,
      webgpuWarnings: webgpuWarnings.slice(0, 5),
    });
    process.exit(1);
  }
  console.log('[e2e] ALL 2.0.0 VERIFICATION & BENCHMARK CHECKS PASSED!');
}

main().catch((err) => {
  console.error('[e2e] Fatal error:', err);
  process.exit(1);
});
