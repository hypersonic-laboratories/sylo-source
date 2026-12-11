// The write policies of the shared write step (`sweep-step.ts`): what the night pass and a deep import's replay each let a change reach. The sweep's own rules are
// guarded by `sweep-desk.test.ts`, which passes unchanged; this holds the import's, which the replay's tests reach through a model.
import { isKept } from "@sylo/loop/keep";
import type { Note } from "@sylo/loop/store";
import type { SweptFact } from "@sylo/loop/sweep";
import { describe, expect, it } from "vitest";
import { importCites, importTargetable } from "./history-replay.ts";
import { type Batch, emptyWrote, type WritePolicy, Writer } from "./sweep-step.ts";

function note(over: Partial<Note> = {}): Note {
  return { id: 1, version: 3, text: "You enjoy tea.", by: "import", outside: true, day: "2024-03-01", ...over } as unknown as Note;
}

describe("a deep import's write policy", () => {
  it("lets a change reach a fact of an import, as it was shown, dated no later than the message", () => {
    expect(importTargetable(note(), 3, "2024-03-01")).toBe(true);
    expect(importTargetable(note(), undefined, "2025-01-01")).toBe(true);
    expect(importTargetable({ ...note(), day: "2024-03-01" }, 3, "2024-03-01")).toBe(true);
    expect(importTargetable(note(), 3, undefined)).toBe(true);
  });

  it("never lets it reach a fact the person said, wrote, pinned or marked sensitive, or one archived", () => {
    expect(importTargetable(note({ by: "sylo", said: true }), 3, "2025-01-01")).toBe(false);
    expect(importTargetable(note({ by: "you" }), 3, "2025-01-01")).toBe(false);
    expect(importTargetable(note({ importanceBy: "you" }), 3, "2025-01-01")).toBe(false);
    expect(importTargetable(note({ sensitive: true }), 3, "2025-01-01")).toBe(false);
    expect(importTargetable(note({ faded: true }), 3, "2025-01-01")).toBe(false);
  });

  it("never lets it reach a fact that changed since the call was shown it, nor one dated after the message", () => {
    expect(importTargetable(note({ version: 4 }), 3, "2024-03-01")).toBe(false);
    expect(importTargetable(note({ day: "2024-03-02" }), 3, "2024-03-01")).toBe(false);
  });

  it("counts a fact as saying the same only for the same source and the same words", () => {
    const held = note({ sources: [{ source: "s1", quote: "I enjoy tea." }] });
    expect(importCites(held, "s1", "I enjoy tea.")).toBe(true);
    expect(importCites(held, "s1", "I enjoy coffee.")).toBe(false);
    expect(importCites(held, "s2", "I enjoy tea.")).toBe(false);
    expect(importCites(note(), "s1", "I enjoy tea.")).toBe(false);
  });
});

describe("the chat sweep writes through the one writer (lab)", () => {
  const message = { seq: 4, from: "person" as const, text: "PLC means Parallel City btw" };
  const fact = (text: string, quote: string, seq = 4) =>
    ({ text, quote, seq, about: [], sensitive: false, importance: 0.6, confidence: 0.9 }) as unknown as SweptFact;
  const writerOver = (live: Note[]) => {
    const added: { text: string; kept: unknown }[] = [];
    const notes = {
      add: async (text: string, _at: number, origin: { kept?: unknown }) => {
        added.push({ text, kept: origin.kept });
        return { id: 9, text } as unknown as Note;
      },
    };
    const policy = {
      by: "sylo",
      outside: false,
      said: true,
      counts: false,
      keepsDetails: false,
      originOf: () => ({}),
      dayOf: () => undefined,
    } as unknown as WritePolicy;
    const batch = { request: { included: [message] }, versions: new Map() } as unknown as Batch;
    const wrote = emptyWrote();
    const writer = new Writer(
      notes as never,
      { now: () => 1, personName: () => "Mira" } as never,
      batch,
      new Map(live.map((each) => [each.id, each])),
      wrote,
      policy,
    );
    return { writer, added, wrote };
  };

  it("adds a fact the person's words state, carrying the kept fact the desk requires", async () => {
    const { writer, added } = writerOver([]);
    expect(await writer.add(fact("PLC means Parallel City to Mira.", "PLC means Parallel City btw"))).toBe(true);
    expect(added).toHaveLength(1);
    expect(isKept(added[0]?.kept)).toBe(true);
    // the words written are the one writer's, in the stored voice
    expect(added[0]?.text).toBe("PLC means Parallel City to {user}.");
  });

  it("adds nothing over a sentence an active write already kept from the same message", async () => {
    const kept = {
      id: 3,
      version: 1,
      text: "PLC means Parallel City to Mira.",
      by: "sylo",
      seq: 4,
      sources: [{ source: "m4", quote: "PLC means Parallel City btw" }],
    } as unknown as Note;
    const { writer, added, wrote } = writerOver([kept]);
    expect(await writer.add(fact("PLC stands for Parallel City.", "PLC means Parallel City"))).toBe(false);
    expect(added).toEqual([]);
    expect(wrote.refused).toBe(1);
  });
});

