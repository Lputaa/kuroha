import type { ParamValues } from '../types/live2d';

export type SpeechEmotion = 'santai' | 'ceria' | 'tanya' | 'sedih' | 'kaget';

export interface EmotionTimelineSegment {
  emotion: SpeechEmotion;
  startRatio: number;
  endRatio: number;
}

export interface SpeechExpressionSample {
  weight: number;
  emotion: SpeechEmotion;
  eyeOpenMul: number;
  eyeSmileAdd: number;
  eyeStarryAdd: number;
  browYAdd: number;
  browAngleLAdd: number;
  browAngleRAdd: number;
  browFormAdd: number;
  cheekAdd: number;
  headYawAdd: number;
  headPitchAdd: number;
  headRollAdd: number;
  bodyRollAdd: number;
}

interface SpeechEmotionProfile {
  eyeOpenMul: number;
  eyeSmileAdd: number;
  eyeStarryAdd: number;
  browYAdd: number;
  browAngleL: number;
  browAngleR: number;
  browFormAdd: number;
  cheekAdd: number;
  pitchBias: number;
  rollBias: number;
  liveliness: number;
}

const SPEECH_EMOTION_PROFILES: Record<SpeechEmotion, SpeechEmotionProfile> = {
  santai: {
    eyeOpenMul: 1.0,
    eyeSmileAdd: 0.04,
    eyeStarryAdd: 0,
    browYAdd: 0,
    browAngleL: 0,
    browAngleR: 0,
    browFormAdd: 0,
    cheekAdd: 0,
    pitchBias: 0,
    rollBias: 0,
    liveliness: 0.65,
  },
  ceria: {
    eyeOpenMul: 0.96,
    eyeSmileAdd: 0.56,
    eyeStarryAdd: 0.22,
    browYAdd: 0.36,
    browAngleL: 0.18,
    browAngleR: 0.18,
    browFormAdd: 0.28,
    cheekAdd: 0.42,
    pitchBias: 1.8,
    rollBias: 3.2,
    liveliness: 1.25,
  },
  tanya: {
    eyeOpenMul: 1.05,
    eyeSmileAdd: 0.04,
    eyeStarryAdd: 0,
    browYAdd: 0.34,
    browAngleL: 0.30,
    browAngleR: -0.10,
    browFormAdd: 0.18,
    cheekAdd: 0.08,
    pitchBias: 1.2,
    rollBias: 7.5,
    liveliness: 0.90,
  },
  sedih: {
    eyeOpenMul: 0.76,
    eyeSmileAdd: 0.0,
    eyeStarryAdd: 0,
    browYAdd: -0.22,
    browAngleL: 0.44,
    browAngleR: 0.44,
    browFormAdd: -0.18,
    cheekAdd: 0.18,
    pitchBias: -4.2,
    rollBias: -4.6,
    liveliness: 0.52,
  },
  kaget: {
    eyeOpenMul: 1.16,
    eyeSmileAdd: 0.08,
    eyeStarryAdd: 0.72,
    browYAdd: 0.68,
    browAngleL: 0.28,
    browAngleR: 0.28,
    browFormAdd: 0.45,
    cheekAdd: 0.26,
    pitchBias: 4.4,
    rollBias: -2.2,
    liveliness: 1.10,
  },
};

const EMOTION_ALIAS_MAP: Record<string, SpeechEmotion> = {
  ceria: 'ceria',
  happy: 'ceria',
  senang: 'ceria',
  excited: 'ceria',
  girang: 'ceria',
  ketawa: 'ceria',
  嬉しい: 'ceria',
  楽しい: 'ceria',
  kaget: 'kaget',
  surprised: 'kaget',
  wow: 'kaget',
  marah: 'kaget',
  takut: 'kaget',
  驚き: 'kaget',
  sedih: 'sedih',
  sad: 'sedih',
  sleepy: 'sedih',
  悲しい: 'sedih',
  tanya: 'tanya',
  question: 'tanya',
  heran: 'tanya',
  bingung: 'tanya',
  penasaran: 'tanya',
  質問: 'tanya',
  santai: 'santai',
  netral: 'santai',
  neutral: 'santai',
  normal: 'santai',
  tenang: 'santai',
  calm: 'santai',
  普通: 'santai',
  穏やか: 'santai',
};

