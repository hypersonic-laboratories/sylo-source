// Whose work a look routine counts as: outside content, so that no pre-approval covers it.
import { describe, expect, it } from "vitest";
import { startedBy } from "./look-gate.ts";

describe("whose work a look routine counts as", () => {
  it("is outside content, so that no pre-approval covers it; a routine the person signed is theirs, until it follows a skill", () => {
    expect(startedBy(true, () => false)()).toBe("outside");
    expect(startedBy(true, () => true)()).toBe("outside");
    expect(startedBy(false, () => false)()).toBe("person");
    expect(startedBy(false, () => true)()).toBe("outside");
  });
});
