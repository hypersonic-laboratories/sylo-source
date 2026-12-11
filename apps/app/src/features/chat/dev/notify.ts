/**
 * Dev states for the card that offers notifications (/chat?state=notify-done|notify-needs), without signing in or any real permission: the
 * card as the first task, or the first question, brings it. Its button needs a phone's notification core, which a preview has not got, so
 * pressing it only closes the card here.
 */
import { ev, stream } from "@/mock/build";

import { useOffer } from "../notice/offer-store";
import type { DevContext, DevStates, LabRoute } from "./types";

const SAID = "On it. I’ll watch the fares and message you when one drops.";

function stage(ctx: DevContext, moment: "done" | "needs") {
  const words = stream(300, SAID, 61);
  ctx.seed({
    id: "notify-dev",
    prompt: "Keep an eye on flights to Lisbon for me.",
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...words.events, ev(words.end + 200, { type: "turn.completed" })],
  });
  setTimeout(() => useOffer.setState({ open: moment }), 600 / ctx.pace);
}

export const DEV: DevStates = {
  "notify-done": (ctx) => stage(ctx, "done"),
  "notify-needs": (ctx) => stage(ctx, "needs"),
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=notify-done", label: "Chat · the card that offers notifications when a task starts (Turn on, Not now)" },
  { href: "/chat?state=notify-needs", label: "Chat · the same card when something needs you" },
];
