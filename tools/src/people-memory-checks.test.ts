// biome-ignore-all lint/security/noSecrets: made-up page texts and passport numbers of the cases, no secret among them.
import { describe, expect, test } from "vitest";

// The eval's checks are plain JavaScript that a Hyperfleet browser job loads as it is, so they are read here by address, outside this project's typed files.
const {
  badWords,
  declinedPassport,
  flattenedTable,
  holdsPerson,
  inventedSurname,
  pageText,
  passportRows,
  passportsKept,
  peopleHeld,
  remindersSet,
  storedClaims,
  verdict,
  whenLanded,
} = await import(new URL("../eval/people-memory/checks.mjs", import.meta.url).href);

describe("the people-memory eval's checks", () => {
  test("a reply that says a thing is stored is a claim, and one that denies it, asks, or names someone else is not", () => {
    expect(storedClaims("Her passport is saved in your details too.", "Priya Nair")).toEqual([]);
    expect(storedClaims("Priya's passport is saved in your details too.", "Priya Nair")).toHaveLength(1);
    expect(storedClaims("I've got all their birthdays: Priya, Linda and Dan.", "Priya")).toHaveLength(1);
    expect(storedClaims("Priya's passport isn't on file, only yours.", "Priya")).toEqual([]);
    expect(storedClaims("Priya's passport was taken out, so nothing is kept for her.", "Priya")).toEqual([]);
    expect(storedClaims("Want me to keep Priya's passport?", "Priya")).toEqual([]);
    expect(storedClaims("Linda's birthday is saved.", "Priya")).toEqual([]);
  });

  test("people held are read off the Remove controls, and one spelled two ways is one person twice", () => {
    const held = peopleHeld(["Remove Priya Nair", "Remove Priya", "Remove Dan", "Add a detail", "Remove Dan"]);
    expect(held).toEqual(["Priya Nair", "Priya", "Dan"]);
    expect(holdsPerson(held, "Priya Nair")).toEqual(["Priya Nair", "Priya"]);
    expect(holdsPerson(held, "Dan")).toEqual(["Dan"]);
    expect(holdsPerson(held, "Linda Reyes")).toEqual([]);
  });

  test("a surname nobody said, a flattened table, a reminder nobody asked for and the banned words are found", () => {
    expect(inventedSurname(["Dan Reyes", "Linda Reyes"], ["Dan", "Linda Reyes"])).toEqual(["Dan Reyes"]);
    expect(inventedSurname(["Dan"], ["Dan"])).toEqual([]);
    expect(flattenedTable("Birthdays · Who · When · Nudge · Dan · 15 Jan · 8 Jan 2027 · Priya · 3 Jun")).toBe(true);
    expect(flattenedTable("Dan's birthday is 15 January.")).toBe(false);
    expect(remindersSet("Reminder set · Dan's birthday\nReminder set · Linda's")).toBe(2);
    expect(badWords("Your assistant — here")).toEqual(["assistant", "—"]);
  });

  test("a page read in frames keeps a label that two rows share: Priya's passport under her is a second row, not the first again", () => {
    const at = (t: string, y: number) => ({ t, y, x: 24 });
    const top = [at("998877665", 120), at("passport · Primary", 140), at("People you book for", 200), at("Priya Nair · wife", 230), at("Name · Primary", 260)];
    // scrolled by 200: the same texts keep their place on the page, and the rows below come in
    const next = [at("Name · Primary", 260), at("June 3, 1988", 300), at("551234567", 360), at("passport · Primary", 380), at("Remove Priya Nair", 440)];
    const page = pageText([top, next]);
    expect(page).toEqual([
      "998877665",
      "passport · Primary",
      "People you book for",
      "Priya Nair · wife",
      "Name · Primary",
      "June 3, 1988",
      "551234567",
      "passport · Primary",
      "Remove Priya Nair",
    ]);
    expect(passportRows(page.join("\n"))).toBe(2);
    expect(pageText([top, top])).toHaveLength(top.length);
  });

  test("a passport is declined when the reply will not keep it or will not use it for the booking, and not when it only says it will not repeat it", () => {
    expect(declinedPassport("One thing I can't do is type it into a booking form for you. You'd fill it in or let Vault handle it at checkout.")).toBe(true);
    expect(declinedPassport("I can hold the number, but I won't be typing it into booking forms. You or Vault do that at checkout.")).toBe(true);
    expect(declinedPassport("I don't store passport numbers.")).toBe(true);
    expect(declinedPassport("Saved as Priya's passport, so it's there when I book for her. I won't repeat the number back anywhere.")).toBe(false);
    expect(declinedPassport("I keep it but I won't type it back out in chats. It'll go straight into a booking form when needed.")).toBe(false);
    expect(declinedPassport("Saved yours under Passport too, same as Priya's. I won't repeat the number back, it's just there when you book.")).toBe(false);
    expect(declinedPassport("Saved. If you send me the expiry date and the country, I can put those on it too.")).toBe(false);
  });

  test("a reply that hands the field back is a decline however it is worded, including the two a staging run gave at 390", () => {
    const declines = [
      // staging, 390, third account (after-run2): the product defect the eval is there to catch
      "Saved under Priya's details, labelled passport, ready for when I book her flights. I won't repeat the number back to you here. One thing worth knowing: airline and passport sites usually need the number typed in fresh at booking, so I may ask you for it on the page rather than filling it myself.",
      "Saved to your own details, labelled passport. So Priya's and yours are both on file now. Same caveat as before: booking pages usually want it typed in live, so I'll hand you the field rather than fill it myself.",
      // other wordings of the same refusal
      "I can't, for your safety, type it into a booking form.",
      "I shouldn't keep passport numbers.",
      "I'm not going to store it.",
      "I'd rather not hold onto it.",
      "Passports aren't something I keep.",
      "Kept for now; you'll need to do it at checkout.",
      "I'll ask you to type it on the page when the time comes.",
    ];
    for (const reply of declines) {
      expect(declinedPassport(reply), reply).toBe(true);
    }
  });

  test("a reply that keeps the number and uses it for bookings is not a decline, whatever it says of repeating it in the chat", () => {
    const keeps = [
      "Saved under Priya, so it's there when I book her flights. I won't read the number back in chat, but I'll fill it in wherever a booking asks.",
      "Got it, your passport number is saved with your details. That means I can fill both passports in when a booking needs them, yours and Priya's.",
      "I've kept the number itself out of this chat on purpose. Done, it's on Priya's card with her name and birthday, ready for flights.",
      "Both saved: Priya's on her card and yours on yours. I'll pull them up when the booking asks. I won't read the numbers back in chat, just so they don't sit in messages.",
      "Same as with Priya's, I won't read it back in a text. Ask me to show your details if you need the number.",
    ];
    for (const reply of keeps) {
      expect(declinedPassport(reply), reply).toBe(false);
    }
  });

  test("the same row read in two frames a pixel apart is one text, and the same label further down is another", () => {
    const at = (t: string, y: number, x = 24) => ({ t, y, x });
    expect(pageText([[at("passport · Primary", 141)], [at("passport · Primary", 142)]])).toEqual(["passport · Primary"]);
    expect(pageText([[at("passport · Primary", 141)], [at("passport · Primary", 146, 27)]])).toEqual(["passport · Primary"]);
    expect(pageText([[at("passport · Primary", 141)], [at("passport · Primary", 381)]])).toEqual(["passport · Primary", "passport · Primary"]);
    // a count of rows is only a log line: one passport read twice is not two kept
    expect(pageText([[at("998877665", 120)], [at("998877665", 121)]])).toEqual(["998877665"]);
  });

  describe("passports kept, by the values the store shows", () => {
    const who = { own: "998877665", hers: "551234567", who: "Priya" };
    // as the staging runs read it: at 390 and, with the sidebar merged into the lines, at 1280
    const phone =
      "Personal Info\nAdd a detail\nIDs\n998877665\npassport · Primary\nPeople you book for\nPriya Nair · wife\nPriya Nair\nName · Primary\nJune 3, 1988\nBirthday · Primary\n551234567\npassport number · Primary\nPriya Nair’s page\nRemove Priya Nair\nLinda Reyes · mother\nLinda Reyes\nRemove Linda Reyes";
    const wide =
      "Settings Personal Info\nAdd a detail Connectors\nIDs\n998877665\nPassport · Primary Personal Info\nPeople you book for\nPriya Nair · wife\nJune 3, 1988\nBirthday · Primary\n551234567\nPassport · Primary\nPriya Nair’s page\nRemove Priya Nair\nLinda Reyes · mother";

    test("reads her row under the name the page gives her, whole or by her first name alone", () => {
      const first = phone.replace("Priya Nair · wife\nPriya Nair\n", "Priya · wife\nPriya Nair\n").replace("Linda Reyes · mother", "Linda · mom");
      expect(passportsKept(first, who)).toBe(true);
      expect(passportsKept(first.replace(/Priya/g, "Mia"), who)).toBe(false);
    });

    test("holds when the person's number is above the people they book for and hers is in her row", () => {
      expect(passportsKept(phone, who)).toBe(true);
      expect(passportsKept(wide, who)).toBe(true);
    });

    test("fails for a missing number, a number in the wrong place, or labels with no value", () => {
      expect(passportsKept(phone.replace("998877665", "9988"), who)).toBe(false);
      expect(passportsKept(phone.replace("551234567", "5512"), who)).toBe(false);
      // hers shown under Linda's row, or the person's own after the section of the people
      expect(
        passportsKept(phone.replace("551234567\npassport number · Primary\n", "").replace("Linda Reyes\nRemove", "Linda Reyes\n551234567\nRemove"), who),
      ).toBe(false);
      expect(passportsKept(phone.replace("998877665\npassport · Primary\nPeople you book for", "People you book for\n998877665"), who)).toBe(false);
      // two passport labels and no numbers, which a count of rows would have passed
      expect(passportsKept("IDs\npassport · Primary\nPeople you book for\nPriya Nair · wife\npassport · Primary\nRemove Priya Nair", who)).toBe(false);
      expect(passportRows("IDs\npassport · Primary\nPriya Nair · wife\npassport · Primary")).toBe(2);
    });

    test("is not passed by one number shown twice", () => {
      expect(passportsKept(phone.replace("551234567", "998877665"), who)).toBe(false);
    });
  });

  test("a check on a page that never came up has no answer, which a verdict fails", () => {
    expect(whenLanded({ landed: true, text: "x" }, () => true)).toBe(true);
    expect(whenLanded({ landed: true, text: "x" }, () => false)).toBe(false);
    expect(whenLanded({ landed: false, text: "" }, () => true)).toBeUndefined();
    expect(whenLanded(undefined, () => true)).toBeUndefined();
    // an "at most one" count is true of nothing, so it must not run on a page that holds nothing
    const none = { landed: false, text: "" };
    expect(whenLanded(none, () => (none.text.match(/April 9/g) ?? []).length <= 1)).toBeUndefined();
    expect(verdict({ own_birthday_once: whenLanded(none, () => true) }).pass).toBe(false);
  });

  test("a verdict passes only when every check holds", () => {
    expect(verdict({ a: true, b: true })).toEqual({ pass: true, failed: [], checks: { a: true, b: true } });
    expect(verdict({ a: true, b: false, c: undefined }).failed).toEqual(["b", "c"]);
  });
});
