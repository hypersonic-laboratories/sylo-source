/**
 * The tab roots' header, drawn on iOS. The guard in ./tab-header-ios.test.ts reads source for what must be absent (a system large title, a blur, a UIKit
 * scroll-edge effect); this one draws what must be PRESENT. It renders every tab's root screen with react-native-web under a `Platform.OS === "ios"` mock and
 * reads the tree it drew: the page's own title (a heading, saying the tab's name) and the fade over what scrolls under it (the decoration layer that holds the
 * gradient, hidden from screen readers, taking no touches). However the title or the fade is lost on iOS (TabTitle or ScrollEdge returning null there, a
 * constant renamed to hide it, a root that leaves its <ScrollEdge> out for iOS, a screen that wraps either in a platform branch), the tree has neither and a
 * test below fails. No source pattern could be renamed around, because none is matched.
 *
 * What is real: TabTitle, ScrollEdge, EdgeFade and the tab table (nav/tabs.ts), and every line of each root screen. What is stood in, as `fake` below: the
 * native modules (react-native itself, reanimated, the safe area, expo-router), the gradient, and every other module a root imports (its data, its list rows,
 * its sheets): a capitalised export draws what it was given (its children, and any element or component handed to it as a prop, such as a list's header),
 * a `use…` export returns a value that tolerates being read and called, anything else is a function of the same kind. A root's title and fade must therefore
 * reach the tree by the root's own code, through whatever list or wrapper it hands them to.
 *
 * The screens pushed inside a tab (a Mepedia page, its history, Import, Importing, Grow; a Drive item, Storage; Settings' pages) are drawn the same way: each must
 * put its way back (a labelled button, the first control on the page, ahead of the title), a title where it has one and the fade in the tree, with no system header
 * to lean on. A screen's data is stood in, so a pushed screen's own words are not read, only that its top is there.
 *
 * Each root also has a control: drawn with TabTitle and ScrollEdge returning nothing (which is how a lost header looks), its tree must hold neither, or the
 * check above could not have come back different.
 */
