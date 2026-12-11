// The door's handler: what an accepted event does (spec 2.6, 2.7). A message is resolved to its sender's principal and delivered to that person's own
// Sylo; a sender who is not linked gets one fixed line, at most once an hour, and their text is dropped unread. Nothing here names a destination from
// the event except the thread the words came from, through the binding.

import type { SlackBinding, SlackDelivered, SlackEnvelope } from "@sylo/slack/contract";
import { logEvent } from "../log.ts";
import type { SlackInbound } from "./events.ts";
import type { SlackHandler } from "./ingress.ts";
import { slackApi, teamBot } from "./installs.ts";
import { fetchContext, type MirrorDeps, postReply } from "./mirror.ts";
import { type DeskOf, deliver, noticeAllowed, type PrincipalResolver, type SlackPrincipal, type ThrottleStore, UNLINKED_LINE } from "./principal.ts";

/** The one fixed line each refusal of the Sylo's own gets in the thread: asleep, over the limit, or a home Sylo (the app's). */
const FIXED_FOR: Readonly<Partial<Record<SlackDelivered, "asleep" | "limited" | "needs_app">>> = Object.freeze({
  sealed: "asleep",
  limited: "limited",
  home: "needs_app",
});

export const OTHER_LINE = "Asking someone else's Sylo isn't available yet.";

export interface DoorDeps {
  readonly principals: PrincipalResolver;
  readonly mirror: MirrorDeps;
  readonly deskOf: DeskOf;
  readonly throttle: ThrottleStore;
}

/** One line only the sender sees, in the thread the words came from. */
async function whisper(deps: DoorDeps, inbound: Extract<SlackInbound, { kind: "message" | "other" }>, text: string): Promise<void> {
  const bot = await teamBot(deps.mirror.installs, inbound.teamId);
  if (bot === undefined) {
    return;
  }
  await slackApi(
    bot,
    "chat.postEphemeral",
    { channel: inbound.channel, user: inbound.user, thread_ts: inbound.threadTs ?? inbound.ts, text, parse: "none" },
    deps.mirror.send,
  );
}

async function addressed(deps: DoorDeps, principal: SlackPrincipal, inbound: Extract<SlackInbound, { kind: "message" }>): Promise<SlackDelivered> {
  const binding: SlackBinding = { teamId: inbound.teamId, channel: inbound.channel, threadRoot: inbound.threadTs ?? inbound.ts, slackUser: inbound.user };
  const context = inbound.threadTs === undefined ? [] : await fetchContext(deps.mirror, principal, binding, inbound.ts);
  const envelope: SlackEnvelope = { eventId: inbound.eventId, binding, kind: inbound.where, ts: inbound.ts, text: inbound.text, context };
  const delivered = await deliver(principal, envelope, deps.deskOf);
  const fixed = FIXED_FOR[delivered];
  if (fixed !== undefined) {
    await postReply(deps.mirror, principal.account, binding, { fixed });
  }
  return delivered;
}

/** The handler `slackRoute` calls for each accepted event. */
export function doorHandler(deps: DoorDeps): SlackHandler {
  return async (inbound) => {
    if (inbound.kind !== "message" && inbound.kind !== "other") {
      return;
    }
    const principal = await deps.principals.resolve(inbound);
    if (principal === undefined) {
      logEvent("slack.event", { outcome: "unlinked", kind: inbound.kind });
      if (await noticeAllowed(deps.throttle, inbound.teamId, inbound.user)) {
        await whisper(deps, inbound, UNLINKED_LINE);
      }
      return;
    }
    if (inbound.kind === "other") {
      await whisper(deps, inbound, OTHER_LINE);
      return;
    }
    logEvent("slack.event", { outcome: "delivered", result: await addressed(deps, principal, inbound) });
  };
}
