/**
 * The main chat beside a page, in a wide web window: the website's and the desktop app's (nav/ChatBesideToggle.web.tsx draws the website's button and the fold;
 * on the Mac window the title row's ▯ asks for it, nav/PageSteps.web.tsx; nav/TabScreens.tsx draws the two columns). On Tasks, Feed, Ideas, Mepedia and Drive the sidebar folds away as the page comes up, and the page's ▯ shows the main chat as a column of its own at the page's
 * start, the page beside it; Your Sylo, opened from that chat, opens in the same column (features/sylo/SyloPanel.web.tsx).
 *
 *   ┌────┬───────────────┬──────────────────────────────┐
 *   │rail│ ☰        (◉)  │ ▯   Ideas                    │
 *   │    │ the main chat │     the page                 │
 *   └────┴───────────────┴──────────────────────────────┘
 *
 * The sidebar comes back as the person leaves those pages if it was open when they came (the fold is the page's, never the person's saved choice).
 */
import { SIDE_PANEL } from "@/ui/side-panel/geometry";

import { useShell } from "./accessory/store";
import { besideShown, CHAT_BESIDE_W, useChatBeside } from "./beside-page";
import { desk, deskStart } from "./sylonav/desk";
import { useBesideWindow } from "./website";

/** The page between the chat column and a side panel at the window's right keeps at least this, or a detail opened from the chat comes up over the page instead. */
const PAGE_KEEPS = 720;

/**
 * Whether Background tasks, opened from the chat beside a page, comes up over the page (features/background/TasksFlyout.web.tsx) as the chats do, rather than as
 * a third panel at the window's right: so while that panel would crush the page between the two. A full-screen or very wide window keeps the side panel.
 */
export function tasksFlyout(windowW: number): boolean {
  return windowW - desk.rail - CHAT_BESIDE_W - SIDE_PANEL.initial < PAGE_KEEPS;
}

/** The width of what comes up over the page beside the chat column (the chats, Background tasks): one width, so flipping between them never jumps. */
export const OVER_PAGE_W = 360;

export { besidePage, besideShown, CHAT_BESIDE_W, useChatBeside } from "./beside-page";

/** The row the page's ▯ stands in (12 above it, 44 across): the page beside the chat starts under it. */
export const BESIDE_ROW = 56;

export function toggleChatBeside(): void {
  useChatBeside.setState((s) => ({ open: !s.open }));
}

export function closeChatBeside(): void {
  useChatBeside.setState({ open: false });
}

/** Whether the two columns are on show (./beside-page.ts `besideShown`), read from the window, the person's ask and the app on show. */
export function useBesideShown(): boolean {
  const wide = useBesideWindow();
  const open = useChatBeside((s) => s.open);
  const tab = useShell((s) => s.tab);
  return besideShown(open, tab, wide);
}

/** The same, read once (for a press, not a render): the sidebar's toggle opens the chats over the page while the chat stands beside it. */
export function besideNow(): boolean {
  const wide = typeof window !== "undefined" && deskStart(window.innerWidth, true) !== null;
  return besideShown(useChatBeside.getState().open, useShell.getState().tab, wide);
}
