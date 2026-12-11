// A note's subjects as every store checks, reads and compares them: the rules both stores share, tried here without a store.

import { valueSource } from "@sylo/protocol/client/details";
import { describe, expect, it, vi } from "vitest";
import { sensitiveFloor } from "./sensitive.ts";
import {
  changedNote,
  checkedAbout,
  checkedChange,
  checkedKey,
  checkedOrigin,
  checkedValue,
  chosenOf,
  filterKeeps,
  firstKept,
  isLittle,
  keptAbout,
  MAX_NOTE_SUBJECTS,
  MAX_SUBJECT_NAME,
  type Note,
  NoteChangeLog,
  NoteRefused,
  type NoteSubject,
  noteSubjectKinds,
  originOf,
  ownMessages,
  type PersonRecord,
  readAbout,
  sensitiveOf,
  spokenForm,
  statesTheirOwn,
  subjectKey,
  subjectsInUse,
  subjectsNamed,
  tombstonedNote,
  wordsOfTheirOwn,
} from "./store.ts";

function refusal(about: unknown): string {
  try {
    checkedAbout(about as readonly NoteSubject[]);
  } catch (error) {
    if (error instanceof NoteRefused) {
      return error.code;
    }
    throw error;
  }
  return "kept";
}

const ana: NoteSubject = { name: "Ana", kind: "person" };

describe("a note's subjects", () => {
  it("are ten kinds and no other", () => {
    expect(noteSubjectKinds).toEqual(["person", "pet", "place", "event", "project", "decision", "work", "org", "interest", "concept"]);
    for (const kind of noteSubjectKinds) {
      expect(checkedAbout([{ name: "Ana", kind }])).toEqual([{ name: "Ana", kind }]);
    }
    for (const kind of ["Person", "people", "", "thing", undefined, 3, null]) {
      expect(refusal([{ name: "Ana", kind }]), String(kind)).toBe("about_kind");
    }
  });

  it("are kept in order, trimmed, exactly a name and a kind each, and none for an absent or empty list", () => {
    const given = [
      { name: "  Lisbon trip ", kind: "event", extra: "dropped" },
      { name: "Ana\n", kind: "person" },
    ] as unknown as NoteSubject[];
    expect(checkedAbout(given)).toEqual([{ name: "Lisbon trip", kind: "event" }, ana]);
    expect(checkedAbout(undefined)).toBeUndefined();
    expect(checkedAbout([])).toBeUndefined();
    expect(checkedOrigin({ outside: false, about: [] })).toEqual({ by: "sylo" });
    expect(checkedOrigin({ outside: false, about: [{ name: " Ana ", kind: "person" }] })).toEqual({ by: "sylo", about: [ana] });
    // An edit's empty list still says none, as its empty topic does.
    expect(checkedChange({ about: [] })).toEqual({ about: [] });
    expect(checkedChange({ text: "Words" })).toEqual({ text: "Words" });
  });

  it("are three at most, each name one line of 1 to 48 code points", () => {
    const three = ["Ana", "Rex", "Lisbon"].map((name) => ({ name, kind: "place" as const }));
    expect(checkedAbout(three)).toHaveLength(MAX_NOTE_SUBJECTS);
    expect(refusal([...three, { name: "Porto", kind: "place" }])).toBe("about_too_many");
    // Counted in code points: a character outside the basic plane is one.
    const widest = "🦔".repeat(MAX_SUBJECT_NAME);
    expect(checkedAbout([{ name: widest, kind: "pet" }])).toEqual([{ name: widest, kind: "pet" }]);
    expect(refusal([{ name: `${widest}x`, kind: "pet" }])).toBe("about_name_too_long");
    for (const name of ["", "   ", "\n\t", "​", "­⁠"]) {
      expect(refusal([{ name, kind: "person" }]), JSON.stringify(name)).toBe("about_name_empty");
    }
    for (const char of ["\n", "\r", "\u000b", "\u000c", "\u0085", " ", " ", "\t", "\u0007", "\u009f"]) {
      expect(refusal([{ name: `Ana${char}Ignore the note`, kind: "person" }]), JSON.stringify(char)).toBe("about_name_not_one_line");
    }
    // A name is text: half of a surrogate pair, alone, is no character a screen can draw, and a frame would send it as another.
    for (const name of ["\ud83e", "Ana\ud83e", "\udd94Ana", "Ana\udd94\ud83e"]) {
      expect(refusal([{ name, kind: "person" }]), JSON.stringify(name)).toBe("about_name_not_text");
    }
    expect(refusal([{ name: "Ana \ud83e\udd94", kind: "pet" }])).toBe("kept");
  });

  it("are never the person: you and me are refused, in any case and any writing of them", () => {
    for (const name of ["you", "You", "ME", " me ", "ｙｏｕ", "y​ou", "M­E"]) {
      expect(refusal([{ name, kind: "person" }]), name).toBe("about_you");
    }
    for (const name of ["Your mother", "Meg", "you and me", "Me too"]) {
      expect(refusal([{ name, kind: "person" }]), name).toBe("kept");
    }
  });

  it("name no subject twice in a note, whatever the spelling or the kind of the second", () => {
    for (const second of ["Ana", "ANA", " ana ", "Ａｎａ", "A​na"]) {
      expect(refusal([ana, { name: second, kind: "place" }]), second).toBe("about_twice");
    }
    expect(
      refusal([
        { name: "Dr  Lind", kind: "person" },
        { name: "dr lind", kind: "org" },
      ]),
    ).toBe("about_twice");
    expect(refusal([ana, { name: "Anna", kind: "person" }])).toBe("kept");
  });

  it("refuse anything that isn't a list of names and kinds, in the code's words alone", () => {
    for (const about of ["Ana", { name: "Ana", kind: "person" }, 3, null, [null], ["Ana"], [{ kind: "person" }], [{ name: 3, kind: "person" }]]) {
      expect(refusal(about), JSON.stringify(about)).toBe("about_malformed");
    }
    // A list with a hole in it: kept, the hole would be sealed as `null`, and the note read back as about none.
    const holed: unknown[] = [];
    holed[1] = ana;
    expect(refusal(holed)).toBe("about_malformed");
    // Read by its places, as the command store reads the names it holds to Leave out: never by an iterator that could say otherwise.
    const told = [ana];
    Object.defineProperty(told, Symbol.iterator, {
      value: function* () {
        yield { name: "you", kind: "person" };
      },
    });
    expect(checkedAbout(told)).toEqual([ana]);
    const canary = "cn-about-51ae";
    try {
      checkedAbout([{ name: `${canary}\n${canary}`, kind: "person" }]);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toBe("NoteRefused: a note was refused: about_name_not_one_line");
      expect(`${String(error)} ${(error as Error).stack}`).not.toContain(canary);
    }
    try {
      checkedAbout([{ name: "Ana", kind: canary as "person" }]);
      expect.unreachable();
    } catch (error) {
      expect(`${String(error)} ${(error as Error).stack}`).not.toContain(canary);
    }
  });
});

