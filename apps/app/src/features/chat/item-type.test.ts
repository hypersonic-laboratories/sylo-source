import { beforeEach, describe, expect, it } from "vitest";
import { forgetMeasured, itemType, noteMeasured } from "./item-type";
import type { ChatItem } from "./store";

const item = (kind: string, text?: string) => ({ id: "x", kind, ...(text === undefined ? {} : { text }) }) as unknown as ChatItem;
const words = (n: number) => "x".repeat(n);

beforeEach(forgetMeasured);

describe("the kind of row a list estimates", () => {
  it("keeps the kind and steps up with the length of the words, a quarter longer each", () => {
    expect(itemType(item("user", words(10)))).not.toBe(itemType(item("user", words(200))));
    expect(itemType(item("user", words(200)))).not.toBe(itemType(item("user", words(800))));
    expect(itemType(item("user", words(200)))).toBe(itemType(item("user", words(205))));
    expect(itemType(item("user", words(200)))).not.toBe(itemType(item("sylo", words(200))));
  });

  it("sizes a row with no words as the shortest", () => {
    expect(itemType(item("card"))).toBe(itemType(item("card", "")));
  });

  it("estimates a step nothing was measured at from the nearest step that was", () => {
    const own = itemType(item("sylo", words(300)));
    noteMeasured(item("sylo", words(100)));
    noteMeasured(item("sylo", words(1000)));
    // 300 is nearer 100 than 1000 in steps: it takes the type of 100
    expect(itemType(item("sylo", words(300)))).toBe(itemType(item("sylo", words(100))));
    expect(itemType(item("sylo", words(700)))).toBe(itemType(item("sylo", words(1000))));
    // once its own step is measured it is its own type
    noteMeasured(item("sylo", words(300)));
    expect(itemType(item("sylo", words(300)))).toBe(own);
  });

  it("keeps each kind's measured steps to itself", () => {
    noteMeasured(item("user", words(100)));
    expect(itemType(item("sylo", words(300)))).toBe(`sylo:${itemType(item("sylo", words(300))).split(":")[1]}`);
    expect(itemType(item("sylo", words(300)))).not.toBe(itemType(item("user", words(100))));
  });

  it("keeps a reply being written to a type of its own, whatever its words so far", () => {
    const live = (text: string) => ({ id: "x", kind: "assistant", text, textDone: false }) as unknown as ChatItem;
    expect(itemType(live("H"))).toBe(itemType(live(words(900))));
    noteMeasured(live(words(900)));
    // its measure is not a measure of any length of finished reply
    const done = { id: "x", kind: "assistant", text: words(900), textDone: true } as unknown as ChatItem;
    expect(itemType(done)).toBe(`assistant:${itemType(done).split(":")[1]}`);
    expect(itemType(done)).not.toBe(itemType(live("H")));
  });
});
