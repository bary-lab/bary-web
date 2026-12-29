import { describe, expect, it } from 'vitest';
import { OrbitControls, PerspectiveCamera } from './index.js';

function createMockElement() {
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  return {
    addEventListener(type: string, fn: (e: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type: string, event: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
}

describe('OrbitControls Orthographic Zoom, Camera-Basis Pan, Multi-Touch & focusBounds (v2.4.38)', () => {
  it('scales orthoHalfHeight on wheel zoom in orthographic mode without collapsing camera radius', () => {
    const cam = new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], fov: 45 });
    cam.setOrthographic(6.0);
    const el = createMockElement();
    const controls = new OrbitControls(cam, el as unknown as HTMLElement, { damping: 1.0 });

    const beforeDist = Math.hypot(cam.position[0], cam.position[1], cam.position[2]);
    // Scroll up (zoom in) in orthographic mode
    el.dispatch('wheel', { deltaY: -400, preventDefault() {} });
    controls.update(1 / 60);

    expect(cam.orthoHalfHeight).toBeLessThan(4.5);
    const afterDist = Math.hypot(cam.position[0], cam.position[1], cam.position[2]);
    expect(afterDist).toBeCloseTo(beforeDist, 4);

    // Switch back to perspective: wheel zoom now changes distance instead of orthoHalfHeight
    const savedOrthoH = cam.orthoHalfHeight;
    cam.setPerspective(45);
    el.dispatch('wheel', { deltaY: 400, preventDefault() {} });
    controls.update(1 / 60);
    expect(cam.orthoHalfHeight).toBeCloseTo(savedOrthoH, 5);
    const perspDist = Math.hypot(cam.position[0], cam.position[1], cam.position[2]);
    expect(perspDist).toBeGreaterThan(beforeDist * 1.3);
    controls.dispose();
  });

  it('pans cleanly across the XZ ground plane in top-down CAD view and supports 2-finger pinch zoom & focusBounds', () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const winListeners = new Map<string, Array<(e: unknown) => void>>();
    const prevWindow = g.window;
    g.window = {
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        const list = winListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
    };
    const emitWin = (type: string, ev: unknown) => {
      for (const fn of winListeners.get(type) ?? []) fn(ev);
    };

    try {
      const cam = new PerspectiveCamera({ position: [0, 10, 0.5], target: [0, 0, 0], fov: 45 });
      cam.setOrthographic(5.0);
      const el = createMockElement();
      const controls = new OrbitControls(cam, el as unknown as HTMLElement, { damping: 1.0 });

      // Top-down view (phi ≈ 0.08): vertical screen pan MUST move target along -Z (floor plane), not only Y!
      controls.setOrbit(10, 0, 0.08, [0, 0, 0]);
      el.dispatch('pointerdown', { pointerId: 1, button: 2, shiftKey: false, clientX: 100, clientY: 100 });
      emitWin('pointermove', { pointerId: 1, clientX: 100, clientY: 200 });
      emitWin('pointerup', { pointerId: 1 });
      controls.update(1 / 60);
      expect(Math.abs(controls.target[2])).toBeGreaterThan(Math.abs(controls.target[1]) * 5);

      // Two-finger pinch spread (distance 100 -> 200) zooms in by 0.5x in orthographic mode
      const hBefore = cam.orthoHalfHeight;
      el.dispatch('pointerdown', { pointerId: 10, button: 0, clientX: 100, clientY: 100 });
      el.dispatch('pointerdown', { pointerId: 11, button: 0, clientX: 200, clientY: 100 });
      emitWin('pointermove', { pointerId: 11, clientX: 300, clientY: 100 });
      emitWin('pointerup', { pointerId: 10 });
      emitWin('pointerup', { pointerId: 11 });
      controls.update(1 / 60);
      expect(cam.orthoHalfHeight).toBeCloseTo(hBefore * 0.5, 3);

      // focusBounds frames an off-center bounding box in both ortho & persp modes
      controls.focusBounds([8, 2, -4], [12, 6, 0], 1.25, true);
      expect(controls.target[0]).toBeCloseTo(10, 4);
      expect(controls.target[1]).toBeCloseTo(4, 4);
      expect(controls.target[2]).toBeCloseTo(-2, 4);
      expect(cam.orthoHalfHeight).toBeGreaterThan(3.0);
      expect(cam.orthoHalfHeight).toBeLessThan(5.0);

      controls.dispose();
    } finally {
      g.window = prevWindow;
    }
  });

  it('transitions to standard CAD ViewCube presets via setViewPreset (instant & smooth cubic flight)', () => {
    const cam = new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], fov: 45 });
    const el = createMockElement();
    const controls = new OrbitControls(cam, el as unknown as HTMLElement, { damping: 1.0 });

    // Instant snap to Right (+X)
    controls.setViewPreset('right', { durationSec: 0, radius: 10 });
    expect(cam.position[0]).toBeCloseTo(10, 4);
    expect(cam.position[1]).toBeCloseTo(0, 4);
    expect(cam.position[2]).toBeCloseTo(0, 4);

    // Instant snap to true 35.264° isometric (+X, +Y, +Z equidistant)
    controls.setViewPreset('iso', { durationSec: 0, radius: Math.sqrt(300) });
    expect(cam.position[0]).toBeCloseTo(10, 3);
    expect(cam.position[1]).toBeCloseTo(10, 3);
    expect(cam.position[2]).toBeCloseTo(10, 3);

    // Smooth cubic ease-in-out flight to Top (+Y)
    let arrived = false;
    controls.setViewPreset('top', { durationSec: 0.4, onComplete: () => { arrived = true; } });
    expect(controls.isFlying).toBe(true);
    controls.update(0.2);
    expect(arrived).toBe(false);
    controls.update(0.25);
    expect(arrived).toBe(true);
    expect(controls.isFlying).toBe(false);
    expect(cam.position[1]).toBeGreaterThan(15);

    controls.dispose();
  });

  it('enforces polar/azimuth angular limits, interaction toggles, saveState/reset & demand-driven onChange (v2.4.59)', () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const winListeners = new Map<string, Array<(e: unknown) => void>>();
    const prevWindow = g.window;
    g.window = {
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        const list = winListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
    };
    const emitWin = (type: string, ev: unknown) => {
      for (const fn of winListeners.get(type) ?? []) fn(ev);
    };

    try {
      const cam = new PerspectiveCamera({ position: [0, 5, 8], target: [0, 0, 0], fov: 45 });
      const el = createMockElement();
      let changeCount = 0;
      const controls = new OrbitControls(cam, el as unknown as HTMLElement, {
        damping: 1.0,
        minPolarAngle: 0.35,
        maxPolarAngle: Math.PI * 0.48, // floor lock: never go below ground plane
        minAzimuthAngle: -0.6,
        maxAzimuthAngle: 0.6,
        onChange: () => {
          changeCount += 1;
        },
      });

      // Floor-lock & azimuth arc enforcement during extreme pointer drag
      el.dispatch('pointerdown', { pointerId: 1, button: 0, shiftKey: false, clientX: 200, clientY: 200 });
      emitWin('pointermove', { pointerId: 1, clientX: 2000, clientY: -2000 });
      emitWin('pointerup', { pointerId: 1 });
      controls.update(1 / 60);
      expect(cam.position[1]).toBeGreaterThan(0); // strictly above ground plane!
      const clampedAz = Math.atan2(cam.position[0], cam.position[2]);
      expect(clampedAz).toBeGreaterThanOrEqual(-0.6 - 1e-4);
      expect(clampedAz).toBeLessThanOrEqual(0.6 + 1e-4);
      const countAfterDrag = changeCount;
      expect(countAfterDrag).toBeGreaterThan(0);

      // Idle updates do NOT spam onChange
      controls.update(1 / 60);
      controls.update(1 / 60);
      expect(changeCount).toBe(countAfterDrag);

      // Bounded flyTo stays strictly within [minAzimuthAngle, maxAzimuthAngle]
      controls.flyTo({ theta: 0.55, phi: 0.5, durationSec: 0.2 });
      controls.update(0.1);
      const midAz = Math.atan2(cam.position[0], cam.position[2]);
      expect(midAz).toBeGreaterThanOrEqual(-0.6 - 1e-4);
      expect(midAz).toBeLessThanOrEqual(0.6 + 1e-4);
      controls.update(0.15);

      // Interaction toggles cleanly block rotation, pan, zoom, and master enabled
      const posBeforeDisabled = [...cam.position];
      controls.enableRotate = false;
      controls.enablePan = false;
      controls.enableZoom = false;
      el.dispatch('pointerdown', { pointerId: 2, button: 0, shiftKey: false, clientX: 100, clientY: 100 });
      emitWin('pointermove', { pointerId: 2, clientX: 160, clientY: 140 });
      emitWin('pointerup', { pointerId: 2 });
      el.dispatch('pointerdown', { pointerId: 3, button: 2, shiftKey: false, clientX: 100, clientY: 100 });
      emitWin('pointermove', { pointerId: 3, clientX: 200, clientY: 200 });
      emitWin('pointerup', { pointerId: 3 });
      let wheelPrevented = false;
      el.dispatch('wheel', { deltaY: -300, preventDefault() { wheelPrevented = true; } });
      controls.update(1 / 60);
      expect(wheelPrevented).toBe(false);
      expect(cam.position[0]).toBeCloseTo(posBeforeDisabled[0], 5);
      expect(cam.position[1]).toBeCloseTo(posBeforeDisabled[1], 5);
      expect(cam.position[2]).toBeCloseTo(posBeforeDisabled[2], 5);

      // saveState / reset restores exact camera pose (instant & smooth)
      controls.setOrbit(12, 0.2, 0.9, [1, 2, 3]);
      controls.saveState();
      controls.setOrbit(25, -0.4, 0.4, [5, 0, -2]);
      controls.reset(0);
      expect(controls.target[0]).toBeCloseTo(1, 5);
      expect(controls.target[1]).toBeCloseTo(2, 5);
      expect(controls.target[2]).toBeCloseTo(3, 5);

      controls.dispose();
    } finally {
      g.window = prevWindow;
    }
  });

  it('supports zoomToCursor, keyboard navigation, enableDamping=false & spherical getters (v2.4.78)', () => {
    const cam = new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], fov: 45, aspect: 16 / 9 });
    const el = Object.assign(createMockElement(), {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    });
    const controls = new OrbitControls(cam, el as unknown as HTMLElement, {
      enableDamping: false,
      zoomToCursor: true,
      keyPanSpeed: 20,
    });

    expect(controls.getDistance()).toBeCloseTo(10, 4);
    expect(controls.getPolarAngle()).toBeCloseTo(Math.PI * 0.5, 4);
    expect(controls.getAzimuthalAngle()).toBeCloseTo(0, 4);

    // Wheel zoom IN at upper-right cursor quadrant (700, 100) shifts target toward +X, +Y
    el.dispatch('wheel', { deltaY: -400, clientX: 700, clientY: 100, preventDefault() {} });
    controls.update(1 / 60);
    expect(controls.getDistance()).toBeLessThan(7);
    expect(controls.target[0]).toBeGreaterThan(0.5);
    expect(controls.target[1]).toBeGreaterThan(0.5);

    // Keyboard navigation pans target on ArrowLeft and zooms on '-'
    const keyBus = createMockElement();
    controls.listenToKeyEvents(keyBus as unknown as EventTarget);
    const txBefore = controls.target[0];
    const distBefore = controls.getDistance();
    keyBus.dispatch('keydown', { code: 'ArrowLeft', key: 'ArrowLeft', preventDefault() {} });
    controls.update(1 / 60);
    expect(controls.target[0]).toBeLessThan(txBefore);

    keyBus.dispatch('keydown', { code: 'Minus', key: '-', preventDefault() {} });
    controls.update(1 / 60);
    expect(controls.getDistance()).toBeGreaterThan(distBefore);

    // stopListenToKeyEvents cleanly detaches keyboard handling
    controls.stopListenToKeyEvents();
    const distAfterStop = controls.getDistance();
    keyBus.dispatch('keydown', { code: 'Minus', key: '-', preventDefault() {} });
    controls.update(1 / 60);
    expect(controls.getDistance()).toBeCloseTo(distAfterStop, 5);

    controls.dispose();
  });
});