import { type ComponentType, type createContext, createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types (the convention of its other tests that read a file): the Node modules this needs, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { existsSync(path: string): boolean; readFileSync(path: string | URL, encoding: "utf8"): string };
const path = node.getBuiltinModule("node:path") as { dirname(p: string): string; resolve(...p: string[]): string };

const SRC = path.resolve(path.dirname(filePathOf(new URL(import.meta.url))), "..");

/** One tree-wide switch for the control run: a root's `TabTitle` and `ScrollEdge` draw nothing while it is on. */
const state = vi.hoisted(() => ({ withhold: false }));

// the real react-native cannot be parsed by Node: the web build's renderer stands in, told it is an iPhone
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  return {
    ...web,
    Platform: { ...web.Platform, OS: "ios", select: (spec: Record<string, unknown>) => spec.ios ?? spec.native ?? spec.default },
  };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  const shared = (value: number) => ({ value, get: () => value, set: () => {}, addListener: () => {}, removeListener: () => {} });
  const explicit: Record<string, unknown> = {
    default: { View: web.View, Text: web.Text, ScrollView: web.ScrollView, FlatList: web.FlatList, createAnimatedComponent: (c: unknown) => c },
    useSharedValue: shared,
    useAnimatedStyle: () => ({}),
    LayoutAnimationConfig: ({ children }: { children?: ReactNode }) => children,
    useAnimatedScrollHandler: () => () => {},
    useAnimatedReaction: () => {},
    useDerivedValue: shared,
    useAnimatedRef: () => ({ current: null }),
    withSpring: (v: number) => v,
    withTiming: (v: number) => v,
    withDelay: (_d: number, v: number) => v,
    interpolate: () => 0,
    runOnJS: (f: unknown) => f,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0, out: curve, in: curve, inOut: curve, cubic: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
  // an entering or exiting animation a screen names (FadeInDown, LinearTransition…) is a value, any other name a function that does nothing
  return new Proxy(explicit, {
    get: (t, key) =>
      key in t
        ? t[key as string]
        : typeof key !== "string" || key === "then" || key === "__esModule"
          ? undefined
          : /^[A-Z]/.test(key)
            ? fake()
            : () => undefined,
    has: () => true,
  });
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
vi.mock("expo-symbols", async () => ({ SymbolView: () => null }));
vi.mock("expo-linear-gradient", async () => {
  const web = await import("react-native-web");
  // the gradient is the fade's drawing: a marked box, so the tree says whether it was drawn
  return { LinearGradient: (props: { style?: unknown }) => createElement(web.View, { dataSet: { gradient: "fade" }, style: props.style as never }) };
});
vi.mock("expo-router", () => {
  const navigation = {
    getState: () => ({ index: 1, routes: [{ key: "a" }, { key: "b" }] }),
    goBack: () => {},
    addListener: () => () => {},
    dispatch: () => {},
    setOptions: () => {},
  };
  return {
    useSegments: () => [],
    useLocalSearchParams: () => ({}),
    usePathname: () => "/",
    useRouter: () => ({}),
    useNavigation: () => navigation,
    useRoute: () => ({ key: "b", name: "page" }),
    useFocusEffect: () => {},
    useGlobalSearchParams: () => ({}),
    router: { canGoBack: () => true, back: () => {}, replace: () => {}, push: () => {} },
  };
});
vi.mock("../design/haptics", () => ({ haptic: () => {} }));
// why: the render has no I18nProvider; Trans in the pushed screens renders its own message text
vi.mock("@lingui/react", async () => {
  const actual = await vi.importActual<typeof import("@lingui/react")>("@lingui/react");
  return { ...actual, Trans: ({ message, id }: { message?: string; id?: string }) => message ?? id ?? null };
});
vi.mock("../design/theme", async () => {
  const { colors } = await import("../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }) };
});

// TabTitle's own neighbours that need the device: stood in, so what is read is TabTitle's and ScrollEdge's own tree
vi.mock("@/design", async () => {
  const { colors } = await import("../design/tokens");
  return withStandIn({ useTheme: () => ({ scheme: "light", colors: colors.light }) });
});
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const text = (props: { children?: ReactNode; accessibilityRole?: string; numberOfLines?: number; style?: unknown }) =>
    createElement(web.Text, props as never);
  const press = (props: { children?: ReactNode; accessibilityLabel?: string }) =>
    createElement(web.Pressable, { accessibilityLabel: props.accessibilityLabel }, props.children);
  return withStandIn({ Text: text, PressableScale: press });
});
vi.mock("./TabAvatar", () => ({ TabAvatar: () => null, useTabAvatar: () => true }));
vi.mock("./TabMenuButton", () => ({ TabMenuButton: () => null }));
vi.mock("./use-wide", () => ({ useWideShell: () => false }));
vi.mock("./useScrollEdge", () => ({
  useScrollEdge: () => ({
    progress: { value: 0, get: () => 0, set: () => {}, addListener: () => {}, removeListener: () => {} },
    onScroll: () => {},
    worklet: () => {},
    rewind: () => {},
    onContentSizeChange: () => {},
    onLayout: () => {},
  }),
  withEdgeSizes: (_edge: unknown, dev: unknown) => dev,
}));
vi.mock("@/nav/useScrollEdge", () => ({
  useScrollEdge: () => ({
    progress: { value: 0, get: () => 0, set: () => {}, addListener: () => {}, removeListener: () => {} },
    onScroll: () => {},
    worklet: () => {},
    rewind: () => {},
    onContentSizeChange: () => {},
    onLayout: () => {},
  }),
  withEdgeSizes: (_edge: unknown, dev: unknown) => dev,
}));

/** The control: the tab's title and fade, drawn as nothing, for the module the roots take them from. */
/** The way back as it is drawn on the page: a labelled button the tree can find (the real one is glass over a native symbol). */
vi.mock("@/ui/BackButton", async () => {
  const web = await import("react-native-web");
  return {
    BackButton: (props: { accessibilityLabel?: string }) =>
      createElement(web.Pressable, { accessibilityLabel: props.accessibilityLabel ?? "Back", accessibilityRole: "button", dataSet: { back: "yes" } } as never),
  };
});
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/nav/PageTop", async () => {
  const real = await import("./PageTop.tsx");
  return { ...real, PageTop: (props: never) => (state.withhold ? null : real.PageTop(props)) };
});
vi.mock("@/nav/TabTitle", async () => {
  const real = await import("./TabTitle.tsx");
  // the tab context of THIS TabTitle (a mock's factory runs once, so a later root must wrap its tree in the one this TabTitle reads)
  const { TabContext } = await import("./tabs.ts");
  return {
    ...real,
    TabContext,
    TabTitle: (props: never) => (state.withhold ? null : real.TabTitle(props)),
    ScrollEdge: (props: never) => (state.withhold ? null : real.ScrollEdge(props)),
  };
});
// A root's TabHeader is the fade plus a phone's header row (the sidebar's button, the face, the page's buttons). The row's neighbours need the device
// (Chat's header, the sidebar's stores), so here TabHeader is its fade alone, the real ScrollEdge: ./tab-header-ios.test.ts reads the source for the rest
// (that TabHeader draws `<ScrollEdge progress color />` on every platform, with no branch).
vi.mock("@/nav/TabHeader", async () => {
  const real = await import("./TabTitle.tsx");
  return {
    TabHeader: (props: { progress?: never; color?: never }) =>
      state.withhold ? null : real.ScrollEdge({ progress: props.progress, color: props.color } as never),
    TabHeaderRow: () => null,
    useTabPullOffset: () => undefined,
  };
});

