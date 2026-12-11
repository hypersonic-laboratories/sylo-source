/**
 * Choice chips with labels as long as a line, drawn in a real browser at the widths of a small phone to a tablet column and at the system's text sizes 1.0, 1.3
 * and 2.0, in every state a chip is in: waiting, TAPPED (answered while you watch), and answered as a reload seeds it. Each chip is built from the very objects the
 * app ships (./choice-layout.ts: `chipBox`, `chipRadius`, `choiceAlign`, `choiceLayout`, what `ChoiceCard` applies) with the React Native defaults that differ from a
 * browser's (a column, no shrinking, the box's own size). The owner's bar, from the web at 390 pt:
 *
 *   - a label longer than the chip is wide wraps onto more lines, and every word of it sits inside the chip: nothing is cut, nothing is drawn past the chip's edge;
 *   - a short label stays on one line;
 *   - the words keep the chip's padding at every edge in every state, the check included: a tapped chip is the answered chip, not a chip with its padding taken
 *     away (it was: the last word met the edge and a letter was cut);
 *   - no line of words and no check meets the chip's rounded corner, however tall the label grows (a full pill clipped the first and last lines from about four);
 *   - where any label in a question wraps, every label in it starts at the same edge.
 *
 * `CONTROL` draws the chip as it was (nothing between the chip and its Text may shrink; a tapped chip keeps its width and loses its padding; a full pill; every label
 * centred): the browser must find it failing, or the checks above could not have come back different. Needs a Chrome (ui/headlessChrome.ts); a machine with none runs the
 * source guard only and says so, while a runner that sets SYLO_REQUIRE_CHROME=1 (GitHub Actions does by itself) fails instead, so CI can never pass this check unseen.
 */
import { describe, expect, it } from "vitest";
import { chrome, measure, REQUIRE, readFileSync } from "../../../../ui/headlessChrome.ts";
import { labelWidth } from "../../../../ui/optionLayout.ts";
import {
  CHIP_CHECK,
  CHIP_CHECK_GAP,
  CHIP_CHECK_SLOT,
  CHIP_PAD,
  CHIP_PAD_MULTI,
  chipBox,
  chipChrome,
  chipRadius,
  chipSlots,
  choiceAlign,
  choiceLayout,
  rowAlign,
  textAlign,
} from "./choice-layout.ts";

type Style = Record<string, string | number>;
type State = "waiting" | "tapped" | "seeded";
type Option = { label: string; detail?: string; state: State };
type Question = { name: string; multi: boolean; options: Option[] };
type Mode = { name: "now" | "was" | "centred" };

const SHORT = "Thai";
const LONG = "Something warm and cosy: pasta with garlic, chilli and whatever greens are in the fridge";
const LONGER = "Quick and fresh: eggs on toast with tomatoes and a handful of rocket, a squeeze of lemon and the last of the good bread";
const VERY =
  "Something warm and cosy and slow: a big pot of pasta with garlic, chilli, anchovies, whatever greens are in the fridge, a little lemon, plenty of olive oil, a handful of toasted breadcrumbs and a grating of hard cheese, eaten on the sofa with the lights low";
const WORD = "Supercalifragilisticexpialidocious-and-antidisestablishmentarianism-pasta-with-extra-garlic-and-cheese";

