import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import {
  alphaBounds,
  assertSourcesExist,
  clamp,
  createAtomicPackWriter,
  createEmpty,
  extractLayerAlpha,
  loadRequiredPng,
  smoothstep,
} from '../rigkit/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SRC_DIR = process.env.KUROHA_SRC_DIR || path.join(REPO_ROOT, 'assets-src', 'kuroha');
const TARGET_DIR = path.join(REPO_ROOT, 'public', 'characters', 'kuroha');
const W = 864;
const H = 1152;

const REQUIRED_SHEETS = [
  'master_front.png',
  'sheet_body_inner.png',
  'sheet_arms.png',
  'sheet_arms_folded.png',
  'sheet_shirt_torso.png',
  'sheet_skirt.png',
  'sheet_face_clean.png',
  'sheet_hair_back.png',
  'sheet_hair_bangs.png',
  'sheet_hair_sides.png',
  'sheet_expr_mouth_open.png',
  'sheet_expr_closed_pout.png',
];

assertSourcesExist(SRC_DIR, REQUIRED_SHEETS);

function loadAlpha(name) {
  const raw = loadRequiredPng(SRC_DIR, name, W, H);
  return extractLayerAlpha(raw, { mode: 'native', label: name });
}

function clonePng(src) {
  const out = new PNG({ width: src.width, height: src.height });
  src.data.copy(out.data);
  return out;
}

function lumOf(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function sampleMedianColor(png, coords) {
  const rs = [], gs = [], bs = [];
  for (const [x, y] of coords) {
    if (x < 0 || x >= W || y < 0 || y >= H) continue;
    const i = (y * W + x) * 4;
    if (png.data[i + 3] < 200) continue;
    rs.push(png.data[i]);
    gs.push(png.data[i + 1]);
    bs.push(png.data[i + 2]);
  }
  if (rs.length === 0) return [205, 165, 150];
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = Math.floor(rs.length / 2);
  return [rs[mid], gs[mid], bs[mid]];
}

function sampleRectSkin(png, x0, x1, yBands) {
  const pts = [];
  for (const y of yBands) {
    for (let x = x0; x <= x1; x++) pts.push([x, y]);
  }
  return sampleMedianColor(png, pts);
}

function extractByLocalContrast(src, box, skinRgb, {
  distLo = 18,
  distHi = 55,
  lumCutoff = 255,
  featherPx = 3,
  ellipseFade = true,
  filterFn = null,
} = {}) {
  const out = createEmpty(W, H);
  const cx = (box.x0 + box.x1) * 0.5;
  const cy = (box.y0 + box.y1) * 0.5;
  const rx = Math.max(2, (box.x1 - box.x0) * 0.5);
  const ry = Math.max(2, (box.y1 - box.y0) * 0.5);

  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const i = (y * W + x) * 4;
      const a = src.data[i + 3];
      if (a < 20) continue;
      const r = src.data[i], g = src.data[i + 1], b = src.data[i + 2];
      const lum = lumOf(r, g, b);
      if (lum > lumCutoff) continue;
      const dr = r - skinRgb[0];
      const dg = g - skinRgb[1];
      const db = b - skinRgb[2];
      const dist = Math.sqrt(dr * dr + dg * dg + db * db);
      if (dist <= distLo) continue;

      let k = smoothstep(distLo, distHi, dist);
      if (ellipseFade && featherPx > 0) {
        const nd = Math.hypot((x - cx) / rx, (y - cy) / ry);
        const edge = 1 - smoothstep(0.76, 1.02, nd);
        k *= edge;
      }
      if (filterFn) {
        const extra = filterFn(x, y, r, g, b, lum, dist, k);
        if (!extra) continue;
        if (typeof extra === 'number') k *= extra;
      }
      const oa = clamp(Math.round((a / 255) * k * 255), 0, 255);
      if (oa <= 2) continue;
      out.data[i] = r;
      out.data[i + 1] = g;
      out.data[i + 2] = b;
      out.data[i + 3] = oa;
    }
  }
  return out;
}

function splitLeftRight(src, splitX) {
  const rightSide = createEmpty(W, H); // viewer-left (character's Right)
  const leftSide = createEmpty(W, H);  // viewer-right (character's Left)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (src.data[i + 3] === 0) continue;
      const dst = x <= splitX ? rightSide : leftSide;
      dst.data[i] = src.data[i];
      dst.data[i + 1] = src.data[i + 1];
      dst.data[i + 2] = src.data[i + 2];
      dst.data[i + 3] = src.data[i + 3];
    }
  }
  return { rightSide, leftSide };
}

/**
 * Trim upper-arm stubs from sheet_body_inner inside y: 256..482 so bare shoulders/upper-arms
 * stay strictly hidden beneath jacket_torso and never peek behind arm_R / arm_L.
 */
function cleanBodyInner(bodySrc, shirtSrc) {
  const out = clonePng(bodySrc);
  // Precompute shirt inner span per row (with 12px inward safety margin)
  const rowMin = new Int32Array(H).fill(352);
  const rowMax = new Int32Array(H).fill(508);
  for (let y = 256; y <= 486; y++) {
    let minX = W, maxX = -1;
    for (let x = 310; x <= 550; x++) {
      if (shirtSrc.data[(y * W + x) * 4 + 3] > 64) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    if (maxX > minX) {
      rowMin[y] = minX + 12;
      rowMax[y] = maxX - 12;
    }
  }
  for (let y = 256; y <= 486; y++) {
    const lo = rowMin[y];
    const hi = rowMax[y];
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (out.data[i + 3] === 0) continue;
      if (x < lo || x > hi) {
        out.data[i] = 0;
        out.data[i + 1] = 0;
        out.data[i + 2] = 0;
        out.data[i + 3] = 0;
      } else if (x < lo + 4 || x > hi - 4) {
        const edge = Math.min(x - lo, hi - x) / 4;
        out.data[i + 3] = Math.round(out.data[i + 3] * clamp(edge, 0, 1));
      }
    }
  }
  return out;
}

/**
 * Extract collar_ribbon from shirt torso and smoothly inpaint shirt fabric underneath
 * so chest parallax never shows a dark ghost behind the ribbon.
 */
function splitShirtAndRibbon(shirtSrc) {
  const shirt = clonePng(shirtSrc);
  const ribbon = createEmpty(W, H);
  const isRib = new Uint8Array(W * H);

  for (let y = 276; y <= 368; y++) {
    for (let x = 392; x <= 470; x++) {
      const i = (y * W + x) * 4;
      const a = shirtSrc.data[i + 3];
      if (a < 20) continue;
      const r = shirtSrc.data[i], g = shirtSrc.data[i + 1], b = shirtSrc.data[i + 2];
      const lum = lumOf(r, g, b);
      if (lum < 118) {
        const k = 1 - smoothstep(72, 118, lum);
        if (k > 0.02) {
          ribbon.data[i] = r;
          ribbon.data[i + 1] = g;
          ribbon.data[i + 2] = b;
          ribbon.data[i + 3] = clamp(Math.round((a / 255) * k * 255), 0, 255);
          if (lum < 112) isRib[y * W + x] = 1;
        }
      }
    }
  }

  // Inpaint ribbon hole on shirt horizontally from neighboring white/grey shirt pixels
  for (let y = 276; y <= 368; y++) {
    let x = 390;
    while (x <= 472) {
      if (!isRib[y * W + x]) { x++; continue; }
      const start = x;
      while (x <= 472 && isRib[y * W + x]) x++;
      const end = x - 1;
      const lIdx = (y * W + Math.max(360, start - 3)) * 4;
      const rIdx = (y * W + Math.min(500, end + 3)) * 4;
      const lr = shirtSrc.data[lIdx], lg = shirtSrc.data[lIdx + 1], lb = shirtSrc.data[lIdx + 2];
      const rr = shirtSrc.data[rIdx], rg = shirtSrc.data[rIdx + 1], rb = shirtSrc.data[rIdx + 2];
      const span = Math.max(1, end - start + 1);
      for (let px = start - 1; px <= end + 1; px++) {
        const i = (y * W + px) * 4;
        if (shirt.data[i + 3] < 40) continue;
        const t = clamp((px - start) / span, 0, 1);
        shirt.data[i] = Math.round(lr * (1 - t) + rr * t);
        shirt.data[i + 1] = Math.round(lg * (1 - t) + rg * t);
        shirt.data[i + 2] = Math.round(lb * (1 - t) + rb * t);
      }
    }
  }

  return { shirt, ribbon };
}

/**
 * Extract folded-arms pose layer from white-background sheet_arms_folded.png using
 * 4-neighbor BFS flood fill, 2px white-matte color decontamination, and seamless
 * upper-armhole blending behind jacket_torso while keeping folded forearms/hands in front.
 */
function extractFoldedArms(rawPng, jacketTorso) {
  const d = rawPng.data;
  const isWhiteSeed = (idx) => {
    const r = d[idx], g = d[idx + 1], b = d[idx + 2];
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    return minC >= 232 && (maxC - minC) <= 18;
  };

  const bg = new Uint8Array(W * H);
  const queue = new Int32Array(W * H);
  let qHead = 0, qTail = 0;

  const pushSeed = (x, y) => {
    if (x < 0 || x >= W || y < 0 || y >= H) return;
    const p = y * W + x;
    if (bg[p]) return;
    if (!isWhiteSeed(p * 4)) return;
    bg[p] = 1;
    queue[qTail++] = p;
  };

  for (let x = 0; x < W; x++) {
    pushSeed(x, 0);
    pushSeed(x, H - 1);
  }
  for (let y = 0; y < H; y++) {
    pushSeed(0, y);
    pushSeed(W - 1, y);
  }
  for (const [sx, sy] of [[431, 340], [431, 410], [431, 600], [340, 620]]) {
    pushSeed(sx, sy);
  }

  while (qHead < qTail) {
    const p = queue[qHead++];
    const x = p % W;
    const y = (p - x) / W;
    if (x > 0) pushSeed(x - 1, y);
    if (x + 1 < W) pushSeed(x + 1, y);
    if (y > 0) pushSeed(x, y - 1);
    if (y + 1 < H) pushSeed(x, y + 1);
  }

  const distToBg = new Uint8Array(W * H).fill(10);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (bg[p]) {
        distToBg[p] = 0;
        continue;
      }
      if (
        (x > 0 && bg[p - 1]) ||
        (x + 1 < W && bg[p + 1]) ||
        (y > 0 && bg[p - W]) ||
        (y + 1 < H && bg[p + W])
      ) {
        distToBg[p] = 1;
      }
    }
  }
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const p = y * W + x;
      if (distToBg[p] <= 1) continue;
      if (
        distToBg[p - 1] === 1 ||
        distToBg[p + 1] === 1 ||
        distToBg[p - W] === 1 ||
        distToBg[p + W] === 1
      ) {
        distToBg[p] = 2;
      }
    }
  }

  const out = createEmpty(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (bg[p]) continue;
      if (y < 268 && x >= 385 && x <= 477) continue;

      const idx = p * 4;
      let r = d[idx], g = d[idx + 1], b = d[idx + 2];
      const l = lumOf(r, g, b);
      const dt = distToBg[p];

      let a = 1;
      if (dt === 1) {
        a = smoothstep(242, 168, l) * 0.9;
        if (a < 0.08) continue;
      } else if (dt === 2) {
        a = Math.max(0.7, smoothstep(246, 190, l));
      }

      if (jacketTorso && y <= 385) {
        const tAlpha = jacketTorso.data[idx + 3] / 255;
        if (tAlpha > 0) {
          const blendFront = smoothstep(345, 385, y);
          a *= 1 - tAlpha * (1 - blendFront);
        }
      }

      if (dt <= 2 && a < 0.99) {
        const effA = Math.max(0.28, a);
        r = clamp(Math.round((r - 255 * (1 - effA)) / effA), 0, 255);
        g = clamp(Math.round((g - 255 * (1 - effA)) / effA), 0, 255);
        b = clamp(Math.round((b - 255 * (1 - effA)) / effA), 0, 255);
      }

      const oa = clamp(Math.round(a * 255), 0, 255);
      if (oa <= 2) continue;
      out.data[idx] = r;
      out.data[idx + 1] = g;
      out.data[idx + 2] = b;
      out.data[idx + 3] = oa;
    }
  }
  return out;
}

/**
 * Synthesize sheer charcoal-black tights (Ref 1 legwear toggle) matched cleanly to
 * body_inner leg geometry with cylindrical denier edge shading and smooth sock transition.
 */
