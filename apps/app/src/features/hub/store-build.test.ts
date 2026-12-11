import { describe, expect, it } from "vitest";

import { isStoreBuild } from "./store-build";

const none = { marker: undefined, bundleProfile: undefined, remembered: undefined, kept: false };

describe("a store build", () => {
  it("is known from eas.json's marker in its own bundle", () => {
    expect(isStoreBuild({ ...none, marker: "1" })).toBe(true);
    expect(isStoreBuild({ ...none, marker: "0" })).toBe(false);
  });

  it("is known from the profile the bundle names, and from the one an earlier launch kept when an update brought the bundle", () => {
    for (const profile of ["testflight", "play", "review"]) {
      expect(isStoreBuild({ ...none, bundleProfile: profile })).toBe(true);
      expect(isStoreBuild({ ...none, remembered: { profile } })).toBe(true);
    }
    expect(isStoreBuild({ ...none, bundleProfile: "staging", remembered: { profile: "play" } })).toBe(false);
    expect(isStoreBuild({ ...none, remembered: { profile: "staging" } })).toBe(false);
  });

  it("is known from the marker an earlier launch kept, for a build that never named its profile", () => {
    expect(isStoreBuild({ ...none, kept: true })).toBe(true);
    expect(isStoreBuild({ ...none, kept: true, bundleProfile: "staging" })).toBe(false);
  });

  it("is not a staging or development build, which knows no profile", () => {
    expect(isStoreBuild(none)).toBe(false);
  });
});
