// The person's details: gathered by type in the protocol's order, a birthday in words, a draft checked as the server checks it, each refusal a state.
import { describe, expect, it } from "vitest";

import {
  birthdayWords,
  blankDraft,
  CARD_WORDS,
  checkDraft,
  type Detail,
  detailCount,
  detailGroups,
  detailsWords,
  draftOf,
  expiryWords,
  failureWords,
  isFull,
  isProblem,
  ownBirthday,
  peopleCards,
  problemOf,
  problemWords,
} from "./model";
import { sampleDetails, sampleId, samplePeople } from "./sample";

const NOW = Date.UTC(2026, 9, 22, 9, 41);
const detail = (id: string, type: Detail["type"], value: string, extra: Partial<Detail> = {}): Detail => ({ id, type, value, at: NOW, ...extra });

describe("the details in groups", () => {
  it("gathers by type in the protocol's order, the primary first, with the label and Primary under the value", () => {
    const groups = detailGroups([
      detail("d-aaaaaaaaaa", "phone", "+44 7700 900123", { label: "Mobile", primary: true }),
      detail("d-bbbbbbbbbb", "email", "work@example.com", { label: "Work" }),
      detail("d-cccccccccc", "email", "me@example.com", { label: "Personal", primary: true }),
      detail("d-dddddddddd", "id", "000000000", { label: "Passport", primary: true }),
    ]);
    expect(groups.map((g) => g.title)).toEqual(["Email", "Phone", "IDs"]);
    expect(groups[0]?.rows.map((r) => [r.value, r.line, r.primary])).toEqual([
      ["me@example.com", "Personal · Primary", true],
      ["work@example.com", "Work", false],
    ]);
    expect(groups[1]?.rows[0]?.line).toBe("Mobile · Primary");
  });

  it("says Primary alone when there is no label, and nothing for an unlabelled other", () => {
    const [group] = detailGroups([detail("d-aaaaaaaaaa", "name", "Ana Example", { primary: true }), detail("d-bbbbbbbbbb", "name", "A. Example")]);
    expect(group?.rows.map((r) => r.line)).toEqual(["Primary", undefined]);
  });

  it("leaves out an empty group, shows a type it doesn't know as an ID, and groups none for no details", () => {
    const later = { ...detail("d-aaaaaaaaaa", "id", "X1"), type: "plate" } as unknown as Detail;
    expect(detailGroups([later]).map((g) => g.title)).toEqual(["IDs"]);
    expect(detailGroups([])).toEqual([]);
  });

  it("groups the sample whole: one primary of each type", () => {
    const groups = detailGroups(sampleDetails(NOW));
    expect(groups.map((g) => g.title)).toEqual(["Email", "Phone", "Address", "Name", "Birthday", "IDs", "Other"]);
    for (const group of groups) expect(group.rows.filter((r) => r.primary)).toHaveLength(1);
    expect(sampleDetails(NOW).every((d) => /^d-[a-z2-7]{10}$/.test(d.id))).toBe(true);
    expect(sampleId(0)).toBe("d-aaaaaaaaab");
  });
});

describe("a birthday in words", () => {
  it("says the month and day, and the year when it is kept", () => {
    expect(birthdayWords("1990-03-14")).toBe("March 14, 1990");
    expect(birthdayWords("--12-01")).toBe("December 1");
    expect(detailGroups([detail("d-aaaaaaaaaa", "birthday", "1990-03-14", { primary: true })])[0]?.rows[0]?.value).toBe("March 14, 1990");
  });

  it("shows anything else as kept", () => {
    expect(birthdayWords("soon")).toBe("soon");
    expect(birthdayWords("1990-13-40")).toBe("1990-13-40");
  });
});

describe("the count in Settings", () => {
  it("says nothing for none, and the count otherwise", () => {
    expect(detailCount(0)).toBeUndefined();
    expect(detailCount(1)).toBe("1 detail");
    expect(detailCount(5)).toBe("5 details");
  });
});

describe("an id's expiry", () => {
  it("is read as people say it, and sits in the row's line between the label and Primary", () => {
    expect([expiryWords("2031"), expiryWords("2031-06"), expiryWords("2031-06-30"), expiryWords("someday")]).toEqual([
      "2031",
      "June 2031",
      "June 30, 2031",
      "someday",
    ]);
    const [group] = detailGroups([detail("d-aaaaaaaaaa", "id", "X1234567", { label: "Passport", expires: "2031-06", primary: true })]);
    expect(group?.rows[0]?.line).toBe("Passport · Expires June 2031 · Primary");
    const edited = draftOf(detail("d-aaaaaaaaaa", "id", "X1234567", { label: "Passport", expires: "2031" }));
    expect(edited.expires).toBe("2031");
    expect(blankDraft("id", []).expires).toBe("");
  });
});

