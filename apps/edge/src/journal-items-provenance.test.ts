// The Journal's provenance (#2078): what the transaction that removes a source can rely on, and the
// property suite over random sequences of writes, deletions, erasures and key losses.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { JournalItem } from "@sylo/loop/journal-items-store";
import type { Run } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { localDay } from "./journal.ts";
import { type Asked, HOUR, hold, MIN, owed, type Rig, rigIn } from "./journal-items-rig.ts";
import { syloStub } from "./sylo.ts";

describe("what a transaction of the object's storage rolls back", () => {
  it("rolls back a kv write and a row together when the transaction throws, and keeps both when it does not", async () => {
    await runInDurableObject(syloStub(env, "prov-kv-rollback"), async (_instance, state) => {
      const { storage } = state;
      storage.sql.exec("CREATE TABLE IF NOT EXISTS probe (n INTEGER PRIMARY KEY)");
      storage.kv.put("probe.epoch", 1);
      expect(() =>
        storage.transactionSync(() => {
          storage.kv.put("probe.epoch", 2);
          storage.kv.put("probe.rows", [{ day: "2026-10-15" }]);
          storage.sql.exec("INSERT INTO probe (n) VALUES (1)");
          throw new Error("thrown after the writes");
        }),
      ).toThrow("thrown after the writes");
      expect(storage.kv.get("probe.epoch")).toBe(1);
      expect(storage.kv.get("probe.rows")).toBeUndefined();
      expect(storage.sql.exec("SELECT count(*) AS held FROM probe").one().held).toBe(0);
      storage.transactionSync(() => {
        storage.kv.put("probe.epoch", 3);
        storage.sql.exec("INSERT INTO probe (n) VALUES (2)");
      });
      expect(storage.kv.get("probe.epoch")).toBe(3);
      expect(storage.sql.exec("SELECT count(*) AS held FROM probe").one().held).toBe(1);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The property suite (G13): random sequences of what a person and the object do, against an adversarial model, and what must hold after every step.
//
// Every message, task, routine run, app line and Remote session carries a token no other has. The model echoes every token of its request into the words of its
// items (and of its summaries), and answers ids it was shown and ids it was not. After every operation:
//   1. no token of a source that was removed (a deleted message, an erased conversation, a withdrawn app line) is in any item or summary;
//   2. every token in an item comes from a source the item's provenance covers;
//   3. a unit item rests on one conversation at most and on at most `MAX_ITEM_READS` reads;
//   4. no kept item's token (Remote, an app line) is in any request that writes items;
// and after quiescence (the keys and the room are there, alarms run until nothing is owed):
//   5. the tokens in the Journal are the tokens of the sources that remain (erasure commutes with derivation).
// A failure prints the seed and the operations, and the sequence is the same again for the same seed.

type Source =
  | { readonly kind: "message"; readonly thread: string | undefined; readonly seq: number; readonly at: number }
  | { readonly kind: "run"; readonly id: string; readonly thread: string | undefined; readonly at: number }
  | { readonly kind: "kept"; readonly item?: string };

interface Sim {
  readonly seed: number;
  readonly log: string[];
  next: () => number;
  count: number;
  readonly tokens: Map<string, Source>;
  readonly removed: Set<string>;
  readonly kept: Set<string>;
  /** The one call that is given a kept token: the Remote session's own, which writes its item. */
  readonly own: Map<string, number>;
  readonly lines: Map<string, string>;
  /** The conversations erased: a name is not used again (an erased conversation's name takes no item afterwards). */
  readonly erased: Set<string>;
  gate: ReturnType<typeof hold> | undefined;
  pending: Promise<void> | undefined;
}

function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A token of letters only (a summary is checked for numbers its record does not hold): `zq` and a base-26 number. */
function tokenOf(n: number): string {
  let rest = n;
  let out = "";
  do {
    out = String.fromCharCode(97 + (rest % 26)) + out;
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return `zq${out}`;
}

const TOKEN = /zq[a-z]+/gu;
const THREADS: (string | undefined)[] = [undefined, "t1", "t2", "t3", "t4"];

/**
 * The adversarial model: echoes every token it is shown into the words it answers (so any word that reaches a request and should not has every chance to be
 * written), and answers ids at random, those it was shown and those it was not.
 */
function adversary(sim: Sim) {
  return (call: Asked): string => {
    const seen = [...new Set(call.user.match(TOKEN) ?? [])];
    const ask = seen.slice(0, 26).join(" ") || "noted";
    const done = seen.slice(26).join(" ") || "done";
    if (call.kind === "unit") {
      const wanted = wantedId(sim, call.user);
      return JSON.stringify({ items: [{ ...(wanted === undefined ? {} : { id: wanted }), app: "", ask, done, state: "done", n: 1 }] });
    }
    const summary = { headline: ask, bullets: [done], still_open: [] };
    if (call.kind === "day") {
      const turns = [...call.user.matchAll(/\[turn (\d+)\]/gu)].map((each) => Number(each[1]));
      return JSON.stringify({ items: [{ app: "", ask, done, state: "done", n: 1, turns }], summary });
    }
    return JSON.stringify(summary);
  };
}

// An id the adversary answers: one it was shown, or one it was not.
function wantedId(sim: Sim, request: string): string | undefined {
  const ids = [...request.matchAll(/"id":"(i\d+)"/gu)].map((each) => each[1] ?? "");
  const known = ids.length > 0 && sim.next() < 0.6 ? ids[Math.floor(sim.next() * ids.length)] : undefined;
  return known ?? (sim.next() < 0.3 ? `i${1 + Math.floor(sim.next() * 30)}` : undefined);
}

function define(sim: Sim, source: Source): string {
  sim.count += 1;
  const token = tokenOf(sim.count);
  sim.tokens.set(token, source);
  return token;
}

/** Every word the Journal holds, by where it is: the items of the days that have any, and the summaries of the periods. */
async function held(rig: Rig): Promise<{ items: JournalItem[]; summaries: string[] }> {
  const items: JournalItem[] = [];
  for (const { day } of await rig.items.counts("2026-10-01", "2026-12-31")) {
    items.push(...(await rig.items.forDay(day)).items);
  }
  const summaries: string[] = [];
  for (const [kind, from, to] of [
    ["day", "2026-10-01", "2026-12-31"],
    ["week", "2026-09-28", "2026-12-28"],
    ["month", "2026-10", "2026-12"],
    ["year", "2026", "2026"],
  ] as const) {
    for (const line of await rig.items.periodLines(kind, from, to)) {
      const record = await rig.items.period(line.kind, line.key);
      if (record !== undefined) {
        summaries.push(JSON.stringify(record));
      }
    }
  }
  return { items, summaries };
}

function wordsOf(item: JournalItem): string {
  return `${item.ask} ${item.done ?? ""} ${item.label ?? ""}`;
}

/** Whether what an item rests on covers the source a token came from. */
function covers(item: JournalItem, source: Source | undefined): boolean {
  if (source === undefined) {
    return false;
  }
  if (source.kind === "kept") {
    return item.keep === true;
  }
  if (item.scope === "day") {
    const window = item.window;
    const inWindow = window !== undefined && window.from <= source.at && source.at <= window.to;
    return inWindow && (source.thread === undefined || (item.threads ?? []).includes(source.thread));
  }
  if (item.scope === "unit") {
    if (source.kind === "run") {
      return (item.reads ?? []).some((read) => read.unit === `run:${source.id}`);
    }
    return (item.reads ?? []).some(
      (read) => read.thread === source.thread && read.lo !== undefined && read.hi !== undefined && read.lo <= source.seq && source.seq <= read.hi,
    );
  }
  return false;
}

interface Draw {
  readonly thread: string | undefined;
  readonly label: string;
  readonly live: () => { seq: number; token: string; thread: string | undefined }[];
}

async function saidOp(rig: Rig, sim: Sim, draw: Draw): Promise<void> {
  const { thread, label } = draw;
  const token = define(sim, { kind: "message", thread, seq: 0, at: rig.clock.at });
  sim.log.push(`said ${label} ${token}`);
  const seq = await rig.say(`please ${token}`, thread);
  sim.tokens.set(token, { kind: "message", thread, seq, at: rig.clock.at });
  rig.desk.said(thread, seq);
  await owed();
}

async function alarmedOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  if (sim.pending === undefined) {
    sim.log.push("alarm");
    await rig.desk.alarm();
    await rig.settled();
  }
}

async function minutesOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  const by = 1 + Math.floor(sim.next() * 40);
  sim.log.push(`clock +${by}min`);
  rig.clock.at += by * MIN;
}

async function hoursOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  const by = 3 + Math.floor(sim.next() * 30);
  sim.log.push(`clock +${by}h`);
  rig.clock.at += by * HOUR;
}

// A run that ended just now: told things while it ran, so it began before the message that steered it and ended after it. A routine's runs are steered too, and
// the runs of one routine in one thread write one item between them.
async function endedRunOp(rig: Rig, sim: Sim, draw: Draw, kind: "task" | "routine"): Promise<void> {
  const { thread, label, live } = draw;
  sim.count += 1;
  const id = `${kind === "task" ? "r" : "rr"}${sim.count}`;
  const told = live().filter((each) => each.thread === thread);
  const steer = told.length > 0 && sim.next() < 0.5 ? told[Math.floor(sim.next() * told.length)] : undefined;
  const steered = steer === undefined ? undefined : (sim.tokens.get(steer.token) as { at: number }).at;
  const began = steered === undefined ? rig.clock.at - 2 * MIN : steered - MIN;
  const ended = steered === undefined ? rig.clock.at - MIN : Math.max(rig.clock.at - MIN, steered);
  const token = define(sim, { kind: "run", id, thread, at: ended });
  sim.log.push(`${kind} ${id} ${label} ${token}${steer === undefined ? "" : ` steered by ${steer.token}`}`);
  const where = thread === undefined ? {} : { thread };
  rig.runs.set(id, {
    runId: id,
    kind: "task",
    status: "done",
    startedAt: began,
    endedAt: ended,
    title: kind === "task" ? "Errand" : "Daily check",
    source: kind === "task" ? { app: "chat", by: "person", ...where } : { app: "routine", by: "sylo", routine: "rt1", run: id, ...where },
    brief: `${kind === "task" ? "brief" : "check"} ${token}`,
    steps: [
      { stepId: "s1", state: "done", label: "looked it up", at: rig.clock.at - MIN },
      ...(steer === undefined ? [] : [{ stepId: "s2", state: "done", kind: "steer", seq: steer.seq, ...where, label: steer.token, at: rig.clock.at - MIN }]),
    ],
    summary: kind === "task" ? "finished" : "ran",
  } as unknown as Run);
  rig.desk.runEnded(id);
  await owed();
}

const taskOp = (rig: Rig, sim: Sim, draw: Draw): Promise<void> => endedRunOp(rig, sim, draw, "task");
const routineOp = (rig: Rig, sim: Sim, draw: Draw): Promise<void> => endedRunOp(rig, sim, draw, "routine");

async function appLineOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  const token = define(sim, { kind: "kept" });
  sim.kept.add(token);
  const added = await rig.items.add({
    unit: `app:a-lines-${sim.count}`,
    day: localDay(rig.clock.at, undefined),
    at: rig.clock.at,
    ask: `line ${token}`,
    done: "kept",
    state: "done",
    n: 1,
    scope: "own",
    keep: true,
    source: { app: "a-lines", by: "app", session: `s${sim.count}`, action: "save" },
  });
  if (added.outcome === "written") {
    sim.lines.set(added.item.id, token);
  }
  sim.log.push(`app line ${token} ${added.outcome === "written" ? added.item.id : added.outcome}`);
}

async function withdrawLineOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  const ids = [...sim.lines.keys()];
  const id = ids[Math.floor(sim.next() * ids.length)];
  if (id !== undefined) {
    const token = sim.lines.get(id) ?? "";
    sim.log.push(`withdraw app line ${id} ${token}`);
    sim.lines.delete(id);
    await rig.desk.withdrawItems([id]);
    sim.removed.add(token);
  }
}

async function remoteOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  if (sim.gate !== undefined) {
    // the model takes one call at a time: a session handed over meanwhile waits for the one held
    return;
  }
  const token = define(sim, { kind: "kept" });
  sim.kept.add(token);
  const calls = rig.asked.length;
  const written = await rig.desk.provide({
    source: { app: "remote", by: "person", computer: "mac", session: `s${sim.count}` },
    turns: [{ at: rig.clock.at, person: `remote ${token}`, work: [], reply: "ok" }],
    label: "session",
  });
  sim.log.push(`remote ${token} ${written ? "written" : "refused"}`);
  const own = rig.asked.findIndex((call, index) => index >= calls && (call.user.match(TOKEN) ?? ([] as string[])).includes(token));
  if (own >= 0) {
    sim.own.set(token, own);
  }
  if (!written) {
    sim.removed.add(token);
  }
}

async function deleteOneOp(rig: Rig, sim: Sim, draw: Draw): Promise<void> {
  const { live } = draw;
  const found = live();
  const one = found[Math.floor(sim.next() * found.length)];
  if (one !== undefined) {
    sim.log.push(`delete message ${one.seq} ${one.thread ?? "main"} ${one.token}`);
    const deleted = await rig.store.transcript.deleteMessage(one.seq, rig.clock.at);
    sim.removed.add(one.token);
    for (const [id, run] of rig.runs) {
      rig.runs.set(id, {
        ...run,
        steps: (run.steps ?? []).map((each) => (each.seq === one.seq ? { ...each, label: "Deleted message", seq: undefined, thread: undefined } : each)),
      } as unknown as Run);
    }
    if (deleted?.created === true) {
      rig.desk.messageDeleted(deleted.journalDays);
    }
  }
}

async function eraseOneOp(rig: Rig, sim: Sim, draw: Draw): Promise<void> {
  const { thread } = draw;
  const side = thread;
  if (side !== undefined) {
    sim.log.push(`erase ${side}`);
    sim.erased.add(side);
    const erased = await rig.store.transcript.erase(side, rig.clock.at);
    for (const [token, source] of sim.tokens) {
      if ((source.kind === "message" || source.kind === "run") && source.thread === side) {
        sim.removed.add(token);
      }
    }
    for (const [id, run] of [...rig.runs]) {
      if (run.source?.thread === side) {
        rig.runs.delete(id);
      } else {
        rig.runs.set(id, {
          ...run,
          steps: (run.steps ?? []).map((each) => (each.thread === side ? { ...each, label: "Deleted message", seq: undefined, thread: undefined } : each)),
        } as unknown as Run);
      }
    }
    rig.desk.erased(side, erased.journalDays);
  }
}

async function keysDropOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  sim.log.push("keys drop");
  rig.flags.ready = false;
  rig.desk.forget();
}

