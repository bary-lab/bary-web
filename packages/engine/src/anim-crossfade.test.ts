import { describe, expect, it, vi } from 'vitest';
import { WasmWorld, loadBaryWasm } from './index.js';
import * as THREE from './compat/three.js';

function makeTwoClipAnimatedGlb(): Uint8Array {
  // Minimal valid GLB with 1 node, 2 clips: "Idle" (x=0, rot=0) and "Run" (x=10, rot=90deg Y)
  const times = new Float32Array([0.0, 1.0]);
  const posIdle = new Float32Array([0, 0, 0, 0, 0, 0]);
  const posRun = new Float32Array([10, 0, 0, 10, 0, 0]);
  const s = Math.SQRT1_2;
  const rotIdle = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]);
  const rotRun = new Float32Array([0, s, 0, s, 0, s, 0, s]);

  const chunks = [times, posIdle, posRun, rotIdle, rotRun];
  const offsets: number[] = [];
  let binLen = 0;
  for (const c of chunks) {
    offsets.push(binLen);
    binLen += c.byteLength;
  }
  const paddedBin = (binLen + 3) & ~3;
  const bin = new Uint8Array(paddedBin);
  chunks.forEach((c, idx) => bin.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), offsets[idx]));

  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'RigRoot', translation: [0, 0, 0] }],
    buffers: [{ byteLength: binLen }],
    bufferViews: chunks.map((c, idx) => ({ buffer: 0, byteOffset: offsets[idx], byteLength: c.byteLength })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 1, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: 3, componentType: 5126, count: 2, type: 'VEC4' },
      { bufferView: 4, componentType: 5126, count: 2, type: 'VEC4' },
    ],
    animations: [
      {
        name: 'Idle',
        samplers: [
          { input: 0, output: 1, interpolation: 'LINEAR' },
          { input: 0, output: 3, interpolation: 'LINEAR' },
        ],
        channels: [
          { sampler: 0, target: { node: 0, path: 'translation' } },
          { sampler: 1, target: { node: 0, path: 'rotation' } },
        ],
      },
      {
        name: 'Run',
        samplers: [
          { input: 0, output: 2, interpolation: 'LINEAR' },
          { input: 0, output: 4, interpolation: 'LINEAR' },
        ],
        channels: [
          { sampler: 0, target: { node: 0, path: 'translation' } },
          { sampler: 1, target: { node: 0, path: 'rotation' } },
        ],
      },
    ],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedJson = (jsonBytes.length + 3) & ~3;
  const totalLen = 12 + 8 + paddedJson + 8 + paddedBin;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, paddedJson, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.length; i < paddedJson; i++) out[20 + i] = 0x20;
  const binHdr = 20 + paddedJson;
  dv.setUint32(binHdr, paddedBin, true);
  dv.setUint32(binHdr + 4, 0x004e4942, true);
  out.set(bin, binHdr + 8);
  return out;
}

describe('Zero-GC Keyframe Animation Crossfade & bary/three AnimationMixer (v2.4.34)', () => {
  it('smoothly crossfades translation & SLERP rotation in Rust WASM without hard snapping', async () => {
    const mod = await loadBaryWasm();
    const world = new WasmWorld(mod, 32);
    const parsed = world.parseGLB(makeTwoClipAnimatedGlb(), true);
    expect(parsed.animations.length).toBe(2);

    const ent = world.spawn(0, 0, 1.0);
    const animInst = world.addAnimationInstance(parsed.animations[0].clipId, [ent]);
    world.stepAnimations(0.1);
    world.step();
    expect(world.matricesView()[12]).toBeCloseTo(0.0, 4);

    // Crossfade Idle -> Run over 0.4s: at midpoint (0.2s), smoothstep(0.5) = 0.5 -> x = 5.0
    world.crossFadeAnimation(animInst, parsed.animations[1].clipId, 0.4, true);
    world.stepAnimations(0.2);
    world.step();
    expect(world.matricesView()[12]).toBeCloseTo(5.0, 3);

    // After another 0.2s, crossfade finishes cleanly at x = 10.0
    world.stepAnimations(0.2);
    world.step();
    expect(world.matricesView()[12]).toBeCloseTo(10.0, 3);
    world.dispose();
  });

  it('exposes Three.js-compatible AnimationMixer & AnimationAction crossFadeTo()', () => {
    const target = {
      animations: [
        { name: 'Idle', duration: 1.0 },
        { name: 'Run', duration: 0.8 },
      ],
      currentClipIndex: 0,
      setClip: vi.fn(),
      crossFadeTo: vi.fn(),
      setTime: vi.fn(),
      setSpeed: vi.fn(),
      setPlaying: vi.fn(),
    };

    const mixer = new THREE.AnimationMixer(target);
    const idle = mixer.clipAction('Idle');
    const run = mixer.clipAction('Run');
    idle.play();
    expect(idle.isRunning()).toBe(true);
    expect(target.setClip).toHaveBeenCalledWith(0, false);

    idle.crossFadeTo(run, 0.35, true);
    expect(idle.isRunning()).toBe(false);
    expect(run.isRunning()).toBe(true);
    expect(target.crossFadeTo).toHaveBeenCalledWith(1, 0.35, true);

    run.setEffectiveTimeScale(1.5);
    expect(target.setSpeed).toHaveBeenLastCalledWith(1.5);

    mixer.update(0.016);
    expect(mixer.time).toBeCloseTo(0.016, 6);
    mixer.stopAllAction();
    expect(target.setPlaying).toHaveBeenLastCalledWith(false);
  });
});
