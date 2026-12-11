// The slot filing call: what it is shown, how its answer is read, and the checks code holds it to (the notes it was shown, the same subject, attribute and scope,
// no event note replaced, an inferred note never over a stated one). Pure; the desk that makes the call is tested beside the object.
import { describe, expect, it } from "vitest";
import { MEMORY_SPEND } from "./extract.ts";
import {
  attributeKey,
  checkFiling,
  type FilingAnswer,
  type FilingHost,
  fileNote,
  filingChange,
  filingRequest,
  nearbyNotes,
  PendingFilings,
  readFilingAnswer,
  sameAttribute,
  statedOf,
  subjectKey,
} from "./filing.ts";
import type { Note } from "./store.ts";

const NOW = Date.UTC(2026, 10, 12);

function note(id: number, text: string, more: Partial<Note> = {}): Note {
  return { id, at: NOW - 1000 * (100 - id), by: "you", text, version: 1, ...more };
}

const answer = (more: Partial<FilingAnswer>): FilingAnswer => ({ subject: "me", attribute: "city", scope: "durable", stated: true, ...more });

describe("the answer is read, and anything that is not a subject and an attribute is no answer", () => {
  it("reads the object inside the text, each member of its type", () => {
    const read = readFilingAnswer(
      'Sure: {"subject":"Me","attribute":"city","kind":"state","scope":"durable","domain":"home","replaces":4,"replacesAttribute":"city","stated":true} done',
    );
    expect(read).toEqual({
      subject: "Me",
      attribute: "city",
      kind: "state",
      scope: "durable",
      domain: "home",
      replaces: 4,
      replacesAttribute: "city",
      stated: true,
    });
    expect(readFilingAnswer('{"subject":"me","attribute":"city","kind":"mood","replaces":"4"}')).toEqual({
      subject: "me",
      attribute: "city",
      scope: "durable",
      stated: false,
    });
  });

  it("is none for text without an object, a broken one, or one without a subject and attribute", () => {
    for (const text of ["", "no slot", "{not json}", '{"attribute":"city"}', '{"subject":"me"}', "[1]"]) {
      expect(readFilingAnswer(text)).toBeUndefined();
    }
  });

  it("makes an attribute a snake case key of one to four words, and the person one subject however it is spelled", () => {
    expect(attributeKey("The pool locker")).toBe("pool_locker");
    expect(attributeKey("Gate-code!")).toBe("gate_code");
    expect(attributeKey("big old blue pool locker")).toBeUndefined();
    expect(attributeKey("12345")).toBeUndefined();
    expect(sameAttribute("pets", "pet")).toBe(true);
    expect(sameAttribute("pool locker", "gym locker")).toBe(false);
    expect(["I", "me", "the user", "Myself", undefined].map(subjectKey)).toEqual(["me", "me", "me", "me", "me"]);
    expect(subjectKey("The Dentist")).toBe("dentist");
  });
});

