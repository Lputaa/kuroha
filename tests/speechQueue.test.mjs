import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadSpeechModule() {
  const res = await build({
    entryPoints: [path.join(ROOT_DIR, 'src/engine/speech.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
  });
  const code = Buffer.from(res.outputFiles[0].contents).toString('base64');
  return import(`data:text/javascript;base64,${code}`);
}

function setupSpeechGlobals() {
  let fakeNow = 1000;
  let pcmFill = 190;
  const createdSources = [];
  const fetchCalls = [];

  class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.destination = {};
    }
    async decodeAudioData() {
      return { duration: 1.5 };
    }
    createAnalyser() {
      return {
        fftSize: 512,
        frequencyBinCount: 64,
        connect() {},
        disconnect() {},
        getByteTimeDomainData(buf) {
          for (let i = 0; i < buf.length; i++) {
            buf[i] = i % 2 === 0 ? pcmFill : 128;
          }
        },
      };
    }
    createBufferSource() {
      const src = {
        buffer: null,
        onended: null,
        started: false,
        stopped: false,
        connect() {},
        disconnect() {},
        start() {
          this.started = true;
        },
        stop() {
          this.stopped = true;
        },
      };
      createdSources.push(src);
      return src;
    }
    async resume() {
      // Yield a couple of ticks while suspended->running to simulate async AudioContext resume
      await new Promise((r) => setTimeout(r, 20));
      this.state = 'running';
    }
    async close() {
      this.state = 'closed';
    }
  }

  const storage = new Map();
  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevPerf = globalThis.performance;

  globalThis.window = {
    AudioContext: FakeAudioContext,
    addEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
    },
  };

  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: {
      now: () => fakeNow,
    },
  });

  let fetchDelayMs = 10;
  globalThis.fetch = async (url, init) => {
    const call = { url, signal: init?.signal };
    fetchCalls.push(call);
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, fetchDelayMs);
      init?.signal?.addEventListener?.(
        'abort',
        () => {
          clearTimeout(t);
          reject(new Error('Aborted'));
        },
        { once: true },
      );
    });
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'ceria' },
      async arrayBuffer() {
        return new ArrayBuffer(16);
      },
      async text() {
        return '';
      },
    };
  };

  return {
    advanceNow(ms) {
      fakeNow += ms;
    },
    setFetchDelay(ms) {
      fetchDelayMs = ms;
    },
    setPcmFill(v) {
      pcmFill = v;
    },
    createdSources,
    fetchCalls,
    cleanup() {
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: prevPerf,
      });
    },
  };
}

test('SpeechEngine cloud awaits do not wipe viseme timeline and sampleMouth moves on back-to-back calls', async () => {
  const env = setupSpeechGlobals();
  try {
    const { SpeechEngine } = await loadSpeechModule();
    const engine = new SpeechEngine();
    engine.updateSettings({
      engine: 'cloud',
      cloudBaseUrl: 'http://127.0.0.1:8765/v1',
      cloudApiKey: '',
      cloudModel: 'supertonic-3',
      cloudVoice: 'nae-auto',
    });

    // Simulate slow fetch (> RELEASE_MS = 260ms) while sampleMouth polls every frame
    env.setFetchDelay(15);
    const speakPromise = engine.speak('Halo semuanya apa kabar!');
    env.advanceNow(500);
    const mouthBeforeResume = { open: 0, form: 0, funnel: 0, pucker: 0 };
    engine.sampleMouth(mouthBeforeResume, 0.016);

    await speakPromise;
    assert.equal(engine.getSnapshot().status, 'speaking');

    const mouthActive = { open: 0, form: 0, funnel: 0, pucker: 0 };
    for (let i = 0; i < 6; i++) {
      env.advanceNow(50);
      assert.equal(engine.sampleMouth(mouthActive, 0.05), true);
    }
    assert.ok(mouthActive.open > 0.05, `Expected mouth open > 0.05, got ${mouthActive.open}`);

    // Rapid double speak() aborts prior in-flight fetch cleanly and animates 2nd utterance
    const slowFetchIdx = env.fetchCalls.length;
    env.setFetchDelay(80);
    const firstSlow = engine.speak('Kalimat pertama yang lama');
    const secondFast = (() => {
      env.setFetchDelay(10);
      return engine.speak('Kalimat kedua langsung bunyi!');
    })();
    await Promise.all([firstSlow, secondFast]);
    assert.equal(env.fetchCalls[slowFetchIdx].signal.aborted, true);
    assert.equal(engine.getSnapshot().status, 'speaking');

    const mouthSecond = { open: 0, form: 0, funnel: 0, pucker: 0 };
    for (let i = 0; i < 6; i++) {
      env.advanceNow(50);
      assert.equal(engine.sampleMouth(mouthSecond, 0.05), true);
    }
    assert.ok(mouthSecond.open > 0.05, `Expected 2nd utterance mouth open > 0.05, got ${mouthSecond.open}`);

    // Amplitude fallback keeps mouth moving even on punctuation-only timeline when audio RMS is strong
    env.setPcmFill(215);
    await engine.speak('...!!!');
    const mouthAmpFallback = { open: 0, form: 0, funnel: 0, pucker: 0 };
    for (let i = 0; i < 6; i++) {
      env.advanceNow(40);
      assert.equal(engine.sampleMouth(mouthAmpFallback, 0.04), true);
    }
    assert.ok(mouthAmpFallback.open > 0.05, `Expected amplitude fallback open > 0.05, got ${mouthAmpFallback.open}`);

    engine.stop();
  } finally {
    env.cleanup();
  }
});

test('SpeechEngine enqueue serializes FIFO utterances and prevents accidental double-submit', async () => {
  const env = setupSpeechGlobals();
  try {
    const { SpeechEngine } = await loadSpeechModule();
    const engine = new SpeechEngine();
    engine.updateSettings({
      engine: 'cloud',
      cloudBaseUrl: 'http://127.0.0.1:8765/v1',
      cloudModel: 'supertonic-3',
      cloudVoice: 'nae-auto',
    });

    const finished = [];
    assert.equal(engine.enqueue('Kalimat pertama ya', { onEnd: (r) => finished.push(`1:${r}`) }), true);
    // Identical double-submit within 500ms without jobId is deduplicated
    assert.equal(engine.enqueue('Kalimat pertama ya'), false);
    // Distinct queued utterance stays queued
    assert.equal(engine.enqueue('Kalimat kedua menyusul', { onEnd: (r) => finished.push(`2:${r}`) }), true);
    assert.equal(engine.getSnapshot().queueLength, 1);

    // Let first start
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(env.createdSources.length, 1);

    // Finish first utterance -> queue auto-plays second
    env.createdSources[0].onended();
    assert.equal(engine.getSnapshot().queueLength, 0);
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(env.createdSources.length, 2);

    const mouthQueued = { open: 0, form: 0, funnel: 0, pucker: 0 };
    for (let i = 0; i < 5; i++) {
      env.advanceNow(50);
      assert.equal(engine.sampleMouth(mouthQueued, 0.05), true);
    }
    assert.ok(mouthQueued.open > 0.05);

    env.createdSources[1].onended();
    assert.deepEqual(finished, ['1:done', '2:done']);
    assert.equal(engine.getSnapshot().status, 'idle');
  } finally {
    env.cleanup();
  }
});
