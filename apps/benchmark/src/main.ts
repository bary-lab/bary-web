import './styles.css';
import { FERRUM_WASM_META, type FerrumEngine } from '@ferrum/engine';
import { createFerrumBenchmarkRunner } from './benchmarks/ferrumRunner.js';
import type { BenchmarkLiveStats, BenchmarkRunner } from './benchmarks/palette.js';
import { runTimedBenchmarkSuite, type EngineChoice, type TrialResult } from './benchmarks/suite.js';
import { createThreeBenchmarkRunner } from './benchmarks/threeRunner.js';
import {
  createOfficialGallery,
  type GalleryState,
  type OfficialGalleryController,
  type OfficialModelId,
} from './gallery/officialGallery.js';
import type { GlbParseComparison } from './studio/glbStudio.js';
import {
  createTokyoComparison,
  type TokyoBenchRow,
  type TokyoBlockCount,
  type TokyoComparisonController,
  type TokyoViewMode,
} from './tokyo/tokyoComparison.js';
import { runFullVerificationSuite, type VerificationReport } from './verify/verifySuite.js';

type AppMode = 'tokyo' | 'gallery' | 'benchmark' | 'verify';

const host = document.getElementById('viewport-host')!;
const telemetryPanel = document.getElementById('telemetry-panel')!;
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
let currentMode: AppMode = 'tokyo';
let selectedEngine: EngineChoice = 'ferrum';
let selectedCount = 50_000;
let shadowsEnabled = true;

// Tokyo state
let tokyoView: TokyoViewMode = 'split';
let tokyoBlocks: TokyoBlockCount = 1;
let tokyoShadows = true;
let tokyoSsao = true;
let tokyoBloom = true;
let tokyoPlaying = true;
let tokyoAutoOrbit = false;
let tokyoStatus = 'Initializing LittlestTokyo.glb comparison…';
let tokyoBenchRunning = false;
let tokyoBenchRows: TokyoBenchRow[] = [];

// Gallery state
let galleryModel: OfficialModelId = 'helmet';
let galleryShadows = true;
let gallerySsao = true;
let galleryBloom = true;
let galleryAutoSpin = true;
let glbBenchRunning = false;
let lastGlbBench: GlbParseComparison | null = null;

// Active controllers
let activeTokyo: TokyoComparisonController | null = null;
let activeGallery: OfficialGalleryController | null = null;
let activeRunner: BenchmarkRunner | null = null;
let activeVerifyEngine: FerrumEngine | null = null;
let suiteResults: TrialResult[] = [];
let lastVerifyReport: VerificationReport | null = null;
let suiteRunning = false;

const sparkHistory = new Float32Array(100);
let sparkHead = 0;

function cleanupActive(): void {
  activeTokyo?.dispose();
  activeTokyo = null;
  activeGallery?.dispose();
  activeGallery = null;
  activeRunner?.dispose();
  activeRunner = null;
  activeVerifyEngine?.dispose();
  activeVerifyEngine = null;
  sparkHistory.fill(0);
}

function drawSparkline(isThree: boolean): void {
  const w = sparkCanvas.width;
  const h = sparkCanvas.height;
  sparkCtx.clearRect(0, 0, w, h);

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
  if (activeTokyo) {
    const s = activeTokyo.getStats();
    const showingThree = s.viewMode === 'three';
    updateTelemetryHUD(showingThree ? s.three : s.ferrum, showingThree);
  } else if (activeGallery) {
    updateTelemetryHUD(activeGallery.getStats(), false);
  } else if (activeRunner) {
    updateTelemetryHUD(activeRunner.getStats(), activeRunner.isThree);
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
}, 150);

// ============================================================================
// Mode 1: LittlestTokyo Side-by-Side Comparison vs Three.js Official Example
// ============================================================================