describe("a draft before it is sent", () => {
  const draft = (over: Partial<Parameters<typeof checkDraft>[0]> = {}) => ({
    type: "email" as const,
    value: "",
    label: "",
    expires: "",
    country: "",
    primary: false,
    ...over,
  });

  it("asks what an other detail is, and keeps an id's country, which no other type has", () => {
    expect(checkDraft(draft({ type: "other", value: "TT123456" }))).toMatchObject({ field: "label" });
    expect(checkDraft(draft({ type: "other", value: "TT123456", label: "Known Traveler Number", country: "GB" }))).toEqual({
      value: { type: "other", value: "TT123456", label: "Known Traveler Number" },
    });
    expect(checkDraft(draft({ type: "id", value: "X1234567", label: "Passport", country: " United Kingdom " }))).toEqual({
      value: { type: "id", value: "X1234567", label: "Passport", country: "United Kingdom" },
    });
    expect(checkDraft(draft({ type: "id", value: "X1234567", country: "x".repeat(80) }))).toMatchObject({ field: "country" });
    expect(checkDraft(draft({ type: "other", value: "4111 1111 1111 1111", label: "Number" }))).toMatchObject({ field: "value" });
  });

  it("trims the value and label and sends the label only when there is one", () => {
    expect(checkDraft(draft({ value: "  me@example.com ", label: " Work " }))).toEqual({ value: { type: "email", value: "me@example.com", label: "Work" } });
    expect(checkDraft(draft({ value: "me@example.com", label: "  " }))).toEqual({ value: { type: "email", value: "me@example.com" } });
  });

  it("sends an id's expiry as typed, checks its shape next to it, and leaves it off every other type", () => {
    expect(checkDraft(draft({ type: "id", value: "X1234567", label: "Passport", expires: " 2031-06 " }))).toEqual({
      value: { type: "id", value: "X1234567", label: "Passport", expires: "2031-06" },
    });
    expect(checkDraft(draft({ type: "id", value: "X1234567", label: "Passport", expires: "soon" }))).toEqual({
      field: "expires",
      text: "Use a year, a month or a date, like 2031, 2031-06 or 2031-06-30",
    });
    expect(checkDraft(draft({ value: "me@example.com", expires: "2031" }))).toEqual({ value: { type: "email", value: "me@example.com" } });
  });

  it("says the shape a value needs, next to the value", () => {
    const problems = [
      checkDraft(draft({ value: "" })),
      checkDraft(draft({ value: "not an email" })),
      checkDraft(draft({ type: "phone", value: "call me" })),
      checkDraft(draft({ type: "birthday", value: "March 14" })),
      checkDraft(draft({ type: "address", value: "a\nb" })),
      checkDraft(draft({ type: "birthday", value: "1990-02-30" })),
    ];
    expect(problems.every(isProblem)).toBe(true);
    expect(problems.map((p) => (isProblem(p) ? [p.field, p.text] : null))).toEqual([
      ["value", "Type it first"],
      ["value", "Enter an email address, like name@example.com"],
      ["value", "Enter a phone number, like +44 7700 900123"],
      ["value", "Enter a date as 1990-03-14, or --03-14 without the year"],
      ["value", "Keep it to one line of plain text"],
      ["value", "Enter a date as 1990-03-14, or --03-14 without the year"],
    ]);
  });

  it("says a value is too long, with the most it takes", () => {
    const checked = checkDraft(draft({ type: "phone", value: `+${"1".repeat(40)}` }));
    expect(isProblem(checked) && checked.text).toBe("That’s too long. Use at most 32 characters.");
  });

  it("refuses a card number as an ID and points to Wallet, but takes the same digits as a phone number", () => {
    const card = checkDraft(draft({ type: "id", value: "4242 4242 4242 4242" }));
    expect(card).toEqual({ field: "value", text: CARD_WORDS() });
    expect(CARD_WORDS()).toContain("Wallet");
    expect(isProblem(checkDraft(draft({ type: "id", value: "000000000" })))).toBe(false);
  });

  it("refuses a label over its length, next to the label", () => {
    const checked = checkDraft(draft({ value: "me@example.com", label: "x".repeat(41) }));
    expect(checked).toEqual({ field: "label", text: "Use a word or two, at most 40 characters" });
  });

  it("opens an existing detail whole, and a new one with Use first on only when it is the type's first", () => {
    const held = detail("d-aaaaaaaaaa", "email", "me@example.com", { label: "Work", primary: true });
    expect(draftOf(held)).toEqual({ type: "email", value: "me@example.com", label: "Work", expires: "", country: "", primary: true });
    expect(blankDraft("email", [held]).primary).toBe(false);
    expect(blankDraft("phone", [held]).primary).toBe(true);
  });

  it("knows when the list is full", () => {
    const sixty = Array.from({ length: 60 }, (_, i) => detail(sampleId(i), "id", String(i)));
    expect(isFull(sixty)).toBe(true);
    expect(isFull(sixty.slice(1))).toBe(false);
  });
});

