// The device and OS the log says it comes from: a printable model and an OS code.
import { describe, expect, it } from "vitest";
import { asCode, deviceFacts } from "./device-facts.ts";

describe("deviceFacts", () => {
  it("names an Android phone by its model and API level", () => {
    expect(deviceFacts({ platform: "android", model: "Pixel 7 Pro", platformVersion: 34, osName: "Android", osVersion: "14" })).toEqual({
      model: "Pixel 7 Pro",
      os: "android-34",
    });
  });

  it("names an iPhone by its version string", () => {
    expect(deviceFacts({ platform: "ios", model: "iPhone 15 Pro", platformVersion: "17.4", osName: "iOS", osVersion: "17.4" })).toEqual({
      model: "iPhone 15 Pro",
      os: "ios-17.4",
    });
  });

  it("names a browser by the system it runs on, and has no model where none is given", () => {
    expect(deviceFacts({ platform: "web", model: null, platformVersion: undefined, osName: "Mac OS", osVersion: "14.4.1" })).toEqual({ os: "Mac_OS-14.4.1" });
    expect(deviceFacts({ platform: "web", model: undefined, platformVersion: undefined, osName: undefined, osVersion: undefined })).toEqual({ os: "web" });
  });

  it("holds the model to printable ASCII of at most 64 characters", () => {
    expect(deviceFacts({ platform: "android", model: "Gerät\u0007 X".padEnd(100, "y"), platformVersion: 34, osName: null, osVersion: null }).model).toMatch(
      /^[\x20-\x7e]{1,64}$/,
    );
  });
});

describe("asCode", () => {
  it("makes anything a code of letters, digits and _ . : -", () => {
    expect(asCode(" Pixel 7 / Pro ")).toBe("Pixel_7_Pro");
    expect(asCode("1.4.0")).toBe("1.4.0");
    expect(asCode("x".repeat(100))).toHaveLength(64);
  });
});