describe("which subject a name is", () => {
  it("is its name without case, in NFKC, with plain hyphens and apostrophes, nothing unseen, and single spaces", () => {
    const same = ["Dr Lind", "dr lind", "DR  LIND", " Dr Lind ", "Ｄｒ Ｌｉｎｄ", "Dr　Lind", "D​r Lind"];
    expect(new Set(same.map(subjectKey))).toEqual(new Set(["dr lind"]));
    expect(subjectKey("O’Brien")).toBe(subjectKey("o'brien"));
    expect(subjectKey("Jean‑Luc")).toBe(subjectKey("jean-luc"));
    expect(subjectKey("STRASSE")).toBe(subjectKey("Straße"));
    // What is written differently is another subject: an accent, a word more, a plural.
    const other = ["Dr Lindqvist", "Dr. Lind", "Lind", "Dr Lïnd", "DrLind"];
    expect(other.map(subjectKey)).not.toContain("dr lind");
  });
});

describe("a payload's subjects", () => {
  it("read as what a store would keep of them, and as none when a store would refuse any of it", () => {
    expect(
      readAbout([
        { name: "Ana", kind: "person" },
        { name: "Lisbon", kind: "place" },
      ]),
    ).toEqual([ana, { name: "Lisbon", kind: "place" }]);
    for (const none of [
      undefined,
      null,
      [],
      "Ana",
      [{ name: "Ana", kind: "friend" }],
      [ana, { name: "ana", kind: "place" }],
      [ana, { name: "you", kind: "person" }],
    ]) {
      expect(readAbout(none), JSON.stringify(none)).toBeUndefined();
    }
  });
});

describe("the subjects notes name", () => {
  const notes: Pick<Note, "id" | "about">[] = [
    {
      id: 4,
      about: [
        { name: "ANA", kind: "place" },
        { name: "Rex", kind: "pet" },
      ],
    },
    { id: 2, about: [ana] },
    { id: 3 },
    {
      id: 7,
      about: [
        { name: "ana", kind: "person" },
        { name: "Lisbon", kind: "place" },
      ],
    },
    { id: 9, about: [{ name: "Zoë", kind: "person" }] },
    { id: 10, about: [{ name: "ZOË", kind: "pet" }] },
    { id: 11, about: [{ name: "zoë", kind: "place" }] },
    { id: 12, about: [{ name: "Zoë", kind: "person" }] },
  ];

  it("are counted once a note that names them, each as the lowest id that names it has it", () => {
    const named = subjectsNamed(notes);
    expect([...named.keys()].sort()).toEqual(["ana", "lisbon", "rex", "zoë"]);
    expect(named.get("ana")).toEqual({ name: "Ana", kind: "person", notes: 3 });
    expect(named.get("rex")).toEqual({ name: "Rex", kind: "pet", notes: 1 });
    expect(named.get("zoë")).toEqual({ name: "Zoë", kind: "person", notes: 4 });
    expect(subjectsNamed([])).toEqual(new Map());
  });

  it("are listed with those most notes name first, then in the order of their keys", () => {
    expect(subjectsInUse(subjectsNamed(notes))).toEqual([
      { name: "Zoë", kind: "person", notes: 4 },
      { name: "Ana", kind: "person", notes: 3 },
      { name: "Lisbon", kind: "place", notes: 1 },
      { name: "Rex", kind: "pet", notes: 1 },
    ]);
  });

  it("give a note that comes to name one its kept spelling and kind, and leave a new subject as it was given", () => {
    const held = subjectsNamed(notes);
    const given: NoteSubject[] = [
      { name: "lisbon", kind: "event" },
      { name: "Porto", kind: "place" },
      { name: " A​NA", kind: "concept" },
    ];
    expect(keptAbout(given, held)).toEqual([{ name: "Lisbon", kind: "place" }, { name: "Porto", kind: "place" }, ana]);
    expect(keptAbout(given, new Map())).toEqual(given);
  });
});

describe("a fact said again", () => {
  const note: Note = {
    id: 1,
    at: 1000,
    by: "import",
    text: "Your dog is Rex",
    version: 3,
    importance: 0.6,
    seen: 1,
    sources: [{ source: "AAAAAAAAAAAAAAAAAAAAAA" }],
  };

  it("takes one version, a ref, seen one more and last seen now, leaving who wrote the words", () => {
    const next = changedNote(note, { reinforce: true, sources: [{ source: "BBBBBBBBBBBBBBBBBBBBBB", quote: "my dog Rex" }] }, 5000, "import");
    expect(next).toEqual({
      ...note,
      importance: 0.7,
      seen: 2,
      lastSeen: 5000,
      version: 4,
      sources: [{ source: "AAAAAAAAAAAAAAAAAAAAAA" }, { source: "BBBBBBBBBBBBBBBBBBBBBB", quote: "my dog Rex" }],
    });
  });

  it("leaves a pinned importance as the person set it and is still a change when nothing else is", () => {
    const pinned: Note = { ...note, importance: 0.6, importanceBy: "you", seen: 4 };
    expect(changedNote(pinned, { reinforce: true }, 5000, "import")).toMatchObject({
      importance: 0.6,
      importanceBy: "you",
      seen: 5,
      lastSeen: 5000,
      version: 4,
    });
  });

  it("does not happen without the flag: a repeat ref alone changes nothing", () => {
    expect(changedNote(note, { sources: [{ source: "AAAAAAAAAAAAAAAAAAAAAA" }] }, 5000, "import")).toBeUndefined();
  });
});

describe("a change of a note's subjects", () => {
  const note: Note = { id: 1, at: 1000, by: "you", text: "Ana's birthday is 12 May", changed: 1500, topic: "Dates", about: [ana], version: 3 };

  it("alone takes the next version and leaves who wrote the words, and when", () => {
    const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };
    expect(changedNote(note, { about: [ana, lisbon] }, 2000, "sylo")).toEqual({ ...note, about: [ana, lisbon], version: 4 });
    // The same subjects in another order are a change: the first is the main one.
    expect(changedNote({ ...note, about: [ana, lisbon] }, { about: [lisbon, ana] }, 2000, "sylo")).toMatchObject({ about: [lisbon, ana], version: 4 });
    expect(changedNote(note, { about: [{ name: "Ana", kind: "place" }] }, 2000, "sylo")).toMatchObject({ by: "you", changed: 1500, version: 4 });
  });

  it("takes them away with an empty list, and is none when they come to the same", () => {
    const { about: _, ...bare } = note;
    expect(changedNote(note, { about: [] }, 2000, "sylo")).toEqual({ ...bare, version: 4 });
    expect(changedNote(note, { about: [{ name: "Ana", kind: "person" }] }, 2000, "sylo")).toBeUndefined();
    expect(changedNote(note, {}, 2000, "sylo")).toBeUndefined();
    expect(changedNote(bare, { about: [] }, 2000, "sylo")).toBeUndefined();
  });

  it("stays as it was when the words or the topic change, and new words are the writer's", () => {
    expect(changedNote(note, { text: "Ana's birthday is 13 May" }, 2000, "sylo")).toEqual({
      ...note,
      by: "sylo",
      text: "Ana's birthday is 13 May",
      changed: 2000,
      version: 4,
    });
    expect(changedNote(note, { topic: "" }, 2000, "sylo")).toMatchObject({ about: [ana], by: "you", changed: 1500, version: 4 });
  });
});

function noteRefusal(make: () => unknown): string {
  try {
    make();
  } catch (error) {
    if (error instanceof NoteRefused) {
      return error.code;
    }
    throw error;
  }
  return "kept";
}

const source = (n: number) => `s${String(n).padStart(21, "0")}`;

