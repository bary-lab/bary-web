import './styles.css';
import { FERRUM_WASM_META, type FerrumEngine } from '@ferrum/engine';
import { createFerrumBenchmarkRunner } from './benchmarks/ferrumRunner.js';
import type { BenchmarkLiveStats, BenchmarkRunner } from './benchmarks/palette.js';
import { runTimedBenchmarkSuite, type EngineChoice, type TrialResult } from './benchmarks/suite.js';
import { createThreeBenchmarkRunner } from './benchmarks/threeRunner.js';
import { createGlbStudio, type GlbParseComparison, type GlbStudioController } from './studio/glbStudio.js';
import { runFullVerificationSuite, type VerificationReport } from './verify/verifySuite.js';

type AppMode = 'benchmark' | 'studio' | 'verify';

const host = document.getElementById('viewport-host')!;
const controlPanel = document.getElementById('control-panel')!;
const activeEngineLabel = document.getElementById('active-engine-label')!;
const engineStatusDot = document.getElementById('engine-status-dot')!;
const bundleBadge = document.getElementById('bundle-badge')!;

const elFps = document.getElementById('m-fps')!;
const elFrameMs = document.getElementById('m-frame-ms')!;
const elCpuMs = document.getElementById('m-cpu-ms')!;
const elEntities = document.getElementById('m-entities')!;
const elDraws = document.getElementById('m-draws')!;
const elHeap = document.getElementById('m-heap')!;
const sparkCanvas = document.getElementById('frame-sparkline') as HTMLCanvasElement;
const sparkCtx = sparkCanvas.getContext('2d')!;

bundleBadge.textContent = `WASM ${(FERRUM_WASM_META.gzipBytes / 1024).toFixed(1)} KB gz`;

// Runtime state
let currentMode: AppMode = 'benchmark';
let selectedEngine: EngineChoice = 'ferrum';
let selectedCount = 50_000;
let shadowsEnabled = true;

let activeRunner: BenchmarkRunner | null = null;
let activeStudio: GlbStudioController | null = null;
let repaintStudioPanel: (() => void) | null = null;
let activeVerifyEngine: FerrumEngine | null = null;
let suiteResults: TrialResult[] = [];
let lastGlbBench: GlbParseComparison | null = null;
let lastVerifyReport: VerificationReport | null = null;
let suiteRunning = false;

const sparkHistory = new Float32Array(100);
let sparkHead = 0;

function cleanupActive(): void {
  activeRunner?.dispose();
  activeRunner = null;
  activeStudio?.dispose();
  activeStudio = null;
  activeVerifyEngine?.dispose();
  activeVerifyEngine = null;
  sparkHistory.fill(0);
}

function drawSparkline(isThree: boolean): void {
  const w = sparkCanvas.width;
  const h = sparkCanvas.height;
  sparkCtx.clearRect(0, 0, w, h);

  // 16.67ms (60fps) reference line
  const maxMs = 40;
  const y60 = h - (16.67 / maxMs) * h;
  sparkCtx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  sparkCtx.setLineDash([3, 3]);
  sparkCtx.beginPath();
  sparkCtx.moveTo(0, y60);
  sparkCtx.lineTo(w, y60);
  sparkCtx.stroke();
  sparkCtx.setLineDash([]);

  sparkCtx.strokeStyle = isThree ? '#38bdf8' : '#f59e0b';
  sparkCtx.lineWidth = 1.6;
  sparkCtx.beginPath();
  for (let i = 0; i < sparkHistory.length; i++) {
    const val = sparkHistory[(sparkHead + i) % sparkHistory.length];
    const x = (i / (sparkHistory.length - 1)) * w;
    const y = h - Math.min(val / maxMs, 1) * (h - 4) - 2;
    if (i === 0) sparkCtx.moveTo(x, y);
    else sparkCtx.lineTo(x, y);
  }
  sparkCtx.stroke();
}

