/**
 * Every strip of chips and pills, drawn in a real browser at the system's text sizes 1.0, 1.3 and 2.0 and at the widths of a small phone to a tablet column.
 * Each strip is built from the very style objects the app ships (./chip-layout.ts, what `ChipRow`, `ChipWord` and `ChipName` apply) with the React Native defaults
 * that differ from a browser's (a column, no shrinking, the box's own size); the invariants at 2.0:
 *
 *   - a chip's word is one line as wide as its text: it is never cut at a letter ("Feature / d" was the Mepedia strip's "Featured" at 2.0), never shrunk;
 *   - nothing is drawn past the strip's edge or the screen's: not a chip, not its dot (the dot was half out of the window).
 *
 * `CONTROL` draws the Mepedia strip as it was (a row that does not wrap, a caption that keeps its width, a chip held to 62%): the browser must find it broken at 2.0,
 * or the check above could not have come back different. Needs a Chrome (ui/headlessChrome.ts); a machine with none runs the source guard only and says so
 * (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it } from "vitest";
import { chipLayout } from "./chip-layout.ts";
import { chrome, measure, REQUIRE, readFileSync } from "./headlessChrome.ts";

type Style = Record<string, string | number>;
/** A node of a strip: a box, a text (`word`: ONE_LINE and never shrunk, `name`: one line that gives way, plain: wraps), or a fixed square (a dot, a chevron). */
type Node =
  | { box: Style; kids: Node[]; role?: "chip" | "row" }
  | { text: string; font: number; kind: "word" | "name" | "plain"; style?: Style }
  | { square: number };

const dot: Node = { square: 8 };
const chevron: Node = { square: 10 };

/** The captions and names a person's data brings: short, and the longest a page name or a caption gets. */
const CAPTIONS = ["30 facts · 6 pages · now", "1,284 facts · 112 pages · Nov 2 – 8"];
const NAMES = ["Biscuit", "Weekly routine", "The long renovation of the house on Elm Street"];

function mepediaFoot(caption: string, name: string, labelled: boolean): Node {
  return {
    box: { ...chipLayout.row, justifyContent: "space-between", paddingHorizontal: 14, paddingVertical: 6, minHeight: 40 },
    role: "row",
    kids: [
      { text: caption, font: 12, kind: "plain", style: { flexShrink: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } },
      {
        box: { ...chipLayout.chip, flexShrink: 1, minWidth: 0, maxWidth: "100%" },
        role: "chip",
        kids: [...(labelled ? [{ text: "Featured", font: 12, kind: "word" as const }] : []), dot, { text: name, font: 12, kind: "name" }, chevron],
      },
    ],
  };
}

/** The strip as it was before ChipRow: no wrap, the caption keeps its width, the chip is held to 62% of what is left, its label gives no ground. */
function controlFoot(caption: string, name: string): Node {
  return {
    box: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", columnGap: 12, paddingHorizontal: 14, minHeight: 40 },
    role: "row",
    kids: [
      { text: caption, font: 12, kind: "plain", style: { flexShrink: 0, whiteSpace: "nowrap" } },
      {
        box: { flexShrink: 1, minWidth: 0, maxWidth: "62%", flexDirection: "row", alignItems: "center", columnGap: 6 },
        role: "chip",
        kids: [
          { text: "Featured", font: 12, kind: "plain", style: { flexShrink: 0 } },
          dot,
          { text: name, font: 12, kind: "plain", style: { flexShrink: 1 } },
          chevron,
        ],
      },
    ],
  };
}

