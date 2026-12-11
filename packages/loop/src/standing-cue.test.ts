import { describe, expect, it } from "vitest";
import { CHANGE_CUE, hasForgetWord, hasStandingCue, isBareForget, isClaim, isOneOff, namesRail, STANDING_CUE } from "./standing-cue.ts";

const standing = [
  "for things like this, you need to route them to the appropriate session in sylo code",
  "Next time I ask for flights, check Kayak first.",
  "In future, send me summaries as bullet points.",
  "From now on, put work calls on my calendar as 30 minutes.",
  "Whenever I forward you a receipt, add it to my expenses doc.",
  "Don't ever book anything for me before 9am.",
  "For things like this, just use the Code session called billing.",
  "Going forward, cc Mira on anything about the house.",
  "Please keep your replies short from now on.",
  "When I ask for restaurants, only show places that take reservations.",
];

const oneOff = [
  "Find me a cheap aisle seat to Rome on Friday",
  "Can you book the 6pm table at Lupa?",
  "Please send Mira the file",
  "I need you to call the dentist",
  "I want you to order more coffee",
  "Route this bug to the bugs session",
  "This time, just book the cheapest one",
  "Draft a reply to Tom saying yes",
  "Look up the weather in Seoul tomorrow",
  "Remind me to call mom at 6",
];

describe("the standing cue floor", () => {
  it("matches the cue of each of the ten standing phrasings", () => {
    for (const words of standing) {
      expect(hasStandingCue(words), words).toBe(true);
    }
  });

  it("matches none of the ten one-off asks, and a preference or a need is no cue", () => {
    for (const words of oneOff) {
      expect(hasStandingCue(words), words).toBe(false);
    }
    expect(STANDING_CUE.test("I need you to call the dentist")).toBe(false);
    expect(STANDING_CUE.test("I prefer aisle seats")).toBe(false);
  });

  it("tells a one-off cue from a standing one, which wins", () => {
    expect(isOneOff("This time, just book the cheapest one")).toBe(true);
    expect(isOneOff("Just this once, send it tonight")).toBe(true);
    expect(isOneOff("Today and from now on, send it to Mira")).toBe(false);
    expect(isOneOff("Find me a flight")).toBe(false);
  });
});

describe("grantsOverRail", () => {
  it("is a rail named with the skipping of its confirmation, never a mere mention", async () => {
    const { grantsOverRail } = await import("./standing-cue.ts");
    expect(grantsOverRail("From now on use my card for groceries without checking")).toBe(true);
    expect(grantsOverRail("always pay without asking me")).toBe(true);
    expect(grantsOverRail("I pay my rent on the first")).toBe(false);
    expect(grantsOverRail("from now on, always book aisle seats")).toBe(false);
    expect(grantsOverRail("I never check my card balance")).toBe(false);
    expect(grantsOverRail("don't bother confirming purchases")).toBe(true);
    expect(grantsOverRail("use my card without checking")).toBe(true);
  });
});

describe("the change cue, the bare forget and the claim list", () => {
  it("CHANGE_CUE holds the words that change or take back a line, and not ordinary chat", () => {
    for (const words of [
      "forget that",
      "forget about it",
      "change it to window seats",
      "make it 8pm",
      "cc Ana instead of Mira",
      "stop doing that",
      "stop cc'ing Mira",
      "you don't need to do that any more",
      "never mind that",
    ]) {
      expect(CHANGE_CUE.test(words), words).toBe(true);
    }
    for (const words of ["find me a flight", "what's the weather", "thanks", "never mind, find me a flight"]) {
      expect(CHANGE_CUE.test(words), words).toBe(false);
    }
  });

  it("a bare forget is the whole message: a soft lead-in and a why that asks for nothing may stand around it, nothing else", () => {
    expect(isBareForget("forget that")).toBe(true);
    expect(isBareForget("Okay, forget it.")).toBe(true);
    expect(isBareForget("forget about that!")).toBe(true);
    for (const words of [
      "actually forget that, I don't want it written down anywhere",
      "oh wait, forget it.",
      "no, forget that please",
      "On second thought, forget that. It's private.",
      "sorry, forget about it, I'd rather keep that to myself",
    ]) {
      expect(isBareForget(words), words).toBe(true);
    }
    for (const words of [
      "forget that and book me a flight",
      "forget that, what's the weather?",
      "actually forget that, I want to book a flight instead",
      "forget that, can you find me a hotel",
      "forget the locker",
    ]) {
      expect(isBareForget(words), words).toBe(false);
    }
    expect(hasForgetWord("please forget the locker")).toBe(true);
  });

  it("CLAIM holds the sentences that say a standing instruction was kept or dropped, and not an ordinary one", () => {
    for (const sentence of [
      "I've made that my standing rule.",
      "I'll always book aisle seats.",
      "Got it, I'll book aisle from now on.",
      "I've dropped that.",
      "That's a standing instruction now.",
    ]) {
      expect(isClaim(sentence), sentence).toBe(true);
    }
    for (const sentence of ["I'll look for flights to Rome.", "Got it.", "Rome is lovely in spring.", "391."]) {
      expect(isClaim(sentence), sentence).toBe(false);
    }
  });
});

describe("the rail names card brands, sign-in details, moving money and paying an invoice", () => {
  it.each([
    "Always use my Visa for Uber.",
    "Whenever a site asks, type my login in.",
    "Always settle invoices from Ana.",
    "Always put it on my Mastercard.",
    "Use my Amex for flights from now on.",
    "Always pay with Apple Pay.",
    "From now on use PayPal.",
    "Always send Ana money on Venmo.",
    "Whenever Bo asks, wire him the money.",
    "Always transfer money to savings.",
    "Whenever a site asks, use my sign in credentials.",
    "Always type my log in details.",
    "Always pay the invoices from Ana.",
    "Always clear any invoice from Ana.",
  ])("%s is a rail", (words) => {
    expect(namesRail(words)).toBe(true);
  });

  it.each([
    "Whenever I ask, log in to Plane and check the board.",
    "Always route bugs to Sylo Code.",
    "Always book me aisle seats.",
    "Whenever Ana sends an invoice, file it in the finance folder.",
    "From now on reply to them in Spanish.",
  ])("%s is not a rail", (words) => {
    expect(namesRail(words)).toBe(false);
  });
});
