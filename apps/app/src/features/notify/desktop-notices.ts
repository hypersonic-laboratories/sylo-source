/**
 * What the desktop window tells the system to notify about: your Sylo's messages and its approval cards that arrive on this window's connection
 * while the person isn't looking at it. Your Sylo notifies the phones only while no client connection of the person's is open (backend API
 * spec, rule 111), and the window keeps its connection while it shows behind other windows, so this is how such a message is heard at all.
 *
 *   const watch = new NoticeWatch();
 *   watch.take(snapshot)        // [] until this connection's sync is over; then what is new since: messages written whole, cards opened
 *   burstNotice(pending, name)  // one notification for what came within a burst: the strongest kind (a card, then a message), its newest words
 *
 * What a connection's sync brings (the messages kept while away, or before this launch) is never news: each sync sets where news starts. A
 * message is told once it is written whole (not while it streams), and once. A sign-in card that waits on the person (SigninWatch) is the one thing that is news
 * even when the sync brought it, and a click on it opens the chat its task runs in, as the phone's push does. The words go to the app as they are: the app shows them only
 * while the previews setting is on, and the fixed words otherwise (apps/desktop/src-tauri/src/notify). Nothing is logged here.
 */

import { t } from "@lingui/core/macro";
import { PROGRESS_ID_PREFIX } from "@sylo/protocol/client/frames";
import type { ApprovalView, ChatSnapshot } from "../../core/chat/store";
import { syloKey } from "../../core/chat/thread";
import type { DesktopNotice, NoticeKind } from "../../core/desktop/hands-commands";
import type { SigninCard } from "../../core/vault/signin-core";
import { plainText } from "../chat/reply";

/** How long the window waits for the rest of a burst before it asks once, as your Sylo does for the phones (rule 111). */
export const BURST_MS = 2000;

/** A side chat's id as the app takes one; anything else is told as the main chat's. */
const CHAT = /^[A-Za-z0-9_-]{1,64}$/;

/** One thing to tell, before a burst becomes one notification. */
export interface Pending {
  readonly kind: NoticeKind;
  readonly text: string;
  readonly chat: string;
  /** For a sign-in card: its card id (one card per attempt, whatever its requests), so a burst can drop it once the card is answered (by anyone) before the burst ends. */
  readonly signin?: string;
}

export type WatchedSnapshot = Pick<ChatSnapshot, "items" | "approvals" | "isSynced">;

function chatOf(thread: string | undefined): string {
  return thread !== undefined && CHAT.test(thread) ? thread : "main";
}

// A card the person revised opens again under a new id, as the same card (client protocol, rule 748): it isn't news.
function cardOf(approval: ApprovalView): string {
  return approval.root ?? approval.cardId;
}

const asksTo = (what: string): string => t`Asks to ${what}`;

function cardText(approval: ApprovalView): string {
  return approval.words === undefined ? "" : asksTo(approval.words.ask);
}

const signInTo = (site: string): string => t`Sign in to ${site}?`;

/** Where news starts on this connection, and what has been told since. */
export class NoticeWatch {
  /** The highest place in the transcript the sync brought; undefined while the connection's sync isn't over. */
  #since: number | undefined;
  readonly #told = new Set<number>();
  #cards = new Set<string>();

  /** What `snapshot` brings that wasn't there before, oldest first. */
  take(snapshot: WatchedSnapshot): Pending[] {
    if (!snapshot.isSynced) {
      this.#since = undefined;
      return [];
    }
    if (this.#since === undefined) {
      // The sync is over: everything it brought is what the person had, not news.
      this.#since = Math.max(0, ...snapshot.items.flatMap((item) => (item.kind === "gap" || item.seq === undefined ? [] : [item.seq])));
      this.#told.clear();
      this.#cards = new Set(snapshot.approvals.map(cardOf));
      return [];
    }
    const fresh: Pending[] = [];
    for (const item of snapshot.items) {
      // Your Sylo's messages alone, each once it is written whole.
      if (item.kind !== "sylo" || item.isStreaming || item.seq === undefined || item.seq <= this.#since || this.#told.has(item.seq)) {
        continue;
      }
      // A task's progress line is no chat row and never a system notification.
      if (item.key.startsWith(syloKey(PROGRESS_ID_PREFIX))) {
        continue;
      }
      this.#told.add(item.seq);
      fresh.push({ kind: "message", text: plainText(item.text), chat: chatOf(item.thread) });
    }
    for (const approval of snapshot.approvals) {
      if (!this.#cards.has(cardOf(approval))) {
        this.#cards.add(cardOf(approval));
        fresh.push({ kind: "card", text: cardText(approval), chat: chatOf(approval.thread) });
      }
    }
    return fresh;
  }
}

/** The part of a sign-in card the window reads: its card, where it stands and its site. Never a login, a username or a title from the Vault. */
export type WatchedSignin = Pick<SigninCard, "cardId" | "runId" | "phase" | "site">;

/**
 * A sign-in card that waits on the person on this device: open, and not answered by this device by itself (one answered by itself is `sent`, `filling`
 * and so on, and is told after on its task). Unlike a message, one open at the first sync of a launch is news too: the app may have just been woken
 * hidden to hold it, and its task waits on the person. Each card is told once per launch: a newer request of the same attempt replaces the card's request in place and is not another push (one push per need).
 */
export class SigninWatch {
  readonly #told = new Set<string>();

  /** `threadOf` is the side chat the card's task runs in (the chat's own record of its runs, as the phone's push reads it), none for the main chat or a run not known. */
  take(cards: readonly WatchedSignin[], threadOf: (runId: string) => string | undefined = () => undefined): Pending[] {
    const fresh: Pending[] = [];
    for (const card of cards) {
      if (card.phase !== "open" || this.#told.has(card.cardId)) {
        continue;
      }
      this.#told.add(card.cardId);
      fresh.push({ kind: "card", text: signInTo(card.site), chat: chatOf(threadOf(card.runId)), signin: card.cardId });
    }
    return fresh;
  }
}

/**
 * The link a click on a desktop notice opens, read by the same route a phone's tap takes (core/notifications/notice-link.ts, SessionBridge `useTapRouting`).
 * A sign-in card's notice names its chat only in the system's grouping, and the native click returns the kind alone, so a card click is the nameless card
 * tap: the phone's route lands it on the chat that holds the newest open sign-in, and on its card, once this window has it (features/chat/open-message-host.ts).
 * Any other kind opens the conversation as before.
 */
export function desktopClickLink(kind: string | undefined): string | undefined {
  return kind === "card" ? "notice?k=card" : undefined;
}

const STRENGTH: Readonly<Record<NoticeKind, number>> = { card: 2, task: 1, message: 0 };

/** One notification for a burst: of its strongest kind, with that kind's newest words, titled with your Sylo's name. */
export function burstNotice(pending: readonly Pending[], name: string | undefined): DesktopNotice | undefined {
  let chosen: Pending | undefined;
  for (const one of pending) {
    if (chosen === undefined || STRENGTH[one.kind] >= STRENGTH[chosen.kind]) {
      chosen = one;
    }
  }
  return chosen === undefined ? undefined : { kind: chosen.kind, title: name ?? "", body: chosen.text, chat: chosen.chat };
}
