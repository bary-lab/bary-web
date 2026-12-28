import { OrbitControls, type OrbitControlsOptions } from './controls/orbit.js';
import { BaryError, BaryWebGPUError } from './errors.js';
import type { ColorRGB } from './math/types.js';
import { WebGPURenderer, type RendererOptions } from './renderer/pipeline.js';
import { sanitizeSurfaceDimensions, type SanitizedSurfaceSize, type SsrSurfaceMode } from './renderer/postprocess.js';
import type { ToneMappingMode } from './renderer/tonemap.js';
import type { CameraOptions } from './scene/camera.js';
import { Scene } from './scene/scene.js';
import { WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm, type WasmLoadOptions } from './wasm/loader.js';

export { sanitizeSurfaceDimensions, type SanitizedSurfaceSize };

export interface CaptureFrameOptions {
  /** Output MIME type (default `'image/png'`). */
  type?: 'image/png' | 'image/jpeg' | 'image/webp';
  /** Encoder quality `0..1` for lossy formats (`image/jpeg` / `image/webp`). */
  quality?: number;
  /** Render a fresh synchronous frame immediately prior to readback so WebGPU swapchain never captures blank (default `true`). */
  renderFreshFrame?: boolean;
}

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
  contactShadowsEnabled?: boolean;
  contactShadowLength?: number;
  contactShadowIntensity?: number;
  ssrEnabled?: boolean;
  ssrIntensity?: number;
  ssrSurfaceMode?: SsrSurfaceMode;
  ssrMaxDistance?: number;
  ssrThickness?: number;
  godRaysEnabled?: boolean;
  godRaysIntensity?: number;
  sunShaftColor?: ColorRGB;
  wetness?: number;
  nightGlow?: number;
  fogColor?: ColorRGB;
  fogDensity?: number;
  fogHeightFalloff?: number;
  fogBaseHeight?: number;
  fogAnisotropy?: number;
  fogMaxOpacity?: number;
  saturation?: number;
  contrast?: number;
  vignette?: number;
  chromaticAberration?: number;
  filmGrain?: number;
  skyHorizon?: ColorRGB;
  skyZenith?: ColorRGB;
  backdropMode?: 'sky' | 'studio';
  toneMapping?: ToneMappingMode;
  fxaaEnabled?: boolean;
  dofEnabled?: boolean;
  dofFocusDistance?: number;
  dofAperture?: number;
  dofFocalLength?: number;
  dofMaxBlur?: number;
  powerPreference?: GPUPowerPreference;
  maxPixelRatio?: number;
  initialCapacity?: number;
  camera?: CameraOptions;
  /** Fired whenever the underlying WebGPU `GPUDevice` is lost. */
  onDeviceLost?: (info: GPUDeviceLostInfo) => void;
  /** Fired after `recoverDevice()` successfully re-initializes the WebGPU device & renderer. */
  onDeviceRestored?: (device: GPUDevice) => void;
  /** Fired on any `uncapturederror` emitted by the WebGPU device. */
  onUncapturedError?: (error: GPUError) => void;
  /** Automatically attempt `recoverDevice()` on unexpected (non-`'destroyed'`) device loss (default `true`). */
  autoRecoverDevice?: boolean;
}

export interface DeviceRecoveryContext {
  device: GPUDevice;
  context?: GPUCanvasContext;
  format?: GPUTextureFormat;
  renderer?: WebGPURenderer;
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

export class BaryEngine {
  readonly canvas: HTMLCanvasElement;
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

  private _device: GPUDevice;
  private _renderer: WebGPURenderer;
  private readonly maxPixelRatio: number;
  private readonly powerPreference: GPUPowerPreference;
  private readonly onDeviceLostCallback?: (info: GPUDeviceLostInfo) => void;
  private readonly onDeviceRestoredCallback?: (device: GPUDevice) => void;
  private readonly onUncapturedErrorCallback?: (error: GPUError) => void;
  private readonly autoRecoverDevice: boolean;
  private uncapturedErrorHandler: ((event: Event) => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private rafId = 0;
  private running = false;
  private disposed = false;
  private deviceLost = false;
  private surfaceSuspended = false;
  private recoveringPromise: Promise<boolean> | null = null;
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
    this._device = device;
    this._renderer = renderer;
    this.world = world;
    this.maxPixelRatio = options.maxPixelRatio ?? 2;
    this.powerPreference = options.powerPreference ?? 'high-performance';
    this.onDeviceLostCallback = options.onDeviceLost;
    this.onDeviceRestoredCallback = options.onDeviceRestored;
    this.onUncapturedErrorCallback = options.onUncapturedError;
    this.autoRecoverDevice = options.autoRecoverDevice !== false;

    this.scene = new Scene(world, renderer, options.camera);
    this.attachDeviceListeners(device);
    this.syncCanvasSize();

    if (typeof ResizeObserver !== 'undefined' && typeof (canvas as unknown as Element).nodeType === 'number') {
      this.resizeObserver = new ResizeObserver(() => this.syncCanvasSize());
      this.resizeObserver.observe(canvas);
    }
  }

