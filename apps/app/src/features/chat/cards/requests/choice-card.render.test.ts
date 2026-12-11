/**
 * The real ChoiceCard, drawn by react-native-web (the web build's own renderer) in a headless Chrome and measured: what the other choice render tests can only
 * show from the style objects the card is built from (choice-geometry, choice-fit draw HTML from them), this shows from the card itself, so the card's own use of them
 * is held too. Only what a browser cannot run is stood in for: the haptics, the theme, the glass behind a chip, the check's symbol (a box with a test id), reanimated, the
 * thread's store, and react-native's Text, which scales its font and line height with the text size as a phone does (react-native-web never does).
 *
 * Three things it must find:
 * - A single choice's check slot never depends on the state: a chip's label is in the same place waiting and chosen, at every text size (a check that arrives
 *   only when chosen moves the label by the slot, as it once did).
 * - The check (and a multi's ring) sits beside the label's FIRST line: its centre is inside the first line's box however many lines the label wraps to, and a one-line
 *   chip has it exactly where it was (centred on the line).
 * - A group whose width guess is too small (the guess is made from a label's letters, the text size and the face decide the real width) wraps onto more rows and keeps
 *   every chip inside its column: the card's `wrap` reaching EvenOptions, which applies it. The guess is made far too small here on purpose (every chip guessed at 20 px).
 *
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none runs nothing here and says so, while a runner that sets SYLO_REQUIRE_CHROME=1 (GitHub Actions does by
 * itself) fails instead.
 */
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { CHOICE_QUESTIONS } from "../../../../mock/cards/choice-questions.ts";
import type { ChoiceRequest } from "../../../../mock/cards/types.ts";
import { chrome, measure, REQUIRE } from "../../../../ui/headlessChrome.ts";

const win = vi.hoisted(() => {
  // React Native's own global, which the app reads
  Reflect.set(globalThis, "__DEV__", false);
  return { width: 390, fontScale: 1, guess: null as number | null };
});

// the real react-native cannot be parsed by Node: the web build's renderer stands in, its Text scaled by the text size as a phone scales it, and the window as the case sets it
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  const scaled = (style: unknown) => {
    const flat = web.StyleSheet.flatten(style as never) as Record<string, unknown>;
    const size = typeof flat.fontSize === "number" ? flat.fontSize : 14;
    return { ...flat, fontSize: size * win.fontScale, ...(typeof flat.lineHeight === "number" ? { lineHeight: flat.lineHeight * win.fontScale } : null) };
  };
  return {
    ...web,
    useWindowDimensions: () => ({ width: win.width, height: 800, scale: 1, fontScale: win.fontScale }),
    Text: (props: Record<string, unknown>) => h(web.Text, { ...props, style: scaled(props.style) } as never),
  };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("expo-symbols", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { SymbolView: (props: { size?: number }) => h(web.View, { testID: "check", style: { width: props.size, height: props.size } }) };
});
// the language hook reaches the stores, and those the sample data's pictures, which Node cannot load
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => {} }));
vi.mock("../../../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../../../design/theme", async () => {
  const { colors } = await import("../../../../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }) };
});
vi.mock("../../../../design/useReducedMotion", () => ({ useReducedMotion: () => true, isScreenReaderOn: () => false }));
vi.mock("../../thread-scope", () => ({ useThreadStore: () => ({ getState: () => ({ answer: () => {} }) }) }));
// a clamped line is the native module's; the card clamps nothing
vi.mock("../../../../ui/ClampedText", async () => {
  const web = await import("react-native-web");
  return { ClampedText: web.Text };
});
// the group's width guess: the real one, or (win.guess) one far too small, as a wrong guess is
vi.mock("../../../../ui/optionLayout", async () => {
  const real = await vi.importActual<typeof import("../../../../ui/optionLayout.ts")>("../../../../ui/optionLayout.ts");
  return { ...real, labelWidth: (...args: Parameters<typeof real.labelWidth>) => (win.guess === null ? real.labelWidth(...args) : win.guess) };
});
// the app's `@/ui`, as the card reads it: its own EvenOptions, PressableScale, Text and labelWidth, the glass a plain box
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    ...(await import("../../../../ui/EvenOptions.tsx")),
    ...(await import("../../../../ui/PressableScale.tsx")),
    ...(await import("../../../../ui/Text.tsx")),
    labelWidth: (await import("../../../../ui/optionLayout")).labelWidth,
    Glass: (props: { style?: unknown }) => h(web.View, { style: props.style }),
  };
});

const { ChoiceCard } = await import("./ChoiceCard.tsx");
const { typeScale } = await import("../../../../design/typography.ts");

type Case = { id: string; question: (typeof CHOICE_QUESTIONS)[number]; width: number; scale: number; answered: string | null; guess: number | null };