function buildDarkTights(bodyInner) {
  const out = createEmpty(W, H);
  for (let y = 600; y <= 935; y++) {
    const topFade = smoothstep(598, 622, y);
    const botFade = 1 - smoothstep(878, 932, y);
    if (topFade <= 0.01 || botFade <= 0.01) continue;

    // Collect contiguous leg spans along this scanline
    const spans = [];
    let x = 280;
    while (x <= 580) {
      const a = bodyInner.data[(y * W + x) * 4 + 3];
      if (a <= 16) { x++; continue; }
      const s0 = x;
      while (x <= 580 && bodyInner.data[(y * W + x) * 4 + 3] > 16) x++;
      const s1 = x - 1;
      if (s1 - s0 >= 8) spans.push([s0, s1]);
    }

    for (const [s0, s1] of spans) {
      const spanCx = (s0 + s1) * 0.5;
      const spanHalfW = Math.max(8, (s1 - s0) * 0.5);
      for (let px = s0; px <= s1; px++) {
        const idx = (y * W + px) * 4;
        const ba = bodyInner.data[idx + 3] / 255;
        if (ba <= 0.06) continue;
        const lum = lumOf(bodyInner.data[idx], bodyInner.data[idx + 1], bodyInner.data[idx + 2]);
        const sockFade = smoothstep(32, 76, lum);
        if (sockFade <= 0.01) continue;

        const edge = clamp(Math.abs(px - spanCx) / spanHalfW, 0, 1);
        const kneeLift = Math.exp(-Math.pow((y - 796) / 28, 2)) * (1 - edge) * 0.07;
        const shinSheen = Math.exp(-Math.pow((y - 715) / 55, 2)) * (1 - edge) * 0.03;
        const cuffSmooth = smoothstep(820, 868, y) * 0.14;
        const baseAlpha = clamp(0.60 + 0.28 * Math.pow(edge, 1.35) + cuffSmooth - kneeLift - shinSheen, 0.45, 0.90);
        const finalAlpha = clamp(baseAlpha * topFade * botFade * sockFade * ba, 0, 0.94);
        if (finalAlpha <= 0.01) continue;

        out.data[idx] = Math.round(33 * (1 - edge) + 24 * edge);
        out.data[idx + 1] = Math.round(26 * (1 - edge) + 19 * edge);
        out.data[idx + 2] = Math.round(28 * (1 - edge) + 21 * edge);
        out.data[idx + 3] = Math.round(finalAlpha * 255);
      }
    }
  }
  return out;
}

function buildNeckShadow(chinY, cx) {
  const out = createEmpty(W, H);
  for (let y = chinY - 4; y <= chinY + 24; y++) {
    for (let x = cx - 32; x <= cx + 32; x++) {
      const dx = (x - cx) / 25;
      const dy = (y - (chinY + 4)) / 15;
      const d = Math.hypot(dx, dy);
      if (d >= 1) continue;
      const falloff = Math.pow(1 - d, 1.45);
      const i = (y * W + x) * 4;
      out.data[i] = 112;
      out.data[i + 1] = 74;
      out.data[i + 2] = 70;
      out.data[i + 3] = Math.round(falloff * 145);
    }
  }
  return out;
}

function buildEar(faceSrc, side) {
  // side: -1 = ear_R (viewer-left), +1 = ear_L (viewer-right)
  const out = createEmpty(W, H);
  const cx = side < 0 ? 377 : 484;
  const cy = 183;
  const skin = sampleRectSkin(faceSrc, side < 0 ? 383 : 474, side < 0 ? 388 : 479, [178, 182, 186]);
  for (let y = cy - 12; y <= cy + 12; y++) {
    for (let x = cx - 7; x <= cx + 7; x++) {
      const dx = (x - cx) / 6.2;
      const dy = (y - cy) / 10.8;
      const d = Math.hypot(dx, dy);
      if (d > 1.05) continue;
      const edge = 1 - smoothstep(0.75, 1.02, d);
      const isOutline = d > 0.78;
      const isInner = Math.hypot((x - (cx - side * 1.2)) / 2.6, (y - (cy + 0.5)) / 5.2) < 1.0;
      let r = skin[0] - 12, g = skin[1] - 14, b = skin[2] - 14;
      if (isOutline) { r -= 42; g -= 48; b -= 44; }
      else if (isInner) { r -= 26; g -= 30; b -= 26; }
      const i = (y * W + x) * 4;
      out.data[i] = clamp(Math.round(r), 0, 255);
      out.data[i + 1] = clamp(Math.round(g), 0, 255);
      out.data[i + 2] = clamp(Math.round(b), 0, 255);
      out.data[i + 3] = Math.round(edge * 245);
    }
  }
  return out;
}

/**
 * Extract 7-layer dark-charcoal-slate jelly eye from unoccluded openExpr eye region.
 */
function buildKurohaEye(openExpr, closedExpr, side) {
  // side: -1 = eye_R (viewer-left), +1 = eye_L (viewer-right)
  const x0 = side < 0 ? 387 : 438;
  const x1 = side < 0 ? 424 : 475;
  const y0 = 158;
  const y1 = 183;
  const skin = sampleRectSkin(openExpr, x0 + 4, x1 - 4, [159, 160, 182]);

  const sclera = createEmpty(W, H);
  const iris = createEmpty(W, H);
  const hlMain = createEmpty(W, H);
  const hlSub = createEmpty(W, H);
  const starry = createEmpty(W, H);
  const lashesUpper = createEmpty(W, H);
  const lashesLower = createEmpty(W, H);
  const crease = createEmpty(W, H);

  // Locate bright sclera bounds + dark iris centroid
  let sMinX = W, sMaxX = -1, sMinY = H, sMaxY = -1;
  let iSumX = 0, iSumY = 0, iCount = 0;
  let iMinX = W, iMaxX = -1;

  for (let y = 166; y <= 179; y++) {
    for (let x = x0 + 3; x <= x1 - 3; x++) {
      const i = (y * W + x) * 4;
      const r = openExpr.data[i], g = openExpr.data[i + 1], b = openExpr.data[i + 2];
      const lum = lumOf(r, g, b);
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      // Bright sclera white
      if (lum > 175 && sat < 28) {
        if (x < sMinX) sMinX = x;
        if (x > sMaxX) sMaxX = x;
        if (y < sMinY) sMinY = y;
        if (y > sMaxY) sMaxY = y;
      }
      // Dark neutral charcoal iris inside sclera opening (y: 169..176)
      if (y >= 169 && y <= 176 && lum < 125 && sat < 26) {
        iSumX += x;
        iSumY += y;
        iCount++;
        if (x < iMinX) iMinX = x;
        if (x > iMaxX) iMaxX = x;
      }
    }
  }

  const eyeCx = iCount > 0 ? iSumX / iCount : (side < 0 ? 404.5 : 455.5);
  const eyeCy = sMinY < sMaxY ? (sMinY + sMaxY) * 0.5 : 173.5;
  const apLeft = Math.min(sMinX, iMinX) - 2;
  const apRight = Math.max(sMaxX, iMaxX) + 2;
  const apRx = Math.max(9.5, (apRight - apLeft) * 0.54);
  const apRy = Math.max(4.8, (sMaxY - sMinY) * 0.58 + 1.2);

  // 1. Smooth clean sclera aperture covering whole eyeball opening
  for (let y = Math.floor(eyeCy - apRy - 2); y <= Math.ceil(eyeCy + apRy + 2); y++) {
    for (let x = Math.floor(apLeft - 2); x <= Math.ceil(apRight + 2); x++) {
      const dx = (x - (apLeft + apRight) * 0.5) / apRx;
      const dy = (y - (eyeCy - 0.3)) / apRy;
      const d = Math.hypot(dx, dy);
      if (d > 1.05) continue;
      const tY = clamp((y - (eyeCy - apRy)) / (2 * apRy), 0, 1);
      const lidShadow = Math.max(0, 1 - tY / 0.42);
      const edgeA = 1 - smoothstep(0.84, 1.05, d);
      const i = (y * W + x) * 4;
      sclera.data[i] = Math.round(240 - lidShadow * 34);
      sclera.data[i + 1] = Math.round(238 - lidShadow * 36);
      sclera.data[i + 2] = Math.round(242 - lidShadow * 30);
      sclera.data[i + 3] = Math.round(edgeA * 255);
    }
  }

  // 2. Full circular Option C matte hollow iris (whisper ash lower crescent, zero bright dots)
  const irisCx = eyeCx;
  const irisCy = 169.8;
  const irisRx = 6.2;
  const irisRy = 6.0;
  for (let y = Math.floor(irisCy - irisRy - 2); y <= Math.ceil(irisCy + irisRy + 2); y++) {
    for (let x = Math.floor(irisCx - irisRx - 2); x <= Math.ceil(irisCx + irisRx + 2); x++) {
      const dx = (x - irisCx) / irisRx;
      const dy = (y - irisCy) / irisRy;
      const d = Math.hypot(dx, dy);
      if (d > 1.05) continue;
      const edgeA = 1 - smoothstep(0.84, 1.05, d);
      const lidShade = clamp((-dy + 0.15) * 0.55, 0, 1);
      let r, g, b;
      if (d > 0.76) {
        r = 38; g = 36; b = 41;
      } else if (d < 0.44) {
        r = 30; g = 28; b = 33;
      } else {
        r = 56; g = 54; b = 60;
      }
      if (dy > 0.18 && d >= 0.52 && d <= 0.84) {
        const arcFade = Math.sin(clamp((d - 0.52) / 0.32, 0, 1) * Math.PI) * smoothstep(0.18, 0.52, dy);
        const mix = arcFade * 0.34;
        r = Math.round(r * (1 - mix) + 122 * mix);
        g = Math.round(g * (1 - mix) + 120 * mix);
        b = Math.round(b * (1 - mix) + 128 * mix);
      }
      r = Math.round(r - lidShade * 9);
      g = Math.round(g - lidShade * 9);
      b = Math.round(b - lidShade * 8);
      const i = (y * W + x) * 4;
      iris.data[i] = clamp(r, 0, 255);
      iris.data[i + 1] = clamp(g, 0, 255);
      iris.data[i + 2] = clamp(b, 0, 255);
      iris.data[i + 3] = Math.round(edgeA * 255);
    }
  }

  // 3. Keep neutral highlights empty for authentic deadpan hollow gaze (Option C)

  // 4. Bold 4-point protruding starry sparkle overlay (extends clearly outside pupil & iris)
  const starCy = 171.6;
  const subSparkles = [
    { x: irisCx + 10.5, y: starCy - 5.6, r: 2.6 },
    { x: irisCx - 10.2, y: starCy + 5.2, r: 2.2 },
  ];
  for (let y = Math.floor(starCy - 16); y <= Math.ceil(starCy + 16); y++) {
    for (let x = Math.floor(irisCx - 17); x <= Math.ceil(irisCx + 17); x++) {
      const dx = Math.abs(x - irisCx);
      const dy = Math.abs(y - starCy);
      const mainStar =
        Math.pow(Math.max(0, 1 - dx / 15.2), 2.1) * Math.pow(Math.max(0, 1 - dy / 3.0), 1.45) +
        Math.pow(Math.max(0, 1 - dy / 14.0), 2.1) * Math.pow(Math.max(0, 1 - dx / 3.0), 1.45);
      const coreFlare = 0.45 * Math.pow(Math.max(0, 1 - (dx + dy) / 7.5), 2.0);
      let orb = 0;
      for (const sp of subSparkles) {
        const sdx = Math.abs(x - sp.x);
        const sdy = Math.abs(y - sp.y);
        const s =
          Math.pow(Math.max(0, 1 - sdx / sp.r), 1.8) * Math.pow(Math.max(0, 1 - sdy / (sp.r * 0.48)), 1.4) +
          Math.pow(Math.max(0, 1 - sdy / sp.r), 1.8) * Math.pow(Math.max(0, 1 - sdx / (sp.r * 0.48)), 1.4);
        if (s > orb) orb = s;
      }
      const glow = clamp(mainStar + coreFlare + orb * 0.85, 0, 1);
      if (glow < 0.06) continue;

      let sr, sg, sb;
      if (glow < 0.28) {
        const t = (glow - 0.06) / 0.22;
        sr = Math.round(82 + t * 83);
        sg = Math.round(112 + t * 100);
        sb = Math.round(168 + t * 87);
      } else if (glow < 0.62) {
        const t = (glow - 0.28) / 0.34;
        sr = Math.round(165 + t * 90);
        sg = Math.round(212 + t * 43);
        sb = 255;
      } else {
        sr = 255;
        sg = 255;
        sb = 255;
      }
      const i = (y * W + x) * 4;
      starry.data[i] = sr;
      starry.data[i + 1] = sg;
      starry.data[i + 2] = sb;
      starry.data[i + 3] = Math.round(clamp(glow * 1.12, 0, 1) * 255);
    }
  }

  // 5. Upper lashes, lower lashes & eyelid crease extracted from openExpr against local skin
  const apCx = (apLeft + apRight) * 0.5;
  const apTopY = (x) => {
    const dx = (x - apCx) / apRx;
    if (Math.abs(dx) >= 1) return eyeCy;
    return (eyeCy - 0.3) - apRy * Math.sqrt(1 - dx * dx);
  };

  const upperRaw = extractByLocalContrast(
    openExpr,
    { x0, x1, y0: 164, y1: 174 },
    skin,
    {
      distLo: 36,
      distHi: 95,
      lumCutoff: 145,
      ellipseFade: false,
      filterFn: (x, y, r, g, b, lum) => {
        // Exclude bright sclera and ANY interior pixel below upper lid / inside iris circle
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        if (lum > 140 && sat < 26) return 0;
        const topY = apTopY(x);
        if (Math.abs((x - apCx) / apRx) < 0.94 && y > topY + 0.8) return 0;
        if (
          Math.hypot((x - irisCx) / (irisRx + 2.0), (y - (irisCy + 1.2)) / (irisRy + 2.0)) < 1.0 &&
          y > topY + 0.2
        ) {
          return 0;
        }
        if (Math.abs(x - eyeCx) < apRx * 0.85 && y > 171.2) return 0;
        return 1;
      },
    }
  );
  // Harmonize upper lash color cleanly & reinforce painterly upper eyelid thickness (zero pupil bleed!)
  for (let y = 162; y <= 174; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - apCx) / apRx;
      if (Math.abs(dx) > 1.12) continue;
      const topY = apTopY(clamp(x, apCx - apRx * 0.99, apCx + apRx * 0.99));
      const isOuter = side < 0 ? dx < 0 : dx > 0;
      const adx = Math.abs(dx);
      const thickness = 3.3 * (1 - 0.32 * Math.pow(adx, 1.8)) + (isOuter && adx > 0.72 ? 0.5 : 0);
      const bandTop = topY - thickness;
      const bandBot = topY + 0.75;

      const i = (y * W + x) * 4;
      const extA = upperRaw.data[i + 3];
      let bandA = 0;
      if (y >= bandTop - 0.9 && y <= bandBot + 0.5 && adx <= 1.06) {
        const aTop = smoothstep(bandTop - 0.9, bandTop + 0.6, y);
        const aBot = 1 - smoothstep(bandBot - 0.45, bandBot + 0.5, y);
        const aSide = 1 - smoothstep(0.86, 1.06, adx);
        bandA = Math.round(aTop * aBot * aSide * 250);
      }

      const finalA = Math.max(extA, bandA);
      if (finalA <= 4) continue;
      const tEdge = clamp((bandBot - y) / Math.max(1, thickness), 0, 1);
      lashesUpper.data[i] = Math.round(44 + tEdge * 22);
      lashesUpper.data[i + 1] = Math.round(34 + tEdge * 17);
      lashesUpper.data[i + 2] = Math.round(36 + tEdge * 17);
      lashesUpper.data[i + 3] = finalA;
    }
  }

  const lowerRaw = extractByLocalContrast(
    openExpr,
    { x0: x0 + 2, x1: x1 - 2, y0: 176, y1: 182 },
    skin,
    {
      distLo: 26,
      distHi: 72,
      lumCutoff: 155,
      ellipseFade: true,
    }
  );
  lowerRaw.data.copy(lashesLower.data);

  const creaseRaw = extractByLocalContrast(
    openExpr,
    { x0: x0 + 3, x1: x1 - 3, y0: 160, y1: 166 },
    skin,
    {
      distLo: 20,
      distHi: 55,
      lumCutoff: 168,
      ellipseFade: true,
    }
  );
  creaseRaw.data.copy(crease.data);

  // 6. Closed eyelashes from sheet_expr_closed_pout.png
  const closedSkin = sampleRectSkin(closedExpr, x0 + 4, x1 - 4, [164, 165, 182]);
  const closed = extractByLocalContrast(
    closedExpr,
    { x0: x0 - 1, x1: x1 + 1, y0: 168, y1: 181 },
    closedSkin,
    {
      distLo: 34,
      distHi: 95,
      lumCutoff: 148,
      ellipseFade: true,
    }
  );

  return {
    center: [eyeCx, eyeCy],
    sclera,
    iris,
    hlMain,
    hlSub,
    starry,
    lashesUpper,
    lashesLower,
    crease,
    closed,
  };
}

