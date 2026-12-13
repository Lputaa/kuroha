import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadSplitLipModule() {
  const res = await build({
    entryPoints: [path.join(ROOT_DIR, 'src/engine/splitLipMouth.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
  });
  const code = Buffer.from(res.outputFiles[0].contents).toString('base64');
  return import(`data:text/javascript;base64,${code}`);
}

const PRESET_MOUTH_PARAMS = {
  REST: { mouthOpen: 0, mouthForm: 0.25, mouthFunnel: 0, mouthPucker: 0, mouthX: 0 },
  A: { mouthOpen: 0.95, mouthForm: 0.45, mouthFunnel: 0.15, mouthPucker: 0, mouthX: 0 },
  I: { mouthOpen: 0.34, mouthForm: 1.0, mouthFunnel: 0, mouthPucker: 0, mouthX: 0 },
  U: { mouthOpen: 0.42, mouthForm: -0.45, mouthFunnel: 0.55, mouthPucker: 0.92, mouthX: 0 },
  E: { mouthOpen: 0.62, mouthForm: 0.65, mouthFunnel: 0.05, mouthPucker: 0, mouthX: 0 },
  O: { mouthOpen: 0.82, mouthForm: -0.35, mouthFunnel: 0.95, mouthPucker: 0.48, mouthX: 0 },
  Happy: { mouthOpen: 0.86, mouthForm: 1.0, mouthFunnel: 0.1, mouthPucker: 0, mouthX: 0 },
  Smug: { mouthOpen: 0, mouthForm: 0.85, mouthFunnel: 0, mouthPucker: 0, mouthX: 0.72 },
  Shy: { mouthOpen: 0.18, mouthForm: -0.5, mouthFunnel: 0.4, mouthPucker: 0.95, mouthX: -0.25 },
};

test('splitLipMouth closes cleanly on REST and pinches corners identically across all vowels and expressions', async () => {
  const { computeSplitLipMetrics, sampleSplitLipCurve } = await loadSplitLipModule();
  const halfW = 11;
  const cy = 212;
  const metrics = {};
  const sample = {};

  computeSplitLipMetrics(PRESET_MOUTH_PARAMS.REST, halfW, metrics);
  assert.equal(metrics.totalAperture, 0);
  assert.equal(metrics.cavityOpacity, 0);
  assert.equal(metrics.skinOpacity, 0);
  assert.equal(metrics.upperTeethOpacity, 0);
  assert.equal(metrics.lowerTeethOpacity, 0);
  sampleSplitLipCurve(0, cy, halfW, PRESET_MOUTH_PARAMS.REST, metrics, sample);
  assert.equal(sample.yUpper, sample.yLower);

  for (const [name, params] of Object.entries(PRESET_MOUTH_PARAMS)) {
    computeSplitLipMetrics(params, halfW, metrics);
    for (const sCorner of [-1, 1]) {
      sampleSplitLipCurve(sCorner, cy, halfW, params, metrics, sample);
      assert.ok(
        Math.abs(sample.yLower - sample.yUpper) < 1e-6,
        `${name} corner s=${sCorner} left gap: ${sample.yLower - sample.yUpper}`,
      );
    }
  }
});

test('splitLipMouth matches anatomical AIUEO aperture, compact O, horizontal scaling, symmetry, and smug tilt', async () => {
  const { computeSplitLipMetrics, sampleSplitLipCurve } = await loadSplitLipModule();
  const halfW = 13.0;
  const cy = 212;

  const evalMetrics = (p) => {
    const out = {};
    computeSplitLipMetrics(p, halfW, out);
    return out;
  };

  const mA = evalMetrics(PRESET_MOUTH_PARAMS.A);
  const mI = evalMetrics(PRESET_MOUTH_PARAMS.I);
  const mU = evalMetrics(PRESET_MOUTH_PARAMS.U);
  const mE = evalMetrics(PRESET_MOUTH_PARAMS.E);
  const mO = evalMetrics(PRESET_MOUTH_PARAMS.O);
  const mHappy = evalMetrics(PRESET_MOUTH_PARAMS.Happy);

  // Aperture ordering A > E > I > 0 and generous Option A opening
  assert.ok(mA.totalAperture > 13.5, `Expected Option A aperture > 13.5, got ${mA.totalAperture}`);
  assert.ok(mA.totalAperture > mE.totalAperture);
  assert.ok(mE.totalAperture > mI.totalAperture);
  assert.ok(mI.totalAperture > 0);

  // Vowel O preserves compact baseline size even at halfW=13.0
  const oWidth = 2 * halfW * mO.scaleX;
  assert.ok(oWidth >= 10.2 && oWidth <= 11.3, `Expected compact O width in [10.2, 11.3], got ${oWidth}`);
  assert.ok(
    mO.totalAperture >= 9.0 && mO.totalAperture <= 10.1,
    `Expected compact O aperture in [9.0, 10.1], got ${mO.totalAperture}`,
  );

  // Rounded O/U narrow horizontally while grin I widens
  assert.ok(mU.scaleX < 0.56, `Expected U scaleX < 0.56, got ${mU.scaleX}`);
  assert.ok(mO.scaleX < 0.50, `Expected O scaleX < 0.50, got ${mO.scaleX}`);
  assert.ok(mI.scaleX > 1.10, `Expected I scaleX > 1.10, got ${mI.scaleX}`);

  // O opens symmetrically vs D-shaped Happy smile
  assert.ok(mO.upperShare > 0.35, `Expected O upperShare > 0.35, got ${mO.upperShare}`);
  assert.ok(mHappy.upperShare < 0.24, `Expected Happy upperShare < 0.24, got ${mHappy.upperShare}`);

  // Teeth visibility positive on A/I/Happy and lower teeth tucked on U
  assert.ok(mA.upperTeethOpacity > 0.8 && mA.lowerTeethOpacity > 0.8);
  assert.ok(mI.upperTeethOpacity > 0.8 && mI.lowerTeethOpacity > 0.8);
  assert.ok(mU.lowerTeethOpacity < 0.25);

  // Smug asymmetry raises right corner (s=+1 has lower Y in canvas coords) relative to left (s=-1)
  const mSmug = evalMetrics(PRESET_MOUTH_PARAMS.Smug);
  const left = {};
  const right = {};
  sampleSplitLipCurve(-1, cy, halfW, PRESET_MOUTH_PARAMS.Smug, mSmug, left);
  sampleSplitLipCurve(1, cy, halfW, PRESET_MOUTH_PARAMS.Smug, mSmug, right);
  assert.ok(right.yMid < left.yMid, `Expected smug right corner higher (smaller Y), got L=${left.yMid} R=${right.yMid}`);
});
