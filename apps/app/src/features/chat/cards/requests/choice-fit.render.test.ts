/**
 * No choice chip is ever wider than its column. On the web at 1280 wide with 2.0 text the "detail" question's long chip was 1122 px
 * wide in a 904 px column, so its words were cut mid-word and the second option sat off the screen, out of reach. The row never wrapped and never shrank
 * (a flex row with `flex-shrink: 0` boxes, react-native-web's default for every View, and a width guess that did not know the text size).
 *
 * The foundation (./choice-layout.ts: `choiceShape`, `chipFit`; ui/EvenOptions.tsx: `wrap`): a chip is clamped to its row (`max-width: 100%`, free to be narrower than
 * its words) and its words wrap inside it; a group on one line wraps onto more rows; and a question never scrolls sideways (no line and no even rows: one chip to a row).
 * None of it depends on the width guess being right, so every dev question is drawn here twice per cell: shaped with the right text size, and shaped BLIND (the guess made at
 * 1.0 for text drawn at the real size, which is what the web does at a text size the page cannot read, and what any wrong guess does anywhere).
 *
 * Every dev choice question (mock/cards/choice-questions.ts) is drawn at 320, 390, 600, 768, 900, 1024, 1280 and 1440 wide, in a column of the whole width (less gutters) and,
 * from 768, in the narrower column a sidebar leaves, at 1.0, 1.3 and 2.0, built from the very objects the app ships. In each: every chip's box is inside its column
 * (left and right), no word is cut or drawn past its chip, and every option can be reached (on the screen, in the column).
 *
 * `was` draws it as it was (a line that never wraps, chips as wide as their words, one line that scrolls where nothing fits): the browser must find it overflowing at the
 * owner's cell, or the check above could not come back different. Needs a Chrome (ui/headlessChrome.ts); a machine with none runs the source guards only and says so,
 * while a runner that sets SYLO_REQUIRE_CHROME=1 (GitHub Actions does by itself) fails instead.
 */
