import { computeGeometryLocalBounds, type IRNode } from '../ir/schema.js';
import {
  cross3,
  dot3,
  mat4Multiply,
  normalize3,
  type QuatTuple,
  type Vec3Tuple,
} from '../math/types.js';

export interface OBB3D {
  center: Vec3Tuple;
  /** Three unit-length orthogonal world-space axes. */
  axes: [Vec3Tuple, Vec3Tuple, Vec3Tuple];
  /** Non-negative half-extents along each local axis. */
  halfExtents: Vec3Tuple;
}

export interface WorldNodeGeometry {
  node: IRNode;
  worldMatrix: Float32Array;
  parentWorldMatrix: Float32Array;
  obb: OBB3D;
  aabbMin: Vec3Tuple;
  aabbMax: Vec3Tuple;
  corners: Vec3Tuple[];
}

export interface PenetrationContact {
  depth: number;
  /** Unit normal pointing from B toward A (translating A by +mtv * depth separates A from B). */
  normal: Vec3Tuple;
  overlapVolume: number;
}

export function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

export function mat4FromTRS(pos: Vec3Tuple, quat: QuatTuple, scale: Vec3Tuple): Float32Array {
  const len = Math.hypot(quat[0], quat[1], quat[2], quat[3]);
  const inv = len > 1e-8 ? 1 / len : 0;
  const x = len > 1e-8 ? quat[0] * inv : 0;
  const y = len > 1e-8 ? quat[1] * inv : 0;
  const z = len > 1e-8 ? quat[2] * inv : 0;
  const w = len > 1e-8 ? quat[3] * inv : 1;

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const sx = scale[0];
  const sy = scale[1];
  const sz = scale[2];

  const m = new Float32Array(16);
  m[0] = (1 - (yy + zz)) * sx;
  m[1] = (xy + wz) * sx;
  m[2] = (xz - wy) * sx;
  m[3] = 0;

  m[4] = (xy - wz) * sy;
  m[5] = (1 - (xx + zz)) * sy;
  m[6] = (yz + wx) * sy;
  m[7] = 0;

  m[8] = (xz + wy) * sz;
  m[9] = (yz - wx) * sz;
  m[10] = (1 - (xx + yy)) * sz;
  m[11] = 0;

  m[12] = pos[0];
  m[13] = pos[1];
  m[14] = pos[2];
  m[15] = 1;
  return m;
}

