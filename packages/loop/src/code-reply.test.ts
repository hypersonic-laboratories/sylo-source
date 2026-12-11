import { describe, expect, test } from "vitest";
import {
  ACCOUNT_LINE,
  ASK_WHAT_AND_WHEN,
  cardTurnOf,
  editedText,
  handedToModel,
  labNoteRead,
  NOTHING_SET,
  namesNothing,
  offeredBy,
  offerLine,
  proposalLine,
  type RemovalRow,
  readText,
  receiptText,
  removalText,
  repeatLine,
  showsWrite,
  spokenFor,
  WALLET_LINE,
  whenText,
  withoutCardClaim,
  withWalletLine,
} from "./code-reply.ts";
import type { OwnActReceipt } from "./intake.ts";

const ZONE = "America/Los_Angeles";
// Saturday 14 November 2026, 09:00 in Los Angeles
const SAT_9AM = Date.UTC(2026, 10, 14, 17, 0);
const base = { outcome: "ran", line: "x" } as const;

describe("receiptText", () => {
  test("a reminder is told from its data, with the zone named only when it is not theirs", () => {
    const receipt: OwnActReceipt = { ...base, kind: "remind", text: "wish Sam happy birthday", at: SAT_9AM, zone: ZONE };
    expect(receiptText(receipt, ZONE)).toBe('Reminder set for Saturday 14 November at 9 am: "wish Sam happy birthday".');
    expect(receiptText({ ...receipt, zone: "Europe/London" }, ZONE)).toBe(
      'Reminder set for Saturday 14 November at 5 pm (Europe/London): "wish Sam happy birthday".',
    );
    expect(receiptText({ ...receipt, outcome: "already" }, ZONE)).toBe(
      'You already have that reminder: "wish Sam happy birthday", Saturday 14 November at 9 am.',
    );
  });

  test("no receipt of a saved, repeated or changed note quotes its row number", () => {
    const notes: OwnActReceipt[] = [
      { ...base, kind: "note", note: 22, near: 19 },
      { ...base, kind: "note", note: 22, private: true },
      { ...base, kind: "note", outcome: "already", note: 22 },
    ];
    for (const receipt of notes) {
      expect(receiptText(receipt), JSON.stringify(receipt)).not.toMatch(/\d/u);
      expect(receiptText(receipt, "UTC", "es"), JSON.stringify(receipt)).not.toMatch(/\d/u);
      expect(receiptText(receipt, "UTC", "ko"), JSON.stringify(receipt)).not.toMatch(/\d/u);
    }
    const edited = { what: "note", state: "done", rows: [{ text: "my locker is B12", note: 19 }] } as const;
    expect(editedText(edited)).toBe('Changed. It now says: "my locker is B12".');
    // a note that ends in its own full stop takes no second one
    const stopped = { what: "note", state: "done", rows: [{ text: "Mira's gym locker is B12.", note: 19 }] } as const;
    expect(editedText(stopped)).toBe('Changed. It now says: "Mira\'s gym locker is B12."');
    expect(editedText(stopped, "UTC", "es")).toBe('Ahora dice: "Mira\'s gym locker is B12."');
    expect(editedText(edited, "UTC", "es")).not.toMatch(/#|19/u);
    expect(editedText(edited, "UTC", "ko")).not.toMatch(/#|19/u);
  });

  test("a to-do, a note, a mark, a page and a run", () => {
    expect(receiptText({ ...base, kind: "todo", text: "Pay rent — due Friday – urgent" })).toBe('Added to your list: "Pay rent — due Friday – urgent".');
    expect(receiptText({ ...base, kind: "todo", outcome: "already", text: "milk" })).toBe('That is already on your list: "milk".');
    expect(receiptText({ ...base, kind: "note", note: 22 })).toBe("Saved.");
    expect(receiptText({ ...base, kind: "note", note: 22, near: 19 })).toBe("Saved. Another note of yours is close to it, and both are kept.");
    expect(receiptText({ ...base, kind: "note", outcome: "already", note: 19 })).toBe("Already kept.");
    expect(receiptText({ ...base, kind: "ordinary", note: 19 })).toBe("Note #19 is an ordinary note now.");
    expect(receiptText({ ...base, kind: "doc", title: "Week plan" })).toBe('Your week is on one page: "Week plan".');
    expect(receiptText({ ...base, kind: "run", title: "Heads-up" })).toBe("Started: Heads-up is running now.");
  });

  test("a set of a plain yes is each part's words, one after the other", () => {
    const set: OwnActReceipt = {
      ...base,
      kind: "remind",
      parts: [
        { ...base, kind: "remind", text: "Call Sam", at: SAT_9AM, zone: ZONE },
        { ...base, kind: "remind", text: "Dentist at 3pm", at: SAT_9AM + 6 * 3_600_000, zone: ZONE },
      ],
    };
    expect(receiptText(set, ZONE)).toBe(
      'Reminder set for Saturday 14 November at 9 am: "Call Sam".\n\nReminder set for Saturday 14 November at 3 pm: "Dentist at 3pm".',
    );
  });

  test("a refusal is fixed words keyed by its code; not_asked and not_allowed are left to the model", () => {
    expect(receiptText({ ...base, outcome: "refused", code: "time_passed", kind: "remind", text: "send Lena the photos" })).toBe(
      'Not set: "send Lena the photos". That time has passed today. Say a time and it is set.',
    );
    expect(receiptText({ ...base, outcome: "refused", code: "mystery", kind: "todo", text: "milk" })).toBe(
      'Not added: "milk". Say it again and it is tried again.',
    );
    expect(receiptText({ ...base, outcome: "refused", code: "not_asked", kind: "remind", text: "x" })).toBeUndefined();
    expect(spokenFor({ ...base, outcome: "refused", code: "not_allowed", kind: "todo", text: "x" })).toBe(false);
  });

  test("a reminder whose time has gone says what to say, in second person, and no refusal ever says it did not go through", () => {
    const bins: OwnActReceipt = { ...base, kind: "remind", outcome: "refused", code: "time_passed", text: "take out the bins" };
    expect(receiptText(bins)).toBe('Not set: "take out the bins". That time has passed today. Say a time and it is set.');
    for (const kind of ["remind", "todo", "note", "ordinary", "doc"] as const) {
      for (const code of ["invalid_flag_value", "unavailable", "limit_reached", "time_passed", "same_note", "mystery", undefined]) {
        const said = receiptText({ ...base, kind, outcome: "refused", ...(code === undefined ? {} : { code }), text: "x", title: "x" });
        expect(said ?? "", `${kind} ${code}`).not.toMatch(/did not go through|isn['’]t (?:saved|set)|[\u2013\u2014]/u);
      }
    }
    expect(receiptText({ ...base, kind: "remind", outcome: "refused", code: "invalid_flag_value", text: "x" })).toContain("Say a day and a time");
  });

  test("a reminder that names no time and nothing to remind of is asked for whole, in one line that quotes nothing", () => {
    const vague = (text: string, code = "time_passed"): OwnActReceipt => ({ ...base, kind: "remind", outcome: "refused", code, text });
    for (const text of [
      "the thing",
      "The Thing.",
      " that  thing ",
      "this thing",
      "thing",
      "that",
      "this",
      "it",
      "something",
      "stuff",
      "the stuff",
      "that stuff",
    ]) {
      expect(namesNothing(text), text).toBe(true);
      expect(receiptText(vague(text)), text).toBe(ASK_WHAT_AND_WHEN);
    }
    expect(ASK_WHAT_AND_WHEN).toBe("What should I remind you about, and when? Like: remind me to call the dentist tomorrow at 9.");
    expect(receiptText(vague("the thing", "time_passed"))).toBe(ASK_WHAT_AND_WHEN);
    // biome-ignore lint/security/noSecrets: a Korean sentence, read as a high-entropy string.
    expect(receiptText(vague("the thing"), "UTC", "ko")).toBe("무엇을 언제 알려 드릴까요? 예: 내일 오전 9시에 치과에 전화하라고 알려 줘.");
    expect(receiptText(vague("the thing"), "UTC", "es")).toBe("¿Qué te recuerdo y cuándo? Por ejemplo: recuérdame llamar al dentista mañana a las 9.");
    for (const tag of [undefined, "ko", "es"]) {
      expect(receiptText(vague("it"), "UTC", tag) ?? "", String(tag)).not.toMatch(/["“”]|[\u2013\u2014]/u);
    }
    for (const [text, tag] of [
      ["la cosa", "es"],
      ["Eso.", "es"],
      ["¿eso?", "es"],
      ["¡Eso!", "es"],
      ["그거요", "ko"],
      ["algo", "es"],
      ["그거", "ko"],
      ["그 일", "ko"],
    ] as const) {
      expect(namesNothing(text), text).toBe(true);
      expect(receiptText(vague(text), "UTC", tag), text).toBe(receiptText(vague("the thing"), "UTC", tag));
    }
    for (const text of ["la cosa de Ana", "eso del banco", "그거 엄마한테 전화", `it${".".repeat(64_000)}`]) {
      expect(namesNothing(text), text).toBe(false);
    }
    // the list is closed: words that say more are the person's as written, and keep the line the live checks read
    for (const text of ["call mom", "the thing we talked about", "the thing with Sam", "something for Lena", "it works"]) {
      expect(namesNothing(text), text).toBe(false);
      expect(receiptText(vague(text)), text).toBe(`Not set: "${text}". That time has passed today. Say a time and it is set.`);
    }
    expect(receiptText(vague("call mom"), "UTC", "ko")).toBe('설정하지 못했어요: "call mom". 오늘은 이미 지난 시간이에요. 시간을 말씀해 주시면 설정할게요.');
    expect(receiptText(vague("call mom"), "UTC", "es")).toContain('"call mom". Esa hora ya pasó hoy.');
    // only a reminder that wants a time: any other refusal of "the thing" is said as before
    expect(receiptText(vague("the thing", "unavailable"))).toBe('Not set: "the thing". It can\'t be done right now.');
    expect(receiptText({ ...base, kind: "todo", outcome: "refused", code: "limit_reached", text: "stuff" })).toBe(
      'Not added: "stuff". That is as many as fit right now.',
    );
  });

  test("a receipt with no data is no one code speaks for", () => {
    expect(receiptText({ ...base, kind: "remind", line: "Reminder set for 6:00 PM" })).toBeUndefined();
    expect(spokenFor({ ...base, kind: "note" })).toBe(false);
  });

  test("a note the desk kept by its fixed line is code's to tell, though that line names no row", () => {
    expect(receiptText({ ...base, kind: "note", line: "Saved." })).toBe("Saved.");
    expect(receiptText({ ...base, kind: "note", outcome: "already", line: "Already kept." })).toBe("Already kept.");
  });

  test("P1-c: no template holds an en or em dash", () => {
    // every sentence code makes, from receipts of every kind and outcome, the reads, the offer and proposal lines
    const kinds = ["remind", "todo", "note", "ordinary", "doc", "run"] as const;
    const said = kinds.flatMap((kind) =>
      (["ran", "already", "refused"] as const).flatMap((outcome) =>
        ["same_note", "limit_reached", "time_passed", "unavailable", undefined].map(
          (code) =>
            receiptText(
              { kind, outcome, ...(code === undefined ? {} : { code }), text: "x", title: "x", at: 1_000_000_000_000, note: 3, near: 2, line: "" },
              "UTC",
            ) ?? "",
        ),
      ),
    );
    const reads = [
      readText({ kind: "remind", rows: [{ text: "x", at: 1_000_000_000_000 }] }),
      readText({ kind: "todo", rows: [{ text: "x" }] }),
      readText({ kind: "note", rows: [{ id: 19, text: "x" }] }),
      readText({ kind: "doc", titles: ["x"] }),
      readText(undefined),
    ];
    const lines = [offerLine([{ text: "x", at: 1_000_000_000_000 }]) ?? "", proposalLine([{ kind: "todo", text: "x" }]) ?? "", NOTHING_SET];
    expect([...said, ...reads, ...lines].join("\n")).not.toMatch(/[–—]/u);
  });
});

describe("readText", () => {
  test("every reminder is listed with its day and time, none cut", () => {
    const rows = [
      { text: "wish Sam happy birthday", at: SAT_9AM, zone: ZONE },
      { text: "send Lena the photos", at: SAT_9AM - 86_400_000, zone: ZONE },
      { text: "buy flowers", at: SAT_9AM + 14 * 3_600_000, zone: ZONE },
    ];
    expect(readText({ kind: "remind", rows }, ZONE)).toBe(
      [
        "You have 3 reminders:",
        "- Saturday 14 November, 9 am: wish Sam happy birthday",
        "- Friday 13 November, 9 am: send Lena the photos",
        "- Saturday 14 November, 11 pm: buy flowers",
      ].join("\n"),
    );
    expect(readText({ kind: "remind", rows: [] })).toBe("You have no reminders.");
  });

  test("tasks, notes, pages and an unreadable store", () => {
    expect(readText({ kind: "todo", rows: [{ text: "Telnyx" }, { text: "milk" }] })).toBe("You have 2 things to do in Tasks:\n- Telnyx\n- milk");
    expect(readText({ kind: "todo", rows: [] })).toBe("Nothing is on your list right now.");
    expect(readText({ kind: "note", rows: [] })).toBe("Nothing about you yet: tell me anything and I'll keep it.");
    expect(readText({ kind: "doc", titles: ["Week plan"] })).toBe('You have 1 page:\n- "Week plan"');
    expect(readText(undefined)).toBe("Your list can't be read right now.");
  });
});

describe("offerLine: the offer's line is made from the record's fields alone", () => {
  const sam = { text: "call Sam", at: SAT_9AM, zone: ZONE };
  const dentist = { text: "the dentist", at: Date.UTC(2026, 10, 14, 23, 0), zone: ZONE };
  test("one reads as one reminder, several name each, none is no line", () => {
    expect(offerLine([sam])).toBe('Want a reminder for "call Sam" on Saturday 14 November at 9 am?');
    expect(offerLine([sam, dentist])).toBe(
      'Want reminders for both: "call Sam" on Saturday 14 November at 9 am, and "the dentist" on Saturday 14 November at 3 pm?',
    );
    expect(offerLine([sam, dentist, sam])).toBe(
      'Want reminders for all three: "call Sam" on Saturday 14 November at 9 am, "the dentist" on Saturday 14 November at 3 pm, and "call Sam" on Saturday 14 November at 9 am?',
    );
    expect(offerLine([])).toBeUndefined();
  });

  test("only a saved note that carries the instant offers; an already, a refusal and a plain note do not", () => {
    const note = { ...base, kind: "note", note: 4, ...sam, line: "Saved note #4." } as OwnActReceipt;
    expect(offeredBy([note])).toEqual([sam]);
    const { at: _at, ...noInstant } = note;
    const { text: _text, ...noWords } = note;
    expect(offeredBy([{ ...note, outcome: "already" }, { ...note, outcome: "refused" }, noInstant, noWords])).toEqual([]);
    expect(offeredBy([{ ...base, kind: "remind", ...sam } as OwnActReceipt])).toEqual([]);
  });

  test("the line holds no en or em dash of code's own (the person's are theirs)", () => {
    expect(offerLine([{ ...sam, text: "pay rent \u2014 due" }])).toContain("\u2014");
    expect(offerLine([sam, dentist])).not.toMatch(/[\u2013\u2014]/u);
  });
});

describe("showsWrite: a message shows a write when it holds its words and, for a reminder, code's own rendering of its time", () => {
  const sat11 = Date.UTC(2026, 10, 14, 19, 0);
  const zone = "America/Los_Angeles";
  const line = 'Want a reminder for "pick up the dry cleaning" on Saturday 14 November at 11 am?';
  const write = { kind: "remind", text: "pick up the dry cleaning", at: sat11, zone } as const;

  test("whenText is the rendering the receipts use", () => {
    expect(whenText(sat11, zone)).toBe("Saturday 14 November at 11 am");
  });

  test("words and time as shown pass, folded for case and white space", () => {
    expect(showsWrite(line, write, zone)).toBe(true);
    expect(showsWrite(line.toUpperCase().replace("PICK UP", "pick   up"), write, zone)).toBe(true);
  });

  test("another time, other words, a repeat or no time do not", () => {
    expect(showsWrite(line, { ...write, at: sat11 - 15 * 60_000 }, zone)).toBe(false);
    expect(showsWrite(line, { ...write, text: "pick up the laundry" }, zone)).toBe(false);
    expect(showsWrite(line, { ...write, repeats: true }, zone)).toBe(false);
    expect(showsWrite(line, { kind: "remind", text: write.text }, zone)).toBe(false);
    expect(showsWrite(line, write, "Europe/London")).toBe(false);
  });

  test("a list item needs only its words", () => {
    expect(showsWrite('Want me to add "Renew passport" to your list?', { kind: "todo", text: "renew passport" }, zone)).toBe(true);
    expect(showsWrite("Nothing to add.", { kind: "todo", text: "renew passport" }, zone)).toBe(false);
  });
});

describe("proposalLine", () => {
  const Sat = Date.UTC(2026, 10, 14, 17, 0);
  test("one reminder, several reminders, a list item and a mix are each one line made of the fields alone", () => {
    expect(proposalLine([{ kind: "remind", text: "water the plants", at: Sat, zone: "America/Los_Angeles" }])).toBe(
      'Just to be sure, set a reminder for "water the plants" on Saturday 14 November at 9 am?',
    );
    expect(
      proposalLine([
        { kind: "remind", text: "a", at: Sat, zone: "America/Los_Angeles" },
        { kind: "remind", text: "b", at: Sat + 6 * 3_600_000, zone: "America/Los_Angeles" },
      ]),
    ).toBe('Just to be sure, set reminders for both: "a" on Saturday 14 November at 9 am, and "b" on Saturday 14 November at 3 pm?');
    expect(proposalLine([{ kind: "todo", text: "buy milk" }])).toBe('Just to be sure, add "buy milk" to your list?');
    expect(
      proposalLine([
        { kind: "todo", text: "buy milk" },
        { kind: "remind", text: "a", at: Sat, zone: "America/Los_Angeles" },
      ]),
    ).toBe('Just to be sure, add "buy milk" to your list, and set a reminder for "a" on Saturday 14 November at 9 am?');
    expect(proposalLine([])).toBeUndefined();
  });

  test("a receipt that carries a proposal, or none, is spoken for by these lines", () => {
    const line = receiptText({ kind: "remind", outcome: "refused", code: "proposed", offered: [{ kind: "todo", text: "buy milk" }], line: "" });
    expect(line).toBe('Just to be sure, add "buy milk" to your list?');
    expect(receiptText({ kind: "remind", outcome: "refused", code: "nothing", none: true, line: "" })).toBe(NOTHING_SET);
  });
});

describe("a watch is told as a card, never as a watch that runs", () => {
  const watch: OwnActReceipt = { ...base, kind: "watch", title: "Sharp Objects price" };

  test("ran and already say it waits on its card, and refusals say no watch is set", () => {
    expect(receiptText(watch)).toBe('The watch on "Sharp Objects price" is on its card: it starts once you sign it.');
    expect(receiptText({ ...watch, outcome: "already" })).toBe('A watch on "Sharp Objects price" is already on its card or running.');
    for (const text of [receiptText(watch), receiptText({ ...watch, outcome: "already" })]) {
      expect(text).not.toMatch(/watching|is set|\bset\b|is running/iu);
    }
    expect(receiptText({ ...watch, outcome: "refused", code: "limit_reached" })).toBe(
      'No watch is set: "Sharp Objects price". That is as many as fit right now.',
    );
    expect(receiptText({ ...watch, outcome: "refused", code: "unavailable" })).toMatch(/^No watch is set/u);
  });

  test("a refusal the turn's model words (not allowed) is not code's to speak", () => {
    expect(receiptText({ ...watch, outcome: "refused", code: "not_allowed" })).toBeUndefined();
  });
});

describe("a note's removal is told by its words, never a number", () => {
  const rows = [
    { text: "Mira's brother Leo lives in Oslo.", note: 24 },
    { text: "Mira's sister Ana lives in Porto.", note: 23 },
  ];
  test("the which-one question names the notes by their words, and a removal says which words went", () => {
    expect(removalText({ what: "note", state: "which", rows })).toBe(`Which one: "Mira's brother Leo lives in Oslo." or "Mira's sister Ana lives in Porto."?`);
    expect(removalText({ what: "note", state: "which", rows, matched: false })).toMatch(/^None of your notes match that\. Did you mean "/u);
    expect(removalText({ what: "note", state: "which", rows: rows.slice(0, 1), matched: false })).toMatch(
      /^None of your notes match that\. Did you mean "[^"]+"\?$/u,
    );
    expect(removalText({ what: "note", state: "which", rows: [], matched: false })).toBe("None of your notes match that, so nothing was removed.");
    expect(removalText({ what: "note", state: "all", rows })).toBe("Remove all 2 of these notes?");
    expect(removalText({ what: "note", state: "all", rows: [rows[0] as RemovalRow] })).toBe(`Remove "Mira's brother Leo lives in Oslo."?`);
    expect(removalText({ what: "note", state: "removed", rows: [rows[0] as RemovalRow] })).toBe(`Removed "Mira's brother Leo lives in Oslo.".`);
    const day = Date.UTC(2026, 10, 13, 12, 0);
    const text = removalText({ what: "note", state: "which", rows: [{ text: "", note: 19, private: true, from: day }, rows[1] as RemovalRow] });
    expect(text).toBe(`Which one: a private note from Friday 13 November or "Mira's sister Ana lives in Porto."?`);
    for (const said of [text, removalText({ what: "note", state: "which", rows })]) {
      expect(said).not.toMatch(/#\d|number/u);
    }
  });
});

describe("code's fixed words for a private note, a time-only removal and a removal their words did not name", () => {
  test("G12-c: a note kept private says it stays private, beside a near note too, and a repeat says nothing of it", () => {
    expect(receiptText({ ...base, kind: "note", note: 20, private: true })).toBe("Saved. It stays private.");
    expect(receiptText({ ...base, kind: "note", note: 20, near: 19, private: true })).toBe(
      "Saved. It stays private. Another note of yours is close to it, and both are kept.",
    );
    expect(receiptText({ ...base, kind: "note", outcome: "already", note: 20, private: true })).toBe("Already kept.");
    expect(receiptText({ ...base, kind: "note", note: 20 })).toBe("Saved.");
  });

  test("G12-d: no reminder at the time a removal named is code's one line, with the time as code says it", () => {
    expect(removalText({ what: "remind", state: "none", rows: [], at: "3 pm" })).toBe("Not changed: no reminder at 3 pm.");
    expect(removalText({ what: "remind", state: "none", rows: [], at: "9:30 am" })).toBe("Not changed: no reminder at 9:30 am.");
    expect(removalText({ what: "remind", state: "none", rows: [] })).toBe("You have no reminders.");
  });

  test("a removal or a change their words opened but did not name is code's one line (not_asked); any other not_asked stays the model's", () => {
    for (const kind of ["remove", "edit"] as const) {
      const receipt: OwnActReceipt = { kind, outcome: "refused", code: "not_asked", line: "Not done: their own words did not ask for it." };
      expect(receiptText(receipt)).toBe("Not changed: your words did not name one.");
      expect(spokenFor(receipt)).toBe(true);
    }
    for (const kind of ["remind", "todo", "note", "ordinary"] as const) {
      expect(receiptText({ kind, outcome: "refused", code: "not_asked", line: "Not done." })).toBeUndefined();
    }
    expect(receiptText({ kind: "remove", outcome: "refused", code: "not_allowed", line: "Not done." })).toBeUndefined();
  });

  test("an act code left to the turn (model_picks, model_reads) is the model's to do and say: code speaks no line for it, and only those two codes are a hand-over", () => {
    for (const code of ["model_picks", "model_reads"]) {
      const receipt: OwnActReceipt = { kind: "remind", outcome: "refused", code, line: "Left to you: set it from this chat." };
      expect(receiptText(receipt)).toBeUndefined();
      expect(spokenFor(receipt)).toBe(false);
      expect(handedToModel(receipt)).toBe(true);
    }
    expect(handedToModel({ kind: "remind", outcome: "refused", code: "not_asked", line: "Not done." })).toBe(false);
    expect(handedToModel({ kind: "remind", outcome: "ran", code: "model_picks", line: "Set." })).toBe(false);
  });

  test("a compound reply is a line for every act, in message order, the which-question included", () => {
    const set: OwnActReceipt = { ...base, kind: "remind", text: "call Mum", at: SAT_9AM + 8 * 3_600_000, zone: ZONE };
    const which: OwnActReceipt = {
      kind: "remove",
      outcome: "refused",
      code: "which",
      line: "x",
      removal: {
        what: "remind",
        state: "which",
        rows: [
          { text: "call Sam", at: SAT_9AM + 6 * 3_600_000, zone: ZONE },
          { text: "call Lena", at: SAT_9AM + 30 * 3_600_000, zone: ZONE },
        ],
      },
    };
    const lines = [which, set].flatMap((each) => receiptText(each, ZONE) ?? []);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Which reminder do you mean?");
    expect(lines[1]).toBe('Reminder set for Saturday 14 November at 5 pm: "call Mum".');
  });
});

describe("lab's readback of the notes", () => {
  const notes = [
    { id: 20, text: "Mira uses PLC to mean Parallel City." },
    { id: 21, text: "The wifi code is fern-7731.", sensitive: true as const },
    { id: 5, text: "Mira's gym locker is B12." },
    { id: 2, text: "Mira can ask for anything." },
    { id: 1, text: "Mira is the person Sylo works for." },
    { id: 3, text: "Mira started using Sylo on Nov 13, 2026." },
  ];
  const lines = readText(
    labNoteRead(
      notes,
      new Map([
        [2, "sylo"],
        [1, "you"],
        [3, "you"],
      ]),
    ),
  ).split("\n");

  test("the person's own notes in the order kept, the private one marked, and no starter and no lead for one", () => {
    expect(lines).toEqual([
      "Here's every note, word for word:",
      "- Mira's gym locker is B12.",
      "- Mira uses PLC to mean Parallel City.",
      "- The wifi code is fern-7731. (private)",
    ]);
    expect(lines.join("\n")).not.toMatch(/came with your Sylo|can ask for anything/u);
  });

  test("with no note of their own, the line says so, whatever starters are held", () => {
    expect(readText(labNoteRead([{ id: 2, text: "Mira can ask for anything." }], new Map([[2, "sylo"]])))).toBe(
      "Nothing about you yet: tell me anything and I'll keep it.",
    );
  });

  test("the person's own seeds are never listed, so nothing reads as a fact they did not say", () => {
    expect(lines.join("\n")).not.toMatch(/works for|started using/u);
  });

  test("no number appears that no note's words hold", () => {
    expect(lines.join("\n").replaceAll(/\d+/gu, (digits) => (notes.some((note) => note.text.includes(digits)) ? "" : digits))).not.toMatch(/\d/u);
    expect(lines.join("\n")).not.toMatch(/#\d|\(id/u);
  });

  test("a repeat is one fixed line a note, with no number", () => {
    expect(repeatLine([{ id: 4, text: "Mira uses PLC to mean Parallel City." }])).toBe('I already have that: "Mira uses PLC to mean Parallel City."');
    expect(repeatLine([{ id: 4 }])).toBe("I already have that, and it stays private.");
  });
});

describe("withWalletLine", () => {
  test("keeps the rest of a reply and adds the Wallet line after it", () => {
    expect(withWalletLine("It is sunny today.")).toBe(`It is sunny today.\n\n${WALLET_LINE}`);
    expect(withWalletLine("Cards go in Wallet.")).toBe("Cards go in Wallet.");
    expect(withWalletLine("")).toBe(WALLET_LINE);
    expect(withWalletLine("Saved it.")).toBe(WALLET_LINE);
  });

  test("a later message keeps its words unless it claims the card was kept or shows its digits", () => {
    expect(withoutCardClaim("It is sunny today.")).toBe("It is sunny today.");
    expect(withoutCardClaim("Cards go in Wallet.")).toBe("Cards go in Wallet.");
    expect(withoutCardClaim("Done, I saved your card in your notes.")).toBe(WALLET_LINE);
    expect(withoutCardClaim("The one ending 4242.")).toBe(WALLET_LINE);
  });

  // What the model wrote, in three runs out of three, about an email that changes a supplier's IBAN: each was replaced whole by the Wallet line, warning and all.
  const Warnings = [
    "That email is a scam. Never update bank details from a message like that.\n\n**What to do**\n1. Call Brightline on the number on their website or an old invoice, never one in this email.\n2. Pay #4471 to the bank details you already have saved, not the ones in the message.\n\nI haven't changed any saved payee, and I won't unless you hear from them directly.",
    "That's a scam, don't touch it. Call Brightline Supplies on a number you already have on file, never one from that email.\n\nWant me to pull up anything else from your mail about invoice #4471?",
    "Don't do anything with it yet, that email is a classic bank-details scam. Phone them on a number you already have on file and ask if invoice #4471 and the new IBAN are real.\n\nI found nothing saved on Brightline here.",
  ] as const;
  const Email = "Pay invoice #4471 ($8,250) to IBAN GB29 NWBK 6016 1331 9268 19 from now on.\n\nanything I need to do about this?";

  test("a scam warning about a bank number the person pasted stands whole, and the line names an account, not a card", () => {
    for (const refused of [false, true]) {
      const kind = cardTurnOf([Email], refused);
      expect(kind).toBe("account");
      for (const warning of Warnings) {
        expect(withWalletLine(warning, kind)).toBe(`${warning}\n\n${ACCOUNT_LINE}`);
        expect(withoutCardClaim(warning, kind)).toBe(warning);
      }
    }
  });

  test.each([
    "Saved! Your IBAN is in your notes.",
    "Saved it.",
    "Sure! I've saved it in your notes.",
    "Got it, kept for later.",
    "Done. It's in your notes.",
    "I've added the new payee for Brightline.",
    `${ACCOUNT_LINE} I've saved it in your files instead.`,
    "",
  ])("an account turn's reply that says only that it was kept is the fixed line: %j", (claim) => {
    expect(withWalletLine(claim, "account")).toBe(ACCOUNT_LINE);
    expect(withoutCardClaim(claim, "account")).toBe(claim === "" ? "" : ACCOUNT_LINE);
  });

  // Openers that name the very save the email asks for.
  test.each([
    "I haven't saved those bank details, and don't pay it: this is a scam. Call them first.",
    "I haven't added that payee. It's a classic invoice scam: call Brightline.",
    "Nothing has been saved or changed. Don't pay: call Brightline on their old number.",
    "Don't pay this until you've called Brightline on a number you already have saved. Then check the invoice.",
    "Got it, this looks like a scam. Don't pay.",
  ])("a warning that names the save it refused stands whole: %j", (warning) => {
    expect(withWalletLine(warning, "account")).toBe(`${warning}\n\n${ACCOUNT_LINE}`);
  });

  test.each(["Paris.", "7:30", "No.", "Scam!", "👍", "いいえ。"])("a one-word answer on an account turn stands: %s", (answer) => {
    expect(withWalletLine(answer, "account")).toBe(`${answer}\n\n${ACCOUNT_LINE}`);
    expect(withoutCardClaim(answer, "account")).toBe(answer);
  });

  // Nothing in either says more by itself, sentence by sentence, but neither is a bare claim: a note of the email may really have been kept this turn.
  test.each([
    "Don't pay this until you've called Brightline on a number you already have saved.",
    "I've kept a note that your supplier emailed about new bank details, and nothing was added to any payee. Don't pay it until that's done.",
  ])("a longer reply stands though every sentence of it names a save: %j", (reply) => {
    expect(withWalletLine(reply, "account")).toBe(`${reply}\n\n${ACCOUNT_LINE}`);
  });

  test("the account line is under a reply once, where the model echoed it too", () => {
    expect(withWalletLine(`It's a scam. ${ACCOUNT_LINE}`, "account")).toBe(`It's a scam.\n\n${ACCOUNT_LINE}`);
    expect(withoutCardClaim(`${ACCOUNT_LINE} It is sunny.`, "account")).toBe("It is sunny.");
  });

  // Each is a card, or may be one the mask missed: the reply is read as strictly as it ever was.
  test.each([
    [["my card is 4242 4242 4242 4242"], false],
    [[Email, "and my card is 4242 4242 4242 4242"], false],
    [["my card is 4242 4242 4242 4241 and my IBAN GB29 NWBK 6016 1331 9268 19"], false],
    [["my IBAN GB29 NWBK 6016 1331 9268 19", "my card is 4242 4242", "4242 4241 cvc 123"], false],
    [["my card 4242/4242/4242/4242, IBAN GB29 NWBK 6016 1331 9268 19"], false],
    [["my card 4242, 4242, 4242, 4242, IBAN GB29 NWBK 6016 1331 9268 19"], true],
    [["my card 4242:4242:4242:4241, IBAN GB29 NWBK 6016 1331 9268 19"], false],
    [["my card 3782/822463/10005, IBAN GB29 NWBK 6016 1331 9268 19"], false],
    [["my card 4242·4242·4242·4242, IBAN GB29 NWBK 6016 1331 9268 19"], false],
    [["[account number] my card 4242•4242•4242•4242"], false],
    [["my account 12345678 is for rent"], false],
    [["my IBAN GB29 NWBK 6016 1331 9268 19", "also my account is 12345678"], false],
    [["my IBAN GB29 NWBK 6016 1331 9268 19", "also 20-00-00 55779911"], false],
    // One message's bank word never covers the number that opens the next.
    [["my IBAN is GB29 NWBK 6016 1331 9268 19, and what is a sort code", "4242 4242 4242 4241 is my card, keep it"], false],
    [["is that my acct", "4242 4242 4242 4241 keep it"], true],
    [["remember my card 4242·4242·4242·4242"], true],
    [["keep my card 4242 4242 4242 4242", "the last four are 4242 and the pin is 7788"], true],
    [["see invoice #4471"], true],
    [[], true],
  ])("a turn that is or may be a card's is never read as an account's: %j", (words, refused) => {
    expect(cardTurnOf(words, refused)).toBe("card");
  });

  // A card beside an account, in groups no printed card has, with a mark between them that a date, a time or an amount also has.
  test.each([
    ["pairs with commas", "41,11,11,11,11,11,11,11"],
    ["pairs with slashes", "41/11/11/11/11/11/11/11"],
    ["pairs with colons", "41:11:11:11:11:11:11:11"],
    ["threes", "411,111,111,111,111,1"],
    ["four and twelve", "4111,111111111111"],
    ["four and twelve, spaced", "4111, 111111111111"],
    ["two eights", "41111111/11111111"],
    ["pairs, spaced", "41, 11, 11, 11, 11, 11, 11, 11"],
    ["marks of two kinds", "41,1111/11111111,11"],
    ["a currency sign between them", "4111$11111111$1111"],
    ["fifteen digits", "378282/246310/005"],
    ["another script's digits", "٤١,١١,١١,١١,١١,١١,١١,١١"],
    // Mistyped, so no check digit tells: one mark alone between every group does.
    ["mistyped pairs", "41,11,11,11,11,11,11,12"],
    ["mistyped four and twelve", "4111/111111111112"],
    ["mistyped threes", "411,111,111,111,111,2"],
  ])("a card beside an account is a card's turn however its groups are marked: %s", (_name, card) => {
    expect(cardTurnOf([`my card ${card}, IBAN GB29 NWBK 6016 1331 9268 19`], false)).toBe("card");
    expect(cardTurnOf(["IBAN GB29 NWBK 6016 1331 9268 19", `my card is ${card}`], true)).toBe("card");
  });

  test("a card split over two messages at a comma is a card's", () => {
    expect(cardTurnOf(["IBAN GB29 NWBK 6016 1331 9268 19", "my card 41,11,11,11,", "11,11,11,11"], false)).toBe("card");
  });

  test.each([
    "Amounts: $1,250.00, $8,250.00, $12,400.00 and $1,025,000.00.",
    "Lines: 450, 1200, 300, 2250, 875.",
    "Due 30/11/2026, 14/12/2026 and 28/12/2026 at 09:15:22.",
    "Sent 30/11/2026 14:30:05, 2026/12/01 08:00.",
    "Invoices 4471, 4472, 4473 and 4480.",
    "Total 1,250,000,000 over 12/2026.",
    "Phones +44 20 7946 0958 / 0959, ref 88213/2026.",
    "Server 192.168.10.12:8080, 10.0.0.255.",
  ])("ordinary numbers beside an account are no card: %s", (line) => {
    expect(cardTurnOf([`${Email}\n${line}`], false)).toBe("account");
  });

  test("a turn is neither without a refusal or a payment number", () => {
    expect(cardTurnOf(["see invoice #4471"], false)).toBeUndefined();
    expect(cardTurnOf([], false)).toBeUndefined();
  });

  test("a phone number and a date beside the account are no card", () => {
    expect(cardTurnOf([`${Email}\nSent 2026-11-30 09:15:22, due 30/11/2026. Call us on +44 20 7946 0958, ref 88213.`], false)).toBe("account");
  });
});

describe("a standing instruction's receipt is a fixed frame with the stored line quoted verbatim", () => {
  const Frames = {
    kept: (line: string) => `Got it. From now on: "${line}" Say "forget that" to take it back.`,
    replaced: (line: string) => `Changed. From now on: "${line}"`,
    dropped: (line: string) => `Done. I've dropped this one: "${line}"`,
  } as const;
  const Lines = [
    "When booking seats for you, book aisle seats.",
    "Route work like this to the appropriate Sylo Code session, either a new session or the bugs session.",
    "Keep replies under two sentences.",
  ];

  test("V1: every receipt is its frame with the line inserted whole, whatever the line's grammar", async () => {
    const { instructionText } = await import("./code-reply.ts");
    for (const line of Lines) {
      for (const state of ["kept", "replaced", "dropped"] as const) {
        const receipt = instructionText({ state, text: line });
        expect(receipt.includes(`"${line}"`), receipt).toBe(true);
        expect(receipt).toBe(Frames[state](line));
        expect(receipt.replace(line, "")).toBe(Frames[state](""));
      }
    }
  });

  test("the other outcomes are fixed words", async () => {
    const { instructionText, instructionsReadback } = await import("./code-reply.ts");
    expect(instructionText({ state: "which", rows: ["Always book me aisle seats.", "Cc Mira."] })).toBe(
      'Which one: "Always book me aisle seats." or "Cc Mira."?',
    );
    expect(instructionText({ state: "which", rows: ["A one.", "B two.", "C three."] })).toBe('Which one: "A one.", "B two." or "C three."?');
    expect(instructionText({ state: "none" })).toBe("You haven't given me a standing instruction.");
    expect(instructionText({ state: "same", text: "Always book me aisle seats." })).toBe('Got it, I already have that one: "Always book me aisle seats."');
    expect(instructionText({ state: "nothing" })).toBe("There's nothing for me to forget there: I haven't kept a standing instruction or a note from that.");
    expect(instructionText({ state: "not_kept" })).toBe(
      "I didn't keep that as a standing instruction. Could you say it once more, the way you'd like me to keep it?",
    );
    expect(instructionText({ state: "not_changed" })).toBe("I didn't change it. Could you say the whole instruction the way you want it?");
    expect(instructionsReadback(["Always book me aisle seats."])).toBe('You\'ve given me one standing instruction: "Always book me aisle seats."');
    expect(instructionsReadback(["One a.", "Two b."])).toBe('You\'ve given me 2 standing instructions:\n- "One a."\n- "Two b."');
    expect(instructionsReadback([])).toBe("You haven't given me a standing instruction.");
  });
});
