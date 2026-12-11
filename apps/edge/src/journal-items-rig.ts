// The rig the Journal's desk tests run in: a desk over a plaintext store in workerd, with a fake model and a clock the test moves. Shared by the desk tests and
// the property suite over random sequences (`journal-items-provenance.test.ts`).

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  DAY_INSTRUCTION,
  DAY_SUMMARY_INSTRUCTION,
  LAB_DAY_INSTRUCTION,
  LAB_DAY_SUMMARY_INSTRUCTION,
  LAB_LINE_INSTRUCTION,
  LAB_MERGE_INSTRUCTION,
  LAB_UNIT_INSTRUCTION,
  MERGE_INSTRUCTION,
  periodInstruction,
  UNIT_INSTRUCTION,
} from "@sylo/loop/journal-items";
import type { JournalItem, JournalItemStore } from "@sylo/loop/journal-items-store";
import type { Run } from "@sylo/loop/store";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { JournalChangedFrame } from "@sylo/protocol/client/journal-items";
import { expect } from "vitest";
import type { HeldImport } from "./import-brought.ts";
import { localDay, localMinute } from "./journal.ts";
import { JournalItemsDesk } from "./journal-items-desk.ts";
import type { ItemsHost } from "./journal-items-host.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { CleanRuns, OutsideReplies, RESTATED_KEY, restsOutside } from "./outside-met.ts";
import { PASS_LIMITS, PassBudget } from "./pass-budget.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
/** 2026-10-15 09:00 UTC. */
export const AT = 1_792_054_800_000;
export const DAY = "2026-10-15";

export type Kind = "unit" | "day" | "merge" | "daysum" | "week" | "month" | "year" | "line";

export interface Asked {
  readonly kind: Kind;
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
  /** The schema the call asked the provider to hold the answer to. */
  readonly schema?: { readonly name: string } | undefined;
  /** Whether the call was made inside a task of the object's queue (not merely while another task ran): the Journal never calls the model inside it. */
  readonly inside: boolean;
}

/** The object's queue as the desk is given it: one task at a time, in order, and whether the code asking is inside a task. */
export class Queue {
  /** Set while a task's own code runs, through its awaits: a call made by another task, or after the caller left the queue, does not see it. */
  readonly #running = new AsyncLocalStorage<true>();
  readonly #tail: { last: Promise<unknown> } = { last: Promise.resolve() };

  get inside(): boolean {
    return this.#running.getStore() === true;
  }

  run = <T>(task: () => Promise<T>): Promise<T> => {
    const made = this.#tail.last.then(() => this.#running.run(true, task));
    this.#tail.last = made.catch(() => undefined);
    return made;
  };
}

export function kindOf(system: string): Kind {
  const kinds: [string, Kind][] = [
    [UNIT_INSTRUCTION, "unit"],
    [DAY_INSTRUCTION, "day"],
    [MERGE_INSTRUCTION, "merge"],
    [DAY_SUMMARY_INSTRUCTION, "daysum"],
    [periodInstruction("week"), "week"],
    [periodInstruction("month"), "month"],
    [periodInstruction("year"), "year"],
    [LAB_UNIT_INSTRUCTION, "unit"],
    [LAB_LINE_INSTRUCTION, "line"],
    [LAB_DAY_INSTRUCTION, "day"],
    [LAB_MERGE_INSTRUCTION, "merge"],
    [LAB_DAY_SUMMARY_INSTRUCTION, "daysum"],
    [periodInstruction("week", true), "week"],
    [periodInstruction("month", true), "month"],
    [periodInstruction("year", true), "year"],
  ];
  const found = kinds.find(([text]) => text === system);
  if (found === undefined) {
    throw new Error("a call the journal does not make");
  }
  return found[1];
}

