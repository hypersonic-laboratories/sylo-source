/**
 * Reads the messages around an older one from your Sylo (client protocol, rules 387 to 395): asks once, hears the one answer, and gives up
 * after AROUND_WAIT_MS. Nothing is kept: the page that answers is drawn by whoever asked and let go with it.
 */

import type { AroundEvent } from "@/core/chat/store";
import { newId } from "@/core/platform/random";

import { liveChat } from "./live-chat";
import { AROUND_WAIT_MS, aroundRequest } from "./open-message-page";
import type { MessageTarget } from "./open-message-store";

export type AroundRead = { readonly answer: Promise<AroundEvent>; readonly cancel: () => void };
export type AroundReader = (target: MessageTarget, each?: number) => AroundRead;

let pretend: AroundReader | null = null;

/** Dev states only: a pretend Sylo's answer in place of the connection's, until `null`. */
export function pretendAround(reader: AroundReader | null): void {
  pretend = reader;
}

/** Whether a pretend Sylo's answer stands in for the connection's (dev states only). */
export function aroundIsPretended(): boolean {
  return pretend !== null;
}

export const readAround: AroundReader = (target, each) => {
  if (pretend !== null) return pretend(target, each);
  const requestId = newId();
  const live = liveChat();
  if (live === null) return { answer: Promise.resolve({ kind: "messages_around", requestId, outcome: "unsupported" }), cancel: () => {} };
  let stop = () => {};
  const answer = new Promise<AroundEvent>((resolve) => {
    const hear = live.chat.onAround((event) => {
      if (event.requestId !== requestId) return;
      stop();
      resolve(event);
    });
    const timer = setTimeout(() => {
      stop();
      resolve({ kind: "messages_around", requestId, outcome: "refused", code: "timeout" });
    }, AROUND_WAIT_MS);
    stop = () => {
      hear();
      clearTimeout(timer);
    };
    live.chat.askMessagesAround(requestId, aroundRequest(target, each));
  });
  return { answer, cancel: () => stop() };
};
