/**
 * Every kind of text link in the Hub, drawn over stand-ins for the native views, with type tokens the real scale does not set (a heading of 30, a body of 23, a sub of 30),
 * and measured: a slop never reaches past its parent's bounds, so the box holding a link has to be `layout.hit` tall itself, and so does each box above it. The stand-ins
 * are laid out from their own styles (column sums, row maxima, padding, margins), which is enough to see a link wrapped in anything line-tall.
 * Each of these fails when a call site drops its room, when a link is wrapped inside a line-tall box, and when the web box goes.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { layout } from "../../design/tokens";
import { linkHit, linkRoom } from "./link-hit";

/** The type scale as this test draws it: lines the real scale does not set, so a height written as a literal is caught. Hoisted with the mocks that read it. */
const LINE = vi.hoisted(() => ({ heading: 30, body: 23, sub: 30, bodyLong: 26, rowTitle: 21, foot: 18 }));
/** Text of each kind as a line, and the one line a box of that kind is tall. */
const TEXT: Record<string, number> = {
  heading: LINE.heading,
  body: LINE.body,
  sub: LINE.sub,
  bodyLong: LINE.bodyLong,
  rowTitle: LINE.rowTitle,
  foot: LINE.foot,
};
const lineOf = (kind: string | undefined) => TEXT[kind ?? ""] ?? 17;

type Props = Record<string, unknown> & { children?: ReactNode };
type Node = { kind: "view" | "press" | "text"; props: Props; children: Node[]; line?: number };
const seen = vi.hoisted(() => ({
  views: [] as Props[],
  presses: [] as Props[],
  boxes: [] as Props[],
  os: "web",
  ctx: undefined as unknown,
  root: undefined as unknown as Node,
}));

// the screens redraw on a language change through the provider, which reads the device locale (a native module Node does not run): a render here needs only the hook
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native", async () => {
  const { createElement: h, createContext, useContext } = await import("react");
  const Ctx = createContext<Node | null>(null) as unknown;
  seen.ctx = Ctx;
  const view = (props: Props): ReactNode => {
    const parent = useContext(Ctx as never) as Node | null;
    const node: Node = { kind: "view", props, children: [] };
    parent?.children.push(node);
    seen.views.push(props);
    if (props.style !== undefined && String(JSON.stringify(props.style)).includes('"position":"absolute"')) seen.boxes.push(props);
    return h(Ctx as never, { value: node }, h("div", null, props.children));
  };
  return {
    View: view,
    TextInput: (props: Props) => {
      const parent = useContext(Ctx as never) as Node | null;
      parent?.children.push({ kind: "text", props, children: [], line: 38 });
      return h("input", null);
    },
    ScrollView: view,
    Image: () => null,
    Platform: {
      get OS() {
        return seen.os;
      },
    },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    StyleSheet: { create: (sheet: object) => sheet, absoluteFill: {}, flatten: (style: unknown) => style },
  };
});
vi.mock("@/design", () => ({
  radius: { full: 999 },
  typeScale: { input: { fontSize: 16 } },
  navMaterial: { tonal: ["#fff", "#000"] },
  useTheme: () => ({
    isDark: false,
    colors: {
      border: { subtle: "#ccc" },
      separator: "#ddd",
      text: { primary: "#111", secondary: "#333", tertiary: "#666" },
      accent: { text: "#000" },
      bg: { muted: "#eee" },
    },
  }),
}));
vi.mock("@/nav/frame", () => ({ usePageFrame: () => ({ columnMax: 640 }) }));
vi.mock("@/apps/record", () => ({ useAppsRecord: () => ({ hub: {} }) }));
vi.mock("@/core/links/open-url", () => ({ openSystem: () => {} }));
vi.mock("@/core/platform/device-clipboard", () => ({ writeDeviceClipboard: async () => true }));
vi.mock("@/features/chat/attachments/Lightbox", () => ({ LocalLightbox: () => null }));
vi.mock("@/features/chat/YourWords", () => ({ YourWords: () => null }));
vi.mock("@/features/settings/parts", () => ({ Group: () => null, Row: () => null }));
vi.mock("@/ui", async () => {
  const { createElement: h, useContext } = await import("react");
  return {
    Text: ({ children }: { children?: ReactNode }) => h("span", null, children),
    Button: () => null,
    Clay: () => null,
    PressableScale: (props: Props) => {
      const Ctx = seen.ctx as never;
      const parent = useContext(Ctx) as Node | null;
      const node: Node = { kind: "press", props, children: [] };
      parent?.children.push(node);
      seen.presses.push(props);
      return h(Ctx, { value: node }, h("div", null, props.children));
    },
  };
});
vi.mock("./look", async () => {
  const { createElement: h, useContext } = await import("react");
  const text = ({ kind, children }: { kind?: string; children?: ReactNode }) => {
    const Ctx = seen.ctx as never;
    const parent = useContext(Ctx) as Node | null;
    parent?.children.push({ kind: "text", props: { kind }, children: [], line: lineOf(kind) });
    return h("span", null, children);
  };
  return {
    T: text,
    TYPE: {
      heading: { lineHeight: LINE.heading },
      body: { lineHeight: LINE.body },
      sub: { lineHeight: LINE.sub },
    },
    Disc: () => null,
    Tile: () => null,
    SoftFill: () => null,
    WashFill: () => null,
    WASH_ORDER: ["sky"],
  };
});
vi.mock("./frame", () => ({ HubFrame: ({ children }: { children?: ReactNode }) => children, useWide: () => false, useGutter: () => 16 }));
vi.mock("./header-edge", () => ({ HEADER_TOP: { phone: 4, wide: 30 }, ROUND: 40 }));
vi.mock("./icons", () => ({
  ArrowUp: () => null,
  BookmarkIcon: () => null,
  ChevronLeft: () => null,
  GlobeIcon: () => null,
  OutIcon: () => null,
  SearchIcon: () => null,
}));
vi.mock("./ask", () => ({ auditThis: () => "", canEdit: () => false, editThis: () => {} }));
vi.mock("./catalogue", () => ({ isStale: () => false }));
vi.mock("./shelves", () => ({ search: () => [], YOUR_SKILLS_ID: "yours", KIND_LABEL: {} }));
vi.mock("./safety", () => ({ infoOf: () => [["Kind", "App"]], sourceHost: () => "example.com" }));
vi.mock("./source", () => ({ sourceLink: () => "https://example.com", installedSource: () => undefined, reportLink: () => undefined }));
vi.mock("./report", () => ({ seeReport: () => undefined }));
vi.mock("expo-router", () => ({ router: { push: () => {} } }));

