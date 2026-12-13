import type { WsLike } from './petBridgeCore';

export type ObsSyncRole = 'obs' | 'controller';

export interface PartStateEntry {
  visible: boolean;
  opacity: number;
}

export type PartStateMap = Record<string, PartStateEntry>;

export interface CursorSample {
  x: number;
  y: number;
}

export interface ScreenBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NormalizedCursor {
  x: number;
  y: number;
  rawX: number;
  rawY: number;
}

export interface CursorSnapshot extends NormalizedCursor {
  ts: number;
}

export interface CursorProvider {
  isSupported(): boolean;
  sample(): { cursor: CursorSample; bounds: ScreenBounds } | null;
}

export interface ObsStageState {
  characterId: string;
  partStates: PartStateMap;
  showMeshWireframe: boolean;
}

export type ObsSyncClientMessage =
  | ({ type: 'stage:state' } & ObsStageState)
  | { type: 'stage:frame'; params: Record<string, number>; ts: number };

export type ObsSyncServerMessage =
  | { type: 'obs:peers'; obsCount: number; controllerCount: number }
  | ({ type: 'obs:cursor' } & CursorSnapshot)
  | ({ type: 'stage:state' } & ObsStageState)
  | { type: 'stage:frame'; params: Record<string, number>; ts: number };

export interface ObsSyncStatus {
  available: true;
  obsCount: number;
  controllerCount: number;
  cursorSupported: boolean;
  lastCursor: CursorSnapshot | null;
}

const WS_OPEN = 1;
const CURSOR_EPSILON = 0.0015;
const CURSOR_KEEPALIVE_MS = 250;

/**
 * Checks whether an HTTP upgrade URL targets the OBS sync WebSocket endpoint.
 */
export function isObsSyncWsUpgradePath(url: string | undefined): boolean {
  if (!url) return false;
  const pathname = url.split('?')[0];
  return pathname === '/obs-sync-ws';
}

/**
 * Extracts the client role (`obs` or `controller`) from a WebSocket upgrade URL.
 */
export function parseObsSyncRole(url: string | undefined): ObsSyncRole {
  if (!url) return 'controller';
  const queryIdx = url.indexOf('?');
  if (queryIdx < 0) return 'controller';
  const sp = new URLSearchParams(url.slice(queryIdx + 1));
  return sp.get('role') === 'obs' ? 'obs' : 'controller';
}

/**
 * Maps absolute desktop pointer coordinates into clamped studio look-at space `[-1, 1]`.
 */
export function normalizeScreenCursor(cursor: CursorSample, bounds: ScreenBounds): NormalizedCursor {
  const safeW = Math.max(1, bounds.width);
  const safeH = Math.max(1, bounds.height);
  const nx = ((cursor.x - bounds.left) / safeW) * 2 - 1;
  const ny = -(((cursor.y - bounds.top) / safeH) * 2 - 1);
  return {
    x: Math.max(-1, Math.min(1, nx)) || 0,
    y: Math.max(-1, Math.min(1, ny)) || 0,
    rawX: cursor.x,
    rawY: cursor.y,
  };
}

