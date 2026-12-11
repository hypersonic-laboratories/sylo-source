// biome-ignore-all lint/security/noSecrets: ids and copy written out, which only look random.
// An import's end is owed until it is said and written (docs/architecture/journal.md, "An import's end is owed"; import-respec-3, D1 and D4): kept first as ids and
// numbers, run when the keys are held, never dropped when they are not, said once, and every import's line follows what an end changed in the others' facts.
// The desk, the owed ends and the Journal are the object's own classes over the Journal rig's storage; the keys are a flag.

import { beatText, importEndedMessageId, keptOnboarding } from "@sylo/loop/onboarding";
import type { KeptValues } from "@sylo/loop/reaction-turns";
import type { Source, SourceExtraction } from "@sylo/loop/sources";
import { describe, expect, it } from "vitest";
import { endImport } from "./import-brought.ts";
import { type EndOf, OwedEnds } from "./import-owed.ts";
import { ImportStatusDesk } from "./import-status-desk.ts";
import { doneReading, importSource, memorySources } from "./import-status-rig.ts";
import { AT, forDay, MIN, nightAnswer, type Rig, withRig } from "./journal-items-rig.ts";
import { OnboardingDesk } from "./onboarding.ts";

const X = "x".repeat(22);
const Y = "y".repeat(22);
const RUN = "import-hist";

class Locked extends Error {}

const extraction = (over: Partial<SourceExtraction> = {}): SourceExtraction => doneReading({}, over);
/** An import source as it stands once its reading is done (before the status desk stored its status), or as given. */
const held = (id: string, over: Partial<Source> = {}): Source => importSource(id, { extraction: extraction(), ...over });
/** The notes the status desk counts from; each test names them. */
const theNotes: { all: readonly { id?: number; faded?: boolean; sources?: readonly { source: string }[] }[] } = { all: [] };
const mine = (source: string, count: number) => Array.from({ length: count }, () => ({ sources: [{ source }] }));

const night = (call: { readonly kind: string }): string => (call.kind === "day" ? nightAnswer("A second line for the same import") : nightAnswer());

/** The guided start's desk over a plain map, saying into `said` (a repeat of an id is the one kept, as the store keeps it, rule 287). */
function onboarding(world: { keys: boolean }, values: Map<string, unknown>, ids = new Set<string>(), language?: string) {
  const kept: KeptValues = { get: (key) => values.get(key), put: (key, value) => void values.set(key, value) };
  const texts: { id: string; text: string; source?: string }[] = [];
  const logs: string[] = [];
  const desk = new OnboardingDesk({
    kept,
    ready: () => world.keys,
    say: async (text, id, source) => {
      if (!ids.has(id)) {
        ids.add(id);
        texts.push({ id, text, ...(source === undefined ? {} : { source }) });
      }
    },
    names: () => ({ name: "Maple", person: undefined }),
    ...(language === undefined ? {} : { language: () => language }),
    broadcast: () => undefined,
    sendTo: () => undefined,
    log: (event, fields) => void logs.push(`${event} ${JSON.stringify(fields)}`),
    failed: (error) => {
      throw error;
    },
  });
  return { kept, desk, texts, logs };
}

/**
 * What an import's end is made over: the keys flag, the real status desk over in-memory sources and the rig's notes, the guided start and the Journal of `rig`. The rig's
 * sources are the ones the desk stores into, so the Journal reads what the status desk stored.
 */
function ends(rig: Rig, world: { keys: boolean; locked: boolean }, kept: KeptValues, desk: OnboardingDesk) {
  const mem = memorySources();
  const sources = {
    ...mem.store,
    amend: async (id: string, change: Parameters<typeof mem.store.amend>[1]) => {
      const next = await mem.store.amend(id, change);
      if (next !== undefined) {
        rig.imports.held.set(id, next);
      }
      return next;
    },
  };
  const put = (source: Source) => {
    mem.put(source);
    rig.imports.held.set(source.source, source);
  };
  const status = new ImportStatusDesk({
    sources,
    notes: async () => {
      if (world.locked) {
        throw new Locked("keys went");
      }
      return theNotes.all;
    },
    dayOf: async () => "2026-10-15",
    now: () => rig.clock.at,
    tell: async () => undefined,
    moved: (which) => rig.desk.importsMoved(which),
    ready: () => world.keys,
    failed: (error) => {
      throw error;
    },
  });
  const owed = new OwedEnds({
    kept,
    now: () => rig.clock.at,
    failed: (error) => {
      throw error;
    },
    log: () => undefined,
    run: (end, names) =>
      endImport(
        {
          ready: () => world.keys,
          locked: (error) => error instanceof Locked,
          write: async (written) =>
            (await status.end(written.source, written.extraction, { ended: written.ended, ...(written.began === undefined ? {} : { began: written.began }) }))
              ?.status,
          status: async (id) => (await mem.store.get(id))?.status,
          told: ({ brought, said, source, unread }) => desk.importEnded(end.runId, brought, names, end.read, end.failed, said, source, unread),
          line: (line) => rig.desk.writeImport(line),
        },
        end,
      ),
  });
  return { owed, mem, put, status };
}

