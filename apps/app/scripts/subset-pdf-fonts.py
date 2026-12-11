#!/usr/bin/env python3
"""Cut the three fonts a made PDF falls back to for what its standard fonts cannot set (src/features/library/pdf-fallback.ts).

  assets/fonts/pdf-lat.ttf  Inter Regular (the app's own face), scaled to 1000 units to the em with its accented letters drawn out whole: Latin
                            extended and Vietnamese (Polish, Czech, Turkish, Romanian), Greek and Cyrillic
  assets/fonts/pdf-sc.ttf   Noto Sans SC at weight 400: about 9,800 ideographs (every GB 2312 hanzi, Big5 level 1 and JIS level 1 kanji), kana, bopomofo,
                            Cyrillic, Greek, Latin extended and Vietnamese, general punctuation, currency, arrows, maths, shapes and CJK punctuation
  assets/fonts/pdf-ko.ttf   Noto Sans KR at weight 400: the 2,350 Hangul syllables of KS X 1001, jamo, CJK punctuation and the full-width forms

Both are TrueType outlines with simple glyphs only, 1000 units to the em, which is what pdf-ttf.ts reads. The PDF carries only the glyphs a document
uses, so these files are never sent anywhere; they are loaded when a document holds a character the standard fonts lack.

Run it again to change a character set, then commit the files. It needs Inter (assets/fonts/inter-regular.ttf, in the repository) and the two variable fonts from the Google Fonts repository
(ofl/notosanssc/NotoSansSC[wght].ttf and ofl/notosanskr/NotoSansKR[wght].ttf) and python3 with fonttools:

    cd apps/app && python3 scripts/subset-pdf-fonts.py NotoSansSC[wght].ttf NotoSansKR[wght].ttf
"""
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import scaleUpem
from fontTools.varLib import instancer

fonts = Path(__file__).resolve().parent.parent / "assets/fonts"


def span(a: int, b: int) -> set[int]:
    return set(range(a, b + 1))


def decoded(codec: str, leads: range, trails: range, keep: range) -> set[int]:
    """The code points a legacy two-byte standard (GB 2312, Big5, JIS X 0208, KS X 1001) holds in the lead bytes given."""
    out: set[int] = set()
    for lead in leads:
        for trail in trails:
            try:
                ch = bytes([lead, trail]).decode(codec)
            except UnicodeDecodeError:
                continue
            if len(ch) == 1 and ord(ch) in keep:
                out.add(ord(ch))
    return out


IDEOGRAPHS = range(0x3400, 0x9FFF + 1)
gb = decoded("gb2312", range(0xB0, 0xF8), range(0xA1, 0xFF), IDEOGRAPHS)
big5 = decoded("big5", range(0xA4, 0xC7), range(0x40, 0xFF), IDEOGRAPHS)
jis = decoded("euc_jp", range(0xB0, 0xD0), range(0xA1, 0xFF), IDEOGRAPHS)
hangul = decoded("euc_kr", range(0xB0, 0xC9), range(0xA1, 0xFF), range(0xAC00, 0xD7A4))

symbols = (
    span(0x20, 0x7E) | span(0xA0, 0x24F) | span(0x370, 0x3FF) | span(0x400, 0x52F) | span(0x1E00, 0x1EFF)
    | span(0x2000, 0x206F) | span(0x20A0, 0x20CF) | span(0x2100, 0x218F) | span(0x2190, 0x22FF) | span(0x2460, 0x24FF)
    | span(0x2500, 0x25FF) | span(0x2600, 0x26FF) | span(0x3000, 0x30FF) | span(0x3100, 0x312F) | span(0x3200, 0x32FF)
    | span(0xFF00, 0xFFEF)
)
korean = span(0x20, 0x7E) | span(0xA0, 0xFF) | span(0x2000, 0x206F) | span(0x3000, 0x303F) | span(0xFF00, 0xFFEF) | hangul | span(0x1100, 0x11FF) | span(0x3130, 0x318F)


def flatten(font: TTFont) -> None:
    """Every composite glyph (an accent on a letter) as one outline: pdf-ttf.ts reads simple glyphs only."""
    glyph_set = font.getGlyphSet()
    glyf = font["glyf"]
    for name in font.getGlyphOrder():
        if glyf[name].isComposite():
            recording = DecomposingRecordingPen(glyph_set)
            glyph_set[name].draw(recording)
            pen = TTGlyphPen(None)
            recording.replay(pen)
            glyf[name] = pen.glyph()


def cut(source: str, characters: set[int], out: Path, variable: bool = True) -> None:
    font = TTFont(source)
    if variable:
        font = instancer.instantiateVariableFont(font, {"wght": 400})
    else:
        scaleUpem.scale_upem(font, 1000)
        flatten(font)
    options = subset.Options()
    options.layout_features = []
    options.hinting = False
    options.notdef_outline = True
    options.name_IDs = [1, 2, 4, 6]
    options.glyph_names = False
    options.legacy_kern = False
    options.drop_tables += ["GSUB", "GPOS", "GDEF", "BASE", "DSIG", "vhea", "vmtx", "STAT", "VORG"]
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=sorted(characters))
    subsetter.subset(font)
    font.save(str(out))
    print(f"{out.name}: {len(font.getGlyphOrder())} glyphs, {out.stat().st_size} bytes", file=sys.stderr)


latin = span(0x20, 0x7E) | span(0xA0, 0x24F) | span(0x370, 0x3FF) | span(0x400, 0x52F) | span(0x1E00, 0x1EFF) | span(0x2000, 0x206F)

sc, ko = sys.argv[1], sys.argv[2]
cut(str(fonts / "inter-regular.ttf"), latin, fonts / "pdf-lat.ttf", variable=False)
cut(sc, symbols | gb | big5 | jis, fonts / "pdf-sc.ttf")
cut(ko, korean, fonts / "pdf-ko.ttf")
