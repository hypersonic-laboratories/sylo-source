// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
// Small controls a person can press and a screen reader can name, and a few things drawn as designed (APP-33, details): Mepedia's
// citations and its relevance "?" reach 34 pt on the web, where react-native-web ignores a slop; Feed's time and Post options keep the
// box that does the same there; the icon rows that switch sections (Mepedia's, Your Sylo's) name each glyph and say which is chosen; the
// web composer draws no ring of its own; the onboarding creature's rise always ends in its place; and the sample-data book doesn't
// dot every sticker on a fresh device. The arithmetic is unit-tested beside the code (ui/hit-area.test.ts, ui/keyboard-focus.test.ts,
// features/onboarding/perch-rise.test.ts, features/stickers/book.test.ts); these pin the glue from the source.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
/** A file's code without its comments. */
const code = (path: string): string =>
  readFileSync(join(APP, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

/** Each JSX element in `source` whose props include `needle`: from its opening `<` to the end of its opening tag. */
function elementsWith(source: string, needle: string): string[] {
  const found: string[] = [];
  let at = source.indexOf(needle);
  while (at >= 0) {
    const open = source.lastIndexOf("<", at);
    // the tag's own `>`, past any arrow's `=>` in its props
    let close = source.indexOf(">", at + needle.length);
    while (close > 0 && source[close - 1] === "=") {
      close = source.indexOf(">", close + 1);
    }
    found.push(source.slice(open, close + 1));
    at = source.indexOf(needle, at + needle.length);
  }
  return found;
}

describe("Mepedia's citations", () => {
  const Files = ["features/mepedia/ArticleScreen.tsx", "features/mepedia/WrittenParts.tsx", "features/mepedia/Lead.tsx", "features/mepedia/Infobox.tsx"];

  it("are each a CiteText (34 pt on the web) that says which source it is and is read as a link", () => {
    for (const file of Files) {
      const presses = elementsWith(code(file), "onCite(");
      expect(presses.length, file).toBeGreaterThan(0);
      for (const element of presses) {
        expect(element, file).toMatch(/^<CiteText\b/);
        expect(element, file).toContain('accessibilityRole="link"');
        expect(element, file).toMatch(/accessibilityLabel=\{/);
      }
    }
  });

  it("reach with padding taken back by a margin, the mark over the reach of the one beside it, on the web alone", () => {
    const cite = code("features/mepedia/CiteText.tsx");
    expect(cite).toContain("CITE_HIT");
    expect(cite).toContain('position: "relative", zIndex: 1');
    expect(cite).toMatch(/if \(!WEB\) \{\s*return \(\s*<Text \{\.\.\.rest\} style=\{style\}>/);
  });
});

describe("hit areas the web needs drawn (react-native-web ignores hitSlop)", () => {
  it('the relevance "?" reaches 44 pt round its 16 pt mark', () => {
    const help = code("features/mepedia/RelevanceHelp.tsx");
    expect(help).toContain("<WebHit slop={WEB_SLOP} />");
    expect(help).toContain("accessibilityLabel={t`What relevance means`}");
  });

  it("Feed's time (the way to why) and Post options keep their reach to 44 pt", () => {
    expect(code("features/feed/FeedPost.tsx")).toContain("<WebHit slop={TIME_SLOP} />");
    expect(code("features/feed/FeedMenu.tsx")).toContain("<WebHit slop={SLOP} />");
  });
});

describe("the icon rows that switch sections", () => {
  it("name each glyph and say which one is chosen (Your Sylo's sections draw through IconSegments)", () => {
    const row = code("ui/IconSegments.tsx");
    expect(row).toContain('accessibilityRole="tablist"');
    expect(row).toContain('accessibilityRole="tab"');
    expect(row).toContain("accessibilityLabel={s.label}");
    expect(row).toContain("accessibilityState={{ selected: on }}");
    expect(code("features/sylo/Segments.tsx")).toContain("<IconSegments ");
  });
});

describe("the web composer's focus", () => {
  it("draws no ring on the capsule or the field, whatever the focus came from; its buttons keep the keyboard's", () => {
    for (const file of ["features/chat/Composer.tsx", "features/chat/Trailing.tsx"]) {
      const composer = code(file);
      expect(composer, file).not.toContain("setRinged");
      expect(composer, file).not.toContain("outlineWidth");
      expect(composer, file).not.toContain("focusedByKeyboard");
    }
    expect(code("features/chat/Trailing.tsx")).toContain("<PressableScale");
  });
});

describe("the onboarding creature's rise", () => {
  it("is put in its place by the clock once it would have settled, if the spring hasn't brought it there", () => {
    const perch = code("features/onboarding/Perch.tsx");
    expect(perch).toContain("riseSettledAfter(");
    expect(perch).toMatch(/setTimeout\(\(\) => \{[\s\S]*?sink\.set\(0\);\s*fade\.set\(1\);[\s\S]*?\}, settled\)/);
  });
});

describe("the sample-data sticker book", () => {
  it("adds the stickers it was looked through for to what this device opened, so a fresh device has no dot on each", () => {
    const build = code("features/stickers/build.ts");
    expect(build).toMatch(
      /const opened = loadPretend\("some", shownHere\);\s*const seen = useBookSeen\.getState\(\);\s*seen\.set\(openedWith\(seen\.opened, opened\)\);/,
    );
  });
});

describe("Mepedia's pressable rows", () => {
  it("are 48 tall to press: the Which fact choices and the fact sheet's From row", () => {
    for (const [file, key] of [
      ["features/mepedia/noted/PageNotes.tsx", "which"],
      ["features/mepedia/sources/FactReceipt.tsx", "line"],
    ] as const) {
      const source = code(file);
      expect(source, file).toContain('import { ROW_TARGET } from "@/ui/hit-area"');
      expect(source, file).toMatch(new RegExp(`\\b${key}: \\{[^}]*minHeight: ROW_TARGET\\b`));
    }
  });

  it("show no chevron and no button for a reference that opens nothing", () => {
    const parts = code("features/mepedia/WrittenParts.tsx");
    const row = parts.slice(parts.indexOf("function WrittenRefRow"));
    expect(row).toMatch(/const opens = ref\.web !== undefined \|\| ref\.source !== undefined/);
    expect(row).toMatch(/onPress=\{opens \? /);
    // the shared source row draws the chevron and the button only when it is given somewhere to go
    const line = code("features/mepedia/sources/SourceLine.tsx");
    expect(line).toMatch(/onPress === undefined \? null : \(\s*<SymbolView/);
    expect(line).toMatch(/onPress === undefined \? \(\s*<View accessible/);
  });
});
