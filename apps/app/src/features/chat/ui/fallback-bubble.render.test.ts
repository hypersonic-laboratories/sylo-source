/**
 * A block that fails to read is drawn as its plain words UNDER the message's one bubble, in a real browser (headless Chrome): a reply with lead words, a block that does not read and closing
 * words has exactly one element wearing Sylo's grey, holding the words, and the block's words stand under it with no face of their own. The fallback (./ui/parts `FallbackText`) once drew a
 * grey bubble of its own inside the bubble: two faces, one in the other. Here the real SyloParts and the real UiBlock draw the message; only what needs a phone (the chat's store, the device's pages) is stood in.
 *
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, REQUIRE } from "../../../ui/headlessChrome.ts";

vi.mock("react-native", async () => await import("react-native-web"));
// the Brief card draws with react-native-svg, whose source is not plain Node: nothing here measures it
vi.mock("react-native-svg", () => {
  const part = () => null;
  return {
    default: part,
    Circle: part,
    Defs: part,
    Ellipse: part,
    G: part,
    Line: part,
    LinearGradient: part,
    Path: part,
    RadialGradient: part,
    Rect: part,
    Stop: part,
  };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    makeMutable: (value: number) => ({ get: () => value, set: () => {} }),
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
  const { colors, concentric, radius } = await import("../../../design/tokens");
  const { cssEase, distance, duration } = await import("../../../design/motion");
  return {
    ms: (n: number) => n,
    ease: { out: {} },
    cssEase,
    distance,
    duration,
    radius,
    concentric,
    useReducedMotion: () => true,
    useTheme: () => ({ colors: colors.light, isDark: false, scheme: "light" }),
  };
});
vi.mock("@/fx", async () => {
  const web = await import("react-native-web");
  const { createElement } = await import("react");
  return { StreamingText: ({ text }: { text: string }) => createElement(web.Text, null, text) };
});
vi.mock("@/fx/StreamingText", () => ({ renderSpans: () => null }));
vi.mock("@/features/chat/SidewaysScroll", async () => ({ SidewaysScroll: (await import("react-native-web")).ScrollView }));
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  return { FINE_POINTER: false, Text: web.Text };
});
vi.mock("../OpenMessageMark", () => ({ MarkOverlay: () => null }));
vi.mock("../use-turn-row", () => ({ useWords: () => null }));
// UiBlock's other parts (the chat's store, the device's pages and things, every component a block can hold) are stood in: none is drawn when a block does not read
vi.mock("@/features/mepedia/noted/use-noted", () => ({}));
vi.mock("@/features/mepedia/pages/use-pages", () => ({}));
vi.mock("@/features/things/source", () => ({}));
vi.mock("../onboarding/OnboardingCards", () => ({}));
vi.mock("../store", () => ({}));
vi.mock("./act", () => ({}));
vi.mock("./state", () => ({}));
vi.mock("./tap", () => ({}));
vi.mock("./echo", () => ({}));
vi.mock("./ConfirmLink", () => ({}));
vi.mock("./UiCards", () => ({}));
vi.mock("./UiChoices", () => ({}));
vi.mock("./UiLists", () => ({}));
vi.mock("./UiHeadsUp", () => ({}));
vi.mock("./UiMap", () => ({}));
vi.mock("./UiNumbers", () => ({}));
vi.mock("./UiPicks", () => ({}));
vi.mock("./UiQuote", () => ({}));
vi.mock("./UiTable", () => ({}));
// the brief card reads the connected accounts for its marks (./use-brief-apps.ts), and draws a mark as a logo or a glyph: none of them here
vi.mock("./use-brief-apps", () => ({ useBriefApps: () => ({}) }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("@/features/onboarding/connect/logos", () => ({ logoOf: () => undefined }));
vi.mock("./brief-art", () => ({ KIND_ART: {} }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
// the permission card opens the phone's settings through the app's own id
vi.mock("expo-application", () => ({ applicationId: "im.sylo.app" }));

import { colors as tokens } from "../../../design/tokens.ts";
import { SyloParts } from "../SyloParts.tsx";
import { wordsKind } from "../words-kind.ts";

const LEAD = "Here is what to pack for Friday.";
const CLOSING = "Want me to add the charger?";
// a statement with no root: the block does not read, and the protocol's fallback is its words (protocol/client/ui.test.ts)
const BAD_BLOCK = 't = Checklist("Pack", ["Passport"])';
const BODY = `${LEAD}\n\n\`\`\`sylo-ui\n${BAD_BLOCK}\n\`\`\`\n\n${CLOSING}`;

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
  const face = faces[0];
  const at = (s) => face.textContent.indexOf(s);
  document.getElementById("out").textContent = JSON.stringify({
    faces: faces.length,
    lead: at(${JSON.stringify(LEAD)}) >= 0,
    block: at("Passport") >= 0,
    closing: at(${JSON.stringify(CLOSING)}) >= 0,
  });
});
</script>`;
}

describe("a block that does not read, drawn in a real browser", () => {
  it("is its words under the message's one bubble, with no bubble face of its own", () => {
    const html = page(BODY);
    // the words are in the markup, in the order written, with or without a browser
    expect(html.indexOf(LEAD)).toBeGreaterThan(-1);
    expect(html.indexOf(LEAD)).toBeLessThan(html.indexOf(CLOSING));
    expect(html.indexOf(CLOSING)).toBeLessThan(html.indexOf("Passport"));
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("fallback-bubble.render: no browser; the render was skipped");
      return;
    }
    const got = measure(chrome, html, COLUMN, 600) as { faces: number; lead: boolean; block: boolean; closing: boolean } | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("fallback-bubble.render: the browser did not draw the page; the render was skipped");
      return;
    }
    expect(got).toMatchObject({ faces: 1, lead: true, block: false, closing: true });
  });
});
