// The ideas desk in workerd with a real sealed store: the day's call asked for, the model scripted in its place, the host's sources faked. What the
// record keeps out of an idea, what the budget stops, what the call costs the day, and what the person's asks come to.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { SPEND_CAP_USD } from "@sylo/loop/feed-budget";
import { IDEA_CALL_MARGIN_USD } from "@sylo/loop/idea-budget";
import { IDEAS_RETRY_TOKENS, IDEAS_TOKENS } from "@sylo/loop/idea-choose";
import { taskRef, todoRef } from "@sylo/loop/idea-sources";
import type { LatelyInput } from "@sylo/loop/lately";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { type IdeaSources, IdeasDesk, type IdeasHost, nextLocalDay } from "./ideas.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { AssistantMessage, Message } from "./model/contract.ts";
import { SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";
import type { ToolModel } from "./turn-host.ts";

const person = new TestPerson();
const NOW = Date.UTC(2026, 9, 1, 7, 0);
const ROUND_COST = 0.004;

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

function bytes(encoded: string): Uint8Array {
  const decoded = decodeBase64url(encoded);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

async function open(storage: DurableObjectStorage): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

function reply(words: string, cost = ROUND_COST, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: words }],
    api: "test",
    provider: "test",
    model: "test",
    usage: {
      input: 1200,
      output: 900,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2100,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
    },
    stopReason,
    timestamp: 0,
  };
}

const text = (message: Message | undefined): string => (typeof message?.content === "string" ? message.content : "");

function idea(over: Record<string, unknown> = {}) {
  return {
    section: "time",
    icon: "newspaper",
    title: "I can draft your reply to Kunwar about the offsite budget",
    body: "His follow-up about the offsite budget is still unanswered. I'll have a short answer ready for you to read.",
    why: "I picked this because you wrote that Kunwar is waiting on the offsite figures.",
    does: [{ name: "A draft reply", line: "Short, in your voice, ready to read." }],
    basis: ["n1"],
    topic: "Replying",
    days: 3,
    ...over,
  };
}

const planOf = (...ideas: unknown[]) => `\`\`\`json\n${JSON.stringify({ ideas })}\n\`\`\``;

const LIFE: LatelyInput = {
  notes: [
    { id: 1, at: NOW - 86_400_000, by: "you", text: "Kunwar is waiting on the offsite budget figures" },
    { id: 2, at: NOW - 2 * 86_400_000, by: "you", text: "Blood test results came back normal", sensitive: true },
    { id: 3, at: NOW - 3 * 86_400_000, by: "you", text: "Saving for a house deposit in 2027" },
  ],
  todos: ["Order the party cake"],
  tasks: [],
  today: "2026-10-01",
  now: NOW,
  leaveOut: ["house"],
};

interface World {
  readonly desk: IdeasDesk;
  readonly store: SealedStore;
  readonly calls: (readonly Message[])[];
  readonly changes: { count: number };
  readonly clock: { now: number };
  readonly wakes: number[];
  readonly logs: { event: LogEvent; fields: LogFields }[];
  readonly flags: {
    busy: boolean;
    feedWorking: boolean;
    ready: boolean;
    sources: IdeaSources | undefined;
    model: ToolModel | undefined;
    failed: unknown[];
    /** The seqs of messages that are gone (their thread was erased). */
    gone: Set<number>;
  };
  /** Runs the queued round to its end, as the alarm does. */
  drive(): Promise<void>;
}

async function inWorld(
  answers: string[] | ((messages: readonly Message[]) => AssistantMessage),
  use: (world: World) => Promise<void>,
  host: Partial<IdeasHost> = {},
): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
    const store = new SealedStore(state.storage, await open(state.storage));
    const calls: (readonly Message[])[] = [];
    let given = 0;
    const model: ToolModel = async (messages) => {
      calls.push(messages);
      if (typeof answers === "function") {
        return answers(messages);
      }
      const answer = answers[Math.min(given, answers.length - 1)] ?? "";
      given += 1;
      return reply(answer);
    };
    const changes = { count: 0 };
    const clock = { now: NOW };
    const wakes: number[] = [];
    const logs: { event: LogEvent; fields: LogFields }[] = [];
    const flags: World["flags"] = {
      busy: false,
      feedWorking: false,
      ready: true,
      sources: {
        input: LIFE,
        tasks: [],
        remember: true,
        chats: [{ text: "I keep forgetting to call the dentist about my crown", at: NOW - 1000, seq: 7 }],
        connected: { mail: false, calendar: false },
      },
      model,
      failed: [],
      gone: new Set(),
    };
    let order: Promise<void> = Promise.resolve();
    const desk = new IdeasDesk({
      storage: state.storage,
      ideas: store.ideas,
      feed: store.feed,
      sources: async () => flags.sources,
      chatsExist: async (seqs) => new Set(seqs.filter((seq) => !flags.gone.has(seq))),
      serialize: (task) => {
        const run = order.then(task);
        order = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
      changed: () => {
        changes.count += 1;
      },
      model: () => flags.model,
      ready: () => flags.ready,
      wakeAt: (at) => {
        wakes.push(at);
      },
      failed: (error) => {
        flags.failed.push(error);
      },
      now: () => clock.now,
      zone: () => "UTC",
      busy: () => flags.busy,
      feedWorking: () => flags.feedWorking,
      log: (event, fields) => {
        logs.push({ event, fields });
      },
      ...host,
    });
    await use({ desk, store, calls, changes, clock, wakes, logs, flags, drive: () => desk.alarm(clock.now + 13 * 60_000) });
  });
}

