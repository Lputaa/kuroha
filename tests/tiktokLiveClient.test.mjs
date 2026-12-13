import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadTikTokClientModule() {
  const res = await build({
    entryPoints: [path.join(ROOT_DIR, 'src/bridge/tiktokLiveClient.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
  });
  const code = Buffer.from(res.outputFiles[0].contents).toString('base64');
  return import(`data:text/javascript;base64,${code}`);
}

test('isLocalTikTokHost, resolveTikTokBridgeUrl, and buildTikTokBridgeUrls resolve local endpoints safely', async () => {
  const { isLocalTikTokHost, resolveTikTokBridgeUrl, buildTikTokBridgeUrls } = await loadTikTokClientModule();

  assert.equal(isLocalTikTokHost('localhost'), true);
  assert.equal(isLocalTikTokHost('127.0.0.1'), true);
  assert.equal(isLocalTikTokHost('[::1]'), true);
  assert.equal(isLocalTikTokHost('live.example.com'), false);

  assert.equal(resolveTikTokBridgeUrl('?tiktokPort=8767', 'localhost'), 'http://127.0.0.1:8767');
  assert.equal(resolveTikTokBridgeUrl('?tiktokPort=80', 'localhost'), 'http://127.0.0.1:8766');
  assert.equal(resolveTikTokBridgeUrl('?tiktokPort=8767', 'live.example.com'), 'http://127.0.0.1:8766');

  const urls = buildTikTokBridgeUrls('http://127.0.0.1:8766/');
  assert.equal(urls.baseUrl, 'http://127.0.0.1:8766');
  assert.equal(urls.health, 'http://127.0.0.1:8766/health');
  assert.equal(urls.events, 'http://127.0.0.1:8766/api/tiktok/events');
  assert.equal(urls.clearQueue, 'http://127.0.0.1:8766/api/tiktok/clear-queue');
  assert.equal(urls.speechDone, 'http://127.0.0.1:8766/api/tiktok/speech-done');
  assert.equal(urls.simulate, 'http://127.0.0.1:8766/api/tiktok/simulate');
});

test('parseTikTokSpeakPayload and parseTikTokBridgeStatus validate SSE payloads strictly', async () => {
  const { parseTikTokSpeakPayload, parseTikTokBridgeStatus } = await loadTikTokClientModule();

  assert.equal(parseTikTokSpeakPayload('not json'), null);
  assert.equal(parseTikTokSpeakPayload(JSON.stringify({ jobId: '1', text: '   ' })), null);

  const validSpeak = parseTikTokSpeakPayload(
    JSON.stringify({
      jobId: 'job42',
      text: '[ceria] Makasih rose nya!',
      cleanText: 'Makasih rose nya!',
      emotion: 'ceria',
      lang: 'id',
      author: 'Sora',
      eventKind: 'gift',
      eventText: '1x Rose',
      batchCount: 3,
    }),
  );
  assert.ok(validSpeak);
  assert.equal(validSpeak.jobId, 'job42');
  assert.equal(validSpeak.eventKind, 'gift');
  assert.equal(validSpeak.author, 'Sora');
  assert.equal(validSpeak.batchCount, 3);

  assert.equal(parseTikTokBridgeStatus(JSON.stringify({ ok: true, service: 'other' })), null);
  const validStatus = parseTikTokBridgeStatus(
    JSON.stringify({
      ok: true,
      service: 'nae-tiktok-bridge',
      tiktokLibAvailable: true,
      connected: true,
      connecting: false,
      username: 'streamer_demo',
      paused: false,
      replyMode: 'ai',
      lang: 'ja',
      cooldownSec: 2.5,
      batchSize: 3,
      queueSize: 3,
      queueBreakdown: { gifts: 1, social: 0, chat: 2 },
      viewerCount: 42,
      sseClients: 1,
      hasSignApiKey: true,
      lastError: null,
      activeJob: null,
      recentEvents: [],
    }),
  );
  assert.ok(validStatus);
  assert.equal(validStatus.connected, true);
  assert.equal(validStatus.lang, 'ja');
  assert.equal(validStatus.viewerCount, 42);
  assert.equal(validStatus.hasSignApiKey, true);
  assert.equal(validStatus.batchSize, 3);
  assert.deepEqual(validStatus.queueBreakdown, { gifts: 1, social: 0, chat: 2 });
});
