import type { Message } from "@earendil-works/pi-ai";
import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import type { StreamFn } from "./agent-run.ts";
import { Turns } from "./chats.ts";
import { UNSAID_LINE, unsaidIn } from "./history.ts";
import type { Committed, PersonRecord } from "./store.ts";
import { type MemoryStore, memoryStore, readingModel, textOf } from "./testing.ts";
import type { TurnsHost } from "./turns.ts";
import { OWN_COMPACT_AT_TOKENS, type SummaryRequest, summaryLeavesOut, WorkKeeper } from "./work-history.ts";

// A note the person removed takes the messages it was said in out of every later turn's history of that chat, by their seqs (the edge's record), and a
// put-back brings them back: "my usual is an oat milk cortado", then "forget my coffee order", then "what's my usual?" must not find it in the chat itself.

interface Clock {
  readonly ran: string[];
}

const FACT = "oat milk cortado";

const webSearch = defineCommand(
  {
    namespace: "web",
    action: "search",
    summary: "Search the web.",
    gate: "read",
    flags: [{ name: "query", type: "string", description: "What to search for.", required: true, maxLength: 400 }],
    output: { maxChars: 2_000 },
    examples: [{ command: 'sylo web search --query "cafes"', description: "A search." }],
  },
  async (flags, call: Call<Clock>) => {
    call.ctx.ran.push(`web search ${flags.query}`);
    return `Three cafes near them serve an ${FACT}.`;
  },
);

const commandLine = CommandLine.build([defineNamespace<Clock>({ name: "web", summary: "The web." }, [webSearch])]);

interface Harness {
  readonly store: MemoryStore;
  readonly requests: SummaryRequest[];
  /** The seqs the host answers `unsaid` with, as the edge's record of removed notes would. */
  readonly unsaid: Set<number>;
  send(text: string, replyTo?: PersonRecord["replyTo"]): Promise<void>;
  ended(count: number): Promise<void>;
}

function harness(model: StreamFn, keepsWork: boolean, overrides: Partial<TurnsHost<Clock>> = {}): Harness {
  const store = memoryStore();
  const requests: SummaryRequest[] = [];
  const unsaid = new Set<number>();
  let now = 0;
  let ids = 0;
  let clients = 0;
  let ends = 0;
  let scheduled: number | undefined;
  const host: TurnsHost<Clock> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model,
    tool: () => ({ commandLine, ctx: { ran: [] } }),
    send: () => undefined,
    serialize: (task) => task(),
    turning: () => undefined,
    now: () => now,
    newId: () => `m${++ids}`,
    driveAt: (at) => {
      scheduled = at;
    },
    routeAt: (at) => {
      scheduled = at;
    },
    ended: () => {
      ends += 1;
    },
    workOf: () => ({ outside: false, sensitive: false }),
    sensitiveWork: () => false,
    sensitiveFloor: () => 0,
    outsideIn: () => false,
    compactAt: () => OWN_COMPACT_AT_TOKENS,
    summarise: () => async (request) => {
      requests.push(request);
      return `## Critical Context\n${request.prompt.includes(FACT) ? `Their usual is an ${FACT}.` : "Talk about the trip."}`;
    },
    unsaid: async (thread) => (thread === undefined ? [...unsaid] : []),
    ...overrides,
  };
  const turns = new Turns(host, keepsWork ? { keepsWork: true } : {});
  const drive = async (): Promise<void> => {
    await expect.poll(() => scheduled).toBeDefined();
    now = Math.max(now, scheduled ?? now) + 1;
    scheduled = undefined;
    void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    store,
    requests,
    unsaid,
    send: async (text, replyTo) => {
      const message: PersonRecord = { from: "person", text, clientMessageId: `client-${++clients}`, ...(replyTo === undefined ? {} : { replyTo }) };
      const stored = await store.transcript.admit(message, now);
      turns.admit(stored.message);
      await drive();
    },
    ended: async (count) => {
      await expect.poll(() => ends).toBeGreaterThanOrEqual(count);
      await turns.compacted();
    },
  };
}

