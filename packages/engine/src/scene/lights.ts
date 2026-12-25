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

export interface DirectionalLightConfig {
  /** World-space direction FROM light TOWARD scene (normalized internally). */
  direction: Vec3Tuple;
  color: ColorRGB;
  intensity: number;
  castShadow: boolean;
  shadowExtent: number;
  shadowBias: number;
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

export class LightRig {
  directional: DirectionalLightConfig = {
    direction: normalize3(-0.55, -0.85, -0.45),
    color: [1.0, 0.96, 0.90],
    intensity: 2.8,
    castShadow: true,
    shadowExtent: 58,
    shadowBias: 0.0018,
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

  computeShadowMatrix(focus: Vec3Tuple = [0, 0, 0], extent = this.directional.shadowExtent): Float32Array {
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
    return this.shadowViewProjMatrix;
  }
}
