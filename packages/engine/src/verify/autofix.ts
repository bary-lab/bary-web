import { diffSceneIR, type IRPatchOp } from '../ir/bridge.js';
import {
  cloneCanonicalIR,
  irLightEffectiveRadiometricIntensity,
  type BarySceneIR,
  type IRCamera,
  type IRLight,
} from '../ir/schema.js';
import { normalize3, type Vec3Tuple } from '../math/types.js';
import {
  computeWorldNodeGeometries,
  testOBBPenetration,
  worldDeltaToLocalDelta,
} from './math3d.js';
import {
  isFloorNode,
  isStructuralNode,
  verifySceneIR,
  type VerifyOptions,
  type VerifyReport,
} from './verify3d.js';

export interface AutoFixOptions extends VerifyOptions {
  /** Maximum deterministic fix-and-verify passes (default: 8). */
  maxIterations?: number;
}

export interface AutoFixResult {
  ir: BarySceneIR;
  before: VerifyReport;
  after: VerifyReport;
  patches: IRPatchOp[];
  iterations: number;
  fixed: boolean;
}

function roundNum(n: number): number {
  const v = Math.abs(n) < 1e-7 ? 0 : Math.round(n * 1e6) / 1e6;
  return Object.is(v, -0) ? 0 : v;
}

function cloneRaw<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map((x) => cloneRaw(x)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(val as Record<string, unknown>)) {
    out[k] = cloneRaw((val as Record<string, unknown>)[k]);
  }
  return out as T;
}

