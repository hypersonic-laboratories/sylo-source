/**
 * A choice chip's geometry takes no state. Picking a chip must not move anything. It used to add a check, so the chip grew
 * by the check's width, its neighbours slid sideways in a row of short labels, and a label that only just fitted wrapped and pushed everything below it down.
 *
 * The foundation (./choice-layout.ts): a single choice reserves its check's room in EVERY state (`chipSlots`: the slots either side of the words always add up to one
 * check slot) and in every width worked out from the words (`chipChrome`, `chipWidths`), so a chip measures, wraps and is as wide before a tap as after it.
 * Nothing is special-cased by label, text size or width.
 *
 * Every choice question the app's dev states hold (mock/cards/requests.ts: the short, long, very long, detail, nine, unbreakable and multi ones, and the dinner
 * ones) is drawn in a real browser, the way the group lays it out (ui/optionLayout.ts picks a line, even rows or a sideways scroll from the same widths; ChoiceCard's
 * rule picks the alignment), at 390 and 1280 wide, at the text sizes 1.0, 1.3 and 2.0, in light and in dark. Each is drawn waiting and then after every tap there
 * is: a single choice tapped (each option in turn), a multi's chip toggled (each in turn) and answered with several. Every chip's box (x, y, width, height), its lines
 * of words, every neighbour's box and the block below the question must be identical to the pixel before and after. (Light and dark change colours only, so the boxes
 * are expected to match across them too; they are drawn so a colour that came with a size could not hide.)
 *
 * `was` draws the chip as it was (the check added on a tap, the group's shape decided with the check's room on the widest chip only): the browser must find it moving,
 * or the check above could not come back different. Needs a Chrome (ui/headlessChrome.ts); a machine with none runs the source guard only and says so, while a runner that
 * sets SYLO_REQUIRE_CHROME=1 (GitHub Actions does by itself) fails instead.
 */
import { describe, expect, it } from "vitest";
import { CHOICE_QUESTIONS } from "../../../../mock/cards/choice-questions.ts";
import { chrome, measure, REQUIRE, readFileSync } from "../../../../ui/headlessChrome.ts";
import { labelWidth, optionLayout } from "../../../../ui/optionLayout.ts";
import {
  CHIP_CHECK,
  CHIP_CHECK_GAP,
  CHIP_CHECK_SLOT,
  CHIP_PAD,
  CHIP_PAD_MULTI,
  CHIP_TICK,
  CHIP_TICK_GAP,
  checkSlot,
  chipBox,
  chipChrome,
  chipFit,
  chipRadius,
  chipSlots,
  chipWidths,
  choiceAlign,
  choiceLayout,
  choiceShape,
  rowAlign,
  textAlign,
} from "./choice-layout.ts";

type Question = { name: string; multi: boolean; options: { id: string; label: string; detail?: string }[] };
type Mode = "now" | "was";

/** Every choice question in the app's dev states (mock/cards/choice-questions.ts, from which mock/cards/requests.ts builds its scenarios). */
const QUESTIONS: Question[] = CHOICE_QUESTIONS;

const WIDTHS = [390, 1280];
const SCALES = [1, 1.3, 2];
const SCHEMES = ["light", "dark"] as const;
const GAP = 8;
const LABEL = 15;
const DETAIL = 12;
const DONE_PAD = 20;

type Move = { question: string; width: number; scale: number; scheme: string; tap: string; what: string };

