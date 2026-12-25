import { OrbitControls, type OrbitControlsOptions } from './controls/orbit.js';
import { FerrumWebGPUError } from './errors.js';
import type { ColorRGB } from './math/types.js';
import { WebGPURenderer } from './renderer/pipeline.js';
import type { CameraOptions } from './scene/camera.js';
import { Scene } from './scene/scene.js';
import { WasmWorld } from './wasm/kernel.js';
import { loadFerrumWasm, type WasmLoadOptions } from './wasm/loader.js';

export interface EngineOptions extends WasmLoadOptions {
  canvas: HTMLCanvasElement;
  antialias?: boolean;
  shadows?: boolean;
  exposure?: number;
  iblIntensity?: number;
  bloomEnabled?: boolean;
  bloomThreshold?: number;
  bloomIntensity?: number;
  ssaoEnabled?: boolean;
  ssaoIntensity?: number;
  ssrEnabled?: boolean;
  ssrIntensity?: number;
  godRaysEnabled?: boolean;
  godRaysIntensity?: number;
  sunShaftColor?: ColorRGB;
  wetness?: number;
  nightGlow?: number;
  fogColor?: ColorRGB;
  fogDensity?: number;
  saturation?: number;
  vignette?: number;
  skyHorizon?: ColorRGB;
  skyZenith?: ColorRGB;
  backdropMode?: 'sky' | 'studio';
  powerPreference?: GPUPowerPreference;
  maxPixelRatio?: number;
  initialCapacity?: number;
  camera?: CameraOptions;
  onDeviceLost?: (info: GPUDeviceLostInfo) => void;
}

export interface EngineStats {
  fps: number;
  frameTimeMs: number;
  cpuStepMs: number;
  gpuUploadMs: number;
  entityCount: number;
  drawCalls: number;
  uploadedBytes: number;
  jsHeapMB: number | null;
  frameCount: number;
}

export class FerrumEngine {
  readonly canvas: HTMLCanvasElement;
  readonly device: GPUDevice;
  readonly renderer: WebGPURenderer;
  readonly world: WasmWorld;
  readonly scene: Scene;
  readonly stats: EngineStats = {
    fps: 0,
    frameTimeMs: 0,
    cpuStepMs: 0,
    gpuUploadMs: 0,
    entityCount: 0,
    drawCalls: 0,
    uploadedBytes: 0,
    jsHeapMB: null,
    frameCount: 0,
  };

  private readonly maxPixelRatio: number;
  private resizeObserver: ResizeObserver | null = null;
  private rafId = 0;
  private running = false;
  private disposed = false;
  private lastFrameTs = 0;
  private elapsedSec = 0;
  private fpsAccumMs = 0;
  private fpsFrames = 0;

