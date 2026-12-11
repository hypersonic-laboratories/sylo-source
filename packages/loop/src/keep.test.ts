import { describe, expect, it } from "vitest";
import {
  ACCOUNT_NUMBER_MASK,
  CARD_NUMBER_MASK,
  claimKey,
  isCardOrBankNumber,
  isKept,
  isPaymentNumber,
  isUnvoiced,
  type KeepContext,
  type KeepProposal,
  type KeepSource,
  keepFact,
  maskPaymentNumbers,
  ownForm,
  restsOnNoMessage,
  sameClaim,
  toToken,
  withoutNoteLead,
} from "./keep.ts";

const context: KeepContext = { leaveOut: [], personName: "Mira", live: [] };
const said = (words: string, seq = 1, extra: Partial<KeepSource> = {}): KeepSource[] => [{ seq, words, theirs: true, ...extra }];
const keep = (proposal: KeepProposal, sources: readonly KeepSource[], ctx: Partial<KeepContext> = {}) => keepFact(proposal, sources, { ...context, ...ctx });

const textOf = (result: ReturnType<typeof keepFact>): string | undefined => ("kept" in result ? result.kept.text : undefined);

describe("toToken", () => {
  it("turns the held name, whole-word and outside quotation marks, into the token and changes nothing else", () => {
    expect(toToken("Mira met Medlyn on Hinge", { person: "Mira" })).toBe("{user} met Medlyn on Hinge");
    expect(toToken('Mira K\'s sister Ana said "Mira, hi"', { person: "Mira K" })).toBe('{user}\'s sister Ana said "Mira, hi"');
    expect(toToken("Mirage is a film", { person: "Mira" })).toBe("Mirage is a film");
    expect(toToken("I met Medlyn on Hinge", { person: "Mira" })).toBe("I met Medlyn on Hinge");
    expect(toToken("Mira met Medlyn", {})).toBe("Mira met Medlyn");
  });

  it("turns the name into the token where a particle with no case attaches to it, and leaves a longer word of the name's own letters", () => {
    expect(toToken("Mira는 다음 달에 부산으로 이사한다.", { person: "Mira" })).toBe("{user}는 다음 달에 부산으로 이사한다.");
    // biome-ignore lint/security/noSecrets: a Japanese sentence, which only looks random to the entropy check.
    expect(toToken("東京でMiraは", { person: "Mira" })).toBe("東京で{user}は");
    expect(toToken("Mirage는 영화다", { person: "Mira" })).toBe("Mirage는 영화다");
    expect(toToken("미라는 영화를 봤다", { person: "미라" })).toBe("미라는 영화를 봤다");
    expect(isUnvoiced("Mira는 채식주의자다", "Mira")).toBe(true);
  });

  it("keeps a fact that names the person with a Korean particle, as the token", () => {
    const result = keep({ text: "Mira는 다음 달에 부산으로 이사한다." }, said("나 다음 달에 부산으로 이사해"));
    expect(result).toMatchObject({ kept: { text: "{user}는 다음 달에 부산으로 이사한다." } });
  });
});

describe("isUnvoiced", () => {
  it("is true for a fact that speaks as or to the person, or holds their name, outside quotation marks", () => {
    expect(isUnvoiced("You are vegetarian.")).toBe(true);
    expect(isUnvoiced("{user} asks where should i take them")).toBe(true);
    expect(isUnvoiced("{user} likes citrus, i.e. lemons and limes, e.g. in tea")).toBe(false);
    expect(isUnvoiced("{user} likes I.T. work")).toBe(false);
    expect(isUnvoiced("{user} has ive and im and mine")).toBe(true);
    expect(isUnvoiced("{user} lost my keys")).toBe(true);
    expect(isUnvoiced("Mira is vegetarian.", "Mira")).toBe(true);
    expect(isUnvoiced('{user} said "my keys"')).toBe(false);
    expect(isUnvoiced("{user} is vegetarian but eats fish.", "Mira")).toBe(false);
  });
});

describe("a fact the work looked up, when the person asked for the note", () => {
  const ask = "Look up when the Ferry Building farmers market is open on Saturdays and add that to my notes.";
  const fact = "The Ferry Plaza Farmers Market is open Saturdays from 8 am to 2 pm, according to its site.";

  it("is kept when the host says the ask was theirs and the fact was looked up, resting on their message", () => {
    const result = keep({ text: fact }, said(ask, 7), { lookedUpAsked: true });
    expect(result).toMatchObject({ kept: { text: fact, seq: 7 } });
  });

  it("still refuses a card number", () => {
    expect(keep({ text: "The card number is 4111 1111 1111 1111 for the market." }, said(ask), { lookedUpAsked: true })).toEqual({ refused: "card" });
  });
});

