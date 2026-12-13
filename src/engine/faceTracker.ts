import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import type { FaceTrackingConfig, ParamId, ParamValues, TrackingTelemetry } from '../types/live2d';
import { OneEuroFilter } from './bezierWarp';
import {
  AutoNeutralCalibrator,
  computeBrowParams,
  computeEyeSmileParams,
  computeMouthParams,
  computeRawBrowChannels,
  extractFallbackHeadPoseFromLandmarks,
  extractHeadPoseFromMatrix,
  mapHeadAnglesToLive2D,
  type FaceCalibrationSample,
} from './facePose';
import { computeEyeAndGazeParams, computeRawGaze } from './petFaceCompensation';

const WASM_LOCAL = './mediapipe/wasm';
const MODEL_LOCAL = './mediapipe/face_landmarker.task';
const FACE_LOSS_HOLD_MS = 350;

const NEUTRAL_FACE_TARGET: Partial<ParamValues> = {
  ParamAngleX: 0,
  ParamAngleY: 0,
  ParamAngleZ: 0,
  ParamBodyAngleX: 0,
  ParamBodyAngleY: 0,
  ParamBodyAngleZ: 0,
  ParamEyeLOpen: 1,
  ParamEyeROpen: 1,
  ParamEyeLSmile: 0,
  ParamEyeRSmile: 0,
  ParamEyeBallX: 0,
  ParamEyeBallY: 0,
  ParamBrowLY: 0,
  ParamBrowRY: 0,
  ParamBrowLAngle: 0,
  ParamBrowRAngle: 0,
  ParamBrowLForm: 0,
  ParamBrowRForm: 0,
  ParamMouthOpenY: 0,
  ParamMouthForm: 0,
  ParamMouthFunnel: 0,
  ParamMouthPucker: 0,
  ParamMouthX: 0,
  ParamCheekPuff: 0,
  ParamCheek: 0.2,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Commercial VBridger-style ARKit 52 Blendshape Tracker powered by MediaPipe + One-Euro Filters.
 */
export class WebcamFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private sessionSeq = 0;
  private lastVideoTime = -1;
  private lastStepMs = performance.now();
  private lastFilterMs = performance.now();
  private lastFaceSeenMs = 0;
  private frameCounter = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;

  private calibrator = new AutoNeutralCalibrator();
  private lastRawPose: FaceCalibrationSample | null = null;
  private latestTarget: Partial<ParamValues> | null = null;
  private filters = new Map<ParamId, OneEuroFilter>();
  private smoothed: Partial<ParamValues> = {};
  private latestLandmarks: Array<{ x: number; y: number; z: number }> = [];

  private resetTrackingState(): void {
    this.calibrator.reset();
    this.lastRawPose = null;
    this.latestTarget = null;
    this.lastFaceSeenMs = 0;
    this.lastVideoTime = -1;
    this.filters.clear();
    this.smoothed = {};
    this.latestLandmarks = [];
  }

  public async start(
    videoEl: HTMLVideoElement,
    unsupportedMessage = 'Camera access is unavailable.'
  ): Promise<void> {
    this.stop();
    const session = this.sessionSeq;
    this.video = videoEl;

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(unsupportedMessage);
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user',
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      if (session !== this.sessionSeq) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.stream = stream;
      await this.attachVideo(this.video);
      if (session !== this.sessionSeq) return;

      if (!this.landmarker) {
        const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
        if (session !== this.sessionSeq) return;
        const fileset = await FilesetResolver.forVisionTasks(WASM_LOCAL);
        if (session !== this.sessionSeq) return;

        const createLandmarker = (delegate: 'GPU' | 'CPU') =>
          FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_LOCAL, delegate },
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: true,
            runningMode: 'VIDEO',
            numFaces: 1,
          });

        let landmarker: FaceLandmarker;
        try {
          landmarker = await createLandmarker('GPU');
        } catch {
          if (session !== this.sessionSeq) return;
          landmarker = await createLandmarker('CPU');
        }
        if (session !== this.sessionSeq) {
          landmarker.close();
          return;
        }
        this.landmarker = landmarker;
      }

      this.running = true;
      const now = performance.now();
      this.lastStepMs = now;
      this.lastFilterMs = now;
      this.fpsTimestamp = now;
      this.frameCounter = 0;
      this.currentFps = 0;
    } catch (err) {
      if (session !== this.sessionSeq) return;
      this.stop();
      throw err;
    }
  }

  public async attachVideo(videoEl: HTMLVideoElement): Promise<void> {
    if (this.video !== videoEl) {
      if (this.video) this.video.srcObject = null;
      this.video = videoEl;
    }

    const stream = this.stream;
    if (!stream || videoEl.srcObject === stream) return;
    this.lastVideoTime = -1;
    videoEl.srcObject = stream;
    try {
      await videoEl.play();
    } catch (err) {
      // Detaching a video during a stop or layout switch can interrupt play().
      if (this.video === videoEl && this.stream === stream) throw err;
    }
  }

  public stop(): void {
    this.sessionSeq++;
    this.running = false;
    this.resetTrackingState();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }

  public calibrateNeutral(): void {
    if (this.lastRawPose) {
      this.calibrator.setManual(this.lastRawPose);
    } else {
      this.calibrator.reset();
    }
  }

  public getLandmarks(): Array<{ x: number; y: number; z: number }> {
    return this.latestLandmarks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  private applyOneEuro(target: Partial<ParamValues>, dt: number, config: FaceTrackingConfig): void {
    // Three-tier One-Euro Adaptive Low-Pass Filtering running at display refresh rate (60-120 FPS)
    const baseMinCutoff = 0.65 + (1 - config.smoothing) * 3.8;
    const baseBeta = 0.02 + (1 - config.smoothing) * 0.14;

    for (const key of Object.keys(target) as ParamId[]) {
      const val = target[key]!;
      let f = this.filters.get(key);
      let minC: number;
      let beta: number;
      if (key === 'ParamEyeLOpen' || key === 'ParamEyeROpen' || key === 'ParamMouthOpenY') {
        minC = baseMinCutoff * 1.55;
        beta = baseBeta * 1.7;
      } else if (
        key === 'ParamAngleX' ||
        key === 'ParamAngleY' ||
        key === 'ParamAngleZ' ||
        key === 'ParamBodyAngleX' ||
        key === 'ParamBodyAngleY' ||
        key === 'ParamBodyAngleZ' ||
        key === 'ParamEyeBallX' ||
        key === 'ParamEyeBallY'
      ) {
        minC = baseMinCutoff * 0.85;
        beta = baseBeta * 0.95;
      } else {
        minC = Math.max(0.35, baseMinCutoff * 0.45);
        beta = baseBeta * 0.55;
      }
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      this.smoothed[key] = f.filter(val, dt);
    }
  }

  private easeTargetTowardNeutral(dt: number): void {
    if (!this.latestTarget) return;
    const alpha = 1 - Math.exp(-4.5 * dt);
    for (const key of Object.keys(NEUTRAL_FACE_TARGET) as ParamId[]) {
      const rest = NEUTRAL_FACE_TARGET[key]!;
      const cur = this.latestTarget[key] ?? rest;
      this.latestTarget[key] = lerp(cur, rest, alpha);
    }
  }

  public step(
    config: FaceTrackingConfig,
    options?: { petEyeCompensation?: boolean; studioEyeCompensation?: boolean }
  ): { params: Partial<ParamValues> | null; telemetry: TrackingTelemetry } {
    if (!this.running || !this.video || !this.landmarker || this.video.readyState < 2) {
      return {
        params: null,
        telemetry: {
          active: this.running,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
        },
      };
    }

    const now = performance.now();
    const renderDt = Math.min(Math.max((now - this.lastFilterMs) / 1000, 0.004), 0.1);
    this.lastFilterMs = now;

    if (this.video.currentTime !== this.lastVideoTime) {
      const inferDt = Math.min(Math.max((now - this.lastStepMs) / 1000, 0.004), 0.1);
      this.lastStepMs = now;
      this.lastVideoTime = this.video.currentTime;
      this.frameCounter++;
      if (now - this.fpsTimestamp >= 1000) {
        this.currentFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTimestamp));
        this.frameCounter = 0;
        this.fpsTimestamp = now;
      }

      const result = this.landmarker.detectForVideo(this.video, now);
      const hasFace = Boolean(result.faceLandmarks && result.faceLandmarks.length > 0);

      if (!hasFace) {
        this.latestLandmarks = [];
      } else {
        this.latestLandmarks = result.faceLandmarks[0];
        this.lastFaceSeenMs = now;

        const bs: Record<string, number> = {};
        if (result.faceBlendshapes && result.faceBlendshapes[0]) {
          for (const cat of result.faceBlendshapes[0].categories) {
            bs[cat.categoryName] = cat.score;
          }
        }

        const matrix = result.facialTransformationMatrixes?.[0]?.data;
        const rawPose =
          matrix && matrix.length >= 12
            ? extractHeadPoseFromMatrix(matrix)
            : extractFallbackHeadPoseFromLandmarks(this.latestLandmarks);

        const blinkL = bs.eyeBlinkLeft ?? 0;
        const blinkR = bs.eyeBlinkRight ?? 0;
        const wideL = bs.eyeWideLeft ?? 0;
        const wideR = bs.eyeWideRight ?? 0;
        const lookOutL = bs.eyeLookOutLeft ?? 0;
        const lookInL = bs.eyeLookInLeft ?? 0;
        const lookOutR = bs.eyeLookOutRight ?? 0;
        const lookInR = bs.eyeLookInRight ?? 0;
        const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
        const lookDownL = bs.eyeLookDownLeft ?? 0;
        const lookDownR = bs.eyeLookDownRight ?? 0;
        const lookDown = (lookDownL + lookDownR) * 0.5;
        const smileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
        const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
        const rawBrows = computeRawBrowChannels(bs);

        const { rawGazeX, rawGazeY } = computeRawGaze({
          lookOutL,
          lookInL,
          lookOutR,
          lookInR,
          lookUp,
          lookDown,
        });

        const rawSample: FaceCalibrationSample = {
          yaw: rawPose.yawRight,
          pitch: rawPose.pitchUp,
          roll: rawPose.rollCCW,
          mouthOpen: bs.jawOpen ?? 0,
          mouthFrown: frownAvg,
          mouthSmile: smileAvg,
          mouthPucker: bs.mouthPucker ?? 0,
          mouthFunnel: bs.mouthFunnel ?? 0,
          mouthSide: (bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0),
          cheekPuff: bs.cheekPuff ?? 0,
          eyeSquintL: bs.eyeSquintLeft ?? 0,
          eyeSquintR: bs.eyeSquintRight ?? 0,
          browLY: rawBrows.browLY,
          browRY: rawBrows.browRY,
          browLAngle: rawBrows.browLAngle,
          browRAngle: rawBrows.browRAngle,
          browLForm: rawBrows.browLForm,
          browRForm: rawBrows.browRForm,
          gazeX: rawGazeX,
          gazeY: rawGazeY,
          blinkL,
          blinkR,
          tx: rawPose.tx,
        };
        this.lastRawPose = rawSample;
        const cal = this.calibrator.observe(rawSample, inferDt);
        const hasCal = this.calibrator.hasCalibration();

        const eyeSens = config.eyeSensitivity;
        const mouthSens = config.mouthSensitivity;
        const mirrorSign = config.mirror ? -1 : 1;

        const head = mapHeadAnglesToLive2D(rawPose, cal, config);
        const eyeGaze = computeEyeAndGazeParams({
          blinkL,
          blinkR,
          wideL,
          wideR,
          lookOutL,
          lookInL,
          lookOutR,
          lookInR,
          lookUp,
          lookDown,
          lookDownL,
          lookDownR,
          eyeSensitivity: eyeSens,
          mirror: config.mirror,
          petMode: Boolean(options?.petEyeCompensation),
          studioCompensation: Boolean(options?.studioEyeCompensation),
          calibrationGazeX: hasCal ? cal.gazeX : undefined,
          calibrationGazeY: hasCal ? cal.gazeY : undefined,
          calibrationBlinkL: hasCal ? cal.blinkL : undefined,
          calibrationBlinkR: hasCal ? cal.blinkR : undefined,
        });
        const mouth = computeMouthParams(bs, cal, mouthSens, mirrorSign);
        const eyeSmile = computeEyeSmileParams(bs, cal, config.mirror);
        const brows = computeBrowParams(bs, cal, config.mirror);

        this.latestTarget = {
          ParamAngleX: head.yawDeg,
          ParamAngleY: head.pitchDeg,
          ParamAngleZ: head.rollDeg,
          ParamBodyAngleX: head.bodyAngleX,
          ParamBodyAngleY: head.bodyAngleY,
          ParamBodyAngleZ: head.bodyAngleZ,
          ParamEyeLOpen: eyeGaze.eyeLOpen,
          ParamEyeROpen: eyeGaze.eyeROpen,
          ParamEyeLSmile: eyeSmile.eyeLSmile,
          ParamEyeRSmile: eyeSmile.eyeRSmile,
          ParamEyeBallX: eyeGaze.gazeX,
          ParamEyeBallY: eyeGaze.gazeY,
          ParamBrowLY: brows.browLY,
          ParamBrowRY: brows.browRY,
          ParamBrowLAngle: brows.browLAngle,
          ParamBrowRAngle: brows.browRAngle,
          ParamBrowLForm: brows.browLForm,
          ParamBrowRForm: brows.browRForm,
          ParamMouthOpenY: mouth.mouthOpenY,
          ParamMouthForm: mouth.mouthForm,
          ParamMouthFunnel: mouth.mouthFunnel,
          ParamMouthPucker: mouth.mouthPucker,
          ParamMouthX: mouth.mouthX,
          ParamCheekPuff: mouth.cheekPuff,
          ParamCheek: mouth.cheek,
        };
      }
    }

    const faceDetected = this.latestLandmarks.length > 0;
    if (!faceDetected) {
      if (this.latestTarget && now - this.lastFaceSeenMs >= FACE_LOSS_HOLD_MS) {
        this.easeTargetTowardNeutral(renderDt);
      }
      if (this.latestTarget) {
        this.applyOneEuro(this.latestTarget, renderDt, config);
        return {
          params: this.smoothed,
          telemetry: {
            active: true,
            fps: this.currentFps,
            faceDetected: false,
            confidence: 0,
            headYaw: this.smoothed.ParamAngleX ?? 0,
            headPitch: this.smoothed.ParamAngleY ?? 0,
            headRoll: this.smoothed.ParamAngleZ ?? 0,
            jawOpen: this.smoothed.ParamMouthOpenY ?? 0,
            eyeBlinkL: 0,
            eyeBlinkR: 0,
          },
        };
      }
      return {
        params: null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
        },
      };
    }

    if (this.latestTarget) {
      this.applyOneEuro(this.latestTarget, renderDt, config);
    }

    return {
      params: Object.keys(this.smoothed).length ? this.smoothed : null,
      telemetry: {
        active: true,
        fps: this.currentFps,
        faceDetected: true,
        confidence: 0.97,
        headYaw: this.smoothed.ParamAngleX ?? 0,
        headPitch: this.smoothed.ParamAngleY ?? 0,
        headRoll: this.smoothed.ParamAngleZ ?? 0,
        jawOpen: this.smoothed.ParamMouthOpenY ?? 0,
        eyeBlinkL: this.lastRawPose?.blinkL ?? 0,
        eyeBlinkR: this.lastRawPose?.blinkR ?? 0,
      },
    };
  }
}

export class AudioLipSyncAnalyzer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private smoothVol = 0;
  private sessionSeq = 0;

  public async start(): Promise<void> {
    this.stop();
    const seq = ++this.sessionSeq;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    if (seq !== this.sessionSeq) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    src.connect(this.analyser);
    this.data = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
  }

  public isRunning(): boolean {
    return this.stream !== null && this.analyser !== null;
  }

  public stop(): void {
    this.sessionSeq++;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.data = null;
    this.smoothVol = 0;
  }

  public getMouthOpen(): number {
    if (!this.analyser || !this.data) return 0;
    this.analyser.getByteTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i++) {
      const n = (this.data[i] - 128) / 128;
      sum += n * n;
    }
    const rms = Math.sqrt(sum / this.data.length);
    const raw = clamp((rms - 0.018) * 6.5, 0, 1);
    this.smoothVol += (raw - this.smoothVol) * 0.38;
    return this.smoothVol;
  }
}
