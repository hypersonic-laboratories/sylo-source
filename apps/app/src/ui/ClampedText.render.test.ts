/**
 * The web's clamp in a real browser: the very `fitToLines` the app ships (clampDom.ts, with the cut rule of clamp.ts), run on a line-clamped box the way
 * react-native-web draws `numberOfLines`, at a run of widths. Every clamped title must end at a word or a letter with a closing "…", fit its lines, keep all
 * it can (the next place a cut may fall would not fit), and grow only by whole words as the box widens (no jitter). Needs a Chrome (ui/headlessChrome.ts); a
 * machine with none runs the numeric tests in clamp.test.ts only and says so (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it } from "vitest";
import { chrome, measure, node, REQUIRE, readFileSync } from "./headlessChrome.ts";

const strip = (rel: string) => {
  const { stripTypeScriptTypes } = node.getBuiltinModule("node:module") as { stripTypeScriptTypes(code: string): string };
  return stripTypeScriptTypes(readFileSync(new URL(rel, import.meta.url), "utf8")).replace(/^export /gmu, "");
};

const TITLES = [
  "a small hedgehog reading a tiny leather-bound book by a frosted window on a snowy evening",
  "A cozy hedgehog curled up on a knitted blanket beside a frosted window with soft amber light",
  "日本語の長いタイトルがここにあって、二行に収まらないので途中で切れる必要があります。続きもあります",
  "Family trip 👨‍👩‍👧 to the 🇯🇵 coast with grandma, the dog, and 👍🏽 everybody else we could fit in the car",
  "see https://example.com/a/very/long/path/to/somewhere/that/does/not/break and then some more words",
  "short",
];
const WIDTHS = Array.from({ length: 24 }, (_, i) => 110 + i * 8);
const LINE = 20;

type Row = { title: number; limit: number; width: number; shown: string; lines: number; fits: boolean; nextFits: boolean; heard: string; spill: number };
type Long = { limit: number; width: number; bounded: string; whole: string; units: number; ms: number };

function page(): string {
  return `<!doctype html><meta charset=utf-8><style>
body{margin:0;font:600 15px/${LINE}px Helvetica,Arial,"Hiragino Sans",sans-serif}
.c{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;text-overflow:ellipsis}
.o{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
</style><body><script>
${strip("./clamp.ts")}
${strip("./clampDom.ts")}
const titles = ${JSON.stringify(TITLES)};
// react-native-web draws one line as no wrapping with an ellipsis, and more as a line clamp
const box = (limit, width) => {
  const el = document.createElement("div");
  el.className = limit === 1 ? "o" : "c";
  el.style.cssText = "width:" + width + "px" + (limit === 1 ? "" : ";-webkit-line-clamp:" + limit);
  return el;
};
const over = (el, limit) => (limit === 1 ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1);
const rows = [];
for (const [ti, title] of titles.entries()) for (const limit of [1, 2, 3]) for (const width of ${JSON.stringify(WIDTHS)}) {
  const el = box(limit, width);
  el.textContent = title;
  document.body.append(el);
  const cuts = cutIndices(title);
  const shown = fitToLines(el, limit, title, false, () => cuts, (end) => endedAt(title, end));
  announce(el, title, shown);
  const fits = !over(el, limit);
  // with the browser's own clamp off, the cut and its "…" still stand in the lines they were fitted to (a "…" on a line of its own would be clamped over: "......")
  const clampWas = el.style.webkitLineClamp;
  if (limit > 1) el.style.webkitLineClamp = "none";
  const spill = limit > 1 ? Math.max(0, el.scrollHeight - limit * ${LINE}) : 0;
  el.style.webkitLineClamp = clampWas;
  const lines = Math.round(el.clientHeight / ${LINE});
  const heard = el.textContent;
  let nextFits = false;
  if (shown !== title) {
    const head = shown.slice(0, -1).trimEnd();
    const next = cuts.find((i) => i > head.length && endedAt(title, i) !== shown);
    if (next !== undefined) { el.textContent = endedAt(title, next); nextFits = !over(el, limit); }
  }
  rows.push({ title: ti, limit, width, shown, lines, fits, nextFits, heard, spill });
  el.remove();
}
// a 30 KB email in the same boxes: the work bounded to what the lines can hold gives the very cut the whole text gives
const email = "Hi there, " + "the quarterly numbers and the travel appendix are attached for review. ".repeat(450);
const longs = [];
for (const limit of [1, 2, 6]) for (const width of [140, 220, 300]) {
  const el = box(limit, width);
  el.textContent = email;
  document.body.append(el);
  const t0 = performance.now();
  const bounded = clip(email, holds(limit, el.clientWidth, 15));
  const got = fitToLines(el, limit, bounded, bounded !== email, () => cutIndices(bounded), (end) => endedAt(email, end));
  const ms = performance.now() - t0;
  el.textContent = email;
  const all = cutIndices(email);
  const whole = fitToLines(el, limit, email, false, () => all, (end) => endedAt(email, end));
  longs.push({ limit, width, bounded: got, whole, units: bounded.length, ms });
  el.remove();
}
const out = document.createElement("pre");
out.id = "out";
out.textContent = JSON.stringify({ rows, longs });
document.body.append(out);
</script>`;
}

describe("the web's clamp, in a real browser", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it("ends every title at a word or a letter, in its lines, keeping all it can, and grows by whole words with the width", () => {
    const result = chrome ? (measure(chrome, page()) as { rows: Row[]; longs: Long[] } | null) : null;
    const rows = result?.rows;
    if (!result || !rows) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
      console.warn("ClampedText.render: no browser ran the page; the real-layout check was skipped");
      return;
    }
    expect(rows.length).toBe(TITLES.length * 3 * WIDTHS.length);
    let clamped = 0;
    for (const r of rows) {
      const title = TITLES[r.title] as string;
      const where = `title ${r.title}, ${r.limit} lines, ${r.width}px`;
      expect(r.fits, `${where}: fits its lines`).toBe(true);
      // a screen reader reads the whole title (and the cut is not read twice): the element's text is the title, then the ellipsis only the eye gets
      // (a text of several lines keeps its "…" right after the cut and the unseen rest after it; a line keeps the rest before it)
      expect(r.heard.replace("\u2026", ""), `${where}: the whole title is there to be read`).toBe(title);
      expect(r.heard.includes("\u2026"), `${where}: with its ellipsis, for the eye`).toBe(r.shown !== title);
      expect(r.spill, `${where}: no line of its own for the ellipsis`).toBe(0);
      expect(r.lines, where).toBeLessThanOrEqual(r.limit);
      if (r.shown === title) continue;
      clamped += 1;
      // written here, not read from the cut rule under test: a Latin title ends where a word does (the next thing is a space, after any punctuation that hung on the word),
      // a Japanese one at a letter (an even number of whole letters: never inside a surrogate pair), an address anywhere past its first 16 characters
      const head = r.shown.slice(0, -1);
      expect(r.shown.endsWith("\u2026"), `${where}: ends in an ellipsis`).toBe(true);
      expect(title.startsWith(head.trimEnd()), `${where}: is the start of the title`).toBe(true);
      const rest = title.slice(head.length);
      if (r.title === 2)
        expect(
          rest.codePointAt(0) !== undefined && (rest.codePointAt(0) as number) > 0x2e80 && !/^[\uDC00-\uDFFF]/u.test(rest),
          `${where}: ends at a letter`,
        ).toBe(true);
      else if (r.title === 4)
        // (a cut never ends on the punctuation that hung on its word: the "." of "example.com" is dropped, and it is the cut's 16th character into the address)
        expect(
          /^[\p{P}\p{S}]*\s/u.test(rest) || head.length + (/^[^\p{L}\p{N}\s]*/u.exec(rest)?.[0].length ?? 0) - 4 >= 16,
          `${where}: ends at a word or deep in the address: ${r.shown}`,
        ).toBe(true);
      else expect(/^[\p{P}\p{S}]*\s/u.test(rest), `${where}: ends at a word: ${r.shown}`).toBe(true);
      // and never inside an emoji or a flag
      expect(/^(?:\u200D|[\uFE00-\uFE0F]|\p{Mn}|[\u{1F3FB}-\u{1F3FF}])/u.test(rest), `${where}: ends inside a letter`).toBe(false);
      expect(r.nextFits, `${where}: kept all it could: ${r.shown}`).toBe(false);
    }
    expect(clamped).toBeGreaterThan(40);
    // a 30 KB text measured on what its lines can hold only gives the cut the whole text gives
    expect(result.longs.length).toBe(9);
    for (const l of result.longs) {
      expect(l.bounded, `${l.limit} lines, ${l.width}px`).toBe(l.whole);
      expect(l.units, `${l.limit} lines, ${l.width}px: what was measured`).toBeLessThan(1500);
    }
    // the same title and limit at a wider box shows at least as much of it
    for (const t of TITLES.keys()) {
      for (const limit of [1, 2, 3]) {
        let before = 0;
        for (const r of rows.filter((x) => x.title === t && x.limit === limit)) {
          const kept = r.shown === TITLES[t] ? (TITLES[t] as string).length : r.shown.length - 1;
          expect(kept, `title ${t}, ${limit} lines, ${r.width}px: shows less than at a narrower box`).toBeGreaterThanOrEqual(before - 1);
          before = kept;
        }
      }
    }
  }, 120_000);
});