describe("the sweep leaves a note a turn kept from the same message alone (lab)", () => {
  const message = { seq: 4, from: "person" as const, text: "my locker is A4" };
  const kept = {
    id: 7,
    version: 2,
    text: "My locker is A4.",
    by: "sylo",
    seq: 4,
    sources: [{ source: "s4", quote: "my locker is A4" }],
  } as unknown as Note;
  const fact = (sensitive: boolean) =>
    ({
      text: "{user}'s locker is A4.",
      quote: "my locker is A4",
      seq: 4,
      about: [],
      sensitive,
      importance: 0.6,
      confidence: 0.9,
      claim: "state",
    }) as unknown as SweptFact;
  const over = (lab: boolean, own: Note = kept, now = 1) => {
    const edits: { id: number; version: number; change: Record<string, unknown> }[] = [];
    const notes = {
      edit: async (id: number, version: number, change: Record<string, unknown>) => {
        edits.push({ id, version, change });
        return { outcome: "done", note: { ...kept, version: version + 1 } };
      },
    };
    const policy = {
      by: "sylo",
      outside: false,
      said: true,
      counts: false,
      lab,
      keepsDetails: false,
      originOf: () => ({}),
      dayOf: () => "2026-11-20",
      targetable: () => true,
      alreadyCites: (held: Note, source: string) => held.sources?.some((ref) => ref.source === source) === true,
    } as unknown as WritePolicy;
    const batch = { request: { included: [message] }, versions: new Map([[7, 2]]) } as unknown as Batch;
    const host = { now: () => now, personName: () => "Mira", sources: { sourceFor: async () => ({ source: "s4" }) } };
    const writer = new Writer(notes as never, host as never, batch, new Map([[7, own]]), emptyWrote(), policy);
    return { writer, edits };
  };

  it("makes no edit and leaves the version for a swept repeat or update of that message", async () => {
    const { writer, edits } = over(true);
    await writer.reinforce(7, fact(false));
    await writer.update(7, fact(false));
    expect(edits).toEqual([]);
  });

  it("leaves a note a turn kept two minutes ago with no topic and no version, a later message's fact included; a sensitive raise still lands", async () => {
    const Minute = 60_000;
    const now = 100 * Minute;
    // The sweep reads a later message ("actually it's B12", seq 5) that repeats and corrects the turn's note: it cites another source, so only the ten minutes keep it out.
    const later = { ...fact(false), seq: 5, quote: "actually it's B12", text: "{user}'s locker is B12." } as unknown as SweptFact;
    const recent = { ...kept, at: now - 2 * Minute, sources: [{ source: "s3", quote: "my locker is A4" }] } as unknown as Note;
    const { writer, edits } = over(true, recent, now);
    await writer.reinforce(7, later);
    await writer.update(7, later);
    await writer.supersede(7, later);
    await writer.corroborate(7, later);
    expect(edits).toEqual([]);
    await writer.reinforce(7, { ...later, sensitive: true } as unknown as SweptFact);
    expect(edits.map((each) => Object.keys(each.change).sort())).toEqual([["judged", "sensitive", "sources"]]);
    // Ten minutes on, the sweep's own rules apply again.
    const old = { ...recent, at: now - 11 * Minute } as unknown as Note;
    const later_ = over(true, old, now);
    await later_.writer.reinforce(7, later);
    expect(later_.edits).not.toEqual([]);
  });

  it("raises only the sensitive mark when the sweep reads the fact as sensitive", async () => {
    const { writer, edits } = over(true);
    await writer.reinforce(7, fact(true));
    expect(edits.map((each) => Object.keys(each.change).sort())).toEqual([["judged", "sensitive", "sources"]]);
    expect(edits[0]?.change).not.toHaveProperty("said");
  });
});

