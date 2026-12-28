import { describe, expect, it, vi } from 'vitest';
import * as THREE from './compat/three.js';
import {
  lumensToCandela,
  luxToDirectionalIntensity,
  wattsToAreaRadiance,
  wattsToPointCandela,
} from './index.js';
import { PerspectiveCamera as CoreCamera } from './scene/camera.js';
import { LightRig } from './scene/lights.js';

describe('Parented Light World Transforms, Camera setViewOffset & Physical Radiometric Units (v2.4.51)', () => {
  it('propagates parent Group transforms onto child PointLight, SpotLight, and RectAreaLight in bary/three', () => {
    const lights = new LightRig();
    const coreCam = new CoreCamera();
    const fakeEng = {
      world: {
        views: () => ({
          positions: new Float32Array(0),
          rotations: new Float32Array(0),
          scales: new Float32Array(0),
        }),
      },
      scene: {
        camera: coreCam,
        lights,
        spawnGroup: () => ({ id: 1, slot: 1, setPosition() {}, setRotation() {}, setScale() {} }),
        spawn: () => ({ id: 2, slot: 2, setPosition() {}, setRotation() {}, setScale() {} }),
        registerMaterial: () => 0,
      },
      renderer: {
        skyHorizon: [0, 0, 0],
        skyZenith: [0, 0, 0],
        fogColor: [0, 0, 0],
        fogDensity: 0,
        fogHeightFalloff: 0,
        fogBaseHeight: 0,
        fogAnisotropy: 0,
        exposure: 1,
        iblIntensity: 1,
        backgroundBlurriness: 0,
        backgroundIntensity: 1,
      },
      render: vi.fn(),
      stats: { drawCalls: 0, frameCount: 1 },
    };

    const renderer = new THREE.WebGLRenderer({ canvas: { width: 800, height: 600 } as unknown as HTMLCanvasElement });
    (renderer as unknown as { engine: typeof fakeEng }).engine = fakeEng;

    const scene = new THREE.Scene();
    const carRig = new THREE.Group();
    carRig.position.set(10, 1, -5);

    const headlight = new THREE.SpotLight(0xfff5e0, 45, 40, Math.PI / 6, 0.25);
    headlight.position.set(1.2, 0.5, 2.0);
    headlight.target.position.set(1.2, 0.0, 12.0);
    carRig.add(headlight);
    carRig.add(headlight.target);

    const cabinLamp = new THREE.PointLight(0x88ccff, 8, 12);
    cabinLamp.position.set(0, 1.4, -0.5);
    carRig.add(cabinLamp);

    const softboxRig = new THREE.Group();
    softboxRig.position.set(-4, 5, 3);
    const panel = new THREE.RectAreaLight(0xffffff, 20, 2, 1);
    panel.position.set(0, 0, 0);
    panel.target.position.set(0, -5, 0);
    softboxRig.add(panel);
    softboxRig.add(panel.target);

    scene.add(carRig);
    scene.add(softboxRig);

    const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 100);
    renderer.render(scene, cam);

    expect(lights.pointLights.length).toBe(3);
    // Headlight spot must be at carRig(10,1,-5) + local(1.2,0.5,2.0) = (11.2, 1.5, -3.0)
    const spot = lights.pointLights[0];
    expect(spot.kind).toBe('spot');
    expect(spot.position[0]).toBeCloseTo(11.2, 4);
    expect(spot.position[1]).toBeCloseTo(1.5, 4);
    expect(spot.position[2]).toBeCloseTo(-3.0, 4);
    // Direction from (11.2,1.5,-3) to (11.2,1.0,7) -> +Z forward
    expect(spot.direction![2]).toBeGreaterThan(0.95);

    // Cabin point light must be at (10, 2.4, -5.5)
    const pt = lights.pointLights[1];
    expect(pt.position[0]).toBeCloseTo(10, 4);
    expect(pt.position[1]).toBeCloseTo(2.4, 4);
    expect(pt.position[2]).toBeCloseTo(-5.5, 4);

    // RectAreaLight must be at (-4, 5, 3) pointing straight down (-Y)
    const area = lights.pointLights[2];
    expect(area.kind).toBe('rectArea');
    expect(area.position).toEqual([-4, 5, 3]);
    expect(area.direction![1]).toBeLessThan(-0.99);
  });

  it('maps PerspectiveCamera and OrthographicCamera setViewOffset/clearViewOffset onto shiftX/shiftY', () => {
    const pCam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
    // Top-right quadrant of a 2x2 tiled render (1920x1080 -> x=960, y=0, w=960, h=540)
    pCam.setViewOffset(1920, 1080, 960, 0, 960, 540);
    expect(pCam.shiftX).toBeCloseTo(0.5, 5);
    expect(pCam.shiftY).toBeCloseTo(0.5, 5);
    expect(pCam.fov).toBeLessThan(60);
    pCam.clearViewOffset();
    expect(pCam.shiftX).toBe(0);
    expect(pCam.shiftY).toBe(0);
    expect(pCam.fov).toBeCloseTo(60, 5);

    const oCam = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 100);
    oCam.setViewOffset(1000, 1000, 0, 500, 500, 500);
    expect(oCam.shiftX).toBeCloseTo(-0.5, 5);
    expect(oCam.shiftY).toBeCloseTo(-0.5, 5);
    expect(oCam.zoom).toBeCloseTo(2, 5);
    oCam.clearViewOffset();
    expect(oCam.zoom).toBeCloseTo(1, 5);
    expect(oCam.shiftX).toBe(0);
  });

  it('converts Blender Cycles / glTF physical Watts, Lumens, and Lux units accurately', () => {
    expect(wattsToPointCandela(100)).toBeCloseTo(100 / (4 * Math.PI), 6);
    expect(wattsToAreaRadiance(314.159265, 2.0)).toBeCloseTo(50, 4);
    expect(lumensToCandela(1256.63706)).toBeCloseTo(100, 4);
    expect(luxToDirectionalIntensity(1000, 100)).toBeCloseTo(10, 6);
    expect(wattsToPointCandela(-50)).toBe(0);
    expect(wattsToPointCandela(Number.NaN)).toBe(0);
  });
});
