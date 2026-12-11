/**
 * The page and its PDF cannot drift: the reader's own components (DocumentMarkdown, drawn by react-native-web, the web build's renderer) are rendered
 * to markup, and the structure read from that render (its headings, its table's rows and cells, its list items, its code) is held against the
 * structure read from the PDF's bytes. A table that lost a cell, a heading set as a paragraph or a list item that went missing fails here.
 */

import type { PageRead } from "@sylo/protocol/client/doc-page";
import { readPage } from "@sylo/protocol/client/doc-page";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HEAT_PUMP, SEMI_CHARMED } from "../../mock/cards/pages";
import { documentPdf, layoutAt, layoutDocument, STUB } from "./document-pdf";
import { CJK_PAGE, PLAIN_REPORT, PODCAST_PAGE, WIDE_TABLE_DOC } from "./document-pdf.fixture";
import { type FontKey, textWidth } from "./pdf-fonts";
import { noFallbackFonts, useFallbackFonts } from "./pdf-fonts.testing";
import { readPdf } from "./pdf-read.testing";

const FONT_KEYS: Record<string, FontKey> = {
  Helvetica: "sans",
  "Helvetica-Bold": "sans-bold",
  "Helvetica-Oblique": "sans-italic",
  "Helvetica-BoldOblique": "sans-bold-italic",
  "Times-Roman": "serif",
  "Times-Italic": "serif-italic",
  Courier: "mono",
  "Courier-Bold": "mono-bold",
  // a fallback font's strings: set by their own advances, which the registered fonts answer
  Fallback: "sans",
  "Fallback-Bold": "sans-bold",
};

// the real react-native cannot be parsed by Node: the web build's renderer stands in, with the few native modules the reader's text and table reach
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, ScrollView: (web as unknown as Record<string, unknown>).ScrollView },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    makeMutable: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("react-native-gesture-handler", () => ({ VirtualGestureDetector: ({ children }: { children: unknown }) => children }));
vi.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
vi.mock("../../fx/useSidewaysPan", () => ({ useSidewaysPan: () => ({ grouped: false, pan: null, scroller: { current: null }, farthest: { set: () => {} } }) }));
vi.mock("../../ui/useFontScale", () => ({ useFontScale: () => 1 }));
vi.mock("../../design/useReducedMotion", () => ({ useReducedMotion: () => true }));
vi.mock("../../design/theme", async () => {
  const { colors } = await import("../../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }) };
});
vi.mock("@/design", async () => {
  const { colors } = await import("../../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }), family: () => "Inter", face: () => ({ fontFamily: "Inter" }) };
});
vi.mock("@/features/chat/ui/SourceChips", () => ({ SourceChips: () => null }));
vi.mock("@/features/chat/ui/act", () => ({ openConfirmed: () => {} }));
vi.mock("@/features/chat/ui/ConfirmLink", () => ({ ConfirmLink: () => null }));
vi.mock("@/features/mepedia/pictures", () => ({ usePagePicture: () => undefined }));
vi.mock("@/features/things/handoff", () => ({ openInChat: () => {} }));
vi.mock("@/features/chat/cards/artifacts/page/PageArt", () => ({ PageArt: () => null }));
vi.mock("../../ui/Text", async () => {
  const web = await import("react-native-web");
  return {
    Text: ({ variant: _v, color: _c, align: _a, maxFontSizeMultiplier: _m, lineBreakStrategyIOS: _l, ...rest }: Record<string, unknown>) =>
      createElement(web.Text, rest as never),
  };
});
vi.mock("../../ui", async () => {
  const web = await import("react-native-web");
  return {
    PressableScale: ({ children }: { children: unknown }) => createElement(web.View, null, children as never),
    Text: ({ variant: _v, color: _c, align: _a, maxFontSizeMultiplier: _m, lineBreakStrategyIOS: _l, ...rest }: Record<string, unknown>) =>
      createElement(web.Text, rest as never),
  };
});
vi.mock("../../core/links/new-tab", () => ({ isDeadWebLink: () => false, notePointerDown: () => {}, pressWasDrag: () => false }));
vi.mock("../../core/links/open-url", () => ({ openPage: () => {} }));

import { DocumentMarkdown } from "../chat/cards/artifacts/DocumentMarkdown";
import { PageView } from "../chat/cards/artifacts/page/PageView";

// ───────────────────────────────────────── the render, read back

type Node = { tag: string; attrs: string; children: (Node | string)[] };

/** The markup react-native-web writes as a tree. */
function parse(html: string): Node {
  const root: Node = { tag: "#root", attrs: "", children: [] };
  const stack = [root];
  for (const m of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi)) {
    const top = stack[stack.length - 1] as Node;
    if (m[4] !== undefined) {
      top.children.push(
        m[4]
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#x27;/g, "'"),
      );
    } else if (m[1] === "/") {
      stack.pop();
    } else {
      const node: Node = { tag: m[2] as string, attrs: m[3] as string, children: [] };
      top.children.push(node);
      if (!/\/$/.test(m[3] as string) && !["br", "img"].includes(node.tag)) stack.push(node);
    }
  }
  return root;
}

const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(""));
/** The words in reading order: a span (a link, a run of bold) is inline, every other element starts a new word. */
const flat = (n: Node | string): string => (typeof n === "string" ? n : n.tag === "span" ? textOf(n) : ` ${n.children.map(flat).join("")} `);
const words = (s: string) => s.split(/\s+/).filter(Boolean);
const elements = (n: Node, test: (n: Node) => boolean, out: Node[] = []): Node[] => {
  if (test(n)) out.push(n);
  for (const c of n.children) if (typeof c !== "string") elements(c, test, out);
  return out;
};
const flexGrow = (n: Node) => Number(/flex-grow:([\d.]+)/.exec(n.attrs)?.[1] ?? Number.NaN);
/** Drawn as a shape in the PDF (a bullet, a box), or a fold's sign: not words there. */
const MARKS = new Set(["•", "◦", "▪", "☑", "☐", "–", "+"]);

