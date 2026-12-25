import {
  extractFrustumPlanesWebGPU,
  mat4LookAtRH,
  mat4Multiply,
  mat4OrthoWebGPU,
  normalize3,
  type ColorRGB,
  type Vec3Tuple,
} from '../math/types.js';

export const MAX_POINT_LIGHTS = 32;
export const POINT_LIGHT_STRIDE_BYTES = 32; // 2 x vec4f

export interface DirectionalLightConfig {
  /** World-space direction FROM light TOWARD scene (normalized internally). */
  direction: Vec3Tuple;
  color: ColorRGB;
  intensity: number;
  castShadow: boolean;
  shadowExtent: number;
  /** Depth-space bias for shadow comparison (prevents acne on shallow slopes). */
  shadowBias: number;
  /** World-space normal offset bias scaled by slope & shadow texel factor (prevents acne without Peter Panning). */
  normalBias: number;
}

export interface HemisphereLightConfig {
  skyColor: ColorRGB;
  groundColor: ColorRGB;
  intensity: number;
}

export interface PointLightConfig {
  position: Vec3Tuple;
  color: ColorRGB;
  intensity: number;
  range: number;
}

export interface TightShadowFrustumResult {
  viewMatrix: Float32Array;
  projMatrix: Float32Array;
  viewProjMatrix: Float32Array;
  frustumPlanes: Float32Array;
  left: number;
  right: number;
  bottom: number;
  top: number;
  near: number;
  far: number;
  texelWorldSize: number;
}

/**
 * Computes a tight orthographic WebGPU shadow frustum enclosing a world-space scene AABB
 * with texel-snapping stabilization so shadow depth precision is never wasted across huge empty volumes.
 */
