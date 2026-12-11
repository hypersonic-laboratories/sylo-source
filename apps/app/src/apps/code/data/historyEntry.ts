// Browser history for what the thread does inside one screen: a session switch and an opened file or folder are state changes, and the address follows them
// (./sessions.ts). The router keeps one entry per screen it mounts, and it reads Back to an entry it did not make as a link it has to rebuild the whole screen
// from, which it does from the start (the page is then the main chat). So the entries made here are walked here: a Back or Forward between two addresses of
// one Code screen never reaches the router.
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { takePops } from "@/nav/history-take";
import { WALKED } from "@/nav/history-walked";

const onWeb = (): boolean => Platform.OS === "web" && typeof window !== "undefined";

let counter = 0;
const freshId = (): string => `remote-${Date.now().toString(36)}-${++counter}`;

/** Code's own addresses that name no session. */
const PLAIN = new Set(["new", "settings"]);

/** The session an address names (`/code/<id>` or `/code?id=<id>`), undefined for any other page. */
export function sessionOfAddress(pathname: string, search: string): string | undefined {
  const parts = pathname.split("/").filter((p) => p !== "");
  if (parts[0] !== "code") return undefined;
  if (parts.length === 1) return new URLSearchParams(search).get("id") ?? undefined;
  const id = parts[1];
  return parts.length === 2 && id !== undefined && !PLAIN.has(id) ? decodeURIComponent(id) : undefined;
}

/** The address of `key`, in the shape of the one the page is on now. */
export function addressOf(key: string, pathname: string): string {
  return pathname.split("/").filter((p) => p !== "").length > 1 ? `/code/${encodeURIComponent(key)}` : `/code?id=${encodeURIComponent(key)}`;
}

/** The session the browser's current entry names, as far as this module has seen it move. */
let at: string | undefined;
export function noteEntry(key: string | undefined): void {
  at = key;
}

/** Closers of what is on show inside the session (Files, a file), the last one opened first. */
const closers: { close: () => void }[] = [];

/**
 * An entry of this page's own on top of the one the person is on, at `key`'s address (or the same one with no key): the router's next write (a `setParams`)
 * replaces it with the new address, and the entry before it stays as it was.
 */
export function pushEntry(key?: string): string | undefined {
  if (!onWeb()) return undefined;
  const id = freshId();
  const href = key === undefined ? window.location.href : addressOf(key, window.location.pathname);
  window.history.pushState({ id }, "", href);
  if (key !== undefined) at = key;
  return id;
}

/**
 * Takes Back and Forward between the addresses of one session each, and Back out of what a session shows, for as long as `show` is the open session's: the router
 * is not told. A move to any other page is the router's, as it was.
 */
export function walkHistory(show: (key: string) => void): () => void {
  if (!onWeb()) return () => undefined;
  const onPop = (event: PopStateEvent) => {
    const key = sessionOfAddress(window.location.pathname, window.location.search);
    if (key === undefined) {
      at = undefined;
      return;
    }
    const from = at;
    if (from === undefined) {
      at = key;
      return;
    }
    event.stopImmediatePropagation();
    // the header's Back and Forward read the history again on a popstate they no longer get (nav/history-steps.web.ts)
    window.dispatchEvent(new Event(WALKED));
    at = key;
    if (key !== from) {
      show(key);
      return;
    }
    const top = closers.pop();
    // an entry a panel held, closed since by the app: it shows what the one before showed, so Back goes on past it
    if (top === undefined) window.history.back();
    else top.close();
  };
  return takePops(onPop);
}

/** While `open`, Back closes it (an entry of its own is held). Closed by the app, the entry stays: Back then goes on past it (`walkHistory`). */
export function useBackEntry(open: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open || !onWeb()) return;
    pushEntry();
    const mine = { close: () => closeRef.current() };
    closers.push(mine);
    return () => {
      const i = closers.indexOf(mine);
      if (i >= 0) closers.splice(i, 1);
    };
  }, [open]);
}
