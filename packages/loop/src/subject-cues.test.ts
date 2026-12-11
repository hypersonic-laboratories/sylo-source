// When a fact may be filed on a subject its words do not name.
import { describe, expect, it } from "vitest";
import type { NoteSubject } from "./store.ts";
import { describedAs, namedIn, reaches } from "./subject-cues.ts";

const KESTREL: NoteSubject = { name: "Kestrel Instruments", kind: "org" };
const CARDAMOM: NoteSubject = { name: "Cardamom Capital", kind: "org" };
const HALYARD: NoteSubject = { name: "Halyard", kind: "project" };

describe("namedIn", () => {
  it("finds a name written whole, or by its leading words, in any case and with a possessive", () => {
    expect(namedIn("Kestrel Instruments", "Kestrel Instruments makes probes.")).toBe(true);
    expect(namedIn("Kestrel Instruments", "Kestrel's board is late.")).toBe(true);
    expect(namedIn("Marta Sørensen", "marta moved to oslo.")).toBe(true);
    expect(namedIn("Cardamom Capital", "Cardamom led the seed.")).toBe(true);
  });

  it("does not find a name by a later word alone, or by a different word that starts alike", () => {
    expect(namedIn("University of Porto", "Noor's company is now in Porto.")).toBe(false);
    expect(namedIn("Kestrel Instruments", "The instruments arrived.")).toBe(false);
    expect(namedIn("Kestrel", "A kestrelish bird.")).toBe(false);
    // a leading word of under 3 characters names nothing alone, though the whole name does
    expect(namedIn("Al Smith", "Al went home.")).toBe(false);
    expect(namedIn("Al Smith", "Al Smith went home.")).toBe(true);
  });
});

describe("describedAs", () => {
  it("knows the words that stand for an organisation, a person, a pet and a place, and none for a product", () => {
    expect(describedAs("org", "Mira's company moved.")).toBe(true);
    expect(describedAs("org", "We shipped it.")).toBe(true);
    expect(describedAs("person", "Mira's co-founder leads sales.")).toBe(true);
    expect(describedAs("person", "She runs the studio.")).toBe(true);
    expect(describedAs("pet", "Her dog barks.")).toBe(true);
    expect(describedAs("place", "They moved there in May.")).toBe(true);
    expect(describedAs("project", "The rig runs SQLite.")).toBe(false);
    expect(describedAs("work", "The book is long.")).toBe(false);
    expect(describedAs("org", "Mira had a good day.")).toBe(false);
  });
});

describe("reaches", () => {
  it("is true for a subject the fact names, and for one it describes", () => {
    expect(reaches(KESTREL, ["Kestrel Instruments raised a seed."], [])).toBe(true);
    expect(reaches(KESTREL, ["Mira's company raised a seed."], [CARDAMOM])).toBe(true);
  });

  it("is false for a subject the fact neither names nor describes, and for a description beside another subject's name", () => {
    expect(reaches(KESTREL, ["Mira stayed up late."], [])).toBe(false);
    expect(reaches(KESTREL, ["Mira's company took money from Cardamom Capital."], [CARDAMOM])).toBe(false);
    expect(reaches(HALYARD, ["The rig runs SQLite."], [])).toBe(false);
  });

  it("reaches the person's school by the words they use for it, and never another organisation's when one is named", () => {
    const stanford = { name: "Stanford University", kind: "org" } as const;
    for (const text of ["Jack dropped out of college.", "Jack left the university in 2008.", "Jack skipped school that day.", "Jack lived on campus."]) {
      expect(reaches(stanford, [text], [KESTREL])).toBe(true);
    }
    // a description beside another organisation's name is that organisation's
    expect(reaches(stanford, ["Jack left college to join Kestrel Instruments."], [KESTREL])).toBe(false);
    expect(reaches(KESTREL, ["Jack left college to join Kestrel Instruments."], [stanford])).toBe(true);
    expect(reaches(stanford, ["Jack stayed up late."], [KESTREL])).toBe(false);
  });

  it("does not find a name by a common leading word, nor by one the text writes in lower case among capitals", () => {
    expect(namedIn("University of Porto", "Mira wants to go back to university one day.")).toBe(false);
    expect(namedIn("University of Porto", "University of Porto has a good lab.")).toBe(true);
    // typed in lower case, or at the start of a sentence, a common word still cannot tell the name
    expect(namedIn("University of Porto", "back to university one day")).toBe(false);
    expect(namedIn("University of Porto", "University is hard.")).toBe(false);
    expect(namedIn("New York Times", "new things came up")).toBe(false);
    expect(namedIn("New York Times", "A new idea came up in May.")).toBe(false);
    expect(namedIn("Green Party", "Mira likes green tea.")).toBe(false);
    expect(namedIn("Cardamom Capital", "Mira met Anna. cardamom is a spice.")).toBe(false);
    expect(namedIn("Cardamom Capital", "cardamom led the seed")).toBe(true);
  });
});

describe("reaches for the person's own namesake", () => {
  const rebelo = { name: "Mira Rebelo", kind: "person" } as const;
  it("reaches a subject that shares a word of the person's name by its whole name only", () => {
    expect(reaches(rebelo, ["Mira likes strong coffee."], [rebelo], ["Mira Costa"])).toBe(false);
    expect(reaches(rebelo, ["Mira likes strong coffee. Her partner agrees."], [rebelo], ["Mira Costa"])).toBe(false);
    expect(reaches(rebelo, ["Mira Rebelo likes strong coffee."], [rebelo], ["Mira Costa"])).toBe(true);
    // for someone else the leading word still reaches, and so does the description
    expect(reaches(rebelo, ["Mira likes strong coffee."], [rebelo], ["Noor Amari"])).toBe(true);
  });
});

describe("the exclusion by another subject of the kind is looser than a filing", () => {
  const kestrel = { name: "Kestrel Instruments", kind: "org" } as const;
  it("still counts a lower-case or common leading word as a mention of another subject", () => {
    const cardamom = { name: "Cardamom Capital", kind: "org" } as const;
    const grid = { name: "National Grid", kind: "org" } as const;
    const porto = { name: "University of Porto", kind: "org" } as const;
    expect(reaches(kestrel, ["Mira's company took money from cardamom."], [kestrel, cardamom])).toBe(false);
    expect(reaches(kestrel, ["Mira's company sells to National."], [kestrel, grid])).toBe(false);
    expect(reaches(kestrel, ["Mira's company works with the university."], [kestrel, porto])).toBe(false);
    // the same words do not name the other subject for a filing: the strict match
    expect(namedIn("Cardamom Capital", "Mira's company took money from cardamom.")).toBe(false);
    expect(namedIn("Cardamom Capital", "Mira's company took money from cardamom.", true)).toBe(true);
    // "university" is the person's word for their school: with no other organisation named it reaches it
    expect(reaches(porto, ["Mira wants to go back to university."], [kestrel, porto])).toBe(true);
    // a fact with no mention of another subject still reaches the company by its description
    expect(reaches(kestrel, ["Mira's company took money in May."], [kestrel, cardamom])).toBe(true);
  });
});

describe("a short name word still makes a namesake", () => {
  it("reaches Li Na only by her whole name for a person called Li Wei", () => {
    const na = { name: "Li Na", kind: "person" } as const;
    expect(reaches(na, ["Li's sister moved to Oslo."], [na], ["Li Wei"])).toBe(false);
    expect(reaches(na, ["Li Na's sister moved to Oslo."], [na], ["Li Wei"])).toBe(true);
    expect(reaches(na, ["Li's sister moved to Oslo."], [na], ["Mira Costa"])).toBe(true);
  });
});
