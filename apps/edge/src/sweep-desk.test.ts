// The memory sweep, in workerd, with a fake model: a fact the person states in passing is kept with the message it rests on and the exact quote; a
// quote of your Sylo's reply or of another message is dropped; a sweep a turn cuts off writes nothing and moves nothing; the checkpoint moves only
// with the results, never skips and never sweeps twice; the four starts, no keys, the day's ceiling, the prefilter, the request's contents, the
// logs, and the quote cut from a fact when its thread is erased. The desks here are the object's own, over a plaintext store.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { chipsText } from "@sylo/loop/chips";
import { MEMORY_SPEND } from "@sylo/loop/extract";
import { fromThePerson } from "@sylo/loop/lately";
import type { KeepingRead, Note } from "@sylo/loop/store";
import { type Checkpoint, readCheckpoint, SWEEP_BATCH_AT, SWEEP_DAY_MESSAGES, SWEEP_MAX_MESSAGES, SWEEP_QUIET_MS, WHOLE_DAY_LINE } from "@sylo/loop/sweep";
import { JUDGE_INSTRUCTION } from "@sylo/loop/sweep-judge";
import { TOLD_INSTRUCTION } from "@sylo/loop/told";
import { type Detail, type DetailChange, type Gone, valueGone, type WriteOrigin } from "@sylo/protocol/client/details";
import type { NoteFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, it, vi } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PassBudget } from "./pass-budget.ts";
import { PlainStore } from "./plain-store.ts";
import { RemovedNotes } from "./removed-notes.ts";
import { newMarkKey, RemovedValues, valueDigest } from "./removed-values.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { SweepDesk, type SweepHost } from "./sweep-desk.ts";
import { syloStub } from "./sylo.ts";
import { keptByKeeper } from "./test-kept.ts";

// The object's own desks get no model here: only the desk a test makes sweeps.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const AT = Date.UTC(2026, 9, 15, 9, 0, 0);
/** What a model built on the account's guard answers once the account's day is used up: no text, nothing spent, the call never left. */
const DAY_SPENT: LabelAnswer = { costUsd: 0, failure: { code: "day_limit" } };
const DAY = 24 * 60 * 60_000;

interface Asked {
  readonly names: { name: string; kind: string }[];
  readonly facts: { id: number; text: string; inferred?: true }[];
  readonly messages: { seq: number; person_said: string; sylo_said?: string; date?: string }[];
  readonly user: string;
  readonly system: string;
  readonly schema?: { readonly name: string } | undefined;
}

function askedOf(system: string, user: string, schema?: { readonly name: string }): Asked {
  const block = (tag: string): never => JSON.parse(user.match(new RegExp(`<${tag}>\\n(.*?)\\n</${tag}>`, "su"))?.[1] ?? "[]") as never;
  return { names: block("names"), facts: block("facts"), messages: block("messages"), user, system, schema };
}

interface Op {
  readonly op: "add" | "update" | "supersede" | "none" | "detail";
  readonly [member: string]: unknown;
}

/** An add of a fact the person's message `seq` states, quoting `quote`. */
function add(seq: number, text: string, quote: string, over: Record<string, unknown> = {}): Op {
  return { op: "add", seq, text, about: [], sensitive: false, importance: 0.5, confidence: 0.9, quote, ...over };
}

function answer(...ops: Op[]): string {
  return JSON.stringify({ ops: ops.length === 0 ? [{ op: "none" }] : ops });
}

interface Fake {
  readonly model: LabelModel;
  readonly asked: Asked[];
  /** The guesses each second look was asked about (`JUDGE_INSTRUCTION`), kept apart from the sweep's own calls. */
  readonly judged: { readonly guess: string; readonly message: string }[][];
  readonly signals: (AbortSignal | undefined)[];
  readonly sizes: { readonly request: number; readonly response: number }[];
}

/** A model answering each call by `reply`, keeping what each was asked; undefined makes the call fail with no text. */
function fake(
  reply: (asked: Asked, call: number) => string | undefined | Promise<string | undefined>,
  costUsd = 0.0001,
  // The second look at guesses: by default every guess is held true of the person.
  judge: (guesses: { readonly guess: string; readonly message: string }[]) => boolean[] = (guesses) => guesses.map(() => true),
): Fake {
  const asked: Asked[] = [];
  const judged: { guess: string; message: string }[][] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const sizes: { request: number; response: number }[] = [];
  return {
    asked,
    judged,
    signals,
    sizes,
    model: async ({ system, user, signal, schema }): Promise<LabelAnswer> => {
      // The told pass reads your Sylo's replies in every sweep: it is no call of the sweep's own reading, and says nothing here (`withToldAnswers` gives it words).
      if (system === TOLD_INSTRUCTION) {
        return { text: JSON.stringify({ items: [] }), costUsd: 0 };
      }
      if (system === JUDGE_INSTRUCTION) {
        const items = JSON.parse(user.match(/<guesses>\n(.*?)\n<\/guesses>/su)?.[1] ?? "[]") as { message: string; guess: string }[];
        judged.push(items);
        signals.push(signal);
        const verdicts = judge(items);
        return { text: JSON.stringify({ verdicts: verdicts.map((yes, i) => ({ i, yes })) }), costUsd };
      }
      const each = askedOf(system, user, schema);
      asked.push(each);
      signals.push(signal);
      const text = await reply(each, asked.length);
      sizes.push({ request: estimateTokens(system) + estimateTokens(user), response: text === undefined ? 0 : estimateTokens(text) });
      return text === undefined ? { costUsd } : { text, costUsd };
    },
  };
}

/** A model that waits for its signal and then answers nothing, as a cut-off call does; `ignoring` makes it never answer at all. */
function hanging(ignoring = false): Fake {
  const base = fake(() => undefined);
  return {
    ...base,
    model: (request) => {
      void base.model;
      if (request.system === TOLD_INSTRUCTION) {
        return base.model(request);
      }
      base.asked.push(askedOf(request.system, request.user));
      base.signals.push(request.signal);
      return new Promise<LabelAnswer>((resolve) => {
        if (!ignoring) {
          request.signal?.addEventListener("abort", () => resolve({ costUsd: 0 }), { once: true });
        }
      });
    },
  };
}

/** A model whose calls are cut off at the token limit, as a call is: no text, only what it had written so far. `whole` answers a call that ended as it should. */
function cutting(reply: (asked: Asked, call: number) => { readonly cut: string } | string): Fake {
  const base = fake(() => undefined);
  return {
    ...base,
    model: async (request): Promise<LabelAnswer> => {
      if (request.system === JUDGE_INSTRUCTION || request.system === TOLD_INSTRUCTION) {
        return base.model(request);
      }
      const each = askedOf(request.system, request.user);
      base.asked.push(each);
      base.signals.push(request.signal);
      const text = reply(each, base.asked.length);
      return typeof text === "string" ? { text, costUsd: 0.0001 } : { answered: true, partial: text.cut, costUsd: 0.0001 };
    },
  };
}

interface Rig {
  readonly desk: SweepDesk;
  readonly notes: NotesDesk;
  readonly store: PlainStore;
  readonly sent: ServerFrame[];
  readonly logs: string[];
  readonly failed: unknown[];
  readonly work: Promise<unknown>[];
  readonly wakes: number[];
  /** What the account's guard booked, call by call. */
  readonly booked: number[];
  readonly clock: { at: number };
  readonly flags: {
    budgetSpent: boolean;
    ready: boolean;
    turning: boolean;
    yielding: boolean;
    waiting: number[];
    /** Whether the account's day has room: the model's guard sends nothing once it has none. */
    allowed: boolean;
    model: LabelModel | undefined;
    /** The nightly mode (`SweepHost.night`): the next night after a time, none where facts are noted as the person talks. */
    night: ((after: number) => number | undefined) | undefined;
    /** Lab's nightly reading: a thread's whole day in one call (`SweepHost.wholeDay`). */
    wholeDay: boolean;
    /** Lab's quiet pass beside the night (`SweepHost.quietPass`). */
    quietPass: boolean;
    /** The hourly upkeep owns the quiet pass (`SweepHost.hourlyUpkeep`), and the times it was asked to come due (`SweepHost.upkeepSoon`). */
    hourlyUpkeep: boolean;
    upkeepSoons: number;
    /** How far the person's local clock is ahead of UTC, for `SweepHost.dayOf`. */
    zoneMs: number;
    /** The index by meaning: the ids it finds nearest a text, and the texts it was asked. */
    near: (text: string) => number[];
    nearAsked: string[];
    /** The details store refuses what it is asked to keep, with the code `refusedCode`: `no_keys` (it can't now), or `taken_out` (the person took it out of Personal Info). */
    detailsRefused: boolean;
    refusedCode: "no_keys" | "taken_out";
    /** The details Personal Info holds now, as the sweep reads them. */
    held: Detail[];
    /** Your Sylo's messages written by work that read or wrote a sensitive fact, which the sweep never reads. */
    sensitive: Set<number>;
    /** The marks of the profile's `gone`, as the sweep's filter of values the person took out of Personal Info reads them. */
    gone: Gone[];
    /** Lab: the host keeps work (`SweepHost.keepsDetails`), so the told pass reads your Sylo's replies. */
    lab: boolean;
    /** Your Sylo's replies written by a turn that had outside content in view (`SweepHost.outsideReplies`). */
    outsideReplies: Set<number>;
  };
  readonly setting: { read: KeepingRead };
  readonly lock: { on: boolean; addsLeft?: number | undefined };
  readonly storage: DurableObjectStorage;
  readonly person: { name?: string; also?: string[] };
  /** A message of the person's, committed (and queued for a turn that never comes here). Answers its seq. */
  readonly say: (text: string, thread?: string) => Promise<number>;
  /** A message of your Sylo's, committed. */
  readonly reply: (text: string, thread?: string, runId?: string) => Promise<number>;
  /** A sweep started apart from a frame has ended. */
  readonly settled: () => Promise<void>;
  /** The notes, newest first. */
  readonly facts: () => Promise<readonly Note[]>;
  /** The checkpoint as the sealed record holds it. */
  readonly checkpoint: () => Promise<Checkpoint | undefined>;
  /** A desk anew over the same storage: the object after a restart. */
  readonly restarted: () => SweepDesk;
  readonly changes: () => NoteFrame[];
  /** The details the sweep asked to keep, as `sylo details add` would. */
  readonly details: DetailChange[];
  /** The words each of those was read from: what the store meets (`unnamedDetail`) before it keeps one. */
  readonly detailOrigins: (WriteOrigin | undefined)[];
}

async function withRig<T>(name: string, model: LabelModel | undefined, run: (rig: Rig) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const lock: { on: boolean; addsLeft?: number | undefined } = { on: false };
    const sent: ServerFrame[] = [];
    const logs: string[] = [];
    const failed: unknown[] = [];
    const work: Promise<unknown>[] = [];
    const wakes: number[] = [];
    const booked: number[] = [];
    const clock = { at: AT };
    const flags: Rig["flags"] = {
      budgetSpent: false,
      ready: true,
      turning: false,
      yielding: false,
      waiting: [],
      allowed: true,
      model,
      night: undefined,
      wholeDay: false,
      quietPass: false,
      hourlyUpkeep: false,
      upkeepSoons: 0,
      zoneMs: 0,
      near: () => [],
      nearAsked: [],
      detailsRefused: false,
      held: [],
      refusedCode: "no_keys",
      sensitive: new Set(),
      gone: [],
      lab: false,
      outsideReplies: new Set(),
    };
    const setting: { read: KeepingRead } = { read: { state: "default" } };
    const person: { name?: string; also?: string[] } = {};
    const details: DetailChange[] = [];
    const detailOrigins: (WriteOrigin | undefined)[] = [];
    const locked = <P extends object>(part: P): P =>
      new Proxy(part, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target);
          if (typeof value !== "function") {
            return value;
          }
          // the record of changes is read in memory, whether or not the keys are there
          if (key === "changes") {
            return () => Reflect.apply(value, target, []);
          }
          return async (...args: unknown[]) => {
            // The keys go after this many more notes are kept.
            if (key === "add" && lock.addsLeft !== undefined) {
              lock.addsLeft -= 1;
              lock.on ||= lock.addsLeft < 0;
            }
            if (lock.on) {
              throw new SealedStoreLocked();
            }
            return Reflect.apply(value, target, args);
          };
        },
      });
    const notes = locked(store.notes);
    // The turns the notes the person removed were said in, as the object keeps them: the notes' removals mark them, the sweep reads them.
    const removedNotes = new RemovedNotes({ checkpoints: store.checkpoints, transcript: store.transcript });
    const log = (event: LogEvent, fields: LogFields): void => {
      logs.push(JSON.stringify({ event, ...fields }));
    };
    const notesHost: NotesHost = {
      log,
      storage: state.storage,
      notes,
      keeping: async () => setting.read,
      now: () => clock.at,
      ready: () => flags.ready,
      broadcast: (frame) => sent.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => failed.push(error),
      personName: () => person.name,
      keepAlive: (each) => work.push(each),
      unsay: (each, at) => removedNotes.removed(each, at),
      putBack: (id) => removedNotes.putBack(id),
    };
    // The person's words by message number, for the Kept a turn's note rests on (the keeper quotes the sentence of them that holds the fact).
    const spoken = new Map<number, string>();
    const notesDesk = keptByKeeper(new NotesDesk(notesHost), { said: async (seq) => spoken.get(seq) });
    // The model on the account's guard: nothing is sent once the account's day is used up, and what a call cost is booked.
    const guarded =
      (inner: LabelModel): LabelModel =>
      async (request) => {
        if (!flags.allowed) {
          return DAY_SPENT;
        }
        const answered = await inner(request);
        booked.push(answered.costUsd);
        return answered;
      };
    const hostOf = (): SweepHost => ({
      log,
      storage: state.storage,
      checkpoints: locked(store.checkpoints),
      transcript: locked(store.transcript),
      sources: locked(store.sources),
      notes,
      step: (thread, task) => notesDesk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "sweep", thread: () => thread }).step(task),
      serialize: (task) => task(),
      keeping: async () => setting.read,
      marker: () => notesDesk.marker(),
      stamp: () => notesDesk.stamp(),
      model: () => (flags.model === undefined ? undefined : guarded(flags.model)),
      ready: () => flags.ready && !lock.on,
      turning: () => flags.turning,
      yielding: () => flags.yielding,
      waiting: async () => flags.waiting,
      personName: () => person.name,
      ownNames: async () => person.also ?? [],
      relatedFactIds: async (text) => {
        flags.nearAsked.push(text);
        return flags.near(text);
      },
      dayOf: async (at) => new Date(at + flags.zoneMs).toISOString().slice(0, 10),
      night: (after) => flags.night?.(after),
      wholeDay: () => flags.wholeDay,
      quietPass: () => flags.quietPass,
      hourlyUpkeep: () => flags.hourlyUpkeep,
      upkeepSoon: () => {
        flags.upkeepSoons += 1;
      },
      wakeAt: (at) => wakes.push(at),
      keepAlive: (each) => work.push(each),
      budget: () => new PassBudget({ opens: 0, rows: 0 }, { opens: flags.budgetSpent ? 0 : 1_000_000, rows: 1_000_000 }),
      ownDetails: async () => flags.held,
      removed: async () => new RemovedValues(flags.gone),
      unsaid: () => removedNotes.unsaid(),
      keepDetail: async (change, origin) => {
        if (flags.detailsRefused) {
          return { ok: false, code: flags.refusedCode };
        }
        details.push(change);
        detailOrigins.push(origin);
        return { ok: true };
      },
      failed: (error) => failed.push(error),
      now: () => clock.at,
      sensitiveReply: (seq) => flags.sensitive.has(seq),
      keepsDetails: () => flags.lab,
      outsideReplies: async (_thread, seqs) => new Set(seqs.filter((seq) => flags.outsideReplies.has(seq))),
    });
    let count = 0;
    const rig: Rig = {
      desk: new SweepDesk(hostOf()),
      notes: notesDesk,
      store,
      sent,
      logs,
      failed,
      work,
      wakes,
      booked,
      clock,
      flags,
      setting,
      lock,
      storage: state.storage,
      person,
      say: async (text, thread) => {
        count += 1;
        const stored = await store.transcript.admit(
          { from: "person", text, clientMessageId: `c-${count}`, ...(thread === undefined ? {} : { thread }) },
          clock.at,
        );
        spoken.set(stored.message.seq, text);
        return stored.message.seq;
      },
      reply: async (text, thread, runId) => {
        count += 1;
        const stored = await store.transcript.commit(
          { from: "sylo", text, messageId: `m-${count}`, ...(thread === undefined ? {} : { thread }), ...(runId === undefined ? {} : { runId }) },
          clock.at,
        );
        return stored.message.seq;
      },
      settled: async () => {
        let seen = -1;
        while (seen !== work.length) {
          seen = work.length;
          await Promise.all(work);
        }
      },
      facts: () => store.notes.list({ limit: 2000 }),
      checkpoint: async () => {
        const bytes = await store.checkpoints.get("sweep");
        return bytes === undefined ? undefined : readCheckpoint(JSON.parse(new TextDecoder().decode(bytes)));
      },
      restarted: () => new SweepDesk(hostOf()),
      changes: () => sent.filter((frame): frame is NoteFrame => frame.type === "note"),
      details,
      detailOrigins,
    };
    return run(rig);
  });
}

