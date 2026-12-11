#!/usr/bin/env python3
"""Draws every copy of the Sylo logo from the one source, assets/brand/sylo-logo.svg.

    python3 -I tools/make-logo.py            rewrite every target and assets/brand/LOGO-MAP.{json,md}
    python3 -I tools/make-logo.py --check    draw everything to a scratch folder and fail if a checked-in target differs

A swap is: replace assets/brand/sylo-logo.svg, run this, commit. Needs Pillow and numpy, and `iconutil` (macOS) for the .icns files
(without it they are left as they were and the map says the run was incomplete, which the test refuses). It lives in tools/, not beside the
icons, because cargo-deny refuses a .py file inside the desktop crate.

The file is two halves. LIBRARY reads the SVG (paths, arcs, a radial gradient) and draws it; TARGETS says what to draw where and is the only part
that changes between repositories (the marketing site's copy of this file has its own TARGETS). Generated text blocks inside source files sit
between `BEGIN GENERATED logo:<id>` and `END GENERATED logo:<id>` lines.

Small sizes: the mark's white seam is a few units wide, so at 16 to 64 px it would vanish. `seam_grow` thickens it just enough that its stem is
about 1.5 px; the larger the mark is drawn, the less it grows, and from about 200 px up the logo is drawn as authored.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

# ============================================================================================================================================
# LIBRARY: the SVG reader and the drawing
# ============================================================================================================================================

SVG_NS = "{http://www.w3.org/2000/svg}"
TOKEN = re.compile(r"[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def _arc_to_cubics(p0, rx, ry, phi_deg, large, sweep, p1):
    """An SVG elliptical arc as cubic Beziers (at most a quarter turn each)."""
    if p0 == p1:
        return []
    rx, ry = abs(rx), abs(ry)
    if rx == 0 or ry == 0:
        return [(p0, p1, p1)]
    phi = math.radians(phi_deg)
    c, s = math.cos(phi), math.sin(phi)
    dx, dy = (p0[0] - p1[0]) / 2, (p0[1] - p1[1]) / 2
    x1, y1 = c * dx + s * dy, -s * dx + c * dy
    lam = (x1 / rx) ** 2 + (y1 / ry) ** 2
    if lam > 1:
        rx, ry = rx * math.sqrt(lam), ry * math.sqrt(lam)
    num = rx**2 * ry**2 - rx**2 * y1**2 - ry**2 * x1**2
    den = rx**2 * y1**2 + ry**2 * x1**2
    co = math.sqrt(max(0.0, num / den)) * (-1 if large == sweep else 1)
    cxp, cyp = co * rx * y1 / ry, -co * ry * x1 / rx
    cx, cy = c * cxp - s * cyp + (p0[0] + p1[0]) / 2, s * cxp + c * cyp + (p0[1] + p1[1]) / 2

    def angle(ux, uy, vx, vy):
        a = math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
        return a

    t1 = angle(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry)
    dt = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
    if not sweep and dt > 0:
        dt -= 2 * math.pi
    elif sweep and dt < 0:
        dt += 2 * math.pi
    n = max(1, math.ceil(abs(dt) / (math.pi / 2) - 1e-9))
    step = dt / n
    k = 4 / 3 * math.tan(step / 4)
    out = []
    for i in range(n):
        a, b = t1 + i * step, t1 + (i + 1) * step

        def pt(t, ex=0.0, ey=0.0):
            x, y = rx * math.cos(t) + ex, ry * math.sin(t) + ey
            return (c * x - s * y + cx, s * x + c * y + cy)

        ca = pt(a, -k * rx * math.sin(a), k * ry * math.cos(a))
        cb = pt(b, k * rx * math.sin(b), -k * ry * math.cos(b))
        end = p1 if i == n - 1 else pt(b)
        out.append((ca, cb, end))
    return out


def parse_path(d: str):
    """Subpaths of absolute segments: ("M", p), ("L", p), ("C", c1, c2, p), ("Z",). Quadratics and arcs become cubics."""
    tokens = TOKEN.findall(d)
    i, cmd = 0, None
    cur = start = (0.0, 0.0)
    last_c2 = last_q = None
    subpaths, segs = [], []

    def num():
        nonlocal i
        v = float(tokens[i])
        i += 1
        return v

    while i < len(tokens):
        if re.fullmatch(r"[A-Za-z]", tokens[i]):
            cmd = tokens[i]
            i += 1
            if cmd in "Zz":
                segs.append(("Z",))
                cur = start
                subpaths.append(segs)
                segs = []
                last_c2 = last_q = None
                continue
        rel = cmd.islower()
        up = cmd.upper()
        ox, oy = cur if rel else (0.0, 0.0)
        if up == "M":
            if segs:
                subpaths.append(segs)
                segs = []
            cur = start = (num() + ox, num() + oy)
            segs.append(("M", cur))
            cmd = "l" if rel else "L"
            last_c2 = last_q = None
        elif up == "L":
            cur = (num() + ox, num() + oy)
            segs.append(("L", cur))
            last_c2 = last_q = None
        elif up == "H":
            cur = (num() + (cur[0] if rel else 0.0), cur[1])
            segs.append(("L", cur))
            last_c2 = last_q = None
        elif up == "V":
            cur = (cur[0], num() + (cur[1] if rel else 0.0))
            segs.append(("L", cur))
            last_c2 = last_q = None
        elif up == "C":
            c1 = (num() + ox, num() + oy)
            c2 = (num() + ox, num() + oy)
            end = (num() + ox, num() + oy)
            segs.append(("C", c1, c2, end))
            cur, last_c2, last_q = end, c2, None
        elif up == "S":
            c1 = (2 * cur[0] - last_c2[0], 2 * cur[1] - last_c2[1]) if last_c2 else cur
            c2 = (num() + ox, num() + oy)
            end = (num() + ox, num() + oy)
            segs.append(("C", c1, c2, end))
            cur, last_c2, last_q = end, c2, None
        elif up in "QT":
            if up == "Q":
                q = (num() + ox, num() + oy)
            else:
                q = (2 * cur[0] - last_q[0], 2 * cur[1] - last_q[1]) if last_q else cur
            end = (num() + ox, num() + oy)
            c1 = (cur[0] + 2 / 3 * (q[0] - cur[0]), cur[1] + 2 / 3 * (q[1] - cur[1]))
            c2 = (end[0] + 2 / 3 * (q[0] - end[0]), end[1] + 2 / 3 * (q[1] - end[1]))
            segs.append(("C", c1, c2, end))
            cur, last_q, last_c2 = end, q, None
        elif up == "A":
            rx, ry, rot, large, sweep = num(), num(), num(), int(num()), int(num())
            end = (num() + ox, num() + oy)
            for c1, c2, e in _arc_to_cubics(cur, rx, ry, rot, large, sweep, end):
                segs.append(("C", c1, c2, e))
            if cur == end:
                pass
            cur, last_c2, last_q = end, None, None
        else:
            raise ValueError(f"unsupported path command {cmd!r}")
    if segs:
        subpaths.append(segs)
    return subpaths


def flatten(subpaths, steps=40):
    """Each subpath as a list of points."""
    polys = []
    for segs in subpaths:
        pts, here = [], None
        for seg in segs:
            if seg[0] in "ML":
                here = seg[1]
                pts.append(here)
            elif seg[0] == "C":
                _, c1, c2, to = seg
                for k in range(1, steps + 1):
                    t = k / steps
                    u = 1 - t
                    pts.append((u**3 * here[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t**3 * to[0],
                                u**3 * here[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t**3 * to[1]))
                here = to
        if len(pts) > 2:
            polys.append(pts)
    return polys


@dataclass
class Gradient:
    cx: float
    cy: float
    r: float
    matrix: np.ndarray  # gradient space -> user space, 3x3
    stops: list  # [(offset, (r, g, b))]


@dataclass
class Layer:
    d: str
    subpaths: list
    fill: tuple  # ("grad", Gradient) or ("solid", (r, g, b))

    @property
    def polys(self):
        return flatten(self.subpaths)


@dataclass
class Logo:
    source: str
    viewbox: tuple
    layers: list
    title: str = "Sylo"
    bbox: tuple = field(default=(0, 0, 0, 0))

    @property
    def body(self):
        return [layer for layer in self.layers if layer.fill[0] == "grad"]

    @property
    def seam(self):
        return [layer for layer in self.layers if layer.fill[0] == "solid"]


def _colour(text: str):
    text = text.strip()
    if text.startswith("#"):
        h = text[1:]
        if len(h) == 3:
            h = "".join(ch * 2 for ch in h)
        return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))
    raise ValueError(f"unsupported colour {text!r}")


def _transform(text: str | None) -> np.ndarray:
    m = np.eye(3)
    for name, args in re.findall(r"(\w+)\(([^)]*)\)", text or ""):
        a = [float(v) for v in re.split(r"[ ,]+", args.strip())]
        t = np.eye(3)
        if name == "translate":
            t[0, 2], t[1, 2] = a[0], a[1] if len(a) > 1 else 0.0
        elif name == "scale":
            t[0, 0], t[1, 1] = a[0], a[1] if len(a) > 1 else a[0]
        else:
            raise ValueError(f"unsupported transform {name}")
        m = m @ t
    return m


ALLOWED_ATTRS = {
    "svg": {"viewBox"},
    "title": set(),
    "defs": set(),
    "radialGradient": {"id", "cx", "cy", "r", "gradientUnits", "gradientTransform"},
    "stop": {"offset", "stop-color"},
    "path": {"d", "fill"},
}


def parse_svg(path: Path) -> Logo:
    text = Path(path).read_text(encoding="utf-8")
    root = ET.fromstring(text)
    # The SVG is inlined into source files (the download page): only plain drawing elements and attributes, nothing that could run or fetch.
    allowed = set(ALLOWED_ATTRS)
    for node in root.iter():
        tag = node.tag.removeprefix(SVG_NS)
        if node.tag.startswith("{") is False or not node.tag.startswith(SVG_NS) or tag not in allowed:
            raise ValueError(f"the logo SVG may hold only {sorted(allowed)}, not <{tag}>")
        keep = ALLOWED_ATTRS[tag]
        for attr, value in node.attrib.items():
            if attr not in keep or "\\" in value or "`" in value or "${" in value or ("url(" in value.lower() and not re.fullmatch(r"url\(#[\w-]+\)", value)):
                raise ValueError(f"the logo SVG has a disallowed attribute {attr}={value[:40]!r} on <{tag}>")
    body = re.sub(r"^\s*<\?xml[^>]*\?>", "", text)
    if "`" in text or "${" in text or "<!" in body or "<?" in body:
        raise ValueError("the logo SVG may not hold a backtick, ${, a comment, a processing instruction or a declaration (it is inlined into HTML and JS)")
    vb = tuple(float(v) for v in root.attrib["viewBox"].split())
    grads = {}
    for node in root.iter(SVG_NS + "radialGradient"):
        stops = [(float(s.attrib["offset"]), _colour(s.attrib["stop-color"])) for s in node.findall(SVG_NS + "stop")]
        grads[node.attrib["id"]] = Gradient(float(node.attrib["cx"]), float(node.attrib["cy"]), float(node.attrib["r"]),
                                            _transform(node.attrib.get("gradientTransform")), stops)
    layers = []
    for node in root.iter(SVG_NS + "path"):
        fill = node.attrib["fill"]
        m = re.fullmatch(r"url\(#([^)]+)\)", fill)
        spec = ("grad", grads[m.group(1)]) if m else ("solid", _colour(fill))
        layers.append(Layer(node.attrib["d"], parse_path(node.attrib["d"]), spec))
    title = root.find(SVG_NS + "title")
    logo = Logo(text, vb, layers, title.text if title is not None else "Sylo")
    pts = np.array([p for layer in logo.body for poly in layer.polys for p in poly])
    logo.bbox = (pts[:, 0].min(), pts[:, 1].min(), pts[:, 0].max(), pts[:, 1].max())
    if not logo.body:
        raise ValueError("the logo needs a gradient-filled body")
    return logo


def gradient_rgb(grad: Gradient, ux, uy):
    """The radial gradient at user-space points (arrays)."""
    inv = np.linalg.inv(grad.matrix)
    gx = inv[0, 0] * ux + inv[0, 1] * uy + inv[0, 2]
    gy = inv[1, 0] * ux + inv[1, 1] * uy + inv[1, 2]
    t = np.sqrt((gx - grad.cx) ** 2 + (gy - grad.cy) ** 2) / grad.r
    offs = [s[0] for s in grad.stops]
    out = np.zeros(ux.shape + (3,), np.float32)
    for ch in range(3):
        out[..., ch] = np.interp(t, offs, [s[1][ch] for s in grad.stops])
    return out


@dataclass(frozen=True)
class Place:
    """User space -> canvas pixels: x' = ox + x * scale."""

    scale: float
    ox: float
    oy: float

    def pt(self, p):
        return (self.ox + p[0] * self.scale, self.oy + p[1] * self.scale)