export function transformPointMat4(m: Float32Array, p: Vec3Tuple): Vec3Tuple {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

/**
 * Transforms a world-space displacement vector into a node's parent local space
 * by inverting the upper-left 3x3 linear transform of `parentWorldMatrix`.
 */
export function worldDeltaToLocalDelta(parentWorldMatrix: Float32Array, delta: Vec3Tuple): Vec3Tuple {
  const m00 = parentWorldMatrix[0], m01 = parentWorldMatrix[4], m02 = parentWorldMatrix[8];
  const m10 = parentWorldMatrix[1], m11 = parentWorldMatrix[5], m12 = parentWorldMatrix[9];
  const m20 = parentWorldMatrix[2], m21 = parentWorldMatrix[6], m22 = parentWorldMatrix[10];

  const c00 = m11 * m22 - m12 * m21;
  const c01 = m12 * m20 - m10 * m22;
  const c02 = m10 * m21 - m11 * m20;
  const det = m00 * c00 + m01 * c01 + m02 * c02;
  if (Math.abs(det) < 1e-10) {
    return [delta[0], delta[1], delta[2]];
  }
  const invDet = 1 / det;

  const inv00 = c00 * invDet;
  const inv01 = (m02 * m21 - m01 * m22) * invDet;
  const inv02 = (m01 * m12 - m02 * m11) * invDet;

  const inv10 = c01 * invDet;
  const inv11 = (m00 * m22 - m02 * m20) * invDet;
  const inv12 = (m02 * m10 - m00 * m12) * invDet;

  const inv20 = c02 * invDet;
  const inv21 = (m01 * m20 - m00 * m21) * invDet;
  const inv22 = (m00 * m11 - m01 * m10) * invDet;

  return [
    inv00 * delta[0] + inv01 * delta[1] + inv02 * delta[2],
    inv10 * delta[0] + inv11 * delta[1] + inv12 * delta[2],
    inv20 * delta[0] + inv21 * delta[1] + inv22 * delta[2],
  ];
}

export function isFiniteNodeTransform(node: IRNode): boolean {
  return (
    Array.isArray(node.position) &&
    node.position.length === 3 &&
    node.position.every(Number.isFinite) &&
    Array.isArray(node.rotationQuat) &&
    node.rotationQuat.length === 4 &&
    node.rotationQuat.every(Number.isFinite) &&
    Array.isArray(node.scale) &&
    node.scale.length === 3 &&
    node.scale.every(Number.isFinite)
  );
}

/**
 * Evaluates world matrices, OBBs, AABBs, and 8 corners for all valid visible geometry nodes.
 * Safely skips cyclic or non-finite nodes without throwing.
 */
export function computeWorldNodeGeometries(
  nodes: IRNode[],
  cyclicIds: Set<string>,
): Map<string, WorldNodeGeometry> {
  const byId = new Map<string, IRNode>();
  for (const n of nodes) byId.set(n.id, n);

  const worldMatCache = new Map<string, Float32Array>();
  const parentMatCache = new Map<string, Float32Array>();

  const resolveWorldMatrix = (id: string, stack: Set<string>): Float32Array | null => {
    const cached = worldMatCache.get(id);
    if (cached) return cached;
    if (cyclicIds.has(id) || stack.has(id)) return null;
    const node = byId.get(id);
    if (!node || !isFiniteNodeTransform(node)) return null;

    stack.add(id);
    let parentMat = mat4Identity();
    if (node.parentId && byId.has(node.parentId)) {
      const pm = resolveWorldMatrix(node.parentId, stack);
      if (!pm) {
        stack.delete(id);
        return null;
      }
      parentMat = pm;
    }
    stack.delete(id);

    const localMat = mat4FromTRS(node.position, node.rotationQuat, node.scale);
    const worldMat = new Float32Array(16);
    mat4Multiply(worldMat, parentMat, localMat);
    worldMatCache.set(id, worldMat);
    parentMatCache.set(id, parentMat);
    return worldMat;
  };

  const results = new Map<string, WorldNodeGeometry>();
  for (const node of nodes) {
    if (!node.visible || !node.geometry) continue;
    const wm = resolveWorldMatrix(node.id, new Set());
    if (!wm) continue;
    const pm = parentMatCache.get(node.id) ?? mat4Identity();

    const localBounds = computeGeometryLocalBounds(node.geometry);
    const lcx = (localBounds.min[0] + localBounds.max[0]) * 0.5;
    const lcy = (localBounds.min[1] + localBounds.max[1]) * 0.5;
    const lcz = (localBounds.min[2] + localBounds.max[2]) * 0.5;
    const lhx = Math.max(0, (localBounds.max[0] - localBounds.min[0]) * 0.5);
    const lhy = Math.max(0, (localBounds.max[1] - localBounds.min[1]) * 0.5);
    const lhz = Math.max(0, (localBounds.max[2] - localBounds.min[2]) * 0.5);

    const sx = Math.hypot(wm[0], wm[1], wm[2]);
    const sy = Math.hypot(wm[4], wm[5], wm[6]);
    const sz = Math.hypot(wm[8], wm[9], wm[10]);

    const ax: Vec3Tuple = sx > 1e-8 ? [wm[0] / sx, wm[1] / sx, wm[2] / sx] : [1, 0, 0];
    const ay: Vec3Tuple = sy > 1e-8 ? [wm[4] / sy, wm[5] / sy, wm[6] / sy] : [0, 1, 0];
    const az: Vec3Tuple = sz > 1e-8 ? [wm[8] / sz, wm[9] / sz, wm[10] / sz] : [0, 0, 1];

    const center = transformPointMat4(wm, [lcx, lcy, lcz]);
    const hx = lhx * sx;
    const hy = lhy * sy;
    const hz = lhz * sz;

    const corners: Vec3Tuple[] = [];
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let dx = -1; dx <= 1; dx += 2) {
      for (let dy = -1; dy <= 1; dy += 2) {
        for (let dz = -1; dz <= 1; dz += 2) {
          const px = center[0] + ax[0] * (dx * hx) + ay[0] * (dy * hy) + az[0] * (dz * hz);
          const py = center[1] + ax[1] * (dx * hx) + ay[1] * (dy * hy) + az[1] * (dz * hz);
          const pz = center[2] + ax[2] * (dx * hx) + ay[2] * (dy * hy) + az[2] * (dz * hz);
          corners.push([px, py, pz]);
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          if (pz < minZ) minZ = pz;
          if (pz > maxZ) maxZ = pz;
        }
      }
    }

    results.set(node.id, {
      node,
      worldMatrix: wm,
      parentWorldMatrix: pm,
      obb: {
        center,
        axes: [ax, ay, az],
        halfExtents: [hx, hy, hz],
      },
      aabbMin: [minX, minY, minZ],
      aabbMax: [maxX, maxY, maxZ],
      corners,
    });
  }

  return results;
}

