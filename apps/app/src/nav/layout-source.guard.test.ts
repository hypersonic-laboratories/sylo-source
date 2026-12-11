/**
 * One source for a page's width and side padding. On a foldable's inner screen the Chat column was a centred 640 while the menu and the compose
 * sat on the screen's edges, Mepedia ran wider than every other tab, and a detail page's close and gear did not line up with its content: each screen
 * had written its own column and its own gutter. The frame (./frame.ts) draws every page now, so a screen that reaches for one of the frame's own numbers
 * or writes a column's width itself fails here, and the fix is `usePageFrame()`, `usePageColumn()` or `<PageFrame>`, never a new entry in the lists below.
 *
 *  1. `layout.prose`, `layout.page`, `layout.chatWide`, `layout.chatColumn`, `layout.gutter.studio` and `.medium`, `FRAME.maxWidth`, `FRAME.column` and `FRAME.gutter` are read only by the
 *     frame's own files and the few places that are not a page (listed, each with its reason).
 *  2. A `maxWidth` written as a number of 560 or more is a column, and a column is the frame's.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as stack-hidden.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string, options: { recursive: true }): string[];
  readFileSync(path: string, encoding: "utf8"): string;
};

const SRC = filePathOf(new URL("..", import.meta.url));

/** Comments may name what they explain: code only. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const sources = fs
  .readdirSync(SRC, { recursive: true })
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/\.d\.ts$/.test(f))
  .map((f) => ({ file: f, text: code(fs.readFileSync(`${SRC}${f}`, "utf8")) }));

/** What the frame and its arithmetic own, and the tokens' own file. */
const FRAME_FILES = new Set(["nav/frame.ts", "nav/frame-geometry.ts", "features/chat/column.ts", "design/tokens.ts"]);

/** Places that read a frame number and are not a page's column or gutter. Each says why; a screen is never added here. */
const NOT_A_PAGE: Record<string, string> = {
  "features/today/TodayScreen.tsx": "the measure of a notice inside Today's two columns, not the page's width",
  "features/mepedia/ArticleScreen.tsx": "the web's wide Mepedia page: its own stage and panel, desktop shell only",
  "features/settings/parts.tsx": "the web's two-pane Settings modal: its pane's inner gutter",
  "features/sylo/YourSyloScreen.tsx": "the web's Your Sylo side panel: the gutter inside its 400 wide column",
  "features/onboarding/StepTop.tsx": "the onboarding step's corner mark, not a page's gutter",
  "features/chat/attachments/panel.ts": "the attach panel's own widest, a popover and not a page",
  "dev/lab/PrimitivesLab.tsx": "the dev lab's own specimens",
};

const FRAME_NUMBER = /\b(?:layout\.(?:prose|page|chatWide|chatColumn)|layout\.gutter\.(?:studio|medium)|FRAME\.(?:maxWidth|column|gutter))\b/;
const COLUMN_CAP = /\bmaxWidth\s*:\s*(\d{3,})\b/g;

/** Columns that are not a page: a card, a lede's measure, a pairing finder. Each says why. */
const CAP_OK: Record<string, string> = {
  "features/mepedia/MepediaBones.tsx": "the lede's measure (a line of text), not the page",
  "lazy/fallback.tsx": "a card of the error screen that stands outside the app's frame",
  "ui/DetailSheet.tsx": "the sheet's own widest: a sheet is not a page",
  "dev/lab/GenuiSection.tsx": "the dev lab's own specimens",
  "features/hub/frame.tsx": "the Hub's desktop frame: it draws only beside the web's sidebar (its mockups' 1002)",
  "features/onboarding/join/NewDevice.tsx": "the onboarding's two-up cards, drawn on the wide web only",
  "features/mepedia/imports/ImportLiveScreen.tsx": "the live import's two-column layout, drawn on the wide web only",
};

describe("a screen reads the page's width and gutter from the frame", () => {
  it("finds the sources", () => {
    expect(sources.length).toBeGreaterThan(500);
    expect(sources.some((s) => s.file === "nav/frame.ts")).toBe(true);
  });

  it("keeps the frame's own numbers out of every screen", () => {
    const strays = sources.filter((s) => !FRAME_FILES.has(s.file) && !(s.file in NOT_A_PAGE) && FRAME_NUMBER.test(s.text)).map((s) => s.file);
    expect(strays).toEqual([]);
  });

  it("keeps a column's maxWidth out of every screen", () => {
    const strays = sources
      .filter((s) => !FRAME_FILES.has(s.file) && !(s.file in CAP_OK))
      .filter((s) => [...s.text.matchAll(COLUMN_CAP)].some((m) => Number(m[1]) >= 560))
      .map((s) => s.file);
    expect(strays).toEqual([]);
  });

  it("lists only places that still read what they were let off for", () => {
    const stale = Object.keys(NOT_A_PAGE).filter((f) => !sources.find((s) => s.file === f)?.text.match(FRAME_NUMBER));
    expect(stale).toEqual([]);
    const staleCaps = Object.keys(CAP_OK).filter((f) => !sources.find((s) => s.file === f)?.text.match(/\bmaxWidth\s*:\s*\d{3,}/));
    expect(staleCaps).toEqual([]);
  });
});

describe("the frame's width is the page's: it gives up every panel's room the shell does", () => {
  const text = (file: string) => sources.find((s) => s.file === file)?.text ?? "";

  it("takes each room the shell pads the page by off the width a page lays itself out from (a graph squeezed to a sliver beside a fact's panel)", () => {
    // the shell pads the page's trailing edge by Your Sylo's panel and the side panel (a file, a task, a fact's detail)…
    const padded = text("app/(app)/_layout.tsx").match(/const end =[^\n]*/)?.[0] ?? "";
    expect(padded).toMatch(/panelMetrics\.width/);
    expect(padded).toMatch(/sideRoom/);
    // …so the frame's arithmetic (a page that is two columns or one, a graph's width) takes the same ones off, from the same hooks
    const frame = text("nav/frame.ts");
    expect(frame).toMatch(/useSidePanelRoom\(\)/);
    expect(frame).toMatch(/shell\.main - room/);
  });
});
