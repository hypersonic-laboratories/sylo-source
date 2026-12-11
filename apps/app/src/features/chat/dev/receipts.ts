/**
 * Dev states for the words under your messages (/chat?state=receipt-words): Read under the first of a double text, Delivered under the second, a Sent
 * of its own and a refused one with Retry, on the sample chat. Headless verification only; the rule that leaves a word on the newest message of each
 * state is ../message-words.ts, which the live chat applies and these rows already follow.
 */
import { type UserItem, useChat } from "../store";
import type { DevStates, LabRoute } from "./types";

function row(id: string, text: string, at: number, extra: Partial<UserItem>): UserItem {
  return { kind: "user", id, text, at, ...extra };
}

export const DEV: DevStates = {
  "receipt-words": () => {
    const now = Date.now();
    useChat.setState((s) => ({
      items: [
        ...s.items,
        row("dev-receipt-1", "Can you move my dentist appointment to Thursday morning?", now - 240_000, { receipt: "read" }),
        row("dev-receipt-2", "And tell Mira I will be ten minutes late.", now - 200_000, { receipt: "delivered" }),
        row("dev-receipt-3", "Thanks, that is all for now.", now - 120_000, { receipt: "sent" }),
        row("dev-receipt-4", "One more thing: book a table for Friday.", now - 60_000, { delivery: "not_sent" }),
      ],
    }));
  },
};

export const LAB: LabRoute[] = [{ href: "/chat?state=receipt-words", label: "words · Read, Delivered, Sent, and Not sent with Retry" }];