const q = (name: string, multi: boolean, ...options: [string, State, string?][]): Question => ({
  name,
  multi,
  options: options.map(([label, state, detail]) => ({ label, state, ...(detail ? { detail } : {}) })),
});
/** Every question is drawn once per state of its first option: waiting, tapped, seeded. */
const QUESTIONS: Question[] = (["waiting", "tapped", "seeded"] as const).flatMap((state) => [
  q(`words ${state}`, false, [SHORT, state], ["Pizza", "waiting"], ["Soup", "waiting"]),
  q(`short beside long ${state}`, false, [LONG, state], ["Quick one", "waiting"]),
  q(`two long ${state}`, false, [LONG, state], [LONGER, "waiting", "About 10 min, one pan"]),
  q(`very long ${state}`, false, [VERY, state], ["Quick one", "waiting"]),
  q(
    `detail ${state}`,
    false,
    [LONG, state, "About 25 minutes, one pot, and a lot of washing up afterwards if you are not careful with the chilli"],
    ["Quick", "waiting", "10 min"],
  ),
  q(`unbreakable ${state}`, false, [WORD, state], ["Quick one", "waiting"]),
  q(`several ${state}`, true, [LONG, state], [LONGER, state, "Sam doesn't eat it"], ["Soup", "waiting"]),
]);

const SCALES = [1, 1.3, 2];
const WIDTHS = [320, 390, 411, 600];
type Fail = { question: string; scale: number; width: number; what: string };

/** The chip as it was: its words' boxes and its Text kept the width of their words, a tapped chip kept its width and lost its padding, a full pill, centred. */
const WAS = {
  layout: { row: { ...choiceLayout.row }, words: {}, label: {} } as { row: Style; words: Style; label: Style },
};