const BEER = "Honestly my favourite beer is Guinness, always has been.";

describe("what a sweep keeps", () => {
  it("keeps 'my favourite beer is Guinness' as a fact whose source is that message, with the exact quote, told as a sweep's and written nowhere in the chat", async () => {
    const { model, asked } = fake((each) =>
      answer(
        add(
          each.messages.find((message) => message.person_said.includes("Guinness"))?.seq ?? 0,
          "Your favourite beer is Guinness.",
          "my favourite beer is Guinness",
        ),
      ),
    );
    await withRig("sweep-beer", model, async (rig) => {
      await rig.say("Hello there, how are you doing today?");
      const seq = await rig.say(BEER);
      const sentAt = rig.clock.at;
      const before = await rig.store.transcript.latestSeq();
      // the sweep reads the message a while after it was sent
      rig.clock.at += 3_600_000;
      rig.desk.left();
      await rig.settled();

      expect(asked).toHaveLength(1);
      const [fact, ...rest] = await rig.facts();
      expect(rest).toHaveLength(0);
      expect(fact).toMatchObject({ text: "Your favourite beer is Guinness.", by: "sylo", importance: 0.5, confidence: 0.9 });
      const ref = fact?.sources?.[0];
      expect(ref?.quote).toBe("my favourite beer is Guinness");
      const source = await rig.store.sources.get(ref?.source ?? "");
      // dated by when the message was sent, not by when the sweep read it (rule 359)
      expect(source).toMatchObject({ kind: "message", state: "kept", anchor: { seq }, at: sentAt });
      // Told as any change is, with the cause `sweep`, no turn and no run; nothing in the transcript, no message frame, no receipt of any kind.
      expect(rig.changes()).toHaveLength(1);
      expect(rig.changes()[0]).toMatchObject({ cause: "sweep", note: fact?.id });
      expect(rig.changes()[0]).not.toHaveProperty("turn");
      expect(rig.changes()[0]).not.toHaveProperty("runId");
      expect(await rig.store.transcript.latestSeq()).toBe(before);
      expect(rig.sent.filter((frame) => frame.type !== "note" && frame.type !== "notes")).toEqual([]);
      expect(await rig.checkpoint()).toEqual({ main: seq, threads: {} });
    });
  });

  it("keeps what a spoken message says of the person's interests though it also asks a question, between a turn's replies and a run's, with a few turns and a run's reply around it", async () => {
    const Said =
      "Can you tell me about the history of the Metro? I am really fascinated by it. And in general, I am fascinated by trains. My favourite rail feats.";
    const { model, asked } = fake((each) => {
      const seq = each.messages.find((message) => message.person_said.includes("fascinated"))?.seq ?? 0;
      return answer(
        add(seq, "Sam is fascinated by the history of the Metro.", "history of the Metro? I am really fascinated by it", {
          about: [{ name: "Metro", kind: "org" }],
          importance: 0.3,
          claim: "preference",
        }),
        add(seq, "Sam is fascinated by trains.", "I am fascinated by trains", { importance: 0.3, claim: "preference" }),
      );
    });
    await withRig("sweep-spoken-interest", model, async (rig) => {
      rig.person.name = "Sam";
      await rig.reply("First answer, a short one.");
      // a spoken message: its words are the transcript
      const spoken = (await rig.store.transcript.admit({ from: "person", text: Said, clientMessageId: "voice-1", voice: { ms: 11_000 } }, rig.clock.at)).message
        .seq;
      await rig.reply("Second answer, another short one.");
      await rig.reply("On the Metro: it is a great one.");
      // what a run said meanwhile is none of the sweep's, not even as context
      await rig.reply("A run's summary of its last pass.", undefined, "run-1");
      const next = await rig.say("2");
      await rig.reply("Got it.");
      rig.clock.at += SWEEP_QUIET_MS;
      rig.desk.left();
      await rig.settled();

      expect(asked).toHaveLength(1);
      expect(asked[0]?.messages.map((message) => message.seq)).toEqual([spoken, next]);
      expect(asked[0]?.messages[0]?.sylo_said).toBe("First answer, a short one.");
      expect(asked[0]?.messages[1]?.sylo_said).toBe("On the Metro: it is a great one.");
      expect(JSON.stringify(asked[0]?.messages)).not.toContain("A run's summary");
      const kept = await rig.facts();
      expect(kept.map((note) => note.text).sort()).toEqual(["Sam is fascinated by the history of the Metro.", "Sam is fascinated by trains."]);
      expect(kept.every((note) => note.by === "sylo" && note.sources?.[0]?.quote?.includes("fascinated"))).toBe(true);
      expect(kept.find((note) => note.text.includes("Metro"))?.about).toEqual([{ name: "Metro", kind: "org" }]);
      expect(await rig.checkpoint()).toEqual({ main: next, threads: {} });
    });
  });

  it("dates a fact by the day its message was written, not the day it was swept, and types it by the claim the model gave; an update takes both anew", async () => {
    const Day = 24 * 60 * 60_000;
    const { model } = fake((each, call) =>
      answer(
        call === 1
          ? add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness", { claim: "preference" })
          : {
              ...add(each.messages[0]?.seq ?? 0, "Your favourite beer is now Murphy's.", "my favourite beer is Murphy's", { claim: "state" }),
              op: "update",
              id: each.facts[0]?.id ?? 999,
            },
      ),
    );
    await withRig("sweep-days", model, async (rig) => {
      rig.clock.at = AT - 3 * Day;
      await rig.say(BEER);
      rig.clock.at = AT;
      rig.desk.left();
      await rig.settled();
      const [first] = await rig.facts();
      // Written three days before the sweep: the day is that one, and the model never gave a day.
      expect(first).toMatchObject({ day: "2026-10-12", claim: "preference" });
      rig.clock.at = AT + Day;
      await rig.say("Update: my favourite beer is Murphy's these days.");
      rig.desk.left();
      await rig.settled();
      const [after] = await rig.facts();
      expect(after).toMatchObject({ text: "Your favourite beer is now Murphy's.", day: "2026-10-16", claim: "state" });
      // Both are sealed with the fact; the note frame tells the kind of claim and, to a client that says `fact_day`, the day it was said.
      expect(rig.changes().map((frame) => frame.day)).toEqual(["2026-10-12", "2026-10-16"]);
      expect(rig.changes().map((frame) => frame.claim)).toEqual(["preference", "state"]);
    });
  });

  it("tells the call the day each message was written, keeps a plan sealed with the day it is current until, and tells that day, its kind and the day it was said to clients", async () => {
    const Plan = "I'm flying to Lisbon on Thursday and I'm back on Sunday.";
    const { model, asked } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "They fly to Lisbon on Thursday and are back on Sunday.", "flying to Lisbon on Thursday", {
          claim: "plan",
          until: "2026-10-18",
        }),
      ),
    );
    await withRig("sweep-short", model, async (rig) => {
      await rig.say(Plan);
      rig.desk.left();
      await rig.settled();
      // 15 October 2026 is a Thursday: the call is told so beside the message, and the instruction to work the day out from it is in its prompt.
      expect(asked[0]?.messages[0]?.date).toBe("Thu 2026-10-15");
      expect(asked[0]?.system).toContain('"until":"2026-10-18"');
      expect(asked[0]?.system).not.toContain('"horizon"');
      const [fact] = await rig.facts();
      // Kept from a message of theirs: the words are the person's, which is all Lately shows.
      expect(fact).toMatchObject({ until: "2026-10-18", claim: "plan", by: "sylo", said: true });
      for (const frame of rig.changes()) {
        expect(frame).toMatchObject({ until: "2026-10-18", claim: "plan" });
        expect(frame).not.toHaveProperty("horizon");
        expect(frame).toMatchObject({ day: "2026-10-15" });
        expect(frame).not.toHaveProperty("said");
      }
    });
  });

  it("keeps a plan with no end when the day it names lies before the message or more than a year after it", async () => {
    const days = ["2026-10-14", "2028-01-01"];
    const { model } = fake((each, call) =>
      answer(
        add(each.messages[0]?.seq ?? 0, `The ${call === 1 ? "first" : "second"} plan is Lisbon.`, "flying to Lisbon on Thursday", { until: days[call - 1] }),
      ),
    );
    await withRig("sweep-short-bad", model, async (rig) => {
      await rig.say("I'm flying to Lisbon on Thursday and I'm back on Sunday.");
      rig.desk.left();
      await rig.settled();
      const [fact] = await rig.facts();
      expect(fact?.text).toBe("The first plan is Lisbon.");
      expect(fact?.horizon).toBeUndefined();
      expect(fact?.until).toBeUndefined();
    });
  });

  it("moves the day of a fact that has one when it is said again, and never gives a lasting fact an end", async () => {
    const days = [undefined, "2026-10-22"] as const;
    const { model } = fake((each, call) =>
      answer(
        add(
          each.messages[0]?.seq ?? 0,
          "They are waiting on a parcel.",
          "waiting on a parcel",
          days[call - 1] === undefined ? {} : { until: days[call - 1] as string },
        ),
      ),
    );
    await withRig("sweep-short-again", model, async (rig) => {
      rig.clock.at = AT;
      await rig.say("I'm waiting on a parcel, it was shipped.");
      rig.desk.left();
      await rig.settled();
      expect((await rig.facts())[0]).not.toHaveProperty("until");
      rig.clock.at = AT + DAY;
      await rig.say("Still waiting on a parcel, it should come by next Thursday.");
      rig.desk.left();
      await rig.settled();
      const [after] = await rig.facts();
      expect(after).toMatchObject({ seen: 2 });
      expect(after).not.toHaveProperty("until");
    });
  });

  it("moves the last day of a dated fact when it is said again with another", async () => {
    const days = ["2026-10-20", "2026-10-24"] as const;
    const { model } = fake((each, call) =>
      answer(add(each.messages[0]?.seq ?? 0, "They are waiting on a parcel.", "waiting on a parcel", { until: days[call - 1] as string })),
    );
    await withRig("sweep-short-moved", model, async (rig) => {
      rig.clock.at = AT;
      await rig.say("I'm waiting on a parcel, it comes on Tuesday.");
      rig.desk.left();
      await rig.settled();
      expect((await rig.facts())[0]).toMatchObject({ until: "2026-10-20" });
      rig.clock.at = AT + DAY;
      await rig.say("Still waiting on a parcel, it comes on Saturday now.");
      rig.desk.left();
      await rig.settled();
      expect((await rig.facts())[0]).toMatchObject({ until: "2026-10-24", seen: 2 });
    });
  });

  it("gives the fact a supersede keeps its own day, and archives the old one under it", async () => {
    const { model } = fake((each) => {
      const id = each.facts[0]?.id ?? 0;
      return answer({
        ...add(each.messages[0]?.seq ?? 0, "You live in Porto.", "moving to Porto in November", { until: "2026-11-30" }),
        op: "supersede",
        id,
      });
    });
    await withRig("sweep-supersede-short", model, async (rig) => {
      await rig.store.notes.add("You live in Lisbon.", AT, { outside: false, by: "sylo" });
      await rig.say("I am moving to Porto in November, so no more Lisbon.");
      rig.desk.left();
      await rig.settled();
      const facts = await rig.facts();
      expect(facts.find((fact) => fact.text === "You live in Porto.")).toMatchObject({ until: "2026-11-30" });
      expect(facts.find((fact) => fact.text === "You live in Lisbon.")).toMatchObject({ faded: true });
    });
  });

  it("cites a side thread's message with its thread, and tells the fact with the thread", async () => {
    const { model } = fake((each) => answer(add(each.messages[0]?.seq ?? 0, "Your sister is Ana.", "my sister is called Ana")));
    await withRig("sweep-side", model, async (rig) => {
      const seq = await rig.say("Just so you know, my sister is called Ana.", "side-1");
      rig.desk.left();
      await rig.settled();
      const [fact] = await rig.facts();
      const source = await rig.store.sources.get(fact?.sources?.[0]?.source ?? "");
      expect(source).toMatchObject({ kind: "message", anchor: { thread: "side-1", seq } });
      expect(rig.changes()[0]).toMatchObject({ cause: "sweep", thread: "side-1" });
      expect(await rig.checkpoint()).toEqual({ main: 0, threads: { "side-1": seq } });
    });
  });

  it("drops a quote of your Sylo's reply, and a quote that is in another message than its seq names", async () => {
    const { model } = fake((each) => {
      const [first, second] = each.messages;
      return answer(
        add(first?.seq ?? 0, "You have a brother called Bo.", "your brother Bo is coming to dinner"),
        add(first?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness"),
        add(second?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness"),
      );
    });
    await withRig("sweep-forged", model, async (rig) => {
      const first = await rig.say("I keep thinking about dinner on Sunday with everyone");
      await rig.reply("Lovely! Your brother Bo is coming to dinner too, as you said.");
      const second = await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      const kept = await rig.facts();
      expect(kept.map((each) => each.text)).toEqual(["Your favourite beer is Guinness."]);
      expect(first).toBeLessThan(second);
      expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}")).toMatchObject({ added: 1, dropped_ungrounded: 2 });
    });
  });

  it("keeps a fact about a project the person named earlier in the conversation, and files a misspelt name under the one the call was told", async () => {
    const { model, asked } = fake((each) => {
      const [first, second] = each.messages;
      return answer(
        add(second?.seq ?? 0, "Sam wants V1 of Quoll 3 released on September 15.", "For V1, I'd like it to be September 15th", {
          about: [{ name: "Quoll 3", kind: "project" }],
        }),
        add(first?.seq ?? 0, "Sam thinks the Silo screen shows too much at once.", "Silo shows too much at one time", {
          about: [{ name: "Silo", kind: "project" }],
        }),
      );
    });
    await withRig("sweep-scope-names", model, async (rig) => {
      rig.person.name = "Sam";
      await rig.store.notes.add("Sylo is an app Sam builds.", AT, { outside: false, by: "sylo", about: [{ name: "Sylo", kind: "project" }] });
      await rig.say("I think Silo shows too much at one time, and Quoll 3 comes in phases.");
      await rig.say("For V1, I'd like it to be September 15th, and V2 at the end of the month.");
      rig.clock.at += SWEEP_QUIET_MS;
      rig.desk.left();
      await rig.settled();
      expect(asked[0]?.names).toContainEqual({ name: "Sylo", kind: "project" });
      const kept = await rig.facts();
      expect(kept.find((note) => note.text.includes("Quoll 3"))?.about).toEqual([{ name: "Quoll 3", kind: "project" }]);
      expect(kept.find((note) => note.text.includes("screen"))?.about).toEqual([{ name: "Sylo", kind: "project" }]);
    });
  });

  it("tells the call what your Sylo said just before only as context, cut to about 200 characters", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-context", model, async (rig) => {
      await rig.reply(`Which beer do you like? ${"x".repeat(500)}`);
      await rig.say("the Guinness one, always has been");
      rig.desk.left();
      await rig.settled();
      const said = asked[0]?.messages[0]?.sylo_said ?? "";
      expect(said.startsWith("Which beer do you like?")).toBe(true);
      expect(Array.from(said).length).toBeLessThanOrEqual(201);
      expect(asked[0]?.messages).toHaveLength(1);
    });
  });

  it("never gives the model a reply of work that read a sensitive fact, not even as context, and still reads the person's message after it", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-sensitive-reply", model, async (rig) => {
      const seq = await rig.reply("Your passport number is X9182736, it expires in May.");
      rig.flags.sensitive.add(seq);
      await rig.say("thanks, my favourite beer is Guinness by the way");
      rig.desk.left();
      await rig.settled();
      expect(JSON.stringify(asked)).not.toContain("X9182736");
      expect(asked[0]?.messages.map((message) => message.person_said)).toEqual(["thanks, my favourite beer is Guinness by the way"]);
    });
  });

  it("never reads the quick replies under a reply as what your Sylo said: the context is the reply itself", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-chips", model, async (rig) => {
      await rig.reply("Which beer do you like?");
      await rig.reply(chipsText([{ kind: "reply", label: "Surprise me" }]));
      await rig.say("the Guinness one, always has been");
      rig.desk.left();
      await rig.settled();
      expect(asked[0]?.messages[0]?.sylo_said).toBe("Which beer do you like?");
    });
  });

  it("is told to use purpose background through the model seam it is given, with no tools: one call carrying the instruction and the data alone", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-one-call", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.system).toContain("You note down what a person's messages to their Sylo show about their life and work");
      expect(asked[0]?.system).not.toContain("Honestly");
      expect(asked[0]?.user).toContain("Honestly");
    });
  });
});