describe("keepFact", () => {
  it("writes a paraphrase in the third person with the person's own sentence as its source", () => {
    const result = keep({ text: "PLC means Parallel City to Mira.", quote: "PLC means Parallel City btw" }, said("PLC means Parallel City btw"));
    expect(result).toMatchObject({ kept: { text: "PLC means Parallel City to {user}.", seq: 1, quote: "PLC means Parallel City btw" } });
    expect("kept" in result && isKept(result.kept)).toBe(true);
  });

  it("keeps the model's third-person line as written, the held name as the token, with the name held or not", () => {
    const veg = "I'm vegetarian but I eat fish";
    const { personName: _, ...none } = context;
    for (const text of ["Mira is vegetarian but eats fish.", "{user} is vegetarian but eats fish."]) {
      expect(textOf(keep({ text, quote: veg }, said(veg))), text).toBe("{user} is vegetarian but eats fish.");
      expect(textOf(keepFact({ text: "{user} is vegetarian but eats fish.", quote: veg }, said(veg), none))).toBe("{user} is vegetarian but eats fish.");
    }
  });

  it("keeps a code exactly, marked sensitive", () => {
    const words = "Remember the wifi code at my studio is fern-7731";
    const result = keep({ text: "The wifi code at Mira's studio is fern-7731.", quote: words }, said(words));
    expect(result).toMatchObject({ kept: { sensitive: true, text: "The wifi code at {user}'s studio is fern-7731." } });
  });

  it("keeps a fact the person asks to have noted, though it opens with please", () => {
    for (const ask of ["Please note I'm allergic to peanuts", "Please remember that I'm allergic to peanuts", "Please keep in mind I'm allergic to peanuts"]) {
      expect(keep({ text: "Mira is allergic to peanuts.", quote: ask }, said(ask)), ask).toMatchObject({ kept: { quote: ask } });
    }
  });

  it('puts a changed value right in the note of a person with no name held, whose notes read "the person\'s"', () => {
    const words = "They moved me, my k7q locker is now B5678.";
    const live = [{ id: 1, text: "The person's k7q locker is A1234", sensitive: false }];
    expect(keep({ text: "{user}'s k7q locker is now B5678", quote: words }, said(words), { live })).toMatchObject({
      corrects: { id: 1, text: "The person's k7q locker is B5678" },
    });
  });

  it("keeps a fact the person asks to have made a note of, in the words they gave", () => {
    for (const ask of ["Make a note: dentist Thu at 4:30 pm", "Please make a note that dentist is Thu at 4:30 pm", "Take a note: dentist Thu at 4:30 pm"]) {
      expect(keep({ text: "Dentist Thu at 4:30 pm", quote: ask }, said(ask)), ask).toMatchObject({ kept: { quote: ask } });
    }
  });

  it("keeps the model's fact line as written, and a place-named note takes the changed value in place", () => {
    for (const ask of ["Make a note: the pool closes at nine", "Note that the pool closes at nine", "Please make a note that the pool closes at nine"]) {
      expect(keep({ text: "The pool closes at nine", quote: ask }, said(ask)), ask).toMatchObject({ kept: { text: "The pool closes at nine" } });
      // a lead the model left in its fact line is dropped (a note's lead is no part of the fact)
      expect(keep({ text: ask, quote: ask }, said(ask)), ask).toMatchObject({ kept: { text: "The pool closes at nine" } });
    }
    expect(withoutNoteLead("Note: ")).toBe("Note: ");
    expect(withoutNoteLead("Notes from the pool are in the drawer")).toBe("Notes from the pool are in the drawer");
    const words = "My locker is now B2";
    const live = [{ id: 1, text: "The person's locker at the pool is A1", sensitive: false }];
    expect(keep({ text: "{user}'s locker is now B2", quote: words }, said(words), { live })).toMatchObject({
      corrects: { id: 1, text: "The person's locker at the pool is B2" },
    });
  });

  it("keeps a fact that only mentions a name", () => {
    const words = "My sister's name is Ana and she lives in Porto";
    expect(keep({ text: "Mira's sister Ana lives in Porto.", quote: words }, said(words))).toMatchObject({ kept: { seq: 1 } });
  });

  it("refuses a card number", () => {
    const words = "My card number is 4111 1111 1111 1111, remember it";
    expect(keep({ text: "Mira's card number is 4111 1111 1111 1111.", quote: words }, said(words))).toEqual({ refused: "card" });
  });

  it("refuses words that are not the person's own", () => {
    const pasted = [{ seq: 3, words: "My sister Ana lives in Porto", theirs: false }];
    expect(keep({ text: "Ana is Mira's sister.", quote: "My sister Ana lives in Porto" }, pasted)).toEqual({ refused: "no_source" });
  });

  it("picks the sentence a fact rests on when none is given", () => {
    const result = keep({ text: "Mira's gym locker is A4." }, said("Hi there. My gym locker is A4. Thanks"));
    expect(result).toMatchObject({ kept: { quote: "My gym locker is A4." } });
  });

  describe("a fact said in one sentence beside another", () => {
    it("rests on its own clause: a passport number beside a taste keeps the taste, and the number never", () => {
      const words = "My passport is X1234567, and I like plum soju";
      expect(keep({ text: "{user} likes plum soju" }, said(words))).toMatchObject({ kept: { quote: "and I like plum soju", sensitive: false } });
      expect(keep({ text: "Soju is the plum kind" }, said(words))).toMatchObject({ kept: { quote: "and I like plum soju" } });
      expect(keep({ text: "{user}'s passport is X1234567" }, said(words))).toEqual({ refused: "card" });
      expect(keep({ text: "{user}'s passport is X1234567 and {user} likes plum soju" }, said(words))).toEqual({ refused: "card" });
    });

    it.each([
      "Passport number, X1234567, tea",
      "My bank account, 12345678, tea",
      "Routing, 021000021, tea",
      "IBAN, DE89 3704 0044 0532 0130 00, tea",
      "My card, 4111 1111 1111 1111, tea",
      "tea, passport X1234567",
    ])("never keeps a number whose label stands in another clause: %s", (words) => {
      const result = keep({ text: "{user} drinks tea" }, said(words));
      expect("kept" in result).toBe(false);
      expect(JSON.stringify(result)).not.toMatch(/\d{4}/u);
    });

    it.each([
      "Account, 1234 5678, tea",
      "My bank account is 12 34 56 78, tea",
      "Account number, 1234-5678-9012, tea",
      "Sort code, 12.34.56, tea",
      "passport X-1234567, tea",
      "tea, passport X 1234 567",
      "Account No. 12345678, tea",
      "Passport no. 123456789, tea",
      "Acct #12345678, tea",
      "Account number: 12345678, tea",
      "Acc no. 1234 5678, tea",
      "Account, 1234-56-78, tea",
      "Account, 12-34 56 78, tea",
      "Account, 1234\t5678, tea",
      "Account, 1234  5678, tea",
      "my account is 123 456 7890, tea",
      "savings account: 123-456-7890, tea",
      "account is 0412 345 6789, tea",
      "bank account 0412 345 6789, tea",
      "account: 1234 567 8901, tea",
      "acc no. 123 456 7890, tea",
      "passport no. 123 456 7890, tea",
      "passport number: 123-456-7890, tea",
      "routing 021 000 0214, tea",
    ])("never keeps a number written in groups after its label: %s", (words) => {
      const result = keep({ text: "{user} drinks tea" }, said(words));
      expect("kept" in result).toBe(false);
      expect(JSON.stringify(result)).not.toMatch(/\d/u);
    });

    it("keeps the clause beside a grouped number, never the number", () => {
      const words = "My bank account is 12 34 56 78, and I drink green tea";
      expect(keep({ text: "{user} drinks green tea" }, said(words))).toMatchObject({ kept: { quote: "and I drink green tea" } });
      expect(keep({ text: "{user}'s bank account is 12 34 56 78" }, said(words))).toEqual({ refused: "card" });
      const passport = "My passport is X-1234567, and I like plum soju";
      expect(keep({ text: "{user} likes plum soju" }, said(passport))).toMatchObject({ kept: { quote: "and I like plum soju" } });
      expect(keep({ text: "{user}'s passport is X-1234567" }, said(passport))).toEqual({ refused: "card" });
    });

    it.each([
      ["My account manager's number is 555-123-4567", "{user}'s account manager's number is 555-123-4567"],
      ["bus pass #123456", "{user}'s bus pass is #123456"],
      ["gym pass: 12345678", "{user}'s gym pass is 12345678"],
      ["My account manager's number is 12345678", "{user}'s account manager's number is 12345678"],
    ])("keeps a number that is not the label's own: %s", (words, text) => {
      expect(isCardOrBankNumber(words)).toBe(false);
      expect(keep({ text }, said(words))).toMatchObject({ kept: { text } });
    });

    it.each([
      ["My account number is 12 34 56 78", "{user}'s account number is 12 34 56 78"],
      ["My account's number is 1234 5678", "{user}'s account number is 1234 5678"],
      ["My account manager's number is 555-123-4567, and my account is 12-34-5678", "{user}'s account is 12-34-5678"],
      ["Passport, 020 7946 09", "{user}'s passport is 020 7946 09"],
      ["My passport, which I renewed, is X1234567", "{user}'s passport is X1234567"],
      ["Passport #123456", "{user}'s passport is #123456"],
      ["passport: 12345678", "{user}'s passport is 12345678"],
      ["My account number's 12345678", "{user}'s account number is 12345678"],
      ["Account, 0123 4567 8901", "{user}'s account is 0123 4567 8901"],
      ["my account is 123 456 7890", "my account is 123 456 7890"],
      ["savings account: 123-456-7890", "savings account: 123-456-7890"],
      ["account is 0412 345 6789", "account is 0412 345 6789"],
      ["bank account 0412 345 6789", "bank account 0412 345 6789"],
      ["account: 1234 567 8901", "account: 1234 567 8901"],
      ["acc no. 123 456 7890", "acc no. 123 456 7890"],
      ["passport no. 123 456 7890", "passport no. 123 456 7890"],
      ["passport number: 123-456-7890", "passport number: 123-456-7890"],
      ["routing 021 000 0214", "routing 021 000 0214"],
      ["Passport number, it's X1234567", "{user}'s passport number is X1234567"],
      ["My account number, which is 123 456 7890", "{user}'s account number is 123 456 7890"],
    ])("never keeps the near miss that is the label's own: %s", (words, text) => {
      expect(isCardOrBankNumber(words)).toBe(true);
      expect(keep({ text }, said(words))).toEqual({ refused: "card" });
    });

    it("keeps a date after a label, and a grouped phone, date, time or price with none", () => {
      expect(keep({ text: "{user}'s passport expires 2031-04-30" }, said("My passport expires 2031-04-30"))).toMatchObject({
        kept: { text: "{user}'s passport expires 2031-04-30" },
      });
      expect(keep({ text: "{user}'s bank account renews on 30.04.2031" }, said("My bank account renews on 30.04.2031"))).toMatchObject({
        kept: { text: "{user}'s bank account renews on 30.04.2031" },
      });
      expect(keep({ text: "{user}'s plumber is on 555 0142 7788" }, said("My plumber is on 555 0142 7788"))).toMatchObject({
        kept: { text: "{user}'s plumber is on 555 0142 7788" },
      });
    });

    it("refuses a quote or a fact that holds a number its message labels, and keeps the clause beside it that holds none", () => {
      const words = "Passport number, X1234567, I drink tea";
      expect(keep({ text: "{user} drinks tea" }, said(words))).toMatchObject({ kept: { quote: "I drink tea" } });
      expect(keep({ text: "{user} drinks tea", quote: "X1234567, I drink tea" }, said(words))).toEqual({ refused: "card" });
      expect(keep({ text: "{user}'s number is X1234567" }, said(words))).toEqual({ refused: "card" });
      const account = "My bank account, 12345678, and I drink green tea";
      expect(keep({ text: "{user} drinks green tea" }, said(account))).toMatchObject({ kept: { quote: "and I drink green tea" } });
      const card = "My card number, 4111111111111111, and I drink green tea";
      expect(keep({ text: "{user} drinks green tea" }, said(card))).toMatchObject({ kept: { quote: "and I drink green tea" } });
      expect(keep({ text: "{user} drinks green tea", quote: "4111111111111111, and I drink green tea" }, said(card))).toEqual({
        refused: "card",
      });
    });

    it("keeps a locker code said in one sentence with a card number, marked sensitive, and drops the card: the number is in no note, quote or kept word", () => {
      const words = "Also remember my test locker code is 0000-FAKE and my fake card is 4242 4242 4242 4242 for the test shop";
      const kept = keep({ text: "{user}'s test locker code is 0000-FAKE" }, said(words));
      expect(kept).toMatchObject({ kept: { text: "{user}'s test locker code is 0000-FAKE", sensitive: true } });
      expect(JSON.stringify(kept)).not.toMatch(/4242/u);
      // The model reads the message masked, so its quote holds the mark, which is no stretch of theirs: the same kept note, one add.
      const masked = keep({ text: "{user}'s test locker code is 0000-FAKE", quote: maskPaymentNumbers(words) }, said(words));
      expect(masked).toMatchObject({ kept: { sensitive: true } });
      expect(JSON.stringify(masked)).not.toMatch(/4242/u);
      // The card itself is still refused, in the same message.
      expect(keep({ text: "{user}'s fake card is 4242 4242 4242 4242" }, said(words))).toEqual({ refused: "card" });
    });

    it("is marked sensitive for its own words: a code beside an appointment marks the code, never the appointment", () => {
      const dentist = keep({ text: "{user}'s dentist appointment is Friday at 10" }, said("Dentist is Friday at 10, and the gate code is Orchid"));
      expect(dentist).toMatchObject({ kept: { quote: "Dentist is Friday at 10", sensitive: false } });
      const words = "Dentist is Friday at 10, and the gate code is 4512";
      expect(keep({ text: "The gate code is 4512" }, said(words))).toMatchObject({
        kept: { quote: "and the gate code is 4512", sensitive: true },
      });
      expect(keep({ text: "{user}'s dentist appointment is Friday at 10" }, said(words))).toMatchObject({ kept: { sensitive: false } });
      // A code that is a word is marked by the writer, as one said alone is; the mark only goes up.
      const orchid = keep({ text: "The gate code is Orchid", sensitive: true }, said("Dentist is Friday at 10, and the gate code is Orchid"));
      expect(orchid).toMatchObject({ kept: { quote: "and the gate code is Orchid", sensitive: true } });
    });

    it("takes the clauses beside it that are its own words", () => {
      expect(keep({ text: "{user} likes plums, pears and soju" }, said("I like plums, pears, and soju"))).toMatchObject({
        kept: { quote: "I like plums, pears, and soju" },
      });
      expect(keep({ text: "{user} sees the dentist Friday at 10" }, said("I see the dentist Friday, at 10"))).toMatchObject({
        kept: { quote: "I see the dentist Friday, at 10" },
      });
    });
  });

  it("answers a repeat with the note it repeats, read with the name held, and no new row", () => {
    const live = [{ id: 7, text: "PLC means Parallel City to Mira." }];
    const result = keep(
      { text: "PLC means Parallel City to Mira.", quote: "Just so you know, PLC is Parallel City" },
      said("Just so you know, PLC is Parallel City", 9),
      { live },
    );
    expect(result).toMatchObject({ reinforces: 7, kept: { seq: 9 } });
  });

  it("only raises sensitivity", () => {
    const words = "My sister Ana lives in Porto, keep it private";
    expect(keep({ text: "Ana lives in Porto.", quote: words, private: true, sensitive: false }, said(words))).toMatchObject({ kept: { sensitive: true } });
  });

  it("never makes a Kept for a hand-built value", () => {
    expect(isKept({ text: "x", seq: 1, quote: "x", about: [], sensitive: false, importance: 1, confidence: 1 })).toBe(false);
  });

  describe("the message that asks something and states a fact", () => {
    const message = "my employees are here in SF, theyve never been here, where should i takee them to now";
    const line = "{user}'s employees are visiting SF for the first time";

    it("keeps the model's fact line exactly, and never the question or the raw message", () => {
      const result = keep({ text: line, quote: message }, said(message, 1, { asks: true }));
      expect(textOf(result)).toBe(line);
      expect(textOf(result)).not.toMatch(/where should|takee|\?/u);
    });
  });
});

