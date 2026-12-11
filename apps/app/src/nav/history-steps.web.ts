/**
 * Whether the window's history has a page to go back to and one to go forward to, for Back and Forward in a page's header (./PageSteps.web.tsx). The browser's own
 * history is the app's (nav/back.ts): a step here is the browser's Back or Forward, which the router follows, so the buttons and the browser's never disagree.
 *
 * Where the browser has the Navigation API (Chromium, and WebKit from Safari 26.2: the desktop window on macOS, Windows and Linux alike) it says both, for the
 * app's own entries alone, so Back never leaves the app for the page before it. Without it, Back stands while the tab has more than one entry and Forward
 * always does (a Forward with nothing ahead does nothing).
 */
import { useSyncExternalStore } from "react";
import { WALKED } from "./history-walked";

type Navigation = {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  addEventListener(type: "currententrychange", listener: () => void): void;
  removeEventListener(type: "currententrychange", listener: () => void): void;
};

const navigation = (): Navigation | undefined => {
  const n = (globalThis as { navigation?: Partial<Navigation> }).navigation;
  return n !== undefined && typeof n.canGoBack === "boolean" && typeof n.addEventListener === "function" ? (n as Navigation) : undefined;
};

function subscribe(listener: () => void): () => void {
  const n = navigation();
  if (n !== undefined) {
    n.addEventListener("currententrychange", listener);
    return () => n.removeEventListener("currententrychange", listener);
  }
  window.addEventListener("popstate", listener);
  window.addEventListener(WALKED, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(WALKED, listener);
  };
}

/** "back|forward" as two flags, a string so the snapshot is compared by value. */
function snapshot(): string {
  const n = navigation();
  const back = n !== undefined ? n.canGoBack : window.history.length > 1;
  const forward = n !== undefined ? n.canGoForward : true;
  return `${back ? 1 : 0}${forward ? 1 : 0}`;
}

export function useHistorySteps(): { readonly back: boolean; readonly forward: boolean } {
  const now = useSyncExternalStore(subscribe, snapshot, () => "00");
  return { back: now[0] === "1", forward: now[1] === "1" };
}

export function stepBack(): void {
  window.history.back();
}

export function stepForward(): void {
  window.history.forward();
}