describe("the day's call, from the ask to the ideas", () => {
  it("writes the ideas the model gave that rest on what it was shown, with the getting-started set beside them, and books the cost into the Feed's day", async () => {
    await inWorld([planOf(idea())], async ({ desk, store, drive, wakes, changes, logs }) => {
      expect(await desk.request()).toEqual({ started: true });
      expect(wakes).toEqual([NOW]);
      expect(desk.working).toBe(true);
      await drive();
      expect(desk.working).toBe(false);
      const live = await store.ideas.list({ limit: 20, liveAt: NOW });
      const mine = live.filter((each) => each.basis[0]?.kind !== "start");
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        title: "I can draft your reply to Kunwar about the offsite budget",
        topic: "Replying",
        state: "open",
        round: { localDate: "2026-10-01" },
        basis: [{ kind: "note", line: "From what you've told me: Kunwar is waiting on the offsite budget figures", ref: "n1" }],
      });
      expect(live.filter((each) => each.basis[0]?.kind === "start")).toHaveLength(5);
      // The day's count is the person's own ideas: the getting-started set beside them is not the day.
      expect((await store.ideas.state())?.newToday).toBe(1);
      const feed = await store.feed.state();
      expect(feed).toMatchObject({ day: "2026-10-01" });
      expect(feed?.spentTodayUsd).toBeCloseTo(ROUND_COST, 6);
      expect(changes.count).toBeGreaterThan(1);
      const run = logs.find((entry) => entry.event === "ideas.run")?.fields;
      expect(run).toMatchObject({ outcome: "done", asked: 1, written: 6, started: 5, cost_usd: ROUND_COST });
      // The log holds counts and codes, never a word of an idea or a note.
      expect(JSON.stringify(logs)).not.toMatch(/Kunwar|offsite|dentist/iu);
    });
  });

  it("shows the model no sensitive fact, no left-out topic and nothing from an import, and fences the data after a fixed instruction", async () => {
    await inWorld([planOf(idea())], async ({ desk, calls, drive }) => {
      await desk.request();
      await drive();
      const [system, user] = calls[0] ?? [];
      const asked = text(user);
      expect(text(system)).toContain("You write the ideas");
      expect(asked).toContain("Kunwar is waiting on the offsite budget figures");
      expect(asked).toContain("keep forgetting to call the dentist");
      expect(asked).toContain("Order the party cake");
      expect(asked).not.toMatch(/blood|house deposit/iu);
      expect(asked).toContain(["<have>", "[]", "</have>"].join("\n"));
    });
  });

  it("drops what the record refuses: an unseen basis, a missing field, a fact about a left-out topic", async () => {
    const plan = planOf(
      idea({ basis: ["n99"] }),
      idea({ title: "" }),
      idea({ body: "I can also look at the house deposit side of it." }),
      idea({ title: "I can reorganise the garage this weekend", body: "A short plan for the garage, from your note on Kunwar." }),
    );
    await inWorld([plan], async ({ desk, store, drive, logs }) => {
      await desk.request();
      await drive();
      const live = await store.ideas.list({ limit: 20, liveAt: NOW });
      // nothing else is judged: an idea that rests on a note it was shown stands, whatever its title says
      expect(live.filter((each) => each.basis[0]?.kind !== "start").map((each) => each.title)).toEqual(["I can reorganise the garage this weekend"]);
      expect(logs.find((entry) => entry.event === "ideas.run")?.fields).toMatchObject({
        outcome: "done",
        dropped_basis: 1,
        dropped_shape: 1,
        dropped_left_out: 1,
      });
    });
  });

  it("shows the model the titles it already made, and never offers one of them again the next day", async () => {
    const plan = planOf(idea());
    await inWorld([plan, plan], async ({ desk, store, drive, clock, calls, logs }) => {
      await desk.request();
      await drive();
      expect(text(calls[0]?.[1])).toContain(["<have>", "[]", "</have>"].join("\n"));
      // Once a day: a second ask on the same day is not taken, and the next day's is.
      expect(await desk.request()).toEqual({ started: false, reason: "fresh" });
      clock.now += 25 * 3_600_000;
      expect(await desk.request()).toEqual({ started: true });
      await drive();
      expect(text(calls[1]?.[1])).toContain('<have>\n["I can draft your reply to Kunwar about the offsite budget"]\n</have>');
      const own = (await store.ideas.list({ limit: 20, liveAt: clock.now })).filter((each) => each.basis[0]?.kind !== "start");
      expect(own).toHaveLength(1);
      expect(logs.filter((entry) => entry.event === "ideas.run").at(-1)?.fields).toMatchObject({ dropped_repeat: 1, written: 0 });
    });
  });

  it("asks once a day, and says the person's next local day for an ask that comes sooner", async () => {
    await inWorld([planOf(idea())], async ({ desk, drive, clock }) => {
      clock.now = Date.UTC(2026, 9, 1, 22, 30);
      await desk.request();
      await drive();
      const midnight = Date.UTC(2026, 9, 2);
      expect(await desk.request()).toEqual({ started: false, reason: "fresh" });
      expect(await desk.status()).toEqual({ generating: false, nextAt: midnight });
      clock.now = midnight;
      expect(await desk.request()).toMatchObject({ started: true });
    });
  });

  it("starts one round at a time", async () => {
    await inWorld([planOf(idea())], async ({ desk, drive }) => {
      const [one, two] = await Promise.all([desk.request(), desk.request()]);
      expect([one.started, two.started].sort()).toEqual([false, true]);
      await drive();
    });
  });

  it("gives up when the Feed has spent the day's money, without calling the model", async () => {
    await inWorld([planOf(idea())], async ({ desk, store, calls }) => {
      await store.feed.updateState((state) => ({ ...state, day: "2026-10-01", spentTodayUsd: SPEND_CAP_USD }), new Date(NOW).toISOString());
      expect(await desk.request()).toEqual({ started: false, reason: "spent" });
      expect(calls).toHaveLength(0);
    });
  });

  it("starts a new local day's counts over and the Feed's money with it", async () => {
    await inWorld([planOf(idea())], async ({ desk, store, drive, clock }) => {
      await store.feed.updateState((state) => ({ ...state, day: "2026-09-30", spentTodayUsd: SPEND_CAP_USD }), new Date(NOW).toISOString());
      expect(await desk.request()).toMatchObject({ started: true });
      await drive();
      expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(ROUND_COST, 6);
      expect(clock.now).toBe(NOW);
    });
  });

  it("without a model nothing is due", async () => {
    await inWorld([], async ({ desk, flags }) => {
      flags.model = undefined;
      expect(await desk.request()).toEqual({ started: false, reason: "unavailable" });
    });
  });

  it("gives way to the person's own work and to the Feed, keeping the round for the next alarm", async () => {
    await inWorld([planOf(idea())], async ({ desk, store, drive, flags, wakes, calls }) => {
      await desk.request();
      flags.busy = true;
      await drive();
      expect(calls).toHaveLength(0);
      expect(desk.working).toBe(true);
      expect(wakes.at(-1)).toBeGreaterThan(NOW);
      flags.busy = false;
      flags.feedWorking = true;
      await drive();
      expect(calls).toHaveLength(0);
      flags.feedWorking = false;
      await drive();
      expect(calls).toHaveLength(1);
      expect((await store.ideas.list({ limit: 20, liveAt: NOW })).length).toBeGreaterThan(0);
    });
  });

  it("writes only the getting-started ideas when the host can read nothing of the person", async () => {
    await inWorld([planOf(idea())], async ({ desk, store, drive, flags, calls, logs }) => {
      flags.sources = undefined;
      await desk.request();
      await drive();
      expect(calls).toHaveLength(0);
      const live = await store.ideas.list({ limit: 20, liveAt: NOW });
      expect(live.every((each) => each.basis[0]?.kind === "start")).toBe(true);
      expect(logs.find((entry) => entry.event === "ideas.run")?.fields).toMatchObject({ outcome: "locked", written: 5 });
    });
  });

  it("reports a model that throws, keeps the margin it set aside, and ends the round", async () => {
    await inWorld(
      () => {
        throw new Error("provider down");
      },
      async ({ desk, store, drive, flags, logs }) => {
        await desk.request();
        await drive();
        expect(flags.failed).toHaveLength(1);
        expect(desk.working).toBe(false);
        expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(IDEA_CALL_MARGIN_USD, 6);
        expect(logs.find((entry) => entry.event === "ideas.run")?.fields).toMatchObject({ outcome: "thrown" });
      },
    );
  });

  it("keeps the cost of a plan that is unusable (tried twice), and writes the getting-started set", async () => {
    await inWorld(["I could not think of anything."], async ({ desk, store, drive }) => {
      await desk.request();
      await drive();
      expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(2 * ROUND_COST, 6);
      expect((await store.ideas.list({ limit: 20, liveAt: NOW })).length).toBe(5);
    });
  });

  it("carries what it could not settle while the keys were gone to the next round", async () => {
    await inWorld([planOf(idea({ basis: ["n99"] })), planOf(idea())], async ({ desk, store, drive, calls, clock }) => {
      const original = store.feed.updateState.bind(store.feed);
      const lock: { on: boolean } = { on: false };
      let writes = 0;
      store.feed.updateState = async (apply, now) => {
        writes += 1;
        // the margin is set aside with the keys; they go before the call's cost is settled
        if (writes > 1 && lock.on) {
          throw new SealedStoreLocked();
        }
        return original(apply, now);
      };
      lock.on = true;
      await desk.request();
      await drive();
      expect(calls).toHaveLength(1);
      expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(IDEA_CALL_MARGIN_USD, 6);
      lock.on = false;
      // a retry of the call that wrote nothing, after its short gap: the unsettled difference (the cost less the margin) is added with its own margin, so the day holds both costs
      clock.now += 11 * 60_000;
      await desk.request();
      await drive();
      expect(calls).toHaveLength(2);
      expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(2 * ROUND_COST, 6);
    });
  });

  it("sets the call's margin aside before the call, so the Feed's booking already counts it", async () => {
    let held: SealedStore | undefined;
    let seen: number | undefined;
    await inWorld(
      [],
      async ({ desk, store, drive }) => {
        held = store;
        await desk.request();
        await drive();
        expect(seen).toBeCloseTo(IDEA_CALL_MARGIN_USD, 6);
        expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(ROUND_COST, 6);
      },
      {
        model: () => async () => {
          seen = (await held?.feed.state())?.spentTodayUsd;
          return reply(planOf(idea()));
        },
      },
    );
  });

  it("ends a round quietly when its call is stopped because the keys went, reporting nothing and keeping the margin it set aside", async () => {
    let called = false;
    const model: ToolModel = (_messages, options) =>
      new Promise<AssistantMessage>((_resolve, reject) => {
        called = true;
        options?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    await inWorld(
      [],
      async ({ desk, store, drive, flags, logs }) => {
        await desk.request();
        const driving = drive();
        await vi.waitFor(() => expect(called).toBe(true));
        desk.stop();
        await driving;
        expect(flags.failed).toEqual([]);
        expect(desk.working).toBe(false);
        // a call stopped may still have been billed: its margin was set aside before it was made, and stays
        expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(IDEA_CALL_MARGIN_USD, 6);
        expect(logs.find((entry) => entry.event === "ideas.run")?.fields).toMatchObject({ outcome: "stopped", cost_usd: 0 });
      },
      { model: () => model },
    );
  });

  it("tries a call that failed once more, and books both", async () => {
    let given = 0;
    await inWorld(
      () => {
        given += 1;
        return given === 1 ? reply("", 0, "error") : reply(planOf(idea()));
      },
      async ({ desk, store, drive, calls, logs }) => {
        await desk.request();
        await drive();
        expect(calls).toHaveLength(2);
        expect((await store.ideas.list({ limit: 20, liveAt: NOW })).filter((each) => each.basis[0]?.kind !== "start")).toHaveLength(1);
        expect(logs.find((entry) => entry.event === "ideas.run")?.fields).toMatchObject({ outcome: "done", written: 6 });
      },
    );
  });

  it("gives up on a call that says nothing for too long and asks again on the same model, in a larger room, with the provider left out", async () => {
    const asked: { retry?: true; maxTokens: number }[] = [];
    const model: ToolModel = (_messages, options) => {
      asked.push({ maxTokens: options.maxTokens, ...(options.retry === undefined ? {} : { retry: options.retry }) });
      if (asked.length > 1) {
        return Promise.resolve(reply(planOf(idea())));
      }
      // A stalled provider: nothing comes until the call is stopped.
      return new Promise<AssistantMessage>((resolve) => {
        options.signal?.addEventListener("abort", () => resolve(reply("", 0, "aborted")));
      });
    };
    await inWorld(
      [],
      async ({ desk, store, drive, logs }) => {
        await desk.request();
        await drive();
        expect(asked).toEqual([{ maxTokens: IDEAS_TOKENS }, { maxTokens: IDEAS_RETRY_TOKENS, retry: true }]);
        expect((await store.ideas.list({ limit: 20, liveAt: NOW })).filter((each) => each.basis[0]?.kind !== "start")).toHaveLength(1);
        expect(logs.find((entry) => entry.event === "ideas.run")?.fields).toMatchObject({ outcome: "done", written: 6 });
        // the stalled call keeps the margin set aside for it, the second settles at its cost
        expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(IDEA_CALL_MARGIN_USD + ROUND_COST, 6);
      },
      { model: () => model, callMs: 40 },
    );
  });

  it("has the getting-started ideas on the list while the model is still thinking, and the person's own above them", async () => {
    let during: string[] | undefined;
    let held: SealedStore | undefined;
    const model: ToolModel = async () => {
      during = (await held?.ideas.list({ limit: 20, liveAt: NOW }))?.map((each) => each.basis[0]?.kind ?? "");
      return reply(planOf(idea()));
    };
    await inWorld(
      [],
      async ({ desk, store, drive }) => {
        held = store;
        await desk.request();
        await drive();
        expect(during).toEqual(["start", "start", "start", "start", "start"]);
        const after = await store.ideas.list({ limit: 20, liveAt: NOW });
        expect(after.map((each) => each.basis[0]?.kind)).toHaveLength(6);
        // the person's own idea is the newest, so it is first
        expect(after[0]?.basis[0]?.kind).toBe("note");
      },
      { model: () => model },
    );
  });

  it("does not take an answer whose ideas all broke a rule for a failure to try again", async () => {
    await inWorld([planOf(idea({ basis: ["n99"] }))], async ({ desk, drive, calls }) => {
      await desk.request();
      await drive();
      expect(calls).toHaveLength(1);
    });
  });

  it("keeps a round the person's own work cut off for one more try, and is not read as an answer that failed", async () => {
    let calls = 0;
    const model: ToolModel = (_messages, options) => {
      calls += 1;
      if (calls > 1) {
        return Promise.resolve(reply(planOf(idea())));
      }
      // The model layer reports a stopped call as a reply with stop reason aborted, not as an error.
      return new Promise<AssistantMessage>((resolve) => {
        options?.signal?.addEventListener("abort", () => resolve(reply("", 0, "aborted")));
      });
    };
    await inWorld(
      [],
      async ({ desk, store, drive, flags, logs, wakes }) => {
        await desk.request();
        const driving = drive();
        await vi.waitFor(() => expect(calls).toBe(1));
        flags.busy = true;
        await driving;
        expect(logs.find((entry) => entry.event === "ideas.run")?.fields).toMatchObject({ outcome: "stopped" });
        // still on its way: the app reads `generating`, and the alarm is set for the next try
        expect(desk.working).toBe(true);
        expect(wakes.at(-1)).toBeGreaterThan(NOW);
        flags.busy = false;
        await drive();
        expect(desk.working).toBe(false);
        expect(calls).toBe(2);
        const mine = (await store.ideas.list({ limit: 20, liveAt: NOW })).filter((each) => each.basis[0]?.kind !== "start");
        expect(mine).toHaveLength(1);
        // the starters from the first try are not made twice
        expect((await store.ideas.list({ limit: 20, liveAt: NOW })).filter((each) => each.basis[0]?.kind === "start")).toHaveLength(5);
      },
      { model: () => model },
    );
  });

  it("gives up on a round cut off twice, with nothing of the person's own written, and takes the next ask soon", async () => {
    let calls = 0;
    const model: ToolModel = (_messages, options) =>
      new Promise<AssistantMessage>((resolve) => {
        calls += 1;
        options?.signal?.addEventListener("abort", () => resolve(reply("", 0, "aborted")));
      });
    await inWorld(
      [],
      async ({ desk, store, drive, flags, clock }) => {
        await desk.request();
        for (const want of [1, 2]) {
          const driving = drive();
          await vi.waitFor(() => expect(calls).toBe(want));
          flags.busy = true;
          await driving;
          flags.busy = false;
        }
        expect(desk.working).toBe(false);
        expect((await store.ideas.state())?.newToday).toBe(0);
        expect(await desk.request()).toEqual({ started: false, reason: "too_soon", nextAt: NOW + 10 * 60_000 });
        clock.now += 11 * 60_000;
        expect(await desk.request()).toMatchObject({ started: true });
      },
      { model: () => model },
    );
  });

  it("does not count the getting-started ideas as the day's: a round that made only those is a first round still, and its retry makes no second set", async () => {
    let answer = "I could not think of anything.";
    await inWorld(
      () => reply(answer),
      async ({ desk, store, drive, clock, calls }) => {
        await desk.request();
        await drive();
        expect((await store.ideas.state())?.newToday).toBe(0);
        // not "come back tomorrow": a list of three on offer, and the next ask taken after the short gap
        expect(await desk.status()).toEqual({ generating: false, nextAt: NOW + 10 * 60_000 });
        clock.now += 11 * 60_000;
        answer = planOf(idea());
        expect(await desk.request()).toEqual({ started: true });
        await drive();
        expect(calls).toHaveLength(3);
        const live = await store.ideas.list({ limit: 20, liveAt: clock.now });
        expect(live.filter((each) => each.basis[0]?.kind === "start")).toHaveLength(5);
        expect(live.filter((each) => each.basis[0]?.kind !== "start")).toHaveLength(1);
        expect((await store.ideas.state())?.newToday).toBe(1);
      },
    );
  });

  it("takes the starter for a news briefing back off the list when an idea of the round already covers it", async () => {
    const covers = idea({ why: "I picked this because you wanted a daily news briefing on the markets." });
    await inWorld([planOf(covers)], async ({ desk, store, drive, flags, changes }) => {
      flags.sources = { ...(flags.sources as IdeaSources), chats: [] };
      await desk.request();
      await drive();
      const keys = (await store.ideas.list({ limit: 20, liveAt: NOW })).map((each) => each.storyKey);
      expect(keys).not.toContain("start-news-brief");
      expect(keys).toContain("start-deals");
      expect(changes.count).toBeGreaterThan(0);
    });
    // Nothing of the round covers it, so the starter stays.
    await inWorld([planOf(idea())], async ({ desk, store, drive, flags }) => {
      flags.sources = { ...(flags.sources as IdeaSources), chats: [] };
      await desk.request();
      await drive();
      expect((await store.ideas.list({ limit: 20, liveAt: NOW })).map((each) => each.storyKey)).toContain("start-news-brief");
    });
  });

  it("drops the starter for a price they already watch whenever their own words name one, in a chat line they wrote, before or after it was made", async () => {
    const lines = [
      { text: "I'm waiting for the camera to drop below $400", at: NOW - 2000, seq: 8 },
      { text: "Can you set a price alert for the bike", at: NOW - 1000, seq: 9 },
    ];
    for (const line of lines) {
      // already named when the round begins: never made
      await inWorld([planOf(idea())], async ({ desk, store, drive, flags }) => {
        flags.sources = { ...(flags.sources as IdeaSources), chats: [line] };
        await desk.request();
        await drive();
        expect((await store.ideas.list({ limit: 20, liveAt: NOW })).map((each) => each.storyKey)).not.toContain("start-deals");
      });
    }
    // named after it was made: a later round takes it off the list
    await inWorld([planOf(idea())], async ({ desk, store, drive, flags, clock }) => {
      flags.sources = { ...(flags.sources as IdeaSources), chats: [] };
      await desk.request();
      await drive();
      expect((await store.ideas.list({ limit: 20, liveAt: NOW })).map((each) => each.storyKey)).toContain("start-deals");
      flags.sources = { ...(flags.sources as IdeaSources), chats: lines };
      clock.now += 25 * 60 * 60_000;
      await desk.request();
      await drive();
      expect((await store.ideas.list({ limit: 20, liveAt: clock.now })).map((each) => each.storyKey)).not.toContain("start-deals");
    });
  });

  it("does not offer to bring over another AI's memories once that is done or skipped", async () => {
    await inWorld([planOf(idea())], async ({ desk, store, drive, flags }) => {
      flags.sources = { ...(flags.sources as IdeaSources), imported: true };
      await desk.request();
      await drive();
      expect((await store.ideas.list({ limit: 20, liveAt: NOW })).map((each) => each.storyKey)).not.toContain("start-import");
    });
    await inWorld([planOf(idea())], async ({ desk, store, drive }) => {
      await desk.request();
      await drive();
      expect((await store.ideas.list({ limit: 20, liveAt: NOW })).map((each) => each.storyKey)).toContain("start-import");
    });
  });

  it("offers the morning brief of the inbox only while email is not connected, and keeps it stored once it is (the list hides it)", async () => {
    const keys = async (store: SealedStore) => (await store.ideas.list({ limit: 20, liveAt: NOW })).map((each) => each.storyKey);
    await inWorld([planOf(idea())], async ({ desk, store, drive, flags }) => {
      flags.sources = { ...(flags.sources as IdeaSources), connected: { mail: true, calendar: false } };
      await desk.request();
      await drive();
      expect(await keys(store)).not.toContain("start-email-brief");
      expect(await keys(store)).toContain("start-news-brief");
    });
    await inWorld([planOf(idea())], async ({ desk, store, drive, flags, clock }) => {
      await desk.request();
      await drive();
      expect(await keys(store)).toContain("start-email-brief");
      // connected after it was made: a later round leaves it stored, so the list can show it again the moment email is disconnected
      flags.sources = { ...(flags.sources as IdeaSources), connected: { mail: true, calendar: false } };
      clock.now += 25 * 60 * 60_000;
      await desk.request();
      await drive();
      expect((await store.ideas.list({ limit: 20, liveAt: clock.now })).map((each) => each.storyKey)).toContain("start-email-brief");
    });
  });

  it("tells the model whether email is connected", async () => {
    const canBlock = (email: boolean) => ["<can>", JSON.stringify({ email }), "</can>"].join("\n");
    await inWorld([planOf(idea())], async (world) => {
      await world.desk.request();
      await world.drive();
      expect(text(world.calls[0]?.[1])).toContain(canBlock(false));
    });
    await inWorld([planOf(idea())], async (world) => {
      world.flags.sources = { ...(world.flags.sources as IdeaSources), connected: { mail: true, calendar: false } };
      await world.desk.request();
      await world.drive();
      expect(text(world.calls[0]?.[1])).toContain(canBlock(true));
    });
  });

  it("keeps the first of two ideas with the same title in one answer", async () => {
    const plan = planOf(
      idea(),
      idea({ body: "Said again in other words about the offsite budget." }),
      idea({
        title: "I can list what to ask the dentist about your crown",
        basis: ["c7"],
        topic: "Questions",
        body: "You keep forgetting the dentist about your crown.",
      }),
    );
    await inWorld([plan], async ({ desk, store, drive, logs }) => {
      await desk.request();
      await drive();
      const mine = (await store.ideas.list({ limit: 20, liveAt: NOW })).filter((each) => each.basis[0]?.kind !== "start");
      expect(mine.map((each) => each.title).sort()).toEqual([
        "I can draft your reply to Kunwar about the offsite budget",
        "I can list what to ask the dentist about your crown",
      ]);
      expect(logs.find((entry) => entry.event === "ideas.run")?.fields).toMatchObject({ dropped_repeat: 1 });
    });
  });

  it("lets a stale queued round go, and gives up on one cut off once", async () => {
    await inWorld([planOf(idea())], async ({ desk, drive, clock, calls }) => {
      await desk.request();
      clock.now += 2 * 3_600_000;
      await drive();
      expect(calls).toHaveLength(0);
      expect(desk.working).toBe(false);
    });
  });
});

