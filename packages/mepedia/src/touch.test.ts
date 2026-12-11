import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import { anyTouchesPerson, isContextOf, isEntityOf, maskNames, nameSpans, ownedOrgs, READ_CHARS, touchesPerson } from "./touch.ts";

const org = (name: string) => ({ name, kind: "org" });

describe("touchesPerson", () => {
  it("is the person's life when a note says they live, work or build there", () => {
    expect(touchesPerson({ text: "You live in Oakland.", about: [{ name: "Oakland", kind: "place" }] }, { name: "Oakland", kind: "place" })).toBe(true);
    expect(touchesPerson({ text: "Hollowmere Laboratories is your company.", about: [org("Hollowmere Laboratories")] }, org("Hollowmere Laboratories"))).toBe(
      true,
    );
    expect(touchesPerson({ text: "Lumen was founded in 2019 by you.", about: [org("Lumen")] }, org("Lumen"))).toBe(true);
    expect(
      touchesPerson({ text: "Hollowmere Laboratories, which you run, makes games.", about: [org("Hollowmere Laboratories")] }, org("Hollowmere Laboratories")),
    ).toBe(true);
  });

  it("is not the person's life when a note of background names a thing beside the company", () => {
    const note = {
      text: "Hollowmere Laboratories raised a $2.5M pre-seed in Oct 2021 led by Fallowby Fund.",
      about: [org("Hollowmere Laboratories"), org("Fallowby Fund")],
    };
    expect(touchesPerson(note, org("Fallowby Fund"))).toBe(false);
    expect(touchesPerson(note, org("Hollowmere Laboratories"))).toBe(false);
    const office = {
      text: "Hollowmere Laboratories is founded by you, with offices in Wexby.",
      about: [org("Hollowmere Laboratories"), { name: "Wexby", kind: "place" }],
    };
    expect(touchesPerson(office, org("Hollowmere Laboratories"))).toBe(true);
    expect(touchesPerson(office, { name: "Wexby", kind: "place" })).toBe(false);
  });

  it("counts what the person wrote themselves", () => {
    expect(touchesPerson({ text: "Guinness", by: "you", about: [org("Guinness")] }, org("Guinness"))).toBe(true);
  });

  it("is a person the note ties to the person, however the name is set", () => {
    const ana = { name: "Ana", kind: "person" };
    expect(touchesPerson({ text: "Your sister, Ana, lives in Berlin.", about: [ana] }, ana)).toBe(true);
    expect(touchesPerson({ text: "Maya is your sister.", about: [{ name: "Maya", kind: "person" }] }, { name: "Maya", kind: "person" })).toBe(true);
    const team = {
      text: "The public team around you at Hollowmere Laboratories included Luca Ferrin (COO), Owen Tully (BD).",
      about: [org("Hollowmere Laboratories"), { name: "Owen Tully", kind: "person" }],
    };
    expect(touchesPerson(team, { name: "Owen Tully", kind: "person" })).toBe(false);
    expect(
      touchesPerson(
        { text: "Ivo Pellham left Hollowmere Laboratories around mid-2024.", about: [{ name: "Ivo Pellham", kind: "person" }] },
        { name: "Ivo Pellham", kind: "person" },
      ),
    ).toBe(false);
  });

  it("is a product of a company the person owns", () => {
    const notes = [
      { text: "Hollowmere Laboratories is your company.", about: [org("Hollowmere Laboratories")] },
      { text: "QUOLL, Hollowmere Laboratories' main product, is a sandbox game.", about: [{ name: "QUOLL", kind: "project" }, org("Hollowmere Laboratories")] },
      {
        text: "The live page title now reads 'Tidewell', beside Hollowmere Laboratories, possibly a rebuild.",
        about: [{ name: "Tidewell", kind: "project" }, org("Hollowmere Laboratories")],
      },
    ];
    const owned = ownedOrgs(notes);
    expect(owned.has("hollowmere laboratories")).toBe(true);
    expect(anyTouchesPerson([notes[1] as never], { name: "QUOLL", kind: "project" })).toBe(false);
    expect(anyTouchesPerson([notes[1] as never], { name: "QUOLL", kind: "project" }, owned)).toBe(true);
    expect(anyTouchesPerson([notes[2] as never], { name: "Tidewell", kind: "project" }, owned)).toBe(false);
  });

  it("does not read a quotation", () => {
    expect(touchesPerson({ text: 'A review said "you will love Lumen".', about: [org("Lumen")] }, org("Lumen"))).toBe(false);
  });
});