const TAG_RE = /\[\s*([^\[\]\s]{1,20})\s*\]/g;
const KEY_KAGET = ['astaga', 'waduh', 'kaget', 'serius', 'beneran', 'wow', 'what', '本当', 'えっ', 'まさか'];
const KEY_SEDIH = ['sayang', 'capek', 'kasihan', 'sedih', 'maaf', 'lelah', 'kecewa', '眠く', 'ごめん', '寂し'];
const KEY_CERIA = ['wah', 'keren', 'asyik', 'seru', 'wkwk', 'haha', 'hehe', 'mantap', 'yay', 'hore', 'やっほ', 'うれし', '楽し'];
const KEY_TANYA = ['kenapa', 'apa', 'kok', 'gimana', 'bagaimana', 'siapa', 'kapan', 'dimana', 'berapa', 'なに', 'どう', 'なぜ'];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function createNeutralExpressionSample(): SpeechExpressionSample {
  return {
    weight: 0,
    emotion: 'santai',
    eyeOpenMul: 1,
    eyeSmileAdd: 0,
    eyeStarryAdd: 0,
    browYAdd: 0,
    browAngleLAdd: 0,
    browAngleRAdd: 0,
    browFormAdd: 0,
    cheekAdd: 0,
    headYawAdd: 0,
    headPitchAdd: 0,
    headRollAdd: 0,
    bodyRollAdd: 0,
  };
}

export function normalizeSpeechEmotion(raw: string | null | undefined): SpeechEmotion | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return EMOTION_ALIAS_MAP[trimmed.toLowerCase()] ?? EMOTION_ALIAS_MAP[trimmed] ?? null;
}

function detectSentenceEmotion(raw: string): SpeechEmotion | null {
  const s = raw.trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if ((s.includes('?') || s.includes('？')) && !(s.endsWith('!') || s.endsWith('！'))) {
    return 'tanya';
  }
  if (KEY_KAGET.some((k) => low.includes(k))) return 'kaget';
  if (KEY_SEDIH.some((k) => low.includes(k))) return 'sedih';
  if (KEY_CERIA.some((k) => low.includes(k))) return 'ceria';
  if (s.endsWith('!') || s.endsWith('！')) return 'ceria';
  if (KEY_TANYA.some((k) => low.startsWith(k) || ` ${low} `.includes(` ${k} `))) return 'tanya';
  return null;
}

export function detectSpeechEmotionFromText(text: string, voiceHint?: string): SpeechEmotion {
  const src = text ?? '';
  TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_RE.exec(src)) !== null) {
    const tagEmotion = normalizeSpeechEmotion(match[1]);
    if (tagEmotion) return tagEmotion;
  }

  if (voiceHint) {
    let token = voiceHint.trim();
    token = token.replace(/^(?:ja|jp|id)-/i, '').replace(/^nae-/i, '');
    if (token.toLowerCase() !== 'auto') {
      const voiceEmotion = normalizeSpeechEmotion(token);
      if (voiceEmotion) return voiceEmotion;
    }
  }

  const cleaned = src.replace(TAG_RE, ' ').trim();
  return detectSentenceEmotion(cleaned) ?? 'santai';
}

export function buildEmotionTimeline(
  text: string,
  fallbackEmotion: SpeechEmotion
): EmotionTimelineSegment[] {
  const rawParts = (text ?? '')
    .split(/(?<=[。！？!?…\n])\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (rawParts.length === 0) {
    return [{ emotion: fallbackEmotion, startRatio: 0, endRatio: 1 }];
  }

  const resolved: Array<{ emotion: SpeechEmotion; chars: number }> = [];
  let prevEmotion: SpeechEmotion = fallbackEmotion;

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    let explicitTag: SpeechEmotion | null = null;
    TAG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TAG_RE.exec(part)) !== null) {
      const found = normalizeSpeechEmotion(match[1]);
      if (found) {
        explicitTag = found;
        break;
      }
    }

    const stripped = part.replace(TAG_RE, '').replace(/\s+/g, ' ').trim();
    const punctDetected = detectSentenceEmotion(stripped);
    const emotion: SpeechEmotion = explicitTag ?? punctDetected ?? prevEmotion;
    prevEmotion = emotion;

    const weightChars = Math.max(1, stripped.length);
    const last = resolved[resolved.length - 1];
    if (last && last.emotion === emotion) {
      last.chars += weightChars;
    } else {
      resolved.push({ emotion, chars: weightChars });
    }
  }

  const totalChars = resolved.reduce((sum, r) => sum + r.chars, 0);
  if (totalChars <= 0) {
    return [{ emotion: fallbackEmotion, startRatio: 0, endRatio: 1 }];
  }

  let cursor = 0;
  return resolved.map((r, idx) => {
    const startRatio = cursor;
    cursor = idx === resolved.length - 1 ? 1 : cursor + r.chars / totalChars;
    return { emotion: r.emotion, startRatio, endRatio: cursor };
  });
}

