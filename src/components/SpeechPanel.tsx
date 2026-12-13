import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronUp, Loader2, Pause, Play, Radio, RefreshCw, Square, Trash2 } from 'lucide-react';
import {
  getTikTokLiveBridgeStore,
  isLocalTikTokHost,
} from '../bridge/tiktokLiveClient';
import { getSpeechEngine, type SpeechEmotion, type SpeechEngineId } from '../engine/speech';
import { useI18n, type Locale } from '../i18n/translations';
import { StudioSlider } from './StudioSlider';

interface SpeechDict {
  tab: string;
  title: string;
  placeholder: string;
  speak: string;
  stop: string;
  sample: string;
  settings: string;
  engine: string;
  engineBrowser: string;
  engineCloud: string;
  voice: string;
  voiceAuto: string;
  rate: string;
  pitch: string;
  endpoint: string;
  apiKey: string;
  model: string;
  cloudVoice: string;
  provider: string;
  voiceCustom: string;
  englishOnly: string;
  remoteHint: string;
  cloudHint: string;
  speaking: string;
  preparing: string;
  idle: string;
  unsupported: string;
  configMissing: string;
  emotions: Record<SpeechEmotion, string>;
}

const DICT: Record<Locale, SpeechDict> = {
  'zh-CN': {
    tab: '说话',
    title: '语音朗读',
    placeholder: '输入要朗读的文字，回车朗读…',
    speak: '朗读',
    stop: '停止',
    sample: '你好，我是语核酱！今天也一起加油吧。',
    settings: '语音设置',
    engine: '语音引擎',
    engineBrowser: '浏览器内置',
    engineCloud: '云端 API',
    voice: '音色',
    voiceAuto: '自动匹配',
    rate: '语速',
    pitch: '音高',
    endpoint: '接口地址',
    apiKey: 'API Key',
    model: '模型',
    cloudVoice: '音色 ID',
    remoteHint: '网络音色不提供字词进度，口型按估算时间轴驱动，可能略有偏差。',
    provider: '服务商',
    voiceCustom: '自定义…',
    englishOnly: '该服务商只有英文音色',
    cloudHint: '兼容 OpenAI /audio/speech 接口。密钥只保存在本机浏览器。',
    speaking: '正在朗读…',
    preparing: '正在准备语音…',
    idle: '待命',
    unsupported: '当前浏览器不支持语音合成',
    configMissing: '请先填写云端接口地址与 API Key',
    emotions: {
      santai: '平静',
      ceria: '开心',
      tanya: '疑问',
      sedih: '难过',
      kaget: '惊讶',
    },
  },
  'zh-TW': {
    tab: '說話',
    title: '語音朗讀',
    placeholder: '輸入要朗讀的文字，Enter 朗讀…',
    speak: '朗讀',
    stop: '停止',
    sample: '你好，我是語核醬！今天也一起加油吧。',
    settings: '語音設定',
    engine: '語音引擎',
    engineBrowser: '瀏覽器內建',
    engineCloud: '雲端 API',
    voice: '音色',
    voiceAuto: '自動配對',
    rate: '語速',
    pitch: '音高',
    endpoint: '介面位址',
    apiKey: 'API Key',
    model: '模型',
    cloudVoice: '音色 ID',
    remoteHint: '網路音色不提供字詞進度，口型按估算時間軸驅動，可能略有偏差。',
    provider: '服務商',
    voiceCustom: '自訂…',
    englishOnly: '該服務商只有英文音色',
    cloudHint: '相容 OpenAI /audio/speech 介面。金鑰只保存在本機瀏覽器。',
    speaking: '正在朗讀…',
    preparing: '正在準備語音…',
    idle: '待命',
    unsupported: '目前瀏覽器不支援語音合成',
    configMissing: '請先填寫雲端介面位址與 API Key',
    emotions: {
      santai: '平靜',
      ceria: '開心',
      tanya: '疑問',
      sedih: '難過',
      kaget: '驚訝',
    },
  },
  en: {
    tab: 'Speak',
    title: 'Voice readout',
    placeholder: 'Type text to speak, press Enter…',
    speak: 'Speak',
    stop: 'Stop',
    sample: 'Hi, I am LangCore-chan! Let us do our best today.',
    settings: 'Voice settings',
    engine: 'Engine',
    engineBrowser: 'Browser built-in',
    engineCloud: 'Cloud API',
    voice: 'Voice',
    voiceAuto: 'Auto match',
    rate: 'Rate',
    pitch: 'Pitch',
    endpoint: 'Endpoint',
    apiKey: 'API key',
    model: 'Model',
    cloudVoice: 'Voice ID',
    remoteHint: 'Network voices report no word progress, so the mouth follows an estimated timeline.',
    provider: 'Provider',
    voiceCustom: 'Custom…',
    englishOnly: 'This provider only ships English voices',
    cloudHint: 'OpenAI-compatible /audio/speech. The key stays in this browser only.',
    speaking: 'Speaking…',
    preparing: 'Preparing voice…',
    idle: 'Idle',
    unsupported: 'Speech synthesis is not supported in this browser',
    configMissing: 'Fill in the cloud endpoint and API key first',
    emotions: {
      santai: 'Calm',
      ceria: 'Happy',
      tanya: 'Question',
      sedih: 'Sad',
      kaget: 'Surprised',
    },
  },
  ja: {
    tab: '話す',
    title: '音声読み上げ',
    placeholder: '読み上げるテキストを入力し、Enter で再生…',
    speak: '再生',
    stop: '停止',
    sample: 'こんにちは、語核ちゃんです！今日も一緒に頑張りましょう。',
    settings: '音声設定',
    engine: '音声エンジン',
    engineBrowser: 'ブラウザ内蔵',
    engineCloud: 'クラウド API',
    voice: '音声',
    voiceAuto: '自動選択',
    rate: '話速',
    pitch: 'ピッチ',
    endpoint: 'エンドポイント',
    apiKey: 'API キー',
    model: 'モデル',
    cloudVoice: '音声 ID',
    remoteHint: 'ネットワーク音声は単語の進行を返さないため、口型は推定タイムラインで動きます。',
    provider: 'プロバイダー',
    voiceCustom: 'カスタム…',
    englishOnly: 'このプロバイダーは英語音声のみ',
    cloudHint: 'OpenAI 互換の /audio/speech に対応。キーはこのブラウザにのみ保存されます。',
    speaking: '読み上げ中…',
    preparing: '音声を準備中…',
    idle: '待機中',
    unsupported: 'このブラウザは音声合成に対応していません',
    configMissing: '先にエンドポイントと API キーを入力してください',
    emotions: {
      santai: '穏やか',
      ceria: '嬉しい',
      tanya: '質問',
      sedih: '悲しい',
      kaget: '驚き',
    },
  },
  ko: {
    tab: '말하기',
    title: '음성 읽기',
    placeholder: '읽을 텍스트를 입력하고 Enter 를 누르세요…',
    speak: '읽기',
    stop: '정지',
    sample: '안녕하세요, 어핵짱입니다! 오늘도 함께 힘내요.',
    settings: '음성 설정',
    engine: '음성 엔진',
    engineBrowser: '브라우저 내장',
    engineCloud: '클라우드 API',
    voice: '음색',
    voiceAuto: '자동 선택',
    rate: '속도',
    pitch: '음높이',
    endpoint: '엔드포인트',
    apiKey: 'API 키',
    model: '모델',
    cloudVoice: '음색 ID',
    remoteHint: '네트워크 음성은 단어 진행 정보를 주지 않아 입 모양은 추정 타임라인으로 움직입니다.',
    provider: '제공자',
    voiceCustom: '직접 입력…',
    englishOnly: '이 제공자는 영어 음성만 제공합니다',
    cloudHint: 'OpenAI 호환 /audio/speech 를 지원합니다. 키는 이 브라우저에만 저장됩니다.',
    speaking: '읽는 중…',
    preparing: '음성을 준비하는 중…',
    idle: '대기 중',
    unsupported: '이 브라우저는 음성 합성을 지원하지 않습니다',
    configMissing: '먼저 클라우드 엔드포인트와 API 키를 입력하세요',
    emotions: {
      santai: '차분',
      ceria: '밝음',
      tanya: '질문',
      sedih: '슬픔',
      kaget: '놀람',
    },
  },
};

