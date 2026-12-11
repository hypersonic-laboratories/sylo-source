// biome-ignore-all lint/security/noSecrets: ids and copy written out, which only look random.
// The replay of a deep import (client protocol, change `history_import`), in workerd with a scripted model: every fact is written by the night pass's own write
// step under the import's policy and dated by the day its message was said (not the day it was brought in); a replayed fact never changes a fact the person said,
// wrote, pinned or called sensitive, nor one dated later; the cursor moves in the step that writes, so a crash between a call and its write writes nothing
// twice; no word of the body is outside the seal; the import's own allowance (not a daily ceiling) decides when it stops, and Carry on goes on.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { MEMORY_SPEND, PREFERENCE_CLAIM_LINE } from "@sylo/loop/extract";
import type { ExternalRuns } from "@sylo/loop/runs";
import type { SourceExtraction } from "@sylo/loop/sources";
import type { Note, NoteStore } from "@sylo/loop/store";
import { JUDGE_INSTRUCTION } from "@sylo/loop/sweep-judge";
import { TOLD_INSTRUCTION } from "@sylo/loop/told";
import { buildHistory, type HistoryMessage, historyEstimate, parseHistory } from "@sylo/protocol/client/history";
import { describe, expect, it } from "vitest";
import type { ImportAccess, ImportGuard } from "./account-spend.ts";
import { HistoryReplay, type ReplayHost, type ReplayModels, type ReplayMoney } from "./history-replay.ts";
import { ImportStatusDesk } from "./import-status-desk.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import type { AnnouncingNotes } from "./notes.ts";
import type { RebuildAnswer } from "./page-articles.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const T0 = Date.UTC(2026, 10, 7, 9, 0, 0);
const MINUTE = 60_000;
const MARKER = "ZEBRAMARKER";

interface Op {
  readonly op: string;
  readonly [member: string]: unknown;
}

function add(seq: number, text: string, quote: string, over: Record<string, unknown> = {}): Op {
  return { op: "add", seq, text, about: [], sensitive: false, importance: 0.5, confidence: 0.9, quote, ...over };
}

interface Asked {
  readonly messages: { seq: number; person_said: string; sylo_said?: string; date?: string }[];
  readonly facts: { id: number; text: string }[];
}

function askedOf(user: string): Asked {
  const block = (tag: string): never => JSON.parse(user.match(new RegExp(`<${tag}>\\n(.*?)\\n</${tag}>`, "su"))?.[1] ?? "[]") as never;
  return { messages: block("messages"), facts: block("facts") };
}

/** The scripted reading of a batch: a fact for each message that says "I enjoy X.", or what `ops` makes of it. */
type Reader = (asked: Asked, call: number) => Op[] | { readonly cut: Op[] };
const enjoys: Reader = (asked) =>
  asked.messages.flatMap((message) => {
    const said = message.person_said.match(/I enjoy ([^.]+)\./u);
    return said === null || said[0] === undefined ? [] : [add(message.seq, `You enjoy ${said[1]}.`, said[0])];
  });