export function computeTightShadowFrustum(
  direction: Vec3Tuple,
  aabbMin: Vec3Tuple,
  aabbMax: Vec3Tuple,
  options: {
    padding?: number;
    shadowMapSize?: number;
    outView?: Float32Array;
    outProj?: Float32Array;
    outViewProj?: Float32Array;
    outPlanes?: Float32Array;
  } = {},
): TightShadowFrustumResult {
  const viewMatrix = options.outView ?? new Float32Array(16);
  const projMatrix = options.outProj ?? new Float32Array(16);
  const viewProjMatrix = options.outViewProj ?? new Float32Array(16);
  const frustumPlanes = options.outPlanes ?? new Float32Array(24);
  const shadowMapSize = Math.max(64, options.shadowMapSize ?? 2048);
  const padding = Math.max(0, options.padding ?? 0.05);

  const minX = Math.min(aabbMin[0], aabbMax[0]);
  const minY = Math.min(aabbMin[1], aabbMax[1]);
  const minZ = Math.min(aabbMin[2], aabbMax[2]);
  const maxX = Math.max(aabbMin[0], aabbMax[0]);
  const maxY = Math.max(aabbMin[1], aabbMax[1]);
  const maxZ = Math.max(aabbMin[2], aabbMax[2]);

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const halfDiag = Math.max(0.5, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5);

  const d = normalize3(direction[0], direction[1], direction[2]);
  const dir: Vec3Tuple = d[0] === 0 && d[1] === 0 && d[2] === 0 ? [0, -1, 0] : d;
  const backDist = halfDiag * 2.0 + 2.0;
  const focus: Vec3Tuple = [cx, cy, cz];
  const eye: Vec3Tuple = [
    cx - dir[0] * backDist,
    cy - dir[1] * backDist,
    cz - dir[2] * backDist,
  ];
  const up: Vec3Tuple = Math.abs(dir[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];
  mat4LookAtRH(viewMatrix, eye, focus, up);

  let lsMinX = Infinity;
  let lsMaxX = -Infinity;
  let lsMinY = Infinity;
  let lsMaxY = -Infinity;
  let lsMinZ = Infinity;
  let lsMaxZ = -Infinity;

  const xs = [minX, maxX];
  const ys = [minY, maxY];
  const zs = [minZ, maxZ];
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        const wx = xs[ix];
        const wy = ys[iy];
        const wz = zs[iz];
        const lx = viewMatrix[0] * wx + viewMatrix[4] * wy + viewMatrix[8] * wz + viewMatrix[12];
        const ly = viewMatrix[1] * wx + viewMatrix[5] * wy + viewMatrix[9] * wz + viewMatrix[13];
        const lz = viewMatrix[2] * wx + viewMatrix[6] * wy + viewMatrix[10] * wz + viewMatrix[14];
        if (lx < lsMinX) lsMinX = lx;
        if (lx > lsMaxX) lsMaxX = lx;
        if (ly < lsMinY) lsMinY = ly;
        if (ly > lsMaxY) lsMaxY = ly;
        if (lz < lsMinZ) lsMinZ = lz;
        if (lz > lsMaxZ) lsMaxZ = lz;
      }
    }
  }

  const spanX = Math.max(lsMaxX - lsMinX, 0.25);
  const spanY = Math.max(lsMaxY - lsMinY, 0.25);
  const spanZ = Math.max(lsMaxZ - lsMinZ, 0.25);
  const padX = spanX * padding;
  const padY = spanY * padding;
  const padZ = Math.max(spanZ * padding, 0.5);

  let left = lsMinX - padX;
  let right = lsMaxX + padX;
  let bottom = lsMinY - padY;
  let top = lsMaxY + padY;

  // Texel-snap XY bounds to eliminate shadow edge shimmer when scene bounds shift subtly
  const width = right - left;
  const height = top - bottom;
  const texelX = width / shadowMapSize;
  const texelY = height / shadowMapSize;
  left = Math.floor(left / texelX) * texelX;
  right = left + width;
  bottom = Math.floor(bottom / texelY) * texelY;
  top = bottom + height;

  // In right-handed lookAt space, points in front of light eye have negative Z
  const near = Math.max(0.05, -lsMaxZ - padZ);
  const far = Math.max(near + 0.5, -lsMinZ + padZ);

  mat4OrthoWebGPU(projMatrix, left, right, bottom, top, near, far);
  mat4Multiply(viewProjMatrix, projMatrix, viewMatrix);
  extractFrustumPlanesWebGPU(frustumPlanes, viewProjMatrix);

  const texelWorldSize = Math.max(width, height) / shadowMapSize;
  return {
    viewMatrix,
    projMatrix,
    viewProjMatrix,
    frustumPlanes,
    left,
    right,
    bottom,
    top,
    near,
    far,
    texelWorldSize,
  };
}

export class LightRig {
  directional: DirectionalLightConfig = {
    direction: normalize3(-0.55, -0.85, -0.45),
    color: [1.0, 0.96, 0.90],
    intensity: 2.8,
    castShadow: true,
    shadowExtent: 58,
    shadowBias: 0.0014,
    normalBias: 0.025,
  };

  hemisphere: HemisphereLightConfig = {
    skyColor: [0.32, 0.45, 0.68],
    groundColor: [0.10, 0.09, 0.12],
    intensity: 0.95,
  };

  readonly pointLights: PointLightConfig[] = [];
  readonly pointLightsGPU = new Float32Array(MAX_POINT_LIGHTS * 8);
  readonly shadowViewMatrix = new Float32Array(16);
  readonly shadowProjMatrix = new Float32Array(16);
  readonly shadowViewProjMatrix = new Float32Array(16);
  readonly shadowFrustumPlanes = new Float32Array(24);

  /** Latest world-space shadow-map texel width (updated by `computeShadowMatrix` / `fitShadowFrustumToAABB`). */
  shadowTexelWorldSize = (58 * 2) / 2048;

  private tightBounds: { min: Vec3Tuple; max: Vec3Tuple; padding: number } | null = null;

  setDirectionalLight(partial: Partial<DirectionalLightConfig>): this {
    Object.assign(this.directional, partial);
    if (partial.direction) {
      this.directional.direction = normalize3(
        partial.direction[0],
        partial.direction[1],
        partial.direction[2],
      );
    }
    return this;
  }