type Table = { cells: string[][]; weights: number[] };

/** What the reader drew: its headings, each table as rows of cells with the column weights the screen gave them, and every word in reading order. */
function screen(element: ReactElement) {
  const tree = parse(renderToStaticMarkup(element));
  const headings = elements(tree, (n) => /role="heading"/.test(n.attrs)).map(textOf);
  // a table row is an element whose children are all cells that carry a flex-grow
  const rows = elements(tree, (n) => n.children.length > 1 && n.children.every((c) => typeof c !== "string" && Number.isFinite(flexGrow(c))));
  const tables: Table[] = [];
  for (const row of rows) {
    const cells = row.children.map((c) => textOf(c));
    const weights = row.children.map((c) => flexGrow(c as Node));
    const last = tables[tables.length - 1];
    if (last && last.cells[0]?.length === cells.length && last.weights.join() === weights.join()) last.cells.push(cells);
    else tables.push({ cells: [cells], weights });
  }
  return { headings, tables, all: words(flat(tree)).filter((w) => !MARKS.has(w)) };
}

const markdown = (source: string) => screen(createElement(DocumentMarkdown, { source, veil: "#FFFFFF" }));
const page = (source: string) => screen(createElement(PageView, { read: readPage(source) as PageRead }));

type Op = ReturnType<typeof readPdf>["pages"][number]["text"][number] & { page: number };

/** What the PDF drew, from its bytes. The footer (the title and "n of N") is the PDF's own, set at the foot of every page. */
function paper(bytes: Uint8Array, tables: readonly Table[] = []) {
  const read = readPdf(bytes);
  const squash = (s: string) => s.replace(/\s+/g, "");
  const ops: Op[] = read.pages.flatMap((p, page) => {
    const text = p.text.filter((t) => t.y < p.height - 52);
    // a table that goes on to another page repeats its head there: the screen's table has it once, so the repeat is not a difference
    for (const table of tables) {
      const head = squash((table.cells[0] ?? []).join(""));
      let used = 0;
      let got = "";
      while (page > 0 && used < text.length && got.length < head.length) got += squash((text[used++] as (typeof text)[number]).text);
      if (page > 0 && got === head) return text.slice(used).map((t) => ({ ...t, page }));
    }
    return text.map((t) => ({ ...t, page }));
  });
  // strings that follow one another on a line with no gap are one word's runs (a link, then the full stop after it)
  const right = (t: Op) => t.x + textWidth(FONT_KEYS[t.font] as FontKey, t.size, t.text);
  const chunks: string[] = [];
  let prev: Op | undefined;
  for (const t of ops) {
    if (prev !== undefined && prev.page === t.page && Math.abs(t.y - prev.y) < 0.01 && Math.abs(t.x - right(prev)) < 0.05) chunks[chunks.length - 1] += t.text;
    else chunks.push(t.text);
    prev = t;
  }
  return { read, ops, right, all: chunks.flatMap(words) };
}

