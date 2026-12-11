// What a device that can't confirm the person says, by the kind of device it is.
import { describe, expect, it } from "vitest";

import { checkNotice, unableNext, unableToSave } from "./unable.ts";

describe("what a device with no check says", () => {
  it("names Touch ID, Windows Hello or a password on the desktop, not a browser's passkey", () => {
    expect(unableNext("desktop")).toContain("Touch ID");
    expect(unableNext("desktop")).not.toContain("browser");
    expect(unableToSave("desktop")).toContain("try again");
    expect(unableNext("web")).toContain("browser");
  });
});

describe("a device check that did not pass", () => {
  it("is always told, and a cancelled or timed-out prompt says nothing was saved and the details are still there", () => {
    for (const result of ["failed", "cancelled", "unable"] as const) {
      const words = checkNotice(result, "android");
      expect(words.length).toBeGreaterThan(0);
      expect(words).not.toContain("\u2014");
      expect(words.toLowerCase()).toMatch(/not saved|nothing was saved/);
    }
    expect(checkNotice("cancelled", "android")).toContain("still here");
    expect(checkNotice("unable", "ios")).toBe(unableToSave("ios"));
  });
});