/** The page: every cell is drawn waiting and after each tap; the answers are the boxes that moved. */
function page(list: Question[], mode: Mode): string {
  const was = mode === "was";
  const specs = list.flatMap((question) =>
    SCALES.flatMap((scale) =>
      WIDTHS.flatMap((width) =>
        SCHEMES.map((scheme) => {
          const room = width - 32;
          // the widths the group decides its shape by, as ChoiceCard works them out (chipWidths; the chip as it was added the check's room to the widest chip only)
          let own = chipWidths(question.options, question.multi, scale, { label: LABEL, detail: DETAIL });
          if (was && !question.multi) {
            const plain = question.options.map((o) =>
              Math.max(
                labelWidth(o.label, { size: LABEL, scale, chrome: CHIP_PAD * 2 }),
                labelWidth(o.detail ?? "", { size: DETAIL, scale, chrome: CHIP_PAD * 2 }),
              ),
            );
            const widest = plain.indexOf(Math.max(...plain));
            own = plain.map((w, i) => (i === widest ? w + CHIP_CHECK_SLOT : w));
          }
          const widths = [...own, ...(question.multi ? [labelWidth("Done", { size: LABEL, scale, chrome: DONE_PAD * 2 })] : [])];
          const shape = was ? optionLayout({ widths, room, gap: GAP }) : choiceShape(widths, room, GAP);
          const cell = shape.kind === "grid" ? (room - GAP * (shape.columns - 1)) / shape.columns : room;
          const fill = shape.kind === "grid";
          const align = choiceAlign(own, cell, fill);
          const slotsOf = (marked: boolean) => (was ? { lead: marked ? CHIP_CHECK_SLOT : 0, trail: 0 } : chipSlots(align, scale));
          return {
            question,
            scale,
            width,
            scheme,
            shape,
            fill,
            align,
            box: chipBox(question.multi, align),
            doneBox: chipBox(false, "center"),
            line: rowAlign(align),
            label: textAlign(align),
            slots: { waiting: slotsOf(false), marked: slotsOf(true) },
            radius: chipRadius(scale),
          };
        }),
      ),
    ),
  );
  return `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;display:flex;flex-direction:column;flex-shrink:0;min-width:0;margin:0;padding:0;position:relative;align-items:stretch}
body{font-family:Helvetica,Arial,sans-serif}
.t{display:block;overflow-wrap:break-word;min-width:auto}
</style><body><script>
const UNITLESS = new Set(["flexShrink", "flexGrow", "flex", "opacity", "zIndex"]);
const px = (v, k) => (typeof v === "number" && !UNITLESS.has(k) ? v + "px" : v);
const KEY = { paddingStart: "paddingInlineStart", paddingEnd: "paddingInlineEnd" };
const css = (s = {}) => Object.entries(s).map(([k, v]) => { k = KEY[k] || k; return k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) + ":" + px(v, k); }).join(";");
const layout = ${JSON.stringify(choiceLayout)};
const FIT = ${JSON.stringify(chipFit)};
const specs = ${JSON.stringify(specs)};
const PADS = { multi: ${CHIP_PAD_MULTI}, single: ${CHIP_PAD} };
const COLORS = { light: { bg: "#ececec", ink: "#111", inverse: "#fff", chosen: "#111" }, dark: { bg: "#2a2a2a", ink: "#eee", inverse: "#111", chosen: "#eee" } };
const el = (cls, style, ...kids) => { const d = document.createElement("div"); if (cls) d.dataset.role = cls; d.style.cssText = style; d.append(...kids); return d; };
const text = (t, font, style, color) => { const e = document.createElement("span"); e.className = "t";
  e.style.cssText = "font-size:" + font + "px;line-height:" + Math.round(font * 1.33) + "px;font-weight:600;color:" + color + ";" + css(style); e.textContent = t; return e; };
const mark = (w, h, round, color) => el("mark", "width:" + w + "px;height:" + h + "px;border-radius:" + round + "px;background:" + color + ";flex-shrink:0");

// one chip in one state: idle | toggled | chosen | passed | done
function chip(spec, question, o, state) {
  const c = COLORS[spec.scheme], scale = spec.scale, multi = question.multi;
  const ink = state === "chosen" ? c.inverse : c.ink;
  const isDone = o === "done";
  const box = isDone ? { ...spec.doneBox, paddingStart: ${DONE_PAD}, paddingEnd: ${DONE_PAD} } : spec.box;
  const bg = state === "chosen" ? c.chosen : state === "toggled" ? "#cfe0ff" : c.bg;
  const shell = el("chip", "border-radius:" + spec.radius + "px;overflow:hidden;background:" + bg + ";opacity:" + (state === "passed" || (isDone && state === "passed") ? 0.6 : 1) + ";" + (spec.fill ? "flex-grow:1;" : "") + css(box));
  const lab = (t, f, color) => text(t, f * scale, { ...layout.label, ...spec.label }, color);
  if (isDone) { shell.append(el("", css(layout.words), lab("Done", ${LABEL}, ink))); return shell; }
  if (multi) {
    // a ring in its own box in every state, then the words
    const ring = el("mark", "width:${CHIP_TICK}px;height:${CHIP_TICK}px;border-radius:${CHIP_TICK / 2}px;border:1.5px solid " + ink + ";margin-inline-end:${CHIP_TICK_GAP}px;flex-shrink:0;background:" + (state === "toggled" || state === "chosen" ? ink : "transparent"));
    const words = el("", css(layout.words), lab(o.label, ${LABEL}, ink));
    if (o.detail) words.append(lab(o.detail, ${DETAIL}, ink));
    shell.append(el("", css({ ...layout.row, ...layout.words }) + ";gap:${CHIP_CHECK_GAP}px", ring, words));
    return shell;
  }
  // a single choice: the words between their two slots; the check sits in the lead slot once chosen (the detail sits in the same slots)
  const { lead, trail } = state === "chosen" ? spec.slots.marked : spec.slots.waiting;
  const slot = (w, m) => el("", "width:" + w + "px;flex-shrink:0;align-items:flex-start", ...(m ? [m] : []));
  const line = (t, f, color, withMark) => el("line", css({ ...layout.row, ...spec.line }), slot(lead, withMark ? mark(${CHIP_CHECK}, ${CHIP_CHECK}, 6, color) : null), t, slot(trail));
  const words = el("", css(layout.words), line(lab(o.label, ${LABEL}, ink), 0, ink, state === "chosen"));
  if (o.detail) words.append(line(lab(o.detail, ${DETAIL}, ink), 0, ink, false));
  shell.append(words);
  return shell;
}

// the group, laid out as EvenOptions lays it (a line, even rows, or one line that scrolls), above a block that must not move
function group(spec, states) {
  const { question, shape } = spec;
  const items = [...question.options.map((o, i) => chip(spec, question, o, states[i])), ...(question.multi ? [chip(spec, question, "done", states[question.options.length])] : [])];
  const screen = el("screen", "width:" + spec.width + "px;padding:0 16px;gap:10px");
  const body = el("body", "gap:${GAP}px");
  if (shape.kind === "row") body.append(el("", "flex-direction:row;flex-wrap:" + (${was ? "false" : "true"} ? "wrap" : "nowrap") + ";align-items:stretch;gap:${GAP}px", ...items.map((it) => el("", css(FIT), it))));
  else if (shape.kind === "grid") for (const row of chunk(items, shape.columns)) body.append(el("", "flex-direction:row;align-items:stretch;gap:${GAP}px", ...row.map((it) => el("", "flex:1;flex-basis:0;min-width:0", it))));
  else body.append(el("", "flex-direction:row;align-items:stretch;gap:${GAP}px;overflow:hidden", ...items));
  screen.append(el("", "height:20px"), body, el("below", "height:30px"));
  return { screen, items };
}
const chunk = (a, n) => { const r = []; for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n)); return r; };

// every box in the group, relative to its screen, and each chip's lines of words
function boxes(g) {
  const o = g.screen.getBoundingClientRect();
  const r = (e) => { const b = e.getBoundingClientRect(); return [b.left - o.left, b.top - o.top, b.width, b.height].map((n) => Math.round(n * 100) / 100); };
  return {
    chips: g.items.map((it) => ({ box: r(it), lines: [...it.querySelectorAll(".t")].map((t) => Math.round(t.getBoundingClientRect().height)) })),
    below: r(g.screen.querySelector("[data-role=below]")),
    screen: r(g.screen),
  };
}

const moves = [];
let drawn = 0;
for (const spec of specs) {
  const { question } = spec;
  const n = question.options.length;
  const idle = () => Array(n + (question.multi ? 1 : 0)).fill("idle");
  const taps = [];
  for (let i = 0; i < n; i++) {
    if (question.multi) { const s = idle(); s[i] = "toggled"; taps.push({ name: "toggle " + i, s }); }
    else { const s = Array(n).fill("passed"); s[i] = "chosen"; taps.push({ name: "tap " + i, s }); }
  }
  if (question.multi) { const s = Array(n + 1).fill("passed"); s[0] = "chosen"; if (n > 1) s[1] = "chosen"; taps.push({ name: "answer", s }); }
  const draw = (states) => { const g = group(spec, states); document.body.append(g.screen); const b = boxes(g); g.screen.remove(); drawn++; return b; };
  const before = draw(idle());
  for (const tap of taps) {
    const after = draw(tap.s);
    const fail = (what) => moves.push({ question: question.name, width: spec.width, scale: spec.scale, scheme: spec.scheme, tap: tap.name, what });
    const same = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 0.01);
    after.chips.forEach((c, i) => {
      const was = before.chips[i];
      if (!same(c.box, was.box)) {
        const [x0, y0, w0, h0] = was.box, [x1, y1, w1, h1] = c.box;
        const what = [x0 !== x1 ? "slid sideways" : "", y0 !== y1 ? "moved down" : "", w0 !== w1 ? "changed width" : "", h0 !== h1 ? "changed height" : ""].filter(Boolean).join(", ");
        fail("chip " + i + " " + what + ": x " + x0 + " to " + x1 + ", y " + y0 + " to " + y1 + ", w " + w0 + " to " + w1 + ", h " + h0 + " to " + h1);
      }
      if (c.lines.join() !== was.lines.join()) fail("chip " + i + " wrapped differently: line heights " + was.lines + " to " + c.lines);
    });
    if (!same(after.below, before.below)) fail("the block below moved: " + before.below + " to " + after.below);
    if (!same(after.screen, before.screen)) fail("the group's box changed: " + before.screen + " to " + after.screen);
  }
}
const out = document.createElement("pre"); out.id = "out"; out.textContent = JSON.stringify({ drawn, moves }); document.body.append(out);
</script>`;
}

