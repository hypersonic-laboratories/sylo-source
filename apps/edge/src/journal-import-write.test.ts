// The line an import writes to the Journal when it ends (docs/architecture/journal.md, "What stays live"): one kept item made from the status the source stores, with no
// model, so a fresh account's Journal is not empty after its first import; one item however often the run ends; none for a failed import; taken back when the import's
// facts are forgotten; and never said a second time by the night pass.

import { STALE } from "@sylo/loop/journal-items-store";
import type { SourceStatus } from "@sylo/loop/sources";
import { IMPORT_SOURCE, withRun } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { endImport, type HeldImport, type ImportEndHost, type ImportWrite, importBrought } from "./import-brought.ts";
import { doneReading as extraction, statusOf } from "./import-status-rig.ts";
import { AT, afterClose, DAY, forDay, MIN, nightAnswer, owed, summaryAnswer, withRig } from "./journal-items-rig.ts";

const SOURCE = "s".repeat(22);
const RUN = "import-hist";

/** A chat history, kept: what the Journal line is made from besides the notes. */
const held = (over: Partial<HeldImport> = {}): HeldImport => ({ state: "kept", from: "chatgpt", extraction: extraction({}), ...over });

/** The source as the host reads it: the reading and the status the status desk stored for it, with `brought` facts counted. */
const stored = (over: HeldImport, brought: number, knownDay = DAY): HeldImport => ({ ...over, status: statusOf(over, brought, knownDay) });

const line = (over: Partial<ImportWrite> = {}, brought = 26): ImportWrite => ({ runId: RUN, source: SOURCE, status: statusOf(held(), brought), ...over });

/** A history whose `known` messages were read by an earlier import (the earliest on the rig's day), `gone` of them in imports since forgotten. */
const repeat = (known: number, gone = 0, messages = known): HeldImport =>
  held({ extraction: extraction({ messages, read: messages, known, knownAt: AT, ...(gone > 0 ? { knownGone: gone } : {}) }, { facts: 0 }) });

const night = (call: { readonly kind: string }): string => (call.kind === "day" ? nightAnswer("A second line for the same import") : summaryAnswer);

describe("the first import on a fresh account", () => {
  it("writes one kept item that says how many facts it brought, with no model, told to the devices (G6)", async () => {
    await withRig("import-w-one", night, async (rig) => {
      expect(await forDay(rig)).toEqual([]);
      expect(await rig.desk.writeImport(line())).toBe("written");
      const items = await forDay(rig);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        ask: "Imported your ChatGPT history",
        done: "26 new facts",
        state: "done",
        n: 1,
        keep: true,
        unit: `run:${RUN}`,
        source: withRun(IMPORT_SOURCE, RUN),
      });
      expect(rig.asked).toEqual([]);
      expect(rig.changed()[0]?.days).toEqual([DAY]);
      expect(rig.indexed).toHaveLength(1);
    });
  });

  it("is one item when the same run ends twice", async () => {
    await withRig("import-w-twice", night, async (rig) => {
      expect(await rig.desk.writeImport(line())).toBe("written");
      expect(await rig.desk.writeImport(line({}, 30))).toBe("written");
      const items = await forDay(rig);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ done: "26 new facts", n: 1 });
    });
  });

  it("is one item, with the newest words, when a source is read on after a stop under a new run", async () => {
    await withRig("import-w-resumed", night, async (rig) => {
      await rig.desk.writeImport(line({}, 10));
      await rig.desk.writeImport(line({ runId: "import-hist-2" }, 26));
      const items = await forDay(rig);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ done: "26 new facts", unit: "run:import-hist-2" });
    });
  });

  it("keeps the line it has when the new write does not stand (STALE): the record and the item survive", async () => {
    await withRig("import-w-stale", night, async (rig) => {
      await rig.desk.writeImport(line({}, 10));
      const batch = vi.spyOn(rig.items, "batch").mockResolvedValueOnce(STALE);
      expect(await rig.desk.writeImport(line({ runId: "import-hist-2" }, 26))).toBe("full");
      batch.mockRestore();
      expect((await forDay(rig)).map((each) => each.done)).toEqual(["10 new facts"]);
      // and forgetting still finds it
      await rig.desk.importForgotten(SOURCE);
      expect(await forDay(rig)).toEqual([]);
    });
  });

  it("says what a repeat of an import says: nothing new, or nothing about you", async () => {
    await withRig("import-w-repeat", night, async (rig) => {
      await rig.desk.writeImport(line({ status: statusOf(repeat(20), 0) }));
      await rig.desk.writeImport(
        line({ source: "t".repeat(22), runId: "import-two", status: statusOf({ state: "kept", extraction: extraction(undefined, { facts: 0 }) }, 0) }),
      );
      const items = await forDay(rig);
      expect(items.map((each) => [each.ask, each.done]).sort()).toEqual([
        ["Imported a paste", "Nothing here was about you"],
        ["Imported your ChatGPT history", "Nothing new. You brought in these 20 messages on Oct 15."],
      ]);
    });
  });

  it("writes nothing without the keys, and leaves the run to the night pass", async () => {
    await withRig("import-w-nokeys", night, async (rig) => {
      rig.flags.ready = false;
      expect(await rig.desk.writeImport(line())).toBe("unavailable");
      rig.flags.ready = true;
      expect(await forDay(rig)).toEqual([]);
    });
  });
});

