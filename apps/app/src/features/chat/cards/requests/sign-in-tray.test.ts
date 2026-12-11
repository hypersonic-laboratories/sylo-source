import { describe, expect, it } from "vitest";

import { trayLine } from "./sign-in-tray.ts";

describe("the tray's line when no login is offered", () => {
  it("names a step that asks for the email or username alone in its own words, and a password's field as it did", () => {
    const quiet = { isCode: false, site: "example.com", chosenUnseen: false, why: undefined };
    expect(trayLine({ ...quiet, isUsername: true })).toBe("No login saved for example.com has an email or username.");
    expect(trayLine(quiet)).toBe("No saved login for example.com.");
    expect(trayLine({ ...quiet, isUsername: true, why: "Unlock first." })).toBe("Unlock first.");
  });
});
