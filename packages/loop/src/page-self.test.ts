// The person filed as a person of their own: found from every note at once, folded into their own page.
import { describe, expect, it } from "vitest";
import { electPages, selfSubjectKeys } from "./page-articles.ts";
import type { Note, NoteSubject, Page } from "./store.ts";

const JACK: NoteSubject = { name: "Jack Kim", kind: "person" };
const HYPER: NoteSubject = { name: "Hollowmere Laboratories", kind: "org" };
const ANA: NoteSubject = { name: "Ana Souza", kind: "person" };

function note(id: number, text: string, about?: readonly NoteSubject[], extra: Partial<Note> = {}): Note {
  return { id, at: 1000 + id, by: "sylo", text, version: 1, ...(about === undefined ? {} : { about }), ...extra };
}

function page(address: string, title: string, extra: Partial<Page> = {}): Page {
  return {
    id: `${"p".repeat(20)}${address.length.toString().padStart(2, "0")}`,
    address,
    title,
    article: "",
    version: 3,
    by: "sylo",
    at: 1,
    pins: [],
    conflicts: 0,
    ...extra,
  };
}

describe("the person filed as a person of their own, when they never gave their name", () => {
  it("is found from a note that sets them right after 'you'", () => {
    const notes = [
      note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK]),
      note(2, "Jack Kim studied computer science at Bellmoor and dropped out.", [JACK]),
    ];
    expect([...selfSubjectKeys(notes)]).toEqual(["jack kim"]);
  });

  it("is found from a note that calls them your own founder, whichever note came first", () => {
    const notes = [
      note(1, "Jack Kim, who goes by Rover, is your founder and CEO: a Bellmoor dropout.", [JACK]),
      note(2, "Hollowmere Laboratories is your company.", [HYPER]),
    ];
    expect(selfSubjectKeys(notes).has("jack kim")).toBe(true);
    expect(selfSubjectKeys([...notes].reverse()).has("jack kim")).toBe(true);
  });

  it("is not found as the top of a company: a CEO may be the person's boss, and the note has no word for the person in it", () => {
    const notes = [
      note(1, "Hollowmere Laboratories is your company.", [HYPER]),
      note(2, "Hollowmere Laboratories' founder and CEO is Jack Kim, also known as Rover.", [HYPER, JACK]),
    ];
    expect(selfSubjectKeys(notes).has("jack kim")).toBe(false);
  });

  it("is found from what a note about the company they run says of who founded it, and its first name alone is the same person", () => {
    const notes = [
      note(1, "Hollowmere Laboratories is your company: founded 2018 by you, Jack Kim (legally Jeong Hoon Kim, goes by Rover), about 20 people.", [HYPER]),
      note(2, "Jack Kim studied computer science at Bellmoor.", [JACK]),
      note(3, "Jack Kim says the company is a small product lab again; Jack runs it.", [{ name: "Jack", kind: "person" }, HYPER]),
    ];
    expect([...selfSubjectKeys(notes)].sort()).toEqual(["jack", "jack kim"]);
  });

  it("leaves a first name alone when a note of it never names the full name: a roommate called Jack", () => {
    const notes = [
      note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK]),
      note(2, "Jack is your roommate and cooks on Fridays.", [{ name: "Jack", kind: "person" }]),
    ];
    expect([...selfSubjectKeys(notes)]).toEqual(["jack kim"]);
  });

  it("never takes a boss for them: a CEO is not the person, and a place is never the person", () => {
    const notes = [
      note(1, "Acme is your employer.", [{ name: "Acme", kind: "org" }]),
      note(2, "Ana Souza is your CEO at Acme.", [ANA, { name: "Acme", kind: "org" }]),
      note(3, "You lived in Los Angeles, and on Friday you're Los Angeles bound.", [{ name: "Los Angeles", kind: "place" }]),
    ];
    expect(selfSubjectKeys(notes).size).toBe(0);
  });

  it("does not take somebody else for them: an item of a list, a co-founder, a sister", () => {
    const notes = [
      note(1, "Hollowmere Laboratories is your company.", [HYPER]),
      note(2, "The team around you, Ana Souza and Ivo Pellham, built it.", [HYPER, ANA]),
      note(3, "Ana Souza is your sister.", [ANA]),
    ];
    expect(selfSubjectKeys(notes).size).toBe(0);
  });

  it("is never a new page, and the page already made stays as it is", () => {
    const notes = [
      note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK]),
      note(2, "Hollowmere Laboratories is your company.", [HYPER]),
      note(3, "Jack Kim studied computer science at Bellmoor.", [JACK]),
    ];
    expect(electPages(notes, [], [], {}).elected.map((each) => each.title)).not.toContain("Jack Kim");
    // a page made before this was settled keeps its place: nothing is retired, and the page is written as it was
    const made = page("person/jack-kim", "Jack Kim");
    const { elected, retired } = electPages(notes, [made], [], {});
    expect(retired).toEqual([]);
    expect(elected.map((each) => each.title)).toContain("Jack Kim");
  });

  it("takes nobody else for a person who is known by their full name", () => {
    const smith: NoteSubject = { name: "Jack Smith", kind: "person" };
    expect(selfSubjectKeys([note(1, "Jack Smith is your founder.", [smith])], "Jack Kim").size).toBe(0);
    const lima = [note(1, "Your brother called you, Ana Souza.", [ANA])];
    expect(selfSubjectKeys(lima, "Ana Lima").size).toBe(0);
    // a person known by their first name alone is the longer name that starts with it
    expect([...selfSubjectKeys([note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK])], "Jack")]).toEqual([
      "jack kim",
    ]);
  });

  it("takes nobody else from a name they are told, a game they play, or words in quotation marks", () => {
    for (const text of [
      "You (Ana Souza) and Bo Lee went to Lisbon.",
      "You're Ana Souza in the school play.",
      'Bo told Cy, "you are Ana Souza, the designer."',
    ]) {
      expect(selfSubjectKeys([note(1, text, [ANA])], "Jack Kim").size, text).toBe(0);
    }
  });

  it("keeps a page the person pinned", () => {
    const notes = [note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK])];
    const pinned = page("person/jack-kim", "Jack Kim", { pins: ["x"] });
    expect(electPages(notes, [pinned], [], {}).retired).toEqual([]);
  });

  it("takes nobody for them from where they work, who is near their company, or what they share with them", () => {
    const acme: NoteSubject = { name: "Acme Corp", kind: "org" };
    const bossNotes = [
      note(1, "You work at Acme Corp.", [acme]),
      note(2, "Jack Kim is the CEO of Acme Corp.", [acme, JACK]),
      note(3, "Your boss, Jack Kim, is its CEO.", [acme, JACK]),
    ];
    expect(selfSubjectKeys(bossNotes).size).toBe(0);
    const park: NoteSubject = { name: "Jack Park", kind: "person" };
    const lee: NoteSubject = { name: "Jack Lee", kind: "person" };
    const near = [
      note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK]),
      note(2, "You co-founded Hollowmere Laboratories, your company, with Jack Park.", [HYPER, park]),
      note(3, "Jack Lee is a designer at Hollowmere Laboratories, your company.", [HYPER, lee]),
      note(4, "You live with your roommate Jack Lee, who goes by Jacko.", [lee]),
    ];
    for (const name of [undefined, "Jack Kim", "Jack"]) {
      expect([...selfSubjectKeys(near, name)]).toEqual(["jack kim"]);
    }
    const handle = [note(1, "Your email is jack@example.com.", []), note(2, "Your roommate Jack left the dishes.", [{ name: "Jack", kind: "person" }])];
    expect(selfSubjectKeys(handle, "Jack Kim").size).toBe(0);
    expect(selfSubjectKeys(handle).size).toBe(0);
  });

  it("is told apart from a place of the same name, and reads the notes again when a subject's kind changes", () => {
    const place: NoteSubject = { name: "Jack Kim", kind: "place" };
    const founded = note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK]);
    const notes = [founded, note(2, "Jack Kim is a town in Texas.", [place])];
    expect([...selfSubjectKeys(notes)]).toEqual(["jack kim"]);
    // only a person is the person: a place of the same name keeps its page
    expect(
      electPages(
        [notes[0] as Note, note(2, "Jack Kim is a town in Texas.", [place, place]), note(3, "You live in Jack Kim.", [place])],
        [],
        [],
        {},
      ).elected.map((each) => each.title),
    ).toContain("Jack Kim");
    expect(selfSubjectKeys([founded, note(2, "Jack Kim is a town in Texas.", [{ name: "Jack Kim", kind: "person" }])]).has("jack kim")).toBe(true);
    expect(selfSubjectKeys([founded, note(2, "Another words entirely about Jack Kim.", [place])]).has("jack kim")).toBe(true);
  });

  it("makes no page of a legal entity of the company they run", () => {
    const uk: NoteSubject = { name: "Hollowmere Laboratories UK Ltd", kind: "org" };
    const notes = [
      note(1, "Hollowmere Laboratories is your company.", [HYPER], { importance: 0.9 }),
      note(2, "Hollowmere Laboratories has a UK entity, Hollowmere Laboratories UK Ltd, with you as director.", [HYPER, uk], { importance: 0.9 }),
      note(3, "You are a director of Hollowmere Laboratories UK Ltd.", [uk], { importance: 0.9 }),
    ];
    const titles = electPages(notes, [], [], {}).elected.map((each) => each.title);
    expect(titles).toContain("Hollowmere Laboratories");
    expect(titles).not.toContain("Hollowmere Laboratories UK Ltd");
  });

  it("does not take a name of a list, a verb of its own or a boss's family for them", () => {
    const person = (name: string): NoteSubject => ({ name, kind: "person" });
    for (const [text, name] of [
      ["Dinner was with you, Ana Souza, Ben Lee and Cara Diaz.", "Ana Souza"],
      ["Ana Souza called you, Ben Lee emailed, and Cara Diaz did not.", "Ben Lee"],
      ["The people closest to you, Ana Souza says, are your family.", "Ana Souza"],
      ["A note from you (Ana Souza's idea).", "Ana Souza"],
      ["Ana Souza is your founder's wife.", "Ana Souza"],
      ["Ben Lee is your owner's son.", "Ben Lee"],
    ] as const) {
      expect([...selfSubjectKeys([note(1, text, [person(name)])])]).toEqual([]);
      expect([...selfSubjectKeys([note(1, text, [person(name)])], "Jack Kim")]).toEqual([]);
    }
  });

  it("does not take a longer name for the person's: Jack Kimura is not Jack Kim", () => {
    const notes = [
      note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK]),
      note(2, "Your roommate Jack works with Jack Kimura.", [
        { name: "Jack", kind: "person" },
        { name: "Jack Kimura", kind: "person" },
      ]),
    ];
    expect([...selfSubjectKeys(notes)]).toEqual(["jack kim"]);
  });

  it("keeps the page of their own company that is named like a legal entity of another", () => {
    const acme: NoteSubject = { name: "Acme", kind: "org" };
    const robotics: NoteSubject = { name: "Acme Robotics Ltd", kind: "org" };
    const notes = [
      note(1, "You worked at Acme for a summer.", [acme], { importance: 0.9 }),
      note(2, "Your company Acme Robotics Ltd builds drones.", [robotics], { importance: 0.9 }),
    ];
    expect(electPages(notes, [], [], {}).elected.map((each) => each.title)).toContain("Acme Robotics Ltd");
  });

  it("does not take a name in brackets or in a list, a guest of a sentence, or an owner's family for them", () => {
    const person = (name: string): NoteSubject => ({ name, kind: "person" });
    for (const [text, name, held] of [
      ["The company was founded by you, Jack Lee (CTO), and Ana Souza (COO).", "Jack Lee", "Jack Kim"],
      ["Founded by you, Ana Souza (CTO) and Ben Lee.", "Ana Souza", undefined],
      ["Mom called you, Ana Souza (her neighbour) and Ben.", "Ana Souza", undefined],
      ["Ben Lee called you (Ana Souza was there).", "Ana Souza", "Jack Kim"],
      ["Thank you (Ana Souza) for the gift.", "Ana Souza", "Jack Kim"],
      ["Ana Souza is your founder and CEO's wife.", "Ana Souza", undefined],
      ["Ana Souza was your owner and landlord's daughter.", "Ana Souza", undefined],
      ["You're Ana Souza’s closest friend.", "Ana Souza", "Jack Kim"],
      ["You are Ana Souza and Ben Wu's host.", "Ana Souza", "Jack Kim"],
      ["Flowers from you (Ana Souza, Ben Wu and Leo) arrived.", "Ana Souza", "Jack Kim"],
      ["If you are Ana Souza, say so.", "Ana Souza", "Jack Kim"],
      ["The company was founded by you, Jack Lee (CTO), Ana Souza (COO).", "Jack Lee", "Jack Kim"],
      ["The company was founded by you, Jack Lee (CTO), plus Ana Souza.", "Jack Lee", "Jack Kim"],
      ["The company was founded by you, Jack Lee; Ana Souza joined later.", "Jack Lee", "Jack Kim"],
    ] as const) {
      expect([...selfSubjectKeys([note(1, text, [person(name)])], held)]).toEqual([]);
    }
    const notes = [note(1, "Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).", [HYPER, JACK]), note(2, "You are Jack Kim.", [JACK])];
    expect([...selfSubjectKeys(notes)]).toEqual(["jack kim"]);
    const hyphen = [notes[0] as Note, note(2, "Your roommate Jack works with Jack Kim-Lee and Jack Kimura.", [{ name: "Jack", kind: "person" }])];
    expect([...selfSubjectKeys(hyphen)]).toEqual(["jack kim"]);
  });

  it("keeps the company they say they founded or run when another is named like it", () => {
    const acme: NoteSubject = { name: "Acme", kind: "org" };
    const robotics: NoteSubject = { name: "Acme Robotics Ltd", kind: "org" };
    for (const text of ["You founded Acme Robotics Ltd in 2021 and it builds drones.", "Acme Robotics Ltd, which you run, builds drones."]) {
      const notes = [note(1, "You worked at Acme for a summer.", [acme], { importance: 0.9 }), note(2, text, [robotics], { importance: 0.9 })];
      expect(electPages(notes, [], [], {}).elected.map((each) => each.title)).toContain("Acme Robotics Ltd");
    }
  });
});

