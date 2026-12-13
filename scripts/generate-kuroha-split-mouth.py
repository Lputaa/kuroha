"""Generate Option A painterly gouache split-lip mouth PNGs for Kuroha and update rig.json."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

STUDIO_ROOT = Path(__file__).resolve().parent.parent
PARTS_DIR = STUDIO_ROOT / "public" / "characters" / "kuroha" / "parts"
RIG_PATH = STUDIO_ROOT / "public" / "characters" / "kuroha" / "rig.json"


def _painterly_grain(h: int, w: int, seed: int, horiz_bias: float = 0.65) -> np.ndarray:
    """Zero-mean multi-octave directional painterly brushstroke texture matching Kuroha's gouache style."""
    rng = np.random.default_rng(seed)

    def _octave(gh: int, gw: int, blur_x: float, blur_y: float) -> np.ndarray:
        raw = rng.normal(0.0, 1.0, size=(max(2, gh), max(2, gw)))
        u8 = np.clip((raw * 0.18 + 0.5) * 255.0, 0, 255).astype(np.uint8)
        im = Image.fromarray(u8, mode="L").resize((w, h), Image.Resampling.BICUBIC)
        if blur_x > 0.2 or blur_y > 0.2:
            if blur_x > blur_y * 1.3:
                sh = max(2, int(round(h * blur_x / max(0.5, blur_y))))
                im = (
                    im.resize((w, sh), Image.Resampling.BILINEAR)
                    .filter(ImageFilter.GaussianBlur(radius=blur_x))
                    .resize((w, h), Image.Resampling.BICUBIC)
                )
            else:
                im = im.filter(ImageFilter.GaussianBlur(radius=blur_y))
        arr = np.array(im, dtype=np.float32) / 255.0 - 0.5
        std = float(arr.std())
        return arr / max(1e-4, std)

    coarse = _octave(max(3, h // 26), max(4, w // 36), 4.8 * (0.65 + horiz_bias), 2.4)
    medium = _octave(max(5, h // 13), max(6, w // 18), 2.8 * (0.55 + horiz_bias), 1.5)
    fine = _octave(max(7, h // 7), max(8, w // 10), 1.6, 1.0)
    comb = coarse * 0.54 + medium * 0.32 + fine * 0.14
    mx = max(1e-4, float(np.percentile(np.abs(comb), 97)))
    return np.clip(comb / mx, -1.25, 1.25)


def _edge_wobble_1d(n: int, seed: int, amp: float = 1.0) -> np.ndarray:
    """Smooth organic hand-painted contour displacement across horizontal U."""
    rng = np.random.default_rng(seed)
    coarse = rng.normal(0.0, 1.0, size=14)
    med = rng.normal(0.0, 0.55, size=28)
    x = np.linspace(0.0, 1.0, n)
    w = np.interp(x, np.linspace(0.0, 1.0, len(coarse)), coarse) + np.interp(
        x, np.linspace(0.0, 1.0, len(med)), med
    )
    w -= w.mean()
    w *= amp / max(1e-4, float(np.abs(w).max()))
    return w.astype(np.float32)


def _generate_cavity(out_size: tuple[int, int] = (240, 140), seed: int = 1101) -> Image.Image:
    w, h = out_size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    v = yy / max(1, h - 1)
    s = (xx / max(1, w - 1) - 0.5) * 2.0
    grain = _painterly_grain(h, w, seed, horiz_bias=0.7)

    top_cast = np.clip((1.0 - v) * 0.78 + np.clip(s * s, 0.0, 1.0) * 0.28 + grain * 0.09, 0.0, 1.0)
    deep_col = np.array([61.0, 27.0, 26.0], dtype=np.float32)
    warm_col = np.array([136.0, 68.0, 62.0], dtype=np.float32)
    rgb = warm_col * (1.0 - top_cast[..., None]) + deep_col * top_cast[..., None]
    rgb += grain[..., None] * np.array([10.0, 6.0, 5.0], dtype=np.float32)

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    rgba[..., 3] = 255
    return Image.fromarray(rgba, mode="RGBA")


def _generate_tongue(out_size: tuple[int, int] = (220, 130), seed: int = 1102) -> Image.Image:
    w, h = out_size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / max(1, w - 1)
    v = yy / max(1, h - 1)
    s = (u - 0.5) * 2.0
    grain = _painterly_grain(h, w, seed, horiz_bias=0.6)
    wob = _edge_wobble_1d(w, seed + 1, amp=0.014)

    cx_w = 0.84 - 0.22 * np.power(np.maximum(0.0, v - 0.45) / 0.55, 1.55)
    back_c = 0.14 + 0.05 * np.exp(-((s / 0.20) ** 2)) - 0.04 * (s * s) + wob[None, :]
    tip_c = 0.94 - 0.32 * np.power(np.abs(s) / np.maximum(0.25, cx_w), 2.0) + wob[None, :] * 0.7

    alpha = (
        np.clip((cx_w - np.abs(s) + 0.05) / 0.06, 0.0, 1.0)
        * np.clip((v - back_c + 0.04) / 0.055, 0.0, 1.0)
        * np.clip((tip_c - v + 0.04) / 0.055, 0.0, 1.0)
    )

    depth = np.clip(1.0 - (v - 0.12) / 0.80, 0.0, 1.0)
    crease = np.exp(-((s / 0.10) ** 2)) * np.clip(1.0 - np.abs(v - 0.34) / 0.34, 0.0, 1.0)
    dab_light = np.clip(
        np.exp(-(((s + 0.19) / 0.17) ** 2 + ((v - 0.46) / 0.13) ** 2)) * (0.75 + 0.35 * grain)
        + np.exp(-(((s - 0.16) / 0.16) ** 2 + ((v - 0.48) / 0.12) ** 2)) * (0.65 + 0.30 * grain),
        0.0,
        1.0,
    )

    base = np.array([199.0, 114.0, 104.0], dtype=np.float32)
    back = np.array([148.0, 74.0, 68.0], dtype=np.float32)
    tip = np.array([218.0, 142.0, 132.0], dtype=np.float32)
    col = base * (1.0 - depth[..., None] * 0.65) + back * (depth[..., None] * 0.65)
    col = col * (1.0 - (1.0 - depth[..., None]) * 0.38) + tip * ((1.0 - depth[..., None]) * 0.38)
    col -= crease[..., None] * np.array([24.0, 20.0, 18.0], dtype=np.float32)
    col += dab_light[..., None] * np.array([24.0, 18.0, 16.0], dtype=np.float32)
    col += grain[..., None] * np.array([13.0, 9.0, 8.0], dtype=np.float32)

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(col, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA").filter(ImageFilter.GaussianBlur(radius=1.2))


def _generate_upper_teeth(
    fang_drop: float = 0.14,
    out_size: tuple[int, int] = (280, 60),
    seed: int = 1103,
) -> Image.Image:
    """Slim muted cream-taupe upper teeth arch with dainty subtle upper fangs."""
    w, h = out_size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / max(1, w - 1)
    v = yy / max(1, h - 1)
    s = (u - 0.5) * 2.0
    grain = _painterly_grain(h, w, seed, horiz_bias=0.75)
    wob = _edge_wobble_1d(w, seed + 5, amp=0.018)

    arch = 0.62 - 0.24 * (s * s) + wob[None, :]
    if fang_drop > 0.001:
        arch = arch + fang_drop * np.exp(-(((np.abs(s) - 0.40) / 0.068) ** 2))
    inside_v = np.clip((arch - v + 0.05) / 0.085, 0.0, 1.0)
    inside_x = 1.0 - np.clip((np.abs(s) - 0.86) / 0.12, 0.0, 1.0)
    alpha = inside_v * inside_x

    top_shadow = np.exp(-((v / 0.30) ** 2))
    side_shade = np.clip((np.abs(s) - 0.34) / 0.58, 0.0, 1.0)
    ivory = np.array([232.0, 217.0, 209.0], dtype=np.float32)
    shade = np.array([183.0, 156.0, 150.0], dtype=np.float32)
    outline = np.array([124.0, 82.0, 78.0], dtype=np.float32)

    mix = np.clip(top_shadow * 0.52 + side_shade * 0.52 + grain * 0.08, 0.0, 1.0)
    col = ivory * (1.0 - mix[..., None]) + shade * mix[..., None]
    col += grain[..., None] * np.array([8.0, 7.0, 6.0], dtype=np.float32)

    edge_dist = np.abs(arch - v)
    edge_mask = np.clip(1.0 - edge_dist / 0.14, 0.0, 1.0) * 0.46
    col = col * (1.0 - edge_mask[..., None]) + outline * edge_mask[..., None]

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(col, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA").filter(ImageFilter.GaussianBlur(radius=2.1))


def _generate_lower_teeth(out_size: tuple[int, int] = (280, 48), seed: int = 1104) -> Image.Image:
    """Delicate slim natural lower teeth arch without fangs."""
    w, h = out_size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / max(1, w - 1)
    v = yy / max(1, h - 1)
    s = (u - 0.5) * 2.0
    grain = _painterly_grain(h, w, seed, horiz_bias=0.75)
    wob = _edge_wobble_1d(w, seed + 3, amp=0.018)

    top_edge = 0.36 + 0.24 * (s * s) + wob[None, :]
    inside_v = np.clip((v - top_edge + 0.05) / 0.09, 0.0, 1.0)
    inside_x = 1.0 - np.clip((np.abs(s) - 0.80) / 0.14, 0.0, 1.0)
    alpha = inside_v * inside_x * 0.90

    side_shade = np.clip((np.abs(s) - 0.28) / 0.62, 0.0, 1.0)
    bot_shade = np.clip((v - 0.60) / 0.38, 0.0, 1.0)
    ivory = np.array([218.0, 200.0, 193.0], dtype=np.float32)
    shade = np.array([170.0, 144.0, 138.0], dtype=np.float32)
    outline = np.array([130.0, 88.0, 84.0], dtype=np.float32)

    mix = np.clip(side_shade * 0.55 + bot_shade * 0.45 + grain * 0.08, 0.0, 1.0)
    col = ivory * (1.0 - mix[..., None]) + shade * mix[..., None]
    edge_mask = np.clip(1.0 - np.abs(v - top_edge) / 0.10, 0.0, 1.0) * 0.52
    col = col * (1.0 - edge_mask[..., None]) + outline * edge_mask[..., None]

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(col, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA").filter(ImageFilter.GaussianBlur(radius=1.5))


def _generate_skin_cover(
    face_img: Image.Image,
    face_bounds: dict[str, int],
    cover_bounds: dict[str, int],
    side: str,
    out_size: tuple[int, int] = (340, 100),
) -> Image.Image:
    """Sample face_base skin seamlessly and feather outer margins so opening never shows seams."""
    x0 = cover_bounds["x"] - face_bounds["x"]
    y0 = cover_bounds["y"] - face_bounds["y"]
    x1 = x0 + cover_bounds["w"]
    y1 = y0 + cover_bounds["h"]
    patch = face_img.crop((x0, y0, x1, y1)).resize(out_size, Image.Resampling.BICUBIC)
    patch = patch.filter(ImageFilter.GaussianBlur(radius=3.5))
    arr = np.array(patch, dtype=np.float32)

    w, h = out_size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / max(1, w - 1)
    v = yy / max(1, h - 1)
    s = np.abs(u - 0.5) * 2.0

    if side == "upper":
        v_fade = np.where(v >= 0.42, 1.0, 0.5 - 0.5 * np.cos(np.pi * np.clip(v / 0.42, 0.0, 1.0)))
    else:
        v_fade = np.where(
            v <= 0.58,
            1.0,
            0.5 - 0.5 * np.cos(np.pi * np.clip((1.0 - v) / 0.42, 0.0, 1.0)),
        )
    s_fade = np.where(
        s <= 0.72,
        1.0,
        0.5 - 0.5 * np.cos(np.pi * np.clip((1.0 - s) / 0.28, 0.0, 1.0)),
    )

    arr[..., 3] = np.clip(v_fade * s_fade * 255.0, 0, 255)
    return Image.fromarray(arr.astype(np.uint8), mode="RGBA")


def _generate_upper_lip(out_size: tuple[int, int] = (280, 68), seed: int = 1105) -> Image.Image:
    """Soft gouache/oil warm-umber upper lip stroke centered at v=0.5 + muted painterly Cupid's bow blush."""
    w, h = out_size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / max(1, w - 1)
    v = yy / max(1, h - 1)
    s = (u - 0.5) / 0.45833
    grain = _painterly_grain(h, w, seed, horiz_bias=0.85)
    wob = _edge_wobble_1d(w, seed + 7, amp=0.032)

    in_span = np.clip(1.0 - (np.abs(s) - 0.92) / 0.10, 0.0, 1.0)
    half_thick = (0.072 + 0.026 * np.exp(-((s / 0.28) ** 2))) * (1.0 - 0.24 * np.clip(s * s, 0.0, 1.0))
    half_thick *= 1.0 + 0.24 * grain
    dist = np.abs(v - (0.5 + wob[None, :]))
    line_alpha = (
        0.84
        * np.clip((half_thick - dist + 0.048) / 0.072, 0.0, 1.0)
        * np.clip(0.80 + 0.24 * grain, 0.45, 1.0)
        * in_span
    )
    corner_dab = 0.58 * np.exp(-(((np.abs(s) - 0.94) / 0.065) ** 2 + ((v - 0.5) / 0.115) ** 2))

    bow_blush = (
        0.34
        * np.exp(-((s / 0.54) ** 2))
        * np.exp(-(((v - 0.33) / 0.16) ** 2))
        * np.clip(0.72 + 0.32 * grain, 0.35, 1.0)
        * in_span
    )

    line_col = np.array([86.0, 44.0, 41.0], dtype=np.float32)
    blush_col = np.array([190.0, 122.0, 112.0], dtype=np.float32)
    col = line_col + grain[..., None] * np.array([16.0, 10.0, 9.0], dtype=np.float32)

    rgb = np.zeros((h, w, 3), dtype=np.float32)
    a = np.zeros((h, w), dtype=np.float32)
    for src_rgb, src_a in (
        (blush_col, bow_blush),
        (col, np.maximum(line_alpha, corner_dab)),
    ):
        sa = np.clip(src_a, 0.0, 1.0)
        oa = sa + a * (1.0 - sa)
        rgb = (src_rgb * sa[..., None] + rgb * (a * (1.0 - sa))[..., None]) / np.maximum(oa, 1e-5)[..., None]
        a = oa

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(a * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA").filter(ImageFilter.GaussianBlur(radius=1.9))


def _generate_lower_lip(out_size: tuple[int, int] = (280, 100), seed: int = 1106) -> Image.Image:
    """Textured gouache dusty terracotta-coral lower lip (anchored at v=0.22) + painted gloss dabs."""
    w, h = out_size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / max(1, w - 1)
    v = yy / max(1, h - 1)
    s = (u - 0.5) / 0.45833
    s2 = s * s
    grain = _painterly_grain(h, w, seed, horiz_bias=0.8)
    wob = _edge_wobble_1d(w, seed + 11, amp=0.028)

    in_span = np.clip(1.0 - (np.abs(s) - 0.88) / 0.12, 0.0, 1.0)
    thin_line = (
        0.34
        * np.clip((0.050 - np.abs(v - (0.22 + wob[None, :]))) / 0.048, 0.0, 1.0)
        * np.clip(1.0 - s2 * 0.55, 0.0, 1.0)
        * in_span
    )

    lip_w = 0.80
    lip_outer = 0.22 + 0.40 * np.power(np.clip(1.0 - (s / lip_w) ** 2, 0.0, 1.0), 0.70) + wob[None, :] * 1.8
    inside_top = np.clip((v - 0.19) / 0.075, 0.0, 1.0)
    inside_bot = np.clip((lip_outer - v + 0.13) / 0.21, 0.0, 1.0)
    tint_tex = np.clip(0.76 + 0.30 * grain, 0.40, 1.0)
    lip_tint = 0.80 * inside_top * inside_bot * np.exp(-((s / 0.68) ** 2)) * tint_tex

    g1 = 0.90 * np.exp(-(((s + 0.15) / 0.16) ** 2 + ((v - 0.38) / 0.085) ** 2))
    g2 = np.exp(-(((s - 0.19) / 0.14) ** 2 + ((v - 0.39) / 0.080) ** 2))
    gloss = 0.72 * (g1 + g2) * np.clip(0.66 + 0.42 * grain, 0.30, 1.0)

    chin_shadow = (
        0.34
        * np.exp(-((s / 0.46) ** 2))
        * np.exp(-(((v - 0.75) / 0.15) ** 2))
        * np.clip(0.74 + 0.32 * grain, 0.35, 1.0)
    )

    rgb = np.zeros((h, w, 3), dtype=np.float32)
    a = np.zeros((h, w), dtype=np.float32)

    def _over(src_rgb: np.ndarray, src_a: np.ndarray) -> None:
        nonlocal rgb, a
        sa = np.clip(src_a, 0.0, 1.0)
        oa = sa + a * (1.0 - sa)
        rgb = (src_rgb * sa[..., None] + rgb * (a * (1.0 - sa))[..., None]) / np.maximum(oa, 1e-5)[..., None]
        a = oa

    base_col = np.array([186.0, 110.0, 100.0], dtype=np.float32) + grain[..., None] * np.array(
        [18.0, 12.0, 10.0], dtype=np.float32
    )
    _over(np.array([164.0, 112.0, 100.0], dtype=np.float32), chin_shadow)
    _over(base_col, lip_tint)
    _over(np.array([245.0, 219.0, 206.0], dtype=np.float32), gloss)
    _over(np.array([106.0, 58.0, 54.0], dtype=np.float32), thin_line)

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(a * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA").filter(ImageFilter.GaussianBlur(radius=2.0))


def _update_rig_json() -> None:
    rig = json.loads(RIG_PATH.read_text(encoding="utf-8"))
    parts = rig["parts"]

    old_mouth_ids = {
        "mouth_cavity",
        "mouth_tongue",
        "mouth_teeth",
        "mouth_teeth_lower",
        "mouth_lip_open",
        "mouth_pout",
        "mouth_closed",
        "mouth_skin_upper",
        "mouth_skin_lower",
        "mouth_lip_upper",
        "mouth_lip_lower",
    }

    before = []
    after = []
    seen_mouth = False
    for part in parts:
        if part["id"] in old_mouth_ids:
            seen_mouth = True
            continue
        if not seen_mouth:
            before.append(part)
        else:
            after.append(part)

    new_mouth_parts = [
        {
            "id": "mouth_cavity",
            "name": "Mouth Cavity",
            "nameZh": "口腔内壁",
            "group": "face",
            "zIndex": 35,
            "pivot": [431, 212],
            "meshCols": 12,
            "meshRows": 8,
            "src": "./characters/kuroha/parts/mouth_cavity.png",
            "bounds": {"x": 418, "y": 205.5, "w": 26, "h": 13},
            "visible": True,
            "opacity": 1,
        },
        {
            "id": "mouth_tongue",
            "name": "Mouth Tongue",
            "nameZh": "舌头",
            "group": "face",
            "zIndex": 36,
            "pivot": [431, 212],
            "meshCols": 10,
            "meshRows": 8,
            "src": "./characters/kuroha/parts/mouth_tongue.png",
            "bounds": {"x": 419, "y": 209.5, "w": 24, "h": 13},
            "visible": True,
            "opacity": 1,
            "clipBy": "mouth_cavity",
        },
        {
            "id": "mouth_teeth",
            "name": "Upper Teeth",
            "nameZh": "上排牙齿",
            "group": "face",
            "zIndex": 37,
            "pivot": [431, 212],
            "meshCols": 12,
            "meshRows": 4,
            "src": "./characters/kuroha/parts/mouth_teeth.png",
            "bounds": {"x": 415.8, "y": 207, "w": 30.4, "h": 4.3},
            "visible": True,
            "opacity": 1,
            "clipBy": "mouth_cavity",
        },
        {
            "id": "mouth_teeth_lower",
            "name": "Lower Teeth",
            "nameZh": "下排牙齿",
            "group": "face",
            "zIndex": 38,
            "pivot": [431, 212],
            "meshCols": 12,
            "meshRows": 4,
            "src": "./characters/kuroha/parts/mouth_teeth_lower.png",
            "bounds": {"x": 415.8, "y": 213, "w": 30.4, "h": 3.1},
            "visible": True,
            "opacity": 1,
            "clipBy": "mouth_cavity",
        },
        {
            "id": "mouth_skin_upper",
            "name": "Upper Lip Skin",
            "nameZh": "上唇遮罩肤色",
            "group": "face",
            "zIndex": 39,
            "pivot": [431, 212],
            "meshCols": 12,
            "meshRows": 6,
            "src": "./characters/kuroha/parts/mouth_skin_upper.png",
            "bounds": {"x": 414, "y": 202, "w": 34, "h": 10},
            "visible": True,
            "opacity": 1,
            "clipBy": "face_base",
        },
        {
            "id": "mouth_skin_lower",
            "name": "Lower Lip Skin",
            "nameZh": "下唇遮罩肤色",
            "group": "face",
            "zIndex": 40,
            "pivot": [431, 212],
            "meshCols": 12,
            "meshRows": 6,
            "src": "./characters/kuroha/parts/mouth_skin_lower.png",
            "bounds": {"x": 414, "y": 212, "w": 34, "h": 10},
            "visible": True,
            "opacity": 1,
            "clipBy": "face_base",
        },
        {
            "id": "mouth_lip_upper",
            "name": "Upper Lip Line",
            "nameZh": "上唇线",
            "group": "face",
            "zIndex": 41,
            "pivot": [431, 212],
            "meshCols": 12,
            "meshRows": 4,
            "src": "./characters/kuroha/parts/mouth_lip_upper.png",
            "bounds": {"x": 416.8, "y": 208.7, "w": 28.4, "h": 6.6},
            "visible": True,
            "opacity": 1,
        },
        {
            "id": "mouth_lip_lower",
            "name": "Lower Lip Line",
            "nameZh": "下唇",
            "group": "face",
            "zIndex": 42,
            "pivot": [431, 212],
            "meshCols": 12,
            "meshRows": 6,
            "src": "./characters/kuroha/parts/mouth_lip_lower.png",
            "bounds": {"x": 416.8, "y": 209.9, "w": 28.4, "h": 9.6},
            "visible": True,
            "opacity": 1,
        },
    ]

    merged = before + new_mouth_parts + after
    for idx, part in enumerate(merged):
        part["zIndex"] = idx
    rig["parts"] = merged
    RIG_PATH.write_text(json.dumps(rig, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--preview",
        type=Path,
        default=None,
        help="Optional output path for the 4x2 contact-sheet preview PNG.",
    )
    args = parser.parse_args()

    rig = json.loads(RIG_PATH.read_text(encoding="utf-8"))
    face_part = next(p for p in rig["parts"] if p["id"] == "face_base")
    face_img = Image.open(PARTS_DIR / "face_base.png").convert("RGBA")

    cavity = _generate_cavity()
    tongue = _generate_tongue()
    teeth_upper = _generate_upper_teeth()
    teeth_lower = _generate_lower_teeth()
    skin_upper = _generate_skin_cover(
        face_img, face_part["bounds"], {"x": 414, "y": 202, "w": 34, "h": 10}, "upper"
    )
    skin_lower = _generate_skin_cover(
        face_img, face_part["bounds"], {"x": 414, "y": 212, "w": 34, "h": 10}, "lower"
    )
    lip_upper = _generate_upper_lip()
    lip_lower = _generate_lower_lip()

    outputs = {
        "mouth_cavity.png": cavity,
        "mouth_tongue.png": tongue,
        "mouth_teeth.png": teeth_upper,
        "mouth_teeth_lower.png": teeth_lower,
        "mouth_skin_upper.png": skin_upper,
        "mouth_skin_lower.png": skin_lower,
        "mouth_lip_upper.png": lip_upper,
        "mouth_lip_lower.png": lip_lower,
    }
    for fname, im in outputs.items():
        im.save(PARTS_DIR / fname, format="PNG", optimize=True)

    _update_rig_json()
    print(f"Generated Option A painterly assets in {PARTS_DIR}")

    if args.preview is not None:
        args.preview.parent.mkdir(parents=True, exist_ok=True)
        sheet = Image.new("RGBA", (960, 420), (145, 148, 155, 255))
        draw = ImageDraw.Draw(sheet)
        for i, (name, im) in enumerate(outputs.items()):
            col = i % 4
            row = i // 4
            x = 24 + col * 234
            y = 22 + row * 196
            draw.rectangle([x - 2, y - 2, x + 206, y + 146], outline=(80, 84, 92, 255))
            scale = min(196 / im.width, 134 / im.height)
            nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))
            resized = im.resize((nw, nh), Image.Resampling.LANCZOS)
            sheet.alpha_composite(resized, (x + (200 - nw) // 2, y + (140 - nh) // 2))
            draw.text((x + 4, y + 150), f"{name} ({im.width}x{im.height})", fill=(20, 22, 26, 255))

        sheet.save(args.preview, format="PNG")
        print(f"Saved preview sheet -> {args.preview}")


if __name__ == "__main__":
    main()
