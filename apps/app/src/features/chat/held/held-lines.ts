/**
 * The held lines of a chat: an action your Sylo is about to take under a pre-approval, then how it ended (./HeldDock.tsx). Kept here, one store per chat
 * for the app's life, not in the dock: the chat's `onHeld` tells each change once and never again, so a dock drawn again (Chat's screen mounted afresh,
 * the conversation going empty and back) would lose a hold's Cancel until its next change. Here it hears every change while the chat lives.
 *
 *   const lines = useHeldLines(chat);        // the newest few, oldest first
 *
 * - The chat tells the holds it heard before this store listened (Chat's screen first drawn after a hold began or ended), and each sync tells
 *   again those of the last 24 hours (client protocol, rule 806).
 * - An ended line stays a while (12 s once sent, 6 s otherwise), then goes; its ending is kept in the conversation (../asks/kept.ts) and drawn there
 *   the moment the line goes. A line told again as it stands (a sync, or its words read once the device's signer answered) takes what changed
 *   in its place, said to no one, and an ended one stays its time from then. An ending heard again once its line went, or heard first long
 *   after it was due (`PAST_MS`, a holding one too), changes nothing: no line, no receipt, said to no one.
 * - Screen readers hear a hold arrive and how it ended, not each second, from the first time Chat drew the chat's dock on, for the chat's life.
 */
import { useSyncExternalStore } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import type { HeldView } from "@/core/chat/store";
import { announce } from "@/design";
import { hasKept, keepReceipt, liveReceipt, newestRow } from "../asks/kept";
import { heldSaid, heldWords, SHOWN_MS } from "./words";

/** The newest lines that stand at once. */
export const MOST = 3;

/**
 * How long after it was due a hold heard ended, with no line standing for it, still shows how it ended: past that it is old news. A send may stay
 * holding up to 2 minutes past `until` while it is carried out (the edge's `CARRY_OUT_MS`, apps/edge/src/approvals.ts), then a minute more.
 */
export const PAST_MS = 3 * 60_000;

/** A pretend chat in a dev state may hear no holds. */
export type HeldChat = { onHeld?: (listener: (held: HeldView) => void) => () => void; cancelHeld?: (heldId: string) => void };

/** The id its ending is kept under (../asks/kept.ts). */
export const keptId = (heldId: string) => `held:${heldId}`;

/** How a hold ended, as a receipt's mark: sent is done; cancelled or stopped, nothing happened. */
export const endMark = (held: HeldView): "done" | "neutral" => (held.state === "sent" ? "done" : "neutral");

const NONE: readonly HeldView[] = [];

class HeldLines {
  lines: readonly HeldView[] = NONE;
  readonly #chat: HeldChat;
  #hearing = false;
  readonly #listeners = new Set<() => void>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(chat: HeldChat) {
    this.#chat = chat;
  }

  // the chat is heard from the first subscriber on (an effect, never a render: a chat that tells its current hold at once sets state as it does), and
  // for the chat's life after that
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (!this.#hearing) {
      this.#hearing = true;
      this.#chat.onHeld?.((held) => this.#heard(held));
    }
    return () => this.#listeners.delete(listener);
  };

  #set(lines: readonly HeldView[]): void {
    this.lines = lines;
    for (const listener of [...this.#listeners]) listener();
  }

  #heard(held: HeldView): void {
    const standing = this.lines.find((line) => line.heldId === held.heldId);
    // an ending told again by a sync once its line went (its receipt is in the conversation already), or anything heard first long after it was
    // due: no hold stays holding that long, so a holding one is a view from before the connection went, which the next sync puts right
    if (standing === undefined && (held.until < Date.now() - PAST_MS || (held.state !== "holding" && hasKept(keptId(held.heldId))))) return;
    // told again as it stands: the line takes what changed (a fresh countdown, its words read at last) in its place, and is not said again
    const again = standing !== undefined && standing.state === held.state && standing.outcome === held.outcome;
    this.#set(
      again
        ? this.lines.map((line) => (line.heldId === held.heldId ? held : line))
        : [...this.lines.filter((line) => line.heldId !== held.heldId), held].slice(-MOST),
    );
    const earlier = this.#timers.get(held.heldId);
    if (earlier) clearTimeout(earlier);
    if (held.state !== "holding") {
      // how it ended stays in the conversation, under the row it stood under; this line shows it until it goes
      liveReceipt(keptId(held.heldId), true);
      keepReceipt(keptId(held.heldId), newestRow(), endMark(held), heldWords(held, Date.now()));
      this.#timers.set(
        held.heldId,
        setTimeout(() => this.#drop(held.heldId), held.state === "sent" ? SHOWN_MS.sent : SHOWN_MS.ended),
      );
    }
    if (again) return;
    const words = `${heldSaid(held, Date.now())}.`;
    if (Platform.OS === "android") AccessibilityInfo.announceForAccessibility(words);
    else if (Platform.OS !== "web") announce(words);
  }

  #drop(heldId: string): void {
    this.#timers.delete(heldId);
    // its kept copy takes its place in the conversation in the same draw
    liveReceipt(keptId(heldId), false);
    this.#set(this.lines.filter((line) => line.heldId !== heldId));
  }
}

const stores = new WeakMap<object, HeldLines>();

/** The one store of a chat's held lines, made the first time it is asked for. */
export function heldLines(chat: HeldChat): HeldLines {
  let store = stores.get(chat);
  if (store === undefined) {
    store = new HeldLines(chat);
    stores.set(chat, store);
  }
  return store;
}

const nothing = () => () => {};

/** A chat's held lines, newest few, as they change; none without a chat that hears holds. */
export function useHeldLines(chat: HeldChat | undefined): readonly HeldView[] {
  const store = chat !== undefined && typeof chat.onHeld === "function" ? heldLines(chat) : undefined;
  return useSyncExternalStore(
    store?.subscribe ?? nothing,
    () => store?.lines ?? NONE,
    () => store?.lines ?? NONE,
  );
}