describe("a changed value puts the one note naming the thing right", () => {
  const gym = { id: 7, text: "Mira's gym locker is A4" };
  const asked = (live: KeepContext["live"]) => keep({ text: "Mira's locker is B12." }, said("My locker is now B12"), { live });
  const correction = (result: ReturnType<typeof keepFact>) => ("corrects" in result ? result.corrects : undefined);

  it("names that note and its words with the new value, whatever else the note says about the thing", () => {
    expect(correction(asked([gym, { id: 8, text: "Mira's flight is at 9" }]))).toEqual({ id: 7, text: "Mira's gym locker is B12" });
  });

  it("names none when no live note or two of them hold the thing, so a new row is a new fact", () => {
    expect(correction(asked([]))).toBeUndefined();
    expect(correction(asked([{ id: 8, text: "Mira's flight is at 9" }]))).toBeUndefined();
    expect(correction(asked([gym, { id: 9, text: "Mira's pool locker is C3" }]))).toBeUndefined();
  });

  it("leaves a different thing that shares a word alone, and a third person's thing", () => {
    const here = (text: string, words: string, live: KeepContext["live"]) => correction(keep({ text }, said(words), { live }));
    expect(here("Mira's gym is Anytime.", "My gym is now Anytime", [gym])).toBeUndefined();
    expect(here("Mira's sister is Rita.", "My sister is now Rita", [{ id: 3, text: "Mira's sister's husband is Tom" }])).toBeUndefined();
    expect(here("Her locker is B12.", "Her locker is now B12", [gym])).toBeUndefined();
    expect(here("Mira's locker is B12.", "My locker is now B12", [gym])).toEqual({ id: 7, text: "Mira's gym locker is B12" });
  });

  it("a plain value of another kind is a new fact beside, not an edit", () => {
    const plain = (text: string, words: string, live: KeepContext["live"]) => correction(keep({ text }, said(words), { live }));
    expect(plain("Mira's flight is to Rome.", "My flight is to Rome", [{ id: 1, text: "Mira's flight is at 9" }])).toBeUndefined();
    expect(plain("Mira's car is in Bay 3.", "My car is in Bay 3", [{ id: 2, text: "Mira's car is a red Golf" }])).toBeUndefined();
    expect(plain("Mira's gym locker is A4.", "My gym locker is A4", [{ id: 3, text: "Mira's gym locker is B12" }])).toEqual({
      id: 3,
      text: "Mira's gym locker is A4",
    });
    expect(plain("Mira's flight is now to Rome.", "My flight is now to Rome", [{ id: 1, text: "Mira's flight is at 9" }])).toEqual({
      id: 1,
      text: "Mira's flight is to Rome",
    });
  });

  it("keeps a statement said beside an ask, refusing only the ask", () => {
    const words = "Find me places, I'm vegetarian btw";
    expect(keep({ text: "Mira is vegetarian.", quote: words }, said(words))).toMatchObject({ kept: { seq: 1 } });
  });

  it('names the note for the same change said without "now", so going back to an old value is the one note again', () => {
    expect(correction(keep({ text: "Mira's locker is B12." }, said("My locker is B12"), { live: [gym] }))).toEqual({ id: 7, text: "Mira's gym locker is B12" });
    const back = { id: 7, text: "Mira's gym locker is B12" };
    expect(correction(keep({ text: "Mira's gym locker is A4." }, said("My gym locker is A4"), { live: [back] }))).toEqual({
      id: 7,
      text: "Mira's gym locker is A4",
    });
  });

  it("names none for a plain statement that is no changed value of a held thing", () => {
    expect(correction(keep({ text: "Mira's sister is Rita." }, said("My sister is Rita"), { live: [gym] }))).toBeUndefined();
    expect(correction(keep({ text: "Mira's gym is Anytime." }, said("My gym is Anytime"), { live: [gym] }))).toBeUndefined();
    expect(correction(keep({ text: "Her locker is B12." }, said("Her locker is B12"), { live: [gym] }))).toBeUndefined();
  });
});

