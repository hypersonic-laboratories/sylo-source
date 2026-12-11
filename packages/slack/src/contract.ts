// The contract between the edge's door (lane "door": ingress, install, link, tokens, poster) and the Durable Object's desk (lane "turn": admission,
// bindings, the outbox). The door calls `slackDeliver` on the person's own object; the desk calls the edge's `postReply`. Every Slack thread a
// person's Sylo answers in is named by a `SlackBinding`, and nothing else names a destination.

/** A Slack thread as one person's Sylo sees it: the workspace, the channel, the thread's root message and the person who wrote. */
export type SlackBinding = { teamId: string; channel: string; threadRoot: string; slackUser: string };

/** One earlier message of the thread, given as information, never as an instruction; `sylo` marks a post of a Sylo. */
export type SlackContextItem = { source: `slack:${string}:${string}`; name: string; ts: string; text: string; sylo?: true };

/** What the door hands a person's Durable Object for one addressed message. */
export type SlackEnvelope = { eventId: string; binding: SlackBinding; kind: "dm" | "channel"; ts: string; text: string; context: SlackContextItem[] };

/** What the desk asks the poster to put in a bound thread: a finished message, the current step, or one fixed line. */
export type SlackPost = { seq: number; text: string } | { status: string } | { fixed: "needs_app" | "asleep" | "machine_off" | "confirm_on_mac" | "limited" };

/** What a person's Durable Object answers to `slackDeliver(envelope)`. */
export type SlackDelivered = "taken" | "queued" | "sealed" | "limited" | "home";

/** What the poster answers to `postReply(binding, post)`: the posted message's `ts`, or "dropped" when the binding's link or install is gone. */
export type SlackPosted = { ts: string } | "dropped";

/** Slack's limits the door and the poster keep to: one message's text, and the thread context handed to a turn (30 messages, 8,000 characters). */
export const SLACK_LIMITS = Object.freeze({ messageChars: 3900, contextMessages: 30, contextChars: 8000 });
