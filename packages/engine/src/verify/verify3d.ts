import type { IRPatchOp } from '../ir/bridge.js';
import { irLightEffectiveRadiometricIntensity, type BarySceneIR, type IRCamera, type IRNode } from '../ir/schema.js';
import {
  applyCameraLensShift,
  dot3,
  extractFrustumPlanesWebGPU,
  mat4LookAtRH,
  mat4Multiply,
  mat4OrthoWebGPU,
  mat4PerspectiveWebGPU,
  normalize3,
  type Vec3Tuple,
} from '../math/types.js';
import { computeNishitaSunLight } from '../scene/lights.js';
import {
  computeWorldNodeGeometries,
  isFiniteNodeTransform,
  testOBBPenetration,
  worldDeltaToLocalDelta,
  type WorldNodeGeometry,
} from './math3d.js';

export type VerifyIssueCode =
  | 'HIERARCHY_CYCLE'
  | 'DANGLING_PARENT'
  | 'DANGLING_MATERIAL'
  | 'DANGLING_TEXTURE'
  | 'DANGLING_ANIMATION_NODE'
  | 'NON_FINITE'
  | 'DEGENERATE_TRANSFORM'
  | 'UNNORMALIZED_QUATERNION'
  | 'NEGATIVE_DETERMINANT'
  | 'PENETRATION'
  | 'FLOATING'
  | 'OUT_OF_FRUSTUM'
  | 'NEAR_PLANE_CLIP'
  | 'DARK_SCENE'
  | 'OVEREXPOSED_SCENE'
  | 'NO_ACTIVE_CAMERA';

export type VerifySeverity = 'error' | 'warning';

export interface VerifyIssue {
  code: VerifyIssueCode;
  severity: VerifySeverity;
  message: string;
  nodeIds: string[];
  metrics?: Record<string, number>;
  suggestedOps?: IRPatchOp[];
}

export interface VerifyOptions {
  /** Solid penetration tolerance in meters (default: 1e-3). */
  penetrationTolerance?: number;
  /** Maximum gap above a support surface before flagging FLOATING (default: 0.02). */
  floatingTolerance?: number;
  /** Minimum effective luminance before flagging DARK_SCENE (default: 0.15). */
  minLuminance?: number;
  /** Maximum effective luminance before flagging OVEREXPOSED_SCENE (default: 25.0). */
  maxLuminance?: number;
  /** Camera aspect ratio for frustum checks (default: 16 / 9). */
  aspect?: number;
  /** Whether to check structural/floor nodes against camera frustum (default: false). */
  checkStructuralFrustum?: boolean;
}

export interface VerifyStats {
  nodeCount: number;
  visibleGeometryNodes: number;
  materialCount: number;
  lightCount: number;
  cameraCount: number;
  errorCount: number;
  warningCount: number;
  penetrationPairs: number;
  floatingNodes: number;
  outOfFrustumNodes: number;
  sceneBoundsMin: Vec3Tuple;
  sceneBoundsMax: Vec3Tuple;
  effectiveLuminance: number;
}

export interface VerifyReport {
  passed: boolean;
  score: number;
  issues: VerifyIssue[];
  stats: VerifyStats;
  suggestedPatches: IRPatchOp[];
}

const STRUCTURAL_TAGS = new Set(['floor', 'ground', 'wall', 'ceiling', 'structural', 'backdrop']);
const AERIAL_TAGS = new Set(['floating', 'aerial', 'flying', 'sky', 'ceiling']);

export function isStructuralNode(node: IRNode): boolean {
  if (node.tags?.some((t) => STRUCTURAL_TAGS.has(t.toLowerCase()))) return true;
  if (node.geometry?.kind === 'plane' && node.physics?.bodyType === 'static') return true;
  return false;
}

export function isFloorNode(node: IRNode): boolean {
  if (node.tags?.some((t) => t.toLowerCase() === 'floor' || t.toLowerCase() === 'ground')) return true;
  if (node.geometry?.kind === 'plane' && node.physics?.bodyType === 'static') return true;
  return false;
}

function isStaticOrStructural(node: IRNode): boolean {
  return isStructuralNode(node) || node.physics?.bodyType === 'static';
}