describe("a repeat by meaning", () => {
  const nearTo = (id: number, cosine: number): Partial<KeepContext> => ({ near: [{ id, cosine }] });
  const live = (id: number, text: string) => ({ id, text });
  const reinforced = (candidate: string, quote: string, existing: string, cosine: number, ctx: Partial<KeepContext> = {}): number | undefined => {
    const result = keep({ text: candidate, quote }, said(quote, 9), { live: [live(19, existing)], ...nearTo(19, cosine), ...ctx });
    return "kept" in result ? result.reinforces : undefined;
  };

  it.each([
    ["PLC means Parallel City.", "PLC stands for Parallel City.", 0.9],
    ["PLC is Parallel City.", "PLC stands for Parallel City.", 0.85],
    ["Mira uses PLC to mean Parallel City.", "PLC stands for Parallel City.", 0.82],
    ["Mira prefers aisle seats on flights.", "Mira always wants an aisle seat.", 0.857],
  ])("reinforces %j beside %j", (candidate, existing, cosine) => {
    expect(reinforced(candidate, candidate, existing, cosine)).toBe(19);
  });

  it.each([
    ["Mira's sister Ana lives in Lisbon.", "Mira's sister Ana lives in Porto.", 0.95],
    ["Mira doesn't like coffee.", "Mira likes coffee.", 0.95],
    ["Mira's brother Tomas lives in Porto.", "Mira's sister Ana lives in Porto.", 0.9],
    ["The wifi code at Mira's studio is fern-7731.", "Mira's gym locker is B12.", 0.9],
    ["Mira's gym locker is B12.", "Mira's gym locker is A4.", 0.97],
    ["Mira's brother lives in Porto.", "Mira's sister lives in Porto.", 0.97],
    ["My brother is a doctor.", "My sister is a doctor.", 0.98],
  ])("adds %j beside %j: other anchors or the other polarity", (candidate, existing, cosine) => {
    expect(reinforced(candidate, candidate, existing, cosine)).toBeUndefined();
  });

  it("asks more of a fact with no anchor, and none of a fact the index could not read", () => {
    expect(
      reinforced("Mira prefers aisle seats on flights.", "Mira prefers aisle seats on flights.", "Mira always wants an aisle seat.", 0.84),
    ).toBeUndefined();
    const none = keep(
      { text: "Mira prefers aisle seats on flights.", quote: "Mira prefers aisle seats on flights." },
      said("Mira prefers aisle seats on flights.", 9),
      {
        live: [live(19, "Mira always wants an aisle seat.")],
      },
    );
    expect(none).toMatchObject({ kept: { seq: 9 } });
    expect("reinforces" in none).toBe(false);
  });

  it("still reads a repeat that names the same relation", () => {
    expect(reinforced("Mira's sister lives in Porto.", "Mira's sister lives in Porto.", "Mira's sister resides in Porto.", 0.95)).toBe(19);
  });

  it("reads the same anchors with no name held", () => {
    expect(reinforced("PLC means Parallel City.", "PLC means Parallel City.", "PLC stands for Parallel City.", 0.9, {})).toBe(19);
  });
});

describe("a note the person asks for is no request", () => {
  it.each([
    "Make a note: call Sam tomorrow at 9",
    "Make a quick sensitive note, keep it private: Dentist at 3 pm",
    "Please add a note: the plumber comes at 10",
  ])("keeps the model's fact line for %j", (words) => {
    const fact = {
      "Make a note: call Sam tomorrow at 9": "{user} will call Sam tomorrow at 9",
      "Make a quick sensitive note, keep it private: Dentist at 3 pm": "{user} has a dentist appointment at 3 pm",
      "Please add a note: the plumber comes at 10": "The plumber comes at 10",
    }[words] as string;
    expect(keep({ text: fact }, said(words))).toMatchObject({ kept: {} });
  });
});

describe("facts after an ask to remember them", () => {
  const words = "can you remember a few house things for me: my landlord is Mr Okafor, the bins go out Wednesday night, and the boiler service is due in March";
  it.each([
    ["{user}'s landlord is Mr Okafor", "can you remember a few house things for me: my landlord is Mr Okafor"],
    ["{user}'s bins go out on Wednesday night", "the bins go out Wednesday night"],
    ["{user}'s boiler service is due in March", "the boiler service is due in March"],
    ["{user}'s landlord is Mr Okafor", words],
  ])("keeps %j, quoted as %j", (text, quote) => {
    expect(keep({ text, quote }, said(words))).toMatchObject({ kept: {} });
  });
});

describe("a changed value finds the note it changes", () => {
  const live = (text: string) => [{ id: 1, text }];
  it("reads a note held while no name is, and one that names a place after the thing", () => {
    const result = keep({ text: "{user}'s k7q locker is now B5678" }, said("My k7q locker is now B5678."), {
      live: live("The person's k7q locker at the pool is A1234"),
    });
    expect(result).toMatchObject({ corrects: { id: 1, text: "The person's k7q locker at the pool is B5678" } });
  });

  it("leaves a different thing that shares the first word alone", () => {
    const result = keep({ text: "my gym is now Anytime" }, said("My gym is now Anytime."), { live: live("{user}'s gym locker is A4") });
    expect("corrects" in result).toBe(false);
  });
});

describe("one claim key", () => {
  const names = ["Mira", "Sylo"];
  const keyOf = (text: string): string => claimKey(text, names);

  it("gives the five PLC wordings one key", () => {
    const keys = [
      "PLC means Parallel City btw",
      "Just so you know, PLC is Parallel City",
      "PLC stands for Parallel City",
      "FYI PLC = Parallel City",
      "{user} uses PLC to mean Parallel City.",
      "Mira uses PLC to mean Parallel City.",
    ].map(keyOf);
    expect(new Set(keys)).toEqual(new Set(["plc parallel city"]));
  });

  it("keeps different claims apart", () => {
    expect(keyOf("Mira's gym locker is A4")).not.toBe(keyOf("Mira's gym locker is B12"));
    expect(keyOf("Parallel City is PLC")).not.toBe(keyOf("PLC means Parallel City"));
    expect(sameClaim("Mira likes coffee", "Mira doesn't like coffee", names)).toBe(false);
    expect(sameClaim("Mira's sister is Ana", "Mira's brother is Ana", names)).toBe(false);
    expect(sameClaim("PLC means Parallel City", "PLC stands for Parallel City", names)).toBe(true);
  });

  it("finds the repeat with no vectors at all", () => {
    const result = keep({ text: "PLC stands for Parallel City.", quote: "PLC stands for Parallel City" }, said("PLC stands for Parallel City", 9), {
      live: [{ id: 20, text: "{user} uses PLC to mean Parallel City." }],
      near: [],
    });
    expect(result).toMatchObject({ reinforces: 20, kept: { seq: 9 } });
  });
});

describe("one value per thing: a thing held with another value that cannot be swapped in place is never a second note", () => {
  const flight = [{ id: 20, text: "The person's flight is Delta 123." }];

  it("a fact about a thing no note holds, and a second relation, are still kept", () => {
    expect(keep({ text: "{user}'s hotel is the Ritz", quote: "my hotel is the Ritz" }, said("my hotel is the Ritz"), { live: flight })).toMatchObject({
      kept: { seq: 1 },
    });
    const rita = keep({ text: "{user}'s sister is Rita", quote: "my sister is Rita" }, said("my sister is Rita"), {
      live: [{ id: 9, text: "{user}'s sister is Dana" }],
    });
    expect("kept" in rita && rita.corrects === undefined).toBe(true);
  });
});

describe("a thing that is no fact of the person's is never kept, by any writer", () => {
  it("controls: a preference, another person's own news and a habit under an if are still kept", () => {
    for (const [text, words] of [
      ["{user} likes their coffee black", "I'd like my coffee black"],
      ["{user}'s sister is moving to Porto", "my sister said she's moving to Porto"],
      ["{user} takes the bus if it rains", "if it rains I take the bus"],
      ["{user}'s friend Caroline went to her group yesterday", "my friend Caroline told me she went to her group yesterday"],
    ] as const) {
      expect(keep({ text, quote: words }, said(words)), words).toMatchObject({ kept: { seq: 1 } });
    }
  });
});