function taskHeader(pill: string, time: string): Node {
  return {
    box: { ...chipLayout.row, justifyContent: "space-between" },
    role: "row",
    kids: [
      {
        box: { flexDirection: "row", alignItems: "center", columnGap: 6, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
        role: "chip",
        kids: [dot, { text: pill, font: 12, kind: "word" }],
      },
      { text: time, font: 13, kind: "plain" },
    ],
  };
}

function startedChip(title: string): Node {
  return {
    box: { flexDirection: "row", alignItems: "center", columnGap: 6, maxWidth: "100%", minHeight: 36, paddingHorizontal: 14 },
    role: "chip",
    kids: [
      {
        box: { flexShrink: 1, flexDirection: "row", alignItems: "baseline", columnGap: 4 },
        kids: [
          { text: "📝  Started:", font: 15, kind: "word" },
          { text: title, font: 15, kind: "name" },
        ],
      },
      chevron,
    ],
  };
}

type Strip = { name: string; node: Node };
const STRIPS: Strip[] = [
  ...CAPTIONS.flatMap((c, ci) =>
    NAMES.flatMap((n, ni) => [
      { name: `mepedia foot ${ci}/${ni}`, node: mepediaFoot(c, n, true) },
      { name: `mepedia foot (a day picked) ${ci}/${ni}`, node: mepediaFoot(c, n, false) },
    ]),
  ),
  ...["Completed", "In progress", "Needs you"].flatMap((p) =>
    ["Started 2 hours ago", "Nov 2, 4:41 PM"].map((t) => ({ name: `task header ${p}/${t}`, node: taskHeader(p, t) })),
  ),
  ...NAMES.map((n, i) => ({ name: `started chip ${i}`, node: startedChip(n) })),
];
const CONTROL: Strip[] = CAPTIONS.flatMap((c, ci) => NAMES.map((n, ni) => ({ name: `control ${ci}/${ni}`, node: controlFoot(c, n) })));

const SCALES = [1, 1.3, 2];
const WIDTHS = [320, 360, 411, 600];

type Fail = { strip: string; scale: number; width: number; what: string };

function page(strips: Strip[]): string {
  return `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;display:flex;flex-direction:column;flex-shrink:0;min-width:0;margin:0;padding:0;position:relative;align-items:stretch}
body{font-family:Helvetica,Arial,sans-serif}
.t{display:block}
.w{white-space:nowrap}
.n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.p{overflow-wrap:anywhere}
</style><body><script>
const UNITLESS = new Set(["flexShrink", "flexGrow", "flex", "opacity", "zIndex"]);
const px = (v, k) => (typeof v === "number" && !UNITLESS.has(k) ? v + "px" : v);
const css = (s = {}) => {
  const o = [];
  for (const [k, v] of Object.entries(s)) {
    if (k === "paddingHorizontal") o.push("padding-left:" + px(v, k), "padding-right:" + px(v, k));
    else if (k === "paddingVertical") o.push("padding-top:" + px(v, k), "padding-bottom:" + px(v, k));
    else if (k === "columnGap") o.push("column-gap:" + px(v, k));
    else if (k === "rowGap") o.push("row-gap:" + px(v, k));
    else if (k === "borderRadius") o.push("border-radius:" + px(v, k));
    else if (k === "whiteSpace") o.push("white-space:" + v);
    else if (k === "textOverflow") o.push("text-overflow:" + v);
    else o.push(k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) + ":" + px(v, k));
  }
  return o.join(";");
};
const build = (n, scale, out) => {
  if ("square" in n) { const e = document.createElement("div"); e.style.cssText = "width:" + n.square + "px;height:" + n.square + "px;background:#888"; e.dataset.role = "square"; return e; }
  if ("text" in n) {
    const e = document.createElement("span");
    e.className = "t " + (n.kind === "word" ? "w" : n.kind === "name" ? "n" : "p");
    e.dataset.role = n.kind;
    e.style.cssText = "font-size:" + n.font * scale + "px;line-height:" + Math.round(n.font * 1.33 * scale) + "px;" + css(n.kind === "word" ? { flexShrink: 0 } : n.kind === "name" ? { flexShrink: 1, minWidth: 0 } : {}) + ";" + css(n.style);
    e.textContent = n.text;
    return e;
  }
  const e = document.createElement("div");
  e.style.cssText = css(n.box);
  if (n.role) e.dataset.role = n.role;
  for (const k of n.kids) e.append(build(k, scale, out));
  return e;
};
const strips = ${JSON.stringify(strips)};
const fails = [];
let drawn = 0;
for (const strip of strips) for (const scale of ${JSON.stringify(SCALES)}) for (const width of ${JSON.stringify(WIDTHS)}) {
  const screen = document.createElement("div");
  screen.style.cssText = "width:" + width + "px;margin-bottom:8px";
  const root = build(strip.node, scale);
  screen.append(root);
  document.body.append(screen);
  drawn++;
  const edge = screen.getBoundingClientRect().right;
  const fail = (what) => fails.push({ strip: strip.name, scale, width, what });
  for (const el of screen.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    if (r.right > edge + 0.5) fail((el.dataset.role || el.tagName) + " runs " + Math.round(r.right - edge) + "px past the edge");
    if (r.left < -0.5) fail((el.dataset.role || el.tagName) + " starts left of the screen");
    if (el.dataset.role === "word") {
      const lh = parseFloat(el.style.lineHeight);
      if (r.height > lh * 1.5) fail("a word wrapped");
      if (el.scrollWidth > el.clientWidth + 1) fail("a word is cut: " + el.textContent);
    }
    if (el.dataset.role === "plain" || el.dataset.role === "p") {
      const lh = parseFloat(el.style.lineHeight);
      const words = el.textContent.split(" ");
      // a plain text wraps at spaces; a break inside a word is a line break where a word is longer than its box
      const probe = document.createElement("span"); probe.style.cssText = el.style.cssText + ";white-space:nowrap;position:absolute;visibility:hidden"; probe.className = "t";
      for (const w of words) { probe.textContent = w; document.body.append(probe); const ww = probe.getBoundingClientRect().width; probe.remove(); if (ww > r.width + 1) fail("a word is broken inside itself: " + w); }
    }
  }
  screen.remove();
}
const o = document.createElement("pre"); o.id = "out"; o.textContent = JSON.stringify({ drawn, fails }); document.body.append(o);
</script>`;
}

const run = (strips: Strip[]) => (chrome ? (measure(chrome, page(strips), 800, 600) as { drawn: number; fails: Fail[] } | null) : null);

describe("strips of chips, in a real browser, at 1.0, 1.3 and 2.0", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw them with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it("draws every chip whole, on one line, inside the screen", () => {
    const result = run(STRIPS);
    if (!result) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
      console.warn("chip.render: no browser ran the page; the real-layout check was skipped");
      return;
    }
    expect(result.drawn).toBe(STRIPS.length * SCALES.length * WIDTHS.length);
    expect(result.fails.slice(0, 12)).toEqual([]);
  });

  it("finds the strip as it was broken at 2.0 (the check can come back different)", () => {
    const result = run(CONTROL);
    if (!result) {
      expect(REQUIRE).toBe(false);
      return;
    }
    const at2 = result.fails.filter((f) => f.scale === 2 && f.width >= 360 && f.width <= 411);
    expect(at2.length, "the old Mepedia strip should fail at 2.0 on a phone").toBeGreaterThan(0);
    expect(result.fails.filter((f) => f.scale === 1 && f.width >= 411).length, "and be fine at 1.0").toBe(0);
  });
});

/** The strips above stand for the app's: each strip's component must still be built from the shared parts, or the drawing above says nothing about it. */
describe("the strips are built from the shared chip parts", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const BUILT_FROM: Array<[string, string[]]> = [
    ["../features/mepedia/tab/Parts.tsx", ["<ChipRow", "<ChipWord", "<ChipName", "chipLayout.chip"]],
    ["../features/background/TaskHeader.tsx", ["<ChipRow", "<ChipWord"]],
  ];
  for (const [file, parts] of BUILT_FROM) {
    it(`${file.split("/").pop()} uses ${parts.join(", ")}`, () => {
      const source = read(file);
      for (const part of parts) expect(source, `${file} lost ${part}`).toContain(part);
    });
  }
  it("the shared parts keep the rules the drawing relies on", () => {
    expect(chipLayout.row.flexWrap).toBe("wrap");
    expect(chipLayout.word.flexShrink).toBe(0);
    expect(chipLayout.chip.maxWidth).toBe("100%");
    const chip = read("./Chip.tsx");
    expect(chip).toContain("{...ONE_LINE}");
  });
});