export const answerOf = (...items: Record<string, unknown>[]) => JSON.stringify({ items });
export const item = (ask: string, over: Record<string, unknown> = {}) => ({ app: "", ask, done: `${ask} is done`, state: "done", n: 1, ...over });
/** A day pass's answer: one item for each ask, each covering the first turn, the day's pieces listed, and the day's summary. */
export const nightAnswer = (...asks: string[]): string =>
  JSON.stringify({
    pieces: asks.map((ask) => `major: ${ask}`),
    items: asks.map((ask) => ({ ...item(ask), turns: [1] })),
    summary: SUMMARY,
  });
/** The local day after `day` closes at its midnight and the quiet window: the instant just after it, in the person's zone (UTC when none). */
export function afterClose(day: string, zone?: string): number {
  const base = Date.parse(`${day}T00:00:00Z`) + 24 * HOUR;
  // the person's midnight of the next day, found by search, and the quiet window of 30 minutes, plus one more minute
  let at = base - 14 * HOUR;
  while (localDay(at, zone) <= day) {
    at += 15 * MIN;
  }
  return at + 31 * MIN;
}
export const SUMMARY = { headline: "A quiet stretch of errands", bullets: ["Walked the dog", "Fixed the gate"] } as const;
export const summaryAnswer = JSON.stringify(SUMMARY);

export interface Rig {
  readonly desk: JournalItemsDesk;
  readonly store: PlainStore;
  readonly items: JournalItemStore;
  readonly asked: Asked[];
  readonly frames: ServerFrame[];
  readonly wakes: number[];
  readonly indexed: number[][];
  readonly failed: unknown[];
  /** When the desk asked the object to run its idle check again (the write it held the keys for ended). */
  readonly rechecks: number[];
  readonly logs: string[];
  readonly clock: { at: number };
  readonly flags: {
    ready: boolean;
    turning: boolean;
    yielding: boolean;
    model: LabelModel | undefined;
    zone: string | undefined;
    /** Makes the host's answer to "would a reader be marked" throw, as a host without keys or records may. */
    outsideBroken: boolean;
    /** The records the object has opened so far, as its meter counts them; a test moves it to stand for the cost of a call. */
    opened: number;
  };
  /**
   * The records the host's `outsideOf` is answered from, the object's own classes over the rig's kv: a task is clean once `cleanRuns.note(runId)` says it ended having read
   * nothing from outside, as on the object (a task not listed counts as outside words); `met` holds the tasks that read outside content and still run.
   */
  readonly records: { readonly replies: OutsideReplies; readonly restated: OutsideReplies; readonly cleanRuns: CleanRuns; readonly met: Set<string> };
  readonly runs: Map<string, Run>;
  readonly unfinished: Run[];
  readonly say: (text: string, thread?: string) => Promise<number>;
  readonly reply: (text: string, thread?: string) => Promise<number>;
  readonly settled: () => Promise<void>;
  readonly queue: Queue;
  readonly changed: () => JournalChangedFrame[];
  readonly kv: DurableObjectStorage["kv"];
  readonly sql: SqlStorage;
  /** The imports the host answers `imports` from: the sources as they stand (by id) with the status they store; a test moves them and calls `importsMoved`. */
  readonly imports: {
    readonly held: Map<string, HeldImport>;
  };
  /** The host the desk was given, for a second desk over the same object (an object that was reset and met again). */
  readonly host: ItemsHost;
  /** What the desk handed the object to keep up. */
  readonly kept: Promise<unknown>[];
}

/**
 * A call for several units, answered by asking `reply` about each unit as if it were its own call (the unit's block, its existing items and the others), and
 * putting the answers together with the number of each unit's block. Undefined when a unit's own answer is none: the call gave no answer.
 */
/** A model answering each call by `reply`, keeping what each was asked; undefined makes the call fail with no text. */
export function fake(asked: Asked[], reply: (call: Asked, number: number) => string | LabelAnswer | undefined, costUsd = 0.0001, queue?: Queue): LabelModel {
  return async ({ system, user, maxTokens, schema }): Promise<LabelAnswer> => {
    const call: Asked = { kind: kindOf(system), system, user, maxTokens, schema, inside: queue?.inside ?? false };
    asked.push(call);
    const made = reply(call, asked.length);
    if (typeof made === "object") {
      return made;
    }
    return made === undefined ? { costUsd } : { text: made, costUsd };
  };
}

