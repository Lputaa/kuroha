/**
 * 文本 → AIUEO 口型时间轴
 *
 * 浏览器内置 TTS（Web Speech API）拿不到音频流，无法做音量分析，
 * 因此口型由文本推导：中文走拼音（动态加载 pinyin-pro）、日文走假名行、
 * 英文按元音组切分音节，数字按中文读法兜底。
 *
 * 云端 TTS 能拿到真实音频，此时时间轴会按实际时长缩放，并叠加音量包络。
 */

export type Viseme = 'REST' | 'A' | 'I' | 'U' | 'E' | 'O';

export interface VisemeSegment {
  viseme: Viseme;
  /** 相对整段语音起点的开始时间（毫秒） */
  startMs: number;
  durMs: number;
  /** 该音节对应的字符索引（UTF-16），用于 boundary 事件重新对齐 */
  charIndex: number;
}

export interface VisemeTimeline {
  segments: VisemeSegment[];
  totalMs: number;
}

type PinyinFn = (text: string, options?: Record<string, unknown>) => string[];

let pinyinLoader: Promise<PinyinFn | null> | null = null;

function loadPinyin(): Promise<PinyinFn | null> {
  if (!pinyinLoader) {
    pinyinLoader = import('pinyin-pro')
      .then((mod) => (typeof mod.pinyin === 'function' ? (mod.pinyin as PinyinFn) : null))
      .catch(() => null);
  }
  return pinyinLoader;
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const KANA_RE = /[\u3041-\u309f\u30a0-\u30ff]/;
const LATIN_RE = /[A-Za-z]/;
const DIGIT_RE = /[0-9]/;
const INLINE_TAG_RE = /\[\s*[^\[\]\s]{1,20}\s*\]/g;
const BILABIAL_KANA = 'まみむめもばびぶべぼぱぴぷぺぽ';

const PAUSE_LONG = '。！？.!?;；:：…—';
const PAUSE_SHORT = '，、,';

const PINYIN_INITIALS = [
  'zh',
  'ch',
  'sh',
  'b',
  'p',
  'm',
  'f',
  'd',
  't',
  'n',
  'l',
  'g',
  'k',
  'h',
  'j',
  'q',
  'x',
  'r',
  'z',
  'c',
  's',
];

const KANA_ROWS = [
  'あいうえお',
  'かきくけこ',
  'がぎぐげご',
  'さしすせそ',
  'ざじずぜぞ',
  'たちつてと',
  'だぢづでど',
  'なにぬねの',
  'はひふへほ',
  'ばびぶべぼ',
  'ぱぴぷぺぽ',
  'まみむめも',
  'やゆよ',
  'らりるれろ',
  'わを',
  'ぁぃぅぇぉ',
];

const SMALL_GLIDE: Viseme[][] = [
  ['I', 'A'],
  ['I', 'U'],
  ['I', 'O'],
];

const DIGIT_VISEMES: Record<string, Viseme[]> = {
  '0': ['I'],
  '1': ['I'],
  '2': ['E'],
  '3': ['A'],
  '4': ['I'],
  '5': ['U'],
  '6': ['I', 'U'],
  '7': ['I'],
  '8': ['A'],
  '9': ['I', 'O', 'U'],
};

const LATIN_DIGRAPHS: Record<string, Viseme[]> = {
  ee: ['I'],
  ea: ['I'],
  oo: ['U'],
  ou: ['O', 'U'],
  ai: ['A', 'I'],
  ay: ['A', 'I'],
  oa: ['O', 'A'],
  ie: ['I', 'E'],
  ei: ['E', 'I'],
  au: ['O'],
  aw: ['O'],
  ue: ['U', 'E'],
  ui: ['U', 'I'],
  oi: ['O', 'I'],
  oy: ['O', 'I'],
  eu: ['E', 'U'],
  ew: ['U'],
};

interface SyllableShape {
  visemes: Viseme[];
  /** 以鼻音/卷舌收尾，需要一个短促的闭合段 */
  closed: boolean;
}

class TimelineBuilder {
  public readonly segments: VisemeSegment[] = [];
  public t = 0;

  public push(viseme: Viseme, durMs: number, charIndex: number): void {
    if (durMs <= 0) return;
    const last = this.segments[this.segments.length - 1];
    if (last && last.viseme === viseme && Math.abs(last.startMs + last.durMs - this.t) < 0.5) {
      last.durMs += durMs;
    } else {
      this.segments.push({ viseme, startMs: this.t, durMs, charIndex });
    }
    this.t += durMs;
  }

  public extendLast(durMs: number): void {
    const last = this.segments[this.segments.length - 1];
    if (!last || last.viseme === 'REST' || durMs <= 0) return;
    last.durMs += durMs;
    this.t += durMs;
  }
}

function emitSyllable(
  b: TimelineBuilder,
  s: SyllableShape,
  charIndex: number,
  totalMs: number,
  closureMs: number
): void {
  const n = Math.max(1, s.visemes.length);
  const lead = closureMs > 0 ? closureMs : 0;
  const tail = s.closed && closureMs > 0 ? closureMs : 0;
  const body = Math.max(40, totalMs - lead - tail);
  if (lead > 0) b.push('REST', lead, charIndex);
  const each = body / n;
  for (const v of s.visemes) b.push(v, each, charIndex);
  if (tail > 0) b.push('REST', tail, charIndex);
}

function pinyinToVisemes(syllable: string): SyllableShape {
  let s = syllable.toLowerCase().replace(/ü/g, 'v').replace(/[^a-z]/g, '');
  const out: Viseme[] = [];

  if (s.startsWith('yu')) {
    out.push('U');
    s = s.slice(2);
  } else if (s.startsWith('y')) {
    out.push('I');
    s = s.slice(1);
  } else if (s.startsWith('w')) {
    out.push('U');
    s = s.slice(1);
  } else {
    for (const ini of PINYIN_INITIALS) {
      if (s.startsWith(ini)) {
        s = s.slice(ini.length);
        break;
      }
    }
  }

  let closed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === 'a') out.push('A');
    else if (c === 'o') out.push('O');
    else if (c === 'e') out.push('E');
    else if (c === 'i') out.push('I');
    else if (c === 'u' || c === 'v') out.push('U');
    else if (c === 'n' || c === 'g' || c === 'r') closed = true;
  }

  const deduped = out.filter((v, i) => i === 0 || v !== out[i - 1]);
  return { visemes: deduped.length > 0 ? deduped : ['E'], closed };
}

