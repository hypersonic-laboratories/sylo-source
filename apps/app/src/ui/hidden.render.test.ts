/**
 * The rule for a control that is not drawn (ui/hidden.tsx), drawn by react-native-web, the web build's own renderer, and hit-tested by a real browser. A web
 * check found the chat's "Jump to the latest" circle, hidden at opacity 0 and disabled, still taking clicks in a 36 x 36 patch over the last
 * link of the last message: react-native-web gives a disabled Pressable `pointer-events: box-none`, which hands the pointer to its children. So here, for the real
 * PressableScale in a region hidden by `hiddenProps` + `HiddenScope` (the shape JumpToLatest, the onboarding back button and the chat header's identity use), and for one on show:
 *
 * - hidden: the point over the control's centre lands on what is UNDER it, the control is out of the Tab order and out of a screen reader's tree;
 * - shown: the same point lands on the control (the rule hides nothing that is on show).
 * And a source guard: a file that hides by opacity on a condition must also say how its controls stop taking the pointer.
 *
 * Needs a Chrome (ui/headlessChrome.ts: headless, its own profile); a machine with none runs the source guard only and says so.
 */
import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE } from "./headlessChrome.ts";

// the real react-native cannot be parsed by Node: the web build's renderer stands in, with the few native modules the press primitive reaches
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../design/theme", async () => {
  const { colors } = await import("../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }) };
});

import { HiddenScope, hiddenProps } from "./hidden.tsx";
import { PressableScale } from "./PressableScale.tsx";

/** One case: the box the control sits in, over a plain "link" that fills it (what the click should reach). */
function box(name: string, hidden: boolean, left: number) {
  const control = createElement(
    PressableScale,
    { testID: `${name}-control`, accessibilityLabel: `${name} control`, onPress: () => {}, style: { width: 40, height: 40 } },
    createElement(WebView, { style: { width: 40, height: 40 } }),
  );
  return createElement(
    WebView,
    { key: name, dataSet: { case: name }, style: { position: "absolute", top: 0, left, width: 200, height: 100 } },
    createElement(WebView, { dataSet: { under: name }, style: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } }),
    createElement(
      WebView,
      { ...hiddenProps(hidden, "box-none"), style: { position: "absolute", top: 30, left: 30, opacity: hidden ? 0 : 1 } },
      createElement(HiddenScope, { hidden } as ComponentProps<typeof HiddenScope>, control),
    ),
  );
}

function page(): string {
  AppRegistry.registerComponent(
    "hidden",
    () => () => createElement(WebView, { style: { width: 420, height: 100 } }, box("hidden", true, 0), box("shown", false, 210)),
  );
  const { element, getStyleElement } = AppRegistry.getApplication("hidden", {});
  const body = renderToStaticMarkup(element);
  const style = renderToStaticMarkup(getStyleElement());
  return `<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:#fff}</style>${style}
<div id=root>${body}</div><pre id="out"></pre>
<script>
const out = {};
for (const name of ["hidden", "shown"]) {
  const control = document.querySelector('[data-testid="' + name + '-control"]');
  const r = control.getBoundingClientRect();
  const hits = [];
  // a 5 x 5 grid over the control's box: what is on top at each point
  for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
    const top = document.elementFromPoint(r.left + ((i + 0.5) * r.width) / 5, r.top + ((j + 0.5) * r.height) / 5);
    hits.push(!!top && control.contains(top) ? "control" : top && top.getAttribute("data-under") === name ? "under" : "other");
  }
  out[name] = { size: [Math.round(r.width), Math.round(r.height)], control: hits.filter((h) => h === "control").length, under: hits.filter((h) => h === "under").length, other: hits.filter((h) => h === "other").length,
    tabindex: control.getAttribute("tabindex"), ariaHidden: control.closest("[aria-hidden=true]") !== null, ariaDisabled: control.getAttribute("aria-disabled") };
}
document.getElementById("out").textContent = JSON.stringify(out);
</script>`;
}

type Probed = Record<
  "hidden" | "shown",
  { size: number[]; control: number; under: number; other: number; tabindex: string | null; ariaHidden: boolean; ariaDisabled: string | null }
>;

describe("a control that is not drawn, hit-tested in a real browser", () => {
  it("takes no pointer, has no Tab stop and is out of a screen reader's tree while hidden, and is all there on show", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("hidden.render: no browser; the hit test was skipped");
      return;
    }
    const got = measure(chrome, page(), 600, 400) as Probed | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("hidden.render: the browser did not draw the page; the hit test was skipped");
      return;
    }
    // hidden: every point over the 40 x 40 control reaches what is under it
    expect(got.hidden.size).toEqual([40, 40]);
    expect(got.hidden.control, "points over the hidden control that landed on it (a click would have been eaten)").toBe(0);
    expect(got.hidden.under).toBe(25);
    expect(got.hidden.tabindex).toBe("-1");
    expect(got.hidden.ariaHidden).toBe(true);
    // shown: every point is the control's
    expect(got.shown.control).toBe(25);
    expect(got.shown.tabindex).not.toBe("-1");
    expect(got.shown.ariaHidden).toBe(false);
    expect(got.shown.ariaDisabled).not.toBe("true");
  }, 120_000);
});