describe("what became of an ask", () => {
  it("makes each refusal a state, and an unknown code unavailable", () => {
    expect(problemOf({ code: "no_keys" })).toBe("sealed");
    expect(problemOf({ code: "busy" })).toBe("busy");
    expect(problemOf({ code: "refused" })).toBe("unavailable");
    expect(problemOf({ outcome: "offline" })).toBe("offline");
    expect(problemOf({ outcome: "unsupported" })).toBe("unsupported");
    expect(problemWords("Juno").sealed.line).toBe("Open the app on your phone to unlock Juno, then try again.");
    expect(problemWords("Juno").unsupported.again).toBe(false);
  });

  it("says why a change did not go through", () => {
    expect(failureWords("card", "Juno")).toBe(CARD_WORDS());
    expect(failureWords("invalid", "Juno", "phone")).toBe("Enter a phone number, like +44 7700 900123");
    expect(failureWords("full", "Juno")).toBe("You can keep up to 60 details. Remove one first.");
    expect(failureWords("unknown", "Juno")).toBe("That detail is already gone.");
    expect(failureWords("offline", "Juno")).toContain("Juno");
    expect(failureWords("refused", "Juno")).toBe("Couldn’t save that. Try again in a moment.");
  });
});

describe("the words", () => {
  it("make the Sylo's name the being and never call it an agent, assistant or bot", () => {
    const words = detailsWords("Juno");
    const all = JSON.stringify([words, words.editTitle("id"), words.newTitle("id"), problemWords("Juno")]);
    expect(all).not.toMatch(/\b(agent|assistant|bot)\b/i);
    expect(words.empty).toBe("Tell Juno your email, phone or address in chat, or add them here. It uses them to fill forms and bookings for you.");
    expect(words.row).toBe("Personal Info");
    expect(words.rowLine).toBe("Emails, phones, addresses");
    expect(words.rowHint).toBe("What fills forms and bookings");
    expect(words.editTitle("id")).toBe("Edit ID");
    expect(words.newTitle("id")).toBe("Add ID");
    expect(words.newTitle("email")).toBe("Add email address");
  });
});

describe("the person's own birthday", () => {
  it("is the primary birthday, else the first, and none when they keep none", () => {
    expect(ownBirthday([detail("d-aaaaaaaaaa", "birthday", "1990-05-03"), detail("d-bbbbbbbbbb", "birthday", "1991-06-09", { primary: true })])).toBe(
      "1991-06-09",
    );
    expect(ownBirthday([detail("d-aaaaaaaaaa", "birthday", "1990-05-03"), detail("d-bbbbbbbbbb", "birthday", "1991-06-09")])).toBe("1990-05-03");
    expect(ownBirthday([detail("d-cccccccccc", "phone", "+44 7700 900123")])).toBeUndefined();
    expect(ownBirthday([])).toBeUndefined();
    expect(ownBirthday([detail("d-dddddddddd", "birthday", "2016-04-02", { for: "p-miaaaaaaaa" })])).toBeUndefined();
  });
});

describe("the people they book for", () => {
  const mia = { id: "p-miaaaaaaaa", name: "Mia", relation: "daughter", page: "person/mia", at: NOW };
  const sam = { id: "p-samaaaaaaa", name: "Sam", at: NOW };
  const list = [
    detail("d-aaaaaaaaaa", "email", "ana@example.com", { primary: true }),
    detail("d-bbbbbbbbbb", "id", "P7654321", { label: "Passport", expires: "2029-04", for: mia.id, primary: true }),
    detail("d-cccccccccc", "birthday", "2016-04-02", { for: mia.id, primary: true }),
  ];

  it("keeps the person's own groups to their own, and each person's details in a card of their own, each row saying what it is", () => {
    expect(detailGroups(list).flatMap((group) => group.rows.map((row) => row.value))).toEqual(["ana@example.com"]);
    const cards = peopleCards([mia, sam], list);
    expect(cards.map((card) => [card.name, card.relation, card.page])).toEqual([
      ["Mia", "daughter", "person/mia"],
      ["Sam", undefined, undefined],
    ]);
    expect(cards[0]?.rows.map((row) => [row.value, row.line])).toEqual([
      ["April 2, 2016", "Birthday · Primary"],
      ["P7654321", "Passport · Expires April 2029 · Primary"],
    ]);
    expect(cards[1]?.rows).toEqual([]);
  });

  it("counts the limit on their own details alone, and a first email of theirs is not made the person's second", () => {
    const own = Array.from({ length: 60 }, (_, at) => detail(`d-${String(at).padStart(10, "a")}`, "other", `V${at}`, { label: "Thing" }));
    expect(isFull(own)).toBe(true);
    expect(isFull([...own.slice(1), ...list.slice(1)])).toBe(false);
    expect(blankDraft("id", list).primary).toBe(true);
    expect(blankDraft("email", list).primary).toBe(false);
  });

  it("words the heading with who they are, and the sample build holds two people with details for each", () => {
    const words = detailsWords("Pip");
    expect(words.personHeading(mia)).toBe("Mia · daughter");
    expect(words.personHeading(sam)).toBe("Sam");
    expect(words.removeSure("Mia")).toBe("Tap again to remove Mia and their details");
    const people = samplePeople(NOW);
    const sample = sampleDetails(NOW);
    expect(people.map((person) => person.name)).toEqual(["Mia", "Sam"]);
    expect(peopleCards(people, sample).every((card) => card.rows.length > 0)).toBe(true);
    for (const text of Object.values(words).filter((word): word is string => typeof word === "string")) {
      expect(text).not.toContain("—");
    }
  });
});