export async function withRig<T>(
  name: string,
  reply: (call: Asked, number: number) => string | LabelAnswer | undefined,
  run: (rig: Rig) => Promise<T>,
  options: { readonly cost?: number; readonly zone?: string; readonly keysHeldMs?: number } = {},
): Promise<T> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => rigIn(state, reply, run, options));
}

/**
 * The desk's gate key held apart from the storage: the object this rig runs in is a live one, and its own desk keeps that key at the real time. The rig's clock is
 * not the real one, so a gate read from the live desk's would put every alarm of the rig's desk before its time.
 */
function gateApart(kv: DurableObjectStorage["kv"]): DurableObjectStorage["kv"] {
  const key = "journal.items.gate";
  let held: unknown;
  return {
    get: (name: string) => (name === key ? held : kv.get(name)),
    put: (name: string, value: unknown) => {
      if (name === key) {
        held = value;
      } else {
        kv.put(name, value);
      }
    },
    delete: (name: string) => {
      if (name !== key) {
        return kv.delete(name);
      }
      const had = held !== undefined;
      held = undefined;
      return had;
    },
    list: (options?: DurableObjectListOptions) => kv.list(options),
  } as DurableObjectStorage["kv"];
}

/** The rig over the storage of an object already running: for a suite that makes many, each over storage that was emptied. */
export async function rigIn<T>(
  state: DurableObjectState,
  reply: (call: Asked, number: number) => string | LabelAnswer | undefined,
  run: (rig: Rig) => Promise<T>,
  options: { readonly cost?: number; readonly zone?: string; readonly keysHeldMs?: number } = {},
): Promise<T> {
  {
    const store = new PlainStore(state.storage, "local");
    const asked: Asked[] = [];
    const frames: ServerFrame[] = [];
    const wakes: number[] = [];
    const indexed: number[][] = [];
    const failed: unknown[] = [];
    const rechecks: number[] = [];
    const logs: string[] = [];
    const work: Promise<unknown>[] = [];
    const clock = { at: AT };
    const runs = new Map<string, Run>();
    const unfinished: Run[] = [];
    const queue = new Queue();
    const imports: Rig["imports"] = { held: new Map() };
    const flags: Rig["flags"] = {
      ready: true,
      turning: false,
      yielding: false,
      model: fake(asked, reply, options.cost, queue),
      zone: options.zone,
      outsideBroken: false,
      opened: 0,
    };
    const records = {
      replies: new OutsideReplies(state.storage.kv),
      restated: new OutsideReplies(state.storage.kv, RESTATED_KEY),
      cleanRuns: new CleanRuns(state.storage.kv),
      met: new Set<string>(),
    };
    const host: ItemsHost = {
      items: store.journalItems,
      transcript: store.transcript,
      runs: {
        get: async (runId: string) => runs.get(runId),
        ended: async (limit: number) =>
          [...runs.values()]
            .flatMap((each) => (each.endedAt === undefined ? [] : [{ runId: each.runId, outcome: "done" as const, endedAt: each.endedAt }]))
            .sort((a, b) => b.endedAt - a.endedAt)
            .slice(0, limit),
        endedBetween: async (from: number, to: number) =>
          [...runs.values()]
            .flatMap((each) =>
              each.endedAt === undefined || each.endedAt < from || each.endedAt > to
                ? []
                : [{ runId: each.runId, outcome: "done" as const, endedAt: each.endedAt }],
            )
            .sort((a, b) => a.endedAt - b.endedAt || (a.runId < b.runId ? -1 : 1)),
        unfinished: async () => unfinished,
      } as never,
      threadTitle: async () => undefined,
      kv: gateApart(state.storage.kv),
      now: () => clock.at,
      dayOf: async (at) => localDay(at, flags.zone),
      when: async (at) => localMinute(at, flags.zone),
      ready: () => flags.ready,
      imports: { source: async (id) => imports.held.get(id) },
      turning: () => flags.turning,
      ...(options.keysHeldMs === undefined ? {} : { keysHeldMs: () => options.keysHeldMs as number }),
      yielding: () => flags.yielding,
      outsideOf: (rests) => {
        if (flags.outsideBroken) {
          throw new Error("no record");
        }
        return restsOutside(rests, { replies: records.replies, restated: records.restated, runs: records.cleanRuns, met: (id) => records.met.has(id) }, "task");
      },
      recheck: () => rechecks.push(clock.at),
      serialize: queue.run,
      model: () => flags.model,
      keepsCodes: () => true,
      budget: () =>
        new PassBudget(
          {
            get opens() {
              return flags.opened;
            },
            get rows() {
              return flags.opened;
            },
          },
          PASS_LIMITS,
          () => 0,
        ),
      broadcast: (frame) => frames.push(frame),
      wakeAt: (at) => wakes.push(at),
      changed: () => undefined,
      indexed: (seqs) => indexed.push([...seqs]),
      failed: (error) => failed.push(error),
      keepAlive: (each) => work.push(each),
      log: (event: LogEvent, fields: LogFields) => logs.push(JSON.stringify({ event, ...fields })),
    };
    let count = 0;
    const rig: Rig = {
      desk: new JournalItemsDesk(host),
      store,
      items: store.journalItems,
      asked,
      frames,
      wakes,
      indexed,
      failed,
      rechecks,
      logs,
      clock,
      flags,
      records,
      runs,
      unfinished,
      say: async (text, thread) => {
        count += 1;
        const stored = await store.transcript.admit(
          { from: "person", text, clientMessageId: `c-${count}`, ...(thread === undefined ? {} : { thread }) },
          clock.at,
        );
        return stored.message.seq;
      },
      reply: async (text, thread) => {
        count += 1;
        const stored = await store.transcript.commit({ from: "sylo", text, messageId: `m-${count}`, ...(thread === undefined ? {} : { thread }) }, clock.at);
        return stored.message.seq;
      },
      settled: async () => {
        let seen = -1;
        while (seen !== work.length) {
          seen = work.length;
          await Promise.all(work);
        }
      },
      changed: () => frames.filter((frame): frame is JournalChangedFrame => frame.type === "journal_changed"),
      kv: state.storage.kv,
      sql: state.storage.sql,
      imports,
      host,
      kept: work,
      queue,
    };
    const result = await run(rig);
    // In every test: no call to the model was made while the object's queue was running a task (the person's next message would have waited behind it).
    expect(asked.filter((call) => call.inside)).toEqual([]);
    return result;
  }
}