function fallbackVisemes(ch: string): SyllableShape {
  const order: Viseme[] = ['A', 'I', 'U', 'E', 'O'];
  const code = ch.codePointAt(0) ?? 0;
  return { visemes: [order[code % 5]], closed: false };
}

function safePinyin(fn: PinyinFn, ch: string): string | null {
  try {
    const r = fn(ch, { toneType: 'none', type: 'array' });
    const s = Array.isArray(r) && r.length > 0 ? r[0] : null;
    return typeof s === 'string' && /[a-z]/i.test(s) ? s : null;
  } catch {
    return null;
  }
}

function toHiragana(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code >= 0x30a1 && code <= 0x30f6) return String.fromCharCode(code - 0x60);
  return ch;
}

function emitKana(b: TimelineBuilder, ch: string, charIndex: number, rate: number): void {
  const hira = toHiragana(ch);
  if (hira === 'ー') {
    b.extendLast(140 / rate);
    return;
  }
  if (hira === 'ん' || hira === 'っ') {
    b.push('REST', 80 / rate, charIndex);
    return;
  }
  const glide = 'ゃゅょ'.indexOf(hira);
  if (glide >= 0) {
    emitSyllable(b, { visemes: SMALL_GLIDE[glide], closed: false }, charIndex, 160 / rate, 0);
    return;
  }
  for (const row of KANA_ROWS) {
    const i = row.indexOf(hira);
    if (i >= 0) {
      const vowel = 'AIUEO'[i % 5] as Viseme;
      const closure = BILABIAL_KANA.includes(hira) ? 28 / rate : 0;
      emitSyllable(b, { visemes: [vowel], closed: false }, charIndex, 185 / rate, closure);
      return;
    }
  }
  b.push('REST', 60 / rate, charIndex);
}

