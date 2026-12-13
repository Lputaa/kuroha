/**
 * Pure parametric kinematics for Pro VTuber split-lip Live2D mouth rigs.
 * Computes lip aperture curves, cavity scaling, corner pinching, and interior
 * fade weights without allocating per frame.
 */

export interface SplitLipParams {
  mouthOpen: number;
  mouthForm: number;
  mouthFunnel: number;
  mouthPucker: number;
  mouthX: number;
}

export interface SplitLipMetrics {
  scaleX: number;
  shiftX: number;
  totalAperture: number;
  upperShare: number;
  lowerShare: number;
  roundMix: number;
  cavityOpacity: number;
  skinOpacity: number;
  upperTeethOpacity: number;
  lowerTeethOpacity: number;
  tongueOpacity: number;
}

export interface SplitLipSample {
  yMid: number;
  yUpper: number;
  yLower: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes frame-level horizontal scaling, aperture height, jaw split ratio, and layer opacities.
 */
export function computeSplitLipMetrics(
  p: SplitLipParams,
  halfW: number,
  out: SplitLipMetrics,
): SplitLipMetrics {
  const open = clamp(p.mouthOpen, 0, 1);
  const form = clamp(p.mouthForm, -1, 1);
  const funnel = clamp(p.mouthFunnel, 0, 1);
  const pucker = clamp(p.mouthPucker, 0, 1);
  const mx = clamp(p.mouthX, -1, 1);

  const smile = Math.max(0, form);
  const frown = Math.max(0, -form);
  const oFocus = smoothstep(0.35, 0.92, funnel);

  const rawScaleX = 0.98 + smile * 0.19 - frown * 0.12 - funnel * 0.30 - pucker * 0.34;
  out.scaleX = clamp(rawScaleX * (1 - oFocus * 0.154), 0.38, 1.20);
  out.shiftX = mx * 0.30 * halfW;

  const roundBoost = funnel * 0.16 - pucker * 0.10;
  const apertureScale = 1.24 + (0.846 - 1.24) * oFocus;
  out.totalAperture =
    open > 0.001 ? halfW * apertureScale * (0.08 + open * (0.86 + roundBoost)) : 0;
  out.roundMix = clamp(funnel * 0.65 + pucker * 0.35 + frown * 0.45, 0, 1);
  out.upperShare = 0.17 + out.roundMix * 0.27;
  out.lowerShare = 1.0 - out.upperShare;

  out.cavityOpacity = smoothstep(0.015, 0.065, open);
  out.skinOpacity = smoothstep(0.01, 0.06, open);
  out.tongueOpacity = smoothstep(0.02, 0.08, open);
  out.upperTeethOpacity =
    smoothstep(0.02, 0.08, open) * clamp(1 - pucker * 0.55 - funnel * 0.25, 0.30, 1.0);
  out.lowerTeethOpacity =
    smoothstep(0.08, 0.22, open) * clamp(1 - pucker * 0.72 - funnel * 0.50, 0.0, 1.0);

  return out;
}

/**
 * Evaluates upper and lower lip Y curves at normalized horizontal coordinate `sRaw` in `[-1, 1]`.
 */
export function sampleSplitLipCurve(
  sRaw: number,
  cy: number,
  halfW: number,
  p: SplitLipParams,
  metrics: SplitLipMetrics,
  out: SplitLipSample,
): SplitLipSample {
  const s = clamp(sRaw, -1, 1);
  const s2 = s * s;
  const arch = 1 - s2;
  const archBroad = Math.pow(Math.max(0, 1 - s2), 0.52);

  const open = clamp(p.mouthOpen, 0, 1);
  const form = clamp(p.mouthForm, -1, 1);
  const funnel = clamp(p.mouthFunnel, 0, 1);
  const mx = clamp(p.mouthX, -1, 1);

  const cornerLift = -(form * 0.21 * halfW) * s2;
  const smirkTilt = -(mx * 0.13 * halfW) * s;
  const cupidBow =
    0.042 * halfW * (1 - s2) * (1 - open * 0.55) * (1 - funnel * 0.7);

  const yMid = cy + cornerLift + smirkTilt + cupidBow;
  const upperProfile =
    arch * (1 - metrics.roundMix * 0.45) + archBroad * (metrics.roundMix * 0.45);
  const lowerProfile = arch * 0.38 + archBroad * 0.62;
  const upperSmileDip =
    Math.max(0, form) * open * (0.055 * halfW) * (1 - s2);

  let yUpper = yMid - metrics.totalAperture * metrics.upperShare * upperProfile + upperSmileDip;
  let yLower = yMid + metrics.totalAperture * metrics.lowerShare * lowerProfile;

  if (yLower < yUpper) {
    const mid = (yUpper + yLower) * 0.5;
    yUpper = mid;
    yLower = mid;
  }

  out.yMid = yMid;
  out.yUpper = yUpper;
  out.yLower = yLower;
  return out;
}
