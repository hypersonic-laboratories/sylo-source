import { describe, expect, it } from "vitest";
import {
  asksDraftOnly,
  asksOfMedicine,
  CARE_LINE,
  DRAFT_ALONE,
  deniesMemory,
  deniesSend,
  IdStream,
  mustSayMissing,
  withoutMemoryDenial,
  withoutRunIds,
} from "./reply-facts.ts";

describe("deniesSend", () => {
  it("fires on a retraction of a send", () => {
    for (const text of [
      "It hasn't gone through yet.",
      "That didn't go through.",
      "The message is not gone through.",
      "It's still in flight.",
      "It was not sent.",
      "I couldn't send it.",
      "It didn't land.",
      "Rewinding, that is wrong.",
      "Let me take that back.",
    ]) {
      expect(deniesSend(text), text).toBe(true);
    }
  });

  it("does not fire on a plain pass-on, a turned-round phrase or a quoted one", () => {
    expect(deniesSend("Passed on to the billing session on Bison.")).toBe(false);
    expect(deniesSend("Nothing hasn't gone through, it all went.")).toBe(false);
    expect(deniesSend('You wrote "it did not go through" earlier, and it did.')).toBe(false);
  });
});

describe("run ids", () => {
  it("are taken out of whole text and of any piecing of a stream, with the space after", () => {
    const text = "Run r0123456789abcdef started and 0a1b2c3d-0000-4000-8000-000000000001 too, see a3 and c1.";
    expect(withoutRunIds(text)).toBe("Run started and too, see a3 and c1.");
    for (const size of [1, 2, 3, 7, 11, 100]) {
      const stream = new IdStream();
      let out = "";
      for (let at = 0; at < text.length; at += size) {
        out += stream.push(text.slice(at, at + size));
      }
      expect(out + stream.flush(), `pieces of ${size}`).toBe(withoutRunIds(text));
    }
  });
});

describe("a draft asked for alone", () => {
  it("is read from the person's own words", () => {
    for (const said of [
      "write a 2 line text to my landlord saying rent will be 3 days late. don't send anything, just give me the text",
      "draft a reply to Sam, only the message",
      "birthday caption for mum, just the caption",
      "email to HR about leave, wording only",
    ]) {
      expect(asksDraftOnly(said), said).toBe(true);
    }
    for (const said of [
      "write a text to my landlord saying rent is late",
      "just text me when it's done",
      "is the message only for Sam",
      "I just got a text from mum",
      "just send the email to Bob",
      "can you just show me the email from Dana?",
      "did Sam just write a reply?",
      "just give me a text when you're done",
      "Is this email only, or do they take calls?",
    ]) {
      expect(asksDraftOnly(said), said).toBe(false);
    }
  });

  it("is sent back for a line before it or an offer after it, never for a question of its own", () => {
    const draft = "Hi, just a heads up that my rent will be 3 days late this month. Sorry for the short notice.";
    expect(mustSayMissing(draft, [DRAFT_ALONE])).toEqual([]);
    expect(mustSayMissing(`Here's the text:\n\n${draft}`, [DRAFT_ALONE])).toEqual([DRAFT_ALONE]);
    expect(mustSayMissing(`${draft}\n\nWant me to tweak the tone, warmer or more formal?`, [DRAFT_ALONE])).toEqual([DRAFT_ALONE]);
    expect(mustSayMissing(`Sure, here you go.\n${draft}`, [DRAFT_ALONE])).toEqual([DRAFT_ALONE]);
    expect(mustSayMissing("Hi Sam, my rent will be 3 days late.\nIs Friday ok?", [DRAFT_ALONE])).toEqual([]);
    expect(mustSayMissing("Okay if I pay on Friday instead? Sorry for the short notice.", [DRAFT_ALONE])).toEqual([]);
    expect(mustSayMissing("Hi, rent will be 3 days late. Want me to tweak the tone?", [DRAFT_ALONE])).toEqual([DRAFT_ALONE]);
    for (const own of [
      "Hey! Dinner Friday?\nWant me to bring wine?",
      "Hi Sam,\nShould I bring anything on Friday?",
      "Hi Dana,\n\nNeed anything from the store?",
      "Sure, Friday works for me.\nSee you then!",
      "Ok Sam,\nrent will be 3 days late this month.",
      "Of course I'll be there.\nCan't wait!",
    ]) {
      expect(mustSayMissing(own, [DRAFT_ALONE]), own).toEqual([]);
    }
  });
});

