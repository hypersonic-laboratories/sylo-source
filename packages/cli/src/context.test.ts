// The probe cases on Node with the fake context. apps/edge runs the same cases in workerd with the Durable Object's context.
import { describe, expect, test } from "vitest";
import { CommandError } from "./command.ts";
import { NO_APPROVALS, NO_BROWSER, NO_BROWSER_READS, NO_CARDS, NO_CONNECTORS, NO_HANDS, NO_SEARCH } from "./context.ts";
import { PROBE_CASES, PROBE_NOW, runProbe } from "./context-probe.ts";
import { fakeContext, memoryNotes } from "./testing.ts";

const RUN = new AbortController().signal;

describe("handlers on Node with the fake context", () => {
  test.for(PROBE_CASES)("$name", async (probe) => {
    const fake = fakeContext({ now: PROBE_NOW, ...(probe.web === undefined ? {} : { web: probe.web }), results: probe.results ?? [] });
    expect(await runProbe(probe, fake.ctx, RUN)).toEqual(probe.steps.map((step) => step.answer));
    expect(fake.fetched).toEqual(probe.fetched ?? []);
    expect(fake.searched.map((request) => request.query)).toEqual(probe.searched ?? []);
    expect(fake.asked.map((card) => card.title)).toEqual(probe.asked ?? []);
  });
});

describe("what a host has before the real services", () => {
  test.for([
    [
      "approvals",
      () => NO_APPROVALS.propose({ namespace: "mail", action: "send", kind: "send", members: { to: ["ana@example.com"], text: "Hi" }, connection: "c" }, RUN),
      "not_allowed",
    ],
    ["connectors", () => NO_CONNECTORS.connection({ namespace: "mail", level: "read" }, RUN), "not_connected"],
    ["browser", () => NO_BROWSER.call({ op: "open", args: { url: "https://example.com/" } }, { signal: RUN }), "not_allowed"],
    ["browser reads", () => NO_BROWSER_READS.read("https://example.com/", { signal: RUN }), "unavailable"],
    ["cards", () => NO_CARDS.ask({ title: "Which day?", options: [{ id: "a", label: "Friday" }], multiple: false }, RUN), "not_allowed"],
    ["search", () => NO_SEARCH.search({ query: "hedgehogs", limit: 5, sites: [] }, RUN), "unavailable"],
  ] as const)("%s fail as an error the model can read", async ([, use, code]) => {
    const error = await use().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ error: { code } });
  });
});

describe("hands where no Mac can connect", () => {
  test("list no Mac", async () => {
    expect(await NO_HANDS.macs()).toEqual([]);
  });

  test.for([
    ["call", () => NO_HANDS.call({ op: "messages_send", args: { to: "+15555550100", text: "Lunch at 1?" } }, { signal: RUN, key: "run-1:2:0" })],
    ["choose", () => NO_HANDS.use("Ana's MacBook Air")],
  ] as const)("refuse to %s one as not connected, in fixed words that echo nothing given", async ([, use]) => {
    const error = await use().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ error: { code: "not_connected", message: "No Mac is connected." } });
    expect(JSON.stringify(error)).not.toMatch(/Lunch|Ana|5555/);
  });

  test("refuse to wait, since no Mac would ever come", async () => {
    const error = await NO_HANDS.waitForMac(60, RUN).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ error: { code: "not_allowed", message: "Waiting for a Mac isn't available here." } });
  });
});