const at = (day: string, hour = 10, minute = 0): number => Date.parse(`${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);

function line(day: string, text: string, over: Partial<HistoryMessage> = {}): HistoryMessage {
  return { conversation: "a", at: at(day), t: text, ...over };
}

function bodyOf(messages: readonly HistoryMessage[]): string {
  const built = buildHistory("chatgpt", messages);
  if (built === undefined) {
    throw new Error("the test's history is not a body");
  }
  return built.text;
}

interface Rig {
  readonly replay: HistoryReplay;
  readonly store: PlainStore;
  readonly clock: { now: number };
  readonly source: string;
  readonly asked: Asked[];
  /** The instruction each call of the model carried, in order. */
  readonly systems: string[];
  readonly calls: () => number;
  /** The told pass's calls among them. */
  readonly toldCalls: () => number;
  readonly logs: string[];
  readonly ended: { runId: string; kept: number; failed: boolean; source: string }[];
  readonly runs: { readonly ended: string[]; readonly stopped: string[] };
  readonly week: { out: boolean };
  /** While `on`, the status desk's progress amend fails as a store whose keys went does (`SealedStoreLocked`). */
  readonly locked: { on: boolean };
  /** The reading each end handed over to be owed, as the host got it. */
  readonly endings: { readonly extraction: SourceExtraction; readonly began?: number }[];
  /** The cursor as it is kept in storage. */
  cursor(): Record<string, unknown> | undefined;
  /** The source's extraction as the replay last said it (the first import's, or `source`'s). */
  extraction(source?: string): Promise<Record<string, unknown> | undefined>;
  /** The source as stored, once the end the replay handed over has been written. */
  stored(source?: string): Promise<import("@sylo/loop/sources").Source | undefined>;
  /** Runs alarms until the replay no longer waits on the server, within a bounded number of slices. */
  drain(slices?: number, replay?: HistoryReplay): Promise<void>;
  /** Brings in another body as a second import on the same store, as a person who imports again does: its source, and the extraction the begin answered. */
  again(body: string): Promise<{ readonly source: string; readonly extraction: Record<string, unknown> }>;
  state: DurableObjectState;
  /** A fresh replay on the same storage, as after the object restarted. */
  restart(): HistoryReplay;
}

interface Options {
  readonly read?: Reader;
  readonly cost?: number;
  /** The answers the replay's merge and pages are given. */
  readonly merge?: ReplayMoney["merge"];
  readonly rebuild?: ReplayMoney["rebuild"];
  /** The notes the person has before the import. */
  readonly before?: (notes: NoteStore) => Promise<void>;
  /** The facts the index finds nearest every text. */
  readonly related?: (store: PlainStore) => Promise<readonly number[]>;
  /** Makes the step that writes throw this many times first, as a restart between a call and its write does. */
  readonly crashes?: number;
  /** Makes the model answer nothing for this many calls. */
  readonly silent?: number;
  /** Uses up the week's Sparks once the model has been called this many times. */
  readonly cap?: { readonly usd: number; readonly calls: number };
  /** The person's time zone, which the replay counts its days in from its start: absent where the host keeps none. */
  readonly zone?: { value: string | undefined };
  /** The run's id at the start. */
  readonly runId?: string;
  /** Mutable so a test can set it once an earlier import is done. */
  pauseAfter?: number | undefined;
  /** Lab: the host keeps work (`keepsDetails`), so the told pass reads the answers. */
  readonly lab?: boolean;
  /** The told pass's answer for the replies asked of it (`TOLD_INSTRUCTION`); none kept when absent. */
  readonly told?: (replies: readonly { readonly n: number; readonly reply: string; readonly before?: string }[]) => unknown[];
  /** Lab's standing tastes: the host says the mode has them. */
  readonly standingTastes?: true;
  /** The second look at guesses (`JUDGE_INSTRUCTION`): a verdict for each guess it is shown, which `judged` records. Absent: the judge's call is answered as a reading, which reads as no verdict. */
  readonly judge?: (item: JudgeItem) => boolean;
  readonly judged?: JudgeItem[];
}

/** One guess as the second look is shown it. */
interface JudgeItem {
  readonly message: string;
  readonly quote: string;
  readonly guess: string;
}

function guardOf(access: ImportAccess, week: { out: boolean }): ImportGuard {
  const limit = (): "week" | "allowance" | undefined => {
    const held = access.ledger();
    if (held === undefined) {
      return "allowance";
    }
    if (week.out) {
      return "week";
    }
    return held.usd < held.capUsd && held.calls < held.capCalls ? undefined : "allowance";
  };
  return {
    category: "imports",
    limit,
    allows: () => limit() === undefined,
    allowsOwn: () => true,
    record: (usd, calls = 1) => access.book(usd, calls),
  } as ImportGuard;
}

/** The scripted reading model: it asks nothing of the world, books its cost on the import's guard, and answers what the reader makes of the batch. */
function scriptedRead(
  options: Options,
  guard: Parameters<ReplayMoney["models"]>[0],
  tally: { calls: number; told: number; asked: Asked[]; systems: string[]; week: { out: boolean } },
): LabelModel {
  return async (request): Promise<LabelAnswer> => {
    tally.calls += 1;
    if (request.system === TOLD_INSTRUCTION) {
      tally.told += 1;
      return toldAnswer(request.user, options, guard);
    }
    if (request.system === JUDGE_INSTRUCTION && options.judge !== undefined) {
      return judgeAnswer(request.user, options, guard);
    }
    tally.systems.push(request.system);
    const each = askedOf(request.user);
    tally.asked.push(each);
    guard.record(options.cost ?? 0.0001, 1);
    if (tally.calls >= (options.pauseAfter ?? Number.POSITIVE_INFINITY)) {
      tally.week.out = true;
    }
    if (options.silent !== undefined && tally.calls <= options.silent) {
      return { costUsd: 0 };
    }
    return answerOf((options.read ?? enjoys)(each, tally.calls), options.cost ?? 0.0001);
  };
}

/** Lab's host member (`keepsDetails`) where the test asks for lab. */
function labOf(options: Options): { readonly keepsDetails?: () => boolean } {
  return options.lab === true ? { keepsDetails: () => true } : {};
}

/** The second look's answer in the test: `options.judge` of each guess it is shown, which `options.judged` records, booked on the import's guard. */
function judgeAnswer(user: string, options: Options, guard: Parameters<ReplayMoney["models"]>[0]): LabelAnswer {
  guard.record(options.cost ?? 0.0001, 1);
  const items = JSON.parse(user.match(/<guesses>\n(.*?)\n<\/guesses>/su)?.[1] ?? "[]") as JudgeItem[];
  options.judged?.push(...items);
  const verdicts = items.map((item, i) => ({ i, yes: options.judge?.(item) ?? true }));
  return { text: JSON.stringify({ verdicts }), costUsd: options.cost ?? 0.0001 };
}

/** The told pass's answer in the test: `options.told` of the replies asked of it, booked on the import's guard. */
function toldAnswer(user: string, options: Options, guard: Parameters<ReplayMoney["models"]>[0]): LabelAnswer {
  guard.record(options.cost ?? 0.0001, 1);
  const replies = JSON.parse(user.match(/<replies>\n(.*?)\n<\/replies>/su)?.[1] ?? "[]") as { n: number; reply: string; before?: string }[];
  return { text: JSON.stringify({ items: options.told?.(replies) ?? [] }), costUsd: options.cost ?? 0.0001 };
}

/** What the model answers: the ops, or for an answer that broke off at its token limit, only what is whole of its text. */
function answerOf(made: ReturnType<Reader>, costUsd: number): LabelAnswer {
  return "cut" in made ? { answered: true, partial: JSON.stringify({ ops: made.cut }), costUsd } : { text: JSON.stringify({ ops: made }), costUsd };
}

/** Lab's standing tastes as the host says them, when the test asks for them. */
function tastesOf(options: Options): Pick<ReplayHost, "standingTastes"> {
  return options.standingTastes === true ? { standingTastes: () => true } : {};
}

async function withReplay(body: string, options: Options, use: (rig: Rig) => Promise<void>): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`replay-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const clock = { now: T0 };
    const asked: Asked[] = [];
    const logs: string[] = [];
    const ended: Rig["ended"] = [];
    const runs: Rig["runs"] = { ended: [], stopped: [] };
    const week = { out: false };
    const locked: { on: boolean } = { on: false };
    const endings: Rig["endings"] = [];
    const systems: string[] = [];
    const tally = { calls: 0, told: 0, asked, systems, week };
    let crashed = 0;
    let imports = 1;
    const models = (guard: Parameters<ReplayMoney["models"]>[0]): ReplayModels => {
      const read = scriptedRead(options, guard, tally);
      return { read, background: read, turn: read, check: read, embedder: {} as ReplayModels["embedder"] & object };
    };
    const money: ReplayMoney = {
      guard: (access) => guardOf(access, week),
      models,
      ...(options.merge === undefined ? {} : { merge: options.merge }),
      ...(options.rebuild === undefined ? {} : { rebuild: options.rebuild }),
      ...(options.related === undefined ? {} : { related: async () => (await options.related?.(store)) ?? [], takeIn: async () => 0 }),
    };
    const runsHost: ExternalRuns = {
      open: async () => true,
      step: async () => undefined,
      hold: async () => undefined,
      end: async (runId) => void runs.ended.push(runId),
      stop: async (runId) => void runs.stopped.push(runId),
      has: (runId) => !runs.ended.includes(runId) && !runs.stopped.includes(runId),
    };
    // The one writer of a reading and its status, over the same store; an import's end runs the way the owed end does (`OwedEnds`), here at once.
    const status = new ImportStatusDesk({
      sources: store.sources,
      notes: () => store.notes.list({ limit: 20_000 }),
      dayOf: async (time) => new Date(time).toISOString().slice(0, 10),
      now: () => clock.now,
      tell: async () => undefined,
      ready: () => true,
      failed: () => undefined,
    });
    const ending: Promise<unknown>[] = [];
    const settleEnds = async (): Promise<void> => {
      await Promise.all(ending.splice(0));
    };
    const host: ReplayHost = {
      log: (event: LogEvent, fields?: LogFields) => void logs.push(JSON.stringify([event, fields ?? {}])),
      storage: state.storage,
      sources: store.sources,
      notes: store.notes,
      announcing: () =>
        ({
          step: async (task: (notes: Pick<NoteStore, "add" | "edit"> & { readonly addTold: NoteStore["add"] }) => Promise<unknown>) => {
            if (crashed < (options.crashes ?? 0)) {
              crashed += 1;
              throw new Error("the object restarted");
            }
            // The desk's told add writes the note and nothing else of a fact's add: on a bare store, its own add.
            return task({
              add: (...given) => store.notes.add(...given),
              edit: (...given) => store.notes.edit(...given),
              addTold: (...given) => store.notes.add(...given),
            });
          },
        }) as unknown as AnnouncingNotes,
      keeping: async () => ({ state: "default" }),
      now: () => clock.now,
      ready: () => true,
      serialize: (task) => task(),
      failed: () => undefined,
      runs: () => runsHost,
      money,
      dayOf: async (time) => new Date(time).toISOString().slice(0, 10),
      ...tastesOf(options),
      ...(options.zone === undefined ? {} : { zone: async () => options.zone?.value }),
      ...labOf(options),
      wakeAt: () => undefined,
      changed: () => undefined,
      status: {
        progress: (...given) => {
          if (locked.on) {
            throw new Error("the keys went");
          }
          return status.progress(...given);
        },
        end: status.end,
      },
      ended: (end) => {
        ended.push({ runId: end.runId, kept: end.kept, failed: end.failed, source: end.source });
        endings.push({
          extraction: end.extraction,
          ...(end.began === undefined ? {} : { began: end.began }),
        });
        ending.push(status.end(end.source, end.extraction, { ended: clock.now, ...(end.began === undefined ? {} : { began: end.began }) }));
      },
    };
    const replay = new HistoryReplay(host);
    const parsed = parseHistory(body);
    if (!parsed.ok) {
      throw new Error(`the test's body is refused: ${parsed.code}`);
    }
    const origin = { kind: "import", batch: "hist-1", from: "chatgpt" } as const;
    const source = (await store.sources.sourceFor(origin, T0)).source;
    store.sources.bodies.keep(source, body, T0);
    await options.before?.(store.notes);
    const extraction = await replay.begin({ source, runId: options.runId ?? "import-hist", batch: "hist-1", from: "chatgpt", lines: parsed.lines, at: T0 });
    if (extraction === undefined) {
      throw new Error("the replay was not begun");
    }
    if (options.cap !== undefined) {
      const held = state.storage.kv.get<Record<string, unknown>>("imports.history");
      state.storage.kv.put("imports.history", { ...held, capUsd: options.cap.usd, capCalls: options.cap.calls });
    }
    await status.progress(source, extraction, { hasBody: true, began: T0 });
    await use({
      replay,
      store,
      clock,
      source,
      asked,
      systems,
      calls: () => tally.calls,
      toldCalls: () => tally.told,
      logs,
      ended,
      runs,
      week,
      locked,
      endings,
      state,
      restart: () => new HistoryReplay(host),
      cursor: () => state.storage.kv.get<Record<string, unknown>>("imports.history"),
      extraction: async (of = source) => {
        await settleEnds();
        return (await store.sources.get(of))?.extraction as Record<string, unknown> | undefined;
      },
      stored: async (of = source) => {
        await settleEnds();
        return store.sources.get(of);
      },
      drain: async (slices = 40, running = replay) => {
        for (let each = 0; each < slices && running.pending(); each += 1) {
          await running.alarm(clock.now + 15 * MINUTE);
          clock.now += MINUTE;
        }
        await settleEnds();
      },
      again: async (more) => {
        imports += 1;
        const batch = `hist-${imports}`;
        const lines = parseHistory(more);
        if (!lines.ok) {
          throw new Error(`the test's body is refused: ${lines.code}`);
        }
        const second = (await store.sources.sourceFor({ kind: "import", batch, from: "chatgpt" }, clock.now)).source;
        store.sources.bodies.keep(second, more, clock.now);
        const begun = await replay.begin({ source: second, runId: `import-${batch}`, batch, from: "chatgpt", lines: lines.lines, at: clock.now });
        if (begun === undefined) {
          throw new Error("the replay was not begun");
        }
        await status.progress(second, begun, { hasBody: true, began: clock.now });
        return { source: second, extraction: begun as unknown as Record<string, unknown> };
      },
    });
  });
}

async function notesOf(store: PlainStore): Promise<Note[]> {
  return [...(await store.notes.list({ limit: 500 }))];
}

