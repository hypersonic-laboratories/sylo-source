/**
 * The list marker drawn: ListMarker.tsx rendered with react-native-web (the web build's own renderer), twice.
 *
 * 1. As markup, for one, two and three digits at the chat's body size: a one-line flex item that cannot shrink, its text padded to two digits, the padding
 *    its own span that cannot be selected, and no fixed width (a `width` narrower than "36." is what wrapped it before).
 * 2. In a real browser, in the real Inter (assets/fonts/inter-regular-web.woff2, loaded under the name the app gives it): markers 1 to 12 beside their
 *    words at the body size, at 1.3 times it and at the largest accessibility size (3.57 times). Every marker is one line, "1." to "9." are as wide as
 *    "10." to "12." (the full stops line up), and the words start at one edge in every row. The web rig's earlier shots drew a monospace fallback, which
 *    proves nothing about Inter's digits or its figure space. Needs a Chrome (ui/headlessChrome.ts: headless, its own profile); not measured here: SF on iOS.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, Text as WebText, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, existsSync, measure, REQUIRE, readFileSync } from "../ui/headlessChrome.ts";

// the font scale the mocked Text draws at (a person's text-size setting); the real RN cannot be parsed by Node: the web build's renderer stands in
const scaled = { value: 1 };
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("../ui/Text", async () => {
  const web = await import("react-native-web");
  const { typeScale } = await import("../design/typography");
  return {
    Text: ({ variant = "body", style, ...rest }: { variant?: keyof typeof typeScale; style?: unknown }) => {
      const { maxFontSizeMultiplier: _cap, ...token } = typeScale[variant];
      return createElement(web.Text, {
        style: [{ ...token, fontSize: token.fontSize * scaled.value, lineHeight: token.lineHeight * scaled.value }, style] as never,
        ...(rest as object),
      });
    },
  };
});

import { typeScale } from "../design/typography.ts";
import { ListMarker } from "./ListMarker.tsx";
import { FIGURE_SPACE } from "./list-marker.ts";

const markup = (marker: string, ordered = true) => renderToStaticMarkup(createElement(ListMarker, { marker, ordered, variant: "body" }));
const css = (html: string, prop: string) => html.match(new RegExp(`(?:style="|;)${prop}:([^;"]+)`))?.[1];
const text = (html: string) => html.replace(/<[^>]*>/g, "");

describe("a list marker, rendered", () => {
  for (const [marker, shown] of [
    ["1.", `${FIGURE_SPACE}1.`],
    ["36.", "36."],
    ["100.", "100."],
  ] as const) {
    it(`${marker} is one text, its words whole behind the padding of a two-digit column, and nothing that could wrap it`, () => {
      const html = markup(marker);
      expect(text(html)).toBe(shown);
      expect(css(html, "flex-shrink")).toBe("0");
      // the gap is the end margin, and a width-less marker has nothing to align
      expect(css(html, "margin-right")).toBe("4px");
      expect(html).not.toMatch(/(?:style="|;)text-align:/);
      // a fixed width is what wrapped "36.": there is none (min-width and the like do not match)
      expect(html).not.toMatch(/(?:style="|;)(?:min-)?width:/);
    });
  }

  it("puts the gap on the words' side in a right-to-left list too (the end margin, which react-native-web swaps; a margin-right stayed on the outer edge)", () => {
    const rtl = renderToStaticMarkup(createElement(WebView, { dir: "rtl" }, createElement(ListMarker, { marker: "7.", ordered: true, variant: "body" })));
    expect(css(rtl, "margin-left")).toBe("4px");
    expect(rtl).not.toMatch(/(?:style="|;)margin-right:/);
  });

  it("keeps the padding in a span of its own that cannot be selected, so a list copied from the web carries no figure space; a marker without padding has none", () => {
    const one = markup("1.");
    expect(one).toMatch(new RegExp(`<span[^>]*class="[^"]*r-userSelect-[^"]*"[^>]*>${FIGURE_SPACE}</span>1\\.`));
    expect(markup("36.")).not.toContain("<span");
    expect(markup("•", false)).not.toContain("<span");
  });

  it("is the same count of cells for 1. and 36., and one more for 100.", () => {
    const cells = (m: string) => [...text(markup(m))].filter((c) => c === FIGURE_SPACE || /\d/.test(c)).length;
    expect(cells("1.")).toBe(cells("36."));
    expect(cells("100.")).toBe(cells("36.") + 1);
  });

  it("gives a bullet a glyph column that grows with the type", () => {
    const html = markup("•", false);
    expect(text(html)).toBe("•");
    expect(css(html, "flex-shrink")).toBe("0");
    expect(css(html, "margin-right")).toBe("0px");
    expect(Number.parseFloat(css(html, "min-width") ?? "NaN")).toBeGreaterThanOrEqual(typeScale.body.fontSize);
  });
});

/** Bytes as base64 (the app's tests have no Node `Buffer` type). */
const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};
const FONT = new URL("../../assets/fonts/inter-regular-web.woff2", import.meta.url);

