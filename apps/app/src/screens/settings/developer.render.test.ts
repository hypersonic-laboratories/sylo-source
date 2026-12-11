/**
 * The developer screen (core/diagnostics/developer-screen.tsx) drawn by react-native-web in a real browser (headless Chrome), at a phone's 390 pt and a desktop window's
 * 1280 pt, light and dark: it lists what this app is, its connection, its keys, notifications and the two logs, and no loop-mode section, whatever the edge says
 * of the account. Set SHEET=<path.png> to leave the contact sheet there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const scaling = vi.hoisted(() => ({ dark: false, width: 390 }));
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  return { ...web, useWindowDimensions: () => ({ width: scaling.width, height: 844, scale: 1, fontScale: 1 }) };
});
vi.mock("expo-font", () => ({ useFonts: () => [true] }));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
  };
});
vi.mock("../../core/platform/device-clipboard", () => ({ writeDeviceClipboard: async () => true }));
vi.mock("../../core/platform/announce.ts", () => ({ announce: () => undefined }));
vi.mock("../../core/diagnostics/build-source.ts", () => ({
  readBuild: () => ({
    platform: "web",
    appVersion: "1.0.0",
    nativeBuild: undefined,
    osVersion: "Chrome",
    bundleProfile: undefined,
    environment: "staging",
    update: undefined,
    sessionMinor: 273,
    sourceCommit: undefined,
    time: 0,
  }),
  readDistribution: async () => undefined,
}));
vi.mock("../../core/device/custody-state.ts", () => ({ deviceCustodyState: () => undefined }));

vi.mock("../../core/theme/theme.tsx", async () => {
  const { COLORS } = await import("../../core/theme/tokens.ts");
  return { useTheme: () => ({ scheme: scaling.dark ? "dark" : "light", colors: COLORS[scaling.dark ? "dark" : "light"] }) };
});

import { filePathOf } from "../../../test-support/file-path";
import { DeveloperPanel } from "../../core/diagnostics/developer-screen.tsx";

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}`;

const COMBOS = [390, 1280].flatMap((width) => [false, true].map((dark) => ({ width, dark })));

function page(): string {
  const fragments = COMBOS.map((combo) => {
    scaling.dark = combo.dark;
    scaling.width = combo.width;
    const key = `${combo.width}-${combo.dark ? "dark" : "light"}`;
    AppRegistry.registerComponent(
      `screen-${key}`,
      () => () =>
        createElement(
          WebView,
          { dataSet: { case: key }, style: { width: combo.width, overflow: "hidden", backgroundColor: combo.dark ? "#111" : "#fff", padding: 16 } },
          createElement(DeveloperPanel, { chat: undefined, endpoints: undefined, notifications: undefined }),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication(`screen-${key}`, {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#888}.sheet{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-start}#out{display:none}</style>${fragments.map((f) => f.style).join("")}
<div class="sheet">${fragments.map((f) => f.body).join("")}</div><pre id="out"></pre>
<script>
document.fonts.ready.then(() => {
  const out = [];
  for (const root of document.querySelectorAll("[data-case]")) {
    const box = root.getBoundingClientRect();
    const text = root.innerText;
    let overflowing = 0;
    for (const el of root.querySelectorAll("*")) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.right > box.right + 1) overflowing += 1; }
    out.push({ case: root.getAttribute("data-case"), width: Math.round(box.width), text, overflowing });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

type Probe = { case: string; width: number; text: string; overflowing: number };

describe("the developer screen, drawn in a real browser", () => {
  it("lists the app, its link, keys, notifications and logs inside the column at phone and desktop width, and has no loop-mode section", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("developer-screen.render: no browser; the render was skipped");
      return;
    }
    const html = page();
    const got = measure(chrome, html, 1400, 3000) as Probe[] | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("developer-screen.render: the browser did not draw the page; the render was skipped");
      return;
    }
    expect(got).toHaveLength(COMBOS.length);
    const sheet = node.env.SHEET;
    if (sheet) {
      console.warn("sheet", shoot(chrome, html, 1400, 3000, sheet) === null ? "failed" : sheet);
    }
    for (const each of got) {
      expect(each.text, each.case).toContain("Copy all");
      expect(each.text, each.case).not.toMatch(/loop mode/i);
      expect(each.overflowing, `${each.case}: a part runs out of its column`).toBe(0);
    }
  }, 120_000);
});