describe("forgetting an import", () => {
  it("takes its line from the Journal and tells the devices; another source's line stays", async () => {
    await withRig("import-w-forget", night, async (rig) => {
      await rig.desk.writeImport(line());
      await rig.desk.writeImport(line({ source: "t".repeat(22), runId: "import-two" }, 3));
      rig.frames.length = 0;
      await rig.desk.importForgotten(SOURCE);
      const items = await forDay(rig);
      expect(items.map((each) => each.done)).toEqual(["3 new facts"]);
      expect(rig.changed().flatMap((frame) => frame.days)).toContain(DAY);
      // a source with no line, forgotten again, is nothing
      await rig.desk.importForgotten(SOURCE);
      expect(await forDay(rig)).toHaveLength(1);
    });
  });
});

const importRun = (over: Record<string, unknown> = {}) =>
  ({
    runId: RUN,
    kind: "working",
    status: "done",
    startedAt: AT,
    endedAt: AT + 5 * MIN,
    title: "Adding memories from ChatGPT",
    brief: "Reading what you pasted and keeping what is about you",
    source: IMPORT_SOURCE,
    steps: [{ label: "Found 26 facts" }],
    ...over,
  }) as never;

describe("the night pass", () => {
  it("never reads an import run, whether or not it wrote a line: the day's pass asks nothing and the line stays the only one", async () => {
    await withRig("import-w-night", night, async (rig) => {
      rig.runs.set(RUN, importRun());
      rig.runs.set("import-batch", importRun({ runId: "import-batch" }));
      for (const id of [RUN, "import-batch"]) {
        rig.desk.runEnded(id);
      }
      await owed();
      await rig.desk.writeImport(line());
      rig.clock.at = afterClose(DAY);
      await rig.desk.alarm();
      await rig.settled();
      expect(rig.asked.filter((call) => call.kind === "day")).toEqual([]);
      expect((await forDay(rig)).map((each) => each.done)).toEqual(["26 new facts"]);
    });
  });

  it("an import that wrote no line (the keys were away, it was cut) is still not read: 0 day calls", async () => {
    await withRig("import-w-night-none", night, async (rig) => {
      rig.runs.set(RUN, importRun());
      rig.desk.runEnded(RUN);
      await owed();
      rig.clock.at = afterClose(DAY);
      await rig.desk.alarm();
      await rig.settled();
      expect(rig.asked.filter((call) => call.kind === "day")).toEqual([]);
      expect(await forDay(rig)).toEqual([]);
    });
  });

  it("still reads a task that is not an import", async () => {
    await withRig("import-w-night-task", night, async (rig) => {
      rig.runs.set("r1", importRun({ runId: "r1", title: "Flights", brief: "find flights", source: { app: "chat", by: "person" } }));
      rig.desk.runEnded("r1");
      await owed();
      rig.clock.at = afterClose(DAY);
      await rig.desk.alarm();
      await rig.settled();
      expect(rig.asked.filter((call) => call.kind === "day")).toHaveLength(1);
    });
  });
});