// ── source guard: a conditional fade-out must say how the controls in it stop taking the pointer

const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: URL, options: { recursive: boolean }): string[];
  readFileSync(path: URL, encoding: "utf8"): string;
};
const SRC = new URL("../", import.meta.url);
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** A style that hides by opacity on a condition: `opacity: shown ? 1 : 0`, `opacity: hidden ? 0 : 1` (not a dim, `? 1 : 0.4`). */
const HIDES = /opacity:\s*!?[\w.]+(?:\(\))?\s*\?\s*[01](?![\d.])\s*:\s*[01](?![\d.])/;
/** What a hiding file does about the pointer: the shared rule (ui/hidden), or a pointerEvents that depends on the condition. */
const SAYS = /hiddenProps\(|HiddenScope|pointerEvents=\{[^}]*\?|pointerEvents:\s*[^,}]*\?/;
/**
 * Files that fade by opacity and hold no control that can be hidden by it, each read when this guard was written: a veil, a skeleton, a caret, a ring, a fill
 * behind a label, a label that swaps for another inside one control, a screen that fades as it leaves.
 */
const NO_CONTROLS = new Set([
  "ui/EdgeFade.tsx",
  // a drawn tooltip (pointerEvents none, aria-hidden): nothing in it is a control
  "nav/sylonav/ShellTip.web.tsx",
  "features/vault/SiteIcon.tsx",
  "ui/CodeField.tsx",
  "ui/DetailSheet.tsx",
  "ui/StatusVeil.tsx",
  "ui/Skeleton.tsx",
  "ui/Skeleton.web.tsx",
  // words that swap in place: its layers are words, and never take the pointer (pointerEvents none on each)
  "ui/SwapWords.tsx",
  "fx/Fog.web.tsx",
  "fx/Beam.native.tsx",
  "fx/Stars.tsx",
  "features/settings/shell/SettingsShell.tsx",
  "features/chat/OpenMessageMark.tsx",
  "features/chat/browser/live/StagePage.tsx",
  "features/chat/cards/artifacts/CodeView.tsx",
  "features/chat/cards/flight/parts.tsx",
  "features/chat/cards/requests/CardPickerCard.tsx",
  "features/chat/cards/requests/ChoiceCard.tsx",
  "features/chat/approval/HoldToConfirm.tsx",
  "features/library/parts.tsx",
  "features/sylo/PodHandover.tsx",
  "features/keys/ForgeButton.tsx",
  "features/onboarding/autonomy/AutonomyTrack.tsx",
  "features/onboarding/signin/EmailPlate.tsx",
  "features/onboarding/phone/PhoneField.tsx",
  "features/onboarding/arrival/ArrivalHero.tsx",
  "presence/SyloPresence.tsx",
  "nav/sylonav/AppGlyph.tsx",
  "nav/sylonav/NavGlyph.tsx",
]);

describe("a file that hides by opacity on a condition says how its controls stop taking the pointer", () => {
  const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx?$/.test(f));
  const hiding = files.filter((f) => HIDES.test(code(fs.readFileSync(new URL(f, SRC), "utf8"))));

  it("finds them (the guard reads the real source)", () => {
    expect(hiding.length).toBeGreaterThanOrEqual(5);
    expect(hiding).toContain("features/chat/JumpToLatest.tsx");
    expect(hiding).toContain("features/onboarding/StepTop.tsx");
    expect(hiding).toContain("features/chat/ChatHeader.tsx");
  });

  it("each has hiddenProps / HiddenScope (ui/hidden), or its own pointerEvents, or is named as holding no control", () => {
    for (const f of hiding) {
      const text = code(fs.readFileSync(new URL(f, SRC), "utf8"));
      expect(
        SAYS.test(text) || NO_CONTROLS.has(f),
        `${f} fades a box by opacity: wrap its controls in a HiddenScope with hiddenProps (ui/hidden), so the box takes no pointer and no Tab stop while it is hidden`,
      ).toBe(true);
    }
  });

  it("JumpToLatest, the onboarding back button and the chat header's identity use the shared rule, not a bare disabled", () => {
    for (const f of ["features/chat/JumpToLatest.tsx", "features/onboarding/StepTop.tsx", "features/chat/ChatHeader.tsx"]) {
      const text = code(fs.readFileSync(new URL(f, SRC), "utf8"));
      expect(text, f).toMatch(/HiddenScope/);
      expect(text, f).toMatch(/hiddenProps\(/);
      expect(text, f).not.toMatch(/disabled=\{!visible\}/);
    }
  });
});
