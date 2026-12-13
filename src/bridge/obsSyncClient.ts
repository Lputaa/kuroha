import type { ParamValues } from '../types/live2d';

export type ObsSyncRole = 'obs' | 'controller';

export type ObsPartStateMap = Record<string, { visible: boolean; opacity: number }>;

export interface ObsCursorSnapshot {
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  ts: number;
}

export type ObsSyncClientMessage =
  | {
      type: 'stage:state';
      characterId: string;
      partStates: ObsPartStateMap;
      showMeshWireframe: boolean;
    }
  | {
      type: 'stage:frame';
      params: ParamValues;
      ts: number;
    };

export type ObsSyncServerMessage =
  | { type: 'obs:peers'; obsCount: number; controllerCount: number }
  | ({ type: 'obs:cursor' } & ObsCursorSnapshot)
  | {
      type: 'stage:state';
      characterId: string;
      partStates: ObsPartStateMap;
      showMeshWireframe: boolean;
    }
  | {
      type: 'stage:frame';
      params: ParamValues;
      ts: number;
    };

export interface ObsSyncStatus {
  available: boolean;
  obsCount: number;
  controllerCount: number;
  cursorSupported: boolean;
  lastCursor: ObsCursorSnapshot | null;
}

/**
 * Returns true when running on a local loopback origin where Vite serves `/api/obs-sync/status` and `/obs-sync-ws`.
 */
export function isLocalObsSyncHost(hostname?: string): boolean {
  const host = (hostname ?? (typeof window !== 'undefined' ? window.location.hostname : ''))
    .trim()
    .toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * Builds the local WebSocket URL for the OBS sync bridge.
 */
export function buildObsSyncWsUrl(role: ObsSyncRole): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/obs-sync-ws?role=${role}`;
}

/**
 * Probes the local Vite OBS sync bridge. Returns `null` silently on static hosts or when unreachable.
 */
export async function probeObsSyncBridge(): Promise<ObsSyncStatus | null> {
  if (!isLocalObsSyncHost()) return null;
  try {
    const res = await fetch('/api/obs-sync/status', { cache: 'no-store' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return null;
    const data = (await res.json()) as Partial<ObsSyncStatus>;
    if (!data || data.available !== true) return null;
    return {
      available: true,
      obsCount: Number(data.obsCount ?? 0),
      controllerCount: Number(data.controllerCount ?? 0),
      cursorSupported: Boolean(data.cursorSupported),
      lastCursor: data.lastCursor ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Reconnecting WebSocket client for controller-to-OBS sync and OS cursor updates.
 */
export class ObsSyncClient {
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectDelayMs = 1000;
  private reconnectTimer: number | null = null;
  private latestState: Extract<ObsSyncClientMessage, { type: 'stage:state' }> | null = null;

  constructor(
    private readonly role: ObsSyncRole,
    private readonly onMessage: (msg: ObsSyncServerMessage) => void,
    private readonly onConnectionChange?: (connected: boolean) => void,
  ) {
    this.connect();
  }

  private connect(): void {
    if (this.disposed) return;
    try {
      const ws = new WebSocket(buildObsSyncWsUrl(this.role));
      this.ws = ws;

      ws.onopen = () => {
        if (this.disposed || this.ws !== ws) return;
        this.reconnectDelayMs = 1000;
        this.onConnectionChange?.(true);
        if (this.role === 'controller' && this.latestState) {
          this.send(this.latestState);
        }
      };

      ws.onmessage = (ev) => {
        if (this.disposed || typeof ev.data !== 'string') return;
        try {
          const parsed = JSON.parse(ev.data) as ObsSyncServerMessage;
          if (parsed && typeof parsed.type === 'string') {
            this.onMessage(parsed);
          }
        } catch {
          // Ignore malformed bridge frames.
        }
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        this.onConnectionChange?.(false);
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        // Closed handler triggers reconnect.
      };
    } catch {
      this.onConnectionChange?.(false);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(4000, this.reconnectDelayMs * 2);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  send(msg: ObsSyncClientMessage): void {
    if (this.disposed) return;
    if (msg.type === 'stage:state') {
      this.latestState = msg;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(msg));
      } catch {
        // Reconnect path handles broken sockets.
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.onConnectionChange?.(false);
  }
}