def place_mark(logo: Logo, size, *, height=None, width=None, cx=0.5, cy=0.5) -> Place:
    """Place the mark's bounding box on a `size` (w, h) canvas: `height` or `width` as a share of the canvas, centred at (cx, cy) shares."""
    x0, y0, x1, y1 = logo.bbox
    scale = (height * size[1] / (y1 - y0)) if height is not None else (width * size[0] / (x1 - x0))
    return Place(scale, size[0] * cx - (x0 + x1) / 2 * scale, size[1] * cy - (y0 + y1) / 2 * scale)


def place_viewbox(logo: Logo, size) -> Place:
    """The SVG's own viewBox filling the canvas exactly, so the picture is the in-app LogoMark's, pixel for pixel."""
    x, y, w, h = logo.viewbox
    scale = size[0] / w
    assert abs(scale - size[1] / h) < 0.01 * scale, "the canvas does not have the logo's aspect"
    return Place(scale, -x * scale, -y * scale)


def seam_stem_units(logo: Logo) -> float:
    """The seam's mean stem width in user units: its area over its height."""
    total = 0.0
    for layer in logo.seam:
        for poly in layer.polys:
            a = np.array(poly)
            total += abs(0.5 * np.sum(a[:, 0] * np.roll(a[:, 1], -1) - np.roll(a[:, 0], -1) * a[:, 1]))
    pts = np.array([p for layer in logo.seam for poly in layer.polys for p in poly])
    # A Y's area is its two arms and its stem; the stem is the part below the arms, about 60 percent of the height.
    return total / max(1.0, (pts[:, 1].max() - pts[:, 1].min())) / 1.9


def auto_grow(logo: Logo, plc: Place, target=1.5, full_from=200.0) -> float:
    """How far (output px) to thicken the seam so its stem is about `target` px, fading out as the mark is drawn larger."""
    mark_px = (logo.bbox[3] - logo.bbox[1]) * plc.scale
    if mark_px >= full_from:
        return 0.0
    need = max(0.0, target - seam_stem_units(logo) * plc.scale) / 2
    return need * min(1.0, (full_from - mark_px) / (full_from - 96)) if mark_px > 96 else need


def _layer_alpha(layer: Layer, plc: Place, size, ss: int, grow_px: float = 0.0) -> np.ndarray:
    """A layer's coverage, 0..1 floats, `size` (w, h), supersampled by `ss`."""
    big = (size[0] * ss, size[1] * ss)
    img = Image.new("L", big, 0)
    draw = ImageDraw.Draw(img)
    for poly in layer.polys:
        pts = [(x * ss, y * ss) for x, y in (plc.pt(p) for p in poly)]
        draw.polygon(pts, fill=255)
        if grow_px > 0:
            draw.line(pts + [pts[0]], fill=255, width=max(1, round(2 * grow_px * ss)), joint="curve")
    return np.asarray(img.reduce(ss), np.float32) / 255.0


def ss_for(size) -> int:
    return 8 if max(size) <= 192 else 4 if max(size) <= 600 else 3