describe("the replay of a deep import", () => {
  it("dates every fact by the day its message was said, not the day the import was brought in", async () => {
    const body = bodyOf([
      line("2024-03-01", "I enjoy oat milk."),
      line("2024-03-01", "I enjoy green tea.", { conversation: "b" }),
      line("2025-06-02", "I enjoy jazz records.", { r: "What do you like to listen to?" }),
    ]);
    await withReplay(body, {}, async (rig) => {
      await rig.drain();
      const notes = (await notesOf(rig.store)).filter((note) => note.by === "import");
      expect(notes.map((note) => [note.text, note.day]).sort()).toEqual([
        ["You enjoy green tea.", "2024-03-01"],
        ["You enjoy jazz records.", "2025-06-02"],
        ["You enjoy oat milk.", "2024-03-01"],
      ]);
      // Written as the import's: from outside, not the person's own words said to Sylo, each citing the import's source with its quote.
      for (const note of notes) {
        expect(note.outside).toBe(true);
        expect(note.said).toBeUndefined();
        expect(note.sources?.[0]?.source).toBe(rig.source);
        expect(note.sources?.[0]?.quote).toMatch(/^I enjoy /u);
      }
      // The model was told the day of each message and the reply the last one answers.
      expect(rig.asked.flatMap((each) => each.messages.map((message) => message.date)).every((date) => date !== undefined)).toBe(true);
      expect(rig.asked.flatMap((each) => each.messages.flatMap((message) => (message.sylo_said === undefined ? [] : [message.sylo_said])))).toEqual([
        "What do you like to listen to?",
      ]);
      expect(rig.cursor()).toBeUndefined();
      expect(rig.ended).toEqual([{ runId: "import-hist", kept: 3, failed: false, source: rig.source }]);
    });
  });

  // Breaks if the import's write policy stops finding a quote the model put on the wrong message of the batch (`findsQuote`): the true fact is dropped as ungrounded.
  it("keeps a fact whose quote the model put on another message of the batch, cited to the import with its quote", async () => {
    // The quote is past `MOVED_QUOTE_MIN` (20 code points), as a quote moved to another message must be.
    const body = bodyOf([line("2024-03-01", "We went hiking near the lake on Sunday."), line("2024-03-01", "I enjoy oat milk in my coffee.")]);
    const misnumbered: Reader = (asked) => [add(asked.messages[0]?.seq ?? 0, "You enjoy oat milk.", "I enjoy oat milk in my coffee.")];
    await withReplay(body, { read: misnumbered }, async (rig) => {
      await rig.drain();
      const notes = (await notesOf(rig.store)).filter((note) => note.by === "import");
      expect(notes.map((note) => [note.text, note.day, note.sources?.[0]?.source === rig.source, note.sources?.[0]?.quote])).toEqual([
        ["You enjoy oat milk.", "2024-03-01", true, "I enjoy oat milk in my coffee."],
      ]);
    });
  });

  describe("a guess put on the wrong message goes to the second look with the message that holds its quote", () => {
    const sailboat = "My client keeps saying I own a sailboat in Marseille, it's his boat.";
    const body = bodyOf([line("2024-03-01", "We went hiking near the lake on Sunday."), line("2024-03-01", sailboat)]);
    const guessOn =
      (seq: (asked: Asked) => number): Reader =>
      (asked) => [add(seq(asked), "You probably own a sailboat.", "I own a sailboat in Marseille", { inferred: true, confidence: 0.6 })];
    // The judge refuses a guess when the message it is shown says the thing is a client's: it can only do so when shown that message.
    const judge = (item: JudgeItem): boolean => !item.message.includes("client");

    // Breaks if the judge is shown the message the guess names (the hiking line) instead of the one that holds its quote: its yes keeps a wrong guess.
    it("the named message is the wrong one: the judge sees the real one, and the guess it refuses is not kept", async () => {
      const judged: JudgeItem[] = [];
      await withReplay(body, { read: guessOn((asked) => asked.messages[0]?.seq ?? 0), judge, judged }, async (rig) => {
        await rig.drain();
        expect(judged.map((item) => item.message)).toEqual([sailboat]);
        expect((await notesOf(rig.store)).filter((note) => note.by === "import")).toEqual([]);
      });
    });

    // Breaks if a guess naming a message the batch does not hold skips the judge and is then moved to the message that holds its quote and kept.
    it("the named message is outside the batch: the guess is judged like any other, and the one refused is not kept", async () => {
      const judged: JudgeItem[] = [];
      await withReplay(body, { read: guessOn(() => 99), judge, judged }, async (rig) => {
        await rig.drain();
        expect(judged.map((item) => item.message)).toEqual([sailboat]);
        expect((await notesOf(rig.store)).filter((note) => note.by === "import")).toEqual([]);
      });
    });
  });

  it("takes a day at a time, a conversation at a time, and reads every message once", async () => {
    const messages = [
      ...Array.from({ length: 70 }, (_, each) => line("2024-01-05", `I enjoy thing${each}.`)),
      line("2024-01-05", "I enjoy tea.", { conversation: "b" }),
      line("2024-01-06", "I enjoy coffee."),
    ];
    await withReplay(bodyOf(messages), {}, async (rig) => {
      await rig.drain();
      // 70 lines of one conversation are three calls of at most 30, then the other conversation's one, then the next day's.
      expect(rig.asked.map((each) => each.messages.length)).toEqual([30, 30, 10, 1, 1]);
      expect((await notesOf(rig.store)).filter((note) => note.by === "import")).toHaveLength(72);
    });
  });

  it("never changes a fact the person said, wrote, pinned or marked sensitive, nor one dated after the message", async () => {
    const body = bodyOf([line("2024-03-01", "I enjoy oat milk, and now I drink almond milk instead.")]);
    const ids: Record<string, number> = {};
    const before = async (notes: NoteStore): Promise<void> => {
      const base = { judged: true as const, confidence: 0.9, importance: 0.5 };
      ids.said = (await notes.add("You like oat milk (said).", T0, { outside: false, by: "sylo", said: true, day: "2024-01-01", ...base })).id;
      ids.wrote = (await notes.add("You like oat milk (wrote).", T0, { outside: false, by: "you", ...base })).id;
      ids.sensitive = (await notes.add("You like oat milk (sensitive).", T0, { by: "import", outside: true, sensitive: true, day: "2024-01-01", ...base })).id;
      ids.later = (await notes.add("You like oat milk (later).", T0, { by: "import", outside: true, day: "2025-01-01", ...base })).id;
      ids.older = (await notes.add("You like oat milk (older).", T0, { by: "import", outside: true, day: "2023-01-01", ...base })).id;
    };
    const touch: Reader = (asked) => {
      const seq = asked.messages[0]?.seq ?? 0;
      return Object.values(ids).flatMap((id, each) => [
        {
          op: each % 2 === 0 ? "update" : "supersede",
          id,
          seq,
          text: "You drink almond milk.",
          about: [],
          sensitive: false,
          importance: 0.5,
          confidence: 0.9,
          quote: "now I drink almond milk instead.",
        },
      ]);
    };
    await withReplay(body, { read: touch, before, related: async (store) => (await notesOf(store)).map((note) => note.id) }, async (rig) => {
      const first = await notesOf(rig.store);
      await rig.drain();
      const after = await notesOf(rig.store);
      for (const name of ["said", "wrote", "sensitive", "later"]) {
        const was = first.find((note) => note.id === ids[name]);
        const now = after.find((note) => note.id === ids[name]);
        expect(now?.text, name).toBe(was?.text);
        expect(now?.version, name).toBe(was?.version);
        expect(now?.faded, name).toBeUndefined();
      }
      // The control: an older fact of the import itself is the one this replay may change, so the harness does reach a note it is allowed to.
      const older = after.find((note) => note.id === ids.older);
      expect(older?.version).not.toBe(first.find((note) => note.id === ids.older)?.version);
    });
  });

  // Breaks if an update said on a later day rewrites the import's own fact in place: the old value ("6 ounces", the start of a book) is gone, and a question about it
  // ("how much did I use before?", "how many days did it take?") has nothing to answer from (bench review Dec 4, finding 11).
  it("keeps the value an update on a later day replaced as dated history behind the new one, and corrects a fact of the same day in place", async () => {
    const body = bodyOf([
      line("2023-02-11", "I use 1 tablespoon of coffee for every 6 ounces of water."),
      line("2023-02-11", "I volunteered at the fundraising dinner in February.", { conversation: "b" }),
      line("2023-02-11", "It was the fundraising dinner on Valentine's Day.", { conversation: "c" }),
      line("2023-06-30", "My ratio is now 1 tablespoon of coffee for every 5 ounces of water."),
    ]);
    const reader: Reader = (asked) =>
      asked.messages.flatMap((message): Op[] => {
        const said = message.person_said;
        const coffee = asked.facts.find((fact) => fact.text.includes("ounces"));
        const dinner = asked.facts.find((fact) => fact.text.includes("dinner"));
        if (said.startsWith("I use")) {
          return [add(message.seq, "You use 1 tablespoon of coffee for every 6 ounces of water.", said)];
        }
        if (said.startsWith("I volunteered")) {
          return [add(message.seq, "You volunteered at the fundraising dinner in February.", said)];
        }
        const change = (id: number | undefined, text: string): Op[] =>
          id === undefined ? [] : [{ op: "update", id, seq: message.seq, text, about: [], sensitive: false, importance: 0.5, confidence: 0.9, quote: said }];
        return said.startsWith("It was")
          ? change(dinner?.id, "You volunteered at the fundraising dinner on Valentine's Day.")
          : change(coffee?.id, "You use 1 tablespoon of coffee for every 5 ounces of water.");
      });
    await withReplay(body, { read: reader, related: async (store) => (await notesOf(store)).map((note) => note.id) }, async (rig) => {
      await rig.drain();
      const notes = (await notesOf(rig.store)).filter((note) => note.by === "import");
      const six = notes.find((note) => note.text.includes("6 ounces"));
      const five = notes.find((note) => note.text.includes("5 ounces"));
      // The new value is current, dated by its own day; the old one is kept as it was, archived behind it with the day it ended.
      expect(five).toMatchObject({ day: "2023-06-30" });
      expect(five?.faded).toBeUndefined();
      expect(six).toMatchObject({ day: "2023-02-11", faded: true, replacedBy: five?.id, until: "2023-06-30" });
      // More of the same fact on its own day is a correction of its words, one note, as before.
      const dinners = notes.filter((note) => note.text.includes("dinner"));
      expect(dinners.map((note) => [note.text, note.faded])).toEqual([["You volunteered at the fundraising dinner on Valentine's Day.", undefined]]);
    });
  });

  it("only counts a fact said again: it moves no day, confidence or words of a fact the person said, wrote or pinned, nor of a later one, and never says it was said", async () => {
    const likes = ["oat milk", "green tea", "jazz", "chess", "hiking"];
    const body = bodyOf([line("2024-03-01", likes.map((each) => `I enjoy ${each}.`).join(" "))]);
    const ids: Record<string, number> = {};
    const before = async (notes: NoteStore): Promise<void> => {
      const base = { judged: true as const, confidence: 0.9, importance: 0.5, until: "2030-01-01" };
      ids.said = (await notes.add("You enjoy oat milk.", T0, { outside: false, by: "sylo", said: true, day: "2024-01-01", ...base })).id;
      ids.wrote = (await notes.add("You enjoy green tea.", T0, { outside: false, by: "you", ...base })).id;
      const pinned = await notes.add("You enjoy jazz.", T0, { by: "import", outside: true, day: "2024-01-01", ...base });
      await notes.edit(pinned.id, pinned.version, { importance: 0.9 }, T0, "you");
      ids.pinned = pinned.id;
      ids.later = (await notes.add("You enjoy chess.", T0, { by: "import", outside: true, day: "2025-01-01", ...base })).id;
      ids.older = (await notes.add("You enjoy hiking.", T0, { by: "import", outside: true, day: "2023-01-01", ...base })).id;
    };
    // Every one of them said again, each carrying a last day that would move the fact's own.
    const again: Reader = (asked) =>
      likes.map((each) => add(asked.messages[0]?.seq ?? 1, `You enjoy ${each}.`, `I enjoy ${each}.`, { until: "2024-02-01", confidence: 0.95 }));
    await withReplay(body, { read: again, before, related: async (store) => (await notesOf(store)).map((note) => note.id) }, async (rig) => {
      const first = await notesOf(rig.store);
      await rig.drain();
      const after = await notesOf(rig.store);
      for (const name of Object.keys(ids)) {
        const was = first.find((note) => note.id === ids[name]);
        const now = after.find((note) => note.id === ids[name]);
        expect(now?.text, name).toBe(was?.text);
        expect(now?.until, name).toBe("2030-01-01");
        expect(now?.confidence, name).toBe(was?.confidence);
        expect(now?.said, name).toBe(was?.said);
        expect(now?.importanceBy, name).toBe(was?.importanceBy);
      }
      // The control: the fact was counted as said again (it cites the message), so the harness does reach what it is allowed to.
      expect(after.find((note) => note.id === ids.older)?.sources?.length).toBeGreaterThan(0);
    });
  });

  it("G7: backs a guess again only where a change may reach it, and adds only its citation to another's guess: never a pinned guess, no promotion, no confidence, not said", async () => {
    const body = bodyOf([line("2024-03-01", "My landlord called. Also my chess club met.")]);
    const ids: Record<string, number> = {};
    const before = async (notes: NoteStore): Promise<void> => {
      const early = at("2023-01-01");
      const base = { by: "sylo" as const, outside: false, judged: true as const, confidence: 0.7, importance: 0.5 };
      const pinned = await notes.add("You probably rent your home.", early, base);
      await notes.edit(pinned.id, pinned.version, { importance: 0.9 }, early, "you");
      ids.pinned = pinned.id;
      ids.open = (await notes.add("You probably play chess.", early, base)).id;
    };
    const guess = (seq: number, text: string, quote: string): Op => add(seq, text, quote, { confidence: 0.7, inferred: true });
    const backs: Reader = (asked) => [
      guess(asked.messages[0]?.seq ?? 1, "You probably rent your home.", "My landlord called."),
      guess(asked.messages[0]?.seq ?? 1, "You probably play chess.", "my chess club met."),
    ];
    await withReplay(body, { read: backs, before, related: async (store) => (await notesOf(store)).map((note) => note.id) }, async (rig) => {
      const first = await notesOf(rig.store);
      await rig.drain();
      const after = await notesOf(rig.store);
      const pinned = after.find((note) => note.id === ids.pinned);
      expect(pinned?.version).toBe(first.find((note) => note.id === ids.pinned)?.version);
      expect(pinned?.confidence).toBe(0.7);
      // The control: the guess nothing protects was backed again: the import is cited on it, and that is all (its words and confidence are its writer's).
      const open = after.find((note) => note.id === ids.open);
      const was = first.find((note) => note.id === ids.open);
      expect(open?.sources?.length).toBeGreaterThan(was?.sources?.length ?? 0);
      expect(open?.sources?.at(-1)?.source).toBe(rig.source);
      expect(open?.confidence).toBe(0.7);
      expect(open?.text).toBe("You probably play chess.");
      expect(open?.said).toBeUndefined();
    });
  });

  /** An export X that says the person teaches chemistry in March, and an export Y, later, whose message corrects that fact in October. */
  const marchBody = bodyOf([line("2024-03-05", "I teach chemistry at Hollis Park.")]);
  const octoberBody = bodyOf([line("2024-10-01", "I stopped teaching chemistry in October.", { conversation: "b" })]);
  const Taught = "You taught chemistry at Hollis Park until October 2024.";
  const taught =
    (op: "update" | "supersede"): Reader =>
    (asked) =>
      asked.messages.flatMap((message): Op[] => {
        if (message.person_said.includes("I teach chemistry")) {
          return [add(message.seq, "You teach chemistry at Hollis Park.", "I teach chemistry at Hollis Park.")];
        }
        const kept = asked.facts.find((each) => each.text.includes("teach chemistry"));
        return kept === undefined
          ? []
          : [{ ...add(message.seq, Taught, "I stopped teaching chemistry in October.", { until: "2024-10-01" }), op, id: kept.id }];
      });
  const related = async (store: PlainStore): Promise<readonly number[]> => (await notesOf(store)).filter((note) => note.faded !== true).map((note) => note.id);

  describe.each(["update", "supersede"] as const)("an export that %ss a fact an earlier export wrote", (op) => {
    it(`G2, G4: keeps its own fact and archives the other \`changed\` as it was; forgetting it brings the fact back with its exact words, and nothing of its words stays`, async () => {
      await withReplay(marchBody, { read: taught(op), related }, async (rig) => {
        await rig.drain();
        const march = (await notesOf(rig.store)).find((note) => note.text === "You teach chemistry at Hollis Park.") as Note;
        const second = await rig.again(octoberBody);
        await rig.drain();
        // The end hands over no count of facts it changed in other imports: each step of the replay was told as it was made (`NotesDesk`), and settled them
        expect(rig.endings.at(-1)).not.toHaveProperty("changed");
        const all = await notesOf(rig.store);
        const mine = all.find((note) => note.text === Taught);
        expect(mine?.sources?.map((ref) => ref.source)).toEqual([second.source]);
        const theirs = all.find((note) => note.id === march.id);
        expect(theirs).toMatchObject({ faded: true, replacedBy: mine?.id, merged: "changed", text: march.text, day: "2024-03-05" });
        expect(theirs?.until).toBeUndefined();
        expect(theirs?.sources?.map((ref) => ref.source)).toEqual([rig.source]);
        await rig.store.sources.forgetFacts(second.source, T0 + 60 * MINUTE);
        const after = await notesOf(rig.store);
        expect(after.map((note) => note.id)).toEqual([march.id]);
        expect(after[0]).toMatchObject({ text: march.text, day: "2024-03-05", sources: march.sources });
        expect(after[0]?.faded).toBeUndefined();
        expect(after[0]?.until).toBeUndefined();
        expect(JSON.stringify(after)).not.toMatch(/October|taught|stopped/u);
      });
    });

    it(`G3: forgetting the earlier export removes its facts and keeps the later export's whole`, async () => {
      await withReplay(marchBody, { read: taught(op), related }, async (rig) => {
        await rig.drain();
        const second = await rig.again(octoberBody);
        await rig.drain();
        const mine = (await notesOf(rig.store)).find((note) => note.text === Taught) as Note;
        await rig.store.sources.forgetFacts(rig.source, T0 + 60 * MINUTE);
        const after = await notesOf(rig.store);
        expect(after).toEqual([mine]);
        expect(mine.sources?.map((ref) => ref.source)).toEqual([second.source]);
        expect(after.some((note) => note.text === "You teach chemistry at Hollis Park.")).toBe(false);
      });
    });
  });

  it("reads again the messages an answer that broke off did not cover, halves a batch it covered none of, and lets a batch of one go", async () => {
    const day = [
      line("2024-03-01", "I enjoy oat milk."),
      line("2024-03-01", "I enjoy green tea.", { at: at("2024-03-01", 11) }),
      line("2024-03-01", "I enjoy jazz.", { at: at("2024-03-01", 12) }),
    ];
    // The first answer broke off after the ops of messages 1 and 2: message 1 is covered, message 2 may be only partly there and is read again with message 3.
    const covered: Reader = (asked, call) => {
      const all = enjoys(asked, call) as Op[];
      return call === 1 ? { cut: all.filter((op) => (op.seq as number) <= 2) } : all;
    };
    await withReplay(bodyOf(day), { read: covered }, async (rig) => {
      await rig.drain();
      expect(rig.asked.map((each) => each.messages.map((message) => message.seq))).toEqual([
        [1, 2, 3],
        [2, 3],
      ]);
      const texts = (await notesOf(rig.store)).filter((note) => note.by === "import").map((note) => note.text);
      expect(texts.sort()).toEqual(["You enjoy green tea.", "You enjoy jazz.", "You enjoy oat milk."]);
    });
    // Broke off before any whole op: the next try takes half of the batch, then the rest, and nothing is skipped.
    const none: Reader = (asked, call) => (call === 1 ? { cut: [] } : (enjoys(asked, call) as Op[]));
    await withReplay(bodyOf(day), { read: none }, async (rig) => {
      await rig.drain();
      expect(rig.asked.map((each) => each.messages.map((message) => message.seq))).toEqual([[1, 2, 3], [1], [2, 3]]);
      expect((await notesOf(rig.store)).filter((note) => note.by === "import")).toHaveLength(3);
      expect(rig.cursor()).toBeUndefined();
    });
    // A batch of one that still breaks off is let go, counted as read, and the replay finishes (never stuck, never failed).
    await withReplay(bodyOf([day[0] as HistoryMessage]), { read: () => ({ cut: [] }) }, async (rig) => {
      await rig.drain();
      expect(rig.calls()).toBe(1);
      expect(rig.ended).toEqual([{ runId: "import-hist", kept: 0, failed: false, source: rig.source }]);
    });
  });

  it("writes a unit once when the object restarts between the call and its write, and moves the cursor once", async () => {
    const body = bodyOf([line("2024-03-01", "I enjoy oat milk."), line("2024-03-02", "I enjoy green tea.")]);
    await withReplay(body, { crashes: 1 }, async (rig) => {
      await rig.drain();
      const notes = (await notesOf(rig.store)).filter((note) => note.by === "import");
      expect(notes.map((note) => note.text).sort()).toEqual(["You enjoy green tea.", "You enjoy oat milk."]);
      // The first call's answer was lost with the restart and asked for again: three calls for two units, two facts, each citing its message once.
      expect(rig.calls()).toBe(3);
      for (const note of notes) {
        expect(note.sources).toHaveLength(1);
      }
      expect(rig.ended).toEqual([{ runId: "import-hist", kept: 2, failed: false, source: rig.source }]);
    });
  });

  it("keeps no word of the body outside the seal: not in the cursor, the source's progress, nor any log line", async () => {
    const body = bodyOf([line("2024-03-01", `I enjoy ${MARKER} soup.`), line("2024-03-02", `I enjoy ${MARKER} stew.`)]);
    await withReplay(body, {}, async (rig) => {
      let seen = "";
      await rig.drain(1);
      seen += JSON.stringify(rig.cursor() ?? {});
      seen += JSON.stringify((await rig.extraction()) ?? {});
      await rig.drain();
      seen += rig.logs.join("\n");
      seen += JSON.stringify([...rig.state.storage.kv.list()]);
      expect(seen).not.toContain(MARKER);
      // Nor in a row of any table outside the ones that hold sealed words (the notes and the kept bodies, whose columns the real store seals).
      const tables = rig.state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'")
        .toArray()
        .map((row) => String(row.name));
      const holding = tables.filter((name) => JSON.stringify(rig.state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray()).includes(MARKER));
      expect(holding.filter((name) => name !== "notes" && name !== "source_bodies")).toEqual([]);
      // The control: the facts it kept do hold the words, where they are sealed.
      expect((await notesOf(rig.store)).some((note) => note.text.includes(MARKER))).toBe(true);
    });
  });

  it("is stopped by its own allowance and not by a daily ceiling, and carries on when asked", async () => {
    const messages = Array.from({ length: 12 }, (_, each) => line(`2024-03-${String(each + 1).padStart(2, "0")}`, `I enjoy thing${each}.`));
    await withReplay(bodyOf(messages), { cost: 0.01, cap: { usd: 0.035, calls: 1000 }, runId: "import-hist-r7" }, async (rig) => {
      await rig.drain();
      // Four calls cost 0.04 USD, past the allowance of 0.035 USD and past nothing else.
      const stopped = rig.cursor();
      expect(stopped?.stopped).toBe("spend");
      expect(rig.replay.pending()).toBe(false);
      expect(rig.replay.reading(rig.source)).toBe(true);
      expect(rig.calls()).toBeLessThan(12);
      expect(rig.ended.at(-1)?.failed).toBe(false);
      // Carry on gives a fresh allowance and it goes on from the cursor.
      expect(rig.replay.resume("no-such-source")).toBe("gone");
      expect(rig.replay.resume(rig.source)).toBe("done");
      // The new run is the first one's id and the count of the resumes, whatever the first one's id ends in.
      expect(rig.cursor()?.runId).toBe("import-hist-r7r1");
      await rig.drain(100);
      expect(rig.cursor()?.stopped).not.toBe("spend");
      expect((await notesOf(rig.store)).filter((note) => note.by === "import")).toHaveLength(12);
      // A replay that is not stopped is not resumed.
      expect(rig.replay.resume(rig.source)).toBe("gone");
    });
  });

  it("ends done, with the status that says so and no Carry on, when the allowance runs out after the last message is read (E2, N4)", async () => {
    const messages = [line("2024-03-01", "I enjoy oat milk."), line("2024-03-02", "I enjoy green tea."), line("2024-03-03", "I enjoy rye bread.")];
    await withReplay(bodyOf(messages), { cost: 0.01, cap: { usd: 0.025, calls: 1000 } }, async (rig) => {
      await rig.drain(60);
      // The third call spent the allowance with every message read: nothing is left to carry on, so it is done and its cursor forgotten.
      expect(rig.cursor()).toBeUndefined();
      expect(rig.ended).toEqual([{ runId: "import-hist", kept: 3, failed: false, source: rig.source }]);
      expect(rig.endings.at(-1)?.extraction).toMatchObject({ state: "done", history: { read: 3, messages: 3 } });
      expect(rig.endings.at(-1)?.extraction.cut).toBeUndefined();
      const stored = await rig.stored();
      expect(stored?.extraction?.state).toBe("done");
      expect(stored?.status).toMatchObject({ phase: "brought", counts: { facts: 3, read: 3, messages: 3 } });
      expect(stored?.status).not.toHaveProperty("carryOn");
      expect(rig.replay.resume(rig.source)).toBe("gone");
    });
  });

  it("is stopped with Carry on only while messages are left to read, and the status counts how many (E2, N4)", async () => {
    const messages = Array.from({ length: 12 }, (_, each) => line(`2024-03-${String(each + 1).padStart(2, "0")}`, `I enjoy thing${each}.`));
    await withReplay(bodyOf(messages), { cost: 0.01, cap: { usd: 0.035, calls: 1000 } }, async (rig) => {
      await rig.drain();
      const stored = await rig.stored();
      expect(stored?.extraction).toMatchObject({ state: "stopped", cut: "spend" });
      expect(stored?.status).toMatchObject({ phase: "stopped", carryOn: true, title: "Imported part of it" });
      const counts = stored?.status?.counts;
      expect((counts?.fresh ?? 0) - ((counts?.read ?? 0) - (counts?.known ?? 0))).toBeGreaterThan(0);
      // Carry on keeps the reading's first begin, and a done end then names the end of the span after it
      const began = stored?.status?.reading?.began;
      expect(began).toBe(T0);
      expect(stored?.status?.reading?.ended).toBeGreaterThanOrEqual(T0);
      rig.clock.now += 60 * MINUTE;
      expect(rig.replay.resume(rig.source)).toBe("done");
      await rig.drain(100);
      const done = await rig.stored();
      expect(done?.status).toMatchObject({ phase: "brought", reading: { began: T0 } });
      expect(done?.status?.reading?.ended).toBeGreaterThan(T0 + 30 * MINUTE);
      expect(done?.status).not.toHaveProperty("carryOn");
    });
  });

  it("hands the whole end to be owed and amends nothing itself, so a progress amend that fails on the keys going loses nothing (E5)", async () => {
    const messages = [line("2024-03-01", "I enjoy oat milk."), line("2024-03-02", "I enjoy green tea.")];
    await withReplay(bodyOf(messages), {}, async (rig) => {
      rig.locked.on = true;
      await rig.drain(60);
      // The progress amends all failed; the end was still handed over, with the reading as it ended (numbers only), to be written when the keys are back.
      expect(rig.ended).toEqual([{ runId: "import-hist", kept: 2, failed: false, source: rig.source }]);
      expect(rig.endings).toHaveLength(1);
      expect(rig.endings[0]?.extraction).toMatchObject({ state: "done", facts: 2, history: { read: 2, messages: 2 } });
      expect(rig.endings[0]?.began).toBe(T0);
    });
  });

  it("makes more calls than the pasted import's day allows", async () => {
    const messages = Array.from({ length: 70 }, (_, each) =>
      line(`2024-03-${String((each % 28) + 1).padStart(2, "0")}`, `I enjoy thing${each}.`, { conversation: `c${each}` }),
    );
    await withReplay(bodyOf(messages), { cost: 0.05, cap: { usd: 100, calls: 100_000 } }, async (rig) => {
      await rig.drain(200);
      // 70 calls at 0.05 USD: past the pasted import's day (200 calls, 1 USD, 1.50 USD a day).
      expect(rig.calls()).toBeGreaterThanOrEqual(70);
      expect(rig.calls() * 0.05).toBeGreaterThan(MEMORY_SPEND.import.perDayUsd);
      // The replay keeps no day ledger of the import reading's.
      expect(rig.state.storage.kv.get("imports.day")).toBeUndefined();
      expect(rig.ended).toHaveLength(1);
    });
  });

  it("pauses when the week's Sparks are used up and goes on when they renew", async () => {
    const body = bodyOf([line("2024-03-01", "I enjoy oat milk."), line("2024-03-02", "I enjoy green tea.")]);
    await withReplay(body, {}, async (rig) => {
      rig.week.out = true;
      await rig.drain(2);
      expect(rig.calls()).toBe(0);
      expect(rig.cursor()?.paused).toBe("sparks");
      expect(rig.ended).toEqual([]);
      rig.week.out = false;
      await rig.drain();
      expect(rig.cursor()).toBeUndefined();
      expect(rig.ended).toEqual([{ runId: "import-hist", kept: 2, failed: false, source: rig.source }]);
    });
  });

  it("waits through a provider that answers nothing and never ends failed on that alone", async () => {
    const body = bodyOf([line("2024-03-01", "I enjoy oat milk.")]);
    await withReplay(body, { silent: 8 }, async (rig) => {
      await rig.drain(70);
      expect(rig.ended.some((each) => each.failed)).toBe(false);
      expect(rig.cursor()?.read).toBe(0);
      expect(rig.cursor()?.paused).toBe("provider");
      // The provider comes back and it carries on where it was.
      await rig.drain(200);
      expect(rig.ended).toEqual([{ runId: "import-hist", kept: 1, failed: false, source: rig.source }]);
    });
  });

  it("tidies and writes the pages on the import's allowance after the last day, then is done", async () => {
    const body = bodyOf([line("2024-03-01", "I enjoy oat milk.")]);
    const order: string[] = [];
    const merge: NonNullable<ReplayMoney["merge"]> = async (limits) => {
      order.push(`merge ${limits.usd > 0 && limits.calls > 0}`);
      return {
        calls: 1,
        costUsd: 0,
        same: 0,
        newer: 0,
        into: 0,
        folded: 0,
        verified: 0,
        rejected: 0,
        dropped: {},
        refused: 0,
        unreadable: 0,
        changed: 0,
        again: 0,
      } as never;
    };
    let polled = 0;
    const rebuild: NonNullable<ReplayMoney["rebuild"]> = async (limits) => {
      order.push(`pages ${limits.id.length > 0}`);
      polled += 1;
      return polled === 1 ? { started: true, pages: 4 } : { started: false, why: "idle", progress: { done: 4, total: 4, finished: true } };
    };
    await withReplay(body, { merge, rebuild }, async (rig) => {
      await rig.drain();
      expect(order).toEqual(["merge true", "pages true", "pages true"]);
      expect(rig.ended).toEqual([{ runId: "import-hist", kept: 1, failed: false, source: rig.source }]);
      expect(rig.cursor()).toBeUndefined();
    });
  });

  it("says its run is its own while it tidies and writes pages, so the merge and the page pass are not held back by it, and not while it reads", async () => {
    const body = bodyOf([line("2024-03-01", "I enjoy oat milk.")]);
    const seen: boolean[] = [];
    let replay: Rig["replay"] | undefined;
    const merge: NonNullable<ReplayMoney["merge"]> = async () => {
      seen.push(replay?.finishing("import-hist") === true);
      return {
        calls: 1,
        costUsd: 0,
        same: 0,
        newer: 0,
        into: 0,
        folded: 0,
        verified: 0,
        rejected: 0,
        dropped: {},
        refused: 0,
        unreadable: 0,
        changed: 0,
        again: 0,
      } as never;
    };
    let polled = 0;
    const rebuild: NonNullable<ReplayMoney["rebuild"]> = async () => {
      seen.push(replay?.finishing("import-hist") === true);
      polled += 1;
      return polled === 1 ? { started: true, pages: 1 } : { started: false, why: "idle", progress: { done: 1, total: 1, finished: true } };
    };
    await withReplay(body, { merge, rebuild }, async (rig) => {
      replay = rig.replay;
      expect(rig.replay.finishing("import-hist")).toBe(false);
      await rig.drain();
      expect(seen).toEqual([true, true, true]);
      expect(rig.replay.finishing("import-hist")).toBe(false);
      expect(rig.replay.finishing("another-run")).toBe(false);
    });
  });

  it("counts its days in the zone it began in, though the person's zone moves on", async () => {
    // 03:00 UTC on 1 March is still 29 February in Los Angeles and already 1 March in Tokyo.
    const body = bodyOf([{ conversation: "a", at: Date.parse("2024-03-01T03:00:00Z"), t: "I enjoy oat milk." }]);
    const zone = { value: "America/Los_Angeles" as string | undefined };
    await withReplay(body, { zone }, async (rig) => {
      expect(rig.cursor()?.zone).toBe("America/Los_Angeles");
      zone.value = "Asia/Tokyo";
      // As after a restart: the index is made again, in the zone the cursor holds.
      const fresh = rig.restart();
      for (let each = 0; each < 40 && fresh.pending(); each += 1) {
        await fresh.alarm(rig.clock.now + 15 * MINUTE);
        rig.clock.now += MINUTE;
      }
      const made = (await notesOf(rig.store)).filter((note) => note.by === "import");
      expect(made.map((note) => note.day)).toEqual(["2024-02-29"]);
    });
  });

  it("turns away a body with too many days in the person's zone before anything is kept, and one with days is counted once", async () => {
    await withReplay(bodyOf([line("2024-03-01", "I enjoy oat milk.")]), {}, async (rig) => {
      const days = Array.from({ length: 40_000 }, (_, each) => ({ c: 0, at: each * 86_400_000 + 3_600_000, t: "I enjoy tea." }));
      expect(await rig.replay.prepare(days)).toBeUndefined();
      const few = days.slice(0, 3);
      expect((await rig.replay.prepare(few))?.index.days).toHaveLength(3);
      expect(await rig.replay.prepare(few)).toBe(await rig.replay.prepare(few));
    });
  });

  it("takes the pages' progress only from the rebuild it started, not from another going", async () => {
    const body = bodyOf([line("2024-03-01", "I enjoy oat milk.")]);
    const seen: unknown[] = [];
    let rigCursor: (() => Record<string, unknown> | undefined) | undefined;
    let polled = 0;
    // The person's own rebuild is going when the replay first asks: its progress is not this import's.
    const script: RebuildAnswer[] = [
      { started: false, why: "running", progress: { done: 9, total: 9, finished: false } },
      { started: true, pages: 4 },
      { started: false, why: "running", progress: { done: 2, total: 4, finished: false } },
      { started: false, why: "idle", progress: { done: 4, total: 4, finished: true } },
    ];
    const rebuild: NonNullable<ReplayMoney["rebuild"]> = async () => {
      polled += 1;
      seen.push(rigCursor?.()?.pages);
      return script[Math.min(polled, script.length) - 1] as RebuildAnswer;
    };
    await withReplay(body, { rebuild }, async (rig) => {
      rigCursor = rig.cursor;
      await rig.drain(60);
      expect(seen[0]).toBeUndefined();
      expect(seen[1]).toBeUndefined();
      expect(seen[2]).toMatchObject({ of: 4 });
      expect(seen.some((each) => (each as { of?: number } | undefined)?.of === 9)).toBe(false);
      expect(polled).toBe(4);
    });
  });

  it("is stopped by the person deleting the words, what it kept staying kept", async () => {
    const body = bodyOf([line("2024-03-01", "I enjoy oat milk."), line("2024-03-02", "I enjoy green tea.")]);
    await withReplay(body, { pauseAfter: 1 }, async (rig) => {
      await rig.drain(3);
      expect(rig.cursor()?.paused).toBe("sparks");
      await rig.replay.deleted(rig.source);
      expect((await notesOf(rig.store)).filter((note) => note.by === "import")).toHaveLength(1);
      expect(rig.cursor()).toBeUndefined();
      expect(rig.replay.pending()).toBe(false);
      expect(rig.runs.stopped).toEqual(["import-hist"]);
    });
  });

  describe("the read ledger: a message already read is never sent to the model again", () => {
    /** One message a day, `I enjoy item<n>.`, for the numbers given. */
    const items = (numbers: readonly number[]): HistoryMessage[] =>
      numbers.map((number) => line(new Date(Date.UTC(2024, 2, 1 + number)).toISOString().slice(0, 10), `I enjoy item${number}.`));
    const range = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, each) => from + each);
    const asking = (rig: Rig, after: number): string[] => rig.asked.slice(after).flatMap((each) => each.messages.map((message) => message.person_said));
    const counted = (): { merges: number; pages: number; merge: NonNullable<ReplayMoney["merge"]>; rebuild: NonNullable<ReplayMoney["rebuild"]> } => {
      const counts = {
        merges: 0,
        pages: 0,
        merge: (async () => {
          counts.merges += 1;
          return { calls: 1, costUsd: 0, again: 0 } as never;
        }) as NonNullable<ReplayMoney["merge"]>,
        rebuild: (async () => {
          counts.pages += 1;
          return { started: false, why: "idle", progress: { done: 0, total: 0, finished: true } };
        }) as NonNullable<ReplayMoney["rebuild"]>,
      };
      return counts;
    };

    it("G1: the same export again makes no model call, ends done with every message known, writes nothing and tidies nothing", async () => {
      const body = bodyOf(items(range(0, 20)));
      const money = counted();
      await withReplay(body, { merge: money.merge, rebuild: money.rebuild }, async (rig) => {
        await rig.drain();
        const [calls, merges, pages] = [rig.calls(), money.merges, money.pages];
        expect(calls).toBeGreaterThan(0);
        expect(merges).toBe(1);
        const second = await rig.again(body);
        // Begun: every line is read already, the earliest import's time said, and the cursor waits at the end.
        expect(second.extraction).toMatchObject({ state: "reading", facts: 0, same: 0, history: { messages: 20, read: 20, known: 20, knownAt: T0 } });
        expect(rig.cursor()).toMatchObject({ line: 20, read: 20, known: 20 });
        await rig.drain();
        expect(rig.calls()).toBe(calls);
        expect([money.merges, money.pages]).toEqual([merges, pages]);
        expect(await rig.extraction(second.source)).toMatchObject({
          state: "done",
          facts: 0,
          same: 0,
          history: { phase: "done", messages: 20, read: 20, known: 20, knownAt: T0 },
        });
        expect(rig.ended.at(-1)).toEqual({ runId: "import-hist-2", kept: 0, failed: false, source: second.source });
        expect(rig.runs.ended).toContain("import-hist-2");
        expect(rig.cursor()).toBeUndefined();
        expect((await notesOf(rig.store)).filter((note) => note.by === "import")).toHaveLength(20);
        expect(rig.logs.filter((entry) => entry.startsWith('["import.ended"')).at(-1)).toContain('"known":20');
      });
    });

    it("G2: an export that overlaps an earlier one sends exactly its new messages, once each, and says how many it knew", async () => {
      const first = bodyOf(items(range(0, 20)));
      const second = bodyOf(items([...range(5, 20), ...range(20, 27)]));
      await withReplay(first, {}, async (rig) => {
        await rig.drain();
        const [calls, asked] = [rig.calls(), rig.asked.length];
        const next = await rig.again(second);
        expect(next.extraction).toMatchObject({ history: { messages: 22, read: 15, known: 15, knownAt: T0 } });
        expect(rig.store.sources.read.ranges(next.source)).toEqual([{ start: 0, count: 15 }]);
        // The allowance is made for the seven new lines.
        expect(rig.cursor()?.capUsd).toBe(2 * historyEstimate(7).usd);
        await rig.drain();
        expect(rig.calls() - calls).toBe(7);
        expect(asking(rig, asked).sort()).toEqual(
          range(20, 27)
            .map((number) => `I enjoy item${number}.`)
            .sort(),
        );
        expect(await rig.extraction(next.source)).toMatchObject({ state: "done", facts: 7, history: { messages: 22, read: 22, known: 15 } });
      });
    });

    it("G9: a repeat records which import each known message rested on, so forgetting that import says how many of them are gone", async () => {
      const first = bodyOf(items(range(0, 20)));
      const second = bodyOf(items([...range(5, 20), ...range(20, 27)]));
      await withReplay(first, {}, async (rig) => {
        await rig.drain();
        const next = await rig.again(second);
        await rig.drain();
        expect(await rig.extraction(next.source)).toMatchObject({ state: "done", history: { known: 15 } });
        expect((await rig.extraction(next.source))?.history).not.toHaveProperty("knownGone");
        // the first import is forgotten: the second's 15 known messages rested on it, and it is the second that moved
        const forgot = await rig.store.sources.forgetFacts(rig.source, T0 + 1);
        expect(forgot).toMatchObject({ outcome: "done", moved: [next.source] });
        expect(await rig.extraction(next.source)).toMatchObject({ state: "done", history: { known: 15, knownGone: 15 } });
      });
    });

    it("G2 (shared day): a day that holds both lines already read and new ones sends only the new ones, in the same unit", async () => {
      const placed = (day: number, numbers: readonly number[], over: Partial<HistoryMessage> = {}): HistoryMessage[] =>
        numbers.map((number, each) => line(`2024-03-0${day}`, `I enjoy item${number}.`, { at: at(`2024-03-0${day}`, 10, each), ...over }));
      const first = bodyOf([...placed(1, [0, 1, 2, 3]), ...placed(2, [4, 5, 6, 7]), ...placed(3, [8, 9, 10, 11])]);
      const second = bodyOf([
        ...placed(2, [4, 5, 6, 7]),
        ...placed(2, [100], { at: at("2024-03-02", 11) }),
        ...placed(3, [8, 9, 10, 11]),
        ...placed(3, [101, 102], { at: at("2024-03-03", 12) }),
      ]);
      await withReplay(first, {}, async (rig) => {
        await rig.drain();
        const [calls, asked] = [rig.calls(), rig.asked.length];
        const next = await rig.again(second);
        expect(next.extraction).toMatchObject({ history: { messages: 11, known: 8 } });
        await rig.drain();
        // Two units have new lines; each is one call holding only the new lines.
        expect(rig.calls() - calls).toBe(2);
        expect(rig.asked.slice(asked).map((each) => each.messages.map((message) => message.person_said))).toEqual([
          ["I enjoy item100."],
          ["I enjoy item101.", "I enjoy item102."],
        ]);
        expect(await rig.extraction(next.source)).toMatchObject({ state: "done", facts: 3, history: { known: 8, read: 11 } });
      });
    });

    it("G3: a forgotten import is read again; deleting an import's words keeps what it read read", async () => {
      const body = bodyOf(items(range(0, 12)));
      await withReplay(body, {}, async (rig) => {
        await rig.drain();
        const calls = rig.calls();
        expect((await rig.store.sources.forgetFacts(rig.source, T0 + 1)).outcome).toBe("done");
        // Nothing of it is left behind, hidden or not.
        expect(rig.state.storage.sql.exec("SELECT count(*) AS n FROM import_read WHERE source = ?", rig.source).one().n).toBe(0);
        expect(rig.state.storage.sql.exec("SELECT count(*) AS n FROM import_known").one().n).toBe(0);
        const again = await rig.again(body);
        expect((again.extraction.history as { known?: number }).known).toBeUndefined();
        await rig.drain();
        expect(rig.calls() - calls).toBe(calls);
        expect(await rig.extraction(again.source)).toMatchObject({ state: "done", facts: 12 });
      });
      await withReplay(body, {}, async (rig) => {
        await rig.drain();
        const calls = rig.calls();
        expect((await rig.store.sources.deleteWords(rig.source, T0 + 1)).outcome).toBe("done");
        const again = await rig.again(body);
        expect(again.extraction).toMatchObject({ history: { read: 12, known: 12 } });
        await rig.drain();
        expect(rig.calls()).toBe(calls);
      });
    });

    it("names the day it is reading, never a day an earlier import read: an export whose first months are known says its first new day (Reading March, when the new messages were all October)", async () => {
      const first = bodyOf(items(range(0, 20)));
      const second = bodyOf(items([...range(0, 15), ...range(20, 23)]));
      await withReplay(first, {}, async (rig) => {
        await rig.drain();
        const calls = rig.calls();
        const next = await rig.again(second);
        // 2024-03-01 to 2024-03-15 are known; the first new message is item 20, on 2024-03-21.
        expect(next.extraction).toMatchObject({ history: { from: "2024-03-01", to: "2024-03-23", day: "2024-03-21", known: 15 } });
        await rig.drain();
        expect(rig.calls() - calls).toBe(3);
        expect(await rig.extraction(next.source)).toMatchObject({ state: "done", history: { known: 15 } });
      });
    });

    it("G5: an index made again after an eviction skips the same lines, whatever happened to the source they were read from, and adds no second row", async () => {
      // The new lines are the earlier days and the known ones come after the pause, so an index made again that forgot them would send them.
      const first = bodyOf(items(range(7, 27)));
      const second = bodyOf(items([...range(0, 7), ...range(7, 22)]));
      const options: Options = {};
      await withReplay(first, options, async (rig) => {
        await rig.drain();
        const [calls, asked] = [rig.calls(), rig.asked.length];
        const next = await rig.again(second);
        expect(rig.store.sources.read.ranges(next.source)).toEqual([{ start: 7, count: 15 }]);
        // The week runs out after the third new message.
        options.pauseAfter = calls + 3;
        await rig.drain(10);
        expect(rig.cursor()?.paused).toBe("sparks");
        expect(rig.calls() - calls).toBe(3);
        // The first import is forgotten meanwhile, and the object restarts: the second finds its skipped lines in its own ranges.
        expect((await rig.store.sources.forgetFacts(rig.source, T0 + 2)).outcome).toBe("done");
        rig.week.out = false;
        options.pauseAfter = undefined;
        await rig.drain(10, rig.restart());
        expect(rig.calls() - calls).toBe(7);
        expect(asking(rig, asked).sort()).toEqual(
          range(0, 7)
            .map((number) => `I enjoy item${number}.`)
            .sort(),
        );
        expect(rig.store.sources.read.ranges(next.source)).toEqual([{ start: 7, count: 15 }]);
        const rows = rig.state.storage.sql.exec("SELECT seq FROM import_read WHERE source = ? ORDER BY seq", next.source).toArray();
        expect(rows).toHaveLength(7);
        expect(new Set(rows.map((row) => row.seq)).size).toBe(7);
        expect(await rig.extraction(next.source)).toMatchObject({ state: "done", facts: 7, history: { known: 15 } });
      });
    });

    it("skips the merge and the pages when the reading wrote nothing, though it read new lines", async () => {
      const money = counted();
      await withReplay(bodyOf(items(range(0, 3))), { read: () => [], merge: money.merge, rebuild: money.rebuild }, async (rig) => {
        await rig.drain();
        expect([money.merges, money.pages]).toEqual([0, 0]);
        expect(await rig.extraction()).toMatchObject({ state: "done", facts: 0, same: 0, history: { phase: "done", messages: 3, read: 3 } });
        expect(rig.ended).toEqual([{ runId: "import-hist", kept: 0, failed: false, source: rig.source }]);
        expect(rig.cursor()).toBeUndefined();
      });
    });
  });
});