/** One case's markup: the real card in a column `width - 32` wide, waiting or answered with `answered` (the first option's id, or two for a multi). */
function draw(c: Case): string {
  win.width = c.width;
  win.fontScale = c.scale;
  win.guess = c.guess;
  const request = {
    id: c.id,
    kind: "choice",
    question: "Which one?",
    options: c.question.options,
    ...(c.question.multi ? { multi: true } : null),
  } as ChoiceRequest;
  const picked = c.answered === null ? undefined : c.question.multi ? c.question.options.slice(0, 2).map((o) => o.id) : [c.answered];
  const props = {
    turn: {} as never,
    request,
    name: "Sylo",
    // an old card, so nothing animates in
    at: 0,
    ...(picked ? { answer: { outcome: "done" as const, at: 0, picked } } : null),
  };
  AppRegistry.registerComponent(c.id, () => (() => createElement(ChoiceCard as ComponentType<typeof props>, props)) as ComponentType);
  const { element, getStyleElement } = AppRegistry.getApplication(c.id, {});
  return `<section id="${c.id}" style="width:${c.width}px;padding:0 16px;box-sizing:border-box">${renderToStaticMarkup(element)}</section>${renderToStaticMarkup(getStyleElement())}`;
}

type Rect = [number, number, number, number];
type Chip = { label: Rect; lines: number; check: Rect | null; ring: Rect | null; box: Rect; first: Rect };
type Probed = Record<string, { column: Rect; chips: Chip[]; picked: number[] }>;

function page(cases: Case[]): string {
  return `<!doctype html><meta charset=utf-8><style>html,body{margin:0;font-family:Helvetica,Arial,sans-serif}</style>${cases.map(draw).join("")}<pre id="out"></pre>
<script>
const out = {};
let origin = { left: 0, top: 0 };
const round = (a) => a.map((n) => Math.round(n * 100) / 100);
// every box is relative to its own case's section
const rect = (e) => { const b = e.getBoundingClientRect(); return round([b.left - origin.left, b.top - origin.top, b.width, b.height]); };
for (const section of document.querySelectorAll("section")) {
  origin = section.getBoundingClientRect();
  const chips = [];
  const picked = [];
  // every chip is a button (a checkbox in a multi) named by its words
  const nodes = [...section.querySelectorAll('[role="button"][aria-label], [role="checkbox"]')];
  nodes.forEach((node, i) => {
    const texts = [...node.querySelectorAll('[dir="auto"]')];
    const label = texts[0];
    if (!label) return;
    const check = node.querySelector('[data-testid="check"]');
    // the ring is the bordered box a multi chip draws before its words
    const ring = [...node.querySelectorAll("div")].find((d) => getComputedStyle(d).borderTopWidth === "1.5px") || null;
    const range = document.createRange();
    range.selectNodeContents(label);
    const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    // the box of the label's first line: from its top, one line tall (its own line height)
    const b = label.getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(label).lineHeight);
    chips.push({ label: rect(label), lines, check: check ? rect(check) : null, ring: ring ? rect(ring) : null, box: rect(node), first: round([b.left - origin.left, b.top - origin.top, b.width, lh]) });
    if (check && node.getAttribute("aria-checked") !== "false") picked.push(i);
  });
  out[section.id] = { column: rect(section), chips, picked };
}
document.getElementById("out").textContent = JSON.stringify(out);
</script>`;
}

const probe = (cases: Case[]) => (chrome ? (measure(chrome, page(cases), 1280, 900) as Probed | null) : null);
const question = (name: string) => CHOICE_QUESTIONS.find((q) => q.name === name) ?? (CHOICE_QUESTIONS[0] as (typeof CHOICE_QUESTIONS)[number]);
const c = (name: string, width: number, scale: number, answered: string | null = null, guess: number | null = null): Case => ({
  id: `${name}-${width}-${scale}-${answered ?? "waiting"}-${guess ?? "own"}`,
  question: question(name),
  width,
  scale,
  answered,
  guess,
});

/** Run a probe, or say there is no browser (a runner that requires one fails instead). */
function ran(cases: Case[]): Probed | null {
  const got = probe(cases);
  if (!got) {
    expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
    console.warn("choice-card.render: no browser ran the page; the real-card check was skipped");
  }
  return got;
}