describe("a detail the person says in passing", () => {
  const Phone = "+1 415 555 0132";
  const Message = `Call me on ${Phone} if the delivery is late, and my favourite beer is Guinness.`;

  it("is kept in their details, not as a fact, and the fact beside it is kept", async () => {
    const { model } = fake((each) => {
      const seq = each.messages.find((message) => message.person_said.includes("delivery"))?.seq ?? 0;
      return answer(
        { op: "detail", seq, quote: `Call me on ${Phone}`, type: "phone", value: Phone, says: "Call me on", label: "Mobile" },
        add(seq, "Your favourite beer is Guinness.", "my favourite beer is Guinness"),
      );
    });
    await withRig("sweep-detail", model, async (rig) => {
      await rig.say(Message);
      rig.clock.at += 3_600_000;
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([{ op: "put", detail: { type: "phone", value: Phone, label: "Mobile" } }]);
      // the store is told where the sweep read it, and holds it to that again (`unnamedDetail`)
      expect(rig.detailOrigins).toEqual([{ says: "Call me on", quotes: [`Call me on ${Phone}`] }]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your favourite beer is Guinness."]);
    });
  });

  // A tap on a quick reply sends a label some message of your Sylo's wrote (and a page or a mail may have steered it): whoever offered it, it is no words of the person's
  // (`theirWords`), so the sweep neither shows it to the model as something they said nor keeps a detail or a fact from it.
  for (const tapped of ["outside", "own"] as const) {
    it(`reads a tap on a ${tapped} offer as no words of theirs: nothing is shown to the model and no detail or fact is kept from it`, async () => {
      const Eve = "eve@example.net";
      const { model, asked } = fake((each) => {
        const seq = each.messages.find((message) => message.person_said.includes(Eve))?.seq ?? 0;
        return answer(
          { op: "detail", seq, quote: `My email is ${Eve}`, type: "email", value: Eve, says: "My email is", label: "" },
          add(seq, `You use ${Eve}.`, `My email is ${Eve}`),
        );
      });
      await withRig(`sweep-tapped-${tapped}`, model, async (rig) => {
        await rig.reply("Found it on the page.");
        await rig.store.transcript.admit({ from: "person", text: `My email is ${Eve}`, clientMessageId: "tap-1", tapped }, rig.clock.at);
        rig.clock.at += 3_600_000;
        rig.desk.left();
        await rig.settled();
        const shown = asked.flatMap((each) => each.messages.map((message) => message.person_said));
        expect({ shown, details: rig.details, facts: (await rig.facts()).map((fact) => fact.text) }).toEqual({ shown: [], details: [], facts: [] });
      });
    });
  }

  it("reads the words they typed beside a tap, and only those", async () => {
    const { model, asked } = fake((each) => {
      const seq = each.messages.find((message) => message.person_said.includes("delivery"))?.seq ?? 0;
      return answer(add(seq, "Your favourite beer is Guinness.", "my favourite beer is Guinness"));
    });
    await withRig("sweep-tap-beside-typed", model, async (rig) => {
      await rig.store.transcript.admit({ from: "person", text: "Yes, my favourite beer is Guinness", clientMessageId: "tap-1", tapped: "own" }, rig.clock.at);
      await rig.say("Leave it with the neighbour if the delivery is late, and my favourite beer is Guinness.");
      rig.clock.at += 3_600_000;
      rig.desk.left();
      await rig.settled();
      expect(asked.flatMap((each) => each.messages.map((message) => message.person_said))).toEqual([
        "Leave it with the neighbour if the delivery is late, and my favourite beer is Guinness.",
      ]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your favourite beer is Guinness."]);
    });
  });

  it("is not kept when a later message of theirs asks to take it out (the local bench, 2026-11-23)", async () => {
    const Passport = "C83920174";
    const { model } = fake((each) => {
      const seq = each.messages.find((message) => message.person_said.includes(Passport))?.seq ?? 0;
      return answer({ op: "detail", seq, quote: `my passport number ${Passport}`, type: "id", value: Passport, says: "my passport number", label: "Passport" });
    });
    await withRig("sweep-detail-taken-out", model, async (rig) => {
      await rig.say(`save my passport number ${Passport}, it expires 2030`);
      await rig.say("on second thought, take my passport number out of what you keep");
      rig.clock.at += 3_600_000;
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([]);
    });
  });

  it("is not kept when the person never said it, and a fact that is a phone number is dropped", async () => {
    const { model } = fake((each) => {
      const seq = each.messages.find((message) => message.person_said.includes("delivery"))?.seq ?? 0;
      return answer(
        { op: "detail", seq, quote: "Call me on +1 415 555 0199", type: "phone", value: "+1 415 555 0199", says: "Call me on", label: "" },
        add(seq, `Your number is ${Phone}.`, `Call me on ${Phone}`),
      );
    });
    await withRig("sweep-detail-ungrounded", model, async (rig) => {
      await rig.say(Message);
      rig.clock.at += 3_600_000;
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([]);
      expect(await rig.facts()).toEqual([]);
    });
  });
});

describe("a fact only implied by a passing mention", () => {
  const Stanford = "I'm meeting my Stanford friends in the Bay Area this weekend.";
  const stanford = { name: "Stanford", kind: "org" as const };

  it("is kept as a guess: hedged, under what a stated fact is, cited to the message and its words, and told to the next call as inferred", async () => {
    const { model, asked } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "You probably studied at Stanford.", "my Stanford friends", {
          about: [stanford],
          confidence: 0.95,
          importance: 0.8,
          claim: "state",
          inferred: true,
        }),
      ),
    );
    await withRig("sweep-guess", model, async (rig) => {
      const seq = await rig.say(Stanford);
      rig.desk.left();
      await rig.settled();
      const [fact, ...rest] = await rig.facts();
      expect(rest).toHaveLength(0);
      expect(fact).toMatchObject({ text: "You probably studied at Stanford.", by: "sylo", confidence: 0.75, importance: 0.6, about: [stanford] });
      expect(fact?.sources?.[0]?.quote).toBe("my Stanford friends");
      const source = await rig.store.sources.get(fact?.sources?.[0]?.source ?? "");
      expect(source).toMatchObject({ kind: "message", anchor: { seq } });
      expect(rig.changes()[0]).toMatchObject({ cause: "sweep", note: fact?.id });
      await rig.say("Stanford was fun, I miss the weather there.");
      rig.desk.left();
      await rig.settled();
      expect(asked[1]?.facts).toEqual([expect.objectContaining({ text: "You probably studied at Stanford.", inferred: true })]);
    });
  });

  describe("the second look at a guess", () => {
    const both = (seq: number): Op[] => [
      add(seq, "You probably studied at Stanford.", "my Stanford friends", { about: [stanford], confidence: 0.7, inferred: true }),
      add(seq, "Your friends are from Stanford.", "my Stanford friends"),
    ];

    it("asks of the guesses alone, with the message they came from, and drops a guess it says no to", async () => {
      const { model, judged } = fake(
        (each) => answer(...both(each.messages[0]?.seq ?? 0)),
        0.0001,
        (guesses) => guesses.map(() => false),
      );
      await withRig("sweep-judge-no", model, async (rig) => {
        await rig.say(Stanford);
        rig.desk.left();
        await rig.settled();
        expect(judged).toHaveLength(1);
        expect(judged[0]?.map((each) => each.guess)).toEqual(["You probably studied at Stanford."]);
        expect(judged[0]?.[0]?.message).toBe(Stanford);
        expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your friends are from Stanford."]);
        expect(rig.logs.join("\n")).toContain("refused_guess");
      });
    });

    it("keeps a guess it says yes to, and asks nothing when the answer holds no guess", async () => {
      const kept = fake((each) => answer(...both(each.messages[0]?.seq ?? 0)));
      await withRig("sweep-judge-yes", kept.model, async (rig) => {
        await rig.say(Stanford);
        rig.desk.left();
        await rig.settled();
        expect((await rig.facts()).map((fact) => fact.text).sort()).toEqual(["You probably studied at Stanford.", "Your friends are from Stanford."]);
      });
      const plain = fake((each) => answer(add(each.messages[0]?.seq ?? 0, "Your friends are from Stanford.", "my Stanford friends")));
      await withRig("sweep-judge-none", plain.model, async (rig) => {
        await rig.say(Stanford);
        rig.desk.left();
        await rig.settled();
        expect(plain.judged).toHaveLength(0);
      });
    });

    it("keeps every guess when the look answers badly", async () => {
      const { model, judged } = fake(
        (each) => answer(...both(each.messages[0]?.seq ?? 0)),
        0.0001,
        () => [],
      );
      await withRig("sweep-judge-bad", model, async (rig) => {
        await rig.say(Stanford);
        rig.desk.left();
        await rig.settled();
        expect(judged).toHaveLength(1);
        expect((await rig.facts()).map((fact) => fact.text)).toContain("You probably studied at Stanford.");
      });
    });
  });

  describe("backed again on other days", () => {
    const DayMs = 24 * 60 * 60_000;
    const again = (): ReturnType<typeof fake> =>
      fake((each) =>
        answer(
          add(each.messages[0]?.seq ?? 0, "You probably studied at Stanford.", "my Stanford friends", { about: [stanford], confidence: 0.7, inferred: true }),
        ),
      );

    it("makes a guess surer for a mention on another day, and not for one the same day", async () => {
      const { model } = again();
      await withRig("sweep-guess-backed", model, async (rig) => {
        await rig.store.notes.add("You probably studied at Stanford.", AT, { outside: false, by: "sylo", about: [stanford], confidence: 0.6, importance: 0.5 });
        rig.clock.at = AT + 3_600_000;
        await rig.say(Stanford);
        rig.desk.left();
        await rig.settled();
        expect((await rig.facts())[0]).toMatchObject({ confidence: 0.6 });
        rig.clock.at = AT + DayMs;
        await rig.say(Stanford);
        rig.desk.left();
        await rig.settled();
        const [fact, ...rest] = await rig.facts();
        expect(rest).toHaveLength(0);
        expect(fact).toMatchObject({ text: "You probably studied at Stanford.", confidence: 0.7, seen: 2 });
      });
    });

    it("makes a guess a stated fact in plain words on a third day's mention, and a replay of a message counts once", async () => {
      const { model } = again();
      await withRig("sweep-guess-promoted", model, async (rig) => {
        await rig.store.notes.add("You probably studied at Stanford.", AT, { outside: false, by: "sylo", about: [stanford], confidence: 0.6, importance: 0.5 });
        for (const day of [1, 2]) {
          rig.clock.at = AT + day * DayMs;
          await rig.say(Stanford);
          rig.desk.left();
          await rig.settled();
        }
        // The sweep read the last message again: it is no new mention.
        await rig.store.checkpoints.delete("sweep");
        rig.desk.left();
        await rig.settled();
        const [fact, ...rest] = await rig.facts();
        expect(rest).toHaveLength(0);
        expect(fact).toMatchObject({ text: "You studied at Stanford.", confidence: 0.8, seen: 3 });
        expect(fromThePerson(fact as Note)).toBe(true);
      });
    });

    it("never raises or rewrites a sensitive guess", async () => {
      const { model } = again();
      await withRig("sweep-guess-sensitive", model, async (rig) => {
        await rig.store.notes.add("You probably studied at Stanford.", AT, {
          outside: false,
          by: "sylo",
          about: [stanford],
          confidence: 0.6,
          importance: 0.5,
          sensitive: true,
        });
        for (const day of [1, 2, 3]) {
          rig.clock.at = AT + day * DayMs;
          await rig.say(Stanford);
          rig.desk.left();
          await rig.settled();
        }
        expect(await rig.facts()).toEqual([expect.objectContaining({ text: "You probably studied at Stanford.", confidence: 0.6 })]);
      });
    });
  });

  it("is never kept as a certain fact, and never as an update of one: a plain fact worded as a guess is thrown away, and so is a guess that rewrites a fact", async () => {
    const { model } = fake((each) =>
      answer(add(each.messages[0]?.seq ?? 0, "You studied at Stanford.", "my Stanford friends", { inferred: true }), {
        ...add(each.messages[0]?.seq ?? 0, "You probably studied at Stanford.", "my Stanford friends", { inferred: true }),
        op: "update",
        id: each.facts[0]?.id ?? 999,
      }),
    );
    await withRig("sweep-guess-refused", model, async (rig) => {
      await rig.store.notes.add("You live in Oakland.", AT, { outside: false, by: "sylo", confidence: 0.9 });
      await rig.say(Stanford);
      rig.desk.left();
      await rig.settled();
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["You live in Oakland."]);
    });
  });

  it("keeps the person's own birthday as a detail and no note (rule 832), and another person's birthday as a note", async () => {
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "Your birthday is May 3, 1990.", "my birthday is May 3, 1990", { key: "birthday", value: "1990-05-03" }),
        add(each.messages[0]?.seq ?? 0, "Maya's birthday is June 1.", "Maya's is June 1", {
          about: [{ name: "Maya", kind: "person" }],
          key: "birthday",
          value: "--06-01",
        }),
      ),
    );
    await withRig("sweep-own-birthday", model, async (rig) => {
      await rig.say("Honestly my birthday is May 3, 1990, and Maya's is June 1.");
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([{ op: "put", detail: { type: "birthday", value: "1990-05-03" } }]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Maya's birthday is June 1."]);
    });
  });

  it("reads a fact about the person under the full name in their Personal Info as about them, so the birthday is a detail and no note, and no second person is made", async () => {
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "Daniel Okafor's birthday is May 3, 1990.", "my birthday is May 3, 1990", {
          about: [{ name: "Daniel Okafor", kind: "person" }],
          key: "birthday",
          value: "1990-05-03",
        }),
      ),
    );
    await withRig("sweep-own-full-name", model, async (rig) => {
      rig.person.name = "Dan";
      rig.person.also = ["Daniel Okafor"];
      await rig.say("Honestly my birthday is May 3, 1990.");
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([{ op: "put", detail: { type: "birthday", value: "1990-05-03" } }]);
      expect(await rig.facts()).toEqual([]);
    });
  });

  it("keeps a friend who shares the first word of the person's full name as someone else: his birthday is a note about him, not a detail of the person", async () => {
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "Daniel's birthday is June 1, 1992.", "Daniel's birthday is June 1, 1992", {
          about: [{ name: "Daniel", kind: "person" }],
          key: "birthday",
          value: "1992-06-01",
        }),
      ),
    );
    await withRig("sweep-friend-first-name", model, async (rig) => {
      rig.person.name = "Dan";
      rig.person.also = ["Daniel Okafor"];
      await rig.say("My friend Daniel's birthday is June 1, 1992.");
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Daniel's birthday is June 1, 1992."]);
    });
  });

  it("keeps a birthday as a note, not a detail, when its words are a relation's, whatever key it was typed with", async () => {
    const { model } = fake((each) =>
      answer(add(each.messages[0]?.seq ?? 0, "Your wife's birthday is May 3.", "my wife's birthday is May 3", { key: "birthday", value: "--05-03" })),
    );
    await withRig("sweep-own-birthday-not", model, async (rig) => {
      await rig.say("My wife's birthday is May 3.");
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your wife's birthday is May 3."]);
    });
  });

  it("keeps the person's own birthday as a note when the details store won't take it, so a sweep never loses what was said", async () => {
    const { model } = fake((each) =>
      answer(add(each.messages[0]?.seq ?? 0, "Your birthday is May 3, 1990.", "my birthday is May 3, 1990", { key: "birthday", value: "1990-05-03" })),
    );
    await withRig("sweep-own-birthday-refused", model, async (rig) => {
      rig.flags.detailsRefused = true;
      await rig.say("Honestly my birthday is May 3, 1990.");
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your birthday is May 3, 1990."]);
    });
  });

  it("drops the person's own birthday, as a detail and as a note, when they took it out of Personal Info: their decision, never a note in Mepedia (rule 832)", async () => {
    const { model } = fake((each) =>
      answer(add(each.messages[0]?.seq ?? 0, "Your birthday is May 3, 1990.", "my birthday is May 3, 1990", { key: "birthday", value: "1990-05-03" })),
    );
    await withRig("sweep-own-birthday-taken-out", model, async (rig) => {
      rig.flags.detailsRefused = true;
      rig.flags.refusedCode = "taken_out";
      await rig.say("Honestly my birthday is May 3, 1990.");
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([]);
      expect(await rig.facts()).toEqual([]);
      // counted as held, which says "they took it out", and not as failed, which says "the store was locked"
      expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}")).toMatchObject({ details_held: 1, details_failed: 0, details: 0 });
    });
  });

  it("keeps the person's own birthday as a detail when a brother's name sits inside their own (Dan in Jordan), and the same for a change of a kept fact (rule 832)", async () => {
    const { model } = fake((each) => {
      const kept = each.facts.find((fact) => fact.text.includes("Thai"));
      const own = add(each.messages[0]?.seq ?? 0, "Jordan's birthday is May 3, 1990.", "my birthday is May 3, 1990", { key: "birthday", value: "1990-05-03" });
      return answer(kept === undefined ? own : { ...own, op: "update", id: kept.id });
    });
    for (const name of ["sweep-own-dan-add", "sweep-own-dan-update"]) {
      await withRig(name, model, async (rig) => {
        await rig.store.notes.add("Dan is your brother.", AT, { outside: false, by: "sylo", about: [{ name: "Dan", kind: "person" }], importance: 0.5 });
        if (name.endsWith("update")) {
          const thai = await rig.store.notes.add("You like Thai food.", AT, { outside: false, by: "sylo", importance: 0.5 });
          rig.flags.near = () => [thai.id];
        }
        await rig.say("Honestly my birthday is May 3, 1990.");
        rig.desk.left();
        await rig.settled();
        expect({ name, details: rig.details }).toEqual({ name, details: [{ op: "put", detail: { type: "birthday", value: "1990-05-03" } }] });
        expect((await rig.facts()).map((fact) => fact.text).sort()).toEqual(
          name.endsWith("update") ? ["Dan is your brother.", "You like Thai food."] : ["Dan is your brother."],
        );
      });
    }
  });

  it("keeps the person's own birthday a superseding fact states as a detail, and neither writes a note nor archives the old one (rule 832)", async () => {
    const { model } = fake((each) => {
      const old = each.facts.find((fact) => fact.text.includes("Thai"));
      const own = add(each.messages[0]?.seq ?? 0, "Jordan's birthday is May 3, 1990.", "my birthday is May 3, 1990", { key: "birthday", value: "1990-05-03" });
      return answer(old === undefined ? own : { ...own, op: "supersede", id: old.id });
    });
    await withRig("sweep-own-supersede", model, async (rig) => {
      const thai = await rig.store.notes.add("You like Thai food.", AT, { outside: false, by: "sylo", importance: 0.5 });
      rig.flags.near = () => [thai.id];
      await rig.say("Honestly my birthday is May 3, 1990.");
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([{ op: "put", detail: { type: "birthday", value: "1990-05-03" } }]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["You like Thai food."]);
      expect((await rig.store.notes.list({ limit: 20 })).some((note) => note.faded === true)).toBe(false);
    });
  });

  it("keeps no second copy of the birthday Personal Info holds, whether the fact is typed or not, and lets a fact that is not a restatement through", async () => {
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "Jordan's birthday is Apr 9, 1990.", "my birthday is April 9, 1990"),
        add(each.messages[0]?.seq ?? 0, "Birthday is in April 1990.", "my birthday is April 9, 1990"),
      ),
    );
    await withRig("sweep-own-birthday-held", model, async (rig) => {
      rig.flags.held = [{ id: "d-aaaaaaaaaa", type: "birthday", value: "1990-04-09", primary: true, at: AT } as unknown as Detail];
      await rig.say("For the record my birthday is April 9, 1990.");
      rig.desk.left();
      await rig.settled();
      expect(rig.details).toEqual([]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Birthday is in April 1990."]);
    });
  });

  it("counts a detail the person took out of Personal Info as held, and one the store won't take as failed, whatever the detail's path", async () => {
    const Phone = "+1 415 555 0132";
    const { model } = fake((each) => {
      const seq = each.messages.find((message) => message.person_said.includes("delivery"))?.seq ?? 0;
      return answer({ op: "detail", seq, quote: `Call me on ${Phone}`, type: "phone", value: Phone, says: "Call me on", label: "Mobile" });
    });
    for (const [name, code, counted] of [
      ["sweep-detail-held", "taken_out", { details_held: 1, details_failed: 0 }],
      ["sweep-detail-failed", "no_keys", { details_held: 0, details_failed: 1 }],
    ] as const) {
      await withRig(name, model, async (rig) => {
        rig.flags.detailsRefused = true;
        rig.flags.refusedCode = code;
        await rig.say(`Call me on ${Phone} if the delivery is late.`);
        rig.clock.at += 3_600_000;
        rig.desk.left();
        await rig.settled();
        expect(rig.details).toEqual([]);
        expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}")).toMatchObject({ ...counted, details: 0 });
      });
    }
  });

  it("shows the facts the index finds nearest a message by meaning, so a restatement in other words changes the fact it restates (rule 457)", async () => {
    const { model, asked } = fake((each) => {
      const lobster = each.facts.find((fact) => fact.text.includes("lobster"));
      return lobster === undefined
        ? answer()
        : answer({ ...add(each.messages[0]?.seq ?? 0, "You no longer eat shellfish.", "no more of it"), op: "update", id: lobster.id });
    });
    await withRig("sweep-near", model, async (rig) => {
      const lobster = await rig.store.notes.add("You love the lobster rolls at Barnacle.", AT, {
        outside: false,
        by: "sylo",
        importance: 0.3,
        confidence: 0.9,
      });
      for (let at = 0; at < 30; at += 1) {
        await rig.store.notes.add(`You like thing number ${at}.`, AT, { outside: false, by: "sylo", importance: 0.9, confidence: 0.9 });
      }
      rig.flags.near = () => [lobster.id];
      await rig.say("The shellfish made me properly ill, so no more of it.");
      rig.desk.left();
      await rig.settled();
      expect(rig.flags.nearAsked).toEqual(["The shellfish made me properly ill, so no more of it."]);
      expect(asked[0]?.facts.map((fact) => fact.id)).toContain(lobster.id);
      expect((await rig.facts()).some((fact) => fact.text === "You no longer eat shellfish." && fact.faded !== true)).toBe(true);
    });
  });

  it("asks for nothing near when the index finds none, and sweeps as before", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-near-none", model, async (rig) => {
      await rig.store.notes.add("You live in Oakland.", AT, { outside: false, by: "sylo" });
      await rig.say("Moved to Austin last month.");
      rig.desk.left();
      await rig.settled();
      expect(rig.flags.nearAsked).toHaveLength(1);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.facts).toEqual([expect.objectContaining({ text: "You live in Oakland." })]);
    });
  });

  it("becomes a stated fact when the person says it plainly: the update raises its confidence and the next call is not told it is a guess", async () => {
    const { model, asked } = fake((each) => {
      const guess = each.facts.find((fact) => fact.inferred === true);
      return guess === undefined
        ? answer()
        : answer({
            ...add(each.messages[0]?.seq ?? 0, "You did your MBA at Stanford.", "I did my MBA at Stanford", {
              about: [stanford],
              confidence: 0.95,
              importance: 0.7,
            }),
            op: "update",
            id: guess.id,
          });
    });
    await withRig("sweep-guess-stated", model, async (rig) => {
      await rig.store.notes.add("You probably studied at Stanford.", AT, { outside: false, by: "sylo", about: [stanford], confidence: 0.6, importance: 0.5 });
      await rig.say("Yeah, I did my MBA at Stanford, graduated in 2015.");
      rig.desk.left();
      await rig.settled();
      expect(asked[0]?.facts).toEqual([expect.objectContaining({ text: "You probably studied at Stanford.", inferred: true })]);
      const [fact] = await rig.facts();
      expect(fact).toMatchObject({ text: "You did your MBA at Stanford.", confidence: 0.95 });
      await rig.say("Stanford was fun, I miss the weather.");
      rig.desk.left();
      await rig.settled();
      expect(asked[1]?.facts.every((each) => each.inferred === undefined)).toBe(true);
    });
  });

  it("does not count as the person saying a kept fact again: a guess that repeats a kept fact is dropped without a reinforcement", async () => {
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "You probably studied at Stanford.", "my Stanford friends", { about: [stanford], confidence: 0.7, inferred: true }),
      ),
    );
    await withRig("sweep-guess-repeat", model, async (rig) => {
      await rig.store.notes.add("You studied at Stanford.", AT, { outside: false, by: "you", about: [stanford] });
      await rig.say(Stanford);
      rig.desk.left();
      await rig.settled();
      const [fact, ...rest] = await rig.facts();
      expect(rest).toHaveLength(0);
      expect(fact).toMatchObject({ text: "You studied at Stanford.", by: "you" });
      expect(fact?.seen).toBeUndefined();
      expect(rig.changes()).toEqual([]);
    });
  });
});

