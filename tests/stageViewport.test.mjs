import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadViewportModule() {
  const res = await build({
    entryPoints: [path.join(ROOT_DIR, 'src/engine/stageViewport.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
  });
  const code = Buffer.from(res.outputFiles[0].contents).toString('base64');
  return import(`data:text/javascript;base64,${code}`);
}

test('stageViewport scales pan bounds dynamically with zoom so zoomed characters never hit a top clamp', async () => {
  const {
    STAGE_MIN_ZOOM,
    STAGE_MAX_ZOOM,
    clampStageZoom,
    computeStagePanBounds,
    clampStagePan,
  } = await loadViewportModule();

  assert.equal(clampStageZoom(0.1), STAGE_MIN_ZOOM);
  assert.equal(clampStageZoom(9.0), STAGE_MAX_ZOOM);

  const bounds26 = computeStagePanBounds(2.6);
  const bounds40 = computeStagePanBounds(4.0);
  // Kuroha head top sits around normY ~ 0.86; zoomed 2.6x requires |panY| > 2.25, zoomed 4.0x requires |panY| > 3.5
  assert.ok(bounds26.maxPanY > 2.25, `Expected maxPanY > 2.25 at 2.6x, got ${bounds26.maxPanY}`);
  assert.ok(bounds40.maxPanY > 3.5, `Expected maxPanY > 3.5 at 4.0x, got ${bounds40.maxPanY}`);

  const clampedHigh = clampStagePan(0, -2.4, 2.6);
  assert.equal(clampedHigh.panY, -2.4);
});

test('applyZoomAtAnchor keeps anchored cursor point stationary and reclamps smoothly when zooming out', async () => {
  const { applyZoomAtAnchor, STAGE_MIN_ZOOM } = await loadViewportModule();

  // Character point in NDC before zoom: world * zoom + pan = screenAnchor
  const start = { zoom: 1.0, panX: 0, panY: -0.06 };
  const anchorX = 0.25;
  const anchorY = 0.65;
  const worldX = (anchorX - start.panX) / start.zoom;
  const worldY = (anchorY - start.panY) / start.zoom;

  const zoomed = applyZoomAtAnchor(start, 2.5, anchorX, anchorY);
  assert.equal(zoomed.zoom, 2.5);
  assert.ok(Math.abs(worldX * zoomed.zoom + zoomed.panX - anchorX) < 1e-6);
  assert.ok(Math.abs(worldY * zoomed.zoom + zoomed.panY - anchorY) < 1e-6);

  // Zooming all the way out re-clamps pan within bounds cleanly
  const out = applyZoomAtAnchor({ zoom: 3.5, panX: 3.5, panY: -4.2 }, 0.2, 0, 0);
  assert.equal(out.zoom, STAGE_MIN_ZOOM);
  assert.ok(Math.abs(out.panX) <= 1.05 && Math.abs(out.panY) <= 1.05);
});