  setHemisphereLight(partial: Partial<HemisphereLightConfig>): this {
    Object.assign(this.hemisphere, partial);
    return this;
  }

  /** Pins shadow frustum fitting to a tight world-space scene AABB for maximum depth precision. */
  setShadowBoundsFromAABB(min: Vec3Tuple, max: Vec3Tuple, padding = 0.05): this {
    this.tightBounds = {
      min: [min[0], min[1], min[2]],
      max: [max[0], max[1], max[2]],
      padding,
    };
    return this;
  }

  clearShadowBounds(): this {
    this.tightBounds = null;
    return this;
  }

  /** Immediately computes a tight orthographic shadow frustum enclosing `[aabbMin, aabbMax]`. */
  fitShadowFrustumToAABB(
    aabbMin: Vec3Tuple,
    aabbMax: Vec3Tuple,
    padding = 0.05,
    shadowMapSize = 2048,
  ): TightShadowFrustumResult {
    const res = computeTightShadowFrustum(this.directional.direction, aabbMin, aabbMax, {
      padding,
      shadowMapSize,
      outView: this.shadowViewMatrix,
      outProj: this.shadowProjMatrix,
      outViewProj: this.shadowViewProjMatrix,
      outPlanes: this.shadowFrustumPlanes,
    });
    this.shadowTexelWorldSize = res.texelWorldSize;
    return res;
  }

  addPointLight(light: PointLightConfig): number {
    if (this.pointLights.length >= MAX_POINT_LIGHTS) {
      throw new Error(`Exceeded maximum point lights (${MAX_POINT_LIGHTS})`);
    }
    this.pointLights.push({
      position: [...light.position],
      color: [...light.color],
      intensity: light.intensity,
      range: light.range,
    });
    return this.pointLights.length - 1;
  }

  clearPointLights(): void {
    this.pointLights.length = 0;
  }

  packPointLights(): Float32Array {
    this.pointLightsGPU.fill(0);
    const n = Math.min(this.pointLights.length, MAX_POINT_LIGHTS);
    for (let i = 0; i < n; i++) {
      const l = this.pointLights[i];
      const o = i * 8;
      this.pointLightsGPU[o] = l.position[0];
      this.pointLightsGPU[o + 1] = l.position[1];
      this.pointLightsGPU[o + 2] = l.position[2];
      this.pointLightsGPU[o + 3] = Math.max(0.1, l.range);
      this.pointLightsGPU[o + 4] = l.color[0];
      this.pointLightsGPU[o + 5] = l.color[1];
      this.pointLightsGPU[o + 6] = l.color[2];
      this.pointLightsGPU[o + 7] = l.intensity;
    }
    return this.pointLightsGPU;
  }

  computeShadowMatrix(
    focus: Vec3Tuple = [0, 0, 0],
    extent = this.directional.shadowExtent,
    shadowMapSize = 2048,
  ): Float32Array {
    if (this.tightBounds) {
      return this.fitShadowFrustumToAABB(
        this.tightBounds.min,
        this.tightBounds.max,
        this.tightBounds.padding,
        shadowMapSize,
      ).viewProjMatrix;
    }

    const d = normalize3(
      this.directional.direction[0],
      this.directional.direction[1],
      this.directional.direction[2],
    );
    const dist = extent * 1.6;
    const eye: Vec3Tuple = [
      focus[0] - d[0] * dist,
      focus[1] - d[1] * dist,
      focus[2] - d[2] * dist,
    ];
    const up: Vec3Tuple = Math.abs(d[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];
    mat4LookAtRH(this.shadowViewMatrix, eye, focus, up);
    mat4OrthoWebGPU(this.shadowProjMatrix, -extent, extent, -extent, extent, 1.0, dist * 2.8);
    mat4Multiply(this.shadowViewProjMatrix, this.shadowProjMatrix, this.shadowViewMatrix);
    extractFrustumPlanesWebGPU(this.shadowFrustumPlanes, this.shadowViewProjMatrix);
    this.shadowTexelWorldSize = (extent * 2) / Math.max(64, shadowMapSize);
    return this.shadowViewProjMatrix;
  }
}
