import { describe, expect, test } from "vitest";
import { replyPrice, type WatchTarget, watchTarget, watchVerdict } from "./watch-verdict.ts";

const UNDER_60: WatchTarget = { direction: "below", inclusive: false, amount: 60 };

describe("watchTarget: the comparison and the one amount in the person's own words", () => {
  test.each([
    ["Tell me when 'Tipping the Velvet' on books.toscrape.com is under £60", { direction: "below", inclusive: false, amount: 60 }],
    ["Watch the price and tell me if it goes below $1,299.50", { direction: "below", inclusive: false, amount: 1299.5 }],
    ["tell me when it is cheaper than 45 pounds", { direction: "below", inclusive: false, amount: 45 }],
    ["let me know when it drops to $40", { direction: "below", inclusive: true, amount: 40 }],
    ["tell me if it goes under 60 euros", { direction: "below", inclusive: false, amount: 60 }],
    ["watch it and tell me when it is £50 or less", { direction: "below", inclusive: true, amount: 50 }],
    ["tell me when it is over £100", { direction: "above", inclusive: false, amount: 100 }],
    ["tell me when it rises to £120", { direction: "above", inclusive: true, amount: 120 }],
    ["drops to under £60", { direction: "below", inclusive: false, amount: 60 }],
  ] as const)("%s", (words, expected) => {
    expect(watchTarget(words)).toEqual(expected);
  });

  test.each([
    "Tell me when it is between £40 and £60",
    "Tell me when it is back in stock",
    "Tell me when it is under £40 or over £80",
    "Tell me when the 3rd edition is cheap",
    "Tell me when it is under",
  ])("%s is no target code can read", (words) => {
    expect(watchTarget(words)).toBeUndefined();
  });
});

describe("watchVerdict: a price counts only when the run read it", () => {
  const page = ["Tipping the Velvet\n£53.74\nIn stock (20 available)"];

  test("the task's own price, found on a page it read, is met when it is under the target", () => {
    expect(watchVerdict({ target: UNDER_60, price: 53.74, reads: page, reply: "" })).toEqual({ verdict: "met", source: "flag" });
  });

  test("a price over the target is unmet", () => {
    expect(watchVerdict({ target: { ...UNDER_60, amount: 40 }, price: 47.82, reads: ["Sharp Objects £47.82"], reply: "" })).toEqual({
      verdict: "unmet",
      source: "flag",
    });
  });

  test("the boundary is strict for under and inclusive for drops to", () => {
    expect(watchVerdict({ target: UNDER_60, price: 60, reads: ["£60.00"], reply: "" }).verdict).toBe("unmet");
    expect(watchVerdict({ target: { ...UNDER_60, inclusive: true }, price: 60, reads: ["£60.00"], reply: "" }).verdict).toBe("met");
  });

  test("a price no read holds is unknown, whatever the task says", () => {
    expect(watchVerdict({ target: UNDER_60, price: 12.34, reads: page, reply: "It is £12.34." })).toEqual({ verdict: "unknown", source: "flag" });
    expect(watchVerdict({ target: UNDER_60, price: 53.74, reads: [], reply: "" }).verdict).toBe("unknown");
  });

  test("with no --price, the reply's one amount that is not the target's is the price, and it is grounded too", () => {
    const reply = "It's already under £60: it's £53.74.";
    expect(replyPrice(reply, UNDER_60)).toBe(53.74);
    expect(watchVerdict({ target: UNDER_60, reads: page, reply })).toEqual({ verdict: "met", source: "reply" });
    expect(watchVerdict({ target: UNDER_60, reads: ["nothing here"], reply }).verdict).toBe("unknown");
  });

  test("a reply with two prices, or none, gives no price", () => {
    expect(replyPrice("It is £53.74 here and £49.99 there.", UNDER_60)).toBeUndefined();
    expect(replyPrice("It is already cheap.", UNDER_60)).toBeUndefined();
    expect(replyPrice("There are 20 copies for 3 stores.", UNDER_60)).toBeUndefined();
    expect(watchVerdict({ target: UNDER_60, reads: page, reply: "It is £53.74 here and £49.99 there." })).toEqual({ verdict: "unknown", source: "none" });
  });

  test("no target the words give is unknown", () => {
    expect(watchVerdict({ target: undefined, price: 53.74, reads: page, reply: "" })).toEqual({ verdict: "unknown", source: "none" });
  });

  test("thousands commas in a page or a reply read as the same number", () => {
    expect(watchVerdict({ target: { direction: "below", inclusive: false, amount: 2000 }, price: 1299.5, reads: ["Now $1,299.50"], reply: "" }).verdict).toBe(
      "met",
    );
  });
});