/** The chip's layout: a row that holds "Started:" and the name, the name a flex item that shrinks and hugs its words; and a block box for the seams. */
function hugPage(): string {
  return `<!doctype html><meta charset=utf-8><style>
body{margin:0;font:15px/20px Helvetica,Arial,sans-serif}
.row{display:flex;flex-direction:row;align-items:baseline;column-gap:4px}
.name{display:block;flex-shrink:1;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.o{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
</style><body><div class=row id=row style="width:200px"><div>Started:</div><div class=name id=name></div></div><script>
${strip("./clamp.ts")}
${strip("./clampDom.ts")}
const fit = (el, t) => {
  const bounded = clip(t, holds(1, el.clientWidth || 200, 15));
  const shown = fitToLines(el, 1, bounded, bounded !== t, (tier) => cutIndices(bounded, tier), (e) => endedAt(t, e));
  announce(el, t, shown, bounded);
  return shown;
};
const t = "Alpaca sanctuary relocation plan for the spring";
const el = document.getElementById("name"); el.textContent = t;
const row = document.getElementById("row");
const out = {};
out.shown = fit(el, t);
out.hugAt200 = el.clientWidth;
// the row widens: the box is the room the whole title has, not the width of its cut, so it grows by itself
row.style.width = "600px";
out.hugAt600 = el.clientWidth;
out.heard = el.textContent;
out.shownAt600 = fit(el, t);
// and narrows again
row.style.width = "200px";
out.hugBack = el.clientWidth;
out.shownBack = fit(el, t);
// a short word before a long run, in a block box 150 px wide
const seams = [];
for (const text of ["Re: Supercalifragilisticexpialidociousness of things", "Invoice INV-2026-10-31-ACME-CORPORATION-LIMITED-0001", "jack.kim.long.address@example-company.com"]) {
  const b = document.createElement("div"); b.className = "o"; b.style.width = "150px"; b.textContent = text; document.body.append(b);
  const bounded = clip(text, holds(1, 150, 15));
  const shown = fitToLines(b, 1, bounded, bounded !== text, (tier) => cutIndices(bounded, tier), (e) => endedAt(text, e));
  seams.push({ text, shown, fits: b.scrollWidth <= b.clientWidth + 1, width: b.scrollWidth });
}
out.seams = seams;
const pre = document.createElement("pre"); pre.id = "out"; pre.textContent = JSON.stringify(out); document.body.append(pre);
</script>`;
}

