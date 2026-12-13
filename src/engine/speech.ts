/**
 * 语音朗读引擎（可插拔 Provider）
 *
 * - `browser`：浏览器内置 Web Speech API，零配置、免密钥，但拿不到音频流，
 *   口型由 `viseme.ts` 的文本时间轴驱动，并用 `boundary` 事件重新对齐。
 * - `cloud`：OpenAI 兼容的 `/audio/speech` 接口，拿到真实音频后按实际时长
 *   缩放时间轴，并叠加 AnalyserNode 音量包络，口型最准。
 *
 * 渲染循环每帧调用 `sampleMouth()` 取当前口型，与面捕/音频口型互不干扰。
 */

import {
  buildVisemeTimeline,
  findSegmentAt,
  findSegmentByChar,
  scaleTimeline,
  type Viseme,
  type VisemeTimeline,
} from './viseme';
import {
  buildEmotionTimeline,
  computeSpeechExpressionTarget,
  createNeutralExpressionSample,
  detectSpeechEmotionFromText,
  normalizeSpeechEmotion,
  resolveEmotionAtProgress,
  type EmotionTimelineSegment,
  type SpeechEmotion,
  type SpeechExpressionSample,
} from './speechEmotion';

export type { SpeechEmotion, SpeechExpressionSample } from './speechEmotion';

export type SpeechEngineId = 'browser' | 'cloud';
export type SpeechStatus = 'idle' | 'preparing' | 'speaking' | 'error';
export type SpeechErrorCode = 'unsupported' | 'config' | 'network' | 'timeout' | 'unknown';

export interface SpeechSettings {
  engine: SpeechEngineId;
  /** 语速，1 为正常 */
  rate: number;
  /** 音高，仅浏览器引擎有效 */
  pitch: number;
  /** 浏览器音色 voiceURI，空串表示自动匹配 */
  voiceURI: string;
  cloudBaseUrl: string;
  cloudApiKey: string;
  cloudModel: string;
  cloudVoice: string;
}

export interface MouthShape {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
}

export interface SpeechVoiceOption {
  voiceURI: string;
  label: string;
  lang: string;
  /** 系统本地音色为 true；Chrome 的 Google 网络音色为 false（不触发 boundary 事件） */
  local: boolean;
}

export interface SpeechErrorInfo {
  code: SpeechErrorCode;
  message: string;
}

export interface SpeechEnqueueOptions {
  jobId?: string;
  onEnd?: (reason: 'done' | 'stopped' | 'error') => void;
}

export interface SpeechUiState {
  status: SpeechStatus;
  error: SpeechErrorInfo | null;
  activeEmotion: SpeechEmotion | null;
  queueLength: number;
  settings: SpeechSettings;
  voices: SpeechVoiceOption[];
  browserAvailable: boolean;
}

const STORAGE_KEY = 'live2d-studio-speech';

const DEFAULT_SETTINGS: SpeechSettings = {
  engine: 'browser',
  rate: 1,
  pitch: 1,
  voiceURI: '',
  cloudBaseUrl: 'https://api.openai.com/v1',
  cloudApiKey: '',
  cloudModel: 'tts-1',
  cloudVoice: 'alloy',
};

/** 与 `VOWEL_PRESETS` 保持一致的 AIUEO 口型 */
const VISEME_SHAPES: Record<Viseme, MouthShape> = {
  REST: { open: 0, form: 0.25, funnel: 0, pucker: 0 },
  A: { open: 0.95, form: 0.45, funnel: 0.15, pucker: 0 },
  I: { open: 0.34, form: 1.0, funnel: 0, pucker: 0 },
  U: { open: 0.42, form: -0.45, funnel: 0.55, pucker: 0.92 },
  E: { open: 0.62, form: 0.65, funnel: 0.05, pucker: 0 },
  O: { open: 0.82, form: -0.35, funnel: 0.95, pucker: 0.48 },
};

