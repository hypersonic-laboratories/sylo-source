// The nightly dreaming pass, in workerd with in-memory fakes for the stores: the recent facts are read once a day for what recurs, proposals become cards that
// file nothing until kept, and the account's day alone bounds what the pass spends. The nightly merge (`merge`) is run against a real plaintext store, since
// what it must never do is decided where a plan is committed.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { DREAM_MAX_OPEN, DREAM_PATTERN_INSTRUCTION, type DreamProposal } from "@sylo/loop/dreaming";
import { MERGE_INSTRUCTION, VERIFY_INSTRUCTION } from "@sylo/loop/fact-merge";
import type { KeptReceipt, ReceiptStore } from "@sylo/loop/receipt-store";
import { MERGE_AGAIN_KEY, type Note, type NoteChange, type NoteStore, type NoteSubject } from "@sylo/loop/store";
import { MEMORY_SOURCE, type WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { type DreamCard, type DreamHost, DreamingDesk, type MergeLimits } from "./dreaming-desk.ts";
import type { PersonGuard } from "./model/spend.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import { ReceiptDesk } from "./receipts.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

const NOW = Date.UTC(2026, 10, 4, 4);
const DAY = 24 * 60 * 60_000;
/** What a model built on the account's guard answers once the account's day is used up: no text, nothing spent, the call never left. */
const DAY_SPENT: LabelAnswer = { costUsd: 0, failure: { code: "day_limit" } };

function fact(id: number, text: string, over: Partial<Note> = {}): Note {
  return { id, at: NOW - id * 60_000, by: "sylo", text, version: 1, ...over };
}

interface Rig {
  readonly desk: DreamingDesk;
  readonly notes: Note[];
  readonly cards: DreamCard[];
  readonly told: DreamCard[];
  readonly logs: string[];
  readonly calls: { patterns: number };
  /** The user message of each pattern look. */
  readonly looks: string[];
  clock: { at: number };
  busy: { now: boolean };
  /** The account's day is used up: the guard refuses every call. */
  refusing: { now: boolean };
  readonly kv: Map<string, unknown>;
}

function rig(
  notes: Note[],
  answers: { patterns?: string | undefined },
  options: { person?: string; leaveOut?: string[]; remember?: boolean; cost?: number; cards?: DreamHost["cards"] } = {},
): Rig {
  const kv = new Map<string, unknown>();
  const cards: DreamCard[] = [];
  const told: DreamCard[] = [];
  const logs: string[] = [];
  const calls = { patterns: 0 };
  const looks: string[] = [];
  const clock = { at: NOW };
  const busy = { now: false };
  const refusing: { now: boolean } = { now: false };
  const store: Pick<NoteStore, "list" | "edit" | "add" | "merge"> = {
    merge: async () => ({ outcome: "changed" }),
    list: async () => [...notes].sort((a, b) => b.id - a.id),
    edit: async (id: number, version: number, change: NoteChange) => {
      const at = notes.findIndex((each) => each.id === id);
      const held = notes[at];
      if (held === undefined || held.version !== version) {
        return { outcome: "changed" } as never;
      }
      notes[at] = { ...held, ...change, version: version + 1 } as Note;
      return { outcome: "done", note: notes[at] } as never;
    },
    add: async (text: string, _at: number, origin) => {
      const note = fact(Math.max(0, ...notes.map((each) => each.id)) + 1, text, {
        ...(origin.about === undefined ? {} : { about: origin.about }),
        ...(origin.source === undefined ? {} : { source: origin.source }),
        ...(origin.outside === true ? { outside: true as const } : {}),
      });
      notes.push(note);
      return note;
    },
  };
  const model: LabelModel = async ({ system, user }) => {
    expect(system).toBe(DREAM_PATTERN_INSTRUCTION);
    if (refusing.now) {
      return DAY_SPENT;
    }
    calls.patterns += 1;
    looks.push(user);
    return { text: answers.patterns ?? "", costUsd: options.cost ?? 0.002 };
  };
  const host: DreamHost = {
    log: (event, fields) => void logs.push(JSON.stringify({ event, ...fields })),
    storage: { kv: { get: (key: string) => kv.get(key) as never, put: (key: string, value: unknown) => void kv.set(key, value) } } as never,
    now: () => clock.at,
    model: () => model,
    names: () => ({ person: options.person ?? "Mira" }),
    notes: store,
    addNote: (...args) => store.add(...args),
    source: MEMORY_SOURCE,
    pages: { list: async () => [] },
    keeping: async () =>
      options.leaveOut === undefined && options.remember !== false
        ? { state: "default" }
        : { state: "set", keeping: { remember: options.remember !== false, leaveOut: options.leaveOut ?? [] } as never },
    serialize: (task) => task(),
    similar: () => [],
    cards: options.cards ?? {
      list: async () => {
        const newest = new Map<string, DreamCard>();
        for (const card of cards) {
          newest.set(card.proposal.id, card);
        }
        return [...newest.values()];
      },
      put: async (card) => void cards.push(card),
    },
    tell: (card) => void told.push(card),
    busy: () => busy.now,
    failed: (error) => {
      throw error;
    },
  };
  return { desk: new DreamingDesk(host), notes, cards, told, logs, calls, looks, clock, busy, refusing, kv };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The nightly merge, against a real plaintext store

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const ANA: NoteSubject = { name: "Ana Lima", kind: "person" };

interface MergeRig {
  readonly desk: DreamingDesk;
  readonly store: PlainStore;
  readonly storage: DurableObjectStorage;
  /** The user message of each merge call. */
  readonly prompts: string[];
  /** The user message of each check call (the second model's). */
  readonly checks: string[];
  readonly logs: string[];
  readonly changed: { count: number };
  readonly clock: { at: number };
  readonly busy: { now: boolean };
  /** Makes the next `notes.merge` throw as a sealed store does when its keys went. */
  readonly locked: { next: boolean };
  /** The account's day is used up after `after` more calls of either model: the guard refuses every call past them. */
  readonly account: { after: number };
  /** A fact of the subject Ana Lima (or `about`), resting on a source of its own. */
  fact(text: string, over?: { day?: string; said?: true; sensitive?: true; about?: NoteSubject[]; outside?: boolean }): Promise<Note>;
}

/** The ref a merge request gives the fact whose words hold `snippet`. */
function refOf(user: string, snippet: string): string {
  const line = user.split("\n").find((each) => each.includes(snippet));
  const ref = line === undefined ? undefined : (JSON.parse(line) as { r?: string }).r;
  if (ref === undefined) {
    throw new Error(`no fact holding ${snippet}`);
  }
  return ref;
}

/** The ops of a check request, by number and kind. */
function opsOfCheck(user: string): { i: number; how: string; text?: string }[] {
  return user
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as { i: number; how: string; text?: string });
}

/** A check that accepts every op it is shown. */
const accepting = (user: string): string => JSON.stringify({ ops: opsOfCheck(user).map((op) => ({ i: op.i, ok: true, why: "fine" })) });

/** A check that accepts the ops `accept` says yes to and rejects the rest. */
const accepts =
  (accept: (op: { i: number; how: string; text?: string }) => boolean) =>
  (user: string): string =>
    JSON.stringify({ ops: opsOfCheck(user).map((op) => ({ i: op.i, ok: accept(op), why: "judged" })) });

async function withMerge(
  answer: (user: string, call: number) => string | Promise<string>,
  use: (r: MergeRig) => Promise<void>,
  options: {
    leaveOut?: string[];
    cost?: number;
    near?: DreamHost["similar"];
    remember?: boolean;
    /** The check model's answer to a call; by default it accepts every op. */
    verify?: (user: string, call: number) => string | Promise<string>;
    /** No check model at all. */
    noCheck?: boolean;
  } = {},
): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`merge-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const prompts: string[] = [];
    const checks: string[] = [];
    const logs: string[] = [];
    const changed = { count: 0 };
    const clock = { at: NOW };
    const busy = { now: false };
    const locked: { next: boolean } = { next: false };
    const account = { after: Number.POSITIVE_INFINITY };
    const model: LabelModel = async ({ system, user }) => {
      expect(system).toBe(MERGE_INSTRUCTION);
      if (account.after <= 0) {
        return DAY_SPENT;
      }
      account.after -= 1;
      prompts.push(user);
      return { text: await answer(user, prompts.length), costUsd: options.cost ?? 0.002 };
    };
    const checker: LabelModel = async ({ system, user }) => {
      expect(system).toBe(VERIFY_INSTRUCTION);
      if (account.after <= 0) {
        return DAY_SPENT;
      }
      account.after -= 1;
      checks.push(user);
      return { text: await (options.verify ?? accepting)(user, checks.length), costUsd: options.cost ?? 0.002 };
    };
    let serial: Promise<unknown> = Promise.resolve();
    const host: DreamHost = {
      log: (event, fields) => void logs.push(JSON.stringify({ event, ...fields })),
      storage: state.storage,
      now: () => clock.at,
      model: () => model,
      ...(options.noCheck === true ? {} : { checkModel: () => checker }),
      names: () => ({ person: "Mira" }),
      notes: {
        list: (page) => store.notes.list(page),
        edit: (...args) => store.notes.edit(...args),
        merge: async (plan, at) => {
          if (locked.next) {
            locked.next = false;
            throw new SealedStoreLocked();
          }
          return store.notes.merge(plan, at);
        },
      },
      addNote: (...args) => store.notes.add(...args),
      source: MEMORY_SOURCE,
      pages: { list: async () => [] },
      keeping: async () =>
        options.leaveOut === undefined && options.remember !== false
          ? { state: "default" }
          : { state: "set", keeping: { remember: options.remember !== false, leaveOut: options.leaveOut ?? [] } as never },
      // A call waits for the one before it, as frames are handled in order.
      serialize: (task) => {
        const next = serial.then(task, task);
        serial = next.catch(() => undefined);
        return next;
      },
      similar: options.near ?? (() => []),
      cards: { list: async () => [], put: async () => undefined },
      notesChanged: () => {
        changed.count += 1;
      },
      busy: () => busy.now,
      failed: (error) => {
        throw error;
      },
    };
    let source = 0;
    await use({
      desk: new DreamingDesk(host),
      store,
      storage: state.storage,
      prompts,
      checks,
      logs,
      changed,
      clock,
      busy,
      locked,
      account,
      fact: (text, over = {}) =>
        store.notes.add(text, NOW - 100_000 + source++ * 1000, {
          outside: over.outside ?? false,
          about: over.about ?? [ANA],
          sourceOrigin: { kind: "document", key: `doc-${source}` },
          ...(over.day === undefined ? {} : { day: over.day }),
          ...(over.said === undefined ? {} : { said: true as const }),
          ...(over.sensitive === undefined ? {} : { sensitive: true }),
        }),
    });
  });
}

const kept = async (r: MergeRig): Promise<readonly Note[]> => r.store.notes.list({ limit: 500 });
const find = (notes: readonly Note[], id: number): Note => notes.find((each) => each.id === id) as Note;

describe("the nightly merge", () => {
  /** Eight facts about one subject: three that say one thing in two words, a car, and four others. */
  async function delorean(r: MergeRig): Promise<{ owns: Note; has: Note; sold: Note; short: Note; shorter: Note }> {
    const owns = await r.fact("Owns a 1981 DeLorean", { day: "2025-01-02" });
    const has = await r.fact("Has a 1981 DeLorean", { day: "2025-02-02" });
    const sold = await r.fact("Sold his DeLorean", { day: "2025-06-01" });
    const short = await r.fact("Keeps replies short", { day: "2025-01-05" });
    const shorter = await r.fact("Wants short replies", { day: "2025-03-05" });
    for (const other of ["Drinks green tea", "Has a sister named Ines", "Uses a Pixel phone", "Was born in Porto"]) {
      await r.fact(other);
    }
    return { owns, has, sold, short, shorter };
  }

  const plan = (user: string): string =>
    JSON.stringify({
      merge: [{ from: [refOf(user, "Keeps replies short"), refOf(user, "Wants short replies")], text: "Keeps replies short" }],
      newer: [[refOf(user, "Sold his DeLorean"), refOf(user, "Owns a 1981"), refOf(user, "Has a 1981")]],
    });

  it("folds the copies and archives what a later fact outdates, by refs alone: no word, source or subject changes", async () => {
    await withMerge(plan, async (r) => {
      const f = await delorean(r);
      const before = await kept(r);
      const report = await r.desk.merge();
      expect(report).toMatchObject({ calls: 1, same: 1, newer: 2, into: 0, folded: 0, verified: 2, rejected: 0, unreadable: 0, changed: 0, again: 0 });
      const after = await kept(r);
      expect(find(after, f.shorter.id)).toMatchObject({ faded: true, merged: "same", replacedBy: f.short.id });
      for (const old of [f.owns, f.has]) {
        expect(find(after, old.id)).toMatchObject({ faded: true, merged: "newer", replacedBy: f.sold.id, until: "2025-06-01" });
      }
      // The words, subjects and marks of every fact are as they were; the ones kept are current.
      for (const note of before) {
        expect(find(after, note.id)).toMatchObject({ text: note.text, about: note.about });
      }
      expect(find(after, f.sold.id).faded).toBeUndefined();
      expect(find(after, f.short.id).faded).toBeUndefined();
      expect(r.changed.count).toBe(1);
      // The request holds the facts and the date, and nothing of where they came from.
      expect(r.prompts).toHaveLength(1);
      expect(r.prompts[0]).not.toContain("doc-");
      expect(r.prompts[0]?.trimEnd().endsWith("</today>")).toBe(true);
      // The check is asked once about the two ops, built from the facts of those ops alone: nothing of where they came from, and none of the four others.
      expect(r.checks).toHaveLength(1);
      expect(opsOfCheck(r.checks[0] ?? "").map((op) => op.how)).toEqual(["merge", "newer"]);
      expect(r.checks[0]).toContain("Sold his DeLorean");
      expect(r.checks[0]).not.toContain("doc-");
      for (const other of ["green tea", "sister", "Pixel", "Porto"]) {
        expect(r.checks[0]).not.toContain(other);
      }
    });
  });

  it("writes one combined fact from an accepted merge op and archives its parents behind it, the check shown the words and the parents (G11)", async () => {
    const words = "Has a MacBook Pro, bought in Berlin";
    await withMerge(
      (user) => JSON.stringify({ merge: [{ from: [refOf(user, "Has a MacBook Pro"), refOf(user, "Bought it in Berlin")], text: words }], newer: [] }),
      async (r) => {
        const macbook = await r.fact("Has a MacBook Pro", { day: "2025-01-02" });
        const berlin = await r.fact("Bought it in Berlin", { day: "2025-02-02" });
        for (const other of ["Drinks green tea", "Has a sister named Ines", "Uses a Pixel phone", "Was born in Porto"]) {
          await r.fact(other);
        }
        const report = await r.desk.merge();
        expect(report).toMatchObject({ calls: 1, same: 0, newer: 0, into: 1, folded: 2, verified: 1, rejected: 0, unreadable: 0, changed: 0, again: 0 });
        // One call to each model, each booked.
        expect(report?.costUsd).toBeCloseTo(0.004);
        const after = await kept(r);
        const combined = after.find((note) => note.combined === true) as Note;
        expect(combined).toMatchObject({ text: words, by: "sylo", combined: true });
        expect(combined.faded).toBeUndefined();
        expect((combined.sources ?? []).map((each) => each.source)).toEqual([...(macbook.sources ?? []), ...(berlin.sources ?? [])].map((each) => each.source));
        for (const parent of [macbook, berlin]) {
          expect(find(after, parent.id)).toMatchObject({ faded: true, merged: "into", replacedBy: combined.id, text: parent.text });
        }
        expect(after.filter((note) => note.faded === undefined)).toHaveLength(5);
        expect(r.changed.count).toBe(1);
        // The check read the words and both parents, and asked about one op.
        expect(opsOfCheck(r.checks[0] ?? "")).toMatchObject([{ i: 1, how: "merge", text: words }]);
        expect(r.checks[0]).toContain("Has a MacBook Pro");
        expect(r.checks[0]).toContain("Bought it in Berlin");
        expect(r.checks[0]).not.toContain("doc-");
        // The log holds counts alone.
        const line = r.logs.find((each) => each.includes("pages.merging")) ?? "";
        expect(line).toContain('"into":1');
        expect(line).toContain('"verified":1');
        expect(line).not.toContain("MacBook");
      },
    );
  });

  it("writes only the ops the check accepted: a rejected merge leaves its facts current, an accepted newer still archives (G11)", async () => {
    await withMerge(
      plan,
      async (r) => {
        const f = await delorean(r);
        const report = await r.desk.merge();
        expect(report).toMatchObject({ calls: 1, same: 0, newer: 2, into: 0, verified: 1, rejected: 1, unreadable: 0 });
        const after = await kept(r);
        expect(find(after, f.shorter.id).faded).toBeUndefined();
        expect(find(after, f.short.id).faded).toBeUndefined();
        for (const old of [f.owns, f.has]) {
          expect(find(after, old.id)).toMatchObject({ faded: true, merged: "newer", replacedBy: f.sold.id });
        }
        // Nothing is held: the check read the plan and said no, which is an answer.
        expect(r.storage.kv.get<number[]>("merging.held") ?? []).toEqual([]);
        expect(r.storage.kv.get<number[]>(MERGE_AGAIN_KEY) ?? []).toEqual([]);
      },
      { verify: accepts((op) => op.how === "newer") },
    );
  });

  it("writes nothing for a combined fact the check rejects, nor for a number it names that is no op (G11)", async () => {
    const answer = (user: string): string =>
      JSON.stringify({
        merge: [{ from: [refOf(user, "Has a MacBook Pro"), refOf(user, "Bought it in Berlin")], text: "Has a MacBook Pro, bought in Lisbon" }],
        newer: [],
      });
    for (const verify of [
      accepts(() => false),
      (): string =>
        JSON.stringify({
          ops: [
            { i: 2, ok: true, why: "x" },
            { i: 0, ok: true, why: "x" },
            { i: 1, ok: "yes", why: "x" },
          ],
        }),
    ]) {
      await withMerge(
        answer,
        async (r) => {
          await r.fact("Has a MacBook Pro");
          await r.fact("Bought it in Berlin");
          for (const other of ["Drinks green tea", "Has a sister named Ines", "Uses a Pixel phone", "Was born in Porto"]) {
            await r.fact(other);
          }
          const before = await kept(r);
          const report = await r.desk.merge();
          expect(report).toMatchObject({ calls: 1, same: 0, newer: 0, into: 0, folded: 0, verified: 0, rejected: 1, unreadable: 0 });
          expect(await kept(r)).toEqual(before);
          expect(r.changed.count).toBe(0);
        },
        { verify },
      );
    }
  });

  it("commits nothing on an unreadable check answer and holds the call's facts for one more night and no longer (G11)", async () => {
    await withMerge(
      plan,
      async (r) => {
        await delorean(r);
        expect(await r.desk.merge()).toMatchObject({ calls: 1, same: 0, newer: 0, into: 0, verified: 0, rejected: 2, unreadable: 1 });
        expect((await kept(r)).every((note) => note.faded === undefined)).toBe(true);
        expect(r.changed.count).toBe(0);
        expect(r.storage.kv.get<number[]>("merging.held")?.length).toBeGreaterThan(0);
        r.clock.at += DAY;
        expect(await r.desk.merge()).toMatchObject({ calls: 1, unreadable: 1 });
        expect(r.storage.kv.get<number[]>("merging.held") ?? []).toEqual([]);
        r.clock.at += DAY;
        expect(await r.desk.merge()).toMatchObject({ calls: 0 });
        expect(r.prompts).toHaveLength(2);
        expect((await kept(r)).every((note) => note.faded === undefined)).toBe(true);
      },
      { verify: () => "I am not sure about these." },
    );
  });

  it("does nothing, and calls no model, without a check model: no merge commits unchecked (G11)", async () => {
    await withMerge(
      plan,
      async (r) => {
        await delorean(r);
        r.storage.kv.put(MERGE_AGAIN_KEY, [3, 4]);
        expect(await r.desk.merge()).toBeUndefined();
        expect(r.prompts).toHaveLength(0);
        expect(r.checks).toHaveLength(0);
        expect(r.storage.kv.get(MERGE_AGAIN_KEY)).toEqual([3, 4]);
        expect((await kept(r)).every((note) => note.faded === undefined)).toBe(true);
      },
      { noCheck: true },
    );
  });

  it("merges a subject again only when it has a fact added since: the second pass of a night makes no call, a new fact makes one", async () => {
    await withMerge(
      (user, call) => (call === 1 ? plan(user) : '{"merge":[],"newer":[]}'),
      async (r) => {
        await delorean(r);
        await r.desk.merge();
        expect(await r.desk.merge()).toMatchObject({ calls: 0 });
        r.clock.at += 1000;
        await r.store.notes.add("Moved to Lisbon", r.clock.at + 5, { outside: false, about: [ANA] });
        await r.desk.merge();
        expect(r.prompts).toHaveLength(2);
      },
    );
  });

  it("never shows a call a sensitive fact or one under a left-out topic, and never archives either (G7)", async () => {
    const answerAll = (user: string): string =>
      JSON.stringify({
        merge: [{ from: [refOf(user, "Keeps replies short"), refOf(user, "Wants short replies")], text: "Keeps replies short" }],
        newer: [],
      });
    await withMerge(
      answerAll,
      async (r) => {
        await r.fact("Keeps replies short", { day: "2025-01-05" });
        await r.fact("Wants short replies", { day: "2025-03-05" });
        const secret = await r.fact("Takes zebrafin SENSITIVE-TOKEN every morning", { sensitive: true });
        const hidden = await r.fact("Plans a trip to Zanzibar LEFTOUT-TOKEN in June");
        await r.fact("Likes long walks");
        await r.desk.merge();
        expect(r.prompts.length).toBeGreaterThan(0);
        for (const prompt of r.prompts) {
          expect(prompt).not.toContain("SENSITIVE-TOKEN");
          expect(prompt).not.toContain("LEFTOUT-TOKEN");
        }
        const after = await kept(r);
        expect(find(after, secret.id).faded).toBeUndefined();
        expect(find(after, hidden.id).faded).toBeUndefined();
        expect(r.logs.join("\n")).not.toContain("TOKEN");
      },
      { leaveOut: ["Zanzibar"] },
    );
  });

  it("reads each call's facts again before they leave: a fact made private while an earlier call was out is not sent in a later one (G7)", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const TomSubject: NoteSubject = { name: "Tom Reyes", kind: "person" };
    await withMerge(
      async () => {
        if (first) {
          first = false;
          await gate;
        }
        return JSON.stringify({ merge: [], newer: [] });
      },
      async (r) => {
        for (const text of ["Likes tea", "Likes walks", "Has a dog", "Plays chess"]) {
          await r.fact(text);
        }
        const secret = await r.fact("Takes zebrafin LATE-TOKEN every morning", { about: [TomSubject] });
        await r.fact("Tom lives in Lisbon", { about: [TomSubject] });
        const running = r.desk.merge();
        await vi.waitFor(() => expect(r.prompts).toHaveLength(1));
        // Tom's call has not gone yet: the person marks his fact private while Ana's call is out.
        await r.store.notes.edit(secret.id, secret.version, { sensitive: true }, NOW + 10, "you");
        release();
        await running;
        for (const prompt of r.prompts) {
          expect(prompt).not.toContain("LATE-TOKEN");
        }
        expect(r.prompts.some((prompt) => prompt.includes("Tom lives in Lisbon"))).toBe(false);
      },
    );
  });

  it.each(["removed", "edited"] as const)(
    "commits nothing when a fact it was shown is %s while the call is out, and merges the subject the next pass (G6)",
    async (change) => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held = true;
      await withMerge(
        async (user) => {
          const answer = plan(user);
          if (held) {
            held = false;
            await gate;
          }
          return answer;
        },
        async (r) => {
          const f = await delorean(r);
          const running = r.desk.merge();
          // The call is out: a fact it was shown, not one it names, is forgotten.
          await vi.waitFor(() => expect(r.prompts).toHaveLength(1));
          const shownTea = (await kept(r)).find((note) => note.text === "Drinks green tea") as Note;
          if (change === "removed") {
            await r.store.notes.remove({ ids: [shownTea.id] }, NOW + 10);
          } else {
            await r.store.notes.edit(shownTea.id, shownTea.version, { importance: 0.9 }, NOW + 10, "sylo");
          }
          release();
          expect(await running).toMatchObject({ calls: 1, same: 0, newer: 0, changed: 1 });
          const untouched = await kept(r);
          expect(untouched.every((note) => note.faded === undefined)).toBe(true);
          expect(r.changed.count).toBe(0);
          // Its facts are due again, whatever time says.
          expect(r.storage.kv.get<number[]>(MERGE_AGAIN_KEY)?.length).toBeGreaterThan(0);
          r.clock.at += 1000;
          expect(await r.desk.merge()).toMatchObject({ calls: 1, same: 1, newer: 2 });
          expect(find(await kept(r), f.owns.id)).toMatchObject({ faded: true, merged: "newer" });
          expect(r.storage.kv.get<number[]>(MERGE_AGAIN_KEY) ?? []).toEqual([]);
        },
      );
    },
  );

  it("settles a keys-went commit as due again, not a failed try and not a held answer (G6)", async () => {
    await withMerge(plan, async (r) => {
      await delorean(r);
      r.locked.next = true;
      const report = await r.desk.merge();
      expect(report).toMatchObject({ calls: 1, same: 0, newer: 0, unreadable: 0 });
      expect(r.storage.kv.get<number[]>(MERGE_AGAIN_KEY)?.length).toBeGreaterThan(0);
      expect(r.storage.kv.get<number[]>("merging.held") ?? []).toEqual([]);
      expect((await kept(r)).every((note) => note.faded === undefined)).toBe(true);
      r.clock.at += 1000;
      expect(await r.desk.merge()).toMatchObject({ same: 1, newer: 2 });
    });
  });

  it("holds an unreadable answer's facts for one more night and no longer", async () => {
    await withMerge(
      () => "I could not decide.",
      async (r) => {
        await delorean(r);
        expect(await r.desk.merge()).toMatchObject({ calls: 1, unreadable: 1 });
        expect(r.storage.kv.get<number[]>("merging.held")?.length).toBeGreaterThan(0);
        r.clock.at += DAY;
        expect(await r.desk.merge()).toMatchObject({ calls: 1, unreadable: 1 });
        expect(r.storage.kv.get<number[]>("merging.held") ?? []).toEqual([]);
        r.clock.at += DAY;
        expect(await r.desk.merge()).toMatchObject({ calls: 0 });
        expect(r.prompts).toHaveLength(2);
      },
    );
  });

  it("applies nothing an adversarial answer asks past the check: a said fact behind an unsaid one, an outside fact taking a place, a plan over half", async () => {
    await withMerge(
      (user) =>
        JSON.stringify({
          merge: [{ from: [refOf(user, "Maybe likes jazz"), refOf(user, "Loves jazz")], text: "Maybe likes jazz" }],
          newer: [[refOf(user, "Read it on a website: moved"), refOf(user, "Lives in Porto")]],
        }),
      async (r) => {
        const said = await r.fact("Loves jazz", { said: true, day: "2025-01-01" });
        const guess = await r.fact("Maybe likes jazz", { day: "2025-02-01" });
        const home = await r.fact("Lives in Porto", { day: "2025-01-01" });
        const outside = await r.fact("Read it on a website: moved", { day: "2025-05-01", outside: true });
        for (const other of ["Drinks green tea", "Has a sister named Ines", "Uses a Pixel phone"]) {
          await r.fact(other);
        }
        const report = await r.desk.merge();
        expect(report).toMatchObject({ same: 0, newer: 0 });
        expect(report?.dropped.said_behind_unsaid).toBe(1);
        expect(report?.dropped.outside_takes_place).toBe(1);
        const after = await kept(r);
        for (const note of [said, guess, home, outside]) {
          expect(find(after, note.id).faded).toBeUndefined();
        }
      },
    );
  });

  const groups = async (r: MergeRig, count: number): Promise<void> => {
    for (let at = 0; at < count; at++) {
      const subject: NoteSubject = { name: `Subject ${at}`, kind: "person" };
      await r.fact(`Subject ${at} keeps replies short`, { about: [subject] });
      await r.fact(`Subject ${at} wants short replies`, { about: [subject] });
    }
  };
  const nothing = (): string => JSON.stringify({ merge: [], newer: [] });

  // Breaks if the merge keeps a night of its own again: the account's ceiling is the one spend limit.
  it("merges every due group in one night, past the old night's allowance, each call on the host's model, which the account's guard is on", async () => {
    await withMerge(
      nothing,
      async (r) => {
        // a ledger kept by an older build, at the old backfill's 80 calls and 0.15: nothing reads it
        r.storage.kv.put("merging.night", { since: NOW, calls: 80, costUsd: 0.15 });
        await groups(r, 100);
        // the night starts after the last of those facts was kept
        r.clock.at = NOW + 200_000;
        const report = await r.desk.merge();
        expect(report).toMatchObject({ calls: 100, again: 0 });
        expect(report?.costUsd).toBeCloseTo(1);
        expect(r.prompts).toHaveLength(100);
        expect(r.storage.kv.get<number[]>(MERGE_AGAIN_KEY) ?? []).toEqual([]);
        expect(r.storage.kv.get("merging.state")).toEqual({ lastAt: NOW + 200_000 });
        // A night after the first, past the old 24 calls and 0.03: only the subjects with a fact since are due.
        r.clock.at += 10 * DAY;
        for (let at = 0; at < 30; at++) {
          const subject: NoteSubject = { name: `Later ${at}`, kind: "person" };
          for (const words of ["keeps replies short", "wants short replies"]) {
            await r.store.notes.add(`Later ${at} ${words}`, r.clock.at, {
              outside: false,
              about: [subject],
              sourceOrigin: { kind: "document", key: `later-${at}` },
            });
          }
        }
        expect(await r.desk.merge()).toMatchObject({ calls: 30, again: 0 });
        expect(r.prompts).toHaveLength(130);
      },
      { cost: 0.01 },
    );
  });

  it("ends the night quietly where the account's day is used up: no failure, what it did not reach stays due, and a later night merges it", async () => {
    await withMerge(nothing, async (r) => {
      await groups(r, 10);
      r.account.after = 4;
      // the rig's `failed` throws: a refusal reported as a failure would fail the test
      const report = await r.desk.merge();
      expect(report).toMatchObject({ calls: 4, again: 12, unreadable: 0 });
      expect(r.storage.kv.get<number[]>(MERGE_AGAIN_KEY)).toHaveLength(12);
      expect(r.storage.kv.get<number[]>("merging.held") ?? []).toEqual([]);
      expect(r.logs.find((line) => line.includes("pages.merging"))).toContain('"outcome":"cut"');
      r.account.after = Number.POSITIVE_INFINITY;
      r.clock.at += DAY;
      expect(await r.desk.merge()).toMatchObject({ calls: 6, again: 0 });
    });
  });

  it("commits nothing unchecked where the account's day refuses the check, and merges the facts once it has room", async () => {
    await withMerge(plan, async (r) => {
      const { owns, has, sold, short, shorter } = await delorean(r);
      r.account.after = 1;
      expect(await r.desk.merge()).toMatchObject({ same: 0, newer: 0, into: 0, verified: 0, rejected: 0 });
      expect((await kept(r)).filter((note) => note.faded === true)).toEqual([]);
      expect(r.storage.kv.get<number[]>(MERGE_AGAIN_KEY)?.length).toBeGreaterThan(0);
      r.account.after = Number.POSITIVE_INFINITY;
      r.clock.at += DAY;
      expect(await r.desk.merge()).toMatchObject({ same: 1, newer: 2, again: 0 });
      const after = await kept(r);
      for (const note of [sold, short]) {
        expect(find(after, note.id).faded).toBeUndefined();
      }
      for (const note of [owns, has, shorter]) {
        expect(find(after, note.id).faded).toBe(true);
      }
    });
  });

  it("runs every due group on a deep import's allowance, on the import's models, and leaves the night's merge as it was", async () => {
    const answer = nothing;
    const seen = { calls: 0, room: true };
    const imported: MergeLimits = {
      guard: { category: "imports", allows: () => seen.room, record: () => undefined } as unknown as PersonGuard,
      usd: 50,
      calls: 1000,
      model: async () => {
        seen.calls += 1;
        return { text: answer(), costUsd: 0.001 };
      },
      check: async () => ({ text: JSON.stringify({ ops: [] }), costUsd: 0.001 }),
    };
    await withMerge(answer, async (r) => {
      await groups(r, 100);
      const report = await r.desk.merge(imported);
      // every group in one run, and nothing of it on the host's models
      expect(report?.calls).toBe(100);
      expect(report?.again).toBe(0);
      expect(seen.calls).toBe(100);
      expect(r.prompts).toHaveLength(0);
    });
    // the allowance stops it: by calls, by dollars and by the guard, and what it did not reach stays due for the next run
    await withMerge(answer, async (r) => {
      await groups(r, 30);
      seen.calls = 0;
      expect((await r.desk.merge({ ...imported, calls: 7 }))?.calls).toBe(7);
      expect((await r.desk.merge({ ...imported, usd: 0.0055 }))?.calls).toBe(6);
      seen.room = false;
      expect(await r.desk.merge(imported)).toBeUndefined();
      seen.room = true;
      const rest = await r.desk.merge(imported);
      expect(rest?.again).toBe(0);
      expect(rest?.calls).toBe(30 - 7 - 6);
    });
    // the night's own merge is as it was after an import's
    await withMerge(answer, async (r) => {
      await groups(r, 10);
      await r.desk.merge(imported);
      await r.desk.merge(imported);
      r.clock.at += DAY;
      for (let at = 0; at < 10; at++) {
        const subject: NoteSubject = { name: `Later ${at}`, kind: "person" };
        for (const words of ["keeps replies short", "wants short replies"]) {
          await r.store.notes.add(`Later ${at} ${words}`, r.clock.at, {
            outside: false,
            about: [subject],
            sourceOrigin: { kind: "document", key: `later-${at}` },
          });
        }
      }
      expect((await r.desk.merge())?.calls).toBe(10);
      expect(r.prompts).toHaveLength(10);
    });
  });

  it("is held back while a turn works, with Remember off, and without a model, leaving what was due as it was", async () => {
    await withMerge(plan, async (r) => {
      await delorean(r);
      r.storage.kv.put(MERGE_AGAIN_KEY, [3, 4]);
      r.busy.now = true;
      expect(await r.desk.merge()).toBeUndefined();
      expect(r.storage.kv.get(MERGE_AGAIN_KEY)).toEqual([3, 4]);
      expect(r.prompts).toHaveLength(0);
    });
    await withMerge(
      plan,
      async (r) => {
        await delorean(r);
        r.storage.kv.put(MERGE_AGAIN_KEY, [3, 4]);
        expect(await r.desk.merge()).toBeUndefined();
        expect(r.storage.kv.get(MERGE_AGAIN_KEY)).toEqual([3, 4]);
        expect(r.prompts).toHaveLength(0);
      },
      { remember: false },
    );
  });

  it("logs counts and spend alone", async () => {
    await withMerge(plan, async (r) => {
      await delorean(r);
      await r.desk.merge();
      const line = r.logs.find((each) => each.includes("pages.merging")) ?? "";
      expect(line).toContain('"same":1');
      expect(line).toContain('"newer":2');
      for (const word of ["DeLorean", "Ana", "short"]) {
        expect(line).not.toContain(word);
      }
    });
  });

  it("shows a large subject's due fact with the 40 facts the index finds nearest it, not the whole subject", async () => {
    await withMerge(
      () => '{"merge":[],"newer":[]}',
      async (r) => {
        for (let at = 0; at < 130; at++) {
          await r.fact(`Fact number ${at} about nothing in particular`);
        }
        // Past the first night only the newest fact is due; the index names the facts just before it.
        r.storage.kv.put("merging.state", { lastAt: NOW - 100_000 + 128_999, backfill: false });
        expect(await r.desk.merge()).toMatchObject({ calls: 1 });
        const lines = (r.prompts[0] ?? "").split("\n").filter((line) => line.startsWith("{"));
        expect(lines).toHaveLength(41);
        expect(lines.at(-1)).toContain("Fact number 129 ");
        expect(lines[0]).toContain("Fact number 89 ");
      },
      {
        near: (id, among, limit) =>
          [...among]
            .filter((other) => other < id)
            .sort((a, b) => b - a)
            .slice(0, limit),
      },
    );
  });
});

describe("proposals", () => {
  const recent = (): Note[] => [
    fact(1, "Mira meets Priya for coffee every Tuesday."),
    fact(2, "Mira met Priya at the climbing gym."),
    fact(3, "Mira has been meaning to book the dentist."),
    fact(4, "Mira said she would book the dentist next week."),
    fact(5, "Mira still has not booked the dentist."),
    fact(6, "Mira likes strong coffee."),
  ];
  const page = JSON.stringify({ proposals: [{ kind: "page", name: "Priya", subject_kind: "person", refs: ["n1", "n2"] }] });
  const pattern = JSON.stringify({ proposals: [{ kind: "habit", text: "You keep meaning to book the dentist.", refs: ["n3", "n4", "n5"] }] });

  it("turns what the model sees into cards that file nothing, and tells them", async () => {
    const r = rig(recent(), { patterns: JSON.stringify({ proposals: [JSON.parse(page).proposals[0], JSON.parse(pattern).proposals[0]] }) });
    const report = await r.desk.run();
    expect(report).toMatchObject({ proposed: 2 });
    expect(r.cards.map((card) => [card.proposal.kind, card.state])).toEqual([
      ["page", "proposed"],
      ["habit", "proposed"],
    ]);
    expect(r.told).toHaveLength(2);
    expect(r.notes.every((note) => note.about === undefined)).toBe(true);
    expect(r.notes).toHaveLength(6);
  });

  it("looks once a day however many passes the night makes, and does not propose again what it proposed", async () => {
    const r = rig(recent(), { patterns: page });
    await r.desk.run();
    await r.desk.run();
    expect(r.calls.patterns).toBe(1);
    r.clock.at += DAY;
    await r.desk.run();
    expect(r.calls.patterns).toBe(2);
    expect(r.cards).toHaveLength(1);
  });

  it("keeping a page files its subject on the facts; dropping files nothing; a second answer finds the card gone", async () => {
    const r = rig(recent(), { patterns: page });
    await r.desk.run();
    const id = r.cards[0]?.proposal.id ?? "";
    expect(await r.desk.answer(id, true)).toBe("kept");
    expect(r.notes.find((note) => note.id === 1)?.about).toEqual([{ name: "Priya", kind: "person" }]);
    expect(r.notes.find((note) => note.id === 2)?.about).toEqual([{ name: "Priya", kind: "person" }]);
    expect(r.notes.find((note) => note.id === 3)?.about).toBeUndefined();
    expect(r.cards.at(-1)).toMatchObject({ state: "kept" });
    expect(await r.desk.answer(id, true)).toBe("gone");

    const dropped = rig(recent(), { patterns: page });
    await dropped.desk.run();
    expect(await dropped.desk.answer(dropped.cards[0]?.proposal.id ?? "", false)).toBe("dropped");
    expect(dropped.notes.every((note) => note.about === undefined)).toBe(true);
    // a dropped card is remembered: the next day's look does not make it again
    dropped.clock.at += DAY;
    await dropped.desk.run();
    expect(dropped.cards.filter((card) => card.state === "proposed")).toHaveLength(1);
  });

  it("files a card kept days later on the subject the notes hold by then in another spelling, never a second one", async () => {
    const r = rig(recent(), { patterns: page });
    await r.desk.run();
    // meanwhile a fact of the sweep's names the same person "Priyah" with two others
    r.notes.push(fact(7, "Priyah runs the Friday review.", { about: [{ name: "Priyah", kind: "pet" }] }));
    const id = r.cards[0]?.proposal.id ?? "";
    expect(await r.desk.answer(id, true)).toBe("kept");
    // a pet is never folded onto another name: the card's own subject is filed
    expect(r.notes.find((note) => note.id === 1)?.about).toEqual([{ name: "Priya", kind: "person" }]);
    const alike = rig(recent(), { patterns: JSON.stringify({ proposals: [{ kind: "page", name: "Silo", subject_kind: "project", refs: ["n1", "n2"] }] }) });
    await alike.desk.run();
    alike.notes.push(fact(7, "Mira builds Sylo, an operating system.", { about: [{ name: "Sylo", kind: "project" }] }));
    expect(await alike.desk.answer(alike.cards[0]?.proposal.id ?? "", true)).toBe("kept");
    expect(alike.notes.find((note) => note.id === 1)?.about).toEqual([{ name: "Sylo", kind: "project" }]);
    expect(alike.notes.find((note) => note.id === 2)?.about).toEqual([{ name: "Sylo", kind: "project" }]);
  });

  it("keeping a pattern keeps its line as a fact of its own", async () => {
    const r = rig(recent(), { patterns: pattern });
    await r.desk.run();
    expect(await r.desk.answer(r.cards[0]?.proposal.id ?? "", true)).toBe("kept");
    expect(r.notes.at(-1)?.text).toBe("You keep meaning to book the dentist.");
    // A line the tidy writes is your Sylo's own upkeep of its memory: it reads as neither the person's words nor the conversation.
    expect(r.notes.at(-1)?.source).toEqual({ app: "memory", by: "sylo" });
  });

  it("tells the look the routines already proposed or kept, and a kept one is not among the facts it reads, so a routine is not found again in its own words", async () => {
    const r = rig(recent(), { patterns: pattern });
    await r.desk.run();
    // Proposed, not yet answered: the next look is told of it.
    r.clock.at += DAY;
    await r.desk.run();
    expect(r.looks[0]).not.toContain("<noted>");
    expect(r.looks[1]).toContain("<noted>");
    expect(r.looks[1]).toContain("You keep meaning to book the dentist.");
    // Kept, it is a fact of its own: told as known, and no longer read as evidence.
    expect(await r.desk.answer(r.cards[0]?.proposal.id ?? "", true)).toBe("kept");
    r.clock.at += DAY;
    await r.desk.run();
    const third = r.looks[2] ?? "";
    expect(third).toContain("<noted>");
    expect(third.split("<facts>")[1]?.split("</facts>")[0]).not.toContain("You keep meaning to book the dentist.");
    // A dropped card is not told: the person said no to it.
    const dropped = rig(recent(), { patterns: pattern });
    await dropped.desk.run();
    expect(await dropped.desk.answer(dropped.cards[0]?.proposal.id ?? "", false)).toBe("dropped");
    dropped.clock.at += DAY;
    await dropped.desk.run();
    expect(dropped.looks[1]).not.toContain("<noted>");
  });

  it("tells the look only of routines whose facts the person has not taken back: removed, private, faded or left out, a card's words are never sent again", async () => {
    const line = "You keep meaning to book the dentist.";
    const habit = (id: string, text: string, refs: number[]): DreamProposal => ({ id, kind: "habit", title: text, detail: "", refs, text });
    // Facts to read besides the routines' own, enough that a look is made whatever is taken back; the kept routines' notes are 7 and 8.
    const filler = Array.from({ length: 6 }, (_, at) => fact(20 + at, `Mira did errand number ${at}.`));
    const base = (): Note[] => [...recent(), fact(7, line), fact(8, "You always stretch before running."), ...filler];
    const told = async (setup: (r: Rig) => void, options: { leaveOut?: string[] } = {}): Promise<string> => {
      const r = rig(base(), { patterns: pattern }, options);
      r.cards.push(
        { proposal: habit("kept-1", line, [3, 4, 5]), state: "kept", at: NOW },
        { proposal: habit("kept-2", "You always stretch before running.", [6]), state: "kept", at: NOW },
        { proposal: habit("open-1", "You drink coffee at the same hour.", [1, 6]), state: "proposed", at: NOW },
      );
      setup(r);
      await r.desk.run();
      expect(r.looks).toHaveLength(1);
      return r.looks[0] ?? "";
    };
    const replace = (r: Rig, note: Note): void =>
      void r.notes.splice(
        r.notes.findIndex((each) => each.id === note.id),
        1,
        note,
      );
    const noted = (user: string): string => user.split("<noted>")[1]?.split("</noted>")[0] ?? "";
    // Nothing taken back: all three are told.
    const all = noted(await told(() => undefined));
    expect(all).toContain(line);
    expect(all).toContain("You always stretch before running.");
    expect(all).toContain("You drink coffee at the same hour.");
    // The person removed the note a kept routine was filed as: it is not sent, the other two still are.
    const removed = noted(
      await told(
        (r) =>
          void r.notes.splice(
            r.notes.findIndex((note) => note.id === 7),
            1,
          ),
      ),
    );
    expect(removed).not.toContain(line);
    expect(removed).toContain("You always stretch before running.");
    // Marked private, or faded: the same.
    const sensitive = noted(await told((r) => replace(r, fact(7, line, { sensitive: true }))));
    expect(sensitive).not.toContain(line);
    const faded = noted(await told((r) => replace(r, fact(7, line, { faded: true }))));
    expect(faded).not.toContain(line);
    // An open card rests on facts: with every one of them gone it is not sent, with one left it is.
    const gone = noted(await told((r) => void r.notes.splice(0, r.notes.length, ...r.notes.filter((note) => note.id !== 1 && note.id !== 6))));
    expect(gone).not.toContain("You drink coffee at the same hour.");
    const some = noted(await told((r) => void r.notes.splice(0, r.notes.length, ...r.notes.filter((note) => note.id !== 1))));
    expect(some).toContain("You drink coffee at the same hour.");
    // A topic the person left out covers a card's words as it covers a fact's, kept or open.
    const topic = await told(() => undefined, { leaveOut: ["dentist"] });
    expect(topic).not.toContain("dentist");
    expect(noted(topic)).toContain("You always stretch before running.");
    // The model is not told what the person took back anywhere else in the request either.
    expect(removed).not.toContain("book the dentist");
  });

  it("has too few recent facts to look: no call", async () => {
    const r = rig(recent().slice(0, 3), { patterns: page });
    expect(await r.desk.run()).toMatchObject({ proposed: 0, calls: 0 });
  });
});

describe("what the pass spends, and the holds", () => {
  const six = (): Note[] => [1, 2, 3, 4, 5, 6].map((id) => fact(id, `Mira keeps a habit number ${id}.`));

  it("holds while a turn works, with no person's name or with remembering off", async () => {
    const twins = [fact(1, "Mira lives in Porto."), fact(2, "Mira lives in Porto, Portugal.")];
    const held = rig(twins, {});
    held.busy.now = true;
    expect(await held.desk.run()).toBeUndefined();
    expect(await rig(twins, {}, { person: "" }).desk.run()).toBeUndefined();
    expect(await rig(twins, {}, { remember: false }).desk.run()).toBeUndefined();
  });

  // Breaks if dreaming keeps a day of its own again: the account's ceiling is the one spend limit.
  it("looks each day past what the old day's allowance let through, on the host's model, which the account's guard is on", async () => {
    const r = rig(six(), { patterns: "{}" }, { cost: 0.06 });
    // a day kept by an older build, at the old 6 calls and 0.05: nothing reads it
    r.kv.set("dreaming.day", { since: NOW, calls: 6, costUsd: 0.05 });
    expect(await r.desk.run()).toMatchObject({ proposed: 0, calls: 1, costUsd: 0.06 });
    r.clock.at += DAY;
    expect(await r.desk.run()).toMatchObject({ calls: 1, costUsd: 0.06 });
    expect(r.calls.patterns).toBe(2);
    expect(r.kv.get("dreaming.day")).toEqual({ since: NOW, calls: 6, costUsd: 0.05 });
  });

  it("ends quietly where the account's day is used up: no failure, no card, and the look is not used up, so the next pass looks", async () => {
    const pattern = JSON.stringify({ proposals: [{ kind: "habit", text: "You keep a habit every day.", refs: ["n1", "n2", "n3"] }] });
    const r = rig(six(), { patterns: pattern });
    r.refusing.now = true;
    // the rig's `failed` throws: a refusal reported as a failure would fail the test
    expect(await r.desk.run()).toMatchObject({ proposed: 0, calls: 0, costUsd: 0 });
    expect(r.cards).toEqual([]);
    expect(r.logs.find((line) => line.includes("pages.dreaming"))).toContain('"outcome":"spent"');
    r.refusing.now = false;
    expect(await r.desk.run()).toMatchObject({ proposed: 1, calls: 1 });
  });

  it("logs counts and cost alone", async () => {
    const r = rig(
      [1, 2, 3, 4, 5, 6].map((id) => fact(id, `Mira lives in Porto ${id}.`)),
      { patterns: "{}" },
    );
    await r.desk.run();
    const line = r.logs.find((each) => each.includes("pages.dreaming")) ?? "";
    expect(line).toContain('"outcome":"done"');
    expect(line).not.toContain("Porto");
  });
});

describe("a fact a Hub app suggests (the apps spec, rule 18)", () => {
  const App: WorkSource = { app: "a-meeting-notes", by: "app", action: "summarize" };
  const Fact = "Ana owns the budget for the Lisbon trip";

  it("becomes a card that files nothing until the person keeps it, and says the app", async () => {
    const r = rig([], {});
    expect(await r.desk.proposeApp(Fact, "Meeting notes", App)).toBe("done");
    expect(r.notes).toEqual([]);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]).toMatchObject({
      state: "proposed",
      proposal: { kind: "habit", title: Fact, detail: "Suggested by Meeting notes", text: Fact, refs: [], source: App },
    });
    // Dropping files nothing and is remembered: the same suggestion is not made a card again.
    const id = r.told[0]?.proposal.id ?? "";
    expect(await r.desk.answer(id, false)).toBe("dropped");
    expect(r.notes).toEqual([]);
    expect(await r.desk.proposeApp(Fact, "Meeting notes", App)).toBe("present");
  });

  it("writes a fact under the app's grant as a note in the app's name, with no card told or kept", async () => {
    const r = rig([], {});
    expect(await r.desk.writeApp(Fact, App)).toBe("done");
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatchObject({ text: Fact, source: App, outside: true });
    expect(r.told).toEqual([]);
    expect(r.cards).toEqual([]);
  });

  it("writes nothing when Remember is off, the topic is left out or the line is a secret", async () => {
    expect(await rig([], {}, { remember: false }).desk.writeApp(Fact, App)).toBe("refused");
    expect(await rig([], {}, { leaveOut: ["Lisbon"] }).desk.writeApp(Fact, App)).toBe("refused");
    const secret = rig([], {});
    expect(await secret.desk.writeApp("Her card number is 4111 1111 1111 1111", App)).toBe("refused");
    expect(secret.notes).toEqual([]);
  });

  it("is filed as the app's own words when kept: attributed to the app and marked as outside", async () => {
    const r = rig([], {});
    await r.desk.proposeApp(Fact, "Meeting notes", App);
    const id = r.told[0]?.proposal.id ?? "";
    expect(await r.desk.answer(id, true)).toBe("kept");
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatchObject({ text: Fact, source: App, outside: true });
    // The tidy's own pattern is your Sylo's: not the app's, and not outside.
    expect(r.notes[0]?.source).not.toEqual(MEMORY_SOURCE);
  });

  it("is refused when Remember is off, when the topic is one they left out, and when the line is a secret", async () => {
    expect(await rig([], {}, { remember: false }).desk.proposeApp(Fact, "Meeting notes", App)).toBe("refused");
    expect(await rig([], {}, { leaveOut: ["Lisbon"] }).desk.proposeApp(Fact, "Meeting notes", App)).toBe("refused");
    const secret = rig([], {});
    expect(await secret.desk.proposeApp("Her card number is 4111 1111 1111 1111", "Meeting notes", App)).toBe("refused");
    expect(await secret.desk.proposeApp("   ", "Meeting notes", App)).toBe("refused");
    expect(secret.told).toEqual([]);
  });

  it("waits for the person in a few cards at a time, from one app and from all, and never takes the tidy's room", async () => {
    const r = rig([], {});
    const results: string[] = [];
    for (let at = 0; at < 4; at += 1) {
      results.push(await r.desk.proposeApp(`Fact number ${at} about the trip`, "Meeting notes", App));
    }
    expect(results).toEqual(["done", "done", "done", "full"]);
    for (let at = 0; at < 3; at += 1) {
      results.push(await r.desk.proposeApp(`Another fact ${at} about the garden`, "Garden", { ...App, app: "a-garden" }));
    }
    expect(results.slice(4)).toEqual(["done", "done", "full"]);
    expect(r.told.filter((card) => card.state === "proposed")).toHaveLength(5);
  });

  const river = (): Note[] => Array.from({ length: 7 }, (_, at) => fact(at + 1, `Mira runs along the river on morning ${at}`, { lastSeen: NOW - at * 60_000 }));

  it("never takes the tidy's own room: a full house of an app's cards leaves the tidy its look", async () => {
    const r = rig(river(), { patterns: '{"proposals":[]}' });
    for (let at = 0; at < 3; at += 1) {
      await r.desk.proposeApp(`A thing the app learned number ${at}`, "Meeting notes", App);
    }
    for (let at = 0; at < 2; at += 1) {
      await r.desk.proposeApp(`A thing the garden learned number ${at}`, "Garden", { ...App, app: "a-garden" });
    }
    expect(r.cards.filter((card) => card.state === "proposed" && card.proposal.source !== undefined)).toHaveLength(DREAM_MAX_OPEN);
    await r.desk.run();
    expect(r.calls.patterns).toBe(1);
  });

  it("puts none of an app's words to the tidy's model, open or kept, as a fact to read or as a pattern it has noted", async () => {
    const line = "Ana owns the budget for the Lisbon trip";
    const r = rig(river(), { patterns: '{"proposals":[]}' });
    await r.desk.proposeApp(line, "Meeting notes", App);
    await r.desk.run();
    expect(r.calls.patterns).toBe(1);
    expect(await r.desk.answer(r.cards[0]?.proposal.id ?? "", true)).toBe("kept");
    expect(r.notes.some((note) => note.text === line)).toBe(true);
    r.clock.at += 2 * DAY;
    await r.desk.run();
    expect(r.calls.patterns).toBe(2);
    expect(r.looks.join("\n")).not.toContain("Lisbon");
  });

  it("does not tell the look a card an app proposed is a routine already noted, even where a fact it names is in the view", async () => {
    const r = rig(river(), { patterns: '{"proposals":[]}' });
    r.cards.push({
      proposal: {
        id: "app-card",
        kind: "habit",
        title: "Runs by the river",
        detail: "Suggested by Meeting notes",
        refs: [1],
        text: "Mira holds a standing meeting at nine",
        source: App,
      },
      state: "proposed",
      at: NOW,
    });
    await r.desk.run();
    expect(r.calls.patterns).toBe(1);
    expect(r.looks[0]).not.toContain("<noted>");
    expect(r.looks[0]).not.toContain("standing meeting");
  });

  it("is still the app's, and filed as outside words, after the card is kept sealed and read back as production reads it", async () => {
    // The cards live as receipts, as they do on the Sylo: what is read back is what the sealed store held, not what the desk put.
    const rows: KeptReceipt[] = [];
    const store = {
      keep: async (receipt: KeptReceipt) => void rows.push(receipt),
      latest: async () => rows,
    } as unknown as ReceiptStore;
    const receipts = new ReceiptDesk({
      store,
      now: () => NOW,
      failed: (error) => {
        throw error;
      },
      kinds: { dream: async (receipt) => ({ standing: "current", ...(receipt.shown === undefined ? {} : { shown: receipt.shown }) }) },
    });
    const r = rig([], {}, { cards: { list: () => receipts.dreamCards(), put: (each) => receipts.dreamTold(each) } });
    expect(await r.desk.proposeApp("Ana owns the budget for the Lisbon trip", "Meeting notes", App)).toBe("done");
    const [card] = await receipts.dreamCards();
    expect(card?.proposal.source).toEqual(App);
    expect(await r.desk.answer(card?.proposal.id ?? "", true)).toBe("kept");
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatchObject({ text: "Ana owns the budget for the Lisbon trip", source: App, outside: true });
  });
  it("reads no card whose source this version cannot read as the tidy's own, so a newer build's app card never files as inside words after a rollback", async () => {
    const rows: KeptReceipt[] = [];
    const store = {
      keep: async (receipt: KeptReceipt) => void rows.push(receipt),
      latest: async () => rows,
    } as unknown as ReceiptStore;
    const receipts = new ReceiptDesk({
      store,
      now: () => NOW,
      failed: (error) => {
        throw error;
      },
      kinds: { dream: async (receipt) => ({ standing: "current", ...(receipt.shown === undefined ? {} : { shown: receipt.shown }) }) },
    });
    const r = rig([], {}, { cards: { list: () => receipts.dreamCards(), put: (each) => receipts.dreamTold(each) } });
    expect(await r.desk.proposeApp("Ana owns the budget for the Lisbon trip", "Meeting notes", App)).toBe("done");
    expect(await receipts.dreamCards()).toHaveLength(1);
    // A newer build wrote a source this one does not know.
    const [row] = rows;
    rows[0] = {
      ...(row as KeptReceipt),
      shown: { ...(row?.shown as Record<string, unknown>), source: { app: "a-meeting-notes", by: "app", session: "x".repeat(200), later: 1 } },
    };
    expect(await receipts.dreamCards()).toEqual([]);
    expect(r.notes).toEqual([]);
  });
});