const run = (list: Question[], mode: Mode) => (chrome ? (measure(chrome, page(list, mode), 1280, 900) as { drawn: number; moves: Move[] } | null) : null);

const names = (list: Question[]) => list.map((q) => q.name);

describe("a choice chip's geometry takes no state: nothing moves when you tap one, in a real browser", () => {
  it("has the dev states it claims to cover", () => {
    const have = names(QUESTIONS);
    for (const want of [
      "dinner",
      "dinner-avoid",
      "dinner-long",
      "dinner-long-multi",
      "choice-short",
      "choice-very-long",
      "choice-detail",
      "choice-nine",
      "choice-unbreakable",
      "choice-very-long-multi",
      "choice-nine-multi",
      "choice-detail-multi",
    ]) {
      expect(have, `no dev question ${want}`).toContain(want);
    }
    expect(QUESTIONS.some((q) => q.multi)).toBe(true);
    expect(QUESTIONS.some((q) => !q.multi && q.options.some((o) => o.detail))).toBe(true);
    expect(QUESTIONS.some((q) => q.options.length === 9)).toBe(true);
  });

  it.skipIf(!REQUIRE)("has a Chrome to draw them with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it("every chip's box, every neighbour's and the block below are identical before and after a tap, at 390 and 1280, 1.0, 1.3 and 2.0, light and dark", () => {
    const result = run(QUESTIONS, "now");
    if (!result) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
      console.warn("choice-geometry.render: no browser ran the page; the real-layout check was skipped");
      return;
    }
    expect(result.drawn).toBeGreaterThan(QUESTIONS.length * WIDTHS.length * SCALES.length * SCHEMES.length * 2);
    expect(result.moves.slice(0, 10)).toEqual([]);
  });

  it("finds the chip as it was moving (the check added on a tap): the check can come back different", () => {
    const result = run(QUESTIONS, "was");
    if (!result) {
      expect(REQUIRE).toBe(false);
      return;
    }
    const at = (test: (m: Move) => boolean) => result.moves.filter(test).length;
    expect(
      at((m) => m.what.includes("slid sideways") && m.question === "choice-short" && m.width === 390),
      "a row of short words should slide",
    ).toBeGreaterThan(0);
    expect(
      at((m) => m.what.includes("the block below moved")),
      "a label that just fits should wrap and push the block below",
    ).toBeGreaterThan(0);
    expect(
      at((m) => m.scheme === "dark"),
      "dark should find it too",
    ).toBeGreaterThan(0);
    expect(
      at((m) => m.question.endsWith("multi") || m.question === "dinner-avoid"),
      "a multi's ring was always in its box: nothing of it was ever wrong",
    ).toBe(0);
  });
});