describe("what the election costs at the limits", () => {
  // Notes of 2000 characters (the store's limit), full of punctuation: the election once took a minute and, with a name expression made for
  // each, ran a Worker out of memory. A name is looked for with a plain search now, so the work is the length of the notes.
  // A wall-clock bound on one run measures the runner's load, not the growth, so each shape is run at a size and at ten times it, in the
  // same process, and the cost may grow by no more than the notes did (10x) with room for noise (`Slack`); a quadratic election grows 100x.
  const Small = 100;
  const Large = 1000;
  const Slack = 2;
  // the test timeout is only for a hang: it must not be what a loaded runner trips
  const Hang = 120_000;
  const filler = "lorem, ipsum; dolor: sit (amet) — consectetur. ";
  const make = (count: number, named: (at: number) => readonly NoteSubject[], lead: (at: number) => string): Note[] =>
    Array.from({ length: count }, (_, at) => note(at + 1, `${lead(at)} ${filler.repeat(60)}`.slice(0, 2000), named(at)));

  /** The fastest of a few runs: load only ever adds time, so the least of them is the nearest to the work itself. */
  const fastest = (notes: readonly Note[]): number => {
    let least = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 3; run += 1) {
      const started = performance.now();
      electPages(notes, [], [], { person: "Jack Kim" });
      least = Math.min(least, performance.now() - started);
    }
    return least;
  };

  const grows = (build: (count: number) => Note[]): { small: number; large: number; ratio: number } => {
    fastest(build(Small)); // warms the code up, so the small size is not the one that pays for compiling it
    const small = fastest(build(Small));
    const large = fastest(build(Large));
    return { small, large, ratio: large / Math.max(small, 1) };
  };

  it(
    "is linear in the notes when every name is different",
    () => {
      const { small, large, ratio } = grows((count) =>
        make(
          count,
          (at) => [
            { name: `Person${at} Name${at}`, kind: "person" },
            { name: `Org${at} Ltd`, kind: "org" },
          ],
          (at) => `You, Person${at} Name${at}; Org${at} Ltd is your company, (and: others) - by you, Jack Kim (Rover);`,
        ),
      );
      expect(ratio, `${Small} notes took ${small} ms, ${Large} took ${large} ms`).toBeLessThan((Large / Small) * Slack);
    },
    Hang,
  );

  it(
    "is linear in the notes when many people share a first name, and a note names several",
    () => {
      const { small, large, ratio } = grows((count) =>
        make(
          count,
          (at) => [{ name: `Alex Name${at % 900}`, kind: "person" }],
          (at) => `Org${at % 7} Labs is your company. By you, Alex Name${at % 900} founded Alex Name1, Alex Name2, Alex Name3 you your;`,
        ),
      );
      expect(ratio, `${Small} notes took ${small} ms, ${Large} took ${large} ms`).toBeLessThan((Large / Small) * Slack);
    },
    Hang,
  );

  it("settles nobody from a note it reads only the start of", () => {
    // a name set after 'you' past the characters read is not read: it is not taken for the person
    const late = note(1, `${"x".repeat(900)} Hollowmere Laboratories was founded in 2018 by you, Jack Kim (Rover).`, [HYPER, JACK]);
    expect(selfSubjectKeys([late]).size).toBe(0);
  });
});
