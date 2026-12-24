// The principal boundary (spec 3.1): an event is delivered only to the Sylo of the account linked to its verified (team_id, slack_user), a user id under
// another workspace resolves to nothing, an unlinked sender and a Slack Connect guest resolve to nothing, `deliver` takes nothing but a principal, and
// the unlinked notice is one fixed line an hour and keeps no text.

import { encodeBase64url } from "@sylo/protocol/base64url";
import type { SlackDelivered, SlackEnvelope } from "@sylo/slack/contract";
import { describe, expect, it } from "vitest";
import { doorHandler } from "./door.ts";
import type { SlackInbound } from "./events.ts";
import { type InstallRow, type InstallStore, type SlackFetch, sealToken } from "./installs.ts";
import type { LinkedAccount, LinkStore } from "./links.ts";
import {
  deliver,
  memoryThrottleStore,
  noticeAllowed,
  PRINCIPAL_CACHE_MS,
  principalResolver,
  resolvePrincipal,
  type SlackPrincipal,
  type SyloDesk,
  UNLINKED_LINE,
} from "./principal.ts";

const TEAM_A = "T0TEAMAAAA";
const TEAM_B = "T0TEAMBBBB";
const ACCOUNT_A = encodeBase64url(new Uint8Array(32).fill(1));
const ACCOUNT_B = encodeBase64url(new Uint8Array(32).fill(2));
const TOKEN_KEY = new Uint8Array(32).fill(7);