const ENGINE_ITEMS: Array<{ id: SpeechEngineId; labelKey: 'engineBrowser' | 'engineCloud' }> = [
  { id: 'browser', labelKey: 'engineBrowser' },
  { id: 'cloud', labelKey: 'engineCloud' },
];

interface CloudVoicePreset {
  name: string;
  label?: string;
  /** 仅中文界面展示的音色描述 */
  labelZh?: string;
}

interface CloudProvider {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
  defaultModel: string;
  /** 音色 id 是否需要加模型名前缀（硅基流动要求 `模型名:音色名`） */
  prefixWithModel?: boolean;
  englishOnly?: boolean;
  noApiKey?: boolean;
  sampleText?: string;
  voices: CloudVoicePreset[];
}

/** 常见 OpenAI 兼容 TTS 服务商及其内置音色（2026-12 核对官方文档） */
const CLOUD_PROVIDERS: CloudProvider[] = [
  {
    id: 'nae-local',
    label: 'NAE Local (ID)',
    baseUrl: 'http://127.0.0.1:8765/v1',
    models: ['supertonic-3'],
    defaultModel: 'supertonic-3',
    noApiKey: true,
    voices: [
      { name: 'nae-auto' },
      { name: 'nae-santai' },
      { name: 'nae-ceria' },
      { name: 'nae-tanya' },
      { name: 'nae-sedih' },
      { name: 'nae-kaget' },
    ],
  },
  {
    id: 'nae-local-jp',
    label: 'NAE Local (JP)',
    baseUrl: 'http://127.0.0.1:8765/v1',
    models: ['supertonic-3-ja'],
    defaultModel: 'supertonic-3-ja',
    noApiKey: true,
    sampleText: 'こんにちは、クロハです！今日もよろしくお願いします。',
    voices: [
      { name: 'ja-nae-auto', label: 'NAE Clone · Auto' },
      { name: 'ja-nae-santai', label: 'NAE Clone · Calm' },
      { name: 'ja-nae-ceria', label: 'NAE Clone · Happy' },
      { name: 'ja-nae-tanya', label: 'NAE Clone · Question' },
      { name: 'ja-nae-sedih', label: 'NAE Clone · Sad' },
      { name: 'ja-nae-kaget', label: 'NAE Clone · Surprised' },
      { name: 'ja-F1', label: 'Supertonic F1 (Female 1)' },
      { name: 'ja-F2', label: 'Supertonic F2 (Female 2)' },
      { name: 'ja-F3', label: 'Supertonic F3 (Female 3)' },
      { name: 'ja-F4', label: 'Supertonic F4 (Female 4)' },
      { name: 'ja-F5', label: 'Supertonic F5 (Female 5)' },
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
    defaultModel: 'gpt-4o-mini-tts',
    voices: [
      { name: 'alloy' },
      { name: 'ash' },
      { name: 'ballad' },
      { name: 'coral' },
      { name: 'echo' },
      { name: 'fable' },
      { name: 'onyx' },
      { name: 'nova' },
      { name: 'sage' },
      { name: 'shimmer' },
      { name: 'verse' },
      { name: 'marin' },
      { name: 'cedar' },
    ],
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['FunAudioLLM/CosyVoice2-0.5B', 'fnlp/MOSS-TTSD-v0.5'],
    defaultModel: 'FunAudioLLM/CosyVoice2-0.5B',
    prefixWithModel: true,
    voices: [
      { name: 'anna', labelZh: '沉稳女声' },
      { name: 'bella', labelZh: '激情女声' },
      { name: 'claire', labelZh: '温柔女声' },
      { name: 'diana', labelZh: '欢快女声' },
      { name: 'alex', labelZh: '沉稳男声' },
      { name: 'benjamin', labelZh: '低沉男声' },
      { name: 'charles', labelZh: '磁性男声' },
      { name: 'david', labelZh: '欢快男声' },
    ],
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['playai-tts', 'playai-tts-arabic'],
    defaultModel: 'playai-tts',
    englishOnly: true,
    voices: [
      'Aaliyah', 'Adelaide', 'Angelo', 'Arista', 'Atlas', 'Basil', 'Briggs', 'Calum',
      'Celeste', 'Cheyenne', 'Chip', 'Cillian', 'Deedee', 'Eleanor', 'Fritz', 'Gail',
      'George', 'Graham', 'Hera', 'Jade', 'James', 'Jason', 'Judy', 'Mamaw',
      'Mason', 'Mikail', 'Mitch', 'Nia', 'Nyx', 'Olivia', 'Orion', 'Phoebe',
      'Quinn', 'Remy', 'Thunder', 'Zoe',
    ].map((name) => ({ name: `${name}-PlayAI` })),
  },
];

const normalizeBaseUrl = (url: string): string => url.trim().replace(/\/+$/, '').toLowerCase();

function matchCloudProvider(baseUrl: string, model = ''): CloudProvider | null {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return null;
  const matches = CLOUD_PROVIDERS.filter((p) => normalizeBaseUrl(p.baseUrl) === normalized);
  if (matches.length <= 1) return matches[0] ?? null;
  const trimmedModel = model.trim();
  return matches.find((p) => p.models.includes(trimmedModel)) ?? matches[0];
}

function cloudVoiceId(provider: CloudProvider, model: string, name: string): string {
  return provider.prefixWithModel ? `${model.trim() || provider.defaultModel}:${name}` : name;
}

/** 供移动端 Dock / 抽屉标题复用同一份文案 */
export function useSpeechDict(): SpeechDict {
  const { locale } = useI18n();
  return DICT[locale];
}

const inputStyle: React.CSSProperties = {
  background: 'var(--md-sys-color-surface-container-high)',
  color: 'var(--md-sys-color-on-surface)',
};

/** 语音设置块：与朗读输入框一起放在「说话」页签 / 抽屉里 */
export const SpeechSettingsBlock: React.FC<{ onPickSample?: (text: string) => void }> = ({
  onPickSample,
}) => {
  const d = useSpeechDict();
  const { locale } = useI18n();
  const engine = getSpeechEngine();
  const state = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const { settings, voices } = state;
  const isCloud = settings.engine === 'cloud';
  const [forceCustomVoice, setForceCustomVoice] = useState(false);

  const provider = matchCloudProvider(settings.cloudBaseUrl, settings.cloudModel);
  const presetVoiceIds = provider
    ? provider.voices.map((v) => cloudVoiceId(provider, settings.cloudModel, v.name))
    : [];
  const isPresetVoice = presetVoiceIds.includes(settings.cloudVoice);
  const showCustomVoice = !provider || forceCustomVoice || !isPresetVoice;
  const selectedVoice = voices.find((v) => v.voiceURI === settings.voiceURI) ?? null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1 p-1 rounded-full" style={inputStyle}>
        {ENGINE_ITEMS.map((item) => {
          const active = settings.engine === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => engine.updateSettings({ engine: item.id })}
              className="md3-interactive flex-1 h-7 rounded-full text-[11.5px] font-medium cursor-pointer whitespace-nowrap"
              style={{
                background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                color: active
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              {d[item.labelKey]}
            </button>
          );
        })}
      </div>

      {!isCloud && (
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {d.voice}
          </span>
          <select
            value={settings.voiceURI}
            onChange={(e) => engine.updateSettings({ voiceURI: e.target.value })}
            className="h-8 px-2 rounded-[10px] text-[12px] outline-none"
            style={inputStyle}
          >
            <option value="">{d.voiceAuto}</option>
            {voices.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {v.label}
              </option>
            ))}
          </select>
          {selectedVoice && !selectedVoice.local && (
            <span className="text-[10.5px] leading-snug text-[var(--md-sys-color-on-surface-variant)] opacity-80">
              {d.remoteHint}
            </span>
          )}
        </label>
      )}

      {isCloud && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {d.provider}
          </span>
          <div className="flex items-center gap-1 flex-wrap">
            {CLOUD_PROVIDERS.map((p) => {
              const active = provider?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setForceCustomVoice(false);
                    engine.updateSettings({
                      cloudBaseUrl: p.baseUrl,
                      cloudModel: p.defaultModel,
                      cloudVoice: cloudVoiceId(p, p.defaultModel, p.voices[0].name),
                    });
                  }}
                  className="md3-interactive px-2.5 h-7 rounded-full text-[11px] font-medium cursor-pointer"
                  style={{
                    background: active
                      ? 'var(--md-sys-color-secondary-container)'
                      : 'var(--md-sys-color-surface-container)',
                    color: active
                      ? 'var(--md-sys-color-on-secondary-container)'
                      : 'var(--md-sys-color-on-surface-variant)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <input
            type="text"
            value={settings.cloudBaseUrl}
            onChange={(e) => engine.updateSettings({ cloudBaseUrl: e.target.value })}
            placeholder={d.endpoint}
            className="h-8 px-2 rounded-[10px] text-[12px] outline-none select-text"
            style={inputStyle}
          />
          {!provider?.noApiKey && (
            <input
              type="password"
              value={settings.cloudApiKey}
              onChange={(e) => engine.updateSettings({ cloudApiKey: e.target.value })}
              placeholder={d.apiKey}
              autoComplete="off"
              className="h-8 px-2 rounded-[10px] text-[12px] outline-none select-text"
              style={inputStyle}
            />
          )}
          <input
            type="text"
            list="speech-cloud-models"
            value={settings.cloudModel}
            onChange={(e) => engine.updateSettings({ cloudModel: e.target.value })}
            placeholder={d.model}
            className="h-8 px-2 rounded-[10px] text-[12px] outline-none select-text"
            style={inputStyle}
          />
          <datalist id="speech-cloud-models">
            {(provider?.models ?? []).map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>

          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {d.voice}
          </span>
          {provider && (
            <select
              value={showCustomVoice ? '__custom__' : settings.cloudVoice}
              onChange={(e) => {
                if (e.target.value === '__custom__') {
                  setForceCustomVoice(true);
                  return;
                }
                setForceCustomVoice(false);
                engine.updateSettings({ cloudVoice: e.target.value });
              }}
              className="h-8 px-2 rounded-[10px] text-[12px] outline-none"
              style={inputStyle}
            >
              {provider.voices.map((v) => {
                const id = cloudVoiceId(provider, settings.cloudModel, v.name);
                const label =
                  v.label ?? (v.labelZh && locale.startsWith('zh') ? `${v.name} · ${v.labelZh}` : v.name);
                return (
                  <option key={id} value={id}>
                    {label}
                  </option>
                );
              })}
              <option value="__custom__">{d.voiceCustom}</option>
            </select>
          )}
          {showCustomVoice && (
            <input
              type="text"
              value={settings.cloudVoice}
              onChange={(e) => engine.updateSettings({ cloudVoice: e.target.value })}
              placeholder={d.cloudVoice}
              className="h-8 px-2 rounded-[10px] text-[12px] outline-none select-text"
              style={inputStyle}
            />
          )}

          {provider?.englishOnly && (
            <p className="text-[10.5px] leading-snug text-[var(--md-sys-color-on-surface-variant)] opacity-80">
              {d.englishOnly}
            </p>
          )}
          <p className="text-[10.5px] leading-snug text-[var(--md-sys-color-on-surface-variant)] opacity-80">
            {d.cloudHint}
          </p>
        </div>
      )}

      <StudioSlider
        label={d.rate}
        value={settings.rate}
        min={0.6}
        max={1.6}
        step={0.05}
        defaultValue={1}
        unit="×"
        onChange={(v) => engine.updateSettings({ rate: v })}
      />

      {!isCloud && (
        <StudioSlider
          label={d.pitch}
          value={settings.pitch}
          min={0.6}
          max={1.4}
          step={0.05}
          defaultValue={1}
          unit="×"
          onChange={(v) => engine.updateSettings({ pitch: v })}
        />
      )}

      {onPickSample && (() => {
        const sampleText = isCloud && provider?.sampleText ? provider.sampleText : d.sample;
        return (
          <button
            type="button"
            onClick={() => onPickSample(sampleText)}
            className="md3-interactive self-start px-2.5 h-7 rounded-full text-[11px] font-medium cursor-pointer"
            style={inputStyle}
          >
            {sampleText}
          </button>
        );
      })()}
    </div>
  );
};

export const SpeechPanel: React.FC = () => {
  const d = useSpeechDict();
  const engine = getSpeechEngine();
  const state = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const [text, setText] = useState('');

  const { settings, status, error, activeEmotion, queueLength, browserAvailable } = state;
  const busy = status === 'preparing' || status === 'speaking';
  const isCloud = settings.engine === 'cloud';

  const handleSpeak = (): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (busy) {
      engine.enqueue(trimmed);
      return;
    }
    void engine.speak(trimmed);
  };

  const queueSuffix = queueLength > 0 ? ` (+${queueLength})` : '';
  const statusText = ((): string => {
    if (error) {
      if (error.code === 'unsupported') return d.unsupported;
      if (error.code === 'config') return d.configMissing;
      return error.message;
    }
    if (status === 'speaking') {
      const base = activeEmotion ? `${d.speaking} · ${d.emotions[activeEmotion]}` : d.speaking;
      return `${base}${queueSuffix}`;
    }
    if (status === 'preparing') return `${d.preparing}${queueSuffix}`;
    if (!isCloud && !browserAvailable) return d.unsupported;
    return d.idle;
  })();

  const statusColor =
    error || (!isCloud && !browserAvailable)
      ? 'var(--md-sys-color-error)'
      : status === 'speaking'
        ? 'var(--md-sys-color-primary)'
        : 'var(--md-sys-color-on-surface-variant)';

  return (
    <div className="flex flex-col gap-2.5">
      <div
        className="rounded-[14px] p-2 flex flex-col gap-1.5"
        style={{
          background: 'var(--md-sys-color-surface-container-low)',
          border: '1px solid var(--md-sys-color-outline-variant)',
        }}
      >
        <div className="flex items-start gap-1.5">
          <textarea
            value={text}
            rows={3}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSpeak();
              }
            }}
            placeholder={d.placeholder}
            className="flex-1 min-w-0 resize-none bg-transparent text-[12.5px] leading-snug outline-none select-text"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          {statusText !== d.idle && (
            <p
              className="min-w-0 flex-1 px-1 text-[10.5px] font-medium truncate"
              style={{ color: statusColor }}
              aria-live="polite"
            >
              {statusText}
            </p>
          )}
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {busy && (
              <button
                type="button"
                onClick={handleSpeak}
                disabled={!text.trim()}
                className="md3-interactive h-8 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-default"
                style={inputStyle}
                title="Add to speech queue"
              >
                + Queue
              </button>
            )}
            <button
              type="button"
              onClick={() => (busy ? engine.stop() : handleSpeak())}
              disabled={!busy && !text.trim()}
              className="md3-interactive h-8 px-3 rounded-full text-[12px] font-medium flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-default"
              style={{
                background: 'var(--md-sys-color-primary)',
                color: 'var(--md-sys-color-on-primary)',
              }}
            >
              {status === 'preparing' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : busy ? (
                <Square className="w-3 h-3 fill-current" />
              ) : null}
              <span>{busy ? d.stop : d.speak}</span>
            </button>
          </div>
        </div>
      </div>

      <SpeechSettingsBlock onPickSample={setText} />
      {isLocalTikTokHost() && <TikTokLiveCard />}
    </div>
  );
};