function buildKurohaMouths(master, openExpr, closedExpr) {
  // Neutral closed mouth from master_front.png
  const mSkin = sampleRectSkin(master, 416, 444, [204, 205, 220, 222]);
  const mouthClosed = extractByLocalContrast(
    master,
    { x0: 418, x1: 443, y0: 209, y1: 218 },
    mSkin,
    {
      distLo: 19,
      distHi: 48,
      lumCutoff: 205,
      ellipseFade: true,
    }
  );

  // Semi-realistic painterly parted-lip AIUEO layers matching user reference (plump glossy dusty-rose lips,
  // arched opening, muted warm-ivory upper teeth, terracotta tongue, soft under-lip chin shadow, zero harsh outline)
  const mouthCavity = createEmpty(W, H);
  const mouthTeeth = createEmpty(W, H);
  const mouthTongue = createEmpty(W, H);
  const mouthLipOpen = createEmpty(W, H);
  const mouthPout = createEmpty(W, H);

  const mCx = 430.5;
  const rx = 10.6;
  const topYAt = (dx) => 208.8 + 4.0 * Math.pow(Math.min(1.1, Math.abs(dx)), 1.65);
  const botYAt = (dx) => 216.6 - 3.8 * Math.pow(Math.min(1.1, Math.abs(dx)), 1.85);

  const cavityMargin = (x, y) => {
    const dx = (x - mCx) / rx;
    if (Math.abs(dx) >= 1.12) return -4;
    const yt = topYAt(dx);
    const yb = botYAt(dx);
    return Math.min(y - yt, yb - y, (1 - Math.abs(dx)) * rx);
  };

  for (let y = 202; y <= 227; y++) {
    for (let x = 415; x <= 446; x++) {
      const i = (y * W + x) * 4;
      const dx = (x - mCx) / rx;
      const adx = Math.abs(dx);
      const yt = topYAt(dx);
      const yb = botYAt(dx);
      const m = cavityMargin(x, y);

      // 1. Solid arched oral cavity (darker at top arch & recessed corners, warm maroon interior)
      if (m > -0.75) {
        const a = clamp(Math.round(smoothstep(-0.75, 0.5, m) * 255), 0, 255);
        const depthT = clamp((y - yt) / Math.max(1, yb - yt), 0, 1);
        const cornerDark = smoothstep(0.45, 1.0, adx) * 0.55 + (1 - smoothstep(0, 1.4, y - yt)) * 0.45;
        const k = clamp(cornerDark, 0, 1);
        const baseR = 92 + depthT * 22;
        const baseG = 47 + depthT * 15;
        const baseB = 44 + depthT * 14;
        mouthCavity.data[i] = Math.round(baseR * (1 - k) + 68 * k);
        mouthCavity.data[i + 1] = Math.round(baseG * (1 - k) + 39 * k);
        mouthCavity.data[i + 2] = Math.round(baseB * (1 - k) + 37 * k);
        mouthCavity.data[i + 3] = a;
      }

      // 2. Soft muted warm-ivory upper teeth tucked under top arch (clipped inside mouth_cavity)
      if (adx < 0.72 && y >= 208.3 && y <= 212.0) {
        const archBot = 211.7 - 1.1 * (dx / 0.72) * (dx / 0.72);
        if (y <= archBot + 0.6) {
          const edgeX = 1 - smoothstep(0.50, 0.72, adx);
          const edgeBot = 1 - smoothstep(archBot - 0.8, archBot + 0.6, y);
          const a = clamp(Math.round(edgeX * edgeBot * 255), 0, 255);
          if (a > 4) {
            const tY = clamp((y - 208.5) / 3.0, 0, 1);
            mouthTeeth.data[i] = Math.round(194 + tY * 24);
            mouthTeeth.data[i + 1] = Math.round(180 + tY * 28);
            mouthTeeth.data[i + 2] = Math.round(178 + tY * 28);
            mouthTeeth.data[i + 3] = a;
          }
        }
      }

      // 3. Muted terracotta-rose tongue dome (clipped inside mouth_cavity)
      const tDist = Math.hypot((x - mCx) / 8.0, (y - 214.8) / 3.8);
      if (tDist < 1.08) {
        const a = clamp(Math.round((1 - smoothstep(0.72, 1.08, tDist)) * 255), 0, 255);
        if (a > 4) {
          const dome = clamp(1 - tDist, 0, 1);
          mouthTongue.data[i] = Math.round(138 + dome * 24);
          mouthTongue.data[i + 1] = Math.round(76 + dome * 20);
          mouthTongue.data[i + 2] = Math.round(70 + dome * 18);
          mouthTongue.data[i + 3] = a;
        }
      }

      // 4. Semi-realistic painterly lips: minimal/thin upper rim, plump lower lip + gloss + chin dip
      if (m <= 0.35 && adx <= 1.25) {
        let lr = 166, lg = 112, lb = 104, la = 0;
        const isTopHalf = y < (yt + yb) * 0.5;

        // A) Pillowy lower lip fading softly into skin (no heavy upper lip flesh)
        const lowerThickness = Math.max(0.5, 4.6 * Math.max(0, 1 - Math.pow(adx / 0.98, 1.85)));
        const lBot = yb + lowerThickness;
        if (y >= yb - 0.35 && y <= lBot + 1.2 && adx <= 1.02) {
          const tLow = clamp((y - yb) / Math.max(0.8, lowerThickness), 0, 1.3);
          const outerFade = 1 - smoothstep(0.72, 1.22, tLow);
          const sideFade = 1 - smoothstep(0.78, 1.02, adx);
          const k = outerFade * sideFade * 0.92;
          if (k > la) {
            la = k;
            const cushion = Math.sin(clamp(tLow, 0, 1) * Math.PI);
            lr = Math.round(162 + cushion * 16);
            lg = Math.round(106 + cushion * 16);
            lb = Math.round(98 + cushion * 14);
          }
        }

        // B) Glossy peach-white specular flecks on center lower lip cushion
        const specA = Math.max(
          Math.exp(-(Math.pow((x - (mCx - 1.2)) / 0.95, 2) + Math.pow((y - 219.1) / 0.72, 2))),
          Math.exp(-(Math.pow((x - (mCx + 1.8)) / 1.25, 2) + Math.pow((y - 219.0) / 0.76, 2)))
        );
        if (specA > 0.12 && la > 0.25) {
          const sMix = clamp(specA * 0.85, 0, 0.85);
          lr = Math.round(lr * (1 - sMix) + 245 * sMix);
          lg = Math.round(lg * (1 - sMix) + 224 * sMix);
          lb = Math.round(lb * (1 - sMix) + 214 * sMix);
          la = Math.max(la, sMix);
        }

        // C) Thin recessed inner crevice (delicate ~0.75px upper rim) & dark corner wedges
        const edgeLimit = isTopHalf ? -0.75 : -1.0;
        const edgeMix = m > edgeLimit ? 1 - smoothstep(edgeLimit, 0.1, Math.abs(m)) : 0;
        const edgeWeight = isTopHalf ? 0.52 : 0.72;
        const cornerWedge = adx > 0.65 && Math.abs(y - (yt + yb) * 0.5) < 1.8
          ? smoothstep(0.65, 1.02, adx) * (1 - smoothstep(0.4, 1.8, Math.abs(y - (yt + yb) * 0.5)))
          : 0;
        const crev = clamp(Math.max(edgeMix * edgeWeight, cornerWedge * 0.92), 0, 1);
        if (crev > 0.05) {
          lr = Math.round(lr * (1 - crev) + 68 * crev);
          lg = Math.round(lg * (1 - crev) + 39 * crev);
          lb = Math.round(lb * (1 - crev) + 37 * crev);
          la = Math.max(la, crev * (isTopHalf ? 0.82 : 0.94));
        }

        // D) Soft horizontal under-lip chin-dip shadow below lower lip
        const chinDist = Math.hypot((x - mCx) / 5.4, (y - 222.2) / 1.45);
        if (chinDist < 1.0) {
          const cA = (1 - smoothstep(0.15, 1.0, chinDist)) * 0.48;
          if (cA > la * 0.6) {
            lr = 114; lg = 84; lb = 78;
            la = Math.max(la, cA);
          }
        }

        // Feather cleanly inside opening boundary so cavity edge stays crisp
        if (m > -0.35) {
          la *= 1 - smoothstep(-0.35, 0.35, m);
        }
        const oa = clamp(Math.round(la * 255), 0, 255);
        if (oa > 3) {
          mouthLipOpen.data[i] = clamp(lr, 0, 255);
          mouthLipOpen.data[i + 1] = clamp(lg, 0, 255);
          mouthLipOpen.data[i + 2] = clamp(lb, 0, 255);
          mouthLipOpen.data[i + 3] = oa;
        }
      }
    }
  }

  // 5. Semi-realistic painterly O/U mouth (Option A · Natural Soft Oval: thin delicate dark upper rim,
  // zero heavy upper-lip flesh, plump dusty-rose lower lip cushion + gloss + subtle chin-dip shadow)
  const pCx = 430.5;
  const pCy = 212.2;
  const pRx = 4.3;
  const pRyTop = 2.55;
  const pRyBot = 3.15;
  const pLowerThick = 3.3;
  for (let y = 202; y <= 228; y++) {
    for (let x = 417; x <= 444; x++) {
      const u = (x - pCx) / pRx;
      const au = Math.abs(u);
      const ryCur = y < pCy ? pRyTop : pRyBot;
      const ovalD = Math.hypot(u, (y - pCy) / ryCur);
      const m = (1 - ovalD) * Math.min(pRx, ryCur);
      const archBot = pCy + pRyBot * Math.pow(Math.max(0, 1 - Math.min(1, u * u)), 0.68);

      let lr = 164, lg = 108, lb = 100, la = 0;

      // A) Pillowy dusty-rose lower lip cushion (no upper/side donut ring)
      if (au <= 1.05 && y >= archBot - 0.3) {
        const lThick = Math.max(0.4, pLowerThick * Math.pow(Math.max(0, 1 - au * au), 0.75));
        const tLow = clamp((y - archBot) / Math.max(0.6, lThick), 0, 1.35);
        if (tLow <= 1.25) {
          const outerFade = 1 - smoothstep(0.58, 1.22, tLow);
          const sideFade = 1 - smoothstep(0.68, 1.05, au);
          const lipA = outerFade * sideFade * 0.88;
          if (lipA > la) {
            la = lipA;
            const cushion = Math.sin(clamp(tLow, 0, 1) * Math.PI);
            lr = Math.round(160 + cushion * 18);
            lg = Math.round(104 + cushion * 16);
            lb = Math.round(97 + cushion * 14);
          }
        }
      }

      // B) Glossy peach-white lower-lip highlight flecks
      const specY = archBot + pLowerThick * 0.44;
      const specA = 0.82 * Math.max(
        Math.exp(-(Math.pow((x - (pCx - 0.95)) / 0.88, 2) + Math.pow((y - specY) / 0.62, 2))),
        Math.exp(-(Math.pow((x - (pCx + 1.15)) / 1.05, 2) + Math.pow((y - specY) / 0.66, 2)))
      );
      if (specA > 0.1 && la > 0.22 && au < 0.7) {
        const sMix = clamp(specA * 0.85, 0, 0.85);
        lr = Math.round(lr * (1 - sMix) + 245 * sMix);
        lg = Math.round(lg * (1 - sMix) + 225 * sMix);
        lb = Math.round(lb * (1 - sMix) + 216 * sMix);
        la = Math.max(la, sMix);
      }

      // C) Soft horizontal under-lip chin-dip shadow
      const chinD = Math.hypot((x - pCx) / (pRx * 0.86), (y - (pCy + pRyBot + 4.4)) / 1.25);
      if (chinD < 1.0) {
        const cA = (1 - smoothstep(0.15, 1.0, chinD)) * 0.38;
        if (cA > la * 0.55) {
          lr = 114; lg = 84; lb = 78;
          la = Math.max(la, cA);
        }
      }

      // D) Rich warm-maroon interior + terracotta tongue tint (clean arch, zero blocky teeth notches)
      if (m > -0.45) {
        const cavAlpha = smoothstep(-0.45, 0.45, m);
        const depthT = clamp((y - (pCy - pRyTop)) / Math.max(0.8, pRyTop + pRyBot), 0, 1);
        const tGlow = clamp(
          (1 - Math.hypot((x - pCx) / (pRx * 0.82), (y - (pCy + pRyBot * 0.42)) / Math.max(1.2, pRyBot * 0.72))) * 0.72,
          0,
          0.85
        );
        const cr = Math.round(74 * (1 - tGlow) + 146 * tGlow + depthT * 8);
        const cg = Math.round(39 * (1 - tGlow) + 82 * tGlow + depthT * 4);
        const cb = Math.round(38 * (1 - tGlow) + 76 * tGlow + depthT * 4);

        lr = Math.round(lr * (1 - cavAlpha) + cr * cavAlpha);
        lg = Math.round(lg * (1 - cavAlpha) + cg * cavAlpha);
        lb = Math.round(lb * (1 - cavAlpha) + cb * cavAlpha);
        la = Math.max(la, cavAlpha);
      }

      // E) Crisp thin dark-rose rim on top of outer cavity boundary
      const rimReach = 0.68 + 0.55;
      if (m > -rimReach && m <= 0.45) {
        const outerEdge = smoothstep(-rimReach, -0.05, m);
        const innerFade = 1 - smoothstep(-0.05, 0.45, m);
        const rimAlphaTarget = y <= pCy ? 0.76 : 0.72;
        const mix = clamp(outerEdge * innerFade * rimAlphaTarget, 0, 0.92);
        if (mix > 0.03) {
          lr = Math.round(lr * (1 - mix) + 68 * mix);
          lg = Math.round(lg * (1 - mix) + 39 * mix);
          lb = Math.round(lb * (1 - mix) + 37 * mix);
          la = Math.max(la, mix);
        }
      }

      const oa = clamp(Math.round(la * 255), 0, 255);
      if (oa > 2) {
        const i = (y * W + x) * 4;
        mouthPout.data[i] = clamp(lr, 0, 255);
        mouthPout.data[i + 1] = clamp(lg, 0, 255);
        mouthPout.data[i + 2] = clamp(lb, 0, 255);
        mouthPout.data[i + 3] = oa;
      }
    }
  }

  return { mouthClosed, mouthCavity, mouthTeeth, mouthTongue, mouthLipOpen, mouthPout };
}