// ---- what stands in for every other module a root imports ---------------------------------------------------------------------------------------------

/** A value that tolerates being read, called, spread, iterated and compared: what a stood-in hook or function hands back. */
function fake(): unknown {
  const target = () => undefined;
  const self: unknown = new Proxy(target, {
    get(_t, key) {
      // not a promise, and not a class or a wrapped component when React meets it as an element's type
      if (key === "then" || key === "prototype" || key === "$$typeof" || key === "isReactComponent") return undefined;
      if (key === Symbol.toPrimitive) return () => 0;
      if (key === Symbol.iterator) return function* () {};
      if (key === "length") return 0;
      return self;
    },
    apply: () => self,
    construct: () => ({}),
    has: () => false,
    ownKeys: () => [],
    getOwnPropertyDescriptor: () => undefined,
  });
  return self;
}

/** What a stood-in capitalised export draws: its children, and every element (or component) handed to it as a prop, so a title given to a list is drawn by the list. */
function passthrough(props: Record<string, unknown> | undefined): ReactNode {
  if (!props) return null;
  const drawn: ReactNode[] = [];
  const add = (v: unknown, key: string) => {
    if (isValidElement(v)) drawn.push(createElement(Fragment, { key }, v));
    else if (typeof v === "function" && /Component$|^render[A-Z]|^(Header|Footer|Empty)$/.test(key) && !/^render/.test(key)) {
      const c = v as ComponentType;
      try {
        drawn.push(createElement(c, { key }));
      } catch {
        /* a stand-in for a prop that is not a component */
      }
    }
  };
  for (const [key, v] of Object.entries(props)) {
    if (key === "children") continue;
    if (Array.isArray(v)) v.forEach((item, i) => add(item, `${key}${i}`));
    else add(v, key);
  }
  return createElement(Fragment, null, props.children as ReactNode, ...drawn);
}

function standIn(): Record<string | symbol, unknown> {
  return withStandIn({});
}

/** A module's real exports where it has them (the header's own path), the stand-in for every other name a root takes from it. */
function withStandIn(real: Record<string, unknown>): Record<string | symbol, unknown> {
  const cache = new Map<string | symbol, unknown>();
  return new Proxy(real as Record<string | symbol, unknown>, {
    has: () => true,
    get(t, key) {
      if (key === "__esModule") return true;
      if (key === "then") return undefined;
      if (typeof key === "symbol") return undefined;
      if (key in t) return t[key];
      if (typeof key === "string" && key in ANSWERS) return key.startsWith("use") ? () => ANSWERS[key] : ANSWERS[key];
      if (cache.has(key)) return cache.get(key);
      let value: unknown;
      if (/^[A-Z][A-Z0-9_]+$/.test(key)) value = key;
      else if (/^[A-Z]/.test(key)) value = Object.assign((props: Record<string, unknown>) => passthrough(props), { displayName: key });
      else value = fake();
      cache.set(key, value);
      return value;
    },
  });
}

/** Where a specifier a root file writes lives, as the absolute file the app's resolver would open (or null for a package). */
function resolveLocal(spec: string, from: string): string | null {
  const base = spec.startsWith("@/") ? path.resolve(SRC, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (base === null) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (fs.existsSync(candidate) && /\.(tsx?)$/.test(candidate)) return candidate;
  }
  return null;
}

