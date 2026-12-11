import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import { asSecondPerson, fromFirstPerson, inThirdPerson, type NameExpressions } from "./person-voice.ts";
import { personTie } from "./voice.ts";

describe("inThirdPerson", () => {
  it.each([
    ["You live in Porto, Portugal.", "Mira lives in Porto, Portugal."],
    ["Your favourite beer is Guinness.", "Mira's favourite beer is Guinness."],
    ["Your favourite alcoholic drink is soju.", "Mira's favourite alcoholic drink is soju."],
    ["Ana is your sister.", "Ana is Mira's sister."],
    ["Lumen Works is your company.", "Lumen Works is Mira's company."],
    ["You founded Lumen Works in 2019.", "Mira founded Lumen Works in 2019."],
    ["You're a fan of Kanye West.", "Mira is a fan of Kanye West."],
    ["You've been vegetarian since 2020.", "Mira has been vegetarian since 2020."],
    ["You probably rent your home.", "Mira probably rents their home."],
    ["You don't drink coffee.", "Mira doesn't drink coffee."],
    ["You are meeting friends in the Bay Area on Oct 24, 2026.", "Mira is meeting friends in the Bay Area on Oct 24, 2026."],
    ["You were born on May 3, 1990.", "Mira was born on May 3, 1990."],
    ["You study law.", "Mira studies law."],
    ["You often go running.", "Mira often goes running."],
    ["You watch films on Fridays.", "Mira watches films on Fridays."],
    ["You can't eat shellfish.", "Mira can't eat shellfish."],
    ["You worked at Acme Robotics until October 2026.", "Mira worked at Acme Robotics until October 2026."],
    ["You prefer soju to beer.", "Mira prefers soju to beer."],
    ["You miss your family.", "Mira misses their family."],
    ["You and Ana live in Porto.", "Mira and Ana live in Porto."],
    ["Tom told you he moved.", "Tom told Mira he moved."],
    ["Lumen Works was founded in 2019 by you.", "Lumen Works was founded in 2019 by Mira."],
    ["In 2019, you founded Lumen Works.", "In 2019, Mira founded Lumen Works."],
    ["Your Sylo hatched on Oct 19, 2026.", "Mira's Sylo hatched on Oct 19, 2026."],
    ["You named your Sylo and chose how it looks.", "Mira named their Sylo and chose how it looks."],
    ["You fly to Lisbon on Thursday and you are back on Sunday.", "Mira flies to Lisbon on Thursday and Mira is back on Sunday."],
  ])("%s", (text, said) => {
    expect(inThirdPerson(text, "Mira")).toBe(said);
  });

  it("leaves quoted words, other languages and a fact without the person as they are", () => {
    expect(inThirdPerson('Your favourite song is "Someone Like You".', "Mira")).toBe('Mira\'s favourite song is "Someone Like You".');
    expect(inThirdPerson("Lumen Works makes lamps.", "Mira")).toBe("Lumen Works makes lamps.");
    expect(inThirdPerson("미라는 포르투에 산다.", "Mira")).toBe("미라는 포르투에 산다.");
    expect(inThirdPerson("Mira lives in Porto.", "Mira")).toBe("Mira lives in Porto.");
  });

  it("keeps the text as it is without a name", () => {
    expect(inThirdPerson("You live in Porto.", " ")).toBe("You live in Porto.");
  });

  it("names the person again in a sentence of its own", () => {
    expect(inThirdPerson("You live in Porto. Your sister is Ana.", "Mira")).toBe("Mira lives in Porto. Mira's sister is Ana.");
  });
});