describe("the seam the object calls when an import ends", () => {
  const told: { readonly brought: number; readonly said?: string; readonly source?: string }[] = [];
  const lined: ImportWrite[] = [];
  const wrote: { readonly source: string; readonly began?: number; readonly ended: number }[] = [];

  class Locked extends Error {}

  /** The seam over a source that stores `at` (what `ImportStatusDesk.end` would have stored for it), counting `brought` facts. */
  function host(at: HeldImport, brought: number, over: Partial<ImportEndHost> = {}): ImportEndHost {
    told.length = 0;
    lined.length = 0;
    wrote.length = 0;
    const status: SourceStatus = statusOf(at, brought);
    return {
      ready: () => true,
      locked: (error) => error instanceof Locked,
      told: async (end) => {
        told.push(end);
        return end.said === undefined ? "none" : "said";
      },
      status: async () => status,
      write: async (end) => {
        wrote.push(end);
        return status;
      },
      line: async (each) => {
        lined.push(each);
        return "written";
      },
      ...over,
    };
  }

  it("tells Sylo's own message the number the stored status carries, the number the Journal line carries (26 writes, one faded, says 25)", async () => {
    await endImport(host(held(), 25), { runId: RUN, source: SOURCE, kept: 26, read: 30, failed: false, at: AT });
    expect(told).toEqual([{ brought: 25, said: "All done! Your memories are in your Mepedia.", source: SOURCE }]);
    expect(lined).toMatchObject([{ runId: RUN, source: SOURCE, status: { phase: "brought", line: "25 new facts", counts: { facts: 25 } } }]);
  });

  it("says a repeat as the screens say it (G11, the words): the status line of an import whose every message was read before", async () => {
    await endImport(host(repeat(20), 0), { runId: RUN, source: SOURCE, kept: 0, read: 20, failed: false, at: AT });
    expect(told).toEqual([{ brought: 0, said: "Nothing new. You brought in these 20 messages on Oct 15.", source: SOURCE }]);
    await endImport(host(repeat(20, 20), 0), { runId: RUN, source: SOURCE, kept: 0, read: 20, failed: false, at: AT });
    expect(told).toEqual([{ brought: 0, said: "Nothing kept. These 20 messages were in an import you forgot.", source: SOURCE }]);
  });

  it("writes the end's reading once, with the status, and does not write it again for an end already written (E1)", async () => {
    const reading = extraction({});
    const ended = { runId: RUN, source: SOURCE, kept: 26, read: 30, failed: false, at: AT + MIN, began: AT, extraction: reading, written: false };
    const done = await endImport(host(held(), 26), ended);
    expect(done).toEqual({ done: true, told: true, written: true });
    expect(wrote).toEqual([{ source: SOURCE, extraction: reading, began: AT, ended: AT + MIN }]);
    await endImport(host(held(), 26), { ...ended, written: true });
    expect(wrote).toEqual([]);
  });

  it("tells the message for a task's lines from what it kept, with no source and no line", async () => {
    await endImport(host(held(), 25), { runId: RUN, kept: 26, read: 26, failed: false, at: AT });
    expect(told).toEqual([{ brought: 26, said: "All done! Your memories are in your Mepedia." }]);
    expect(lined).toEqual([]);
    await endImport(host(held(), 25), { runId: RUN, kept: 0, read: 26, failed: true, at: AT });
    expect(told).toEqual([{ brought: 0, said: "I couldn't read that just now. You can try it again from Mepedia." }]);
  });

  it("writes no line for an import that did not end done: stopped by the person, cut by the allowance, or failed (G6)", async () => {
    for (const over of [{ cut: "person" as const }, { cut: "spend" as const }, { cut: "keys" as const }]) {
      const stopped = held({ extraction: extraction({}, { state: "stopped", ...over }) });
      await endImport(host(stopped, 3), { runId: RUN, source: SOURCE, kept: 3, read: 3, failed: false, at: AT });
      expect(lined).toEqual([]);
      expect(told).toHaveLength(1);
    }
    const failed = held({ extraction: extraction({}, { state: "stopped", done: 0, facts: 0 }) });
    await endImport(host(failed, 0), { runId: RUN, source: SOURCE, kept: 0, read: 0, failed: true, at: AT });
    expect(lined).toEqual([]);
    expect(told).toMatchObject([{ said: "I couldn't read that just now. You can try it again from Mepedia." }]);
  });

  it("writes no line and says nothing of its own for a source that is gone or forgotten", async () => {
    await endImport(host(held(), 0, { status: async () => undefined }), { runId: RUN, source: SOURCE, kept: 1, read: 1, failed: false, at: AT });
    expect(lined).toEqual([]);
    expect(told).toEqual([{ brought: 1, source: SOURCE }]);
    const gone = held({ state: "forgotten" });
    await endImport(host(gone, 0), { runId: RUN, source: SOURCE, kept: 1, read: 1, failed: false, at: AT });
    expect(lined).toEqual([]);
    // and a reading that failed for a source erased or forgotten meanwhile says nothing either
    await endImport(host(held(), 0, { status: async () => undefined }), { runId: RUN, source: SOURCE, kept: 0, read: 0, failed: true, at: AT });
    expect(told).toEqual([{ brought: 0, source: SOURCE }]);
    await endImport(host(gone, 0), { runId: RUN, source: SOURCE, kept: 0, read: 0, failed: true, at: AT });
    expect(told).toEqual([{ brought: 0, source: SOURCE }]);
  });

  it("keeps an end owed that landed inside a forget, and says it when the forget is refused and the status is settled again (E4)", async () => {
    const forgetting: SourceStatus = { phase: "forgetting", title: "Forgetting…", line: "Forgetting…", quiet: true };
    const ended = { runId: RUN, source: SOURCE, kept: 26, read: 30, failed: false, at: AT, extraction: extraction({}), written: false };
    const inside = await endImport(host(held(), 26, { write: async () => forgetting, status: async () => forgetting }), ended);
    // written, but not told and not lined: nothing was said of an import that may be about to be forgotten
    expect(inside).toEqual({ done: false, told: false, written: true });
    expect(told).toEqual([]);
    expect(lined).toEqual([]);
    // the forget was refused: the settled status is back, and the next run of the owed end says it and lines it
    const after = await endImport(host(held(), 26), { ...ended, written: true });
    expect(after).toEqual({ done: true, told: true, written: true });
    expect(told).toEqual([{ brought: 26, said: "All done! Your memories are in your Mepedia.", source: SOURCE }]);
    expect(lined).toHaveLength(1);
    // the forget went through: the tombstone's status has nothing to say, and the end is done
    const forgotten = statusOf(held({ state: "forgotten" }), 0);
    const gone = await endImport(host(held(), 0, { status: async () => forgotten }), { ...ended, written: true });
    expect(gone).toEqual({ done: true, told: true, written: true });
    expect(told).toEqual([{ brought: 26, source: SOURCE }]);
    expect(lined).toEqual([]);
  });

  it("keeps the end owed, with the error, for a failure that is not the keys; and without the keys leaves everything undone", async () => {
    const broke = await endImport(
      host(held(), 7, {
        status: async () => {
          throw new Error("storage");
        },
      }),
      { runId: RUN, source: SOURCE, kept: 7, read: 7, failed: false, at: AT },
    );
    expect(broke).toMatchObject({ done: false, told: false, error: expect.any(Error) });
    expect(told).toEqual([]);
    const away = await endImport(host(held(), 7, { ready: () => false }), {
      runId: RUN,
      source: SOURCE,
      kept: 7,
      read: 7,
      failed: false,
      at: AT,
      extraction: extraction({}),
      written: false,
    });
    expect(away).toEqual({ done: false, told: false, written: false });
    expect(wrote).toEqual([]);
  });
});

