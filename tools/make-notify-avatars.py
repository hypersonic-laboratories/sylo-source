#!/usr/bin/env python3
"""The Sylo avatars a notification draws on Android: one square 192 px portrait per creature (apps/app/assets/creatures/<id>/idle.light.webp, 8% off
each side so the face fills the circle), at modules/sylo-notify/.../res/drawable-nodpi/sylo_avatar_<id>.png. The notifier cuts the circle itself
(NoticeNotifier.kt), so a portrait stays a plain square here. The ids are the creatures of src/presence/rig/species.ts.

    python3 tools/make-notify-avatars.py
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CREATURES = ROOT / "apps/app/assets/creatures"
OUT = ROOT / "apps/app/modules/sylo-notify/android/src/main/res/drawable-nodpi"
IDS = ("hedgehog", "fox", "bear", "bunny", "owl", "penguin")
SIDE = 192
TRIM = 0.08

for each in IDS:
    art = Image.open(CREATURES / each / "idle.light.webp").convert("RGB")
    cut = round(art.width * TRIM)
    art.crop((cut, cut, art.width - cut, art.height - cut)).resize((SIDE, SIDE), Image.LANCZOS).save(OUT / f"sylo_avatar_{each}.png", optimize=True)