type Box = { page: number; x0: number; x1: number; y0: number; y1: number };

/** Each cell of a table as the box its strings fill, found by reading the PDF's strings in the order the screen's cells come. */
function cellBoxes(made: ReturnType<typeof paper>, table: Table): Box[][] | undefined {
  const squash = (s: string) => s.replace(/\s+/g, "");
  const first = squash(table.cells[0]?.[0] ?? "");
  for (let start = 0; start < made.ops.length; start++) {
    if (!squash((made.ops[start] as Op).text).length || !first.startsWith(squash((made.ops[start] as Op).text))) continue;
    let at = start;
    const grid: Box[][] = [];
    for (const row of table.cells) {
      const boxes: Box[] = [];
      for (const cell of row) {
        const want = squash(cell);
        let got = "";
        const own: Op[] = [];
        while (got.length < want.length && at < made.ops.length) {
          const op = made.ops[at++] as Op;
          got += squash(op.text);
          own.push(op);
        }
        if (got !== want || own.length === 0) {
          boxes.length = 0;
          break;
        }
        boxes.push({
          page: (own[0] as Op).page,
          x0: Math.min(...own.map((o) => o.x)),
          x1: Math.max(...own.map(made.right)),
          y0: Math.min(...own.map((o) => o.y - o.size)),
          y1: Math.max(...own.map((o) => o.y)),
        });
      }
      if (boxes.length !== row.length) break;
      grid.push(boxes);
    }
    if (grid.length === table.cells.length) return grid;
  }
  return undefined;
}

/** What differs between the reader's render of a document and the PDF made from it: nothing, when they are the same document. */
function differences(shown: ReturnType<typeof screen>, bytes: Uint8Array, o: { spaces?: boolean } = {}): string[] {
  const made = paper(bytes, shown.tables);
  const problems: string[] = [];
  if (!made.read.wellFormed) problems.push("the file is not well formed");
  // the standard fonts have no true minus and no subscript two: they are set as a hyphen and a plain 2 (pdf-fonts), the only changes from what the screen says
  const upper = (a: string[]) => a.map((w) => w.normalize("NFKD").toUpperCase().replaceAll("−", "-"));
  const want = upper(shown.all);
  const got = upper(made.all);
  // Chinese and Japanese have no spaces to break a line at: the PDF breaks between any two characters, so what is compared is the characters
  const [a, b] = o.spaces === false ? [want.join(""), got.join("")] : [want.join(" "), got.join(" ")];
  if (a !== b) {
    const at = [...a].findIndex((c, i) => c !== [...b][i]);
    problems.push(
      `the words differ at character ${at}: the screen has "${[...a].slice(at, at + 12).join("")}", the PDF has "${[...b].slice(at, at + 12).join("")}"`,
    );
  }
  for (const heading of shown.headings) {
    if (
      !made.ops.some(
        (t) =>
          t.font.includes("Bold") && heading.toUpperCase().replace(/\s+/g, "").startsWith(t.text.toUpperCase().replace(/\s+/g, "")) && t.text.trim() !== "",
      )
    )
      problems.push(`heading "${heading}" is not set in bold`);
  }
  shown.tables.forEach((table, n) => {
    const grid = cellBoxes(made, table);
    if (grid === undefined) {
      problems.push(`table ${n + 1}: its cells are not all in the PDF, in order`);
      return;
    }
    const cols = table.cells[0]?.length ?? 0;
    // columns: left to right in every row, never overlapping, and the same stretch down the table
    for (let c = 0; c + 1 < cols; c++) {
      const left = Math.max(...grid.map((r) => (r[c] as Box).x1));
      const right = Math.min(...grid.map((r) => (r[c + 1] as Box).x0));
      if (left > right + 0.01) problems.push(`table ${n + 1}: column ${c + 1} runs into column ${c + 2}`);
    }
    // rows: top to bottom, never overlapping (a row that carries on to the next page starts above the last)
    grid.forEach((row, r) => {
      const above = grid[r - 1];
      if (above && (row[0] as Box).page === (above[0] as Box).page && Math.min(...row.map((b) => b.y0)) < Math.max(...above.map((b) => b.y1)) - 0.01)
        problems.push(`table ${n + 1}: row ${r + 1} overlaps row ${r}`);
    });
  });
  return problems;
}

