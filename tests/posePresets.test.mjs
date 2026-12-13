import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadPoseModules() {
  const bundleEntry = async (relPath) => {
    const res = await build({
      entryPoints: [path.join(ROOT_DIR, relPath)],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
    });
    const code = Buffer.from(res.outputFiles[0].contents).toString('base64');
    return import(`data:text/javascript;base64,${code}`);
  };
  const [live2dMod, poseMod] = await Promise.all([
    bundleEntry('src/types/live2d.ts'),
    bundleEntry('src/engine/posePresets.ts'),
  ]);
  return { ...live2dMod, ...poseMod };
}

test('POSE_PRESETS stay within PARAM_DEFINITIONS bounds and never overlap EXPRESSION_PRESETS keys', async () => {
  const { POSE_PRESETS, EXPRESSION_PRESETS, PARAM_DEFINITIONS } = await loadPoseModules();
  const defs = new Map(PARAM_DEFINITIONS.map((d) => [d.id, d]));

  const exprKeys = new Set();
  for (const expr of EXPRESSION_PRESETS) {
    for (const k of Object.keys(expr.params)) exprKeys.add(k);
  }

  assert.equal(POSE_PRESETS.length, 6);
  for (const pose of POSE_PRESETS) {
    for (const [key, val] of Object.entries(pose.params)) {
      const def = defs.get(key);
      assert.ok(def, `Pose param ${key} must exist in PARAM_DEFINITIONS`);
      assert.ok(
        val >= def.min && val <= def.max,
        `Pose ${pose.id} param ${key}=${val} out of range [${def.min}, ${def.max}]`
      );
      assert.equal(
        exprKeys.has(key),
        false,
        `Pose ${pose.id} param ${key} must not overlap EXPRESSION_PRESETS keys`
      );
    }
  }
});

test('getAvailablePosePresets and computePosePartVisibility handle Kuroha vs standard rigs', async () => {
  const { POSE_PRESETS, getAvailablePosePresets, computePosePartVisibility } = await loadPoseModules();

  const kurohaParts = new Set(['arm_R', 'arm_L', 'jacket_torso', 'pose_arms_folded']);
  const kurohaPoses = getAvailablePosePresets(kurohaParts);
  assert.equal(kurohaPoses.length, 6);

  const foldedPose = POSE_PRESETS.find((p) => p.id === 'arms_folded');
  const shyHoldPose = POSE_PRESETS.find((p) => p.id === 'shy_hold');
  const defaultPose = POSE_PRESETS.find((p) => p.id === 'default');
  const curiousPose = POSE_PRESETS.find((p) => p.id === 'curious_tilt');

  assert.deepEqual(computePosePartVisibility(foldedPose, kurohaParts), {
    pose_arms_folded: true,
    arm_R: false,
    arm_L: false,
  });
  assert.deepEqual(computePosePartVisibility(shyHoldPose, kurohaParts), {
    pose_arms_folded: true,
    arm_R: false,
    arm_L: false,
  });
  assert.deepEqual(computePosePartVisibility(defaultPose, kurohaParts), {
    pose_arms_folded: false,
    arm_R: true,
    arm_L: true,
  });
  assert.deepEqual(computePosePartVisibility(curiousPose, kurohaParts), {
    pose_arms_folded: false,
    arm_R: true,
    arm_L: true,
  });

  const stdParts = new Set(['arm_R', 'arm_L', 'jacket_torso']);
  const stdPoses = getAvailablePosePresets(stdParts);
  assert.equal(stdPoses.length, 4);
  assert.deepEqual(computePosePartVisibility(defaultPose, stdParts), {});
  assert.deepEqual(computePosePartVisibility(curiousPose, stdParts), {});
});

test('blendPoseWithCursor preserves default formulas and clamps extreme pose+cursor blends', async () => {
  const { createDefaultParams, PARAM_DEFINITIONS, POSE_PRESETS, blendPoseWithCursor } = await loadPoseModules();
  const defs = new Map(PARAM_DEFINITIONS.map((d) => [d.id, d]));

  const defaultOut = createDefaultParams();
  blendPoseWithCursor(defaultOut, {}, true, 0.5, -0.5);
  assert.equal(defaultOut.ParamAngleX, 12);
  assert.equal(defaultOut.ParamAngleY, -9);
  assert.equal(defaultOut.ParamAngleZ, -3.75);
  assert.equal(defaultOut.ParamBodyAngleX, 4.75);
  assert.equal(defaultOut.ParamBodyAngleY, -2.25);
  assert.equal(defaultOut.ParamBodyAngleZ, -2.75);
  assert.equal(defaultOut.ParamEyeBallX, 0.44);
  assert.equal(defaultOut.ParamEyeBallY, -0.375);

  const aloof = POSE_PRESETS.find((p) => p.id === 'aloof_side');
  for (const [cx, cy] of [[1, 1], [-1, -1], [1, -1]]) {
    const out = createDefaultParams();
    blendPoseWithCursor(out, aloof.params, false, cx, cy);
    for (const key of Object.keys(aloof.params)) {
      const def = defs.get(key);
      assert.ok(
        out[key] >= def.min && out[key] <= def.max,
        `Clamped ${key}=${out[key]} must stay within [${def.min}, ${def.max}]`
      );
    }
    // aloof_side ParamAngleX=18 + 13 = 31 -> clamped to 30 when cx=1
    if (cx === 1) assert.equal(out.ParamAngleX, 30);
  }
});
