/**
 * A reply that holds a block is ONE bubble of words, with the block as its own card under it, drawn by react-native-web in a real browser (headless
 * Chrome): its lead and closing words are inside the one face of Sylo's grey, and the block is never inside it but below it, as wide as a bubble goes
 * (./words-kind `bubblesOf`; what SyloParts in ./Messages draws).
 *
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE } from "../../ui/headlessChrome.ts";

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    withDelay: (_ms: number, value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
  };
});
// SyloParts is drawn with the parts of its graph that do not matter here stood in: the theme and motion, the words' text, the open-message mark, the live words and the block
// itself (a stand-in as wide as the real stack is: `alignSelf: "stretch"`, ./ui/UiBlock), so what is measured is where SyloParts puts them
vi.mock("@/design", async () => {
  const { colors } = await import("../../design/tokens");
  return { ms: (n: number) => n, ease: { out: {} }, useReducedMotion: () => true, useTheme: () => ({ colors: colors.light, isDark: false, scheme: "light" }) };
});
vi.mock("@/fx", async () => {
  const web = await import("react-native-web");
  const { createElement } = await import("react");
  return { StreamingText: ({ text }: { text: string }) => createElement(web.Text, null, text) };
});
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  return { FINE_POINTER: false, Text: web.Text };
});
vi.mock("./OpenMessageMark", () => ({ MarkOverlay: () => null }));
vi.mock("./use-turn-row", () => ({ useWords: () => null }));
vi.mock("./ui/UiBlock", async () => {
  const web = await import("react-native-web");
  const { createElement } = await import("react");
  return {
    UiBlock: ({ body }: { body: string }) =>
      createElement(
        web.View,
        { role: "table", style: { alignSelf: "stretch", height: 80, backgroundColor: "#ffffff" } },
        createElement(web.Text, null, body.includes("Table") ? "Ryanair FR812" : ""),
      ),
  };
});

import { colors as tokens } from "../../design/tokens.ts";
import { BUBBLE_CAP } from "./bubble-style.ts";
import { SyloParts } from "./SyloParts.tsx";
import { fenced, SAMPLE_BLOCKS } from "./ui/samples.ts";
import { wordsKind } from "./words-kind.ts";

const LEAD = "Here are the two flights for Friday.";
const CLOSING = "Want me to hold the cheaper one?";
const BLOCK = ["root = Stack([t])", SAMPLE_BLOCKS.table.split("\n").find((line) => line.startsWith("t = Table")) ?? ""].join("\n");
const BODY = `${LEAD}\n\n${fenced(BLOCK)}\n\n${CLOSING}`;

const COLUMN = 390;

function page(body: string): string {
  const { literal, held, laidOut } = wordsKind(body, true, true);
  AppRegistry.registerComponent(
    "sheet",
    () => () =>
      createElement(
        WebView,
        { dataSet: { column: "1" }, style: { width: COLUMN, backgroundColor: tokens.light.bg.canvas } },
        createElement(SyloParts, {
          body,
          literal,
          held,
          laidOut,
          streaming: false,
          updatedAt: 0,
          tail: true,
          keepLastWords: false,
          messageKey: "m1",
          markId: "m1",
        }),
      ),
  );
  const { element, getStyleElement } = AppRegistry.getApplication("sheet", {});
  const markup = renderToStaticMarkup(element);
  return `<!doctype html><meta charset=utf-8><style>html,body{margin:0}</style>${renderToStaticMarkup(getStyleElement())}${markup}<pre id="out"></pre>
<script>
const them = ${JSON.stringify(tokens.light.bubble.themBg)};
const css = (value) => { const p = document.createElement("i"); p.style.color = value; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
document.fonts.ready.then(() => {
  const fill = css(them);
  const column = document.querySelector("[data-column]");
  const faces = [...column.querySelectorAll("div")].filter((e) => getComputedStyle(e).backgroundColor === fill && e.getBoundingClientRect().height > 0);
  const text = (e) => e.textContent;
  const inside = (e, s) => text(e).includes(s);
  const rect = (e) => e.getBoundingClientRect();
  const face = faces[0];
  if (!face) { document.getElementById("out").textContent = JSON.stringify({ faces: 0 }); return; }
  const table = [...column.querySelectorAll("div")].find((e) => e.getAttribute("role") === "table" || e.getAttribute("role") === "grid") ?? null;
  const tableRect = table ? rect(table) : null;
  const faceRect = rect(face);
  const out = {
    faces: faces.length,
    nested: faces.filter((e) => face.contains(e) && e !== face).length,
    lead: inside(face, ${JSON.stringify(LEAD)}),
    closing: inside(face, ${JSON.stringify(CLOSING)}),
    table: inside(face, "Ryanair FR812"),
    below: table ? tableRect.top >= faceRect.bottom - 0.5 : false,
    cardWidth: tableRect ? tableRect.width : 0,
    face: { left: faceRect.left, right: faceRect.right, width: faceRect.width, column: column.getBoundingClientRect().width },
  };
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

type Probe = {
  faces: number;
  nested: number;
  lead: boolean;
  closing: boolean;
  table: boolean;
  order: boolean;
  face: { left: number; right: number; width: number; column: number };
  below: boolean;
  cardWidth: number;
};

describe("a reply with a table, drawn in a real browser", () => {
  it("is one bubble holding its lead and closing words, with the block as a card under it, outside the bubble", () => {
    // the words are read back in order from the markup alone, with or without a browser
    const html = page(BODY);
    expect(html.indexOf(LEAD)).toBeGreaterThan(-1);
    expect(html.indexOf(LEAD)).toBeLessThan(html.indexOf(CLOSING));
    // a screen reader reads the words, then the card
    expect(html.indexOf(CLOSING)).toBeLessThan(html.indexOf("Ryanair FR812"));
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("one-bubble.render: no browser; the render was skipped");
      return;
    }
    if (node.env.DUMP) (node.getBuiltinModule("node:fs") as { writeFileSync(p: string, d: string): void }).writeFileSync(node.env.DUMP, html);
    const got = measure(chrome, html, COLUMN, 900) as Probe | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("one-bubble.render: the browser did not draw the page; the render was skipped");
      return;
    }
    // exactly one element wears Sylo's grey: the words are inside it, the block is not, and it stands below the bubble
    expect(got.faces).toBe(1);
    expect(got.nested).toBe(0);
    expect(got).toMatchObject({ lead: true, closing: true, table: false, below: true });
    // a card holds to the widest a bubble goes (./card-hold), so cards and words share one column
    expect(got.cardWidth).toBeCloseTo((got.face.column * Number.parseFloat(BUBBLE_CAP.them)) / 100, 0);
  });
});

describe("a row of quick replies, drawn in a real browser", () => {
  it("stands on the thread with no bubble round it", () => {
    const chips = fenced('root = Stack([b])\nb = Buttons([Button("Yes"), Button("Not now")])');
    const html = page(chips);
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      return;
    }
    const got = measure(chrome, html, COLUMN, 900) as Probe | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      return;
    }
    expect(got.faces).toBe(0);
  });
});