const ending = (over: Partial<EndOf> = {}): EndOf => ({
  runId: RUN,
  source: X,
  kept: 26,
  read: 30,
  failed: false,
  extraction: extraction(),
  began: AT,
  ...over,
});

describe("an import's end is owed until it is said and written", () => {
  it("says nothing and writes nothing while the keys are not held, keeps the end, and says exactly one message and writes the line when they return (E1)", async () => {
    await withRig("owed-e1", night, async (rig) => {
      const world = { keys: false, locked: false };
      const values = new Map<string, unknown>();
      const start = onboarding(world, values);
      rig.flags.ready = false;
      const { owed, put, mem } = ends(rig, world, rig.kv, start.desk);
      put(held(X, { extraction: extraction({ state: "reading" }) }));
      theNotes.all = mine(X, 25);
      await owed.owe(ending(), []);
      expect(start.texts).toEqual([]);
      expect(owed.owed()).toMatchObject([
        { runId: RUN, source: X, kept: 26, read: 30, failed: false, told: false, written: false, extraction: { state: "done" } },
      ]);
      // the record holds ids and numbers, no word
      expect(JSON.stringify(owed.owed())).not.toMatch(/memor|ChatGPT|title|line/u);
      // the source is not touched until the keys return: it is still being read
      expect((await mem.store.get(X))?.extraction?.state).toBe("reading");
      // the keys return: the drain runs every owed end
      world.keys = true;
      rig.flags.ready = true;
      await owed.run();
      expect(start.texts).toEqual([{ id: importEndedMessageId(RUN), text: "All done! Your memories are in your Mepedia.", source: X }]);
      expect((await forDay(rig)).map((each) => `${each.ask} | ${each.done}`)).toEqual(["Imported your ChatGPT history | 25 new facts"]);
      expect((await mem.store.get(X))?.extraction?.state).toBe("done");
      expect((await mem.store.get(X))?.status).toMatchObject({ phase: "brought", line: "25 new facts", counts: { facts: 25 } });
      expect(owed.owed()).toEqual([]);
      // and a drain again says nothing more
      await owed.run();
      expect(start.texts).toHaveLength(1);
    });
  });

  it("brings a paste to done with no keys at the end of its reading: the extraction is in the owed record, and the keys write it (the whole end owed)", async () => {
    await withRig("owed-paste", night, async (rig) => {
      const world = { keys: false, locked: false };
      const start = onboarding(world, new Map());
      rig.flags.ready = false;
      const { owed, put, mem } = ends(rig, world, rig.kv, start.desk);
      put(importSource(X, { from: "unknown", extraction: { ...extraction({ state: "reading" }) } }));
      const paste = doneReading(undefined, { facts: 4 });
      theNotes.all = mine(X, 4);
      await owed.owe(ending({ kept: 4, read: 4, extraction: paste }), []);
      expect((await mem.store.get(X))?.extraction?.state).toBe("reading");
      world.keys = true;
      rig.flags.ready = true;
      await owed.run();
      const stored = await mem.store.get(X);
      expect(stored?.extraction?.state).toBe("done");
      expect(stored?.status).toMatchObject({ phase: "brought", title: "Imported a paste", line: "4 new facts" });
      expect(owed.owed()).toEqual([]);
    });
  });

  it("keeps the end when the keys go in the middle of reading the notes, as a long import's own key is released as its run ends (E1)", async () => {
    await withRig("owed-e1-mid", night, async (rig) => {
      const world = { keys: true, locked: true };
      const start = onboarding(world, new Map());
      const { owed, put, mem } = ends(rig, world, rig.kv, start.desk);
      put(held(X, { extraction: extraction({ state: "reading" }) }));
      theNotes.all = mine(X, 25);
      await owed.owe(ending(), []);
      expect(start.texts).toEqual([]);
      expect(owed.owed()).toHaveLength(1);
      expect(owed.owed()[0]?.written).toBe(false);
      expect(start.logs.filter((line) => line.startsWith("onboarding.import"))).toEqual([]);
      world.locked = false;
      await owed.run();
      expect(start.texts.map((each) => each.text)).toEqual(["All done! Your memories are in your Mepedia."]);
      expect((await mem.store.get(X))?.extraction?.state).toBe("done");
      expect(owed.owed()).toEqual([]);
    });
  });

  it("logs one content-free line for an end that says nothing: owed with no keys, none for a stopped one, beat for the guided start's (E1)", async () => {
    const world = { keys: false };
    const start = onboarding(world, new Map());
    expect(await start.desk.importEnded("import-a", 3, [], 3, false, "All done! Your memories are in your Mepedia.")).toBe("owed");
    world.keys = true;
    expect(await start.desk.importEnded("import-b", 3, [], 3, false, undefined)).toBe("none");
    await start.desk.begin();
    await start.desk.connected("gmail");
    await start.desk.importStarted("import-c");
    expect(await start.desk.importEnded("import-c", 3, [], 3, false, "All done! Your memories are in your Mepedia.")).toBe("beat");
    expect(await start.desk.importEnded("import-c", 3, [], 3, false, "All done! Your memories are in your Mepedia.")).toBe("beat");
    const stages = start.logs
      .filter((line) => line.startsWith("onboarding.import "))
      .map((line) => JSON.parse(line.slice("onboarding.import ".length)) as { stage: string; reason?: string })
      .map(({ stage, reason }) => `${stage}${reason === undefined ? "" : `:${reason}`}`);
    expect(stages).toEqual(["owed:not_ready", "none:no_words", "started", "beat:owned", "beat:owned_again"]);
  });

  it("says one message when `ended` comes twice, and one across a restart between (E2)", async () => {
    await withRig("owed-e2", night, async (rig) => {
      const world = { keys: true, locked: false };
      const values = new Map<string, unknown>();
      // the messages the store holds, which outlive the restart
      const store = new Set<string>();
      const first = onboarding(world, values, store);
      const one = ends(rig, world, rig.kv, first.desk);
      one.put(held(X));
      theNotes.all = mine(X, 25);
      await one.owed.owe(ending(), []);
      await one.owed.owe(ending(), []);
      expect(first.texts).toHaveLength(1);
      // the object restarted: new classes over the same storage, and the reading told its end again
      const second = onboarding(world, values, store);
      const again = ends(rig, world, rig.kv, second.desk);
      again.put((await one.mem.store.get(X)) ?? held(X));
      await again.owed.owe(ending(), []);
      expect([...first.texts, ...second.texts].map((each) => each.id)).toEqual([importEndedMessageId(RUN)]);
      expect((await forDay(rig)).filter((each) => each.ask === "Imported your ChatGPT history")).toHaveLength(1);
    });
  });

  it("a restart with the end still owed runs it from the record alone (E2)", async () => {
    await withRig("owed-e2-record", night, async (rig) => {
      const world = { keys: false, locked: false };
      const values = new Map<string, unknown>();
      rig.flags.ready = false;
      theNotes.all = mine(X, 25);
      const before = ends(rig, world, rig.kv, onboarding(world, values).desk);
      before.put(held(X, { extraction: extraction({ state: "reading" }) }));
      await before.owed.owe(ending(), []);
      world.keys = true;
      rig.flags.ready = true;
      const restarted = onboarding(world, values);
      const after = ends(rig, world, rig.kv, restarted.desk);
      after.put(held(X, { extraction: extraction({ state: "reading" }) }));
      expect(after.owed.owed()).toHaveLength(1);
      await after.owed.run();
      expect(restarted.texts.map((each) => each.text)).toEqual(["All done! Your memories are in your Mepedia."]);
      expect((await after.mem.store.get(X))?.extraction?.state).toBe("done");
      expect(after.owed.owed()).toEqual([]);
    });
  });

  it("names the source on Sylo's end message of a resumed run, whose id is the first run's with the resume appended, and says it once (E7)", async () => {
    await withRig("owed-e7-resumed", night, async (rig) => {
      const world = { keys: true, locked: false };
      const start = onboarding(world, new Map());
      const { owed, put } = ends(rig, world, rig.kv, start.desk);
      put(held(X));
      theNotes.all = mine(X, 25);
      const resumed = `import-${X}r1`;
      await owed.owe(ending({ runId: resumed }), []);
      await owed.owe(ending({ runId: resumed }), []);
      expect(start.texts).toEqual([{ id: importEndedMessageId(resumed), text: "All done! Your memories are in your Mepedia.", source: X }]);
    });
  });

  it("leaves the run to the guided start when it owns it: beat 9 only, and the owed record cleared (E3)", async () => {
    await withRig("owed-e3", night, async (rig) => {
      const world = { keys: true, locked: false };
      const start = onboarding(world, new Map());
      await start.desk.begin();
      await start.desk.connected("gmail");
      await start.desk.importStarted(RUN);
      const { owed, put } = ends(rig, world, rig.kv, start.desk);
      put(held(X));
      theNotes.all = mine(X, 25);
      await owed.owe(ending(), ["Cooking"]);
      await owed.owe(ending(), ["Cooking"]);
      const ids = start.texts.map((each) => each.id);
      expect(ids.filter((id) => id.startsWith("import-ended"))).toEqual([]);
      expect(ids.filter((id) => /-9-/u.test(id))).toHaveLength(1);
      expect(start.texts.at(-1)?.text).toContain("All done! Your memories are in your Mepedia.");
      expect(start.texts.at(-1)?.text).toContain("I filed them under Cooking.");
      expect(start.texts.at(-1)?.source).toBe(X);
      expect(owed.owed()).toEqual([]);
    });
  });

  describe("beat 9 of a guided start's import that ended before it finished its first part", () => {
    const stoppedLine = "I stopped before finishing that, so nothing was added. You can try it again from Mepedia.";
    const failedLine = "I couldn't read that just now. You can try it again from Mepedia.";
    const noneLine = "I couldn't find anything about you in that, so nothing was added to your Mepedia.";
    /** A paste of three chunks whose reading ended as `over` says (`logged`, its `onboarding.import` lines), told to a guided start that led to it; beat 9 as said, and as made again after a restart. */
    async function beatNine(name: string, over: Partial<SourceExtraction>, failed: boolean, language?: string) {
      return withRig(name, night, async (rig) => {
        const world = { keys: true, locked: false };
        const values = new Map<string, unknown>();
        const start = onboarding(world, values, new Set(), language);
        await start.desk.begin();
        await start.desk.connected("gmail");
        await start.desk.importStarted(RUN);
        const { owed, put, mem } = ends(rig, world, rig.kv, start.desk);
        put(importSource(X, { from: "unknown", extraction: doneReading(undefined, { state: "reading", chunks: 3, done: 0, facts: 0 }) }));
        theNotes.all = [];
        const reading = doneReading(undefined, { chunks: 3, done: 0, facts: 0, ...over });
        await owed.owe(ending({ kept: 0, read: 0, failed, extraction: reading }), []);
        const said = start.texts.find((each) => /-9-/u.test(each.id))?.text;
        // the object restarted before beat 9 was said: the words are made again from what the marker kept
        const kept = keptOnboarding(start.kept).brought();
        const restarted = beatText(9, { name: "Maple", person: undefined, language, ...(kept === undefined ? {} : { brought: kept }) });
        const own = start.texts.filter((each) => each.id.startsWith("import-ended"));
        const logged = start.logs.filter((line) => line.startsWith("onboarding.import"));
        return { said, restarted, own, logged, phase: (await mem.store.get(X))?.status?.phase };
      });
    }

    it("says it stopped, not that nothing about the person was found, when the person stopped it, said at once and after a restart alike", async () => {
      const end = await beatNine("owed-669-stopped", { state: "stopped", cut: "person" }, false);
      expect(end.phase).toBe("stopped");
      expect(end.said).toBe(`${stoppedLine} What's first on your plate?`);
      expect(end.restarted).toBe(end.said);
      expect(end.own).toEqual([]);
    });

    it("says the reading failed when it failed with nothing read, said at once and after a restart alike, and logs it failed", async () => {
      for (const cut of ["failed", "keys"] as const) {
        const end = await beatNine(`owed-669-${cut}`, { state: "stopped", cut }, true);
        expect(end.phase).toBe("failed");
        expect(end.said).toBe(`${failedLine} What's first on your plate?`);
        expect(end.restarted).toBe(end.said);
      }
      // an allowance spent before the first chunk is told as failed by its status: beat 9 says the same after a restart as before it
      const spent = await beatNine("owed-669-spend", { state: "stopped", cut: "spend" }, false);
      expect(spent.phase).toBe("failed");
      expect(spent.said).toBe(`${failedLine} What's first on your plate?`);
      expect(spent.restarted).toBe(spent.said);
      expect(spent.logged.filter((line) => line.includes('"stage":"beat"'))).toEqual([
        'onboarding.import {"stage":"beat","reason":"owned","notes":0,"lines":0,"failed":true}',
      ]);
    });

    it("keeps nothing about you for a reading that read every chunk and found nothing", async () => {
      const end = await beatNine("owed-669-none", { state: "done", done: 3 }, false);
      expect(end.phase).toBe("not_about_you");
      expect(end.said).toBe(`${noneLine} What's first on your plate?`);
      expect(end.restarted).toBe(end.said);
    });

    it("says the same in lab, in the person's language, as the default mode says in English", async () => {
      const es = await beatNine("owed-669-es", { state: "stopped", cut: "person" }, false, "es");
      expect(es.said).toBe(
        "Me detuve antes de terminar eso, así que no se agregó nada. Puedes intentarlo de nuevo desde Mepedia. ¿Qué es lo primero en tu lista?",
      );
      expect(es.restarted).toBe(es.said);
      const ko = await beatNine("owed-669-ko", { state: "stopped", cut: "person" }, false, "ko");
      expect(ko.said).toBe("다 읽기 전에 멈춰서 추가된 건 없어요. 미피디아에서 다시 시도해 볼 수 있어요. 가장 먼저 처리할 일이 뭐예요?");
      expect(ko.restarted).toBe(ko.said);
      // lab with an English app says the default mode's words
      const en = await beatNine("owed-669-en", { state: "stopped", cut: "person" }, false, "en");
      expect(en.said).toBe(`${stoppedLine} What's first on your plate?`);
    });

    it("still says nothing of its own for a stopped import the guided start did not lead to", async () => {
      await withRig("owed-669-other", night, async (rig) => {
        const world = { keys: true, locked: false };
        const start = onboarding(world, new Map());
        const { owed, put } = ends(rig, world, rig.kv, start.desk);
        put(importSource(X, { from: "unknown", extraction: doneReading(undefined, { state: "reading", chunks: 3, done: 0, facts: 0 }) }));
        theNotes.all = [];
        const reading = doneReading(undefined, { state: "stopped", cut: "person", chunks: 3, done: 0, facts: 0 });
        await owed.owe(ending({ kept: 0, read: 0, extraction: reading }), []);
        expect(start.texts).toEqual([]);
        expect(owed.owed()).toEqual([]);
      });
    });
  });

  it("keeps the end owed when a failure that is not the keys comes, says nothing, and says the message once when the retry works", async () => {
    await withRig("owed-error", night, async (rig) => {
      const world = { keys: true, locked: false };
      const start = onboarding(world, new Map());
      const failures: unknown[] = [];
      const built = ends(rig, world, rig.kv, start.desk);
      built.put(held(X, { extraction: extraction({ state: "reading" }) }));
      theNotes.all = mine(X, 25);
      const owed = new OwedEnds({
        kept: rig.kv,
        now: () => rig.clock.at,
        failed: (error) => void failures.push(error),
        log: () => undefined,
        run: (ended, names) =>
          endImport(
            {
              ready: () => true,
              locked: () => false,
              write: async (written) => {
                if (failures.length === 0) {
                  throw new Error("storage");
                }
                return (await built.status.end(written.source, written.extraction, { ended: written.ended }))?.status;
              },
              status: async (id) => (await built.mem.store.get(id))?.status,
              told: ({ brought, said, source, unread }) => start.desk.importEnded(ended.runId, brought, names, ended.read, ended.failed, said, source, unread),
              line: (line) => rig.desk.writeImport(line),
            },
            ended,
          ),
      });
      await owed.owe(ending(), []);
      expect(start.texts).toEqual([]);
      expect(failures).toHaveLength(1);
      expect(owed.owed()).toMatchObject([{ told: false, written: false, tries: 1 }]);
      await owed.run();
      expect(start.texts.map((each) => each.text)).toEqual(["All done! Your memories are in your Mepedia."]);
      expect(owed.owed()).toEqual([]);
    });
  });

  it("says in the log that the oldest owed end was let go past twenty, with no word of it", async () => {
    await withRig("owed-most", night, async (rig) => {
      const logs: string[] = [];
      const owed = new OwedEnds({
        kept: rig.kv,
        now: () => rig.clock.at,
        failed: () => undefined,
        log: (_event, fields) => void logs.push(JSON.stringify(fields)),
        run: async (ended) => ({ done: false, told: ended.told, written: ended.written }),
      });
      for (let each = 0; each < 21; each += 1) {
        await owed.owe({ runId: `import-${each}`, kept: 1, read: 1, failed: false }, []);
      }
      expect(owed.owed()).toHaveLength(20);
      expect(owed.owed()[0]?.runId).toBe("import-1");
      expect(logs.filter((line) => line.includes('"reason":"most_owed"'))).toEqual(['{"stage":"owed_let_go","reason":"most_owed"}']);
    });
  });

  it("keeps the record of a rewritten end as not written when its reading differs, and as written when it is the same ending told again", async () => {
    await withRig("owed-same", night, async (rig) => {
      const owed = new OwedEnds({
        kept: rig.kv,
        now: () => rig.clock.at,
        failed: () => undefined,
        log: () => undefined,
        run: async (ended) => ({ done: false, told: ended.told, written: ended.written }),
      });
      await owed.owe({ runId: RUN, source: X, kept: 26, read: 30, failed: false }, []);
      expect(owed.owed()[0]?.written).toBe(true);
      await owed.owe(ending(), []);
      expect(owed.owed()[0]?.written).toBe(false);
      // the same ending told again keeps what the earlier try got to
      await owed.owe(ending(), []);
      expect(owed.owed()[0]?.written).toBe(false);
      // a different reading (a stop, then a read on to done) is written again
      await owed.owe(ending({ extraction: extraction({ facts: 30 }) }), []);
      expect(owed.owed()[0]?.written).toBe(false);
    });
  });

  it("compares a reading told again by value, whatever the order of its members, and keeps nothing of it beyond its own members (S1, N9)", async () => {
    await withRig("owed-value", night, async (rig) => {
      const owed = new OwedEnds({
        kept: rig.kv,
        now: () => rig.clock.at,
        failed: () => undefined,
        log: () => undefined,
        run: async (ended) => ({ done: false, told: ended.told, written: ended.written }),
      });
      const marker = "ZEBRAMARKER_7731";
      const reading = extraction();
      // the same reading with its members in another order, and one the reading carried a word on
      const reordered = Object.fromEntries(Object.entries(reading).reverse()) as unknown as SourceExtraction;
      const fuzzed = { ...reading, note: marker, history: { ...reading.history, text: marker } } as unknown as SourceExtraction;
      await owed.owe(ending({ extraction: reading }), []);
      // the first try wrote it; told again as the same ending in another order, it stays written
      rig.kv.put(
        "importEndsOwed",
        owed.owed().map((each) => ({ ...each, written: true })),
      );
      await owed.owe(ending({ extraction: reordered }), []);
      expect(owed.owed()[0]?.written).toBe(true);
      await owed.owe(ending({ extraction: fuzzed }), []);
      expect(JSON.stringify(rig.kv.get("importEndsOwed"))).not.toContain(marker);
      expect(owed.owed()[0]?.written).toBe(true);
    });
  });

  it("forgets the names kept for beat 9 when the keys go: the end is said without them", async () => {
    await withRig("owed-forget", night, async (rig) => {
      const world = { keys: true, locked: false };
      const start = onboarding(world, new Map());
      await start.desk.begin();
      await start.desk.connected("gmail");
      await start.desk.importStarted(RUN);
      world.keys = false;
      const { owed, put } = ends(rig, world, rig.kv, start.desk);
      put(held(X, { extraction: extraction({ state: "reading" }) }));
      theNotes.all = mine(X, 25);
      rig.flags.ready = false;
      await owed.owe(ending(), ["Cooking"]);
      owed.forget();
      world.keys = true;
      rig.flags.ready = true;
      await start.desk.drain();
      await owed.run();
      expect(start.texts.at(-1)?.text).toContain("All done! Your memories are in your Mepedia.");
      expect(start.texts.at(-1)?.text).not.toContain("Cooking");
    });
  });

  it("lets a task's lines be owed like a deep import's: said from what it kept, with no source and no Journal line", async () => {
    await withRig("owed-task", night, async (rig) => {
      const world = { keys: false, locked: false };
      const start = onboarding(world, new Map());
      const { owed } = ends(rig, world, rig.kv, start.desk);
      await owed.owe({ runId: "import-batch1", kept: 12, read: 14, failed: false }, []);
      expect(owed.owed()).toHaveLength(1);
      expect(owed.owed()[0]?.written).toBe(true);
      world.keys = true;
      await owed.run();
      expect(start.texts.map((each) => each.text)).toEqual(["All done! Your memories are in your Mepedia."]);
      expect(start.texts[0]?.source).toBeUndefined();
      expect(await forDay(rig)).toEqual([]);
      expect(owed.owed()).toEqual([]);
    });
  });
});

