import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadStageBridgeModules() {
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
  const [bridgeMod, live2dMod] = await Promise.all([
    bundleEntry('src/bridge/stageSyncBridge.ts'),
    bundleEntry('src/types/live2d.ts'),
  ]);
  return { ...bridgeMod, ...live2dMod };
}

test('buildPopoutStageUrl strips stale flags and defaults bg=chroma with stage=1', async () => {
  const { buildPopoutStageUrl } = await loadStageBridgeModules();

  const out = buildPopoutStageUrl(
    'http://localhost:5173/?obs=1&char=dafeiyu&mode=webcam&source=iphone#hash',
    {
      characterId: 'char_a',
      zoom: 1.05,
      panX: 0.1,
      panY: -0.06,
    }
  );
  const parsed = new URL(out);
  assert.equal(parsed.origin, 'http://localhost:5173');
  assert.equal(parsed.hash, '');
  assert.equal(parsed.searchParams.get('obs'), null);
  assert.equal(parsed.searchParams.get('mode'), null);
  assert.equal(parsed.searchParams.get('stage'), '1');
  assert.equal(parsed.searchParams.get('char'), 'char_a');
  assert.equal(parsed.searchParams.get('bg'), 'chroma');
  assert.equal(parsed.searchParams.get('zoom'), '1.05');
  assert.equal(parsed.searchParams.get('panX'), '0.10');
  assert.equal(parsed.searchParams.get('panY'), '-0.06');
});

test('resolveStageBackground honors defaults and explicit queryBg overrides', async () => {
  const { resolveStageBackground } = await loadStageBridgeModules();

  assert.equal(resolveStageBackground(false, true, null), 'chroma');
  assert.equal(resolveStageBackground(true, false, null), 'transparent');
  assert.equal(resolveStageBackground(false, false, null), 'studio');

  assert.equal(resolveStageBackground(true, false, 'chroma'), 'chroma');
  assert.equal(resolveStageBackground(false, true, 'dark'), 'dark');
  assert.equal(resolveStageBackground(false, true, 'transparent'), 'transparent');
});

test('createStageSyncChannel exchanges hello, state, frame, bye across peers and stops after close', async () => {
  const { createStageSyncChannel, createDefaultParams } = await loadStageBridgeModules();

  const bus = new Map();
  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      if (!bus.has(name)) bus.set(name, new Set());
      bus.get(name).add(this);
    }
    postMessage(data) {
      if (this.closed) return;
      for (const peer of bus.get(this.name) ?? []) {
        if (peer !== this && !peer.closed && peer.onmessage) {
          peer.onmessage({ data: structuredClone(data) });
        }
      }
    }
    close() {
      this.closed = true;
      bus.get(this.name)?.delete(this);
    }
  }

  const recvCtrl = [];
  const recvStage = [];
  const ctrl = createStageSyncChannel(
    (m) => recvCtrl.push(m),
    'test-channel',
    MockBroadcastChannel
  );
  const stage = createStageSyncChannel(
    (m) => recvStage.push(m),
    'test-channel',
    MockBroadcastChannel
  );

  stage.post({ type: 'stage:hello', peerId: 'popup-1' });
  ctrl.post({
    type: 'stage:state',
    characterId: 'pack_1',
    partStates: { prop_dark_tights: { visible: true, opacity: 1 } },
    showMeshWireframe: false,
  });
  const params = createDefaultParams();
  params.ParamAngleX = 12;
  ctrl.post({ type: 'stage:frame', params, ts: 1234 });
  stage.post({ type: 'stage:bye', peerId: 'popup-1' });

  assert.equal(recvCtrl.length, 2);
  assert.equal(recvCtrl[0].type, 'stage:hello');
  assert.equal(recvCtrl[0].peerId, 'popup-1');
  assert.equal(recvCtrl[1].type, 'stage:bye');

  assert.equal(recvStage.length, 2);
  assert.equal(recvStage[0].type, 'stage:state');
  assert.equal(recvStage[0].partStates.prop_dark_tights.visible, true);
  assert.equal(recvStage[1].type, 'stage:frame');
  assert.equal(recvStage[1].params.ParamAngleX, 12);

  stage.close();
  ctrl.post({ type: 'stage:frame', params, ts: 5678 });
  assert.equal(recvStage.length, 2);
  ctrl.close();
});