import { describe, expect, it } from "vitest";
import { CHOICE_QUESTIONS } from "../../../../mock/cards/choice-questions.ts";
import { chrome, measure, REQUIRE, readFileSync } from "../../../../ui/headlessChrome.ts";
import { labelWidth, optionLayout } from "../../../../ui/optionLayout.ts";
import {
  CHIP_CHECK_GAP,
  CHIP_CHECK_SLOT,
  CHIP_PAD,
  CHIP_TICK,
  CHIP_TICK_GAP,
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

type Mode = "now" | "was";
type Fail = { question: string; width: number; column: number; scale: number; blind: boolean; what: string };

const WIDTHS = [320, 390, 600, 768, 900, 1024, 1280, 1440];
const SCALES = [1, 1.3, 2];
const GAP = 8;
const LABEL = 15;
const DETAIL = 12;
const DONE_PAD = 20;
/** The page's gutters, and the column a sidebar leaves from a tablet's width up (1280 less the sidebar and gutters is the owner's 904). */
const GUTTER = 32;
const SIDEBAR = 344;

function cells() {
  return CHOICE_QUESTIONS.flatMap((question) =>
    WIDTHS.flatMap((width) =>
      [width - GUTTER, ...(width >= 768 ? [width - GUTTER - SIDEBAR] : [])].flatMap((column) =>
        SCALES.flatMap((scale) => [false, true].map((blind) => ({ question, width, column, scale, blind }))),
      ),
    ),
  );
}

function page(mode: Mode): string {
  const was = mode === "was";
  const specs = cells().map(({ question, width, column, scale, blind }) => {
    const guess = blind ? 1 : scale;
    // as it was, a single choice's chip counted one check slot of chrome (the slot is now on both sides of centred words)
    const chrome = was ? CHIP_PAD * 2 + (question.multi ? CHIP_TICK + CHIP_CHECK_GAP + CHIP_TICK_GAP : CHIP_CHECK_SLOT) : chipChrome(question.multi, guess);
    const own = was
      ? question.options.map((o) =>
          Math.max(labelWidth(o.label, { size: LABEL, scale: guess, chrome }), labelWidth(o.detail ?? "", { size: DETAIL, scale: guess, chrome })),
        )
      : chipWidths(question.options, question.multi, guess, { label: LABEL, detail: DETAIL });
    const widths = [...own, ...(question.multi ? [labelWidth("Done", { size: LABEL, scale: guess, chrome: DONE_PAD * 2 })] : [])];
    const shape = was ? optionLayout({ widths, room: column, gap: GAP }) : choiceShape(widths, column, GAP);
    const fill = shape.kind === "grid";
    const cell = shape.kind === "grid" ? (column - GAP * (shape.columns - 1)) / shape.columns : column;
    const align = choiceAlign(own, cell, fill);
    return {
      question,
      width,
      column,
      scale,
      blind,
      shape,
      fill,
      box: chipBox(question.multi, align),
      doneBox: chipBox(false, "center"),
      line: rowAlign(align),
      label: textAlign(align),
      slots: chipSlots(align, scale),
      radius: chipRadius(scale),
    };
  });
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
const layout = ${JSON.stringify(choiceLayout)};
const FIT = WAS ? {} : ${JSON.stringify(chipFit)};
const specs = ${JSON.stringify(specs)};
const el = (role, style, ...kids) => { const d = document.createElement("div"); if (role) d.dataset.role = role; d.style.cssText = style; d.append(...kids); return d; };
const text = (t, font, style, role) => { const e = document.createElement("span"); e.className = "t"; e.dataset.role = role;
  e.style.cssText = "font-size:" + font + "px;line-height:" + Math.round(font * 1.33) + "px;font-weight:600;" + css(style); e.textContent = t; return e; };
function chip(spec, o) {
  const { question, scale } = spec;
  const isDone = o === "done";
  const box = isDone ? { ...spec.doneBox, paddingStart: ${DONE_PAD}, paddingEnd: ${DONE_PAD} } : spec.box;
  // the chip: the Animated.View, the Pressable and the face, each as wide as the row lets it be (chipFit) and no wider
  const face = el("chip", "border-radius:" + spec.radius + "px;overflow:hidden;background:#eee;" + (spec.fill ? "flex-grow:1;" : "") + css({ ...FIT, ...box }));
  const lab = (t, f, role) => text(t, f * scale, { ...layout.label, ...spec.label }, role);
  if (isDone) face.append(el("", css(layout.words), lab("Done", ${LABEL}, "label")));
  else if (question.multi) {
    const ring = el("", "width:${CHIP_TICK}px;height:${CHIP_TICK}px;border-radius:${CHIP_TICK / 2}px;background:#888;margin-inline-end:${CHIP_TICK_GAP}px;flex-shrink:0");
    const words = el("", css(layout.words), lab(o.label, ${LABEL}, "label"));
    if (o.detail) words.append(lab(o.detail, ${DETAIL}, "detail"));
    face.append(el("", css({ ...layout.row, ...layout.words }) + ";gap:6px", ring, words));
  } else {
    const { lead, trail } = spec.slots;
    const slot = (w) => el("", "min-width:" + w + "px;width:" + w + "px;flex-shrink:0");
    const line = (t) => el("", css({ ...layout.row, ...spec.line }), slot(lead), t, slot(trail));
    const words = el("", css(layout.words), line(lab(o.label, ${LABEL}, "label")));
    if (o.detail) words.append(line(lab(o.detail, ${DETAIL}, "detail")));
    face.append(words);
  }
  return el("outer", css(FIT) + (spec.fill ? ";flex-grow:1" : ""), el("", css(FIT) + (spec.fill ? ";flex-grow:1" : ""), face));
}
const chunk = (a, n) => { const r = []; for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n)); return r; };
const fails = [];
let drawn = 0, chips = 0;
for (const spec of specs) {
  const { question, shape } = spec;
  const items = [...question.options.map((o) => chip(spec, o)), ...(question.multi ? [chip(spec, "done")] : [])];
  const screen = el("screen", "width:" + (spec.column + ${GUTTER}) + "px;padding:0 ${GUTTER / 2}px");
  const body = el("body", "gap:${GAP}px");
  if (shape.kind === "row") body.append(el("", "flex-direction:row;flex-wrap:" + (WAS ? "nowrap" : "wrap") + ";align-items:stretch;gap:${GAP}px", ...items));
  else if (shape.kind === "grid") for (const row of chunk(items, shape.columns)) body.append(el("", "flex-direction:row;align-items:stretch;gap:${GAP}px", ...row.map((it) => el("", "flex:1;flex-basis:0;min-width:0", it))));
  else body.append(el("scroll", "flex-direction:row;align-items:stretch;gap:${GAP}px;overflow:hidden", ...items));
  screen.append(body);
  document.body.append(screen);
  drawn++;
  const col = body.getBoundingClientRect();
  const fail = (what) => fails.push({ question: question.name, width: spec.width, column: spec.column, scale: spec.scale, blind: spec.blind, what });
  items.forEach((it, i) => {
    const face = it.querySelector("[data-role=chip]");
    const b = face.getBoundingClientRect();
    chips++;
    if (b.width > col.width + 0.5) fail("chip " + i + " is " + Math.round(b.width) + " wide in a column of " + Math.round(col.width));
    if (b.left < col.left - 0.5) fail("chip " + i + " starts " + Math.round(col.left - b.left) + " before its column");
    if (b.right > col.right + 0.5) fail("chip " + i + " ends " + Math.round(b.right - col.right) + " past its column (it is " + Math.round(b.width) + " wide, at x " + Math.round(b.left - col.left) + ")");
    if (b.right > spec.column + ${GUTTER} + 0.5) fail("chip " + i + " is off the screen");
    for (const t of face.querySelectorAll(".t")) {
      const range = document.createRange(); range.selectNodeContents(t);
      for (const rc of range.getClientRects()) if (rc.right > b.right + 0.5 || rc.left < b.left - 0.5) fail("the words of chip " + i + " run past the chip (" + t.dataset.role + ")");
      if (t.scrollWidth > t.clientWidth + 1) fail("the words of chip " + i + " are cut (" + t.dataset.role + ")");
    }
  });
  screen.remove();
}
const out = document.createElement("pre"); out.id = "out"; out.textContent = JSON.stringify({ drawn, chips, fails }); document.body.append(out);
</script>`;
}

const run = (mode: Mode) => (chrome ? (measure(chrome, page(mode), 1600, 900) as { drawn: number; chips: number; fails: Fail[] } | null) : null);

describe("no choice chip is ever wider than its column, in a real browser", () => {
  it("has the cells it claims to cover", () => {
    const all = cells();
    expect(all.length).toBe(CHOICE_QUESTIONS.length * (WIDTHS.length + WIDTHS.filter((w) => w >= 768).length) * SCALES.length * 2);
    expect(all.some((c) => c.question.name === "choice-detail" && c.width === 1280 && c.column === 904 && c.scale === 2 && c.blind)).toBe(true);
    expect(CHOICE_QUESTIONS.length).toBe(12);
  });

  it.skipIf(!REQUIRE)("has a Chrome to draw them with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  // Renders every width, text size and width guess: over 5 s on a busy CI runner.
  it("every chip is inside its column, whole and reachable, at every width, text size and width guess", () => {
    const result = run("now");
    if (!result) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
      console.warn("choice-fit.render: no browser ran the page; the real-layout check was skipped");
      return;
    }
    expect(result.drawn).toBe(cells().length);
    expect(result.chips).toBeGreaterThan(cells().length * 2);
    expect(result.fails.slice(0, 10)).toEqual([]);
  }, 60_000);

  // The same full page as above: over 5 s on a busy CI runner.
  it("finds the group as it was overflowing at the owner's cell (1280, 2.0, detail): the check can come back different", () => {
    const result = run("was");
    if (!result) {
      expect(REQUIRE).toBe(false);
      return;
    }
    const owner = result.fails.filter((f) => f.question === "choice-detail" && f.width === 1280 && f.column === 904 && f.scale === 2);
    expect(owner.length, "the chip that ran past a 904 px column").toBeGreaterThan(0);
    expect(
      owner.some((f) => f.what.includes("past its column")),
      "past its column",
    ).toBe(true);
    expect(
      result.fails.some((f) => f.blind),
      "a width guess made at the wrong text size overflows",
    ).toBe(true);
  }, 60_000);
});

describe("ChoiceCard is built from it", () => {
  const card = readFileSync(new URL("./ChoiceCard.tsx", import.meta.url), "utf8");
  const even = readFileSync(new URL("../../../../ui/EvenOptions.tsx", import.meta.url), "utf8");
  it("never scrolls, wraps its line, and clamps every box between the row and the words", () => {
    expect(card).toContain("overflow={CHOICE_OVERFLOW}");
    expect(card).toMatch(/<EvenOptions[^>]*\bwrap\b/);
    // the option wrapper, the chip's wrapper, its hit area and its face, for a chip and for Done
    expect(card.match(/chipFit/g)?.length, "chipFit on every box between the row and the words").toBeGreaterThanOrEqual(9);
    expect(even).toContain('flexWrap: "wrap"');
    // EvenOptions applies it where the shape is a line (the real card, drawn with a width guess far too small, is held by ./choice-card.render.test.ts)
    expect(even).toMatch(/wrap \? styles\.wrap/);
    expect(choiceShape([100, 100, 100], 150, GAP).kind, "never one line that scrolls").not.toBe("scroll");
  });
  it("a chip's chrome counts the check's slot on both sides, at every text size", () => {
    expect(chipChrome(false, 2)).toBe(CHIP_PAD * 2 + chipSlots("center", 2).lead * 2);
  });
});