const START_TIMEOUT_MS = 6000;
const RELEASE_MS = 260;
const EXPR_RELEASE_MS = 900;
/** 合成器状态轮询间隔：用于兜底不触发 onstart / onend 的网络音色 */
const POLL_MS = 60;
/** 已开始朗读后，合成器静默多久视为该分块结束 */
const QUIET_END_MS = 700;
const MAX_START_RETRIES = 3;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

class SpeechError extends Error {
  public readonly code: SpeechErrorCode;

  constructor(code: SpeechErrorCode, message: string) {
    super(message);
    this.name = 'SpeechError';
    this.code = code;
  }
}

function toSpeechError(err: unknown): SpeechErrorInfo {
  if (err instanceof SpeechError) return { code: err.code, message: err.message };
  if (err instanceof Error) return { code: 'unknown', message: err.message };
  return { code: 'unknown', message: String(err) };
}

function loadSettings(): SpeechSettings {
  const base = { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<SpeechSettings>;
    return { ...base, ...parsed };
  } catch {
    return base;
  }
}

function detectLang(text: string): string {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja-JP';
  if (/[\u3400-\u9fff\uf900-\ufaff]/.test(text)) return 'zh-CN';
  return 'en-US';
}

/** 按句切分，规避 Chrome 长句朗读被截断的问题 */
function splitChunks(text: string, maxLen = 110): string[] {
  const out: string[] = [];
  let buf = '';
  for (const ch of Array.from(text)) {
    buf += ch;
    if ('。！？!?;；\n'.includes(ch) || buf.length >= maxLen) {
      out.push(buf);
      buf = '';
    }
  }
  if (buf) out.push(buf);
  return out.filter((s) => s.trim().length > 0);
}

interface SpeechChunk {
  text: string;
  timeline: VisemeTimeline;
}

interface QueuedSpeechItem {
  text: string;
  jobId?: string;
  onEnd?: (reason: 'done' | 'stopped' | 'error') => void;
}

const MAX_SPEECH_QUEUE = 10;
const DOUBLE_SUBMIT_WINDOW_MS = 500;

export class SpeechEngine {
  private settings: SpeechSettings;
  private status: SpeechStatus = 'idle';
  private error: SpeechErrorInfo | null = null;
  private voices: SpeechVoiceOption[] = [];
  private readonly browserAvailable: boolean;
  private readonly listeners = new Set<() => void>();
  private snapshot: SpeechUiState;

  /** 每次 speak/stop 递增，用于丢弃过期的异步回调 */
  private token = 0;

  private timeline: VisemeTimeline | null = null;
  private chunks: SpeechChunk[] = [];
  private chunkIndex = 0;
  private startedAt = 0;
  private shiftMs = 0;
  private endAt = 0;
  private speaking = false;
  private startTimer = 0;
  private startRetries = 0;
  private pollTimer = 0;
  private chunkDone = false;
  /** 分块已提交给合成器、但还没出声（网络音色启动有延迟） */
  private awaitingStart = false;
  /** 当前分块是否收到过 boundary 事件（网络音色通常没有） */
  private chunkHadBoundary = false;
  /** 该音色是否支持 boundary；不支持时用实测语速修正估算时间轴 */
  private voiceHasBoundary = false;
  private paceScale = 1;
  private readonly shape: MouthShape = { open: 0, form: 0.25, funnel: 0, pucker: 0 };
  private emotionTimeline: EmotionTimelineSegment[] = [];
  private currentEmotion: SpeechEmotion = 'santai';
  private exprWeight = 0;
  private readonly exprState: SpeechExpressionSample = createNeutralExpressionSample();
  private readonly exprTarget: SpeechExpressionSample = createNeutralExpressionSample();

  private sharedCtx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private pcm: Uint8Array<ArrayBuffer> | null = null;
  private amplitude = 0;
  private cloudAbort: AbortController | null = null;
  private queue: QueuedSpeechItem[] = [];
  private activeText = '';
  private activeEnqueuedAt = 0;
  private activeOnEnd: ((reason: 'done' | 'stopped' | 'error') => void) | null = null;

