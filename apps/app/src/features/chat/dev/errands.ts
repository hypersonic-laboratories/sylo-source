/**
 * Dev states for the cross-family errands (/chat?state=<name>, ?autoplay=<name>): the refund errand
 * seeded at each of its asks, and played end to end.
 *
 *   /chat?state=refund          waiting on the sign-in (the live browser above it)
 *   /chat?state=refund-code     signed in; waiting on the code
 *   /chat?state=refund-email    found; the email to Air Canada waiting to be sent
 *   /chat?state=refund-sent     sent; Sylo's last words
 *   /chat?autoplay=refund       the whole errand, each card answered as you would (`&pace=2` to hurry)
 */
import { type AssistantItem, useChat } from "@/features/chat/store";
import { REFUND_PROMPT, SCENARIOS } from "@/mock/cards/errands";
import type { RequestAnswer } from "@/mock/cards/types";

import type { DevStates, LabRoute } from "./types";

/** Record an answer without Sylo going on (a seeded chain seeds the next turn itself). */
function answered(turnId: string, requestId: string, outcome: RequestAnswer["outcome"], picked?: string[]) {
  useChat.setState((s) => ({
    items: s.items.map((it) =>
      it.kind === "assistant" && it.id === turnId
        ? { ...it, requests: it.requests?.map((r) => (r.request.id === requestId ? { ...r, answer: { outcome, at: Date.now() - 1000, picked } } : r)) }
        : it,
    ),
  }));
}

function sent(turnId: string, artifactId: string) {
  useChat.setState((s) => ({
    items: s.items.map((it) =>
      it.kind === "assistant" && it.id === turnId
        ? {
            ...it,
            artifacts: it.artifacts?.map((a) => (a.artifact.id === artifactId ? { ...a, state: { status: "sent" as const, at: Date.now() - 1000 } } : a)),
          }
        : it,
    ),
  }));
}

/** When the newest turn shows `find`, run `then` after `wait` ms (once). */
function whenShown(find: (t: AssistantItem) => boolean, wait: number, then: (t: AssistantItem) => void) {
  let fired = false;
  const unsub = useChat.subscribe((s) => {
    const t = [...s.items].reverse().find((it): it is AssistantItem => it.kind === "assistant" && it.phase === "done" && find(it));
    if (fired || !t) return;
    fired = true;
    unsub();
    setTimeout(() => then(t), wait);
  });
}

export const DEV: DevStates = {
  refund: ({ seed }) => {
    seed({ ...SCENARIOS.refund(), prompt: REFUND_PROMPT });
  },
  "refund-code": ({ seed }) => {
    const first = seed({ ...SCENARIOS.refund(), prompt: REFUND_PROMPT });
    answered(first, "ac-signin", "done", ["saved"]);
    seed(SCENARIOS["refund-code"]());
  },
  "refund-email": ({ seed }) => {
    const first = seed({ ...SCENARIOS.refund(), prompt: REFUND_PROMPT });
    answered(first, "ac-signin", "done", ["saved"]);
    const second = seed(SCENARIOS["refund-code"]());
    answered(second, "ac-otp", "done");
    seed(SCENARIOS["refund-found"]());
  },
  "refund-sent": ({ seed, play }) => {
    const first = seed({ ...SCENARIOS.refund(), prompt: REFUND_PROMPT });
    answered(first, "ac-signin", "done", ["saved"]);
    const second = seed(SCENARIOS["refund-code"]());
    answered(second, "ac-otp", "done");
    const third = seed(SCENARIOS["refund-found"]());
    sent(third, "ac-email");
    // the last words, as they'd follow once the Undo window closed
    const last = SCENARIOS["refund-found"]().continues?.["ac-email"]?.("sent");
    if (last) play(last, { seek: 60_000 });
  },
  "autoplay-refund": ({ send }) => {
    // you ask; each card is answered the way you would, a beat after it lands
    send(REFUND_PROMPT);
    whenShown(
      (t) => !!t.requests?.some((r) => r.request.id === "ac-signin" && !r.answer),
      2600,
      (t) => useChat.getState().answer(t.id, "ac-signin", "done", ["saved"]),
    );
    whenShown(
      (t) => !!t.requests?.some((r) => r.request.id === "ac-otp" && !r.answer),
      3200,
      (t) => useChat.getState().answer(t.id, "ac-otp", "done"),
    );
    whenShown(
      (t) => !!t.artifacts?.some((a) => a.artifact.id === "ac-email" && !a.state),
      4200,
      (t) => useChat.getState().settle(t.id, "ac-email", { status: "sent", undoUntil: Date.now() + 6000 }),
    );
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=refund", label: "errand · refund: the sign-in waits" },
  { href: "/chat?state=refund-code", label: "errand · refund: the code waits" },
  { href: "/chat?state=refund-email", label: "errand · refund: the email waits" },
  { href: "/chat?state=refund-sent", label: "errand · refund: sent" },
  { href: "/chat?autoplay=refund", label: "errand · refund: autoplay, end to end" },
];
