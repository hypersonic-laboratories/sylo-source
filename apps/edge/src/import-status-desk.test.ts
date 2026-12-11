// biome-ignore-all lint/security/noSecrets: ids and copy written out, which only look random.
// The one writer of an import's status (import-respec-4; docs/architecture/mepedia.md, "An import's status"): what it stores while a reading goes and once it ends, how a
// forget moves it, what a later end does to the others, and that no word an import held reaches it. The desk is the real class over in-memory sources and notes.

import { importEndOfStatus, importEndText } from "@sylo/loop/onboarding";
import type { Source, SourceExtraction } from "@sylo/loop/sources";
import { describe, expect, expectTypeOf, it } from "vitest";
import { importBrought } from "./import-brought.ts";
import { ImportStatusDesk, type ImportStatusHost } from "./import-status-desk.ts";
import { doneReading, importSource, memorySources } from "./import-status-rig.ts";
import type { StatusInput } from "./import-status-words.ts";

const X = "x".repeat(22);
const Y = "y".repeat(22);
const MINUTE = 60_000;
const T0 = Date.UTC(2026, 10, 9, 9, 0, 0);

type Note = { id: number; faded?: boolean; sources: { source: string }[]; text?: string };
const mine = (source: string, count: number, from = 0): Note[] => Array.from({ length: count }, (_, each) => ({ id: from + each, sources: [{ source }] }));

interface Built {
  readonly desk: ImportStatusDesk;
  readonly mem: ReturnType<typeof memorySources>;
  readonly world: { notes: Note[]; now: number };
  readonly told: string[][];
  readonly moved: (string | readonly string[])[];
  readonly logs: string[];
  readonly failures: unknown[];
}

function build(over: Partial<ImportStatusHost> = {}): Built {
  const mem = memorySources();
  const world = { notes: [] as Note[], now: T0 };
  const told: string[][] = [];
  const moved: (string | readonly string[])[] = [];
  const logs: string[] = [];
  const failures: unknown[] = [];
  const desk = new ImportStatusDesk({
    sources: mem.store,
    notes: async () => world.notes,
    dayOf: async (time) => new Date(time).toISOString().slice(0, 10),
    now: () => world.now,
    tell: async (touched) => void told.push([...touched]),
    moved: async (which) => void moved.push(which),
    ready: () => true,
    failed: (error) => void failures.push(error),
    log: (event, fields) => void logs.push(JSON.stringify([event, fields ?? {}])),
    ...over,
  });
  return { desk, mem, world, told, moved, logs, failures };
}

const reading = (over: Partial<SourceExtraction> = {}): SourceExtraction => doneReading({ phase: "reading", read: 3 }, { state: "reading", ...over });

describe("what the desk stores while a reading goes", () => {
  it("makes the progress status from the extraction alone, reads no note, and tells the devices (the cheap depth)", async () => {
    let read = 0;
    const built = build({
      notes: async () => {
        read += 1;
        return [];
      },
    });
    built.mem.put(importSource(X, { at: T0 }));
    const stored = await built.desk.progress(X, reading(), { began: T0, hasBody: true });
    expect(read).toBe(0);
    expect(stored?.status).toMatchObject({ phase: "reading", title: "Importing your ChatGPT history", reading: { began: T0 } });
    expect(stored?.status?.counts).toEqual({ messages: 30, read: 3, fresh: 30, known: 0 });
    expect(stored?.hasBody).toBe(true);
    expect(built.told).toEqual([[X]]);
  });

  it("writes nothing for a source that is gone or forgotten", async () => {
    const built = build();
    expect(await built.desk.progress("g".repeat(22), reading())).toBeUndefined();
    built.mem.put(importSource(X, { state: "forgotten" }));
    expect(await built.desk.progress(X, reading())).toBeUndefined();
    expect(built.told).toEqual([]);
  });
});

