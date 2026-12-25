/**
 * Automated Real-Chrome WebGPU E2E Verification & Three.js Head-to-Head Benchmark Runner.
 * Launches local Chrome with hardware WebGPU, verifies 0 console & 0 WebGPU validation errors,
 * runs all 12 Ferrum 1.0.0 usability checks, benchmarks GLB parsing & 10k/50k/100k PBR scenes,
 * and saves screenshots for visual inspection.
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

  // Try Chrome new headless mode with hardware Metal/Vulkan first
  let browser = await chromium.launch({
    executablePath,
    headless: false,
    args: ['--headless=new', '--window-size=1440,900', ...baseArgs],
  });

  const adapterInfo = await probeAdapter(browser);
  if (adapterInfo.ok) {
    return { browser, adapterInfo, mode: 'headless-new' };
  }

  // Fallback to normal headed Chrome if headless lacked adapter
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
  await page.waitForFunction(() => Boolean(window.__FERRUM_APP__), { timeout: 15000 });

  // 1. Initial Ferrum 50k render check & screenshot
  await page.waitForTimeout(1800);
  const initialStats = await page.evaluate(() => window.__FERRUM_APP__.getState().liveStats);
  await page.screenshot({ path: resolve(OUT_DIR, '01-ferrum-50k-galaxy.png') });
  console.log('[e2e] Initial Ferrum 50k live stats:', JSON.stringify(initialStats));

  // 2. Run 1.0.0 Verification Suite (12 checks + GPUDevice validation scope)
  console.log('[e2e] Running 1.0.0 Verification Suite...');
  const verifyReport = await page.evaluate(async () => {
    await window.__FERRUM_APP__.switchMode('verify');
    // Wait until lastVerifyReport is populated
    for (let i = 0; i < 120; i++) {
      const st = window.__FERRUM_APP__.getState();
      if (st.lastVerifyReport) return st.lastVerifyReport;
      await new Promise((r) => setTimeout(r, 150));
    }
    return null;
  });
  await page.waitForTimeout(800);
  await page.screenshot({ path: resolve(OUT_DIR, '02-verify-suite.png') });
  console.log('[e2e] Verification report:', JSON.stringify(verifyReport, null, 2));

  // 3. GLB & PBR Studio + Raycast + GLB Parse Benchmark vs Three.js
  console.log('[e2e] Testing GLB Studio, Raycast Picking & GLB Parse Benchmark...');
  await page.evaluate(async () => {
    await window.__FERRUM_APP__.switchMode('studio');
  });
  await page.waitForTimeout(1200);
  // Click near center of 3D sculpture to exercise Rust WASM raycasting
  await page.mouse.click(720, 460);
  await page.waitForTimeout(300);
  const pickInfo = await page.locator('#studio-pick-info').textContent();
  const glbBench = await page.evaluate(async () => {
    return await window.__FERRUM_APP__.runGlbParseBenchmark();
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(OUT_DIR, '03-glb-studio.png') });
  console.log('[e2e] Raycast pick info:', pickInfo);
  console.log('[e2e] GLB Parse Benchmark:', JSON.stringify(glbBench, null, 2));

  // 4. Head-to-Head Automated Benchmarks vs Three.js at 10k, 50k, 100k
  await page.evaluate(async () => {
    await window.__FERRUM_APP__.switchMode('benchmark');
  });

  const runTier = async (count) => {
    console.log(`[e2e] Running head-to-head suite @ ${count.toLocaleString()} dynamic PBR entities...`);
    return await page.evaluate(async (n) => {
      await window.__FERRUM_APP__.setBenchmarkConfig('ferrum', n, true);
      return await window.__FERRUM_APP__.runAutomatedSuite();
    }, count);
  };

  const bench10k = await runTier(10_000);
  const bench50k = await runTier(50_000);
  await page.waitForTimeout(800);
  await page.screenshot({ path: resolve(OUT_DIR, '04-benchmark-50k-results.png') });
  const bench100k = await runTier(100_000);
  await page.waitForTimeout(800);
  await page.screenshot({ path: resolve(OUT_DIR, '05-benchmark-100k-results.png') });

  const summary = {
    timestamp: new Date().toISOString(),
    adapterInfo,
    initialStats,
    verifyReport,
    pickInfo,
    glbBench,
    benchmarks: {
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
      consoleErrors,
      pageErrors,
      webgpuWarnings: webgpuWarnings.slice(0, 5),
    });
    process.exit(1);
  }
  console.log('[e2e] ALL VERIFICATION & BENCHMARK CHECKS PASSED!');
}

main().catch((err) => {
  console.error('[e2e] Fatal error:', err);
  process.exit(1);
});