def draw_mark(logo: Logo, plc: Place, size, *, mode="full", grow=None, ink=(255, 255, 255)) -> Image.Image:
    """The mark on a transparent canvas. mode "full": as authored; "mono": one colour `ink`, the seam knocked out."""
    ss = ss_for(size)
    g = auto_grow(logo, plc) if grow is None else grow
    w, h = size
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    ux, uy = (xs + 0.5 - plc.ox) / plc.scale, (ys + 0.5 - plc.oy) / plc.scale
    if mode == "mono":
        body = np.zeros((h, w), np.float32)
        for layer in logo.body:
            body = np.maximum(body, _layer_alpha(layer, plc, size, ss))
        seam = np.zeros((h, w), np.float32)
        for layer in logo.seam:
            seam = np.maximum(seam, _layer_alpha(layer, plc, size, ss, g))
        alpha = body * (1 - seam)
        rgba = np.dstack([np.full((h, w, 3), ink, np.float32), alpha[..., None] * 255])
        return Image.fromarray(np.clip(rgba + 0.5, 0, 255).astype(np.uint8), "RGBA")
    out = Image.new("RGBA", size, (0, 0, 0, 0))
    for layer in logo.layers:
        alpha = _layer_alpha(layer, plc, size, ss, g if layer.fill[0] == "solid" else 0.0)
        rgb = gradient_rgb(layer.fill[1], ux, uy) if layer.fill[0] == "grad" else np.full((h, w, 3), layer.fill[1], np.float32)
        rgba = np.dstack([rgb, alpha[..., None] * 255])
        out.alpha_composite(Image.fromarray(np.clip(rgba + 0.5, 0, 255).astype(np.uint8), "RGBA"))
    return out


def flatten_to(img: Image.Image, bg=(255, 255, 255)) -> Image.Image:
    base = Image.new("RGBA", img.size, bg + (255,))
    base.alpha_composite(img)
    return base.convert("RGB")


def squircle_mask(canvas, half, power=5.0, ss=4):
    big = canvas * ss
    ys, xs = np.mgrid[0:big, 0:big].astype(np.float32)
    x, y = (xs + 0.5 - big / 2) / (half * ss), (ys + 0.5 - big / 2) / (half * ss)
    inside = (np.abs(x) ** power + np.abs(y) ** power) <= 1
    return Image.fromarray((inside * 255).astype(np.uint8), "L").resize((canvas, canvas), Image.LANCZOS)


# ============================================================================================================================================
# TARGETS: what is drawn where
# ============================================================================================================================================

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets/brand/sylo-logo.svg"
MAP_JSON = ROOT / "assets/brand/LOGO-MAP.json"
MAP_MD = ROOT / "assets/brand/LOGO-MAP.md"

# The proportions of a tile (the app icon, the Windows and Linux icons): the mark's height as a share of the tile (on the Mac, of the 824 pt body,
# not the 1024 pt canvas), and its optical centre, a little low because the point is the shield's weight. Small tiles give the mark a little more:
# at 16 px the same margin leaves a smudge. The mark is a shield (width 0.91 of its height), so a height of 76% is 69% of the tile's width.
TILE_FILL = 0.76
TILE_CY = 517 / 1024
MAC_BODY = 824 / 1024  # Apple's grid: an 824 pt squircle on a 1024 pt canvas
# Every point of the mark stays at least this far, as a share of the tile, inside the squircle's edge, so it never touches the border.
TILE_MARGIN = 0.07


def tile_fill(size):
    return TILE_FILL * (1.05 if size <= 32 else 1.02 if size <= 64 else 1.0)


def check_inside_tile(logo, plc, size, body_half, what):
    """Assert the whole mark sits inside the tile's squircle (power 5, half-width `body_half`, centred) by TILE_MARGIN of the tile."""
    inner = body_half - TILE_MARGIN * 2 * body_half
    c = size / 2
    worst = max((abs(plc.pt(p)[0] - c) / inner) ** 5 + (abs(plc.pt(p)[1] - c) / inner) ** 5 for layer in logo.body for poly in layer.polys for p in poly)
    assert worst <= 1.0, f"{what}: the mark comes within {TILE_MARGIN:.0%} of the tile's edge (squircle score {worst:.2f}, 1.0 allowed)"


@dataclass
class Target:
    path: str  # relative to the repository root
    kind: str  # file | block
    fmt: str
    size: str
    role: str
    recipe: str
    produce: object = None  # callable(logo) -> bytes (file) or str (block)
    manual: bool = False  # only the macOS .icns need iconutil
    sha256: str = ""


TARGETS: list[Target] = []


def file_target(path, fmt, size, role, recipe, **kw):
    def deco(fn):
        TARGETS.append(Target(path, "file", fmt, size, role, recipe, produce=fn, **kw))
        return fn

    return deco


def png_bytes(img: Image.Image, **kw) -> bytes:
    import io

    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True, **kw)
    return buf.getvalue()


# Skies for the app icons, from the app's own sky (apps/app/src/design/sky.ts): the Mac's is the website's dusk (19:20, as the sylo.im hero and the
# DMG's install window draw it, and the Windows and window icons share it); the iPhone's light-mode icon, Android's and the Play listing's have
# the morning (9:30), and the iPhone's dark-mode icon the night (21:30). The mark's blue and pink stand out on each, and the icon reads as Sylo's
# among white tiles. From 128 px up a sky has its stars or its clouds; smaller sizes are the sky and the mark.
@dataclass(frozen=True)
class Sky:
    colors: tuple  # top to bottom, at `at`
    at: tuple
    stars: float  # how bright the stars are (0: none)
    glow: tuple  # the light behind the mark: colour and strength
    shade: tuple  # the soft shadow under the mark, which lifts it off the sky: colour and strength
    clouds: float = 0.0  # how strong two soft clouds are (0: none)


SKY_AT = (0.0, 0.3, 0.56, 0.8, 1.0)
DUSK = Sky(((0x1D, 0x22, 0x57), (0x49, 0x39, 0x81), (0x7F, 0x48, 0x87), (0xAA, 0x60, 0x85), (0xC9, 0x7C, 0x80)), SKY_AT, 0.8,
           ((190, 205, 255), 0.30), ((20, 10, 48), 0.32))
DAY = Sky(((0x5C, 0x9D, 0xE9), (0x86, 0xB8, 0xF0), (0xB3, 0xD4, 0xF6), (0xDF, 0xEC, 0xFA), (0xFB, 0xF6, 0xEF)), SKY_AT, 0.0,
          ((255, 255, 255), 0.55), ((24, 56, 120), 0.30), clouds=0.75)
NIGHT = Sky(((0x04, 0x07, 0x16), (0x07, 0x0D, 0x28), (0x0E, 0x14, 0x39), (0x17, 0x1A, 0x48), (0x22, 0x1E, 0x51)), SKY_AT, 1.0,
            ((150, 170, 255), 0.26), ((0, 0, 8), 0.40))
# On a sky the mark takes 70% of the body's height, not the white tile's 76%: the sky around it is part of the picture.
SKY_FILL = 0.70
# Two soft clouds in the day, as (centre x, centre y, half width, half height) shares of the body.
CLOUDS = ((0.24, 0.17, 0.26, 0.07), (0.80, 0.09, 0.22, 0.06))


def _lcg(seed):
    """A fixed stream of numbers in [0, 1), the same on every machine (the stars must draw identically for --check)."""
    while True:
        seed = (1103515245 * seed + 12345) % 2**31
        yield seed / 2**31


def _shape(size, ss, draw):
    """An antialiased mask: `draw(ImageDraw, ss)` at `ss` times the size, scaled down."""
    big = Image.new("L", (size * ss, size * ss), 0)
    draw(ImageDraw.Draw(big), ss)
    return big.resize((size, size), Image.LANCZOS)


def _ink(face, colour, mask, strength):
    layer = Image.new("RGBA", face.size, tuple(colour) + (255,))
    layer.putalpha(mask.point(lambda v: int(v * strength)))
    face.alpha_composite(layer)


