import {
  PARAM_DEFINITIONS,
  POSE_PRESETS,
  type ParamId,
  type ParamValues,
  type PosePreset,
} from '../types/live2d';

export const POSE_PARAM_IDS: readonly ParamId[] = [
  'ParamAngleX',
  'ParamAngleY',
  'ParamAngleZ',
  'ParamBodyAngleX',
  'ParamBodyAngleY',
  'ParamBodyAngleZ',
  'ParamArmL',
  'ParamArmR',
  'ParamEyeBallX',
  'ParamEyeBallY',
];

const PARAM_BOUNDS: Partial<Record<ParamId, { min: number; max: number }>> = {};
for (const def of PARAM_DEFINITIONS) {
  PARAM_BOUNDS[def.id] = { min: def.min, max: def.max };
}

function clampParam(id: ParamId, value: number): number {
  const b = PARAM_BOUNDS[id];
  if (!b) return value;
  return value < b.min ? b.min : value > b.max ? b.max : value;
}

/** Filters POSE_PRESETS by parts present in the currently loaded rig manifest. */
export function getAvailablePosePresets(partIds: ReadonlySet<string>): PosePreset[] {
  return POSE_PRESETS.filter((p) => !p.armSwapPartId || partIds.has(p.armSwapPartId));
}

/**
 * Computes mutually-exclusive arm-swap visibility changes for a pose.
 * Returns `{}` for rigs that declare no armSwapPartId parts so standard rigs stay untouched.
 */
export function computePosePartVisibility(
  pose: PosePreset,
  partIds: ReadonlySet<string>
): Record<string, boolean> {
  const swapIds = new Set<string>();
  for (const p of POSE_PRESETS) {
    if (p.armSwapPartId && partIds.has(p.armSwapPartId)) {
      swapIds.add(p.armSwapPartId);
    }
  }
  if (swapIds.size === 0) return {};

  const activeSwapId = pose.armSwapPartId && swapIds.has(pose.armSwapPartId) ? pose.armSwapPartId : null;
  const patch: Record<string, boolean> = {};
  for (const swapId of swapIds) {
    patch[swapId] = swapId === activeSwapId;
  }
  const useSwap = activeSwapId !== null;
  if (partIds.has('arm_R')) patch.arm_R = !useSwap;
  if (partIds.has('arm_L')) patch.arm_L = !useSwap;
  return patch;
}

/**
 * Applies cursor follow-at onto working pose parameters:
 * - Default pose preserves exact legacy studio cursor formulas.
 * - Non-default pose adds damped cursor look-at onto the interpolated pose base, clamped to valid ranges.
 */
export function blendPoseWithCursor(
  target: ParamValues,
  poseBase: Partial<ParamValues>,
  isDefaultPose: boolean,
  cx: number,
  cy: number
): void {
  if (isDefaultPose) {
    target.ParamAngleX = cx * 24;
    target.ParamAngleY = cy * 18;
    target.ParamAngleZ = cx * -7.5;
    target.ParamBodyAngleX = cx * 9.5;
    target.ParamBodyAngleY = cy * 4.5;
    target.ParamBodyAngleZ = cx * -5.5;
    target.ParamEyeBallX = cx * 0.88;
    target.ParamEyeBallY = cy * 0.75;
    target.ParamArmL = -cx * 0.14 + cy * 0.08;
    target.ParamArmR = cx * 0.14 + cy * 0.08;
    return;
  }

  target.ParamAngleX = clampParam('ParamAngleX', (poseBase.ParamAngleX ?? 0) + cx * 13);
  target.ParamAngleY = clampParam('ParamAngleY', (poseBase.ParamAngleY ?? 0) + cy * 9);
  target.ParamAngleZ = clampParam('ParamAngleZ', (poseBase.ParamAngleZ ?? 0) + cx * -3.5);
  target.ParamBodyAngleX = clampParam('ParamBodyAngleX', (poseBase.ParamBodyAngleX ?? 0) + cx * 4.5);
  target.ParamBodyAngleY = clampParam('ParamBodyAngleY', (poseBase.ParamBodyAngleY ?? 0) + cy * 2);
  target.ParamBodyAngleZ = clampParam('ParamBodyAngleZ', (poseBase.ParamBodyAngleZ ?? 0) + cx * -2.5);
  target.ParamEyeBallX = clampParam('ParamEyeBallX', (poseBase.ParamEyeBallX ?? 0) + cx * 0.5);
  target.ParamEyeBallY = clampParam('ParamEyeBallY', (poseBase.ParamEyeBallY ?? 0) + cy * 0.4);
  target.ParamArmL = clampParam('ParamArmL', (poseBase.ParamArmL ?? 0) - cx * 0.08);
  target.ParamArmR = clampParam('ParamArmR', (poseBase.ParamArmR ?? 0) + cx * 0.08);
}