describe("an end settles its own import and no other (E4)", () => {
  const lines = async (rig: Rig): Promise<string[]> => (await forDay(rig)).map((each) => `${each.ask} | ${each.done}`).sort();

  it("says Y's line at Y's end and leaves X's as the notes' telling settled it: no settle of every import, no devices told by the end (E1b gone)", async () => {
    await withRig("owed-e4", night, async (rig) => {
      const world = { keys: true, locked: false };
      const start = onboarding(world, new Map());
      const { owed, put, status } = ends(rig, world, rig.kv, start.desk);
      put(held(X, { extraction: extraction({ state: "reading" }) }));
      put(held(Y, { extraction: extraction({ state: "reading" }) }));
      theNotes.all = mine(X, 26);
      await owed.owe(ending({ runId: "import-x", source: X }), []);
      expect(await lines(rig)).toEqual(["Imported your ChatGPT history | 26 new facts"]);
      // Y reads: it writes 10 facts and archives two of X's behind its own. The telling of each of those steps settles X (notes-follow-wire.test.ts); the end does not.
      theNotes.all = [...mine(X, 24), ...Array.from({ length: 2 }, () => ({ faded: true, sources: [{ source: X }] })), ...mine(Y, 10)];
      await owed.owe(ending({ runId: "import-y", source: Y, kept: 10 }), []);
      expect(await lines(rig)).toEqual(["Imported your ChatGPT history | 10 new facts", "Imported your ChatGPT history | 26 new facts"]);
      await status.settle([X]);
      expect(await lines(rig)).toEqual(["Imported your ChatGPT history | 10 new facts", "Imported your ChatGPT history | 24 new facts"]);
    });
  });

  it("says no number in X's end message, so a later import that replaces X's facts leaves it true while X's stored count moves", async () => {
    await withRig("owed-e4-nonumber", night, async (rig) => {
      const world = { keys: true, locked: false };
      const start = onboarding(world, new Map());
      const { owed, put, status, mem } = ends(rig, world, rig.kv, start.desk);
      put(held(X, { extraction: extraction({ state: "reading" }) }));
      put(held(Y, { extraction: extraction({ state: "reading" }) }));
      theNotes.all = mine(X, 26);
      await owed.owe(ending({ runId: "import-x", source: X }), []);
      expect((await mem.store.get(X))?.status).toMatchObject({ phase: "brought", counts: { facts: 26 } });
      const said = start.texts.find((each) => each.source === X);
      expect(said?.text).toBe("All done! Your memories are in your Mepedia.");
      // Y then archives two of X's facts behind its own: the stored count of X follows, the words said at X's end are not a count and so stay true
      theNotes.all = [...mine(X, 24), ...Array.from({ length: 2 }, () => ({ faded: true, sources: [{ source: X }] })), ...mine(Y, 10)];
      await owed.owe(ending({ runId: "import-y", source: Y, kept: 10 }), []);
      await status.settle([X]);
      expect((await mem.store.get(X))?.status).toMatchObject({ phase: "brought", counts: { facts: 24 } });
      expect(start.texts.find((each) => each.source === X)?.text).not.toMatch(/\d/u);
      expect(start.texts.map((each) => each.text).join("\n")).not.toMatch(/\d/u);
    });
  });

  it("reads an end owed by an older version, which carried `changed`, as an end without it, and runs it", async () => {
    await withRig("owed-e4-old", night, async (rig) => {
      const world = { keys: false, locked: false };
      const { owed, put } = ends(rig, world, rig.kv, onboarding(world, new Map()).desk);
      put(held(X, { extraction: extraction({ state: "reading" }) }));
      theNotes.all = mine(X, 26);
      await owed.owe(ending({ source: X }), []);
      const [owedNow] = owed.owed();
      rig.kv.put("importEndsOwed", [{ ...owedNow, changed: 4 }]);
      expect(owed.owed()).toHaveLength(1);
      expect(owed.owed()[0]).not.toHaveProperty("changed");
      world.keys = true;
      await owed.run();
      expect(owed.owed()).toEqual([]);
      expect(await lines(rig)).toEqual(["Imported your ChatGPT history | 26 new facts"]);
    });
  });

  it("says it again when the person removes facts, through the sources the removal touched", async () => {
    await withRig("owed-e4-removed", night, async (rig) => {
      const world = { keys: true, locked: false };
      const { put, status } = ends(rig, world, rig.kv, onboarding(world, new Map()).desk);
      put(held(X));
      theNotes.all = mine(X, 26);
      await status.settle([X]);
      await rig.desk.writeImport({ runId: "import-x", source: X, status: rig.imports.held.get(X)?.status as never });
      theNotes.all = mine(X, 21);
      await status.settle([X]);
      expect(await lines(rig)).toEqual(["Imported your ChatGPT history | 21 new facts"]);
    });
  });
});

