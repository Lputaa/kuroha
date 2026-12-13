import type { FaceTrackingConfig } from '../types/live2d';

const RAD2DEG = 180 / Math.PI;

export interface RawHeadPose {
  yawRight: number;
  pitchUp: number;
  rollCCW: number;
  tx: number;
  ty: number;
  tz: number;
}

export interface FaceCalibrationSample {
  yaw: number;
  pitch: number;
  roll: number;
  mouthOpen: number;
  mouthFrown: number;
  mouthSmile: number;
  mouthPucker: number;
  mouthFunnel: number;
  mouthSide: number;
  cheekPuff: number;
  eyeSquintL: number;
  eyeSquintR: number;
  browLY: number;
  browRY: number;
  browLAngle: number;
  browRAngle: number;
  browLForm: number;
  browRForm: number;
  gazeX: number;
  gazeY: number;
  blinkL: number;
  blinkR: number;
  tx: number;
}

export type FaceCalibrationState = FaceCalibrationSample;

export interface HeadAngleOutput {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  bodyAngleX: number;
  bodyAngleY: number;
  bodyAngleZ: number;
}

export interface MouthParamsOutput {
  mouthOpenY: number;
  mouthForm: number;
  mouthFunnel: number;
  mouthPucker: number;
  mouthX: number;
  cheekPuff: number;
  cheek: number;
}

export interface BrowChannels {
  browLY: number;
  browRY: number;
  browLAngle: number;
  browRAngle: number;
  browLForm: number;
  browRForm: number;
}

