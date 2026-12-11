// What this app is: the build profile from the running bundle, or what this same build's own bundle said on an earlier launch, never another
// build's; the commit only when it is one; the server by its host alone.
import { describe, expect, it } from "vitest";
import { type BuildReadings, buildFacts, profileToRemember } from "./build-facts.ts";

/** A commit's 40 hex digits, of no particular commit. */
const COMMIT = "c0ffee".repeat(7).slice(0, 40);

const READINGS: BuildReadings = {
  platform: "ios",
  osVersion: "26.0",
  apiLevel: undefined,
  appVersion: "1.0.0",
  applicationId: "im.sylo.app",
  nativeBuild: "6",
  configVersion: "1.0.0",
  distribution: "app-store",
  bundleProfile: undefined,
  rememberedProfile: undefined,
  commit: COMMIT,
  env: "staging",
  update: { id: "a1b2c3d4-0000-4000-8000-000000000000", publishedAt: 1, isEmbedded: false, isEmergency: false, runtimeVersion: "abc", channel: "staging" },
  protocolMinor: 8,
  connectUrl: "wss://edge.staging.example.com/connect?x=1",
  reporting: "on",
};

describe("buildFacts", () => {
  it("names the profile the running bundle was made under", () => {
    const facts = buildFacts({ ...READINGS, bundleProfile: "testflight" });
    expect([facts.profile, facts.profileFrom]).toEqual(["testflight", "bundle"]);
    const review = buildFacts({ ...READINGS, bundleProfile: "review", update: { ...READINGS.update, channel: "review" } as BuildReadings["update"] });
    expect([review.profile, review.profileFrom, review.update?.channel]).toEqual(["review", "bundle", "review"]);
    expect(buildFacts({ ...READINGS, rememberedProfile: { build: "6", profile: "review" } }).profile).toBe("review");
  });

  it("takes a remembered profile only for the same native build", () => {
    expect(buildFacts({ ...READINGS, rememberedProfile: { build: "6", profile: "testflight" } }).profileFrom).toBe("remembered");
    const other = buildFacts({ ...READINGS, rememberedProfile: { build: "4", profile: "testflight" } });
    expect([other.profile, other.profileFrom]).toEqual([undefined, undefined]);
  });

  it("names no profile it doesn't know", () => {
    expect(buildFacts({ ...READINGS, bundleProfile: "preview" }).profile).toBeUndefined();
  });

  it("names production's store build, which no update ever replaces", () => {
    const facts = buildFacts({ ...READINGS, bundleProfile: "production" });
    expect([facts.profile, facts.profileFrom]).toEqual(["production", "bundle"]);
  });

  it("keeps a commit only when it is one, and the server's host alone", () => {
    expect(buildFacts(READINGS).commit).toBe(READINGS.commit);
    expect(buildFacts({ ...READINGS, commit: "not a commit" }).commit).toBeUndefined();
    expect(buildFacts(READINGS).server).toBe("edge.staging.example.com");
    expect(buildFacts({ ...READINGS, connectUrl: undefined }).server).toBeUndefined();
  });

  it("knows Sylo Dev by its application id alone", () => {
    expect(buildFacts({ ...READINGS, applicationId: "im.sylo.app.dev" }).isSyloDev).toBe(true);
    expect(buildFacts(READINGS).isSyloDev).toBe(false);
    expect(buildFacts({ ...READINGS, applicationId: undefined }).isSyloDev).toBe(false);
  });

  it("falls back to the config's version where there is no native app (the web)", () => {
    expect(buildFacts({ ...READINGS, appVersion: undefined, nativeBuild: undefined, configVersion: "1.0.0" }).appVersion).toBe("1.0.0");
  });
});

describe("profileToRemember", () => {
  it("remembers what a build's own bundle says, under its build number, once", () => {
    const own = { ...READINGS, bundleProfile: "play", nativeBuild: "12" };
    expect(profileToRemember(own)).toEqual({ build: "12", profile: "play" });
    expect(profileToRemember({ ...own, rememberedProfile: { build: "12", profile: "play" } })).toBeUndefined();
    expect(profileToRemember(READINGS)).toBeUndefined();
    expect(profileToRemember({ ...own, nativeBuild: undefined })).toBeUndefined();
  });
});