describe("a line stays while its words are deleted, and keeps its span when said again (E5, E6)", () => {
  it("keeps and says again the line of a source whose words were deleted, and takes the line of a forgotten one (E5)", async () => {
    await withRig("owed-e5", night, async (rig) => {
      const world = { keys: true, locked: false };
      const { put, status } = ends(rig, world, rig.kv, onboarding(world, new Map()).desk);
      put(held(X));
      put(held(Y));
      theNotes.all = [...mine(X, 26), ...mine(Y, 8)];
      await status.settle("all");
      await rig.desk.writeImport({ runId: "import-x", source: X, status: rig.imports.held.get(X)?.status as never });
      await rig.desk.writeImport({ runId: "import-y", source: Y, status: rig.imports.held.get(Y)?.status as never });
      // X's words were deleted (its facts stay), two of them faded behind Y's; Y was forgotten
      put(held(X, { state: "deleted", version: 2 }));
      put(held(Y, { state: "forgotten", version: 2 }));
      theNotes.all = [...mine(X, 24), ...Array.from({ length: 2 }, () => ({ faded: true, sources: [{ source: X }] }))];
      await status.settle("all");
      expect((await forDay(rig)).map((each) => each.done)).toEqual(["24 new facts"]);
      expect(rig.imports.held.get(Y)?.status).toMatchObject({ phase: "forgotten", quiet: true });
    });
  });

  it("keeps a line's span when it is said again 46 minutes later: `updatedAt - at` is the import's own on the wire (E6)", async () => {
    await withRig("owed-e6", night, async (rig) => {
      const world = { keys: true, locked: false };
      const { put, status } = ends(rig, world, rig.kv, onboarding(world, new Map()).desk);
      put(held(X));
      theNotes.all = mine(X, 26);
      await status.settle("all");
      await rig.desk.writeImport({ runId: "import-x", source: X, status: rig.imports.held.get(X)?.status as never });
      const [first] = await forDay(rig);
      rig.clock.at += 46 * MIN;
      theNotes.all = mine(X, 24);
      await status.settle("all");
      const [again] = await forDay(rig);
      expect(again?.done).toBe("24 new facts");
      expect(again?.id).toBe(first?.id);
      expect((again?.updatedAt ?? 0) - (again?.at ?? 0)).toBe((first?.updatedAt ?? 0) - (first?.at ?? 0));
      expect(again?.at).toBe(first?.at);
    });
  });
});