describe("the reading's own span (E2, N10)", () => {
  it("keeps the first began when the import is read on after a stop, and ends the span at the end that made it done", async () => {
    const built = build();
    built.mem.put(importSource(X, { at: T0 }));
    await built.desk.progress(X, reading(), { began: T0 });
    await built.desk.end(
      X,
      doneReading({}, { state: "stopped", cut: "spend", history: { phase: "done", from: "2026-01-01", to: "2026-02-01", messages: 30, read: 10 } }),
      { ended: T0 + 5 * MINUTE },
    );
    const stopped = await built.mem.store.get(X);
    expect(stopped?.status).toMatchObject({ phase: "stopped", carryOn: true, reading: { began: T0, ended: T0 + 5 * MINUTE } });
    // read on 49 minutes later under a new run: the begin the replay passes is later, and is not the span's
    built.world.now = T0 + 49 * MINUTE;
    built.world.notes = mine(X, 5);
    await built.desk.progress(X, reading(), { began: T0 + 49 * MINUTE });
    expect((await built.mem.store.get(X))?.status?.reading).toEqual({ began: T0 });
    await built.desk.end(X, doneReading({}), { ended: T0 + 55 * MINUTE, began: T0 + 49 * MINUTE });
    const done = await built.mem.store.get(X);
    expect(done?.status).toMatchObject({ phase: "brought", reading: { began: T0, ended: T0 + 55 * MINUTE } });
    // a span never ends before it began
    await built.desk.end(X, doneReading({}), { ended: T0 - MINUTE });
    expect((await built.mem.store.get(X))?.status?.reading).toEqual({ began: T0, ended: T0 });
  });

  it("starts the span at the source's own time for a reading that was never told its begin", async () => {
    const built = build();
    built.mem.put(importSource(X, { at: T0 - 2 * MINUTE }));
    const stored = await built.desk.end(X, doneReading({}), { ended: T0 });
    expect(stored?.status?.reading).toEqual({ began: T0 - 2 * MINUTE, ended: T0 });
  });
});

describe("the Journal's line, Sylo's message and the source say one number (E1, N2)", () => {
  it("after X ends and Y's end archives two of X's facts, X's stored count, its line and Sylo's words are the count the notes hold now", async () => {
    const built = build();
    built.mem.put(importSource(X, { at: T0, extraction: doneReading({}) }));
    built.mem.put(importSource(Y, { at: T0 + MINUTE, extraction: doneReading({}) }));
    built.world.notes = mine(X, 25);
    await built.desk.end(X, doneReading({}), { ended: T0 });
    expect((await built.mem.store.get(X))?.status).toMatchObject({ phase: "brought", line: "25 new facts", counts: { facts: 25 } });
    // Y reads: ten facts of its own, and two of X's archived behind them
    built.world.notes = [...mine(X, 23), ...mine(X, 2, 100).map((note) => ({ ...note, faded: true })), ...mine(Y, 10, 200)];
    await built.desk.end(Y, doneReading({}), { ended: T0 + MINUTE });
    await built.desk.settle("all");
    const x = (await built.mem.store.get(X))?.status;
    const now = importBrought(built.world.notes, X);
    expect(now).toBe(23);
    expect(x).toMatchObject({ line: "23 new facts", counts: { facts: now } });
    expect(importEndText(importEndOfStatus(x as never))).toBe("All done! Your memories are in your Mepedia.");
    expect((await built.mem.store.get(Y))?.status).toMatchObject({ line: "10 new facts", counts: { facts: 10 } });
    // the Journal's lines were told to follow, in the same pass
    expect(built.moved.at(-1)).toBe("all");
  });

  it("counts a fact another import brought first as said again, and counts no page", async () => {
    const built = build();
    built.mem.put(importSource(X, { extraction: doneReading({}) }));
    built.mem.put(importSource(Y, { at: 2000, extraction: doneReading({}) }));
    built.world.notes = [...mine(X, 3), { id: 50, sources: [{ source: X }, { source: Y }] }, { id: 60, sources: [{ source: Y }, { source: X }] }];
    await built.desk.settle("all");
    const counts = (await built.mem.store.get(X))?.status?.counts;
    expect(counts).toMatchObject({ facts: 4, again: 1 });
    expect(Object.keys(counts ?? {}).filter((key) => key.startsWith("pages"))).toEqual([]);
  });
});

