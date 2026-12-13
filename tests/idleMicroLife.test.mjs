import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadPhysicsModules() {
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
  const [{ Live2DPhysicsEngine }, { createDefaultParams }] = await Promise.all([
    bundleEntry('src/engine/physics.ts'),
    bundleEntry('src/types/live2d.ts'),
  ]);
  return { Live2DPhysicsEngine, createDefaultParams };
}

function makePhysicsConfig() {
  return {
    enabled: true,
    hairStiffness: 1.0,
    hairDamping: 1.0,
    eyeJellyIntensity: 1.0,
    clothIntensity: 1.0,
    earBounce: 1.0,
    breathEnabled: true,
    breathSpeed: 1.0,
    breathAmp: 1.0,
    autoBlink: true,
    blinkInterval: 3.4,
    ledPulse: false,
  };
}

test('Live2DPhysicsEngine drives idle micro-saccades and breathing head drift when allowAutoBlink=true', async () => {
  const { Live2DPhysicsEngine, createDefaultParams } = await loadPhysicsModules();

  const physics = new Live2DPhysicsEngine();
  const cfg = makePhysicsConfig();
  const input = createDefaultParams();

  const origRandom = Math.random;
  let seq = 0;
  const fixedValues = [0.72, 0.85, 0.25, 0.4, 0.1, 0.9, 0.3];
  Math.random = () => fixedValues[seq++ % fixedValues.length];

  let sawGazeMovement = false;
  let sawHeadDrift = false;
  try {
    for (let i = 0; i < 160; i++) {
      const out = physics.update(0.05, input, cfg, true);
      if (Math.abs(out.ParamEyeBallX) > 0.005 || Math.abs(out.ParamEyeBallY) > 0.005) {
        sawGazeMovement = true;
      }
      if (
        Math.abs(out.ParamAngleX) > 0.05 ||
        Math.abs(out.ParamAngleY) > 0.05 ||
        Math.abs(out.ParamAngleZ) > 0.05
      ) {
        sawHeadDrift = true;
      }
      assert.ok(Math.abs(out.ParamAngleX) <= 1.2, `idle yaw drift should stay subtle, got ${out.ParamAngleX}`);
      assert.ok(Math.abs(out.ParamEyeBallX) <= 0.35, `idle saccade X should stay calm, got ${out.ParamEyeBallX}`);
    }
  } finally {
    Math.random = origRandom;
  }

  assert.ok(sawGazeMovement, 'expected subtle idle eye micro-saccades over 6s');
  assert.ok(sawHeadDrift, 'expected subtle idle breathing head drift over 6s');
});

test('Live2DPhysicsEngine leaves tracked gaze and head angles untouched when allowAutoBlink=false or steered', async () => {
  const { Live2DPhysicsEngine, createDefaultParams } = await loadPhysicsModules();

  const physics = new Live2DPhysicsEngine();
  const cfg = makePhysicsConfig();
  const tracked = createDefaultParams();
  tracked.ParamEyeBallX = 0.25;
  tracked.ParamEyeBallY = -0.15;
  tracked.ParamAngleX = 4.5;
  tracked.ParamAngleY = -2.0;
  tracked.ParamAngleZ = 1.5;

  for (let i = 0; i < 60; i++) {
    const out = physics.update(0.05, tracked, cfg, false);
    assert.equal(out.ParamEyeBallX, 0.25);
    assert.equal(out.ParamEyeBallY, -0.15);
    assert.equal(out.ParamAngleX, 4.5);
    assert.equal(out.ParamAngleY, -2.0);
    assert.equal(out.ParamAngleZ, 1.5);
  }

  for (let i = 0; i < 60; i++) {
    const out = physics.update(0.05, tracked, cfg, true);
    assert.equal(out.ParamEyeBallX, 0.25);
    assert.equal(out.ParamEyeBallY, -0.15);
    assert.equal(out.ParamAngleX, 4.5);
    assert.equal(out.ParamAngleY, -2.0);
    assert.equal(out.ParamAngleZ, 1.5);
  }
});
