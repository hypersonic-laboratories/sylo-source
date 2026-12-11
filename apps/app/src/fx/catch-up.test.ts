import { describe, expect, it } from "vitest";

import { BURST, LAG, takesVeil } from "./catch-up";

const chunk = { animate: true, ending: false, lag: 40, added: 60 };

describe("the catch-up rule", () => {
  it("fades a chunk that is painted soon after it grew", () => {
    expect(takesVeil(chunk)).toBe(true);
  });

  it("snaps words in that are painted more than 350 ms after they grew (a stalled thread)", () => {
    expect(takesVeil({ ...chunk, lag: LAG })).toBe(true);
    expect(takesVeil({ ...chunk, lag: LAG + 1 })).toBe(false);
  });

  it("snaps a lump in: more than 240 characters in one commit are a catch-up, not a chunk", () => {
    expect(takesVeil({ ...chunk, added: BURST })).toBe(true);
    expect(takesVeil({ ...chunk, added: BURST + 1 })).toBe(false);
  });

  it("fades the word the stream held back on its last commit, whatever the lag", () => {
    expect(takesVeil({ animate: false, ending: true, lag: 5000, added: 6 })).toBe(true);
  });

  it("fades nothing when motion is off or the reply is whole", () => {
    expect(takesVeil({ ...chunk, animate: false })).toBe(false);
  });
});