function updateTelemetryHUD(stats: BenchmarkLiveStats, isThree: boolean): void {
  elFps.textContent = stats.fps > 0 ? stats.fps.toFixed(0) : '--';
  elFrameMs.textContent = stats.frameTimeMs > 0 ? stats.frameTimeMs.toFixed(2) : '--';
  elCpuMs.textContent = stats.cpuStepMs >= 0 ? stats.cpuStepMs.toFixed(2) : '--';
  elEntities.textContent = stats.entityCount.toLocaleString();
  elDraws.textContent = String(stats.drawCalls);
  elHeap.textContent = stats.jsHeapMB !== null ? stats.jsHeapMB.toFixed(1) : 'n/a';

  if (stats.frameTimeMs > 0) {
    sparkHistory[sparkHead] = stats.frameTimeMs;
    sparkHead = (sparkHead + 1) % sparkHistory.length;
    drawSparkline(isThree);
  }
}

setInterval(() => {
  if (activeRunner) {
    updateTelemetryHUD(activeRunner.getStats(), activeRunner.isThree);
  } else if (activeStudio) {
    updateTelemetryHUD(activeStudio.getStats(), false);
  } else if (activeVerifyEngine) {
    updateTelemetryHUD(
      {
        fps: activeVerifyEngine.stats.fps,
        frameTimeMs: activeVerifyEngine.stats.frameTimeMs,
        cpuStepMs: activeVerifyEngine.stats.cpuStepMs,
        entityCount: activeVerifyEngine.stats.entityCount,
        drawCalls: activeVerifyEngine.stats.drawCalls,
        jsHeapMB: activeVerifyEngine.stats.jsHeapMB,
      },
      false,
    );
  }
}, 140);

// ============================================================================
// Mode 1: Head-to-Head Benchmark vs Three.js
// ============================================================================

async function startBenchmarkEngine(): Promise<void> {
  cleanupActive();
  const isThree = selectedEngine !== 'ferrum';
  engineStatusDot.className = isThree ? 'status-dot three' : 'status-dot';
  activeEngineLabel.textContent = 'Initializing...';

  try {
    activeRunner =
      selectedEngine === 'ferrum'
        ? await createFerrumBenchmarkRunner(host, selectedCount, shadowsEnabled)
        : await createThreeBenchmarkRunner(host, selectedEngine, selectedCount, shadowsEnabled);
    activeEngineLabel.textContent = activeRunner.label;
  } catch (err) {
    activeEngineLabel.textContent = 'Initialization Error';
    host.innerHTML = `<div style="display:grid;place-items:center;height:100%;color:#f87171;font-family:monospace;padding:32px">${String(err)}</div>`;
  }
}

