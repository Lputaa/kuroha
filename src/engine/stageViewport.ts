/**
 * Dynamic viewport bounds and zoom-anchor math for the WebGL2 Live2D stage.
 * Ensures panning stays proportional to zoom level so zoomed characters can be
 * dragged freely from head to toe without hitting fixed NDC clamps.
 */

export const STAGE_MIN_ZOOM = 0.35;
export const STAGE_MAX_ZOOM = 4.5;

export interface StageViewportState {
  zoom: number;
  panX: number;
  panY: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function clampStageZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1.0;
  return clamp(zoom, STAGE_MIN_ZOOM, STAGE_MAX_ZOOM);
}

export function computeStagePanBounds(zoom: number): { maxPanX: number; maxPanY: number } {
  const z = clampStageZoom(zoom);
  return {
    maxPanX: Math.max(1.0, z * 1.15 + 0.45),
    maxPanY: Math.max(1.05, z * 1.25 + 0.55),
  };
}

export function clampStagePan(
  panX: number,
  panY: number,
  zoom: number,
): { panX: number; panY: number } {
  const { maxPanX, maxPanY } = computeStagePanBounds(zoom);
  const safeX = Number.isFinite(panX) ? panX : 0;
  const safeY = Number.isFinite(panY) ? panY : 0;
  return {
    panX: clamp(safeX, -maxPanX, maxPanX),
    panY: clamp(safeY, -maxPanY, maxPanY),
  };
}

/**
 * Updates zoom while keeping the screen point `(anchorNdcX, anchorNdcY)` fixed in world space.
 */
export function applyZoomAtAnchor(
  state: StageViewportState,
  targetZoom: number,
  anchorNdcX = 0,
  anchorNdcY = 0,
): StageViewportState {
  const nextZoom = clampStageZoom(targetZoom);
  const ratio = state.zoom > 1e-4 ? nextZoom / state.zoom : 1;
  const rawPanX = anchorNdcX - (anchorNdcX - state.panX) * ratio;
  const rawPanY = anchorNdcY - (anchorNdcY - state.panY) * ratio;
  return {
    zoom: nextZoom,
    ...clampStagePan(rawPanX, rawPanY, nextZoom),
  };
}