def sky_face(size, half, sky, glow_cy=TILE_CY):
    """A sky over the body (a square of `half` each side of the canvas's centre; beyond it the sky's end colours carry on): its gradient, stars
    or clouds, and a soft light behind the mark, whose centre is `glow_cy` down the canvas."""
    left = top = size / 2 - half
    h = 2 * half
    y = np.clip((np.arange(size) + 0.5 - top) / h, 0, 1)
    rows = np.stack([np.interp(y, sky.at, [c[k] for c in sky.colors]) for k in range(3)], -1)
    face = Image.fromarray(np.clip(np.repeat(rows[:, None, :], size, 1) + 0.5, 0, 255).astype(np.uint8)).convert("RGBA")
    if sky.stars and size >= 128:
        def stars(d, ss):
            rnd = _lcg(7)
            for _ in range(26):
                sx, sy, sr, sa = next(rnd), next(rnd), next(rnd), next(rnd)
                x, yy = (left + (0.1 + 0.8 * sx) * h) * ss, (top + (0.07 + 0.4 * sy) * h) * ss
                r = (0.5 + sr) * size / 1024 * 2.4 * ss
                d.ellipse([x - r, yy - r, x + r, yy + r], fill=int(110 + 120 * sa))
        _ink(face, (255, 255, 255), _shape(size, 4, stars), sky.stars * 0.8)
    if sky.clouds:
        def clouds(d, ss):
            for cx, cy, rx, ry in CLOUDS:
                d.ellipse([(left + (cx - rx) * h) * ss, (top + (cy - ry) * h) * ss, (left + (cx + rx) * h) * ss, (top + (cy + ry) * h) * ss], fill=255)
        _ink(face, (255, 255, 255), _shape(size, 2, clouds).filter(ImageFilter.GaussianBlur(h * 0.035)), sky.clouds)
    glow = Image.new("L", (size, size), 0)
    r = half * 0.78
    ImageDraw.Draw(glow).ellipse([size / 2 - r, size * glow_cy - r, size / 2 + r, size * glow_cy + r], fill=255)
    _ink(face, sky.glow[0], glow.filter(ImageFilter.GaussianBlur(half * 0.22)), sky.glow[1])
    return face


def shaded_mark(logo, plc, size, sky):
    """The mark over its soft shadow (a little below it, blurred), on transparent: its blue holds up on a blue sky."""
    mark = draw_mark(logo, plc, (size, size))
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    shade = Image.new("L", (size, size), 0)
    shade.paste(mark.getchannel("A"), (0, round(size * 10 / 1024)))
    _ink(out, sky.shade[0], shade.filter(ImageFilter.GaussianBlur(size * 16 / 1024)), sky.shade[1])
    out.alpha_composite(mark)
    return out


def mark_on_sky(face, logo, plc, size, sky):
    face.alpha_composite(shaded_mark(logo, plc, size, sky))


APP_IMAGES = "apps/app/assets/images"


def _tile_png(size, bg=(255, 255, 255)):
    def make(logo):
        plc = place_mark(logo, (size, size), height=tile_fill(size), cy=TILE_CY)
        check_inside_tile(logo, plc, size, size / 2, "the iOS icon")
        return png_bytes(flatten_to(draw_mark(logo, plc, (size, size)), bg))

    return make


file_target(f"{APP_IMAGES}/icon.png", "PNG (RGB, no alpha)", "1024x1024", "Expo's `icon`, for a platform without one of its own (the iPhone has ios-icon-light and ios-icon-dark)",
            "the mark on a white square, 76% of the height, optical centre 50.5% down; the OS draws the rounded mask")(_tile_png(1024))


def _sky_tile_png(sky, size=1024):
    def make(logo):
        face = sky_face(size, size / 2, sky)
        plc = place_mark(logo, (size, size), height=SKY_FILL / TILE_FILL * tile_fill(size), cy=TILE_CY)
        check_inside_tile(logo, plc, size, size / 2, "the iOS icon")
        mark_on_sky(face, logo, plc, size, sky)
        return png_bytes(face.convert("RGB"))

    return make


file_target(f"{APP_IMAGES}/ios-icon-light.png", "PNG (RGB, no alpha)", "1024x1024", "iOS app icon in light mode, and the App Store's (app.json ios.icon.light)",
            "the mark, 70% of the height, over a soft shadow on the app's morning sky (9:30) with two soft clouds; the OS draws the rounded mask")(_sky_tile_png(DAY))
file_target(f"{APP_IMAGES}/ios-icon-dark.png", "PNG (RGB, no alpha)", "1024x1024", "iOS app icon in dark mode (app.json ios.icon.dark)",
            "the mark, 70% of the height, over a soft shadow on the app's night sky (21:30) with its stars; the OS draws the rounded mask")(_sky_tile_png(NIGHT))
file_target("assets/brand/play-store-icon.png", "PNG (RGB, no alpha)", "512x512", "Play Console's listing icon (uploaded by hand in the store's dashboard)",
            "the iPhone's light-mode icon at 512 px: the mark, 70% of the height, over a soft shadow on the morning sky; Google Play draws the rounded mask")(_sky_tile_png(DAY, 512))


# The adaptive icon's layer is 108 dp and the launcher shows a 72 dp mask (circle, squircle, teardrop) of it; only a circle of 66 dp is safe on every
# mask. The shield is 50% of the layer (75% of the mask), a little low like the tiles' (its weight is at the top). Its farthest point is 281 px of the 300 the
# safe-zone check allows (about 3 dp inside the 33 dp circle's edge; 53% would still pass), so the corners keep clear of the launcher's border.
ANDROID_H = 0.50
ANDROID_CY = 0.51


def android_place(logo):
    size = (1024, 1024)
    plc = place_mark(logo, size, height=ANDROID_H, cy=ANDROID_CY)
    # Android keeps only a circle of 66 of the 108 dp visible on every launcher mask: radius 313 px of 1024. Hold to 300.
    far = max(math.dist(plc.pt(p), (512, 512)) for layer in logo.body for poly in layer.polys for p in poly)
    assert far <= 300, f"the mark leaves the adaptive icon's safe zone: {far:.0f} px from the centre, 300 allowed"
    return size, plc


@file_target(f"{APP_IMAGES}/android-icon-foreground.png", "PNG (RGBA)", "1024x1024", "Android adaptive icon, foreground layer",
             "the mark over its soft shadow on transparent, 50% of the height; the safe-zone check asserts every point of the mark sits inside the 66 dp circle")
def _android_fg(logo):
    size, plc = android_place(logo)
    return png_bytes(shaded_mark(logo, plc, size[0], DAY))


# The background layer is 108 dp, of which a launcher shows the middle 72: the sky is laid out in those 72 (its clouds and its light behind the
# mark), and the 18 dp each side, which a launcher's parallax may show, carry its end colours on.
@file_target(f"{APP_IMAGES}/android-icon-background.png", "PNG (RGB, no alpha)", "1024x1024", "Android adaptive icon, background layer (app.json adaptiveIcon.backgroundImage)",
             "the morning sky (9:30) of the iPhone's light-mode icon, laid out in the 72 dp a launcher shows, its light centred behind the foreground's mark")
def _android_bg(logo):
    return png_bytes(sky_face(1024, 1024 * 72 / 108 / 2, DAY, glow_cy=ANDROID_CY).convert("RGB"))


@file_target(f"{APP_IMAGES}/android-icon-monochrome.png", "PNG (RGBA)", "1024x1024", "Android 13 themed icon (the launcher tints it)",
             "the same placement as the foreground, one colour (white), the seam knocked out")
def _android_mono(logo):
    size, plc = android_place(logo)
    return png_bytes(draw_mark(logo, plc, size, mode="mono"))


# Staging's and dev's phone apps install beside production's, so their icons are production's with a band across the bottom in the channel's
# colour carrying its word (apps/app/app.config.ts picks them per build). Their Android background and monochrome layers stay production's.
CHANNELS = (("staging", "STAGING", (245, 158, 11)), ("dev", "DEV", (124, 58, 237)))
CHANNEL_FONT = ROOT / "apps/app/assets/fonts/inter-semibold.ttf"
CHANNEL_TRACKING = 0.08  # added to each letter's advance, in ems


@dataclass(frozen=True)
class Band:
    """A channel band on a square canvas, in its pixels: its top edge (it runs edge to edge down to the bottom), the letters' em, the word's middle,
    and how far from the canvas's centre the word may reach."""

    top: float
    em: float
    cy: float
    safe: float = math.inf


# The iPhone's band is the tile's bottom 22%, the word a little above its middle as iOS rounds the bottom corners.
IOS_BAND = Band(800, 124, 900)
# A launcher shows only the layer's middle 72 dp (171 to 853 px), so the band starts higher to fill about the share of it the iPhone's does; the
# word is smaller and higher, as all of it must lie in the 66 dp circle every mask shows, held to 300 px like the mark (android_place).
ANDROID_BAND = Band(672, 69, 728, safe=300)


