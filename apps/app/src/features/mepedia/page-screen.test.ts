import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A page's screen drawn the way React draws it, render after render: one page route, its page there, then gone (forgotten on another device,
// or a link to one that never was). React fails a screen whose hooks aren't the same hooks in the same order every render, with "Rendered fewer
// hooks than expected", so the screen is called under a dispatcher that holds its hooks as React does and throws what React throws. The
// screen's own modules are the real ones where they hold its hooks; what draws (native views, the sheets, the theme) is stood in for by a stub
// that answers anything. The unit test runs in Node, where those native modules cannot load.

const { anything, shared, stubs, holding } = vi.hoisted(() => {
  // Some module the screen imports reads `__DEV__` as it loads (Expo's async-require setup), before any beforeEach runs.
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  /** A value that is every value: called, read, iterated or turned into text, it answers with itself. Stands in for what only draws. */
  const anything = (): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) => {
        if (key === "then") return undefined;
        if (key === Symbol.toPrimitive) return (hint: string) => (hint === "string" ? "" : 0);
        if (key === Symbol.iterator) return function* () {};
        return anything();
      },
      apply: () => anything(),
    });
  const shared = {
    id: "maya" as string,
    pages: [] as { id: string; lines: { id: string }[]; article?: unknown }[],
    loading: false,
  };
  /** A module of stubs. */
  const stubs = (own: Record<string, unknown> = {}) =>
    new Proxy({} as Record<string, unknown>, {
      has: () => true,
      get: (_target, key) => (typeof key === "string" && key in own ? own[key] : key === "then" ? undefined : anything()),
    });
  /** A hook that holds one state, as the real ones it stands in for (a store read, an effect) hold at least one. */
  const holding = async <T>(value: () => T) => {
    const { useState } = await import("react");
    return (): T => {
      useState(0);
      return value();
    };
  };
  return { anything, shared, stubs, holding };
});

vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => {} }));
vi.mock("expo-router", () =>
  stubs({
    router: { push: vi.fn(), replace: vi.fn(), navigate: vi.fn() },
    useLocalSearchParams: () => ({ id: shared.id }),
    useNavigation: () => ({ getState: () => ({ index: 1 }), goBack: vi.fn() }),
  }),
);
vi.mock("expo-symbols", () => stubs());
vi.mock("expo-clipboard", () => stubs());
vi.mock("expo-image", () => stubs());
vi.mock("expo-linear-gradient", () => stubs());
vi.mock("react-native-svg", () => stubs());
vi.mock("@/design/glyphs/sylo-nav", () => stubs());
vi.mock("@/nav/frame", () => stubs());
vi.mock("./CiteText", () => stubs());
vi.mock("./Dialog", () => stubs());
vi.mock("./RelevanceHelp", () => stubs());
vi.mock("./types", () => stubs());
vi.mock("react-native", () =>
  stubs({
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
  }),
);
vi.mock("react-native-keyboard-controller", () => stubs());
vi.mock("react-native-reanimated", () => stubs({ default: anything() }));
vi.mock("react-native-safe-area-context", () => stubs({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/design", () => stubs({ useReducedMotion: () => false, useTheme: () => ({ colors: anything(), scheme: "light" }) }));
vi.mock("@/dev/useDevScroll", async () => stubs({ useDevScroll: await holding(() => undefined) }));
vi.mock("@/features/chat/open-message", () => stubs());
vi.mock("@/features/chat/ui/act", () => stubs());
vi.mock("@/features/chat/ui/ConfirmLink", () => stubs());
vi.mock("@/features/things/handoff", () => stubs());
vi.mock("@/features/things/motion", () => stubs());
vi.mock("@/features/things/time", () => stubs());
vi.mock("@/features/things/useNow", async () => stubs({ useNow: await holding(() => 0) }));
vi.mock("@/nav/NavVeil", () => stubs());
vi.mock("@/nav/PageTop", () => stubs({ pageTopInset: () => 8 }));
vi.mock("@/nav/TabTitle", () => stubs());
vi.mock("@/nav/useScrollEdge", async () => stubs({ useScrollEdge: await holding(() => ({ progress: 0, onScroll: undefined, worklet: undefined })) }));
vi.mock("@/state/onboarding", async () => stubs({ useAgentName: await holding(() => "Sylo") }));
vi.mock("@/core/platform/copy-feedback", () => stubs({ copyLabel: (_phase: string, idle: string) => idle }));
vi.mock("@/core/platform/use-copy", async () => stubs({ useCopy: await holding(() => ({ phase: "idle", copy: async () => true })) }));
vi.mock("@/ui", () => stubs());
vi.mock("@/ui/BackButton", () => stubs());
vi.mock("@/ui/Skeleton", () => stubs());
vi.mock("@/ui/Toast", () => stubs());
vi.mock("./article", () => stubs());
vi.mock("./ConnectionChips", () => stubs());
vi.mock("../people/PageContactChip", () => stubs());
vi.mock("./correct-in-chat", () => stubs());
vi.mock("./EditSheet", () => stubs());
vi.mock("./FactRow", () => stubs());
vi.mock("./HistorySheet", () => stubs());
vi.mock("./history", () => stubs());
vi.mock("./Infobox", () => stubs());
vi.mock("./Lead", () => stubs());
vi.mock("./PictureControl", () => stubs());
vi.mock("./MepediaBones", () => stubs());
vi.mock("./markdown", () => stubs());
vi.mock("./NoteLine", () => stubs());
vi.mock("./noted/NotesOver", () => stubs());
vi.mock("./noted/PageNotes", async () => stubs({ usePageForget: await holding(() => ({ going: false })) }));
vi.mock("./noted/use-noted", async () =>
  stubs({
    useMepediaSource: await holding(() => ({ pages: { has: {}, getState: () => ({ pages: shared.pages }) }, noted: {}, sources: {} })),
    useNotedState: await holding(() => ({ status: "ready", lines: [], more: false })),
  }),
);
vi.mock("./own-names", () => stubs());
vi.mock("./pages/cited", () => stubs());
vi.mock("./pages/edit-chat", () => stubs());
vi.mock("./pages/use-pages", async () =>
  stubs({
    usePages: await holding(() => ({ pages: shared.pages, undoable: false, partial: undefined, loading: shared.loading })),
    usePageThings: await holding(() => undefined),
    useWritten: await holding(() => ({ standing: { kind: "none" }, articles: undefined })),
  }),
);
vi.mock("./pages/view", async () => {
  const actual = await vi.importActual<typeof import("./pages/view")>("./pages/view");
  return stubs({ pageShows: actual.pageShows, notesUnread: actual.notesUnread, linesStartOpen: () => true });
});
vi.mock("./pages/written-view", () => stubs({ citedSourceIds: () => [], contextOf: () => ({ note: undefined }), standingWords: () => undefined }));
vi.mock("./palette", () => stubs());
vi.mock("./RelevanceMeter", () => stubs());
vi.mock("./refs", () => stubs());
vi.mock("./Section", () => stubs());
vi.mock("./share", () => stubs());
vi.mock("./sources/PageImportance", () => stubs());
vi.mock("./sources/use-message-words", async () => stubs({ useMessageWords: await holding(() => new Map()) }));
vi.mock("./sources/use-sources", async () =>
  stubs({
    sourceScreen: () => "/",
    useMessageSource: await holding(() => undefined),
    useSourceFinder: await holding(() => () => undefined),
    useThreadTitle: await holding(() => undefined),
    useWatchSources: await holding(() => undefined),
  }),
);
vi.mock("./use-own-names", async () => stubs({ useOwnNames: await holding(() => ({ person: "" })) }));
vi.mock("../settings/details/use-own-birthday", async () => stubs({ useOwnBirthday: await holding(() => undefined) }));
vi.mock("./WrittenParts", () => stubs());
vi.mock("./words", () => stubs());

import { ArticleScreen } from "./ArticleScreen";
import { PageScreen } from "./PageScreen";

type Dispatcher = Record<string, (...args: never[]) => unknown>;
const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
const react = (await import("react")) as unknown as Record<string, Record<string, { H: Dispatcher | null }> | undefined>;

interface Slot {
  kind: string;
  value: unknown;
  deps?: readonly unknown[];
}

/** A screen's hooks across its renders, kept as React keeps them; a render that calls other hooks than the last one's throws as React does. */
function screenOf(component: (props: never) => ReactNode) {
  let held: Slot[] | undefined;
  return (props: unknown): ReactNode => {
    const before = held;
    const slots: Slot[] = [];
    let at = 0;
    const take = (kind: string, make: () => Slot): Slot => {
      const was = before?.[at];
      if (was && was.kind !== kind) throw new Error(`Hook order changed: ${was.kind} then ${kind}`);
      const slot = was ?? make();
      slots[at++] = slot;
      return slot;
    };
    const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
    const dispatcher: Dispatcher = {
      useState: ((start: unknown) => [
        take("state", () => ({ kind: "state", value: typeof start === "function" ? (start as () => unknown)() : start })).value,
        () => {},
      ]) as never,
      useRef: ((start: unknown) => take("ref", () => ({ kind: "ref", value: { current: start } })).value) as never,
      useMemo: ((make: () => unknown, deps: unknown[]) => {
        const was = before?.[at];
        const slot = take("memo", () => ({ kind: "memo", value: make(), deps }));
        if (was && !same(was.deps, deps)) {
          slot.value = make();
          slot.deps = deps;
        }
        return slot.value;
      }) as never,
      useCallback: ((fn: unknown) => take("callback", () => ({ kind: "callback", value: fn })).value) as never,
      useEffect: (() => {
        take("effect", () => ({ kind: "effect", value: undefined }));
      }) as never,
      useLayoutEffect: (() => {
        take("effect", () => ({ kind: "effect", value: undefined }));
      }) as never,
    };
    const internals = react[INTERNALS] ?? react.default?.[INTERNALS];
    if (!internals) throw new Error("React has no dispatcher to hold");
    const outer = internals.H;
    internals.H = dispatcher;
    try {
      const out = component(props as never);
      if (before && slots.length < before.length) {
        throw new Error("Rendered fewer hooks than expected. This may be caused by an accidental early return statement.");
      }
      if (before && slots.length > before.length) throw new Error("Rendered more hooks than during the previous render.");
      held = slots;
      return out;
    } finally {
      internals.H = outer;
    }
  };
}

/** Every string a drawn tree holds, children first read as React would take them. */
function words(node: unknown, depth = 0): string[] {
  if (depth > 12) return [];
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap((child) => words(child, depth + 1));
  if (isValidElement(node)) return words((node.props as { children?: unknown }).children, depth + 1);
  return [];
}

const MISSING = "This page isn’t here anymore.";
const page = { id: "maya", lines: [] };

/** The page route, as one mounted screen: its route component, which draws the page's screen, each held as React holds a component. Each call is a render. */
function mounted(screenOfRoute: () => unknown) {
  const route = screenOf(screenOfRoute as never);
  const screen = new Map<unknown, (props: unknown) => ReactNode>();
  return (): ReactNode => {
    const root = route({}) as { type: (props: never) => ReactNode; props: unknown } | null;
    if (!root) return null;
    if (!screen.has(root.type)) screen.set(root.type, screenOf(root.type));
    return screen.get(root.type)?.(root.props);
  };
}

beforeEach(() => {
  vi.stubGlobal("__DEV__", false);
  shared.id = "maya";
  shared.pages = [];
  shared.loading = false;
});

describe.each([
  ["a page's screen (a phone, and the web under 1024)", PageScreen],
  ["a page's article (the web from 1024)", ArticleScreen],
])("%s", (_name, screen) => {
  it("draws a page that isn't there as 'This page isn’t here anymore', without failing", () => {
    shared.id = "does-not-exist";
    shared.pages = [page];
    const render = mounted(screen);
    expect(words(render())).toContain(MISSING);
    expect(words(render())).toContain(MISSING);
  });

  it("holds its hooks when its page goes away after it was shown (a world changed under it, a page forgotten elsewhere)", () => {
    shared.pages = [page];
    const render = mounted(screen);
    expect(words(render())).not.toContain(MISSING);
    shared.pages = [];
    expect(words(render())).toContain(MISSING);
    shared.pages = [page];
    expect(words(render())).not.toContain(MISSING);
  });

  it("holds its hooks when its page arrives after the screen was opened", () => {
    shared.loading = true;
    const render = mounted(screen);
    render();
    shared.loading = false;
    shared.pages = [page];
    expect(words(render())).not.toContain(MISSING);
  });
});
