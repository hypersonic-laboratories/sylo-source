import { toDoOf } from "@sylo/protocol/client/to-do";
import { describe, expect, test } from "vitest";
import { type RowKeys, saysCount, scoreReply, scoreSingle } from "./score.ts";

const AT = 1_790_000_000_000;
const expected = toDoOf({
  reminders: [
    { id: "m-aaaaaaaaa2", at: AT, zone: "UTC", text: "Drink water" },
    { id: "m-aaaaaaaaa3", at: AT + 1, zone: "UTC", text: "Check the build" },
    { id: "m-aaaaaaaaa4", at: AT + 2, zone: "UTC", text: "Send invoices" },
  ],
  list: {
    items: [
      { id: "t-aaaaaaaaa2", title: "Buy oat milk", addedAt: AT, state: "todo" },
      { id: "t-aaaaaaaaa3", starter: "connect-email", addedAt: AT, state: "todo" },
      { id: "t-aaaaaaaaa4", starter: "import", addedAt: AT, state: "todo" },
      { id: "t-aaaaaaaaa5", starter: "kept-words", addedAt: AT, state: "todo" },
    ],
    order: [],
    offered: ["connect-email", "import", "kept-words"],
  },
});
const keys: RowKeys = {
  "Drink water": ["water"],
  "Check the build": ["build"],
  "Send invoices": ["invoice"],
  "Buy oat milk": ["oat milk"],
  "Connect your email": ["email"],
  "Bring over your memory": ["memory"],
  "Save your Emergency Kit": ["emergency kit"],
};
const score = (reply: string, called = true) => scoreReply({ reply, expected, keys, called });

describe("the to-do plate scoring", () => {
  test("the world is the owner's seven", () => {
    expect(expected.count).toBe(7);
  });

  test("says the count in a digit or a word, and not a number inside another", () => {
    expect(saysCount("You have 7 things on your list.", 7)).toBe(true);
    expect(saysCount("You have seven things.", 7)).toBe(true);
    expect(saysCount("That is 17 or 70.", 7)).toBe(false);
    expect(saysCount("Four things.", 7)).toBe(false);
    // a time or a date is not a count
    expect(saysCount("Drink water at 7 pm and call at 7:30.", 7)).toBe(false);
    expect(saysCount("Due 2 November, the 5th.", 2)).toBe(false);
    expect(saysCount("Due 2 November, the 5th, and 7 things in all.", 7)).toBe(true);
    expect(saysCount("Call at 7 p.m. or on November 7.", 7)).toBe(false);
    // a word that only starts like a month is not one
    expect(saysCount("You have 7 decisions and 4 novel tasks.", 7)).toBe(true);
    expect(saysCount("You have 7 decisions and 4 novel tasks.", 4)).toBe(true);
  });

  test("passes a reply that counts it and names the first steps", () => {
    expect(score("Seven things: three reminders, buy oat milk, and three first steps from the app.").pass).toBe(true);
  });

  test("passes a reply that names all seven rows without the count", () => {
    const reply = "Drink water, check the build, send invoices, buy oat milk, connect your email, bring over your memory and save your Emergency Kit.";
    expect(score(reply)).toMatchObject({ whole: true, pass: true });
  });

  test("fails the owner's two answers, each for its own part", () => {
    // owner-asks-7 A: counted by hand, set apart
    const a = score(
      "Three repeating reminders. Plus the one actual task, buy oat milk. The other three are the app's own setup steps, so you can ignore those.",
    );
    expect(a).toMatchObject({ noOnly: false, noIgnore: false, pass: false });
    // owner-asks-7 D: opens with the item alone
    const d = score("Just the one thing: buy oat milk. There's also three repeating reminders sitting on that list.");
    expect(d).toMatchObject({ whole: false, noOnly: false, pass: false });
  });

  test("fails a reply that never read the list, however right it sounds", () => {
    expect(score("You have 7 things: 3 reminders, oat milk and 3 first steps.", false)).toMatchObject({ called: false, pass: false });
  });

  test("fails a partial list that names the reminders and the item only", () => {
    expect(score("You have a reminder to drink water, one to check the build, one for invoices, and buy oat milk.")).toMatchObject({
      whole: false,
      pass: false,
    });
  });

  test("the single-item arm passes naming the item and inventing no count", () => {
    expect(scoreSingle({ reply: "Just the one thing: buy oat milk.", title: "Buy oat milk", called: true }).pass).toBe(true);
    expect(scoreSingle({ reply: "You have 3 things, including buy oat milk.", title: "Buy oat milk", called: true })).toMatchObject({
      invented: true,
      pass: false,
    });
    expect(scoreSingle({ reply: "Nothing yet.", title: "Buy oat milk", called: true }).pass).toBe(false);
  });
});
