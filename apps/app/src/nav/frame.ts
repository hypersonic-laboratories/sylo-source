/**
 * The page frame: on the web beside the sidebar every tab's page sits in
 * one frame, the same width on every tab, so the title lands in the same place wherever you are and
 * nothing moves as you switch. Today's two columns live inside it.
 *
 *   const f = usePageFrame();                    // Today: usePageFrame({ split: true })
 *   <ScrollView contentContainerStyle={{ paddingHorizontal: f.gutter }}>
 *     <View style={f.frame}>                     // the frame: centred in the page, the same on every tab
 *       <View style={f.column}>                  // a reading column (≤ 640) on the frame's leading edge
 *         <TabTitle />                           // the title, its row's top at FRAME.titleTop
 *         …
 *   // or, the same two views: <PageFrame>…</PageFrame> (one view where the frame isn't shared)
 *
 * - The web beside the sidebar (≥ 600): the frame is FRAME.maxWidth wide (1096: Today's two columns),
 *   or what the page leaves inside its gutters (Your Sylo's panel beside it takes its share).
 *   Single-column pages (Feed, Ideas, Things, Library, Mepedia) keep one column of `layout.page` (768), centred in the
 *   frame on the same axis as the chat, the title row inside it. Today fills the frame with two columns while each keeps
 *   FRAME.minColumn, else it reads as one column like the rest.
 * - iOS, Android and the phone-width web (every screen that is not the desktop shell): the page is the window, one gutter (16) in from each edge on
 *   a phone, a foldable and a tablet alike. `frame` fills it, `column` adds nothing. Nothing there caps a width, so the header's
 *   buttons (the menu, the messages, the compose, a close, a gear) sit on the content's edge at any width.
 * - Computed from the window and the panels' state (Your Sylo's, the side panel's, the Activity's), never measured: a tab switch or a
 *   panel never waits a frame for a layout. The frame's own width follows the page in CSS (a
 *   max width, centred), so while the panel slides in, the frame glides with the page's edge.
 */
import { createElement, type ReactNode, use } from "react";
import { Platform, useWindowDimensions, View } from "react-native";

import { layout, type ViewStyleProp } from "@/design";
import { useDeskOpen, useDeskWidth } from "@/features/sidechats/deskSidebar";
import { useSyloPanel } from "@/features/sylo/open";
import { useSidePanelRoom } from "@/ui/side-panel/use-side-panel";

import { besideShown, CHAT_BESIDE_W, useChatBeside } from "./beside-page";
import { FRAME, type FrameGeometry, frameGeometry } from "./frame-geometry";
import { shellGeometry } from "./sylonav/layout";
import { TabContext } from "./tabs";
import { useBesideWindow } from "./website";

export { columnStart, FRAME, stageColumn } from "./frame-geometry";

export type Frame = FrameGeometry & {
  /** The frame (the outer view). */
  frame: ViewStyleProp;
  /** A page column inside it (adds nothing where the frame isn't shared, or under two columns). */
  column: ViewStyleProp;
};

/**
 * What a tab's page puts on its scroller (the list's props): on the web the page keeps the scrollbar's room at both edges whether or not it scrolls
 * (public/index.html `[data-sylo-page]`), so its column stands on the same axis on every tab and before and after its rows arrive.
 */
export const PAGE_SCROLL: object | null = Platform.OS === "web" ? { "data-sylo-page": "" } : null;
/** The same for a page that scrolls in React Native's own ScrollView, which takes its data attributes as `dataSet` (a list hands the attribute to its element as it is). */
export const PAGE_SCROLL_VIEW: object | null = Platform.OS === "web" ? { dataSet: { syloPage: "" } } : null;
/** The room that takes of the page beside the sidebar (the bar's, at both edges): the frame's arithmetic leaves it out, so what is sized from the frame fits what is drawn. */
export const PAGE_SCROLL_ROOM = Platform.OS === "web" ? FRAME.scrollbar * 2 : 0;

const NARROW = { width: "100%", maxWidth: layout.prose, alignSelf: "center" } as const;
const SHARED = { width: "100%", maxWidth: FRAME.maxWidth, alignSelf: "center" } as const;
const CENTRED = { width: "100%", maxWidth: FRAME.column, alignSelf: "center" } as const;
const FILL = { width: "100%" } as const;
const NONE = {} as const;

/** The web's sidebar shows (≥ 600), or the desktop window's: the page draws no gear (Settings lives in the sidebar). */
export function useSidebar(): boolean {
  const { width } = useWindowDimensions();
  return shellGeometry(width, false).sidebar;
}

/**
 * The room the main chat takes of this page (the website's and the desktop app's) while it stands beside it as a column of its own (./chat-beside.ts): the page's own tab says whether it
 * is one of those pages, so a tab mounted behind the one on show keeps its own answer.
 */
export function useChatBesideRoom(): number {
  const wide = useBesideWindow();
  const open = useChatBeside((s) => s.open);
  return besideShown(open, use(TabContext), wide) ? CHAT_BESIDE_W : 0;
}

/**
 * The page's width: what the shell leaves beside the sidebar, less what stands at the page's trailing edge (Your Sylo's panel beside it, a file's, a
 * task's or a fact's panel, the website's main chat as a column). Every page that lays itself out from a width reads this one, so none draws into
 * room it does not have (Mepedia's graph squeezed to a sliver beside a fact's panel).
 */
export function usePageRoom(): { main: number; sidebar: boolean } {
  const { width } = useWindowDimensions();
  const open = useSyloPanel((s) => s.open);
  const deskOpen = useDeskOpen();
  const deskW = useDeskWidth();
  const room = useSidePanelRoom();
  const chat = useChatBesideRoom();
  // Your Sylo opened from the website's chat beside a page opens in that chat's column and takes no edge of its own (app/(app)/_layout): the column alone is counted
  const shell = shellGeometry(width, open && chat === 0, deskOpen, deskW);
  return { main: Math.max(0, shell.main - room - chat), sidebar: shell.sidebar };
}

export function usePageFrame({ split = false }: { split?: boolean } = {}): Frame {
  const { width } = useWindowDimensions();
  const page = usePageRoom();
  const g = frameGeometry({
    windowW: width,
    main: Math.max(0, page.main - (page.sidebar ? PAGE_SCROLL_ROOM : 0)),
    sidebar: page.sidebar,
    split,
  });
  if (!g.shared) return { ...g, frame: FILL, column: NONE };
  return { ...g, frame: SHARED, column: g.twoColumns ? FILL : g.columnMax === FRAME.column ? CENTRED : NARROW };
}

/**
 * A page's column for a screen that draws its own scroll and header (a Mepedia page, its history, an import): `layout.page` centred beside
 * the sidebar in a window of FRAME.wideAt or more, the old centred `layout.prose` beside it in a narrower one, and the whole width (inside the
 * gutters the scroll content pads by) anywhere else.
 */
export function usePageColumn(): ViewStyleProp {
  const f = usePageFrame();
  if (!f.shared) return FILL;
  return f.columnMax === FRAME.column ? CENTRED : NARROW;
}

/**
 * The frame as views: on the web beside the sidebar, the frame and its column (two views); elsewhere
 * the one centred column, exactly as pages drew it before. `style` lands on the innermost view.
 */
export function PageFrame({ split = false, style, children }: { split?: boolean; style?: ViewStyleProp; children: ReactNode }) {
  const f = usePageFrame({ split });
  if (!f.shared) return createElement(View, { style: [f.frame, style] }, children);
  return createElement(View, { style: f.frame }, createElement(View, { style: [f.column, style] }, children));
}