function page(list: Question[], mode: Mode): string {
  const was = mode.name === "was";
  const layout = was ? WAS.layout : (choiceLayout as unknown as { row: Style; words: Style; label: Style });
  // the rule the app applies, evaluated here per window width and text size (a function cannot cross into the page, so its answers do)
  const specs = list.flatMap((question) =>
    SCALES.flatMap((scale) =>
      WIDTHS.map((width) => {
        const room = width - 32;
        // the chip as it was reserved nothing for the check; the chip as it is reserves its slot in every state (chipChrome)
        const chrome = was ? CHIP_PAD * 2 + (question.multi ? 18 + CHIP_CHECK_GAP + 2 : 0) : chipChrome(question.multi, scale);
        const own = question.options.map((o) =>
          Math.max(labelWidth(o.label, { size: 15, scale, chrome }), labelWidth(o.detail ?? "", { size: 12, scale, chrome })),
        );
        // one to a row, as the group lays out when a long label does not fit beside another one
        const stacked = own.reduce((a, b) => a + b, 0) + 8 * (own.length - 1) > room;
        const align = was || mode.name === "centred" ? "center" : choiceAlign(own, stacked ? room : 1e9, stacked);
        const box = chipBox(question.multi, align);
        // the boxes of words and the Text, as ChoiceCard aligns them (the chip as it was left both to the browser's default)
        const words = {};
        const line = was ? {} : rowAlign(align);
        const label = was ? {} : textAlign(align);
        // the room either side of a single choice's words: as it was, none waiting and the check's in front once chosen; as it is, one slot's worth in every state
        const slots = was
          ? { waiting: { lead: 0, trail: 0 }, marked: { lead: CHIP_CHECK + CHIP_CHECK_GAP, trail: 0 } }
          : { waiting: chipSlots(align, scale), marked: chipSlots(align, scale) };
        return { question, scale, width, align, stacked, box, words, line, label, slots, radius: was ? 9999 : chipRadius(scale) };
      }),
    ),
  );
  return `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;display:flex;flex-direction:column;flex-shrink:0;min-width:0;margin:0;padding:0;position:relative;align-items:stretch}
body{font-family:Helvetica,Arial,sans-serif}
.t{display:block;overflow-wrap:break-word;min-width:auto}
</style><body><script>
const WAS = ${was};
const UNITLESS = new Set(["flexShrink", "flexGrow", "flex", "opacity", "zIndex"]);
const px = (v, k) => (typeof v === "number" && !UNITLESS.has(k) ? v + "px" : v);
const KEY = { paddingStart: "paddingInlineStart", paddingEnd: "paddingInlineEnd" };
const css = (s = {}) => Object.entries(s).map(([k, v]) => { k = KEY[k] || k; return k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) + ":" + px(v, k); }).join(";");
const text = (t, font, style, role) => { const e = document.createElement("span"); e.className = "t"; e.dataset.role = role; e.dataset.font = font;
  e.style.cssText = "font-size:" + font + "px;line-height:" + Math.round(font * 1.33) + "px;font-weight:600;" + css(style); e.textContent = t; return e; };
const layout = ${JSON.stringify(layout)};
const specs = ${JSON.stringify(specs)};
const SLOT = ${CHIP_CHECK_SLOT}, PAD = ${CHIP_PAD}, PAD_MULTI = ${CHIP_PAD_MULTI}, CHECK = ${CHIP_CHECK}, GAP = ${CHIP_CHECK_GAP};
const fails = [];
let drawn = 0;
for (const spec of specs) {
  const { question, scale, width } = spec;
  const screen = document.createElement("div");
  screen.style.cssText = "width:" + width + "px;padding:0 16px;margin-bottom:8px;gap:8px;" + (spec.stacked ? "" : "");
  const lefts = [];
  let anyWrapped = false;
  const chips = [];
  for (const o of question.options) {
    const chip = document.createElement("div");
    chip.dataset.role = "chip";
    let box = spec.box;
    // the old tapped chip: it kept the width it had waiting and lost its horizontal padding
    if (WAS && o.state === "tapped") box = { ...box, paddingStart: 0, paddingEnd: 0 };
    chip.style.cssText = "flex-grow:1;border-radius:" + spec.radius + "px;overflow:hidden;background:#eee;" + css(box);
    const row = document.createElement("div");
    row.style.cssText = css({ ...layout.row, ...layout.words }) + ";gap:" + GAP + "px";
    const words = document.createElement("div");
    words.style.cssText = css({ ...layout.words, ...spec.words });
    const chosen = o.state !== "waiting";
    const mark = (size, round) => { const m = document.createElement("div"); m.dataset.role = "mark"; m.style.cssText = "width:" + size + "px;height:" + size + "px;border-radius:" + round + "px;background:#888;flex-shrink:0"; return m; };
    const label = text(o.label, 15 * scale, { ...layout.label, ...spec.label }, "label");
    const detail = o.detail ? text(o.detail, 12 * scale, { ...layout.label, ...spec.label }, "detail") : null;
    if (question.multi) {
      row.append(mark(18, 9));
      words.append(label); if (detail) words.append(detail);
      row.append(words);
      chip.append(row);
    } else {
      // a single choice: the words between their two slots, the check in the lead slot once chosen (the detail sits in the same slots)
      const { lead, trail } = chosen ? spec.slots.marked : spec.slots.waiting;
      const slot = (w, m) => { const d = document.createElement("div"); d.style.cssText = "width:" + w + "px;flex-shrink:0;align-items:flex-start"; if (m) d.append(m); return d; };
      const line = (lead, text) => { const l = document.createElement("div"); l.style.cssText = css({ ...layout.row, ...spec.line }); l.append(slot(lead, null), text, slot(trail, null)); return l; };
      const first = line(lead, label);
      if (chosen) first.firstChild.append(mark(WAS ? CHECK : Math.round(CHECK * Math.max(1, scale)), 6));
      words.append(first); if (detail) words.append(line(lead, detail));
      chip.append(words);
    }
    chips.push({ chip, o });
    screen.append(chip);
  }
  document.body.append(screen);
  drawn++;
  const fail = (what) => fails.push({ question: question.name, scale, width, what });
  for (const { chip, o } of chips) {
    const box = chip.getBoundingClientRect();
    const padStart = question.multi ? PAD_MULTI : PAD;
    const r = Math.min(spec.radius, box.height / 2);
    const rects = [];
    for (const el of chip.querySelectorAll("[data-role=label],[data-role=detail]")) {
      const range = document.createRange(); range.selectNodeContents(el);
      for (const rc of range.getClientRects()) rects.push({ rc, what: el.dataset.role });
      const rr = el.getBoundingClientRect();
      if (el.scrollWidth > el.clientWidth + 1) fail(el.dataset.role + " is cut");
      const line = Math.round(parseFloat(el.dataset.font) * 1.33);
      const lines = Math.round(rr.height / line);
      if (el.dataset.role === "label" && lines > 1) anyWrapped = true;
      const natural = document.createElement("span"); natural.className = "t"; natural.style.cssText = el.style.cssText + ";white-space:nowrap;position:absolute;visibility:hidden"; natural.textContent = el.textContent;
      document.body.append(natural); const nw = natural.getBoundingClientRect().width; natural.remove();
      const reserved = WAS ? (o.state !== "waiting" && el.dataset.role === "label" ? CHECK + GAP : 0) : spec.slots.waiting.lead + spec.slots.waiting.trail;
      const room = box.width - padStart - PAD - (question.multi ? 18 + GAP + 2 : reserved);
      if (nw > room + 1 && lines < 2) fail(el.dataset.role + " is wider than the chip and did not wrap (" + o.state + ")");
      if (nw <= room - 1 && lines !== 1) fail(el.dataset.role + " fits and still wrapped (" + o.state + ")");
    }
    for (const m of chip.querySelectorAll("[data-role=mark]")) rects.push({ rc: m.getBoundingClientRect(), what: "check" });
    for (const { rc, what } of rects) {
      if (rc.left < box.left + padStart - 0.5) fail(what + " is " + Math.round(rc.left - box.left) + " from the chip's start edge, under its " + padStart + " padding (" + o.state + ")");
      if (rc.right > box.right - PAD + 0.5) fail(what + " is " + Math.round(box.right - rc.right) + " from the chip's end edge, under its " + PAD + " padding (" + o.state + ")");
      // a corner of the rect that falls outside the chip's rounded corner (a point x, y in from the corner is inside while (r-x)^2 + (r-y)^2 <= r^2)
      const corners = [[rc.left - box.left, rc.top - box.top], [box.right - rc.right, rc.top - box.top], [rc.left - box.left, box.bottom - rc.bottom], [box.right - rc.right, box.bottom - rc.bottom]];
      for (const [x, y] of corners) if (x < r && y < r && (r - x) ** 2 + (r - y) ** 2 > r * r + 0.5) { fail(what + " meets the chip's rounded corner (" + o.state + ")"); break; }
    }
    // where the words start, from the chip's start edge: the check or the first word
    const first = chip.querySelector("[data-role=mark],[data-role=label]").getBoundingClientRect();
    lefts.push({ at: Math.round(first.left - box.left), words: chip.querySelector("[data-role=label]").getBoundingClientRect().left - box.left });
  }
  // one rule for the whole question: where any label wraps, every label's words start at the same edge (the check is in front of the chosen one's)
  if (anyWrapped) {
    const label = lefts.map((l) => Math.round(l.words));
    const marks = chips.map(({ chip, o }, i) => (o.state !== "waiting" && !question.multi ? 0 : null));
    const wordsAt = lefts.map((l, i) => Math.round(l.words) - (WAS && marks[i] === 0 ? CHECK + GAP : 0));
    if (new Set(wordsAt).size > 1) fail("labels in one question start at different edges: " + JSON.stringify(wordsAt));
  }
  screen.remove();
}
const o = document.createElement("pre"); o.id = "out"; o.textContent = JSON.stringify({ drawn, fails }); document.body.append(o);
</script>`;
}