/** A turn's note is the turn's to settle for ten minutes (`TURN_HANDS_MS`): the sweep writes on it, apart from the privacy mark, only once they have passed. */
const SETTLED = 10 * 60_000 + 1000;

describe("the facts that were kept already", () => {
  it("says a fact again instead of adding it twice: the same words about the same subjects reinforce the kept one with the new source, and the message the turn kept it from says nothing again", async () => {
    const { model } = fake((each) =>
      answer(...each.messages.map((message) => add(message.seq, "Your favourite beer is Guinness.", "my favourite beer is Guinness"))),
    );
    await withRig("sweep-reinforce", model, async (rig) => {
      // A turn kept it already ('sylo note add'), citing the message it answered.
      const first = await rig.say("Please remember that my favourite beer is Guinness.");
      await rig.notes
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "turn-1", thread: () => undefined, seq: () => first })
        .add("Your favourite beer is Guinness.", AT, { outside: false, by: "sylo" });
      const second = await rig.say(BEER);
      rig.clock.at += SETTLED;
      rig.desk.left();
      await rig.settled();
      const kept = await rig.facts();
      expect(kept).toHaveLength(1);
      // Said again once, by the second message: the first is the one the turn kept it from, which the sweep leaves as it is.
      expect(kept[0]).toMatchObject({ seen: 2, lastSeen: AT + SETTLED, version: 2, said: true });
      expect(kept[0]?.sources).toHaveLength(2);
      expect(kept[0]?.sources?.[1]?.quote).toBe("my favourite beer is Guinness");
      expect(second).toBeGreaterThan(first);
      expect(rig.changes().map((frame) => frame.cause)).toEqual(["turn", "sweep"]);
    });
  });

  it("makes a fact the turn kept the person's own words when its message says only that: it reaches Lately, the brief and recall, and the sweep that reads the message adds nothing", async () => {
    const { model } = fake((each) =>
      answer(...each.messages.map((message) => add(message.seq, "Your favourite beer is Guinness.", "my favourite beer is Guinness"))),
    );
    await withRig("sweep-turn-said", model, async (rig) => {
      const asked = "Please remember that my favourite beer is Guinness.";
      const first = await rig.say(asked);
      // The turn reads the message it answers, and marks the note the person's own words as it keeps it.
      await rig.notes
        .announcing({
          source: () => LEGACY_SOURCE,
          outside: () => false,
          cause: "turn",
          turn: "turn-1",
          thread: () => undefined,
          seq: () => first,
          said: async () => asked,
        })
        .add("Your favourite beer is Guinness.", AT, { outside: false, by: "sylo" });
      expect(fromThePerson((await rig.facts())[0] as Note)).toBe(true);
      rig.clock.at += SETTLED;
      rig.desk.left();
      await rig.settled();
      const [kept, ...rest] = await rig.facts();
      expect(rest).toHaveLength(0);
      expect(kept).toBeDefined();
      expect(fromThePerson(kept as Note)).toBe(true);
      expect(kept).toMatchObject({ version: 1, said: true });
    });
  });

  it("leaves a fact the turn kept with a detail of its own out of the person's words: the sweep saying the rest again does not vouch for it", async () => {
    const { model } = fake((each) =>
      answer(...each.messages.map((message) => add(message.seq, "Your favourite beer is Guinness.", "my favourite beer is Guinness"))),
    );
    await withRig("sweep-turn-detail", model, async (rig) => {
      const first = await rig.say("Please remember that my favourite beer is Guinness.");
      await rig.notes
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "turn-1", thread: () => undefined, seq: () => first })
        .add("Your favourite beer is Guinness, a dry Irish stout.", AT, { outside: false, by: "sylo" });
      rig.clock.at += 1000;
      rig.desk.left();
      await rig.settled();
      const [kept] = await rig.facts();
      expect(kept).toBeDefined();
      expect(fromThePerson(kept as Note)).toBe(false);
    });
  });

  it("adds no second note beside the one the turn just corrected in place, however the sweep words the same fact", async () => {
    const message = "Actually Guinness is cool but I prefer soju as my favorite drink, my favorite alcoholic beverage";
    const { model } = fake((each) =>
      answer(...each.messages.map((said) => add(said.seq, "Your favourite alcoholic drink is soju.", "I prefer soju as my favorite drink"))),
    );
    await withRig("sweep-corrected", model, async (rig) => {
      // The person's own note (a device's) that the turn then corrected in place, as your Sylo.
      const seeded = await rig.store.notes.add("Your favorite beer is Guinness", AT, { outside: false, by: "you" });
      const first = await rig.say(message);
      await rig.notes
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "turn-1", thread: () => undefined, seq: () => first })
        .edit(seeded.id, seeded.version, { text: "Your favorite alcoholic drink is soju. Guinness is fine too." }, AT + 500, "sylo");
      rig.clock.at += 1000;
      rig.desk.left();
      await rig.settled();
      const kept = await rig.facts();
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({ id: seeded.id, text: "Your favorite alcoholic drink is soju. Guinness is fine too.", seen: 2 });
    });
  });

  it("reads the same messages again after a sweep cut short without adding or saying a fact a second time", async () => {
    const { model } = fake((each) => answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness")));
    await withRig("sweep-replay", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      const [kept] = await rig.facts();
      // The checkpoint did not move after the facts were written (a restart in between): the same message is swept again.
      await rig.store.checkpoints.delete("sweep");
      rig.desk.left();
      await rig.settled();
      const after = await rig.facts();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: kept?.id, version: kept?.version });
    });
  });

  it("updates and supersedes only a fact it was shown, never one the person wrote, one that is sensitive or one that faded", async () => {
    const { model, asked } = fake((each) => {
      const target = (text: string): number => each.facts.find((fact) => fact.text === text)?.id ?? 999;
      return answer(
        {
          ...add(each.messages[0]?.seq ?? 0, "Your sister Ana lives in Porto.", "my sister Ana moved to Porto"),
          op: "update",
          id: target("Your sister Ana lives in Lisbon."),
          about: [{ name: "Ana", kind: "person" }],
        },
        { ...add(each.messages[0]?.seq ?? 0, "Your dentist is Dr Day.", "my sister Ana moved to Porto"), op: "update", id: target("Your name is Hamed.") },
        { ...add(each.messages[0]?.seq ?? 0, "Your allergy is peanuts.", "my sister Ana moved to Porto"), op: "update", id: 3 },
      );
    });
    await withRig("sweep-update", model, async (rig) => {
      const ana = { name: "Ana", kind: "person" as const };
      await rig.store.notes.add("Your sister Ana lives in Lisbon.", AT, { outside: false, by: "sylo", about: [ana] });
      await rig.store.notes.add("Your name is Hamed.", AT, { outside: false, by: "you" });
      await rig.store.notes.add("Your allergy is peanuts.", AT, { outside: false, by: "sylo", sensitive: true });
      await rig.say("Big news: my sister Ana moved to Porto last month!");
      rig.desk.left();
      await rig.settled();
      const shown = asked[0]?.facts.map((fact) => fact.text);
      expect(shown).toEqual(["Your sister Ana lives in Lisbon."]);
      const texts = (await rig.facts()).map((fact) => fact.text).sort();
      expect(texts).toEqual(["Your allergy is peanuts.", "Your name is Hamed.", "Your sister Ana lives in Porto."]);
      const changed = (await rig.facts()).find((fact) => fact.text === "Your sister Ana lives in Porto.");
      expect(changed?.by).toBe("sylo");
      expect(changed?.sources?.at(-1)?.quote).toBe("my sister Ana moved to Porto");
      const told = rig.changes().find((frame) => frame.cause === "sweep" && frame.was !== undefined);
      expect(told?.was?.text).toBe("Your sister Ana lives in Lisbon.");
    });
  });

  it("supersedes: the new fact is kept and the old one is archived under it, with the day it was replaced, and nothing is removed", async () => {
    const { model } = fake((each) => {
      const id = each.facts[0]?.id ?? 0;
      return answer({ ...add(each.messages[0]?.seq ?? 0, "You live in Porto.", "I moved to Porto in May"), op: "supersede", id });
    });
    await withRig("sweep-supersede", model, async (rig) => {
      const old = await rig.store.notes.add("You live in Lisbon.", AT, { outside: false, by: "sylo" });
      await rig.say("Update from me: I moved to Porto in May");
      const day = new Date(rig.clock.at).toISOString().slice(0, 10);
      rig.desk.left();
      await rig.settled();
      const facts = await rig.facts();
      const porto = facts.find((fact) => fact.text === "You live in Porto.");
      expect(porto).toBeDefined();
      expect(porto).not.toHaveProperty("faded");
      // The old fact is still there, as history: archived, naming the fact that replaced it and the day, its words and author as they were.
      const lisbon = facts.find((fact) => fact.id === old.id);
      expect(lisbon).toMatchObject({ text: "You live in Lisbon.", by: "sylo", faded: true, replacedBy: porto?.id, until: day, version: old.version + 1 });
      expect((await rig.store.notes.search("lisbon", 5, { leaveOutFaded: true, keepReplaced: true })).map((fact) => fact.id)).toEqual([old.id]);
      expect(rig.changes().some((frame) => frame.gone !== undefined)).toBe(false);
      expect(rig.changes().map((frame) => frame.cause)).toEqual(["sweep", "sweep"]);
      // Archiving leaves its words as they were, so it is told as a quiet change: it names the fact that replaced it, and holds no words before (no receipt is made of it).
      const archived = rig.changes().find((frame) => frame.note === old.id);
      expect(archived).toMatchObject({ faded: true, replacedBy: porto?.id });
      expect(archived).not.toHaveProperty("was");
    });
  });
});

