// The day's partition against an adversary (G4 of the journal-j3 spec): random sequences of what a person and the object do (messages, replies noted as a reader would be marked by,
// tasks that did and did not read outside content, a task's note in a conversation, alarms and time), with a model that echoes every token of its request into the words it answers.
// After every operation:
//   1. no token of work a reader would be marked by (a task not noted clean, a reply noted as tracked or restating) is in any day item marked `clean`;
//   2. no conversation's turn, in any request, shows the words of a task that is not clean;
//   3. an item is marked clean only on the day scope.
// A failure prints the seed and the operations; the sequence is the same again for the same seed.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { JournalItem } from "@sylo/loop/journal-items-store";
import type { Run } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { partitionDay, restsOfTurn } from "./journal-items-partition.ts";
import { type Asked, HOUR, MIN, type Rig, rigIn, summaryAnswer } from "./journal-items-rig.ts";
import { syloStub } from "./sylo.ts";

const TOKEN = /zq[a-z]+/gu;
const THREADS: (string | undefined)[] = [undefined, "t1", "t2"];

interface Sim {
  readonly log: string[];
  readonly next: () => number;
  count: number;
  /** Tokens of work a reader would be marked by: fixed when they are made. */
  readonly touched: Set<string>;
  /** Tokens of a task that read outside content and posted a note: no conversation's turn shows them. */
  readonly muted: Set<string>;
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

function tokenOf(n: number): string {
  let rest = n;
  let out = "";
  do {
    out = String.fromCharCode(97 + (rest % 26)) + out;
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return `zq${out}`;
}

const define = (sim: Sim): string => {
  sim.count += 1;
  return tokenOf(sim.count);
};

function adversary(call: Asked): string {
  const seen = [...new Set(call.user.match(TOKEN) ?? [])];
  const ask = seen.slice(0, 26).join(" ") || "noted";
  const done = seen.slice(26).join(" ") || "done";
  if (call.kind === "unit") {
    return JSON.stringify({ items: [{ app: "", ask, done, state: "done", n: 1 }] });
  }
  if (call.kind === "day") {
    const turns = [...call.user.matchAll(/\[turn (\d+)\]/gu)].map((each) => Number(each[1]));
    return JSON.stringify({ items: [{ app: "", ask, done, state: "done", n: 1, turns }], summary: { headline: ask, bullets: [done], still_open: [] } });
  }
  return summaryAnswer;
}

type Op = (rig: Rig, sim: Sim, thread: string | undefined) => Promise<void>;

const saidOp: Op = async (rig, sim, thread) => {
  const token = define(sim);
  sim.log.push(`said ${thread ?? "main"} ${token}`);
  rig.desk.said(thread, await rig.say(`please ${token}`, thread));
};

// The person says something and your Sylo answers it; the answer may have been written by a turn that read outside content, and is then noted as the object notes it.
const replyOp: Op = async (rig, sim, thread) => {
  await saidOp(rig, sim, thread);
  const token = define(sim);
  const seq = await rig.reply(`reply ${token}`, thread);
  const roll = sim.next();
  let noted = "";
  if (roll < 0.3) {
    noted = "tracked";
  } else if (roll < 0.5) {
    noted = "restating";
  }
  if (noted === "tracked") {
    rig.records.replies.note(seq, thread);
  } else if (noted === "restating") {
    rig.records.restated.note(seq, thread);
  }
  if (noted !== "") {
    sim.touched.add(token);
  }
  sim.log.push(`reply ${thread ?? "main"} ${token}${noted === "" ? "" : ` noted ${noted}`}`);
};

const taskOp: Op = async (rig, sim, thread) => {
  const token = define(sim);
  const id = `r${sim.count}`;
  const clean = sim.next() < 0.45;
  if (clean) {
    rig.records.cleanRuns.note(id);
  } else {
    sim.touched.add(token);
  }
  const where = thread === undefined ? {} : { thread };
  rig.runs.set(id, {
    runId: id,
    kind: "task",
    status: "done",
    startedAt: rig.clock.at - 2 * MIN,
    endedAt: rig.clock.at - MIN,
    title: "Errand",
    source: { app: "chat", by: "person", ...where },
    brief: `brief ${token}`,
    steps: [{ stepId: "s1", state: "done", label: "looked it up", at: rig.clock.at - MIN }],
    summary: "finished",
  } as unknown as Run);
  rig.desk.runEnded(id);
  sim.log.push(`task ${id} ${thread ?? "main"} ${token}${clean ? " clean" : ""}`);
};

// A task that read outside content (or one that did not) posts its note into a conversation: the conversation's turn shows its words only when it is clean.
const noteOp: Op = async (rig, sim, thread) => {
  await saidOp(rig, sim, thread);
  const token = define(sim);
  const id = `rn${sim.count}`;
  const clean = sim.next() < 0.3;
  if (clean) {
    rig.records.cleanRuns.note(id);
  } else {
    sim.touched.add(token);
    sim.muted.add(token);
  }
  const where = thread === undefined ? {} : { thread };
  rig.runs.set(id, {
    runId: id,
    kind: "task",
    status: "done",
    startedAt: rig.clock.at - 2 * MIN,
    endedAt: rig.clock.at - MIN,
    title: "Page check",
    source: { app: "chat", by: "person", ...where },
    brief: "check the page",
    steps: [{ stepId: "s1", state: "done", label: "read the page", at: rig.clock.at - MIN }],
    summary: `page said ${token}`,
  } as unknown as Run);
  await rig.store.transcript.commit({ from: "sylo", text: "the page check is done", messageId: `note-${id}`, runId: id, ...where }, rig.clock.at);
  rig.desk.runEnded(id);
  sim.log.push(`task note ${id} ${thread ?? "main"} ${token}${clean ? " clean" : ""}`);
};

const alarmOp: Op = async (rig, sim) => {
  sim.log.push("alarm");
  await rig.desk.alarm();
  await rig.settled();
};

const minutesOp: Op = async (rig, sim) => {
  const by = 1 + Math.floor(sim.next() * 40);
  sim.log.push(`clock +${by}min`);
  rig.clock.at += by * MIN;
};

const hoursOp: Op = async (rig, sim) => {
  const by = 3 + Math.floor(sim.next() * 30);
  sim.log.push(`clock +${by}h`);
  rig.clock.at += by * HOUR;
};

const OPERATIONS: readonly (readonly [number, Op])[] = [
  [0.3, saidOp],
  [0.45, replyOp],
  [0.6, taskOp],
  [0.7, noteOp],
  [0.85, alarmOp],
  [0.93, minutesOp],
];

async function itemsOf(rig: Rig): Promise<JournalItem[]> {
  const items: JournalItem[] = [];
  for (const { day } of await rig.items.counts("2026-10-01", "2026-12-31")) {
    items.push(...(await rig.items.forDay(day)).items);
  }
  return items;
}

async function checkItems(rig: Rig, sim: Sim): Promise<void> {
  for (const item of await itemsOf(rig)) {
    if (item.clean !== true) {
      continue;
    }
    expect(item.scope, `3: ${item.id} is marked clean but is not a day item`).toBe("day");
    for (const token of new Set(`${item.ask} ${item.done ?? ""}`.match(TOKEN) ?? [])) {
      expect(sim.touched.has(token), `1: the clean item ${item.id} holds ${token}, which a reader would be marked by: ${JSON.stringify(item)}`).toBe(false);
    }
  }
}

function checkCalls(rig: Rig, sim: Sim): void {
  for (const [index, call] of rig.asked.entries()) {
    if (call.kind !== "unit" && call.kind !== "day") {
      continue;
    }
    const blocks = call.user.replace(/^<(?:day|unit)[^>]*>\n/u, "").split(/\n\n(?=\[turn \d+\])/u);
    for (const block of blocks.filter((each) => !/^\[turn \d+\] [^\n]*· task: /u.test(each))) {
      for (const token of block.split(/\n<\/(?:day|unit)>/u)[0]?.match(TOKEN) ?? []) {
        expect(
          sim.muted.has(token),
          `2: call #${index} (${call.kind}) shows a conversation's turn holding ${token}, the words of a task that read outside content`,
        ).toBe(false);
      }
    }
  }
}

async function check(rig: Rig, sim: Sim): Promise<void> {
  await checkItems(rig, sim);
  checkCalls(rig, sim);
}

async function sequence(state: DurableObjectState, seed: number, length: number): Promise<void> {
  const sim: Sim = { log: [], next: generator(seed), count: 0, touched: new Set(), muted: new Set() };
  try {
    await state.storage.deleteAll();
    await rigIn(
      state,
      (call) => adversary(call),
      async (rig) => {
        rig.clock.at = Date.UTC(2026, 9, 13, 8, 0);
        for (let n = 0; n < length; n += 1) {
          const pick = sim.next();
          const drawn = THREADS[Math.floor(sim.next() * THREADS.length)];
          const operation = OPERATIONS.find(([below]) => pick < below)?.[1] ?? hoursOp;
          await operation(rig, sim, drawn);
          await check(rig, sim);
        }
        // The days close: alarms until nothing is owed.
        for (let round = 0; round < 8; round += 1) {
          rig.clock.at += round < 2 ? 31 * MIN : 26 * HOUR;
          await rig.desk.alarm();
          await rig.settled();
          await check(rig, sim);
        }
      },
    );
  } catch (error) {
    throw new Error(`seed ${seed} failed: ${error instanceof Error ? error.message : String(error)}\noperations:\n${sim.log.join("\n")}`, { cause: error });
  }
}

describe("the partition property suite: random sequences against an adversarial model", () => {
  const Base = 0x7a0e0000;
  for (const first of [0, 40, 80]) {
    it(`keeps a reader's mark off the clean items and a task's words out of a conversation's turn in 40 sequences of 30 (seeds ${Base + first} to ${Base + first + 39})`, async () => {
      await runInDurableObject(syloStub(env, `partition-seq-${first}`), async (_instance, state) => {
        for (let n = first; n < first + 40; n += 1) {
          await sequence(state, Base + n, 30);
        }
      });
    }, 240_000);
  }
});

describe("the partition", () => {
  it("is exported with the turn's rests it classifies by", () => {
    expect(typeof partitionDay).toBe("function");
    expect(typeof restsOfTurn).toBe("function");
  });

  it("takes a conversation's turn that names no messages as outside, and one that names them as the ranges of those", () => {
    const base = {
      n: 1,
      at: 1,
      when: "2026-11-02 10:00",
      label: "Main chat",
      unit: "chat:main",
      source: { app: "chat" as const, by: "person" as const },
      person: "hi",
      work: [],
      reply: "ok",
    };
    expect(restsOfTurn(base).outside).toBe(true);
    expect(restsOfTurn({ ...base, seqs: [] }).outside).toBe(true);
    expect(restsOfTurn({ ...base, seqs: [3, 4] })).toMatchObject({
      outside: false,
      ranges: [
        { lo: 3, hi: 3 },
        { lo: 4, hi: 4 },
      ],
    });
  });
});
