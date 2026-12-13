export type TikTokReplyMode = 'ai' | 'echo';
export type TikTokLang = 'id' | 'ja';
export type TikTokEventKind = 'gift' | 'follow' | 'share' | 'chat';

export interface TikTokFeedEvent {
  id: string;
  kind: TikTokEventKind;
  userId: string;
  nickname: string;
  text: string;
  giftName: string;
  giftCount: number;
  diamondCount: number;
  ts: number;
}

export interface TikTokQueueBreakdown {
  gifts: number;
  social: number;
  chat: number;
}

export interface TikTokSpeakPayload {
  jobId: string;
  text: string;
  cleanText: string;
  emotion: string;
  lang: TikTokLang;
  author: string;
  eventKind: TikTokEventKind;
  eventText: string;
  batchCount?: number;
}

export interface TikTokBridgeStatus {
  ok: boolean;
  service: string;
  tiktokLibAvailable: boolean;
  connected: boolean;
  connecting: boolean;
  username: string;
  paused: boolean;
  replyMode: TikTokReplyMode;
  lang: TikTokLang;
  cooldownSec: number;
  batchSize: number;
  queueSize: number;
  queueBreakdown: TikTokQueueBreakdown;
  viewerCount: number;
  sseClients: number;
  hasSignApiKey: boolean;
  lastError: string | null;
  activeJob: TikTokSpeakPayload | null;
  recentEvents: TikTokFeedEvent[];
}

export interface TikTokLiveSnapshot {
  bridgeOnline: boolean;
  sseConnected: boolean;
  busy: boolean;
  actionError: string | null;
  status: TikTokBridgeStatus;
}

export interface TikTokBridgeUrls {
  baseUrl: string;
  health: string;
  status: string;
  events: string;
  connect: string;
  disconnect: string;
  config: string;
  skip: string;
  clearQueue: string;
  speechDone: string;
  simulate: string;
}

export const TIKTOK_DEFAULT_BRIDGE_URL = 'http://127.0.0.1:8766';

export const UNAVAILABLE_TIKTOK_STATUS: TikTokBridgeStatus = {
  ok: false,
  service: 'nae-tiktok-bridge',
  tiktokLibAvailable: false,
  connected: false,
  connecting: false,
  username: '',
  paused: false,
  replyMode: 'ai',
  lang: 'id',
  cooldownSec: 3,
  batchSize: 3,
  queueSize: 0,
  queueBreakdown: { gifts: 0, social: 0, chat: 0 },
  viewerCount: 0,
  sseClients: 0,
  hasSignApiKey: false,
  lastError: null,
  activeJob: null,
  recentEvents: [],
};

/**
 * Returns true when running on a local loopback origin permitted to reach local NAE ports.
 */
export function isLocalTikTokHost(hostname?: string): boolean {
  const host = (hostname ?? (typeof window !== 'undefined' ? window.location.hostname : ''))
    .trim()
    .toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function resolveTikTokBridgeUrl(search?: string, hostname?: string): string {
  if (!isLocalTikTokHost(hostname)) return TIKTOK_DEFAULT_BRIDGE_URL;
  const queryStr = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const portParam = new URLSearchParams(queryStr).get('tiktokPort');
  if (portParam && /^\d+$/.test(portParam)) {
    const portNum = Number(portParam);
    if (portNum >= 1024 && portNum <= 65535) {
      return `http://127.0.0.1:${portNum}`;
    }
  }
  return TIKTOK_DEFAULT_BRIDGE_URL;
}

/**
 * Builds canonical local endpoints for the NAE TikTok Live bridge server.
 */
export function buildTikTokBridgeUrls(baseUrl = TIKTOK_DEFAULT_BRIDGE_URL): TikTokBridgeUrls {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '') || TIKTOK_DEFAULT_BRIDGE_URL;
  return {
    baseUrl: cleanBase,
    health: `${cleanBase}/health`,
    status: `${cleanBase}/api/tiktok/status`,
    events: `${cleanBase}/api/tiktok/events`,
    connect: `${cleanBase}/api/tiktok/connect`,
    disconnect: `${cleanBase}/api/tiktok/disconnect`,
    config: `${cleanBase}/api/tiktok/config`,
    skip: `${cleanBase}/api/tiktok/skip`,
    clearQueue: `${cleanBase}/api/tiktok/clear-queue`,
    speechDone: `${cleanBase}/api/tiktok/speech-done`,
    simulate: `${cleanBase}/api/tiktok/simulate`,
  };
}

/**
 * Parses and validates an incoming `speak` SSE JSON payload.
 */
