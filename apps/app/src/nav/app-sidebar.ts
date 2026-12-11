/**
 * What an app puts in the app's own sidebar while it is open: its own section in place of the side chats, and what the new button there starts. Remote
 * lists its sessions this way. An app provides it from the module of its screen (`provideSidebar`, at load, so it is there before the screen's first frame) and the sidebar reads it by the page app on show
 * (`useAppSidebar`), so the sidebar never imports an app's folder (apps spec rule 3: the core never imports an app's folder).
 */
import type { ComponentType } from "react";
import { create } from "zustand";

import { appById } from "@/apps/registry";

import type { AppId } from "./tabs";

/**
 * Whether the tab on show keeps its own list in the sidebar (the registry row says `ownSidebar`), provided yet or not. Until the slot is there, the sidebar for
 * such a tab draws a quiet empty section, never the apps list and the side chats it is about to replace (a cold start straight into the tab drew them for a
 * few frames). Mepedia is placed in the sidebar too (apps/registry) but has no list of its own, so the registry's place alone does not say it.
 */
export function keepsOwnSidebar(id: string | null | undefined): boolean {
  return id !== null && id !== undefined && appById(id)?.ownSidebar === true;
}

export interface AppSidebar {
  /** The section drawn in place of the side chats. */
  readonly Section: ComponentType;
  /** The app lists its own things in the sidebar: the apps list and its manage icon are not drawn while it is on show (Remote's sessions are the whole list). */
  readonly ownList?: true;
  /** A layer over the list that an app keeps in front of the person while the sidebar is open (Remote's Undo for a session put away): the phone's sidebar sits under the app's card, so a note drawn in the app is out of sight then. `foot` is the footer's measured height (pt). */
  readonly Over?: ComponentType<{ readonly foot: number }>;
  /** The footer's gear opens this app's own settings in place of the app's (Remote settings; the app's settings are one row away in them). Absent: the app's Settings. */
  readonly settings?: { readonly label: string; readonly run: () => void };
  /**
   * The sidebar's Search field opens this app's own search in place of the app's one search (Remote's sessions and their messages), drawn over the app
   * by the same host (features/search/SearchHost) and made of the same frame (features/search/SearchFrame), so it looks and behaves as the app's one does.
   */
  readonly search?: { readonly Screen: ComponentType<{ readonly onClose: () => void }>; readonly hint: string };
  /** The app's own new thing: a button at the sidebar's foot where the chats' New side chat is, or a + beside the app's name where it has `title`. */
  readonly add: { readonly label: string; readonly hint: string; readonly run: () => void };
  /**
   * The app's own name at the sidebar's top in place of your Sylo's ("Sylo Code"), with `add` as a + beside that name and no main chat's row under it; the foot then
   * keeps Search and Settings alone. Absent: your Sylo's name, the main chat's row, and `add` at the foot.
   */
  readonly title?: string;
}

const useSlots = create<{ readonly slots: Readonly<Record<string, AppSidebar | undefined>> }>(() => ({ slots: {} }));

/** An app's sidebar, for as long as the caller keeps it; the returned function takes it away. */
export function provideSidebar(id: string, slot: AppSidebar): () => void {
  useSlots.setState((s) => ({ slots: { ...s.slots, [id]: slot } }));
  return () => useSlots.setState((s) => (s.slots[id] === slot ? { slots: { ...s.slots, [id]: undefined } } : s));
}

/** The sidebar of the app on show (null: none, the chats' own). */
export function useAppSidebar(id: string | null): AppSidebar | undefined {
  return useSlots((s) => (id === null ? undefined : s.slots[id]));
}

/**
 * The tabs where a rightward swipe opens the sidebar (the phone's drawer pan and the web's touch swipe both ask here): the main chat, and an app that lists
 * its own things there (Remote, whose sessions the sidebar lists). A swipe that starts on a message bubble stays that bubble's reply (features/sidechats/swipe-arbitration.ts).
 */
export function swipesSidebar(tab: AppId | null | undefined): boolean {
  return tab === "chat" || keepsOwnSidebar(tab);
}