function isVowelLetter(c: string, indexInWord: number): boolean {
  if (c === 'a' || c === 'e' || c === 'i' || c === 'o' || c === 'u') return true;
  return c === 'y' && indexInWord > 0;
}

function vowelGroupToVisemes(group: string): Viseme[] {
  const g = group.toLowerCase();
  const digraph = LATIN_DIGRAPHS[g];
  if (digraph) return digraph;
  const out: Viseme[] = [];
  for (const c of g) {
    const v: Viseme | null =
      c === 'a'
        ? 'A'
        : c === 'e'
          ? 'E'
          : c === 'i' || c === 'y'
            ? 'I'
            : c === 'o'
              ? 'O'
              : c === 'u'
                ? 'U'
                : null;
    if (v && out[out.length - 1] !== v) out.push(v);
  }
  return out.length > 0 ? out : ['E'];
}

function emitLatinWord(
  b: TimelineBuilder,
  word: string,
  startIndex: number,
  rate: number
): void {
  const w = word.toLowerCase();
  const units: Array<{ cons: string; vowel: string }> = [];
  let i = 0;
  while (i < w.length) {
    let cons = '';
    while (i < w.length && !isVowelLetter(w[i], i)) {
      cons += w[i];
      i++;
    }
    let vowel = '';
    while (i < w.length && isVowelLetter(w[i], i)) {
      vowel += w[i];
      i++;
    }
    if (!cons && !vowel) break;
    units.push({ cons, vowel });
  }
  if (units.length === 0) return;

  const stride = Math.max(1, Math.floor(w.length / units.length));
  units.forEach((u, k) => {
    const idx = startIndex + Math.min(w.length - 1, k * stride);
    const visemes = u.vowel ? vowelGroupToVisemes(u.vowel) : (['E'] as Viseme[]);
    const hasBilabial = /[pbmfv]/.test(u.cons);
    const total =
      ((u.cons ? 55 : 0) + (u.vowel ? 120 * Math.max(1, visemes.length) : 60)) / rate;
    emitSyllable(b, { visemes, closed: false }, idx, total, hasBilabial ? 32 / rate : 0);
  });
  if (w.length > 3) b.push('REST', 20 / rate, startIndex + w.length - 1);
}

function mergeAdjacentVisemes(segments: VisemeSegment[]): VisemeSegment[] {
  const merged: VisemeSegment[] = [];
  for (const s of segments) {
    if (s.durMs <= 0) continue;
    const last = merged[merged.length - 1];
    if (last && last.viseme === s.viseme) {
      last.durMs += s.durMs;
    } else {
      merged.push({ ...s });
    }
  }
  let t = 0;
  for (const s of merged) {
    s.startMs = t;
    t += s.durMs;
  }
  return merged;
}

function consolidateSegments(
  segments: VisemeSegment[],
  minVowelMs = 95,
  minRestMs = 55
): VisemeSegment[] {
  if (segments.length <= 1) return mergeAdjacentVisemes(segments);

  // Absorb ultra-short REST flickers flanked by active vowels so the jaw does not snap shut mid-phrase.
  let pass1 = mergeAdjacentVisemes(segments).map((s) => ({ ...s }));
  for (let i = 1; i < pass1.length - 1; i++) {
    const prev = pass1[i - 1];
    const cur = pass1[i];
    const next = pass1[i + 1];
    if (cur.viseme === 'REST' && cur.durMs < minRestMs && prev.viseme !== 'REST' && next.viseme !== 'REST') {
      cur.viseme = prev.viseme;
    }
  }
  pass1 = mergeAdjacentVisemes(pass1);

  // Fold ultra-short vowel flickers into an adjacent active vowel while keeping total duration exact.
  for (let i = 0; i < pass1.length; i++) {
    const cur = pass1[i];
    if (cur.viseme === 'REST' || cur.durMs >= minVowelMs) continue;
    const prev = i > 0 ? pass1[i - 1] : null;
    const next = i + 1 < pass1.length ? pass1[i + 1] : null;
    if (prev && prev.viseme !== 'REST') {
      cur.viseme = prev.viseme;
    } else if (next && next.viseme !== 'REST') {
      cur.viseme = next.viseme;
    }
  }
  return mergeAdjacentVisemes(pass1);
}