describe("the web's clamp of a one-line title in a box that hugs its words, in a real browser", () => {
  it("grows back with its row, shrinks with it, and keeps most of its line when a short word comes before a long run", () => {
    const got = chrome
      ? (measure(chrome, hugPage()) as {
          shown: string;
          hugAt200: number;
          hugAt600: number;
          heard: string;
          shownAt600: string;
          hugBack: number;
          shownBack: string;
          seams: { text: string; shown: string; fits: boolean; width: number }[];
        } | null)
      : null;
    if (!got) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
      console.warn("ClampedText.render: no browser ran the hug page; skipped");
      return;
    }
    const title = "Alpaca sanctuary relocation plan for the spring";
    // cut to the row it had...
    expect(got.shown.endsWith("\u2026")).toBe(true);
    expect(got.shown.length).toBeLessThan(title.length);
    // ...the box is the room the whole title has: it grew with the row (before: it stayed as wide as its cut, and the row's growth was never seen)
    expect(got.hugAt600).toBeGreaterThan(got.hugAt200 + 100);
    expect(got.heard).toContain(title);
    // refitted for the room it has now: the whole title
    expect(got.shownAt600).toBe(title);
    // and shortened again for the narrow row, to the cut it had
    expect(got.hugBack).toBeLessThan(got.hugAt600);
    expect(got.shownBack).toBe(got.shown);
    for (const s of got.seams) {
      expect(s.fits, s.text).toBe(true);
      expect(s.shown.endsWith("\u2026"), s.text).toBe(true);
      // "Re…" and "Invoice…" left most of the line empty
      expect(s.width, `${s.text}: ${s.shown}`).toBeGreaterThanOrEqual(150 * 0.5);
    }
  }, 120_000);
});
