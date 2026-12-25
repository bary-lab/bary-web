import type { ColorRGBA, Vec3Tuple } from '@ferrum/engine';

export interface SwatchMaterial {
  baseColor: ColorRGBA;
  metallic: number;
  roughness: number;
  hex: number;
}

/** Shared 16-material forged alloy & ceramic PBR palette used identically by Ferrum & Three.js. */
export const SWARM_PALETTE: SwatchMaterial[] = [
  { baseColor: [0.96, 0.62, 0.14, 1], metallic: 0.88, roughness: 0.22, hex: 0xf59e24 },
  { baseColor: [0.92, 0.42, 0.16, 1], metallic: 0.82, roughness: 0.26, hex: 0xeb6b29 },
  { baseColor: [0.85, 0.89, 0.94, 1], metallic: 0.92, roughness: 0.18, hex: 0xd9e3f0 },
  { baseColor: [0.24, 0.68, 0.92, 1], metallic: 0.78, roughness: 0.24, hex: 0x3dadeb },
  { baseColor: [0.16, 0.46, 0.74, 1], metallic: 0.85, roughness: 0.30, hex: 0x2975bd },
  { baseColor: [0.94, 0.78, 0.42, 1], metallic: 0.90, roughness: 0.20, hex: 0xf0c76b },
  { baseColor: [0.55, 0.62, 0.72, 1], metallic: 0.86, roughness: 0.34, hex: 0x8c9eb8 },
  { baseColor: [0.18, 0.76, 0.64, 1], metallic: 0.74, roughness: 0.28, hex: 0x2ec2a3 },
  { baseColor: [0.88, 0.30, 0.26, 1], metallic: 0.76, roughness: 0.30, hex: 0xe04d42 },
  { baseColor: [0.68, 0.74, 0.82, 1], metallic: 0.94, roughness: 0.16, hex: 0xadbdcf },
  { baseColor: [0.96, 0.50, 0.20, 1], metallic: 0.80, roughness: 0.24, hex: 0xf58033 },
  { baseColor: [0.28, 0.36, 0.48, 1], metallic: 0.70, roughness: 0.42, hex: 0x475c7a },
  { baseColor: [0.98, 0.82, 0.52, 1], metallic: 0.88, roughness: 0.22, hex: 0xfad185 },
  { baseColor: [0.32, 0.58, 0.86, 1], metallic: 0.82, roughness: 0.26, hex: 0x5294db },
  { baseColor: [0.76, 0.44, 0.26, 1], metallic: 0.90, roughness: 0.25, hex: 0xc27042 },
  { baseColor: [0.42, 0.82, 0.74, 1], metallic: 0.72, roughness: 0.24, hex: 0x6bd1bd },
];

export const BENCHMARK_CAMERA_EYE: Vec3Tuple = [0, 32, 62];
export const BENCHMARK_CAMERA_TARGET: Vec3Tuple = [0, 0, 0];

export interface BenchmarkLiveStats {
  fps: number;
  frameTimeMs: number;
  cpuStepMs: number;
  entityCount: number;
  drawCalls: number;
  jsHeapMB: number | null;
}

export interface BenchmarkRunner {
  readonly label: string;
  readonly isThree: boolean;
  getStats(): BenchmarkLiveStats;
  setShadows(enabled: boolean): void;
  dispose(): void;
}