describe("touchesPerson and money", () => {
  it("is not a backer or an investor who is named only beside the money", () => {
    const dana = { name: "Dana Whitlow", kind: "person" };
    expect(touchesPerson({ text: "Dana Whitlow backed you early.", about: [dana] }, dana)).toBe(false);
    expect(touchesPerson({ text: "You raised $2.5M from Fallowby Fund.", about: [org("Fallowby Fund")] }, org("Fallowby Fund"))).toBe(false);
    expect(
      touchesPerson(
        { text: "Hollowmere Laboratories is your company, which raised $9M.", about: [org("Hollowmere Laboratories")] },
        org("Hollowmere Laboratories"),
      ),
    ).toBe(true);
    expect(touchesPerson({ text: "Dana Whitlow backed you early.", by: "you", about: [dana] }, dana)).toBe(true);
  });
});

describe("touchesPerson and words that only look like money", () => {
  const person = (name: string) => ({ name, kind: "person" });
  it("keeps a son, a trip and a dog whose notes use a word of money in another sense", () => {
    expect(touchesPerson({ text: "You raised Max, your son.", about: [person("Max")] }, person("Max"))).toBe(true);
    expect(touchesPerson({ text: "You and Ana went on a round-the-world trip.", about: [person("Ana")] }, person("Ana"))).toBe(true);
    expect(touchesPerson({ text: "Rex is the venture-dog you adopted.", about: [{ name: "Rex", kind: "pet" }] }, { name: "Rex", kind: "pet" })).toBe(true);
  });

  it("counts the company they run when a note of its funding says so", () => {
    const note = { text: "Your company Hollowmere Laboratories raised a $3M seed round.", about: [org("Hollowmere Laboratories")] };
    expect(touchesPerson(note, org("Hollowmere Laboratories"))).toBe(true);
    expect([...ownedOrgs([note])]).toEqual(["hollowmere laboratories"]);
    // another organisation in that sentence is only who paid
    const backed = { text: "Your company Acme was backed by Fallowby Fund.", about: [org("Acme"), org("Fallowby Fund")] };
    expect(touchesPerson(backed, org("Fallowby Fund"))).toBe(false);
    expect(touchesPerson(backed, org("Acme"))).toBe(true);
  });

  it("reads a note full of unclosed quotation marks, and what it says before them", () => {
    // The first assertion is false only because "Oakland" sits past `READ_CHARS` (2400 characters in), where nothing is read: it says nothing about how quotation marks are handled.
    // What this test proves is that a note of 2400 characters of openers that never close is answered (only the first `READ_CHARS` are read, so there is no long scan), that
    // the sentence before them is still read (the second assertion), and that unclosed marks inside the read part swallow nothing after them (the third).
    const place = { name: "Oakland", kind: "place" };
    const unclosed = "“ab ".repeat(600);
    expect(touchesPerson({ text: `${unclosed}You live in Oakland.`, about: [place] }, place)).toBe(false);
    expect(touchesPerson({ text: `You live in Oakland. ${unclosed}`, about: [place] }, place)).toBe(true);
    expect(touchesPerson({ text: `${"“ab ".repeat(100)}You live in Oakland.`, about: [place] }, place)).toBe(true);
  });

  it("does not read a round of golf, a loan or a trip as an investor", () => {
    const ana = { name: "Ana Souza", kind: "person" };
    for (const text of [
      "You played a round of golf with Ana Souza.",
      "You met Ana Souza for a round of drinks.",
      "You lent Ana Souza $500.",
      "You are saving $3000 for a trip with Ana Souza.",
    ]) {
      expect(touchesPerson({ text, about: [ana] }, ana)).toBe(true);
    }
    expect(touchesPerson({ text: "Ana Souza, your sister, invested in your flat.", about: [ana] }, ana)).toBe(true);
    expect(touchesPerson({ text: "Your sister Ana Souza invested in your flat.", about: [ana] }, ana)).toBe(true);
    expect(
      touchesPerson(
        { text: "Jane Doe invested in the round that you raised.", about: [{ name: "Jane Doe", kind: "person" }] },
        { name: "Jane Doe", kind: "person" },
      ),
    ).toBe(false);
  });

  it("takes a legal entity of the company they run for a fact of it, not a company", () => {
    const owned = new Set(["hollowmere laboratories", "hollowmere laboratories uk ltd"]);
    expect(isEntityOf("Hollowmere Laboratories UK Ltd", owned)).toBe(true);
    expect(isEntityOf("Hollowmere Laboratories Games Development Ltd.", owned)).toBe(true);
    expect(isEntityOf("Hollowmere Laboratories", owned)).toBe(false);
    expect(isEntityOf("Hollowmere Rivals Ltd", owned)).toBe(false);
  });

  it("is a page of kin, not of a rival, an investor or a publication that is only called 'your'", () => {
    for (const [text, name, kind] of [
      ["Globex, your biggest competitor, ships games.", "Globex", "org"],
      ["Fallowby Fund, your lead investor, backed the round.", "Fallowby Fund", "org"],
      ["TechCrunch, your favourite site, wrote about it.", "TechCrunch", "org"],
    ] as const) {
      expect(touchesPerson({ text, about: [{ name, kind }] }, { name, kind })).toBe(false);
    }
    expect(touchesPerson({ text: "Rex, your dog, is three.", about: [{ name: "Rex", kind: "pet" }] }, { name: "Rex", kind: "pet" })).toBe(true);
    const ana = { name: "Ana Souza", kind: "person" };
    expect(touchesPerson({ text: "Your trip to Japan was funded by Ana Souza.", about: [ana] }, ana)).toBe(true);
  });

  it("is a page of anyone the person calls theirs, and money words alone make no investor", () => {
    for (const [text, name] of [
      ["Ana Souza, your girlfriend, lives in Berlin.", "Ana Souza"],
      ["Ana Souza, your colleague, lives in Berlin.", "Ana Souza"],
      ["Lily, your niece, is six.", "Lily"],
      ["Ben Lee, your mentor, lives in Oslo.", "Ben Lee"],
    ] as const) {
      expect(touchesPerson({ text, about: [{ name, kind: "person" }] }, { name, kind: "person" })).toBe(true);
    }
    const ben = { name: "Ben Lee", kind: "person" };
    for (const text of ["Ben Lee went with you to an Angels game.", "You and Ben Lee watched the series a few times.", "Ben Lee did your house valuation."]) {
      expect(touchesPerson({ text, about: [ben] }, ben)).toBe(true);
    }
  });

  it("says of the company that it is theirs, not of the city beside it", () => {
    const text = "Hollowmere Laboratories is your company: an Ostershire corporation based in Wexby, remote-first.";
    const about = [org("Hollowmere Laboratories"), { name: "Wexby", kind: "place" }];
    expect(touchesPerson({ text, about }, org("Hollowmere Laboratories"))).toBe(true);
    expect(touchesPerson({ text, about }, { name: "Wexby", kind: "place" })).toBe(false);
    expect(touchesPerson({ text: "You live in Wexby.", about: [{ name: "Wexby", kind: "place" }] }, { name: "Wexby", kind: "place" })).toBe(true);
  });
});

