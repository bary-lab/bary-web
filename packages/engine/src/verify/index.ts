export {
  computeWorldNodeGeometries,
  mat4FromTRS,
  mat4Identity,
  testOBBPenetration,
  transformPointMat4,
  worldDeltaToLocalDelta,
  type OBB3D,
  type PenetrationContact,
  type WorldNodeGeometry,
} from './math3d.js';

export {
  isFloorNode,
  isStructuralNode,
  verifySceneIR,
  type VerifyIssue,
  type VerifyIssueCode,
  type VerifyOptions,
  type VerifyReport,
  type VerifySeverity,
  type VerifyStats,
} from './verify3d.js';

export {
  autoFixSceneIR,
  type AutoFixOptions,
  type AutoFixResult,
} from './autofix.js';

export {
  generateDemoSceneIR,
  type DemoSceneVariant,
} from './demoScene.js';
