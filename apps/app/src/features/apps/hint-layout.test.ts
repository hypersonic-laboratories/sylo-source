/**
 * The line under Manage apps' tab bar preview, at the system's text sizes (owner batch 1, D1: at Android font scale 1.3 "The tab bar is full. Drive moves to your
 * sidebar." wrapped to two lines inside a box one line tall, so the first line was cropped and "sidebar." was gone; fine at 1.0).
 *
 * The note is drawn in a real browser from the very style objects the app ships (./hint-layout.ts, what `TabBarPreview` applies), at 1.0, 1.3, 1.5 and 2.0 and at the
 * width of a small phone to a tablet column. The invariant: the box is as tall as the lines its words take, whatever the size, so nothing is cut. `CONTROL` is the box as it
 * was (a fixed 16 pt tall): the browser must find it too short at 1.3, or the check above could not have come back different. Needs a Chrome (ui/headlessChrome.ts);
 * a machine with none runs the source guards only and says so (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it } from "vitest";
import { chrome, measure, REQUIRE, readFileSync } from "../../ui/headlessChrome.ts";
import { hintLayout } from "./hint-layout.ts";

type Style = Record<string, string | number>;

/** The footnote the note is set in (design/typography.ts): 13 pt on an 18 pt line at 1x. */
const FONT = 13;
const LINE = 18;
/** Every note the screen says. */
const NOTES = [
  "The tab bar is full. Drive moves to your sidebar.",
  "The tab bar is full. Mepedia moves to your sidebar.",
  "Your apps are still loading. Try again in a moment.",
];
const SCALES = [1, 1.3, 1.5, 2];
const WIDTHS = [320, 360, 411, 600];
/** The sheet's own side padding, which the box sits inside. */
const SHEET_PAD = 20;
/** A line box's leading above and below the glyphs: a box a hair under its line (the old 16 under an 18) shows every glyph; a whole line short does not. */
const SLACK = 4;

/** The box as it was: one 16 pt line's room, the words centred in it. */
const CONTROL_BOX: Style = { height: 16, alignItems: "center", justifyContent: "center" };

type Fail = { note: string; scale: number; width: number; what: string };

function page(box: Style, text: Style): string {
  return `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;display:flex;flex-direction:column;flex-shrink:0;min-width:0;margin:0;padding:0;position:relative;align-items:stretch}
body{font-family:Helvetica,Arial,sans-serif}
.t{display:block}
</style><body><script>
const UNITLESS = new Set(["flexShrink", "flexGrow", "flex", "opacity", "zIndex"]);
const px = (v, k) => (typeof v === "number" && !UNITLESS.has(k) ? v + "px" : v);
const MAP = { alignSelf: "align-self", alignItems: "align-items", justifyContent: "justify-content", textAlign: "text-align" };
const css = (s) => {
  const o = [];
  for (const [k, v] of Object.entries(s)) {
    if (k === "paddingHorizontal") o.push("padding-left:" + px(v, k), "padding-right:" + px(v, k));
    else if (MAP[k]) o.push(MAP[k] + ":" + v);
    else o.push(k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) + ":" + px(v, k));
  }
  return o.join(";");
};
const fails = [];
let drawn = 0;
for (const note of ${JSON.stringify(NOTES)}) for (const scale of ${JSON.stringify(SCALES)}) for (const width of ${JSON.stringify(WIDTHS)}) {
  const sheet = document.createElement("div");
  sheet.style.cssText = "width:" + width + "px;padding:0 ${SHEET_PAD}px;margin-bottom:8px;align-items:center";
  const box = document.createElement("div");
  box.style.cssText = css(${JSON.stringify(box)});
  const text = document.createElement("span");
  text.className = "t";
  text.style.cssText = "font-size:${FONT}px;font-size:calc(${FONT}px * " + scale + ");line-height:" + Math.round(${LINE} * scale) + "px;" + css(${JSON.stringify(text)});
  text.textContent = note;
  box.append(text);
  sheet.append(box);
  document.body.append(sheet);
  drawn++;
  const b = box.getBoundingClientRect();
  const t = text.getBoundingClientRect();
  const fail = (what) => fails.push({ note, scale, width, what });
  const lines = Math.round(t.height / Math.round(${LINE} * scale));
  if (b.height < t.height - ${SLACK}) fail("the box is " + Math.round(b.height) + " tall for " + lines + " lines (" + Math.round(t.height) + ")");
  if (t.top < b.top - ${SLACK} || t.bottom > b.bottom + ${SLACK}) fail("the words run outside the box");
  if (t.left < sheet.getBoundingClientRect().left - 0.5 || t.right > sheet.getBoundingClientRect().right + 0.5) fail("the words run past the sheet");
  sheet.dataset.lines = String(lines);
}
const wrapped = [...document.querySelectorAll("[data-lines]")].filter((e) => Number(e.dataset.lines) > 1).length;
const o = document.createElement("pre"); o.id = "out"; o.textContent = JSON.stringify({ drawn, wrapped, fails }); document.body.append(o);
</script>`;
}

type Result = { drawn: number; wrapped: number; fails: Fail[] };
const run = (box: Style) => (chrome ? (measure(chrome, page(box, hintLayout.text), 800, 600) as Result | null) : null);

describe("the note under the tab bar preview, in a real browser, at 1.0, 1.3, 1.5 and 2.0", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it("is as tall as its lines, so no line is cut", () => {
    const result = run(hintLayout.box);
    if (!result) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
      console.warn("hint-layout: no browser ran the page; the real-layout check was skipped");
      return;
    }
    expect(result.drawn).toBe(NOTES.length * SCALES.length * WIDTHS.length);
    expect(result.wrapped, "the sizes must make the note wrap, or this proves nothing").toBeGreaterThan(0);
    expect(result.fails.slice(0, 12)).toEqual([]);
  });

  it("finds the box as it was too short once the note wraps (the check can come back different)", () => {
    const result = run(CONTROL_BOX);
    if (!result) {
      expect(REQUIRE).toBe(false);
      return;
    }
    expect(result.fails.filter((f) => f.scale === 1.3 && f.width <= 411).length, "the old 16 pt box should fail at 1.3 on a phone").toBeGreaterThan(0);
    expect(result.fails.filter((f) => f.scale === 1 && f.width >= 411).length, "and be fine at 1.0").toBe(0);
  });
});

describe("the note's box sets no height of its own", () => {
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const source = code(readFileSync(new URL("./TabBarPreview.tsx", import.meta.url), "utf8"));

  it("has no height, maxHeight or fixed-height constant in the layout it ships", () => {
    expect(Object.keys(hintLayout.box).filter((key) => /height/iu.test(key))).toEqual([]);
    expect(Object.keys(hintLayout.text).filter((key) => /height/iu.test(key))).toEqual([]);
    expect(hintLayout.box).not.toHaveProperty("position");
  });

  it("is what TabBarPreview draws the note in, on the bar and beside the rail, and sets no height around it", () => {
    expect(source).toContain("hintLayout.box");
    expect(source).toContain("hintLayout.text");
    expect(source).not.toMatch(/\bHINT_H\b/u);
    // the old hint boxes: an absolute `hintBox` and a `railHint`, each a fixed 16
    expect(source).not.toMatch(/hintBox|railHint/u);
  });
});