describe("the reader's render and the PDF hold the same document", () => {
  it("a plain document: the same words, headings in bold, and a table with every cell in its own row and column", () => {
    const shown = markdown(PLAIN_REPORT);
    expect(shown.tables).toHaveLength(1);
    expect(shown.tables[0]?.cells).toHaveLength(4);
    expect(differences(shown, documentPdf({ title: "Quarterly notes", body: PLAIN_REPORT }))).toEqual([]);
  });

  it("a page: the head, the index, the numbered sections, the table inside one, the asks and the sources, as the page itself draws them", () => {
    const shown = page(PODCAST_PAGE);
    expect(shown.tables).toHaveLength(1);
    expect(differences(shown, documentPdf({ title: "Sleep", body: PODCAST_PAGE }))).toEqual([]);
  });

  it("holds for the sample pages a live run wrote (stats in rows of three and two, long sections, quotes, numbers with signs and dots)", () => {
    for (const source of [HEAT_PUMP, SEMI_CHARMED]) {
      expect(differences(page(source), documentPdf({ title: "A page", body: source }))).toEqual([]);
      expect(differences(page(source), documentPdf({ title: "A page", body: source, scheme: "dark" }))).toEqual([]);
    }
  });

  it("fails when the PDF loses a table cell, a row, a section or a heading (the check can come back different)", () => {
    const shown = page(PODCAST_PAGE);
    const cell = PODCAST_PAGE.replace("| 14 studies |", "|  |");
    expect(differences(shown, documentPdf({ title: "Sleep", body: cell })).join("\n")).toMatch(/words differ|cells are not all/);
    const row = PODCAST_PAGE.replace(/^\| Lucas Brandt.*\n/m, "");
    expect(differences(shown, documentPdf({ title: "Sleep", body: row })).join("\n")).toMatch(/words differ|cells are not all/);
    const heading = PODCAST_PAGE.replace("## Try it tonight\n", "");
    expect(differences(shown, documentPdf({ title: "Sleep", body: heading })).length).toBeGreaterThan(0);
    const flat = PODCAST_PAGE.replace(/^\| --- .*\n/m, "").replace(/^\|/gm, "");
    expect(differences(shown, documentPdf({ title: "Sleep", body: flat })).length).toBeGreaterThan(0);
  });

  it("does not drift for a wide table, a long cell and a table that crosses a page", () => {
    const rows = Array.from(
      { length: 70 },
      (_, i) => `| Row ${i + 1} | ${"word ".repeat((i % 9) + 1).trim()} | ${i * 7} | https://example.com/a/very/long/address/${i}/that/goes/on |`,
    );
    const source = `# Long\n\n| Name | Notes | Number | Link |\n| --- | --- | ---: | --- |\n${rows.join("\n")}\n\nThe end.`;
    const shown = markdown(source);
    expect(shown.tables[0]?.cells).toHaveLength(71);
    const bytes = documentPdf({ title: "Long", body: source });
    expect(differences(shown, bytes)).toEqual([]);
    // it crossed pages, and the head came with it each time (a row on a later page still has its columns named)
    const read = readPdf(bytes);
    expect(read.pages.length).toBeGreaterThan(1);
    for (const p of read.pages.slice(1)) expect(p.text.some((t) => t.text === "Notes" && t.font === "Helvetica-Bold")).toBe(true);
  });
});

const latin1 = (bytes: Uint8Array) =>
  Array.from({ length: Math.ceil(bytes.length / 8192) }, (_, i) => String.fromCharCode(...bytes.subarray(i * 8192, (i + 1) * 8192))).join("");

/** The words of a table's cells, each of which must be set whole on one line of the PDF. */
const wordsOf = (table: Table | undefined) => [...new Set((table?.cells ?? []).flat().flatMap(words))];