function blendRgba(dst, x, y, r, g, b, a) {
  if (a <= 0.002 || x < 0 || x >= W || y < 0 || y >= H) return;
  const sa = clamp(a, 0, 1);
  const i = (y * W + x) * 4;
  const da = dst.data[i + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 0.001) return;
  dst.data[i] = clamp(Math.round((r * sa + dst.data[i] * da * (1 - sa)) / oa), 0, 255);
  dst.data[i + 1] = clamp(Math.round((g * sa + dst.data[i + 1] * da * (1 - sa)) / oa), 0, 255);
  dst.data[i + 2] = clamp(Math.round((b * sa + dst.data[i + 2] * da * (1 - sa)) / oa), 0, 255);
  dst.data[i + 3] = clamp(Math.round(oa * 255), 0, 255);
}

function buildKurohaGlasses(eyeR, eyeL) {
  const glasses = createEmpty(W, H);
  const cxR = eyeR.center[0];
  const cyR = eyeR.center[1] + 1.3;
  const cxL = eyeL.center[0];
  const cyL = eyeL.center[1] + 1.0;
  const rx = 18.8;
  const ry = 15.8;

  const lenses = [
    { cx: cxR, cy: cyR },
    { cx: cxL, cy: cyL },
  ];

  // Bridge polyline sampling between inner rim edges
  const bx0 = cxR + rx - 0.8;
  const bx1 = cxL - rx + 0.8;
  const bMid = 0.5 * (bx0 + bx1);
  const bHalf = Math.max(1, 0.5 * (bx1 - bx0));
  const bridgeSamples = [];
  for (let s = 0; s <= 24; s++) {
    const t = s / 24;
    const sx = bx0 + (bx1 - bx0) * t;
    const sy = 171.6 - 1.8 * Math.cos(((sx - bMid) / bHalf) * (Math.PI * 0.5));
    bridgeSamples.push([sx, sy]);
  }

  for (let y = 154; y <= 196; y++) {
    for (let x = 374; x <= 488; x++) {
      // 1. Subtle under-rim warm-brown contact shadow
      for (const lens of lenses) {
        if (y > lens.cy + 2) {
          const sx = (x - lens.cx) / rx;
          const sy = (y - 1.4 - lens.cy) / ry;
          const dSh = Math.hypot(sx, sy);
          const grad = Math.hypot((x - lens.cx) / (rx * rx), (y - 1.4 - lens.cy) / (ry * ry));
          const pxDistSh = Math.abs(dSh - 1.0) / Math.max(1e-5, grad);
          if (pxDistSh < 1.6) {
            const botBias = smoothstep(lens.cy + 2, lens.cy + 10, y);
            const shA = (1 - smoothstep(0.35, 1.55, pxDistSh)) * 0.14 * botBias;
            blendRgba(glasses, x, y, 98, 70, 62, shA);
          }
        }
      }

      // 2. Optical glass tint + delicate -32 deg painterly specular reflection bands
      for (const lens of lenses) {
        const nx = (x - lens.cx) / rx;
        const ny = (y - lens.cy) / ry;
        const d = Math.hypot(nx, ny);
        if (d < 0.97) {
          const mask = 1 - smoothstep(0.90, 0.97, d);
          blendRgba(glasses, x, y, 224, 234, 246, 0.075 * mask);

          const px = x - lens.cx;
          const py = y - lens.cy;
          // Perpendicular distance across two parallel -32 deg glare slashes in upper-left quadrant
          const diag = px * 0.53 + py * 0.848;
          const band1 = Math.exp(-Math.pow((diag + 5.2) / 2.1, 2));
          const band2 = Math.exp(-Math.pow((diag + 0.6) / 1.15, 2)) * 0.72;
          const quadBias = smoothstep(5.5, -7.5, px * 0.65 + py * 0.76);
          const glare = Math.max(band1, band2) * quadBias * mask;
          if (glare > 0.02) {
            blendRgba(glasses, x, y, 248, 251, 255, glare * 0.28);
          }
        }
      }

      // 3. Nose pads tucked just inside bridge
      const padOffsets = [
        [cxR + rx - 2.3, 173.4],
        [cxL - rx + 2.3, 173.4],
      ];
      for (const [px0, py0] of padOffsets) {
        const pd = Math.hypot((x - px0) / 1.15, (y - py0) / 2.0);
        if (pd < 1.15) {
          const pA = (1 - smoothstep(0.55, 1.15, pd)) * 0.38;
          blendRgba(glasses, x, y, 214, 222, 232, pA);
        }
      }

      // 4. Thin metallic wire rims (~1.65px brushed gunmetal-silver)
      for (const lens of lenses) {
        const nx = (x - lens.cx) / rx;
        const ny = (y - lens.cy) / ry;
        const d = Math.hypot(nx, ny);
        const grad = Math.hypot((x - lens.cx) / (rx * rx), (y - lens.cy) / (ry * ry));
        const pxDist = Math.abs(d - 1.0) / Math.max(1e-5, grad);
        if (pxDist <= 1.28) {
          const rimA = 1 - smoothstep(0.42, 1.24, pxDist);
          const hiArc = clamp((-ny - 0.15) * 0.9 + (-nx) * 0.25, 0, 1);
          const loArc = clamp((ny - 0.2) * 0.85, 0, 1);
          const rr = Math.round(56 + hiArc * 106 - loArc * 24);
          const rg = Math.round(54 + hiArc * 114 - loArc * 24);
          const rb = Math.round(60 + hiArc * 120 - loArc * 24);
          blendRgba(glasses, x, y, rr, rg, rb, rimA * 0.96);
        }
      }

      // 5. Arched metallic nose bridge
      if (x >= bx0 - 1.5 && x <= bx1 + 1.5 && y >= 166 && y <= 176) {
        let minDist = 99;
        let refY = 171;
        for (const [sx, sy] of bridgeSamples) {
          const dist = Math.hypot(x - sx, y - sy);
          if (dist < minDist) {
            minDist = dist;
            refY = sy;
          }
        }
        if (minDist <= 1.18) {
          const brA = 1 - smoothstep(0.40, 1.16, minDist);
          const topHi = y <= refY ? 0.82 : 0.15;
          const rr = Math.round(56 + topHi * 100);
          const rg = Math.round(54 + topHi * 108);
          const rb = Math.round(60 + topHi * 114);
          blendRgba(glasses, x, y, rr, rg, rb, brA * 0.96);
        }
      }

      // 6. Outer hinge lugs + tapering temple tips fading cleanly into side hair
      const rStart = cxR - rx + 0.4;
      const rEnd = cxR - rx - 8.5;
      if (x >= rEnd && x <= rStart + 0.8) {
        const t = clamp((rStart - x) / (rStart - rEnd), 0, 1);
        const yArm = 173.2 - t * 0.7;
        const halfThick = 0.95 - t * 0.35;
        const dy = Math.abs(y - yArm);
        if (dy <= halfThick + 0.7) {
          const armA = (1 - smoothstep(halfThick - 0.25, halfThick + 0.65, dy)) * (1 - smoothstep(0.45, 1.0, t));
          const topHi = y <= yArm ? 0.7 : 0.1;
          blendRgba(glasses, x, y, 56 + topHi * 95, 54 + topHi * 102, 60 + topHi * 108, armA * 0.95);
        }
      }
      const lStart = cxL + rx - 0.4;
      const lEnd = cxL + rx + 8.5;
      if (x >= lStart - 0.8 && x <= lEnd) {
        const t = clamp((x - lStart) / (lEnd - lStart), 0, 1);
        const yArm = 173.2 - t * 0.7;
        const halfThick = 0.95 - t * 0.35;
        const dy = Math.abs(y - yArm);
        if (dy <= halfThick + 0.7) {
          const armA = (1 - smoothstep(halfThick - 0.25, halfThick + 0.65, dy)) * (1 - smoothstep(0.45, 1.0, t));
          const topHi = y <= yArm ? 0.7 : 0.1;
          blendRgba(glasses, x, y, 56 + topHi * 95, 54 + topHi * 102, 60 + topHi * 108, armA * 0.95);
        }
      }
    }
  }

  return glasses;
}