  get device(): GPUDevice {
    return this._device;
  }

  get renderer(): WebGPURenderer {
    return this._renderer;
  }

  get isDeviceLost(): boolean {
    return this.deviceLost;
  }

  get isSurfaceSuspended(): boolean {
    return this.surfaceSuspended;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  private detachDeviceListeners(device: GPUDevice): void {
    if (this.uncapturedErrorHandler && typeof device.removeEventListener === 'function') {
      device.removeEventListener('uncapturederror', this.uncapturedErrorHandler);
    }
    this.uncapturedErrorHandler = null;
  }

  private attachDeviceListeners(device: GPUDevice): void {
    this.detachDeviceListeners(this._device);
    if (typeof device.addEventListener === 'function') {
      this.uncapturedErrorHandler = (ev: Event) => {
        if (this.disposed) return;
        const gpuErr = (ev as unknown as { error?: GPUError }).error;
        if (gpuErr && this.onUncapturedErrorCallback) {
          this.onUncapturedErrorCallback(gpuErr);
        }
      };
      device.addEventListener('uncapturederror', this.uncapturedErrorHandler);
    }

    if (device.lost && typeof device.lost.then === 'function') {
      device.lost.then((info) => {
        if (this.disposed || device !== this._device) return;
        this.deviceLost = true;
        this.onDeviceLostCallback?.(info);
        if (info.reason !== 'destroyed' && this.autoRecoverDevice) {
          void this.recoverDevice();
        }
      });
    }
  }

  /**
   * Explicitly resizes the WebGPU backing canvas & camera aspect ratio.
   * Guards against `0x0`, negative, `NaN`/`Infinity`, and `> maxTextureDimension2D` dimensions:
   * invalid dimensions gracefully pause rendering (`isSurfaceSuspended = true`) until restored `> 0`.
   */
  resize(width: number, height: number): boolean {
    if (this.disposed) return false;
    const maxDim = this._device.limits?.maxTextureDimension2D ?? 8192;
    const safe = sanitizeSurfaceDimensions(width, height, maxDim);
    if (!safe.valid) {
      this.surfaceSuspended = true;
      return false;
    }

    this.surfaceSuspended = false;
    if (this.canvas.width !== safe.width || this.canvas.height !== safe.height) {
      this.canvas.width = safe.width;
      this.canvas.height = safe.height;
    }
    this.scene.camera.aspect = safe.width / safe.height;
    this.scene.camera.updateMatrices();
    return true;
  }

  syncCanvasSize(): void {
    if (this.disposed) return;
    const dpr = Math.min((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, this.maxPixelRatio);
    const rect =
      typeof this.canvas.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : { width: this.canvas.width, height: this.canvas.height };

    if (rect.width > 0 && rect.height > 0) {
      this.resize(rect.width * dpr, rect.height * dpr);
      return;
    }
    if (this.canvas.clientWidth > 0 && this.canvas.clientHeight > 0) {
      this.resize(this.canvas.clientWidth * dpr, this.canvas.clientHeight * dpr);
      return;
    }
    // Connected DOM element with 0x0 layout bounds -> minimized/hidden tab, suspend gracefully
    if (this.canvas.isConnected) {
      this.resize(0, 0);
      return;
    }
    // Detached offscreen canvas with explicit positive backing store
    if (this.canvas.width > 0 && this.canvas.height > 0) {
      this.resize(this.canvas.width, this.canvas.height);
      return;
    }
    this.resize(0, 0);
  }

  /**
   * Re-initializes the WebGPU device, canvas context, and renderer cleanly after `device.lost`.
   * Preserves renderer settings, marks materials & WASM transforms dirty, and invokes `onDeviceRestored`.
   */
  async recoverDevice(
    customFactory?: (prevOptions: RendererOptions) => Promise<DeviceRecoveryContext | null>,
  ): Promise<boolean> {
    if (this.disposed) return false;
    if (this.recoveringPromise) return this.recoveringPromise;

    this.recoveringPromise = (async () => {
      try {
        const prevRenderer = this._renderer;
        const prevDevice = this._device;
        const snapshot: RendererOptions =
          typeof prevRenderer.getRendererOptionsSnapshot === 'function'
            ? prevRenderer.getRendererOptionsSnapshot()
            : {};

        let newDevice: GPUDevice;
        let newRenderer: WebGPURenderer;

        if (customFactory) {
          const supplied = await customFactory(snapshot);
          if (!supplied || this.disposed) return false;
          newDevice = supplied.device;
          const ctx = supplied.context ?? this.canvas.getContext('webgpu');
          const fmt = supplied.format ?? prevRenderer.format;
          if (ctx && typeof ctx.configure === 'function') {
            ctx.configure({ device: newDevice, format: fmt, alphaMode: 'opaque' });
          }
          newRenderer = supplied.renderer ?? new WebGPURenderer(newDevice, ctx!, fmt, snapshot);
        } else {
          if (typeof navigator === 'undefined' || !navigator.gpu) return false;
          const adapter = await navigator.gpu.requestAdapter({ powerPreference: this.powerPreference });
          if (!adapter || this.disposed) return false;
          newDevice = await adapter.requestDevice();
          if (this.disposed) return false;
          const ctx = this.canvas.getContext('webgpu');
          if (!ctx) return false;
          const fmt = navigator.gpu.getPreferredCanvasFormat();
          ctx.configure({ device: newDevice, format: fmt, alphaMode: 'opaque' });
          newRenderer = new WebGPURenderer(newDevice, ctx, fmt, snapshot);
        }

        this.detachDeviceListeners(prevDevice);
        try {
          prevRenderer.dispose();
        } catch {
          // Dead GPU resources on a lost device may already be invalidated
        }

        this._device = newDevice;
        this._renderer = newRenderer;
        this.scene._setRenderer(newRenderer);
        this.scene.materials.dirty = true;
        this.world.markAllDirty();
        this.deviceLost = false;
        this.attachDeviceListeners(newDevice);
        this.syncCanvasSize();
        this.onDeviceRestoredCallback?.(newDevice);
        return true;
      } catch {
        return false;
      } finally {
        this.recoveringPromise = null;
      }
    })();

    return this.recoveringPromise;
  }

  createOrbitControls(options?: OrbitControlsOptions): OrbitControls {
    return new OrbitControls(this.scene.camera, this.canvas, options);
  }

  /**
   * Renders a single frame immediately:
   * 1. Rust spatial-hash 3D rigid-body physics step
   * 2. Rust keyframe animation evaluation -> local TRS
   * 3. Rust hierarchy world matrix, determinant parity & bounds propagation
   * 4. Rust world-space skeletal skin matrix computation
   * 5. WebGPU GPU particles + compute cull + shadow map + opaque + back-to-front transparent + post-FX
   */
  render(dtSec = 0): void {
    if (this.disposed || this.deviceLost || this.surfaceSuspended) return;
    const safeDt = Number.isFinite(dtSec) && dtSec >= 0 ? dtSec : 0;
    this.elapsedSec += safeDt;

    const stepStart = performance.now();
    this.world.stepPhysics(safeDt);
    this.world.stepAnimations(safeDt);
    this.world.step();
    this.world.stepSkins();
    const cpuStepMs = performance.now() - stepStart;

    const telemetry = this._renderer.renderFrame(
      this.world,
      this.scene.camera,
      this.scene.materials,
      this.scene.lights,
      this.elapsedSec,
      this.canvas.width,
      this.canvas.height,
      safeDt,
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

  /**
   * Captures the current WebGPU canvas into a `Blob` (`image/png` by default).
   * Automatically triggers a synchronous `render(0)` in the same macrotask when `renderFreshFrame !== false`
   * so WebGPU swapchain presentation clearing never produces a blank transparent screenshot.
   */
  captureFrameBlob(options: CaptureFrameOptions = {}): Promise<Blob> {
    if (this.disposed) {
      return Promise.reject(new BaryError('INVALID_STATE', 'Cannot capture frame from a disposed BaryEngine.'));
    }
    if (this.deviceLost) {
      return Promise.reject(new BaryWebGPUError('DEVICE_LOST', 'Cannot capture frame while WebGPU device is lost.'));
    }
    if (options.renderFreshFrame !== false) {
      this.render(0);
    }
    const mime = options.type ?? 'image/png';
    const quality =
      options.quality !== undefined && Number.isFinite(options.quality)
        ? Math.max(0, Math.min(1, options.quality))
        : undefined;
    return new Promise<Blob>((resolve, reject) => {
      if (typeof this.canvas.toBlob !== 'function') {
        reject(new BaryError('INVALID_STATE', 'Canvas does not implement toBlob().'));
        return;
      }
      this.canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new BaryError('INVALID_STATE', `Canvas toBlob("${mime}") returned null.`));
        },
        mime,
        quality,
      );
    });
  }

  /**
   * Synchronously captures the current WebGPU canvas as a base64 Data URL (`image/png` by default).
   * Automatically renders a fresh frame before `canvas.toDataURL()` unless `renderFreshFrame: false`.
   */
  captureDataURL(options: CaptureFrameOptions = {}): string {
    if (this.disposed) {
      throw new BaryError('INVALID_STATE', 'Cannot capture frame from a disposed BaryEngine.');
    }
    if (this.deviceLost) {
      throw new BaryWebGPUError('DEVICE_LOST', 'Cannot capture frame while WebGPU device is lost.');
    }
    if (options.renderFreshFrame !== false) {
      this.render(0);
    }
    const mime = options.type ?? 'image/png';
    const quality =
      options.quality !== undefined && Number.isFinite(options.quality)
        ? Math.max(0, Math.min(1, options.quality))
        : undefined;
    if (typeof this.canvas.toDataURL !== 'function') {
      throw new BaryError('INVALID_STATE', 'Canvas does not implement toDataURL().');
    }
    return this.canvas.toDataURL(mime, quality);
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
    this.detachDeviceListeners(this._device);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this._renderer.dispose();
    this.world.dispose();
  }
}

export async function createEngine(options: EngineOptions): Promise<BaryEngine> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    throw new BaryWebGPUError(
      'WEBGPU_UNSUPPORTED',
      'WebGPU is not available in this browser/environment. Bary 2.3 requires a WebGPU-capable browser (Chrome 113+, Edge 113+, Safari 18+, Firefox 141+).',
    );
  }