async function keysReturnOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  sim.log.push("keys return");
  rig.flags.ready = true;
  rig.desk.keysCame();
  // a call held is out until it is released: waiting for the work the keys start would wait for it
  if (sim.gate === undefined) {
    await rig.settled();
  }
}

async function holdCallOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  if (sim.gate === undefined && sim.pending === undefined) {
    sim.log.push("call held, alarm started");
    sim.gate = hold(rig);
    sim.pending = rig.desk.alarm();
    await Promise.race([sim.gate.reached, sim.pending]);
  }
}

async function releaseOp(rig: Rig, sim: Sim, _draw: Draw): Promise<void> {
  if (sim.gate === undefined && sim.pending === undefined) {
    return;
  }
  sim.log.push("call released");
  sim.gate?.release();
  await sim.pending;
  await rig.settled();
  sim.gate = undefined;
  sim.pending = undefined;
}

const OPERATIONS: readonly (readonly [number, (rig: Rig, sim: Sim, draw: Draw) => Promise<void>])[] = [
  [0.3, saidOp],
  [0.43, alarmedOp],
  [0.52, minutesOp],
  [0.57, hoursOp],
  [0.63, taskOp],
  [0.68, routineOp],
  [0.72, appLineOp],
  [0.74, withdrawLineOp],
  [0.77, remoteOp],
  [0.83, deleteOneOp],
  [0.86, eraseOneOp],
  [0.9, keysDropOp],
  [0.93, keysReturnOp],
  [0.96, holdCallOp],
];

