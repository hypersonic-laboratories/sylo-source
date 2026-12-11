// Which kept facts a sweep shows by what a message means: the relation it says ("my wife") and the subject of life it speaks of ("moved to Austin").

import { describe, expect, it } from "vitest";
import type { KnownFact } from "./extract.ts";
import { SWEEP_MAX_SHOWN, SWEEP_NEAR_FACTS, SWEEP_RELATED_FACTS, SWEEP_TOPIC_FACTS, type SweepMemory, type SweepMessage, sweepRequest } from "./sweep.ts";
import { relationIndex, relationsIn, topicsIn } from "./sweep-recall.ts";

const sara = { name: "Sara", kind: "person" } as const;
const maya = { name: "Maya", kind: "person" } as const;
const rex = { name: "Rex", kind: "pet" } as const;

function person(seq: number, text: string): SweepMessage {
  return { seq, from: "person", text };
}

const shownBy = (memory: SweepMemory, text: string): number[] => sweepRequest([person(7, text)], new Map(), memory).shown.map((fact) => fact.id);

describe("relationsIn", () => {
  it("reads a relation the person says 'my' of, with an adjective or a possessive, and a group of words as one", () => {
    expect(relationsIn("My wife loves hiking").size).toBe(1);
    expect(relationsIn("my younger sister's birthday").size).toBe(1);
    expect(relationsIn("my husband and my partner")).toEqual(relationsIn("my wife"));
    expect(relationsIn("my best friend")).not.toEqual(relationsIn("my friend"));
    expect(relationsIn("the wife of a friend, her dog").size).toBe(0);
  });
});

describe("relationIndex", () => {
  const facts: KnownFact[] = [
    { id: 1, text: "Sara is your wife.", about: [sara] },
    { id: 2, text: "Your sister Maya lives in Porto.", about: [maya] },
    { id: 3, text: "Your wife and your sister Maya like Lisbon.", about: [sara, maya] },
    { id: 4, text: "Your dog is a golden retriever." },
  ];
  const [wife] = relationsIn("my wife");
  const [sister] = relationsIn("my sister");
  const [dog] = relationsIn("my dog");

  it("ties a relation to the person or pet a fact names beside it", () => {
    const index = relationIndex(facts);
    expect([...(index.subjects.get(wife ?? -1) ?? [])]).toEqual(["sara"]);
    expect([...(index.subjects.get(sister ?? -1) ?? [])]).toEqual(["maya"]);
  });

  it("finds facts that say 'your dog' of no one by name", () => {
    expect(
      relationIndex(facts)
        .facts.get(dog ?? -1)
        ?.map((fact) => fact.id),
    ).toEqual([4]);
  });
});

describe("topicsIn", () => {
  it("holds words that stand for one subject of life together", () => {
    expect([...topicsIn("Moved to Austin last month")]).toEqual([...topicsIn("You live in Oakland.")]);
    expect(topicsIn("I like jazz").size).toBe(0);
  });
});

describe("the facts a sweep shows", () => {
  const memory: SweepMemory = {
    subjects: [sara, maya, rex],
    facts: [
      { id: 1, text: "Sara is your wife.", about: [sara] },
      { id: 2, text: "Sara works at Google.", about: [sara] },
      { id: 3, text: "Your sister Maya lives in Porto.", about: [maya] },
      { id: 4, text: "Rex is your dog.", about: [rex] },
      { id: 5, text: "You like jazz." },
    ],
  };

  it("shows the facts of the subject a relation names, though the message names no one", () => {
    expect(shownBy(memory, "My wife just joined Meta.")).toEqual(expect.arrayContaining([1, 2]));
    expect(shownBy(memory, "My wife just joined Meta.")).not.toContain(3);
    expect(shownBy(memory, "my sister moved to Lisbon")).toEqual(expect.arrayContaining([3]));
    expect(shownBy(memory, "my dog turned 4")).toEqual(expect.arrayContaining([4]));
  });

  it("shows nothing of a relation nobody holds", () => {
    expect(shownBy(memory, "my boss left")).toEqual([5]);
  });

  it("shows a fact of the person's that speaks of the subject a message speaks of, even when many person facts come first", () => {
    const filler = Array.from({ length: 30 }, (_, at): KnownFact => ({ id: 100 + at, text: `You like thing number ${at}.` }));
    const deep: SweepMemory = { subjects: [], facts: [...filler, { id: 1, text: "You live in Oakland." }] };
    expect(shownBy(deep, "Moved to Austin last month")).toContain(1);
    expect(shownBy(deep, "I like jazz")).not.toContain(1);
  });

  it("keeps the room it gives these within the limits, whatever the memory holds", () => {
    const many: KnownFact[] = Array.from({ length: 200 }, (_, at): KnownFact => ({ id: at + 1, text: `You live in place ${at} and work at firm ${at}.` }));
    const request = sweepRequest([person(7, "I moved and switched jobs, my wife works too")], new Map(), { subjects: [], facts: many });
    expect(request.shown.length).toBeLessThanOrEqual(SWEEP_MAX_SHOWN);
    expect(SWEEP_RELATED_FACTS + SWEEP_TOPIC_FACTS).toBeLessThan(SWEEP_MAX_SHOWN);
  });

  it("never shows a sensitive fact by relation or topic", () => {
    const sensitive: SweepMemory = { subjects: [sara], facts: [{ id: 1, text: "Sara is your wife.", about: [sara], sensitive: true }] };
    expect(shownBy(sensitive, "my wife moved to Austin")).toEqual([]);
  });
});

describe("the facts the edge found nearest a message by meaning (rule 457)", () => {
  const filler = Array.from({ length: 30 }, (_, at): KnownFact => ({ id: 100 + at, text: `You like thing number ${at}.` }));
  const held: SweepMemory = { subjects: [], facts: [...filler, { id: 1, text: "You love the lobster rolls at Barnacle." }] };

  it("shows a fact the message shares no word with when the edge found it near, among a crowd of person facts", () => {
    const message = "The shellfish made me properly ill, so no more of it.";
    expect(shownBy(held, message)).not.toContain(1);
    expect(shownBy({ ...held, near: [1] }, message)).toContain(1);
  });

  it("shows them in the order the edge gave, without a repeat, and never a sensitive or an unknown id", () => {
    const facts: KnownFact[] = [
      ...filler,
      { id: 1, text: "You love the lobster rolls at Barnacle." },
      { id: 2, text: "You are allergic to penicillin.", sensitive: true },
      { id: 3, text: "You eat at Barnacle on Fridays." },
    ];
    const shown = shownBy({ subjects: [], facts, near: [3, 2, 99, 1, 3] }, "The shellfish made me properly ill.");
    expect(shown.filter((id) => id < 100)).toEqual([3, 1]);
    expect(shown).not.toContain(2);
  });

  it("holds them to SWEEP_NEAR_FACTS and to the request's limit", () => {
    const many: KnownFact[] = Array.from({ length: 60 }, (_, at): KnownFact => ({ id: at + 1, text: `Fact number ${at}, in other words.` }));
    const shown = shownBy({ subjects: [], facts: many, near: many.map((fact) => fact.id) }, "A message about nothing in them.");
    expect(shown.length).toBeLessThanOrEqual(SWEEP_MAX_SHOWN);
    expect(shown.length).toBeGreaterThanOrEqual(SWEEP_NEAR_FACTS);
  });
});
