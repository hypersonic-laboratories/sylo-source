// What leaves the edge for a Slack thread, and the one read of one (spec 3.4 and 3.6).
// - `postReply(deps, account, binding, post)` takes its destination from the stored binding alone: the workspace's bot, that channel, that thread. It posts only
//   while the binding's link still exists (read at the backend on every post, not cached) and the workspace's install still opens, and it returns
//   "dropped" otherwise, so nothing is posted after an unlink or an uninstall. Before the text goes it is converted to Slack's markup, mass pings
//   (`<!channel>`, `<!here>`, `<!everyone>`, user groups) are neutralised, anything shaped like a credential is replaced, and unfurling is off.
// - `fetchContext(deps, principal, binding)` is the only caller of `conversations.replies`. It reads the binding's own thread, at most 30 messages and
//   8,000 characters, and returns them as information (never as instructions), each by display name with source `slack:<team>:<user>`.
// Nothing here logs a message's words or a token.

import { SLACK_LIMITS, type SlackBinding, type SlackContextItem, type SlackPost, type SlackPosted } from "@sylo/slack/contract";
import { redactSecrets, toSlackMrkdwn } from "@sylo/slack/format";
import { logEvent } from "../log.ts";
import { type InstallStore, type SlackFetch, slackApi, teamBot } from "./installs.ts";
import type { LinkStore } from "./links.ts";
import type { SlackPrincipal } from "./principal.ts";

/** What posting and reading need: the link store (for the link check), the installs and the key that opens a token. */
export interface MirrorDeps {
  readonly links: Pick<LinkStore, "find">;
  readonly installs: { readonly store: InstallStore; readonly tokenKey: Uint8Array };
  readonly send?: SlackFetch;
}

const TEAM = /^T[A-Z0-9]{2,20}$/u;
const USER = /^[UW][A-Z0-9]{2,20}$/u;
const CHANNEL = /^[CDG][A-Z0-9]{2,20}$/u;
const TS = /^\d{1,12}\.\d{1,8}$/u;

/** The fixed lines: Slack shows these in place of anything a card or a refusal held. */
export const FIXED_LINES = Object.freeze({
  needs_app: "This needs you in the Sylo app.",
  asleep: "Your Sylo is asleep. It will answer when one of your devices is on.",
  machine_off: "That computer is off or asleep. Sylo Code will run when it is on.",
  confirm_on_mac: "Confirm on your Mac to turn this on: open Sylo there.",
  limited: "That is the limit for now. Try again a little later.",
});

/** Errors that mean the destination is gone for good: the post is dropped. Any other failure is thrown, so the desk retries. */
const GONE = Object.freeze([
  "channel_not_found",
  "is_archived",
  "not_in_channel",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "invalid_auth",
  "missing_scope",
  "thread_not_found",
  "restricted_action",
  "user_not_in_channel",
  "no_permission",
]);

const ZERO_WIDTH = "\u200b";

/** Turns a mass ping, and a user group's, into plain words that notify no one. */
export function neutralisePings(text: string): string {
  const mass = /<!(?:channel|here|everyone|subteam\^[A-Za-z0-9]+)(?:\|[^>]*)?>/giu;
  const word = /(?<![\w@])@(channel|here|everyone)\b/giu;
  return text
    .replace(mass, (all) => {
      const named = all.match(/^<!(channel|here|everyone)/iu)?.[1] ?? all.match(/\|@?([^>]*)>$/u)?.[1];
      return `@${ZERO_WIDTH}${named ?? "group"}`;
    })
    .replace(word, (_all, one: string) => `@${ZERO_WIDTH}${one}`);
}

/** What Slack is given for a body of Sylo's words: marked up, neutralised, scanned for credentials, and cut to a message's length. */
export function outgoingText(markdown: string): string {
  const text = redactSecrets(neutralisePings(toSlackMrkdwn(markdown)));
  return text.length <= SLACK_LIMITS.messageChars ? text : `${text.slice(0, SLACK_LIMITS.messageChars - 1)}…`;
}

function bodyOf(post: SlackPost): string {
  if ("fixed" in post) {
    return FIXED_LINES[post.fixed];
  }
  return "status" in post ? `_Working on it… ${outgoingText(post.status).slice(0, 200)}_` : outgoingText(post.text);
}

function shapeOk(binding: SlackBinding): boolean {
  return TEAM.test(binding.teamId) && CHANNEL.test(binding.channel) && TS.test(binding.threadRoot) && USER.test(binding.slackUser);
}

/** "<First name>'s Sylo" in a channel, from Slack's own display name for the linked sender; a DM is plain "Sylo" (no name). */
async function senderName(deps: MirrorDeps, bot: Parameters<typeof slackApi>[0], binding: SlackBinding): Promise<string | undefined> {
  if (binding.channel.startsWith("D")) {
    return undefined;
  }
  const answer = await slackApi(bot, "users.info", { user: binding.slackUser }, deps.send).catch(() => undefined);
  const profile = (answer?.user as { profile?: { display_name?: unknown; real_name?: unknown } } | undefined)?.profile;
  const named = [profile?.display_name, profile?.real_name].find((one) => typeof one === "string" && one.trim() !== "");
  const first = typeof named === "string" ? named.trim().split(/\s+/u)[0]?.slice(0, 40) : undefined;
  return first === undefined || first === "" ? undefined : `${first.replace(/[<>&]/gu, "")}'s Sylo`;
}

