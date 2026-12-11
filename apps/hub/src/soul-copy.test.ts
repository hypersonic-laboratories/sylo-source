// The copy rules of a Soul, checked on every Soul's own words (title, line, description, instructions and the five-line sample). A Soul is a voice, and its
// sample is what a person reads before choosing it, so a sample that books, sends or sets something nobody asked for shows a Soul that acts on its own.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const SOULS = fileURLToPath(new URL("../content/souls", import.meta.url));

type Line = { from: "person" | "sylo"; text: string };
type Soul = { id: string; title: string; subtitle: string; description: string; sample: Line[]; body: string };

const souls: Soul[] = readdirSync(SOULS)
  .sort()
  .map((id) => {
    const entry = JSON.parse(readFileSync(join(SOULS, id, "entry.json"), "utf8")) as Omit<Soul, "body">;
    return { ...entry, body: readFileSync(join(SOULS, id, "body.txt"), "utf8") };
  });

const words = (soul: Soul): string[] => [soul.title, soul.subtitle, soul.description, soul.body, ...soul.sample.map((line) => line.text)];

/** What Sylo is never called in the Hub's words. */
export const BANNED_NAME = /\b(agents?|assistants?|bots?|chatbots?)\b/i;
export const DASH = /[–—]/;

/** What Sylo might do in a person's name: the verb as a participle (done), and the base form (will do). */
const DONE = [
  "booked",
  "sent",
  "moved",
  "cancelled",
  "canceled",
  "paid",
  "ordered",
  "blocked",
  "reminded",
  "nudged",
  "emailed",
  "texted",
  "bought",
  "reserved",
  "held",
  "confirmed",
  "rebooked",
  "changed",
  "scheduled",
  "posted",
  "transferred",
  "deleted",
  "added",
  "replied",
  "set",
  "let",
  "called",
  "made",
].join("|");
const DOES = [
  "book",
  "send",
  "cancel",
  "pay",
  "order",
  "block",
  "remind",
  "nudge",
  "set",
  "move",
  "call",
  "email",
  "text",
  "buy",
  "reserve",
  "hold",
  "confirm",
  "rebook",
  "change",
  "schedule",
  "post",
  "transfer",
  "delete",
  "reply",
].join("|");

/**
 * A sample line that does something in the person's accounts or on their behalf without their asking: it says it has done it ("I’ve booked", "I let Dr Shah
 * know", "your alarm is set", "you are rebooked"), or says flatly that it will ("I’ll block it"). An offer ("Shall I book it?", "Want a reminder?") and a look-up
 * ("I’ll find the 20-minute one") are fine. It is a tripwire on the wordings the Hub has shipped, not a proof: a new wording can pass it, so a person still reads
 * every sample (the review of a Soul's change does).
 */
export const actsUnasked = (text: string): boolean => {
  // a question is an offer, so only the sentences that do not end in one are read
  const t = (text.replace(/’/g, "'").match(/[^.!?]*[.!?]*/g) ?? []).filter((sentence) => !sentence.trim().endsWith("?")).join(" ");
  return [
    `\\bI(?:'ve| have| had)\\s+(?:already\\s+|just\\s+)?(?:${DONE})\\b`,
    `\\bI\\s+(?:booked|sent|moved|cancelled|canceled|paid|ordered|blocked|reminded|emailed|texted|bought|reserved|rebooked|scheduled|let\\b)`,
    `\\bI'll\\s+(?:also\\s+)?(?:${DOES})\\b`,
    `\\b(?:is|are|was|were|has been|have been)\\s+(?:already\\s+)?(?:${DONE})\\b`,
  ].some((pattern) => new RegExp(pattern, "i").test(t));
};

describe("every Soul's copy", () => {
  test("there are Souls to check", () => {
    expect(souls.length).toBeGreaterThanOrEqual(20);
  });

  test.each(souls.map((soul) => [soul.id, soul] as const))("%s never calls Sylo an agent, an assistant or a bot, and uses no dash for a pause", (_id, soul) => {
    for (const text of words(soul)) {
      expect(text, text).not.toMatch(BANNED_NAME);
      expect(text, text).not.toMatch(DASH);
    }
  });

  test.each(souls.map((soul) => [soul.id, soul] as const))("%s has a sample that alternates person and Sylo, and never acts unasked", (_id, soul) => {
    expect(soul.sample.length).toBe(10);
    for (const [at, line] of soul.sample.entries()) {
      expect(line.from).toBe(at % 2 === 0 ? "person" : "sylo");
    }
    for (const line of soul.sample.filter((each) => each.from === "sylo")) {
      expect(actsUnasked(line.text), line.text).toBe(false);
    }
  });
});

