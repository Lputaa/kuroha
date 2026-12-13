import test from 'node:test';
import assert from 'node:assert/strict';

test('normalizeSpeechEmotion maps NAE, English, and Japanese emotion aliases', async () => {
  const { normalizeSpeechEmotion } = await import('../src/engine/speechEmotion.ts');

  assert.equal(normalizeSpeechEmotion('ceria'), 'ceria');
  assert.equal(normalizeSpeechEmotion('  Happy '), 'ceria');
  assert.equal(normalizeSpeechEmotion('嬉しい'), 'ceria');
  assert.equal(normalizeSpeechEmotion('驚き'), 'kaget');
  assert.equal(normalizeSpeechEmotion('悲しい'), 'sedih');
  assert.equal(normalizeSpeechEmotion('質問'), 'tanya');
  assert.equal(normalizeSpeechEmotion('穏やか'), 'santai');
  assert.equal(normalizeSpeechEmotion('unknown_mood'), null);
});

test('detectSpeechEmotionFromText respects precedence: tag > voice hint > punctuation > santai', async () => {
  const { detectSpeechEmotionFromText } = await import('../src/engine/speechEmotion.ts');

  assert.equal(detectSpeechEmotionFromText('[sedih] Benarkah?!', 'ja-nae-ceria'), 'sedih');
  assert.equal(detectSpeechEmotionFromText('Halo semuanya', 'ja-nae-tanya'), 'tanya');
  assert.equal(detectSpeechEmotionFromText('今なにしてるの？', 'ja-nae-auto'), 'tanya');
  assert.equal(detectSpeechEmotionFromText('今日もよろしくね！', 'ja-nae-auto'), 'ceria');
  assert.equal(detectSpeechEmotionFromText('クロハです。', 'ja-nae-auto'), 'santai');
});

test('buildEmotionTimeline tracks mid-sentence transitions across [santai] / [tanya] / [ceria]', async () => {
  const { buildEmotionTimeline, resolveEmotionAtProgress } = await import('../src/engine/speechEmotion.ts');

  const text =
    '[santai] あれ、もうこんな時間か。 [tanya] ちゃんとご飯は食べた？ [ceria] まだなら一緒に休憩しようよ！';
  const tl = buildEmotionTimeline(text, 'santai');

  assert.deepEqual(
    tl.map((s) => s.emotion),
    ['santai', 'tanya', 'ceria']
  );
  assert.equal(tl[0].startRatio, 0);
  assert.equal(tl[tl.length - 1].endRatio, 1);
  assert.equal(resolveEmotionAtProgress(tl, 0.05), 'santai');
  assert.equal(resolveEmotionAtProgress(tl, 0.5), 'tanya');
  assert.equal(resolveEmotionAtProgress(tl, 0.95), 'ceria');
});

test('computeSpeechExpressionTarget & applySpeechExpressionToParams modulate eyes, brows, and optional head gesture', async () => {
  const {
    applySpeechExpressionToParams,
    computeSpeechExpressionTarget,
    createNeutralExpressionSample,
  } = await import('../src/engine/speechEmotion.ts');
  const { createDefaultParams } = await import('../src/types/live2d.ts');

  const sample = createNeutralExpressionSample();
  sample.weight = 1;

  // Happy -> smile + cheek blush + mild upbeat head gesture
  computeSpeechExpressionTarget('ceria', 0.4, 0.8, sample);
  const happyParams = createDefaultParams();
  applySpeechExpressionToParams(happyParams, sample, true);
  assert.ok(happyParams.ParamEyeLSmile >= 0.5, `expected smiling eyes, got ${happyParams.ParamEyeLSmile}`);
  assert.ok(happyParams.ParamCheek >= 0.4, `expected cheek blush, got ${happyParams.ParamCheek}`);

  // Question -> distinctive curious head tilt
  computeSpeechExpressionTarget('tanya', 0.2, 0.4, sample);
  const questionParams = createDefaultParams();
  applySpeechExpressionToParams(questionParams, sample, true);
  assert.ok(questionParams.ParamAngleZ > 5, `expected head tilt on tanya, got ${questionParams.ParamAngleZ}`);

  // Surprised -> starry wide eyes
  computeSpeechExpressionTarget('kaget', 0.3, 0.7, sample);
  const surprisedParams = createDefaultParams();
  applySpeechExpressionToParams(surprisedParams, sample, true);
  assert.ok(surprisedParams.ParamEyeLOpen > 1.1, `expected wide eyes on kaget, got ${surprisedParams.ParamEyeLOpen}`);
  assert.ok(surprisedParams.ParamEyeStarry >= 0.7, `expected starry eyes on kaget, got ${surprisedParams.ParamEyeStarry}`);

  // Sad -> softened downcast eye openness + head pitch down, suppressed when applyHeadGesture=false
  computeSpeechExpressionTarget('sedih', 0.5, 0.2, sample);
  const sadNoHead = createDefaultParams();
  applySpeechExpressionToParams(sadNoHead, sample, false);
  assert.ok(sadNoHead.ParamEyeLOpen < 0.85, `expected softened eye open on sedih, got ${sadNoHead.ParamEyeLOpen}`);
  assert.equal(sadNoHead.ParamAngleZ, 0, 'head gesture must stay untouched when applyHeadGesture=false');
});