  const [wasmModule, adapter] = await Promise.all([
    loadBaryWasm({ wasmUrl: options.wasmUrl, wasmBytes: options.wasmBytes }),
    navigator.gpu.requestAdapter({
      powerPreference: options.powerPreference ?? 'high-performance',
    }),
  ]);

  if (!adapter) {
    throw new BaryWebGPUError(
      'NO_ADAPTER',
      'Failed to acquire a WebGPU GPUAdapter on this system.',
    );
  }

  const device = await adapter.requestDevice();

  const context = options.canvas.getContext('webgpu');
  if (!context) {
    throw new BaryWebGPUError(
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
    contactShadowsEnabled: options.contactShadowsEnabled,
    contactShadowLength: options.contactShadowLength,
    contactShadowIntensity: options.contactShadowIntensity,
    ssrEnabled: options.ssrEnabled,
    ssrIntensity: options.ssrIntensity,
    ssrSurfaceMode: options.ssrSurfaceMode,
    ssrMaxDistance: options.ssrMaxDistance,
    ssrThickness: options.ssrThickness,
    godRaysEnabled: options.godRaysEnabled,
    godRaysIntensity: options.godRaysIntensity,
    sunShaftColor: options.sunShaftColor,
    wetness: options.wetness,
    nightGlow: options.nightGlow,
    fogColor: options.fogColor,
    fogDensity: options.fogDensity,
    fogHeightFalloff: options.fogHeightFalloff,
    fogBaseHeight: options.fogBaseHeight,
    fogAnisotropy: options.fogAnisotropy,
    fogMaxOpacity: options.fogMaxOpacity,
    saturation: options.saturation,
    contrast: options.contrast,
    vignette: options.vignette,
    chromaticAberration: options.chromaticAberration,
    filmGrain: options.filmGrain,
    skyHorizon: options.skyHorizon,
    skyZenith: options.skyZenith,
    backdropMode: options.backdropMode,
    toneMapping: options.toneMapping,
    fxaaEnabled: options.fxaaEnabled,
    dofEnabled: options.dofEnabled,
    dofFocusDistance: options.dofFocusDistance,
    dofAperture: options.dofAperture,
    dofFocalLength: options.dofFocalLength,
    dofMaxBlur: options.dofMaxBlur,
  });

  const world = new WasmWorld(wasmModule, options.initialCapacity ?? 1024);
  return new BaryEngine(options.canvas, device, renderer, world, options);
}