const run = (list: Question[], mode: Mode) => (chrome ? (measure(chrome, page(list, mode), 800, 600) as { drawn: number; fails: Fail[] } | null) : null);

describe("a choice chip with a label as long as a line, in a real browser, at 1.0, 1.3 and 2.0, in every state", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw them with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it("wraps a long label inside its chip with its padding, whole, tapped or not, clear of the corners, and starts every label at one edge", () => {
    const result = run(QUESTIONS, { name: "now" });
    if (!result) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
      console.warn("choice-layout.render: no browser ran the page; the real-layout check was skipped");
      return;
    }
    expect(result.drawn).toBe(QUESTIONS.length * SCALES.length * WIDTHS.length);
    expect(result.fails.slice(0, 12)).toEqual([]);
  });

  it("finds the chip as it was (cut off at a phone's width, a tapped chip with no padding, a pill clipping a tall label, mixed starts): the check can come back different", () => {
    const result = run(QUESTIONS, { name: "was" });
    if (!result) {
      expect(REQUIRE).toBe(false);
      return;
    }
    const at = (test: (f: Fail) => boolean) => result.fails.filter(test).length;
    expect(
      at((f) => f.width === 390 && f.scale === 1 && f.what.includes("did not wrap")),
      "the old chip should fail to wrap at 390",
    ).toBeGreaterThan(0);
    expect(
      at((f) => f.what.includes("(tapped)") && f.what.includes("padding")),
      "a tapped chip with no padding should fail",
    ).toBeGreaterThan(0);
    expect(
      at((f) => f.what.includes("rounded corner")),
      "a pill should clip a tall label",
    ).toBeGreaterThan(0);
    expect(
      at((f) => f.question.startsWith("words ")),
      "and a few short words were never the trouble",
    ).toBe(0);
  });
});