function shouldBeGrounded(node: IRNode): boolean {
  if (isStructuralNode(node)) return false;
  if (node.tags?.some((t) => AERIAL_TAGS.has(t.toLowerCase()))) return false;
  if (node.grounded === true) return true;
  if (node.grounded === false) return false;
  return node.physics?.bodyType === 'dynamic';
}

function isAncestorOf(
  possibleAncestorId: string,
  nodeId: string,
  parentMap: Map<string, string | null>,
): boolean {
  let curr = parentMap.get(nodeId) ?? null;
  let guard = 0;
  while (curr !== null && guard < 1024) {
    if (curr === possibleAncestorId) return true;
    curr = parentMap.get(curr) ?? null;
    guard++;
  }
  return false;
}

function roundMetric(n: number): number {
  return Math.round(n * 1e5) / 1e5;
}

function roundPos(v: Vec3Tuple): Vec3Tuple {
  return [
    Math.round(v[0] * 1e6) / 1e6,
    Math.round(v[1] * 1e6) / 1e6,
    Math.round(v[2] * 1e6) / 1e6,
  ];
}

function detectHierarchyCycles(nodes: IRNode[]): {
  cyclicIds: Set<string>;
  cycles: string[][];
} {
  const parentMap = new Map<string, string | null>();
  for (const n of nodes) parentMap.set(n.id, n.parentId ?? null);

  const state = new Map<string, 1 | 2>();
  const cyclicIds = new Set<string>();
  const cycles: string[][] = [];
  const seenKeys = new Set<string>();

  for (const n of nodes) {
    if (state.get(n.id) === 2) continue;
    const chain: string[] = [];
    let curr: string | null = n.id;
    while (curr !== null && parentMap.has(curr)) {
      const s = state.get(curr);
      if (s === 1) {
        const idx = chain.indexOf(curr);
        const cycle = chain.slice(idx);
        const key = [...cycle].sort().join('|');
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          cycles.push(cycle);
        }
        for (const cid of cycle) cyclicIds.add(cid);
        break;
      }
      if (s === 2) break;
      state.set(curr, 1);
      chain.push(curr);
      curr = parentMap.get(curr) ?? null;
    }
    for (const id of chain) state.set(id, 2);
  }
  return { cyclicIds, cycles };
}