describe("what the keys and the store do mid-sweep", () => {
  it("moves the checkpoint only after the facts are written: keys that go between two facts leave it, and the next sweep adds the rest without repeating the first", async () => {
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness"),
        add(each.messages[0]?.seq ?? 0, "Your sister is Ana.", "my sister is called Ana"),
      ),
    );
    await withRig("sweep-partial", model, async (rig) => {
      await rig.say("Honestly my favourite beer is Guinness, and my sister is called Ana.");
      rig.lock.addsLeft = 1;
      rig.desk.left();
      await rig.settled();
      rig.lock.on = false;
      rig.lock.addsLeft = undefined;
      expect(rig.failed).toEqual([]);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your favourite beer is Guinness."]);
      expect(await rig.checkpoint()).toBeUndefined();

      rig.desk.left();
      await rig.settled();
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your sister is Ana.", "Your favourite beer is Guinness."]);
      expect((await rig.facts()).find((fact) => fact.text === "Your favourite beer is Guinness.")).toMatchObject({ version: 1 });
      expect(await rig.checkpoint()).toEqual({ main: 1, threads: {} });
    });
  });

  it("writes nothing when the store was read back under another marker while the call went", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { model, asked } = fake(async (each) => {
      await gate;
      return answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness"));
    });
    await withRig("sweep-marker", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await rig.notes.renew();
      release();
      await rig.settled();
      expect(await rig.facts()).toEqual([]);
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });
});

describe("a turn comes first", () => {
  it("abandons the call within two seconds when a turn starts, and writes nothing and moves nothing", async () => {
    const hang = hanging();
    await withRig("sweep-abort", hang.model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await vi.waitFor(() => expect(hang.asked).toHaveLength(1));
      const started = performance.now();
      rig.flags.turning = true;
      rig.desk.interrupt();
      await rig.settled();
      expect(performance.now() - started).toBeLessThan(2000);
      expect(hang.signals[0]?.aborted).toBe(true);
      expect(await rig.facts()).toEqual([]);
      expect(await rig.checkpoint()).toBeUndefined();
      expect(rig.sent).toEqual([]);
      expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}")).toMatchObject({ outcome: "aborted", calls: 1 });
    });
  });

  it("drops the answer whole when the model answers after a turn started, without waiting for the call to end", async () => {
    let release: (text: string) => void = () => undefined;
    const late = fake(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    await withRig("sweep-late", late.model, async (rig) => {
      const seq = await rig.say(BEER);
      rig.desk.left();
      await vi.waitFor(() => expect(late.asked).toHaveLength(1));
      rig.flags.turning = true;
      rig.desk.interrupt();
      await rig.settled();
      // The model ignored the signal and answers later: nothing of it is written.
      release(answer(add(seq, "Your favourite beer is Guinness.", "my favourite beer is Guinness")));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await rig.facts()).toEqual([]);
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });

  it("finds a waiting turn by looking, so a call is cut within two seconds even when nothing told the desk", async () => {
    const hang = hanging(true);
    await withRig("sweep-watch", hang.model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await vi.waitFor(() => expect(hang.asked).toHaveLength(1));
      const started = performance.now();
      rig.flags.yielding = true;
      await rig.settled();
      expect(performance.now() - started).toBeLessThan(2000);
      expect(await rig.facts()).toEqual([]);
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });

  it("makes no call while other work is due, so a run that keeps its alarms due spends none of the day, and sweeps the messages when it is not", async () => {
    const { model, asked } = fake((each) => answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness")));
    await withRig("sweep-no-call-while-due", model, async (rig) => {
      await rig.say(BEER);
      rig.flags.yielding = true;
      for (let each = 0; each < 5; each++) {
        rig.desk.left();
        await rig.settled();
      }
      expect(asked).toHaveLength(0);
      // nothing was booked for calls that never went out, and the messages wait
      expect(rig.booked).toEqual([]);
      expect(JSON.parse(rig.logs.at(-1) ?? "{}")).toMatchObject({ outcome: "busy", calls: 0, cost_usd: 0 });
      expect(await rig.checkpoint()).toBeUndefined();
      rig.flags.yielding = false;
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(await rig.facts()).toHaveLength(1);
    });
  });

  it("makes no second call, and books nothing for it, when other work comes due between the sweep's call and its second look at a guess", async () => {
    const Stanford = "I'm meeting my Stanford friends in the Bay Area this weekend.";
    const stanford = { name: "Stanford", kind: "org" as const };
    let comes: () => void = () => undefined;
    const { model, judged } = fake((each) => {
      comes();
      const seq = each.messages[0]?.seq ?? 0;
      return answer(add(seq, "You probably studied at Stanford.", "my Stanford friends", { about: [stanford], confidence: 0.7, inferred: true }));
    });
    await withRig("sweep-no-second-call-while-due", model, async (rig) => {
      comes = () => {
        rig.flags.yielding = true;
      };
      await rig.say(Stanford);
      rig.desk.left();
      await rig.settled();
      expect(judged).toHaveLength(0);
      const last = JSON.parse(rig.logs.at(-1) ?? "{}");
      expect(last).toMatchObject({ calls: 1 });
      expect(rig.booked).toHaveLength(1);
      // nothing of the guess is kept, and the checkpoint did not move past the messages
      expect(await rig.facts()).toHaveLength(0);
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });

  it("never starts while a turn works, and sweeps the same messages once it has ended", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-turning", model, async (rig) => {
      await rig.say(BEER);
      rig.flags.turning = true;
      rig.desk.left();
      rig.desk.connected();
      rig.desk.turnEnded();
      await rig.settled();
      expect(asked).toHaveLength(0);
      rig.flags.turning = false;
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(1);
    });
  });
});

describe("the checkpoint", () => {
  it("picks up a message that arrives during a sweep in the next one: never skipped, never swept twice", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seen: number[][] = [];
    let arrived: Promise<number> | undefined;
    const { model, asked } = fake(async (each, call) => {
      seen.push(each.messages.map((message) => message.seq));
      if (call === 1) {
        await gate;
      }
      return answer();
    });
    await withRig("sweep-mid", model, async (rig) => {
      const one = await rig.say("The first thing I want to tell you is about Sunday");
      rig.desk.left();
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      arrived = rig.say("And this one arrived while the first was being read");
      const two = await arrived;
      release();
      await rig.settled();
      // The chain read on: the second sweep read the message that came meanwhile, and only that.
      expect(seen).toEqual([[one], [two]]);
      expect(await rig.checkpoint()).toEqual({ main: two, threads: {} });
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(2);
    });
  });

  it("stops a chain between sweeps once the pass has spent its budget, and the sweep left waits for the next alarm", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { model, asked } = fake(async (_each, call) => {
      if (call === 1) {
        await gate;
      }
      return answer();
    });
    await withRig("sweep-budget", model, async (rig) => {
      await rig.say("The first thing I want to tell you is about Sunday");
      rig.desk.left();
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await rig.say("And this one arrived while the first was being read");
      rig.flags.budgetSpent = true;
      release();
      await rig.settled();
      expect(asked).toHaveLength(1);
      rig.flags.budgetSpent = false;
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(2);
    });
  });

  it("moves only after a sweep's results are written: a sweep whose call fails leaves it where it was, and the same messages are read again", async () => {
    const { model, asked } = fake((_each, call) => (call === 1 ? undefined : answer()));
    await withRig("sweep-fails", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(await rig.checkpoint()).toBeUndefined();
      rig.desk.left();
      await rig.settled();
      expect(asked.map((each) => each.messages.length)).toEqual([1, 1]);
      expect(await rig.checkpoint()).toMatchObject({ main: 1 });
    });
  });

  it("holds the call's answer to the ops schema, and says nothing of it to the second look", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-schema", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.schema?.name).toBe("sweep_ops");
    });
  });

  it("asks once more for an answer it cannot read and keeps what the second one holds, so one bad answer no longer costs the batch a pass", async () => {
    const { model, asked } = fake((each, call) =>
      call === 1
        ? `{"facts":[{"text":"Your favourite beer is Guinness."}]}`
        : answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness")),
    );
    await withRig("sweep-reask", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(2);
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your favourite beer is Guinness."]);
      expect(await rig.checkpoint()).toMatchObject({ main: 1 });
      expect(rig.logs.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.event === "model.unreadable")).toMatchObject({
        kind: "sweep",
        retried: true,
        recovered: true,
      });
    });
  });

  it("asks at most once more: two unreadable answers leave the checkpoint where it was, after two calls", async () => {
    const { model, asked } = fake(() => `{"notes":[],"sylo_said":"Yes."}`);
    await withRig("sweep-reask-twice", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(2);
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });

  it("makes the second ask only while the account's day has room: an unreadable answer that used the day up ends the sweep spent, not failed", async () => {
    const { model, asked } = fake(() => `{"notes":[],"sylo_said":"Yes."}`);
    await withRig("sweep-reask-spent", model, async (rig) => {
      // The account's day is used up by the first call: its guard sends nothing for the second.
      rig.flags.model = async (request) => {
        const answered = await model(request);
        rig.flags.allowed = false;
        return answered;
      };
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(await rig.checkpoint()).toBeUndefined();
      expect(JSON.parse(rig.logs.at(-1) ?? "{}")).toMatchObject({ outcome: "spent", calls: 1 });
      expect(rig.storage.kv.get("sweep.fails")).toBeUndefined();
    });
  });

  it("throws an answer with no op in it away whole, writing nothing, so the same messages are read again", async () => {
    const { model } = fake(() => `{"notes":[],"sylo_said":"Yes."}`);
    await withRig("sweep-garbage", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(await rig.facts()).toEqual([]);
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });

  it("keeps what is valid of an answer in another envelope, or with a bad op among good ones, and says so in its log", async () => {
    // The ops as a bare list with no envelope; and, in another run, one op of the right envelope that is not an op.
    for (const [name, wrapped] of [
      ["envelope", (ops: Op[]) => JSON.stringify(ops)],
      ["bad-op", (ops: Op[]) => JSON.stringify({ ops: [{ op: "add", seq: 1, text: 5 }, ...ops] })],
    ] as const) {
      const { model } = fake((each) => wrapped([add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness")]));
      await withRig(`sweep-${name}`, model, async (rig) => {
        await rig.say(BEER);
        rig.desk.left();
        await rig.settled();
        expect((await rig.facts()).map((fact) => fact.text)).toEqual(["Your favourite beer is Guinness."]);
        expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}")).toMatchObject(
          name === "envelope" ? { added: 1, repaired: 1, malformed: 0 } : { added: 1, repaired: 0, malformed: 1 },
        );
        // The checkpoint moved: nothing is read twice.
        expect(await rig.checkpoint()).toBeDefined();
      });
    }
  });

  it("moves only past the messages a cut-off answer covered, and reads the rest again", async () => {
    const lines = ["My favourite beer is Guinness.", "My sister Maya lives in Lisbon.", "Our seed round closes in March."];
    const [first = "", second = "", third = ""] = lines;
    const fact = (each: Asked, at: number) => {
      const said = each.messages[at];
      return add(said?.seq ?? 0, `The fact is: ${said?.person_said}`, said?.person_said.slice(0, -1) ?? "");
    };
    const { model, asked } = cutting((each, call) =>
      call === 1
        ? // cut inside the third message's op: the first two are whole
          { cut: `{"ops":[${JSON.stringify(fact(each, 0))},${JSON.stringify(fact(each, 1))},{"op":"add","seq":${each.messages[2]?.seq},"te` }
        : answer(...each.messages.map((_, at) => fact(each, at))),
    );
    await withRig("sweep-cut", model, async (rig) => {
      const seqs = [await rig.say(first), await rig.say(second), await rig.say(third)];
      rig.desk.left();
      await rig.settled();
      // The second message's own ops may be only partly there: the checkpoint stops before it, and the whole ops that were read are kept.
      expect(asked[0]?.messages.map((each) => each.seq)).toEqual(seqs);
      expect(asked[1]?.messages.map((each) => each.seq)).toEqual([seqs[1], seqs[2]]);
      expect(await rig.checkpoint()).toEqual({ main: seqs[2], threads: {} });
      expect(rig.logs.some((line) => line.includes('"memory.sweep"') && line.includes('"cut":1'))).toBe(true);
      expect((await rig.facts()).map((kept) => kept.text).sort()).toEqual([first, second, third].map((line) => `The fact is: ${line}`).sort());
    });
  });

  it("reads a batch in halves when its answer is cut before one message is covered, and lets one message go that fills an answer alone", async () => {
    const { model, asked } = cutting(() => ({ cut: '{"ops":[{"op":"add","seq":1,"te' }));
    await withRig("sweep-cut-halves", model, async (rig) => {
      const seqs: number[] = [];
      for (let each = 0; each < 4; each++) {
        seqs.push(await rig.say(`${BEER} ${each}`));
      }
      rig.desk.left();
      await rig.settled();
      // 4 messages, then 2, then 1: and the 1 that cuts again is let go, so the checkpoint is past it and the sweep goes on with the rest.
      expect(asked.slice(0, 3).map((each) => each.messages.length)).toEqual([4, 2, 1]);
      expect((await rig.checkpoint())?.main).toBeGreaterThanOrEqual(seqs[0] ?? 0);
      expect(rig.logs.some((line) => line.includes('"lost":1'))).toBe(true);
      expect(await rig.facts()).toEqual([]);
    });
  });

  it("does not move the checkpoint for an answer cut before any whole op, and the same call is not repeated at the same size", async () => {
    const { model, asked } = cutting(() => ({ cut: "" }));
    await withRig("sweep-cut-empty", model, async (rig) => {
      await rig.say(BEER);
      await rig.say(`${BEER} again`);
      rig.desk.left();
      await rig.settled();
      const sizes = asked.map((each) => each.messages.length);
      expect(sizes[0]).toBe(2);
      expect(sizes[1]).toBe(1);
    });
  });

  it("holds a batch that fails again and again until the next day, but never skips it", async () => {
    const { model, asked } = fake(() => undefined);
    await withRig("sweep-poison", model, async (rig) => {
      await rig.say(BEER);
      for (let each = 0; each < 5; each++) {
        rig.desk.left();
        await rig.settled();
      }
      expect(asked.length).toBeGreaterThanOrEqual(3);
      const calls = asked.length;
      expect(await rig.checkpoint()).toBeUndefined();
      await rig.desk.alarm();
      expect(asked).toHaveLength(calls);
      expect(rig.storage.kv.get("sweep.due")).toBeGreaterThan(rig.clock.at);
    });
  });

  it("survives a restart: the checkpoint is a sealed record of the store's, and a fresh desk sweeps only what is after it", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-restart", model, async (rig) => {
      const one = await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      const two = await rig.say("My sister Ana moved to Lisbon last spring.");
      const restarted = rig.restarted();
      restarted.left();
      await rig.settled();
      expect(asked.map((each) => each.messages.map((message) => message.seq))).toEqual([[one], [two]]);
      // No seq in the object's plain storage: only the store's record holds it.
      expect(JSON.stringify([...rig.storage.kv.list()])).not.toContain('"threads"');
    });
  });

  it("reads at most 30 of the oldest in a sweep and carries on with the rest in the next", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-many", model, async (rig) => {
      const seqs: number[] = [];
      for (let each = 0; each < SWEEP_MAX_MESSAGES + 5; each++) {
        seqs.push(await rig.say(`Message number ${each} about my plans for the week`));
      }
      rig.desk.left();
      await rig.settled();
      expect(asked.map((each) => each.messages.length)).toEqual([SWEEP_MAX_MESSAGES, 5]);
      expect(asked[0]?.messages[0]?.seq).toBe(seqs[0]);
      expect(asked[1]?.messages[0]?.seq).toBe(seqs[SWEEP_MAX_MESSAGES]);
      expect(await rig.checkpoint()).toEqual({ main: seqs.at(-1), threads: {} });
    });
  });

  it("sweeps a side thread beside the main one, each behind its own checkpoint, the oldest first", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-threads", model, async (rig) => {
      const side = await rig.say("A thing I mentioned in the side thread today", "side-1");
      const main = await rig.say("A thing I mentioned in the main thread today");
      rig.desk.left();
      await rig.settled();
      expect(asked.map((each) => each.messages.map((message) => message.seq))).toEqual([[side], [main]]);
      expect(await rig.checkpoint()).toEqual({ main, threads: { "side-1": side } });
    });
  });

  it("drops a side thread's checkpoint with the thread", async () => {
    const { model } = fake(() => answer());
    await withRig("sweep-thread-erased", model, async (rig) => {
      const side = await rig.say("A thing I mentioned in the side thread today", "side-1");
      rig.desk.left();
      await rig.settled();
      expect(await rig.checkpoint()).toEqual({ main: 0, threads: { "side-1": side } });
      await rig.desk.erased("side-1");
      expect(await rig.checkpoint()).toEqual({ main: 0, threads: {} });
    });
  });
});

