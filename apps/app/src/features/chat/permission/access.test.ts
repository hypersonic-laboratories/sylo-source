import { describe, expect, test } from "vitest";
import { locationPress } from "./access";

describe("locationPress", () => {
  test("asks while the phone will still show its prompt, opens the phone's settings once it will not, and does nothing once it is on or unreadable", () => {
    expect(locationPress({ state: "undetermined", canAskAgain: true })).toBe("ask");
    expect(locationPress({ state: "denied", canAskAgain: true })).toBe("ask");
    expect(locationPress({ state: "denied", canAskAgain: false })).toBe("settings");
    expect(locationPress({ state: "granted", canAskAgain: true })).toBeUndefined();
    expect(locationPress(undefined)).toBeUndefined();
  });
});
