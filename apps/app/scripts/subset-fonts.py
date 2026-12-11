#!/usr/bin/env python3
"""Cut the web build's fonts to what the app draws, as woff2.

The web export used to ship the whole Material Symbols font (966 KB, ~3,700 icons) and three whole Inter files (342 KB each).
This writes four small files that only the web build loads (metro.config.js points the web build at them); the phones keep
the full files:

  assets/fonts/MaterialSymbols-subset.woff2   the icons src names, drawn by expo-symbols (one character of the font each)
  assets/fonts/material-symbols-glyphs.json   the icons kept, each name with its character, which the web's symbol view reads (src/stubs/expo-symbols-web.tsx;
                                              scripts/subset-fonts.test.ts fails when src names one it lacks)
  assets/fonts/inter-{regular,medium,semibold}-web.woff2     every character Inter has below U+3000 (Latin and its extensions,
                                                              Vietnamese, Cyrillic, Greek, punctuation, currency, arrows, maths)
                                                              plus U+A640-A7FF; only its private-use alternates (reached by
                                                              features the app never turns on) and a few enclosed emoji are cut.
                                                              A script Inter lacks (Arabic, Hebrew, Devanagari, Thai, CJK,
                                                              Korean) falls to the system font, as it does with the full file

Run it again after naming a new icon, then commit the files:

    pnpm --filter @sylo/app subset:fonts        (needs python3 with fonttools and brotli: pip install fonttools brotli)
"""
import json
import re
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

app = Path(__file__).resolve().parent.parent
fonts = app / "assets/fonts"

# An icon is one character of the font, found by its Material name: name -> code point.
symbols = json.loads((app / "node_modules/expo-symbols/build/android/symbols.json").read_text())
# pnpm keeps the font in its virtual store, a dependency of expo-symbols only.
material = next(
    (app.parent.parent / "node_modules/.pnpm").glob(
        "@expo-google-fonts+material-symbols@*/node_modules/@expo-google-fonts/material-symbols/400Regular/MaterialSymbols_400Regular.ttf"
    )
)

# Everything Inter's character map holds below U+3000, plus Cyrillic Extended-B and Latin Extended-D (U+A640-A7FF).
def inter_keeps(code: int) -> bool:
    return code < 0x3000 or 0xA640 <= code <= 0xA7FF


# What the type scale asks of Inter: kerning, tabular figures, the contextual forms Inter turns on by default, case-aware punctuation.
INTER_FEATURES = ["kern", "liga", "calt", "ccmp", "locl", "mark", "mkmk", "tnum", "case", "zero", "frac"]


def cut(source: Path, unicodes: list[int], out: Path, features: list[str]) -> None:
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = features
    options.hinting = False
    options.notdef_outline = True
    options.name_IDs = [1, 2, 3, 4, 5, 6]
    font = TTFont(str(source))
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(font)
    font.flavor = "woff2"
    font.save(str(out))


names: set[str] = set()
for path in sorted((app / "src").rglob("*")):
    if path.suffix not in (".ts", ".tsx") or ".test." in path.name:
        continue
    for literal in re.findall(r'"([a-z][a-z0-9_]*)"', path.read_text()):
        if literal in symbols:
            names.add(literal)
out = fonts / "MaterialSymbols-subset.woff2"
cut(material, sorted(symbols[n] for n in names), out, [])
(fonts / "material-symbols-glyphs.json").write_text(json.dumps({n: symbols[n] for n in sorted(names)}, indent=2) + "\n")
print(f"MaterialSymbols: {len(names)} icons, {material.stat().st_size} -> {out.stat().st_size} bytes", file=sys.stderr)

for weight in ("regular", "medium", "semibold"):
    src = fonts / f"inter-{weight}.ttf"
    out = fonts / f"inter-{weight}-web.woff2"
    codes = [c for c in TTFont(str(src)).getBestCmap() if inter_keeps(c)]
    cut(src, codes, out, INTER_FEATURES)
    print(f"Inter {weight}: {src.stat().st_size} -> {out.stat().st_size} bytes", file=sys.stderr)