function setMaskPixel(dst, src, i, mult) {
  const a = clamp(Math.round(src.data[i + 3] * clamp(mult, 0, 1)), 0, 255);
  if (a <= 2) return;
  dst.data[i] = src.data[i];
  dst.data[i + 1] = src.data[i + 1];
  dst.data[i + 2] = src.data[i + 2];
  dst.data[i + 3] = a;
}

function splitBackHairStrands(backHair, faceCx) {
  const core = createEmpty(W, H);
  const subR = createEmpty(W, H);
  const subL = createEmpty(W, H);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (backHair.data[i + 3] === 0) continue;

      const tY = smoothstep(172, 184, y);
      const tXRight = smoothstep(faceCx - 20, faceCx - 30, x);
      const tXLeft = smoothstep(faceCx + 20, faceCx + 30, x);
      const subRA = tY * tXRight;
      const subLA = tY * tXLeft;

      // Delayed core fade-out only past full t=1 overlap so neutral composite has zero seam
      const fadeCoreR = smoothstep(184, 192, y) * smoothstep(faceCx - 29, faceCx - 37, x);
      const fadeCoreL = smoothstep(184, 192, y) * smoothstep(faceCx + 29, faceCx + 37, x);
      const coreA = Math.max(0, 1 - Math.max(fadeCoreR, fadeCoreL));

      setMaskPixel(core, backHair, i, coreA);
      setMaskPixel(subR, backHair, i, subRA);
      setMaskPixel(subL, backHair, i, subLA);
    }
  }
  return { backHairCore: core, hairBackR: subR, hairBackL: subL };
}

function splitSideHairStrands(sidePng, side) {
  const main = createEmpty(W, H);
  const tip = createEmpty(W, H);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (sidePng.data[i + 3] === 0) continue;

      const tY = smoothstep(180, 190, y);
      const tX = side < 0 ? smoothstep(370, 380, x) : smoothstep(492, 482, x);
      const tipA = tY * tX;
      const fadeMain =
        smoothstep(190, 197, y) * (side < 0 ? smoothstep(379, 386, x) : smoothstep(483, 476, x));

      setMaskPixel(main, sidePng, i, 1 - fadeMain);
      setMaskPixel(tip, sidePng, i, tipA);
    }
  }
  return { main, tip };
}

function splitBangsStrands(bangsPng, faceCx) {
  const main = createEmpty(W, H);
  const center = createEmpty(W, H);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (bangsPng.data[i + 3] === 0) continue;

      const tY = smoothstep(110, 120, y);
      const tWindow = smoothstep(faceCx - 24, faceCx - 16, x) * smoothstep(faceCx + 20, faceCx + 12, x);
      const centerA = tY * tWindow;

      const fadeMainY = smoothstep(120, 128, y);
      const fadeMainX = smoothstep(faceCx - 17, faceCx - 11, x) * smoothstep(faceCx + 13, faceCx + 7, x);
      const fadeMain = fadeMainY * fadeMainX;

      setMaskPixel(main, bangsPng, i, 1 - fadeMain);
      setMaskPixel(center, bangsPng, i, centerA);
    }
  }
  return { bangsMain: main, bangsCenter: center };
}

function buildForeheadGloom(faceBase, faceCx) {
  const gloom = createEmpty(W, H);
  for (let y = 115; y <= 186; y++) {
    const vy = 1 - smoothstep(138, 185, y);
    if (vy <= 0.004) continue;
    for (let x = faceCx - 55; x <= faceCx + 55; x++) {
      const i = (y * W + x) * 4;
      const faceA = faceBase.data[i + 3] / 255;
      if (faceA <= 0.02) continue;
      const hMask = 1 - smoothstep(40, 54, Math.abs(x - faceCx));
      const hatch = 0.78 + 0.22 * (0.5 + 0.5 * Math.cos((x - faceCx) * 2.1));
      const a = vy * hMask * hatch * faceA * 0.62;
      if (a > 0.01) {
        blendRgba(gloom, x, y, 24, 22, 36, a);
      }
    }
  }
  return gloom;
}

function distToSegment(px, py, x0, y0, x1, y1) {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const len2 = vx * vx + vy * vy;
  if (len2 <= 1e-6) return Math.hypot(px - x0, py - y0);
  const t = clamp(((px - x0) * vx + (py - y0) * vy) / len2, 0, 1);
  return Math.hypot(px - (x0 + vx * t), py - (y0 + vy * t));
}

function buildKurohaHairclips() {
  const clips = createEmpty(W, H);
  const angle = (-24 * Math.PI) / 180;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const nx = -dy;
  const ny = dx;

  const pins = [
    { cx: 400, cy: 133.5, halfLen: 7.4, halfWid: 0.9 },
    { cx: 402.5, cy: 139.0, halfLen: 6.9, halfWid: 0.85 },
  ];

  for (let y = 124; y <= 149; y++) {
    for (let x = 386; x <= 415; x++) {
      for (const pin of pins) {
        const px = x - pin.cx;
        const py = y - pin.cy;
        const u = px * dx + py * dy;
        const v = px * nx + py * ny;
        const dCap = Math.hypot(Math.max(0, Math.abs(u) - (pin.halfLen - pin.halfWid)), v);

        // Contact shadow offset slightly downward
        const spx = x - pin.cx;
        const spy = y - 1.2 - pin.cy;
        const su = spx * dx + spy * dy;
        const sv = spx * nx + spy * ny;
        const dSh = Math.hypot(Math.max(0, Math.abs(su) - (pin.halfLen - pin.halfWid)), sv);
        if (dSh <= pin.halfWid + 1.1) {
          const shA = (1 - smoothstep(pin.halfWid * 0.4, pin.halfWid + 1.1, dSh)) * 0.32;
          blendRgba(clips, x, y, 16, 16, 22, shA);
        }

        if (dCap <= pin.halfWid + 0.75) {
          const a = (1 - smoothstep(pin.halfWid - 0.15, pin.halfWid + 0.75, dCap)) * 0.98;
          const topHi = clamp((-v / Math.max(0.5, pin.halfWid) + 0.5) * 0.65, 0, 1);
          const rr = Math.round(168 + topHi * 66);
          const rg = Math.round(174 + topHi * 66);
          const rb = Math.round(186 + topHi * 62);
          blendRgba(clips, x, y, rr, rg, rb, a);
        }
      }
    }
  }
  return clips;
}

