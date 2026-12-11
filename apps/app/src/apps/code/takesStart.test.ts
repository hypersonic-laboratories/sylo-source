import { describe, expect, it } from "vitest";

import { START_HELD_MS, takesStart } from "./model";

describe("a computer that takes a new session's first message", () => {
  const now = 10_000_000;
  it("takes it when it is up, or its presence is not heard yet", () => {
    expect(takesStart({ online: true, unheard: undefined, asleep: undefined, since: undefined }, now)).toBe(true);
    expect(takesStart({ online: false, unheard: true, asleep: undefined, since: undefined }, now)).toBe(true);
  });
  it("takes it for a few minutes after its link dropped: the message waits on the device and goes when it is back", () => {
    expect(takesStart({ online: false, unheard: undefined, asleep: undefined, since: now - 127_000 }, now)).toBe(true);
    expect(takesStart({ online: false, unheard: undefined, asleep: undefined, since: now - START_HELD_MS - 1 }, now)).toBe(false);
  });
  it("does not take it when it is asleep or was never heard", () => {
    expect(takesStart({ online: false, unheard: undefined, asleep: true, since: now - 1000 }, now)).toBe(false);
    expect(takesStart({ online: false, unheard: undefined, asleep: undefined, since: undefined }, now)).toBe(false);
  });
});