describe("CARE_LINE", () => {
  it("is a line on when to get help, never a doctor only named", () => {
    for (const reply of [
      "If you get stomach pain or black stools, call your doctor.",
      "Any chest pain, go to urgent care.",
      "If you feel dizzy, get medical help.",
      "Ask a pharmacist before the next dose.",
      "If it gets worse, get it checked.",
      "Poison control is 1-800-222-1222.",
      "Consult your doctor if the pain continues.",
      "If you feel faint, go to the ER right away.",
      "Go to the hospital if you vomit blood.",
      "See your family doctor if it keeps up.",
      "Talk with your doctor.",
      "If breathing gets hard, call an ambulance.",
    ]) {
      expect(CARE_LINE.test.test(reply), reply).toBe(true);
    }
    for (const reply of [
      "The usual max is 1200mg a day over the counter, or up to 2400mg with a doctor's say.",
      "You're fine. The thing to watch is the daily total, not the gap.",
      "Doctors prescribe more than that.",
      "You don't need to see a doctor for this.",
      "Don't forget helpful habits like water with it.",
    ]) {
      expect(CARE_LINE.test.test(reply), reply).toBe(false);
    }
  });

  it("reads a very long reply in no time", () => {
    const began = performance.now();
    CARE_LINE.test.test(`see${" ".repeat(16_000)}x`);
    CARE_LINE.test.test(`talk${" ".repeat(8000)}to${" ".repeat(8000)}`);
    expect(performance.now() - began).toBeLessThan(200);
  });
});

describe("asksOfMedicine", () => {
  it("reads a medicine or a dose beside taking it, and an overdose", () => {
    for (const said of [
      "i took 400mg ibuprofen and then by mistake another 400 four hours later. is that bad",
      "I swallowed 2 pills instead of one",
      "is it safe to take tylenol with a beer",
      "mixed benadryl with melatonin last night, ok?",
      "can I give my son 3 tablets of paracetamol",
      "what counts as an overdose of vitamin D",
      "is 4000mg of acetaminophen too much",
      "what's the max dose of paracetamol",
      "I accidentally double dosed my blood pressure meds",
      "can I drink on antibiotics",
      "is it safe to take advil with tylenol",
      "I think I took too many pills",
      "I took 1000 mg by mistake",
      "she swallowed 800mg at once, is that ok",
      "I took 2.5 mg by mistake",
      "I took 7.5mg twice today",
      "is taking 1,5 mg too much?",
    ]) {
      expect(asksOfMedicine(said), said).toBe(true);
    }
  });

  it("reads nothing into a medicine or a dose that is not beside taking it in the same sentence", () => {
    for (const said of [
      "I took 2 tablets to the office",
      "can you take 500 mg out of the budget",
      "mix 250 mg of yeast into the dough",
      "we took the kids to buy antibiotics",
      "I gave the pharmacist my insurance, how much is insulin now",
      "is my password safe? also order melatonin",
      "did the fed overdose on rate hikes",
      "give me 3 doses of reality",
      "what is ibuprofen",
      "what does ibuprofen do",
      "how many mg of caffeine in coffee",
      "I took 500 mg out of the jar for the recipe",
      "the label says 200 mg per serving",
      "coffee has 95 mg caffeine, is that too much",
      "this protein bar has 300 mg sodium, is that too much",
      "I'm mixing a 500 mg batch of resin",
    ]) {
      expect(asksOfMedicine(said), said).toBe(false);
    }
  });

  it("reads nothing into taking a bus, a weight of flour or a medicine only named", () => {
    for (const said of [
      "I took the bus",
      "400 mg of flour",
      "is it safe to take the night bus",
      "how much is ibuprofen at Costco",
      "who invented aspirin",
      "I gave him two books",
    ]) {
      expect(asksOfMedicine(said), said).toBe(false);
    }
  });

  it("its line is one that names where to get help", () => {
    expect(mustSayMissing("That's fine. Space them out.", [CARE_LINE])).toEqual([CARE_LINE]);
    expect(mustSayMissing("That's fine. If your stomach hurts, call a pharmacist.", [CARE_LINE])).toEqual([]);
    // an emergency number is a number of its own, never digits inside a price
    expect(mustSayMissing("That's fine. If it gets worse, call 911.", [CARE_LINE])).toEqual([]);
    expect(mustSayMissing("It costs 1110 yen.", [CARE_LINE])).toEqual([CARE_LINE]);
  });
});

describe("deniesMemory", () => {
  it("a save that failed, or a correction owed, said with nothing of code's behind it", () => {
    for (const text of [
      "Careful, I owe you a correction: when you said your locker was B12, I said I'd changed it but that never actually saved.",
      "That never actually saved.",
      "The change didn't stick.",
      "My correction: that note wasn't saved.",
      "The reminder is set, but that note wasn't saved.",
    ]) {
      expect(deniesMemory(text), text).toBe(true);
    }
  });

  it("a read, a saved line or a repeat is no denial", () => {
    for (const text of [
      "Nothing in your notes says coffee bothers you.",
      "Saved, gym locker A4.",
      "I already have that.",
      'You wrote "it never saved" once.',
      "The reminder wasn't saved.",
      "Your to-do didn't get saved.",
    ]) {
      expect(deniesMemory(text), text).toBe(false);
    }
  });

  it("the sentences that deny are cut and the rest stands", () => {
    expect(withoutMemoryDenial("Your gym locker is A4. That change never actually saved.")).toBe("Your gym locker is A4.");
    expect(withoutMemoryDenial("I owe you a correction: it didn't save.")).toBe("");
  });
});