describe("names are looked for with a plain search", () => {
  it("swaps a name for its mark only where it stands as a whole word, whatever the case", () => {
    expect(maskNames("Ana Souza met ana souza in Anaheim", [{ names: ["Ana Souza"], mark: "#" }])).toBe("# met # in Anaheim");
    expect(maskNames("Jack Kimura", [{ names: ["Jack Kim"], mark: "#" }])).toBe("Jack Kimura");
    // a name with characters an expression would read as syntax is just letters here
    expect(maskNames("Is C++ (the language) yours? Acme.* Inc", [{ names: ["C++", "Acme.*"], mark: "#" }])).toBe("Is # (the language) yours? # Inc");
    // white space in the note is one space, and a name written over two lines is found
    expect(maskNames("Ana\n  Souza", [{ names: ["Ana Souza"], mark: "#" }])).toBe("#");
  });

  it("reads no more than a bounded part of a note and swaps no more than a bounded number of places", () => {
    expect(maskNames(`${"x".repeat(READ_CHARS)} Ana`, [{ names: ["Ana"], mark: "#" }])).not.toContain("#");
    expect(maskNames("Ana ".repeat(500), [{ names: ["Ana"], mark: "#" }]).split("#").length - 1).toBeLessThanOrEqual(200);
  });

  it("reads a letter outside the basic plane as a letter", () => {
    const gothic = String.fromCodePoint(0x10330);
    expect(nameSpans(`${gothic}ana`, "ana")).toEqual([]);
    expect(nameSpans(`${gothic} ana`, "ana")).toEqual([[3, 6]]);
  });

  it("finds where a name stands", () => {
    expect(nameSpans("by you, Jack Kim (Rover); Jack Kim again", "jack kim")).toEqual([
      [8, 16],
      [26, 34],
    ]);
    expect(nameSpans("Jack Kimura", "Jack Kim")).toEqual([]);
  });

  it("reads thousands of different names without a cost that grows with them", () => {
    // A wall-clock bound on one run measures the runner's load, not the growth, so the names are read at a count and at ten times it, in the same process (`growth` reads the
    // smaller count ten times, so both do the same total work): a cost that stays per name gives a ratio near 1, one that grew with the names (the set of organisations the
    // notes name, in `ownedOrgs`, or what each note's reading is kept in) gives one near 10. The notes are short so that the work per name is small beside what could grow.
    // A cost that grows with every name this process has ever read cannot show here: the repeats the helper makes fill it alike on both sides.
    const read = (count: number) => (): void => {
      const notes = Array.from({ length: count }, (_, at) => ({ text: `Name${at} Labs is your company, lorem, ipsum.`, about: [org(`Name${at} Labs`)] }));
      for (const note of notes) {
        touchesPerson(note, org(note.about[0]?.name ?? ""));
      }
      ownedOrgs(notes);
    };
    const { small, large, ratio } = growth(read, 1000, 10, 5);
    expect(ratio, `1000 names ten times took ${small} ms, 10000 took ${large} ms`).toBeLessThan(2.5);
  }, 120_000);

  it("reads a name whose lower case is longer, and a mark that sits in a note", () => {
    const ozge = { name: "Özge", kind: "person" };
    expect(touchesPerson({ text: "Your friend Özge lives in İstanbul", about: [ozge] }, ozge)).toBe(true);
    const ilker = { name: "İlker", kind: "person" };
    expect(touchesPerson({ text: "Your brother İlker is a doctor", about: [ilker] }, ilker)).toBe(true);
    // the marks that stand for names are no part of a note's words
    const bo = { name: "Bo Lee", kind: "person" };
    expect(touchesPerson({ text: "Your friend Ana Souza\u0001 met you", about: [{ name: "Ana Souza", kind: "person" }] }, bo)).toBe(false);
  });
});