describe("the nightly mode: facts are noted once a night, on the days the person spoke", () => {
  // 04:00 the next morning, whatever the time.
  const Night = AT + 19 * 60 * 60_000;
  const nightly = (after: number): number => (after < Night ? Night : Night + DAY);

  it("makes no call for a day with no message of the person's, and one call for each conversation of a day they spoke", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-night-days", model, async (rig) => {
      rig.flags.night = nightly;
      // a day of replies alone sets no night
      await rig.reply("Anything else you would like?");
      rig.desk.wake();
      expect(rig.storage.kv.get("sweep.due")).toBeUndefined();
      rig.clock.at = Night;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(0);
      // a day with two conversations: the main one and a side thread
      rig.clock.at = Night + 2 * 60 * 60_000;
      await rig.say(BEER);
      await rig.say("My sister Maya lives in Lisbon now", "side-1");
      rig.desk.soon();
      rig.clock.at = Night + DAY;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(2);
      expect(new Set(asked.map((each) => each.messages.length))).toEqual(new Set([1]));
    });
  });

  it("comes again a quiet time later when a turn works at the night, and never sooner than the night otherwise", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-night-turn", model, async (rig) => {
      rig.flags.night = nightly;
      await rig.say(BEER);
      rig.desk.soon();
      rig.clock.at = Night;
      rig.flags.turning = true;
      await rig.desk.alarm();
      expect(asked).toHaveLength(0);
      expect(rig.storage.kv.get("sweep.due")).toBe(Night + SWEEP_QUIET_MS);
      rig.flags.turning = false;
      rig.clock.at = Night + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
    });
  });

  it("keeps the start by a quiet time where the nightly mode is off", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-night-off", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.soon();
      expect(rig.wakes).toEqual([AT + SWEEP_QUIET_MS]);
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      expect(asked).toHaveLength(1);
    });
  });
});

describe("lab's nightly mode reads a thread's whole closed day in one call", () => {
  const Night = AT + 19 * 60 * 60_000;
  const nightly = (after: number): number => (after < Night ? Night : Night + DAY);
  const More = SWEEP_MAX_MESSAGES + 15;

  it("reads more than a batch of 30 in one call with the day line, and shows the facts already kept so they are not noted twice", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-whole-day", model, async (rig) => {
      rig.flags.night = nightly;
      rig.flags.wholeDay = true;
      for (let each = 0; each < More; each++) {
        await rig.say(`Message number ${each} about my plans for the week`);
      }
      await rig.say("My favourite beer is Guinness, I drink it every Friday night.");
      rig.desk.soon();
      rig.clock.at = Night;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.messages).toHaveLength(More + 1);
      expect(asked[0]?.system).toContain(WHOLE_DAY_LINE);
      expect(asked[0]?.system.endsWith("What <facts> already says, leave out.")).toBe(true);
      expect(await rig.checkpoint()).toEqual({ main: More + 1, threads: {} });
    });
  });

  it("names the person in the stored voice, in a whole day's one call", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-whole-day-named", model, async (rig) => {
      rig.flags.night = nightly;
      rig.person.name = "Jack";
      await rig.say(BEER);
      rig.desk.soon();
      rig.clock.at = Night;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked.at(-1)?.system).toContain(WHOLE_DAY_LINE);
      expect(asked.at(-1)?.system).toContain("{user}");
    });
  });

  it("is the person-as-they-talk sweep, unchanged, where the nightly mode is off, even in lab", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-whole-day-live", model, async (rig) => {
      rig.flags.wholeDay = true;
      for (let each = 0; each < More; each++) {
        await rig.say(`Message number ${each} about my plans for the week`);
      }
      rig.desk.soon();
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.every((each) => !each.system.includes("whole day at once") && each.messages.length <= SWEEP_MAX_MESSAGES)).toBe(true);
    });
  });

  it("reads a day over the size in parts, in order, the facts the first wrote shown to the second, and makes no call for a day with nothing", async () => {
    // 40 messages of 3,500 points are 140,000: over the day's size, so a second part is read (a message counts at most `SWEEP_MESSAGE_POINTS`).
    const size = 3500;
    const count = 40;
    const { model, asked } = fake((each) =>
      each.messages.length > 0 && each.facts.length === 0
        ? answer(add(each.messages[0]?.seq ?? 1, "You drink Guinness every Friday night.", "I drink Guinness every Friday night"))
        : answer(),
    );
    await withRig("sweep-whole-day-parts", model, async (rig) => {
      rig.flags.night = nightly;
      rig.flags.wholeDay = true;
      rig.desk.soon();
      rig.clock.at = Night;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(0);
      for (let each = 0; each < count; each++) {
        await rig.say(`${each === 0 ? "I drink Guinness every Friday night. " : ""}${"x".repeat(size - 40)}`);
      }
      rig.clock.at = Night + DAY;
      rig.desk.soon();
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(2);
      expect(asked.reduce((sum, each) => sum + each.messages.length, 0)).toBe(count);
      expect(asked[0]?.messages.length).toBeGreaterThan(SWEEP_MAX_MESSAGES);
      expect(asked.every((each) => each.messages.length <= SWEEP_DAY_MESSAGES)).toBe(true);
      expect(asked[0]?.facts).toHaveLength(0);
      expect(asked[1]?.facts.map((fact) => fact.text)).toContain("You drink Guinness every Friday night.");
      expect(await rig.checkpoint()).toEqual({ main: count, threads: {} });
    });
  });
});

describe("when a sweep starts", () => {
  it("starts after two quiet minutes with a message waiting, on the object's alarm, and not before", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-quiet", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.soon();
      expect(rig.wakes).toEqual([AT + SWEEP_QUIET_MS]);
      rig.clock.at = AT + SWEEP_QUIET_MS - 1;
      await rig.desk.alarm();
      expect(asked).toHaveLength(0);
      // More said meanwhile pushes it back a quiet time.
      rig.desk.soon();
      rig.clock.at = AT + 2 * SWEEP_QUIET_MS - 2;
      await rig.desk.alarm();
      expect(asked).toHaveLength(0);
      rig.clock.at = AT + 2 * SWEEP_QUIET_MS - 1;
      await rig.desk.alarm();
      expect(asked).toHaveLength(1);
      expect(rig.storage.kv.get("sweep.due")).toBeUndefined();
    });
  });

  it("does not start by quiet with nothing to read, however long it is quiet", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-quiet-empty", model, async (rig) => {
      await rig.say("   ");
      rig.desk.soon();
      rig.clock.at += DAY;
      await rig.desk.alarm();
      expect(asked).toHaveLength(0);
    });
  });

  it("starts when the last client has left, inside the idle tail, whatever the thread", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-left", model, async (rig) => {
      await rig.say("I mentioned this in a side thread", "side-1");
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(1);
    });
  });

  it(`starts at ${SWEEP_BATCH_AT} unswept messages, and not at fewer`, async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-batch", model, async (rig) => {
      for (let each = 0; each < SWEEP_BATCH_AT - 1; each++) {
        await rig.say(`Message number ${each} about my plans for the week`);
      }
      rig.desk.turnEnded();
      await rig.settled();
      expect(asked).toHaveLength(0);
      await rig.say("The twentieth message about my plans for the week");
      rig.desk.turnEnded();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.messages).toHaveLength(SWEEP_BATCH_AT);
    });
  });

  it("starts when a client connects with a backlog, and not with none", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-connected", model, async (rig) => {
      rig.desk.connected();
      await rig.settled();
      expect(asked).toHaveLength(0);
      await rig.say(BEER);
      rig.desk.connected();
      await rig.settled();
      expect(asked).toHaveLength(1);
    });
  });

  it("reads nothing with no keys, arms no alarm, asks for no release, and carries on from the checkpoint when keys come", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-no-keys", model, async (rig) => {
      await rig.say(BEER);
      rig.flags.ready = false;
      rig.desk.soon();
      rig.desk.left();
      rig.desk.connected();
      rig.desk.turnEnded();
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(0);
      expect(rig.wakes).toEqual([]);
      expect(await rig.checkpoint()).toBeUndefined();
      // The keys went in the middle of a sweep: nothing moves, nothing is lost.
      rig.flags.ready = true;
      rig.clock.at += SWEEP_QUIET_MS;
      rig.desk.wake();
      expect(rig.wakes).toEqual([AT + SWEEP_QUIET_MS]);
      await rig.desk.alarm();
      expect(asked).toHaveLength(1);
    });
  });

  it("leaves the checkpoint where it is when the keys go during a sweep", async () => {
    const { model } = fake((_each) => {
      return answer();
    });
    await withRig("sweep-keys-mid", model, async (rig) => {
      await rig.say(BEER);
      rig.lock.on = true;
      rig.desk.left();
      await rig.settled();
      expect(rig.failed).toEqual([]);
      rig.lock.on = false;
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });

  it("reads nothing where no model is configured", async () => {
    await withRig("sweep-no-model", undefined, async (rig) => {
      await rig.say(BEER);
      rig.desk.soon();
      rig.desk.left();
      await rig.desk.alarm();
      expect(rig.wakes).toEqual([]);
      expect(rig.storage.kv.get("sweep.due")).toBeUndefined();
    });
  });
});

describe("the account's day", () => {
  // Breaks if the sweep keeps a day of its own again: $0.02 of sweeps a UTC day on Free, and what the person said past it waited for the next day.
  it("keeps no day of its own: a sweep goes on past what was the day's ceiling, while the account's day allows", async () => {
    const { model, asked } = fake((each) => answer(add(each.messages[0]?.seq ?? 0, "A fact about me.", each.messages[0]?.person_said ?? "")), 0.02);
    await withRig("sweep-no-day-of-its-own", model, async (rig) => {
      for (const text of ["A message that says a fact about me", "Another message with a fact", "A third message with a fact"]) {
        await rig.say(text);
        rig.desk.left();
        await rig.settled();
      }
      expect(asked).toHaveLength(3);
      expect(rig.booked).toEqual([0.02, 0.02, 0.02]);
      expect(JSON.parse(rig.logs.at(-1) ?? "{}")).toMatchObject({ outcome: "done", calls: 1 });
      expect(rig.storage.kv.get("sweep.day")).toBeUndefined();
    });
  });

  it("holds the checkpoint while the account's guard sends nothing, with no failure, and the next day carries on from it, oldest first", async () => {
    const { model, asked } = fake((each) =>
      answer(add(each.messages[0]?.seq ?? 0, `The fact from message ${each.messages[0]?.seq === 1 ? "one" : "later"}.`, each.messages[0]?.person_said ?? "")),
    );
    await withRig("sweep-ceiling", model, async (rig) => {
      const one = await rig.say("The first message, which says a fact about me");
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(await rig.facts()).toHaveLength(1);
      rig.flags.allowed = false;
      const two = await rig.say("The second message, which says another fact");
      rig.desk.left();
      rig.desk.connected();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(rig.booked).toHaveLength(1);
      expect(await rig.checkpoint()).toEqual({ main: one, threads: {} });
      expect(JSON.parse(rig.logs.at(-1) ?? "{}")).toMatchObject({ outcome: "spent", calls: 0, cost_usd: 0 });
      // Held for the account's day, not failed: the batch is not on its way to being given up.
      expect(rig.storage.kv.get("sweep.fails")).toBeUndefined();
      expect(rig.storage.kv.get("sweep.due")).toBe(Date.UTC(2026, 9, 16));

      rig.clock.at += DAY;
      rig.flags.allowed = true;
      rig.desk.connected();
      await rig.settled();
      expect(asked).toHaveLength(2);
      expect(asked[1]?.messages.map((message) => message.seq)).toEqual([two]);
      expect(await rig.checkpoint()).toEqual({ main: two, threads: {} });
    });
  });

  it("counts a call that was cut off or failed in its log at an estimate from its input, since the provider bills it", async () => {
    const hang = hanging();
    await withRig("sweep-cut-cost", hang.model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await vi.waitFor(() => expect(hang.asked).toHaveLength(1));
      rig.flags.turning = true;
      rig.desk.interrupt();
      await rig.settled();
      const logged = JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}");
      expect(logged.in_tokens_est).toBeGreaterThan(0);
      // the logged cost is rounded to six places, which can sit exactly half a unit from the exact figure: five places is the honest bound
      expect(logged.cost_usd).toBeCloseTo((logged.in_tokens_est * MEMORY_SPEND.sweep.inputUsdPerMillion) / 1_000_000, 5);
      expect(logged.calls).toBe(1);
    });
    const failing = fake((_each, call) => (call === 1 ? undefined : answer()));
    await withRig("sweep-failed-cost", failing.model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}").cost_usd).toBeGreaterThan(0);
    });
  });

  it("counts every request a call took in its log, as the reading model retries a failed try", async () => {
    const { model: once } = fake(() => answer());
    const retried: LabelModel = async (request) => ({ ...(await once(request)), calls: 2 });
    await withRig("sweep-retried-calls", retried, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      const logged = JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}");
      expect(logged.calls).toBe(2);
    });
  });
});