export interface EyeSmileOutput {
  eyeLSmile: number;
  eyeRSmile: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Creates a zeroed face tracking calibration baseline.
 */
export function createDefaultCalibration(): FaceCalibrationState {
  return {
    yaw: 0,
    pitch: 0,
    roll: 0,
    mouthOpen: 0,
    mouthFrown: 0,
    mouthSmile: 0,
    mouthPucker: 0,
    mouthFunnel: 0,
    mouthSide: 0,
    cheekPuff: 0,
    eyeSquintL: 0,
    eyeSquintR: 0,
    browLY: 0,
    browRY: 0,
    browLAngle: 0,
    browRAngle: 0,
    browLForm: 0,
    browRForm: 0,
    gazeX: 0,
    gazeY: 0,
    blinkL: 0,
    blinkR: 0,
    tx: 0,
  };
}

/**
 * Linearly remaps a positive score from `[floor, ceil]` into `[0, 1]`, suppressing jitter at or below `floor`.
 */
export function remapThreshold(value: number, floor: number, ceil: number): number {
  if (value <= floor) return 0;
  return clamp((value - floor) / Math.max(0.001, ceil - floor), 0, 1);
}

/**
 * Suppresses signed micro-jitter inside `[-deadzone, deadzone]` and smoothly remaps excess up to magnitude `1`.
 */
export function applySignedDeadzone(value: number, deadzone: number): number {
  const abs = Math.abs(value);
  if (abs <= deadzone) return 0;
  const sign = value < 0 ? -1 : 1;
  return sign * clamp((abs - deadzone) / Math.max(0.001, 1 - deadzone), 0, 1);
}

/**
 * Extracts orthonormal anatomical head angles (`yawRight`, `pitchUp`, `rollCCW` in degrees)
 * and translation `(tx, ty, tz)` from a MediaPipe 4x4 facial transformation matrix.
 * Automatically handles both column-major and row-major layouts and strips uniform scaling.
 */
export function extractHeadPoseFromMatrix(m: Float32Array | number[]): RawHeadPose {
  const colTrans = Math.abs(m[12] ?? 0) + Math.abs(m[13] ?? 0) + Math.abs(m[14] ?? 0);
  const rowTrans = Math.abs(m[3] ?? 0) + Math.abs(m[7] ?? 0) + Math.abs(m[11] ?? 0);
  const isColumnMajor = colTrans >= rowTrans;

  const get = (row: number, col: number): number =>
    isColumnMajor ? (m[col * 4 + row] ?? 0) : (m[row * 4 + col] ?? 0);

  const tx = isColumnMajor ? (m[12] ?? 0) : (m[3] ?? 0);
  const ty = isColumnMajor ? (m[13] ?? 0) : (m[7] ?? 0);
  const tz = isColumnMajor ? (m[14] ?? 0) : (m[11] ?? 0);

  const c0x = get(0, 0);
  const c0y = get(1, 0);
  const c0z = get(2, 0);
  const s0 = Math.hypot(c0x, c0y, c0z) || 1;

  const c1x = get(0, 1);
  const c1y = get(1, 1);
  const c1z = get(2, 1);
  const s1 = Math.hypot(c1x, c1y, c1z) || 1;

  const c2x = get(0, 2);
  const c2y = get(1, 2);
  const c2z = get(2, 2);
  const s2 = Math.hypot(c2x, c2y, c2z) || 1;

  const r00 = c0x / s0;
  const r10 = c0y / s0;
  const r20 = c0z / s0;

  const r11 = c1y / s1;

  const r02 = c2x / s2;
  const r12 = c2y / s2;
  const r22 = c2z / s2;

  // R = Ry(yawRight) * Rx(-pitchUp) * Rz(rollCCW) in right-handed canonical face space (+X right, +Y up, +Z toward camera)
  const pitchUp = Math.asin(clamp(r12, -1, 1)) * RAD2DEG;
  let yawRight: number;
  let rollCCW: number;

  if (Math.abs(r12) < 0.9995) {
    yawRight = Math.atan2(r02, r22) * RAD2DEG;
    rollCCW = Math.atan2(r10, r11) * RAD2DEG;
  } else {
    yawRight = Math.atan2(-r20, r00) * RAD2DEG;
    rollCCW = 0;
  }

  return { yawRight, pitchUp, rollCCW, tx, ty, tz };
}

/**
 * Fallback head pose estimator computed directly from normalized MediaPipe face landmarks
 * when `facialTransformationMatrixes` is unavailable.
 */
export function extractFallbackHeadPoseFromLandmarks(
  landmarks: Array<{ x: number; y: number; z: number }>,
): RawHeadPose {
  const nose = landmarks[1];
  const forehead = landmarks[10];
  const chin = landmarks[152];
  const eyeR = landmarks[33];
  const eyeL = landmarks[263];
  const cheekR = landmarks[234];
  const cheekL = landmarks[454];

  if (!nose || !forehead || !chin || !eyeR || !eyeL) {
    return { yawRight: 0, pitchUp: 0, rollCCW: 0, tx: 0, ty: 0, tz: 0 };
  }

  const midX = cheekL && cheekR ? (cheekL.x + cheekR.x) * 0.5 : (eyeL.x + eyeR.x) * 0.5;
  const eyeDx = eyeL.x - eyeR.x;
  const eyeDy = eyeL.y - eyeR.y;
  const faceW = Math.max(0.03, Math.hypot(eyeDx, eyeDy));
  const faceH = Math.max(0.03, Math.hypot(chin.x - forehead.x, chin.y - forehead.y));

  const yawRight = Math.atan2((nose.x - midX) * 1.9, faceW) * RAD2DEG;
  const pitchUp = Math.atan2(forehead.z - chin.z, faceH) * RAD2DEG;
  const rollCCW = -Math.atan2(eyeDy, Math.abs(eyeDx) > 1e-4 ? eyeDx : 0.03) * RAD2DEG;

  return {
    yawRight,
    pitchUp,
    rollCCW,
    tx: (midX - 0.5) * 60,
    ty: ((forehead.y + chin.y) * 0.5 - 0.5) * 60,
    tz: -60,
  };
}

/**
 * Applies a small smooth deadzone around center so webcam quantization noise never drifts head pose.
 */
export function applySoftAngleDeadzone(deg: number, deadzone = 1.0, innerSlope = 0.18): number {
  const abs = Math.abs(deg);
  const sign = deg < 0 ? -1 : 1;
  if (abs <= deadzone) {
    return deg * innerSlope;
  }
  return sign * (deadzone * innerSlope + (abs - deadzone));
}

/**
 * Maps anatomical head pose and calibration offsets into Live2D head and upper-body parameters.
 */
export function mapHeadAnglesToLive2D(
  raw: RawHeadPose,
  calibration: Partial<FaceCalibrationState>,
  config: Pick<FaceTrackingConfig, 'mirror' | 'headSensitivity'>,
): HeadAngleOutput {
  const mirrorSign = config.mirror ? -1 : 1;
  const sens = config.headSensitivity;

  const yawDeg = clamp(
    applySoftAngleDeadzone(raw.yawRight - (calibration.yaw ?? 0), 1.0, 0.18) *
      1.12 *
      sens *
      mirrorSign,
    -30,
    30,
  );
  const pitchDeg = clamp(
    applySoftAngleDeadzone(raw.pitchUp - (calibration.pitch ?? 0), 1.0, 0.18) * 1.15 * sens,
    -30,
    30,
  );
  const rollDeg = clamp(
    -applySoftAngleDeadzone(raw.rollCCW - (calibration.roll ?? 0), 1.0, 0.18) *
      1.05 *
      sens *
      mirrorSign,
    -30,
    30,
  );

  const depth = Math.max(25, Math.abs(raw.tz));
  const rawLean =
    Math.abs(raw.tz) > 1
      ? clamp(((raw.tx - (calibration.tx ?? 0)) / depth) * 18, -6, 6) * mirrorSign
      : 0;
  const leanNorm = applySoftAngleDeadzone(rawLean, 0.35, 0.2);

  return {
    yawDeg,
    pitchDeg,
    rollDeg,
    bodyAngleX: clamp(yawDeg * 0.36 + leanNorm * 0.65, -15, 15),
    bodyAngleY: clamp(pitchDeg * 0.22, -10, 10),
    bodyAngleZ: clamp(rollDeg * 0.4 + leanNorm * 0.35, -12, 12),
  };
}

/**
 * Computes raw un-mirrored eyebrow scores from ARKit blendshapes.
 */
export function computeRawBrowChannels(bs: Record<string, number>): BrowChannels {
  const browUpInner = bs.browInnerUp ?? 0;
  const browUpL = bs.browOuterUpLeft ?? 0;
  const browUpR = bs.browOuterUpRight ?? 0;
  const browDownL = bs.browDownLeft ?? 0;
  const browDownR = bs.browDownRight ?? 0;
  return {
    browLY: clamp((browUpL * 0.72 + browUpInner * 0.52 - browDownL * 1.15) * 1.28, -1, 1),
    browRY: clamp((browUpR * 0.72 + browUpInner * 0.52 - browDownR * 1.15) * 1.28, -1, 1),
    browLAngle: clamp((browUpInner - browDownL) * 0.95, -1, 1),
    browRAngle: clamp((browUpInner - browDownR) * 0.95, -1, 1),
    browLForm: clamp((browUpL + browUpInner * 0.5 - browDownL) * 0.85, -1, 1),
    browRForm: clamp((browUpR + browUpInner * 0.5 - browDownR) * 0.85, -1, 1),
  };
}

/**
 * Computes noise-gated, baseline-compensated eyebrow parameters mapped for mirror mode.
 */
export function computeBrowParams(
  bs: Record<string, number>,
  calibration: Partial<FaceCalibrationState>,
  mirror: boolean,
): BrowChannels {
  const raw = computeRawBrowChannels(bs);
  const calFactor = 0.85;
  const browLY = applySignedDeadzone(clamp(raw.browLY - (calibration.browLY ?? 0) * calFactor, -1, 1), 0.11);
  const browRY = applySignedDeadzone(clamp(raw.browRY - (calibration.browRY ?? 0) * calFactor, -1, 1), 0.11);
  const browLAngle = applySignedDeadzone(
    clamp(raw.browLAngle - (calibration.browLAngle ?? 0) * calFactor, -1, 1),
    0.11,
  );
  const browRAngle = applySignedDeadzone(
    clamp(raw.browRAngle - (calibration.browRAngle ?? 0) * calFactor, -1, 1),
    0.11,
  );
  const browLForm = applySignedDeadzone(
    clamp(raw.browLForm - (calibration.browLForm ?? 0) * calFactor, -1, 1),
    0.11,
  );
  const browRForm = applySignedDeadzone(
    clamp(raw.browRForm - (calibration.browRForm ?? 0) * calFactor, -1, 1),
    0.11,
  );

  return {
    browLY: mirror ? browRY : browLY,
    browRY: mirror ? browLY : browRY,
    browLAngle: mirror ? browRAngle : browLAngle,
    browRAngle: mirror ? browLAngle : browRAngle,
    browLForm: mirror ? browRForm : browLForm,
    browRForm: mirror ? browLForm : browRForm,
  };
}

/**
 * Computes noise-gated, baseline-compensated eye-smile (`ParamEyeLSmile` / `ParamEyeRSmile`)
 * so resting cheeks or slight squints do not crease eyes during a neutral expression.
 */
export function computeEyeSmileParams(
  bs: Record<string, number>,
  calibration: Partial<FaceCalibrationState>,
  mirror: boolean,
): EyeSmileOutput {
  const calSmile = (calibration.mouthSmile ?? 0) * 0.85;
  const smileL = remapThreshold(Math.max(0, (bs.mouthSmileLeft ?? 0) - calSmile), 0.12, 0.65);
  const smileR = remapThreshold(Math.max(0, (bs.mouthSmileRight ?? 0) - calSmile), 0.12, 0.65);

  const squintL = remapThreshold(
    Math.max(0, (bs.eyeSquintLeft ?? 0) - (calibration.eyeSquintL ?? 0) * 0.85),
    0.18,
    0.65,
  );
  const squintR = remapThreshold(
    Math.max(0, (bs.eyeSquintRight ?? 0) - (calibration.eyeSquintR ?? 0) * 0.85),
    0.18,
    0.65,
  );

  const rawScoreL = clamp(smileL * 0.65 + squintL * 0.45, 0, 1);
  const rawScoreR = clamp(smileR * 0.65 + squintR * 0.45, 0, 1);
  const scoreL = remapThreshold(rawScoreL, 0.06, 0.92);
  const scoreR = remapThreshold(rawScoreR, 0.06, 0.92);

  return {
    eyeLSmile: mirror ? scoreR : scoreL,
    eyeRSmile: mirror ? scoreL : scoreR,
  };
}

/**
 * Computes resting-compensated, noise-gated mouth and cheek Live2D parameters from ARKit blendshapes.
 */
export function computeMouthParams(
  bs: Record<string, number>,
  calibration: Partial<FaceCalibrationState>,
  mouthSens: number,
  mirrorSign: number,
): MouthParamsOutput {
  const rawJaw = bs.jawOpen ?? 0;
  const mouthClose = bs.mouthClose ?? 0;
  const effectiveJaw = Math.max(0, rawJaw - (calibration.mouthOpen ?? 0) * 0.85 - mouthClose * 0.45);
  const mouthOpenY =
    effectiveJaw < 0.055 ? 0 : clamp((effectiveJaw - 0.055) * 1.85 * mouthSens, 0, 1);

  const puckerAdj = Math.max(0, (bs.mouthPucker ?? 0) - (calibration.mouthPucker ?? 0) * 0.85);
  const pucker = clamp(remapThreshold(puckerAdj, 0.18, 0.62) * mouthSens, 0, 1);

  const funnelAdj = Math.max(0, (bs.mouthFunnel ?? 0) - (calibration.mouthFunnel ?? 0) * 0.85);
  const funnel = clamp(remapThreshold(funnelAdj, 0.14, 0.6) * mouthSens, 0, 1);

  const smileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
  const smileNorm =
    remapThreshold(Math.max(0, smileAvg - (calibration.mouthSmile ?? 0) * 0.85), 0.1, 0.65) *
    Math.min(1.25, mouthSens);

  const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
  const frownNorm =
    remapThreshold(Math.max(0, frownAvg - (calibration.mouthFrown ?? 0) * 0.85), 0.1, 0.58) *
    Math.min(1.25, mouthSens);

  const mouthForm = clamp(smileNorm * 1.05 - frownNorm * 0.95 - pucker * 0.45, -1, 1);

  const deltaSide = ((bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0)) - (calibration.mouthSide ?? 0) * 0.85;
  const mouthSide = applySignedDeadzone(clamp(deltaSide, -1, 1), 0.1) * 1.25 * mirrorSign;

  const puffAdj = Math.max(0, (bs.cheekPuff ?? 0) - (calibration.cheekPuff ?? 0) * 0.85);
  const cheekPuff = clamp(remapThreshold(puffAdj, 0.16, 0.6), 0, 1);

  const cheek = clamp(0.2 + smileNorm * 0.58 + cheekPuff * 0.3, 0, 1);

  return {
    mouthOpenY: mouthOpenY || 0,
    mouthForm: mouthForm || 0,
    mouthFunnel: funnel || 0,
    mouthPucker: pucker || 0,
    mouthX: clamp(mouthSide, -1, 1) || 0,
    cheekPuff: cheekPuff || 0,
    cheek,
  };
}

const CALIBRATION_KEYS: ReadonlyArray<keyof FaceCalibrationState> = [
  'yaw',
  'pitch',
  'roll',
  'mouthOpen',
  'mouthFrown',
  'mouthSmile',
  'mouthPucker',
  'mouthFunnel',
  'mouthSide',
  'cheekPuff',
  'eyeSquintL',
  'eyeSquintR',
  'browLY',
  'browRY',
  'browLAngle',
  'browRAngle',
  'browLForm',
  'browRForm',
  'gazeX',
  'gazeY',
  'blinkL',
  'blinkR',
  'tx',
];

function clampAutoTarget(s: FaceCalibrationState): FaceCalibrationState {
  return {
    yaw: clamp(s.yaw, -20, 20),
    pitch: clamp(s.pitch, -24, 24),
    roll: clamp(s.roll, -14, 14),
    mouthOpen: clamp(s.mouthOpen, 0, 0.16),
    mouthFrown: clamp(s.mouthFrown, 0, 0.22),
    mouthSmile: clamp(s.mouthSmile, 0, 0.28),
    mouthPucker: clamp(s.mouthPucker, 0, 0.4),
    mouthFunnel: clamp(s.mouthFunnel, 0, 0.25),
    mouthSide: clamp(s.mouthSide, -0.25, 0.25),
    cheekPuff: clamp(s.cheekPuff, 0, 0.22),
    eyeSquintL: clamp(s.eyeSquintL, 0, 0.3),
    eyeSquintR: clamp(s.eyeSquintR, 0, 0.3),
    browLY: clamp(s.browLY, -0.45, 0.45),
    browRY: clamp(s.browRY, -0.45, 0.45),
    browLAngle: clamp(s.browLAngle, -0.45, 0.45),
    browRAngle: clamp(s.browRAngle, -0.45, 0.45),
    browLForm: clamp(s.browLForm, -0.45, 0.45),
    browRForm: clamp(s.browRForm, -0.45, 0.45),
    gazeX: clamp(s.gazeX, -0.45, 0.45),
    gazeY: clamp(s.gazeY, -0.55, 0.55),
    blinkL: clamp(s.blinkL, 0, 0.28),
    blinkR: clamp(s.blinkR, 0, 0.28),
    tx: clamp(s.tx, -25, 25),
  };
}

function clampManualTarget(s: FaceCalibrationState): FaceCalibrationState {
  return {
    yaw: clamp(s.yaw, -38, 38),
    pitch: clamp(s.pitch, -38, 38),
    roll: clamp(s.roll, -25, 25),
    mouthOpen: clamp(s.mouthOpen, 0, 0.22),
    mouthFrown: clamp(s.mouthFrown, 0, 0.3),
    mouthSmile: clamp(s.mouthSmile, 0, 0.4),
    mouthPucker: clamp(s.mouthPucker, 0, 0.5),
    mouthFunnel: clamp(s.mouthFunnel, 0, 0.35),
    mouthSide: clamp(s.mouthSide, -0.35, 0.35),
    cheekPuff: clamp(s.cheekPuff, 0, 0.3),
    eyeSquintL: clamp(s.eyeSquintL, 0, 0.4),
    eyeSquintR: clamp(s.eyeSquintR, 0, 0.4),
    browLY: clamp(s.browLY, -0.65, 0.65),
    browRY: clamp(s.browRY, -0.65, 0.65),
    browLAngle: clamp(s.browLAngle, -0.65, 0.65),
    browRAngle: clamp(s.browRAngle, -0.65, 0.65),
    browLForm: clamp(s.browLForm, -0.65, 0.65),
    browRForm: clamp(s.browRForm, -0.65, 0.65),
    gazeX: clamp(s.gazeX, -0.7, 0.7),
    gazeY: clamp(s.gazeY, -0.7, 0.7),
    blinkL: clamp(s.blinkL, 0, 0.32),
    blinkR: clamp(s.blinkR, 0, 0.32),
    tx: clamp(s.tx, -35, 35),
  };
}

/**
 * Automatically learns resting camera & expression offsets (e.g. top-of-monitor tilt & neutral mouth/brows)
 * from the first 12 calm webcam frames, while supporting instant manual re-centering.
 */
export class AutoNeutralCalibrator {
  private current: FaceCalibrationState = createDefaultCalibration();
  private target: FaceCalibrationState = createDefaultCalibration();
  private sums: FaceCalibrationState = createDefaultCalibration();
  private prevSample: FaceCalibrationSample | null = null;
  private sampleCount = 0;
  private settled = false;
  private manualLocked = false;

