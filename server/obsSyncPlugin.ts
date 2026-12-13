import { createRequire } from 'node:module';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { WebSocketServer } from 'ws';
import {
  createObsSyncCore,
  isObsSyncWsUpgradePath,
  parseObsSyncRole,
  type CursorProvider,
  type ScreenBounds,
} from './obsSyncCore';
import { isLocalHostHeader } from './petBridgeCore';

const SM_CXSCREEN = 0;
const SM_CYSCREEN = 1;
const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;

/**
 * Creates a Win32 desktop cursor provider via `koffi` + `user32.dll`.
 * Returns `isSupported() === false` on non-Windows platforms or if Win32 bindings fail to load,
 * and returns `null` from `sample()` cleanly if `GetCursorPos` is denied by OS desktop isolation.
 */
export function createWin32CursorProvider(): CursorProvider {
  if (process.platform !== 'win32') {
    return {
      isSupported: () => false,
      sample: () => null,
    };
  }

  let getCursorPos: ((lpPoint: Buffer) => number) | null = null;
  let getSystemMetrics: ((nIndex: number) => number) | null = null;
  const pointBuf = Buffer.alloc(8);

  try {
    const require = createRequire(import.meta.url);
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    getCursorPos = user32.func('int __stdcall GetCursorPos(void *lpPoint)');
    getSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int nIndex)');
  } catch {
    return {
      isSupported: () => false,
      sample: () => null,
    };
  }

  function readBounds(): ScreenBounds {
    if (!getSystemMetrics) {
      return { left: 0, top: 0, width: 1920, height: 1080 };
    }
    const vW = getSystemMetrics(SM_CXVIRTUALSCREEN);
    const vH = getSystemMetrics(SM_CYVIRTUALSCREEN);
    if (vW > 0 && vH > 0) {
      return {
        left: getSystemMetrics(SM_XVIRTUALSCREEN),
        top: getSystemMetrics(SM_YVIRTUALSCREEN),
        width: vW,
        height: vH,
      };
    }
    return {
      left: 0,
      top: 0,
      width: Math.max(1, getSystemMetrics(SM_CXSCREEN)),
      height: Math.max(1, getSystemMetrics(SM_CYSCREEN)),
    };
  }

  return {
    isSupported: () => getCursorPos !== null && getSystemMetrics !== null,
    sample: () => {
      if (!getCursorPos) return null;
      const ok = getCursorPos(pointBuf);
      if (!ok) return null;
      return {
        cursor: {
          x: pointBuf.readInt32LE(0),
          y: pointBuf.readInt32LE(4),
        },
        bounds: readBounds(),
      };
    },
  };
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function attachObsSyncServer(server: ViteDevServer | PreviewServer): void {
  const core = createObsSyncCore(createWin32CursorProvider(), { pollMs: 16 });
  const wss = new WebSocketServer({ noServer: true });

  server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
    const rawUrl = req.url || '';
    const pathname = rawUrl.split('?')[0];
    if (pathname !== '/api/obs-sync/status') {
      next();
      return;
    }
    if (!isLocalHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden: localhost only' });
      return;
    }
    if ((req.method || 'GET').toUpperCase() !== 'GET') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }
    sendJson(res, 200, core.getStatus());
  });

  server.httpServer?.on('upgrade', (req, socket, head) => {
    if (!isObsSyncWsUpgradePath(req.url)) {
      return;
    }
    if (!isLocalHostHeader(req.headers.host)) {
      socket.destroy();
      return;
    }
    const role = parseObsSyncRole(req.url);
    wss.handleUpgrade(req, socket, head, (ws) => {
      core.attachClient(ws, role);
    });
  });

  server.httpServer?.once('close', () => {
    wss.close();
    core.dispose();
  });
}

/**
 * Vite plugin serving `/api/obs-sync/status` and `/obs-sync-ws` for OBS Browser Source
 * global cursor tracking and cross-browser Studio sync (e.g. Chrome -> OBS Studio / TikTok).
 */
export function obsSyncPlugin(): Plugin {
  return {
    name: 'obs-sync-bridge',
    configureServer(server) {
      attachObsSyncServer(server);
    },
    configurePreviewServer(server) {
      attachObsSyncServer(server);
    },
  };
}