const TIKTOK_USERNAME_KEY = 'live2d-studio-tiktok-username';

const SIM_CHATS: Array<{ author: string; id: string; ja: string }> = [
  { author: 'Rina', id: 'Halo! Lagi ngapain nih sekarang?', ja: 'こんにちは！今はどう過ごしてるの？' },
  { author: 'Dito', id: 'Suaranya enak banget didenger!', ja: '声がすごく落ち着くね！' },
  { author: 'Nadia', id: 'Boleh sapa aku dong!', ja: '名前を呼んでもらえるかな？' },
  { author: 'Kevin', id: 'Semangat live nya hari ini!', ja: '今日の配信も頑張って！' },
];

const TikTokLiveCard: React.FC = () => {
  const store = getTikTokLiveBridgeStore();
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { bridgeOnline, busy, actionError, status } = snap;
  const simCounterRef = useRef(0);
  const [expanded, setExpanded] = useState(true);
  const [username, setUsername] = useState<string>(() => {
    try {
      return window.localStorage.getItem(TIKTOK_USERNAME_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [signKey, setSignKey] = useState('');

  useEffect(() => {
    if (status.username && !username) {
      setUsername(status.username);
    }
  }, [status.username, username]);

  const handleUsernameChange = (val: string): void => {
    setUsername(val);
    try {
      window.localStorage.setItem(TIKTOK_USERNAME_KEY, val);
    } catch {
      // ignore storage restrictions
    }
  };

  const badgeText = !bridgeOnline
    ? 'Offline'
    : status.connected
      ? `Live · ${status.viewerCount}`
      : status.connecting
        ? 'Connecting…'
        : 'Online';

  const badgeColor = !bridgeOnline
    ? 'var(--md-sys-color-on-surface-variant)'
    : status.connected
      ? '#2E9F23'
      : 'var(--md-sys-color-primary)';

  return (
    <div
      className="rounded-[14px] p-2.5 flex flex-col gap-2"
      style={{
        background: 'var(--md-sys-color-surface-container-low)',
        border: '1px solid var(--md-sys-color-outline-variant)',
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Radio className="w-3.5 h-3.5 shrink-0" style={{ color: badgeColor }} />
          <span className="text-[12px] font-semibold truncate">TikTok Live</span>
          <span
            className="px-1.5 py-0.5 rounded-full text-[10px] font-medium font-mono-num shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container-high)',
              color: badgeColor,
            }}
          >
            {badgeText}
          </span>
          {bridgeOnline && status.queueSize > 0 && (
            <span
              className="text-[10px] font-mono-num text-[var(--md-sys-color-on-surface-variant)] shrink-0"
              title={`Gifts: ${status.queueBreakdown.gifts}, Social: ${status.queueBreakdown.social}, Chat: ${status.queueBreakdown.chat}`}
            >
              Q:{status.queueSize} (G{status.queueBreakdown.gifts} C{status.queueBreakdown.chat})
            </span>
          )}
        </div>
        {expanded ? (
          <ChevronUp className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-on-surface-variant)]" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-on-surface-variant)]" />
        )}
      </button>

      {expanded && !bridgeOnline && (
        <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--md-sys-color-on-surface-variant)]">
          <span>Offline — run NAE start_tiktok_live.bat (port 8766)</span>
          <button
            type="button"
            onClick={() => void store.refreshProbe()}
            className="md3-interactive px-2 h-7 rounded-full text-[10.5px] font-medium flex items-center gap-1 cursor-pointer shrink-0"
            style={inputStyle}
          >
            <RefreshCw className="w-3 h-3" />
            <span>Check</span>
          </button>
        </div>
      )}

      {expanded && bridgeOnline && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1.5">
            <input
              type="text"
              value={username}
              onChange={(e) => handleUsernameChange(e.target.value)}
              placeholder="@username_tiktok"
              aria-label="TikTok Username"
              className="h-8 px-2.5 rounded-[10px] text-[12px] outline-none select-text"
              style={inputStyle}
            />
            <input
              type="password"
              value={signKey}
              onChange={(e) => setSignKey(e.target.value)}
              placeholder={
                status.hasSignApiKey
                  ? 'EulerStream Key (configured — leave blank to keep)'
                  : 'EulerStream API Key (optional)'
              }
              aria-label="EulerStream API Key"
              className="h-8 px-2.5 rounded-[10px] text-[11.5px] font-mono-num outline-none select-text"
              style={inputStyle}
            />
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy || (!status.connected && !status.connecting && !username.trim())}
              onClick={() => {
                if (status.connected || status.connecting) {
                  void store.disconnect();
                } else {
                  void store.connect(username, signKey);
                }
              }}
              className="md3-interactive flex-1 h-8 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer disabled:opacity-40"
              style={{
                background:
                  status.connected || status.connecting
                    ? 'var(--md-sys-color-secondary-container)'
                    : 'var(--md-sys-color-primary)',
                color:
                  status.connected || status.connecting
                    ? 'var(--md-sys-color-on-secondary-container)'
                    : 'var(--md-sys-color-on-primary)',
              }}
            >
              {status.connected || status.connecting ? 'Disconnect' : 'Connect'}
            </button>

            <button
              type="button"
              onClick={() => void store.updateConfig({ paused: !status.paused })}
              className="md3-interactive h-8 px-2.5 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer"
              style={inputStyle}
              title={status.paused ? 'Resume' : 'Pause'}
            >
              {status.paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              <span>{status.paused ? 'Resume' : 'Pause'}</span>
            </button>

            <button
              type="button"
              onClick={() => void store.skip()}
              className="md3-interactive h-8 px-2.5 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer"
              style={{
                background: 'var(--md-sys-color-error-container)',
                color: 'var(--md-sys-color-on-error-container)',
              }}
              title="Stop & Skip Current Speech"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              <span>Skip</span>
            </button>
          </div>

          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1 p-0.5 rounded-full" style={inputStyle}>
              {(['ai', 'echo'] as const).map((mode) => {
                const active = status.replyMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => void store.updateConfig({ replyMode: mode })}
                    className="md3-interactive px-2.5 h-6 rounded-full text-[10.5px] font-medium cursor-pointer"
                    style={{
                      background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                      color: active
                        ? 'var(--md-sys-color-on-primary)'
                        : 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    {mode === 'ai' ? 'AI Reply' : 'Read Chat'}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1 p-0.5 rounded-full" style={inputStyle}>
              {(['id', 'ja'] as const).map((lang) => {
                const active = status.lang === lang;
                return (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => void store.updateConfig({ lang })}
                    className="md3-interactive px-2 h-6 rounded-full text-[10.5px] font-medium uppercase cursor-pointer"
                    style={{
                      background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                      color: active
                        ? 'var(--md-sys-color-on-primary)'
                        : 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    {lang}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const pick = SIM_CHATS[simCounterRef.current % SIM_CHATS.length];
                simCounterRef.current += 1;
                void store.simulate({
                  kind: 'chat',
                  author: pick.author,
                  text: status.lang === 'ja' ? pick.ja : pick.id,
                });
              }}
              className="md3-interactive flex-1 h-7 rounded-full text-[10.5px] font-medium cursor-pointer"
              style={inputStyle}
            >
              Test Chat
            </button>
            <button
              type="button"
              onClick={() =>
                void store.simulate({
                  kind: 'gift',
                  author: 'Budi',
                  giftName: 'Rose',
                  giftCount: 5,
                  diamondCount: 5,
                })
              }
              className="md3-interactive flex-1 h-7 rounded-full text-[10.5px] font-medium cursor-pointer"
              style={inputStyle}
            >
              Test Gift
            </button>
            <button
              type="button"
              disabled={status.queueSize === 0}
              onClick={() => void store.clearQueue()}
              className="md3-interactive h-7 px-2.5 rounded-full text-[10.5px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-default shrink-0"
              style={inputStyle}
              title="Clear pending TikTok queue"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear Q</span>
            </button>
          </div>

          {(actionError || status.lastError) && (
            <p
              className="text-[10.5px] leading-snug px-1"
              style={{ color: 'var(--md-sys-color-error)' }}
            >
              {actionError || status.lastError}
            </p>
          )}

          {status.activeJob && (
            <div
              className="rounded-[10px] px-2 py-1.5 text-[11px] leading-snug"
              style={{
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
              }}
            >
              <div className="flex items-center justify-between gap-1.5 mb-0.5">
                <span className="font-semibold truncate">{status.activeJob.author}:</span>
                {(status.activeJob.batchCount ?? 1) > 1 && (
                  <span
                    className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-num shrink-0"
                    style={{
                      background: 'var(--md-sys-color-primary)',
                      color: 'var(--md-sys-color-on-primary)',
                    }}
                  >
                    Batch ×{status.activeJob.batchCount}
                  </span>
                )}
              </div>
              <span>{status.activeJob.cleanText}</span>
            </div>
          )}

          {status.recentEvents.length > 0 && (
            <div className="flex flex-col gap-1 max-h-28 overflow-y-auto pr-0.5">
              {status.recentEvents
                .slice(-6)
                .reverse()
                .map((ev) => (
                  <div
                    key={ev.id}
                    className="text-[10.5px] leading-snug px-2 py-1 rounded-[8px] truncate"
                    style={{
                      background: 'var(--md-sys-color-surface-container)',
                      color: 'var(--md-sys-color-on-surface)',
                    }}
                    title={`${ev.nickname}: ${ev.text}`}
                  >
                    <span className="font-semibold">
                      {ev.kind === 'gift' ? `[Gift] ${ev.nickname}` : ev.nickname}:
                    </span>{' '}
                    <span>{ev.text}</span>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
