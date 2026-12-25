import { createFerrumBenchmarkRunner } from './ferrumRunner.js';
import type { BenchmarkRunner } from './palette.js';
import { createThreeBenchmarkRunner, type ThreeMode } from './threeRunner.js';

export type EngineChoice = 'ferrum' | ThreeMode;

export interface TrialResult {
  engine: EngineChoice;
  label: string;
  entityCount: number;
  avgFps: number;
  avgFrameMs: number;
  p99FrameMs: number;
  avgCpuMs: number;
  drawCalls: number;
  jsHeapMB: number | null;
  error?: string;
}

export async function runTimedBenchmarkSuite(
  host: HTMLElement,
  entityCount: number,
  shadows: boolean,
  onProgress: (msg: string) => void,
  durationMs = 2600,
): Promise<TrialResult[]> {
  const candidates: EngineChoice[] = [
    'ferrum',
    'three-webgl-instanced',
    'three-webgpu-instanced',
  ];
  // Also include idiomatic Three.js OOP Meshes when entityCount <= 10,000 so it doesn't hang tab
  if (entityCount <= 10_000) {
    candidates.push('three-webgl-oop');
  }

  const results: TrialResult[] = [];

  for (const choice of candidates) {
    onProgress(`Running ${choice} @ ${entityCount.toLocaleString()} entities...`);
    let runner: BenchmarkRunner | null = null;
    try {
      runner =
        choice === 'ferrum'
          ? await createFerrumBenchmarkRunner(host, entityCount, shadows)
          : await createThreeBenchmarkRunner(host, choice, entityCount, shadows);

      // Warmup 700ms so shaders compile & JIT settles
      await new Promise((r) => setTimeout(r, 700));

      const frameSamples: number[] = [];
      const cpuSamples: number[] = [];
      let lastDraws = 0;
      let lastHeap: number | null = null;

      const start = performance.now();
      while (performance.now() - start < durationMs) {
        await new Promise((r) => requestAnimationFrame(r));
        const st = runner.getStats();
        if (st.frameTimeMs > 0) {
          frameSamples.push(st.frameTimeMs);
          cpuSamples.push(st.cpuStepMs);
          lastDraws = st.drawCalls;
          lastHeap = st.jsHeapMB;
        }
      }

      frameSamples.sort((a, b) => a - b);
      const avgFrameMs =
        frameSamples.length > 0
          ? frameSamples.reduce((a, b) => a + b, 0) / frameSamples.length
          : 0;
      const p99FrameMs =
        frameSamples.length > 0
          ? frameSamples[Math.min(frameSamples.length - 1, Math.floor(frameSamples.length * 0.99))]
          : 0;
      const avgCpuMs =
        cpuSamples.length > 0
          ? cpuSamples.reduce((a, b) => a + b, 0) / cpuSamples.length
          : 0;

      results.push({
        engine: choice,
        label: runner.label,
        entityCount,
        avgFps: avgFrameMs > 0 ? 1000 / avgFrameMs : 0,
        avgFrameMs,
        p99FrameMs,
        avgCpuMs,
        drawCalls: lastDraws,
        jsHeapMB: lastHeap,
      });
    } catch (err) {
      results.push({
        engine: choice,
        label: choice,
        entityCount,
        avgFps: 0,
        avgFrameMs: 0,
        p99FrameMs: 0,
        avgCpuMs: 0,
        drawCalls: 0,
        jsHeapMB: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      runner?.dispose();
    }
  }

  return results;
}