function renderBenchmarkPanel(statusMsg = ''): void {
  const counts = [10_000, 25_000, 50_000, 100_000];
  const engines: { id: EngineChoice; label: string; isThree: boolean }[] = [
    { id: 'ferrum', label: 'Ferrum WebGPU', isThree: false },
    { id: 'three-webgl-instanced', label: 'Three WebGL2', isThree: true },
    { id: 'three-webgpu-instanced', label: 'Three WebGPU', isThree: true },
    { id: 'three-webgl-oop', label: 'Three OOP', isThree: true },
  ];

  const ferrumRow = suiteResults.find((r) => r.engine === 'ferrum');

  const resultsHtml =
    suiteResults.length > 0
      ? `
      <div class="divider"></div>
      <div>
        <div class="section-heading">Measured Suite Results (${suiteResults[0].entityCount.toLocaleString()} entities)</div>
        <table class="results-table">
          <thead>
            <tr>
              <th>Engine</th>
              <th>FPS</th>
              <th>CPU ms</th>
              <th>P99 ms</th>
            </tr>
          </thead>
          <tbody>
            ${suiteResults
              .map((r) => {
                if (r.error) {
                  return `<tr><td>${r.label}</td><td colspan="3" style="color:#f87171">${r.error.slice(0, 28)}</td></tr>`;
                }
                const cpuSpeedup =
                  ferrumRow && r.engine !== 'ferrum' && ferrumRow.avgCpuMs > 0
                    ? r.avgCpuMs / ferrumRow.avgCpuMs
                    : null;
                return `
                  <tr class="${r.engine === 'ferrum' ? 'ferrum-row' : ''}">
                    <td>${r.label.replace('Three.js 0.188 ', 'Three ').replace('Ferrum 1.0 ', 'Ferrum ')}</td>
                    <td>${r.avgFps.toFixed(1)}</td>
                    <td>${r.avgCpuMs.toFixed(2)}${cpuSpeedup && cpuSpeedup > 1.15 ? ` <span class="badge-win">${cpuSpeedup.toFixed(1)}x</span>` : ''}</td>
                    <td>${r.p99FrameMs.toFixed(1)}</td>
                  </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`
      : '';

  controlPanel.innerHTML = `
    <div>
      <div class="section-heading">Active Engine</div>
      <div class="btn-group">
        ${engines
          .map((e) => {
            const cls =
              selectedEngine === e.id
                ? e.isThree
                  ? 'ctrl-btn active-three'
                  : 'ctrl-btn active'
                : 'ctrl-btn';
            return `<button class="${cls}" data-engine="${e.id}">${e.label}</button>`;
          })
          .join('')}
      </div>
    </div>

    <div>
      <div class="section-heading">Dynamic PBR Instances</div>
      <div class="btn-group quad">
        ${counts
          .map(
            (c) =>
              `<button class="ctrl-btn ${selectedCount === c ? 'active' : ''}" data-count="${c}">${c / 1000}k</button>`,
          )
          .join('')}
      </div>
    </div>

    <div class="toggle-row">
      <span>2048px Directional PCF Shadows</span>
      <input id="chk-shadows" type="checkbox" ${shadowsEnabled ? 'checked' : ''} />
    </div>

    <button id="btn-run-suite" class="primary-action" ${suiteRunning ? 'disabled' : ''}>
      ${suiteRunning ? statusMsg || 'Running Suite...' : `Run Automated Suite (${selectedCount / 1000}k)`}
    </button>

    <div class="callout-box">
      Identical 5-arm orbital galaxy math, 16 alloy PBR colors, 3 dynamic point lights, directional shadow map. Ferrum executes Rust WASM SoA transforms + WGSL compute frustum culling + drawIndexedIndirect.
    </div>

    ${resultsHtml}
  `;

  controlPanel.querySelectorAll<HTMLButtonElement>('[data-engine]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (suiteRunning) return;
      selectedEngine = btn.dataset.engine as EngineChoice;
      if (selectedEngine === 'three-webgl-oop' && selectedCount > 10_000) {
        selectedCount = 10_000;
      }
      renderBenchmarkPanel();
      await startBenchmarkEngine();
    });
  });

  controlPanel.querySelectorAll<HTMLButtonElement>('[data-count]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (suiteRunning) return;
      selectedCount = Number(btn.dataset.count);
      if (selectedEngine === 'three-webgl-oop' && selectedCount > 10_000) {
        selectedEngine = 'ferrum';
      }
      renderBenchmarkPanel();
      await startBenchmarkEngine();
    });
  });

  const chk = controlPanel.querySelector<HTMLInputElement>('#chk-shadows');
  chk?.addEventListener('change', () => {
    shadowsEnabled = chk.checked;
    activeRunner?.setShadows(shadowsEnabled);
  });

  const btnSuite = controlPanel.querySelector<HTMLButtonElement>('#btn-run-suite');
  btnSuite?.addEventListener('click', async () => {
    await triggerAutomatedSuite();
  });
}

async function triggerAutomatedSuite(): Promise<TrialResult[]> {
  if (suiteRunning) return suiteResults;
  suiteRunning = true;
  cleanupActive();
  renderBenchmarkPanel('Starting suite...');
  suiteResults = await runTimedBenchmarkSuite(host, selectedCount, shadowsEnabled, (msg) => {
    renderBenchmarkPanel(msg);
  });
  suiteRunning = false;
  renderBenchmarkPanel();
  await startBenchmarkEngine();
  return suiteResults;
}

// ============================================================================
// Mode 2: GLB & PBR Studio
// ============================================================================

async function enterStudioMode(): Promise<void> {
  cleanupActive();
  engineStatusDot.className = 'status-dot';
  activeEngineLabel.textContent = 'Ferrum 1.0 — GLB Studio';

  let loadedText = 'Loading ferrum-foundry-core.glb...';
  let pickText = 'Click any part of the GLB assembly to raycast-pick via Rust WASM.';
  let autoSpin = true;
  let glbBenchRunning = false;

  const paintStudioPanel = () => {
    const benchHtml = lastGlbBench
      ? `
      <div class="divider"></div>
      <div>
        <div class="section-heading">GLB Parse Speed (${lastGlbBench.fileSizeKB.toFixed(0)} KB / ${(lastGlbBench.triangleCount / 1000).toFixed(1)}k tris)</div>
        <table class="results-table">
          <thead><tr><th>Parser</th><th>Avg Time</th><th>Gain</th></tr></thead>
          <tbody>
            <tr class="ferrum-row">
              <td>Ferrum Rust WASM</td>
              <td>${lastGlbBench.ferrumWasmMs.toFixed(2)} ms</td>
              <td><span class="badge-win">${lastGlbBench.speedup.toFixed(2)}x faster</span></td>
            </tr>
            <tr>
              <td>Three.js GLTFLoader</td>
              <td>${lastGlbBench.threeGltfMs.toFixed(2)} ms</td>
              <td>1.00x</td>
            </tr>
          </tbody>
        </table>
      </div>`
      : '';

    controlPanel.innerHTML = `
      <div>
        <div class="section-heading">Binary glTF 2.0 / PBR Pipeline</div>
        <p class="section-desc">${loadedText}</p>
      </div>
      <div class="callout-box" id="studio-pick-info">${pickText}</div>
      <div class="toggle-row">
        <span>Animate Gimbal Hierarchy</span>
        <input id="chk-spin" type="checkbox" ${autoSpin ? 'checked' : ''} />
      </div>
      <div class="toggle-row">
        <span>Directional PCF Shadows</span>
        <input id="chk-studio-shadows" type="checkbox" ${shadowsEnabled ? 'checked' : ''} />
      </div>
      <button id="btn-glb-bench" class="primary-action" ${glbBenchRunning ? 'disabled' : ''}>
        ${glbBenchRunning ? 'Benchmarking GLB Parsers...' : 'Benchmark GLB Parse vs Three.js'}
      </button>
      ${benchHtml}
    `;

    controlPanel.querySelector<HTMLInputElement>('#chk-spin')?.addEventListener('change', (e) => {
      autoSpin = (e.target as HTMLInputElement).checked;
      activeStudio?.setAutoSpin(autoSpin);
    });
    controlPanel.querySelector<HTMLInputElement>('#chk-studio-shadows')?.addEventListener('change', (e) => {
      shadowsEnabled = (e.target as HTMLInputElement).checked;
      activeStudio?.setShadows(shadowsEnabled);
    });
    controlPanel.querySelector<HTMLButtonElement>('#btn-glb-bench')?.addEventListener('click', async () => {
      if (!activeStudio || glbBenchRunning) return;
      glbBenchRunning = true;
      repaintStudioPanel = paintStudioPanel;
  paintStudioPanel();
      lastGlbBench = await activeStudio.runGlbParseBenchmark();
      glbBenchRunning = false;
      repaintStudioPanel = paintStudioPanel;
  paintStudioPanel();
    });
  };

  repaintStudioPanel = paintStudioPanel;
  paintStudioPanel();
  activeStudio = await createGlbStudio(
    host,
    (p) => {
      pickText = p;
      const el = document.getElementById('studio-pick-info');
      if (el) el.textContent = p;
    },
    (summary) => {
      loadedText = summary;
      repaintStudioPanel = paintStudioPanel;
  paintStudioPanel();
    },
  );
}

// ============================================================================
// Mode 3: 1.0.0 Verification Suite
// ============================================================================

async function enterVerifyMode(): Promise<VerificationReport> {
  cleanupActive();
  engineStatusDot.className = 'status-dot';
  activeEngineLabel.textContent = 'Ferrum 1.0 — Verification';

  const liveChecks: VerificationReport['checks'] = [];
  const paintVerify = (finalReport?: VerificationReport) => {
    const banner = finalReport
      ? `<div class="callout-box" style="border-color:${finalReport.allPassed ? 'rgba(16,185,129,0.55)' : 'rgba(239,68,68,0.55)'};color:${finalReport.allPassed ? '#6ee7b7' : '#fca5a5'}">
          ${finalReport.allPassed ? 'ALL CHECKS PASSED' : 'VERIFICATION FAILED'} — ${finalReport.passedCount}/${finalReport.totalCount} checks · ${finalReport.webgpuValidationErrors.length} WebGPU validation errors
        </div>`
      : `<div class="callout-box">Executing 1.0.0 production verification suite inside live WebGPU device...</div>`;

    controlPanel.innerHTML = `
      <div>
        <div class="section-heading">Ferrum 1.0.0 Usability &amp; WebGPU Audit</div>
        <p class="section-desc">Exercises every public API with GPUDevice validation error scopes active.</p>
      </div>
      ${banner}
      <button id="btn-rerun-verify" class="primary-action">Re-run Verification Suite</button>
      <div class="verify-list">
        ${liveChecks
          .map(
            (c) => `
          <div class="verify-item ${c.passed ? 'pass' : 'fail'}">
            <div>
              <div>${c.name}</div>
              <div class="verify-detail">${c.detail} (${c.durationMs.toFixed(1)} ms)</div>
            </div>
            <span class="verify-status ${c.passed ? 'pass' : 'fail'}">${c.passed ? 'PASS' : 'FAIL'}</span>
          </div>`,
          )
          .join('')}
      </div>
    `;

    controlPanel.querySelector<HTMLButtonElement>('#btn-rerun-verify')?.addEventListener('click', () => {
      void enterVerifyMode();
    });
  };

  paintVerify();
  const { report, engine } = await runFullVerificationSuite(host, (check) => {
    liveChecks.push(check);
    paintVerify();
  });
  activeVerifyEngine = engine;
  lastVerifyReport = report;
  paintVerify(report);
  return report;
}

// ============================================================================
// Mode Switching & Inspection Hooks
// ============================================================================

async function switchMode(mode: AppMode): Promise<void> {
  currentMode = mode;
  document.querySelectorAll<HTMLButtonElement>('.mode-tab').forEach((btn) => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (mode === 'benchmark') {
    renderBenchmarkPanel();
    await startBenchmarkEngine();
  } else if (mode === 'studio') {
    await enterStudioMode();
  } else {
    await enterVerifyMode();
  }
}

document.querySelectorAll<HTMLButtonElement>('.mode-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (suiteRunning) return;
    void switchMode(btn.dataset.mode as AppMode);
  });
});

// Expose deterministic inspection API for automated Chrome verification
(window as unknown as Record<string, unknown>).__FERRUM_APP__ = {
  switchMode,
  setBenchmarkConfig: async (engine: EngineChoice, count: number, shadows = true) => {
    selectedEngine = engine;
    selectedCount = count;
    shadowsEnabled = shadows;
    renderBenchmarkPanel();
    await startBenchmarkEngine();
  },
  runAutomatedSuite: triggerAutomatedSuite,
  runGlbParseBenchmark: async () => {
    if (currentMode !== 'studio') await switchMode('studio');
    if (!activeStudio) throw new Error('Studio not active');
    lastGlbBench = await activeStudio.runGlbParseBenchmark();
    repaintStudioPanel?.();
    return lastGlbBench;
  },
  runVerificationSuite: async () => {
    return await enterVerifyMode();
  },
  getState: () => ({
    currentMode,
    selectedEngine,
    selectedCount,
    shadowsEnabled,
    liveStats: activeRunner?.getStats() ?? activeStudio?.getStats() ?? null,
    suiteResults,
    lastGlbBench,
    lastVerifyReport,
  }),
};

void switchMode('benchmark');