def body_band(size, half):
    """The iPhone's band laid on a tile's body, a square of `half` each side of a `size` px canvas's centre (the desktop's squircles)."""
    top, k = size / 2 - half, 2 * half / 1024
    return Band(top + IOS_BAND.top * k, IOS_BAND.em * k, top + IOS_BAND.cy * k)


def draw_band(img, word, colour, band, ss=4):
    """`img` (square) with the band and `word` on it in white. The letters are the repository's own Inter, drawn `ss` times larger one by one (the
    tracking added to each advance) and scaled down, so the picture reads no font of the machine's."""
    size = img.width
    assert img.size == (size, size), "a channel band is laid out on a square canvas"
    out = img.convert("RGBA")
    cover = Image.new("L", (size * ss, size * ss), 0)
    ImageDraw.Draw(cover).rectangle([0, round(band.top * ss), size * ss, size * ss], fill=255)
    _ink(out, colour, cover.reduce(ss), 1.0)
    font = ImageFont.truetype(str(CHANNEL_FONT), band.em * ss, layout_engine=ImageFont.Layout.BASIC)
    track, pad = CHANNEL_TRACKING * band.em * ss, math.ceil(band.em * ss)
    advances = [font.getlength(ch) for ch in word]
    strip = Image.new("L", (math.ceil(sum(advances) + track * len(word)) + 2 * pad, 2 * pad), 0)
    draw, x = ImageDraw.Draw(strip), pad
    for ch, advance in zip(word, advances):
        draw.text((x, 1.5 * pad), ch, font=font, fill=255, anchor="ls")
        x += advance + track
    ink = strip.crop(strip.getbbox())
    at = (round(size / 2 * ss - ink.width / 2), round(band.cy * ss - ink.height / 2))
    box = (at[0] / ss, at[1] / ss, (at[0] + ink.width) / ss, (at[1] + ink.height) / ss)
    far = max(math.dist((bx, by), (size / 2, size / 2)) for bx in box[::2] for by in box[1::2])
    assert far <= band.safe, f"{word} leaves the adaptive icon's safe zone: {far:.0f} px from the centre, {band.safe} allowed"
    mask = Image.new("L", (size * ss, size * ss), 0)
    mask.paste(ink, at)
    _ink(out, (255, 255, 255), mask.reduce(ss), 1.0)
    return out


def _channel_png(base, word, colour, band):
    def make(logo):
        import io

        img = Image.open(io.BytesIO(base(logo)))
        return png_bytes(draw_band(img, word, colour, band).convert(img.mode))

    return make


for _channel, _word, _rgb in CHANNELS:
    _at, _hex = f"{APP_IMAGES}/channels/{_channel}", "#{:02X}{:02X}{:02X}".format(*_rgb)
    _for = f"for the {_channel} channel's builds"
    _band = (f"a {_hex} band across its bottom 22% carrying {_word} in white Inter SemiBold, tracked, a little above the band's middle; "
             "the OS draws the rounded mask")
    for _file, _role, _base in (("icon.png", "Expo's `icon`", _tile_png(1024)), ("ios-icon-light.png", "iOS app icon in light mode", _sky_tile_png(DAY)),
                                ("ios-icon-dark.png", "iOS app icon in dark mode", _sky_tile_png(NIGHT))):
        file_target(f"{_at}/{_file}", "PNG (RGB, no alpha)", "1024x1024", f"{_role} {_for} (app.config.ts picks it)", f"{_file} with {_band}")(
            _channel_png(_base, _word, _rgb, IOS_BAND))
    file_target(f"{_at}/android-icon-foreground.png", "PNG (RGBA)", "1024x1024",
                f"Android adaptive icon, foreground layer, {_for} (app.config.ts; the background and monochrome layers are production's)",
                f"android-icon-foreground.png with a {_hex} band from {ANDROID_BAND.top} px to the layer's bottom edge, edge to edge so every mask "
                f"shows it, carrying {_word} in white Inter SemiBold; the safe-zone check asserts the whole word sits inside the 66 dp circle")(
        _channel_png(_android_fg, _word, _rgb, ANDROID_BAND))


@file_target(f"{APP_IMAGES}/favicon.png", "PNG (RGBA)", "96x96", "Expo web favicon and its manifest icon",
             "the mark alone on transparent, 92% of the height, so it reads on a light or a dark tab strip")
def _favicon(logo):
    size = (96, 96)
    return png_bytes(draw_mark(logo, place_mark(logo, size, height=0.92), size))


@file_target(f"{APP_IMAGES}/splash-icon.png", "PNG (RGBA)", "456x514", "Launch screen (expo-splash-screen, drawn 76 pt wide)",
             "the logo's own viewBox filling the canvas (182:205), so it is the in-app LogoMark's first frame pixel for pixel (design/splash.ts)")
def _splash(logo):
    size = (456, 514)
    return png_bytes(draw_mark(logo, place_viewbox(logo, size), size))


NOTIFY = "apps/app/modules/sylo-notify/android/src/main/res"
# Android draws a status-bar icon in a 24 dp box: 24, 36, 48, 72 and 96 px at the five densities.
for _dpi, _px in (("mdpi", 24), ("hdpi", 36), ("xhdpi", 48), ("xxhdpi", 72), ("xxxhdpi", 96)):

    def _status(px):
        def make(logo):
            size = (px, px)
            return png_bytes(draw_mark(logo, place_mark(logo, size, height=0.92), size, mode="mono"))

        return make

    file_target(f"{NOTIFY}/drawable-{_dpi}/ic_stat_sylo.png", "PNG (RGBA)", f"{_px}x{_px}", f"Android status-bar notification icon ({_dpi})",
                "one colour (white) silhouette filling the 24 dp box (92% of the height, 1 dp of padding), the seam knocked out and thickened for the size")(_status(_px))

EXT = "apps/extension/icons"
for _px, _tall in ((16, 0.94), (32, 0.94), (48, 0.94), (128, 0.75)):

    def _ext(px, tall):
        def make(logo):
            size = (px, px)
            return png_bytes(draw_mark(logo, place_mark(logo, size, height=tall), size))

        return make

    file_target(f"{EXT}/icon-{_px}.png", "PNG (RGBA)", f"{_px}x{_px}", "Chrome extension: toolbar, extensions page, Web Store listing" if _px == 128 else "Chrome extension: toolbar and extensions page",
                f"the mark alone on transparent, {int(_tall * 100)}% of the height" + (" (the store's 96 px of artwork in 16 px of padding)" if _px == 128 else ""))(_ext(_px, _tall))


