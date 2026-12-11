import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";
import { pairId } from "./pair";

const read = (file: string) => {
  const text = ts.sys.readFile(filePathOf(new URL(file, import.meta.url)));
  if (text === undefined) throw new Error(`can't read ${file}`);
  return text;
};

describe("what a pair of answers' measurements are keyed by", () => {
  test("changes with the window's width, so a pair is measured again after a resize, a rotate or a fold (884, then 673, then 884)", () => {
    const at = (w: number) => pairId(1, w, "Connect email|Not now");
    expect(at(884)).not.toBe(at(673));
    expect(at(673)).not.toBe(at(884));
    // back at a width, the same key: nothing is made again for nothing
    expect(at(884)).toBe(at(884));
    expect(at(884.2)).toBe(at(884));
  });

  test("changes with the text size and with the words, as it always did", () => {
    expect(pairId(1, 884, "a|b")).not.toBe(pairId(1.3, 884, "a|b"));
    expect(pairId(1, 884, "a|b")).not.toBe(pairId(1, 884, "a|c"));
  });
});

describe("every pair of answers in Chat measures again when the window's width changes", () => {
  const parts = read("./parts.tsx");

  test("usePairHeight drops a held height when the width changes", () => {
    const hook = parts.slice(parts.indexOf("export function usePairHeight"), parts.indexOf("export function Pair"));
    expect(hook).toMatch(/useWindowDimensions\(\)/);
    expect(hook).toMatch(/pairId\(fontScale, width, key\)/);
  });

  test("the Pair row makes its faces again (a key) when the width or the text size changes, and stacks or wraps, never cuts", () => {
    const row = parts.slice(parts.indexOf("export function Pair"), parts.indexOf("export function Actions"));
    expect(row).toMatch(/useWindowDimensions\(\)/);
    expect(row).toMatch(/<View key=\{pairId\(fontScale, width\)\}/);
  });

  test("the Actions card answers and the onboarding cards' Connect, Import and PlaceAsk answers all sit in that one Pair, not a row of their own", () => {
    const actions = parts.slice(parts.indexOf("export function Actions"));
    expect(actions).toMatch(/<Pair stacked=\{stacked\}>/);
    expect(actions).not.toMatch(/style=\{\[styles\.pair/);
    const onboarding = read("../onboarding/OnboardingCards.tsx");
    expect(onboarding).toMatch(/import \{ Decline, Pair(, usePairHeight)? \} from "\.\.\/cards\/parts";/);
    expect(onboarding.match(/<Pair( alone)?>/g)).toHaveLength(3);
    expect(onboarding).not.toMatch(/styles\.pair/);
  });
});

describe('a card\'s "Not now" is never cut ("Not" at 774 dp on an Android foldable, fine at 411 and 920)', () => {
  const parts = read("./parts.tsx");

  test("one decline face, the act's equal in size beside it, with no haptic and no floor of its own", () => {
    const face = parts.slice(parts.indexOf("export function Decline"), parts.indexOf("export function Actions"));
    expect(face).toMatch(/even=\{hug\}/);
    expect(face).toMatch(/haptic=\{null\}/);
    expect(face).not.toMatch(/minWidth/);
    expect(face).not.toMatch(/\bblock\b/);
  });

  test('Actions and every onboarding card draw that face, and none draws a ghost "Not now" of its own (the floor had missed the onboarding Connect card: "Not" at 1840 px, text size 1)', () => {
    const actions = parts.slice(parts.indexOf("export function Actions"), parts.indexOf("export function Quiet"));
    expect(actions).toMatch(/<Decline\b/);
    // the one Button in Actions is the act
    expect(actions.match(/<Button\b/g)).toHaveLength(1);
    const onboarding = read("../onboarding/OnboardingCards.tsx");
    expect(onboarding).toMatch(/import \{ Decline, Pair(, usePairHeight)? \} from "\.\.\/cards\/parts";/);
    // Connect, Import and PlaceAsk
    expect(onboarding.match(/<Decline\b/g)).toHaveLength(3);
    expect(onboarding).not.toMatch(/function NotNow/);
    expect(onboarding).not.toMatch(/variant="ghost"/);
    expect(onboarding).not.toMatch(/styles\.decline/);
  });
});
