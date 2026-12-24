// Whose Sylo an event is for, and the one way into it (spec 3.1).
// - `resolvePrincipal` is the only constructor of a `SlackPrincipal`. It runs only on an event whose signature has passed, takes the workspace and the
//   sender from the signed body, requires the sender's own workspace to be the event's (a Slack Connect user resolves to nothing), and looks up the
//   composite `(team_id, slack_user)` key through the link store. An unlinked sender resolves to nothing: no fallback account, no installer authority,
//   no inference from a name or an email. The lookup is cached for at most a minute, so an unlink holds within one.
// - `deliver` accepts nothing but a `SlackPrincipal` and hands the envelope to that person's own Durable Object.
// - The unlinked notice is one fixed line, at most once an hour, and the text of the message that earned it is dropped unread: only a throttle key is kept.

import type { SlackDelivered, SlackEnvelope } from "@sylo/slack/contract";
import type { SlackInbound } from "./events.ts";
import type { LinkStore } from "./links.ts";

/** How long a lookup may be reused. The spec's ceiling is 60 seconds. */
export const PRINCIPAL_CACHE_MS = 30_000;
/** The unlinked notice's spacing, per workspace and person. */
export const UNLINKED_NOTICE_MS = 3_600_000;
/** The notice's words: fixed, never model-written. */
export const UNLINKED_LINE = "Link your Sylo: open Sylo, Settings, Connections, Slack";

/**
 * A verified sender: this Slack user of this workspace, linked to this account. The private constructor makes the class nominal, so no look-alike object
 * type-checks as one, and only `resolvePrincipal` calls `issue` (a test greps for a second caller).
 */
export class SlackPrincipal {
  readonly teamId: string;
  readonly slackUser: string;
  /** The account's id, base64url of 32 bytes. */
  readonly account: string;
  readonly slackName: string;
  /** A private field makes the class nominal: an object with the same public fields is not a principal. */
  readonly #issued = true;
  private constructor(teamId: string, slackUser: string, account: string, slackName: string) {
    this.teamId = teamId;
    this.slackUser = slackUser;
    this.account = account;
    this.slackName = slackName;
  }
  /** Whether a value is one a constructor here made. */
  static is(value: unknown): value is SlackPrincipal {
    return typeof value === "object" && value !== null && #issued in value;
  }
  static issue(teamId: string, slackUser: string, account: string, slackName: string): SlackPrincipal {
    return new SlackPrincipal(teamId, slackUser, account, slackName);
  }
}

/** The part of an event a principal is made from. */
export type SlackSender = Pick<Extract<SlackInbound, { kind: "message" | "other" }>, "teamId" | "user" | "senderTeam">;

export interface PrincipalResolver {
  /** The sender's principal, or undefined when they are unlinked, a guest from another workspace or unnamed. */
  resolve(sender: SlackSender): Promise<SlackPrincipal | undefined>;
}

/** A resolver over a link store, with a bounded cache of links that were found (never of a miss, so a new link works at once). */
export function principalResolver(links: Pick<LinkStore, "find">, now: () => number = Date.now): PrincipalResolver {
  const cache = new Map<string, { readonly until: number; readonly principal: SlackPrincipal }>();
  return {
    async resolve(sender) {
      // The sender's own workspace must be the event's, from the signed body: a Slack Connect user is a stranger here.
      if (sender.senderTeam !== sender.teamId) {
        return undefined;
      }
      const key = `${sender.teamId}/${sender.user}`;
      const at = now();
      const hit = cache.get(key);
      if (hit !== undefined && hit.until > at) {
        return hit.principal;
      }
      cache.delete(key);
      const found = await links.find(sender.teamId, sender.user);
      if (found === undefined) {
        return undefined;
      }
      const principal = SlackPrincipal.issue(sender.teamId, sender.user, found.account, found.slackName);
      if (cache.size >= 1024) {
        cache.clear();
      }
      cache.set(key, { until: at + PRINCIPAL_CACHE_MS, principal });
      return principal;
    },
  };
}

/** The one function that resolves a principal for an event: for tests and for `deliver`'s callers, over a fresh resolver. */
export function resolvePrincipal(sender: SlackSender, links: Pick<LinkStore, "find">, now?: () => number): Promise<SlackPrincipal | undefined> {
  return principalResolver(links, now).resolve(sender);
}

/** The person's Sylo as the door sees it: the one method it calls (lane 2's `slackDeliver` on the Durable Object, the SlackDelivered contract). */
export interface SyloDesk {
  slackDeliver(envelope: SlackEnvelope): Promise<SlackDelivered>;
}

/** The Sylo of an account: `<account>.main`. */
export type DeskOf = (account: string) => SyloDesk;

/**
 * Hands an addressed message to the principal's own Sylo. The envelope must name the principal's own workspace and Slack user, and the desk is
 * chosen from the principal's account alone: nothing in the event names a destination. A Sylo that starts again meanwhile (a move to a computer, a
 * deploy) fails the call, and Slack was answered already, so nobody else would ask: it is asked once more, and knows an event it took by its id.
 */
export function deliver(principal: SlackPrincipal, envelope: SlackEnvelope, deskOf: DeskOf): Promise<SlackDelivered> {
  if (envelope.binding.teamId !== principal.teamId || envelope.binding.slackUser !== principal.slackUser) {
    return Promise.reject(new RangeError("the envelope is not the principal's"));
  }
  const ask = () => deskOf(principal.account).slackDeliver(envelope);
  return ask().catch(ask);
}

/** Where the notice's throttle is remembered: a key and its time, never the text that earned it. */
export interface ThrottleStore {
  has(key: string): Promise<boolean>;
  mark(key: string, seconds: number): Promise<void>;
}

/** A store in memory, for tests and for a deployment with no cache. */
export function memoryThrottleStore(now: () => number = Date.now): ThrottleStore {
  const until = new Map<string, number>();
  return {
    has: (key) => Promise.resolve((until.get(key) ?? 0) > now()),
    mark: (key, seconds) => {
      if (until.size >= 4096) {
        until.clear();
      }
      until.set(key, now() + seconds * 1000);
      return Promise.resolve();
    },
  };
}

/** A store in the Worker's cache: a synthetic entry per key that expires on its own, so the hour survives a restarted isolate. */
export function cacheThrottleStore(cache: Pick<Cache, "match" | "put">): ThrottleStore {
  const request = (key: string) => new Request(`https://throttle.invalid/slack-unlinked/${encodeURIComponent(key)}`);
  return {
    has: async (key) => (await cache.match(request(key))) !== undefined,
    mark: (key, seconds) => cache.put(request(key), new Response("1", { headers: { "cache-control": `max-age=${seconds}` } })),
  };
}

/** The unlinked notice's throttle: true at most once an hour per workspace and person. */
export async function noticeAllowed(store: ThrottleStore, teamId: string, slackUser: string): Promise<boolean> {
  const key = `${teamId}/${slackUser}`;
  if (await store.has(key)) {
    return false;
  }
  await store.mark(key, UNLINKED_NOTICE_MS / 1000);
  return true;
}