describe("the person a fact is about, and the organisation beside them", () => {
  const medlyn = { name: "Medlyn", kind: "person" };
  const hinge = org("Hinge");
  const dated = { text: "The woman you have been seeing from Hinge, four or five times, is named Medlyn.", about: [medlyn, hinge] };

  it("is a person the sentence introduces by name or sets after a thing of the person's, however the commas fall", () => {
    expect(touchesPerson(dated, medlyn)).toBe(true);
    const ana = { name: "Ana", kind: "person" };
    expect(touchesPerson({ text: "Your coworker at Stripe, Ana, runs the payments team.", about: [ana, org("Stripe")] }, ana)).toBe(true);
    expect(touchesPerson({ text: "Your neighbour, who you often see, is called Ana.", about: [ana] }, ana)).toBe(true);
  });

  it("is not a list of people beside the person, or a rival's founder", () => {
    const ana = { name: "Ana", kind: "person" };
    expect(touchesPerson({ text: "The team around you at Lumen, whose names are on the site, included Ana.", about: [org("Lumen"), ana] }, ana)).toBe(false);
    expect(touchesPerson({ text: "Your biggest competitor's founder, Ana, spoke at a conference.", about: [ana] }, ana)).toBe(false);
  });

  it("is context for an organisation named beside somebody, unless the person founded, runs or works at it", () => {
    expect(isContextOf(dated, hinge)).toBe(true);
    expect(isContextOf({ ...dated, about: [hinge, medlyn] }, hinge)).toBe(true);
    expect(touchesPerson(dated, hinge)).toBe(false);
    // the person wrote it: still no page of the app they met on
    expect(touchesPerson({ ...dated, by: "you" }, hinge)).toBe(false);
    expect(ownedOrgs([dated]).has("hinge")).toBe(false);
    const works = { text: "You work at Stripe, where Ana leads payments.", about: [org("Stripe"), { name: "Ana", kind: "person" }] };
    expect(isContextOf(works, org("Stripe"))).toBe(false);
    expect(touchesPerson(works, org("Stripe"))).toBe(true);
    // a note about the organisation alone, or with a place, a project, a work: no somebody beside it
    expect(isContextOf({ text: "You like Hinge.", about: [hinge] }, hinge)).toBe(false);
    expect(isContextOf({ text: "You met in Lisbon.", about: [medlyn, { name: "Lisbon", kind: "place" }] }, { name: "Lisbon", kind: "place" })).toBe(false);
  });

  it("is never context for what the person runs or works at, or the sentence speaks to them in its part", () => {
    const ana = { name: "Ana", kind: "person" };
    for (const [text, about, name] of [
      [
        "You and Luca co-founded Hollowmere Laboratories in 2018.",
        [{ name: "Luca", kind: "person" }, org("Hollowmere Laboratories")],
        "Hollowmere Laboratories",
      ],
      ["You are the CTO of Acme, and Ana is the CEO.", [org("Acme"), ana], "Acme"],
      ["You are an engineer at Stripe and work with Ana.", [ana, org("Stripe")], "Stripe"],
      [
        "Your daughter Mia goes to Lincoln Elementary, where you volunteer.",
        [{ name: "Mia", kind: "person" }, org("Lincoln Elementary")],
        "Lincoln Elementary",
      ],
    ] as const) {
      expect(isContextOf({ text, about }, org(name)), text).toBe(false);
      expect(touchesPerson({ text, about }, org(name)), text).toBe(true);
    }
  });

  it("is context for a workplace named in a fact of somebody else, in words that never speak to the person", () => {
    const ana = { name: "Ana", kind: "person" };
    expect(isContextOf({ text: "Ana now works at Stripe.", about: [ana, org("Stripe")] }, org("Stripe"))).toBe(true);
    expect(isContextOf({ text: "Your coworker at Stripe, Ana, runs payments.", about: [ana, org("Stripe")] }, org("Stripe"))).toBe(true);
    // the organisation listed first, in a note about it
    expect(
      isContextOf(
        { text: "Hollowmere Laboratories builds QUOLL, and Ana leads it.", about: [org("Hollowmere Laboratories"), ana] },
        org("Hollowmere Laboratories"),
      ),
    ).toBe(false);
  });
});