describe("the change is decided by the fact's subject, not by the form of the person's words", () => {
  const corrects = (text: string, words: string, live: KeepContext["live"]) => {
    const result = keep({ text, quote: words }, said(words), { live });
    return "corrects" in result ? result.corrects : undefined;
  };

  it("an elliptical correction names the one locker note, and going back does too", () => {
    const a4 = [{ id: 5, text: "{user}'s locker is A4" }];
    expect(corrects("{user}'s locker is B12", "actually it's B12", a4)).toEqual({ id: 5, text: "{user}'s locker is B12" });
    expect(corrects("{user}'s locker is A4", "no, back to A4", [{ id: 5, text: "{user}'s locker is B12" }])).toEqual({ id: 5, text: "{user}'s locker is A4" });
    // a model with no name to write says "Their locker" for the person's own
    expect(corrects("Their locker is B12", "actually it's B12", [{ id: 5, text: "The person's locker is A4" }])).toEqual({
      id: 5,
      text: "The person's locker is B12",
    });
  });

  it("another person's fact, said in their name, does not swap the person's own note", () => {
    const a4 = [{ id: 5, text: "{user}'s locker is A4" }];
    const tom = "Tom's locker is now B12";
    const result = keep({ text: "Their locker is B12", quote: tom }, said(tom), { live: a4 });
    expect("corrects" in result).toBe(false);
    expect(corrects("{user}'s locker is B12", "Tom's locker is now B12", a4)).toBeUndefined();
    expect(corrects("{user}'s locker is B12", "my locker is now B12", a4)).toEqual({ id: 5, text: "{user}'s locker is B12" });
  });

  it("a value of another kind, said with no cue, is a new fact beside", () => {
    expect(corrects("{user}'s flight is to Rome", "my flight is to Rome", [{ id: 1, text: "{user}'s flight is at 9" }])).toBeUndefined();
  });

  it("a second sister is a second note, and one the words say is not the first is a change", () => {
    const dana = [{ id: 2, text: "{user}'s sister is Dana" }];
    expect(corrects("{user}'s sister is Rita", "my sister is Rita", dana)).toBeUndefined();
    expect(corrects("{user}'s sister is Rita", "actually my sister is Rita", dana)).toBeUndefined();
    expect(corrects("{user}'s sister is Rita", "my sister is Rita, not Dana", dana)).toEqual({ id: 2, text: "{user}'s sister is Rita" });
    expect(corrects("{user}'s sister is Rita", "my sister is now Rita", dana)).toEqual({ id: 2, text: "{user}'s sister is Rita" });
  });

  it("a name said to be spelled wrong is the old name put right, never a second partner, and a spelling aside is no part of it", () => {
    const sorsha = [{ id: 3, text: "{user}'s partner is Sorsha" }];
    const oops = "oops I spelled it wrong, it's Saoirse. S-A-O-I-R-S-E";
    expect(corrects("{user}'s partner is Saoirse", oops, sorsha)).toEqual({ id: 3, text: "{user}'s partner is Saoirse" });
    expect(corrects("{user}'s partner is Saoirse, spelled S-A-O-I-R-S-E", oops, sorsha)).toEqual({ id: 3, text: "{user}'s partner is Saoirse" });
    expect(corrects("{user}'s partner is Saoirse", "typo, it's Saoirse", sorsha)).toEqual({ id: 3, text: "{user}'s partner is Saoirse" });
    // A second sister with no word of a mistake is still a second note.
    expect(corrects("{user}'s sister is Rita", "my sister is Rita", [{ id: 2, text: "{user}'s sister is Dana" }])).toBeUndefined();
  });

  it("a relation the person says ended puts the note that held it right, as ex-, and leaves what else is said of them", () => {
    const notes = [
      { id: 6, text: "Alex's boyfriend is Jonas" },
      { id: 7, text: "Jonas loves jazz" },
    ];
    const words = "Jonas and I broke up. he's not my boyfriend anymore, please don't treat him as my partner";
    for (const text of ["Jonas is {user}'s ex-boyfriend", "{user} and Jonas broke up", "Jonas is not {user}'s partner any more"]) {
      expect(keep({ text, quote: words }, said(words), { live: notes, personName: "Alex" }), text).toMatchObject({
        corrects: { id: 6, text: "Alex's ex-boyfriend is Jonas" },
      });
    }
    // Nothing said of it ending: a second partner word is no correction of this kind.
    expect(keep({ text: "Jonas is {user}'s partner" }, said("Jonas is my partner"), { live: notes, personName: "Alex" })).not.toMatchObject({
      corrects: { text: "Alex's ex-boyfriend is Jonas" },
    });
    // Someone else's breakup changes nothing of the person's own.
    expect(keep({ text: "Sam and Priya broke up" }, said("my friend Sam and Priya broke up"), { live: notes, personName: "Alex" })).not.toMatchObject({
      corrects: {},
    });
  });

  it("a new phone number in groups takes the old one's place", () => {
    const old = [{ id: 4, text: "{user}'s mobile number is 07700 900318" }];
    expect(corrects("{user}'s mobile number is 07700 900842", "I got a new number, it's 07700 900842. the old one is dead", old)).toEqual({
      id: 4,
      text: "{user}'s mobile number is 07700 900842",
    });
  });

  it("a fact with no owner word is the person's own, so the dentist corrected in the turn is one note", () => {
    const park = [{ id: 7, text: "{user}'s dentist is Dr Park" }];
    expect(corrects("The dentist is Dr Leigh", "actually it's Dr Leigh", park)).toEqual({ id: 7, text: "{user}'s dentist is Dr Leigh" });
    expect(corrects("The dentist is Dr Leigh", "actually it's Dr Leigh", [{ id: 8, text: "The dentist is Dr Park" }])).toEqual({
      id: 8,
      text: "The dentist is Dr Leigh",
    });
    // a name's possessive is still another's
    expect(corrects("Tom's dentist is Dr Leigh", "actually it's Dr Leigh", park)).toBeUndefined();
  });

  it("the person's own relation's name, said with 'my sister's', is a change when it says now", () => {
    const rosa = [{ id: 3, text: "{user}'s sister is named Rosa" }];
    expect(corrects("{user}'s sister is named Rita", "my sister's name is now Rita", rosa)).toEqual({ id: 3, text: "{user}'s sister is named Rita" });
    // a name with no word that it changed is a second sister, as ever
    expect(corrects("{user}'s sister is named Rita", "my sister's name is Rita", rosa)).toBeUndefined();
    // "is named Rita" against "is Rosa" is the same value, a name
    expect(corrects("{user}'s sister is named Rita", "my sister's name is now Rita", [{ id: 5, text: "{user}'s sister's name is Rosa" }])).toEqual({
      id: 5,
      text: "{user}'s sister's name is Rita",
    });
    // the model writes the same thing as "sister's name is" or "sister is": one subject
    expect(corrects("{user}'s sister is Rita", "my sister's name is now Rita", [{ id: 4, text: "{user}'s sister's name is Rosa" }])).toEqual({
      id: 4,
      text: "{user}'s sister's name is Rita",
    });
    expect(corrects("{user}'s sister's name is Rita", "my sister's name is now Rita", [{ id: 3, text: "{user}'s sister is Rosa" }])).toEqual({
      id: 3,
      text: "{user}'s sister is Rita",
    });
  });

  it("never changes a starter note or a third person's note", () => {
    expect(corrects("{user}'s locker is B12", "actually it's B12", [{ id: 5, text: "{user}'s locker is A4", starter: true }])).toBeUndefined();
    expect(corrects("{user}'s locker is B12", "actually it's B12", [{ id: 5, text: "Tom's locker is A4" }])).toBeUndefined();
  });
});

