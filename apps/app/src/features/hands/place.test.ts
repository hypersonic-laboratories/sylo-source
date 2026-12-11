import { describe, expect, it } from "vitest";

import { homePlace } from "./place";

const devices = [
  { id: "mac-id", name: "This Mac", isThis: true },
  { id: "bison-id", name: "Bison on macOS 27", isThis: false },
];

describe("what the menu bar is told of the home computer", () => {
  it("names another computer by the device list, up to what it runs on", () => {
    expect(homePlace("bison-id", devices)).toEqual({ device: "bison-id", name: "Bison" });
  });

  it("says nothing for a Sylo in the cloud, an unlisted computer or this one (the host knows its own)", () => {
    expect(homePlace(undefined, devices)).toBeUndefined();
    expect(homePlace("unlisted", devices)).toBeUndefined();
    expect(homePlace("mac-id", devices)).toBeUndefined();
    expect(homePlace("bison-id", [])).toBeUndefined();
  });
});