/** One list of 1 to 12 at a text scale, as the app draws it (ListMarker beside a words Text in a row), as a page that measures itself. */
function listPage(scale: number, fontData: string): string {
  scaled.value = scale;
  const token = typeScale.body;
  const row = (n: number) =>
    createElement(
      WebView,
      { dataSet: { row: n }, style: { flexDirection: "row", alignItems: "flex-start" } },
      createElement(ListMarker, { marker: `${n}.`, ordered: true, variant: "body" }),
      createElement(
        WebText,
        { dataSet: { words: n }, style: { ...token, fontSize: token.fontSize * scale, lineHeight: token.lineHeight * scale } },
        `Octopus fact number ${n}`,
      ),
    );
  AppRegistry.registerComponent(
    "list",
    () => () => createElement(WebView, { style: { padding: 8, width: 700 } }, ...Array.from({ length: 12 }, (_, i) => row(i + 1))),
  );
  const { element, getStyleElement } = AppRegistry.getApplication("list", {});
  const body = renderToStaticMarkup(element);
  const style = renderToStaticMarkup(getStyleElement());
  return `<!doctype html><meta charset=utf-8>
<style>@font-face{font-family:"Inter-Regular";src:url(data:font/woff2;base64,${fontData}) format("woff2");font-weight:400}html,body{margin:0;background:#fff;color:#111}</style>${style}
<div id=root>${body}</div><pre id="out"></pre>
<script>
document.fonts.load('400 17px "Inter-Regular"').then(() => document.fonts.ready).then(() => {
  const rows = [...document.querySelectorAll("[data-row]")].map((row) => {
    const marker = row.children[0], words = row.children[1];
    const m = marker.getBoundingClientRect(), w = words.getBoundingClientRect();
    const pad = marker.querySelector("span");
    return { n: Number(row.dataset.row), markerWidth: m.width, markerHeight: m.height, markerRight: m.right, wordsLeft: w.left, wordsHeight: w.height,
      padSelect: pad ? getComputedStyle(pad).userSelect : null, markerSelect: getComputedStyle(marker).userSelect };
  });
  document.getElementById("out").textContent = JSON.stringify({ loaded: document.fonts.check('400 17px "Inter-Regular"'), rows });
});
</script>`;
}

type Measured = {
  loaded: boolean;
  rows: {
    n: number;
    markerWidth: number;
    markerHeight: number;
    markerRight: number;
    wordsLeft: number;
    wordsHeight: number;
    padSelect: string | null;
    markerSelect: string;
  }[];
};

describe("a numbered list in a real browser, in Inter", () => {
  const fontData = existsSync(FONT) ? base64(readFileSync(FONT)) : "";

  for (const scale of [1, 1.3, 3.57]) {
    it(`at ${scale} times the text size: 1 to 12 are one line each, one column wide, and their words start at one edge`, () => {
      if (!chrome) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
        console.warn("ListMarker.render: no browser; the Inter measurement was skipped");
        return;
      }
      expect(fontData.length, "Inter's web font is in assets/fonts").toBeGreaterThan(10_000);
      const got = measure(chrome, listPage(scale, fontData), 760, 1200) as Measured | null;
      if (got === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("ListMarker.render: the browser did not draw the page; the Inter measurement was skipped");
        return;
      }
      // the real Inter drew it, not a fallback
      expect(got.loaded).toBe(true);
      expect(got.rows).toHaveLength(12);
      const line = typeScale.body.lineHeight * scale;
      const first = got.rows[0];
      for (const r of got.rows) {
        // one line: the marker is no taller than a line (a wrapped full stop would make it two)
        expect(r.markerHeight, `${r.n}. height`).toBeLessThanOrEqual(line + 1);
        // one column: "1." to "9." (a figure space and a digit) are as wide as "10." to "12.", so the full stops line up and the words start at one edge
        expect(Math.abs(r.markerWidth - first.markerWidth), `${r.n}. width against 1.`).toBeLessThanOrEqual(0.6);
        expect(Math.abs(r.wordsLeft - first.wordsLeft), `${r.n}. words`).toBeLessThanOrEqual(0.6);
        expect(Math.abs(r.markerRight - first.markerRight), `${r.n}. full stop`).toBeLessThanOrEqual(0.6);
        // and the padding cannot be copied
        if (r.n < 10) expect(r.padSelect, `${r.n}. pad`).toBe("none");
        else expect(r.padSelect).toBeNull();
        expect(r.markerSelect).not.toBe("none");
      }
    }, 120_000);
  }
});
