// The work ledger over weeks, in workerd on the sealed store (client protocol rules 1033 to 1035): about 3,200 rows over 30 days in two chats stay readable by
// chat after the object restarts, a chat's closed rows are cut to its own at the store, and an erasure reaches rows closed weeks ago.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { CLOSED_AGE_MS, MAX_CLOSED_ROWS, type SaidFrom } from "@sylo/loop/work-ledger-store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { AskRow, LaneRow } from "@sylo/protocol/work-ledger";
import { describe, expect, it } from "vitest";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const DAY = 24 * 3_600_000;
const START = 1_800_000_000_000;
const ASKS = 600;
const LANES = 2600;
const SIDE = 20;
const saidNothing: SaidFrom = async () => undefined;

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

async function open(storage: DurableObjectStorage): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const decode = (text: string): Uint8Array => decodeBase64url(text) ?? new Uint8Array();
  const opened = await keys.openSession(decode(frame.intent), decode(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

const ask = (n: number, at: number, extra: Partial<AskRow> = {}): AskRow => ({
  kind: "ask",
  seqs: [n],
  seq: n,
  id: `a${n}`,
  words: `please do tk${n}x`,
  status: "done",
  lanes: [],
  again: 0,
  at,
  updated: at + 60_000,
  closedAt: at + 60_000,
  ...extra,
});
const lane = (id: string, at: number): LaneRow => ({
  kind: "lane",
  id,
  title: `Task ${id}`,
  status: "done",
  files: [],
  asks: [],
  at,
  updated: at + 60_000,
  endedAt: at + 60_000,
});

/** A month: 600 asks in the main chat and 2,600 tasks over 30 days, and a side chat of 20 asks closed on day 2. Ask n is message n. */
async function fill(store: SealedStore): Promise<void> {
  for (let n = 1; n <= ASKS; n += 1) {
    const at = START + Math.floor(((n - 1) / ASKS) * 30) * DAY + (n % 20) * 60_000;
    await store.workLedger.put(ask(n, at), at + 60_000);
    // 4 tasks for an ask, 5 for every third: 2,600 in all.
    for (let k = 0; k < 4 + (n % 3 === 0 ? 1 : 0); k += 1) {
      await store.workLedger.put(lane(`r${n}-${k}`, at + k), at + 60_000 + k);
    }
    if (n === 25) {
      for (let s = 1; s <= SIDE; s += 1) {
        await store.workLedger.put(ask(10_000 + s, at + s, { thread: "side", seqs: [20_000 + s], seq: 20_000 + s, words: `side sw${s}x` }), at + 60_000);
      }
    }
  }
}

describe("the work ledger over weeks, sealed", () => {
  it("keeps the rows of a month by chat, across a restart, and reads one chat's closed rows without the other's", { timeout: 300_000 }, async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await fill(store);
      const total = (await store.workLedger.counts()).closed;
      expect(total).toBe(ASKS + LANES + SIDE);
      // The object restarts: a fresh store over the same storage and keys.
      const restarted = new SealedStore(state.storage, await open(state.storage));
      const began = Date.now();
      const main = await restarted.workLedger.closed(MAX_CLOSED_ROWS, undefined);
      const tookMs = Date.now() - began;
      const side = await restarted.workLedger.closed(MAX_CLOSED_ROWS, "side");
      expect(main.length).toBe(total - SIDE);
      expect(main.filter((row) => row.kind === "ask").length).toBe(ASKS);
      expect(main.every((row) => row.thread === undefined)).toBe(true);
      expect(side.map((row) => row.thread)).toEqual(Array.from({ length: SIDE }, () => "side"));
      expect(tookMs).toBeLessThanOrEqual(2000);
      // Newest first, and a small limit is the newest of that chat.
      const newest = await restarted.workLedger.closed(3, undefined);
      expect(newest.map((row) => row.updated)).toEqual([...newest.map((row) => row.updated)].sort((a, b) => b - a));
      expect((await restarted.workLedger.closed(5, "nobody")).length).toBe(0);
      expect((await restarted.workLedger.get("a1"))?.kind).toBe("ask");
    });
  });

  it("erases rows closed weeks ago, by message and by thread, and ages a row out after a month", { timeout: 300_000 }, async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await fill(store);
      const before = (await store.workLedger.counts()).closed;
      // Message 1 was sent on day 1; its ask is long closed. Deleting it takes the ask whatever its age.
      expect(await store.workLedger.eraseMessage(1, saidNothing)).toBe(1);
      expect(await store.workLedger.get("a1")).toBeUndefined();
      // The side chat's rows were closed on day 2.
      expect(await store.workLedger.eraseThread("side", saidNothing)).toBeGreaterThanOrEqual(SIDE);
      expect(await store.workLedger.closed(MAX_CLOSED_ROWS, "side")).toEqual([]);
      expect((await store.workLedger.counts()).closed).toBe(before - 1 - SIDE);
      // A write a month after the last close ages out every row closed before then.
      const end = START + 30 * DAY;
      await store.workLedger.put(lane("late", end + CLOSED_AGE_MS), end + CLOSED_AGE_MS);
      expect((await store.workLedger.counts()).closed).toBeLessThan(before - 1 - SIDE);
    });
  });
});