describe("an import's status counts facts and again, and no page (import-9 B)", () => {
  const pageMembers = (counts: object | undefined): string[] => Object.keys(counts ?? {}).filter((key) => key.startsWith("pages"));

  it("after X then Y settle, a page rewritten and told leaves X's stored status byte-identical, with no page member in either", async () => {
    const built = build();
    built.mem.put(importSource(X, { at: T0, extraction: doneReading({}) }));
    built.mem.put(importSource(Y, { at: T0 + MINUTE, extraction: doneReading({}) }));
    built.world.notes = mine(X, 5);
    await built.desk.end(X, doneReading({}), { ended: T0 });
    built.world.notes = [...mine(X, 5), ...mine(Y, 3, 100), { id: 50, sources: [{ source: X }, { source: Y }] }];
    await built.desk.end(Y, doneReading({}), { ended: T0 + MINUTE });
    await built.desk.settle("all");
    const before = JSON.stringify((await built.mem.store.get(X))?.status);
    const amends = built.mem.amends.length;
    const reads = built.logs.length;
    // The desk has no page to read and no page write to hear of: a page rewritten and told asks it nothing, so nothing is read, amended or told.
    expect(JSON.stringify((await built.mem.store.get(X))?.status)).toBe(before);
    expect(built.mem.amends.length).toBe(amends);
    expect(built.logs.length).toBe(reads);
    for (const source of [X, Y]) {
      const counts = (await built.mem.store.get(source))?.status?.counts;
      expect(counts).toBeDefined();
      expect(pageMembers(counts)).toEqual([]);
    }
    expect((await built.mem.store.get(X))?.status?.counts).toMatchObject({ facts: 6, again: 0 });
    expect((await built.mem.store.get(Y))?.status?.counts).toMatchObject({ facts: 3, again: 1 });
  });

  it("makes a stored status that carries page members again without them at the first recover, and not again after", async () => {
    const built = build();
    built.mem.put(importSource(X, { at: T0, extraction: doneReading({}) }));
    built.world.notes = mine(X, 4);
    await built.desk.end(X, doneReading({}), { ended: T0 });
    const stored = (await built.mem.store.get(X))?.status;
    // an older server stored this status with page counts
    const old = { ...stored, counts: { ...stored?.counts, pagesNew: 2, pagesUpdated: 1 } } as NonNullable<typeof stored>;
    await built.mem.store.amend(X, { status: old });
    expect(pageMembers((await built.mem.store.get(X))?.status?.counts)).toEqual(["pagesNew", "pagesUpdated"]);
    await built.desk.recover();
    const after = (await built.mem.store.get(X))?.status;
    expect(pageMembers(after?.counts)).toEqual([]);
    expect(after).toEqual(stored);
    const amends = built.mem.amends.length;
    await built.desk.recover();
    expect(built.mem.amends.length).toBe(amends);
  });
});

describe("a settling asked while the keys are away is kept, not dropped (K3)", () => {
  it("settles the sources it was asked for at the next recover, and every import when it was asked for all", async () => {
    const keys = { held: false };
    const built = build({ ready: () => keys.held });
    built.mem.put(importSource(X, { at: T0, extraction: doneReading({}) }));
    built.mem.put(importSource(Y, { at: T0 + MINUTE, extraction: doneReading({}) }));
    built.world.notes = [...mine(X, 4), ...mine(Y, 3, 100)];
    // Asked with no keys: the notes cannot be counted, and nothing is stored or told.
    await built.desk.settle([X]);
    expect(built.mem.amends).toEqual([]);
    expect(built.told).toEqual([]);
    // Keys come: recover, as the object runs it at hello and after unlock, settles what was asked, and nothing else.
    keys.held = true;
    await built.desk.recover();
    expect(built.mem.amends.map((each) => each.source).sort()).toEqual([X, Y].sort());
  });

  it("keeps an ask for one source separate from the rest, and settles just it when the object has settled everything once already", async () => {
    const keys = { held: true };
    const built = build({ ready: () => keys.held });
    built.mem.put(importSource(X, { at: T0, extraction: doneReading({}) }));
    built.mem.put(importSource(Y, { at: T0 + MINUTE, extraction: doneReading({}) }));
    built.world.notes = [...mine(X, 4), ...mine(Y, 3, 100)];
    await built.desk.recover();
    expect((await built.mem.store.get(X))?.status?.counts?.facts).toBe(4);
    built.mem.amends.length = 0;
    keys.held = false;
    built.world.notes = [...mine(X, 2), ...mine(Y, 3, 100)];
    await built.desk.settle([X]);
    expect(built.mem.amends).toEqual([]);
    keys.held = true;
    await built.desk.recover();
    expect(built.mem.amends.map((each) => each.source)).toEqual([X]);
    expect((await built.mem.store.get(X))?.status?.counts?.facts).toBe(2);
  });
});

