// What Slack's Events API sends us, read into the few shapes the gateway acts on. Slack text is a person's words and is never logged; everything here
// is structure: ids, types and which of Slack's own fields are set. Dropped before anything else, as the spec's addressing section says: bot
// messages, edits, deletes, any message with a subtype, and a sender whose own team is not the event's team (Slack Connect).

import { readAddressing } from "@sylo/slack/addressing";

/** One event the gateway acts on, with the workspace and sender exactly as the signed body names them. */
export type SlackInbound =
  | {
      readonly kind: "message";
      readonly eventId: string;
      readonly teamId: string;
      readonly channel: string;
      /** `dm` for a direct message to the bot, `channel` for an @mention in a channel. */
      readonly where: "dm" | "channel";
      readonly user: string;
      /** The sender's own workspace, as the signed body names it: `resolvePrincipal` requires it to be `teamId`. */
      readonly senderTeam: string;
      readonly ts: string;
      /** The thread's root message, when the message is in a thread. */
      readonly threadTs?: string;
      readonly text: string;
    }
  | {
      /** The bot's mention followed by another person's: no turn, one fixed line in phase 1. */
      readonly kind: "other";
      readonly eventId: string;
      readonly teamId: string;
      readonly channel: string;
      readonly user: string;
      readonly senderTeam: string;
      readonly ts: string;
      readonly threadTs?: string;
    }
  | {
      readonly kind: "uninstalled" | "revoked";
      readonly eventId: string;
      readonly teamId: string;
      /** When Slack made the event (`event_time`, ms): an uninstall older than the install it would delete is a replay. */
      readonly eventTime: number;
    };

export type SlackRead =
  | { readonly outcome: "challenge"; readonly challenge: string }
  | { readonly outcome: "event"; readonly inbound: SlackInbound }
  | { readonly outcome: "wrong_app" | "malformed" | "ignored" | "dropped" };

const TEAM = /^T[A-Z0-9]{2,20}$/u;
const USER = /^[UW][A-Z0-9]{2,20}$/u;
const CHANNEL = /^[CDG][A-Z0-9]{2,20}$/u;
const TS = /^\d{1,12}\.\d{1,8}$/u;
const EVENT_ID = /^Ev[A-Z0-9]{2,30}$/u;
/** The longest message text taken: Slack's own limit is 40,000 characters. */
const TEXT_MAX = 40_000;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function str(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

/**
 * Reads a body whose signature has passed. `url_verification` is answered with its challenge; an `event_callback` for another app is `wrong_app`;
 * the events the app subscribes to (`app_mention`, `message.im`, `app_uninstalled`, `tokens_revoked`) become a `SlackInbound`; every other event,
 * and anything Slack sends that the gateway never acts on, is `ignored` or `dropped` and acknowledged.
 */
export function readSlackEvent(body: string, appId: string): SlackRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { outcome: "malformed" };
  }
  const payload = record(parsed);
  if (payload === undefined) {
    return { outcome: "malformed" };
  }
  if (payload.type === "url_verification") {
    return typeof payload.challenge === "string" && payload.challenge.length <= 256
      ? { outcome: "challenge", challenge: payload.challenge }
      : { outcome: "malformed" };
  }
  if (payload.type !== "event_callback") {
    return { outcome: "ignored" };
  }
  return payload.api_app_id === appId ? readCallback(payload) : { outcome: "wrong_app" };
}

function readCallback(payload: Record<string, unknown>): SlackRead {
  const teamId = str(payload.team_id, TEAM);
  const eventId = str(payload.event_id, EVENT_ID);
  const event = record(payload.event);
  if (teamId === undefined || eventId === undefined || event === undefined) {
    return { outcome: "malformed" };
  }
  if (payload.is_enterprise_install === true || enterprise(payload.authorizations)) {
    return { outcome: "dropped" };
  }
  if (event.type === "app_uninstalled" || event.type === "tokens_revoked") {
    // No time, no deletion: Slack always sends one, and a removal that cannot be placed after the install is not acted on.
    const seconds = payload.event_time;
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
      return { outcome: "dropped" };
    }
    return {
      outcome: "event",
      inbound: { kind: event.type === "app_uninstalled" ? "uninstalled" : "revoked", eventId, teamId, eventTime: seconds * 1000 },
    };
  }
  const where = whereOf(event);
  return where === undefined ? { outcome: "ignored" } : readMessage(event, where, teamId, eventId, payload);
}

function whereOf(event: Record<string, unknown>): "dm" | "channel" | undefined {
  if (event.type === "app_mention") {
    return "channel";
  }
  return event.type === "message" && event.channel_type === "im" ? "dm" : undefined;
}

function enterprise(authorizations: unknown): boolean {
  return Array.isArray(authorizations) && authorizations.some((one) => record(one)?.is_enterprise_install === true);
}

/** The fields of a message every route needs, or the reason it is dropped. */
function readFields(
  event: Record<string, unknown>,
  teamId: string,
): { user: string; senderTeam: string; channel: string; ts: string; text: string; thread: { threadTs?: string } } | SlackRead {
  // Bots (our own posts included), edits, deletes and every other subtype are dropped, so a Sylo's post can never start a turn.
  if (event.bot_id !== undefined || event.subtype !== undefined || event.edited !== undefined || event.hidden === true) {
    return { outcome: "dropped" };
  }
  const user = str(event.user, USER);
  const channel = str(event.channel, CHANNEL);
  const ts = str(event.ts, TS);
  const text = typeof event.text === "string" && event.text.length <= TEXT_MAX ? event.text : undefined;
  if (user === undefined || channel === undefined || ts === undefined || text === undefined) {
    return { outcome: "malformed" };
  }
  // The sender's own team must be the event's: a Slack Connect user from another workspace is dropped. Fail closed: no team named, no delivery.
  if ((event.user_team ?? event.team) !== teamId || (event.team !== undefined && event.team !== teamId)) {
    return { outcome: "dropped" };
  }
  const threadTs = str(event.thread_ts, TS);
  return { user, senderTeam: teamId, channel, ts, text, thread: threadTs === undefined ? {} : { threadTs } };
}

function readMessage(event: Record<string, unknown>, where: "dm" | "channel", teamId: string, eventId: string, payload: Record<string, unknown>): SlackRead {
  const fields = readFields(event, teamId);
  if ("outcome" in fields) {
    return fields;
  }
  const { user, senderTeam, channel, ts, text, thread } = fields;
  if (where === "dm") {
    return { outcome: "event", inbound: { kind: "message", eventId, teamId, channel, where, user, senderTeam, ts, ...thread, text: text.trim() } };
  }
  const bot = botUser(payload, teamId);
  if (bot === undefined) {
    return { outcome: "dropped" };
  }
  const addressing = readAddressing(text, bot);
  if (addressing.to === "other") {
    return { outcome: "event", inbound: { kind: "other", eventId, teamId, channel, user, senderTeam, ts, ...thread } };
  }
  return { outcome: "event", inbound: { kind: "message", eventId, teamId, channel, where, user, senderTeam, ts, ...thread, text: addressing.text } };
}

/** The bot user the event was delivered to, from the signed body's own `authorizations`, for the workspace the event names. */
function botUser(payload: Record<string, unknown>, teamId: string): string | undefined {
  const list = Array.isArray(payload.authorizations) ? payload.authorizations : [];
  for (const one of list) {
    const auth = record(one);
    if (auth?.team_id === teamId && auth.is_bot === true) {
      return str(auth.user_id, USER);
    }
  }
  return undefined;
}
