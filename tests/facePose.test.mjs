import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadFaceModules() {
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
  const [poseMod, eyeMod] = await Promise.all([
    bundleEntry('src/engine/facePose.ts'),
    bundleEntry('src/engine/petFaceCompensation.ts'),
  ]);
  return { ...poseMod, ...eyeMod };
}

function mul3(a, b) {
  const out = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        a[r * 3 + 0] * b[0 * 3 + c] +
        a[r * 3 + 1] * b[1 * 3 + c] +
        a[r * 3 + 2] * b[2 * 3 + c];
    }
  }
  return out;
}

function buildPoseMatrix({ yawDeg, pitchDeg, rollDeg, scale = 1.35, tx = 2.4, ty = -1.8, tz = -45.0, columnMajor = true }) {
  const d2r = Math.PI / 180;
  const y = yawDeg * d2r;
  const p = -pitchDeg * d2r; // Rx(-pitchUp)
  const r = rollDeg * d2r;

  const cy = Math.cos(y), sy = Math.sin(y);
  const cp = Math.cos(p), sp = Math.sin(p);
  const cr = Math.cos(r), sr = Math.sin(r);

  const Ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const Rx = [1, 0, 0, 0, cp, -sp, 0, sp, cp];
  const Rz = [cr, -sr, 0, sr, cr, 0, 0, 0, 1];
  const R = mul3(mul3(Ry, Rx), Rz).map((v) => v * scale);

  if (columnMajor) {
    return [
      R[0], R[3], R[6], 0,
      R[1], R[4], R[7], 0,
      R[2], R[5], R[8], 0,
      tx,   ty,   tz,   1,
    ];
  }
  return [
    R[0], R[1], R[2], tx,
    R[3], R[4], R[5], ty,
    R[6], R[7], R[8], tz,
    0,    0,    0,    1,
  ];
}