describe("a table too wide for the measure", () => {
  const shown = markdown(WIDE_TABLE_DOC);
  const bytes = documentPdf({ title: "Appendix", body: WIDE_TABLE_DOC });
  const strings = readPdf(bytes).pages.flatMap((p) => p.text.map((t) => t.text));

  it("keeps all nine columns, in rows and columns that never run into each other", () => {
    expect(shown.tables[0]?.cells[0]).toHaveLength(9);
    expect(differences(shown, bytes)).toEqual([]);
  });

  it("sets every word of every cell whole: never 'Episod' and 'e' on two lines", () => {
    const split = wordsOf(shown.tables[0]).filter((word) => !strings.some((line) => line.split(/\s+/).includes(word)));
    expect(split).toEqual([]);
    // the table fits upright, in the screen's type or a step under it (10.5 points on the screen's scale)
    for (const p of readPdf(bytes).pages) expect([p.width, p.height]).toEqual([612, 792]);
    const sizes = readPdf(bytes).pages.flatMap((p) => p.text.filter((t) => t.text === "Episode").map((t) => t.size));
    expect(sizes[0]).toBeGreaterThanOrEqual(8.4);
  });

  it("when no upright type fits it, turns the table onto a page on its side, with its heading, and goes upright again after it", () => {
    const figures = (n: number) => Array.from({ length: 6 }, (_, c) => `${(n + 1) * (c + 3)},${100 + n * 7 + c}1,${n}00.${c}5`);
    const head = ["Region", ...Array.from({ length: 6 }, (_, c) => `Quarter ${c + 1} revenue`)];
    const rows = Array.from({ length: 30 }, (_, n) => `| Area ${n + 1} | ${figures(n).join(" | ")} |`);
    const source = `# Sales\n\nA lead-in.\n\n### Revenue by area\n\n| ${head.join(" | ")} |\n| --- | ${head
      .slice(1)
      .map(() => "---:")
      .join(" | ")} |\n${rows.join("\n")}\n\n### After the table\n\nUpright again, with words.`;
    const wide = documentPdf({ title: "Sales", body: source });
    const read = readPdf(wide);
    const sideways = read.pages.filter((p) => p.width === 792 && p.height === 612);
    expect(sideways.length).toBeGreaterThanOrEqual(1);
    // the heading that leads into the table is on the first of them, not left behind on an upright page
    expect(sideways[0]?.text.some((t) => t.text === "Revenue by area")).toBe(true);
    expect(read.pages[0]?.text.some((t) => t.text === "Revenue by area")).toBe(false);
    // the words after it are on an upright page; every sheet has its footer at its own foot
    const last = read.pages[read.pages.length - 1];
    expect([last?.width, last?.height]).toEqual([612, 792]);
    expect(last?.text.some((t) => t.text === "Upright again, with words.")).toBe(true);
    for (const p of read.pages) expect(p.text.some((t) => /^\d+ of \d+$/.test(t.text) && t.y === p.height - 36)).toBe(true);
    // and the table is whole: every word set whole, every head repeated where it goes on
    const strings = read.pages.flatMap((p) => p.text.map((t) => t.text));
    expect(wordsOf(markdown(source).tables[0]).filter((word) => !strings.some((line) => line.split(/\s+/).includes(word)))).toEqual([]);
    expect(differences(markdown(source), wide)).toEqual([]);
  });

  it("breaks a word only when that one word is wider than the whole column", () => {
    const address = "x".repeat(90);
    const source = `# T\n\n| Name | Link | Note |\n| --- | --- | --- |\n| a | ${address} | fine |`;
    const strings = readPdf(documentPdf({ title: "T", body: source })).pages.flatMap((p) => p.text.map((t) => t.text));
    expect(strings.filter((line) => /^x+$/.test(line)).length).toBeGreaterThan(1);
    expect(strings).toContain("Note");
    expect(strings).toContain("fine");
  });
});

describe("text the standard fonts cannot set", () => {
  beforeAll(useFallbackFonts);
  afterAll(noFallbackFonts);

  it("a page in Chinese, Japanese and Korean has every character of the screen, in order, set in an embedded font", () => {
    const bytes = documentPdf({ title: "睡眠指南 Sleep", body: CJK_PAGE });
    const read = readPdf(bytes);
    expect(read.wellFormed).toBe(true);
    expect(read.title).toBe("睡眠指南 Sleep");
    expect(differences(page(CJK_PAGE), bytes, { spaces: false })).toEqual([]);
    const all = read.pages.flatMap((p) => p.text.map((t) => t.text)).join("");
    for (const word of ["睡眠と休息のガイド", "谁说了什么", "잠자기", "山田さん", "교대"]) expect(all).toContain(word.replace(/\s/g, ""));
    // no character fell to the mark
    expect(all).not.toMatch(/\?|\ufffd/);
    // the file holds one compressed subset of each font it used, not the fonts
    expect(readPdf(bytes).wellFormed && latin1(bytes)).toContain("/FontFile2");
    expect(latin1(bytes)).toContain("/Filter /FlateDecode");
    expect(bytes.length).toBeLessThan(250_000);
  });

  it("a plain document with a CJK table and list has the characters of the reader's render", () => {
    const source = "# 报告\n\n| 地区 | 数量 |\n| --- | ---: |\n| 北京 | 12 |\n| 서울 | 8 |\n\n- 東京は晴れ\n- Mixed 混在 text";
    expect(differences(markdown(source), documentPdf({ title: "报告", body: source }), { spaces: false })).toEqual([]);
  });
});