export function parseTikTokSpeakPayload(raw: string): TikTokSpeakPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<TikTokSpeakPayload>;
    if (
      !parsed ||
      typeof parsed.jobId !== 'string' ||
      typeof parsed.text !== 'string' ||
      !parsed.text.trim()
    ) {
      return null;
    }
    return {
      jobId: parsed.jobId,
      text: parsed.text,
      cleanText: typeof parsed.cleanText === 'string' ? parsed.cleanText : parsed.text,
      emotion: typeof parsed.emotion === 'string' ? parsed.emotion : 'santai',
      lang: parsed.lang === 'ja' ? 'ja' : 'id',
      author: typeof parsed.author === 'string' ? parsed.author : 'Penonton',
      eventKind:
        parsed.eventKind === 'gift' ||
        parsed.eventKind === 'follow' ||
        parsed.eventKind === 'share' ||
        parsed.eventKind === 'chat'
          ? parsed.eventKind
          : 'chat',
      eventText: typeof parsed.eventText === 'string' ? parsed.eventText : '',
      batchCount:
        Number.isFinite(parsed.batchCount) && Number(parsed.batchCount) >= 1
          ? Math.floor(Number(parsed.batchCount))
          : 1,
    };
  } catch {
    return null;
  }
}

/**
 * Parses an incoming `/api/tiktok/status` or `/health` JSON response.
 */
export function parseTikTokBridgeStatus(raw: string): TikTokBridgeStatus | null {
  try {
    const data = JSON.parse(raw) as Partial<TikTokBridgeStatus>;
    if (!data || data.ok !== true || data.service !== 'nae-tiktok-bridge') {
      return null;
    }
    const bd = data.queueBreakdown as Partial<TikTokQueueBreakdown> | undefined;
    return {
      ok: true,
      service: 'nae-tiktok-bridge',
      tiktokLibAvailable: Boolean(data.tiktokLibAvailable),
      connected: Boolean(data.connected),
      connecting: Boolean(data.connecting),
      username: typeof data.username === 'string' ? data.username : '',
      paused: Boolean(data.paused),
      replyMode: data.replyMode === 'echo' ? 'echo' : 'ai',
      lang: data.lang === 'ja' ? 'ja' : 'id',
      cooldownSec: Number.isFinite(data.cooldownSec) ? Number(data.cooldownSec) : 3,
      batchSize: Number.isFinite(data.batchSize) ? Number(data.batchSize) : 3,
      queueSize: Number(data.queueSize ?? 0),
      queueBreakdown: {
        gifts: Number(bd?.gifts ?? 0),
        social: Number(bd?.social ?? 0),
        chat: Number(bd?.chat ?? 0),
      },
      viewerCount: Number(data.viewerCount ?? 0),
      sseClients: Number(data.sseClients ?? 0),
      hasSignApiKey: Boolean(data.hasSignApiKey),
      lastError: typeof data.lastError === 'string' ? data.lastError : null,
      activeJob: data.activeJob ?? null,
      recentEvents: Array.isArray(data.recentEvents) ? data.recentEvents : [],
    };
  } catch {
    return null;
  }
}

/**
 * Probes the local NAE TikTok Live bridge health endpoint without throwing on offline setups.
 */
export async function probeTikTokBridge(
  baseUrl = TIKTOK_DEFAULT_BRIDGE_URL,
): Promise<TikTokBridgeStatus | null> {
  if (!isLocalTikTokHost()) return null;
  const urls = buildTikTokBridgeUrls(baseUrl);
  try {
    const res = await fetch(urls.status, { cache: 'no-store' });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return null;
    return parseTikTokBridgeStatus(await res.text());
  } catch {
    return null;
  }
}

export interface TikTokStreamHandlers {
  onSpeak: (payload: TikTokSpeakPayload) => void;
  onStop: () => void;
}

class TikTokLiveBridgeStore {
  private snapshot: TikTokLiveSnapshot = {
    bridgeOnline: false,
    sseConnected: false,
    busy: false,
    actionError: null,
    status: UNAVAILABLE_TIKTOK_STATUS,
  };
  private readonly listeners = new Set<() => void>();
  private es: EventSource | null = null;
  private retryTimer: number | null = null;
  private baseUrl = TIKTOK_DEFAULT_BRIDGE_URL;
  private handlers: TikTokStreamHandlers | null = null;
  private started = false;

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public readonly getSnapshot = (): TikTokLiveSnapshot => this.snapshot;