describe("the chip's alignment check can come back different", () => {
  it("finds a short label centred beside a wrapped long one starting elsewhere", () => {
    const result = run(QUESTIONS, { name: "centred" });
    if (!result) {
      expect(REQUIRE).toBe(false);
      return;
    }
    expect(result.fails.filter((f) => f.what.includes("different edges")).length).toBeGreaterThan(0);
    expect(result.fails.filter((f) => f.question.startsWith("words ")).length, "and a few short words were never the trouble").toBe(0);
  });
});

describe("the chip is built from the shared layout, the same in every state", () => {
  const source = readFileSync(new URL("./ChoiceCard.tsx", import.meta.url), "utf8");
  it("ChoiceCard applies choiceLayout to its row, its boxes of words and its Text", () => {
    for (const part of ["...choiceLayout.row", "words: choiceLayout.words", "label: choiceLayout.label", "styles.words", "styles.label"]) {
      expect(source, `ChoiceCard lost ${part}`).toContain(part);
    }
  });
  it("the shared layout lets every box between the chip and its Text shrink", () => {
    expect(choiceLayout.words).toEqual({ flexShrink: 1, minWidth: 0 });
    expect(choiceLayout.label).toEqual({ flexShrink: 1, minWidth: 0 });
  });
  it("the chip's box and corner take no state: a tapped chip keeps no width and drops no padding", () => {
    expect(source).toContain("chipBox(multi, align)");
    expect(source).toContain("chipRadius(");
    expect(source, "a chip must not keep its waiting width").not.toMatch(/const keep\b|setWidth|paddingHorizontal:\s*0/);
    expect(source, "no full pill on a chip").not.toContain("radius.full");
  });
  it("the corner leaves the padding's corner point inside the curve at every text size", () => {
    for (const scale of [1, 1.3, 2, 3]) {
      const r = chipRadius(scale);
      for (const [x, y] of [
        [CHIP_PAD_MULTI, 10],
        [CHIP_PAD, 10],
      ] as const)
        expect((r - x) ** 2 + (r - y) ** 2, `scale ${scale}`).toBeLessThanOrEqual(r * r);
    }
  });
  it("one rule for alignment: centred until any label wraps in its cell, then every label starts at the start edge", () => {
    expect(choiceAlign([80, 90], 358, true)).toBe("center");
    expect(choiceAlign([80, 700], 358, true)).toBe("start");
    expect(choiceAlign([80, 700], 358, false)).toBe("center");
  });
});