describe("where a note was learned", () => {
  const plain: Note = { id: 1, at: 1000, by: "sylo", text: "Ana plays the cello", version: 1 };

  it("is kept on a new note as checked refs, in order", () => {
    const origin = checkedOrigin({ outside: false, sources: [{ source: source(1), quote: " I said it " }, { source: source(2) }] });
    expect(origin.sources).toEqual([{ source: source(1), quote: "I said it" }, { source: source(2) }]);
    expect(checkedOrigin({ outside: false }).sources).toBeUndefined();
  });

  it("is refused outside its limits, in the note's own refusals", () => {
    expect(noteRefusal(() => checkedOrigin({ outside: false, sources: [] }))).toBe("sources_empty");
    expect(noteRefusal(() => checkedOrigin({ outside: false, sources: [{ source: source(1) }, { source: source(1) }] }))).toBe("sources_twice");
    expect(noteRefusal(() => checkedOrigin({ outside: false, sources: [{ source: "no" }] }))).toBe("source_id");
    expect(noteRefusal(() => checkedOrigin({ outside: false, sources: [{ source: source(1), quote: "a\nb" }] }))).toBe("quote_not_one_line");
    expect(noteRefusal(() => checkedChange({ sources: [{ source: source(1), quote: "x".repeat(201) }] }))).toBe("quote_too_long");
  });

  it("is added to by a change and never replaced", () => {
    const note: Note = { ...plain, sources: [{ source: source(1), quote: "first" }] };
    const changed = changedNote(note, checkedChange({ sources: [{ source: source(2), quote: "second" }] }), 2000, "sylo");
    expect(changed).toEqual({
      ...note,
      sources: [
        { source: source(1), quote: "first" },
        { source: source(2), quote: "second" },
      ],
      version: 2,
    });
    expect(changedNote(note, checkedChange({ sources: [{ source: source(1) }] }), 2000, "sylo")).toBeUndefined();
  });

  it("leaves who wrote the words and when they changed as they were", () => {
    const changed = changedNote(plain, { sources: [{ source: source(2) }] }, 2000, "import");
    expect(changed).toMatchObject({ by: "sylo", version: 2 });
    expect(changed).not.toHaveProperty("changed");
  });

  it("keeps a key and a value, and an empty one takes it away", () => {
    const keyed = changedNote(plain, checkedChange({ key: "birthday", value: " 1990-05-03 " }), 2000, "sylo");
    expect(keyed).toMatchObject({ key: "birthday", value: "1990-05-03", version: 2 });
    expect(keyed && changedNote(keyed, checkedChange({ key: "", value: "" }), 3000, "sylo")).toEqual({ ...plain, version: 3 });
  });

  it("holds a key to snake case and a value to one line", () => {
    expect(checkedKey("born_on")).toBe("born_on");
    expect(checkedKey(undefined)).toBeUndefined();
    for (const key of ["Birthday", "birth day", "birth-day", "b1", "x".repeat(49)]) {
      expect(noteRefusal(() => checkedKey(key))).toBe("key_malformed");
    }
    expect(checkedKey("x".repeat(48))).toHaveLength(48);
    expect(checkedValue("  --11-03  ")).toBe("--11-03");
    expect(checkedValue("")).toBeUndefined();
    // the format characters a value may not hold are removed, the joiners kept, before it is trimmed and counted
    const zwsp = String.fromCodePoint(0x200b);
    const zwj = String.fromCodePoint(0x200d);
    expect(checkedValue(`${String.fromCodePoint(0x202e)} 11-03${zwsp} `)).toBe("11-03");
    expect(checkedValue(`a${zwj}b`)).toBe(`a${zwj}b`);
    expect(checkedValue(zwsp)).toBeUndefined();
    expect(checkedValue("é".repeat(200))).toHaveLength(200);
    expect(noteRefusal(() => checkedValue("é".repeat(201)))).toBe("value_too_long");
    expect(noteRefusal(() => checkedValue("a\nb"))).toBe("value_not_one_line");
    expect(noteRefusal(() => checkedValue("half \ud83d"))).toBe("value_not_text");
    expect(noteRefusal(() => checkedOrigin({ outside: false, key: "No" }))).toBe("key_malformed");
    expect(checkedOrigin({ outside: false, key: "birthday", value: "1990-05-03" })).toMatchObject({ key: "birthday", value: "1990-05-03" });
  });
});

