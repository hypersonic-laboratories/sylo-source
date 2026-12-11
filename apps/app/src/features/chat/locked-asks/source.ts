/**
 * Where the Locked cards come from: the live chat's Files events (`ChatStore.onFiles`), kept for the whole session, not only while the chat screen is up, so a request
 * that arrives while the person is in the Library is waiting on its card when they come back. A dev state can stand a pretend chat in the live one's place; a real
 * chat always wins, so nothing pretend shows beside a signed-in session.
 */
import { useEffect, useSyncExternalStore } from "react";

import type { ChatStore } from "@/core/chat/store";
import { liveChat, subscribeLive } from "../live-chat";
import { LockedAskShelf } from "./shelf";

export type LockedAsksChat = Pick<ChatStore, "onFiles">;

const shelf = new LockedAskShelf();
let standIn: LockedAsksChat | undefined;
let wired: LockedAsksChat | undefined;
/** Whose chat is wired: a link made again for the same person keeps the cards, anyone else's starts empty. */
let wiredFor: string | undefined;
let unwire: (() => void) | undefined;
let version = 0;
const listeners = new Set<() => void>();

export const lockedAskShelf = (): LockedAskShelf => shelf;

/** The dock changed the shelf (an answer, a draw that ended a card): everyone reading it draws again. */
export function lockedAsksChanged(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function wire(): void {
  const live = liveChat();
  const chat: LockedAsksChat | undefined = live?.chat ?? standIn;
  if (chat === wired) return;
  unwire?.();
  // signed out, or someone else's chat: nothing of the last person's stays. The same person's link made again keeps its cards as they were: a
  // card being answered, or showing how it ended, never steps back or vanishes because the link did
  const who = live?.account;
  if (chat === undefined || who === undefined || who !== wiredFor) shelf.clear();
  wiredFor = who;
  wired = chat;
  unwire = chat?.onFiles((event) => {
    const heard =
      event.kind === "lock_open_request" || event.kind === "lock_put_request" || event.kind === "file_gone" || event.kind === "folder_gone" ? event : undefined;
    if (heard !== undefined && shelf.heard(heard, Date.now())) lockedAsksChanged();
  });
  lockedAsksChanged();
}

subscribeLive(wire);
wire();

/** Dev: the pretend chat a dev state put up (undefined takes it down). */
export function setStandInLockedAsksChat(chat: LockedAsksChat | undefined): void {
  standIn = chat;
  wire();
}

/** Subscribes to the shelf; the number changes whenever it does. */
export function useLockedAsksVersion(): number {
  // wired at load and at every link; the effect covers a chat that linked before this module was read
  useEffect(wire, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
    () => version,
  );
}
