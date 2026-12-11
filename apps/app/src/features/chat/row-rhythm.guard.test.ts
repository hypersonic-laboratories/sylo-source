import { describe, expect, it } from "vitest";

import { existsSync, readFileSync } from "../../ui/headlessChrome";
import { ROW_GAP } from "./row-gap";

/**
 * The chat has ONE gap between its rows (./row-gap), and no row carries an outer margin of its own. The spacing between messages was inconsistent
 * across the messages and different status cards; it is the same whatever is in the chat history.
 *
 * A new row kind (a bubble, a chip, a card) is added to ROW_ROOTS below: its root style is the one this test holds to no margin and no vertical padding, so the
 * row's room above and below is the list's wrapper and nothing else.
 */
const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

/** Each row kind's own file and the style key of its outermost view. */
const ROW_ROOTS: [file: string, key: string][] = [
  ["./TaskCard.tsx", "row"],
  ["./TaskCard.tsx", "hit"],
  ["./ModelNoticeLink.tsx", "row"],
  ["./ModelNoticeLink.tsx", "hit"],
];

/** The body of `key: { ... }` in a file's StyleSheet, flattened to one line. */
function styleOf(src: string, key: string): string {
  const at = src.search(new RegExp(`^\\s*${key}:\\s*\\{`, "m"));
  expect(at, `style ${key}`).toBeGreaterThanOrEqual(0);
  const open = src.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(open, i + 1).replace(/\s+/g, " ");
  }
  throw new Error(`style ${key} not closed`);
}

describe("every row has the one gap from one place", () => {
  it("keeps no row kind's outermost view spaced from its neighbours", () => {
    for (const [file, key] of ROW_ROOTS) {
      expect(styleOf(read(file), key), `${file} ${key}`).not.toMatch(/margin|paddingVertical|paddingTop|paddingBottom|\bgap\b/);
    }
  });

  it("keeps the Not sent foot's touch target out of the layout (hitSlop), so the row under it keeps the one gap", () => {
    const src = read("./Messages.tsx");
    expect(styleOf(src, "footAction")).not.toMatch(/minHeight|margin|paddingVertical/);
    expect(src).toMatch(/hitSlop=\{FOOT_SLOP\}/);
  });

  it("gives a capsule's own actions (Undo) a 48 dp touch target: the 40 dp box plus 4 dp of hitSlop each side", () => {
    const src = read("./KeptCapsule.tsx");
    expect(src).toMatch(/const CAPSULE = 40;/);
    expect(src).toMatch(/const ACT_SLOP = \{ top: 4, bottom: 4, left: 4, right: 4 \};/);
    expect(src).toMatch(/hitSlop=\{ACT_SLOP\}/);
  });

  it("spaces the screen's rows by rowGap alone, on the one wrapper, and the open message the same", () => {
    const chat = read("../../app/(app)/chat/index.tsx");
    expect(chat).toMatch(/const gap = rowGap\(prev, item\)/);
    expect(read("./OpenMessagePage.tsx")).toMatch(/const gap = prev \? gapOfRun\(prev\.from === m\.from && !stamp\) : 0/);
    // the Remote thread's items carry the same two gaps, a run or a break, decided where the items are made
    expect(read("../../apps/code/thread/items.ts")).toMatch(/const gap = prev === undefined \? 0 : runs \? ROW_GAP\.run : ROW_GAP\.break;/);
    expect(read("../../apps/code/TaskTranscript.tsx")).toMatch(/rowGap\(prev, item\)/);
  });

  it("spaces the parts of one reply, and the cards stacked in it, by gapBetween their edges (4 between words, 16 beside a card), never a number", () => {
    const messages = read("./Messages.tsx");
    expect(messages).toMatch(/const toCard = \{ marginTop: gapBetween\("words", "card"\) \};/);
    expect(messages).toMatch(/const toWords = \(over: Edge\) => \(\{ marginTop: gapBetween\(over, "words"\) \}\);/);
    expect(messages).not.toMatch(/afterText|afterLedger|style=\{after\}/);
    // every card part is placed by toCard, and no part by a number
    expect(messages.match(/toCard/g)?.length).toBeGreaterThanOrEqual(6);
    expect(read("./cards/TurnCards.tsx")).toMatch(/<View style=\{\{ gap: gapBetween\("card", "card"\) \}\}>/);
    expect(read("./KeptCapsule.tsx")).toMatch(/style=\{\[styles\.stack, \{ gap: gapBetween\("card", "card"\) \}\]\}/);
    const strip = read("./cards/CardsStrip.tsx");
    expect(strip).toMatch(/<View style=\{\{ gap: gapBetween\("card", "card"\) \}\} accessibilityLabel/);
    // side by side (a strip's cards, the web grid) is a gutter across, not a row of the chat: it is the break
    expect(strip).toMatch(/const GAP = ROW_GAP\.break;/);
    // the strip's caption belongs to its cards: close under them (the gap after the strip is the next row's)
    expect(styleOf(strip, "note")).toMatch(/marginTop: 8/);
  });

  it("reads no window in any row file, and gives no row file a number of its own", () => {
    expect(existsSync(new URL("./use-row-gap.ts", import.meta.url))).toBe(false);
    for (const file of [
      "./row-gap.ts",
      "./stamps.ts",
      "./Messages.tsx",
      "./OpenMessagePage.tsx",
      "./cards/TurnCards.tsx",
      "./cards/CardsStrip.tsx",
      "./KeptCapsule.tsx",
      "../../apps/code/TaskTranscript.tsx",
      "../../apps/code/thread/ThreadView.tsx",
      "../../apps/code/thread/items.ts",
      "../../app/(app)/chat/index.tsx",
    ]) {
      const src = read(file);
      expect(src, file).not.toMatch(/useRowGap|use-row-gap|gapBetween\(\s*(width|windowW)/);
      expect(src, file).not.toMatch(/const (gap|gapOf|rowsApart) = \d/);
    }
    // the gap is a function of the pair, never of the window
    expect(read("./row-gap.ts")).not.toMatch(/useWindowDimensions|breakpoints/);
  });

  it("has no second rhythm: the old per-kind gaps are gone", () => {
    for (const file of ["./row-gap.ts", "./Messages.tsx", "./OpenMessagePage.tsx", "../../app/(app)/chat/index.tsx"]) {
      expect(read(file), file).not.toMatch(/RUN_GAP|SPEAKER_GAP|EMBED_GAP|SAME_SPEAKER_GAP|OTHER_SPEAKER_GAP/);
    }
    // a Remote note line was once 12 apart from the rows round it
    expect(read("../../apps/code/thread/items.ts")).not.toMatch(/"note:"\) \? 12/);
    expect(ROW_GAP).toEqual({ run: 4, break: 16 });
  });
});