describe("the real ChoiceCard, drawn in a browser", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it("a single choice's label is in the same place waiting and chosen, and the chip is the same size: the check's slot is there in every state", () => {
    const names = ["choice-short", "choice-very-long", "choice-detail", "dinner"];
    const cases = names.flatMap((n) => [390, 1280].flatMap((w) => [1, 2].map((s) => ({ n, w, s }))));
    const waiting = cases.map((k) => c(k.n, k.w, k.s));
    const first = (n: string) => question(n).options[0]?.id ?? "";
    const chosen = cases.map((k) => c(k.n, k.w, k.s, first(k.n)));
    const got = ran([...waiting, ...chosen]);
    if (!got) return;
    for (const [i, k] of cases.entries()) {
      const before = got[(waiting[i] as Case).id];
      const after = got[(chosen[i] as Case).id];
      const where = `${k.n} at ${k.w} wide, text ${k.s}`;
      expect(before?.chips.length, where).toBe(question(k.n).options.length);
      expect(after?.chips.length, where).toBe(before?.chips.length);
      for (const [j, was] of (before?.chips ?? []).entries()) {
        const now = after?.chips[j] as Chip;
        expect(now.label, `${where}: chip ${j}'s label moved when chosen`).toEqual(was.label);
        expect(now.box, `${where}: chip ${j} changed size or place when chosen`).toEqual(was.box);
        expect(now.lines, `${where}: chip ${j} wrapped differently when chosen`).toBe(was.lines);
      }
      // the check is drawn on the chosen chip only, in front of its label
      const mine = after?.chips[0] as Chip;
      expect(mine.check, `${where}: the chosen chip draws its check`).not.toBeNull();
      expect((mine.check as Rect)[0] + (mine.check as Rect)[2], `${where}: the check is clear of the label`).toBeLessThanOrEqual(mine.label[0]);
      expect(
        before?.chips.every((x) => x.check === null),
        `${where}: nothing is drawn waiting`,
      ).toBe(true);
    }
  });

  it("the check and a multi's ring are beside the label's first line: centred in it, however many lines the label wraps to", () => {
    // the very long single question's first option, chosen (its check is drawn once chosen), and the multi's chips (their rings are drawn waiting)
    const first = question("choice-very-long").options[0]?.id ?? "";
    const cases = [
      c("choice-very-long", 390, 1, first),
      c("choice-very-long", 390, 2, first),
      c("choice-very-long-multi", 390, 1),
      c("choice-very-long-multi", 390, 2),
      c("choice-very-long-multi", 1280, 2),
      c("dinner-long-multi", 390, 2),
    ];
    const got = ran(cases);
    if (!got) return;
    let tall = 0;
    for (const k of cases) {
      const chips = got[k.id]?.chips ?? [];
      for (const [j, chip] of chips.entries()) {
        const mark = chip.check ?? chip.ring;
        if (!mark) continue;
        const where = `${k.question.name} at ${k.width} wide, text ${k.scale}, chip ${j} (${chip.lines} lines)`;
        const [, top, , height] = chip.first;
        const centre = mark[1] + mark[3] / 2;
        expect(centre, `${where}: the mark's centre is above the first line`).toBeGreaterThanOrEqual(top - 0.5);
        expect(centre, `${where}: the mark's centre is below the first line (beside the middle of the label)`).toBeLessThanOrEqual(top + height + 0.5);
        // centred in that line, not just inside it
        expect(Math.abs(centre - (top + height / 2)), `${where}: the mark is not centred on the first line`).toBeLessThanOrEqual(1);
        if (chip.lines >= 3) tall++;
      }
    }
    expect(tall, "the very long chip wraps to three lines or more at 390 wide, text 2.0: the case that put the check beside the middle line").toBeGreaterThan(
      0,
    );
    // the line the slot is as tall as: one line of the label at this text size
    expect(typeScale["subheadline.strong"].lineHeight).toBe(20);
  });

  it("a one-line chip has its mark exactly centred on its line, at every text size", () => {
    const first = question("choice-short").options[0]?.id ?? "";
    const cases = [1, 1.3, 2].flatMap((s) => [c("choice-short", 390, s, first), c("dinner-avoid", 390, s)]);
    const got = ran(cases);
    if (!got) return;
    for (const k of cases) {
      for (const chip of got[k.id]?.chips ?? []) {
        const mark = chip.check ?? chip.ring;
        if (!mark || chip.lines !== 1) continue;
        const centre = mark[1] + mark[3] / 2;
        expect(Math.abs(centre - (chip.first[1] + chip.first[3] / 2)), `${k.question.name}, text ${k.scale}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("a group whose width guess is far too small wraps onto more rows and keeps every chip inside its column", () => {
    const cases = ["dinner-long", "choice-detail", "choice-nine", "choice-very-long"].flatMap((n) =>
      [320, 390, 600, 1280].flatMap((w) => [1, 2].map((s) => c(n, w, s, null, 20))),
    );
    const got = ran(cases);
    if (!got) return;
    let wrapped = 0;
    for (const k of cases) {
      const probed = got[k.id];
      const column = probed?.column as Rect;
      const left = 16;
      const right = column[2] - 16;
      const where = `${k.question.name} at ${k.width} wide, text ${k.scale}, every chip guessed at 20 px`;
      for (const [j, chip] of (probed?.chips ?? []).entries()) {
        expect(chip.box[0], `${where}: chip ${j} starts before its column`).toBeGreaterThanOrEqual(left - 0.5);
        expect(chip.box[0] + chip.box[2], `${where}: chip ${j} runs past its column`).toBeLessThanOrEqual(right + 0.5);
      }
      // more than one row of chips: the row wrapped (a row that never wraps puts them all in one line, past the column)
      const tops = new Set((probed?.chips ?? []).map((x) => Math.round(x.box[1])));
      if (tops.size > 1) wrapped++;
    }
    expect(wrapped, "the groups that did not fit one line wrapped onto rows").toBeGreaterThan(cases.length / 2);
  });
});