describe("what an import brought (G7, the edge half)", () => {
  it("is the notes that exist, are not faded, and cite the source first: 26 first-cited notes with one faded is 25", () => {
    const first = Array.from({ length: 26 }, (_, index) => ({ sources: [{ source: SOURCE }], ...(index === 3 ? { faded: true } : {}) }));
    const said = [{ sources: [{ source: "o".repeat(22) }, { source: SOURCE }] }, { sources: [{ source: "o".repeat(22) }] }, {}];
    expect(importBrought([...first, ...said], SOURCE)).toBe(25);
    expect(importBrought([], SOURCE)).toBe(0);
  });

  it("says its words, once, on the person's own days (the stored status)", () => {
    const words = (over: HeldImport, brought: number, day = "2025-03-02") => statusOf(over, brought, day);
    expect(words(held(), 1).line).toBe("1 new fact");
    expect(words(held(), 26).line).toBe("26 new facts");
    expect(words(repeat(20), 0).line).toBe("Nothing new. You brought in these 20 messages on Mar 2, 2025.");
    expect(words(repeat(20, 20), 0).line).toBe("Nothing kept. These 20 messages were in an import you forgot.");
    expect(words(held({ extraction: extraction({}, { same: 3, facts: 0 }) }), 0).line).toBe("Nothing new. It was all there already.");
    expect(words(held({ extraction: extraction({}, { facts: 0 }) }), 0).line).toBe("Nothing here was about you");
    // a reading that wrote facts which have since gone kept none of them
    expect(words(held({ extraction: extraction({}, { facts: 10 }) }), 0).line).toBe("None of its facts are kept now.");
    expect(words({ from: "claude", extraction: extraction() }, 0).title).toBe("Imported from Claude");
    expect(words({ from: "file", extraction: extraction({}) }, 0).title).toBe("Imported your history");
    expect(words({ from: "unknown", extraction: extraction() }, 0).title).toBe("Imported a paste");
  });
});