describe("a forget moves the status, and never says a done word between (E4, N5)", () => {
  async function settled(): Promise<Built> {
    const built = build();
    built.mem.put(importSource(X, { at: T0, extraction: doneReading({}) }));
    built.world.notes = mine(X, 25);
    await built.desk.end(X, doneReading({}), { ended: T0 });
    return built;
  }

  it("says forgetting, quiet and without a count, before the facts go; settles again when the forget was refused or failed", async () => {
    const built = await settled();
    expect(await built.desk.forgetting(X)).toBe(true);
    const during = (await built.mem.store.get(X))?.status;
    expect(during).toMatchObject({ phase: "forgetting", title: "Forgetting…", line: "Forgetting…", quiet: true });
    expect(during).not.toHaveProperty("counts");
    // a settling while the forget is in flight leaves it as the forget made it
    await built.desk.settle("all");
    expect((await built.mem.store.get(X))?.status?.phase).toBe("forgetting");
    // refused: the settled status comes back
    await built.desk.forgetDone(X);
    expect((await built.mem.store.get(X))?.status).toMatchObject({ phase: "brought", line: "25 new facts", counts: { facts: 25 } });
  });

  it("is not a done phase between forgetting and forgotten", async () => {
    const built = await settled();
    const seen: string[] = [];
    const watch = async (): Promise<void> => void seen.push((await built.mem.store.get(X))?.status?.phase ?? "none");
    await watch();
    await built.desk.forgetting(X);
    await watch();
    // the store forgets: the facts go and the tombstone carries its own status in the same step
    built.world.notes = [];
    await built.mem.store.amend(X, { status: { phase: "forgotten", title: "Forgotten", quiet: true } as never });
    built.mem.put({ ...((await built.mem.store.get(X)) as Source), state: "forgotten" });
    await built.desk.forgetDone(X);
    await watch();
    expect(seen).toEqual(["brought", "forgetting", "forgotten"]);
    expect((await built.mem.store.get(X))?.status).not.toHaveProperty("counts");
  });

  it("keeps the status forgetting while the forget is in flight: an end, a progress or a settling cannot move it, and the forget's outcome does (E4)", async () => {
    const built = await settled();
    const before = built.mem.amends.length;
    await built.desk.forgetting(X);
    await built.desk.end(X, doneReading({}, { facts: 7 }), { ended: T0 + 5 * MINUTE });
    await built.desk.progress(X, reading(), { began: T0 });
    await built.desk.settle("all");
    await built.desk.settle([X]);
    const after = built.mem.amends.slice(before);
    // every amend from the forget on, and so every status told, says forgetting, quiet, with no count
    expect(after.length).toBeGreaterThanOrEqual(3);
    for (const { change } of after) {
      expect(change.status).toMatchObject({ phase: "forgetting", quiet: true });
      expect(change.status).not.toHaveProperty("counts");
    }
    const during = await built.mem.store.get(X);
    expect(during?.status?.phase).toBe("forgetting");
    // the reading the end handed over is kept, in case the forget is refused
    expect(during?.extraction?.state).toBe("reading");
    expect(built.told.at(-1)).toEqual([X]);
    // the forget refused: the settled status comes back, from the latest reading
    await built.desk.forgetDone(X);
    expect((await built.mem.store.get(X))?.status?.phase).not.toBe("forgetting");
  });

  it("keeps a forgetting status that no forget of this object owns until recover settles it, against an end or a settling", async () => {
    const built = await settled();
    await built.desk.forgetting(X);
    const restarted = build({ sources: built.mem.store, notes: async () => built.world.notes });
    await restarted.desk.end(X, doneReading({}), { ended: T0 + MINUTE });
    await restarted.desk.settle("all");
    expect((await built.mem.store.get(X))?.status?.phase).toBe("forgetting");
    await restarted.desk.recover();
    expect((await built.mem.store.get(X))?.status).toMatchObject({ phase: "brought", counts: { facts: 25 } });
  });

  it("settles a status that still says forgetting with no forget in flight, after a restart (recover)", async () => {
    const built = await settled();
    await built.desk.forgetting(X);
    // the object restarted: a new desk over the same sources has no forget in flight
    const restarted = build({ sources: built.mem.store, notes: async () => built.world.notes });
    await restarted.desk.recover();
    expect((await built.mem.store.get(X))?.status).toMatchObject({ phase: "brought", counts: { facts: 25 } });
  });

  it("settles every status once per object start, so a settling lost with the object is repaired, and not on every call", async () => {
    let reads = 0;
    const built = build({
      notes: async () => {
        reads += 1;
        return built.world.notes;
      },
    });
    built.mem.put(importSource(X, { extraction: doneReading({}) }));
    built.world.notes = mine(X, 4);
    await built.desk.end(X, doneReading({}), { ended: T0 });
    expect((await built.mem.store.get(X))?.status?.counts?.facts).toBe(4);
    // two facts went while the object was away, and the settling that would have said so was lost
    built.world.notes = mine(X, 2);
    await built.desk.recover();
    expect((await built.mem.store.get(X))?.status).toMatchObject({ line: "2 new facts", counts: { facts: 2 } });
    const after = reads;
    await built.desk.recover();
    await built.desk.recover();
    expect(reads).toBe(after);
  });

  it("gives an import read before statuses were stored its status, and leaves one still being read alone", async () => {
    const built = build();
    built.mem.put(importSource(X, { extraction: doneReading({}) }));
    built.mem.put(importSource(Y, { at: 2000, extraction: reading() }));
    built.world.notes = mine(X, 4);
    await built.desk.recover();
    expect((await built.mem.store.get(X))?.status).toMatchObject({ phase: "brought", counts: { facts: 4 } });
    expect((await built.mem.store.get(Y))?.status).toBeUndefined();
  });

  it("does nothing while the keys are away", async () => {
    const built = build({ ready: () => false });
    built.mem.put(importSource(X, { extraction: doneReading({}) }));
    await built.desk.recover();
    await built.desk.settle("all");
    expect((await built.mem.store.get(X))?.status).toBeUndefined();
  });
});

