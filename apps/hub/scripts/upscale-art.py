#!/usr/bin/env python3
"""Makes the high-resolution clay masters in apps/hub/art/ from the app's small clay sprites (apps/app/assets), for the Hub's pictures and story cards.

    FAL_KEY=... python3 -I apps/hub/scripts/upscale-art.py [work-dir]      (macOS, for the Vision matte; `swiftc` must be on the path)

Only needed to make the masters again: `pictures.py` builds every Hub picture from the checked-in masters alone and needs no key.

For each sprite listed in SPRITES: it is put on plain white (the way the set was first drawn), brought up to at least 256 px, sent to fal's Recraft Crisp Upscale
(`fal-ai/recraft/upscale/crisp`, 4x, so 1024 px from a 256 px input; the same objects, with their edges and shading redrawn sharp), the result is matted with Apple
Vision's foreground instance mask (`matte.swift`, as the clay set itself was), its colour is brought back to the sprite's own mean colour, and it is written as a
1024 px square WebP with alpha. The framing of the sprite is not changed, so a master sits in its square exactly where the sprite does. fal's answers are kept in
the work directory, so a second run costs nothing.
"""

from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image, ImageChops, ImageFilter

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parents[1] / "app" / "assets"
ART = HERE.parent / "art"
MASTER = 1024
MODEL = "fal-ai/recraft/upscale/crisp"

SPRITES = [
    "clay/task-flight", "clay/task-hotel", "clay/task-table", "clay/task-tickets", "clay/task-appointment", "clay/task-inbox", "clay/task-price",
    "clay/chats", "clay/tool-log", "clay/context", "clay/move", "clay/people", "clay/ask-first", "clay/home-computer",
    "topics/laptop", "topics/recycle", "topics/plane", "topics/sun", "topics/travel", "topics/calendar", "topics/shop", "topics/map", "topics/food",
]


def fal(payload: dict) -> bytes:
    headers = {"Authorization": "Key " + os.environ["FAL_KEY"], "Content-Type": "application/json"}
    request = urllib.request.Request(f"https://queue.fal.run/{MODEL}", json.dumps(payload).encode(), headers)
    job = json.load(urllib.request.urlopen(request))
    while True:
        status = json.load(urllib.request.urlopen(urllib.request.Request(job["status_url"], headers=headers)))
        if status["status"] == "COMPLETED":
            break
        if status["status"] not in ("IN_QUEUE", "IN_PROGRESS"):
            raise RuntimeError(str(status)[:200])
        time.sleep(2)
    result = json.load(urllib.request.urlopen(urllib.request.Request(job["response_url"], headers=headers)))
    return urllib.request.urlopen(result["image"]["url"]).read()


def upscaled(name: str, work: Path) -> Image.Image:
    cached = work / (name.replace("/", "__") + ".png")
    if not cached.exists():
        sprite = Image.open(ASSETS / (name + ".webp")).convert("RGBA")
        white = Image.new("RGBA", sprite.size, (255, 255, 255, 255))
        white.alpha_composite(sprite)
        rgb = white.convert("RGB")
        if rgb.width < 256:
            rgb = rgb.resize((256, 256), Image.Resampling.LANCZOS)
        buffer = io.BytesIO()
        rgb.save(buffer, "PNG")
        cached.write_bytes(fal({"image_url": "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()}))
    return Image.open(cached).convert("RGB")


def matte(rgb: Image.Image, work: Path, name: str, sprite: Image.Image) -> Image.Image:
    tool = work / "matte"
    if not tool.exists():
        subprocess.run(["swiftc", "-O", str(HERE / "matte.swift"), "-o", str(tool)], check=True)
    source, mask = work / (name.replace("/", "__") + ".png"), work / (name.replace("/", "__") + ".mask.png")
    subprocess.run([str(tool), str(source), str(mask)], check=True)
    alpha = Image.open(mask).convert("L").resize(rgb.size, Image.Resampling.BICUBIC)
    # the edge in two pixels (the white it was drawn on bleeds into it), then softened a little
    alpha = alpha.filter(ImageFilter.MinFilter(5))
    # Vision takes a pale part of an object (a cream calendar body) for the white behind it: whatever the sprite's own matte holds solid stays
    solid = sprite.getchannel("A").resize(rgb.size, Image.Resampling.BICUBIC).point(lambda v: 255 if v > 250 else 0).filter(ImageFilter.MinFilter(5))
    return ImageChops.lighter(alpha, solid).filter(ImageFilter.GaussianBlur(1.1))


def tinted_like(rgb: Image.Image, alpha: Image.Image, sprite: Image.Image) -> Image.Image:
    """The master's mean colour (over the solid part of the object) moved to the sprite's own, so the upscaler's small shifts of tone do not show."""
    small = rgb.resize(sprite.size, Image.Resampling.BOX)
    weight = Image.eval(sprite.getchannel("A"), lambda v: 255 if v > 245 else 0)
    inner = Image.eval(alpha.resize(sprite.size, Image.Resampling.BOX), lambda v: 255 if v > 245 else 0)
    both = ImageChops.multiply(weight, inner)
    pixels = max(1, sum(both.histogram()[255:]))
    gains = []
    for channel in range(3):
        mine = sum(v * c for v, c in enumerate(ImageChops.multiply(small.getchannel(channel), both).histogram())) / pixels
        theirs = sum(v * c for v, c in enumerate(ImageChops.multiply(sprite.getchannel(channel), both).histogram())) / pixels
        gains.append(min(1.08, max(0.92, theirs / mine)) if mine else 1.0)
    return Image.merge("RGB", [rgb.getchannel(i).point(lambda v, g=gains[i]: min(255, round(v * g))) for i in range(3)])


def main() -> None:
    work = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/tmp/hub-art-work/upscale")
    work.mkdir(parents=True, exist_ok=True)
    ART.mkdir(exist_ok=True)
    for name in SPRITES:
        sprite = Image.open(ASSETS / (name + ".webp")).convert("RGBA")
        rgb = upscaled(name, work)
        alpha = matte(rgb, work, name, sprite)
        rgb = tinted_like(rgb, alpha, sprite)
        master = Image.merge("RGBA", (*rgb.split(), alpha)).resize((MASTER, MASTER), Image.Resampling.LANCZOS)
        out = ART / (name.replace("/", "-") + ".webp")
        master.save(out, "WEBP", quality=92, alpha_quality=100, method=6)
        print(f"{name} -> {out.name} {out.stat().st_size}")


if __name__ == "__main__":
    main()
