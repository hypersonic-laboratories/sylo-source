/**
 * The chats with people in the desktop app's window: the list and one chat (a person's or a group's) open inside Chat, in the main column beside the
 * sidebar (app/(app)/chat/people), never as a page over the whole window, so the rail, the sidebar with its People, the title row's Back and Forward, and
 * Your Sylo's panel stay where they are. A browser's web shell stands them there too (./browser-shell.ts), with its own sidebar and no title row. A phone
 * keeps them over the app (app/chats). The same screens draw all three; only where they stand differs.
 *
 *   export default overTheApp("person", PersonChatScreen);   // app/chats/[id]: itself on a phone; in the window, the same chat in Chat's main column
 *   export default inChat("person", PersonChatScreen);       // app/(app)/chat/people/[id]: itself in the window; on a phone, the same chat over the app
 *
 * What the main column shows is said here too (`usePane`), so the sidebar lights the chat that is open and not your Sylo's main chat under it.
 */
import { type Href, Redirect, router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { type ComponentType, createElement, Fragment, type RefObject, useCallback, useEffect, useRef } from "react";
import { create } from "zustand";

import { DESKTOP } from "@/nav/desktop";
import { FINE_POINTER } from "@/ui/pointer";
import type { TextInputInstance } from "@/ui/rn-refs";
import { BROWSER_SHELL } from "./browser-shell";

/** The web shell, the desktop window's or a browser's: the chats stand in Chat's main column. A phone's stand over the app. */
const IN_PANE = DESKTOP || BROWSER_SHELL;

/** The pages that stand in the main column: the list, a chat with a person, a group's chat. */
export type PanePage = "list" | "person" | "group";

/** Where those pages are: over the app on a phone, inside Chat in the desktop window (./chat-address.ts `CHATS_PATH` is the one for this build). */
const OVER_THE_APP = "/chats";
const IN_CHAT = "/chat/people";

/** A page's address under one of the two. */
export function paneAddress(base: typeof OVER_THE_APP | typeof IN_CHAT, page: PanePage, id: string): Href {
  if (page === "list") return base as Href;
  const ref = encodeURIComponent(id);
  return (page === "person" ? `${base}/${ref}` : `${base}/groups/${ref}`) as Href;
}

/** What the main column shows of the chats with people: none while it shows anything else (your Sylo's chat, another tab). */
export const usePane = create<{ readonly shown: { readonly page: PanePage; readonly id: string } | null }>(() => ({ shown: null }));

/** The open chat with a person or a group the sidebar lights, by its address's last part; undefined while none is open. */
export function usePaneChat(page: "person" | "group"): string | undefined {
  return usePane((s) => (s.shown?.page === page ? s.shown.id : undefined));
}

/**
 * A route over the app (app/chats): its screen on a phone. In the desktop window the same page opens in Chat's main column instead: the route goes back
 * to the app under it (a deep link, a reload, an old address) and the page opens there, so no second copy of the app is made.
 */
export function overTheApp(page: PanePage, Screen: ComponentType): ComponentType {
  if (!IN_PANE) return Screen;
  return function ToChat() {
    const { id = "" } = useLocalSearchParams<{ id?: string }>();
    useEffect(() => {
      router.dismissTo(paneAddress(IN_CHAT, page, id));
    }, [id]);
    return null;
  };
}

/** A route in Chat (app/(app)/chat/people): its screen in the desktop window, which says what the main column shows; on a phone the same page over the app. */
export function inChat(page: PanePage, Screen: ComponentType): ComponentType {
  return function InChat(props: object) {
    const { id = "" } = useLocalSearchParams<{ id?: string }>();
    if (!IN_PANE) return createElement(Redirect, { href: paneAddress(OVER_THE_APP, page, id) });
    // no words of its own: elements made in code, so nothing here is a sentence Lingui would need to see
    return createElement(Fragment, null, createElement(Shows, { page, id }), createElement(Screen, props));
  };
}

/** While its page is the one in front, the main column says it shows it; once another is (your Sylo's chat, another tab), it says so no longer. */
function Shows({ page, id }: { page: PanePage; id: string }) {
  useFocusEffect(
    useCallback(() => {
      const shown = { page, id };
      usePane.setState({ shown });
      return () => usePane.setState((s) => (s.shown === shown ? { shown: null } : s));
    }, [page, id]),
  );
  return null;
}

/** Whether the typing is in a field other than the chat's own box (the sidebar's search, a field over the page): an editable element that isn't it. */
export function isTypingElsewhere(active: unknown, box: unknown): boolean {
  if (typeof active !== "object" || active === null || active === box) return false;
  const tag = Reflect.get(active, "tagName");
  if (tag === "INPUT" || tag === "TEXTAREA") return Reflect.get(active, "readOnly") !== true && Reflect.get(active, "disabled") !== true;
  return Reflect.get(active, "isContentEditable") === true;
}

/**
 * The desktop window: a chat opened in the main column puts the typing in its box, as a Mac's own chats do, so a person who picked it in the sidebar
 * writes at once. Offered once, on the first frame after the page comes to the front, and settled there whatever it found: a box that can't be written
 * to then (a group still being checked, a chat that is shut) never takes the typing when it can later, from wherever the person put it meanwhile. Not
 * where the typing already is in another field, and never on a phone or a touch screen, where it would raise a keyboard nobody asked for.
 */
export function useDeskFocus(field: RefObject<TextInputInstance | null>, mayWrite: boolean, focused: boolean): void {
  // read on that frame, not followed: a change of it later is no opening
  const may = useRef(mayWrite);
  useEffect(() => {
    may.current = mayWrite;
  }, [mayWrite]);
  useEffect(() => {
    if (!IN_PANE || !FINE_POINTER || !focused) return;
    // a frame on: the page that came in is laid out and shown first, so the field it focuses is the one on screen
    const frame = requestAnimationFrame(() => {
      const box = field.current;
      if (box === null || !may.current) return;
      if (isTypingElsewhere(typeof document === "undefined" ? null : document.activeElement, box)) return;
      box.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [field, focused]);
}

/**
 * Opens a chat with a person from the sidebar. In the desktop window, from a chat already open in the main column, the new one takes its place rather
 * than going on top of it, so moving between chats doesn't pile up screens each holding a chat open; from anywhere else it goes on top, as on a phone.
 */
export function goToChat(href: Href): void {
  const shown = usePane.getState().shown;
  if (IN_PANE && shown !== null && shown.page !== "list") router.replace(href);
  else router.navigate(href);
}
