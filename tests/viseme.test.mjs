import test from 'node:test';
import assert from 'node:assert/strict';

test('buildVisemeTimeline strips emotion tags cleanly while keeping boundary charIndex aligned', async () => {
  const { buildVisemeTimeline } = await import('../src/engine/viseme.ts');

  const tagged = await buildVisemeTimeline('[santai] こんにちは', 1);
  const plain = await buildVisemeTimeline('こんにちは', 1);

  assert.deepEqual(
    tagged.segments.map((s) => s.viseme),
    plain.segments.map((s) => s.viseme)
  );
  assert.equal(tagged.segments[0]?.charIndex, '[santai] '.length);
});

test('buildVisemeTimeline co-articulates non-bilabial Japanese kana without REST slams', async () => {
  const { buildVisemeTimeline } = await import('../src/engine/viseme.ts');

  const tl = await buildVisemeTimeline('こにちは、こん', 1);
  // Flowing "こにちは" -> O, I, I(merged), A without intermediate REST closures
  assert.deepEqual(
    tl.segments.map((s) => s.viseme),
    ['O', 'I', 'A', 'REST', 'O', 'REST']
  );
});

test('scaleTimeline preserves totalMs and consolidates short vowel flickers (>= 95ms)', async () => {
  const { buildVisemeTimeline, scaleTimeline } = await import('../src/engine/viseme.ts');

  const base = await buildVisemeTimeline('おはようございます', 1);
  const compressed = scaleTimeline(base, 0.35);

  assert.ok(
    Math.abs(compressed.totalMs - base.totalMs * 0.35) < 1e-6,
    `expected scaled totalMs=${base.totalMs * 0.35}, got ${compressed.totalMs}`
  );
  const interiorVowels = compressed.segments.slice(0, -1).filter((s) => s.viseme !== 'REST');
  assert.ok(interiorVowels.length > 0);
  for (const seg of interiorVowels) {
    assert.ok(seg.durMs >= 95 - 1e-6, `expected consolidated vowel >= 95ms, got ${seg.durMs}ms (${seg.viseme})`);
  }
});
