// What a browser's sign-in page says once its login ended: a sentence for each way it can end there, and none for the person's own log-out.
import { describe, expect, it } from "vitest";
import { loginEndLine } from "./login-words.ts";

describe("the sign-in page after a login ended", () => {
  it("says how it ended, in this browser's own words", () => {
    expect(loginEndLine({ reason: "ended" })).toContain("another of your devices");
    expect(loginEndLine({ reason: "expired" })).toContain("time ran out");
    // a rotation ends a browser's login the same way, and a browser can't tell the two apart: the line names both
    expect(loginEndLine({ reason: "removed" })).toContain("was removed");
    expect(loginEndLine({ reason: "removed" })).toContain("Remove and lock out");
    expect(loginEndLine({ reason: "refused", code: "cancelled" })).toContain("stopped working");
    expect(loginEndLine({ reason: "lost" })).toContain("site data");
  });

  it("says nothing of a log-out the person made, or with no login before", () => {
    expect(loginEndLine({ reason: "signed_out" })).toBeUndefined();
    expect(loginEndLine(undefined)).toBeUndefined();
  });

  it("never repeats what a refusal's code says", () => {
    expect(loginEndLine({ reason: "refused", code: "unknown_key" })).toBe(loginEndLine({ reason: "refused", code: "cancelled" }));
  });
});