function renderTokyoPanel(progressMsg = ''): void {
  controlPanel.classList.add('tokyo-dock');
  const views: { id: TokyoViewMode; label: string }[] = [
    { id: 'split', label: '50/50 Split' },
    { id: 'ferrum', label: 'Ferrum HDR' },
    { id: 'three', label: 'Three Official' },
  ];
  const counts: TokyoBlockCount[] = [1, 4, 9, 16];

  const existingDrawer = document.getElementById('tokyo-bench-drawer');
  existingDrawer?.remove();
  if (tokyoBenchRows.length > 0 && currentMode === 'tokyo') {
    const drawer = document.createElement('div');
    drawer.id = 'tokyo-bench-drawer';
    drawer.className = 'tokyo-bench-drawer';
    drawer.innerHTML = `
      <div class="section-heading">LittlestTokyo Benchmark (Same GLB)</div>
      <table class="results-table">
        <thead>
          <tr><th>Scale</th><th>Three CPU</th><th>Ferrum CPU</th><th>Draws (T→F)</th></tr>
        </thead>
        <tbody>
          ${tokyoBenchRows
            .map((r) => {
              const gain = r.threeCpuMs / Math.max(r.ferrumCpuMs, 0.01);
              return `
                <tr class="ferrum-row">
                  <td>${r.blocks}× (${r.blocks * 214}n)</td>
                  <td>${r.threeCpuMs.toFixed(2)}ms</td>
                  <td>${r.ferrumCpuMs.toFixed(2)}ms ${gain > 1.15 ? `<span class="badge-win">${gain.toFixed(1)}×</span>` : ''}</td>
                  <td>${r.threeDraws}→${r.ferrumDraws}</td>
                </tr>`;
            })
            .join('')}
        </tbody>
      </table>`;
    document.getElementById('app')!.appendChild(drawer);
  }

  controlPanel.innerHTML = `
    <div class="tokyo-dock-group">
      ${views
        .map(
          (v) =>
            `<button class="ctrl-btn ${tokyoView === v.id ? (v.id === 'three' ? 'active-three' : 'active') : ''}" data-tokyo-view="${v.id}">${v.label}</button>`,
        )
        .join('')}
    </div>
    <div class="tokyo-dock-sep"></div>
    <div class="tokyo-dock-group">
      ${counts
        .map((c) => `<button class="ctrl-btn ${tokyoBlocks === c ? 'active' : ''}" data-tokyo-blocks="${c}">${c}×</button>`)
        .join('')}
    </div>
    <div class="tokyo-dock-sep"></div>
    <div class="tokyo-dock-group">
      <label class="dock-chip"><input id="t-shadows" type="checkbox" ${tokyoShadows ? 'checked' : ''} />Shadows</label>
      <label class="dock-chip"><input id="t-ssao" type="checkbox" ${tokyoSsao ? 'checked' : ''} />SSAO</label>
      <label class="dock-chip"><input id="t-bloom" type="checkbox" ${tokyoBloom ? 'checked' : ''} />Bloom</label>
      <label class="dock-chip"><input id="t-play" type="checkbox" ${tokyoPlaying ? 'checked' : ''} />Anim</label>
      <label class="dock-chip"><input id="t-orbit" type="checkbox" ${tokyoAutoOrbit ? 'checked' : ''} />Orbit</label>
    </div>
    <div class="tokyo-dock-sep"></div>
    <button id="btn-tokyo-bench" class="primary-action" style="width:auto;padding:7px 12px" ${tokyoBenchRunning ? 'disabled' : ''}>
      ${tokyoBenchRunning ? progressMsg || 'Benchmarking...' : 'Run 1×–16× Bench'}
    </button>
  `;

  controlPanel.querySelectorAll<HTMLButtonElement>('[data-tokyo-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (tokyoBenchRunning) return;
      tokyoView = btn.dataset.tokyoView as TokyoViewMode;
      activeTokyo?.setViewMode(tokyoView);
      telemetryPanel.classList.toggle('compact-hidden', tokyoView === 'split');
      renderTokyoPanel();
    });
  });

  controlPanel.querySelectorAll<HTMLButtonElement>('[data-tokyo-blocks]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (tokyoBenchRunning) return;
      tokyoBlocks = Number(btn.dataset.tokyoBlocks) as TokyoBlockCount;
      activeTokyo?.setBlockCount(tokyoBlocks);
      renderTokyoPanel();
    });
  });

  controlPanel.querySelector<HTMLInputElement>('#t-shadows')?.addEventListener('change', (e) => {
    tokyoShadows = (e.target as HTMLInputElement).checked;
    activeTokyo?.setPostFx({ shadows: tokyoShadows });
  });
  controlPanel.querySelector<HTMLInputElement>('#t-ssao')?.addEventListener('change', (e) => {
    tokyoSsao = (e.target as HTMLInputElement).checked;
    activeTokyo?.setPostFx({ ssao: tokyoSsao });
  });
  controlPanel.querySelector<HTMLInputElement>('#t-bloom')?.addEventListener('change', (e) => {
    tokyoBloom = (e.target as HTMLInputElement).checked;
    activeTokyo?.setPostFx({ bloom: tokyoBloom });
  });
  controlPanel.querySelector<HTMLInputElement>('#t-play')?.addEventListener('change', (e) => {
    tokyoPlaying = (e.target as HTMLInputElement).checked;
    activeTokyo?.setPostFx({ playing: tokyoPlaying });
  });
  controlPanel.querySelector<HTMLInputElement>('#t-orbit')?.addEventListener('change', (e) => {
    tokyoAutoOrbit = (e.target as HTMLInputElement).checked;
    activeTokyo?.setPostFx({ autoOrbit: tokyoAutoOrbit });
  });
  controlPanel.querySelector<HTMLButtonElement>('#btn-tokyo-bench')?.addEventListener('click', async () => {
    await triggerTokyoBenchmark([1, 4, 9, 16]);
  });
}