function frameCameraToScene(draft: BarySceneIR, aspect: number): void {
  const geoms = computeWorldNodeGeometries(draft.nodes, new Set());
  const all = Array.from(geoms.values());
  const hero = all.filter((g) => !isStructuralNode(g.node));
  const targets = hero.length > 0 ? hero : all;

  let minX = -1, minY = 0, minZ = -1;
  let maxX = 1, maxY = 2, maxZ = 1;
  if (targets.length > 0) {
    minX = Infinity; minY = Infinity; minZ = Infinity;
    maxX = -Infinity; maxY = -Infinity; maxZ = -Infinity;
    for (const g of targets) {
      if (g.aabbMin[0] < minX) minX = g.aabbMin[0];
      if (g.aabbMin[1] < minY) minY = g.aabbMin[1];
      if (g.aabbMin[2] < minZ) minZ = g.aabbMin[2];
      if (g.aabbMax[0] > maxX) maxX = g.aabbMax[0];
      if (g.aabbMax[1] > maxY) maxY = g.aabbMax[1];
      if (g.aabbMax[2] > maxZ) maxZ = g.aabbMax[2];
    }
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const radius = Math.max(0.5, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5);

  let cam: IRCamera | undefined = draft.cameras.find((c) => c.active) ?? draft.cameras[0];
  if (!cam) {
    cam = {
      id: 'cam_main',
      name: 'MainCamera',
      position: [0, 2, 5],
      target: [cx, cy, cz],
      up: [0, 1, 0],
      fovDeg: 45,
      near: 0.05,
      far: 500,
      active: true,
    };
    draft.cameras.push(cam);
  } else {
    cam.active = true;
  }

  if (!Number.isFinite(cam.fovDeg) || cam.fovDeg <= 10 || cam.fovDeg >= 120) {
    cam.fovDeg = 45;
  }
  if (!Array.isArray(cam.up) || !cam.up.every(Number.isFinite) || Math.hypot(cam.up[0], cam.up[1], cam.up[2]) < 1e-5) {
    cam.up = [0, 1, 0];
  }

  const fovYRad = (cam.fovDeg * Math.PI) / 180;
  const fovXRad = 2 * Math.atan(Math.tan(fovYRad * 0.5) * Math.max(0.5, aspect));
  const limitingHalfFov = Math.min(fovYRad, fovXRad) * 0.5;
  const dist = (radius / Math.max(0.15, Math.sin(limitingHalfFov))) * 1.45;

  // Keep existing camera direction if valid, otherwise use clean 3/4 isometric framing
  let dir: Vec3Tuple = normalize3(0.62, 0.44, 0.86);
  if (cam.position?.every(Number.isFinite) && cam.target?.every(Number.isFinite)) {
    const existing = normalize3(
      cam.position[0] - cam.target[0],
      cam.position[1] - cam.target[1],
      cam.position[2] - cam.target[2],
    );
    if (Math.hypot(existing[0], existing[1], existing[2]) > 0.5 && Math.abs(existing[1]) < 0.95) {
      dir = existing;
    }
  }

  cam.target = [roundNum(cx), roundNum(cy), roundNum(cz)];
  cam.position = [
    roundNum(cx + dir[0] * dist),
    roundNum(Math.max(minY + 0.5, cy + dir[1] * dist)),
    roundNum(cz + dir[2] * dist),
  ];
  cam.near = roundNum(Math.max(0.05, Math.min(0.25, (dist - radius) * 0.1)));
  cam.far = roundNum(Math.max(200, dist + radius * 8));
  if (cam.projection === 'orthographic') {
    cam.orthoHalfHeight = roundNum((radius / Math.min(1, Math.max(0.5, aspect))) * 1.35);
    cam.shiftX = 0;
    cam.shiftY = 0;
  }
}

/**
 * Deterministically computes and applies minimal `BarySceneIR` repairs to resolve:
 * - NaN / Inf & degenerate transforms + unnormalized quaternions
 * - Hierarchy cycles & dangling parent/material references
 * - Interpenetrating solid bodies (MTV separation)
 * - Floating grounded objects (bottom-up support grounding)
 * - Dark / overexposed lighting
 * - Out-of-frustum / near-plane-clipped active camera
 */
export function autoFixSceneIR(ir: BarySceneIR, options: AutoFixOptions = {}): AutoFixResult {
  const maxIterations = Math.max(1, options.maxIterations ?? 8);
  const penetrationTol = options.penetrationTolerance ?? 1e-3;
  const floatingTol = options.floatingTolerance ?? 0.02;
  const aspect = options.aspect ?? 16 / 9;

  const before = verifySceneIR(ir, options);
  const draft = cloneRaw(ir);

  if (before.passed && before.issues.length === 0) {
    const clean = cloneCanonicalIR(draft, false);
    return {
      ir: clean,
      before,
      after: before,
      patches: [],
      iterations: 0,
      fixed: true,
    };
  }

  let iterations = 0;
  let currentReport = before;

  for (let iter = 0; iter < maxIterations; iter++) {
    iterations++;
    let changed = false;

    // Step 1: Sanitize environment
    if (!draft.environment) {
      draft.environment = {
        background: [0.05, 0.06, 0.08],
        ambientIntensity: 0.25,
        exposure: 1.0,
      };
      changed = true;
    } else {
      if (!Array.isArray(draft.environment.background) || !draft.environment.background.every(Number.isFinite)) {
        draft.environment.background = [0.05, 0.06, 0.08];
        changed = true;
      }
      if (!Number.isFinite(draft.environment.ambientIntensity) || draft.environment.ambientIntensity < 0) {
        draft.environment.ambientIntensity = 0.25;
        changed = true;
      }
      if (!Number.isFinite(draft.environment.exposure) || draft.environment.exposure <= 0) {
        draft.environment.exposure = 1.0;
        changed = true;
      }
    }

    // Step 2: Sanitize nodes (NaN, zero scale, negative determinant, quaternions, dangling refs, cycles)
    const nodeById = new Map(draft.nodes.map((n) => [n.id, n]));
    const matIds = new Set(draft.materials.map((m) => m.id));

    for (const issue of currentReport.issues) {
      if (issue.code === 'HIERARCHY_CYCLE' && issue.nodeIds.length > 0) {
        const target = nodeById.get(issue.nodeIds[issue.nodeIds.length - 1]);
        if (target && target.parentId !== null) {
          target.parentId = null;
          changed = true;
        }
      } else if (issue.code === 'DANGLING_PARENT') {
        const target = nodeById.get(issue.nodeIds[0]);
        if (target && target.parentId !== null) {
          target.parentId = null;
          changed = true;
        }
      } else if (issue.code === 'DANGLING_MATERIAL') {
        const target = nodeById.get(issue.nodeIds[0]);
        if (target) {
          if (draft.materials.length === 0) {
            draft.materials.push({
              id: 'mat_default_auto',
              name: 'AutoDefaultMaterial',
              baseColor: [0.75, 0.78, 0.82, 1.0],
              metallic: 0.2,
              roughness: 0.5,
              emissive: [0, 0, 0],
              emissiveStrength: 1.0,
              ior: 1.5,
              transmission: 0.0,
              alphaMode: 'opaque',
              alphaCutoff: 0.5,
              doubleSided: false,
            });
            matIds.add('mat_default_auto');
          }
          target.materialId = draft.materials[0].id;
          changed = true;
        }
      }
    }

    // Step 2b: Strip dangling material texture refs & prune orphan animation channels
    const texIds = new Set((draft.textures ?? []).map((t) => t.id));
    const texSlots = [
      'albedoTextureId',
      'normalTextureId',
      'metallicRoughnessTextureId',
      'emissiveTextureId',
      'anisotropyTextureId',
    ] as const;
    for (const mat of draft.materials) {
      for (const slot of texSlots) {
        const ref = mat[slot];
        if (ref && !texIds.has(ref)) {
          delete mat[slot];
          changed = true;
        }
      }
    }
    if (Array.isArray(draft.animations) && draft.animations.length > 0) {
      let animChanged = false;
      const cleanedClips = [];
      for (const clip of draft.animations) {
        const validChannels = Array.isArray(clip.channels)
          ? clip.channels.filter((ch) => nodeById.has(ch.nodeId))
          : [];
        if (validChannels.length !== (clip.channels?.length ?? 0)) {
          animChanged = true;
        }
        if (validChannels.length > 0) {
          cleanedClips.push({ ...clip, channels: validChannels });
        } else if (Array.isArray(clip.channels) && clip.channels.length > 0) {
          animChanged = true;
        }
      }
      if (animChanged) {
        draft.animations = cleanedClips.length > 0 ? cleanedClips : undefined;
        changed = true;
      }
    }

    for (const node of draft.nodes) {
      if (!Array.isArray(node.position) || node.position.length !== 3 || !node.position.every(Number.isFinite)) {
        node.position = [
          Number.isFinite(node.position?.[0]) ? node.position[0] : 0,
          Number.isFinite(node.position?.[1]) ? node.position[1] : 0,
          Number.isFinite(node.position?.[2]) ? node.position[2] : 0,
        ];
        changed = true;
      }
      if (!Array.isArray(node.rotationQuat) || node.rotationQuat.length !== 4 || !node.rotationQuat.every(Number.isFinite)) {
        node.rotationQuat = [0, 0, 0, 1];
        changed = true;
      } else {
        const q = node.rotationQuat;
        const len = Math.hypot(q[0], q[1], q[2], q[3]);
        if (len < 1e-6) {
          node.rotationQuat = [0, 0, 0, 1];
          changed = true;
        } else if (Math.abs(len - 1) > 1e-3) {
          node.rotationQuat = [
            roundNum(q[0] / len),
            roundNum(q[1] / len),
            roundNum(q[2] / len),
            roundNum(q[3] / len),
          ];
          changed = true;
        }
      }
      if (!Array.isArray(node.scale) || node.scale.length !== 3 || !node.scale.every(Number.isFinite)) {
        node.scale = [1, 1, 1];
        changed = true;
      } else {
        for (let axis = 0; axis < 3; axis++) {
          if (Math.abs(node.scale[axis]) < 1e-6) {
            node.scale[axis] = 1;
            changed = true;
          }
        }
        if (node.scale[0] * node.scale[1] * node.scale[2] < 0) {
          node.scale = [Math.abs(node.scale[0]), Math.abs(node.scale[1]), Math.abs(node.scale[2])];
          changed = true;
        }
      }
    }

    // Step 3: Fix lighting / exposure issues
    for (const l of draft.lights) {
      if (!Number.isFinite(l.intensity) || l.intensity < 0) {
        l.intensity = 2.0;
        changed = true;
      }
      if (!Array.isArray(l.color) || !l.color.every(Number.isFinite)) {
        l.color = [1, 0.98, 0.95];
        changed = true;
      }
    }

    const hasDark = currentReport.issues.some((i) => i.code === 'DARK_SCENE');
    const hasOverexposed = currentReport.issues.some((i) => i.code === 'OVEREXPOSED_SCENE');
    if (hasDark) {
      const hasPositiveLight = draft.lights.some((l) => l.intensity > 0);
      if (!hasPositiveLight) {
        const autoLight: IRLight = {
          id: 'light_key_auto',
          name: 'AutoKeyLight',
          kind: 'directional',
          color: [1, 0.98, 0.95],
          intensity: 2.8,
          position: [5, 10, 5],
          direction: [-0.4, -0.8, -0.4],
          castShadow: true,
        };
        draft.lights.push(autoLight);
      }
      if (draft.environment.exposure < 0.8) draft.environment.exposure = 1.0;
      if (draft.environment.ambientIntensity < 0.2) draft.environment.ambientIntensity = 0.25;
      changed = true;
    }
    if (hasOverexposed) {
      draft.environment.exposure = Math.min(draft.environment.exposure, 1.0);
      for (const l of draft.lights) {
        const eff = irLightEffectiveRadiometricIntensity(l);
        if (eff > 8) {
          l.intensity = l.unit && l.unit !== 'legacy' ? roundNum(l.intensity * (3.0 / eff)) : 3.0;
        }
      }
      changed = true;
    }

    // Step 4: Resolve penetrations deterministically (floor lift first, then pairwise MTV)
    if (currentReport.issues.some((i) => i.code === 'PENETRATION')) {
      const geoms = computeWorldNodeGeometries(draft.nodes, new Set());
      const geomList = Array.from(geoms.values()).sort((a, b) => a.node.id.localeCompare(b.node.id));
      const parentMap = new Map(draft.nodes.map((n) => [n.id, n.parentId ?? null]));

      const isAnc = (anc: string, child: string): boolean => {
        let curr = parentMap.get(child) ?? null;
        let g = 0;
        while (curr && g++ < 512) {
          if (curr === anc) return true;
          curr = parentMap.get(curr) ?? null;
        }
        return false;
      };

      // Pass 4a: Lift any non-structural nodes sunken into a floor
      for (const floor of geomList) {
        if (!isFloorNode(floor.node)) continue;
        for (const obj of geomList) {
          if (obj.node.id === floor.node.id || isStructuralNode(obj.node)) continue;
          if (isAnc(floor.node.id, obj.node.id) || isAnc(obj.node.id, floor.node.id)) continue;
          const contact = testOBBPenetration(obj, floor, penetrationTol);
          if (!contact) continue;
          const lift = floor.aabbMax[1] - obj.aabbMin[1];
          if (lift > penetrationTol) {
            const localShift = worldDeltaToLocalDelta(obj.parentWorldMatrix, [0, lift, 0]);
            const target = nodeById.get(obj.node.id);
            if (target) {
              target.position = [
                roundNum(target.position[0] + localShift[0]),
                roundNum(target.position[1] + localShift[1]),
                roundNum(target.position[2] + localShift[2]),
              ];
              changed = true;
            }
          }
        }
      }

      // Pass 4b: Separate remaining penetrating pairs via SAT MTV (recompute bounds first)
      const freshGeoms = computeWorldNodeGeometries(draft.nodes, new Set());
      const freshList = Array.from(freshGeoms.values()).sort((a, b) => a.node.id.localeCompare(b.node.id));
      const movedThisPass = new Set<string>();

      for (let i = 0; i < freshList.length; i++) {
        for (let j = i + 1; j < freshList.length; j++) {
          const a = freshList[i];
          const b = freshList[j];
          if (isAnc(a.node.id, b.node.id) || isAnc(b.node.id, a.node.id)) continue;
          if (movedThisPass.has(a.node.id) || movedThisPass.has(b.node.id)) continue;

          const contact = testOBBPenetration(a, b, penetrationTol);
          if (!contact) continue;

          const aStatic = isStructuralNode(a.node) || a.node.physics?.bodyType === 'static';
          const bStatic = isStructuralNode(b.node) || b.node.physics?.bodyType === 'static';
          let moveGeom = a;
          let normal: Vec3Tuple = contact.normal;
          if (aStatic && !bStatic) {
            moveGeom = b;
            normal = [-contact.normal[0], -contact.normal[1], -contact.normal[2]];
          }

          // Never push a grounded object downward into the floor; prefer horizontal or upward separation
          const sep = contact.depth + 0.0005;
          let worldShift: Vec3Tuple = [normal[0] * sep, normal[1] * sep, normal[2] * sep];
          if (worldShift[1] < -1e-4 && moveGeom.node.grounded) {
            // Pick horizontal separation axis away from other's center instead of pushing downward
            const other = moveGeom === a ? b : a;
            const dx = moveGeom.obb.center[0] - other.obb.center[0];
            const dz = moveGeom.obb.center[2] - other.obb.center[2];
            const ox = Math.min(moveGeom.aabbMax[0], other.aabbMax[0]) - Math.max(moveGeom.aabbMin[0], other.aabbMin[0]);
            const oz = Math.min(moveGeom.aabbMax[2], other.aabbMax[2]) - Math.max(moveGeom.aabbMin[2], other.aabbMin[2]);
            if (ox <= oz) {
              worldShift = [(dx >= 0 ? 1 : -1) * (ox + 0.002), 0, 0];
            } else {
              worldShift = [0, 0, (dz >= 0 ? 1 : -1) * (oz + 0.002)];
            }
          }

          const localShift = worldDeltaToLocalDelta(moveGeom.parentWorldMatrix, worldShift);
          const target = nodeById.get(moveGeom.node.id);
          if (target) {
            target.position = [
              roundNum(target.position[0] + localShift[0]),
              roundNum(target.position[1] + localShift[1]),
              roundNum(target.position[2] + localShift[2]),
            ];
            movedThisPass.add(moveGeom.node.id);
            changed = true;
          }
        }
      }
    }

    // Step 5: Ground floating objects bottom-up so stacked objects land cleanly on settled supports
    if (currentReport.issues.some((i) => i.code === 'FLOATING')) {
      const floatingIds = new Set(
        currentReport.issues.filter((i) => i.code === 'FLOATING').map((i) => i.nodeIds[0]),
      );
      // Sort floating nodes from lowest minY to highest minY
      const initialGeoms = computeWorldNodeGeometries(draft.nodes, new Set());
      const orderedFloating = Array.from(floatingIds).sort((idA, idB) => {
        const ya = initialGeoms.get(idA)?.aabbMin[1] ?? 0;
        const yb = initialGeoms.get(idB)?.aabbMin[1] ?? 0;
        return ya - yb || idA.localeCompare(idB);
      });

      for (const id of orderedFloating) {
        const freshGeoms = computeWorldNodeGeometries(draft.nodes, new Set());
        const g = freshGeoms.get(id);
        if (!g) continue;
        const allList = Array.from(freshGeoms.values());
        const floors = allList.filter((f) => isFloorNode(f.node));
        const fallbackFloorTop = floors.length > 0 ? Math.max(...floors.map((f) => f.aabbMax[1])) : null;

        let bestSupportY = -Infinity;
        for (const cand of allList) {
          if (cand.node.id === id) continue;
          const ox = Math.min(g.aabbMax[0], cand.aabbMax[0]) - Math.max(g.aabbMin[0], cand.aabbMin[0]);
          const oz = Math.min(g.aabbMax[2], cand.aabbMax[2]) - Math.max(g.aabbMin[2], cand.aabbMin[2]);
          if (ox <= 1e-4 || oz <= 1e-4) continue;
          if (cand.aabbMax[1] <= g.aabbMin[1] + penetrationTol && cand.aabbMax[1] > bestSupportY) {
            bestSupportY = cand.aabbMax[1];
          }
        }
        if (bestSupportY === -Infinity && fallbackFloorTop !== null && fallbackFloorTop <= g.aabbMin[1] + penetrationTol) {
          bestSupportY = fallbackFloorTop;
        }
        if (bestSupportY > -Infinity) {
          const gap = g.aabbMin[1] - bestSupportY;
          if (gap > floatingTol) {
            const localShift = worldDeltaToLocalDelta(g.parentWorldMatrix, [0, -gap, 0]);
            const target = nodeById.get(id);
            if (target) {
              target.position = [
                roundNum(target.position[0] + localShift[0]),
                roundNum(target.position[1] + localShift[1]),
                roundNum(target.position[2] + localShift[2]),
              ];
              changed = true;
            }
          }
        }
      }
    }

    // Step 6: Re-frame camera if missing, out-of-frustum, or near-plane clipped
    const camBroken = currentReport.issues.some(
      (i) =>
        i.code === 'NO_ACTIVE_CAMERA' ||
        i.code === 'OUT_OF_FRUSTUM' ||
        i.code === 'NEAR_PLANE_CLIP' ||
        (i.code === 'NON_FINITE' && draft.cameras.some((c) => c.id === i.nodeIds[0])),
    );
    if (camBroken) {
      frameCameraToScene(draft, aspect);
      changed = true;
    }

    currentReport = verifySceneIR(draft, options);
    if (currentReport.passed && currentReport.issues.length === 0) {
      break;
    }
    if (!changed) {
      break;
    }
  }

  const finalIR = cloneCanonicalIR(draft, false);
  const after = verifySceneIR(finalIR, options);
  const diff = diffSceneIR(ir, finalIR);

  return {
    ir: finalIR,
    before,
    after,
    patches: diff.ops,
    iterations,
    fixed: after.passed && after.issues.length === 0,
  };
}