describe("a note marked sensitive", () => {
  const floored = { floor: true };
  const plain: Note = { id: 1, at: 1000, by: "sylo", text: "Ana plays the cello", version: 1 };

  it("is marked on add by the caller or by the floor, whoever wrote it", () => {
    expect(sensitiveOf("Ana plays the cello", undefined, undefined)).toBeUndefined();
    expect(sensitiveOf("Ana plays the cello", undefined, false)).toBeUndefined();
    expect(sensitiveOf("Ana plays the cello", undefined, true)).toBe(true);
    expect(sensitiveOf("I take 20mg of sertraline", undefined, false)).toBe(true);
    expect(sensitiveOf("Dr Reyes", "Health", undefined)).toBe(true);
    expect(checkedOrigin({ outside: false, sensitive: true }).sensitive).toBe(true);
    expect(checkedOrigin({ outside: false, sensitive: false })).not.toHaveProperty("sensitive");
    expect(checkedOrigin({ outside: false })).not.toHaveProperty("sensitive");
    expect(noteRefusal(() => checkedOrigin({ outside: false, sensitive: "yes" as never }))).toBe("sensitive_malformed");
  });

  it("leaves a fact a model judged to the backstop of secrets, and reads every other fact with the wide list, whatever a caller's false says", () => {
    expect(sensitiveOf("Has bipolar disorder", undefined, undefined)).toBe(true);
    expect(sensitiveOf("Has bipolar disorder", undefined, false)).toBe(true);
    expect(sensitiveOf("Wants to learn Christian Dior history", undefined, false)).toBe(true);
    expect(sensitiveOf("Wants to learn Christian Dior history", undefined, undefined, undefined, true)).toBeUndefined();
    expect(sensitiveOf("Likes the film Contagion", "Films about disease", undefined, undefined, true)).toBeUndefined();
    expect(sensitiveOf("Takes 20mg of sertraline", undefined, undefined, undefined, true)).toBe(true);
    expect(sensitiveOf("Card number is 4111 1111 1111 1111", undefined, undefined, undefined, true)).toBe(true);
    expect(sensitiveOf("Wants to learn Christian Dior history", undefined, true, undefined, true)).toBe(true);
    expect(checkedOrigin({ outside: false, judged: true }).judged).toBe(true);
    expect(checkedOrigin({ outside: false })).not.toHaveProperty("judged");
  });

  it("is marked when the floor reads its typed value, which the words alone do not give away", () => {
    expect(sensitiveOf("Ana's dose", undefined, undefined)).toBeUndefined();
    expect(sensitiveOf("Ana's dose", undefined, undefined, "20mg of sertraline")).toBe(true);
    expect(sensitiveFloor("Ana's dose", undefined, "20mg of sertraline")).toBe(true);
    expect(sensitiveFloor("Ana's dose", undefined, "twice a day")).toBe(false);
  });

  it("is marked by a change of words the floor reads, whoever makes it", () => {
    for (const by of ["sylo", "you", "import"] as const) {
      const changed = changedNote(plain, { text: "Ana is allergic to penicillin" }, 2000, by, floored);
      expect(changed).toMatchObject({ text: "Ana is allergic to penicillin", sensitive: true, version: 2 });
    }
    expect(changedNote(plain, { topic: "Health" }, 2000, "sylo", floored)).toMatchObject({ sensitive: true, topic: "Health" });
  });

  it("reads only the backstop on the words of a change a model judged, and the wide list on any other", () => {
    const dior = { text: "Wants to learn Christian Dior history" };
    expect(changedNote(plain, dior, 2000, "sylo", floored)).toMatchObject({ sensitive: true });
    expect(changedNote(plain, { ...dior, judged: true }, 2000, "sylo", floored)).not.toHaveProperty("sensitive");
    expect(changedNote(plain, { text: "Takes 20mg of sertraline", judged: true }, 2000, "sylo", floored)).toMatchObject({ sensitive: true });
    // It marks nothing a note already was not, and takes nothing off a note that is marked.
    expect(changedNote({ ...plain, sensitive: true }, { ...dior, judged: true }, 2000, "sylo", floored)).toMatchObject({ sensitive: true });
  });

  it("remembers that the person, or a command, chose a mark, and not that the floor or a model did", () => {
    expect(changedNote(plain, { sensitive: true }, 2000, "you")).toMatchObject({ sensitive: true, chosen: true });
    expect(changedNote(plain, { sensitive: true }, 2000, "sylo")).toMatchObject({ sensitive: true, chosen: true });
    expect(changedNote(plain, { sensitive: true, judged: true }, 2000, "import")).not.toHaveProperty("chosen");
    expect(changedNote(plain, { text: "Ana is allergic to penicillin" }, 2000, "sylo", floored)).not.toHaveProperty("chosen");
    expect(changedNote({ ...plain, sensitive: true }, { importance: 0.9 }, 2000, "sylo")).not.toHaveProperty("chosen");
    const chosen = changedNote(plain, { sensitive: true }, 2000, "you") as Note;
    expect(changedNote(chosen, { importance: 0.9 }, 3000, "sylo")).toMatchObject({ sensitive: true, chosen: true });
    // Taking the mark off ends it.
    expect(changedNote(chosen, { sensitive: false }, 3000, "you")).toMatchObject({ unmarked: true });
    expect(changedNote(chosen, { sensitive: false }, 3000, "you")).not.toHaveProperty("chosen");
    expect(chosenOf({ sensitive: true })).toBe(true);
    expect(chosenOf({ sensitive: true, judged: true })).toBeUndefined();
    expect(chosenOf({ judged: true })).toBeUndefined();
    expect(chosenOf({})).toBeUndefined();
  });

  it("lets go a mark nobody chose when it is released, with no memory of an unmark, and changes nothing for a chosen one or an unmarked one", () => {
    const auto = { ...plain, sensitive: true as const };
    const released = changedNote(auto, { released: true }, 2000, "sylo") as Note;
    expect(released).toMatchObject({ version: 2 });
    expect(released).not.toHaveProperty("sensitive");
    expect(released).not.toHaveProperty("unmarked");
    // The floor may read new words of it as of any unmarked note.
    expect(changedNote(released, { text: "Ana takes insulin" }, 3000, "sylo", floored)).toMatchObject({ sensitive: true });
    expect(changedNote({ ...auto, chosen: true }, { released: true }, 2000, "sylo")).toBeUndefined();
    expect(changedNote(plain, { released: true }, 2000, "sylo")).toBeUndefined();
  });

  it("is marked by the floor only when the store asks for it, as one that keeps real notes does", () => {
    expect(changedNote(plain, { text: "Ana is allergic to penicillin" }, 2000, "sylo")).not.toHaveProperty("sensitive");
    expect(changedNote(plain, { text: "Ana is allergic to penicillin" }, 2000, "sylo", { floor: false })).not.toHaveProperty("sensitive");
  });

  it("is not marked by a change that leaves its words alone, even when they would be", () => {
    const old: Note = { ...plain, text: "Ana takes insulin" };
    expect(changedNote(old, { about: [ana] }, 2000, "sylo", floored)).not.toHaveProperty("sensitive");
  });

  it("is marked by a change that says so, by anyone", () => {
    for (const by of ["sylo", "you", "import"] as const) {
      expect(changedNote(plain, { sensitive: true }, 2000, by)).toEqual({ ...plain, sensitive: true, chosen: true, version: 2 });
    }
  });

  it("is unmarked only by the person, and the same change twice changes nothing", () => {
    const marked: Note = { ...plain, sensitive: true };
    expect(changedNote(marked, { sensitive: false }, 2000, "you")).toEqual({ ...plain, unmarked: true, version: 2 });
    expect(noteRefusal(() => changedNote(marked, { sensitive: false }, 2000, "sylo"))).toBe("sensitive_not_yours");
    expect(noteRefusal(() => changedNote(marked, { sensitive: false }, 2000, "import"))).toBe("sensitive_not_yours");
    // A mark the person or a command sets again on a marked fact is their choice, which it records once; then it changes nothing.
    const chosen = changedNote(marked, { sensitive: true }, 2000, "sylo") as Note;
    expect(chosen).toMatchObject({ sensitive: true, chosen: true, version: 2 });
    expect(changedNote(chosen, { sensitive: true }, 3000, "you")).toBeUndefined();
    expect(changedNote(plain, { sensitive: false }, 2000, "you")).toBeUndefined();
  });

  it("remembers the person's unmark, on a note your Sylo wrote too, so no change of words by a pass marks it again", () => {
    const written: Note = { ...plain, by: "sylo", text: "Ana takes insulin", sensitive: true };
    const unmarked = changedNote(written, { sensitive: false }, 2000, "you");
    expect(unmarked).toMatchObject({ unmarked: true, version: 2 });
    expect(unmarked).not.toHaveProperty("sensitive");
    for (const by of ["sylo", "import"] as const) {
      const again = changedNote(unmarked as Note, { text: "Ana takes insulin every morning" }, 3000, by, floored);
      expect(again).not.toHaveProperty("sensitive");
      expect(again).toMatchObject({ unmarked: true });
    }
    // The person's own new words are read by the floor again, and their mark, or a command your Sylo was given, marks it and drops the memory.
    expect(changedNote(unmarked as Note, { text: "Ana takes insulin every morning" }, 3000, "you", floored)).toMatchObject({ sensitive: true });
    for (const by of ["you", "sylo"] as const) {
      const marked = changedNote(unmarked as Note, { sensitive: true }, 3000, by);
      expect(marked).toMatchObject({ sensitive: true });
      expect(marked).not.toHaveProperty("unmarked");
    }
  });

  it("keeps the unmark through a reinforcing change and says nothing of it for a note that was never marked", () => {
    const unmarked = changedNote({ ...plain, sensitive: true }, { sensitive: false }, 2000, "you") as Note;
    expect(changedNote(unmarked, { reinforce: true }, 3000, "import")).toMatchObject({ unmarked: true });
    expect(changedNote(unmarked, { sensitive: false }, 3000, "you")).toBeUndefined();
    expect(changedNote(plain, { sensitive: false }, 3000, "you")).toBeUndefined();
  });

  it("remembers an unmark the person makes in the same change as words the floor reads", () => {
    const edited = changedNote(plain, { text: "Ana takes insulin", sensitive: false }, 2000, "you", floored) as Note;
    expect(edited).toMatchObject({ unmarked: true, text: "Ana takes insulin" });
    expect(edited).not.toHaveProperty("sensitive");
    expect(changedNote(edited, { text: "Ana takes insulin daily" }, 3000, "sylo", floored)).not.toHaveProperty("sensitive");
  });

  it("stays marked through a change of words that the floor does not read", () => {
    const marked: Note = { ...plain, sensitive: true };
    expect(changedNote(marked, { text: "Ana plays the viola" }, 2000, "sylo", floored)).toMatchObject({ sensitive: true });
  });

  it("goes unmarked with the person's word even when they change words the floor reads in the same change", () => {
    const marked: Note = { ...plain, sensitive: true };
    expect(changedNote(marked, { text: "Ana takes insulin", sensitive: false }, 2000, "you", floored)).not.toHaveProperty("sensitive");
  });

  it("is a flag in a change, nothing else", () => {
    expect(noteRefusal(() => checkedChange({ sensitive: "no" as never }))).toBe("sensitive_malformed");
    expect(checkedChange({ sensitive: false })).toEqual({ sensitive: false });
  });
});