/**
 * 把一段文本推导成口型时间轴。
 * `rate` 与 TTS 语速一致（1 = 正常语速），时长按其倒数缩放。
 */
export async function buildVisemeTimeline(text: string, rate = 1): Promise<VisemeTimeline> {
  const safeRate = Math.min(2.5, Math.max(0.5, rate));
  // Preserve UTF-16 char indices for Web Speech boundary events while ignoring [emotion] tags
  const cleanText = text.replace(INLINE_TAG_RE, (m) => ' '.repeat(m.length));
  // 含假名即视为日文：此时汉字不查拼音（否则「語」会被读成中文 yu），改用兜底口型
  const isJapanese = KANA_RE.test(cleanText);
  const pinyin = isJapanese ? null : await loadPinyin();
  const b = new TimelineBuilder();

  let utf16 = 0;
  let latinBuf = '';
  let latinStart = 0;

  const flushLatin = (): void => {
    if (!latinBuf) return;
    emitLatinWord(b, latinBuf, latinStart, safeRate);
    latinBuf = '';
  };

  for (const ch of Array.from(cleanText)) {
    const idx = utf16;
    utf16 += ch.length;

    if (LATIN_RE.test(ch)) {
      if (!latinBuf) latinStart = idx;
      latinBuf += ch;
      continue;
    }
    flushLatin();

    if (CJK_RE.test(ch)) {
      const syllable = pinyin ? safePinyin(pinyin, ch) : null;
      emitSyllable(
        b,
        syllable ? pinyinToVisemes(syllable) : fallbackVisemes(ch),
        idx,
        (isJapanese ? 185 : 200) / safeRate,
        isJapanese ? 0 : 28 / safeRate
      );
    } else if (KANA_RE.test(ch)) {
      emitKana(b, ch, idx, safeRate);
    } else if (DIGIT_RE.test(ch)) {
      emitSyllable(
        b,
        { visemes: DIGIT_VISEMES[ch] ?? ['E'], closed: false },
        idx,
        200 / safeRate,
        40 / safeRate
      );
    } else if (ch === '\n') {
      b.push('REST', 320 / safeRate, idx);
    } else if (PAUSE_LONG.includes(ch)) {
      b.push('REST', 300 / safeRate, idx);
    } else if (PAUSE_SHORT.includes(ch)) {
      b.push('REST', 140 / safeRate, idx);
    }
  }
  flushLatin();

  const segments = consolidateSegments(b.segments);
  const totalMs = segments.reduce((sum, seg) => sum + seg.durMs, 0);
  return { segments, totalMs };
}

export function scaleTimeline(tl: VisemeTimeline, factor: number): VisemeTimeline {
  const scaledRaw =
    !Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 0.01
      ? tl.segments
      : tl.segments.map((s) => ({
          ...s,
          startMs: s.startMs * factor,
          durMs: s.durMs * factor,
        }));
  const segments = consolidateSegments(scaledRaw);
  const totalMs = segments.reduce((sum, seg) => sum + seg.durMs, 0);
  return { segments, totalMs };
}

export function concatTimelines(list: VisemeTimeline[]): VisemeTimeline {
  const segments: VisemeSegment[] = [];
  let offset = 0;
  for (const tl of list) {
    for (const s of tl.segments) {
      segments.push({ ...s, startMs: s.startMs + offset });
    }
    offset += tl.totalMs;
  }
  return { segments, totalMs: offset };
}

/** 给定播放进度（毫秒），返回当前应处的口型段 */
export function findSegmentAt(tl: VisemeTimeline, ms: number): VisemeSegment | null {
  const segs = tl.segments;
  if (segs.length === 0) return null;
  let lo = 0;
  let hi = segs.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].startMs <= ms) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? segs[ans] : segs[0];
}

/** boundary 事件用：返回第一个 charIndex 不小于给定值的段（用于重新对齐时间轴） */
export function findSegmentByChar(tl: VisemeTimeline, charIndex: number): VisemeSegment | null {
  for (const s of tl.segments) {
    if (s.charIndex >= charIndex) return s;
  }
  return tl.segments.length > 0 ? tl.segments[tl.segments.length - 1] : null;
}