describe("the check itself", () => {
  test("catches a sample that acts unasked, in the shapes the Hub once shipped", () => {
    for (const bad of [
      "Congratulations. I’ve booked Friday dinner at the place you like. You’re paying.",
      "I’ve let Dr Shah’s office know you’ll be ten minutes late.",
      "You are rebooked on the 7:40 tomorrow, and the hotel has your room for tonight.",
      "Very good. Your 8:00 alarm is set, and your umbrella is by the door.",
      "Taxes: one hour Thursday, I’ll block it.",
      "I’ll remind you, and the number is ready.",
      "I sent Dana an apology.",
    ]) {
      expect(actsUnasked(bad), bad).toBe(true);
    }
  });

  test("lets an offer, a question and a look-up through", () => {
    for (const fine of [
      "Shall I book Friday dinner at the place you like? You’re paying.",
      "Want me to send the requests?",
      "Order the pizza, I’ll find the 20-minute one.",
      "Start there and I’ll find three that fit.",
      "Give me current churn and I’ll tighten it.",
      "Say it back to me and I’ll listen.",
    ]) {
      expect(actsUnasked(fine), fine).toBe(false);
    }
  });

  test("catches a name or a dash the copy rules forbid", () => {
    expect("Your assistant is ready").toMatch(BANNED_NAME);
    expect("a bot").toMatch(BANNED_NAME);
    expect("Sylo is an agent").toMatch(BANNED_NAME);
    expect("a pause — here").toMatch(DASH);
    expect("Abbott and the Arabot").not.toMatch(BANNED_NAME);
  });
});

describe("what the review of More Souls found", () => {
  const sample = (id: string): string[] =>
    souls
      .find((soul) => soul.id === id)
      ?.sample.filter((line) => line.from === "sylo")
      .map((line) => line.text) ?? [];

  test("Local Guide crosses the river before Trastevere and the Gianicolo, which are both on the far bank", () => {
    const rome = sample("local-guide").find((text) => text.includes("Gianicolo")) ?? "";
    expect(rome.indexOf("cross the river")).toBeGreaterThanOrEqual(0);
    expect(rome.indexOf("cross the river")).toBeLessThan(rome.indexOf("Trastevere"));
    expect(rome.indexOf("Trastevere")).toBeLessThan(rome.indexOf("Gianicolo"));
  });

  test("Bookkeeper's card advice says what clearing the card nets, after the interest the savings would have earned", () => {
    const card = sample("bookkeeper").find((text) => text.startsWith("Card first")) ?? "";
    // 22% on £2,000 is £440; 4% on the same £2,000 is £80; the gain is £360
    expect(card).toContain("£440");
    expect(card).toContain("£80");
    expect(card).toContain("£360");
    expect(2000 * 0.22).toBe(440);
    expect(2000 * 0.04).toBe(80);
  });

  test("no joke is told by two Souls: the smoke alarm is Deadpan's", () => {
    const told = souls.filter((soul) => soul.sample.some((line) => /smoke alarm/i.test(line.text))).map((soul) => soul.id);
    expect(told).toEqual(["deadpan"]);
  });
});

describe("Butler's story art", () => {
  test("its round pictures are cut with a smooth edge: the mask is drawn larger and brought down, never drawn at its own size", () => {
    const script = readFileSync(fileURLToPath(new URL("../scripts/pictures.py", import.meta.url)), "utf8");
    expect(script).toMatch(/grow = [2-9]/);
    expect(script).toMatch(/ellipse\(\(0, 0, still\.width \* grow - 1, still\.height \* grow - 1\)/);
    expect(script).toMatch(/disc\.resize\(still\.size, Image\.Resampling\.LANCZOS\)/);
  });
});