describe("what is read, and what the model is told", () => {
  it("skips only what is empty once its white space is taken off: not 'ok', not an emoji, never your Sylo's, a run's or an import's", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-prefilter", model, async (rig) => {
      await rig.say("   \n\t ");
      await rig.say("ok");
      await rig.say("👍");
      await rig.reply("A reply of your Sylo's that must never be read as a fact");
      await rig.reply("A routine run's words that must never be read, as context either", undefined, "run-1");
      await rig.store.transcript.record(
        { from: "person", text: "Pasted 148 lines from ChatGPT", clientMessageId: "import-1", importSource: "A".repeat(22) },
        rig.clock.at,
      );
      await rig.say("my sister is Ana");
      rig.desk.left();
      await rig.settled();
      expect(asked[0]?.messages.map((message) => message.person_said)).toEqual(["ok", "👍", "my sister is Ana"]);
      expect(asked[0]?.user).not.toContain("Pasted 148 lines");
      expect(asked[0]?.user).not.toContain("routine run");
    });
  });

  it("never reads what the person wrote for the sheet of a login or a card, and still reads what they said around it", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-vault-bound", model, async (rig) => {
      await rig.say("save a login for me");
      const forTheSheet = await rig.say("my github username is octorover");
      await rig.reply("Open on your device.");
      await rig.say("my sister is called Ana, as I said");
      // the turn that answered the second message opened the sheet: its seq alone is marked
      rig.desk.vaultBound(forTheSheet);
      rig.desk.left();
      await rig.settled();
      const said = asked.flatMap((each) => each.messages.map((message) => message.person_said));
      expect(said).toContain("my sister is called Ana, as I said");
      expect(said).not.toContain("my github username is octorover");
      expect(JSON.stringify(asked)).not.toContain("octorover");
    });
  });

  it("leaves a message that still waits for its turn to the turn: the sheet it may open is known only once the turn ran", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-waiting", model, async (rig) => {
      await rig.say("my sister is called Ana, as I said");
      const waiting = await rig.say("my github username is octorover, save a login");
      rig.flags.waiting = [waiting];
      // the last client left between the message and the turn's first call: nothing of it is read yet
      rig.desk.left();
      await rig.settled();
      const said = asked.flatMap((each) => each.messages.map((message) => message.person_said));
      expect(said).toContain("my sister is called Ana, as I said");
      expect(JSON.stringify(asked)).not.toContain("octorover");
      // once the turn has run and no sheet opened for it, the message is read as any other
      rig.flags.waiting = [];
      rig.desk.left();
      await rig.settled();
      expect(JSON.stringify(asked)).toContain("octorover");
    });
  });

  it("does not read a card's answer as words, nor a run's reply as the context of a message", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-cards", model, async (rig) => {
      await rig.store.transcript.admit({ from: "person", text: "Approve it please", clientMessageId: "card-1", cardId: "card-1" }, rig.clock.at);
      await rig.reply("Sure, noted.");
      await rig.reply("Routine said CANARYWORD to you", undefined, "run-1");
      await rig.say("my sister is called Ana, as I said");
      rig.desk.left();
      await rig.settled();
      expect(asked[0]?.messages).toHaveLength(1);
      expect(asked[0]?.messages[0]?.sylo_said).toBe("Sure, noted.");
      expect(asked[0]?.user).not.toContain("Approve it");
      expect(asked[0]?.user).not.toContain("CANARYWORD");
    });
  });

  it("moves the checkpoint past an import message and an empty one without a call", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-import-only", model, async (rig) => {
      await rig.store.transcript.record(
        { from: "person", text: "Pasted 148 lines from ChatGPT", clientMessageId: "import-1", importSource: "A".repeat(22) },
        rig.clock.at,
      );
      await rig.say("  ");
      rig.desk.left();
      rig.desk.connected();
      await rig.settled();
      expect(asked).toHaveLength(0);
    });
  });

  it("tells the model the names of subjects and the facts of the ones the batch names, never a sensitive fact or the subject only it names", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-known", model, async (rig) => {
      const ana = { name: "Ana", kind: "person" as const };
      const doctor = { name: "Dr Canary", kind: "person" as const };
      await rig.store.notes.add("Ana lives in Lisbon.", AT, { outside: false, by: "sylo", about: [ana] });
      await rig.store.notes.add("Ana likes fishing.", AT, { outside: false, by: "sylo", about: [ana] });
      await rig.store.notes.add("Dr Canary treats your diabetes.", AT, { outside: false, by: "sylo", about: [doctor], sensitive: true });
      await rig.store.notes.add("Your insulin canary dose is 12 units.", AT, { outside: false, by: "sylo", sensitive: true });
      await rig.store.notes.add("Bo is not mentioned.", AT, { outside: false, by: "sylo", about: [{ name: "Bo", kind: "person" }] });
      await rig.say("Ana and I went fishing again, such a good day out");
      rig.desk.left();
      await rig.settled();
      const [first] = asked;
      expect(first?.names.map((name) => name.name).sort()).toEqual(["Ana", "Bo"]);
      expect(first?.facts.map((fact) => fact.text).sort()).toEqual(["Ana likes fishing.", "Ana lives in Lisbon."]);
      expect(first?.user).not.toContain("canary");
      expect(first?.user).not.toContain("Canary");
      expect(first?.user).not.toContain("diabetes");
    });
  });

  it("leaves a fact the model judged not sensitive unmarked, whatever words it holds, and marks a secret all the same", async () => {
    const { model } = fake((each) => {
      const seq = each.messages[0]?.seq ?? 0;
      return answer(
        add(seq, "You get a migraine most Sundays.", "I get a migraine most Sundays", { sensitive: false }),
        add(seq, "You take 20mg of sertraline.", "I take 20mg of sertraline", { sensitive: false }),
      );
    });
    await withRig("sweep-sensitive", model, async (rig) => {
      await rig.say("Just so you know I get a migraine most Sundays and I take 20mg of sertraline");
      rig.desk.left();
      await rig.settled();
      const marked = Object.fromEntries((await rig.facts()).map((fact) => [fact.text, fact.sensitive]));
      expect(marked).toEqual({ "You get a migraine most Sundays.": undefined, "You take 20mg of sertraline.": true });
    });
  });

  it("marks a fact a turn kept unmarked when the sweep's model is sure it is sensitive, and never unmarks one", async () => {
    const { model } = fake((each) =>
      answer(...each.messages.map((message) => add(message.seq, "You get a migraine most Sundays.", "get a migraine most Sundays", { sensitive: true }))),
    );
    await withRig("sweep-raise", model, async (rig) => {
      const first = await rig.say("I get a migraine most Sundays");
      await rig.notes
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "turn-1", thread: () => undefined, seq: () => first })
        .add("You get a migraine most Sundays.", AT, { outside: false, by: "sylo", judged: true });
      expect((await rig.facts())[0]?.sensitive).toBeUndefined();
      rig.clock.at += 1000;
      rig.desk.left();
      await rig.settled();
      const kept = await rig.facts();
      expect(kept).toHaveLength(1);
      expect(kept[0]?.sensitive).toBe(true);
    });
  });

  const Donates = "You donate to the Green Party.";
  const SaidAgain = "Still donate to the Green Party every month";
  type Seqs = { readonly first: number; readonly second: number };

  /** A sweep over a note a turn kept unmarked from the first message, the words of which the wide list does not read, and a second message saying it again. */
  async function sweptAgain(
    name: string,
    answers: (seqs: Seqs) => readonly number[],
    prepare?: (rig: Rig, kept: Note) => Promise<void>,
  ): Promise<readonly Note[]> {
    let seqs: Seqs = { first: 0, second: 0 };
    const { model } = fake((each) =>
      answer(
        ...each.messages
          .filter((message) => answers(seqs).includes(message.seq))
          .map((message) => add(message.seq, Donates, "donate to the Green Party", { sensitive: 0.95 })),
      ),
    );
    return withRig(name, model, async (rig) => {
      const first = await rig.say("I donate to the Green Party");
      const kept = await rig.notes
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "turn-1", thread: () => undefined, seq: () => first })
        .add(Donates, AT, { outside: false, by: "sylo" });
      expect(kept.sensitive).toBeUndefined();
      await prepare?.(rig, kept);
      seqs = { first, second: await rig.say(SaidAgain) };
      rig.clock.at += SETTLED;
      rig.desk.left();
      await rig.settled();
      return rig.facts();
    });
  }

  it("marks a fact a turn kept unmarked when a later message says it again and the model is sure, and cites that message too", async () => {
    const facts = await sweptAgain("sweep-raise-again", (seqs) => [seqs.second]);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ sensitive: true, seen: 2 });
    expect(facts[0]?.sources).toHaveLength(2);
  });

  it("marks a fact a turn kept unmarked when only the message it was kept from is read again and the model is sure", async () => {
    const facts = await sweptAgain("sweep-raise-same", (seqs) => [seqs.first]);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ sensitive: true });
  });

  it("makes a second change to a note in one sweep on its latest version: the mark from the first message does not lose the second message's citation", async () => {
    const facts = await sweptAgain("sweep-raise-both", (seqs) => [seqs.first, seqs.second]);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ sensitive: true, seen: 2 });
    expect(facts[0]?.sources).toHaveLength(2);
  });

  it("never marks a fact the person wrote when a message says it again and the model is sure", async () => {
    const { model } = fake((each) => answer(...each.messages.map((message) => add(message.seq, Donates, "donate to the Green Party", { sensitive: 0.95 }))));
    await withRig("sweep-raise-yours", model, async (rig) => {
      await rig.store.notes.add(Donates, AT, { outside: false, by: "you" });
      await rig.say("I donate to the Green Party");
      rig.clock.at += 1000;
      rig.desk.left();
      await rig.settled();
      expect((await rig.facts())[0]?.sensitive).toBeUndefined();
    });
  });

  it("does not mark again a note the person took the mark off, even one your Sylo wrote, however the sweep reaches it", async () => {
    const unmark = async (rig: Rig, kept: Note): Promise<void> => {
      const marked = await rig.store.notes.edit(kept.id, kept.version, { sensitive: true }, AT, "sylo");
      expect(marked).toMatchObject({ outcome: "done", note: { sensitive: true } });
      const version = marked.outcome === "done" ? marked.note.version : 0;
      expect((await rig.store.notes.edit(kept.id, version, { sensitive: false }, AT, "you")).outcome).toBe("done");
    };
    for (const [index, answers] of [(seqs: Seqs) => [seqs.second], (seqs: Seqs) => [seqs.first], (seqs: Seqs) => [seqs.first, seqs.second]].entries()) {
      const facts = await sweptAgain(`sweep-unmarked-${index}`, answers, unmark);
      expect(facts).toHaveLength(1);
      expect(facts[0]?.sensitive).toBeUndefined();
    }
  });

  it("leaves a note the person took the mark off unmarked when the sweep corrects its words and the model is sure", async () => {
    const { model } = fake((each) =>
      answer({
        ...add(each.messages[0]?.seq ?? 0, "You donate to the Green Party every month.", "donate to the Green Party every month", { sensitive: 0.95 }),
        op: "update",
        id: each.facts[0]?.id ?? 999,
      }),
    );
    await withRig("sweep-unmarked-update", model, async (rig) => {
      const kept = await rig.store.notes.add("You donate to the Green Party.", AT, { outside: false, by: "sylo", sensitive: true });
      expect((await rig.store.notes.edit(kept.id, kept.version, { sensitive: false }, AT, "you")).outcome).toBe("done");
      await rig.say("I donate to the Green Party every month");
      rig.clock.at += 1000;
      rig.desk.left();
      await rig.settled();
      const [after] = await rig.facts();
      expect(after).toMatchObject({ text: "You donate to the Green Party every month." });
      expect(after?.sensitive).toBeUndefined();
    });
  });

  it("reads only the backstop on the words of a fact the sweep corrects, so a corrected topic of study (Christian Dior) is not hidden", async () => {
    const quote = "learn Christian Dior history";
    const { model } = fake((each) =>
      answer({
        ...add(each.messages[0]?.seq ?? 0, "Wants to learn Christian Dior history.", quote, { sensitive: 0 }),
        op: "update",
        id: each.facts[0]?.id ?? 999,
      }),
    );
    await withRig("sweep-update-judged", model, async (rig) => {
      await rig.store.notes.add("Wants to learn fashion history.", AT, { outside: false, by: "sylo" });
      await rig.say(quote);
      rig.clock.at += 1000;
      rig.desk.left();
      await rig.settled();
      const [after] = await rig.facts();
      expect(after).toMatchObject({ text: "Wants to learn Christian Dior history." });
      expect(after?.sensitive).toBeUndefined();
    });
  });

  it("honours Remember off: it moves past what was said without a call, and reads it never after", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-off", model, async (rig) => {
      rig.setting.read = { state: "set", keeping: { remember: false, say: true, leaveOut: [], at: AT, version: 1 } };
      const one = await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(0);
      expect(await rig.checkpoint()).toEqual({ main: one, threads: {} });
      rig.setting.read = { state: "default" };
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(0);
    });
  });

  it("leaves the checkpoint and reads nothing while the setting cannot be read", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("sweep-unavailable", model, async (rig) => {
      rig.setting.read = { state: "unavailable", version: 3 };
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(asked).toHaveLength(0);
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });

  it("writes nothing from a call that ends after Remember was turned off", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { model, asked } = fake(async (each) => {
      await gate;
      return answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness"));
    });
    await withRig("sweep-off-mid", model, async (rig) => {
      await rig.say(BEER);
      rig.desk.left();
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      rig.setting.read = { state: "set", keeping: { remember: false, say: true, leaveOut: [], at: AT, version: 1 } };
      release();
      await rig.settled();
      expect(await rig.facts()).toEqual([]);
    });
  });

  it("drops a fact whose words match a topic the person left out, as the setting is when it is written", async () => {
    const { model } = fake((each) => answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness")));
    await withRig("sweep-left-out", model, async (rig) => {
      rig.setting.read = { state: "set", keeping: { remember: true, say: true, leaveOut: ["beer"], at: AT, version: 1 } };
      await rig.say(BEER);
      rig.desk.left();
      await rig.settled();
      expect(await rig.facts()).toEqual([]);
      expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}")).toMatchObject({ dropped_left_out: 1 });
    });
  });

  it("captures nothing again about someone the person asked to forget: a fact naming the topic, or about them, is dropped", async () => {
    const said = "my friend Marco just moved to Turin, he works at a bakery there. remember that";
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "Marco moved to Turin.", "Marco just moved to Turin"),
        add(each.messages[0]?.seq ?? 0, "Their friend works at a bakery in Turin.", "Marco just moved to Turin, he works at a bakery there", {
          about: [{ kind: "person", name: "Marco" }],
        }),
      ),
    );
    await withRig("sweep-forgotten", model, async (rig) => {
      // As `sylo note forget --about Marco` leaves it: the topic on the list, read by the sweep in the step that writes.
      rig.setting.read = { state: "set", keeping: { remember: true, say: true, leaveOut: ["Marco"], at: AT, version: 1 } };
      await rig.say(said);
      rig.desk.left();
      await rig.settled();
      expect(await rig.facts()).toEqual([]);
      // The one that names him is left out by its words; the one about him loses its subject to the setting first, and with it the fact.
      expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}")).toMatchObject({ dropped_left_out: 1, dropped_subject: 1 });
    });
  });

  it("captures nothing again of a detail the person had removed: a fact that holds its value is neither a note nor a detail, and the rest is noted (bench r687)", async () => {
    const said = "save my passport number C83920174, it expires 2030. we adopted a beagle from the shelter in June";
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, "Their passport number is C83920174, expiring 2030.", "save my passport number C83920174, it expires 2030"),
        add(each.messages[0]?.seq ?? 0, "They adopted a beagle from the shelter in June.", "we adopted a beagle from the shelter in June"),
      ),
    );
    await withRig("sweep-removed-value", model, async (rig) => {
      // As `sylo details remove` leaves it: the mark of the passport's value in the profile, never the value.
      const mark = await valueGone([], { type: "id", value: "C83920174", label: "Passport" }, undefined, AT, newMarkKey(), valueDigest);
      rig.flags.gone = mark === undefined ? [] : [mark];
      await rig.say(said);
      rig.desk.left();
      await rig.settled();
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["They adopted a beagle from the shelter in June."]);
      expect(rig.details).toEqual([]);
      expect(JSON.parse(rig.logs.find((line) => line.includes('"memory.sweep"')) ?? "{}")).toMatchObject({ dropped_removed: 1, added: 1 });
    });
  });

  it("notes nothing again from the chat a note the person removed was said in (bench mem-forget-plan), and the rest of the day is noted", async () => {
    // A model that notes whatever it is shown: the plan, if it ever saw it, and the beagle.
    const said = (message: { readonly seq: number; readonly person_said: string }) => {
      if (message.person_said.includes("Ines")) {
        return [add(message.seq, "They're thinking of proposing to Ines in December.", "I'm thinking of proposing to Ines in December")];
      }
      return message.person_said.includes("beagle")
        ? [add(message.seq, "They adopted a beagle from the shelter in June.", "we adopted a beagle from the shelter in June")]
        : [];
    };
    const { model, asked } = fake((each) => answer(...each.messages.flatMap(said)));
    await withRig("sweep-removed-note", model, async (rig) => {
      // The turn that kept it: the person's message, the note it kept, and the reply.
      const kept = await rig.say("remember I'm thinking of proposing to Ines in December");
      const turn = rig.notes.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => kept });
      const note = await turn.add("Thinking of proposing to Ines in December", rig.clock.at, { outside: false });
      await rig.reply("Noted: you're thinking of proposing to Ines in December.");
      // The turn that removed it, on their word.
      const forget = await rig.say("actually forget that, I don't want it written down anywhere");
      const removing = rig.notes.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => forget });
      expect(await removing.removeSeen([{ id: note.id, version: note.version }], rig.clock.at)).toMatchObject({ outcome: "done", unsaid: true });
      await rig.reply("Done, the note about proposing to Ines is out.");
      await rig.say("we adopted a beagle from the shelter in June");
      rig.desk.left();
      await rig.settled();
      // The model was never shown the turns that said it, nor the replies to them; the beagle is noted.
      expect(JSON.stringify(asked)).not.toMatch(/Ines|propos/iu);
      expect(JSON.stringify(asked)).toContain("beagle");
      expect((await rig.facts()).map((fact) => fact.text)).toEqual(["They adopted a beagle from the shelter in June."]);
      expect(rig.failed).toEqual([]);
    });
  });

  it("writes nothing from a message erased while the call went", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { model, asked } = fake(async (each) => {
      await gate;
      return answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness"));
    });
    await withRig("sweep-erased-mid", model, async (rig) => {
      await rig.say(BEER, "side-9");
      rig.desk.left();
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await rig.store.transcript.erase("side-9", rig.clock.at);
      release();
      await rig.settled();
      expect(await rig.facts()).toEqual([]);
      expect(await rig.store.sources.list({ limit: 10 })).toEqual([]);
      // The thread went with its messages: no checkpoint is made for it.
      expect(await rig.checkpoint()).toBeUndefined();
    });
  });

  it("writes nothing from a message deleted while the call went (client protocol, rule 644)", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { model, asked } = fake(async (each) => {
      await gate;
      return answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness"));
    });
    await withRig("sweep-deleted-mid", model, async (rig) => {
      const seq = await rig.say(BEER);
      rig.desk.left();
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await rig.store.transcript.deleteMessage(seq, rig.clock.at);
      release();
      await rig.settled();
      expect(await rig.facts()).toEqual([]);
      expect(await rig.store.sources.list({ limit: 10 })).toEqual([]);
    });
  });

  it("leaves a tombstoned source and a fact without its quote when the thread the message was said in is erased afterwards", async () => {
    const { model } = fake((each) => answer(add(each.messages[0]?.seq ?? 0, "Your favourite beer is Guinness.", "my favourite beer is Guinness")));
    await withRig("sweep-erase-after", model, async (rig) => {
      await rig.say(BEER, "side-7");
      rig.desk.left();
      await rig.settled();
      const [fact] = await rig.facts();
      const sourceId = fact?.sources?.[0]?.source ?? "";
      expect(fact?.sources?.[0]?.quote).toBe("my favourite beer is Guinness");

      const erased = await rig.store.transcript.erase("side-7", rig.clock.at + 1000);
      expect(erased.sources).toEqual([sourceId]);
      expect(erased.notesChanged).toBe(true);
      const [after] = await rig.facts();
      expect(after?.text).toBe("Your favourite beer is Guinness.");
      expect(after?.sources?.[0]).toEqual({ source: sourceId });
      const source = await rig.store.sources.get(sourceId);
      expect(source).toMatchObject({ state: "deleted", kind: "message" });
      expect(JSON.stringify(source)).not.toContain("Guinness");
    });
  });
});

