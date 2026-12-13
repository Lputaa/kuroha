export interface EyeGazeRawInput {
  blinkL: number;
  blinkR: number;
  wideL: number;
  wideR: number;
  lookOutL: number;
  lookInL: number;
  lookOutR: number;
  lookInR: number;
  lookUp: number;
  lookDown: number;
  lookDownL?: number;
  lookDownR?: number;
  eyeSensitivity: number;
  mirror: boolean;
  petMode: boolean;
  studioCompensation?: boolean;
  calibrationGazeX?: number;
  calibrationGazeY?: number;
  calibrationBlink?: number;
  calibrationBlinkL?: number;
  calibrationBlinkR?: number;
}

export interface EyeGazeOutput {
  eyeLOpen: number;
  eyeROpen: number;
  gazeX: number;
  gazeY: number;
  rawGazeX: number;
  rawGazeY: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function remapDeadzone(value: number, floor: number, ceil: number): number {
  if (value <= floor) return 0;
  if (ceil <= floor) return 1;
  return clamp((value - floor) / (ceil - floor), 0, 1);
}

function applySoftDeadzone(value: number, deadzone: number, innerSlope = 0.14): number {
  const abs = Math.abs(value);
  const sign = value < 0 ? -1 : 1;
  if (abs <= deadzone) {
    return value * innerSlope;
  }
  const innerEnd = deadzone * innerSlope;
  const excess = (abs - deadzone) / Math.max(0.001, 1 - deadzone);
  return sign * clamp(innerEnd + excess * (1 - innerEnd), 0, 1);
}

export function computeRawGaze(input: {
  lookOutL: number;
  lookInL: number;
  lookOutR: number;
  lookInR: number;
  lookUp: number;
  lookDown: number;
}): { rawGazeX: number; rawGazeY: number } {
  return {
    rawGazeX: ((input.lookOutR - input.lookInR) + (input.lookInL - input.lookOutL)) * 0.95,
    rawGazeY: (input.lookUp - input.lookDown) * 1.35,
  };
}

/**
 * Compute Live2D eye-open and pupil gaze parameters from raw ARKit blendshapes.
 * In `petMode`, applies per-eye downward-gaze blink deadzone compensation,
 * smart symmetric blink alignment (keeping intentional single-eye winks intact),
 * and soft gaze centering so looking down-right at a desktop pet stays natural.
 */
export function computeEyeAndGazeParams(input: EyeGazeRawInput): EyeGazeOutput {
  const mirrorSign = input.mirror ? -1 : 1;
  const eyeSens = input.eyeSensitivity;

  const { rawGazeX, rawGazeY } = computeRawGaze(input);

  if (!input.petMode && !input.studioCompensation) {
    const rawEyeOpenL = clamp(1 - input.blinkL * 1.38 * eyeSens + input.wideL * 0.42, 0, 1.25);
    const rawEyeOpenR = clamp(1 - input.blinkR * 1.38 * eyeSens + input.wideR * 0.42, 0, 1.25);
    return {
      eyeLOpen: input.mirror ? rawEyeOpenR : rawEyeOpenL,
      eyeROpen: input.mirror ? rawEyeOpenL : rawEyeOpenR,
      gazeX: clamp(rawGazeX * eyeSens * mirrorSign, -1, 1),
      gazeY: clamp(rawGazeY * eyeSens, -1, 1),
      rawGazeX,
      rawGazeY,
    };
  }

  const isStudioMode = !input.petMode;

  // Pet / Studio mode: per-eye lookDown & calibration floor so asymmetric camera angle doesn't skew L vs R
  const lookDownL = input.lookDownL ?? input.lookDown;
  const lookDownR = input.lookDownR ?? input.lookDown;
  const calBlinkL = clamp(input.calibrationBlinkL ?? input.calibrationBlink ?? 0, 0, 0.28);
  const calBlinkR = clamp(input.calibrationBlinkR ?? input.calibrationBlink ?? 0, 0, 0.28);

  const blinkFloorL = isStudioMode
    ? clamp(0.13 + lookDownL * 0.16 + calBlinkL * 0.42, 0.13, 0.34)
    : clamp(0.16 + lookDownL * 0.20 + calBlinkL * 0.35, 0.16, 0.36);
  const blinkFloorR = isStudioMode
    ? clamp(0.13 + lookDownR * 0.16 + calBlinkR * 0.42, 0.13, 0.34)
    : clamp(0.16 + lookDownR * 0.20 + calBlinkR * 0.35, 0.16, 0.36);
  const blinkCeil = isStudioMode ? 0.56 : 0.58;

  let adjBlinkL = remapDeadzone(input.blinkL, blinkFloorL, blinkCeil);
  let adjBlinkR = remapDeadzone(input.blinkR, blinkFloorR, blinkCeil);

  // Align L/R blink granularity smoothly during normal blinks & open states while preserving winks
  const diff = Math.abs(adjBlinkL - adjBlinkR);
  const syncStrength = 1 - clamp((diff - 0.22) / 0.24, 0, 1); // 1 when diff <= 0.22, 0 when diff >= 0.46 (wink)
  if (syncStrength > 0) {
    const minB = Math.min(adjBlinkL, adjBlinkR);
    const maxB = Math.max(adjBlinkL, adjBlinkR);
    // Favor wide-open when relaxed (minB near 0 & maxB mild), and crisp full closure when blinking
    const closeBias = clamp((maxB - 0.22) / 0.35, 0, 1);
    const targetBlink = lerp(minB, maxB, closeBias);
    adjBlinkL = lerp(adjBlinkL, targetBlink, syncStrength);
    adjBlinkR = lerp(adjBlinkR, targetBlink, syncStrength);
  }

  const blinkMult = isStudioMode ? 1.14 : 1.15;
  const wideMult = isStudioMode ? 0.36 : 0.34;
  const maxOpen = isStudioMode ? 1.22 : 1.2;
  const adjWideL = isStudioMode ? Math.max(0, input.wideL - 0.1) : input.wideL;
  const adjWideR = isStudioMode ? Math.max(0, input.wideR - 0.1) : input.wideR;
  const rawEyeOpenL = clamp(1 - adjBlinkL * blinkMult * eyeSens + adjWideL * wideMult, 0, maxOpen);
  const rawEyeOpenR = clamp(1 - adjBlinkR * blinkMult * eyeSens + adjWideR * wideMult, 0, maxOpen);

  // Gaze centering: lift default top-webcam downward pitch unless user explicitly calibrated posture
  const defaultGazeYLift = isStudioMode ? 0.16 : 0.36;
  const centeredGazeX =
    input.calibrationGazeX !== undefined ? rawGazeX - input.calibrationGazeX : rawGazeX;
  const centeredGazeY =
    input.calibrationGazeY !== undefined
      ? rawGazeY - input.calibrationGazeY
      : rawGazeY + defaultGazeYLift;

  const gazeDeadzone = isStudioMode ? 0.12 : 0.24;
  const gazeInnerSlope = isStudioMode ? 0.30 : 0.14;
  const gazeXScale = isStudioMode ? 0.92 : 0.85;
  const gazeYScale = isStudioMode ? 0.92 : 0.82;

  const gazeX = clamp(
    applySoftDeadzone(clamp(centeredGazeX * gazeXScale * eyeSens, -1, 1), gazeDeadzone, gazeInnerSlope) *
      mirrorSign,
    -1,
    1,
  );
  const gazeY = clamp(
    applySoftDeadzone(clamp(centeredGazeY * gazeYScale * eyeSens, -1, 1), gazeDeadzone, gazeInnerSlope),
    -1,
    1,
  );

  return {
    eyeLOpen: input.mirror ? rawEyeOpenR : rawEyeOpenL,
    eyeROpen: input.mirror ? rawEyeOpenL : rawEyeOpenR,
    gazeX,
    gazeY,
    rawGazeX,
    rawGazeY,
  };
}