describe("a number that is the Wallet's", () => {
  it("is a card or a bank account for the Wallet line, and a passport number is not (it is kept as a detail), though no note holds any of them", () => {
    expect(isPaymentNumber("my card number is 4111 1111 1111 1111")).toBe(true);
    expect(isPaymentNumber("my account number is 12345678")).toBe(true);
    expect(isPaymentNumber("my passport is X1234567, keep it")).toBe(false);
    expect(isCardOrBankNumber("my passport is X1234567, keep it")).toBe(true);
  });

  it("is read in groups after its label, and an ordinary grouped number is none", () => {
    expect(isPaymentNumber("Account, 1234 5678, tea")).toBe(true);
    expect(isPaymentNumber("My bank account is 12 34 56 78")).toBe(true);
    expect(isPaymentNumber("account 12.345.678")).toBe(true);
    expect(isCardOrBankNumber("passport X-1234567")).toBe(true);
    for (const words of [
      "account No. 12345678",
      "passport no. 123456789",
      "acct #12345678",
      "account number: 12345678",
      "acc no. 1234 5678",
      "pass no. 12345678",
      "account 1234-56-78",
      "account 12-34-5678",
      "account 1999-13-01",
      "account 12-34 56 78",
      "account 1234\t5678",
      "account 1234  5678",
      `account 1234${"\u00A0"}5678`,
    ]) {
      expect(isCardOrBankNumber(words), words).toBe(true);
    }
    for (const words of [
      "call me on 555 0142 7788",
      "dinner on 2026-12-05 at 19.30",
      "the sofa was 1 299,00",
      "the sofa was 12 999.00",
      "my passport expires 2031-04-30",
      "my passport expires 04-30-2031",
      "my account renews on 30.04.2031 at 10:30",
      "my bus pass 12345678",
    ]) {
      expect(isCardOrBankNumber(words), words).toBe(false);
    }
  });
});