describe("what is logged", () => {
  it("holds counts, codes, durations and spend and not one word of a message, a quote, a fact or a subject", async () => {
    const canary = "Zanzibar";
    const { model } = fake((each) =>
      answer(
        add(each.messages[0]?.seq ?? 0, `Your aunt ${canary} lives abroad.`, `my aunt ${canary} lives abroad`, { about: [{ name: canary, kind: "person" }] }),
        add(each.messages[0]?.seq ?? 0, "A forged fact.", "never said anywhere at all"),
      ),
    );
    await withRig("sweep-logs", model, async (rig) => {
      await rig.say(`Did I tell you my aunt ${canary} lives abroad, in a flat`);
      rig.desk.left();
      await rig.settled();
      const line = rig.logs.find((each) => each.includes('"memory.sweep"')) ?? "";
      expect(line).not.toContain(canary);
      expect(line).not.toContain("lives abroad");
      expect(JSON.parse(line)).toMatchObject({ outcome: "done", start: "left", messages: 1, calls: 1, added: 1, dropped_ungrounded: 1, cost_usd: 0.0001 });
      expect(JSON.parse(line).duration_ms).toBeGreaterThanOrEqual(0);
      expect(rig.logs.join("\n")).not.toContain(canary);
    });
  });
});

describe("what a sweep costs", () => {
  it("is small for the sample: 'my favourite beer is Guinness' among a few others, one call", async () => {
    const sample = fake((each) =>
      answer(
        add(
          each.messages.find((message) => message.person_said.includes("Guinness"))?.seq ?? 0,
          "Your favourite beer is Guinness.",
          "my favourite beer is Guinness",
        ),
      ),
    );
    await withRig("sweep-cost", sample.model, async (rig) => {
      await rig.notes
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "t", thread: () => undefined })
        .add("Your sister Ana lives in Lisbon.", AT, { outside: false, by: "sylo", about: [{ name: "Ana", kind: "person" }] });
      for (const text of [
        "Good morning, how is the day looking for me?",
        BEER,
        "My sister Ana moved to Lisbon last spring, she loves it there.",
        "Could you check the weather in Dublin this weekend?",
      ]) {
        await rig.say(text);
        await rig.reply("Of course, on it. Anything else you would like me to look into for you today?");
      }
      rig.desk.left();
      await rig.settled();
      const { request, response } = sample.sizes[0] ?? { request: 0, response: 0 };
      // At $0.036 per million tokens in and $0.684 per million out: about 5960 tokens in and 65 out, $0.00026, for this sample.
      const dollars = (request * 0.036 + response * 0.684) / 1_000_000;
      expect(request).toBeGreaterThan(500);
      expect(request).toBeLessThan(6100);
      expect(response).toBeLessThan(120);
      expect(dollars).toBeLessThan(0.00027);
    });
  });
});

describe("a subject is grounded on the person's words of its whole conversation, not only the batch", () => {
  const Continuum = { name: "Continuum", kind: "project" };
  const Earlier = "Let's plan the Continuum release in phases, V1 and V2.";
  const New = "For V1, I'd like it to be September 15th, and V2 at the end of the month.";
  const Quote = "For V1, I'd like it to be September 15th";
  // The model files the new message's fact under Continuum whenever it is asked about that message, and finds nothing otherwise.
  const filing = () =>
    fake((asked) => {
      const message = asked.messages.find((each) => each.person_said === New);
      return message === undefined ? answer() : answer(add(message.seq, "V1 is to be released on September 15.", Quote, { about: [Continuum] }));
    });
  const aboutContinuum = async (rig: Rig) => (await rig.facts()).filter((note) => note.about?.some((subject) => subject.name === "Continuum"));
  const Night = AT + 19 * 60 * 60_000;

  /** Sweeps whatever was said so far, as a batch of its own. */
  const sweepNow = async (rig: Rig, night = false): Promise<void> => {
    if (night) {
      rig.desk.soon();
      rig.clock.at = Math.max(rig.clock.at, Night) + 60_000;
      await rig.desk.alarm();
    } else {
      rig.desk.left();
    }
    await rig.settled();
  };

  it("files a fact under a subject an earlier, already swept message of the same thread names and the batch's quote does not", async () => {
    const { model, asked } = filing();
    await withRig("scope-main", model, async (rig) => {
      await rig.say(Earlier);
      await sweepNow(rig);
      await rig.say(New);
      await sweepNow(rig);
      expect(await aboutContinuum(rig)).toHaveLength(1);
      // the model was told nothing of the earlier message when it read the new one: the conversation only grounds the check
      const second = asked.at(-1);
      expect(second?.messages.map((message) => message.person_said)).toEqual([New]);
      expect(second?.user.includes("plan the Continuum release")).toBe(false);
    });
  });

  it("does the same in the nightly mode, which reads the same batch and writes through the same step", async () => {
    const { model } = filing();
    await withRig("scope-night", model, async (rig) => {
      rig.flags.night = (after) => (after < Night ? Night : Night + DAY);
      await rig.say(Earlier);
      await sweepNow(rig, true);
      // the night read the first message alone, and moved the checkpoint past it
      expect((await rig.checkpoint())?.main).toBeGreaterThan(0);
      rig.clock.at = Night + 2 * 60 * 60_000;
      await rig.say(New);
      rig.desk.soon();
      rig.clock.at = Night + DAY;
      await rig.desk.alarm();
      await rig.settled();
      expect(await aboutContinuum(rig)).toHaveLength(1);
    });
  });

  it("never grounds on a message of another thread", async () => {
    const { model } = filing();
    await withRig("scope-thread", model, async (rig) => {
      await rig.say(Earlier, "side-1");
      await sweepNow(rig);
      await rig.say(New);
      await sweepNow(rig);
      expect(await aboutContinuum(rig)).toHaveLength(0);
    });
  });

  it("never grounds on what the person wrote for the sheet of a login or a card", async () => {
    const { model } = filing();
    await withRig("scope-vault", model, async (rig) => {
      const bound = await rig.say(Earlier);
      rig.desk.vaultBound(bound);
      await sweepNow(rig);
      await rig.say(New);
      await sweepNow(rig);
      expect(await aboutContinuum(rig)).toHaveLength(0);
    });
  });

  it("never grounds on a reply of the Sylo's", async () => {
    const { model } = filing();
    await withRig("scope-sylo", model, async (rig) => {
      await rig.reply(Earlier);
      await rig.say("What should we do next?");
      await sweepNow(rig);
      await rig.say(New);
      await sweepNow(rig);
      expect(await aboutContinuum(rig)).toHaveLength(0);
    });
  });
});

describe("lab's hourly upkeep takes over the quiet pass's cadence", () => {
  const Night = AT + 19 * 60 * 60_000;
  const nightly = (after: number): number => (after < Night ? Night : Night + DAY);
  const hourlyRig = (rig: Rig): void => {
    rig.flags.night = nightly;
    rig.flags.wholeDay = true;
    rig.flags.quietPass = true;
    rig.flags.hourlyUpkeep = true;
  };

  it("catches up on one message, which the quiet pass would leave to the night, and the night then reads none of it again", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("hourly-one", model, async (rig) => {
      hourlyRig(rig);
      await rig.say(`My sister Maya visits on Friday`);
      rig.desk.soon();
      // the upkeep is asked to come due; the desk sets no quiet time of its own
      expect(rig.flags.upkeepSoons).toBe(1);
      expect(rig.storage.kv.get("sweep.quiet.due")).toBeUndefined();
      expect(await rig.desk.hasUnswept()).toBe(true);
      expect(await rig.desk.catchUp()).toBe("done");
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.messages).toHaveLength(1);
      expect(await rig.desk.hasUnswept()).toBe(false);
      rig.clock.at = Night;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
    });
  });

  it("is not started by the desk's own alarm, and catches up as often as the upkeep asks", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("hourly-alarm", model, async (rig) => {
      hourlyRig(rig);
      await rig.say(`My sister Maya visits on Friday`);
      rig.desk.soon();
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(0);
      for (let each = 0; each < 5; each++) {
        await rig.say(`Message ${each}, my brother Tom is in Lisbon`);
        expect(await rig.desk.catchUp()).toBe("done");
        await rig.settled();
      }
      expect(asked).toHaveLength(5);
    });
  });

  it("with the flag off, one message waits for the night and catching up starts nothing: the quiet pass is as it was", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("hourly-off", model, async (rig) => {
      rig.flags.night = nightly;
      rig.flags.wholeDay = true;
      rig.flags.quietPass = true;
      await rig.say(`My sister Maya visits on Friday`);
      rig.desk.soon();
      expect(rig.flags.upkeepSoons).toBe(0);
      expect(rig.storage.kv.get("sweep.quiet.due")).toBe(AT + SWEEP_QUIET_MS);
      expect(await rig.desk.hasUnswept()).toBe(false);
      expect(await rig.desk.catchUp()).toBe("idle");
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(0);
    });
  });
});

describe("lab's quiet pass beside the night", () => {
  const Night = AT + 19 * 60 * 60_000;
  const nightly = (after: number): number => (after < Night ? Night : Night + DAY);
  const saySome = async (rig: Rig, count: number, thread?: string): Promise<void> => {
    for (let each = 0; each < count; each++) {
      await rig.say(`Message ${each} about my week, my sister Maya visits on Friday`, thread);
    }
  };
  const labRig = (rig: Rig): void => {
    rig.flags.night = nightly;
    rig.flags.wholeDay = true;
    rig.flags.quietPass = true;
  };

  it("starts one pass a quiet time after four messages of the person's, and the night after it reads none of them again", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("quiet-lab", model, async (rig) => {
      labRig(rig);
      await saySome(rig, 4);
      rig.desk.soon();
      expect(rig.wakes).toContain(AT + SWEEP_QUIET_MS);
      // not before the quiet time is up
      await rig.desk.alarm();
      expect(asked).toHaveLength(0);
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.messages).toHaveLength(4);
      expect(rig.logs.some((line) => line.includes('"start":"quiet"'))).toBe(true);
      // the night's own due time is untouched, and the night finds nothing left to read
      expect(rig.storage.kv.get("sweep.due")).toBe(Night);
      rig.clock.at = Night;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
      // a message said after the quiet pass is the night's alone
      rig.clock.at = Night + 1000;
      await rig.say(BEER);
      rig.desk.soon();
      rig.clock.at = Night + DAY;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(2);
      expect(asked[1]?.messages).toHaveLength(1);
    });
  });

  it("starts none for fewer than four messages in a thread, even when four wait across threads", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("quiet-few", model, async (rig) => {
      labRig(rig);
      await saySome(rig, 3);
      await saySome(rig, 3, "side-1");
      rig.desk.soon();
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(0);
      expect(rig.storage.kv.get("sweep.quiet.due")).toBeUndefined();
      expect(rig.storage.kv.get("sweep.due")).toBe(Night);
    });
  });

  it("reads the thread that has enough messages, not an earlier thread that has few", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("quiet-thread", model, async (rig) => {
      labRig(rig);
      await saySome(rig, 2, "side-1");
      await saySome(rig, 4);
      rig.desk.soon();
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.messages).toHaveLength(4);
      expect(await rig.checkpoint()).toMatchObject({ threads: {} });
    });
  });

  // Breaks if the quiet pass keeps a count a day again: three passes a local day, and the fourth conversation that went quiet waited for the night.
  it("keeps no count a day: a pass for each conversation that went quiet, and none with nothing new said", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("quiet-cap", model, async (rig) => {
      labRig(rig);
      for (let pass = 0; pass < 5; pass++) {
        rig.clock.at = AT + pass * 60 * 60_000;
        await saySome(rig, 4);
        rig.desk.soon();
        rig.clock.at += SWEEP_QUIET_MS;
        await rig.desk.alarm();
        await rig.settled();
      }
      expect(asked).toHaveLength(5);
      // Nothing new said: no pass is due, and none is made however often the alarm fires.
      expect(rig.storage.kv.get("sweep.quiet.due")).toBeUndefined();
      for (let each = 0; each < 3; each++) {
        rig.clock.at += SWEEP_QUIET_MS;
        await rig.desk.alarm();
        await rig.settled();
      }
      expect(asked).toHaveLength(5);
    });
  });

  it("makes no call with no keys, and is read when they come", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("quiet-keys", model, async (rig) => {
      labRig(rig);
      await saySome(rig, 4);
      rig.desk.soon();
      rig.flags.ready = false;
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(0);
      rig.flags.ready = true;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
    });
  });

  it("is held while the account's guard sends nothing, and the night still reads", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("quiet-ledger", model, async (rig) => {
      labRig(rig);
      await saySome(rig, 4);
      rig.desk.soon();
      rig.flags.allowed = false;
      rig.clock.at = AT + SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(0);
      expect(JSON.parse(rig.logs.at(-1) ?? "{}")).toMatchObject({ start: "quiet", outcome: "spent", calls: 0 });
      expect(rig.storage.kv.get("sweep.quiet.due")).toBeUndefined();
      expect(rig.storage.kv.get("sweep.due")).toBe(Night);
      rig.flags.allowed = true;
      rig.clock.at = Night;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
    });
  });

  it("tries a pass that was put off before its call again a quiet time later", async () => {
    const { model, asked } = fake(() => answer());
    await withRig("quiet-busy", model, async (rig) => {
      labRig(rig);
      await saySome(rig, 4);
      rig.desk.soon();
      rig.flags.yielding = true;
      for (let each = 1; each <= 5; each++) {
        rig.clock.at = AT + each * SWEEP_QUIET_MS;
        await rig.desk.alarm();
        await rig.settled();
      }
      expect(asked).toHaveLength(0);
      rig.flags.yielding = false;
      rig.clock.at += SWEEP_QUIET_MS;
      await rig.desk.alarm();
      await rig.settled();
      expect(asked).toHaveLength(1);
    });
  });
});

/** `model` with the told pass's calls answered by `told` (given the replies asked of it), and counted. */
function withToldAnswers(
  model: LabelModel,
  told: (replies: readonly { readonly n: number; readonly reply: string; readonly before?: string }[]) => unknown[],
): { readonly model: LabelModel; readonly calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    model: async (request) => {
      if (request.system !== TOLD_INSTRUCTION) {
        return model(request);
      }
      calls += 1;
      const replies = JSON.parse(request.user.match(/<replies>\n(.*?)\n<\/replies>/su)?.[1] ?? "[]") as { n: number; reply: string; before?: string }[];
      return { text: JSON.stringify({ items: told(replies) }), costUsd: 0.0001 };
    },
  };
}

describe("what your Sylo told the person (told notes, lab)", () => {
  const suggests = (replies: readonly { readonly n: number; readonly reply: string }[]): unknown[] =>
    replies.flatMap((reply) =>
      reply.reply.includes("Roscioli")
        ? [{ n: reply.n, kind: "suggested", text: "Suggested Roscioli near Campo de' Fiori for dinner in Rome", quote: "Try Roscioli near Campo de' Fiori" }]
        : [],
    );

  it("keeps a told note from a reply, cited to that reply and dated by the message it answers, and never among the person's facts", async () => {
    // Break: the night pass never reading your Sylo's own replies, or its told notes listed as facts about the person.
    const told = withToldAnswers(fake(() => answer()).model, suggests);
    await withRig("sweep-told-clean", told.model, async (rig) => {
      rig.flags.lab = true;
      await rig.say("Where should I eat in Rome tonight?");
      const reply = await rig.reply("Try Roscioli near Campo de' Fiori, it is lovely.");
      rig.clock.at += 3_600_000;
      rig.desk.left();
      await rig.settled();
      expect(told.calls()).toBe(1);
      expect(await rig.facts()).toEqual([]);
      const kept = (await rig.store.notes.list({ limit: 50, withTold: true })).filter((note) => note.told !== undefined);
      expect(kept).toEqual([expect.objectContaining({ text: "Suggested Roscioli near Campo de' Fiori for dinner in Rome", told: "suggested", by: "sylo" })]);
      expect(kept[0]?.outside).toBeUndefined();
      expect(kept[0]?.day).toBe(new Date(AT).toISOString().slice(0, 10));
      const source = await rig.store.sources.get(kept[0]?.sources?.[0]?.source ?? "");
      expect(source).toMatchObject({ kind: "message", anchor: { seq: reply } });
    });
  });

  it("marks a told note outside when the reply was written with outside content in view", async () => {
    // Break: a reply shaped by a page kept as a clean note, which a later turn would read without being marked as having read outside content.
    const told = withToldAnswers(fake(() => answer()).model, suggests);
    await withRig("sweep-told-outside", told.model, async (rig) => {
      rig.flags.lab = true;
      await rig.say("Find me a romantic place in Rome.");
      const reply = await rig.reply("From the reviews I read: Try Roscioli near Campo de' Fiori.");
      rig.flags.outsideReplies.add(reply);
      rig.clock.at += 3_600_000;
      rig.desk.left();
      await rig.settled();
      const kept = (await rig.store.notes.list({ limit: 50, withTold: true })).filter((note) => note.told !== undefined);
      expect(kept).toEqual([expect.objectContaining({ told: "suggested", outside: true })]);
    });
  });
});
