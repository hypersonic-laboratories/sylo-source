import { t } from "@lingui/core/macro";
/**
 * What the page of an older message shows (client protocol, rules 387 to 395): the messages around it, read in place and kept nowhere, or the
 * plain word for why they are not there. Apart from the screen so each state is tested without one.
 */
import type { AroundMessage } from "@sylo/protocol/client/frames";

import type { AroundEvent } from "../../core/chat/store";
import type { MessageTarget } from "./open-message-store";

/** How many messages the page asks for on each side of the one it opens (the most the protocol allows). */
export const AROUND_EACH_SIDE = 20;
/** How long a request waits for its page before the person is offered another try. */
export const AROUND_WAIT_MS = 12_000;

/** What is asked of your Sylo for `target` (rule 388): both counts always sent, `each` on either side (0 reads the one message alone). */
export function aroundRequest(
  target: MessageTarget,
  each: number = AROUND_EACH_SIDE,
): { readonly seq: number; readonly thread?: string; readonly before: number; readonly after: number } {
  return { seq: target.seq, ...(target.thread === undefined ? null : { thread: target.thread }), before: each, after: each };
}

export type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "page"; readonly messages: readonly AroundMessage[]; readonly seq: number; readonly found: boolean }
  | { readonly kind: "gone" }
  | { readonly kind: "offline" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "later" };

/** The page's state after your Sylo's answer to the request for `seq`. */
export function pageFrom(answer: AroundEvent, seq: number): PageState {
  switch (answer.outcome) {
    case "offline":
      return { kind: "offline" };
    case "unsupported":
      return { kind: "unsupported" };
    case "refused":
      // `gone` is the message no longer being there; `busy`, `no_keys` and any code a later minor adds are a read not made, asked again later (rule 392)
      return answer.code === "gone" ? { kind: "gone" } : { kind: "later" };
    case "answered":
      return answer.page.messages.length === 0 ? { kind: "gone" } : { kind: "page", messages: answer.page.messages, seq, found: answer.page.found };
  }
}

/** The page's state when a read of history for the thread itself ended without showing the message. */
export function stateOfRead(result: "added" | "end" | "gone" | "later" | "offline" | "unsupported"): PageState {
  switch (result) {
    case "offline":
      return { kind: "offline" };
    case "unsupported":
      return { kind: "unsupported" };
    case "later":
      return { kind: "later" };
    default:
      return { kind: "gone" };
  }
}

export const pageWords = () => ({
  loading: t`Opening the message`,
  offline: t`Can’t open it right now. You’re offline.`,
  gone: t`That message isn’t here anymore.`,
  unsupported: t`This message can’t be opened from here yet.`,
  later: t`Your Sylo is busy right now. Try again in a moment.`,
  notYet: t`Showing what’s around it. That message can’t be opened yet.`,
  back: t`Back to the chat`,
  retry: t`Try again`,
});

/** The line a state says, or null for a page that shows messages. */
export function stateWords(state: PageState): string | null {
  switch (state.kind) {
    case "loading":
      return pageWords().loading;
    case "page":
      return null;
    default:
      return pageWords()[state.kind];
  }
}

/** Whether the person is offered another try: a read that could not be made, not a message that is gone. */
export function canRetry(state: PageState): boolean {
  return state.kind === "offline" || state.kind === "later";
}