async function step(rig: Rig, sim: Sim): Promise<void> {
  const pick = sim.next();
  const drawn = THREADS[Math.floor(sim.next() * THREADS.length)];
  const thread = drawn !== undefined && sim.erased.has(drawn) ? undefined : drawn;
  const live = (): { seq: number; token: string; thread: string | undefined }[] =>
    [...sim.tokens.entries()].flatMap(([token, source]) =>
      source.kind === "message" && !sim.removed.has(token) ? [{ seq: source.seq, token, thread: source.thread }] : [],
    );
  const operation = OPERATIONS.find(([below]) => pick < below)?.[1] ?? releaseOp;
  await operation(rig, sim, { thread, label: thread ?? "main", live });
}

async function check(rig: Rig, sim: Sim): Promise<void> {
  const { items, summaries } = await held(rig);
  const words = [...items.map(wordsOf), ...summaries].join("\n");
  // 1
  for (const token of new Set(words.match(TOKEN) ?? [])) {
    expect(sim.removed.has(token), `1: the token ${token} of a removed source is in the Journal`).toBe(false);
  }
  for (const item of items) {
    checkRested(sim, item);
  }
  checkKept(rig, sim);
}

// 2 and 3: an item holds only words it rests on, and rests on one conversation, within the reads an item holds.
function checkRested(sim: Sim, item: JournalItem): void {
  for (const token of new Set(wordsOf(item).match(TOKEN) ?? [])) {
    expect(
      covers(item, sim.tokens.get(token)),
      `2: ${item.id} (${item.scope}) holds ${token}, which it does not rest on: ${JSON.stringify(item)} ${JSON.stringify(sim.tokens.get(token))}`,
    ).toBe(true);
  }
  if (item.scope === "unit") {
    expect((item.threads ?? []).length, `3: ${item.id} rests on more than one conversation`).toBeLessThanOrEqual(1);
    expect((item.reads ?? []).length, `3: ${item.id} rests on more than the reads an item holds`).toBeLessThanOrEqual(12);
  }
}