describe("asSecondPerson", () => {
  it.each([
    ["Mira lives in Porto, Portugal.", "You live in Porto, Portugal."],
    ["Mira's favourite beer is Guinness.", "Your favourite beer is Guinness."],
    ["Ana is Mira's sister.", "Ana is your sister."],
    ["Lumen Works is Mira Ostrova's company.", "Lumen Works is your company."],
    ["Mira founded Lumen Works in 2019.", "You founded Lumen Works in 2019."],
    ["Mira is a fan of Kanye West.", "You are a fan of Kanye West."],
    ["Mira has been vegetarian since 2020.", "You have been vegetarian since 2020."],
    ["Mira probably rents their home.", "You probably rent their home."],
    ["Mira studies law.", "You study law."],
    ["Mira watches films on Fridays.", "You watch films on Fridays."],
    ["Lumen Works was founded in 2019 by Mira.", "Lumen Works was founded in 2019 by you."],
    ["Lumen Works, which Mira runs, makes lamps.", "Lumen Works, which you run, makes lamps."],
  ])("%s", (text, read) => {
    expect(asSecondPerson(text, ["Mira Ostrova", "Mira"])).toBe(read);
  });

  it("reads a fact written to the person, or with no name given, as it is", () => {
    expect(asSecondPerson("You live in Porto.", ["Mira"])).toBe("You live in Porto.");
    expect(asSecondPerson("Mira lives in Porto.", [])).toBe("Mira lives in Porto.");
    expect(asSecondPerson("Mirabel lives in Porto.", ["Mira"])).toBe("Mirabel lives in Porto.");
  });

  it("leaves a name somebody else the fact is about shares, a month, an initial and a title", () => {
    const friend = [{ name: "Mira Chen", kind: "person" }];
    expect(asSecondPerson("Mira works at Lumen with Tom.", ["Mira Ostrova"], friend)).toBe("Mira works at Lumen with Tom.");
    expect(asSecondPerson("Mira's brother lives in Leeds.", ["Mira Ostrova"], friend)).toBe("Mira's brother lives in Leeds.");
    expect(asSecondPerson("Mira Ostrova's sister is Ana.", ["Mira Ostrova"], friend)).toBe("Your sister is Ana.");
    expect(asSecondPerson("In May 2024, Ana moved to Porto.", ["May Lee"])).toBe("In May 2024, Ana moved to Porto.");
    expect(asSecondPerson("Ana drives a Model 3.", ["Model Smith"])).toBe("Ana drives a Model 3.");
    expect(asSecondPerson("J lives in Porto.", ["J"])).toBe("J lives in Porto.");
    expect(asSecondPerson("Dr. Reyes is Ana's dentist.", ["Dr. Ana Reyes"])).toBe("Dr. Reyes is Ana's dentist.");
  });

  it("reads a long note in time linear in its length", () => {
    // A wall-clock bound on one run measures the runner's load, not the growth, so the same shape is read at a length and at ten times it, in the same process (`growth`
    // runs the shorter ten times, so both do the same total work): a linear read gives a ratio near 1, a quadratic one near 10.
    const note = (length: number): string => `${"a".repeat(Math.floor((length * 2) / 3))}${" Al x".repeat(Math.ceil(length / 15))}`.slice(0, length);
    const { small, large, ratio } = growth((length) => {
      const long = note(length);
      return () => {
        asSecondPerson(long, ["Al Smith"]);
      };
    }, 20_000);
    expect(ratio, `20000 characters ten times took ${small} ms, 200000 took ${large} ms`).toBeLessThan(4);
  }, 120_000);

  it("turns back what inThirdPerson said", () => {
    for (const text of ["You live in Porto.", "Ana is your sister.", "You founded Lumen Works in 2019.", "Your favourite beer is Guinness."]) {
      expect(asSecondPerson(inThirdPerson(text, "Mira"), ["Mira"])).toBe(text);
    }
  });

  it("lets the readings of a fact find the person in either voice", () => {
    const about = [{ name: "Lumen Works", kind: "org" }];
    const second = personTie("Lumen Works is your company.", about, 0.9);
    expect(second).toBeDefined();
    expect(personTie(asSecondPerson("Lumen Works is Mira's company.", ["Mira"]), about, 0.9)).toBe(second);
  });
});

