/**
 * The bubble's face and words drawn by react-native-web in a real browser (headless Chrome, Inter loaded from the app's own files), at the 390 pt phone and the 768 pt
 * web column, in light and dark: PlainBubble, which the task's thread draws, is held to the numbers of the chat's own bubble, written here from the design and not read
 * from ./bubble-style: 14 pt across, 40 pt for one line, 20 pt corners with a 6 pt tail corner at the speaker's side (all 20 when another bubble of the speaker's
 * is right under it), your blue and its white ink, Sylo's faint grey, the body's own size and line height, a long line wrapping at 84% (yours) or 88% (Sylo's)
 * of the column. A style written on top of the shared parts, in the part or at the place that uses it, shows here as a number that is not the chat's.
 *
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down (SYLO_REQUIRE_CHROME=1 makes it fail instead). Set SHEET=<path.png> to keep the sheet.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const scheme = vi.hoisted(() => ({ dark: false }));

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
vi.mock("react-native-svg", () => ({}));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("expo-symbols", async () => ({ SymbolView: (await import("react-native-web")).View }));
vi.mock("../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("../../design/theme", async () => {
  const { colors, elevation } = await import("../../design/tokens");
  return {
    useTheme: () => {
      const name = scheme.dark ? "dark" : "light";
      return {
        scheme: name,
        isDark: scheme.dark,
        colors: colors[name],
        elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v[name]])),
        light: { glow: { cta: "", picked: "" } },
        i: scheme.dark ? 1 : 0,
      };
    },
  };
});

import { filePathOf } from "../../../test-support/file-path";
import { colors as tokens } from "../../design/tokens.ts";
import { typeScale } from "../../design/typography.ts";
import { Text } from "../../ui/Text.tsx";
import { BubbleFace, BubbleWords } from "./BubbleParts.tsx";
import { PlainBubble } from "./PlainBubble.tsx";

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}`;

const LONG =
  "Please look into the other pricing page as well, and tell me which of the two the new numbers came from, because they do not match what I saw yesterday. ".repeat(
    2,
  );
const SHORT = "Thanks";
const COLUMNS = [390, 768];
const COMBOS = COLUMNS.flatMap((width) => [false, true].map((dark) => ({ width, dark })));

// every bubble to draw: the thread's PlainBubble, and the shared parts put together the way the chat's rows put them
const CASES = [
  { id: "me-long", side: "me", text: LONG, tail: true },
  { id: "me-one", side: "me", text: SHORT, tail: true },
  { id: "me-round", side: "me", text: SHORT, tail: false },
  { id: "them-long", side: "them", text: LONG, tail: true },
  { id: "them-one", side: "them", text: SHORT, tail: true },
  { id: "them-round", side: "them", text: SHORT, tail: false },
] as const;

function column(combo: (typeof COMBOS)[number]) {
  scheme.dark = combo.dark;
  const key = `${combo.width}-${combo.dark ? "dark" : "light"}`;
  const row = (c: (typeof CASES)[number], by: "plain" | "parts") =>
    createElement(
      WebView,
      { key: `${by}-${c.id}`, dataSet: { case: `${key}/${by}/${c.id}` }, style: { alignItems: c.side === "me" ? "flex-end" : "flex-start", marginBottom: 6 } },
      by === "plain"
        ? createElement(PlainBubble, { side: c.side, text: c.text, tail: c.tail })
        : createElement(BubbleFace, { side: c.side, tail: c.tail, capped: true, children: createElement(BubbleWords, { side: c.side, children: c.text }) }),
    );
  return createElement(
    WebView,
    { key, dataSet: { column: key }, style: { width: combo.width, padding: 0, backgroundColor: combo.dark ? "#0b0b0e" : "#f4f3f8" } },
    CASES.map((c) => row(c, "plain")),
    CASES.map((c) => row(c, "parts")),
    // the body's own words, drawn bare: what a bubble's words must look like but for the ink
    createElement(WebView, { dataSet: { case: `${key}/bare/body` } }, createElement(Text, { variant: "body" }, SHORT)),
    // the colours the design gives, for the page to compare with
    createElement(WebView, { dataSet: { tokens: key }, style: { height: 0 } }),
  );
}

type Probe = {
  case: string;
  box: { w: number; h: number; col: number; padding: string; radii: string; fill: string };
  words: { color: string; size: string; line: string; weight: string; family: string };
};

function page(): string {
  const fragments = COMBOS.map((combo) => {
    AppRegistry.registerComponent("sheet", () => () => column(combo));
    const { element, getStyleElement } = AppRegistry.getApplication("sheet", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  const expected = Object.fromEntries(
    COMBOS.map((c) => [
      `${c.width}-${c.dark ? "dark" : "light"}`,
      {
        me: tokens[c.dark ? "dark" : "light"].bubble.meBg,
        them: tokens[c.dark ? "dark" : "light"].bubble.themBg,
        ink: tokens[c.dark ? "dark" : "light"].bubble.meText,
      },
    ]),
  );
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#888}.sheet{display:flex;gap:8px;align-items:flex-start}</style>
${fragments.map((f) => f.style).join("")}
<div class="sheet">${fragments.map((f) => f.body).join("")}</div><pre id="out"></pre>
<script>
const expectedFills = ${JSON.stringify(expected)};
const css = (value) => { const p = document.createElement("i"); p.style.color = value; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
document.fonts.ready.then(() => {
  const out = [];
  for (const el of document.querySelectorAll("[data-case]")) {
    const key = el.dataset.case.split("/")[0];
    const col = document.querySelector('[data-column="' + key + '"]').getBoundingClientRect().width;
    const box = el.firstElementChild;
    const text = [...el.querySelectorAll("div,span")].find((e) => e.childNodes.length === 1 && e.firstChild.nodeType === 3) ?? el;
    const b = getComputedStyle(box), t = getComputedStyle(text), r = box.getBoundingClientRect();
    out.push({
      case: el.dataset.case,
      box: { w: r.width, h: r.height, col, padding: [b.paddingTop, b.paddingRight, b.paddingBottom, b.paddingLeft].join(" "),
        radii: [b.borderTopLeftRadius, b.borderTopRightRadius, b.borderBottomRightRadius, b.borderBottomLeftRadius].join(" "), fill: b.backgroundColor },
      words: { color: t.color, size: t.fontSize, line: t.lineHeight, weight: t.fontWeight, family: t.fontFamily },
    });
  }
  out.push({ fills: Object.fromEntries(Object.entries(expectedFills).map(([k, v]) => [k, { me: css(v.me), them: css(v.them), ink: css(v.ink) }])) });
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("the thread's bubble and the chat's, drawn in a real browser", () => {
  it("has the chat's numbers on both sides, in both columns, in light and dark", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("BubbleParts.render: no browser; the render was skipped");
      return;
    }
    const html = page();
    if (node.env.DUMP) (node.getBuiltinModule("node:fs") as { writeFileSync(p: string, d: string): void }).writeFileSync(node.env.DUMP, html);
    const width = 390 + 390 + 768 + 768 + 40;
    const got = measure(chrome, html, width, 900) as (Probe | { fills: Record<string, { me: string; them: string; ink: string }> })[] | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("BubbleParts.render: the browser did not draw the page; the render was skipped");
      return;
    }
    if (node.env.SHEET) console.warn("sheet", shoot(chrome, html, width, 900, node.env.SHEET) === null ? "failed" : node.env.SHEET);
    const fills = (got.at(-1) as { fills: Record<string, { me: string; them: string; ink: string }> }).fills;
    const probes = got.slice(0, -1) as Probe[];
    expect(probes).toHaveLength(COMBOS.length * (CASES.length * 2 + 1));

    const body = typeScale.body;
    const bad: string[] = [];
    for (const p of probes) {
      const [key, by, id] = p.case.split("/");
      if (by === "bare") continue;
      const c = CASES.find((each) => each.id === id);
      if (!c || !key) continue;
      const mine = c.side === "me";
      const w = p.case;
      const bare = probes.find((each) => each.case === `${key}/bare/body`);
      const fill = fills[key];
      // the face: 14 across; 9 above and below, which is 40 for one line of the body's line height
      if (p.box.padding !== `${(40 - body.lineHeight) / 2}px 14px ${(40 - body.lineHeight) / 2}px 14px`) bad.push(`${w}: padding ${p.box.padding}`);
      if (c.text === SHORT && Math.round(p.box.h) !== 40) bad.push(`${w}: one line is ${p.box.h} pt tall`);
      // corners clockwise from the top left: 20 all round, but the tail corner (6) at the speaker's side unless the bubble is followed by another of theirs
      const tailAt = c.tail ? (mine ? 2 : 3) : -1;
      const want = [0, 1, 2, 3].map((i) => (i === tailAt ? "6px" : "20px")).join(" ");
      if (p.box.radii !== want) bad.push(`${w}: corners ${p.box.radii}, want ${want}`);
      if (p.box.fill !== (mine ? fill?.me : fill?.them)) bad.push(`${w}: fill ${p.box.fill}, want ${mine ? fill?.me : fill?.them}`);
      // the words: the body, as drawn bare; your ink on your blue
      if (
        bare &&
        (p.words.size !== bare.words.size || p.words.line !== bare.words.line || p.words.weight !== bare.words.weight || p.words.family !== bare.words.family)
      )
        bad.push(`${w}: words ${JSON.stringify({ ...p.words, color: undefined })} are not the body's ${JSON.stringify({ ...bare.words, color: undefined })}`);
      if (p.words.size !== `${body.fontSize}px` || p.words.line !== `${body.lineHeight}px`) bad.push(`${w}: words are ${p.words.size}/${p.words.line}`);
      if (p.words.color !== (mine ? fill?.ink : bare?.words.color)) bad.push(`${w}: ink ${p.words.color}`);
      // the cap: a long line wraps at 84% (yours) or 88% (Sylo's) of the column, a short one is its own width
      const share = p.box.w / p.box.col;
      const cap = mine ? 0.84 : 0.88;
      if (c.text === LONG && Math.abs(share - cap) > 0.005) bad.push(`${w}: ${share.toFixed(3)} of the column, want ${cap}`);
      if (c.text === SHORT && share > 0.3) bad.push(`${w}: a word is ${share.toFixed(2)} of the column`);
    }
    // the thread's bubble and the parts put together as the chat's rows put them are the same box
    for (const p of probes.filter((each) => each.case.includes("/plain/"))) {
      const q = probes.find((each) => each.case === p.case.replace("/plain/", "/parts/"));
      if (JSON.stringify(q?.box) !== JSON.stringify(p.box) || JSON.stringify(q?.words) !== JSON.stringify(p.words))
        bad.push(`${p.case}: PlainBubble is not the parts`);
    }
    expect(bad).toEqual([]);
  }, 60_000);
});