function buildKurohaBandage() {
  const bandage = createEmpty(W, H);
  const cx = 396.5;
  const cy = 194.5;
  const angle = (-14 * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const halfL = 8.4;
  const halfW = 3.4;

  for (let y = 185; y <= 204; y++) {
    for (let x = 384; x <= 409; x++) {
      // Soft contact shadow
      const sx = (x - cx) * cos + (y - 1.0 - cy) * sin;
      const sy = -(x - cx) * sin + (y - 1.0 - cy) * cos;
      const dSh = Math.hypot(Math.max(0, Math.abs(sx) - (halfL - 2.2)), Math.max(0, Math.abs(sy) - (halfW - 2.2)));
      if (dSh <= 2.9) {
        blendRgba(bandage, x, y, 108, 76, 68, (1 - smoothstep(1.4, 2.9, dSh)) * 0.24);
      }

      const u = (x - cx) * cos + (y - cy) * sin;
      const v = -(x - cx) * sin + (y - cy) * cos;
      const d = Math.hypot(Math.max(0, Math.abs(u) - (halfL - 2.2)), Math.max(0, Math.abs(v) - (halfW - 2.2)));
      if (d <= 2.55) {
        const edgeA = (1 - smoothstep(1.8, 2.55, d)) * 0.96;
        const isOutline = d > 1.35;
        const isPad = Math.abs(u) < 2.8 && Math.abs(v) < 2.1;
        let rr = 236, rg = 220, rb = 200;
        if (isOutline) {
          rr = 166; rg = 136; rb = 118;
        } else if (isPad) {
          rr = 245; rg = 238; rb = 226;
        } else {
          // Subtle bandage wing perforation dots
          const perf =
            (Math.abs(Math.abs(u) - 5.1) < 0.7 && Math.abs(Math.abs(v) - 1.2) < 0.7) ||
            (Math.abs(Math.abs(u) - 6.6) < 0.6 && Math.abs(v) < 0.6);
          if (perf) {
            rr = 208; rg = 186; rb = 166;
          }
        }
        blendRgba(bandage, x, y, rr, rg, rb, edgeA);
      }
    }
  }
  return bandage;
}

function buildKurohaHeadphones(faceCx) {
  const hp = createEmpty(W, H);
  const archCx = faceCx;
  const archCy = 128;
  const archRx = 66.5;
  const archRy = 55.5;

  // 1. Over-crown headband arch (y <= 155)
  for (let y = 66; y <= 156; y++) {
    for (let x = faceCx - 74; x <= faceCx + 74; x++) {
      const nx = (x - archCx) / archRx;
      const ny = (y - archCy) / archRy;
      const d = Math.hypot(nx, ny);
      const grad = Math.hypot((x - archCx) / (archRx * archRx), (y - archCy) / (archRy * archRy));
      const pxDist = Math.abs(d - 1.0) / Math.max(1e-5, grad);
      const sideTrim = 1 - smoothstep(144, 155, y);
      if (pxDist <= 3.6 && sideTrim > 0.01) {
        const a = (1 - smoothstep(2.4, 3.6, pxDist)) * sideTrim * 0.96;
        const rimHi = clamp(-ny * 0.7, 0, 1);
        const shade = pxDist < 1.3 ? 1.0 : 0.75;
        const rr = Math.round((42 + rimHi * 56) * shade);
        const rg = Math.round((42 + rimHi * 60) * shade);
        const rb = Math.round((48 + rimHi * 68) * shade);
        blendRgba(hp, x, y, rr, rg, rb, a);
      }
    }
  }

  // 2. Left & right padded over-ear cups hugging outer bob silhouette
  const cups = [
    { cx: faceCx - 66, cy: 171, side: -1 },
    { cx: faceCx + 66, cy: 171, side: 1 },
  ];
  for (const cup of cups) {
    for (let y = 146; y <= 196; y++) {
      for (let x = cup.cx - 14; x <= cup.cx + 14; x++) {
        const dx = (x - cup.cx) / 9.2;
        const dy = (y - cup.cy) / 19.2;
        const d = Math.hypot(dx, dy);
        if (d <= 1.12) {
          const mask = 1 - smoothstep(0.92, 1.12, d);
          const isCushion = cup.side < 0 ? dx > 0.25 : dx < -0.25;
          const isSilverRing = Math.abs(d - 0.72) < 0.09 && !isCushion;
          let rr = 46, rg = 46, rb = 54;
          if (isCushion) {
            rr = 28; rg = 28; rb = 33;
          } else if (isSilverRing) {
            rr = 172; rg = 178; rb = 190;
          } else if (dy < -0.15) {
            const top = clamp(-dy, 0, 1);
            rr += Math.round(top * 42);
            rg += Math.round(top * 44);
            rb += Math.round(top * 48);
          }
          blendRgba(hp, x, y, rr, rg, rb, mask * 0.97);
        }
      }
    }
  }
  return hp;
}

function buildKurohaMoodZzz() {
  const zzz = createEmpty(W, H);
  const glyphs = [
    { cx: 511, cy: 138, halfW: 4.5, halfH: 5.5, stroke: 1.35 },
    { cx: 523, cy: 122, halfW: 5.8, halfH: 7.0, stroke: 1.55 },
    { cx: 537, cy: 103, halfW: 7.4, halfH: 8.8, stroke: 1.85 },
  ];

  for (let y = 88; y <= 152; y++) {
    for (let x = 500; x <= 552; x++) {
      let minStrokeDist = 99;
      for (const g of glyphs) {
        const x0 = g.cx - g.halfW;
        const x1 = g.cx + g.halfW;
        const y0 = g.cy - g.halfH;
        const y1 = g.cy + g.halfH;
        const dTop = distToSegment(x, y, x0, y0, x1, y0);
        const dDiag = distToSegment(x, y, x1, y0, x0, y1);
        const dBot = distToSegment(x, y, x0, y1, x1, y1);
        const d = Math.min(dTop, dDiag, dBot) - g.stroke * 0.5;
        if (d < minStrokeDist) minStrokeDist = d;
      }

      if (minStrokeDist < 2.2) {
        if (minStrokeDist >= 0.15) {
          const haloA = (1 - smoothstep(0.15, 2.2, minStrokeDist)) * 0.65;
          blendRgba(zzz, x, y, 244, 246, 252, haloA);
        }
        if (minStrokeDist <= 0.8) {
          const coreA = (1 - smoothstep(0.0, 0.8, minStrokeDist)) * 0.94;
          blendRgba(zzz, x, y, 64, 72, 92, coreA);
        }
      }
    }
  }
  return zzz;
}

function compositeOver(dst, src, opacity = 1, clipMask = null) {
  for (let i = 0; i < W * H * 4; i += 4) {
    let sa = (src.data[i + 3] / 255) * opacity;
    if (clipMask) sa *= clipMask.data[i + 3] / 255;
    if (sa <= 0.002) continue;
    const da = dst.data[i + 3] / 255;
    const oa = sa + da * (1 - sa);
    dst.data[i] = Math.round((src.data[i] * sa + dst.data[i] * da * (1 - sa)) / oa);
    dst.data[i + 1] = Math.round((src.data[i + 1] * sa + dst.data[i + 1] * da * (1 - sa)) / oa);
    dst.data[i + 2] = Math.round((src.data[i + 2] * sa + dst.data[i + 2] * da * (1 - sa)) / oa);
    dst.data[i + 3] = Math.round(oa * 255);
  }
}

function cropPanel(png, x0, y0, w, h, scale = 3, bg = [225, 225, 228]) {
  const out = new PNG({ width: w * scale, height: h * scale });
  for (let y = 0; y < h * scale; y++) {
    const sy = y0 + Math.floor(y / scale);
    for (let x = 0; x < w * scale; x++) {
      const sx = x0 + Math.floor(x / scale);
      const si = (sy * W + sx) * 4;
      const di = (y * out.width + x) * 4;
      const a = png.data[si + 3] / 255;
      out.data[di] = Math.round(png.data[si] * a + bg[0] * (1 - a));
      out.data[di + 1] = Math.round(png.data[si + 1] * a + bg[1] * (1 - a));
      out.data[di + 2] = Math.round(png.data[si + 2] * a + bg[2] * (1 - a));
      out.data[di + 3] = 255;
    }
  }
  return out;
}

function blitPanel(dst, panel, dx, dy) {
  for (let y = 0; y < panel.height; y++) {
    for (let x = 0; x < panel.width; x++) {
      const si = (y * panel.width + x) * 4;
      const di = ((dy + y) * dst.width + (dx + x)) * 4;
      dst.data[di] = panel.data[si];
      dst.data[di + 1] = panel.data[si + 1];
      dst.data[di + 2] = panel.data[si + 2];
      dst.data[di + 3] = panel.data[si + 3];
    }
  }
}

// --- Load all validated 864x1152 RGBA source sheets ---
const master = loadAlpha('master_front.png');
const bodyRaw = loadAlpha('sheet_body_inner.png');
const armsRaw = loadAlpha('sheet_arms.png');
const armsFoldedRaw = loadRequiredPng(SRC_DIR, 'sheet_arms_folded.png', W, H);
const shirtRaw = loadAlpha('sheet_shirt_torso.png');
const skirtRaw = loadAlpha('sheet_skirt.png');
const faceBase = loadAlpha('sheet_face_clean.png');
const backHair = loadAlpha('sheet_hair_back.png');
const bangs = loadAlpha('sheet_hair_bangs.png');
const sidesRaw = loadAlpha('sheet_hair_sides.png');
const openExpr = loadAlpha('sheet_expr_mouth_open.png');
const closedExpr = loadAlpha('sheet_expr_closed_pout.png');

const faceBounds = alphaBounds(faceBase);
const faceCx = Math.round((faceBounds.minX + faceBounds.maxX) * 0.5); // ~431
const chinY = faceBounds.maxY; // ~236

const { rightSide: armR, leftSide: armL } = splitLeftRight(armsRaw, faceCx);
const bodyInner = cleanBodyInner(bodyRaw, shirtRaw);
const neckShadow = buildNeckShadow(chinY, faceCx);
const { shirt: jacketTorso, ribbon: collarRibbon } = splitShirtAndRibbon(shirtRaw);
const foldedArms = extractFoldedArms(armsFoldedRaw, jacketTorso);
const darkTights = buildDarkTights(bodyInner);
const earR = buildEar(faceBase, -1);
const earL = buildEar(faceBase, 1);

// Nose from master_front.png (soft under-tip shadow + highlight dot, zero skin-tone ring)
const noseSkin = sampleRectSkin(master, 418, 443, [186, 187, 198]);
const nose = extractByLocalContrast(
  master,
  { x0: 425, x1: 436, y0: 189, y1: 198 },
  noseSkin,
  {
    distLo: 24,
    distHi: 58,
    lumCutoff: 255,
    ellipseFade: true,
    filterFn: (x, y, r, g, b, lum) => {
      // Keep bright nose specular dot or darker tip shadow under nostrils
      if (r > 196 && g > 175 && b > 170) return 1;
      if (lum < 145) return 1;
      return 0.35;
    },
  }
);

// Eyes (7 layers × 2)
const eyeR = buildKurohaEye(openExpr, closedExpr, -1);
const eyeL = buildKurohaEye(openExpr, closedExpr, 1);

// Mouths (6 layers)
const mouths = buildKurohaMouths(master, openExpr, closedExpr);

// Face-mounted & mood accessories (toggleable, default OFF)
const roundGlasses = buildKurohaGlasses(eyeR, eyeL);
const hairclips = buildKurohaHairclips();
const cheekBandage = buildKurohaBandage();
const headphones = buildKurohaHeadphones(faceCx);
const moodZzz = buildKurohaMoodZzz();
const foreheadGloom = buildForeheadGloom(faceBase, faceCx);

// Brows from openExpr
const browSkin = sampleRectSkin(openExpr, 392, 468, [142, 144, 157]);
const browR = extractByLocalContrast(
  openExpr,
  { x0: 390, x1: 424, y0: 146, y1: 157 },
  browSkin,
  { distLo: 28, distHi: 78, lumCutoff: 145, ellipseFade: true }
);
const browL = extractByLocalContrast(
  openExpr,
  { x0: 436, x1: 470, y0: 146, y1: 157 },
  browSkin,
  { distLo: 28, distHi: 78, lumCutoff: 145, ellipseFade: true }
);

// Layered multi-strand hair splits (seam-free)
const { backHairCore, hairBackR, hairBackL } = splitBackHairStrands(backHair, faceCx);
const { rightSide: hairSideRRaw, leftSide: hairSideLRaw } = splitLeftRight(sidesRaw, faceCx);
const { main: hairSideRMain, tip: hairSideRTip } = splitSideHairStrands(hairSideRRaw, -1);
const { main: hairSideLMain, tip: hairSideLTip } = splitSideHairStrands(hairSideLRaw, 1);
const { bangsMain, bangsCenter } = splitBangsStrands(bangs, faceCx);

const partsDir = path.join(TARGET_DIR, 'parts');
fs.mkdirSync(partsDir, { recursive: true });

const partsMeta = [];
let nextZ = 0;

function registerPart({
  id, name, nameZh, group, png, pivotPx, meshCols = 8, meshRows = 8,
  clipBy, opacity = 1, visible = true,
}) {
  let { minX, minY, maxX, maxY } = alphaBounds(png, 6) ?? { minX: 0, minY: 0, maxX: -1, maxY: -1 };
  if (maxX < minX || maxY < minY) {
    minX = Math.floor(W / 2) - 1;
    minY = Math.floor(H / 4) - 1;
    maxX = minX + 3;
    maxY = minY + 3;
  }
  const pad = 2;
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(W - 1, maxX + pad);
  const y1 = Math.min(H - 1, maxY + pad);
  const cw = Math.max(2, x1 - x0 + 1);
  const ch = Math.max(2, y1 - y0 + 1);
  const cropped = new PNG({ width: cw, height: ch });
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((y0 + y) * W + (x0 + x)) * 4;
      const di = (y * cw + x) * 4;
      cropped.data[di] = png.data[si];
      cropped.data[di + 1] = png.data[si + 1];
      cropped.data[di + 2] = png.data[si + 2];
      cropped.data[di + 3] = png.data[si + 3];
    }
  }
  fs.writeFileSync(path.join(partsDir, `${id}.png`), PNG.sync.write(cropped));
  const meta = {
    id,
    name,
    nameZh,
    group,
    zIndex: nextZ++,
    pivot: [Number(pivotPx[0].toFixed(2)), Number(pivotPx[1].toFixed(2))],
    meshCols,
    meshRows,
    src: `./characters/kuroha/parts/${id}.png`,
    bounds: { x: x0, y: y0, w: cw, h: ch },
    visible,
    opacity,
  };
  if (clipBy) meta.clipBy = clipBy;
  partsMeta.push(meta);
}