describe("no word an import held reaches a status, a log or a kept value (S1, N9)", () => {
  const Marker = "ZEBRAMARKER_7731";

  it("takes no string a person or an import supplied: its input has no string member but the one validated day", () => {
    type Strings = { [K in keyof StatusInput]-?: string extends NonNullable<StatusInput[K]> ? K : never }[keyof StatusInput];
    expectTypeOf<Strings>().toEqualTypeOf<"knownDay">();
  });

  it("holds the marker in no status member nor log line when the source's title and its facts hold it", async () => {
    const built = build();
    built.mem.put(importSource(X, { at: T0, title: Marker, extraction: doneReading({}) } as Partial<Source>));
    built.world.notes = mine(X, 3).map((note) => ({ ...note, text: `You love ${Marker}.`, quote: Marker })) as Note[];
    await built.desk.progress(X, reading(), { began: T0 });
    await built.desk.end(X, doneReading({}), { ended: T0 + MINUTE });
    await built.desk.forgetting(X);
    await built.desk.forgetDone(X);
    // everything the desk sent to be stored (every amend, not only the last status), told or logged
    const every = JSON.stringify([built.mem.amends, built.mem.all().map((each) => [each.status, each.extraction]), built.told, built.moved, built.logs]);
    expect(every).not.toContain(Marker);
    expect(every.length).toBeGreaterThan(200);
    expect(built.failures).toEqual([]);
  });
});