class FakeLinks implements LinkStore {
  readonly rows = new Map<string, LinkedAccount>();
  finds: string[] = [];
  find(teamId: string, slackUser: string): Promise<LinkedAccount | undefined> {
    this.finds.push(`${teamId}/${slackUser}`);
    return Promise.resolve(this.rows.get(`${teamId}/${slackUser}`));
  }
  label(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
  verify(): Promise<"gone"> {
    return Promise.resolve("gone");
  }
  putHalf(): Promise<boolean> {
    return Promise.resolve(false);
  }
  removeTeam(): Promise<void> {
    return Promise.resolve();
  }
}

function linked(): FakeLinks {
  const links = new FakeLinks();
  links.rows.set(`${TEAM_A}/U0SAME0001`, { account: ACCOUNT_A, slackName: "a" });
  links.rows.set(`${TEAM_B}/U0SAME0001`, { account: ACCOUNT_B, slackName: "b" });
  return links;
}

const message = (over: Partial<Extract<SlackInbound, { kind: "message" }>> = {}): Extract<SlackInbound, { kind: "message" }> => ({
  kind: "message",
  eventId: "Ev0EVENT001",
  teamId: TEAM_A,
  channel: "C0CHAN0001",
  where: "channel",
  user: "U0SAME0001",
  senderTeam: TEAM_A,
  ts: "1800000000.000100",
  text: "hello",
  ...over,
});

const envelope = (principal: SlackPrincipal): SlackEnvelope => ({
  eventId: "Ev0EVENT001",
  binding: { teamId: principal.teamId, channel: "C0CHAN0001", threadRoot: "1800000000.000100", slackUser: principal.slackUser },
  kind: "channel",
  ts: "1800000000.000100",
  text: "hello",
  context: [],
});

describe("resolvePrincipal", () => {
  it("resolves a user id only within its own workspace: the same id under another team is another account, and an unknown team is nothing", async () => {
    const links = linked();
    expect((await resolvePrincipal(message(), links))?.account).toBe(ACCOUNT_A);
    expect((await resolvePrincipal(message({ teamId: TEAM_B, senderTeam: TEAM_B }), links))?.account).toBe(ACCOUNT_B);
    expect(await resolvePrincipal(message({ teamId: "T0TEAMCCCC", senderTeam: "T0TEAMCCCC" }), links)).toBeUndefined();
    // The lookup is the composite key, always.
    expect(links.finds).toEqual([`${TEAM_A}/U0SAME0001`, `${TEAM_B}/U0SAME0001`, "T0TEAMCCCC/U0SAME0001"]);
  });

  it("resolves an unlinked sender and a Slack Connect guest to nothing, and asks the store nothing for the guest", async () => {
    const links = linked();
    expect(await resolvePrincipal(message({ user: "U0NOBODY01" }), links)).toBeUndefined();
    expect(await resolvePrincipal(message({ senderTeam: TEAM_B }), links)).toBeUndefined();
    expect(await resolvePrincipal({ teamId: TEAM_A, user: "U0SAME0001", senderTeam: undefined as unknown as string }, links)).toBeUndefined();
    expect(links.finds).toEqual([`${TEAM_A}/U0NOBODY01`]);
  });

  it("keeps a found link for at most a minute, never a miss, so an unlink holds within a minute and a new link works at once", async () => {
    const links = linked();
    let now = 1_000_000;
    const resolver = principalResolver(links, () => now);
    expect(PRINCIPAL_CACHE_MS).toBeLessThanOrEqual(60_000);
    expect(await resolver.resolve(message())).toBeDefined();
    expect(await resolver.resolve(message())).toBeDefined();
    expect(links.finds).toHaveLength(1);
    links.rows.delete(`${TEAM_A}/U0SAME0001`);
    now += 60_000;
    expect(await resolver.resolve(message())).toBeUndefined();
    expect(await resolver.resolve(message())).toBeUndefined();
    expect(links.finds).toHaveLength(3);
    links.rows.set(`${TEAM_A}/U0SAME0001`, { account: ACCOUNT_B, slackName: "new" });
    expect((await resolver.resolve(message()))?.account).toBe(ACCOUNT_B);
  });

  it("has one constructor of a principal", () => {
    // @ts-expect-error vite replaces `import.meta.glob` when it bundles this test; the edge project loads no vite client types.
    const sources: Record<string, string> = import.meta.glob("./*.ts", { query: "?raw", import: "default", eager: true });
    const live = Object.entries(sources).filter(([name]) => !name.endsWith(".test.ts"));
    const count = live.reduce((sum, [, text]) => sum + text.split("SlackPrincipal.issue(").length - 1, 0);
    expect(count).toBe(1);
    expect(live.find(([, text]) => text.includes("SlackPrincipal.issue("))?.[0]).toBe("./principal.ts");
  });
});

describe("deliver", () => {
  it("hands B's event only to B's Sylo, and A's only to A's", async () => {
    const links = linked();
    const taken: string[] = [];
    const deskOf = (account: string): SyloDesk => ({
      slackDeliver: (sent) => {
        taken.push(`${account === ACCOUNT_A ? "A" : "B"}:${sent.binding.teamId}`);
        return Promise.resolve("taken" satisfies SlackDelivered);
      },
    });
    const a = await resolvePrincipal(message(), links);
    const b = await resolvePrincipal(message({ teamId: TEAM_B, senderTeam: TEAM_B }), links);
    if (a === undefined || b === undefined) {
      throw new Error("both link");
    }
    await deliver(a, envelope(a), deskOf);
    await deliver(b, envelope(b), deskOf);
    expect(taken).toEqual([`A:${TEAM_A}`, `B:${TEAM_B}`]);
  });

  it("asks once more, of the object as it is then, when the Sylo starts again under the call; a second failure is the door's to log", async () => {
    const a = await resolvePrincipal(message(), linked());
    if (a === undefined) {
      throw new Error("linked");
    }
    const asked: string[] = [];
    const desks = (...answers: readonly (SlackDelivered | "gone")[]): (() => SyloDesk) => {
      let next = 0;
      return () => {
        const answer = answers[next];
        next += 1;
        return {
          slackDeliver: (sent) => {
            asked.push(sent.eventId);
            return answer === "gone" || answer === undefined ? Promise.reject(new Error("the object started again")) : Promise.resolve(answer);
          },
        };
      };
    };
    expect(await deliver(a, envelope(a), desks("gone", "home"))).toBe("home");
    expect(new Set(asked).size).toBe(1);
    expect(asked).toHaveLength(2);
    await expect(deliver(a, envelope(a), desks("gone", "gone", "taken"))).rejects.toThrow("started again");
    expect(asked).toHaveLength(4);
  });

  it("refuses an envelope that is not the principal's, and does not type-check without a principal", async () => {
    const principal = await resolvePrincipal(message(), linked());
    if (principal === undefined) {
      throw new Error("linked");
    }
    const other = envelope(principal);
    await expect(
      deliver(principal, { ...other, binding: { ...other.binding, teamId: TEAM_B } }, () => ({ slackDeliver: () => Promise.resolve("taken") })),
    ).rejects.toThrow(RangeError);
    await expect(
      deliver(principal, { ...other, binding: { ...other.binding, slackUser: "U0OTHER001" } }, () => ({ slackDeliver: () => Promise.resolve("taken") })),
    ).rejects.toThrow(RangeError);
    // A look-alike is not a principal: the class is nominal.
    // @ts-expect-error `deliver` accepts only a SlackPrincipal.
    void deliver({ teamId: TEAM_A, slackUser: "U0SAME0001", account: ACCOUNT_B, slackName: "x" }, other, () => ({
      slackDeliver: () => Promise.resolve("taken"),
    }));
  });
});

describe("the unlinked notice", () => {
  it("goes once an hour per person and keeps a key, never the text", async () => {
    let now = 5_000_000;
    const store = memoryThrottleStore(() => now);
    expect(await noticeAllowed(store, TEAM_A, "U0NOBODY01")).toBe(true);
    expect(await noticeAllowed(store, TEAM_A, "U0NOBODY01")).toBe(false);
    expect(await noticeAllowed(store, TEAM_B, "U0NOBODY01")).toBe(true);
    now += 3_599_000;
    expect(await noticeAllowed(store, TEAM_A, "U0NOBODY01")).toBe(false);
    now += 2000;
    expect(await noticeAllowed(store, TEAM_A, "U0NOBODY01")).toBe(true);
  });
});

describe("the door's handler", () => {
  async function door(links: FakeLinks) {
    const posts: { method: string; body: Record<string, unknown>; auth: string }[] = [];
    const installs = new Map<string, InstallRow>();
    for (const team of [TEAM_A, TEAM_B]) {
      installs.set(team, {
        teamId: team,
        teamName: "x",
        appId: "A0SYLO0001",
        botUserId: "U0BOT0001",
        botTokenCt: await sealToken(TOKEN_KEY, team, `xoxb-${team}-secret`),
        scopes: [],
        installedAt: 1,
      });
    }
    const store: InstallStore = {
      get: (team) => Promise.resolve(installs.get(team)),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      issueState: () => Promise.resolve(),
      takeState: () => Promise.resolve(false),
    };
    const send: SlackFetch = (url, init) => {
      posts.push({ method: url.split("/api/")[1] ?? url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") ?? "" });
      return Promise.resolve(Response.json({ ok: true, ts: "1800000001.000100", messages: [] }));
    };
    const delivered: { account: string; sent: SlackEnvelope }[] = [];
    const handler = doorHandler({
      principals: principalResolver(links),
      mirror: { links, installs: { store, tokenKey: TOKEN_KEY }, send },
      deskOf: (account) => ({
        slackDeliver: (sent) => {
          delivered.push({ account, sent });
          return Promise.resolve("taken");
        },
      }),
      throttle: memoryThrottleStore(),
    });
    return { handler, posts, delivered };
  }

  it("delivers a linked sender's message to their own Sylo with the binding of the thread it came from", async () => {
    const { handler, delivered, posts } = await door(linked());
    await handler(message());
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.account).toBe(ACCOUNT_A);
    expect(delivered[0]?.sent.binding).toEqual({ teamId: TEAM_A, channel: "C0CHAN0001", threadRoot: "1800000000.000100", slackUser: "U0SAME0001" });
    expect(posts).toEqual([]);
  });

  it("answers an unlinked sender with the fixed line once, to them alone, and delivers nothing", async () => {
    const { handler, delivered, posts } = await door(linked());
    await handler(message({ user: "U0NOBODY01", text: "secret words" }));
    await handler(message({ user: "U0NOBODY01", text: "more secret words" }));
    expect(delivered).toEqual([]);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.method).toBe("chat.postEphemeral");
    expect(posts[0]?.body).toMatchObject({ user: "U0NOBODY01", channel: "C0CHAN0001", text: UNLINKED_LINE });
    expect(JSON.stringify(posts)).not.toContain("secret words");
    expect(posts[0]?.auth).toBe(`Bearer xoxb-${TEAM_A}-secret`);
  });

  it("delivers nothing for a Slack Connect guest, and for another person's Sylo says the fixed line without a turn", async () => {
    const { handler, delivered, posts } = await door(linked());
    await handler(message({ senderTeam: TEAM_B }));
    expect(delivered).toEqual([]);
    expect(posts).toHaveLength(1);
    await handler({
      kind: "other",
      eventId: "Ev0EVENT002",
      teamId: TEAM_A,
      channel: "C0CHAN0001",
      user: "U0SAME0001",
      senderTeam: TEAM_A,
      ts: "1800000000.000300",
    });
    expect(delivered).toEqual([]);
    expect(posts[1]?.body.text).toBe("Asking someone else's Sylo isn't available yet.");
  });
});