const writer = { registerPart };
try {
  writer.registerPart({ id: 'back_hair', name: 'Back Hair Core', nameZh: '后发主体', group: 'hair', png: backHairCore, pivotPx: [faceCx, 145], meshCols: 16, meshRows: 14 });
  writer.registerPart({ id: 'hair_back_R', name: 'Back Hair Right Strand', nameZh: '右后发束', group: 'hair', png: hairBackR, pivotPx: [faceCx - 28, 178], meshCols: 8, meshRows: 8 });
  writer.registerPart({ id: 'hair_back_L', name: 'Back Hair Left Strand', nameZh: '左后发束', group: 'hair', png: hairBackL, pivotPx: [faceCx + 28, 178], meshCols: 8, meshRows: 8 });
  writer.registerPart({ id: 'arm_R', name: 'Right Arm & Sleeve', nameZh: '右臂与长袖', group: 'body', png: armR, pivotPx: [354, 294], meshCols: 10, meshRows: 14 });
  writer.registerPart({ id: 'arm_L', name: 'Left Arm & Sleeve', nameZh: '左臂与长袖', group: 'body', png: armL, pivotPx: [504, 294], meshCols: 10, meshRows: 14 });
  writer.registerPart({ id: 'body_inner', name: 'Neck, Torso & Legs', nameZh: '颈部、内衬与腿部', group: 'body', png: bodyInner, pivotPx: [faceCx, 252], meshCols: 16, meshRows: 36 });
  writer.registerPart({ id: 'prop_dark_tights', name: 'Sheer Dark Tights', nameZh: '黑丝透肤袜', group: 'accessory', png: darkTights, pivotPx: [faceCx, 770], meshCols: 12, meshRows: 18, clipBy: 'body_inner', visible: false });
  writer.registerPart({ id: 'neck_shadow', name: 'Dynamic Chin Shadow', nameZh: '下颌颈影', group: 'body', png: neckShadow, pivotPx: [faceCx, chinY + 2], meshCols: 6, meshRows: 4, clipBy: 'body_inner' });
  writer.registerPart({ id: 'skirt_pleated', name: 'Pleated Skirt', nameZh: '百褶裙', group: 'body', png: skirtRaw, pivotPx: [430, 485], meshCols: 16, meshRows: 14 });
  writer.registerPart({ id: 'jacket_torso', name: 'Collared Shirt Torso', nameZh: '白衬衫衣身', group: 'body', png: jacketTorso, pivotPx: [faceCx, 355], meshCols: 14, meshRows: 12 });
  writer.registerPart({ id: 'pose_arms_folded', name: 'Folded Arms Pose', nameZh: '抱臂姿态', group: 'body', png: foldedArms, pivotPx: [faceCx, 355], meshCols: 14, meshRows: 16, visible: false });
  writer.registerPart({ id: 'collar_ribbon', name: 'Neck Ribbon', nameZh: '黑色领结', group: 'body', png: collarRibbon, pivotPx: [faceCx, 286], meshCols: 8, meshRows: 6 });
  writer.registerPart({ id: 'ear_R', name: 'Right Ear', nameZh: '右耳', group: 'head', png: earR, pivotPx: [380, 183], meshCols: 4, meshRows: 4 });
  writer.registerPart({ id: 'ear_L', name: 'Left Ear', nameZh: '左耳', group: 'head', png: earL, pivotPx: [481, 183], meshCols: 4, meshRows: 4 });
  writer.registerPart({ id: 'face_base', name: 'Face Base', nameZh: '面部底色', group: 'head', png: faceBase, pivotPx: [faceCx, 178], meshCols: 14, meshRows: 14 });
  writer.registerPart({ id: 'face_gloom_shadow', name: 'Forehead Gloom Shadow', nameZh: '额头阴郁阴影', group: 'face', png: foreheadGloom, pivotPx: [faceCx, 152], meshCols: 8, meshRows: 6, clipBy: 'face_base', includeInSanity: false });
  writer.registerPart({ id: 'nose', name: 'Nose', nameZh: '鼻子', group: 'face', png: nose, pivotPx: [430.5, 193], meshCols: 2, meshRows: 2 });

  // Right eye (viewer-left)
  writer.registerPart({ id: 'eye_R_sclera', name: 'Right Sclera', nameZh: '右眼白', group: 'face', png: eyeR.sclera, pivotPx: eyeR.center, meshCols: 8, meshRows: 4 });
  writer.registerPart({ id: 'eye_L_sclera', name: 'Left Sclera', nameZh: '左眼白', group: 'face', png: eyeL.sclera, pivotPx: eyeL.center, meshCols: 8, meshRows: 4 });
  writer.registerPart({ id: 'eye_R_iris', name: 'Right Iris', nameZh: '右虹膜', group: 'face', png: eyeR.iris, pivotPx: eyeR.center, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera' });
  writer.registerPart({ id: 'eye_L_iris', name: 'Left Iris', nameZh: '左虹膜', group: 'face', png: eyeL.iris, pivotPx: eyeL.center, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera' });
  writer.registerPart({ id: 'eye_R_highlight_sub', name: 'Right Secondary Highlight', nameZh: '右眼副高光', group: 'face', png: eyeR.hlSub, pivotPx: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera' });
  writer.registerPart({ id: 'eye_L_highlight_sub', name: 'Left Secondary Highlight', nameZh: '左眼副高光', group: 'face', png: eyeL.hlSub, pivotPx: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera' });
  writer.registerPart({ id: 'eye_R_highlight_main', name: 'Right Primary Highlight', nameZh: '右眼主高光', group: 'face', png: eyeR.hlMain, pivotPx: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera' });
  writer.registerPart({ id: 'eye_L_highlight_main', name: 'Left Primary Highlight', nameZh: '左眼主高光', group: 'face', png: eyeL.hlMain, pivotPx: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera' });
  writer.registerPart({ id: 'eye_R_lashes_lower', name: 'Right Lower Lashes', nameZh: '右下睫毛', group: 'face', png: eyeR.lashesLower, pivotPx: eyeR.center, meshCols: 6, meshRows: 2 });
  writer.registerPart({ id: 'eye_L_lashes_lower', name: 'Left Lower Lashes', nameZh: '左下睫毛', group: 'face', png: eyeL.lashesLower, pivotPx: eyeL.center, meshCols: 6, meshRows: 2 });
  writer.registerPart({ id: 'eye_R_lashes_upper', name: 'Right Upper Lashes', nameZh: '右上睫毛', group: 'face', png: eyeR.lashesUpper, pivotPx: eyeR.center, meshCols: 8, meshRows: 4 });
  writer.registerPart({ id: 'eye_L_lashes_upper', name: 'Left Upper Lashes', nameZh: '左上睫毛', group: 'face', png: eyeL.lashesUpper, pivotPx: eyeL.center, meshCols: 8, meshRows: 4 });
  writer.registerPart({ id: 'eye_R_starry', name: 'Right Starry Eye', nameZh: '右星星眼', group: 'face', png: eyeR.starry, pivotPx: [eyeR.center[0], 171.6], meshCols: 6, meshRows: 6, includeInSanity: false });
  writer.registerPart({ id: 'eye_L_starry', name: 'Left Starry Eye', nameZh: '左星星眼', group: 'face', png: eyeL.starry, pivotPx: [eyeL.center[0], 171.6], meshCols: 6, meshRows: 6, includeInSanity: false });
  writer.registerPart({ id: 'eye_R_crease', name: 'Right Eyelid Crease', nameZh: '右双眼皮线', group: 'face', png: eyeR.crease, pivotPx: eyeR.center, meshCols: 6, meshRows: 2 });
  writer.registerPart({ id: 'eye_L_crease', name: 'Left Eyelid Crease', nameZh: '左双眼皮线', group: 'face', png: eyeL.crease, pivotPx: eyeL.center, meshCols: 6, meshRows: 2 });
  writer.registerPart({ id: 'eye_R_closed', name: 'Right Closed Eyelid', nameZh: '右闭眼线', group: 'face', png: eyeR.closed, pivotPx: eyeR.center, meshCols: 8, meshRows: 4, includeInSanity: false });
  writer.registerPart({ id: 'eye_L_closed', name: 'Left Closed Eyelid', nameZh: '左闭眼线', group: 'face', png: eyeL.closed, pivotPx: eyeL.center, meshCols: 8, meshRows: 4, includeInSanity: false });

  // Mouth (6 layers)
  const mouthCenter = [faceCx, 212];
  writer.registerPart({ id: 'mouth_cavity', name: 'Mouth Cavity', nameZh: '口腔内壁', group: 'face', png: mouths.mouthCavity, pivotPx: mouthCenter, meshCols: 8, meshRows: 6, includeInSanity: false });
  writer.registerPart({ id: 'mouth_tongue', name: 'Mouth Tongue', nameZh: '舌头', group: 'face', png: mouths.mouthTongue, pivotPx: mouthCenter, meshCols: 6, meshRows: 4, clipBy: 'mouth_cavity', includeInSanity: false });
  writer.registerPart({ id: 'mouth_teeth', name: 'Upper Teeth', nameZh: '上排牙齿', group: 'face', png: mouths.mouthTeeth, pivotPx: mouthCenter, meshCols: 6, meshRows: 2, clipBy: 'mouth_cavity', includeInSanity: false });
  writer.registerPart({ id: 'mouth_lip_open', name: 'Open Lips', nameZh: '张嘴唇线', group: 'face', png: mouths.mouthLipOpen, pivotPx: mouthCenter, meshCols: 8, meshRows: 6, includeInSanity: false });
  writer.registerPart({ id: 'mouth_pout', name: 'O/U Pout Mouth', nameZh: '嘟嘴唇形', group: 'face', png: mouths.mouthPout, pivotPx: mouthCenter, meshCols: 8, meshRows: 6, includeInSanity: false });
  writer.registerPart({ id: 'mouth_closed', name: 'Closed Mouth', nameZh: '闭嘴唇线', group: 'face', png: mouths.mouthClosed, pivotPx: mouthCenter, meshCols: 8, meshRows: 4 });
  writer.registerPart({
    id: 'prop_cheek_bandage',
    name: 'Cheek Bandage',
    nameZh: '创可贴',
    group: 'accessory',
    png: cheekBandage,
    pivotPx: [396.5, 194.5],
    meshCols: 4,
    meshRows: 4,
    visible: false,
  });

  // Brows (alpha ~68% over bangs handled by renderer)
  writer.registerPart({ id: 'brow_R', name: 'Right Eyebrow', nameZh: '右眉毛', group: 'face', png: browR, pivotPx: [408, 151], meshCols: 8, meshRows: 2 });
  writer.registerPart({ id: 'brow_L', name: 'Left Eyebrow', nameZh: '左眉毛', group: 'face', png: browL, pivotPx: [452, 151], meshCols: 8, meshRows: 2 });

  // Framing & layered front hair
  writer.registerPart({ id: 'hair_side_R', name: 'Right Side Hair', nameZh: '右侧发', group: 'hair', png: hairSideRMain, pivotPx: [386, 108], meshCols: 10, meshRows: 14 });
  writer.registerPart({ id: 'hair_side_R_tip', name: 'Right Side Hair Tip', nameZh: '右侧发尾', group: 'hair', png: hairSideRTip, pivotPx: [382, 188], meshCols: 6, meshRows: 8 });
  writer.registerPart({ id: 'hair_side_L', name: 'Left Side Hair', nameZh: '左侧发', group: 'hair', png: hairSideLMain, pivotPx: [474, 108], meshCols: 10, meshRows: 14 });
  writer.registerPart({ id: 'hair_side_L_tip', name: 'Left Side Hair Tip', nameZh: '左侧发尾', group: 'hair', png: hairSideLTip, pivotPx: [480, 188], meshCols: 6, meshRows: 8 });
  writer.registerPart({ id: 'hair_bangs', name: 'Front Bangs', nameZh: '前刘海', group: 'hair', png: bangsMain, pivotPx: [faceCx, 94], meshCols: 14, meshRows: 12 });
  writer.registerPart({ id: 'hair_bangs_center', name: 'Center Bangs Lock', nameZh: '刘海中束', group: 'hair', png: bangsCenter, pivotPx: [faceCx - 2, 114], meshCols: 6, meshRows: 8 });
  writer.registerPart({
    id: 'prop_hairclips',
    name: 'Silver Hairclips',
    nameZh: '银色发夹',
    group: 'accessory',
    png: hairclips,
    pivotPx: [401, 136],
    meshCols: 4,
    meshRows: 4,
    visible: false,
  });
  writer.registerPart({
    id: 'prop_round_glasses',
    name: 'Thin Round Glasses',
    nameZh: '细框圆眼镜',
    group: 'accessory',
    png: roundGlasses,
    pivotPx: [faceCx, 174.5],
    meshCols: 10,
    meshRows: 6,
    visible: false,
  });
  writer.registerPart({
    id: 'prop_headphones',
    name: 'Studio Headphones',
    nameZh: '黑色头戴耳机',
    group: 'accessory',
    png: headphones,
    pivotPx: [faceCx, 128],
    meshCols: 12,
    meshRows: 8,
    visible: false,
  });
  writer.registerPart({
    id: 'prop_mood_zzz',
    name: 'Sleepy Zzz',
    nameZh: '困倦 Zzz',
    group: 'accessory',
    png: moodZzz,
    pivotPx: [524, 122],
    meshCols: 4,
    meshRows: 4,
    visible: false,
  });

  // 256x256 portrait avatar centered on head
  const avSize = 256;
  const av = new PNG({ width: avSize, height: avSize });
  const avX0 = Math.round(faceCx - 110);
  const avY0 = 70;
  const avSpan = 220;
  for (let y = 0; y < avSize; y++) {
    const sy = clamp(Math.floor(avY0 + (y / avSize) * avSpan), 0, H - 1);
    for (let x = 0; x < avSize; x++) {
      const sx = clamp(Math.floor(avX0 + (x / avSize) * avSpan), 0, W - 1);
      const si = (sy * W + sx) * 4;
      const di = (y * avSize + x) * 4;
      av.data[di] = master.data[si];
      av.data[di + 1] = master.data[si + 1];
      av.data[di + 2] = master.data[si + 2];
      av.data[di + 3] = master.data[si + 3];
    }
  }
  fs.writeFileSync(path.join(TARGET_DIR, 'avatar.png'), PNG.sync.write(av));

  const sortedParts = [...partsMeta].sort((a, b) => a.zIndex - b.zIndex);
  const rig = {
    schema: 2,
    modelName: 'Kuroha · NB3 Painterly Live2D',
    version: '1.0.0-nb3-painterly',
    headPivot: [faceCx, chinY - 8],
    neckPivot: [faceCx, chinY + 18],
    eyeLCenter: [Number(eyeL.center[0].toFixed(1)), Number(eyeL.center[1].toFixed(1))],
    eyeRCenter: [Number(eyeR.center[0].toFixed(1)), Number(eyeR.center[1].toFixed(1))],
    mouthCenter,
    canvasWidth: W,
    canvasHeight: H,
    parts: sortedParts,
  };
  fs.writeFileSync(path.join(TARGET_DIR, 'rig.json'), JSON.stringify(rig, null, 2));

  // Render properly stencil-clipped neutral rig composite & 4-way facial QA
  const neutralComp = createEmpty(W, H);
  compositeOver(neutralComp, backHairCore);
  compositeOver(neutralComp, hairBackR);
  compositeOver(neutralComp, hairBackL);
  compositeOver(neutralComp, armR);
  compositeOver(neutralComp, armL);
  compositeOver(neutralComp, bodyInner);
  compositeOver(neutralComp, neckShadow, 1, bodyInner);
  compositeOver(neutralComp, skirtRaw);
  compositeOver(neutralComp, jacketTorso);
  compositeOver(neutralComp, collarRibbon);
  compositeOver(neutralComp, earR);
  compositeOver(neutralComp, earL);
  compositeOver(neutralComp, faceBase);
  compositeOver(neutralComp, nose);
  compositeOver(neutralComp, eyeR.sclera);
  compositeOver(neutralComp, eyeL.sclera);
  compositeOver(neutralComp, eyeR.iris, 1, eyeR.sclera);
  compositeOver(neutralComp, eyeL.iris, 1, eyeL.sclera);
  compositeOver(neutralComp, eyeR.hlSub, 1, eyeR.sclera);
  compositeOver(neutralComp, eyeL.hlSub, 1, eyeL.sclera);
  compositeOver(neutralComp, eyeR.hlMain, 1, eyeR.sclera);
  compositeOver(neutralComp, eyeL.hlMain, 1, eyeL.sclera);
  compositeOver(neutralComp, eyeR.lashesLower);
  compositeOver(neutralComp, eyeL.lashesLower);
  compositeOver(neutralComp, eyeR.lashesUpper);
  compositeOver(neutralComp, eyeL.lashesUpper);
  compositeOver(neutralComp, eyeR.crease);
  compositeOver(neutralComp, eyeL.crease);
  compositeOver(neutralComp, mouths.mouthClosed);
  compositeOver(neutralComp, browR);
  compositeOver(neutralComp, browL);
  compositeOver(neutralComp, hairSideRMain);
  compositeOver(neutralComp, hairSideRTip);
  compositeOver(neutralComp, hairSideLMain);
  compositeOver(neutralComp, hairSideLTip);
  compositeOver(neutralComp, bangsMain);
  compositeOver(neutralComp, bangsCenter);

  // Side-by-side full body comparison (master vs composited neutral rig)
  const compare = new PNG({ width: W * 2, height: H });
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const si = (y * W + x) * 4;
      for (const [colOffset, src] of [[0, master], [W, neutralComp]]) {
        const di = (y * W * 2 + colOffset + x) * 4;
        const a = src.data[si + 3] / 255;
        compare.data[di] = Math.round(src.data[si] * a + 235 * (1 - a));
        compare.data[di + 1] = Math.round(src.data[si + 1] * a + 235 * (1 - a));
        compare.data[di + 2] = Math.round(src.data[si + 2] * a + 235 * (1 - a));
        compare.data[di + 3] = 255;
      }
    }
  }
  fs.writeFileSync(path.join(SRC_DIR, '_compare_master_vs_rig.png'), PNG.sync.write(compare));

  // 4-way facial closeup QA: Neutral / Closed / Open A / Pout O
  const fx = 365, fy = 125, fw = 132, fh = 120, sc = 3;
  const closedComp = createEmpty(W, H);
  compositeOver(closedComp, faceBase);
  compositeOver(closedComp, nose);
  compositeOver(closedComp, eyeR.closed);
  compositeOver(closedComp, eyeL.closed);
  compositeOver(closedComp, mouths.mouthClosed);
  compositeOver(closedComp, browR);
  compositeOver(closedComp, browL);

  const openComp = createEmpty(W, H);
  compositeOver(openComp, faceBase);
  compositeOver(openComp, nose);
  compositeOver(openComp, eyeR.sclera);
  compositeOver(openComp, eyeL.sclera);
  compositeOver(openComp, eyeR.iris, 1, eyeR.sclera);
  compositeOver(openComp, eyeL.iris, 1, eyeL.sclera);
  compositeOver(openComp, eyeR.hlMain, 1, eyeR.sclera);
  compositeOver(openComp, eyeL.hlMain, 1, eyeL.sclera);
  compositeOver(openComp, eyeR.lashesLower);
  compositeOver(openComp, eyeL.lashesLower);
  compositeOver(openComp, eyeR.lashesUpper);
  compositeOver(openComp, eyeL.lashesUpper);
  compositeOver(openComp, eyeR.starry, 0.95);
  compositeOver(openComp, eyeL.starry, 0.95);
  compositeOver(openComp, eyeR.crease);
  compositeOver(openComp, eyeL.crease);
  compositeOver(openComp, mouths.mouthCavity);
  compositeOver(openComp, mouths.mouthTongue, 1, mouths.mouthCavity);
  compositeOver(openComp, mouths.mouthTeeth, 1, mouths.mouthCavity);
  compositeOver(openComp, mouths.mouthLipOpen);
  compositeOver(openComp, browR);
  compositeOver(openComp, browL);

  const poutComp = createEmpty(W, H);
  compositeOver(poutComp, faceBase);
  compositeOver(poutComp, nose);
  compositeOver(poutComp, eyeR.closed);
  compositeOver(poutComp, eyeL.closed);
  compositeOver(poutComp, mouths.mouthPout);
  compositeOver(poutComp, browR);
  compositeOver(poutComp, browL);

  const qa = new PNG({ width: fw * sc * 4, height: fh * sc });
  blitPanel(qa, cropPanel(neutralComp, fx, fy, fw, fh, sc), 0, 0);
  blitPanel(qa, cropPanel(closedComp, fx, fy, fw, fh, sc), fw * sc, 0);
  blitPanel(qa, cropPanel(openComp, fx, fy, fw, fh, sc), fw * sc * 2, 0);
  blitPanel(qa, cropPanel(poutComp, fx, fy, fw, fh, sc), fw * sc * 3, 0);
  fs.writeFileSync(path.join(SRC_DIR, '_face_closeup_qa.png'), PNG.sync.write(qa));

  // 2-way glasses QA: Neutral without glasses vs Neutral with thin round glasses
  const glassesComp = createEmpty(W, H);
  compositeOver(glassesComp, neutralComp);
  compositeOver(glassesComp, roundGlasses);
  const glassesQa = new PNG({ width: fw * sc * 2, height: fh * sc });
  blitPanel(glassesQa, cropPanel(neutralComp, fx, fy, fw, fh, sc), 0, 0);
  blitPanel(glassesQa, cropPanel(glassesComp, fx, fy, fw, fh, sc), fw * sc, 0);
  fs.writeFileSync(path.join(SRC_DIR, '_glasses_qa.png'), PNG.sync.write(glassesQa));

  // 4-way accessories & gloom QA (expanded crop x=340..560, y=62..245)
  const gx = 340, gy = 62, gw = 220, gh = 184, gsc = 2;
  const faceAccComp = createEmpty(W, H);
  compositeOver(faceAccComp, neutralComp);
  compositeOver(faceAccComp, cheekBandage);
  compositeOver(faceAccComp, hairclips);
  compositeOver(faceAccComp, roundGlasses);

  const headAccComp = createEmpty(W, H);
  compositeOver(headAccComp, neutralComp);
  compositeOver(headAccComp, headphones);
  compositeOver(headAccComp, moodZzz);

  const gloomComp = createEmpty(W, H);
  compositeOver(gloomComp, backHairCore);
  compositeOver(gloomComp, hairBackR);
  compositeOver(gloomComp, hairBackL);
  compositeOver(gloomComp, armR);
  compositeOver(gloomComp, armL);
  compositeOver(gloomComp, bodyInner);
  compositeOver(gloomComp, skirtRaw);
  compositeOver(gloomComp, jacketTorso);
  compositeOver(gloomComp, collarRibbon);
  compositeOver(gloomComp, earR);
  compositeOver(gloomComp, earL);
  compositeOver(gloomComp, faceBase);
  compositeOver(gloomComp, foreheadGloom, 0.72, faceBase);
  compositeOver(gloomComp, nose);
  compositeOver(gloomComp, eyeR.sclera);
  compositeOver(gloomComp, eyeL.sclera);
  compositeOver(gloomComp, eyeR.iris, 1, eyeR.sclera);
  compositeOver(gloomComp, eyeL.iris, 1, eyeL.sclera);
  compositeOver(gloomComp, eyeR.lashesLower);
  compositeOver(gloomComp, eyeL.lashesLower);
  compositeOver(gloomComp, eyeR.lashesUpper);
  compositeOver(gloomComp, eyeL.lashesUpper);
  compositeOver(gloomComp, eyeR.crease);
  compositeOver(gloomComp, eyeL.crease);
  compositeOver(gloomComp, mouths.mouthClosed);
  compositeOver(gloomComp, browR);
  compositeOver(gloomComp, browL);
  compositeOver(gloomComp, hairSideRMain);
  compositeOver(gloomComp, hairSideRTip);
  compositeOver(gloomComp, hairSideLMain);
  compositeOver(gloomComp, hairSideLTip);
  compositeOver(gloomComp, bangsMain);
  compositeOver(gloomComp, bangsCenter);

  const accQa = new PNG({ width: gw * gsc * 4, height: gh * gsc });
  blitPanel(accQa, cropPanel(neutralComp, gx, gy, gw, gh, gsc), 0, 0);
  blitPanel(accQa, cropPanel(faceAccComp, gx, gy, gw, gh, gsc), gw * gsc, 0);
  blitPanel(accQa, cropPanel(headAccComp, gx, gy, gw, gh, gsc), gw * gsc * 2, 0);
  blitPanel(accQa, cropPanel(gloomComp, gx, gy, gw, gh, gsc), gw * gsc * 3, 0);
  fs.writeFileSync(path.join(SRC_DIR, '_accessories_gloom_qa.png'), PNG.sync.write(accQa));

  // 3-panel pose & tights full-body QA: Default / Folded Arms / Folded Arms + Sheer Dark Tights
  const buildFoldedComp = (withTights) => {
    const c = createEmpty(W, H);
    compositeOver(c, backHairCore);
    compositeOver(c, hairBackR);
    compositeOver(c, hairBackL);
    compositeOver(c, bodyInner);
    if (withTights) compositeOver(c, darkTights, 1, bodyInner);
    compositeOver(c, neckShadow, 1, bodyInner);
    compositeOver(c, skirtRaw);
    compositeOver(c, jacketTorso);
    compositeOver(c, foldedArms);
    compositeOver(c, collarRibbon);
    compositeOver(c, earR);
    compositeOver(c, earL);
    compositeOver(c, faceBase);
    compositeOver(c, nose);
    compositeOver(c, eyeR.sclera);
    compositeOver(c, eyeL.sclera);
    compositeOver(c, eyeR.iris, 1, eyeR.sclera);
    compositeOver(c, eyeL.iris, 1, eyeL.sclera);
    compositeOver(c, eyeR.hlSub, 1, eyeR.sclera);
    compositeOver(c, eyeL.hlSub, 1, eyeL.sclera);
    compositeOver(c, eyeR.hlMain, 1, eyeR.sclera);
    compositeOver(c, eyeL.hlMain, 1, eyeL.sclera);
    compositeOver(c, eyeR.lashesLower);
    compositeOver(c, eyeL.lashesLower);
    compositeOver(c, eyeR.lashesUpper);
    compositeOver(c, eyeL.lashesUpper);
    compositeOver(c, eyeR.crease);
    compositeOver(c, eyeL.crease);
    compositeOver(c, mouths.mouthClosed);
    compositeOver(c, browR);
    compositeOver(c, browL);
    compositeOver(c, hairSideRMain);
    compositeOver(c, hairSideRTip);
    compositeOver(c, hairSideLMain);
    compositeOver(c, hairSideLTip);
    compositeOver(c, bangsMain);
    compositeOver(c, bangsCenter);
    return c;
  };
  const foldedComp = buildFoldedComp(false);
  const foldedTightsComp = buildFoldedComp(true);
  const px0 = 220, py0 = 55, pw = 424, ph = 1075, psc = 1;
  const poseTightsQa = new PNG({ width: pw * 3, height: ph });
  blitPanel(poseTightsQa, cropPanel(neutralComp, px0, py0, pw, ph, psc, [24, 26, 32]), 0, 0);
  blitPanel(poseTightsQa, cropPanel(foldedComp, px0, py0, pw, ph, psc, [24, 26, 32]), pw, 0);
  blitPanel(poseTightsQa, cropPanel(foldedTightsComp, px0, py0, pw, ph, psc, [24, 26, 32]), pw * 2, 0);
  fs.writeFileSync(path.join(SRC_DIR, '_pose_tights_qa.png'), PNG.sync.write(poseTightsQa));

  console.log(`Generated ${rig.parts.length} parts -> ${TARGET_DIR}`);
  console.log(`headPivot=${JSON.stringify(rig.headPivot)} neckPivot=${JSON.stringify(rig.neckPivot)} eyeR=${JSON.stringify(rig.eyeRCenter)} eyeL=${JSON.stringify(rig.eyeLCenter)} mouth=${JSON.stringify(rig.mouthCenter)}`);
} catch (err) {
  throw err;
}