describe("what the other assistant told the person (told notes, lab)", () => {
  const rome = [
    line("2023-05-21", "Where should I eat in Rome? I enjoy pasta.", { a: "For a romantic dinner, try Roscioli near Campo de' Fiori. Book ahead." }),
    line("2023-05-22", "I enjoy chess.", { a: "Chess is a great hobby." }),
  ];
  const suggests = (replies: readonly { readonly n: number; readonly reply: string }[]): unknown[] =>
    replies.flatMap((reply) =>
      reply.reply.includes("Roscioli")
        ? [{ n: reply.n, kind: "suggested", text: "Suggested Roscioli near Campo de' Fiori for dinner in Rome", quote: "try Roscioli near Campo de' Fiori" }]
        : [],
    );

  it("keeps a told note from an answer, outside, dated by the message it answers and cited to the import, and never among the person's facts", async () => {
    // Break: the told pass not run on an import's answers, or its notes listed as facts about the person (Mepedia, recall, merges read the default list).
    await withReplay(bodyOf(rome), { lab: true, told: suggests }, async (rig) => {
      await rig.drain();
      expect((await notesOf(rig.store)).map((note) => note.text).sort()).toEqual(["You enjoy chess.", "You enjoy pasta."]);
      const told = (await rig.store.notes.list({ limit: 50, withTold: true })).filter((note) => note.told !== undefined);
      expect(told).toEqual([
        expect.objectContaining({
          text: "Suggested Roscioli near Campo de' Fiori for dinner in Rome",
          told: "suggested",
          outside: true,
          by: "import",
          from: "chatgpt",
          day: "2023-05-21",
          sources: [{ source: rig.source, quote: "try Roscioli near Campo de' Fiori" }],
        }),
      ]);
      expect(rig.toldCalls()).toBeGreaterThan(0);
      // The import's count of facts (rule 359) is the person's two: a told note is no fact.
      expect((await rig.store.sources.facts([rig.source])).get(rig.source)).toBe(2);
      // Forgetting the import with the count a device was shown (its two facts) is done at once, and takes the told note with it.
      // Break: the forget's plan counting the told note, so a device's count never matches and the forget answers "changed" forever.
      // And its answer counts the two facts forgotten, not the told note ("Forgot 2 facts").
      expect(await rig.store.sources.forgetFacts(rig.source, rig.clock.now, 2)).toMatchObject({
        outcome: "done",
        removed: [expect.any(Number), expect.any(Number), expect.any(Number)],
        told: 1,
      });
      expect((await rig.store.notes.list({ limit: 50, withTold: true })).some((note) => note.told !== undefined)).toBe(false);
    });
  });

  it("keeps the same told note once when the same answer is read again", async () => {
    const twice = [...rome, line("2023-05-23", "Where in Rome again?", { a: "As before, try Roscioli near Campo de' Fiori." })];
    await withReplay(bodyOf(twice), { lab: true, told: suggests }, async (rig) => {
      await rig.drain();
      const told = (await rig.store.notes.list({ limit: 50, withTold: true })).filter((note) => note.told !== undefined);
      expect(told.map((note) => note.text)).toEqual(["Suggested Roscioli near Campo de' Fiori for dinner in Rome"]);
    });
  });

  it("makes no told call and keeps no told note outside lab, whatever the body carries", async () => {
    // Break: the default mode spending on a pass that is lab's alone.
    await withReplay(bodyOf(rome), { told: suggests }, async (rig) => {
      await rig.drain();
      expect(rig.toldCalls()).toBe(0);
      expect((await rig.store.notes.list({ limit: 50, withTold: true })).some((note) => note.told !== undefined)).toBe(false);
    });
  });
});