export function resolveEmotionAtProgress(
  timeline: readonly EmotionTimelineSegment[],
  progress01: number
): SpeechEmotion {
  if (timeline.length === 0) return 'santai';
  const p = clamp(progress01, 0, 1);
  for (const seg of timeline) {
    if (p <= seg.endRatio + 1e-6) return seg.emotion;
  }
  return timeline[timeline.length - 1].emotion;
}

export function computeSpeechExpressionTarget(
  emotion: SpeechEmotion,
  elapsedSec: number,
  amplitude: number,
  out: SpeechExpressionSample
): void {
  const prof = SPEECH_EMOTION_PROFILES[emotion];
  const amp = clamp(amplitude, 0, 1);
  const liv = prof.liveliness;

  const nod = -amp * (2.2 * liv) * (0.55 + 0.45 * Math.sin(elapsedSec * 5.2));
  const yaw = (Math.sin(elapsedSec * 1.12) * 2.4 + Math.sin(elapsedSec * 0.49) * 1.4) * liv;
  const roll =
    prof.rollBias + (Math.cos(elapsedSec * 0.88) * 1.8 + Math.sin(elapsedSec * 0.41) * 0.9) * liv;
  const pitch = prof.pitchBias + nod + Math.sin(elapsedSec * 1.35) * 1.1 * liv;

  out.emotion = emotion;
  out.eyeOpenMul = prof.eyeOpenMul;
  out.eyeSmileAdd = prof.eyeSmileAdd;
  out.eyeStarryAdd = prof.eyeStarryAdd;
  out.browYAdd = prof.browYAdd;
  out.browAngleLAdd = prof.browAngleL;
  out.browAngleRAdd = prof.browAngleR;
  out.browFormAdd = prof.browFormAdd;
  out.cheekAdd = prof.cheekAdd;
  out.headYawAdd = yaw;
  out.headPitchAdd = pitch;
  out.headRollAdd = roll;
  out.bodyRollAdd = roll * 0.32;
}

export function applySpeechExpressionToParams(
  working: ParamValues,
  expr: SpeechExpressionSample,
  applyHeadGesture: boolean
): void {
  const w = clamp(expr.weight, 0, 1);
  if (w <= 0.001) return;

  const eyeMul = 1 + (expr.eyeOpenMul - 1) * w;
  working.ParamEyeLOpen = clamp(working.ParamEyeLOpen * eyeMul, 0, 1.35);
  working.ParamEyeROpen = clamp(working.ParamEyeROpen * eyeMul, 0, 1.35);
  working.ParamEyeLSmile = clamp(working.ParamEyeLSmile + expr.eyeSmileAdd * w, 0, 1);
  working.ParamEyeRSmile = clamp(working.ParamEyeRSmile + expr.eyeSmileAdd * w, 0, 1);
  working.ParamEyeStarry = clamp(working.ParamEyeStarry + expr.eyeStarryAdd * w, 0, 1);
  working.ParamBrowLY = clamp(working.ParamBrowLY + expr.browYAdd * w, -1, 1);
  working.ParamBrowRY = clamp(working.ParamBrowRY + expr.browYAdd * w, -1, 1);
  working.ParamBrowLAngle = clamp(working.ParamBrowLAngle + expr.browAngleLAdd * w, -1, 1);
  working.ParamBrowRAngle = clamp(working.ParamBrowRAngle + expr.browAngleRAdd * w, -1, 1);
  working.ParamBrowLForm = clamp(working.ParamBrowLForm + expr.browFormAdd * w, -1, 1);
  working.ParamBrowRForm = clamp(working.ParamBrowRForm + expr.browFormAdd * w, -1, 1);
  working.ParamCheek = clamp(working.ParamCheek + expr.cheekAdd * w, 0, 1);

  if (applyHeadGesture) {
    working.ParamAngleX = clamp(working.ParamAngleX + expr.headYawAdd * w, -30, 30);
    working.ParamAngleY = clamp(working.ParamAngleY + expr.headPitchAdd * w, -30, 30);
    working.ParamAngleZ = clamp(working.ParamAngleZ + expr.headRollAdd * w, -30, 30);
    working.ParamBodyAngleZ = clamp(working.ParamBodyAngleZ + expr.bodyRollAdd * w, -15, 15);
  }
}