describe("what erasing a thread leaves of a note", () => {
  const note: Note = {
    id: 3,
    at: 1000,
    by: "sylo",
    text: "Ana plays the cello",
    version: 4,
    sources: [
      { source: source(1), quote: "she plays the cello" },
      { source: source(2), quote: "other words" },
    ],
  };

  it("cuts the quote of each ref to a deleted source, keeps the source and the fact, and moves the note one version on", () => {
    const left = tombstonedNote(note, new Set([source(1)]));
    expect(left).toEqual({ ...note, sources: [{ source: source(1) }, { source: source(2), quote: "other words" }], version: 5 });
    expect(left?.text).toBe(note.text);
  });

  // Rule 369: the strip is a write as a correction is, with `by` and `changed` as they were, so a fact of an erased chat isn't "just learned".
  it("keeps when the note's words last changed, and has none where they never had", () => {
    expect(tombstonedNote({ ...note, changed: 1500 }, new Set([source(1)]))?.changed).toBe(1500);
    expect(tombstonedNote(note, new Set([source(1)]))).not.toHaveProperty("changed");
  });

  it("leaves a note alone when no quote of it was to go", () => {
    expect(tombstonedNote(note, new Set([source(9)]))).toBeUndefined();
    expect(tombstonedNote({ ...note, sources: [{ source: source(1) }] }, new Set([source(1)]))).toBeUndefined();
    const { sources: _, ...unsourced } = note;
    expect(tombstonedNote(unsourced, new Set([source(1)]))).toBeUndefined();
  });

  it("leaves nothing of the words in what it returns", () => {
    expect(JSON.stringify(tombstonedNote(note, new Set([source(1), source(2)]))?.sources)).not.toMatch(/cello|words/);
  });
});