// Lab: a deep import's replay reads in batches, which never carried lab's claim line, so an imported taste was kept with no kind and no
// standing path ever found it. In lab the request carries the claim line and the trait kinds, and a preference fact keeps its trait; the default mode's request is as it was.
describe("a deep import's replay and the person's tastes", () => {
  const body = () => bodyOf([line("2024-03-01", "I wind down by 9:30 every night, no screens after.")]);
  const winds: Reader = (asked) =>
    asked.messages.map((message) =>
      add(message.seq, "You wind down by 9:30 every night.", "I wind down by 9:30 every night", {
        claim: "preference",
        trait: { kind: "constraint", domain: "Home" },
      }),
    );

  // Break: `#plan` builds the batch request with no lab typing, and the writer drops the trait.
  it("in lab: the request carries the claim line and the trait kinds, and the fact is kept with its trait and claim", async () => {
    await withReplay(body(), { read: winds, standingTastes: true }, async (rig) => {
      await rig.drain();
      expect(rig.systems.length).toBeGreaterThan(0);
      expect(rig.systems[0]).toContain(PREFERENCE_CLAIM_LINE);
      expect(rig.systems[0]).toContain('"constraint"');
      const kept = (await notesOf(rig.store)).filter((note) => note.by === "import");
      expect(kept.map((note) => [note.text, note.claim, (note as { trait?: unknown }).trait])).toEqual([
        ["You wind down by 9:30 every night.", "preference", { kind: "constraint", domain: "Home" }],
      ]);
    });
  });

  // A guard, as on dev: the default mode's request and what it keeps are unchanged.
  it("in the default mode: no claim line in the request, and the fact kept as before, with no trait", async () => {
    const plain: Reader = (asked) => asked.messages.map((message) => add(message.seq, "You wind down by 9:30 every night.", "I wind down by 9:30 every night"));
    await withReplay(body(), { read: plain }, async (rig) => {
      await rig.drain();
      expect(rig.systems[0]).not.toContain(PREFERENCE_CLAIM_LINE);
      expect(rig.systems[0]).not.toContain('"constraint"');
      const kept = (await notesOf(rig.store)).filter((note) => note.by === "import");
      expect(kept.map((note) => note.text)).toEqual(["You wind down by 9:30 every night."]);
      expect((kept[0] as { trait?: unknown } | undefined)?.trait).toBeUndefined();
    });
  });
});