/** Real for the roots' draw: the header's own path. Everything else a root imports is stood in. */
const REAL = new Set([
  "react",
  "react-dom",
  "react-native",
  "react-native-reanimated",
  "react-native-safe-area-context",
  "expo-router",
  "expo-symbols",
  "expo-linear-gradient",
]);
/** Mocked once, above, for the header's own words (a heading is `Text` with a role, the way back a labelled button): the screens take them from there. */
const FOR_HEADERS = new Set(["@/ui", "@/ui/BackButton"]);
const KEEP = [
  /\/i18n\/index\.ts$/,
  /\/nav\/frame\.ts$/,
  /\/nav\/tab-edge\.ts$/,
  /\/nav\/tab-table\.ts$/,
  /\/ui\/EdgeFade\.tsx$/,
  /\/ui\/edgeFadeCurve\.ts$/,
  /\/release\.ts$/,
  /\/nav\/TabTitle\.tsx$/,
  // mocked above as its fade alone (a root takes that mock, not a stand-in)
  /\/nav\/TabHeader\.tsx$/,
  /\/nav\/PageTop\.tsx$/,
  /\/nav\/useScrollEdge\.ts$/,
  /\/nav\/tabs\.ts$/,
];

/** Every module a file imports for its values (a type-only import draws nothing), by specifier. */
function importsOf(file: string): string[] {
  const text = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const found = new Set<string>();
  for (const m of text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm)) found.add(m[1] as string);
  for (const m of text.matchAll(/^import\s+["']([^"']+)["']/gm)) found.add(m[1] as string);
  return [...found];
}

/** The stand-ins one root set up, taken down after it so the next root's modules are its own. */
const standing: string[] = [];

/** A stood-in export whose value a screen reads for real: a hook whose answer picks a branch (a returned value always reads as true; the phone's, where a tab has a wide twin), or a list it searches. */
const ANSWERS: Record<string, unknown> = {
  useLibraryWide: false,
  // the Drive's folders: none, so no folder's name stands in for the title
  useDriveTree: { folders: [], node: () => undefined, kids: () => [], path: () => [], inside: () => false, below: () => [] },
  FILTERS: [],
  TAB_ROUTES: new Set(),
  firstPageNeedsClose: () => false,
  useSettingsShell: { wide: false, close: () => {} },
};

async function drawRoot(file: string, exportName: string, tab: string, given: Record<string, unknown> = {}): Promise<string> {
  vi.resetModules();
  for (const spec of importsOf(file)) {
    if (REAL.has(spec) || FOR_HEADERS.has(spec)) continue;
    const local = resolveLocal(spec, file);
    if (local !== null && KEEP.some((k) => k.test(local))) continue;
    const id = spec.startsWith("@/") || spec.startsWith(".") ? (local ?? spec) : spec;
    standing.push(id);
    vi.doMock(id, () => standIn());
  }
  const mod = (await import(file)) as Record<string, ComponentType<Record<string, unknown>>>;
  const { TabContext } = (await import("@/nav/TabTitle")) as unknown as { TabContext: ReturnType<typeof createContext<string | null>> };
  const Root = mod[exportName] as ComponentType<Record<string, unknown>>;
  const props = exportName === "MepediaTab" ? { source: fake(), params: {} } : given;
  const tree: ReactElement = createElement(TabContext.Provider, { value: tab }, createElement(Root, props));
  return renderToStaticMarkup(tree);
}

/** The tab roots: the screen each tab's `index` route renders, the export that draws it, and the tab it is in (its label is the title unless the screen names its own). */
const ROOTS = [
  { file: "features/things/ThingsScreen.tsx", name: "ThingsScreen", tab: "things", title: "SCREEN_TITLE" },
  { file: "features/feed/FeedScreen.tsx", name: "FeedScreen", tab: "feed", title: undefined },
  { file: "features/ideas/IdeasScreen.tsx", name: "IdeasScreen", tab: "ideas", title: undefined },
  { file: "features/mepedia/tab/MepediaTab.tsx", name: "MepediaTab", tab: "mepedia", title: undefined },
  { file: "features/today/TodayScreen.tsx", name: "TodayScreen", tab: "today", title: undefined },
  { file: "features/library/LibraryScreen.tsx", name: "LibraryScreen", tab: "library", title: undefined },
] as const;

/** The words of every heading in the tree (react-native-web draws accessibilityRole="header" as an h1). */
const headings = (html: string) => [...html.matchAll(/<h[1-6][^>]*>([^<]*)<\/h[1-6]>/g)].map((m) => m[1] as string);
/** What the fade looks like in the tree: the decoration layer (hidden from screen readers, taking no touches) that holds the gradient. */
const fade = (html: string) => /aria-hidden="true"[^>]*>(?:<div[^>]*>)*<div[^>]*data-gradient="fade"/.test(html);