const said = (messages: readonly Message[], text: string): boolean => messages.some((message) => JSON.stringify(message).includes(text));

/** The seqs of the first exchange: the person's message and the replies after it, until their next one. */
async function firstExchange(store: MemoryStore): Promise<number[]> {
  const { messages } = await store.transcript.newest(undefined, 20);
  const next = messages.find((message) => message.seq > 1 && message.from === "person")?.seq ?? Number.POSITIVE_INFINITY;
  return messages.filter((message) => message.seq < next).map((message) => message.seq);
}

describe("a message a removed note was said in, in a later turn's history", () => {
  test.for([true, false])("reads as one fixed line in its place, and a put-back brings its words back (keeps its work: %s)", async (keepsWork) => {
    const model = readingModel((_results, n) => ({ text: [n === 1 ? `Noted: your usual is an ${FACT}.` : `Reply ${n}.`] }));
    const sylo = harness(model.streamFn, keepsWork);
    await sylo.send(`My usual coffee order is an ${FACT}.`);
    await sylo.ended(1);
    for (const seq of await firstExchange(sylo.store)) {
      sylo.unsaid.add(seq);
    }
    await sylo.send("What's my usual coffee order?");
    await sylo.ended(2);
    const asked = model.calls.at(-1)?.messages ?? [];
    expect(said(asked, FACT)).toBe(false);
    // Both sides keep their place: the turn-taking reads as it was.
    expect(asked.filter((message) => textOf(message).includes(UNSAID_LINE)).map((message) => message.role)).toEqual(["user", "assistant"]);
    sylo.unsaid.clear();
    await sylo.send("And now?");
    await sylo.ended(3);
    expect(said(model.calls.at(-1)?.messages ?? [], FACT)).toBe(true);
  });

  test("takes the commands and results of the turn that answered it out of the replay", async () => {
    const model = readingModel((results, n) =>
      n === 1 && results.length === 0 ? { commands: [`sylo web search --query "${FACT} near me"`] } : { text: [`Reply ${n}.`] },
    );
    const sylo = harness(model.streamFn, true);
    await sylo.send(`My usual is an ${FACT}, find me a cafe that does one.`);
    await sylo.ended(1);
    await sylo.send("Thanks.");
    await sylo.ended(2);
    // Replayed while nothing was removed.
    expect(said(model.calls.at(-1)?.messages ?? [], FACT)).toBe(true);
    for (const seq of await firstExchange(sylo.store)) {
      sylo.unsaid.add(seq);
    }
    await sylo.send("What's my usual?");
    await sylo.ended(3);
    expect(said(model.calls.at(-1)?.messages ?? [], FACT)).toBe(false);
  });

  test("drops a summary made over it, and the next summary is made without it", async () => {
    const model = readingModel((_results, n) => ({ text: [`Reply ${n}: ${"talking about the trip ".repeat(60)}`] }));
    const sylo = harness(model.streamFn, true);
    await sylo.send(`My usual coffee order is an ${FACT}.`);
    await sylo.ended(1);
    const keeper = new WorkKeeper(sylo.store.checkpoints);
    await keeper.summarised(undefined, { text: `Their usual is an ${FACT}.`, upTo: 2, floor: 0, time: 0 });
    for (const seq of await firstExchange(sylo.store)) {
      sylo.unsaid.add(seq);
    }
    await sylo.send("What's my usual coffee order?");
    await sylo.ended(2);
    expect(said(model.calls.at(-1)?.messages ?? [], FACT)).toBe(false);
    expect((await keeper.read(undefined)).summary).toBeUndefined();
    let turn = 2;
    while ((await keeper.read(undefined)).summary === undefined && turn < 40) {
      turn += 1;
      await sylo.send(`Message ${turn}: ${"more about the trip ".repeat(40)}`);
      await sylo.ended(turn);
    }
    const summary = (await keeper.read(undefined)).summary;
    expect(summary?.unsaid).toEqual([...sylo.unsaid].sort((a, b) => a - b));
    expect(sylo.requests.some((request) => request.prompt.includes(FACT))).toBe(false);
    expect(summary?.text).not.toContain(FACT);
    // It stands while the same messages are left out, and goes once a put-back changes them.
    expect(summary !== undefined && summaryLeavesOut(summary, sylo.unsaid)).toBe(true);
    expect(summary !== undefined && summaryLeavesOut(summary, new Set())).toBe(false);
  }, 60_000);

  test("a host that cannot say leaves the history as it is, and says so", async () => {
    const model = readingModel((_results, n) => ({ text: [`Reply ${n}.`] }));
    const failed: unknown[] = [];
    const sylo = harness(model.streamFn, true, {
      unsaid: async () => {
        throw new Error("locked");
      },
      failed: (error) => failed.push(error),
    });
    await sylo.send(`My usual coffee order is an ${FACT}.`);
    await sylo.ended(1);
    await sylo.send("What's my usual coffee order?");
    await sylo.ended(2);
    expect(said(model.calls.at(-1)?.messages ?? [], FACT)).toBe(true);
    expect(failed.length).toBeGreaterThan(0);
  });
});