function checkCameraFraming(
  cam: IRCamera,
  geoms: WorldNodeGeometry[],
  aspect: number,
  checkStructural: boolean,
  issues: VerifyIssue[],
): number {
  const isOrtho = cam.projection === 'orthographic';
  const orthoHalfH = cam.orthoHalfHeight ?? 5;
  const validCam =
    cam.position.every(Number.isFinite) &&
    cam.target.every(Number.isFinite) &&
    cam.up.every(Number.isFinite) &&
    (isOrtho
      ? Number.isFinite(orthoHalfH) && orthoHalfH > 0
      : Number.isFinite(cam.fovDeg) && cam.fovDeg > 0 && cam.fovDeg < 180) &&
    Number.isFinite(cam.near) &&
    cam.near > 0 &&
    Number.isFinite(cam.far) &&
    cam.far > cam.near;

  if (!validCam) {
    issues.push({
      code: 'NON_FINITE',
      severity: 'error',
      message: `Active camera "${cam.id}" has non-finite or invalid projection parameters.`,
      nodeIds: [cam.id],
    });
    return 0;
  }

  const view = new Float32Array(16);
  const proj = new Float32Array(16);
  const vp = new Float32Array(16);
  const planes = new Float32Array(24);
  mat4LookAtRH(view, cam.position, cam.target, cam.up);
  const shiftX = Number.isFinite(cam.shiftX) ? Math.max(-2, Math.min(2, cam.shiftX!)) : 0;
  const shiftY = Number.isFinite(cam.shiftY) ? Math.max(-2, Math.min(2, cam.shiftY!)) : 0;
  if (isOrtho) {
    const safeAspect = Math.max(aspect, 1e-4);
    const halfW = orthoHalfH * safeAspect;
    mat4OrthoWebGPU(proj, -halfW, halfW, -orthoHalfH, orthoHalfH, cam.near, cam.far);
    if (Math.abs(shiftX) > 1e-6 || Math.abs(shiftY) > 1e-6) {
      proj[12] -= safeAspect >= 1 ? 2 * shiftX : (2 * shiftX) / safeAspect;
      proj[13] -= safeAspect >= 1 ? 2 * shiftY * safeAspect : 2 * shiftY;
    }
  } else {
    mat4PerspectiveWebGPU(proj, (cam.fovDeg * Math.PI) / 180, aspect, cam.near, cam.far);
    if (Math.abs(shiftX) > 1e-6 || Math.abs(shiftY) > 1e-6) {
      applyCameraLensShift(proj, aspect, shiftX, shiftY);
    }
  }
  mat4Multiply(vp, proj, view);
  extractFrustumPlanesWebGPU(planes, vp);

  const forward = normalize3(
    cam.target[0] - cam.position[0],
    cam.target[1] - cam.position[1],
    cam.target[2] - cam.position[2],
  );

  let outCount = 0;

  for (const g of geoms) {
    if (!checkStructural && isStructuralNode(g.node)) continue;

    // Test all 8 corners against 6 inward frustum planes
    let completelyOutside = false;
    let outsidePlaneIdx = -1;
    for (let p = 0; p < 6; p++) {
      const o = p * 4;
      const a = planes[o], b = planes[o + 1], c = planes[o + 2], d = planes[o + 3];
      let insideAny = false;
      for (const corner of g.corners) {
        if (a * corner[0] + b * corner[1] + c * corner[2] + d >= -1e-4) {
          insideAny = true;
          break;
        }
      }
      if (!insideAny) {
        completelyOutside = true;
        outsidePlaneIdx = p;
        break;
      }
    }

    if (completelyOutside) {
      outCount++;
      issues.push({
        code: 'OUT_OF_FRUSTUM',
        severity: 'error',
        message: `Node "${g.node.id}" (${g.node.name}) lies completely outside active camera "${cam.id}" frustum.`,
        nodeIds: [g.node.id],
        metrics: { frustumPlane: outsidePlaneIdx },
      });
      continue;
    }

    // Check near-plane clipping: corners straddle the near plane while intersecting the view corridor
    let minCamDepth = Infinity;
    let maxCamDepth = -Infinity;
    for (const corner of g.corners) {
      const depth = dot3(
        [corner[0] - cam.position[0], corner[1] - cam.position[1], corner[2] - cam.position[2]],
        forward,
      );
      if (depth < minCamDepth) minCamDepth = depth;
      if (depth > maxCamDepth) maxCamDepth = depth;
    }

    if (minCamDepth < cam.near - 1e-4 && maxCamDepth > cam.near + 1e-4) {
      issues.push({
        code: 'NEAR_PLANE_CLIP',
        severity: 'error',
        message: `Node "${g.node.id}" (${g.node.name}) clips through active camera "${cam.id}" near plane (near=${cam.near}).`,
        nodeIds: [g.node.id],
        metrics: {
          minCamDepth: roundMetric(minCamDepth),
          maxCamDepth: roundMetric(maxCamDepth),
          cameraNear: cam.near,
        },
      });
    }
  }

  return outCount;
}

/**
 * Pure deterministic geometric, physical-grounding, hierarchy, camera-frustum,
 * and lighting/exposure audit engine for `BarySceneIR` (`bary.scene.v1`).
 */