/**
 * Exact 3D Separating Axis Theorem (SAT) OBB-vs-OBB penetration test.
 * Returns minimum translation vector (normal pointing from B toward A) and penetration depth,
 * or `null` if separated (or only touching within `tolerance`).
 */
export function testOBBPenetration(
  a: WorldNodeGeometry,
  b: WorldNodeGeometry,
  tolerance = 1e-3,
): PenetrationContact | null {
  // Fast AABB broadphase reject
  const ox = Math.min(a.aabbMax[0], b.aabbMax[0]) - Math.max(a.aabbMin[0], b.aabbMin[0]);
  if (ox <= tolerance) return null;
  const oy = Math.min(a.aabbMax[1], b.aabbMax[1]) - Math.max(a.aabbMin[1], b.aabbMin[1]);
  if (oy <= tolerance) return null;
  const oz = Math.min(a.aabbMax[2], b.aabbMax[2]) - Math.max(a.aabbMin[2], b.aabbMin[2]);
  if (oz <= tolerance) return null;

  // Exact sphere-vs-sphere when both nodes are uniformly scaled spheres
  const aIsSphere =
    a.node.geometry?.kind === 'sphere' &&
    Math.abs(a.obb.halfExtents[0] - a.obb.halfExtents[1]) < 1e-4 &&
    Math.abs(a.obb.halfExtents[1] - a.obb.halfExtents[2]) < 1e-4;
  const bIsSphere =
    b.node.geometry?.kind === 'sphere' &&
    Math.abs(b.obb.halfExtents[0] - b.obb.halfExtents[1]) < 1e-4 &&
    Math.abs(b.obb.halfExtents[1] - b.obb.halfExtents[2]) < 1e-4;

  if (aIsSphere && bIsSphere) {
    const dx = a.obb.center[0] - b.obb.center[0];
    const dy = a.obb.center[1] - b.obb.center[1];
    const dz = a.obb.center[2] - b.obb.center[2];
    const dist = Math.hypot(dx, dy, dz);
    const sumR = a.obb.halfExtents[0] + b.obb.halfExtents[0];
    const depth = sumR - dist;
    if (depth <= tolerance) return null;
    const normal: Vec3Tuple = dist > 1e-8 ? [dx / dist, dy / dist, dz / dist] : [0, 1, 0];
    return {
      depth,
      normal,
      overlapVolume: ox * oy * oz,
    };
  }

  // Exact sphere-vs-OBB test when one is a sphere
  if (aIsSphere || bIsSphere) {
    const sphere = aIsSphere ? a : b;
    const box = aIsSphere ? b : a;
    const radius = sphere.obb.halfExtents[0];
    const rel: Vec3Tuple = [
      sphere.obb.center[0] - box.obb.center[0],
      sphere.obb.center[1] - box.obb.center[1],
      sphere.obb.center[2] - box.obb.center[2],
    ];
    let closestX = box.obb.center[0];
    let closestY = box.obb.center[1];
    let closestZ = box.obb.center[2];
    const clampedCoords: [number, number, number] = [0, 0, 0];
    const rawCoords: [number, number, number] = [0, 0, 0];

    for (let i = 0; i < 3; i++) {
      const axis = box.obb.axes[i];
      const ext = box.obb.halfExtents[i];
      const proj = dot3(rel, axis);
      rawCoords[i] = proj;
      const clamped = Math.max(-ext, Math.min(ext, proj));
      clampedCoords[i] = clamped;
      closestX += axis[0] * clamped;
      closestY += axis[1] * clamped;
      closestZ += axis[2] * clamped;
    }

    const dx = sphere.obb.center[0] - closestX;
    const dy = sphere.obb.center[1] - closestY;
    const dz = sphere.obb.center[2] - closestZ;
    const dist = Math.hypot(dx, dy, dz);

    let depth: number;
    let normalFromBoxToSphere: Vec3Tuple;
    if (dist > 1e-7) {
      depth = radius - dist;
      if (depth <= tolerance) return null;
      normalFromBoxToSphere = [dx / dist, dy / dist, dz / dist];
    } else {
      // Sphere center is inside the box: push out along shallowest box axis
      let minPen = Infinity;
      let bestAxis = 1;
      let bestSign = 1;
      for (let i = 0; i < 3; i++) {
        const pen = box.obb.halfExtents[i] - Math.abs(rawCoords[i]) + radius;
        if (pen < minPen) {
          minPen = pen;
          bestAxis = i;
          bestSign = rawCoords[i] >= 0 ? 1 : -1;
        }
      }
      depth = minPen;
      const ax = box.obb.axes[bestAxis];
      normalFromBoxToSphere = [ax[0] * bestSign, ax[1] * bestSign, ax[2] * bestSign];
    }

    const normal: Vec3Tuple = aIsSphere
      ? normalFromBoxToSphere
      : [-normalFromBoxToSphere[0], -normalFromBoxToSphere[1], -normalFromBoxToSphere[2]];

    return {
      depth,
      normal,
      overlapVolume: ox * oy * oz,
    };
  }

  // Full 15-axis SAT for OBB vs OBB
  const diff: Vec3Tuple = [
    a.obb.center[0] - b.obb.center[0],
    a.obb.center[1] - b.obb.center[1],
    a.obb.center[2] - b.obb.center[2],
  ];

  const axes: Vec3Tuple[] = [
    a.obb.axes[0],
    a.obb.axes[1],
    a.obb.axes[2],
    b.obb.axes[0],
    b.obb.axes[1],
    b.obb.axes[2],
  ];

  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const c = cross3(a.obb.axes[i], b.obb.axes[j]);
      const len = Math.hypot(c[0], c[1], c[2]);
      if (len > 1e-5) {
        axes.push([c[0] / len, c[1] / len, c[2] / len]);
      }
    }
  }

  let minOverlap = Infinity;
  let bestAxis: Vec3Tuple = [0, 1, 0];

  for (const rawAxis of axes) {
    const axis = normalize3(rawAxis[0], rawAxis[1], rawAxis[2]);
    if (axis[0] === 0 && axis[1] === 0 && axis[2] === 0) continue;

    const ra =
      Math.abs(dot3(a.obb.axes[0], axis)) * a.obb.halfExtents[0] +
      Math.abs(dot3(a.obb.axes[1], axis)) * a.obb.halfExtents[1] +
      Math.abs(dot3(a.obb.axes[2], axis)) * a.obb.halfExtents[2];
    const rb =
      Math.abs(dot3(b.obb.axes[0], axis)) * b.obb.halfExtents[0] +
      Math.abs(dot3(b.obb.axes[1], axis)) * b.obb.halfExtents[1] +
      Math.abs(dot3(b.obb.axes[2], axis)) * b.obb.halfExtents[2];

    const centerProj = dot3(diff, axis);
    const overlap = ra + rb - Math.abs(centerProj);
    if (overlap <= tolerance) {
      return null;
    }

    // Prefer face axes over edge-cross axes on ties (1e-5 bias)
    if (overlap < minOverlap - 1e-6) {
      minOverlap = overlap;
      const sign = centerProj >= 0 ? 1 : -1;
      bestAxis = [axis[0] * sign, axis[1] * sign, axis[2] * sign];
    }
  }

  if (!Number.isFinite(minOverlap) || minOverlap <= tolerance) {
    return null;
  }

  return {
    depth: minOverlap,
    normal: bestAxis,
    overlapVolume: ox * oy * oz,
  };
}
