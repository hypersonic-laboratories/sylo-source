// The retrieval eval for a search of days (docs/architecture/memory-search.md, "A search of days"), on the real desk in workerd over a sealed store: twenty
// synthetic accounts of nine months of everyday events, and the questions "what did I do last week", "what did I do in <month>" and "what did I do on
// my trip". The model's part (turning the question into days) is not run here: the days are given, as the command takes them. The bar is the share of the
// period's events that the top of the answer holds, against the same question asked by meaning alone.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { MemoryIndexDesk, type MemoryIndexHost } from "./memory-index-desk.ts";
import type { Embedded, Embedder } from "./model/embed.ts";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { CountingSealer } from "./test-sealer.ts";

const DAY = 86_400_000;
const TODAY = Date.UTC(2026, 10, 3);
const iso = (at: number): string => new Date(at).toISOString().slice(0, 10);
const EVENTS = [
  "You had dinner with Maya at a Thai place.",
  "You went to the dentist for a cleaning.",
  "You ran 10 km along the river.",
  "You fixed the kitchen tap.",
  "You watched a documentary about octopuses.",
  "You bought new running socks.",
  "You baked sourdough.",
  "You called the bank about a fee.",
  "You repotted the basil.",
  "You took Pepper to the vet for her shots.",
  "You went to a jazz concert.",
  "You had a job interview at Globex.",
  "You visited your parents for the weekend.",
  "You started reading a thriller novel.",
  "You got a haircut.",
  "You went climbing with Sam.",
  "You signed the lease renewal.",
  "You hosted a board game night.",
  "You went to a friend's wedding.",
  "You had a performance review at work.",
  "You booked a car service for the Subaru.",
  "You went to the farmers market.",
  "You tried a new ramen shop.",
  "You went to a yoga class.",
  "You helped Mia with her science project.",
  "You took Leo to swimming lessons.",
  "You cleaned out the garage.",
  "You went to a museum exhibition on Monet.",
  "You had a video call with an old school friend.",
  "You paid the quarterly taxes.",
  "You went to a baseball game.",
  "You bought a new laptop.",
];

/** A stand-in for the model: each word points its own way, so a question's words say nothing of when an event was. */
class WordEmbedder implements Embedder {
  model = "fake/embedding";
  async embed(texts: readonly string[]): Promise<Embedded> {
    const vectors = texts.map((text) => {
      const vector = new Float32Array(INDEX_DIM);
      for (const word of text
        .toLowerCase()
        .split(/[^a-z0-9]+/u)
        .filter((each) => each.length > 2)) {
        let hash = 7;
        for (const char of word) {
          hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003;
        }
        const at = hash % INDEX_DIM;
        vector[at] = (vector[at] ?? 0) + 1;
      }
      return vector;
    });
    return { vectors, tokens: texts.length * 5, costUsd: 0 };
  }
}

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

interface Account {
  readonly events: readonly { readonly text: string; readonly at: number }[];
  readonly questions: readonly { readonly name: "last week" | "a month" | "a trip"; readonly from: string; readonly to: string }[];
}

/** How many events a day holds: one on 45 in 100, two on a quarter of the rest, else none. */
function eventsOn(next: () => number): number {
  if (next() < 0.45) {
    return 1;
  }
  return next() < 0.25 ? 2 : 0;
}

/** Events on most of 280 days, and the three periods asked about. */
function account(seed: number): Account {
  const next = rng(seed);
  const events: { text: string; at: number }[] = [];
  for (let back = 280; back >= 1; back--) {
    const count = eventsOn(next);
    for (let each = 0; each < count; each++) {
      events.push({ text: EVENTS[Math.floor(next() * EVENTS.length)] as string, at: TODAY - back * DAY });
    }
  }
  const monday = TODAY - ((new Date(TODAY).getUTCDay() + 6) % 7) * DAY - 7 * DAY;
  const tripStart = monday - (6 + Math.floor(next() * 24)) * 7 * DAY;
  const probe = new Date(TODAY - (60 + Math.floor(next() * 150)) * DAY);
  const first = Date.UTC(probe.getUTCFullYear(), probe.getUTCMonth(), 1);
  const last = Date.UTC(probe.getUTCFullYear(), probe.getUTCMonth() + 1, 0);
  return {
    events,
    questions: [
      { name: "last week" as const, from: iso(monday), to: iso(monday + 6 * DAY) },
      { name: "a month" as const, from: iso(first), to: iso(last) },
      { name: "a trip" as const, from: iso(tripStart), to: iso(tripStart + 4 * DAY) },
    ],
  };
}

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

