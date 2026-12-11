/**
 * A pod app's glyph (nav/sylonav/AppGlyph.tsx `PodGlyph`) drawn by react-native-web, its svg put on screen as given, from a glyph in the bundle standard's normal
 * form: the idle outline carries text.primary, the selected solid the accent, both on the tabs' 24 box, nothing is left as `currentColor`, and an app with no
 * glyph draws the grid symbol.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("expo-symbols", () => ({
  SymbolView: (props: { name: { ios: string }; tintColor: string }) => createElement("i", { "data-symbol": props.name.ios, "data-tint": props.tintColor }),
}));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  return { default: { View: web.View } };
});
// react-native-svg's source is not something Node parses: SvgXml's job is to put the xml on screen, which is all the stand-in does
vi.mock("react-native-svg", () => {
  const none = () => null;
  return {
    default: none,
    Circle: none,
    Rect: none,
    SvgXml: ({ xml }: { xml: string }) => createElement("div", { dangerouslySetInnerHTML: { __html: xml } }),
  };
});
vi.mock("../../release", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../release")>();
  return { ...real, RELEASE: { ...real.RELEASE, podBundles: true } };
});
vi.mock("./NavGlyph", () => ({ NavGlyph: () => null }));
vi.mock("@/design", async () => {
  const { colors } = await import("../../design/tokens");
  return {
    useTheme: () => ({ scheme: "light", colors: colors.light }),
    useReducedMotion: () => true,
    cssEase: { swap: "ease" },
    duration: { quick: 150 },
    nav: { icon: 24 },
  };
});

import { resetPodApps, setPodApps, setPodOffered } from "../../apps/registry";
import { podPackGlyphs } from "../../design/glyphs/pod-glyph";
import { colors } from "../../design/tokens";
import { SELECTED_INK } from "../selectedInk";
import { AppGlyph, inkedGradient, PodGlyph } from "./AppGlyph";

// the normal form the bundle standard's check answers (docs/specs/bundle/v1.md, rule 19): the xmlns root, a 24 box, `currentColor` the one ink
const IDLE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SELECTED = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor"/></svg>';

const glyphs = () => ({ idle: IDLE, selected: SELECTED });

describe("PodGlyph", () => {
  it("draws the idle outline in the primary ink and the selected solid in the accent, both on a 24 box", () => {
    const html = renderToStaticMarkup(createElement(PodGlyph, { glyphs: glyphs(), selected: false, size: 24 }));
    expect(html).not.toContain("currentColor");
    expect(html).toContain(colors.light.text.primary);
    expect(html).toContain(colors.light.accent.text);
    expect(html).toMatch(/viewBox="0 0 24 24"/);
    expect(html.match(/<svg/g)?.length).toBe(2);
  });

  it("shows the idle layer when idle and the selected one when selected", () => {
    const opacity = (selected: boolean) =>
      [...renderToStaticMarkup(createElement(PodGlyph, { glyphs: glyphs(), selected, size: 24 })).matchAll(/opacity:([01])/g)].map((m) => m[1]);
    expect(opacity(false)).toEqual(["1", "0"]);
    expect(opacity(true)).toEqual(["0", "1"]);
  });

  it("draws the pack's default for an app with no glyphs, in the same two inks and the same box", () => {
    const html = renderToStaticMarkup(createElement(PodGlyph, { glyphs: undefined, selected: true, size: 24 }));
    expect(html).not.toContain("data-symbol");
    expect(html).toContain(colors.light.accent.text);
    expect(html).toContain(colors.light.text.primary);
    expect(html).toContain('style="width:24px;height:24px"');
    expect(html).toContain(podPackGlyphs(undefined).selected.replaceAll("currentColor", colors.light.accent.text));
  });
});

describe("the selected gradient ink", () => {
  const [from, to] = SELECTED_INK.light;
  it("paints a pod app's selected glyph in the tabs' gradient on the bar, with the flat accent left to PodGlyph's default", () => {
    setPodOffered(true);
    setPodApps([{ id: "a-ink", name: "Ink", kind: "view", source: { kind: "own" }, glyphs: glyphs() }]);
    const html = renderToStaticMarkup(createElement(AppGlyph, { id: "a-ink" as never, selected: true }));
    expect(html).toContain("<linearGradient");
    expect(html).toMatch(/fill="url\(#pink[a-zA-Z0-9]+\)"/);
    expect(html).toContain(`stop-color="${from}"`);
    expect(html).toContain(`stop-color="${to}"`);
    expect(html).not.toContain('fill="#1F64A3"');
    const flat = renderToStaticMarkup(createElement(PodGlyph, { glyphs: glyphs(), selected: true }));
    expect(flat).not.toContain("linearGradient");
    expect(flat).toContain(colors.light.accent.text);
    resetPodApps();
  });

  it("holds the blue to SELECTED_INK.hold over the glyph's box, for fill and stroke alike", () => {
    const out = inkedGradient(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path stroke="currentColor" fill="currentColor"/></svg>',
      "g1",
      from,
      to,
    );
    expect(out).not.toContain("currentColor");
    expect(out).toContain('stroke="url(#g1)" fill="url(#g1)"');
    expect(out).toContain(`<stop offset="${SELECTED_INK.hold}" stop-color="${from}"/>`);
    // NavGlyph's geometry exactly: the shape's own box, corner to corner (a viewBox-sized user-space span left a wide glyph's pink end unreached)
    expect(out).toContain('<linearGradient id="g1" x1="0" y1="0" x2="1" y2="1">');
    expect(out).not.toContain("userSpaceOnUse");
  });
});

describe("AppGlyph of a pod app", () => {
  it("draws the app's glyph once the registry has it, and the pack's default before, for an id the registry did not list yet", () => {
    resetPodApps();
    const draw = () => renderToStaticMarkup(createElement(AppGlyph, { id: "a-late" as never, selected: false }));
    expect(draw()).toContain(
      podPackGlyphs(undefined)
        .selected.replace(/^<svg[^>]*>/, "")
        .replaceAll("currentColor", "")
        .slice(0, 60),
    );
    expect(draw()).toContain("url(#pink");
    setPodOffered(true);
    setPodApps([{ id: "a-late", name: "Late", kind: "view", source: { kind: "own" }, glyphs: glyphs() }]);
    expect(draw()).not.toContain(
      podPackGlyphs(undefined)
        .selected.replace(/^<svg[^>]*>/, "")
        .replaceAll("currentColor", "")
        .slice(0, 60),
    );
    expect(draw()).toContain(colors.light.text.primary);
    resetPodApps();
  });
});

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("the Code app's glyph (id `remote`)", () => {
  it("is drawn from syloNavGlyphs.remote through NavGlyph on every platform, iOS included: never the system's laptop beside the other apps' glyphs", async () => {
    const src = fs.readFileSync(new URL("./AppGlyph.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/<NavGlyph id=\{\(isPageApp\(id\) \? "remote" : id\) as NavGlyphId\}/);
    expect(src).not.toMatch(/laptopcomputer|<SymbolView|Platform\.OS/);
    expect(src).not.toMatch(/android: "terminal"|web: "terminal"/);
    const { syloNavGlyphs } = await import("../../design/glyphs/sylo-nav");
    // the V5 glyph is the Chat bubble's own outline with a prompt: its idle path starts with chat's outer subpath
    const outer = (d: string) => d.split("Z")[0] ?? "";
    expect(outer(syloNavGlyphs.remote.idle)).toBe(outer(syloNavGlyphs.chat.idle));
    expect(syloNavGlyphs.remote.selected).not.toBe(syloNavGlyphs.chat.selected);
    const glyph = fs.readFileSync(new URL("./NavGlyph.tsx", import.meta.url), "utf8");
    expect(glyph).toContain("useNavGlyphs()[id]");
  });
});

describe("the Music app's glyph (id `music`)", () => {
  it("is the pack's music note, never Code's glyph", () => {
    const note = podPackGlyphs("music-note")
      .idle.replace(/^<svg[^>]*>/, "")
      .slice(0, 40);
    const music = renderToStaticMarkup(createElement(AppGlyph, { id: "music", selected: false }));
    const code = renderToStaticMarkup(createElement(AppGlyph, { id: "remote", selected: false }));
    expect(music).toContain(note.replaceAll("currentColor", "").slice(0, 20));
    expect(music).not.toBe(code);
  });
});