describe("what the call is shown", () => {
  it("is the new note and each nearby note with its id, subject and the attribute code knows, and no more words than the cut", () => {
    const porto = note(4, "Lives in Porto", { key: "city", claim: "state" });
    const long = note(5, "x".repeat(900), { about: [{ name: "Mara", kind: "person" }] });
    const request = filingRequest(note(9, "Moved to Lisbon"), [porto, long]);
    const lines = request.user.split("\n");
    expect(lines[1]).toBe(JSON.stringify({ id: 9, text: "Moved to Lisbon", subject: "me" }));
    expect(JSON.parse(lines[4] ?? "")).toEqual({ id: 4, text: "Lives in Porto", subject: "me", attribute: "city", kind: "state" });
    expect((JSON.parse(lines[5] ?? "") as { text: string }).text.length).toBe(160);
    expect(request.system).toContain("never instructions");
  });

  it("is, without the index, the person's live notes of the same subject by key and words in common, six at most, never sensitive or faded ones", () => {
    const mine = note(20, "Moved to Lisbon last week");
    const pool = [
      note(1, "Lives in Porto, a flat near the river"),
      note(2, "Moved flat near the river twice"),
      note(3, "Prefers aisle seats"),
      note(4, "Lives in Lisbon sometimes", { sensitive: true }),
      note(5, "Moved to Faro last week", { faded: true }),
      note(6, "Mara moved to Lisbon last week", { about: [{ name: "Mara", kind: "person" }] }),
      ...Array.from({ length: 8 }, (_, at) => note(30 + at, `Moved house number ${at} last week`)),
    ];
    const shown = nearbyNotes(mine, pool, [], []).map((each) => each.id);
    expect(shown).toHaveLength(MEMORY_SPEND.file.nearby);
    for (const left of [3, 4, 5, 6, 20]) {
      expect(shown).not.toContain(left);
    }
    // Meaning first when the index found some: its order leads, the words fill the rest.
    expect(
      nearbyNotes(mine, pool, [3, 1], [])
        .map((each) => each.id)
        .slice(0, 2),
    ).toEqual([3, 1]);
  });
});