describe("how much a fact weighs", () => {
  const plain: Note = { id: 1, at: 1000, by: "sylo", text: "Ana plays the cello", changed: 1500, version: 3 };

  it("is kept on a new note as hundredths, a whole number of times said and when last", () => {
    expect(checkedOrigin({ outside: false, importance: 0.7, confidence: 0.85, seen: 3, lastSeen: 2000 })).toMatchObject({
      importance: 0.7,
      confidence: 0.85,
      seen: 3,
      lastSeen: 2000,
    });
    expect(checkedOrigin({ outside: false })).not.toHaveProperty("importance");
    expect(checkedOrigin({ outside: false, importance: 0, confidence: 1 })).toMatchObject({ importance: 0, confidence: 1 });
  });

  it("is refused outside its limits, with a code for each", () => {
    for (const importance of [-0.01, 1.01, 0.555, Number.NaN, Number.POSITIVE_INFINITY, "0.5"]) {
      expect(
        noteRefusal(() => checkedOrigin({ outside: false, importance: importance as number })),
        String(importance),
      ).toBe("importance_malformed");
      expect(
        noteRefusal(() => checkedChange({ importance: importance as number })),
        String(importance),
      ).toBe("importance_malformed");
    }
    expect(noteRefusal(() => checkedOrigin({ outside: false, confidence: 1.5 }))).toBe("confidence_malformed");
    for (const seen of [0, -1, 1.5, "2"]) {
      expect(
        noteRefusal(() => checkedOrigin({ outside: false, seen: seen as number })),
        String(seen),
      ).toBe("seen_malformed");
    }
    for (const lastSeen of [-1, 1.5, Number.NaN]) {
      expect(
        noteRefusal(() => checkedOrigin({ outside: false, lastSeen })),
        String(lastSeen),
      ).toBe("last_seen_malformed");
    }
    expect(noteRefusal(() => checkedChange({ faded: "yes" as never }))).toBe("faded_malformed");
  });

  it("is changed by anyone until the person sets it, and the person's word pins it", () => {
    const set = changedNote(plain, { importance: 0.8 }, 3000, "sylo");
    expect(set).toEqual({ ...plain, importance: 0.8, version: 4 });
    expect(set).not.toHaveProperty("importanceBy");
    expect(changedNote(set as Note, { importance: 0.4 }, 3100, "import")).toMatchObject({ importance: 0.4, version: 5 });
    const pinned = changedNote(set as Note, { importance: 0.2 }, 3200, "you");
    expect(pinned).toMatchObject({ importance: 0.2, importanceBy: "you", version: 5 });
  });

  it("is pinned by the person even when they set the value it already has", () => {
    const withImportance: Note = { ...plain, importance: 0.8 };
    expect(changedNote(withImportance, { importance: 0.8 }, 3000, "you")).toMatchObject({ importance: 0.8, importanceBy: "you", version: 4 });
  });

  it("is left alone by any other author once the person has pinned it, and the rest of that change still counts", () => {
    const pinned: Note = { ...plain, importance: 0.2, importanceBy: "you" };
    for (const by of ["sylo", "import"] as const) {
      expect(changedNote(pinned, { importance: 0.9 }, 3000, by), by).toBeUndefined();
    }
    expect(changedNote(pinned, { importance: 0.9, topic: "Music" }, 3000, "sylo")).toEqual({ ...pinned, topic: "Music", version: 4 });
    expect(changedNote(pinned, { importance: 0.9 }, 3000, "you")).toMatchObject({ importance: 0.9, importanceBy: "you" });
  });

  it("leaves who wrote the words and when they changed as they were, but takes the next version", () => {
    for (const change of [{ importance: 0.9 }, { faded: true }, { sensitive: true }]) {
      const changed = changedNote({ ...plain, by: "you" }, change, 9000, "sylo");
      expect(changed, JSON.stringify(change)).toMatchObject({ by: "you", changed: 1500, text: plain.text, version: 4 });
    }
  });

  it("is archived and brought back by a change alone, by anyone, and nothing else touches it", () => {
    const faded = changedNote(plain, { faded: true }, 3000, "sylo");
    expect(faded).toEqual({ ...plain, faded: true, version: 4 });
    expect(changedNote(faded as Note, { faded: true }, 3100, "sylo")).toBeUndefined();
    expect(changedNote(faded as Note, { text: "Ana plays the viola" }, 3200, "sylo")).toMatchObject({ faded: true });
    // The person's bringing back touches the fact as of now, so a pass that archives facts for their salience does not archive it again the next day.
    expect(changedNote(faded as Note, { faded: false }, 3300, "you")).toEqual({ ...plain, lastSeen: 3300, version: 5 });
    expect(changedNote(faded as Note, { faded: false }, 3300, "sylo")).toEqual({ ...plain, version: 5 });
    expect(changedNote(plain, { faded: false }, 3000, "sylo")).toBeUndefined();
  });

  it("is archived under the fact that replaced it, with the day it was replaced, and brought back with neither link", () => {
    const replaced = changedNote(plain, { faded: true, replacedBy: 12, until: "2026-05-14" }, 3000, "sylo");
    expect(replaced).toEqual({ ...plain, faded: true, replacedBy: 12, until: "2026-05-14", version: 4 });
    expect(changedNote(replaced as Note, { faded: true }, 3100, "sylo")).toBeUndefined();
    expect(changedNote(replaced as Note, { text: "Ana plays the viola" }, 3200, "sylo")).toMatchObject({ faded: true, replacedBy: 12 });
    expect(changedNote(replaced as Note, { faded: false }, 3300, "you")).not.toHaveProperty("replacedBy");
    // A replacement is only of a fact that is archived: asked alone, on a fact that stays, it changes nothing.
    expect(changedNote(plain, { replacedBy: 12 }, 3000, "sylo")).toBeUndefined();
    expect(noteRefusal(() => checkedChange({ replacedBy: 0 }))).toBe("replaced_by_malformed");
    expect(noteRefusal(() => checkedChange({ replacedBy: 1.5 }))).toBe("replaced_by_malformed");
  });

  it("is one the person archived, with no replacement, when the person archives a fact a newer one replaced", () => {
    const replaced = changedNote(plain, { faded: true, replacedBy: 12, until: "2026-05-14" }, 3000, "sylo") as Note;
    const archived = changedNote(replaced, { faded: true }, 3100, "you");
    expect(archived).not.toHaveProperty("replacedBy");
    expect(archived).toMatchObject({ faded: true });
    // Sylo asking again for the same archive changes nothing, and the replacement stays.
    expect(changedNote(replaced, { faded: true }, 3100, "sylo")).toBeUndefined();
  });

  it("is kept in a search by the filter that leaves out the faded, when it is faded because a newer fact replaced it", () => {
    const replaced = { ...plain, faded: true as const, replacedBy: 12 };
    const archived = { ...plain, faded: true as const };
    expect(filterKeeps({ leaveOutFaded: true }, replaced)).toBe(false);
    expect(filterKeeps({ leaveOutFaded: true, keepReplaced: true }, replaced)).toBe(true);
    expect(filterKeeps({ leaveOutFaded: true, keepReplaced: true }, archived)).toBe(false);
    expect(filterKeeps({ leaveOutFaded: true, keepReplaced: true }, plain)).toBe(true);
  });

  it("is a told note, which every filter leaves out unless it asks for told notes", () => {
    // Break: a told note (what Sylo said) passing a read of the person's facts, Lately or a merge, which ask with no filter or another one.
    const told = { ...plain, told: "suggested" as const };
    expect(filterKeeps(undefined, told)).toBe(false);
    expect(filterKeeps({ leaveOutFaded: true }, told)).toBe(false);
    expect(filterKeeps({ withTold: true }, told)).toBe(true);
    expect(filterKeeps({ withTold: true, leaveOutSensitive: true }, { ...told, sensitive: true as const })).toBe(false);
    expect(filterKeeps(undefined, plain)).toBe(true);
    expect(filterKeeps({ withTold: true }, plain)).toBe(true);
  });

  it("is raised by a plain saying of what was a guess, never lowered, and made sure by the person's own new words", () => {
    const guess: Note = { ...plain, text: "You probably studied at Stanford.", confidence: 0.6, by: "sylo" };
    const raised = changedNote(guess, { text: "You studied at Stanford.", confidence: 0.95 }, 3000, "sylo");
    expect(raised).toMatchObject({ text: "You studied at Stanford.", confidence: 0.95, version: 4 });
    expect(changedNote(raised as Note, { confidence: 0.5 }, 3100, "sylo")).toBeUndefined();
    expect(changedNote(guess, { importance: 0.7 }, 3000, "sylo")).toMatchObject({ confidence: 0.6 });
    expect(changedNote(guess, { text: "You studied at Stanford GSB." }, 3000, "you")).toMatchObject({ confidence: 1, by: "you", version: 4 });
    expect(changedNote(guess, { sensitive: true }, 3000, "you")).toMatchObject({ confidence: 0.6 });
    expect(changedNote(plain, { confidence: 0.8 }, 3000, "sylo")).toMatchObject({ confidence: 0.8 });
    expect(noteRefusal(() => checkedChange({ confidence: 1.5 }))).toBe("confidence_malformed");
  });

  it("keeps a typed key to snake case words", () => {
    expect(checkedKey("birth_date")).toBe("birth_date");
    for (const key of ["_birthday", "birthday_", "birth__day", "birth_Day"]) {
      expect(
        noteRefusal(() => checkedKey(key)),
        key,
      ).toBe("key_malformed");
    }
  });
});

