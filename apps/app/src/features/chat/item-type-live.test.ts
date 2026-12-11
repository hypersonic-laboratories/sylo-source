// A reply being written has a size class of its own (./item-type.ts), and what is measured of it is no measure of finished replies.
import { beforeEach, describe, expect, it } from "vitest";
import { forgetMeasured, itemType, noteMeasured } from "./item-type";
import type { ChatItem } from "./store";

const words = (n: number) => "w".repeat(n);
const asst = (text: string, textDone: boolean) => ({ id: "x", kind: "assistant", text, textDone }) as unknown as ChatItem;

beforeEach(forgetMeasured);

describe("a reply being written is no measure of finished replies", () => {
  it("a measured live reply leaves a long finished one to its own step, not the live reply's", () => {
    noteMeasured(asst(words(900), false));
    // nothing of finished replies has been measured: a long one keeps its own step, it is not pulled to the 900-character live one
    const own = itemType(asst(words(3000), true));
    forgetMeasured();
    expect(itemType(asst(words(3000), true))).toBe(own);
    noteMeasured(asst(words(900), false));
    expect(itemType(asst(words(3000), true))).toBe(own);
  });

  it("the live reply becomes a finished type at textDone, keeping its id (one row, a new estimate class)", () => {
    const live = asst(words(500), false);
    const final = { ...live, textDone: true } as ChatItem;
    expect(itemType(live)).toBe("assistant:live");
    expect(itemType(final)).not.toBe("assistant:live");
  });
});