  constructor(private readonly targetSamples = 12) {}

  public reset(): void {
    this.current = createDefaultCalibration();
    this.target = createDefaultCalibration();
    this.sums = createDefaultCalibration();
    this.prevSample = null;
    this.sampleCount = 0;
    this.settled = false;
    this.manualLocked = false;
  }

  public hasCalibration(): boolean {
    return this.manualLocked || this.sampleCount >= 3;
  }

  public isSettled(): boolean {
    return this.settled;
  }

  public getState(): FaceCalibrationState {
    return this.current;
  }

  public observe(sample: FaceCalibrationSample, dt: number): FaceCalibrationState {
    if (!this.settled && !this.manualLocked) {
      const calmPose =
        Math.abs(sample.yaw) <= 32 &&
        Math.abs(sample.pitch) <= 32 &&
        Math.abs(sample.roll) <= 22 &&
        sample.blinkL <= 0.45 &&
        sample.blinkR <= 0.45 &&
        sample.mouthOpen <= 0.28 &&
        sample.mouthSmile <= 0.45 &&
        sample.mouthPucker <= 0.55;

      const steadyMotion =
        this.prevSample === null ||
        (Math.abs(sample.yaw - this.prevSample.yaw) <= 3.5 &&
          Math.abs(sample.pitch - this.prevSample.pitch) <= 3.5 &&
          Math.abs(sample.roll - this.prevSample.roll) <= 3.5);

      this.prevSample = sample;

      if (calmPose && steadyMotion) {
        this.sampleCount += 1;
        for (const k of CALIBRATION_KEYS) {
          this.sums[k] += sample[k];
        }
        const mean = createDefaultCalibration();
        for (const k of CALIBRATION_KEYS) {
          mean[k] = this.sums[k] / this.sampleCount;
        }
        if (this.sampleCount >= 3) {
          this.target = clampAutoTarget(mean);
        }
        if (this.sampleCount >= this.targetSamples) {
          this.settled = true;
        }
      }
    }

    const alpha = 1 - Math.exp(-7 * Math.max(0.004, dt));
    let maxDiff = 0;
    for (const k of CALIBRATION_KEYS) {
      const next = lerp(this.current[k], this.target[k], alpha);
      this.current[k] = next;
      maxDiff = Math.max(maxDiff, Math.abs(next - this.target[k]));
    }
    if (maxDiff < 0.002) {
      this.current = { ...this.target };
    }

    return this.current;
  }

  public setManual(sample: FaceCalibrationSample): FaceCalibrationState {
    const clamped = clampManualTarget(sample);
    this.target = clamped;
    this.current = { ...clamped };
    this.prevSample = sample;
    this.sampleCount = Math.max(this.sampleCount, this.targetSamples);
    this.settled = true;
    this.manualLocked = true;
    return this.current;
  }
}