/** Posts one finished message, status or fixed line into the binding's own thread, for the account (the Sylo's own, base64url) whose link it is. */
export async function postReply(deps: MirrorDeps, account: string, binding: SlackBinding, post: SlackPost): Promise<SlackPosted> {
  if (!shapeOk(binding)) {
    return "dropped";
  }
  // The link is read at the backend now, not remembered: an unlink holds for the next post.
  // And it must still be the posting Sylo's own: a link that now belongs to another account (an unlink and a relink) posts nothing for this one.
  if ((await deps.links.find(binding.teamId, binding.slackUser))?.account !== account) {
    logEvent("slack.event", { outcome: "post_dropped", why: "unlinked" });
    return "dropped";
  }
  const bot = await teamBot(deps.installs, binding.teamId);
  if (bot === undefined) {
    logEvent("slack.event", { outcome: "post_dropped", why: "no_install" });
    return "dropped";
  }
  const username = await senderName(deps, bot, binding);
  const answer = await slackApi(
    bot,
    "chat.postMessage",
    {
      channel: binding.channel,
      thread_ts: binding.threadRoot,
      text: bodyOf(post),
      mrkdwn: true,
      link_names: false,
      parse: "none",
      unfurl_links: false,
      unfurl_media: false,
      ...(username === undefined ? {} : { username }),
    },
    deps.send,
  );
  if (answer.ok && typeof answer.ts === "string" && TS.test(answer.ts)) {
    return { ts: answer.ts };
  }
  if (!answer.ok && GONE.includes(answer.error ?? "")) {
    logEvent("slack.event", { outcome: "post_dropped", why: "gone" });
    return "dropped";
  }
  throw new Error("Slack did not take the post");
}

interface Reply {
  readonly user?: unknown;
  readonly bot_id?: unknown;
  readonly username?: unknown;
  readonly ts?: unknown;
  readonly text?: unknown;
}

type Bot = Parameters<typeof slackApi>[0];

async function displayName(deps: MirrorDeps, bot: Bot, user: string, names: Map<string, string>): Promise<string> {
  const known = names.get(user);
  if (known !== undefined) {
    return known;
  }
  const answer = await slackApi(bot, "users.info", { user }, deps.send).catch(() => undefined);
  const profile = (answer?.user as { profile?: { display_name?: unknown; real_name?: unknown } } | undefined)?.profile;
  const named = [profile?.display_name, profile?.real_name].find((one) => typeof one === "string" && one.trim() !== "");
  const name = typeof named === "string" ? named.trim().slice(0, 80) : "someone";
  names.set(user, name);
  return name;
}

/** Who wrote a reply, as the source id and the name shown: a Sylo's own post by the name it was posted under. */
async function authorOf(
  deps: MirrorDeps,
  bot: Bot,
  reply: Reply,
  botUserId: string,
  names: Map<string, string>,
): Promise<{ author: string; name: string; mine: boolean }> {
  const human = typeof reply.user === "string" && USER.test(reply.user) ? reply.user : undefined;
  const author = human ?? (typeof reply.bot_id === "string" ? reply.bot_id : "unknown");
  if (human === botUserId) {
    return { author, name: typeof reply.username === "string" ? reply.username.slice(0, 80) : "Sylo", mine: true };
  }
  return { author, name: human === undefined ? "a bot" : await displayName(deps, bot, human, names), mine: false };
}

/**
 * The thread as the binding names it, for the principal's own binding only: the last 30 messages up to 8,000 characters, oldest first, the message
 * that is being answered (`exceptTs`) left out. A Sylo's post is marked; everything is information.
 */
export async function fetchContext(deps: MirrorDeps, principal: SlackPrincipal, binding: SlackBinding, exceptTs?: string): Promise<SlackContextItem[]> {
  if (binding.teamId !== principal.teamId || binding.slackUser !== principal.slackUser || !shapeOk(binding)) {
    throw new RangeError("the binding is not the principal's");
  }
  const bot = await teamBot(deps.installs, binding.teamId);
  const install = await deps.installs.store.get(binding.teamId);
  if (bot === undefined || install === undefined) {
    return [];
  }
  const answer = await slackApi(bot, "conversations.replies", { channel: binding.channel, ts: binding.threadRoot, limit: 100, inclusive: true }, deps.send);
  const replies = answer.ok && Array.isArray(answer.messages) ? (answer.messages as Reply[]) : [];
  const names = new Map<string, string>();
  const items: SlackContextItem[] = [];
  let chars = 0;
  for (const reply of replies.filter((one) => typeof one.ts === "string" && one.ts !== exceptTs && typeof one.text === "string").reverse()) {
    if (items.length >= SLACK_LIMITS.contextMessages || chars >= SLACK_LIMITS.contextChars) {
      break;
    }
    const text = String(reply.text).slice(0, SLACK_LIMITS.contextChars - chars);
    const { author, name, mine } = await authorOf(deps, bot, reply, install.botUserId, names);
    items.push({ source: `slack:${binding.teamId}:${author}`, name, ts: String(reply.ts), text, ...(mine ? { sylo: true as const } : {}) });
    chars += text.length;
  }
  return items.reverse();
}