describe("what the person does with an idea", () => {
  async function withIdeas(use: (world: World, ids: string[]) => Promise<void>): Promise<void> {
    await inWorld([planOf(idea())], async (world) => {
      await world.desk.request();
      await world.drive();
      const ids = (await world.store.ideas.list({ limit: 20, liveAt: NOW })).map((each) => each.id);
      await use(world, ids);
    });
  }

  // an idea record made by hand: what a round of an earlier day left in the store
  const kept = (n: number, over: Record<string, unknown> = {}): import("@sylo/loop/idea-store").Idea => ({
    v: 1,
    id: `01M53ZZX40K05XQ85PB4R7J${String(n).padStart(3, "0")}`,
    section: "time",
    icon: "newspaper",
    title: `I can draft your reply to Kunwar number ${n} about the offsite budget`,
    body: "His follow-up about the offsite budget is still unanswered.",
    why: "You wrote that Kunwar is waiting on the offsite figures.",
    does: [{ name: "A draft reply", line: "Ready to read." }],
    basis: [{ kind: "note", line: "From what you've told me: Kunwar is waiting on the offsite budget figures", ref: "n1" }],
    topic: "Replying",
    storyKey: `story-${n}`,
    round: { id: "r-2026-09-30-1", localDate: "2026-09-30" },
    createdAt: new Date(NOW - n * 60_000).toISOString(),
    expiresAt: new Date(NOW + 5 * 86_400_000).toISOString(),
    state: "open",
    ...over,
  });
  const standing = async (store: SealedStore) => (await store.ideas.list({ limit: 50 })).map((each) => each.id);

  it("removes the ideas that rest on a fact since forgotten, marked sensitive, changed by someone else or about a topic now left out", async () => {
    await inWorld([], async ({ desk, store, flags, changes }) => {
      const quote = { kind: "chat" as const, line: "You said: “I keep forgetting to call”", ref: "c7" };
      await store.ideas.put(kept(1));
      await store.ideas.put(kept(2, { basis: [quote] }));
      await store.ideas.put(
        kept(3, {
          basis: [{ kind: "todo", line: "On your list: Order the party cake", ref: todoRef("Order the party cake") }],
          title: "I can find a cake shop for the birthday",
        }),
      );
      await desk.recheck();
      expect(await standing(store)).toHaveLength(3);
      const base = flags.sources as IdeaSources;
      const before = changes.count;
      // the thread of the chat line is erased
      flags.gone.add(7);
      await desk.recheck();
      expect((await standing(store)).sort()).toEqual([kept(1).id, kept(3).id].sort());
      expect(changes.count).toBeGreaterThan(before);
      // the fact is marked sensitive
      flags.sources = { ...base, input: { ...base.input, notes: base.input.notes.map((note) => (note.id === 1 ? { ...note, sensitive: true } : note)) } };
      await desk.recheck();
      expect(await standing(store)).toEqual([kept(3).id]);
      // a topic is left out that the idea's own words are about
      flags.sources = { ...base, input: { ...base.input, leaveOut: ["cake"] } };
      await desk.recheck();
      expect(await standing(store)).toEqual([]);
    });
  });

  it("removes the ideas of a fact someone else changed, and of one forgotten", async () => {
    await inWorld([], async ({ desk, store, flags }) => {
      await store.ideas.put(kept(1));
      const base = flags.sources as IdeaSources;
      flags.sources = { ...base, input: { ...base.input, notes: base.input.notes.map((note) => (note.id === 1 ? { ...note, by: "sylo" as const } : note)) } };
      await desk.recheck();
      expect(await standing(store)).toEqual([]);
      await store.ideas.put(kept(2));
      flags.sources = { ...base, input: { ...base.input, notes: base.input.notes.filter((note) => note.id !== 1) } };
      await desk.recheck();
      expect(await standing(store)).toEqual([]);
    });
  });

  it("keeps a chat idea whose message has left the window of recent messages, while the message itself is kept", async () => {
    await inWorld([], async ({ desk, store, flags }) => {
      await store.ideas.put(kept(2, { basis: [{ kind: "chat", line: "You said: “I keep forgetting to call”", ref: "c7" }] }));
      flags.sources = { ...(flags.sources as IdeaSources), chats: [] };
      await desk.recheck();
      expect(await standing(store)).toEqual([kept(2).id]);
      flags.gone.add(7);
      await desk.recheck();
      expect(await standing(store)).toEqual([]);
    });
  });

  it("removes a chat idea when remembering goes off, and a to-do or a task idea when the to-do or the task is gone", async () => {
    await inWorld([], async ({ desk, store, flags }) => {
      const base = flags.sources as IdeaSources;
      flags.sources = { ...base, tasks: [{ id: "run-1", title: "Compare laptop prices" }] };
      await store.ideas.put(kept(1, { basis: [{ kind: "chat", line: "You said: “I keep forgetting to call”", ref: "c7" }] }));
      await store.ideas.put(kept(2, { basis: [{ kind: "todo", line: "On your list: Order the party cake", ref: todoRef("Order the party cake") }] }));
      await store.ideas.put(kept(3, { basis: [{ kind: "task", line: "On your list: Compare laptop prices", ref: taskRef("run-1") }] }));
      await desk.recheck();
      expect(await standing(store)).toHaveLength(3);
      flags.sources = { ...(flags.sources as IdeaSources), remember: false };
      await desk.recheck();
      expect((await standing(store)).sort()).toEqual([kept(2).id, kept(3).id].sort());
      flags.sources = { ...(flags.sources as IdeaSources), input: { ...base.input, todos: [] } };
      await desk.recheck();
      expect(await standing(store)).toEqual([kept(3).id]);
      flags.sources = { ...(flags.sources as IdeaSources), tasks: [] };
      await desk.recheck();
      expect(await standing(store)).toEqual([]);
    });
  });

  it("writes nothing of a round whose basis was erased or forgotten while the model was thinking, and keeps the getting-started set", async () => {
    let flip: (() => void) | undefined;
    await inWorld(
      [],
      async ({ desk, store, drive, flags }) => {
        const base = flags.sources as IdeaSources;
        // the fact is forgotten during the call
        flip = () => {
          flags.sources = { ...base, input: { ...base.input, notes: base.input.notes.filter((note) => note.id !== 1) } };
        };
        await desk.request();
        await drive();
        const live = await store.ideas.list({ limit: 20, liveAt: NOW });
        expect(live.filter((each) => each.basis[0]?.kind !== "start")).toEqual([]);
        expect(live.filter((each) => each.basis[0]?.kind === "start")).toHaveLength(5);
      },
      {
        model: () => async () => {
          flip?.();
          return reply(planOf(idea()));
        },
      },
    );
  });

  it("does nothing while what the ideas rest on cannot be read", async () => {
    await inWorld([], async ({ desk, store, flags }) => {
      await store.ideas.put(kept(1));
      flags.sources = undefined;
      await desk.recheck();
      flags.ready = false;
      flags.sources = { input: { ...LIFE, notes: [] }, tasks: [], remember: true, chats: [], connected: { mail: false, calendar: false } };
      await desk.recheck();
      expect(await standing(store)).toEqual([kept(1).id]);
    });
  });

  it("shows the model no earlier idea about a topic the person now leaves out", async () => {
    await inWorld([planOf(idea())], async ({ desk, store, drive, calls, flags }) => {
      await store.ideas.put(
        kept(1, { title: "I can book your dermatologist follow-up", state: "dismissed", stateAt: new Date(NOW).toISOString(), storyKey: "derm" }),
      );
      await store.ideas.put(kept(2, { title: "I can plan your garden beds", storyKey: "garden" }));
      const base = flags.sources as IdeaSources;
      flags.sources = { ...base, input: { ...base.input, leaveOut: ["house", "dermatologist"] } };
      await desk.request();
      await drive();
      const asked = text(calls[0]?.[1]);
      expect(asked).toContain("garden beds");
      expect(asked.toLowerCase()).not.toContain("dermatologist");
    });
  });

  it("takes an idea up, turns it down and brings either back", async () => {
    await withIdeas(async ({ desk, store }, ids) => {
      const [first, second] = ids;
      expect(first && (await desk.setState(first, "chatted"))).toBe("changed");
      expect(second && (await desk.setState(second, "dismissed"))).toBe("changed");
      expect((await store.ideas.get(first ?? ""))?.state).toBe("chatted");
      expect((await store.ideas.get(second ?? ""))?.state).toBe("dismissed");
      expect(first && (await desk.setState(first, "chatted"))).toBe("already");
      expect(first && (await desk.setState(first, "open"))).toBe("changed");
      expect(second && (await desk.setState(second, "open"))).toBe("changed");
      expect((await store.ideas.get(first ?? ""))?.state).toBe("open");
      expect((await store.ideas.get(second ?? ""))?.state).toBe("open");
    });
  });

  it("takes a thumb up or down, and a thumb taken back leaves nothing", async () => {
    await withIdeas(async ({ desk, store, changes }, ids) => {
      const [first] = ids;
      const before = changes.count;
      expect(first && (await desk.rate(first, "up"))).toBe("changed");
      expect(changes.count).toBeGreaterThan(before);
      expect((await store.ideas.get(first ?? ""))?.rating).toBe("up");
      expect(first && (await desk.rate(first, "up"))).toBe("already");
      expect(first && (await desk.rate(first, "down"))).toBe("changed");
      expect((await store.ideas.get(first ?? ""))?.rating).toBe("down");
      expect(first && (await desk.rate(first, "none"))).toBe("changed");
      expect((await store.ideas.get(first ?? ""))?.rating).toBeUndefined();
    });
  });

  it("says missing for an idea that is not kept, and changes nothing", async () => {
    await withIdeas(async ({ desk }) => {
      expect(await desk.setState("0".repeat(26), "dismissed")).toBe("missing");
      expect(await desk.rate("0".repeat(26), "up")).toBe("missing");
    });
  });

  it("shows the next day's call what was turned down, so it is not offered again", async () => {
    await withIdeas(async ({ desk, store, drive, clock, calls }, ids) => {
      const mine = (await store.ideas.list({ limit: 20 })).find((each) => each.basis[0]?.kind === "note");
      expect(mine && (await desk.setState(mine.id, "dismissed"))).toBe("changed");
      expect(ids.length).toBeGreaterThan(0);
      clock.now += 25 * 3_600_000;
      await desk.request();
      await drive();
      expect(text(calls.at(-1)?.[1])).toMatch(/<declined>\n\["I can draft your reply to Kunwar/u);
    });
  });
});

describe("the next local day", () => {
  it("is the first minute of the next date in the person's zone", () => {
    const at = Date.UTC(2026, 9, 1, 22, 30);
    expect(new Date(nextLocalDay(at, "UTC")).toISOString()).toBe("2026-10-02T00:00:00.000Z");
    expect(new Date(nextLocalDay(at, "Asia/Tokyo")).toISOString()).toBe("2026-10-02T15:00:00.000Z");
  });
});

describe("what a no costs, and a full list", () => {
  const Day = 86_400_000;
  // an idea record made by hand, `age` days old with a life of `life` days
  const made = (n: number, age: number, life = 14, over: Record<string, unknown> = {}): import("@sylo/loop/idea-store").Idea => ({
    v: 1,
    id: `01M53ZZX40K05XQ85PB4R7K${String(n).padStart(3, "0")}`,
    section: "time",
    icon: "newspaper",
    title: `I can sort out thing number ${n} on your list for the week`,
    body: `Item ${n} is still open on your list.`,
    why: "It has been open for a while.",
    does: [{ name: "A short plan", line: "Ready to read." }],
    basis: [{ kind: "note", line: "From what you've told me: a thing", ref: `n${n}` }],
    topic: `Topic ${n}`,
    storyKey: `story-${n}`,
    round: { id: "r-2026-09-20-1", localDate: "2026-09-20" },
    createdAt: new Date(NOW - age * Day).toISOString(),
    expiresAt: new Date(NOW - age * Day + life * Day).toISOString(),
    state: "open",
    ...over,
  });

  it("asks for no more when twelve of the person's own ideas are on offer, and does when there are eleven", async () => {
    const subjects = [
      "garage door",
      "passport",
      "dentist",
      "tax return",
      "birthday present",
      "boiler",
      "flight",
      "gym",
      "garden",
      "insurance",
      "library book",
      "bike",
    ];
    const different = (n: number) =>
      made(n, 1, 14, {
        title: `I can look into the ${subjects[n - 1]} for you`,
        body: `Nothing has moved on the ${subjects[n - 1]} yet.`,
        topic: `${subjects[n - 1]}`,
        storyKey: `subject-${n}`,
      });
    await inWorld([planOf(idea())], async ({ desk, store }) => {
      for (let n = 1; n <= 12; n += 1) {
        await store.ideas.put(different(n));
      }
      expect(await desk.request()).toEqual({ started: false, reason: "fresh" });
    });
    await inWorld([planOf(idea())], async ({ desk, store }) => {
      for (let n = 1; n <= 11; n += 1) {
        await store.ideas.put(different(n));
      }
      expect(await desk.request()).toMatchObject({ started: true });
    });
  });

  it("keeps a no for months, so a turned-down idea is still remembered after a fresh one of its age has gone", async () => {
    await inWorld([], async ({ desk, store, clock }) => {
      await store.ideas.put(made(1, 0));
      await store.ideas.put(made(2, 0));
      expect(await desk.setState(made(1, 0).id, "dismissed")).toBe("changed");
      clock.now = NOW + 100 * Day;
      await store.ideas.prune(clock.now);
      const held = await store.ideas.list({ limit: 20 });
      expect(held.map((each) => each.id)).toEqual([made(1, 0).id]);
      expect(held[0]?.state).toBe("dismissed");
      await store.ideas.prune(NOW + 200 * Day);
      expect(await store.ideas.list({ limit: 20 })).toEqual([]);
    });
  });

  it("does not offer a turned-down idea again months later, and tells the model it was turned down for a quarter", async () => {
    const title = "I can sort out thing number 1 on your list for the week";
    const again = idea({ title, basis: ["n1"] });
    for (const days of [80, 100]) {
      await inWorld([planOf(again)], async ({ desk, store, drive, clock, calls }) => {
        await store.ideas.put(made(1, 0, 14, { title }));
        await desk.setState(made(1, 0).id, "dismissed");
        clock.now = NOW + days * Day;
        await desk.request();
        await drive();
        // the model is told of a no for 90 days; code keeps the idea from coming back for longer, by the record it keeps of it
        expect(text(calls.at(-1)?.[1]).includes(`<declined>\n["${title}"`), `told at ${days} days`).toBe(days < 90);
        const live = await store.ideas.list({ limit: 20, liveAt: clock.now });
        expect(
          live.map((each) => each.title),
          `offered again at ${days} days`,
        ).not.toContain(title);
        // the round pruned the store, and the no is still on record
        expect((await store.ideas.list({ limit: 20 })).find((each) => each.id === made(1, 0).id)?.state, `kept at ${days} days`).toBe("dismissed");
      });
    }
  });
});