describe("the memory note store", () => {
  test("lists by page and searches, newest first", async () => {
    const notes = memoryNotes();
    for (const text of ["Dentist Friday", "Call Ana", "dentist bill"]) {
      await notes.add(text, PROBE_NOW);
    }
    expect((await notes.list({ limit: 2, offset: 0 })).map((note) => note.text)).toEqual(["dentist bill", "Call Ana"]);
    expect((await notes.list({ limit: 2, offset: 2 })).map((note) => note.text)).toEqual(["Dentist Friday"]);
    expect((await notes.search("DENTIST", 5)).map((note) => note.id)).toEqual([3, 1]);
    expect(await notes.search("nothing", 5)).toEqual([]);
  });

  test("changes a note only at the version expected, removes by id, and gives no id twice, as the loop's store does", async () => {
    const notes = memoryNotes([{ at: 1, text: "Call the plumber", by: "import" }]);
    const kept = await notes.add("Dentist Friday", PROBE_NOW, { topic: "Health" });
    expect(kept).toEqual({ id: 2, at: PROBE_NOW, by: "sylo", text: "Dentist Friday", topic: "Health", version: 1 });
    expect(await notes.list({ limit: 5, offset: 0, before: 2 })).toEqual([{ id: 1, at: 1, by: "import", text: "Call the plumber", version: 1 }]);

    const edited = await notes.edit(2, 1, { text: "Dentist Monday" }, PROBE_NOW + 5, "sylo");
    const now = { id: 2, at: PROBE_NOW, by: "sylo", text: "Dentist Monday", changed: PROBE_NOW + 5, topic: "Health", version: 2 };
    expect(edited).toEqual({ outcome: "done", note: now, was: kept });
    // From the version it had, nothing changes and the note comes back as it is; the same words again change nothing either.
    expect(await notes.edit(2, 1, { text: "Dentist Tuesday" }, PROBE_NOW + 6, "sylo")).toEqual({ outcome: "changed", note: now });
    expect(await notes.edit(2, 2, { text: "Dentist Monday", topic: "Health" }, PROBE_NOW + 6, "sylo")).toEqual({ outcome: "done", note: now });
    // A topic alone leaves who wrote the words, and when; an empty one takes it away.
    const untitled = await notes.edit(1, 1, { topic: "Home" }, PROBE_NOW + 7, "sylo");
    expect(untitled).toMatchObject({ outcome: "done", note: { by: "import", topic: "Home", version: 2 } });
    expect(await notes.edit(1, 2, { topic: "" }, PROBE_NOW + 8, "sylo")).toMatchObject({ outcome: "done", note: { version: 3 } });
    expect((await notes.list({ limit: 1, offset: 1 }))[0]).toEqual({ id: 1, at: 1, by: "import", text: "Call the plumber", version: 3 });

    const gone = { id: 1, version: 4, was: { id: 1, at: 1, by: "import", text: "Call the plumber", version: 3 } };
    // Only at the version named: from another, it stays, and is answered as it is. With one of several at another version, none goes.
    const asItIs = { id: 1, at: 1, by: "import", text: "Call the plumber", version: 3 };
    expect(await notes.removeSeen([{ id: 1, version: 2 }], PROBE_NOW)).toEqual({ outcome: "changed", notes: [asItIs] });
    expect(
      await notes.removeSeen(
        [
          { id: 2, version: 2 },
          { id: 1, version: 2 },
        ],
        PROBE_NOW,
      ),
    ).toEqual({ outcome: "changed", notes: [asItIs] });
    expect((await notes.list({ limit: 5, offset: 0 })).map((note) => note.id)).toEqual([2, 1]);
    expect(
      await notes.removeSeen(
        [
          { id: 1, version: 3 },
          { id: 7, version: 1 },
        ],
        PROBE_NOW,
      ),
    ).toEqual({ outcome: "done", removed: [gone] });
    expect(await notes.removeSeen([{ id: 1, version: 3 }], PROBE_NOW)).toEqual({ outcome: "done", removed: [] });
    expect(await notes.edit(1, 3, { text: "Back" }, PROBE_NOW, "sylo")).toEqual({ outcome: "gone" });
    expect((await notes.list({ limit: 5, offset: 0 })).map((note) => note.id)).toEqual([2]);
    await notes.removeSeen([{ id: 2, version: 2 }], PROBE_NOW);
    expect((await notes.add("A new note", PROBE_NOW)).id).toBe(3);
  });
});