// Lab: a preference fact the checks kept with a trait is written with it, beside its claim and day, by the one write step every sweep and a deep
// import's replay share; and a newer stance written through the supersede path leaves the old trait as history.
describe("the write step keeps a fact's trait", () => {
  const messages = [
    { seq: 4, from: "person" as const, text: "I wind down by 9:30 every night" },
    { seq: 5, from: "person" as const, text: "I switched to oat milk, dairy upsets me" },
  ];
  const winds = {
    text: "{user} winds down by 9:30 every night.",
    quote: "I wind down by 9:30 every night",
    seq: 4,
    about: [],
    sensitive: false,
    importance: 0.6,
    confidence: 0.95,
    claim: "preference",
    trait: { kind: "constraint", domain: "Home" },
  } as unknown as SweptFact;
  const over = (live: Note[] = []) => {
    const added: Record<string, unknown>[] = [];
    const edits: { id: number; change: Record<string, unknown> }[] = [];
    const notes = {
      add: async (text: string, _at: number, origin: Record<string, unknown>) => {
        added.push({ text, ...origin });
        return { id: 9, version: 1, text, ...origin } as unknown as Note;
      },
      edit: async (id: number, _version: number, change: Record<string, unknown>) => {
        edits.push({ id, change });
        return { outcome: "done", note: { id, version: 2 } as unknown as Note };
      },
    };
    const policy = {
      by: "sylo",
      outside: false,
      said: true,
      counts: false,
      keepsDetails: false,
      originOf: () => ({}),
      dayOf: () => "2026-11-20",
      targetable: () => true,
      alreadyCites: () => false,
    } as unknown as WritePolicy;
    const batch = { request: { included: messages }, versions: new Map(live.map((each) => [each.id, each.version])) } as unknown as Batch;
    const host = { now: () => 1, personName: () => "Mira", storedVoice: () => true, sources: { sourceFor: async () => ({ source: "s4" }) } };
    const writer = new Writer(notes as never, host as never, batch, new Map(live.map((each) => [each.id, each])), emptyWrote(), policy);
    return { writer, added, edits };
  };

  // Break: the step's tags (`#tags`) carry the day and the claim but not the trait, so the store is never handed it.
  it("hands the store the trait with the claim of a preference it adds", async () => {
    const { writer, added } = over();
    expect(await writer.add(winds)).toBe(true);
    expect(added).toHaveLength(1);
    expect(added[0]?.claim).toBe("preference");
    expect(added[0]?.trait).toEqual({ kind: "constraint", domain: "Home" });
  });

  // Break: a change of mind is written without its new trait, or the old note is changed in place and its stance lost.
  it("writes a new stance through the supersede path: the new fact carries its trait, the old one is archived behind it with its day, its words untouched", async () => {
    const dairy = {
      id: 7,
      version: 2,
      at: 1,
      text: "{user} drinks dairy milk.",
      by: "sylo",
      said: true,
      day: "2026-03-01",
      claim: "preference",
      trait: { kind: "like", domain: "Food" },
    } as unknown as Note;
    const oat = {
      ...winds,
      text: "{user} switched to oat milk; dairy upsets them.",
      quote: "I switched to oat milk, dairy upsets me",
      seq: 5,
      trait: { kind: "dislike", domain: "Food" },
    } as unknown as SweptFact;
    const { writer, added, edits } = over([dairy]);
    await writer.supersede(7, oat);
    expect(added.map((each) => each.trait)).toEqual([{ kind: "dislike", domain: "Food" }]);
    expect(edits).toEqual([{ id: 7, change: expect.objectContaining({ faded: true, replacedBy: 9, until: "2026-11-20" }) }]);
    expect(edits[0]?.change).not.toHaveProperty("trait");
    expect(edits[0]?.change).not.toHaveProperty("text");
  });
});
