/**
 * The fonts that set what a made PDF's standard fonts cannot: the Latin of other languages, Cyrillic, Greek, Chinese, Japanese and Korean. Three files
 * (cut by scripts/subset-pdf-fonts.py), each loaded only when a document holds a character it is for, so a page in English costs nothing:
 *
 *   assets/fonts/pdf-lat.ttf   Inter: Latin extended and Vietnamese, Greek, Cyrillic                                    0.14 MB
 *   assets/fonts/pdf-ko.ttf    Noto Sans KR: the 2,350 Hangul syllables of KS X 1001, jamo, full-width forms               0.5 MB
 *   assets/fonts/pdf-sc.ttf    Noto Sans SC: about 9,800 ideographs (GB 2312, Big5 level 1, JIS level 1), kana, symbols    3.3 MB
 *
 * `documentPdf` stays synchronous and reads what is registered (./pdf-fonts.ts `setFallbackFonts`); the PDF carries only the glyphs it used, a few
 * kilobytes. This file is the logic, with the bytes handed in; ./pdf-fallback-device.ts reads the app's own files.
 */
import { glyphs, setFallbackFonts } from "./pdf-fonts";
import { readTtf, type Ttf } from "./pdf-ttf";

export type Face = "lat" | "ko" | "sc";

/** First choice first. What each is for, and the characters that bring it: Hangul is in the Korean file alone, the Latin one is the app's own face. */
const ORDER: readonly { face: Face; wants: RegExp }[] = [
  { face: "lat", wants: /[\u0100-\u024f\u0370-\u03ff\u0400-\u052f\u1e00-\u1eff]/u },
  { face: "ko", wants: /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/u },
  // the catch-all: ideographs, kana, CJK punctuation and the symbols the others lack
  { face: "sc", wants: /[\s\S]/u },
];

const loaded = new Map<Face, Ttf>();
const loading = new Map<Face, Promise<Ttf | undefined>>();

/** The characters of `text` no registered font can set and the standard fonts have no plain form of (the ones that would print as "?"). */
export function unsupported(text: string): string[] {
  const missing = new Set<string>();
  for (const ch of text) {
    if (ch === "?" || /\s/u.test(ch) || missing.has(ch)) continue;
    if (glyphs(ch, "sans").some((g) => g.code === 63 && g.fb === undefined)) missing.add(ch);
  }
  return [...missing];
}

function load(face: Face, read: (face: Face) => Promise<Uint8Array>): Promise<Ttf | undefined> {
  const known = loaded.get(face);
  if (known) return Promise.resolve(known);
  let pending = loading.get(face);
  if (!pending) {
    pending = read(face)
      .then((bytes) => readTtf(bytes))
      .then((font) => {
        loaded.set(face, font);
        return font;
      })
      // a font that cannot be read leaves the mark, as before: the share still goes out
      .catch(() => undefined)
      .finally(() => loading.delete(face));
    loading.set(face, pending);
  }
  return pending;
}

function register(): void {
  setFallbackFonts(ORDER.flatMap(({ face }) => loaded.get(face) ?? []));
}

/**
 * Loads the fonts a text needs, once: Cyrillic, Greek and the Latin of other languages bring the first, Hangul the second, and whatever is then still
 * missing the third. `read` is where the bytes come from (the app's own files; a test hands its own).
 */
export async function ensureFonts(text: string, read: (face: Face) => Promise<Uint8Array>): Promise<void> {
  let missing = unsupported(text);
  for (const { face, wants } of ORDER) {
    if (missing.length === 0) return;
    if (loaded.has(face) || !missing.some((ch) => wants.test(ch))) continue;
    await load(face, read);
    register();
    missing = unsupported(text);
  }
}