export function verifySceneIR(ir: BarySceneIR, options: VerifyOptions = {}): VerifyReport {
  const penetrationTol = options.penetrationTolerance ?? 1e-3;
  const floatingTol = options.floatingTolerance ?? 0.02;
  const minLuminance = options.minLuminance ?? 0.15;
  const maxLuminance = options.maxLuminance ?? 25.0;
  const aspect = options.aspect ?? 16 / 9;
  const checkStructuralFrustum = options.checkStructuralFrustum ?? false;

  const issues: VerifyIssue[] = [];
  const suggestedPatches: IRPatchOp[] = [];

  const nodes = Array.isArray(ir.nodes) ? ir.nodes : [];
  const materials = Array.isArray(ir.materials) ? ir.materials : [];
  const textures = Array.isArray(ir.textures) ? ir.textures : [];
  const animations = Array.isArray(ir.animations) ? ir.animations : [];
  const lights = Array.isArray(ir.lights) ? ir.lights : [];
  const cameras = Array.isArray(ir.cameras) ? ir.cameras : [];

  const nodeIds = new Set(nodes.map((n) => n.id));
  const materialIds = new Set(materials.map((m) => m.id));
  const textureIds = new Set(textures.map((t) => t.id));
  const parentMap = new Map<string, string | null>();
  for (const n of nodes) parentMap.set(n.id, n.parentId ?? null);

  // 1. Hierarchy cycles & dangling references
  const { cyclicIds, cycles } = detectHierarchyCycles(nodes);
  for (const cycle of cycles) {
    const breakNodeId = cycle[cycle.length - 1];
    const patch: IRPatchOp = { op: 'replace', path: `/nodes/${breakNodeId}/parentId`, value: null };
    issues.push({
      code: 'HIERARCHY_CYCLE',
      severity: 'error',
      message: `Hierarchy cycle detected involving nodes: ${cycle.join(' -> ')}.`,
      nodeIds: cycle,
      suggestedOps: [patch],
    });
    suggestedPatches.push(patch);
  }

  for (const node of nodes) {
    if (node.parentId !== null && node.parentId !== undefined && !nodeIds.has(node.parentId)) {
      const patch: IRPatchOp = { op: 'replace', path: `/nodes/${node.id}/parentId`, value: null };
      issues.push({
        code: 'DANGLING_PARENT',
        severity: 'error',
        message: `Node "${node.id}" references missing parent "${node.parentId}".`,
        nodeIds: [node.id],
        suggestedOps: [patch],
      });
      suggestedPatches.push(patch);
    }
    if (node.materialId && !materialIds.has(node.materialId)) {
      const fallbackMat = materials[0]?.id ?? null;
      const patch: IRPatchOp = { op: 'replace', path: `/nodes/${node.id}/materialId`, value: fallbackMat };
      issues.push({
        code: 'DANGLING_MATERIAL',
        severity: 'error',
        message: `Node "${node.id}" references missing material "${node.materialId}".`,
        nodeIds: [node.id],
        suggestedOps: [patch],
      });
      suggestedPatches.push(patch);
    }
  }

  // 1b. Dangling material texture references & orphan animation channel targets
  const texSlots = [
    'albedoTextureId',
    'normalTextureId',
    'metallicRoughnessTextureId',
    'emissiveTextureId',
    'anisotropyTextureId',
  ] as const;
  for (const mat of materials) {
    for (const slot of texSlots) {
      const ref = mat[slot];
      if (ref && !textureIds.has(ref)) {
        const patch: IRPatchOp = { op: 'remove', path: `/materials/${mat.id}/${slot}` };
        issues.push({
          code: 'DANGLING_TEXTURE',
          severity: 'error',
          message: `Material "${mat.id}" references missing texture "${ref}" in ${slot}.`,
          nodeIds: [mat.id],
          suggestedOps: [patch],
        });
        suggestedPatches.push(patch);
      }
    }
  }

  for (const clip of animations) {
    if (!Array.isArray(clip.channels)) continue;
    for (const ch of clip.channels) {
      if (ch.nodeId && !nodeIds.has(ch.nodeId)) {
        issues.push({
          code: 'DANGLING_ANIMATION_NODE',
          severity: 'warning',
          message: `Animation "${clip.id}" channel targets missing node "${ch.nodeId}".`,
          nodeIds: [ch.nodeId],
        });
      }
    }
  }

  // 2. Non-finite values, degenerate transforms, unnormalized quaternions, negative determinant
  if (
    !ir.environment ||
    !Array.isArray(ir.environment.background) ||
    !ir.environment.background.every(Number.isFinite) ||
    !Number.isFinite(ir.environment.ambientIntensity) ||
    !Number.isFinite(ir.environment.exposure)
  ) {
    issues.push({
      code: 'NON_FINITE',
      severity: 'error',
      message: 'Environment contains non-finite background, ambientIntensity, or exposure values.',
      nodeIds: [],
    });
  }

  for (const node of nodes) {
    if (!isFiniteNodeTransform(node)) {
      const ops: IRPatchOp[] = [];
      if (!node.position?.every(Number.isFinite)) {
        ops.push({ op: 'replace', path: `/nodes/${node.id}/position`, value: [0, 0, 0] });
      }
      if (!node.rotationQuat?.every(Number.isFinite)) {
        ops.push({ op: 'replace', path: `/nodes/${node.id}/rotationQuat`, value: [0, 0, 0, 1] });
      }
      if (!node.scale?.every(Number.isFinite)) {
        ops.push({ op: 'replace', path: `/nodes/${node.id}/scale`, value: [1, 1, 1] });
      }
      issues.push({
        code: 'NON_FINITE',
        severity: 'error',
        message: `Node "${node.id}" (${node.name}) has NaN or infinite transform values.`,
        nodeIds: [node.id],
        suggestedOps: ops,
      });
      suggestedPatches.push(...ops);
      continue;
    }

    const q = node.rotationQuat;
    const qLen = Math.hypot(q[0], q[1], q[2], q[3]);
    if (qLen < 1e-6) {
      const patch: IRPatchOp = {
        op: 'replace',
        path: `/nodes/${node.id}/rotationQuat`,
        value: [0, 0, 0, 1],
      };
      issues.push({
        code: 'DEGENERATE_TRANSFORM',
        severity: 'error',
        message: `Node "${node.id}" has a zero-length quaternion.`,
        nodeIds: [node.id],
        metrics: { quatNorm: roundMetric(qLen) },
        suggestedOps: [patch],
      });
      suggestedPatches.push(patch);
    } else if (Math.abs(qLen - 1) > 1e-3) {
      const normalized: [number, number, number, number] = [
        Math.round((q[0] / qLen) * 1e6) / 1e6,
        Math.round((q[1] / qLen) * 1e6) / 1e6,
        Math.round((q[2] / qLen) * 1e6) / 1e6,
        Math.round((q[3] / qLen) * 1e6) / 1e6,
      ];
      const patch: IRPatchOp = {
        op: 'replace',
        path: `/nodes/${node.id}/rotationQuat`,
        value: normalized,
      };
      issues.push({
        code: 'UNNORMALIZED_QUATERNION',
        severity: Math.abs(qLen - 1) > 1e-2 ? 'error' : 'warning',
        message: `Node "${node.id}" has unnormalized quaternion (norm=${qLen.toFixed(4)}).`,
        nodeIds: [node.id],
        metrics: { quatNorm: roundMetric(qLen) },
        suggestedOps: [patch],
      });
      suggestedPatches.push(patch);
    }

    const s = node.scale;
    if (Math.abs(s[0]) < 1e-6 || Math.abs(s[1]) < 1e-6 || Math.abs(s[2]) < 1e-6) {
      const fixedScale: Vec3Tuple = [
        Math.abs(s[0]) < 1e-6 ? 1 : s[0],
        Math.abs(s[1]) < 1e-6 ? 1 : s[1],
        Math.abs(s[2]) < 1e-6 ? 1 : s[2],
      ];
      const patch: IRPatchOp = {
        op: 'replace',
        path: `/nodes/${node.id}/scale`,
        value: fixedScale,
      };
      issues.push({
        code: 'DEGENERATE_TRANSFORM',
        severity: 'error',
        message: `Node "${node.id}" has zero scale component [${s.join(', ')}].`,
        nodeIds: [node.id],
        suggestedOps: [patch],
      });
      suggestedPatches.push(patch);
    } else if (s[0] * s[1] * s[2] < 0) {
      const patch: IRPatchOp = {
        op: 'replace',
        path: `/nodes/${node.id}/scale`,
        value: [Math.abs(s[0]), Math.abs(s[1]), Math.abs(s[2])],
      };
      issues.push({
        code: 'NEGATIVE_DETERMINANT',
        severity: 'warning',
        message: `Node "${node.id}" has negative scale determinant (inverted face winding).`,
        nodeIds: [node.id],
        metrics: { determinant: roundMetric(s[0] * s[1] * s[2]) },
        suggestedOps: [patch],
      });
      suggestedPatches.push(patch);
    }
  }

  // 3. Compute world OBBs/AABBs for visible geometry nodes
  const worldGeoms = computeWorldNodeGeometries(nodes, cyclicIds);
  const geomList = Array.from(worldGeoms.values()).sort((a, b) => a.node.id.localeCompare(b.node.id));

  let sceneMinX = Infinity, sceneMinY = Infinity, sceneMinZ = Infinity;
  let sceneMaxX = -Infinity, sceneMaxY = -Infinity, sceneMaxZ = -Infinity;
  for (const g of geomList) {
    if (g.aabbMin[0] < sceneMinX) sceneMinX = g.aabbMin[0];
    if (g.aabbMin[1] < sceneMinY) sceneMinY = g.aabbMin[1];
    if (g.aabbMin[2] < sceneMinZ) sceneMinZ = g.aabbMin[2];
    if (g.aabbMax[0] > sceneMaxX) sceneMaxX = g.aabbMax[0];
    if (g.aabbMax[1] > sceneMaxY) sceneMaxY = g.aabbMax[1];
    if (g.aabbMax[2] > sceneMaxZ) sceneMaxZ = g.aabbMax[2];
  }
  const sceneBoundsMin: Vec3Tuple = Number.isFinite(sceneMinX)
    ? [roundMetric(sceneMinX), roundMetric(sceneMinY), roundMetric(sceneMinZ)]
    : [0, 0, 0];
  const sceneBoundsMax: Vec3Tuple = Number.isFinite(sceneMaxX)
    ? [roundMetric(sceneMaxX), roundMetric(sceneMaxY), roundMetric(sceneMaxZ)]
    : [0, 0, 0];

  // 4. Penetration / Interpenetration detection (SAT OBB-vs-OBB)
  let penetrationPairs = 0;
  for (let i = 0; i < geomList.length; i++) {
    for (let j = i + 1; j < geomList.length; j++) {
      const a = geomList[i];
      const b = geomList[j];

      // Skip parent/ancestor pairs
      if (isAncestorOf(a.node.id, b.node.id, parentMap) || isAncestorOf(b.node.id, a.node.id, parentMap)) {
        continue;
      }

      const contact = testOBBPenetration(a, b, penetrationTol);
      if (!contact) continue;

      penetrationPairs++;
      // Choose which node to move: prefer moving non-static/non-structural node
      const aStatic = isStaticOrStructural(a.node);
      const bStatic = isStaticOrStructural(b.node);
      let moveTarget = a;
      let moveNormal: Vec3Tuple = contact.normal; // points from B to A
      if (aStatic && !bStatic) {
        moveTarget = b;
        moveNormal = [-contact.normal[0], -contact.normal[1], -contact.normal[2]];
      }

      // If penetrating a floor from above, push straight up onto floor surface
      const other = moveTarget === a ? b : a;
      let worldShift: Vec3Tuple;
      if (isFloorNode(other.node) && moveTarget.obb.center[1] >= other.obb.center[1]) {
        const lift = other.aabbMax[1] - moveTarget.aabbMin[1];
        worldShift = [0, Math.max(contact.depth, lift), 0];
      } else {
        const sep = contact.depth + 0.0005;
        worldShift = [moveNormal[0] * sep, moveNormal[1] * sep, moveNormal[2] * sep];
      }

      const localShift = worldDeltaToLocalDelta(moveTarget.parentWorldMatrix, worldShift);
      const nextPos = roundPos([
        moveTarget.node.position[0] + localShift[0],
        moveTarget.node.position[1] + localShift[1],
        moveTarget.node.position[2] + localShift[2],
      ]);

      const patch: IRPatchOp = {
        op: 'replace',
        path: `/nodes/${moveTarget.node.id}/position`,
        value: nextPos,
      };

      issues.push({
        code: 'PENETRATION',
        severity: 'error',
        message: `Nodes "${a.node.id}" (${a.node.name}) and "${b.node.id}" (${b.node.name}) interpenetrate by ${contact.depth.toFixed(4)}m.`,
        nodeIds: [a.node.id, b.node.id],
        metrics: {
          depth: roundMetric(contact.depth),
          overlapVolume: roundMetric(contact.overlapVolume),
          mtvX: roundMetric(moveNormal[0]),
          mtvY: roundMetric(moveNormal[1]),
          mtvZ: roundMetric(moveNormal[2]),
        },
        suggestedOps: [patch],
      });
      suggestedPatches.push(patch);
    }
  }

  // 5. Floating / Ungrounded object detection
  const floorNodes = geomList.filter((g) => isFloorNode(g.node));
  const fallbackFloorTop =
    floorNodes.length > 0 ? Math.max(...floorNodes.map((f) => f.aabbMax[1])) : null;

  let floatingNodes = 0;
  for (const g of geomList) {
    if (!shouldBeGrounded(g.node)) continue;

    let bestSupportY = -Infinity;
    let supportId: string | null = null;

    for (const candidate of geomList) {
      if (candidate.node.id === g.node.id) continue;
      if (isAncestorOf(g.node.id, candidate.node.id, parentMap)) continue;
      // Check XZ footprint overlap
      const overlapX = Math.min(g.aabbMax[0], candidate.aabbMax[0]) - Math.max(g.aabbMin[0], candidate.aabbMin[0]);
      const overlapZ = Math.min(g.aabbMax[2], candidate.aabbMax[2]) - Math.max(g.aabbMin[2], candidate.aabbMin[2]);
      if (overlapX <= 1e-4 || overlapZ <= 1e-4) continue;

      // Candidate top surface must lie at or below node's bottom (within penetration tolerance)
      if (candidate.aabbMax[1] <= g.aabbMin[1] + penetrationTol) {
        if (candidate.aabbMax[1] > bestSupportY) {
          bestSupportY = candidate.aabbMax[1];
          supportId = candidate.node.id;
        }
      }
    }

    if (bestSupportY === -Infinity && fallbackFloorTop !== null && fallbackFloorTop <= g.aabbMin[1] + penetrationTol) {
      bestSupportY = fallbackFloorTop;
      supportId = floorNodes[0]?.node.id ?? null;
    }

    if (bestSupportY > -Infinity) {
      const gap = g.aabbMin[1] - bestSupportY;
      if (gap > floatingTol) {
        floatingNodes++;
        const localShift = worldDeltaToLocalDelta(g.parentWorldMatrix, [0, -gap, 0]);
        const nextPos = roundPos([
          g.node.position[0] + localShift[0],
          g.node.position[1] + localShift[1],
          g.node.position[2] + localShift[2],
        ]);
        const patch: IRPatchOp = {
          op: 'replace',
          path: `/nodes/${g.node.id}/position`,
          value: nextPos,
        };
        issues.push({
          code: 'FLOATING',
          severity: 'error',
          message: `Grounded node "${g.node.id}" (${g.node.name}) floats ${gap.toFixed(4)}m above support${supportId ? ` "${supportId}"` : ''}.`,
          nodeIds: supportId ? [g.node.id, supportId] : [g.node.id],
          metrics: {
            gap: roundMetric(gap),
            supportY: roundMetric(bestSupportY),
            nodeMinY: roundMetric(g.aabbMin[1]),
          },
          suggestedOps: [patch],
        });
        suggestedPatches.push(patch);
      }
    }
  }

  // 6. Camera framing & near-plane clipping
  let outOfFrustumNodes = 0;
  const activeCamera = cameras.find((c) => c.active) ?? cameras[0] ?? null;
  if (!activeCamera) {
    issues.push({
      code: 'NO_ACTIVE_CAMERA',
      severity: 'error',
      message: 'Scene defines no cameras.',
      nodeIds: [],
    });
  } else {
    outOfFrustumNodes = checkCameraFraming(activeCamera, geomList, aspect, checkStructuralFrustum, issues);
  }

  // 7. Lighting & exposure sanity
  let activeLightContribution = 0;
  let activeLightsCount = 0;
  for (const l of lights) {
    if (!Number.isFinite(l.intensity) || !Array.isArray(l.color) || !l.color.every(Number.isFinite)) {
      issues.push({
        code: 'NON_FINITE',
        severity: 'error',
        message: `Light "${l.id}" contains non-finite intensity or color values.`,
        nodeIds: [l.id],
      });
      continue;
    }
    const effIntensity = irLightEffectiveRadiometricIntensity(l);
    if (effIntensity > 0) {
      const luma = 0.2126 * l.color[0] + 0.7152 * l.color[1] + 0.0722 * l.color[2];
      if (luma > 0) {
        activeLightsCount++;
        const weight = l.kind === 'directional' ? 1.0 : 0.35;
        activeLightContribution += effIntensity * luma * weight;
      }
    }
  }

  const ambient = Number.isFinite(ir.environment?.ambientIntensity) ? ir.environment.ambientIntensity : 0;
  const exposure = Number.isFinite(ir.environment?.exposure) ? ir.environment.exposure : 0;
  // Physical Nishita sky auto-injects a shadow-casting directional sun in both native bary & bary-web
  const hasNishitaAutoSun =
    activeLightsCount === 0 &&
    (ir.environment?.hdriPreset === 'nishita_physical' ||
      ir.environment?.sunElevationDeg !== undefined ||
      ir.environment?.sunAzimuthDeg !== undefined);
  if (hasNishitaAutoSun) {
    const sun = computeNishitaSunLight(
      ir.environment.sunElevationDeg ?? 32,
      ir.environment.sunAzimuthDeg ?? 38,
      { ambientIntensity: ambient },
    );
    if (sun.intensity > 0) {
      const luma = 0.2126 * sun.color[0] + 0.7152 * sun.color[1] + 0.0722 * sun.color[2];
      if (luma > 0) {
        activeLightsCount++;
        activeLightContribution += sun.intensity * luma;
      }
    }
  }
  // Physical HDRI domes (studio softbox, night city glow, or explicit .hdr/.exr IBL map) illuminate the scene directly
  const preset = typeof ir.environment?.hdriPreset === 'string' ? ir.environment.hdriPreset.trim() : '';
  const hasPhysicalHdriDome =
    ambient >= 0.15 &&
    (preset === 'studio_softbox_dome' ||
      preset === 'night_city_glow' ||
      /\.(hdr|exr)(\?|$)/i.test(preset) ||
      /^https?:\/\//i.test(preset) ||
      /^data:/i.test(preset));
  if (activeLightsCount === 0 && hasPhysicalHdriDome) {
    activeLightsCount++;
    activeLightContribution += ambient * 1.4;
  }

  const effectiveLuminance = Math.max(0, (activeLightContribution + ambient) * Math.max(0, exposure));

  if (activeLightsCount === 0 || exposure <= 0 || effectiveLuminance < minLuminance) {
    issues.push({
      code: 'DARK_SCENE',
      severity: 'error',
      message:
        activeLightsCount === 0
          ? 'Scene has zero active lights; meshes will appear dark or unlit.'
          : `Scene is underexposed (effectiveLuminance=${effectiveLuminance.toFixed(3)}, exposure=${exposure}).`,
      nodeIds: [],
      metrics: {
        activeLights: activeLightsCount,
        effectiveLuminance: roundMetric(effectiveLuminance),
        exposure: roundMetric(exposure),
      },
    });
  } else if (effectiveLuminance > maxLuminance || exposure > 8) {
    issues.push({
      code: 'OVEREXPOSED_SCENE',
      severity: 'error',
      message: `Scene is severely overexposed (effectiveLuminance=${effectiveLuminance.toFixed(2)}, exposure=${exposure}).`,
      nodeIds: [],
      metrics: {
        activeLights: activeLightsCount,
        effectiveLuminance: roundMetric(effectiveLuminance),
        exposure: roundMetric(exposure),
      },
    });
  }

  // Score & summary
  let errorCount = 0;
  let warningCount = 0;
  let penalty = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') {
      errorCount++;
      penalty += 18;
    } else {
      warningCount++;
      penalty += 5;
    }
  }
  const score = Math.max(0, Math.min(100, 100 - penalty));

  return {
    passed: errorCount === 0,
    score,
    issues,
    stats: {
      nodeCount: nodes.length,
      visibleGeometryNodes: geomList.length,
      materialCount: materials.length,
      lightCount: lights.length,
      cameraCount: cameras.length,
      errorCount,
      warningCount,
      penetrationPairs,
      floatingNodes,
      outOfFrustumNodes,
      sceneBoundsMin,
      sceneBoundsMax,
      effectiveLuminance: roundMetric(effectiveLuminance),
    },
    suggestedPatches,
  };
}