// 4: the words of work kept elsewhere are in no request that writes items, but the request that wrote them.
function checkKept(rig: Rig, sim: Sim): void {
  for (const [index, call] of rig.asked.entries()) {
    if (call.kind !== "unit" && call.kind !== "day" && call.kind !== "merge") {
      continue;
    }
    const shown = new Set(call.user.match(TOKEN) ?? []);
    for (const token of sim.kept) {
      expect(shown.has(token) && sim.own.get(token) !== index, `4: the kept token ${token} is in a ${call.kind} request that is not its own`).toBe(false);
    }
  }
}

async function quiesce(rig: Rig, sim: Sim): Promise<void> {
  sim.gate?.release();
  await sim.pending;
  sim.gate = undefined;
  sim.pending = undefined;
  rig.flags.ready = true;
  rig.desk.keysCame();
  await rig.settled();
  let quiet = 0;
  for (let round = 0; round < 60 && quiet < 2; round += 1) {
    rig.clock.at += round < 3 ? 31 * MIN : 26 * HOUR;
    const before = rig.asked.length;
    await rig.desk.alarm();
    await rig.settled();
    const rebuilds = (await rig.items.rebuilds()).length;
    quiet = rig.asked.length === before && rebuilds === 0 && round >= 3 ? quiet + 1 : 0;
  }
}