const WORDS = { "last week": "last week", "a month": "in that month", "a trip": "on my trip" } as const;

interface Tally {
  ranged: number;
  plain: number;
  total: number;
}

/** Keeps the account's events as notes in a sealed store, with the days they were said, and indexes them. */
async function filled(state: DurableObjectState, kept: Account): Promise<{ readonly desk: MemoryIndexDesk; readonly wanted: Map<string, Set<number>> }> {
  const sealer = new CountingSealer();
  const store = new SealedStore(state.storage, sealer);
  let now = TODAY + DAY;
  const host: MemoryIndexHost = {
    storage: state.storage,
    index: store.memoryIndex,
    transcript: store.transcript,
    notes: store.notes,
    embedder: () => new WordEmbedder(),
    ready: () => sealer.unlocked,
    turning: () => false,
    serialize: (task) => task(),
    keeping: async () => ({ state: "default" as const }),
    wakeAt: () => undefined,
    keepAlive: () => undefined,
    failed: (error) => {
      throw error;
    },
    now: () => (now += 1),
    log: () => undefined,
  };
  const desk = new MemoryIndexDesk(host);
  const wanted = new Map<string, Set<number>>();
  for (const event of kept.events) {
    const note = await store.notes.add(event.text, event.at, { outside: false, day: iso(event.at) });
    for (const question of kept.questions.filter((each) => iso(event.at) >= each.from && iso(event.at) <= each.to)) {
      wanted.set(question.name, (wanted.get(question.name) ?? new Set()).add(note.id));
    }
  }
  for (let pass = 0; pass < 8; pass++) {
    await desk.run();
  }
  return { desk, wanted };
}

/** What a question's answer holds of the period's events, with days and by meaning alone. */
async function asked(desk: MemoryIndexDesk, question: Account["questions"][number], wanted: ReadonlySet<number>): Promise<Tally> {
  // A week and a trip are read from the top 8; a month is a longer list, which the command's --limit 50 asks for.
  const query = `What did I do ${WORDS[question.name]}?`;
  const range = {
    from: question.from,
    to: question.to,
    fromAt: Date.parse(`${question.from}T00:00:00Z`),
    beforeAt: Date.parse(`${question.to}T00:00:00Z`) + DAY,
  };
  const ranged = await desk.search({ query, sources: "notes", limit: question.name === "a month" ? 50 : 8, readsSensitive: false, range });
  const plain = await desk.search({ query, sources: "notes", limit: 8, readsSensitive: false });
  return {
    total: wanted.size,
    ranged: ranged.notes.filter((note) => wanted.has(note.id)).length,
    plain: plain.notes.filter((note) => wanted.has(note.id)).length,
  };
}

describe("what did I do last week, in a month, on a trip", () => {
  it("a search of days holds the period's events where meaning alone holds almost none", async () => {
    const tally = new Map<string, Tally>();
    for (let seed = 201; seed < 221; seed++) {
      const kept = account(seed);
      await runInDurableObject(anyStorage(), async (_instance, state) => {
        const { desk, wanted } = await filled(state, kept);
        for (const question of kept.questions) {
          const events = wanted.get(question.name);
          if (events !== undefined) {
            const got = await asked(desk, question, events);
            const row = tally.get(question.name) ?? { ranged: 0, plain: 0, total: 0 };
            tally.set(question.name, { ranged: row.ranged + got.ranged, plain: row.plain + got.plain, total: row.total + got.total });
          }
        }
      });
    }
    const share = (name: string, arm: "ranged" | "plain"): number => (tally.get(name)?.[arm] ?? 0) / (tally.get(name)?.total ?? 1);
    // biome-ignore lint/suspicious/noConsole: the eval's tally is its result, read from the run's log into docs/architecture/memory-search.md.
    console.info(`range eval tally ${JSON.stringify([...tally])}`);
    // By meaning alone, last week found 4 of 117 events. With the days, the top 8 holds nearly all of them: a few busy weeks hold more than 8.
    expect(tally.get("last week")?.total).toBeGreaterThanOrEqual(100);
    expect(share("last week", "ranged")).toBeGreaterThanOrEqual(110 / 117);
    expect(share("a trip", "ranged")).toBeGreaterThanOrEqual(110 / 117);
    expect(share("a month", "ranged")).toBeGreaterThanOrEqual(0.99);
    expect(share("last week", "plain")).toBeLessThan(0.3);
    expect(share("a month", "plain")).toBeLessThan(0.2);
  }, 120_000);
});