async function triggerTokyoBenchmark(counts: TokyoBlockCount[]): Promise<TokyoBenchRow[]> {
  if (!activeTokyo || tokyoBenchRunning) return tokyoBenchRows;
  tokyoBenchRunning = true;
  renderTokyoPanel('Starting LittlestTokyo benchmark...');
  tokyoBenchRows = await activeTokyo.runExclusiveBenchmark(counts, (msg) => {
    renderTokyoPanel(msg);
  });
  tokyoBenchRunning = false;
  renderTokyoPanel();
  return tokyoBenchRows;
}

async function enterTokyoMode(): Promise<void> {
  cleanupActive();
  engineStatusDot.className = 'status-dot';
  activeEngineLabel.textContent = 'Ferrum 2.0 vs Three.js 0.188';
  telemetryPanel.classList.toggle('compact-hidden', tokyoView === 'split');
  renderTokyoPanel();

  try {
    activeTokyo = await createTokyoComparison(host, tokyoBlocks, tokyoView, (msg) => {
      tokyoStatus = msg;
      renderTokyoPanel();
    });
  } catch (err) {
    tokyoStatus = `Error: ${String(err)}`;
    renderTokyoPanel();
  }
}

// ============================================================================
// Mode 2: Official Three.js GLB & Skinning Gallery
// ============================================================================