def channel_band(face, half, channel):
    """`face` with a channel's band (a CHANNELS entry, or None for the app's own icon) on its body: the iPhone's, scaled to the body and clipped
    by its squircle. Its word is drawn at about the 1024 px tile's scale at every size, so a small icon shows it as the phones' shrunk icon does."""
    if channel is None:
        return face
    _, word, colour = channel
    return draw_band(face, word, colour, body_band(face.width, half), ss=max(4, 1024 // face.width))


def desktop_tile(logo, size, channel=None):
    """Windows and Linux: a squircle that fills the canvas, a pixel or two in from its edge, its face the Mac's dusk (sky_face)."""
    inset = max(0.5, size * 0.02)
    half = size / 2 - inset
    body = squircle_mask(size, half)
    img = sky_face(size, half, DUSK)
    plc = place_mark(logo, (size, size), height=SKY_FILL / TILE_FILL * tile_fill(size) * 2 * half / size, cy=TILE_CY)
    check_inside_tile(logo, plc, size, half, f"the {size} px desktop icon")
    mark_on_sky(img, logo, plc, size, DUSK)
    img = channel_band(img, half, channel)
    img.putalpha(body)
    return img


def mac_icon(logo, size, channel=None):
    """macOS: the grid's squircle at 80.5% of the canvas, its face the website's dusk (sky_face), a light hairline edge, and a soft shadow."""
    half = size * MAC_BODY / 2
    body = squircle_mask(size, half)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    shadow = Image.new("L", (size, size), 0)
    shadow.paste(body, (0, round(size * 12 / 1024)))
    shadow = shadow.filter(ImageFilter.GaussianBlur(size * 14 / 1024)).point(lambda v: int(v * 0.30))
    black = Image.new("RGBA", (size, size), (0, 0, 0, 255))
    black.putalpha(shadow)
    canvas.alpha_composite(black)
    face = sky_face(size, half, DUSK)
    plc = place_mark(logo, (size, size), height=SKY_FILL / TILE_FILL * tile_fill(size) * MAC_BODY, cy=TILE_CY)
    check_inside_tile(logo, plc, size, half, f"the {size} px Mac icon")
    mark_on_sky(face, logo, plc, size, DUSK)
    face = channel_band(face, half, channel)
    edge_in = squircle_mask(size, half - max(0.6, size * 2 / 1024))
    rim = np.clip(np.array(body, np.int16) - np.array(edge_in, np.int16), 0, 255).astype(np.uint8)
    edge = Image.new("RGBA", (size, size), (255, 255, 255, 255))
    edge.putalpha(Image.fromarray(rim, "L").point(lambda v: int(v * 0.18)))
    face.alpha_composite(edge)
    canvas.alpha_composite(Image.composite(face, Image.new("RGBA", (size, size), (0, 0, 0, 0)), body))
    return canvas


ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
DESKTOP = "apps/desktop/src-tauri/icons"


def _png256(channel):
    return lambda logo: png_bytes(desktop_tile(logo, 256, channel))


def _ico(channel):
    def make(logo):
        import io

        layers = {s: desktop_tile(logo, s, channel) for s in ICO_SIZES}
        buf = io.BytesIO()
        layers[256].save(buf, "ICO", sizes=[(s, s) for s in ICO_SIZES], append_images=[layers[s] for s in ICO_SIZES if s != 256])
        return buf.getvalue()

    return make


def _icns(channel):
    def make(logo):
        if shutil.which("iconutil") is None:
            return None
        with tempfile.TemporaryDirectory() as scratch:
            iconset = Path(scratch) / "Sylo.iconset"
            iconset.mkdir()
            made = {}
            for name, size in (("16x16", 16), ("16x16@2x", 32), ("32x32", 32), ("32x32@2x", 64), ("128x128", 128), ("128x128@2x", 256),
                               ("256x256", 256), ("256x256@2x", 512), ("512x512", 512), ("512x512@2x", 1024)):
                made.setdefault(size, mac_icon(logo, size, channel))
                made[size].save(iconset / f"icon_{name}.png")
            out = Path(scratch) / "icon.icns"
            subprocess.run(["iconutil", "--convert", "icns", "--output", str(out), str(iconset)], check=True)
            return out.read_bytes()

    return make


# Staging's and dev's apps install beside production's, so their icons are production's with the phones' channel band (CHANNELS) across the
# body: tauri.<channel>.json and the macOS bundle step read icons/<channel>/, and an owner's build (tools/ci/rust_checks.py) wears dev's.
for _channel in (None,) + CHANNELS:
    if _channel is None:
        _dir, _which, _band = DESKTOP, "the app's", ""
    else:
        _dir, _which = f"{DESKTOP}/{_channel[0]}", f"the {_channel[0]} channel's"
        _band = (f"; with the phone icons' band in {'#{:02X}{:02X}{:02X}'.format(*_channel[2])} across the body's bottom 22% carrying {_channel[1]} in "
                 "white Inter SemiBold, clipped by the squircle, its word drawn at about the 1024 px tile's scale at every size")
    file_target(f"{_dir}/icon.png", "PNG (RGBA)", "256x256", f"Tauri window icon and the Linux menu entry ({_which})",
                f"the mark, 70% of the tile's height, over a soft shadow on the website's dusk, in a squircle that fills the canvas{_band}")(_png256(_channel))
    file_target(f"{_dir}/icon.ico", "ICO", "16 24 32 48 64 128 256",
                f"Windows executable and installer ({_which})" if _channel is None else
                f"Windows executable, its shortcuts and its entry in Apps ({_which}; its setup and uninstaller keep tauri.conf.json's nsis icons, the app's)",
                f"the same dusk tile drawn natively at each of seven sizes (stars from 128 px), so the 16 px entry keeps a legible mark{_band}")(_ico(_channel))
    file_target(f"{_dir}/icon.icns", "ICNS", "16 to 1024 (ten iconset members)", f"macOS app icon ({_which})",
                "Apple's grid: an 824 pt squircle on a 1024 pt canvas with a soft shadow, its face the website's dusk (stars from 128 px), the mark 70% of "
                f"the body's height, drawn at each size natively{_band} (needs iconutil, so macOS only)")(_icns(_channel))


# --- text blocks inside source files ---------------------------------------------------------------------------------------------------------

BLOCKS: list[Target] = []


def block_target(path, block_id, size, role, recipe):
    def deco(fn):
        t = Target(path, "block", "text", size, role, recipe, produce=fn)
        t.block_id = block_id
        BLOCKS.append(t)
        return fn

    return deco


def f(v, places=3):
    s = f"{v:.{places}f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def path_data(subpaths):
    out = []
    for segs in subpaths:
        for seg in segs:
            if seg[0] in "ML":
                out.append(f"{seg[0]}{f(seg[1][0])} {f(seg[1][1])}")
            elif seg[0] == "C":
                out.append("C" + " ".join(f"{f(p[0])} {f(p[1])}" for p in seg[1:]))
            else:
                out.append("Z")
    return "".join(out)


def const_str(name: str, value: str) -> str:
    """`const NAME = "value";` as Biome (line width 160) lays it out: on a line of its own when it will not fit."""
    one = f'const {name} = "{value}";'
    return one if len(one) <= 160 else f'const {name} =\n  "{value}";'


def mirror_average(points, axis):
    """Each point averaged with the mirror image (about x = axis) of the point nearest that image: a shape that is even to within its drawing error becomes exactly even."""
    out = []
    for x, y in points:
        qx, qy = min(points, key=lambda q: (q[0] - (2 * axis - x)) ** 2 + (q[1] - y) ** 2)
        out.append(((x + 2 * axis - qx) / 2, (y + qy) / 2))
    return out


def skeleton(logo: Logo):
    """The seam as a stroke skeleton, for the opening glow and the facets: arm tips, the apex where they meet, the stem's foot."""
    pts = np.array([p for layer in logo.seam for poly in layer.polys for p in poly])
    cx = (logo.bbox[0] + logo.bbox[2]) / 2
    left = pts[pts[:, 0] < pts[:, 0].min() + 3].mean(axis=0)
    right = pts[pts[:, 0] > pts[:, 0].max() - 3].mean(axis=0)
    foot = (cx, pts[:, 1].max() - 2.0)
    top = pts[np.abs(pts[:, 0] - cx) < 1.5][:, 1].min()
    apex = (cx, top + 4.0)
    return tuple(left), apex, tuple(right), foot


def _tsx_marker(path, block_id):
    return f"// BEGIN GENERATED logo:{block_id}", f"// END GENERATED logo:{block_id}"


@block_target("apps/app/src/fx/LogoMark.tsx", "logomark", "n/a", "In-app logo (sign-in, arrival, connect sheet, key forge): the animated three-facet mark",
              "the shield path, the seam path, the seam skeleton and three clip regions (top, left, right) cut along the seam's arms and stem")
def _logomark(logo):
    shield = path_data(logo.body[0].subpaths)
    seam = path_data([sp for layer in logo.seam for sp in layer.subpaths])
    (lx, ly), (ax, ay), (rx, ry), (fx, fy) = skeleton(logo)
    k = (ay - ly) / (ax - lx)
    far_l, far_r = lx - 40, rx + 40
    yl, yr = ay - k * (ax - far_l), ay - k * (far_r - ax)
    vb = logo.viewbox
    top, bottom = vb[1] - 20, vb[1] + vb[3] + 20
    lines = [
        f"const VB = \"{' '.join(f(v) for v in vb)}\";",
        f"const VB_W = {f(vb[2])};",
        f"const ASPECT = {f(vb[3])} / {f(vb[2])};",
        const_str("SHIELD", shield),
        const_str("SEAM", seam),
        "// The seam as a stroke skeleton (for the glow), run out past the shield on every side (the glow is clipped to the shield), so a gap anywhere along an",
        "// opening seam, including below the stem and beyond the arms' tips, has light in it.",
        f"const SEAM_LINE = \"M{f(far_l)} {f(yl)}L{f(ax)} {f(ay)}L{f(far_r)} {f(yr)}M{f(ax)} {f(ay)}L{f(ax)} {f(bottom)}\";",
        "// The three facets are the shield clipped to the regions the seam's arms and stem divide the plane into.",
        f"const TOP = \"M{f(far_l)} {f(top)}L{f(far_r)} {f(top)}L{f(far_r)} {f(yr)}L{f(ax)} {f(ay)}L{f(far_l)} {f(yl)}Z\";",
        f"const LEFT = \"M{f(far_l)} {f(yl)}L{f(ax)} {f(ay)}L{f(ax)} {f(bottom)}L{f(far_l)} {f(bottom)}Z\";",
        f"const RIGHT = \"M{f(ax)} {f(ay)}L{f(far_r)} {f(yr)}L{f(far_r)} {f(bottom)}L{f(ax)} {f(bottom)}Z\";",
        "// Below the seam's foot the shield never parts (a real crease ends), so that part is drawn whole, under the facets, at every point of the opening.",
        f"const BELOW = \"M-1000 {f(fy - 6)}H1000V1000H-1000Z\";",
    ]
    return "\n".join(lines) + "\n"


@block_target("apps/app/src/ui/WaxSeal.tsx", "waxseal", "n/a", "In-app logo pressed into the clay wax seal (key cards, envelope)",
              "the shield path and the seam path, with the transform that fits the shield 34 units tall in the seal's 100 unit box")
def _waxseal(logo):
    shield = path_data(logo.body[0].subpaths)
    seam = path_data([sp for layer in logo.seam for sp in layer.subpaths])
    vb = logo.viewbox
    lines = [
        const_str("SHIELD", shield),
        const_str("SEAM", seam),
        f"// viewBox {' '.join(f(v) for v in vb)} -> scale so the shield is 34 tall, centred on (50, 51)",
        f"const S = 34 / {f(vb[3])};",
        f"const SHIELD_T = `translate(${{50 - ({f(vb[2])} * S) / 2}} ${{51 - 34 / 2}}) scale(${{S}}) translate(-{f(vb[0])} -{f(vb[1])})`;",
    ]
    return "\n".join(lines) + "\n"


def inline_svg(logo: Logo, gid: str, attrs: str) -> str:
    src = re.sub(r"<title>.*?</title>", "", logo.source.strip())
    src = src.replace("sylo-mark-g", gid).replace(' xmlns="http://www.w3.org/2000/svg"', "", 1)
    return src.replace("<svg ", f"<svg {attrs} ", 1)


@block_target("apps/link/src/download-page.ts", "mark", "36x40 (CSS)", "sylo.im/download (the link Worker's page): the inline mark",
              "the source SVG, inlined (the page may load nothing), its gradient id renamed")
def _download(logo):
    svg = inline_svg(logo, "mark", 'class="mark" width="36" height="40" role="img" aria-label="Sylo"')
    return f"const MARK = `{svg}`;\n"


@block_target("apps/api/src/mail/mark.ts", "mail", "32x36 (CSS), drawn at 96x108", "Every email Sylo sends: the mark in its header, carried inline (cid:)",
              "the logo's own viewBox filling a 96x108 PNG on transparent, base64, attached to each email so it loads nothing from a server")
def _mail(logo):
    size = (96, 108)
    data = base64.b64encode(png_bytes(draw_mark(logo, place_viewbox(logo, size), size))).decode("ascii")
    # Its own line under the name, the suppression on the string itself: Biome reads the base64 as a high-entropy secret.
    return f'const MARK_PNG =\n  // biome-ignore lint/security/noSecrets: a PNG of the logo, not a secret.\n  "{data}";\n'


@block_target("apps/desktop/src-tauri/src/hands/menu_bar.rs", "menubar", "36x36 template glyph (code)", "macOS menu bar item, all four states (drawn in Rust from these numbers)",
              "the shield's rim as cubics (arcs converted), the seam as a flattened polygon, and the scale that centres it in the 36 px glyph")
def _menubar(logo):
    segs = logo.body[0].subpaths[0]
    start = segs[0][1]
    rim, here = [], start
    for seg in segs[1:]:
        if seg[0] == "L":
            rim.append((seg[1], seg[1], seg[1]))
            here = seg[1]
        elif seg[0] == "C":
            rim.append((seg[1], seg[2], seg[3]))
            here = seg[3]
    if here != start:
        rim.append((start, start, start))
    x0, y0, x1, y1 = logo.bbox
    cx = (x0 + x1) / 2
    # The glyph must be even (a test holds mirrored pixels to within 16 of 255), and a drawn mark is rarely mirror-exact to a tenth of a unit:
    # every point is averaged with its nearest mirror image about the shield's axis.
    flat = [start] + [p for row in rim for p in row]
    flat = mirror_average(flat, cx)
    start, rim = flat[0], [tuple(flat[1 + 3 * i : 4 + 3 * i]) for i in range(len(rim))]
    seam = mirror_average([p for layer in logo.seam for poly in flatten(layer.subpaths, steps=6) for p in poly], cx)
    # The seam polygon without the repeated end point.
    fmt = lambda p: f"({p[0]:.1f}, {p[1]:.1f})"  # Rust wants a float literal: 386.0, not 386
    lines = [
        "// The shield's rim is cubics from the start, each from the end of the one before (a straight side has both controls at its end); the",
        "// fold is the seam as a polygon, knocked out of the shield when it is filled and inked when it is an outline. Both are about x = " + f"{cx:.1f}" + ".",
        f"const START: (f32, f32) = {fmt(start)};",
        f"const RIM: [[(f32, f32); 3]; {len(rim)}] = [",
        *[f"    [{fmt(a)}, {fmt(b)}, {fmt(c)}]," for a, b, c in rim],
        "];",
        f"const FOLD: [(f32, f32); {len(seam)}] = [",
        *[f"    {fmt(p)}," for p in seam],
        "];",
        "// Glyph pixels per unit of the mark, and where the mark's top centre lands: centred, the shield about 28.5 by 32 pixels.",
        "const SCALE: f32 = 0.16;",
        f"const ORIGIN: (f32, f32) = (18.0 - {cx:.1f} * SCALE, 2.0 - {y0:.1f} * SCALE);",
    ]
    return "\n".join(lines) + "\n"


BLOCK_RE = lambda bid: re.compile(r"(?P<head>^[^\n]*BEGIN GENERATED logo:" + re.escape(bid) + r"[^\n]*\n)(?P<body>.*?)(?P<tail>^[^\n]*END GENERATED logo:" + re.escape(bid) + r"[^\n]*$)",
                                  re.S | re.M)


def sha(data: bytes | str) -> str:
    return hashlib.sha256(data.encode() if isinstance(data, str) else data).hexdigest()


def write_text(path: Path, text: str):
    # The repository's text is UTF-8 with LF endings: a text-mode write would give CRLF on Windows.
    path.write_text(text, encoding="utf-8", newline="\n")


# Files that carry a copy of the logo but cannot be made here, listed in the map for whoever swaps the logo.
MANUAL = [
    ("iOS and Android home-screen icons already installed", "Launchers cache the icon: a new build shows the new one after an update, but an installed APK or an iOS install keeps drawing its icon until it is replaced (Android: reinstall or update; iOS: update)."),
    ("The Android launcher icon, to see it", "It only changes in a new native build (`expo prebuild` writes it into mipmap resources from the files above), so a JS bundle alone never shows it. EAS builds do this."),
    ("iOS tinted icon variant", "None is drawn: iOS makes the tinted icon from the light one. The light and dark ones are ios-icon-light.png and ios-icon-dark.png (app.json ios.icon)."),
    ("Chrome Web Store listing art: icon-128, the 440x280 small tile, the 1400x560 marquee and the 1280x800 screenshots", "Uploaded by hand in the store's dashboard, from the icons-publish kit (outside the repository: `sylo-cloud-notes/jack-2026-10-23/icons-publish/`). The kit also holds copies of this repository's extension icons (`assets/extension/`, `store-build/dist/icons/` and inside the zip) and of the Mac `icon.icns` (`assets/mac/`); all of them were refreshed by hand on 2026-10-24 and will go stale on the next swap. The tile, the marquee and the two screenshots that show the popup header (02-connected, 03-scan-to-approve) are old art with the mark painted over: `listing/tools/patch_kit.py` and `patch_shots*.py` there do it from this repository's SVG (they inpaint the old mark's rectangle and draw the new mark at the same size and centre; a new logo of a different shape needs the art redrawn). Screenshot 01 shows the app's web window with no mark."),
    ("App Store Connect and Play Console listing icons", "The App Store takes its icon from the build (ios-icon-light.png). Play Console's 512 px listing icon is uploaded by hand: assets/brand/play-store-icon.png."),
    ("macOS Dock and Finder icon caches", "macOS caches app icons by bundle id; an installed Sylo.app shows the old icon until the cache refreshes (`killall Dock`, or a reinstall)."),
    ("The Linux .deb and AppImage icon, and the installed .app / .exe icons", "Built from `icons/icon.png` and the .ico/.icns at release time by tools/ci/rust.sh; nothing is checked in."),
    ("The marketing site (sylo.im) and its favicon, apple-touch icon, PWA icons and og.png", "A separate repository, hypersonic-laboratories/sylo-site, with its own copy of this script and its own LOGO-MAP."),
    ("GitHub social preview, org and bot avatars, Slack and Plane app icons", "Set in each service's own settings."),
    ("Hedgehog mascot, connector and third-party logos, the clay shield object, the Mepedia mark", "Not the Sylo logo; left alone on purpose."),
]


def build_all(logo: Logo, out_root: Path):
    """Draw every target under out_root. Returns (entries, incomplete)."""
    entries, incomplete = [], []
    for t in TARGETS:
        data = t.produce(logo)
        dest = out_root / t.path
        if data is None:
            incomplete.append(t.path)
            dest_existing = ROOT / t.path
            digest = sha(dest_existing.read_bytes()) if dest_existing.exists() else ""
        else:
            # Pillow and zlib builds encode the same pixels to different bytes: a checked-in file showing exactly this picture is kept as it is.
            kept = ROOT / t.path
            if kept.exists() and _same_picture(t.path, data, kept):
                data = kept.read_bytes()
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            digest = sha(data)
        entries.append(entry(t, digest))
    for t in BLOCKS:
        text = t.produce(logo)
        file = ROOT / t.path
        src = file.read_text(encoding="utf-8")
        m = BLOCK_RE(t.block_id).search(src)
        if not m:
            raise SystemExit(f"{t.path} has no BEGIN/END GENERATED logo:{t.block_id} markers")
        new = src[: m.start("body")] + text + src[m.end("body") :]
        dest = out_root / t.path
        dest.parent.mkdir(parents=True, exist_ok=True)
        write_text(dest, new)
        entries.append(entry(t, sha(text), block_id=t.block_id))
    return entries, incomplete


def entry(t: Target, digest: str, block_id=None) -> dict:
    d = {"path": t.path, "kind": t.kind, "format": t.fmt, "size": t.size, "role": t.role, "recipe": t.recipe, "sha256": digest}
    if block_id:
        d["block"] = block_id
    return d


def write_map(logo: Logo, entries, incomplete, retired):
    doc = {
        "source": {"path": "assets/brand/sylo-logo.svg", "sha256": sha(SOURCE.read_bytes()), "viewBox": " ".join(f(v) for v in logo.viewbox)},
        "generator": "tools/make-logo.py",
        "incomplete": incomplete,
        "targets": entries,
        "notGenerated": [{"what": a, "why": b} for a, b in MANUAL],
        "retired": retired,
    }
    write_text(MAP_JSON, json.dumps(doc, indent=2) + "\n")
    lines = [
        "# Logo map",
        "",
        "Every place the Sylo logo (the shield with the white Y seam) is drawn in this repository, generated from one file. **Generated by",
        "`tools/make-logo.py`; do not edit by hand.** The same content, machine-readable, is in `LOGO-MAP.json`.",
        "",
        "**To swap the logo:** replace `assets/brand/sylo-logo.svg`, run `python3 -I tools/make-logo.py` (needs Pillow, numpy and, for the",
        ".icns files, macOS), review the diff, commit. `pnpm vitest run tools/src/brand-logo.test.ts` fails if a target or the source drifts from",
        "this map, or if a retired logo's hash comes back.",
        "",
        f"Source: `assets/brand/sylo-logo.svg`, sha256 `{doc['source']['sha256'][:16]}...`, viewBox `{doc['source']['viewBox']}`.",
        "",
        "## Targets",
        "",
        "| Path | Format | Size | Used for | How it is made |",
        "|---|---|---|---|---|",
    ]
    for e in entries:
        what = e["path"] + (f" (block `{e['block']}`)" if e["kind"] == "block" else "")
        lines.append(f"| `{what}` | {e['format']} | {e['size']} | {e['role']} | {e['recipe']} |")
    lines += ["", "## Not generated here", "", "These carry the logo but are not files this script can write. A swap needs someone to do each of them.", ""]
    lines += [f"- **{a}.** {b}" for a, b in MANUAL]
    lines += ["", "## Retired marks", "", "Hashes of the files the old shield-cube was shipped in, so the test can fail if one comes back (`retired` in `LOGO-MAP.json`).", "",
              f"{len(retired['sha256'])} file hashes and {len(retired['signatures'])} text signatures.", ""]
    write_text(MAP_MD, "\n".join(lines))


def load_retired():
    if MAP_JSON.exists():
        return json.loads(MAP_JSON.read_text(encoding="utf-8")).get("retired", {"sha256": {}, "signatures": []})
    return {"sha256": {}, "signatures": []}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="draw to a scratch folder and fail if a checked-in target differs")
    args = ap.parse_args()
    logo = parse_svg(SOURCE)
    retired = load_retired()
    if args.check:
        with tempfile.TemporaryDirectory() as scratch:
            entries, incomplete = build_all(logo, Path(scratch))
            bad = []
            for e in entries:
                if e["path"].endswith(".icns"):
                    continue
                new, old = Path(scratch) / e["path"], ROOT / e["path"]
                if e["kind"] == "block":
                    same = new.read_text(encoding="utf-8") == old.read_text(encoding="utf-8")
                elif e["path"].endswith(".ico"):
                    same = _ico_same(new, old)
                else:
                    same = _same_png(new, old)
                if not same:
                    bad.append(e["path"])
            if bad:
                print("drifted from assets/brand/sylo-logo.svg:\n  " + "\n  ".join(bad), file=sys.stderr)
                return 1
            print(f"{len(entries)} targets match the source (the .icns files are held by hash only: checking them needs iconutil)")
            return 0
    entries, incomplete = build_all(logo, ROOT)
    write_map(logo, entries, incomplete, retired)
    print(f"drew {len(entries) - len(incomplete)} targets" + (f"; left as they were, no iconutil: {', '.join(incomplete)}" if incomplete else ""))
    return 1 if incomplete else 0


def _same_picture(path: str, new: bytes, old: Path) -> bool:
    import io

    if path.endswith(".ico"):
        return _ico_same(io.BytesIO(new), old, tol=0)
    return path.endswith(".png") and Image.open(io.BytesIO(new)).mode == Image.open(old).mode and _same_png(io.BytesIO(new), old, tol=0)


def _ico_same(a, b: Path, tol=2) -> bool:
    if not b.exists():
        return False
    ia, ib = Image.open(a), Image.open(b)
    if sorted(ia.ico.sizes()) != sorted(ib.ico.sizes()):
        return False
    return all(int(np.abs(np.asarray(ia.ico.getimage(s).convert("RGBA"), np.int16) - np.asarray(ib.ico.getimage(s).convert("RGBA"), np.int16)).max()) <= tol
               for s in ia.ico.sizes())


def _same_png(a, b: Path, tol=2) -> bool:
    if not b.exists():
        return False
    ia, ib = Image.open(a).convert("RGBA"), Image.open(b).convert("RGBA")
    return ia.size == ib.size and int(np.abs(np.asarray(ia, np.int16) - np.asarray(ib, np.int16)).max()) <= tol


if __name__ == "__main__":
    sys.exit(main())