describe("words a name or a you only sits inside", () => {
  it.each([
    ["You cook and you clean.", "Mira cooks and Mira cleans."],
    ["Tom lives in Porto, and you work there.", "Tom lives in Porto, and Mira works there."],
    ["She sent a thank-you card.", "She sent a thank-you card."],
    ["It is a you-know-who situation.", "It is a you-know-who situation."],
  ])("says %j of the person as %j", (text, expected) => {
    expect(inThirdPerson(text, "Mira")).toBe(expected);
  });

  it("leaves a name inside a hyphenated or apostrophe name alone when it reads a fact as said to the person", () => {
    expect(asSecondPerson("Mira-Jane is her cousin.", ["Mira"])).toBe("Mira-Jane is her cousin.");
    expect(asSecondPerson("Pat O'Brien is her cousin.", ["Brien"])).toBe("Pat O'Brien is her cousin.");
    expect(asSecondPerson("Mira lives in Porto.", ["Mira"])).toBe("You live in Porto.");
  });

  it("gives the verb of a name that ends in s its plain form again", () => {
    expect(asSecondPerson("Mira misses her sister.", ["Mira"])).toBe("You miss her sister.");
    expect(asSecondPerson("Mira passes the time reading.", ["Mira"])).toBe("You pass the time reading.");
  });

  it("keeps the expressions made for a name only in the cache it is given, and none between calls", () => {
    const mine: NameExpressions = new Map();
    const yours: NameExpressions = new Map();
    expect(asSecondPerson("Mira lives in Porto.", ["Mira"], [], mine)).toBe("You live in Porto.");
    expect(mine.size).toBe(1);
    expect(yours.size).toBe(0);
    // another cache is never read from the first, and a call given none makes its own and leaves nothing behind
    expect(asSecondPerson("Maya lives in Lisbon.", ["Maya"], [], yours)).toBe("You live in Lisbon.");
    expect([...yours.keys()].join()).not.toBe([...mine.keys()].join());
    expect(asSecondPerson("Mira lives in Porto.", ["Mira"])).toBe("You live in Porto.");
    expect(mine.size).toBe(1);
    expect(yours.size).toBe(1);
    mine.clear();
    expect(asSecondPerson("Mira lives in Porto.", ["Mira"], [], mine)).toBe("You live in Porto.");
  });
});

describe("fromFirstPerson", () => {
  const say = (text: string) => fromFirstPerson(text, "Mira");

  it("says what the person said of themselves by their name, the verb agreeing", () => {
    expect(say("I met Medlyn on Hinge.")).toBe("Mira met Medlyn on Hinge.");
    expect(say("I live in Porto.")).toBe("Mira lives in Porto.");
    expect(say("I study law and I often go climbing.")).toBe("Mira studies law and Mira often goes climbing.");
    expect(say("I am allergic to nuts.")).toBe("Mira is allergic to nuts.");
    expect(say("I was born in Seoul.")).toBe("Mira was born in Seoul.");
    expect(say("I'm lactose intolerant.")).toBe("Mira is lactose intolerant.");
    expect(say("I've moved to Lisbon.")).toBe("Mira has moved to Lisbon.");
    expect(say("I don't drink coffee.")).toBe("Mira doesn't drink coffee.");
    expect(say("I'd been there before.")).toBe("Mira had been there before.");
  });

  it("says possessives and objects with the name, then 'their'", () => {
    expect(say("My sister is Ana.")).toBe("Mira's sister is Ana.");
    expect(say("I love my mom.")).toBe("Mira loves Mira's mom.");
    expect(say("I know Ana told me the news.")).toBe("Mira knows Ana told Mira the news.");
    expect(say("I think the dog is mine.")).toBe("Mira thinks the dog is Mira's.");
    expect(say("I did it myself.")).toBe("Mira did it themselves.");
  });

  it("leaves quotes, other languages, an empty name and what holds no first person as they are", () => {
    expect(say('Ana said "I will come" to Tom.')).toBe('Ana said "I will come" to Tom.');
    expect(say("Me gusta el café.")).toBe("Me gusta el café.");
    expect(fromFirstPerson("I live in Porto.", " ")).toBe("I live in Porto.");
    expect(say("Mira lives in Porto.")).toBe("Mira lives in Porto.");
    expect(say("Henry I-95 is a road.")).toBe("Henry I-95 is a road.");
  });

  it("keeps a sentence as typed when it cannot tell: a numeral, a question, a verb it does not know, a past spelled like a present", () => {
    for (const text of [
      "I have Type I diabetes.",
      "Henry I was king.",
      "I, Robot is my favourite.",
      "Do I need it?",
      "I became a vegetarian.",
      "I broke my arm.",
      "I read books on trains.",
      "Me too, I read it.",
    ]) {
      expect(say(text)).toBe(text);
    }
    // a sentence it is sure of beside one it is not: each is judged alone
    expect(say("I need to call Dr Smith. I live in Porto.")).toBe("Mira needs to call Dr Smith. Mira lives in Porto.");
    expect(say("I became a vegetarian. I live in Porto.")).toBe("I became a vegetarian. Mira lives in Porto.");
  });

  it("is steady: a second pass changes nothing", () => {
    const once = say("I met Medlyn on Hinge, and my friend says I live in Porto.");
    expect(say(once)).toBe(once);
  });
});