function sendJson(ws: WsLike, payload: string): void {
  if (ws.readyState !== WS_OPEN) return;
  try {
    ws.send(payload);
  } catch {
    // Socket closed concurrently during broadcast.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Creates the shared stateful coordinator for OBS Browser Source cursor polling and live studio sync.
 */
export function createObsSyncCore(
  cursorProvider: CursorProvider,
  options?: { pollMs?: number; now?: () => number },
) {
  const pollMs = Math.max(8, options?.pollMs ?? 16);
  const now = options?.now ?? (() => Date.now());
  const controllers = new Set<WsLike>();
  const obsClients = new Set<WsLike>();
  let latestState: ObsStageState | null = null;
  let lastCursor: CursorSnapshot | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  function broadcastTo(targets: Iterable<WsLike>, msg: ObsSyncServerMessage): void {
    const encoded = JSON.stringify(msg);
    for (const ws of targets) {
      sendJson(ws, encoded);
    }
  }

  function broadcastPeers(): void {
    const msg: ObsSyncServerMessage = {
      type: 'obs:peers',
      obsCount: obsClients.size,
      controllerCount: controllers.size,
    };
    const encoded = JSON.stringify(msg);
    for (const ws of controllers) sendJson(ws, encoded);
    for (const ws of obsClients) sendJson(ws, encoded);
  }

  function pollCursorOnce(): CursorSnapshot | null {
    if (!cursorProvider.isSupported()) return null;
    const sampled = cursorProvider.sample();
    if (!sampled) return null;
    const norm = normalizeScreenCursor(sampled.cursor, sampled.bounds);
    const ts = now();
    const moved =
      lastCursor === null ||
      Math.abs(norm.x - lastCursor.x) > CURSOR_EPSILON ||
      Math.abs(norm.y - lastCursor.y) > CURSOR_EPSILON ||
      ts - lastCursor.ts >= CURSOR_KEEPALIVE_MS;

    if (!moved) return null;

    lastCursor = { ...norm, ts };
    if (obsClients.size > 0) {
      broadcastTo(obsClients, { type: 'obs:cursor', ...lastCursor });
      broadcastTo(controllers, { type: 'obs:cursor', ...lastCursor });
    }
    return lastCursor;
  }

  function ensurePolling(): void {
    if (obsClients.size === 0 || !cursorProvider.isSupported()) {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      return;
    }
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        pollCursorOnce();
      }, pollMs);
      pollTimer.unref?.();
    }
  }

  function handleMessage(ws: WsLike, role: ObsSyncRole, raw: Buffer | string): void {
    if (role !== 'controller') return;
    let parsed: unknown;
    try {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return;

    if (
      parsed.type === 'stage:state' &&
      typeof parsed.characterId === 'string' &&
      isRecord(parsed.partStates)
    ) {
      latestState = {
        characterId: parsed.characterId,
        partStates: parsed.partStates as PartStateMap,
        showMeshWireframe: Boolean(parsed.showMeshWireframe),
      };
      if (obsClients.size > 0) {
        broadcastTo(obsClients, { type: 'stage:state', ...latestState });
      }
      return;
    }

    if (
      parsed.type === 'stage:frame' &&
      isRecord(parsed.params) &&
      typeof parsed.ts === 'number'
    ) {
      if (obsClients.size > 0) {
        broadcastTo(obsClients, {
          type: 'stage:frame',
          params: parsed.params as Record<string, number>,
          ts: parsed.ts,
        });
      }
    }
  }

  function attachClient(ws: WsLike, role: ObsSyncRole): void {
    const group = role === 'obs' ? obsClients : controllers;
    group.add(ws);

    let cleaned = false;
    const detach = () => {
      if (cleaned) return;
      cleaned = true;
      group.delete(ws);
      ensurePolling();
      broadcastPeers();
    };

    ws.on('message', (data) => handleMessage(ws, role, data));
    ws.on('close', detach);
    ws.on('error', detach);

    broadcastPeers();

    if (role === 'obs') {
      if (latestState) {
        sendJson(ws, JSON.stringify({ type: 'stage:state', ...latestState }));
      }
      if (lastCursor) {
        sendJson(ws, JSON.stringify({ type: 'obs:cursor', ...lastCursor }));
      } else {
        pollCursorOnce();
      }
      ensurePolling();
    }
  }

  function getStatus(): ObsSyncStatus {
    const cursorSupported = cursorProvider.isSupported();
    if (!lastCursor && cursorSupported) {
      const sampled = cursorProvider.sample();
      if (sampled) {
        lastCursor = { ...normalizeScreenCursor(sampled.cursor, sampled.bounds), ts: now() };
      }
    }
    return {
      available: true,
      obsCount: obsClients.size,
      controllerCount: controllers.size,
      cursorSupported,
      lastCursor,
    };
  }

  function dispose(): void {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    for (const ws of controllers) ws.close?.();
    for (const ws of obsClients) ws.close?.();
    controllers.clear();
    obsClients.clear();
  }

  return {
    attachClient,
    pollCursorOnce,
    getStatus,
    dispose,
  };
}