beforeAll(() => {
  Reflect.set(globalThis, "__DEV__", false);
});
afterEach(() => {
  for (const id of standing.splice(0)) vi.doUnmock(id);
  state.withhold = false;
});

describe("on iOS, every tab's root draws its own title and the header fade", () => {
  for (const root of ROOTS) {
    it(`${root.file}: a heading with the tab's words and the fade over the scroll are in the tree`, async () => {
      const html = await drawRoot(path.resolve(SRC, root.file), root.name, root.tab);
      const { appSpec } = await import("./tabs.ts");
      const drawn = headings(html).filter((h) => h.trim() !== "");
      expect(drawn, `${root.name} drew no title on iOS`).not.toEqual([]);
      // the tab's own label, or the title the screen names for itself (the stood-in constant it takes from its own words)
      expect([appSpec(root.tab).label, root.title], `${root.name}'s title`).toContain(drawn[0]);
      expect(fade(html), `${root.name} drew no header fade on iOS`).toBe(true);
    });

    it(`control, ${root.name}: with its title and fade lost it draws neither, so the check above can fail`, async () => {
      state.withhold = true;
      const html = await drawRoot(path.resolve(SRC, root.file), root.name, root.tab);
      const { appSpec } = await import("./tabs.ts");
      // the page's own title is gone (a section heading in the page's content is not it)
      const drawn = headings(html);
      expect(drawn).not.toContain(appSpec(root.tab).label);
      if (root.title !== undefined) expect(drawn).not.toContain(root.title);
      expect(fade(html)).toBe(false);
    });
  }
});

/** The screens pushed inside a tab (or Settings' sheet): the export that draws each, the tab it sits in and the props its route gives it. `scrolls: false` is Grow's graph, which nothing scrolls under the status bar. */
const PUSHED = [
  { file: "features/mepedia/PageScreen.tsx", name: "PageScreen", tab: "mepedia", scrolls: true },
  { file: "features/mepedia/HistoryScreen.tsx", name: "HistoryScreen", tab: "mepedia", scrolls: true },
  {
    file: "features/mepedia/ImportScreen.tsx",
    name: "ImportScreen",
    tab: "mepedia",
    scrolls: true,
    title: "Import memories",
    props: () => ({ source: fake() }),
  },
  { file: "features/mepedia/imports/ImportLiveScreen.tsx", name: "ImportLiveScreen", tab: "mepedia", scrolls: true },
  {
    file: "features/mepedia/graph/GrowScreen.tsx",
    name: "GrowScreen",
    tab: "mepedia",
    scrolls: false,
    title: "Watch it grow",
    props: () => ({ pageId: "maya" }),
  },
  { file: "features/library/storage/pages.tsx", name: "StorageScreen", tab: "library", scrolls: true, title: "Storage" },
] as const satisfies readonly { file: string; name: string; tab: string; scrolls: boolean; title?: string; props?: () => Record<string, unknown> }[];

/** The labels of the controls the tree draws, in the order it draws them. */
const controls = (html: string) => [...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1] as string);

describe("on iOS, every screen pushed inside a tab draws its own way back, title and header fade", () => {
  for (const pushed of PUSHED) {
    it(`${pushed.file}: ${pushed.name} puts a labelled Back first, a title and the fade in the tree`, async () => {
      const html = await drawRoot(path.resolve(SRC, pushed.file), pushed.name, pushed.tab, "props" in pushed ? pushed.props() : {});
      expect(html, `${pushed.name} drew no way back on iOS`).toContain('data-back="yes"');
      expect(controls(html)[0], `${pushed.name}: the way back is not the first control`).toMatch(/^Back/);
      // the title, where the route gives the screen one to say, is a heading on the page (the others take theirs from their data)
      if ("title" in pushed) expect(headings(html), `${pushed.name} drew no title on iOS`).toContain(pushed.title);
      if (pushed.scrolls) expect(fade(html), `${pushed.name} drew no header fade on iOS`).toBe(true);
    });

    it(`control, ${pushed.name}: with PageTop and the fade lost it draws neither, so the check above can fail`, async () => {
      state.withhold = true;
      const html = await drawRoot(path.resolve(SRC, pushed.file), pushed.name, pushed.tab, "props" in pushed ? pushed.props() : {});
      expect(html).not.toContain('data-back="yes"');
      expect(fade(html)).toBe(false);
    });
  }
});
