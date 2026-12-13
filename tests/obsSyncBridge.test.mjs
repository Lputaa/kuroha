import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadObsSyncModules() {
  const bundleEntry = async (relPath) => {
    const res = await build({
      entryPoints: [path.join(ROOT_DIR, relPath)],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
    });
    const code = Buffer.from(res.outputFiles[0].contents).toString('base64');
    return import(`data:text/javascript;base64,${code}`);
  };
  const [coreMod, clientMod] = await Promise.all([
    bundleEntry('server/obsSyncCore.ts'),
    bundleEntry('src/bridge/obsSyncClient.ts'),
  ]);
  return { ...coreMod, ...clientMod };
}

class MockSocket {
  constructor() {
    this.readyState = 1;
    this.sent = [];
    this.handlers = new Map();
    this.closed = false;
  }
  on(event, cb) {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
  }
  emit(event, ...args) {
    for (const cb of this.handlers.get(event) ?? []) {
      cb(...args);
    }
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.readyState = 3;
    this.emit('close');
  }
}

test('isObsSyncWsUpgradePath and parseObsSyncRole match /obs-sync-ws endpoints', async () => {
  const { isObsSyncWsUpgradePath, parseObsSyncRole, isLocalObsSyncHost } = await loadObsSyncModules();

  assert.equal(isObsSyncWsUpgradePath('/obs-sync-ws?role=obs'), true);
  assert.equal(isObsSyncWsUpgradePath('/obs-sync-ws'), true);
  assert.equal(isObsSyncWsUpgradePath('/pet-ws?role=pet'), false);
  assert.equal(isObsSyncWsUpgradePath(undefined), false);

  assert.equal(parseObsSyncRole('/obs-sync-ws?role=obs'), 'obs');
  assert.equal(parseObsSyncRole('/obs-sync-ws?role=controller'), 'controller');
  assert.equal(parseObsSyncRole('/obs-sync-ws'), 'controller');

  assert.equal(isLocalObsSyncHost('localhost'), true);
  assert.equal(isLocalObsSyncHost('127.0.0.1'), true);
  assert.equal(isLocalObsSyncHost('[::1]'), true);
  assert.equal(isLocalObsSyncHost('example.workers.dev'), false);
});

test('normalizeScreenCursor maps primary and multi-monitor bounds to [-1, 1]', async () => {
  const { normalizeScreenCursor } = await loadObsSyncModules();

  const center = normalizeScreenCursor(
    { x: 960, y: 540 },
    { left: 0, top: 0, width: 1920, height: 1080 },
  );
  assert.equal(center.x, 0);
  assert.equal(center.y, 0);

  const topRight = normalizeScreenCursor(
    { x: 1920, y: 0 },
    { left: 0, top: 0, width: 1920, height: 1080 },
  );
  assert.equal(topRight.x, 1);
  assert.equal(topRight.y, 1);

  const leftMonitorEdge = normalizeScreenCursor(
    { x: -1920, y: 1080 },
    { left: -1920, top: 0, width: 3840, height: 1080 },
  );
  assert.equal(leftMonitorEdge.x, -1);
  assert.equal(leftMonitorEdge.y, -1);

  const clampedOutOfBounds = normalizeScreenCursor(
    { x: 5000, y: -500 },
    { left: 0, top: 0, width: 1920, height: 1080 },
  );
  assert.equal(clampedOutOfBounds.x, 1);
  assert.equal(clampedOutOfBounds.y, 1);
});

test('obsSyncCore replays cached state, relays frames, broadcasts peer counts, and deduplicates cursor samples', async () => {
  const { createObsSyncCore } = await loadObsSyncModules();

  let nowMs = 1000;
  let currentSample = {
    cursor: { x: 480, y: 270 },
    bounds: { left: 0, top: 0, width: 1920, height: 1080 },
  };
  const core = createObsSyncCore(
    {
      isSupported: () => true,
      sample: () => currentSample,
    },
    { pollMs: 16, now: () => nowMs },
  );

  try {
    const controller = new MockSocket();
    core.attachClient(controller, 'controller');
    assert.deepEqual(controller.sent.at(-1), {
      type: 'obs:peers',
      obsCount: 0,
      controllerCount: 1,
    });

    // Controller sets character/part state before OBS connects
    controller.emit(
      'message',
      JSON.stringify({
        type: 'stage:state',
        characterId: 'char_test',
        partStates: { pose_arms_folded: { visible: true, opacity: 1 } },
        showMeshWireframe: true,
      }),
    );

    const obs = new MockSocket();
    core.attachClient(obs, 'obs');

    const latestPeers = controller.sent.filter((m) => m.type === 'obs:peers').at(-1);
    assert.ok(latestPeers);
    assert.equal(latestPeers.obsCount, 1);

    const obsTypes = obs.sent.map((m) => m.type);
    assert.ok(obsTypes.includes('obs:peers'));
    assert.ok(obsTypes.includes('stage:state'));
    assert.ok(obsTypes.includes('obs:cursor'));

    const stateMsg = obs.sent.find((m) => m.type === 'stage:state');
    assert.equal(stateMsg.characterId, 'char_test');
    assert.equal(stateMsg.partStates.pose_arms_folded.visible, true);
    assert.equal(stateMsg.showMeshWireframe, true);

    // Same cursor position within keepalive window is skipped
    nowMs = 1050;
    assert.equal(core.pollCursorOnce(), null);

    // Moved cursor emits obs:cursor
    nowMs = 1070;
    currentSample = {
      cursor: { x: 1440, y: 810 },
      bounds: { left: 0, top: 0, width: 1920, height: 1080 },
    };
    const moved = core.pollCursorOnce();
    assert.ok(moved);
    assert.equal(obs.sent.at(-1).type, 'obs:cursor');
    assert.ok(Math.abs(obs.sent.at(-1).x - 0.5) < 0.001);
    assert.ok(Math.abs(obs.sent.at(-1).y - -0.5) < 0.001);

    // Controller frame relays directly to OBS
    controller.emit(
      'message',
      JSON.stringify({
        type: 'stage:frame',
        params: { ParamMouthOpenY: 0.72 },
        ts: 1234,
      }),
    );
    assert.deepEqual(obs.sent.at(-1), {
      type: 'stage:frame',
      params: { ParamMouthOpenY: 0.72 },
      ts: 1234,
    });

    const status = core.getStatus();
    assert.equal(status.available, true);
    assert.equal(status.obsCount, 1);
    assert.equal(status.controllerCount, 1);
    assert.equal(status.cursorSupported, true);
    assert.ok(status.lastCursor);

    obs.close();
    assert.deepEqual(controller.sent.at(-1), {
      type: 'obs:peers',
      obsCount: 0,
      controllerCount: 1,
    });
  } finally {
    core.dispose();
  }
});