describe("the chip's room for its check is one number everywhere, whatever the state", () => {
  it("the check's slot is in front of the words in every state, and centred words have the same behind them: nothing moves when it arrives", () => {
    expect(chipSlots("start").lead).toBe(CHIP_CHECK_SLOT);
    expect(chipSlots("start").trail).toBe(0);
    expect(chipSlots("center")).toEqual({ lead: CHIP_CHECK_SLOT, trail: CHIP_CHECK_SLOT });
    expect(CHIP_CHECK_SLOT).toBe(CHIP_CHECK + CHIP_CHECK_GAP);
    // the check and its room grow with the text size, never below 1
    expect(checkSlot(2)).toBe(2 * CHIP_CHECK_SLOT);
    expect(checkSlot(0.8)).toBe(CHIP_CHECK_SLOT);
    expect(chipSlots("center", 2)).toEqual({ lead: 2 * CHIP_CHECK_SLOT, trail: 2 * CHIP_CHECK_SLOT });
  });
  it("a chip's width, from its words, takes no state: chipWidths has no state to take", () => {
    const options = [{ label: "Thai" }, { label: "Pizza" }, { label: "Soup", detail: "10 min" }];
    expect(chipWidths(options, false, 1, { label: LABEL, detail: DETAIL })).toEqual(
      options.map((o) =>
        Math.max(
          labelWidth(o.label, { size: LABEL, chrome: chipChrome(false) }),
          labelWidth("detail" in o ? (o.detail as string) : "", { size: DETAIL, chrome: chipChrome(false) }),
        ),
      ),
    );
    // every chip carries the slot, not just the widest
    const narrow = chipWidths([{ label: "A" }], false, 1, { label: LABEL, detail: DETAIL })[0] ?? 0;
    expect(narrow).toBe(labelWidth("A", { size: LABEL, chrome: CHIP_PAD * 2 + CHIP_CHECK_SLOT * 2 }));
  });
  it("a multi's ring takes its room in every state, and a single choice's check has its slot", () => {
    expect(chipChrome(true)).toBe(CHIP_PAD * 2 + CHIP_TICK + CHIP_CHECK_GAP + CHIP_TICK_GAP);
    expect(chipChrome(false)).toBe(CHIP_PAD * 2 + CHIP_CHECK_SLOT * 2);
  });
});

describe("ChoiceCard is built from it", () => {
  const source = readFileSync(new URL("./ChoiceCard.tsx", import.meta.url), "utf8");
  it("both the waiting and the chosen single chip draw MarkedWords from chipSlots, and the shape comes from chipWidths", () => {
    expect(source).toContain("chipSlots(align, fontScale)");
    expect(source).toContain("chipWidths(");
    expect(source.match(/<MarkedWords/g)?.length, "waiting and chosen must both use MarkedWords").toBe(2);
    expect(source, "no width reserved on the widest chip alone").not.toMatch(/\bwidest\b|\breserve\b/);
  });
  it("the lead slot is there in every state: nothing in MarkedWords' layout depends on `marked` (the real card is held by ./choice-card.render.test.ts)", () => {
    const words = source.slice(source.indexOf("function MarkedWords"), source.indexOf("function Tick"));
    expect(words).toContain("{slot(lead, marked)}");
    // `marked` only decides whether the check is drawn, never a width, a height or whether a slot is laid out
    expect(words).not.toMatch(/slot\([^)]*marked\s*\?/);
    expect(words.match(/\bmarked\b/g)?.length, "`marked` is read once, to draw the check").toBe(3);
  });
});