import { More } from "./detail-parts";
import { VerifiedCopy } from "./detail-sections";
import { SearchBar, ShelfHead } from "./parts";
import { Description, InfoGrid } from "./store";

type Style = Record<string, number | string>;
const flat = (style: unknown): Style => Object.assign({}, ...(Array.isArray(style) ? style : [style]).filter(Boolean));
const px = (value: unknown) => (typeof value === "number" ? value : 0);
const styleOf = (node: Node) => flat(node.props.style);

/** A box as the phone lays it out: its height from its style, else its columns summed and its rows taken at their tallest, plus its own padding. */
function heightOf(node: Node): number {
  if (node.kind === "text") return node.line ?? 0;
  const style = styleOf(node);
  const padTop = px(style.paddingTop) + px(style.paddingVertical) + px(style.padding);
  const padBottom = px(style.paddingBottom) + px(style.paddingVertical) + px(style.padding);
  const content =
    style.flexDirection === "row" ? Math.max(0, ...node.children.map(marginBox)) : node.children.reduce((sum, child) => sum + marginBox(child), 0);
  const declared = px(style.height) + px(style.minHeight);
  return declared > 0 ? Math.max(declared, content) : content + padTop + padBottom;
}
const marginBox = (node: Node) => {
  const style = styleOf(node);
  return heightOf(node) + px(style.marginTop) + px(style.marginVertical) + px(style.marginBottom) + px(style.margin);
};

/** Every box from a link up to the frame of the test, nearest first. */
function ancestorsOf(link: Node): Node[] {
  const chain: Node[] = [];
  const walk = (node: Node, chain: Node[]): boolean => {
    if (node === link) return true;
    for (const child of node.children) {
      if (child === link || walk(child, chain)) {
        chain.push(node);
        return true;
      }
    }
    return false;
  };
  walk(seen.root as Node, chain);
  return chain;
}

/** The link's own line, the reach its slop asks for, and each box holding it tall enough for that reach (the rule: a slop never reaches past its parent). */
function expectHoldsReach(link: Node, line: number) {
  const reach = line + 2 * linkRoom(line);
  expect(reach).toBeGreaterThanOrEqual(layout.hit);
  // the harness's own frame is not the app's, and draws nothing around the link
  const [parent, ...above] = ancestorsOf(link).filter((box) => box !== seen.root);
  expect(parent, "a link is drawn somewhere").toBeDefined();
  expect(heightOf(parent as Node), "the box holding the link").toBeGreaterThanOrEqual(reach);
  for (const box of above) expect(heightOf(box), "a box above the link").toBeGreaterThanOrEqual(layout.hit);
}

const links = () => (seen.root as Node | undefined)?.children.flatMap((node) => nodesOf(node)) ?? [];
function nodesOf(node: Node): Node[] {
  return [node, ...node.children.flatMap(nodesOf)];
}
const presses = () => links().filter((node) => node.kind === "press");
const draw = (element: ReturnType<typeof createElement>) => {
  seen.views.length = 0;
  seen.presses.length = 0;
  seen.boxes.length = 0;
  seen.root = { kind: "view", props: {}, children: [] };
  const Ctx = seen.ctx as never;
  renderToStaticMarkup(createElement(Ctx, { value: seen.root }, element) as never);
};

