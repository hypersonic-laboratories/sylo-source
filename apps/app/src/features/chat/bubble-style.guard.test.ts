import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// The chat's bubble is written once, in ./bubble-style, and drawn by the two parts in ./BubbleParts, which the chat rows (./Messages, ./YourWords) and the
// task thread's piece (./PlainBubble) use. What they draw is held by BubbleParts.render.test.ts, in a real browser; this only reads the sources, for the way
// round that a render of the parts cannot see: a place that stops using them. (Sylo's own reply bubbles in Messages still dress the shared objects by hand.)
const source = (file: string) => readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
const shared = source("bubble-style.ts");
const messages = source("Messages.tsx");
const plain = source("PlainBubble.tsx");
const yours = source("YourWords.tsx");
const parts = source("BubbleParts.tsx");

describe("the bubble's one source", () => {
  it("is the chat's: 84% yours, 88% Sylo's, 14 pt across, 40 pt for one line, 20 pt corners with a 6 pt tail", () => {
    // the source, not the values: the style reads the type scale, which loads react-native, and a node test cannot
    expect(shared).toContain('BUBBLE_CAP = { me: "84%", them: "88%" }');
    expect(shared).toContain("paddingHorizontal: 14,");
    expect(shared).toContain("paddingVertical: (40 - typeScale.body.lineHeight) / 2,");
    expect(shared).toContain("borderRadius: radius.bubble,");
    expect(shared).toContain('borderCurve: "continuous",');
    expect(shared).toContain("me: { ...face, borderBottomEndRadius: radius.tag },");
    expect(shared).toContain("them: { ...face, borderBottomStartRadius: radius.tag },");
    expect(shared).toContain("me: { borderBottomEndRadius: radius.bubble },");
    expect(shared).toContain("them: { borderBottomStartRadius: radius.bubble },");
  });

  it("keeps the web's ⋯ and a computer's actions beside the bubble on its outer side, never over it or a neighbour's", () => {
    expect(shared).toContain("export const MORE_TOP = (40 - MORE_SIZE) / 2;");
    expect(shared).toContain("export const HOVER_ROOM = 96 + MORE_ROOM;");
    // yours to the left of its bubble, Sylo's to the right: the outer edge of a holder that is only as wide as its bubble (or its cap)
    expect(messages).toContain('moreYou: { position: "absolute", top: MORE_TOP, right: "100%", marginRight: MORE_GAP },');
    expect(messages).toContain('moreSylo: { position: "absolute", top: MORE_TOP, left: "100%", marginLeft: MORE_GAP },');
    expect(messages).toContain("width: MORE_SIZE, height: MORE_SIZE");
    // it is never placed by a top above the bubble or an offset into it
    expect(messages).not.toMatch(/more\w*: \{[^}]*(right: -|left: -|top: -)/u);
    // a computer's row of actions: outside the bubble on the same sides, level with its middle
    const actions = source("HoverActions.tsx");
    expect(actions).toContain('sylo ? { left: "100%", paddingLeft: BESIDE + (hasChipAtEnd ? CHIP_ROOM : 0) } : { right: "100%", paddingRight: BESIDE }');
    expect(actions).toContain('bar: { position: "absolute", top: "50%", marginTop: -BUTTON / 2,');
  });

  it("is what every chat row's bubble, holder and typing bubble read", () => {
    for (const line of [
      "them: bubbleFace.them,",
      "roundThem: bubbleRound.them,",
      'typing: { alignSelf: "flex-start", ...bubbleFace.them },',
      'userHold: { alignSelf: "flex-end", ...holderCap.me },',
      'themHold: { alignSelf: "flex-start", ...holderCap.them },',
      'themHoldWide: { alignSelf: "stretch", ...holderCap.them },',
    ]) {
      expect(messages, line).toContain(line);
    }
    expect(messages).not.toMatch(/maxWidth: "(84|88)%"/u);
    expect(messages).not.toMatch(/borderBottom(Start|End)Radius: radius\./u);
  });

  it("keeps room beside a bubble for its actions on hover, so a narrow window never cuts them off", () => {
    expect(shared).toContain("export const HOVER_ROOM = 96 + MORE_ROOM;");
    expect(shared).toMatch(/min\(\$\{BUBBLE_CAP\[side\]\}, calc\(100% - \$\{HOVER_ROOM\}px\)\)/u);
    expect(messages).toContain('bubbleCapFor("me", WEB && FINE_POINTER)');
    expect(messages).toContain('bubbleCapFor("them", WEB && FINE_POINTER)');
  });

  it("is drawn by the shared face and words: your bubble and its words in the chat, the thread's PlainBubble, and nothing styled round them", () => {
    expect(messages).toContain('<BubbleFace side="me" tail={tail}>');
    expect(messages).toContain('<BubbleWords side="me"');
    expect(yours).toContain('<BubbleWords side="me" style={style}>');
    expect(plain).toContain("<BubbleFace side={side} tail={tail} capped>");
    expect(plain).toContain("<BubbleWords side={side}>{text}</BubbleWords>");
    expect(plain).not.toMatch(/padding|Radius|maxWidth|StyleSheet|style=/u);
    // the parts take no style of their own look: the face none at all, the words one for the gap around them
    expect(parts).toMatch(/function BubbleFace\(\{ side, tail = true, capped = false, children \}/u);
    expect(parts).not.toMatch(/fontSize|lineHeight|numberOfLines|variant="(?!body")/u);
  });

  it("takes its colours from the same place on both surfaces, and draws the words as the chat does: no fitting to the longest word", () => {
    for (const [name, text] of [
      ["Messages", messages],
      ["PlainBubble", plain],
      ["YourWords", yours],
      ["BubbleParts", parts],
    ] as const) {
      expect(text, `${name} reads the bubble's colours around bubble-style`).not.toMatch(/colors\.bubble\./u);
      expect(text, `${name} fits the words to the longest word`).not.toContain("wholeWords");
    }
  });
});