/** Lets the desk add the day to its owed days, which it does in the background (a call held out is not waited for). */
export const owed = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** The person says something in a conversation; the desk is told. */
export async function said(rig: Rig, text: string, thread?: string): Promise<number> {
  const seq = await rig.say(text, thread);
  rig.desk.said(thread, seq);
  // the day is added to the owed days in the background
  await owed();
  return seq;
}

export const forDay = async (rig: Rig, day = DAY) => (await rig.items.forDay(day)).items;

/** One item of the day, by id. */
export async function itemOf(rig: Rig, id: string, day = DAY): Promise<JournalItem | undefined> {
  return (await forDay(rig, day)).find((each) => each.id === id);
}

/** Holds the next call of `kind` (any, when none is named) until `release`: `reached` says it was made. For a deletion, an erasure or a key loss while a call is out. */
export function hold(rig: Rig, kind?: Kind): { readonly reached: Promise<void>; readonly release: () => void } {
  const inner = rig.flags.model;
  let release!: () => void;
  let entered!: () => void;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let held = false;
  rig.flags.model = async (request) => {
    if (!held && (kind === undefined || kindOf(request.system) === kind)) {
      held = true;
      entered();
      await opened;
    }
    if (inner === undefined) {
      throw new Error("no model");
    }
    return inner(request);
  };
  return { reached, release };
}