function renderGalleryPanel(gState: GalleryState): void {
  const models: { id: OfficialModelId; label: string }[] = [
    { id: 'helmet', label: 'DamagedHelmet' },
    { id: 'robot', label: 'RobotExpressive' },
    { id: 'foundry', label: 'Foundry Core' },
  ];

  const robotSection =
    gState.model === 'robot'
      ? `
      <div>
        <div class="section-heading">Robot Squad (Multi-Skeleton Batching)</div>
        <div class="btn-group triple">
          ${[1, 9, 25]
            .map(
              (n) =>
                `<button class="ctrl-btn ${gState.squadSize === n ? 'active' : ''}" data-squad="${n}">${n}× (${n * 2} skins)</button>`,
            )
            .join('')}
        </div>
      </div>
      <div>
        <div class="section-heading">14 Skeletal Animation Clips (Rust WASM)</div>
        <div class="clip-grid">
          ${gState.clips
            .map(
              (clip) =>
                `<button class="clip-btn ${gState.activeClip === clip ? 'active' : ''}" data-clip="${clip}">${clip}</button>`,
            )
            .join('')}
        </div>
      </div>`
      : '';

  const foundrySection =
    gState.model === 'foundry'
      ? `
      <div class="callout-box">${gState.pickInfo}</div>
      <button id="btn-glb-bench" class="primary-action" ${glbBenchRunning ? 'disabled' : ''}>
        ${glbBenchRunning ? 'Benchmarking GLB Parsers...' : 'Benchmark GLB Parse vs Three.js'}
      </button>
      ${
        lastGlbBench
          ? `
        <table class="results-table">
          <thead><tr><th>Parser</th><th>Avg Time</th><th>Gain</th></tr></thead>
          <tbody>
            <tr class="ferrum-row">
              <td>Ferrum Rust WASM</td>
              <td>${lastGlbBench.ferrumWasmMs.toFixed(2)} ms</td>
              <td><span class="badge-win">${lastGlbBench.speedup.toFixed(2)}×</span></td>
            </tr>
            <tr>
              <td>Three.js GLTFLoader</td>
              <td>${lastGlbBench.threeGltfMs.toFixed(2)} ms</td>
              <td>1.00×</td>
            </tr>
          </tbody>
        </table>`
          : ''
      }`
      : '';

  controlPanel.innerHTML = `
    <div>
      <div class="section-heading">Official Three.js / Khronos GLB Assets</div>
      <div class="btn-group triple">
        ${models
          .map(
            (m) =>
              `<button class="ctrl-btn ${gState.model === m.id ? 'active' : ''}" data-gmodel="${m.id}">${m.label}</button>`,
          )
          .join('')}
      </div>
    </div>

    <p class="section-desc">${gState.summary}</p>

    ${robotSection}
    ${foundrySection}

    <div>
      <div class="section-heading">HDR Render Controls</div>
      <div class="toggle-row">
        <span>2048px PCF Shadows</span>
        <input id="g-shadows" type="checkbox" ${galleryShadows ? 'checked' : ''} />
      </div>
      <div class="toggle-row">
        <span>Depth SSAO</span>
        <input id="g-ssao" type="checkbox" ${gallerySsao ? 'checked' : ''} />
      </div>
      <div class="toggle-row">
        <span>HDR Emissive Bloom</span>
        <input id="g-bloom" type="checkbox" ${galleryBloom ? 'checked' : ''} />
      </div>
      <div class="toggle-row">
        <span>Turntable / Gimbal Motion</span>
        <input id="g-spin" type="checkbox" ${galleryAutoSpin ? 'checked' : ''} />
      </div>
    </div>
  `;

  controlPanel.querySelectorAll<HTMLButtonElement>('[data-gmodel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      galleryModel = btn.dataset.gmodel as OfficialModelId;
      void activeGallery?.selectModel(galleryModel);
    });
  });

  controlPanel.querySelectorAll<HTMLButtonElement>('[data-clip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeGallery?.selectClip(btn.dataset.clip!);
    });
  });

  controlPanel.querySelectorAll<HTMLButtonElement>('[data-squad]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeGallery?.setSquadSize(Number(btn.dataset.squad));
    });
  });

  controlPanel.querySelector<HTMLInputElement>('#g-shadows')?.addEventListener('change', (e) => {
    galleryShadows = (e.target as HTMLInputElement).checked;
    activeGallery?.setPostFx({ shadows: galleryShadows });
  });
  controlPanel.querySelector<HTMLInputElement>('#g-ssao')?.addEventListener('change', (e) => {
    gallerySsao = (e.target as HTMLInputElement).checked;
    activeGallery?.setPostFx({ ssao: gallerySsao });
  });
  controlPanel.querySelector<HTMLInputElement>('#g-bloom')?.addEventListener('change', (e) => {
    galleryBloom = (e.target as HTMLInputElement).checked;
    activeGallery?.setPostFx({ bloom: galleryBloom });
  });
  controlPanel.querySelector<HTMLInputElement>('#g-spin')?.addEventListener('change', (e) => {
    galleryAutoSpin = (e.target as HTMLInputElement).checked;
    activeGallery?.setPostFx({ autoSpin: galleryAutoSpin });
  });
  controlPanel.querySelector<HTMLButtonElement>('#btn-glb-bench')?.addEventListener('click', async () => {
    if (!activeGallery || glbBenchRunning) return;
    glbBenchRunning = true;
    renderGalleryPanel(activeGallery.getState());
    lastGlbBench = await activeGallery.runGlbParseBenchmark();
    glbBenchRunning = false;
    renderGalleryPanel(activeGallery.getState());
  });
}

