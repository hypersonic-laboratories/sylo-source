/**
 * Puts the chat a tapped notification names on screen. Every notification tap (an ask's card, a message) reaches the chat through the target
 * `openMessage` holds, and the host (./open-message-host.ts) takes it here first. On a cold start the tap is heard before the first sync has told
 * the app about the side chat the ask is in, so the chat is not listed yet: it is waited for, a bounded while, instead of giving up at once.
 *
 *   const placing = placeChat(useSideChats, target, CHAT_WAIT_MS)   // { now: "side" | "wait", later, cancel }
 */
import type { MessageTarget } from "./open-message-store";

/** How long a tap waits for the side chat it names to be listed (the first sync) before it falls back. */
export const CHAT_WAIT_MS = 10_000;
/** How long it waits once the first sync has come: the chat is then one that is gone (erased, hidden), unless the rest of the list is a beat behind. */
export const LISTED_GRACE_MS = 2_000;

/**
 * How long a tap's chat is waited for: the whole first sync before it has come, a short grace after it. `serverSynced` is the chat's own `drewSynced`
 * (the conversation has been read from your Sylo): not `synced`, which is also true for the copy restored from this device at launch, whose list of
 * side chats is the one a cold start's tap finds without the chat the ask is in.
 */
export const chatWaitMs = (serverSynced: boolean): number => (serverSynced ? LISTED_GRACE_MS : CHAT_WAIT_MS);

/** The part of the side chats' store this needs: put a chat on screen (false when it can't be yet), and hear the list change. */
export type ChatPlacer = {
  readonly getState: () => { readonly open: (id: string | null) => boolean };
  readonly subscribe: (listener: () => void) => () => void;
};

/**
 * - `side`: the chat the target names is on screen (the main chat when it names none).
 * - `main`: the chat is still unknown after the wait; a card (it has no place to be read in place) falls back to the main chat, which is on screen.
 * - `none`: the chat is still unknown after the wait and the target is a message: it is read in place, as it always was.
 */
export type Placed = "side" | "main" | "none";

export type Placing = {
  /** `side` when the chat was on screen at once; `wait` when it is being waited for. */
  readonly now: "side" | "wait";
  /** What the wait came to. A cancelled wait never resolves. */
  readonly later: Promise<Placed>;
  readonly cancel: () => void;
};

export function placeChat(store: ChatPlacer, target: MessageTarget, ms: number = CHAT_WAIT_MS): Placing {
  const named = target.thread ?? null;
  if (store.getState().open(named)) return { now: "side", later: Promise.resolve("side"), cancel: () => {} };
  let stop = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const later = new Promise<Placed>((resolve) => {
    const finish = (placed: Placed) => {
      stop();
      clearTimeout(timer);
      if (!cancelled) resolve(placed);
    };
    // The list changes inside the sync's own pass (features/chat/link.ts mirrorNow, which goes on to draw the chat after `syncLive`): putting a
    // chat on screen from there lets that pass draw the main chat over it. So the chat is put on screen once the pass is over, as `syncLive`
    // itself does for a chat erased elsewhere.
    stop = store.subscribe(() => {
      queueMicrotask(() => {
        if (!cancelled && store.getState().open(named)) finish("side");
      });
    });
    timer = setTimeout(() => {
      // a card is the person's pending ask: it must land somewhere, and the main chat holds the asks that are not in a side chat
      finish(target.card !== undefined && store.getState().open(null) ? "main" : "none");
    }, ms);
  });
  return {
    now: "wait",
    later,
    cancel: () => {
      cancelled = true;
      stop();
      clearTimeout(timer);
    },
  };
}
