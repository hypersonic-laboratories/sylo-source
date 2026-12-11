import { describe, expect, it } from "vitest";

import { noteSentences } from "./note-lines";

describe("noteSentences", () => {
  it("gives each sentence of the honest line a row of its own", () => {
    expect(noteSentences("You send it from Messages. Sylo can’t send texts or see your messages.")).toEqual([
      "You send it from Messages.",
      "Sylo can’t send texts or see your messages.",
    ]);
  });

  it("keeps a number with a point in it whole", () => {
    expect(noteSentences("Calls go from your phone. Dial (416) 555-0118 there, or pay $142.18 first.")).toEqual([
      "Calls go from your phone.",
      "Dial (416) 555-0118 there, or pay $142.18 first.",
    ]);
  });

  it("is one row for one sentence", () => {
    expect(noteSentences("  You make the call from your phone.  ")).toEqual(["You make the call from your phone."]);
  });
});
