/**
 * Remote's tasks sheet keeps one height on a phone, as Remote on the Sylo desktop app does (the sheet once grew with its rows to almost the
 * whole screen and shrank when rows left, so its edge jumped when a task flipped). The sheet body (./SheetBody) is drawn by react-native-web, the web build's renderer, and
 * measured by a real headless Chrome inside a 390 x 844 window, in the frame the shared DetailSheet gives it (a column that caps its child at the room it has):
 *
 * - with 1 row and with 9 rows the box is the same height, about 70% of the window less the grabber and the title above it, and the 9 rows scroll inside it;
 * - "Expand" gives it the window's full height, which the frame then caps to the room it has; the same with 1 row and 9;
 * - the side panel (not a phone) gets no box.
 *
 * Needs a Chrome (ui/headlessChrome.ts: headless, its own profile); a machine with none runs the source guard only and says so.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE } from "@/ui/headlessChrome";

const WINDOW = { width: 390, height: 844 };
vi.mock("react-native", async () => ({
  ...(await import("react-native-web")),
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
vi.mock("@/design", async () => ({ layout: (await import("@/design/tokens")).layout }));

import { SHEET_CHROME, SHEET_SHARE, SheetBody, sheetBodyHeight } from "./SheetBody.tsx";

/** n rows, each as tall as a task's row (64 pt) with the gap between them. */
const rows = (n: number) => Array.from({ length: n }, (_, i) => createElement(WebView, { key: i, style: { height: 64, marginBottom: 8 } }));

/** The box in the frame the shared sheet gives it: bottom-aligned, the sheet capped at the window less the status bar's room. */
function frame(name: string, count: number, props: { phone: boolean; full: boolean }) {
  return createElement(
    WebView,
    {
      key: name,
      dataSet: { case: name },
      style: { position: "absolute", top: 0, left: 0, width: WINDOW.width, height: WINDOW.height, justifyContent: "flex-end", paddingTop: 63 },
    },
    createElement(WebView, { style: { maxHeight: "100%", width: "100%" } }, createElement(SheetBody, { ...props, children: rows(count) })),
  );
}

const CASES = [
  ["one", 1, { phone: true, full: false }],
  ["nine", 9, { phone: true, full: false }],
  ["one-full", 1, { phone: true, full: true }],
  ["nine-full", 9, { phone: true, full: true }],
] as const;

function page(): string {
  AppRegistry.registerComponent("sheet", () => () => createElement(WebView, null, ...CASES.map(([name, n, props]) => frame(name, n, props))));
  const { element, getStyleElement } = AppRegistry.getApplication("sheet", {});
  const body = renderToStaticMarkup(element);
  const style = renderToStaticMarkup(getStyleElement());
  return `<!doctype html><meta charset=utf-8><style>html,body{margin:0}</style>${style}
<div id=root>${body}</div><pre id="out"></pre>
<script>
const out = {};
for (const name of ${JSON.stringify(CASES.map(([name]) => name))}) {
  const box = document.querySelector('[data-case="' + name + '"] [data-testid="code-tasks-body"]');
  const scroller = box.firstElementChild;
  out[name] = { height: Math.round(box.getBoundingClientRect().height), scrolls: scroller.scrollHeight > scroller.clientHeight };
}
document.getElementById("out").textContent = JSON.stringify(out);
</script>`;
}

describe("the tasks sheet's height on a phone", () => {
  it("is the same with 1 row and with 9, about 70% of the window, the rows scrolling inside it", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("SheetBody.render: no browser; the height was not measured");
      return;
    }
    const got = measure(chrome, page(), WINDOW.width, WINDOW.height) as Record<string, { height: number; scrolls: boolean }> | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("SheetBody.render: the browser did not draw the page; the height was not measured");
      return;
    }
    const want = Math.round(WINDOW.height * SHEET_SHARE) - SHEET_CHROME;
    expect(got.one?.height).toBe(want);
    expect(got.nine?.height).toBe(got.one?.height);
    expect(got.one?.scrolls).toBe(false);
    expect(got.nine?.scrolls).toBe(true);
    // expanded: the window's height, capped by the frame to the room it has (the window less the status bar's room), the same with 1 row and 9
    expect(got["one-full"]?.height).toBe(WINDOW.height - 63);
    expect(got["nine-full"]?.height).toBe(got["one-full"]?.height);
  }, 120_000);

  it("is a function of the window alone: not of the rows, and the side panel gets no box", () => {
    expect(sheetBodyHeight(844, false)).toBe(Math.round(844 * 0.7) - 76);
    expect(sheetBodyHeight(844, true)).toBe(844);
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const sheet = fs.readFileSync(new URL("./TasksSheet.tsx", import.meta.url), "utf8");
    expect(sheet).toMatch(/<SheetBody phone=\{phone\} full=\{false\}/);
    // the panel scrolls as the shared frame does, but a task's page is a list of its own
    expect(sheet).toMatch(/scroll=\{!phone && task === undefined\}/);
    expect(sheet).not.toMatch(/SHEET_SHARE|minHeight: expanded/);
  });
});
