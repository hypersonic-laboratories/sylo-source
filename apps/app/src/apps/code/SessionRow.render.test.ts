/**
 * A Remote session's row has no archive button on hover. It was drawn by the web's SwipeRow (`ui/SwipeRow.web.tsx`), which draws its action at the row's end,
 * over the row's time, and shows it while the pointer is over the row: one slip of the pointer put a session away. The row is drawn here as the
 * browser gets it (react-native-web, server markup, the real ChatRow and the real web SwipeRow): the hidden hover cluster was in the markup, so a row that
 * still draws an "Archive" control fails here. The way to Archive is the row's menu, as the main chat's rows have it (press and hold, a right-click, its ⋯).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("__DEV__", false);
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  // layout-animation builders (ui/Button's busy face: FadeIn / FadeOut with a duration): chainable stand-ins that do nothing
  const builder: Record<string, unknown> = {};
  for (const step of ["duration", "delay", "easing", "springify", "withCallback", "reduceMotion"]) builder[step] = () => builder;
  return {
    default: { View: web.View, Text: web.Text },
    FadeIn: builder,
    FadeOut: builder,
    withDelay: (_ms: number, value: number) => value,
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("react-native-svg", () => ({}));
vi.mock("expo-router", () => ({ router: { push: () => {}, replace: () => {} } }));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("expo-symbols", async () => ({ SymbolView: (await import("react-native-web")).View }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/ui/ClampedText", () => ({ ClampedText: () => null }));
vi.mock("@/design/haptics", () => ({ haptic: () => {} }));
vi.mock("@/design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("@/features/chat/live-chat", () => ({ isLive: () => true }));
vi.mock("@/features/chat/search/open-search", () => ({ useSearchOpen: { getState: () => ({ show: () => {} }) } }));
vi.mock("@/features/chat/store", () => ({ useChat: () => false }));
vi.mock("@/presence", () => ({ useAgentName: () => "Sylo" }));
vi.mock("@/features/sidechats/open-chat", () => ({ composeChat: () => {}, openChat: () => {} }));
vi.mock("@/ui", async () => ({
  FINE_POINTER: true,
  PressableScale: (await import("@/ui/PressableScale")).PressableScale,
  Text: (await import("@/ui/Text")).Text,
  Button: (await import("@/ui/Button")).Button,
  // the web's own, whose hover cluster the old row drew
  SwipeRow: (await import("@/ui/SwipeRow.web")).SwipeRow,
}));
vi.mock("@/design/theme", async () => {
  const { colors, elevation } = await import("@/design/tokens");
  return {
    useTheme: () => ({
      scheme: "dark",
      isDark: true,
      colors: colors.dark,
      elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v.dark])),
      i: 1,
    }),
  };
});
vi.mock("./Parts", () => ({ icons: new Proxy({}, { get: () => "x" }), Mark: () => null }));

import { actMenuKeys } from "@/features/sidechats/menu-items";
import type { Session } from "./model";
import { SessionRow } from "./SessionRow";

const session = (state: Session["state"]): Session => ({
  key: "s1",
  hostId: "h1",
  run: undefined,
  session: "s1",
  folder: "~/work/sylo",
  title: "Sylo3",
  state,
  at: Date.now() - 24 * 3600_000,
  harness: "claude",
});

const draw = (state: Session["state"], over: Partial<Parameters<typeof SessionRow>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(SessionRow, {
      session: session(state),
      host: { id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }] },
      off: false,
      away: false,
      selected: false,
      now: Date.now(),
      seenAt: undefined,
      name: "Sylo3",
      menuOpen: false,
      onOpen: () => {},
      onArchive: () => {},
      onUnarchive: () => {},
      onHold: () => {},
      ...over,
    }),
  );

describe("a Remote session row on the web", () => {
  it("draws no Archive control, not even hidden for a hover to show", () => {
    const markup = draw("waiting");
    expect(markup).toContain("Sylo3");
    expect(markup).not.toMatch(/Archive/);
    expect(markup).not.toMatch(/aria-label="Archive"/);
  });

  it("does not draw it for a session that is done either", () => {
    expect(draw("ended")).not.toMatch(/Archive/);
  });

  it("is held for its menu: a ⋯ option on the row for the keyboard and the pointer, as the main chat's rows", () => {
    expect(draw("waiting")).toContain('aria-label="Options for Sylo3"');
  });

  it("offers no menu for a session that waits on you, which is never put away", () => {
    expect(draw("asking")).not.toContain("Options for Sylo3");
  });

  it("is still held for its menu on a computer that is away (dimmed), so it can be put away", () => {
    expect(draw("waiting", { host: { id: "h1", label: "Bison", online: false, harnesses: [] } })).toContain('aria-label="Options for Sylo3"');
  });

  it("says its computer is off, or not answering, in place of how the session stood, with the computer named once", () => {
    const off = draw("waiting", { host: { id: "h1", label: "Bison", online: false, harnesses: [] } });
    expect(off).toContain("Bison is offline");
    expect(off).not.toContain("Bison is offline · Bison");
    // asleep is said as the picker says it
    expect(draw("waiting", { host: { id: "h1", label: "Bison", online: false, asleep: true, harnesses: [] } })).toContain("Bison is asleep");
    expect(draw("waiting", { host: { id: "h1", label: "Bison", online: true, away: "no_answer", harnesses: [] } })).toContain("Bison isn’t answering");
    expect(draw("waiting")).not.toContain("Bison is offline");
  });

  it("says nothing of off, and stays open, for a computer not heard from yet", () => {
    const unheard = draw("waiting", { host: { id: "h1", label: "Bison", online: false, unheard: true, harnesses: [] } });
    expect(unheard).not.toContain("is off");
    expect(unheard).not.toMatch(/r-opacity-/);
    expect(draw("waiting", { host: { id: "h1", label: "Bison", online: false, harnesses: [] } })).toMatch(/r-opacity-/);
  });

  it("says where a copy of another program's session came from, in place of its place", () => {
    const copy = { ...session("waiting"), continued: { program: "terminal", computer: "Bison" } } as Session;
    const markup = draw("waiting", { session: copy });
    expect(markup).toContain("Continued here from Terminal on Bison");
    expect(draw("waiting")).not.toContain("Continued here");
  });

  it("brings a put-away row back in plain sight, in no hover", () => {
    const markup = draw("ended", { away: true });
    expect(markup).toContain("Unarchive");
    expect(markup).not.toMatch(/>Archive</);
  });

  it("has the control that fails this: the web's SwipeRow with an act draws its Archive in the markup (hidden until hover)", async () => {
    const { SwipeRow } = await import("@/ui/SwipeRow.web");
    const old = renderToStaticMarkup(
      createElement(SwipeRow, {
        trailing: { key: "archive", label: "Archive", icon: "x" as never, run: () => {} },
        children: createElement("div", null, "row"),
      }),
    );
    expect(old).toContain("Archive");
  });
});

describe("the row's menu", () => {
  it("offers Archive for a listed session and Unarchive in the archive, and only the acts it was given", () => {
    const acts = { archive: () => {}, unarchive: () => {} };
    expect(actMenuKeys({ archived: false, acts })).toEqual(["archive"]);
    expect(actMenuKeys({ archived: true, acts })).toEqual(["unarchive"]);
    expect(actMenuKeys({ archived: false, acts: { unarchive: () => {} } })).toEqual([]);
  });
});