test('extractHeadPoseFromMatrix strips scale and agrees on column-major and row-major layouts', async () => {
  const { extractHeadPoseFromMatrix } = await loadFaceModules();

  const cases = [
    { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
    { yawDeg: 22.5, pitchDeg: 0, rollDeg: 0 },
    { yawDeg: -14.2, pitchDeg: 18.7, rollDeg: 11.4 },
    { yawDeg: 26.0, pitchDeg: -19.5, rollDeg: -16.8 },
  ];

  for (const c of cases) {
    const colM = buildPoseMatrix({ ...c, scale: 1.35, columnMajor: true });
    const rowM = buildPoseMatrix({ ...c, scale: 1.35, columnMajor: false });

    const outCol = extractHeadPoseFromMatrix(colM);
    const outRow = extractHeadPoseFromMatrix(rowM);

    assert.ok(Math.abs(outCol.yawRight - c.yawDeg) < 0.01, `col yaw mismatch: ${outCol.yawRight} vs ${c.yawDeg}`);
    assert.ok(Math.abs(outCol.pitchUp - c.pitchDeg) < 0.01, `col pitch mismatch: ${outCol.pitchUp} vs ${c.pitchDeg}`);
    assert.ok(Math.abs(outCol.rollCCW - c.rollDeg) < 0.01, `col roll mismatch: ${outCol.rollCCW} vs ${c.rollDeg}`);

    assert.ok(Math.abs(outRow.yawRight - c.yawDeg) < 0.01, `row yaw mismatch: ${outRow.yawRight} vs ${c.yawDeg}`);
    assert.ok(Math.abs(outRow.pitchUp - c.pitchDeg) < 0.01, `row pitch mismatch: ${outRow.pitchUp} vs ${c.pitchDeg}`);
    assert.ok(Math.abs(outRow.rollCCW - c.rollDeg) < 0.01, `row roll mismatch: ${outRow.rollCCW} vs ${c.rollDeg}`);
    assert.equal(outCol.tz, -45.0);
    assert.equal(outRow.tz, -45.0);
  }
});

test('mapHeadAnglesToLive2D maps yaw/pitch/roll directions and lateral body lean cleanly for mirror true & false', async () => {
  const { createDefaultCalibration, mapHeadAnglesToLive2D } = await loadFaceModules();

  const zeroCal = createDefaultCalibration();

  // Turning nose toward camera +X & pitching up (+Y)
  const mirrored = mapHeadAnglesToLive2D(
    { yawRight: 15, pitchUp: 12, rollCCW: 10, tx: 6, ty: 0, tz: -45 },
    zeroCal,
    { mirror: true, headSensitivity: 1.0 },
  );
  assert.ok(mirrored.yawDeg < -12, `expected negative yaw on mirror=true, got ${mirrored.yawDeg}`);
  assert.ok(mirrored.pitchDeg > 10, `expected positive pitch when looking up, got ${mirrored.pitchDeg}`);
  assert.ok(mirrored.rollDeg > 8, `expected positive roll clockwise, got ${mirrored.rollDeg}`);
  assert.ok(mirrored.bodyAngleX < 0, `expected body lean to track mirror direction`);

  const unmirrored = mapHeadAnglesToLive2D(
    { yawRight: 15, pitchUp: -12, rollCCW: 10, tx: 6, ty: 0, tz: -45 },
    zeroCal,
    { mirror: false, headSensitivity: 1.0 },
  );
  assert.ok(unmirrored.yawDeg > 12, `expected positive yaw on mirror=false, got ${unmirrored.yawDeg}`);
  assert.ok(unmirrored.pitchDeg < -10, `expected negative pitch when looking down, got ${unmirrored.pitchDeg}`);
  assert.ok(unmirrored.rollDeg < -8, `expected negative roll CCW on mirror=false, got ${unmirrored.rollDeg}`);
});

test('AutoNeutralCalibrator rejects blinks/fast movement, averages tilted mount cleanly, and honors setManual()', async () => {
  const { AutoNeutralCalibrator, createDefaultCalibration, mapHeadAnglesToLive2D } = await loadFaceModules();

  const cal = new AutoNeutralCalibrator(12);
  const stableTilt = {
    ...createDefaultCalibration(),
    yaw: 9,
    pitch: -15,
    roll: 4,
    mouthOpen: 0.04,
    mouthFrown: 0.09,
    gazeX: 0.06,
    gazeY: -0.42,
    blinkL: 0.14,
    blinkR: 0.15,
    tx: 2,
  };

  // Rejected blink frame should not count
  cal.observe({ ...stableTilt, blinkL: 0.72, blinkR: 0.70 }, 0.033);
  assert.equal(cal.hasCalibration(), false);

  // Rejected open-mouth/big-smile/big-pout frames should not pollute resting baseline
  cal.observe({ ...stableTilt, mouthOpen: 0.42 }, 0.033);
  cal.observe({ ...stableTilt, mouthSmile: 0.62 }, 0.033);
  cal.observe({ ...stableTilt, mouthPucker: 0.68 }, 0.033);
  assert.equal(cal.hasCalibration(), false);

  // Feed 15 calm frames so average locks and eases smoothly
  for (let i = 0; i < 15; i++) {
    cal.observe(stableTilt, 0.05);
  }
  assert.equal(cal.isSettled(), true);
  for (let i = 0; i < 40; i++) {
    cal.observe(stableTilt, 0.05);
  }

  const mappedRest = mapHeadAnglesToLive2D(
    { yawRight: 9, pitchUp: -15, rollCCW: 4, tx: 2, ty: 0, tz: -45 },
    cal.getState(),
    { mirror: true, headSensitivity: 1.15 },
  );
  assert.ok(Math.abs(mappedRest.yawDeg) < 0.25, `expected centered yaw, got ${mappedRest.yawDeg}`);
  assert.ok(Math.abs(mappedRest.pitchDeg) < 0.25, `expected centered pitch, got ${mappedRest.pitchDeg}`);
  assert.ok(Math.abs(mappedRest.rollDeg) < 0.25, `expected centered roll, got ${mappedRest.rollDeg}`);

  // Manual calibration works immediately even for steeper angles
  cal.setManual({ ...stableTilt, yaw: -28, pitch: 26 });
  assert.ok(Math.abs(cal.getState().yaw - -28) < 0.01);
  assert.ok(Math.abs(cal.getState().pitch - 26) < 0.01);
});

test('computeMouthParams suppresses resting jaw/frown while keeping speech opening crisp', async () => {
  const { computeMouthParams } = await loadFaceModules();

  const cal = { mouthOpen: 0.05, mouthFrown: 0.12 };
  const resting = computeMouthParams(
    { jawOpen: 0.05, mouthClose: 0.03, mouthFrownLeft: 0.11, mouthFrownRight: 0.12 },
    cal,
    1.15,
    -1,
  );
  assert.equal(resting.mouthOpenY, 0);
  assert.ok(Math.abs(resting.mouthForm) < 0.05, `expected neutral mouthForm, got ${resting.mouthForm}`);

  const speaking = computeMouthParams(
    { jawOpen: 0.65, mouthClose: 0, mouthSmileLeft: 0.3, mouthSmileRight: 0.3 },
    cal,
    1.15,
    -1,
  );
  assert.ok(speaking.mouthOpenY > 0.85, `expected wide open mouth on speech, got ${speaking.mouthOpenY}`);
});

test('computeEyeAndGazeParams with studioCompensation calibrates gaze & blinks and keeps winks distinct', async () => {
  const { computeEyeAndGazeParams } = await loadFaceModules();

  const base = {
    blinkL: 0.24,
    blinkR: 0.25,
    wideL: 0,
    wideR: 0,
    lookOutL: 0,
    lookInL: 0.05,
    lookOutR: 0.05,
    lookInR: 0,
    lookUp: 0,
    lookDown: 0.35,
    lookDownL: 0.35,
    lookDownR: 0.35,
    eyeSensitivity: 1.15,
    mirror: true,
    petMode: false,
    studioCompensation: true,
  };
  const rawProbe = computeEyeAndGazeParams(base);

  const calibrated = computeEyeAndGazeParams({
    ...base,
    calibrationGazeX: rawProbe.rawGazeX,
    calibrationGazeY: rawProbe.rawGazeY,
    calibrationBlinkL: 0.24,
    calibrationBlinkR: 0.25,
  });
  assert.ok(calibrated.eyeLOpen >= 0.94 && calibrated.eyeROpen >= 0.94);
  assert.ok(Math.abs(calibrated.gazeX) < 0.03);
  assert.ok(Math.abs(calibrated.gazeY) < 0.03);

  const blinkClosed = computeEyeAndGazeParams({
    ...base,
    blinkL: 0.56,
    blinkR: 0.55,
    calibrationGazeX: rawProbe.rawGazeX,
    calibrationGazeY: rawProbe.rawGazeY,
    calibrationBlinkL: 0.24,
    calibrationBlinkR: 0.25,
  });
  assert.ok(blinkClosed.eyeLOpen <= 0.05 && blinkClosed.eyeROpen <= 0.05);

  const singleWink = computeEyeAndGazeParams({
    ...base,
    blinkL: 0.57,
    blinkR: 0.22,
    mirror: false,
    calibrationGazeX: rawProbe.rawGazeX,
    calibrationGazeY: rawProbe.rawGazeY,
    calibrationBlinkL: 0.24,
    calibrationBlinkR: 0.25,
  });
  assert.ok(singleWink.eyeLOpen <= 0.05);
  assert.ok(singleWink.eyeROpen >= 0.98);
});

test('noisy neutral expression frame stays completely still (no false smile/pout/brow/cheek movement)', async () => {
  const {
    AutoNeutralCalibrator,
    computeBrowParams,
    computeEyeSmileParams,
    computeMouthParams,
    computeRawBrowChannels,
    createDefaultCalibration,
  } = await loadFaceModules();

  const neutralBs = {
    jawOpen: 0.06,
    mouthClose: 0.02,
    mouthPucker: 0.30,
    mouthFunnel: 0.15,
    mouthSmileLeft: 0.15,
    mouthSmileRight: 0.15,
    mouthFrownLeft: 0.13,
    mouthFrownRight: 0.13,
    mouthRight: 0.08,
    mouthLeft: 0.0,
    cheekPuff: 0.11,
    eyeSquintLeft: 0.22,
    eyeSquintRight: 0.22,
    browInnerUp: 0.18,
  };
  const brows0 = computeRawBrowChannels(neutralBs);
  const cal = new AutoNeutralCalibrator(6);
  const baseSample = {
    ...createDefaultCalibration(),
    mouthOpen: neutralBs.jawOpen,
    mouthFrown: 0.13,
    mouthSmile: 0.15,
    mouthPucker: 0.30,
    mouthFunnel: 0.15,
    mouthSide: 0.08,
    cheekPuff: 0.11,
    eyeSquintL: 0.22,
    eyeSquintR: 0.22,
    browLY: brows0.browLY,
    browRY: brows0.browRY,
    browLAngle: brows0.browLAngle,
    browRAngle: brows0.browRAngle,
    browLForm: brows0.browLForm,
    browRForm: brows0.browRForm,
  };
  for (let i = 0; i < 15; i++) cal.observe(baseSample, 0.05);
  const calState = cal.getState();

  // Check both exact neutral AND +0.05 upward frame-to-frame noise
  for (const jitter of [0, 0.05]) {
    const noisyBs = {
      jawOpen: neutralBs.jawOpen + jitter,
      mouthClose: neutralBs.mouthClose,
      mouthPucker: neutralBs.mouthPucker + jitter,
      mouthFunnel: neutralBs.mouthFunnel + jitter,
      mouthSmileLeft: neutralBs.mouthSmileLeft + jitter,
      mouthSmileRight: neutralBs.mouthSmileRight + jitter,
      mouthFrownLeft: neutralBs.mouthFrownLeft + jitter,
      mouthFrownRight: neutralBs.mouthFrownRight + jitter,
      mouthRight: neutralBs.mouthRight + jitter,
      mouthLeft: 0,
      cheekPuff: neutralBs.cheekPuff + jitter,
      eyeSquintLeft: neutralBs.eyeSquintLeft + jitter,
      eyeSquintRight: neutralBs.eyeSquintRight + jitter,
      browInnerUp: neutralBs.browInnerUp + jitter,
    };

    const mouth = computeMouthParams(noisyBs, calState, 1.15, -1);
    const eyeSmile = computeEyeSmileParams(noisyBs, calState, true);
    const brows = computeBrowParams(noisyBs, calState, true);

    assert.equal(mouth.mouthOpenY, 0);
    assert.equal(mouth.mouthForm, 0);
    assert.equal(mouth.mouthPucker, 0);
    assert.equal(mouth.mouthFunnel, 0);
    assert.equal(mouth.mouthX, 0);
    assert.equal(mouth.cheekPuff, 0);
    assert.equal(mouth.cheek, 0.2);
    assert.equal(eyeSmile.eyeLSmile, 0);
    assert.equal(eyeSmile.eyeRSmile, 0);
    assert.equal(brows.browLY, 0);
    assert.equal(brows.browRY, 0);
    assert.equal(brows.browLAngle, 0);
    assert.equal(brows.browRAngle, 0);
    assert.equal(brows.browLForm, 0);
    assert.equal(brows.browRForm, 0);
  }
});

test('intentional smile, pout, funnel, cheek puff, brows, and speech remain strongly expressive above resting baseline', async () => {
  const {
    computeBrowParams,
    computeEyeSmileParams,
    computeMouthParams,
    createDefaultCalibration,
  } = await loadFaceModules();

  const cal = {
    ...createDefaultCalibration(),
    mouthOpen: 0.06,
    mouthSmile: 0.15,
    mouthPucker: 0.30,
    mouthFunnel: 0.15,
    mouthFrown: 0.13,
    cheekPuff: 0.11,
    browLY: 0.12,
    browRY: 0.12,
  };

  const smile = computeMouthParams({ mouthSmileLeft: 0.72, mouthSmileRight: 0.72 }, cal, 1.15, -1);
  assert.ok(smile.mouthForm > 0.65, `expected strong smile mouthForm, got ${smile.mouthForm}`);

  const eyeSmile = computeEyeSmileParams(
    { mouthSmileLeft: 0.72, mouthSmileRight: 0.72, eyeSquintLeft: 0.55, eyeSquintRight: 0.55 },
    cal,
    true,
  );
  assert.ok(eyeSmile.eyeLSmile > 0.65 && eyeSmile.eyeRSmile > 0.65);

  const pout = computeMouthParams({ mouthPucker: 0.76 }, cal, 1.15, -1);
  assert.ok(pout.mouthPucker > 0.65, `expected strong pout, got ${pout.mouthPucker}`);

  const funnel = computeMouthParams({ mouthFunnel: 0.68 }, cal, 1.15, -1);
  assert.ok(funnel.mouthFunnel > 0.65, `expected strong funnel, got ${funnel.mouthFunnel}`);

  const puff = computeMouthParams({ cheekPuff: 0.68 }, cal, 1.15, -1);
  assert.ok(puff.cheekPuff > 0.65, `expected strong cheekPuff, got ${puff.cheekPuff}`);

  const brows = computeBrowParams({ browOuterUpLeft: 0.72, browOuterUpRight: 0.72, browInnerUp: 0.50 }, cal, true);
  assert.ok(brows.browLY > 0.65 && brows.browRY > 0.65, `expected strong brow lift, got L=${brows.browLY}`);

  const speech = computeMouthParams({ jawOpen: 0.65 }, cal, 1.15, -1);
  assert.ok(speech.mouthOpenY > 0.65, `expected crisp speech mouthOpenY, got ${speech.mouthOpenY}`);
});