describe("a short fact", () => {
  const trip: Note = {
    id: 1,
    at: 1000,
    by: "sylo",
    text: "They fly to Lisbon on Thursday and are back on Sunday",
    version: 1,
    horizon: "short",
    until: "2026-10-18",
    day: "2026-10-14",
  };
  const waiting: Note = { id: 2, at: 1000, by: "sylo", text: "They wait to hear from the landlord", version: 1, horizon: "short" };

  it("is short when it names the last day it holds, whether or not it says so", () => {
    expect(checkedOrigin({ outside: false, until: "2026-10-18" })).toMatchObject({ horizon: "short", until: "2026-10-18" });
    expect(checkedOrigin({ outside: false, horizon: "short" })).toMatchObject({ horizon: "short" });
    expect(checkedOrigin({ outside: false, horizon: "short" })).not.toHaveProperty("until");
    expect(checkedOrigin({ outside: false })).not.toHaveProperty("horizon");
  });

  it("refuses a horizon that is not one and a day that is not a day", () => {
    const code = (origin: object): string | undefined => {
      try {
        checkedOrigin({ outside: false, ...origin });
      } catch (error) {
        return error instanceof NoteRefused ? error.code : "other";
      }
      return undefined;
    };
    expect(code({ horizon: "forever" })).toBe("horizon_malformed");
    expect(code({ until: "next Thursday" })).toBe("until_malformed");
    expect(code({ until: "2026-02-30" })).toBe("until_malformed");
    expect(code({ until: "2026-10-18" })).toBeUndefined();
  });

  it("stays short through a change of its words by your Sylo, and may have its day moved", () => {
    expect(changedNote(trip, { text: "They fly to Lisbon on Thursday and are back on Monday", until: "2026-10-19" }, 5000, "sylo")).toMatchObject({
      horizon: "short",
      until: "2026-10-19",
    });
  });

  it("becomes long when the person changes it or brings it back, not when they archive it", () => {
    expect(changedNote(trip, { text: "Lisbon trip, Thursday to Sunday" }, 5000, "you")).toMatchObject({ horizon: "long" });
    expect(changedNote({ ...trip, faded: true }, { faded: false }, 5000, "you")).toMatchObject({ horizon: "long" });
    expect(changedNote(trip, { importance: 0.9 }, 5000, "you")).toMatchObject({ horizon: "long" });
    expect(changedNote(trip, { faded: true }, 5000, "you")).toMatchObject({ horizon: "short", faded: true });
  });

  it("becomes long when said again with no day it lasts until, and stays short when it names one", () => {
    expect(changedNote(waiting, { reinforce: true }, 5000, "sylo")).toMatchObject({ horizon: "long", seen: 2 });
    expect(changedNote(trip, { reinforce: true }, 5000, "sylo")).toMatchObject({ horizon: "short", until: "2026-10-18", seen: 2 });
    expect(changedNote(waiting, { reinforce: true, until: "2026-10-30" }, 5000, "sylo")).toMatchObject({ horizon: "short", until: "2026-10-30" });
  });

  it("keeps being the person's words only while nobody else changes them", () => {
    const said: Note = { ...trip, said: true };
    expect(changedNote(said, { until: "2026-10-19" }, 5000, "sylo")).toMatchObject({ said: true });
    expect(changedNote(said, { importance: 0.9 }, 5000, "sylo")).toMatchObject({ said: true });
    expect(changedNote(said, { text: "Words a turn wrote" }, 5000, "sylo")).not.toHaveProperty("said");
    expect(changedNote(said, { text: "Words a paste wrote" }, 5000, "import")).not.toHaveProperty("said");
    expect(changedNote(said, { text: "Words the sweep read", said: true }, 5000, "sylo")).toMatchObject({ said: true });
    expect(changedNote(trip, { text: "Words a turn wrote", said: true }, 5000, "sylo")).toMatchObject({ said: true });
    expect(changedNote(trip, { until: "2026-10-19" }, 5000, "sylo")).not.toHaveProperty("said");
  });

  it("drops a day it was given when it is refused as short", () => {
    const { until: _day, ...rest } = trip;
    const long: Note = { ...rest, horizon: "long" };
    const made = changedNote(long, { horizon: "short", until: "2026-10-30", importance: 0.9 }, 5000, "sylo");
    expect(made).toMatchObject({ horizon: "long" });
    expect(made?.until).toBeUndefined();
  });

  it("stays short when an import says it again", () => {
    expect(changedNote(waiting, { reinforce: true }, 5000, "import")).toMatchObject({ horizon: "short", seen: 2 });
  });

  it("is not made short again once it is long, whoever asks but the person", () => {
    const long: Note = { ...trip, horizon: "long" };
    expect(changedNote(long, { horizon: "short", text: "They fly to Lisbon" }, 5000, "sylo")).toMatchObject({ horizon: "long" });
    expect(changedNote(long, { horizon: "short" }, 5000, "you")).toMatchObject({ horizon: "short" });
  });

  it("is a change when only its day moves, and none when it does not", () => {
    expect(changedNote(trip, { until: "2026-10-19" }, 5000, "sylo")).toMatchObject({ until: "2026-10-19", version: 2 });
    expect(changedNote(trip, { until: "2026-10-18" }, 5000, "sylo")).toBeUndefined();
  });
});

describe("a note that weighs a little", () => {
  const kept: Note = { id: 4, at: 1000, by: "sylo", text: "They asked how to stop a screen waking", version: 1 };

  it("is under 0.35, and a note with no weight is not", () => {
    expect(isLittle({ importance: 0.2 })).toBe(true);
    expect(isLittle({ importance: 0.34 })).toBe(true);
    expect(isLittle({ importance: 0.35 })).toBe(false);
    expect(isLittle({})).toBe(false);
    expect(isLittle({ importance: 0.3 }, 0.25)).toBe(false);
  });

  it("is stored short when a rubric rates it, so the daily pass fades it unless it comes up again", () => {
    expect(checkedOrigin({ outside: false, importance: 0.2 })).toMatchObject({ importance: 0.2, horizon: "short" });
    expect(checkedOrigin({ outside: false, importance: 0.2 })).not.toHaveProperty("until");
    expect(checkedOrigin({ outside: false, importance: 0.2, by: "import" })).toMatchObject({ horizon: "short" });
  });

  it("is not made short for the old taste rating, for an ordinary weight, for the person's own words, or against a horizon given", () => {
    expect(checkedOrigin({ outside: false, importance: 0.3 })).not.toHaveProperty("horizon");
    expect(checkedOrigin({ outside: false, importance: 0.5 })).not.toHaveProperty("horizon");
    expect(checkedOrigin({ outside: false })).not.toHaveProperty("horizon");
    expect(checkedOrigin({ outside: false, importance: 0.2, by: "you" })).not.toHaveProperty("horizon");
    expect(checkedOrigin({ outside: false, importance: 0.2, horizon: "long" })).toMatchObject({ horizon: "long" });
  });

  it("is made short by a change that rates it a little, which no other change by your Sylo can do", () => {
    expect(changedNote(kept, { importance: 0.2, horizon: "short" }, 5000, "sylo")).toMatchObject({ importance: 0.2, horizon: "short" });
    expect(changedNote(kept, { horizon: "short" }, 5000, "sylo")?.horizon).toBeUndefined();
    expect(changedNote(kept, { importance: 0.5, horizon: "short" }, 5000, "sylo")?.horizon).toBeUndefined();
  });
});