/** A step that does not end: the sequence is shown, not waited for. */
function within<T>(work: Promise<T>, _sim: Sim, what: string): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error(`${what} did not end in 10 s`)), 10_000);
    }),
  ]);
}

async function sequence(state: DurableObjectState, seed: number, length: number): Promise<void> {
  const sim: Sim = {
    seed,
    log: [],
    next: generator(seed),
    count: 0,
    tokens: new Map(),
    removed: new Set(),
    kept: new Set(),
    own: new Map(),
    lines: new Map(),
    erased: new Set(),
    gate: undefined,
    pending: undefined,
  };
  const reply = adversary(sim);
  try {
    // over storage that was emptied: an object is made once for many sequences
    await state.storage.deleteAll();
    await rigIn(
      state,
      (call) => reply(call),
      async (rig) => {
        try {
          for (let n = 0; n < length; n += 1) {
            await within(step(rig, sim), sim, "an operation");
            await check(rig, sim);
          }
          await within(quiesce(rig, sim), sim, "quiescence");
          await check(rig, sim);
          // 5
          const { items, summaries } = await held(rig);
          const have = new Set([...items.map(wordsOf), ...summaries].join("\n").match(TOKEN) ?? []);
          const want = new Set([...sim.tokens.keys()].filter((token) => !sim.removed.has(token)));
          const missing = [...want].filter((token) => !have.has(token));
          const extra = [...have].filter((token) => !want.has(token));
          expect(
            { missing: missing.map((token) => `${token} ${JSON.stringify(sim.tokens.get(token))}`), extra },
            "5: the Journal after quiescence holds the tokens of the sources that remain",
          ).toEqual({ missing: [], extra: [] });
        } catch (error) {
          const [named] = [...(error instanceof Error ? error.message : "").matchAll(/token (zq[a-z]+)|holds (zq[a-z]+)/gu)];
          const token = named === undefined ? undefined : (named[1] ?? named[2]);
          const calls = rig.asked.map(
            (call, index) => `#${index} ${call.kind}${token !== undefined && call.user.includes(token) ? ` HAS ${token}: ${call.user.slice(0, 700)}` : ""}`,
          );
          sim.log.push(`items: ${JSON.stringify((await held(rig)).items)}`);
          sim.log.push(`calls:\n${calls.join("\n")}`);
          throw error;
        }
      },
    );
  } catch (error) {
    throw new Error(`seed ${seed} failed: ${error instanceof Error ? error.message : String(error)}\noperations:\n${sim.log.join("\n")}`, { cause: error });
  }
}

describe("the property suite: random sequences against an adversarial model", () => {
  const Sequences = 300;
  const Length = 40;
  const Base = 0x5eed0000;
  for (const [part, first] of [
    ["first third", 0],
    ["second third", 100],
    ["last third", 200],
  ] as const) {
    it(`holds the five invariants after every operation of ${Sequences / 3} sequences of ${Length} (${part}: seeds ${Base + first} to ${Base + first + 99})`, async () => {
      await runInDurableObject(syloStub(env, `prov-seq-${first}`), async (_instance, state) => {
        for (let n = first; n < first + Sequences / 3; n += 1) {
          await sequence(state, Base + n, Length);
        }
      });
    }, 240_000);
  }
});