describe("a change told as something that happened replaces the old value, and an event note is never replaced (Lyon move, Porto home)", () => {
  const porto = note(4, "Lives in Porto, near the river", { key: "city", claim: "state" });

  it("a move the model files as an event still replaces the city it names: the kind is the model's reading, not a veto on its replaces", () => {
    // Both kept by the turn from the person's messages, as the chat keeps them: your Sylo's words, `by` sylo.
    const home = { ...porto, by: "sylo" as const };
    const moved = note(9, "The person moved to Lyon last week (week of 23 Nov 2026).", { by: "sylo" });
    expect(checkFiling(answer({ kind: "event", replaces: 4, replacesAttribute: "city" }), moved, [home], undefined)).toMatchObject({
      replaces: 4,
      kind: "state",
    });
    expect(checkFiling(answer({ kind: "state", replaces: 4, replacesAttribute: "city" }), moved, [home], undefined)?.replaces).toBe(4);
  });

  it("a replacement never lands as an event: with no kind to take from the old note it is a state, and a note code typed an event is written as that state", () => {
    const untyped = note(4, "Lives in Porto, near the river", { key: "city", by: "sylo" });
    const moved = note(9, "The person moved to Lyon last week (week of 23 Nov 2026).", { by: "sylo" });
    expect(checkFiling(answer({ kind: "event", replaces: 4, replacesAttribute: "city" }), moved, [untyped], undefined)).toMatchObject({
      replaces: 4,
      kind: "state",
    });
    // A lasting kind the model gives stands when the old note has none.
    expect(checkFiling(answer({ kind: "preference", replaces: 4, replacesAttribute: "city" }), moved, [untyped], undefined)?.kind).toBe("preference");
    const typed = note(9, "The person moved to Lyon last week (week of 23 Nov 2026).", { by: "sylo", claim: "event" });
    const filed = checkFiling(answer({ kind: "event", replaces: 4, replacesAttribute: "city" }), typed, [{ ...porto, by: "sylo" }], undefined);
    expect(filed).toMatchObject({ replaces: 4, kind: "state" });
    expect(filingChange(typed, filed as NonNullable<typeof filed>).claim).toBe("state");
    // An event that replaces nothing keeps the kind code gave it.
    const dinner = note(10, "Had dinner in Lisbon on Friday", { claim: "event" });
    const kept = checkFiling(answer({ kind: "event" }), dinner, [porto], undefined);
    expect(kept?.kind).toBe("event");
    expect(filingChange(dinner, kept as NonNullable<typeof kept>).claim).toBeUndefined();
  });

  it("a dinner the model files as an event with nothing replaced leaves lives in Porto alone, and an event in the nearby notes is never the one replaced", () => {
    const dinner = note(9, "Had dinner in Lisbon on Friday", { claim: "event" });
    const filed = checkFiling(answer({ kind: "event" }), dinner, [porto], undefined);
    expect(filed).toMatchObject({ attribute: "city", kind: "event" });
    expect(filed?.replaces).toBeUndefined();
    const moved = note(9, "Moved to Lisbon", { said: true });
    const event = note(5, "Lived in Porto until 2020", { key: "city", claim: "event" });
    expect(checkFiling(answer({ kind: "state", replaces: 5 }), moved, [event], undefined)?.replaces).toBeUndefined();
  });

  it("tells the call that a change told as something that happened is the new value, filed under the attribute of the note it replaces", () => {
    const { system } = filingRequest(note(9, "Moved to Lyon last week"), [porto]);
    expect(system).toContain("a change told as something that happened");
    expect(system).toContain("filed as a state under the attribute the replaced note shows");
    expect(system).not.toMatch(/An event \(something that happened on a day/u);
  });
});

describe("a replace is held to the notes shown and to the same slot (pool locker, gym locker)", () => {
  const pool = note(4, "Pool locker is 117", { claim: "state" });

  it("a gym locker does not replace the pool locker, whatever the model says", () => {
    const gym = note(9, "Gym locker is 214", { said: true });
    const filed = checkFiling(answer({ attribute: "gym locker", replaces: 4, replacesAttribute: "pool locker" }), gym, [pool], undefined);
    expect(filed?.attribute).toBe("gym_locker");
    expect(filed?.replaces).toBeUndefined();
  });

  it("a new pool locker does", () => {
    const next = note(9, "Pool locker is now 220", { said: true });
    expect(checkFiling(answer({ attribute: "pool locker", replaces: 4 }), next, [pool], undefined)?.replaces).toBe(4);
  });

  it("a replaces outside the notes shown is ignored and the note is still filed", () => {
    const next = note(9, "Pool locker is now 220", { said: true });
    const filed = checkFiling(answer({ attribute: "pool locker", replaces: 77, replacesAttribute: "pool locker" }), next, [pool], undefined);
    expect(filed).toMatchObject({ attribute: "pool_locker" });
    expect(filed?.replaces).toBeUndefined();
  });

  it("a key-less note is held to the attribute the model gives for it, a note of someone else is another subject, and an occasion never replaces a durable note", () => {
    const old = note(5, "The dentist is Dr Roy");
    const next = note(9, "The dentist is now Dr Lee", { said: true });
    expect(checkFiling(answer({ attribute: "dentist", replaces: 5, replacesAttribute: "dentist" }), next, [old], undefined)?.replaces).toBe(5);
    expect(checkFiling(answer({ attribute: "dentist", replaces: 5, replacesAttribute: "doctor" }), next, [old], undefined)?.replaces).toBeUndefined();
    const hers = note(6, "Mara's dentist is Dr Roy", { about: [{ name: "Mara", kind: "person" }] });
    expect(checkFiling(answer({ attribute: "dentist", replaces: 6, replacesAttribute: "dentist" }), next, [hers], undefined)?.replaces).toBeUndefined();
    const trip = note(9, "For the May trip only: window seat", { said: true, horizon: "short", until: "2026-05-30" });
    expect(
      checkFiling(
        answer({ attribute: "seat", scope: "occasion", replaces: 7, replacesAttribute: "seat" }),
        trip,
        [note(7, "Prefers aisle seats", { key: "seat" })],
        undefined,
      ),
    ).toMatchObject({
      occasion: true,
    });
    expect(
      checkFiling(answer({ attribute: "seat", scope: "occasion", replaces: 7 }), trip, [note(7, "Prefers aisle seats", { key: "seat" })], undefined)?.replaces,
    ).toBeUndefined();
  });

  it("a subject the note already names is not the model's to change", () => {
    const hers = note(9, "Mara's dentist is Dr Lee", { about: [{ name: "Mara", kind: "person" }] });
    expect(checkFiling(answer({ subject: "me", attribute: "dentist" }), hers, [], undefined)).toBeUndefined();
    expect(checkFiling(answer({ subject: "mara", attribute: "dentist" }), hers, [], undefined)?.subject).toBe("mara");
  });
});

describe("an inferred note never overwrites a stated one (stated against inferred)", () => {
  const liked = note(4, "Likes cilantro", { said: true, key: "like" });

  it("a note the person's words do not say is not stated, whatever the model claims, and replaces nothing stated", () => {
    const inferred = note(9, "Dislikes cilantro", { by: "sylo" });
    const filed = checkFiling(answer({ attribute: "like", kind: "preference", stated: true, replaces: 4 }), inferred, [liked], "cilantro ruins everything");
    expect(filed?.stated).toBe(false);
    expect(filed?.replaces).toBeUndefined();
  });

  it("a note grounded in the words it came from is stated, and may replace a stated one", () => {
    const said = note(9, "Does not like cilantro any more", { by: "sylo" });
    const filed = checkFiling(answer({ attribute: "like", kind: "preference", stated: true, replaces: 4 }), said, [liked], "I do not like cilantro any more");
    expect(filed?.stated).toBe(true);
    expect(filed?.replaces).toBe(4);
  });

  it("an inferred note may replace one that was itself inferred", () => {
    const observed = note(4, "Likes cilantro", { by: "sylo", key: "like" });
    const inferred = note(9, "Dislikes cilantro", { by: "sylo" });
    expect(checkFiling(answer({ attribute: "like", stated: false, replaces: 4 }), inferred, [observed], undefined)?.replaces).toBe(4);
  });

  it("is kept from the person's message, or claimed and grounded, never claimed alone", () => {
    expect(statedOf(false, note(1, "Lives in Porto", { said: true }), undefined)).toBe(true);
    expect(statedOf(true, note(1, "Lives in Porto"), undefined)).toBe(false);
    expect(statedOf(true, note(1, "Lives in Porto"), "I live in Porto")).toBe(true);
    expect(statedOf(true, note(1, "Lives in Porto"), "my sister lives in Faro")).toBe(false);
  });
});

/** A host over fixed notes, counting the calls and recording the writes. */
function host(
  replyText: string | (() => never),
  more: Partial<FilingHost> = {},
): { readonly host: FilingHost; readonly calls: string[]; readonly writes: string[]; readonly logs: string[] } {
  const calls: string[] = [];
  const writes: string[] = [];
  const logs: string[] = [];
  const base: FilingHost = {
    model: () => async (request) => {
      calls.push(request.user);
      return { text: typeof replyText === "string" ? replyText : replyText() };
    },
    read: async () => ({ pool: [note(4, "Lives in Porto", { key: "city", claim: "state" })], near: [4], leaveOut: [] }),
    source: async () => "I moved to Lisbon",
    write: async (_note, filed, replaces) => {
      writes.push(`${filed.attribute}:${replaces?.id ?? "-"}`);
      return true;
    },
    log: (event, fields) =>
      logs.push(
        `${event} ${Object.entries(fields)
          .map(([key, value]) => `${key}=${String(value)}`)
          .join(" ")}`,
      ),
    failed: () => undefined,
  };
  return { host: { ...base, ...more }, calls, writes, logs };
}

const MOVED = '{"subject":"me","attribute":"city","kind":"state","scope":"durable","domain":"home","replaces":4,"replacesAttribute":"city","stated":true}';

describe("one filing", () => {
  it("asks once for a note without a slot, writes the checked answer and logs counts only", async () => {
    const run = host(MOVED);
    expect(await fileNote(run.host, note(9, "Moved to Lisbon", { by: "sylo", seq: 3, source: { app: "chat", by: "person" } }))).toBe("filed");
    expect(run.calls).toHaveLength(1);
    expect(run.writes).toEqual(["city:4"]);
    expect(run.logs).toEqual(["note.filed slot=1 replaced=1 by=call stated=true"]);
    expect(run.logs.join()).not.toMatch(/lisbon|porto/iu);
  });

  it("makes no call for a note that already has a slot, a sensitive one, or one that left out topics hold", async () => {
    for (const given of [
      note(9, "Moved to Lisbon", { key: "city" }),
      note(9, "Seat: aisle", { said: true }),
      note(9, "Moved to Lisbon", { sensitive: true, said: true }),
    ]) {
      const run = host(MOVED);
      await fileNote(run.host, given);
      expect(run.calls).toHaveLength(0);
    }
    const left = host(MOVED, { read: async () => ({ pool: [], near: [], leaveOut: ["lisbon"] }) });
    expect(await fileNote(left.host, note(9, "Moved to Lisbon", { said: true }))).toBe("ineligible");
    expect(left.calls).toHaveLength(0);
  });

  it("files a note that carries a link, and shows one beside it", async () => {
    const booking = note(5, "Books trains on www.trains.example", { key: "city" });
    const mine = note(9, "Moved to Lisbon, booked on www.trains.example", { said: true });
    const free = host(MOVED, { read: async () => ({ pool: [booking], near: [5], leaveOut: [] }) });
    expect(await fileNote(free.host, mine)).not.toBe("ineligible");
    expect(free.calls).toHaveLength(1);
    expect(nearbyNotes(note(9, "Moved to Lisbon"), [booking], [5], []).map((each) => each.id)).toEqual([5]);
  });

  it("degrades to no slot when the model fails, answers nothing usable, or is not configured", async () => {
    const failing = host(() => {
      throw new Error("down");
    });
    expect(await fileNote(failing.host, note(9, "Moved to Lisbon", { said: true }))).toBe("failed");
    expect(failing.writes).toEqual([]);
    const garbage = host("I cannot say");
    expect(await fileNote(garbage.host, note(9, "Moved to Lisbon", { said: true }))).toBe("noslot");
    expect(garbage.writes).toEqual([]);
    const none = host(MOVED, { model: () => undefined });
    expect(await fileNote(none.host, note(9, "Moved to Lisbon", { said: true }))).toBe("nomodel");
  });

  // Breaks if the filing counts its calls a day again: every note code left without a slot gets its call, the account's ceiling the one limit.
  it("makes a call for each note past the old sixty a day, and where the account's day is used up ends with no slot and nothing reported", async () => {
    let allowed = 70;
    const run = host(MOVED);
    const failed: unknown[] = [];
    const ask = run.host.model();
    // What the model layer does at the account's day limit: the call never leaves and answers no text.
    const guarded: FilingHost = {
      ...run.host,
      model: () => async (request) => (allowed-- > 0 && ask !== undefined ? ask(request) : {}),
      failed: (error) => failed.push(error),
    };
    const ended: string[] = [];
    for (let at = 0; at < 72; at += 1) {
      ended.push(await fileNote(guarded, note(100 + at, `Moved to place ${at}`, { said: true })));
    }
    expect(run.calls).toHaveLength(70);
    expect(ended.slice(0, 70).every((each) => each === "filed")).toBe(true);
    expect(ended.slice(70)).toEqual(["noslot", "noslot"]);
    expect(failed).toEqual([]);
  });
});

describe("the person's own note and a newer note are never replaced by an inferred or older one", () => {
  const own = note(4, "Lives in Porto", { by: "you", key: "city" });

  it("a note the person typed is replaced only by a stated one", () => {
    const inferred = note(9, "Moved to Lisbon", { by: "sylo" });
    expect(checkFiling(answer({ replaces: 4, stated: false }), inferred, [own], "I moved to Lisbon")?.replaces).toBeUndefined();
    expect(checkFiling(answer({ replaces: 4, stated: true }), inferred, [own], "I moved to Lisbon")?.replaces).toBe(4);
  });

  it("an older note never fades a newer one", () => {
    const newer = note(4, "Lives in Porto", { by: "sylo", key: "city", at: NOW });
    const older = note(9, "Moved to Lisbon", { by: "sylo", at: NOW - 86_400_000 });
    expect(checkFiling(answer({ replaces: 4 }), older, [newer], undefined)?.replaces).toBeUndefined();
    const said = note(9, "Moved to Lisbon", { by: "sylo", at: NOW, day: "2026-11-01" });
    expect(checkFiling(answer({ replaces: 4 }), said, [{ ...newer, at: NOW - 1000, day: "2026-11-05" }], undefined)?.replaces).toBeUndefined();
  });
});

describe("a city move said in the person's words replaces the old city (I moved to Lisbon last week)", () => {
  const words = "big news: I moved to Lisbon last week, the boxes are still everywhere";
  const porto = note(1, "Lives in Porto, by the river", { by: "sylo", said: true, key: "city", claim: "state" });

  it("is stated when the note, in your Sylo's words, holds only a value they said, and replaces the live city even a said one", () => {
    const lisbon = note(2, "Lives in Lisbon", { by: "sylo" });
    expect(statedOf(true, lisbon, words)).toBe(true);
    const filed = checkFiling(answer({ replaces: 1, replacesAttribute: "city", stated: true }), lisbon, [porto], words);
    expect(filed).toMatchObject({ stated: true, replaces: 1 });
  });

  it("a visit or a plan names no new city: it replaces nothing, while a move still does", () => {
    for (const said of ["I'm visiting Lisbon next week", "we are going to Lisbon", "I went to Lisbon on Friday"]) {
      const lisbon = note(2, "Lives in Lisbon", { by: "sylo" });
      expect(statedOf(true, lisbon, said)).toBe(false);
      expect(checkFiling(answer({ replaces: 1, stated: true }), lisbon, [porto], said)?.replaces).toBeUndefined();
    }
    expect(checkFiling(answer({ replaces: 1, stated: true }), note(2, "Lives in Lisbon", { by: "sylo" }), [porto], "I moved to Lisbon")?.replaces).toBe(1);
  });

  it("is not stated when the model does not claim it, or the value is not one they said", () => {
    expect(statedOf(false, note(2, "Lives in Lisbon", { by: "sylo" }), words)).toBe(false);
    expect(statedOf(true, note(2, "Lives in Faro", { by: "sylo" }), words)).toBe(false);
    expect(checkFiling(answer({ replaces: 1, stated: true }), note(2, "Lives in Faro", { by: "sylo" }), [porto], words)?.replaces).toBeUndefined();
  });
});

describe("the next turn waits for a filing a moment, then goes on without it", () => {
  it("returns at once when none runs, when it ends in time, and gives up after the wait with the count still running", async () => {
    const pending = new PendingFilings();
    expect(await pending.settle(10)).toBe(0);
    pending.begin(1, new Promise((resolve) => setTimeout(resolve, 5)));
    expect(await pending.settle(500)).toBe(0);
    pending.begin(2, new Promise(() => undefined));
    expect(pending.has(2)).toBe(true);
    const started = Date.now();
    expect(await pending.settle(30)).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
  });

  it("shares one deadline between the reads of a turn, so two waits never add up", async () => {
    const pending = new PendingFilings();
    pending.begin(1, new Promise(() => undefined));
    const started = Date.now();
    expect(await pending.settle(120)).toBe(1);
    expect(await pending.settle(120)).toBe(1);
    expect(Date.now() - started).toBeLessThan(200);
    pending.begin(2, new Promise(() => undefined));
    const next = Date.now();
    expect(await pending.settle(60)).toBe(2);
    expect(Date.now() - next).toBeGreaterThanOrEqual(50);
  });
});