  private update(patch: Partial<TikTokLiveSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) {
      l();
    }
  }

  public start(handlers: TikTokStreamHandlers, baseUrl = TIKTOK_DEFAULT_BRIDGE_URL): void {
    this.handlers = handlers;
    this.baseUrl = baseUrl;
    if (this.started || !isLocalTikTokHost()) return;
    this.started = true;
    void this.connectSseIfOnline();
  }

  public stop(): void {
    this.started = false;
    this.handlers = null;
    this.clearRetry();
    this.closeSse();
    this.update({
      bridgeOnline: false,
      sseConnected: false,
      busy: false,
      actionError: null,
      status: UNAVAILABLE_TIKTOK_STATUS,
    });
  }

  public async refreshProbe(): Promise<boolean> {
    if (!isLocalTikTokHost()) return false;
    const probed = await probeTikTokBridge(this.baseUrl);
    if (!probed) {
      this.closeSse();
      this.update({
        bridgeOnline: false,
        sseConnected: false,
        status: UNAVAILABLE_TIKTOK_STATUS,
      });
      return false;
    }
    this.update({ bridgeOnline: true, status: probed });
    if (this.started && !this.es) {
      this.openEventSource();
    }
    return true;
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetry(delayMs = 5000): void {
    if (!this.started || this.retryTimer !== null) return;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      void this.connectSseIfOnline();
    }, delayMs);
  }

  private closeSse(): void {
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  }

  private async connectSseIfOnline(): Promise<void> {
    if (!this.started) return;
    const probed = await probeTikTokBridge(this.baseUrl);
    if (!this.started) return;
    if (!probed) {
      this.closeSse();
      this.update({
        bridgeOnline: false,
        sseConnected: false,
        status: UNAVAILABLE_TIKTOK_STATUS,
      });
      this.scheduleRetry(5000);
      return;
    }
    this.update({ bridgeOnline: true, status: probed, actionError: null });
    this.openEventSource();
  }

  private openEventSource(): void {
    this.closeSse();
    const urls = buildTikTokBridgeUrls(this.baseUrl);
    const es = new EventSource(urls.events);
    this.es = es;

    es.onopen = () => {
      if (this.es !== es) return;
      this.update({ bridgeOnline: true, sseConnected: true, actionError: null });
    };

    es.addEventListener('status', (ev) => {
      const parsed = parseTikTokBridgeStatus((ev as MessageEvent).data);
      if (parsed) {
        this.update({ bridgeOnline: true, status: parsed });
      }
    });

    es.addEventListener('speak', (ev) => {
      const payload = parseTikTokSpeakPayload((ev as MessageEvent).data);
      if (payload) {
        this.handlers?.onSpeak(payload);
      }
    });

    es.addEventListener('stop', () => {
      this.handlers?.onStop();
    });

    es.onerror = () => {
      if (this.es !== es) return;
      this.closeSse();
      this.update({ sseConnected: false });
      this.scheduleRetry(4000);
    };
  }

  private async postJson<T = { ok: boolean; status?: TikTokBridgeStatus; error?: string }>(
    url: string,
    body?: Record<string, unknown>,
  ): Promise<T | null> {
    this.update({ busy: true, actionError: null });
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : '{}',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        status?: TikTokBridgeStatus;
        error?: string;
        reason?: string;
      };
      if (data.status) {
        this.update({ bridgeOnline: true, status: data.status });
      }
      if (!res.ok || data.ok === false) {
        const msg = data.error || data.reason || `HTTP ${res.status}`;
        this.update({ actionError: msg });
      }
      return data as T;
    } catch (err) {
      this.update({
        bridgeOnline: false,
        actionError: err instanceof Error ? err.message : 'Bridge offline',
      });
      return null;
    } finally {
      this.update({ busy: false });
    }
  }

  public async connect(username: string, signApiKey?: string): Promise<void> {
    if (!this.es) {
      await this.refreshProbe();
    }
    const urls = buildTikTokBridgeUrls(this.baseUrl);
    await this.postJson(urls.connect, {
      username: username.trim().replace(/^@+/, ''),
      ...(signApiKey?.trim() ? { signApiKey: signApiKey.trim() } : {}),
    });
  }

  public async disconnect(): Promise<void> {
    const urls = buildTikTokBridgeUrls(this.baseUrl);
    await this.postJson(urls.disconnect);
  }

  public async updateConfig(patch: {
    replyMode?: TikTokReplyMode;
    lang?: TikTokLang;
    paused?: boolean;
    cooldownSec?: number;
    batchSize?: number;
  }): Promise<void> {
    const urls = buildTikTokBridgeUrls(this.baseUrl);
    await this.postJson(urls.config, patch);
  }

  public async skip(): Promise<void> {
    const urls = buildTikTokBridgeUrls(this.baseUrl);
    this.handlers?.onStop();
    await this.postJson(urls.skip);
  }

  public async clearQueue(): Promise<void> {
    const urls = buildTikTokBridgeUrls(this.baseUrl);
    await this.postJson(urls.clearQueue);
  }

  public async notifySpeechDone(jobId: string): Promise<void> {
    const urls = buildTikTokBridgeUrls(this.baseUrl);
    try {
      await fetch(urls.speechDone, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId }),
      });
    } catch {
      // Ignore if bridge stopped concurrently.
    }
  }

  public async simulate(params: {
    kind: TikTokEventKind;
    author?: string;
    text?: string;
    giftName?: string;
    giftCount?: number;
    diamondCount?: number;
    bypassCooldown?: boolean;
  }): Promise<void> {
    if (!this.es) {
      await this.refreshProbe();
    }
    const urls = buildTikTokBridgeUrls(this.baseUrl);
    await this.postJson(urls.simulate, params);
  }
}

let storeInstance: TikTokLiveBridgeStore | null = null;

export function getTikTokLiveBridgeStore(): TikTokLiveBridgeStore {
  if (!storeInstance) {
    storeInstance = new TikTokLiveBridgeStore();
  }
  return storeInstance;
}
