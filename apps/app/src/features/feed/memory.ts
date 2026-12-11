/**
 * What the Feed keeps in memory between screens, and nothing else of it is kept anywhere (nothing is written to the device): the last edition
 * drawn, shown to its own chat alone (./edition.ts), and what was asked of which chat (`openAsker`). Both hold a chat, so both go at Log out.
 */

import type { FeedView } from "@sylo/protocol/client/feed-held";
import type { ChatStore } from "@/core/chat/store";
import { newId } from "../../core/platform/random";
import { type Kept, type OpenAnswer, OpenAsker } from "./edition";

/** The chat's op for an update, as far as this module needs it (`ChatStore` has it). */
type Asks = { refreshFeed(opId: string, trigger: "open" | "pull"): void };

export const memory: {
  /** The last edition drawn. */
  kept: Kept | undefined;
  /** The op id of the open update last asked, to know if it went nowhere (the connection dropped before it left), and how its answer was taken. */
  openOp: string | undefined;
  heard: { readonly opId: string; readonly kind: "answered" | "unsent" } | undefined;
  /** Asks the silent `open` update when the held edition is due one (./edition.ts `openDue`). */
  readonly openAsker: OpenAsker<Asks>;
} = {
  kept: undefined,
  openOp: undefined,
  heard: undefined,
  openAsker: new OpenAsker<Asks>((chat) => {
    memory.openOp = newId();
    chat.refreshFeed(memory.openOp, "open");
  }),
};

/** The result of an op as the open update needs it (`feed_result` of the client protocol). */
export type OpenResult = OpenAnswer & { readonly opId: string; readonly outcome: string };

/**
 * What the edge answered the open update last asked: an ask that went nowhere (`offline`) may be asked again, any other answer sets when the next may
 * go (`OpenAsker.answered`). The Feed tab and the app's front door both hear the answer and both call this: the first one takes it, the other is told
 * what it was, so neither hides it from the other. Undefined for any other op.
 */
export function heardOpen(chat: Asks, account: unknown, event: OpenResult, now: number): "answered" | "unsent" | undefined {
  if (event.opId !== memory.openOp) return undefined;
  if (memory.heard?.opId !== event.opId) {
    if (event.outcome === "offline") memory.openAsker.unsent(chat, account);
    else memory.openAsker.answered(account, event, now);
    memory.heard = { opId: event.opId, kind: event.outcome === "offline" ? "unsent" : "answered" };
  }
  return memory.heard.kind;
}

/**
 * The person's feed goes from memory now, not when the screen next draws (Log out, Delete account: auth/endSession.ts): the last edition and
 * its brief, and what was asked and of which chat, so no posts, brief or old chat stay held.
 */
export function forgetFeedEdition(): void {
  memory.kept = undefined;
  memory.openOp = undefined;
  memory.heard = undefined;
  memory.openAsker.forget();
}

/** The chat as the open update needs it: whether it takes the feed (its connection is open at the minor that added it), and what the edge last said. */
export type Look = Pick<ChatStore, "takesFeed" | "refreshFeed"> & { readonly feed: Pick<FeedView, "lastAt"> };

/**
 * Looks at the held edition as the app stands, asks the open update when it is due (through `openAsker`, which the Feed tab shares), and says when
 * to look again (ms), or undefined for never. Nothing is asked over a connection that is closed (the ask would come back `offline`) or that does not
 * take the feed, nor before the edge has said when its last update began (`lastAt`, in the marker a connection gets as it syncs), nor when it
 * says there has been none: a person's first edition is asked for when the Feed first shows (rule 330), so what they told their Sylo before
 * then is in it. The app's front door (./front.ts) looks here, so the update goes whatever screen the app opens to.
 */
export function lookToOpen(chat: Look, account: unknown, now: number): { readonly asked: boolean; readonly again: number | undefined } {
  if (!chat.takesFeed || chat.feed.lastAt === undefined) {
    return { asked: false, again: undefined };
  }
  const view = { status: "ready" as const, lastAt: chat.feed.lastAt };
  const asked = memory.openAsker.check(chat, view, now, account);
  return { asked, again: memory.openAsker.dueIn(chat, view, now, account) };
}
