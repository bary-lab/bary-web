import { describe, expect, it, vi } from 'vitest';
import { BaryEngine } from './engine.js';
import { LightRig } from './scene/lights.js';

describe('Focus-Aware Closest SpotLight Shadow Selection & WebGPU Canvas Capture (v2.4.47)', () => {
  it('selects the active shadow-casting spotlight closest to camera focus and skips inactive lights', () => {
    const rig = new LightRig();
    // Spot 0: Room A at (-20, 6, 0), shadow caster
    rig.addSpotLight({
      position: [-20, 6, 0],
      direction: [0, -1, 0],
      color: [1, 0.9, 0.8],
      intensity: 18,
      range: 25,
      castShadow: true,
    });
    // Spot 1: Room B at (30, 6, 0), NOT shadow casting
    rig.addSpotLight({
      position: [30, 6, 0],
      direction: [0, -1, 0],
      color: [1, 1, 1],
      intensity: 20,
      range: 25,
      castShadow: false,
    });
    // Spot 2: Room C at (32, 6, 0), shadow caster
    rig.addSpotLight({
      position: [32, 6, 0],
      direction: [0, -1, 0],
      color: [0.8, 0.9, 1],
      intensity: 22,
      range: 25,
      castShadow: true,
    });
    // Spot 3: Disabled (intensity = 0) right at origin
    rig.addSpotLight({
      position: [0, 2, 0],
      direction: [0, -1, 0],
      color: [1, 1, 1],
      intensity: 0,
      range: 25,
      castShadow: true,
    });

    // Backward-compatible no-arg call returns first active shadow-casting spotlight (index 0)
    expect(rig.findShadowCastingSpotIndex()).toBe(0);
    // Focus in Room A selects Spot 0
    expect(rig.findShadowCastingSpotIndex([-18, 0, 1])).toBe(0);
    // Focus in Room B/C skips non-shadow Spot 1 and disabled Spot 3, selecting Spot 2
    expect(rig.findShadowCastingSpotIndex([30, 0, 0])).toBe(2);
    // Non-finite focus safely falls back to first active shadow-casting spotlight
    expect(rig.findShadowCastingSpotIndex([Number.NaN, 0, 0])).toBe(0);
  });

  it('captures a fresh rendered frame via captureFrameBlob and captureDataURL with safe error guards', async () => {
    const callOrder: string[] = [];
    const mockBlob = new Blob(['fake-png'], { type: 'image/png' });
    const fakeCanvas = {
      width: 640,
      height: 360,
      toBlob: vi.fn((cb: BlobCallback, type?: string, quality?: number) => {
        callOrder.push(`toBlob:${type}:${quality ?? 'default'}`);
        cb(mockBlob);
      }),
      toDataURL: vi.fn((type?: string, quality?: number) => {
        callOrder.push(`toDataURL:${type}:${quality ?? 'default'}`);
        return `data:${type};base64,QUJD`;
      }),
    };

    // Exercise BaryEngine.prototype.captureFrameBlob / captureDataURL against a minimal engine mock
    const mockEngine = Object.create(BaryEngine.prototype) as BaryEngine & {
      disposed: boolean;
      deviceLost: boolean;
    };
    (mockEngine as unknown as { canvas: typeof fakeCanvas }).canvas = fakeCanvas;
    mockEngine.disposed = false;
    mockEngine.deviceLost = false;
    mockEngine.render = vi.fn(() => {
      callOrder.push('render');
    });

    const blob = await mockEngine.captureFrameBlob({ type: 'image/webp', quality: 0.9 });
    expect(blob).toBe(mockBlob);
    expect(callOrder).toEqual(['render', 'toBlob:image/webp:0.9']);

    callOrder.length = 0;
    const url = mockEngine.captureDataURL({ type: 'image/jpeg', quality: 1.5 });
    expect(url).toBe('data:image/jpeg;base64,QUJD');
    // Quality clamped to 1 and fresh render executed right before toDataURL
    expect(callOrder).toEqual(['render', 'toDataURL:image/jpeg:1']);

    // renderFreshFrame: false skips synchronous render
    callOrder.length = 0;
    mockEngine.captureDataURL({ renderFreshFrame: false });
    expect(callOrder).toEqual(['toDataURL:image/png:default']);

    // Disposed engine rejects cleanly
    mockEngine.disposed = true;
    await expect(mockEngine.captureFrameBlob()).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(() => mockEngine.captureDataURL()).toThrow();
  });
});
