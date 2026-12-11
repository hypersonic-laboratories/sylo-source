/**
 * What the device knows of Uncensored mode (client protocol, rules 1135 to 1142), and the three things it can ask: accept the click-through, switch the mode, and fix a new
 * side chat to it. Nothing is shown unless the build carries it (RELEASE.uncensored) and the server says it is offered to this connection.
 *
 *   const u = useUncensored();
 *   u.offered · u.on · u.current · u.unconfirmed · await u.accept() · await u.setOn(true) · await u.fixChat(thread)
 */
import type { UncensoredFrame, UncensoredRefusal } from "@sylo/protocol/client/uncensored";
import { useCallback, useSyncExternalStore } from "react";
import type { ChatStore } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { TERMS_VERSION } from "@/features/privacy/terms";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import { pretendUncensored, usePretendUncensored } from "./pretend";

/** How long an answer is waited for before the ask counts as lost. */
const ANSWER_MS = 15_000;

/** The result of an ask: nothing when it was kept, else why it was not (`offline` when there was no connection to ask on). */
export type UncensoredResult = { readonly ok: true } | { readonly ok: false; readonly why: UncensoredRefusal | "offline" | "lost" };

/** Sends one op and waits for the `uncensored` frame that names it. */
export function ask(chat: ChatStore, send: (opId: string) => boolean, wait = ANSWER_MS): Promise<UncensoredResult> {
  const opId = newId();
  return new Promise((resolve) => {
    let stop: () => void = () => {};
    const timer = setTimeout(() => {
      stop();
      resolve({ ok: false, why: "lost" });
    }, wait);
    stop = chat.onUncensored((frame) => {
      if (frame.ref !== opId) return;
      clearTimeout(timer);
      stop();
      resolve(frame.refused === undefined ? { ok: true } : { ok: false, why: frame.refused });
    });
    if (!send(opId)) {
      clearTimeout(timer);
      stop();
      resolve({ ok: false, why: "offline" });
    }
  });
}

export interface UncensoredControl {
  /** Whether the control exists for this build and connection at all; false shows nothing anywhere. */
  readonly offered: boolean;
  readonly on: boolean;
  /** Whether the person's acceptance opens the gate now (false before the first, and after a named section changed). */
  readonly current: boolean;
  /** The provider's zero data retention is not yet a written commitment: kept internal, never shown. */
  readonly unconfirmed: boolean;
  /** The side chats fixed to Uncensored. */
  readonly chats: readonly string[];
  readonly accept: () => Promise<UncensoredResult>;
  readonly setOn: (on: boolean) => Promise<UncensoredResult>;
  readonly fixChat: (thread: string) => Promise<UncensoredResult>;
}

const NONE: UncensoredControl = {
  offered: false,
  on: false,
  current: false,
  unconfirmed: false,
  chats: [],
  accept: () => Promise.resolve({ ok: false, why: "offline" }),
  setOn: () => Promise.resolve({ ok: false, why: "offline" }),
  fixChat: () => Promise.resolve({ ok: false, why: "offline" }),
};
const NO_CHATS: readonly string[] = [];
const NO_STORE = () => () => {};

function useServerUncensored(): UncensoredControl {
  const chat = useSession((s) => s.chat);
  const frame: UncensoredFrame | undefined = useSyncExternalStore(
    chat === undefined || !RELEASE.uncensored ? NO_STORE : (listener) => chat.onUncensored(listener),
    () => (RELEASE.uncensored ? chat?.uncensored : undefined),
    () => undefined,
  );
  const accept = useCallback(() => (chat ? ask(chat, (opId) => chat.uncensoredAccept(opId, TERMS_VERSION)) : NONE.accept()), [chat]);
  const setOn = useCallback((on: boolean) => (chat ? ask(chat, (opId) => chat.uncensoredSet(opId, on)) : NONE.setOn(on)), [chat]);
  const fixChat = useCallback((thread: string) => (chat ? ask(chat, (opId) => chat.uncensoredChat(opId, thread)) : NONE.fixChat(thread)), [chat]);
  if (!RELEASE.uncensored || chat === undefined || frame === undefined || !frame.offered) return NONE;
  return {
    offered: true,
    on: frame.on,
    current: frame.current,
    unconfirmed: frame.unconfirmed === true,
    chats: frame.chats ?? NO_CHATS,
    accept,
    setOn,
    fixChat,
  };
}

/** The server's state; on sample data with `?uncensored=1` (dev only), a pretend one. */
export const useUncensored: () => UncensoredControl = __DEV__ && pretendUncensored ? usePretendUncensored : useServerUncensored;