  constructor(
    canvas: HTMLCanvasElement,
    device: GPUDevice,
    renderer: WebGPURenderer,
    world: WasmWorld,
    options: EngineOptions,
  ) {
    this.canvas = canvas;
    this.device = device;
    this.renderer = renderer;
    this.world = world;
    this.maxPixelRatio = options.maxPixelRatio ?? 2;

    this.scene = new Scene(world, renderer, options.camera);
    this.syncCanvasSize();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.syncCanvasSize());
      this.resizeObserver.observe(canvas);
    }
  }

  syncCanvasSize(): void {
    if (this.disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio);
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, rect.width || this.canvas.clientWidth || 800);
    const cssH = Math.max(1, rect.height || this.canvas.clientHeight || 600);
    const pixelW = Math.max(1, Math.floor(cssW * dpr));
    const pixelH = Math.max(1, Math.floor(cssH * dpr));

    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }
    this.scene.camera.aspect = pixelW / pixelH;
    this.scene.camera.updateMatrices();
  }

  createOrbitControls(options?: OrbitControlsOptions): OrbitControls {
    return new OrbitControls(this.scene.camera, this.canvas, options);
  }

  /**
   * Renders a single frame immediately:
   * 1. Rust spatial-hash 3D rigid-body physics step
   * 2. Rust keyframe animation evaluation -> local TRS
   * 3. Rust hierarchy world matrix & bounds propagation
   * 4. Rust world-space skeletal skin matrix computation
   * 5. WebGPU GPU particles + compute cull + shadow map + Direct-SDR or Cinema HDR (SSR + GodRays + SSAO + Bloom + ACES)
   */
  render(dtSec = 0): void {
    if (this.disposed) return;
    this.elapsedSec += dtSec;

    const stepStart = performance.now();
    this.world.stepPhysics(dtSec);
    this.world.stepAnimations(dtSec);
    this.world.step();
    this.world.stepSkins();
    const cpuStepMs = performance.now() - stepStart;

    const telemetry = this.renderer.renderFrame(
      this.world,
      this.scene.camera,
      this.scene.materials,
      this.scene.lights,
      this.elapsedSec,
      this.canvas.width,
      this.canvas.height,
      dtSec,
    );

    this.stats.cpuStepMs = cpuStepMs;
    this.stats.gpuUploadMs = telemetry.gpuUploadMs;
    this.stats.entityCount = this.world.activeCount;
    this.stats.drawCalls = telemetry.drawCalls;
    this.stats.uploadedBytes = telemetry.uploadedBytes;
    this.stats.frameCount++;

    const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    this.stats.jsHeapMB = perfMem ? perfMem.usedJSHeapSize / (1024 * 1024) : null;
  }

  loop(onFrame?: (dtSec: number, elapsedSec: number) => void): void {
    if (this.disposed || this.running) return;
    this.running = true;
    this.lastFrameTs = performance.now();
    this.fpsAccumMs = 0;
    this.fpsFrames = 0;

    const tick = (now: number) => {
      if (!this.running || this.disposed) return;
      const frameMs = Math.max(0.001, now - this.lastFrameTs);
      this.lastFrameTs = now;
      const dtSec = Math.min(frameMs / 1000, 0.1);

      this.stats.frameTimeMs = frameMs;
      this.fpsAccumMs += frameMs;
      this.fpsFrames++;
      if (this.fpsAccumMs >= 250) {
        this.stats.fps = (this.fpsFrames * 1000) / this.fpsAccumMs;
        this.fpsAccumMs = 0;
        this.fpsFrames = 0;
      }

      const cbStart = performance.now();
      if (onFrame) onFrame(dtSec, this.elapsedSec + dtSec);
      const cbMs = performance.now() - cbStart;

      this.render(dtSec);
      this.stats.cpuStepMs += cbMs;

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.renderer.dispose();
    this.world.dispose();
  }
}

export async function createEngine(options: EngineOptions): Promise<FerrumEngine> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    throw new FerrumWebGPUError(
      'WEBGPU_UNSUPPORTED',
      'WebGPU is not available in this browser/environment. Ferrum 2.1 requires a WebGPU-capable browser (Chrome 113+, Edge 113+, Safari 18+, Firefox 141+).',
    );
  }

  const [wasmModule, adapter] = await Promise.all([
    loadFerrumWasm({ wasmUrl: options.wasmUrl, wasmBytes: options.wasmBytes }),
    navigator.gpu.requestAdapter({
      powerPreference: options.powerPreference ?? 'high-performance',
    }),
  ]);

  if (!adapter) {
    throw new FerrumWebGPUError(
      'NO_ADAPTER',
      'Failed to acquire a WebGPU GPUAdapter on this system.',
    );
  }

  const device = await adapter.requestDevice();
  if (options.onDeviceLost) {
    device.lost.then(options.onDeviceLost);
  }

  const context = options.canvas.getContext('webgpu');
  if (!context) {
    throw new FerrumWebGPUError(
      'CANVAS_CONTEXT',
      'Failed to acquire WebGPU context from the provided HTMLCanvasElement.',
    );
  }

  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format,
    alphaMode: 'opaque',
  });

  const renderer = new WebGPURenderer(device, context, format, {
    antialias: options.antialias,
    shadows: options.shadows,
    exposure: options.exposure,
    iblIntensity: options.iblIntensity,
    bloomEnabled: options.bloomEnabled,
    bloomThreshold: options.bloomThreshold,
    bloomIntensity: options.bloomIntensity,
    ssaoEnabled: options.ssaoEnabled,
    ssaoIntensity: options.ssaoIntensity,
    ssrEnabled: options.ssrEnabled,
    ssrIntensity: options.ssrIntensity,
    godRaysEnabled: options.godRaysEnabled,
    godRaysIntensity: options.godRaysIntensity,
    sunShaftColor: options.sunShaftColor,
    wetness: options.wetness,
    nightGlow: options.nightGlow,
    fogColor: options.fogColor,
    fogDensity: options.fogDensity,
    saturation: options.saturation,
    vignette: options.vignette,
    skyHorizon: options.skyHorizon,
    skyZenith: options.skyZenith,
    backdropMode: options.backdropMode,
  });

  const world = new WasmWorld(wasmModule, options.initialCapacity ?? 1024);
  return new FerrumEngine(options.canvas, device, renderer, world, options);
}