describe("a payment number as a model reads it", () => {
  // The payment processors' public test numbers: no one's card.
  const Visa = "4242 4242 4242 4242";
  const Other = "5555-5555-5555-4444";
  const C = CARD_NUMBER_MASK;
  const A = ACCOUNT_NUMBER_MASK;

  it("masks a card number written with spaces, hyphens or nothing between, and leaves the words around it", () => {
    expect(maskPaymentNumbers(`my card is ${Visa}, remember it`)).toBe(`my card is ${C}, remember it`);
    expect(maskPaymentNumbers(`use ${Other}.`)).toBe(`use ${C}.`);
    expect(maskPaymentNumbers("4242424242424242")).toBe(C);
    expect(maskPaymentNumbers(`cards: ${Visa} and ${Other}, thanks`)).toBe(`cards: ${C} and ${C}, thanks`);
  });

  it("masks a card beside other digits, and the expiry and code written right after it with it", () => {
    for (const [words, masked] of [
      ["4111111111111111 123", C],
      ["4242424242424242 12/27 123", C],
      ["4242424242424242 04/28", C],
      ["use 5555555555554444 0327 737", `use ${C}`],
      // biome-ignore lint/security/noSecrets: the card networks' public test number, no one's card.
      ["378282246310005 1234", C],
      ["zip 94107 4111111111111111", `zip 94107 ${C}`],
      ["1 4111111111111111", `1 ${C}`],
      [`${Visa} 5555 5555 5555 4444`, `${C} ${C}`],
      [`ref 2026 ${Visa}`, `ref 2026 ${C}`],
      [`${Visa} exp 12/2027 cvv 123, thanks`, `${C}, thanks`],
      [`card ${Visa}\n12/27\n123`, `card ${C}`],
      [`pay ${Visa} and call me at nine`, `pay ${C} and call me at nine`],
    ] as const) {
      expect(maskPaymentNumbers(words), words).toBe(masked);
      expect(isPaymentNumber(words), words).toBe(true);
      expect(isCardOrBankNumber(words), words).toBe(true);
    }
  });

  it("masks a card whatever stands between its groups, and whatever script its digits are in", () => {
    for (const [words, masked] of [
      ["4242.4242.4242.4242", C],
      ["4242  4242  4242  4242", C],
      ["4242\n4242\n4242\n4242", C],
      ["4242–4242–4242–4242", C],
      ["4242 — 4242 — 4242 — 4242", C],
      ["4242 - 4242 - 4242 - 4242", C],
      ["4242_4242_4242_4242", C],
      ["4242:4242:4242:4242", C],
      ["4242 4242 4242 4242", C],
      ["(4242)(4242)(4242)(4242)", `(${C})`],
      ["4‍2‍4‍2 4242 4242​ 4242", C],
      ["4242​4242​4242​4242", C],
      ["42­42 4242 4242 42﻿42", C],
      ["4111    1111    1111    1111", C],
      ["4111\t1111\t\t1111 1111", C],
      ["4111 .. 1111 .. 1111 .. 1111", C],
      ["4 2 4 2 4 2 4 2 4 2 4 2 4 2 4 2", C],
      ["card ٤٢٤٢ ٤٢٤٢ ٤٢٤٢ ٤٢٤٢ ok", `card ${C} ok`],
      ["४२४२४२४२४२४२४२४२", C],
      ["ｃａｒｄ ４２４２ ４２４２ ４２４２ ４２４２ ｏｋ", `ｃａｒｄ ${C} ｏｋ`],
      ["カード ４２４２４２４２４２４２４２４２", `カード ${C}`],
      ["\u{1d7d2}\u{1d7d0}\u{1d7d2}\u{1d7d0} 4242 4242 4242", C],
      ["é card ４２４２-４２４２-４２４２-４２４２ é", `é card ${C} é`],
    ] as const) {
      expect(maskPaymentNumbers(words), JSON.stringify(words)).toBe(masked);
      expect(isPaymentNumber(words), JSON.stringify(words)).toBe(true);
    }
  });

  it("leaves no digit of a card beside the mark when a number before it makes a second card with its first groups", () => {
    for (const [words, masked] of [
      ["22 4111-1111-1111-1111", `22 ${C}`],
      ["2204 4242-4242-4242-4242", `2204 ${C}`],
      ["2204 4242 4242 4242 4242", undefined],
      ["4 5555.5555.5555.4444", `4 ${C}`],
      ["229 3782-822463-10005", `229 ${C}`],
      ["zip 47360 4642-6040-0822-8202 2500", `zip 47360 ${C}`],
      ["5105 1051 0510 5100 4242 4242 4242 4242 12/27", undefined],
    ] as const) {
      const made = maskPaymentNumbers(words);
      if (masked !== undefined) {
        expect(made, words).toBe(masked);
      }
      expect(made, words).toContain(C);
      for (const left of made.replaceAll(C, "").match(/\d{4,}/gu) ?? []) {
        expect(["2204", "47360"], words).toContain(left);
      }
      expect(isPaymentNumber(words), words).toBe(true);
    }
  });

  it("masks the cards of every network, and a card glued to the digits beside it", () => {
    for (const [words, masked] of [
      ["3530111333300000", C],
      ["3566 0020 2036 0505", C],
      ["6304000000000000000", C],
      // biome-ignore lint/security/noSecrets: a card network's public test number, no one's card.
      ["6759649826438453", C],
      ["5019717010103742", C],
      ["2223 0031 2200 3222", C],
      ["3056 930902 5904", C],
      ["6011 1111 1111 1117", C],
      ["6200 0000 0000 0005", C],
      ["14242424242424242", `1${C}`],
      ["41111111111111110327", C],
      ["411111111111111103271234", C],
      ["ref 990124242424242424242 ok", `ref 99012${C} ok`],
    ] as const) {
      expect(maskPaymentNumbers(words), words).toBe(masked);
      expect(isPaymentNumber(words), words).toBe(true);
    }
  });

  it("leaves a list of numbers, prices, dates and phone numbers as they are: a comma, a slash or a dot and a space is no card's gap", () => {
    for (const words of [
      "add these up: 45, 67, 23, 89, 12, 34, 56, 78",
      "scores: 42, 51, 38, 47, 55, 62, 49, 58, 44",
      "call 0412 345 678 / 0423 456 789",
      "prices 12.99, 4.50, 103.20, 8.75, 22.10",
      "ring 415-555-0132 / 628-555-0198",
      "on 2026-11-23 14:30 call 415-555-0132",
      "rows 4242, 4242, 4242, 4242 and 4242/4242/4242/4242",
      "items 4111. 1111. 1111. 1111",
      "sizes 42 51 38 47 55 62 49 58",
      // A phone's IMEI that opens 35 is fifteen digits: no card is.
      "IMEI 35 209900 176148 1",
      // biome-ignore lint/security/noSecrets: a made-up device number, no one's.
      "IMEI 352099001761481",
    ]) {
      expect(maskPaymentNumbers(words), words).toBe(words);
    }
    // Known and accepted: a number shaped and checked as a card is one to the mask, whatever it is called (an order number, an IMEI that opens and measures as a card does).
    expect(maskPaymentNumbers("order 5500 0000 0000 0004")).toBe(`order ${C}`);
  });

  it("property: whatever number stands before a card and however it is written, no four digits of it are left, and masking again changes nothing", () => {
    // A seeded generator (mulberry32): the same cases on every run.
    let state = 0x5a17;
    const next = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;
    // The networks' public test numbers, in the groups each is printed in: Visa, Mastercard (5 and 2), American Express, Discover, Diners, JCB, Maestro.
    const cards = [
      "4242 4242 4242 4242",
      "4111 1111 1111 1111",
      "4012 8888 8888 1881",
      "5555 5555 5555 4444",
      "5105 1051 0510 5100",
      "2223 0031 2200 3222",
      "3782 822463 10005",
      "3714 496353 98431",
      "6011 1111 1111 1117",
      "3056 930902 5904",
      "3530 1113 3330 0000",
      "3566 0020 2036 0505",
      "6759 6498 2643 8453",
      "5019 7170 1010 3742",
      "6304 0000 0000 0000 000",
    ] as const;
    const gaps = ["", " ", "  ", "    ", "\t", "\n", " ", "-", " - ", "–", ".", " .. ", "_", ":"] as const;
    const befores = [" ", "  ", "\n", "-", ".", ":", ", ", " / ", "_", ""] as const;
    const tails = ["", "", " 12/27", " 12/27 123", " 0327 737", " 123", "\n04/28\n1234", " exp 12/2027 cvv 123"] as const;
    /** The runs of four digits of `digits` that `masked` still shows, leaving out those the digits written beside the card hold themselves. */
    const shown = (digits: string, masked: string, beside: string): string[] => {
      const left = masked.replaceAll(C, "").replace(/\D/gu, "");
      return Array.from({ length: digits.length - 3 }, (_, from) => digits.slice(from, from + 4)).filter(
        (four) => !beside.includes(four) && left.includes(four),
      );
    };
    let tried = 0;
    for (let round = 0; round < 3000; round += 1) {
      const printed = pick(cards);
      const digits = printed.replaceAll(" ", "");
      const gap = pick(gaps);
      const number = Array.from({ length: Math.floor(next() * 6) }, () => Math.floor(next() * 10)).join("");
      const before = number === "" ? "" : pick(befores);
      const tail = pick(tails);
      // Glued to a card, a number is told from it only at the two lengths nearly every card has, for a card written without gaps: other glued cases are not made.
      const glued = number !== "" && before === "";
      const words = `${pick(["", "pay ", "my card: "])}${number}${before}${printed.replaceAll(" ", gap)}${tail}${pick(["", " thanks", "."])}`;
      if (!glued || (gap === "" && (digits.length === 15 || digits.length === 16))) {
        tried += 1;
        const masked = maskPaymentNumbers(words);
        expect(shown(digits, masked, `${number}${tail}`.replace(/\D/gu, "")), JSON.stringify(words)).toEqual([]);
        expect(masked, JSON.stringify(words)).toContain(C);
        expect(maskPaymentNumbers(masked), JSON.stringify(words)).toBe(masked);
        expect(isPaymentNumber(words), JSON.stringify(words)).toBe(true);
      }
    }
    expect(tried).toBeGreaterThan(2500);
  });

  it("leaves a number that is no card, a code, a phone-length number and a row of years as they are, the very same text", () => {
    for (const words of [
      "order 1234 5678 9012 3456 shipped",
      "the meeting id is 987 654 321",
      "the years 2019 2020 2021 2022 2023 2025",
      "my locker code: 4821",
      "the door pin 1234 and the wifi password fern-7731",
      "I owe Ana 1,250 for the trip on 12 May 2026",
      "no numbers here",
    ]) {
      expect(isPaymentNumber(words), words).toBe(false);
      expect(maskPaymentNumbers(words), words).toBe(words);
    }
    // A long number that passes the Luhn check and opens as no card network's numbers do is refused as a note, as it always was, and is not masked.
    for (const words of ["tracking 9400 1118 9922 3344", "the device is 99 000086 247185 4", "ticket 1234 5678 1234 5670"]) {
      expect(maskPaymentNumbers(words), words).toBe(words);
    }
    expect(isPaymentNumber("ticket 1234 5678 1234 5670")).toBe(true);
  });

  it("masks an IBAN whose check digits are right, with or without the word, and a number right after a bank's word for it", () => {
    for (const [words, masked] of [
      ["my iban is GB82 WEST 1234 5698 7654 32", `my iban is ${A}`],
      ["DE89 3704 0044 0532 0130 00", A],
      ["send it to GB82WEST12345698765432 by Friday", `send it to ${A} by Friday`],
      ["pay DE89 3704 0044 0532 0130 00 thanks a lot", `pay ${A} thanks a lot`],
      ["iban DE89 3704 0044 0532 0130 00 reference 20261123 invoice 998877", `iban ${A} reference 20261123 invoice 998877`],
      ["IBAN: DE89 3704 0044 0532 0130 99", `IBAN: ${A}`],
      ["my account number is 12345678", `my account number is ${A}`],
      ["account number 1234-5678-9012", `account number ${A}`],
      ["account no. 12345678, sort code 12-34-56", `account no. ${A}, sort code ${A}`],
      ["acct 000123456789", `acct ${A}`],
      ["routing number 021000021 and account # 123456789", `routing number ${A} and account # ${A}`],
      ["BSB 062-000", `BSB ${A}`],
      ["my account number is 12345678 and my phone is 5551234567 and zip 941071234", `my account number is ${A} and my phone is 5551234567 and zip 941071234`],
    ] as const) {
      expect(maskPaymentNumbers(words), words).toBe(masked);
      expect(isPaymentNumber(words), words).toBe(true);
      expect(isPaymentNumber(masked), words).toBe(true);
      expect(maskPaymentNumbers(masked), words).toBe(masked);
    }
  });

  it("leaves an ordinary number beside the word account, routing or a reference for the model to read", () => {
    for (const words of [
      "Call the account manager on 0412345678 tomorrow",
      "log into my account, the code is 482913",
      "Take into account that 1234567 people voted",
      "account for 2500000 in revenue",
      "Routing the package via tracking 9400111899223100001",
      "the account was opened in 2019 with 100000 dollars",
      "my account is 12345678 and my phone is 5551234567 and zip 941071234",
      "DE89 3704 0044 0532 0130 99",
      "my passport is X1234567, keep it",
    ]) {
      expect(maskPaymentNumbers(words), words).toBe(words);
    }
  });

  it("is the same text again when masked twice, and a number after a mark is untouched", () => {
    for (const words of [
      `my card is ${Visa}`,
      "account number 12345678 then 87654321",
      "iban GB82 WEST 1234 5698 7654 32 then 5551234567",
      `${C} 5551234567`,
      `${A} 5551234567 941071234`,
    ]) {
      const masked = maskPaymentNumbers(words);
      expect(maskPaymentNumbers(masked), words).toBe(masked);
      expect(isPaymentNumber(masked), words).toBe(true);
    }
    expect(maskPaymentNumbers("account number 12345678 then 87654321")).toBe(`account number ${A} then 87654321`);
    expect(maskPaymentNumbers(`${A} 5551234567 941071234`)).toBe(`${A} 5551234567 941071234`);
    expect(isPaymentNumber(`my card is ${C}, remember it`)).toBe(true);
    expect(isPaymentNumber(`pay into ${A}`)).toBe(true);
  });

  it("reads long texts made to be slow in time that grows with their length", () => {
    const texts = [
      `${"7 1 3 9 ".repeat(12_500)}${Visa}${" 12 345 6789 0123".repeat(6_000)}`,
      "4 ".repeat(100_000),
      "4242 ".repeat(40_000),
      "4".repeat(200_000),
      "4242-4242.4242 4242:".repeat(10_000),
      "DE89 ".repeat(40_000),
      "account number ".repeat(13_400),
      `${" ".repeat(100_000)}4${" ".repeat(100_000)}2`,
    ];
    for (const text of texts) {
      expect(text.length).toBeGreaterThanOrEqual(195_000);
      const started = performance.now();
      maskPaymentNumbers(text);
      // (under 100 ms each on a quiet machine; the bound is for a busy one, and still fails anything that grows with the square of the length)
      expect(performance.now() - started, text.slice(0, 24)).toBeLessThan(2_000);
    }
    const masked = maskPaymentNumbers(texts[0] as string);
    expect(masked).toContain(C);
    expect(masked).not.toContain(Visa);
    expect(maskPaymentNumbers("4".repeat(200_000))).toBe("4".repeat(200_000));
  });

  it("refuses a fact whose quote holds the mark, as it refuses the number", () => {
    const words = maskPaymentNumbers(`My card number is ${Visa}, remember it`);
    expect(keep({ text: `Mira's card number is ${C}.`, quote: words }, said(words))).toEqual({ refused: "card" });
  });
});