async function enterGalleryMode(): Promise<void> {
  cleanupActive();
  telemetryPanel.classList.remove('compact-hidden');
  engineStatusDot.className = 'status-dot';
  activeEngineLabel.textContent = 'Ferrum 2.0 — Official Gallery';

  activeGallery = await createOfficialGallery(host, galleryModel, (st) => {
    renderGalleryPanel(st);
  });
  renderGalleryPanel(activeGallery.getState());
}

// ============================================================================
// Mode 3: 100k Dynamic PBR Swarm Benchmark vs Three.js
// ============================================================================

async function startBenchmarkEngine(): Promise<void> {
  cleanupActive();
  telemetryPanel.classList.remove('compact-hidden');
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
        <div class="section-heading">Measured Suite (${suiteResults[0].entityCount.toLocaleString()} entities)</div>
        <table class="results-table">
          <thead>
            <tr><th>Engine</th><th>FPS</th><th>CPU ms</th><th>P99 ms</th></tr>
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
                    <td>${r.label.replace('Three.js 0.188 ', 'Three ').replace('Ferrum 1.0 ', 'Ferrum ').replace('Ferrum 2.0 ', 'Ferrum ')}</td>
                    <td>${r.avgFps.toFixed(1)}</td>
                    <td>${r.avgCpuMs.toFixed(2)}${cpuSpeedup && cpuSpeedup > 1.15 ? ` <span class="badge-win">${cpuSpeedup.toFixed(1)}×</span>` : ''}</td>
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
      if (selectedEngine === 'three-webgl-oop' && selectedCount > 10_000) selectedCount = 10_000;
      renderBenchmarkPanel();
      await startBenchmarkEngine();
    });
  });

  controlPanel.querySelectorAll<HTMLButtonElement>('[data-count]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (suiteRunning) return;
      selectedCount = Number(btn.dataset.count);
      if (selectedEngine === 'three-webgl-oop' && selectedCount > 10_000) selectedEngine = 'ferrum';
      renderBenchmarkPanel();
      await startBenchmarkEngine();
    });
  });

  controlPanel.querySelector<HTMLInputElement>('#chk-shadows')?.addEventListener('change', (e) => {
    shadowsEnabled = (e.target as HTMLInputElement).checked;
    activeRunner?.setShadows(shadowsEnabled);
  });

  controlPanel.querySelector<HTMLButtonElement>('#btn-run-suite')?.addEventListener('click', async () => {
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
// Mode 4: 2.0.0 Verification Suite (16 WebGPU Checks)
// ============================================================================

async function enterVerifyMode(): Promise<VerificationReport> {
  cleanupActive();
  telemetryPanel.classList.remove('compact-hidden');
  engineStatusDot.className = 'status-dot';
  activeEngineLabel.textContent = 'Ferrum 2.0 — Verification';

  const liveChecks: VerificationReport['checks'] = [];
  const paintVerify = (finalReport?: VerificationReport) => {
    const banner = finalReport
      ? `<div class="callout-box" style="border-color:${finalReport.allPassed ? 'rgba(16,185,129,0.55)' : 'rgba(239,68,68,0.55)'};color:${finalReport.allPassed ? '#6ee7b7' : '#fca5a5'}">
          ${finalReport.allPassed ? `ALL ${finalReport.totalCount} CHECKS PASSED` : 'VERIFICATION FAILED'} — ${finalReport.passedCount}/${finalReport.totalCount} · ${finalReport.webgpuValidationErrors.length} WebGPU errors
        </div>`
      : `<div class="callout-box">Executing 2.0.0 production verification suite inside live WebGPU device…</div>`;

    controlPanel.innerHTML = `
      <div>
        <div class="section-heading">Ferrum 2.0.0 WebGPU &amp; Official GLB Audit</div>
        <p class="section-desc">Validates Draco, animation, skinning, IBL, SSAO, Bloom, raycast &amp; 50k swarm under GPUDevice error scopes.</p>
      </div>
      ${banner}
      <button id="btn-rerun-verify" class="primary-action">Re-run 17-Point Suite</button>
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
// Mode Switching & Automated E2E Hooks
// ============================================================================

async function switchMode(mode: AppMode): Promise<void> {
  currentMode = mode;
  controlPanel.classList.toggle('tokyo-dock', mode === 'tokyo');
  document.getElementById('tokyo-bench-drawer')?.remove();
  document.querySelectorAll<HTMLButtonElement>('.mode-tab').forEach((btn) => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (mode === 'tokyo') {
    await enterTokyoMode();
  } else if (mode === 'gallery') {
    await enterGalleryMode();
  } else if (mode === 'benchmark') {
    renderBenchmarkPanel();
    await startBenchmarkEngine();
  } else {
    await enterVerifyMode();
  }
}

document.querySelectorAll<HTMLButtonElement>('.mode-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (suiteRunning || tokyoBenchRunning) return;
    void switchMode(btn.dataset.mode as AppMode);
  });
});

(window as unknown as Record<string, unknown>).__FERRUM_APP__ = {
  switchMode,
  setTokyoConfig: async (blocks: TokyoBlockCount, view: TokyoViewMode) => {
    tokyoBlocks = blocks;
    tokyoView = view;
    if (currentMode !== 'tokyo') {
      await switchMode('tokyo');
    } else if (activeTokyo) {
      activeTokyo.setBlockCount(blocks);
      activeTokyo.setViewMode(view);
      telemetryPanel.classList.toggle('compact-hidden', view === 'split');
      renderTokyoPanel();
    }
  },
  runTokyoBenchmark: async (counts: TokyoBlockCount[] = [1, 4, 9, 16]) => {
    if (currentMode !== 'tokyo') await switchMode('tokyo');
    return await triggerTokyoBenchmark(counts);
  },
  selectGalleryModel: async (model: OfficialModelId, clip?: string, squad = 1) => {
    galleryModel = model;
    if (currentMode !== 'gallery') await switchMode('gallery');
    else if (activeGallery) await activeGallery.selectModel(model);
    if (activeGallery && model === 'robot') {
      if (squad > 1) activeGallery.setSquadSize(squad);
      if (clip) activeGallery.selectClip(clip);
    }
    return activeGallery?.getState() ?? null;
  },
  setBenchmarkConfig: async (engine: EngineChoice, count: number, shadows = true) => {
    selectedEngine = engine;
    selectedCount = count;
    shadowsEnabled = shadows;
    if (currentMode !== 'benchmark') {
      await switchMode('benchmark');
    } else {
      renderBenchmarkPanel();
      await startBenchmarkEngine();
    }
  },
  runAutomatedSuite: triggerAutomatedSuite,
  runGlbParseBenchmark: async () => {
    galleryModel = 'foundry';
    if (currentMode !== 'gallery') await switchMode('gallery');
    if (!activeGallery) throw new Error('Gallery not active');
    lastGlbBench = await activeGallery.runGlbParseBenchmark();
    renderGalleryPanel(activeGallery.getState());
    return lastGlbBench;
  },
  runVerificationSuite: async () => {
    return await enterVerifyMode();
  },
  getState: () => ({
    currentMode,
    tokyoStatus,
    tokyoStats: activeTokyo?.getStats() ?? null,
    tokyoBenchRows,
    galleryState: activeGallery?.getState() ?? null,
    selectedEngine,
    selectedCount,
    shadowsEnabled,
    liveStats: activeRunner?.getStats() ?? activeGallery?.getStats() ?? null,
    suiteResults,
    lastGlbBench,
    lastVerifyReport,
  }),
};

void switchMode('tokyo');
