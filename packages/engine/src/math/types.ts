export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];
export type ColorRGB = [number, number, number];
export type ColorRGBA = [number, number, number, number];
export type BoundingSphereTuple = [number, number, number, number];

export interface Ray3 {
  origin: Vec3Tuple;
  direction: Vec3Tuple;
}

export function normalize3(x: number, y: number, z: number): Vec3Tuple {
  const len = Math.hypot(x, y, z);
  if (len > 1e-8) {
    const inv = 1 / len;
    return [x * inv, y * inv, z * inv];
  }
  return [0, 0, 0];
}

export function cross3(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function quatFromEulerYXZ(yaw: number, pitch: number, roll: number): QuatTuple {
  const sy = Math.sin(yaw * 0.5);
  const cy = Math.cos(yaw * 0.5);
  const sp = Math.sin(pitch * 0.5);
  const cp = Math.cos(pitch * 0.5);
  const sr = Math.sin(roll * 0.5);
  const cr = Math.cos(roll * 0.5);
  return [
    cy * sp * cr + sy * cp * sr,
    sy * cp * cr - cy * sp * sr,
    cy * cp * sr - sy * sp * cr,
    cy * cp * cr + sy * sp * sr,
  ];
}

export function mat4Multiply(out: Float32Array, a: Float32Array, b: Float32Array): Float32Array {
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

/** Right-handed perspective projection into WebGPU NDC Z in [0, 1]. */
export function mat4PerspectiveWebGPU(
  out: Float32Array,
  fovYRad: number,
  aspect: number,
  near: number,
  far: number,
): Float32Array {
  const f = 1.0 / Math.tan(fovYRad * 0.5);
  const invNf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / Math.max(aspect, 1e-4);
  out[5] = f;
  out[10] = far * invNf;
  out[11] = -1;
  out[14] = far * near * invNf;
  return out;
}

/**
 * Applies Blender / Bary Studio optical lens shift (`shiftX`, `shiftY` in fractions of the larger
 * sensor dimension, clamped to `[-2, 2]`) to a WebGPU column-major perspective projection matrix.
 * Enables 2-point architectural vertical perspective correction with exact frustum & ray parity.
 */
export function applyCameraLensShift(
  proj: Float32Array,
  aspect: number,
  shiftX: number,
  shiftY: number,
): Float32Array {
  const sxRaw = Number.isFinite(shiftX) ? Math.max(-2, Math.min(2, shiftX)) : 0;
  const syRaw = Number.isFinite(shiftY) ? Math.max(-2, Math.min(2, shiftY)) : 0;
  if (Math.abs(sxRaw) <= 1e-6 && Math.abs(syRaw) <= 1e-6) return proj;
  const a = Math.max(aspect, 1e-3);
  const sx = a >= 1.0 ? 2.0 * sxRaw : (2.0 * sxRaw) / a;
  const sy = a >= 1.0 ? 2.0 * syRaw * a : 2.0 * syRaw;
  proj[8] += sx;
  proj[9] += sy;
  return proj;
}

/** Right-handed orthographic projection into WebGPU NDC Z in [0, 1]. */
export function mat4OrthoWebGPU(
  out: Float32Array,
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
): Float32Array {
  const rl = right - left;
  const tb = top - bottom;
  const fn = far - near;
  out.fill(0);
  out[0] = 2 / rl;
  out[5] = 2 / tb;
  out[10] = -1 / fn;
  out[12] = -(right + left) / rl;
  out[13] = -(top + bottom) / tb;
  out[14] = -near / fn;
  out[15] = 1;
  return out;
}

export function mat4LookAtRH(
  out: Float32Array,
  eye: Vec3Tuple,
  target: Vec3Tuple,
  up: Vec3Tuple,
): Float32Array {
  const f = normalize3(target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]);
  const s = normalize3(
    f[1] * up[2] - f[2] * up[1],
    f[2] * up[0] - f[0] * up[2],
    f[0] * up[1] - f[1] * up[0],
  );
  const u = cross3(s, f);

  out[0] = s[0];
  out[1] = u[0];
  out[2] = -f[0];
  out[3] = 0;

  out[4] = s[1];
  out[5] = u[1];
  out[6] = -f[1];
  out[7] = 0;

  out[8] = s[2];
  out[9] = u[2];
  out[10] = -f[2];
  out[11] = 0;

  out[12] = -dot3(s, eye);
  out[13] = -dot3(u, eye);
  out[14] = dot3(f, eye);
  out[15] = 1;
  return out;
}

export function mat4Invert(out: Float32Array, m: Float32Array): boolean {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return false;
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return true;
}

/** Extracts 6 inward-pointing normalized frustum planes (24 floats) for WebGPU NDC [0, 1]. */
export function extractFrustumPlanesWebGPU(out: Float32Array, m: Float32Array): Float32Array {
  const setPlane = (idx: number, a: number, b: number, c: number, d: number) => {
    const len = Math.hypot(a, b, c);
    const inv = len > 1e-8 ? 1 / len : 0;
    const o = idx * 4;
    out[o] = a * inv;
    out[o + 1] = b * inv;
    out[o + 2] = c * inv;
    out[o + 3] = d * inv;
  };
  // Left: row3 + row0
  setPlane(0, m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]);
  // Right: row3 - row0
  setPlane(1, m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]);
  // Bottom: row3 + row1
  setPlane(2, m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]);
  // Top: row3 - row1
  setPlane(3, m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]);
  // Near (WebGPU z >= 0): row2
  setPlane(4, m[2], m[6], m[10], m[14]);
  // Far (WebGPU z <= w): row3 - row2
  setPlane(5, m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]);
  return out;
}