describe("a line follows the state (G10)", () => {
  const X = "x".repeat(22);
  const R = "r".repeat(22);
  const Y = "y".repeat(22);

  async function lines(rig: Parameters<Parameters<typeof withRig>[2]>[0]): Promise<string[]> {
    return (await forDay(rig)).map((each) => `${each.ask} | ${each.done}`).sort();
  }

  it("takes a forgotten import's line, says a repeat that rested on it as nothing kept, and says another's count as the status now stores it, with no model", async () => {
    await withRig("import-w-follow", night, async (rig) => {
      rig.imports.held.set(X, stored(held(), 5));
      rig.imports.held.set(R, stored(repeat(20), 0));
      rig.imports.held.set(Y, stored(held(), 5));
      await rig.desk.writeImport(line({ source: X, runId: "run-x", status: statusOf(held(), 5) }));
      await rig.desk.writeImport(line({ source: R, runId: "run-r", status: statusOf(repeat(20), 0) }));
      await rig.desk.writeImport(line({ source: Y, runId: "run-y", status: statusOf(held(), 5) }));
      expect(await lines(rig)).toHaveLength(3);
      const before = await forDay(rig);
      const rId = before.find((each) => each.done === "Nothing new. You brought in these 20 messages on Oct 15.")?.id;
      // X is forgotten: R rested on it, and two of Y's facts were faded meanwhile (the status desk settled them)
      rig.imports.held.set(X, {
        state: "forgotten",
        from: "chatgpt",
        extraction: extraction({}),
        deletedAt: AT,
        status: { phase: "forgotten", title: "Forgotten", quiet: true },
      });
      rig.imports.held.set(R, stored(repeat(20, 20), 0));
      rig.imports.held.set(Y, stored(held(), 3));
      rig.frames.length = 0;
      await rig.desk.importsMoved([X, R]);
      await rig.desk.importsMoved("all");
      const after = await forDay(rig);
      expect(after.map((each) => each.done).sort()).toEqual(["3 new facts", "Nothing kept. These 20 messages were in an import you forgot."]);
      // R's line is the same item, said again in place (its day and time stay)
      expect(after.find((each) => each.id === rId)).toBeDefined();
      expect(rig.asked).toEqual([]);
      expect(rig.changed().flatMap((frame) => frame.days)).toContain(DAY);
    });
  });

  it("says nothing twice: lines that are already as the state says them are not written again", async () => {
    await withRig("import-w-follow-same", night, async (rig) => {
      rig.imports.held.set(Y, stored(held(), 5));
      await rig.desk.writeImport(line({ source: Y, runId: "run-y", status: statusOf(held(), 5) }));
      rig.frames.length = 0;
      await rig.desk.importsMoved("all");
      expect(rig.changed()).toEqual([]);
      expect(await lines(rig)).toEqual(["Imported your ChatGPT history | 5 new facts"]);
    });
  });

  it("reads only the stored status: it counts no note, and leaves the line of an import not read to the end to the run that ends it, and takes the line of a source that is gone", async () => {
    await withRig("import-w-follow-gone", night, async (rig) => {
      rig.imports.held.set(Y, stored(held(), 5));
      rig.imports.held.set(X, stored(held(), 5));
      await rig.desk.writeImport(line({ source: Y, runId: "run-y", status: statusOf(held(), 5) }));
      await rig.desk.writeImport(line({ source: X, runId: "run-x", status: statusOf(held(), 5) }));
      const going = held({ extraction: extraction({}, { state: "reading" }) });
      rig.imports.held.set(Y, stored(going, 0));
      rig.imports.held.delete(X);
      await rig.desk.importsMoved("all");
      expect(await lines(rig)).toEqual(["Imported your ChatGPT history | 5 new facts"]);
    });
  });
});