beforeEach(() => {
  seen.os = "web";
  seen.root = { kind: "view", props: {}, children: [] };
});

describe("a shelf's head", () => {
  it("holds the room of the taller line above and inside the row, and its gap stays 12 so nothing moves", () => {
    draw(createElement(ShelfHead, { title: "Apps", seeAll: "See all", onSeeAll: () => {} }));
    const room = Math.max(linkRoom(LINE.heading), linkRoom(16));
    const row = (seen.root as Node).children[0];
    const style = styleOf(row as Node);
    expect(px(style.paddingTop)).toBe(room);
    expect(px(style.paddingBottom) + px(style.paddingVertical)).toBe(Math.min(room, 12));
    expect(px(style.marginTop) + px(style.paddingTop)).toBe(36);
    expect(px(style.marginBottom) + Math.min(room, 12)).toBe(12);
    for (const press of presses()) expectHoldsReach(press, press === presses()[0] ? LINE.heading : 16);
  });
});

describe("More, as a description's end and as a hash block's head", () => {
  it("holds the room at the call site, whose own parent is the column", () => {
    draw(createElement(Description, { paragraphs: ["A long description. ".repeat(80)] }));
    expect(presses()).toHaveLength(1);
    expectHoldsReach(presses()[0] as Node, LINE.sub);
    // the box holding it is the call site's own, padded, not a box nested inside a line-tall one
    expect(px(styleOf(ancestorsOf(presses()[0] as Node)[0] as Node).paddingVertical)).toBeGreaterThanOrEqual(linkRoom(LINE.sub));
  });

  it("does the same at the head of a hash block", () => {
    draw(createElement(VerifiedCopy, { hashes: [{ label: "code", value: "a".repeat(64) }] as never }));
    expect(presses()).toHaveLength(1);
    expectHoldsReach(presses()[0] as Node, LINE.sub);
    expect(px(styleOf(ancestorsOf(presses()[0] as Node)[0] as Node).paddingVertical)).toBeGreaterThanOrEqual(linkRoom(LINE.sub));
  });

  it("is a plain link on its own: the room belongs to the call site that is line-tall", () => {
    draw(createElement(More, { open: false, onPress: () => {}, label: "Show all" }));
    const press = presses()[0] as Node;
    expect(press.props.hitSlop).toMatchObject({ top: linkRoom(LINE.sub) });
    expect(presses()).toHaveLength(1);
  });
});

describe("the source line", () => {
  it("holds the room in the cell it sits in, which is taller than its label and line", () => {
    const entry = { id: "weather", kind: "app", title: "Weather", subtitle: "Rain", picture: "x", source: { kind: "hub" } } as never;
    draw(createElement(InfoGrid, { entry }));
    expect(presses()).toHaveLength(1);
    expectHoldsReach(presses()[0] as Node, LINE.body + 2);
    // the room is the cell's own padding, and the grid's gap and end take back what it adds
    const cell = ancestorsOf(presses()[0] as Node)[0] as Node;
    expect(px(styleOf(cell).paddingBottom)).toBeGreaterThanOrEqual(linkRoom(LINE.body + 2));
    const grid = ancestorsOf(presses()[0] as Node)[1] as Node;
    expect(px(styleOf(grid).rowGap) + px(styleOf(cell).paddingBottom)).toBe(22);
  });
});

describe("search's Cancel", () => {
  it("holds the room around its line inside the search row", () => {
    draw(createElement(SearchBar, { query: "rain", onQuery: () => {} }));
    expect(presses()).toHaveLength(1);
    expectHoldsReach(presses()[0] as Node, LINE.body);
  });
});

describe("on the web", () => {
  it("draws a box in every link that reaches by the same numbers as its slop", () => {
    draw(createElement(ShelfHead, { title: "Apps", seeAll: "See all", onSeeAll: () => {} }));
    const reaches = seen.boxes.map((box) => -px(flat(box.style).top)).sort((a, b) => a - b);
    expect(reaches).toEqual([linkRoom(LINE.heading), linkRoom(16)].sort((a, b) => a - b));
    for (const [index, press] of presses().entries()) expect(press.props.hitSlop).toMatchObject({ top: linkRoom(index === 0 ? LINE.heading : 16) });
  });

  it("draws none on a phone, which has the real hitSlop", () => {
    seen.os = "ios";
    draw(createElement(ShelfHead, { title: "Apps", seeAll: "See all", onSeeAll: () => {} }));
    expect(seen.boxes).toHaveLength(0);
  });
});

describe("the helper", () => {
  it("gives a link the same numbers to its slop as to its web box", () => {
    for (const line of [14, 16, 20, 22, 28, 43]) expect(linkHit(line)).toMatchObject({ top: linkRoom(line), bottom: linkRoom(line) });
  });
});