  constructor() {
    this.settings = loadSettings();
    this.browserAvailable =
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.SpeechSynthesisUtterance !== 'undefined';

    if (this.browserAvailable) {
      this.refreshVoices();
      const synth = window.speechSynthesis as SpeechSynthesis & {
        addEventListener?: (type: string, listener: () => void) => void;
      };
      synth.addEventListener?.('voiceschanged', this.refreshVoices);
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const unlockAudio = () => {
        if (this.sharedCtx && this.sharedCtx.state === 'suspended') {
          void this.sharedCtx.resume().catch(() => undefined);
        }
      };
      window.addEventListener('pointerdown', unlockAudio, { passive: true });
      window.addEventListener('keydown', unlockAudio, { passive: true });
    }

    this.snapshot = this.buildSnapshot();
  }

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public readonly getSnapshot = (): SpeechUiState => this.snapshot;

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public updateSettings(patch: Partial<SpeechSettings>): void {
    this.settings = { ...this.settings, ...patch };
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // 隐私模式下 localStorage 不可用，忽略
    }
    if (patch.engine && this.status !== 'idle') {
      this.stop();
      return;
    }
    this.emit();
  }

  public async speak(text: string, options?: SpeechEnqueueOptions): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    this.interruptCurrent();
    await this.startUtterance({ text: trimmed, ...options });
  }

  public enqueue(text: string, options?: SpeechEnqueueOptions): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;

    const now = performance.now();
    if (
      !options?.jobId &&
      (this.status === 'preparing' || this.status === 'speaking') &&
      trimmed === this.activeText &&
      now - this.activeEnqueuedAt < DOUBLE_SUBMIT_WINDOW_MS
    ) {
      return false;
    }

    if (this.status === 'idle' || this.status === 'error') {
      void this.startUtterance({ text: trimmed, ...options });
      return true;
    }

    if (this.queue.length >= MAX_SPEECH_QUEUE) {
      const dropped = this.queue.shift();
      dropped?.onEnd?.('stopped');
    }
    this.queue.push({ text: trimmed, ...options });
    this.emit();
    return true;
  }

  public clearQueue(): void {
    if (this.queue.length === 0) return;
    const pending = this.queue.splice(0, this.queue.length);
    this.emit();
    for (const item of pending) {
      item.onEnd?.('stopped');
    }
  }

  public stop(): void {
    const hadQueued = this.queue.length > 0;
    const pending = this.queue.splice(0, this.queue.length);
    const prevOnEnd = this.activeOnEnd;
    this.activeOnEnd = null;
    this.activeText = '';
    this.token += 1;
    this.teardownPlayback();
    this.endAt = performance.now();
    this.chunks = [];
    this.chunkIndex = 0;
    if (this.status !== 'idle') {
      this.setStatus('idle', null);
    } else if (hadQueued) {
      this.emit();
    }
    for (const item of pending) {
      item.onEnd?.('stopped');
    }
    prevOnEnd?.('stopped');
  }

  private interruptCurrent(): void {
    const pending = this.queue.splice(0, this.queue.length);
    const prevOnEnd = this.activeOnEnd;
    this.activeOnEnd = null;
    this.activeText = '';
    this.token += 1;
    this.teardownPlayback();
    this.endAt = performance.now();
    this.chunks = [];
    this.chunkIndex = 0;
    for (const item of pending) {
      item.onEnd?.('stopped');
    }
    prevOnEnd?.('stopped');
  }

  private async startUtterance(item: QueuedSpeechItem): Promise<void> {
    const trimmed = item.text.trim();
    if (!trimmed) {
      item.onEnd?.('done');
      return;
    }

    this.token += 1;
    const token = this.token;
    this.teardownPlayback();
    this.chunks = [];
    this.chunkIndex = 0;
    this.activeText = trimmed;
    this.activeEnqueuedAt = performance.now();
    this.activeOnEnd = item.onEnd ?? null;
    this.paceScale = 1;
    this.voiceHasBoundary = false;
    this.chunkHadBoundary = false;
    this.emotionTimeline = [];
    this.currentEmotion = detectSpeechEmotionFromText(trimmed, this.settings.cloudVoice);
    this.setStatus('preparing', null);

    try {
      if (this.settings.engine === 'cloud') {
        await this.speakCloud(trimmed, token);
      } else {
        await this.speakBrowser(trimmed, token);
      }
    } catch (err) {
      if (token !== this.token) return;
      this.teardownPlayback();
      this.endAt = performance.now();
      const cb = this.activeOnEnd;
      this.activeOnEnd = null;
      this.activeText = '';
      cb?.('error');
      const next = this.queue.shift();
      if (next) {
        void this.startUtterance(next);
      } else {
        this.setStatus('error', toSpeechError(err));
      }
    }
  }

  public sampleExpression(out: SpeechExpressionSample, dtSec: number): boolean {
    const dt = Math.max(0.001, Math.min(dtSec, 0.08));
    const now = performance.now();

    if (
      this.status === 'idle' &&
      !this.speaking &&
      !this.awaitingStart &&
      this.exprWeight <= 0.004 &&
      now > this.endAt + EXPR_RELEASE_MS
    ) {
      this.emotionTimeline = [];
      return false;
    }

    if (this.speaking) {
      const elapsedMs = Math.max(0, now - this.startedAt - this.shiftMs);
      const totalMs = this.timeline?.totalMs ?? 0;
      const progress = totalMs > 0 ? clamp(elapsedMs / totalMs, 0, 1) : 0;
      const emo = resolveEmotionAtProgress(this.emotionTimeline, progress);
      if (emo !== this.currentEmotion) {
        this.currentEmotion = emo;
        this.emit();
      }
      const amp = this.analyser ? this.amplitude : clamp(this.shape.open, 0, 1);
      computeSpeechExpressionTarget(emo, elapsedMs / 1000, amp, this.exprTarget);
    }

    const kWeight = this.speaking ? 7.0 : 2.8;
    const wAlpha = 1 - Math.exp(-kWeight * dt);
    this.exprWeight += ((this.speaking ? 1 : 0) - this.exprWeight) * wAlpha;

    const fAlpha = 1 - Math.exp(-(this.speaking ? 8.0 : 4.0) * dt);
    const hAlpha = 1 - Math.exp(-(this.speaking ? 7.5 : 4.2) * dt);
    const st = this.exprState;
    const tg = this.exprTarget;

    st.emotion = this.speaking ? tg.emotion : st.emotion;
    st.weight = this.exprWeight;
    st.eyeOpenMul += (tg.eyeOpenMul - st.eyeOpenMul) * fAlpha;
    st.eyeSmileAdd += (tg.eyeSmileAdd - st.eyeSmileAdd) * fAlpha;
    st.eyeStarryAdd += (tg.eyeStarryAdd - st.eyeStarryAdd) * fAlpha;
    st.browYAdd += (tg.browYAdd - st.browYAdd) * fAlpha;
    st.browAngleLAdd += (tg.browAngleLAdd - st.browAngleLAdd) * fAlpha;
    st.browAngleRAdd += (tg.browAngleRAdd - st.browAngleRAdd) * fAlpha;
    st.browFormAdd += (tg.browFormAdd - st.browFormAdd) * fAlpha;
    st.cheekAdd += (tg.cheekAdd - st.cheekAdd) * fAlpha;
    st.headYawAdd += (tg.headYawAdd - st.headYawAdd) * hAlpha;
    st.headPitchAdd += (tg.headPitchAdd - st.headPitchAdd) * hAlpha;
    st.headRollAdd += (tg.headRollAdd - st.headRollAdd) * hAlpha;
    st.bodyRollAdd += (tg.bodyRollAdd - st.bodyRollAdd) * hAlpha;

    if (!this.speaking && this.exprWeight <= 0.004) {
      return false;
    }

    Object.assign(out, st);
    return true;
  }

  /**
   * 每帧调用。正在朗读（或收尾的 180ms 内）时返回 true，并把平滑后的口型写入 `out`。
   */
  public sampleMouth(out: MouthShape, dtSec: number): boolean {
    const dt = Math.max(0.001, Math.min(dtSec, 0.08));
    const now = performance.now();
    if (!this.speaking) {
      // 排队等出声时不能清时间轴：网络音色启动慢，清掉后口型就再也不动了
      if (!this.awaitingStart && (!this.timeline || now > this.endAt + RELEASE_MS)) {
        this.timeline = null;
        return false;
      }
    }
    if (!this.timeline && !(this.speaking && this.analyser)) return false;

    let tOpen = 0;
    let tForm = VISEME_SHAPES.REST.form;
    let tFunnel = 0;
    let tPucker = 0;

    if (this.speaking) {
      // 浏览器引擎直接看合成器是否在出声：分块之间、或音频已停但 onend 还没来时立刻闭嘴
      if (this.timeline && this.isAudioAudible()) {
        let elapsed = now - this.startedAt - this.shiftMs;
        const total = this.timeline.totalMs;
        // 估算时间轴跑完了但音频还在播：循环驱动，保证「有声就有口型」，不会提前闭嘴
        if (total > 0 && elapsed > total) elapsed %= total;
        const seg = findSegmentAt(this.timeline, elapsed);
        if (seg) {
          const target = VISEME_SHAPES[seg.viseme];
          tOpen = target.open;
          tForm = target.form;
          tFunnel = target.funnel;
          tPucker = target.pucker;
        }
      }
      if (this.analyser) {
        const amp = this.readAmplitude(dt);
        if (tOpen <= 0.02 && amp >= 0.08) {
          tOpen = clamp(amp * 0.74, 0.08, 0.78);
          tForm = 0.3;
        } else if (amp < 0.06) {
          tOpen *= (amp / 0.06) * 0.35;
        } else {
          tOpen = clamp(tOpen * (0.38 + 0.68 * amp), 0, 0.92);
        }
      }
    }

    const kOpen = this.speaking ? (tOpen > this.shape.open ? 11.5 : 7.5) : 8.0;
    const kShape = this.speaking ? 8.5 : 8.0;
    const alphaOpen = 1 - Math.exp(-kOpen * dt);
    const alphaShape = 1 - Math.exp(-kShape * dt);
    const s = this.shape;
    s.open += (tOpen - s.open) * alphaOpen;
    s.form += (tForm - s.form) * alphaShape;
    s.funnel += (tFunnel - s.funnel) * alphaShape;
    s.pucker += (tPucker - s.pucker) * alphaShape;

    out.open = s.open;
    out.form = s.form;
    out.funnel = s.funnel;
    out.pucker = s.pucker;
    return true;
  }

  /**
   * 当前是否真的有声音在播。云端引擎用 AnalyserNode 判断；
   * 浏览器引擎直接读 `speechSynthesis.speaking`（本地/网络音色都准）。
   */
  private isAudioAudible(): boolean {
    if (this.analyser) return true;
    if (!this.browserAvailable || this.settings.engine !== 'browser') return true;
    return window.speechSynthesis.speaking;
  }

  private buildSnapshot(): SpeechUiState {
    return {
      status: this.status,
      error: this.error,
      activeEmotion: this.status === 'speaking' ? this.currentEmotion : null,
      queueLength: this.queue.length,
      settings: { ...this.settings },
      voices: this.voices,
      browserAvailable: this.browserAvailable,
    };
  }

  private getOrCreateAudioContext(): AudioContext {
    if (this.sharedCtx && this.sharedCtx.state !== 'closed') {
      return this.sharedCtx;
    }
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new SpeechError('unsupported', 'AudioContext unavailable');
    const ctx = new Ctor();
    this.sharedCtx = ctx;
    return ctx;
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }

  private setStatus(status: SpeechStatus, error: SpeechErrorInfo | null): void {
    this.status = status;
    this.error = error;
    this.emit();
  }

  private readonly refreshVoices = (): void => {
    if (!this.browserAvailable) return;
    const list = window.speechSynthesis.getVoices() ?? [];
    this.voices = list.map((v) => ({
      voiceURI: v.voiceURI,
      label: `${v.name} (${v.lang})`,
      lang: v.lang,
      local: v.localService !== false,
    }));
    this.emit();
  };

  private pickVoice(text: string): SpeechSynthesisVoice | null {
    const voices = window.speechSynthesis.getVoices() ?? [];
    if (voices.length === 0) return null;

    const wanted = this.settings.voiceURI;
    if (wanted) {
      const exact = voices.find((v) => v.voiceURI === wanted);
      if (exact) return exact;
    }

    const lang = detectLang(text).slice(0, 2).toLowerCase();
    return (
      voices.find((v) => v.lang.toLowerCase().startsWith(lang) && v.localService) ??
      voices.find((v) => v.lang.toLowerCase().startsWith(lang)) ??
      null
    );
  }

  private armStartTimer(token: number): void {
    this.clearStartTimer();
    this.startTimer = window.setTimeout(() => {
      if (token !== this.token || this.speaking) return;
      const synth = window.speechSynthesis;
      // 网络音色（Chrome 的 Google 语音）启动慢，甚至不触发 onstart：合成器仍在排队就再等一轮
      if (synth.speaking) {
        this.markBrowserStarted(token);
        return;
      }
      if (synth.pending && this.startRetries < MAX_START_RETRIES) {
        this.startRetries += 1;
        this.armStartTimer(token);
        return;
      }
      this.teardownPlayback();
      this.endAt = performance.now();
      this.setStatus('error', { code: 'timeout', message: 'speech start timeout' });
    }, START_TIMEOUT_MS);
  }

  private clearStartTimer(): void {
    if (this.startTimer) {
      window.clearTimeout(this.startTimer);
      this.startTimer = 0;
    }
  }

  /**
   * 标记「已经开始出声」。Chrome 的 Google 网络音色常常不触发 `onstart`，
   * 只靠事件的话口型会完全不动，所以事件、boundary、合成器状态三条路都要认。
   */
  private markBrowserStarted(token: number): void {
    if (token !== this.token) return;
    this.clearStartTimer();
    this.awaitingStart = false;
    if (!this.speaking) {
      this.startedAt = performance.now();
      this.speaking = true;
    }
    if (this.status !== 'speaking') this.setStatus('speaking', null);
  }

  private advanceChunk(token: number): void {
    if (token !== this.token || this.chunkDone) return;
    this.chunkDone = true;
    this.stopWatchdog();

    // 没有 boundary 的音色（Chrome 的 Google 语音）无法逐字对齐，
    // 用这一块「实际时长 / 估算时长」修正后续分块的语速，避免口型越走越快
    const chunk = this.chunks[this.chunkIndex];
    if (chunk && this.speaking && !this.chunkHadBoundary) {
      const actualMs = performance.now() - this.startedAt;
      const expectedMs = chunk.timeline.totalMs;
      if (expectedMs > 0 && actualMs > 200) {
        this.paceScale = clamp(actualMs / expectedMs, 0.6, 2);
      }
    }
    this.voiceHasBoundary = this.chunkHadBoundary;

    this.endAt = performance.now();
    this.chunkIndex += 1;
    this.speakChunk(token);
  }

  /** 轮询 speechSynthesis 状态，兜底缺失的 onstart / onend 事件 */
  private startWatchdog(token: number): void {
    this.stopWatchdog();
    let quietMs = 0;
    this.pollTimer = window.setInterval(() => {
      if (token !== this.token) {
        this.stopWatchdog();
        return;
      }
      const synth = window.speechSynthesis;
      if (!this.speaking) {
        if (synth.speaking) this.markBrowserStarted(token);
        return;
      }
      if (synth.speaking || synth.pending) {
        quietMs = 0;
        return;
      }
      quietMs += POLL_MS;
      if (quietMs >= QUIET_END_MS) this.advanceChunk(token);
    }, POLL_MS);
  }

  private stopWatchdog(): void {
    if (this.pollTimer) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = 0;
    }
  }

  private async speakBrowser(text: string, token: number): Promise<void> {
    if (!this.browserAvailable) {
      throw new SpeechError('unsupported', 'speechSynthesis unavailable');
    }

    this.emotionTimeline = buildEmotionTimeline(text, detectSpeechEmotionFromText(text));
    this.currentEmotion = resolveEmotionAtProgress(this.emotionTimeline, 0);

    const chunks: SpeechChunk[] = [];
    for (const piece of splitChunks(text)) {
      const timeline = await buildVisemeTimeline(piece, this.settings.rate);
      chunks.push({ text: piece, timeline });
    }
    if (token !== this.token) return;

    this.chunks = chunks;
    this.chunkIndex = 0;
    this.timeline = null;
    this.shiftMs = 0;
    this.speaking = false;
    this.speakChunk(token);
  }

  private speakChunk(token: number): void {
    const chunk = this.chunks[this.chunkIndex];
    if (!chunk) {
      this.finish();
      return;
    }

    // 每个分块独立计时：网络音色分块之间会有明显停顿，不能沿用上一块的起点
    this.timeline = this.voiceHasBoundary
      ? chunk.timeline
      : scaleTimeline(chunk.timeline, this.paceScale);
    this.shiftMs = 0;
    this.speaking = false;
    this.awaitingStart = true;
    this.chunkDone = false;
    this.chunkHadBoundary = false;
    this.startRetries = 0;

    const synth = window.speechSynthesis;
    const utter = new SpeechSynthesisUtterance(chunk.text);
    const voice = this.pickVoice(chunk.text);
    if (voice) utter.voice = voice;
    utter.lang = voice?.lang ?? detectLang(chunk.text);
    utter.rate = clamp(this.settings.rate, 0.5, 2);
    utter.pitch = clamp(this.settings.pitch, 0.5, 2);
    utter.volume = 1;

    utter.onstart = () => {
      this.markBrowserStarted(token);
    };

    utter.onboundary = (e: SpeechSynthesisEvent) => {
      if (token !== this.token || typeof e.charIndex !== 'number') return;
      this.markBrowserStarted(token);
      if (!this.speaking || !this.timeline) return;
      this.chunkHadBoundary = true;
      const seg = findSegmentByChar(this.timeline, e.charIndex);
      if (!seg) return;
      const actual = performance.now() - this.startedAt;
      this.shiftMs = actual - seg.startMs;
    };

    utter.onend = () => {
      this.advanceChunk(token);
    };

    utter.onerror = (e: SpeechSynthesisErrorEvent) => {
      if (token !== this.token) return;
      if (e.error === 'canceled' || e.error === 'interrupted') return;
      this.teardownPlayback();
      this.endAt = performance.now();
      this.setStatus('error', { code: 'unknown', message: `speechSynthesis: ${e.error}` });
    };

    this.armStartTimer(token);
    this.startWatchdog(token);
    // cancel() 之后立刻 speak() 在部分 Chromium 版本会被丢弃，延后一拍更稳
    window.setTimeout(() => {
      if (token === this.token) synth.speak(utter);
    }, 30);
  }

  private async speakCloud(text: string, token: number): Promise<void> {
    this.awaitingStart = true;
    const { cloudBaseUrl, cloudApiKey, cloudModel, cloudVoice, rate } = this.settings;
    const base = cloudBaseUrl.trim().replace(/\/+$/, '');
    const key = cloudApiKey.trim();
    if (!base) throw new SpeechError('config', 'missing endpoint');
    const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(base);
    if (!key && !isLocal) throw new SpeechError('config', 'missing API key');

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = `Bearer ${key}`;

    const abort = new AbortController();
    this.cloudAbort = abort;

    const res = await fetch(`${base}/audio/speech`, {
      method: 'POST',
      headers,
      signal: abort.signal,
      body: JSON.stringify({
        model: cloudModel.trim() || 'tts-1',
        voice: cloudVoice.trim() || 'alloy',
        input: text,
        response_format: 'mp3',
        speed: clamp(rate, 0.25, 4),
      }),
    });
    if (token !== this.token) return;

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new SpeechError('network', `HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
    }

    const serverEmotion = normalizeSpeechEmotion(res.headers.get('X-NAE-Emotion'));
    const fallbackEmotion = serverEmotion ?? detectSpeechEmotionFromText(text, cloudVoice);

    const buffer = await res.arrayBuffer();
    if (token !== this.token) return;
    if (this.cloudAbort === abort) {
      this.cloudAbort = null;
    }

    const ctx = this.getOrCreateAudioContext();
    const decoded = await ctx.decodeAudioData(buffer);
    if (token !== this.token) return;

    const baseTimeline = await buildVisemeTimeline(text, rate);
    if (token !== this.token) return;

    const actualMs = decoded.duration * 1000;
    const scaledTimeline =
      baseTimeline.totalMs > 0
        ? scaleTimeline(baseTimeline, actualMs / baseTimeline.totalMs)
        : baseTimeline;

    const source = ctx.createBufferSource();
    source.buffer = decoded;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const pcm = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    const emotionTimeline = buildEmotionTimeline(text, fallbackEmotion);

    if (ctx.state !== 'running') {
      await ctx.resume().catch(() => undefined);
    }
    if (token !== this.token) {
      try {
        source.disconnect();
      } catch {
        // ignore disconnect error on canceled playback
      }
      try {
        analyser.disconnect();
      } catch {
        // ignore disconnect error on canceled playback
      }
      return;
    }

    this.timeline = scaledTimeline;
    this.shiftMs = 0;
    this.source = source;
    this.analyser = analyser;
    this.pcm = pcm;
    this.amplitude = 0;
    this.emotionTimeline = emotionTimeline;
    this.currentEmotion = resolveEmotionAtProgress(emotionTimeline, 0);

    source.onended = () => {
      if (token !== this.token) return;
      this.finish();
    };

    source.start();
    this.startedAt = performance.now();
    this.speaking = true;
    this.awaitingStart = false;
    this.setStatus('speaking', null);
  }

  private readAmplitude(dtSec: number): number {
    if (!this.analyser || !this.pcm) return 0;
    this.analyser.getByteTimeDomainData(this.pcm);
    let sum = 0;
    for (let i = 0; i < this.pcm.length; i++) {
      const n = (this.pcm[i] - 128) / 128;
      sum += n * n;
    }
    const rms = Math.sqrt(sum / this.pcm.length);
    const raw = clamp((rms - 0.015) * 5.2, 0, 1);
    const kAmp = raw > this.amplitude ? 13 : 6.5;
    const a = 1 - Math.exp(-kAmp * Math.max(0.001, dtSec));
    this.amplitude += (raw - this.amplitude) * a;
    return this.amplitude;
  }

  private finish(): void {
    this.token += 1;
    this.teardownPlayback();
    this.chunks = [];
    this.chunkIndex = 0;
    const cb = this.activeOnEnd;
    this.activeOnEnd = null;
    this.activeText = '';
    cb?.('done');

    const next = this.queue.shift();
    if (next) {
      void this.startUtterance(next);
      return;
    }

    this.endAt = performance.now();
    this.setStatus('idle', null);
  }

  private teardownPlayback(): void {
    this.clearStartTimer();
    this.stopWatchdog();

    if (this.cloudAbort) {
      try {
        this.cloudAbort.abort();
      } catch {
        // ignore abort error
      }
      this.cloudAbort = null;
    }

    if (this.browserAvailable) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // 忽略
      }
    }

    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
      } catch {
        // 尚未 start 时 stop() 会抛错，忽略
      }
      try {
        this.source.disconnect();
      } catch {
        // ignore
      }
      this.source = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // ignore
      }
      this.analyser = null;
    }
    this.pcm = null;

    this.speaking = false;
    this.awaitingStart = false;
    this.amplitude = 0;
  }
}

let instance: SpeechEngine | null = null;

export function getSpeechEngine(): SpeechEngine {
  if (!instance) instance = new SpeechEngine();
  return instance;
}