describe("Latin extended, Greek and Cyrillic", () => {
  beforeAll(useFallbackFonts);
  afterAll(noFallbackFonts);

  it("are set, as the page has them, not as the mark", () => {
    const source =
      "# Zażółć gęślą jaźń\n\nČeština, Türkçe, Română, Tiếng Việt. Привет, мир! Ελληνικά: αβγ.\n\n| Язык | Слово |\n| --- | --- |\n| Polski | łódź |";
    const bytes = documentPdf({ title: "Zażółć", body: source });
    expect(
      readPdf(bytes)
        .pages.flatMap((p) => p.text.map((t) => t.text))
        .join(""),
    ).not.toMatch(/\?|\ufffd/);
    expect(differences(markdown(source), bytes)).toEqual([]);
    // only the small Latin file was needed: the PDF is a few kilobytes
    expect(bytes.length).toBeLessThan(40_000);
  });
});

describe("a page that ends with only a few words", () => {
  const paragraph =
    "A paragraph of plain words that runs over a few lines of the page, so that adding more of them walks the end of the document down the sheets.";
  const doc = (n: number) => `# Notes\n\n${Array.from({ length: n }, (_, i) => `${paragraph} ${i + 1}.`).join("\n\n")}`;

  it("is pulled back onto the page before it when a little tighter spacing does it, and no document has an empty page", () => {
    let pulled = 0;
    for (let n = 20; n <= 70; n++) {
      const body = doc(n);
      const first = layoutAt({ title: "Notes", body }, 1);
      const final = layoutDocument({ title: "Notes", body });
      const read = readPdf(final.toBytes());
      for (const p of read.pages) expect(p.text.filter((t) => t.y < p.height - 52).length, `n=${n}`).toBeGreaterThan(0);
      if (first.canvas.pages.length > 1 && first.lastPageFill < STUB) {
        // a stub at the full rhythm: the final layout has either lost the page or is no worse
        expect(final.pages.length).toBeLessThanOrEqual(first.canvas.pages.length);
        if (final.pages.length < first.canvas.pages.length) pulled++;
      }
    }
    // the check can come back different: some lengths did have a stub to pull back
    expect(pulled).toBeGreaterThan(0);
  });

  it("holds for the pages the fixtures make: no sheet is empty, and a last sheet is more than a line", () => {
    for (const [title, body] of [
      ["Sleep", PODCAST_PAGE],
      ["Quarterly notes", PLAIN_REPORT],
      ["Appendix", WIDE_TABLE_DOC],
      ["A page", HEAT_PUMP],
      ["A page", SEMI_CHARMED],
    ] as const) {
      const read = readPdf(documentPdf({ title, body }));
      for (const p of read.pages) expect(p.text.filter((t) => t.y < p.height - 52).length, title).toBeGreaterThan(0);
      const last = read.pages[read.pages.length - 1];
      if (read.pages.length > 1) expect(last?.text.filter((t) => t.y < last.height - 52).length, title).toBeGreaterThan(2);
    }
  });
});

describe("a stray directive fence", () => {
  it("is words on neither the page nor its PDF: a closing `:::` at the end of the last section, and a named fence round a paragraph", () => {
    const source = `${PODCAST_PAGE}\n:::\n\n:::note\nMind the gap.\n:::\n`;
    const shown = page(source);
    expect(shown.all.filter((w) => /^:{3}/.test(w))).toEqual([]);
    expect(shown.all).toContain("gap.");
    const bytes = documentPdf({ title: "Sleep", body: source });
    expect(
      readPdf(bytes)
        .pages.flatMap((p) => p.text.map((t) => t.text))
        .filter((t) => t.includes(":::")),
    ).toEqual([]);
    expect(differences(shown, bytes)).toEqual([]);
    const plain = `# Notes\n\nWords.\n\n:::`;
    expect(markdown(plain).all.filter((w) => w.includes(":::"))).toEqual([]);
    expect(differences(markdown(plain), documentPdf({ title: "Notes", body: plain }))).toEqual([]);
  });
});