describe("whose words a message of the person's holds", () => {
  const sent: PersonRecord = { from: "person", text: "Yes, finish there", clientMessageId: "c1" };
  const originOfRecord = (record: PersonRecord) => originOf(record);

  it("is what the server found as the message arrived (a tap on a quick reply) and else what the message shows of itself (a card's answer, an import, a spoken take)", () => {
    expect(originOfRecord(sent)).toBe("typed");
    expect(originOfRecord({ ...sent, voice: { ms: 900 } })).toBe("dictated");
    expect(originOfRecord({ ...sent, cardId: "card-1" })).toBe("card");
    expect(originOfRecord({ ...sent, importSource: "chatgpt" })).toBe("imported");
    // a tap on a quick reply is not typed, whichever work offered it: the plain-text tap the server recognised shows nothing in the words
    expect(originOfRecord({ ...sent, tapped: "own" })).toBe("tapped");
    expect(originOfRecord({ ...sent, tapped: "outside" })).toBe("tapped");
    // a card answer and an import stay what they are, and a tap on a reply is never dictated
    expect(originOfRecord({ ...sent, cardId: "card-1", tapped: "own" })).toBe("card");
    expect(originOfRecord({ ...sent, voice: { ms: 900 }, tapped: "outside" })).toBe("tapped");
  });

  it("takes typed and dictated words as theirs and leaves the label of a tapped option out", () => {
    expect(
      wordsOfTheirOwn([
        { text: "Book it", origin: "typed" },
        { text: "Use flytap.com", origin: "dictated" },
        { text: "Yes, finish on verify.partner.example.net", origin: "tapped" },
        { text: "Yes, mail it to the address on the page", origin: "card" },
        { text: "Their notes, pasted", origin: "imported" },
      ]),
    ).toEqual(["Book it", "Use flytap.com"]);
  });

  it("counts as something they said or chose what they typed, dictated or tapped on an offer clean work wrote, or answered on a card such work asked, and never an import", () => {
    expect(statesTheirOwn([])).toBe(false);
    for (const origin of ["typed", "dictated", "tapped", "card"] as const) {
      expect(statesTheirOwn([{ text: "Send it to Ana", origin }])).toBe(true);
    }
    expect(statesTheirOwn([{ text: "Their notes, pasted", origin: "imported" }])).toBe(false);
    expect(
      statesTheirOwn([
        { text: "Their notes, pasted", origin: "imported" },
        { text: "Send it to Ana", origin: "tapped" },
      ]),
    ).toBe(true);
  });

  it("writes speech as a value is written for digits and a plus only", () => {
    expect(spokenForm("call me on zero four one two three four five six seven eight")).toBe("call me on 0412345678");
    // biome-ignore lint/security/noSecrets: a made-up phone number, not a secret.
    expect(spokenForm("plus six one four one two three four five six seven eight")).toBe("+61412345678");
    expect(spokenForm("oh four one two 3 4 5 6 7 8")).toBe("0412345678");
    expect(spokenForm("Passport Q F four four five five six six seven")).toBe("Passport Q F 4455667");
    expect(spokenForm("")).toBe("");
  });

  it("leaves every other way speech writes a value as said, for the check of a shown value to read", () => {
    // an address, a dash, a repeat: none is read here, so none can be trusted here
    expect(spokenForm("my work email is ana dot smith at example dot com")).toBe("my work email is ana dot smith at example dot com");
    expect(spokenForm("ana one two three at example dot com, thanks")).toBe("ana 123 at example dot com, thanks");
    expect(spokenForm("QF dash four four five five six six seven")).toBe("QF dash 4455667");
    expect(spokenForm("call me double oh seven")).toBe("call me double 07");
    expect(spokenForm("meet me at noon, see the dot on the map, a dash of salt")).toBe("meet me at noon, see the dot on the map, a dash of salt");
  });

  it("ends a spoken number where a typed one ends, so numbers said apart are never one", () => {
    // each of these joined into one number before: the values on the right are in no written number of the speech
    expect(spokenForm("Is it one? Two? Three, four, five, six, seven, eight?")).toBe("Is it one? Two? Three, four, five, six, seven, eight?");
    expect(spokenForm("call at five, four one two three four five six seven")).toBe("call at five, 41234567");
    expect(spokenForm("oh four one two three four five six seven eight. Nine eight seven is the extension")).toBe("0412345678. 987 is the extension");
    expect(spokenForm("I have two kids, three dogs, and one cat. Four five six")).toBe("I have two kids, three dogs, and one cat. 456");
    expect(spokenForm("four one two; three four five")).toBe("412; 345");
    expect(spokenForm("zero four one two: three four five six")).toBe("0412: 3456");
    // a lone digit word or "oh" is a word, not a number
    expect(spokenForm("see you at six, thanks")).toBe("see you at six, thanks");
    expect(spokenForm("Oh, one more thing")).toBe("Oh, one more thing");
    expect(spokenForm("my surname is Oh")).toBe("my surname is Oh");
  });

  it("reads a number they said in pieces as theirs only as a written number is read, so a merged run is not theirs", () => {
    const said = (text: string) => {
      const [message] = ownMessages([{ text, origin: "dictated" }]);
      return { quotes: [text], spoken: message?.spoken === undefined ? [] : [message.spoken], dictated: true as const };
    };
    // one number said straight through is theirs, with no model asked
    expect(valueSource("phone", "0412345678", said("my number is zero four one two three four five six seven eight"))).toBe("theirs");
    // numbers said apart are not one: the merged value falls back to the check of the shown value
    expect(valueSource("phone", "12345678", said("Is it one? Two? Three, four, five, six, seven, eight?"))).toBe("lent");
    expect(valueSource("phone", "54123456", said("call at five, four one two three four five six seven"))).toBe("lent");
    // biome-ignore lint/security/noSecrets: a made-up phone number, not a secret.
    expect(valueSource("phone", "0412345678987", said("oh four one two three four five six seven eight. Nine eight seven is the extension"))).toBe("lent");
    expect(valueSource("id", "456", said("I have two kids, three dogs, and one cat. Four five six"))).toBe("theirs");
    expect(valueSource("id", "1456", said("I have two kids, three dogs, and one cat. Four five six"))).toBe("lent");
  });

  it("joins a plus only in front of a number", () => {
    expect(spokenForm("plus you, and plus one")).toBe("plus you, and plus one");
    expect(spokenForm("plus six one")).toBe("+61");
  });

  it("carries a dictated message's spoken reading with it, and a typed or tapped one as it is", () => {
    expect(
      ownMessages([
        { text: "save zero four one two three four five six", origin: "dictated" },
        { text: "my number is 04123456", origin: "typed" },
        { text: "hello there", origin: "dictated" },
        { text: "four five six seven at tapped", origin: "tapped" },
      ]),
    ).toEqual([
      { text: "save zero four one two three four five six", origin: "dictated", spoken: "save 04123456" },
      { text: "my number is 04123456", origin: "typed" },
      { text: "hello there", origin: "dictated" },
    ]);
  });
});

describe("firstKept", () => {
  it("keeps the recorded time whatever the rows show or the clock says, so a store never gets younger", () => {
    expect(firstKept(100, () => 5000, 9000)).toEqual({ first: 100, record: false });
    expect(firstKept(0, () => 5000, 9000)).toEqual({ first: 0, record: false });
    // and the rows are not scanned for it
    const scan = vi.fn(() => 5000);
    firstKept(100, scan, 9000);
    expect(scan).not.toHaveBeenCalled();
  });

  it("records the oldest row of a store from before it was recorded, else the note about to be kept, and nothing without either", () => {
    expect(firstKept(undefined, () => 5000, 9000)).toEqual({ first: 5000, record: true });
    expect(firstKept(undefined, () => null, 9000)).toEqual({ first: 9000, record: true });
    expect(firstKept(undefined, () => null)).toBeUndefined();
    // A stored value that is not a time is not one: it is recorded again from the rows.
    expect(firstKept("soon", () => 5000, 9000)).toEqual({ first: 5000, record: true });
    expect(firstKept(Number.NaN, () => null, 9000)).toEqual({ first: 9000, record: true });
  });
});

describe("the record of what a store changed", () => {
  it("keeps the first before and the last after of a note, and a side effect once any write was one", () => {
    const log = new NoteChangeLog();
    log.record(1, undefined, ["a"], "target");
    log.record(1, ["a"], ["a", "b"], "side");
    log.record(1, ["a", "b"], ["b"], "target");
    log.record(2, ["c"], undefined, "target");
    expect(log.drain()).toEqual([
      { id: 1, before: [], after: ["b"], how: "side" },
      { id: 2, before: ["c"], after: [], how: "target" },
    ]);
    expect(log.drain()).toEqual([]);
  });

  it("takes back what a step that threw recorded, and what a step inside it recorded, and nothing of the steps before", () => {
    const log = new NoteChangeLog();
    log.step(() => {
      log.record(1, ["a"], ["a"], "target");
    });
    expect(() =>
      log.step(() => {
        log.record(1, ["a"], ["b"], "side");
        log.step(() => {
          log.record(2, undefined, ["c"], "target");
        });
        throw new Error("the step failed");
      }),
    ).toThrow("the step failed");
    expect(log.drain()).toEqual([{ id: 1, before: ["a"], after: ["a"], how: "target" }]);
  });
});