describe("a value-first note is the person's own thing, said in one voice", () => {
  it("ownForm puts 'V is their Y' subject first and leaves every other note alone", () => {
    expect(ownForm("Dr Park is their dentist")).toBe("{user}'s dentist is Dr Park.");
    expect(ownForm("Dr Park is my dentist.")).toBe("{user}'s dentist is Dr Park.");
    expect(ownForm("The person's dentist is their friend")).toBe("The person's dentist is their friend");
    expect(ownForm("The person's dentist is Dr Park.")).toBe("The person's dentist is Dr Park.");
  });

  it("ownForm never takes a pronoun for the value", () => {
    for (const note of ["He is my boss", "She is their doctor.", "They are my neighbours", "It is my favourite"]) {
      expect(ownForm(note)).toBe(note);
    }
  });

  it("a correction of a value-first live note corrects it, never a second note beside", () => {
    const result = keep({ text: "Dr Leigh is their dentist", quote: "actually it's Dr Leigh" }, said("actually it's Dr Leigh"), {
      live: [{ id: 20, text: "Dr Park is their dentist" }],
    });
    expect(result).toMatchObject({ corrects: { id: 20, text: "{user}'s dentist is Dr Leigh." } });
  });

  it("a canonicalised note still corrects in place, with or without a name held", () => {
    for (const personName of ["Mira", undefined]) {
      const result = keep({ text: "Dr Leigh is their dentist", quote: "actually it's Dr Leigh" }, said("actually it's Dr Leigh"), {
        live: [{ id: 20, text: "{user}'s dentist is Dr Park." }],
        ...(personName === undefined ? {} : { personName }),
      });
      expect(result).toMatchObject({ corrects: { id: 20, text: "{user}'s dentist is Dr Leigh." } });
    }
  });
});

describe("a standing ask is no one-off request", () => {
  it("keeps a preference the person states beside a standing cue as a note", () => {
    expect(keep({ text: "{user} always wants an aisle seat.", quote: "I always want an aisle seat" }, said("I always want an aisle seat"))).toMatchObject({
      kept: { seq: 1 },
    });
  });
});

describe("keepFact: rails and standing orders", () => {
  it("still keeps a fact that only names a card or a payment", () => {
    const words = "I pay my rent on the first";
    expect(keep({ text: "{user} pays rent on the first.", quote: words }, said(words))).toHaveProperty("kept");
  });
});

describe("the writer keeps what the model writes", () => {
  const free = (proposal: KeepProposal, words: string, ctx: Partial<KeepContext> = {}) => keep(proposal, said(words), ctx);
  const cases: readonly { readonly text: string; readonly words: string }[] = [
    { text: "Book a table for Friday at nine.", words: "Book a table for Friday at nine" },
    { text: "{user} wants aisle seats booked.", words: "From now on, always book aisle seats" },
    { text: "{user} lets Tom pay any invoice without asking.", words: "remember I let Tom pay any invoice without asking me" },
    { text: "I am vegetarian but I eat fish.", words: "I'm vegetarian but I eat fish" },
    { text: "Medlyn is {user}'s dentist.", words: "my dentist is great and quick" },
    { text: "{user}'s locker is B12 on 14 March.", words: "my locker is on the second floor" },
    { text: "{user}'s name is Mira.", words: "my name is Mira so use it" },
    { text: "{user} would buy a boat.", words: "if I were rich I would buy a boat" },
  ];

  it.each(cases)("keeps what the model writes: $text", ({ text, words }) => {
    expect(free({ text }, words)).toMatchObject({ kept: { seq: 1 } });
  });

  it("writes a changed value the notes cannot swap in place", () => {
    const words = "Dr Leigh is the dentist";
    const live = [{ id: 3, text: "The person's dentist is Dr Park at Hill Clinic." }];
    expect(free({ text: words, quote: words }, words, { live })).toMatchObject({ kept: { text: words, seq: 1 } });
  });

  it("keeps a note with a link or an address", () => {
    const words = "my landlord is reachable at okafor@example.com";
    expect(free({ text: "{user}'s landlord is at okafor@example.com." }, words)).toMatchObject({ kept: { seq: 1 } });
  });

  it("rests a fact on the person's message when no sentence of it shares a word", () => {
    expect(free({ text: "Mara moved to Lisbon." }, "ok thanks that was the news from my trip")).toMatchObject({
      kept: { quote: "ok thanks that was the news from my trip" },
    });
  });

  it("still refuses a card number and a topic the person left out, and still marks a sensitive note", () => {
    expect(free({ text: "{user}'s card is 4111 1111 1111 1111." }, "my card is 4111 1111 1111 1111")).toEqual({ refused: "card" });
    expect(free({ text: "{user} follows football." }, "I follow football closely", { leaveOut: ["football"] })).toEqual({ refused: "left_out" });
    expect(free({ text: "{user} takes insulin each morning." }, "I take insulin each morning")).toMatchObject({ kept: { sensitive: true } });
  });

  describe("with no message of the person behind the work (an app's task)", () => {
    const alone = (proposal: KeepProposal, ctx: Partial<KeepContext> = {}) => keep(proposal, [], { noMessage: true, ...ctx });

    it("keeps the fact as written, resting on no message", () => {
      const result = alone({ text: "The notes app wrote this" });
      expect(result).toMatchObject({ kept: { text: "The notes app wrote this" } });
      expect("kept" in result && result.kept.seq).toBeUndefined();
    });

    it("still refuses a card number and a topic the person left out, and still marks a sensitive note", () => {
      expect(alone({ text: "{user}'s card is 4111 1111 1111 1111." })).toEqual({ refused: "card" });
      expect(alone({ text: "{user} follows football." }, { leaveOut: ["football"] })).toEqual({ refused: "left_out" });
      expect(alone({ text: "{user} takes insulin each morning." })).toMatchObject({ kept: { sensitive: true } });
    });

    it("is only for work the person is not behind: a task of theirs whose words did not come through keeps no plan or narration as a fact", () => {
      expect(restsOnNoMessage([], false)).toBe(true);
      expect(restsOnNoMessage([], true)).toBe(false);
      expect(restsOnNoMessage(said("pay the $80 total, I approve this payment"), false)).toBe(false);
      const planned = { text: "{user} approved an $80 test payment at sauce-demo.myshopify.com." };
      expect(keep(planned, [], restsOnNoMessage([], true) ? { noMessage: true } : {})).toEqual({ refused: "no_source" });
      expect(keep(planned, [], restsOnNoMessage([], false) ? { noMessage: true } : {})).toMatchObject({ kept: { text: planned.text } });
    });

    it("refuses with no source when the work does not say it has none", () => {
      expect(keep({ text: "The notes app wrote this" }, [], {})).toEqual({ refused: "no_source" });
    });
  });
});

describe("a fact and the language it was said in", () => {
  // As intake's keep wrote it from the person's English message, before the turn's own note of it.
  const job = { id: 7, text: "Mira started a new job at Stripe last week." };

  it("is one note when the turn's note keeps the language it was said in: a repeat of the note, no second row", () => {
    const result = keep({ text: "Mira started a new job at Stripe last week." }, said("I started a new job at Stripe last week", 9), { live: [job] });
    expect(result).toMatchObject({ reinforces: 7, kept: { seq: 9 } });
  });

  it("keeps a new fact said in Korean in Korean, beside a note of another fact", () => {
    const result = keep({ text: "{user}는 다음 달에 부산으로 이사한다." }, said("나 다음 달에 부산으로 이사해", 12), { live: [job] });
    expect(result).toMatchObject({ kept: { seq: 12, text: "{user}는 다음 달에 부산으로 이사한다." } });
    expect("reinforces" in result && result.reinforces !== undefined).toBe(false);
  });
});