describe("a reply to a message a removed note was said in", () => {
  // Out of the history the turn reads, near enough to be among the latest it looks through, and so far back that it is read by its id.
  test.for([80, 600])("gives the turn the words they quote and none of the rest, %s messages later", async (later) => {
    const model = readingModel((_results, n) => ({ text: [`Reply ${n}.`] }));
    const sylo = harness(model.streamFn, false);
    await sylo.send(`My usual, since the spring, is an ${FACT}.`);
    await sylo.ended(1);
    for (let n = 0; n < later; n += 1) {
      await sylo.store.transcript.commit({ from: "sylo", text: `Note ${n}.`, messageId: `n-${n}` }, n);
    }
    const reply = ["> My usual\n\nGet me that", { messageId: "client-1", quote: "My usual" }] as const;
    await sylo.send(...reply);
    await sylo.ended(2);
    expect(said(model.calls.at(-1)?.messages ?? [], FACT)).toBe(true);
    for (const seq of await firstExchange(sylo.store)) {
      sylo.unsaid.add(seq);
    }
    sylo.unsaid.add(1);
    await sylo.send(...reply);
    await sylo.ended(3);
    const asked = model.calls.at(-1)?.messages ?? [];
    expect(said(asked.slice(-1), "My usual")).toBe(true);
    expect(said(asked, FACT)).toBe(false);
  });
});

describe("unsaidIn", () => {
  test("replaces only the messages at the seqs given, their attachments and quoted reply with their words", () => {
    const person = {
      from: "person",
      text: `my usual is an ${FACT}`,
      clientMessageId: "c1",
      attachments: [{ id: "a1", name: "menu.jpg", mime: "image/jpeg", size: 10 }],
      replyTo: { messageId: "s0", quote: FACT },
      seq: 1,
      at: 1,
    } as unknown as Committed;
    const reply = { from: "sylo", text: `Noted: ${FACT}.`, messageId: "s1", seq: 2, at: 2 } as Committed;
    const other = { from: "sylo", text: "Anything else?", messageId: "s2", seq: 3, at: 3 } as Committed;
    const out = unsaidIn([person, reply, other], new Set([1, 2]));
    expect(JSON.stringify(out)).not.toContain(FACT);
    expect(JSON.stringify(out)).not.toContain("menu.jpg");
    expect(out.map((message) => message.seq)).toEqual([1, 2, 3]);
    expect(out[2]).toBe(other);
    expect(unsaidIn([person], new Set())).toEqual([person]);
  });
});
