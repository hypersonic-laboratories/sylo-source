// What a change makes of a setting, and whether a topic can join the list (./change): every answer is the protocol's own check's, so
// these hold the app to the limits by the protocol's constants and never by a number written here.
import { DEFAULT_KEEPING, type KeepingSetting, MAX_LEFT_OUT, MAX_LEFT_OUT_BYTES, MAX_LEFT_OUT_TOPIC } from "@sylo/protocol/client/keeping";
import { describe, expect, it } from "vitest";

import { addProblem, isAlreadySo, isFull, settingAfter } from "./change";

const HEALTH: KeepingSetting = { remember: true, say: true, leaveOut: ["health"] };
/** A topic of `length` characters that starts with `start`. */
const long = (start: string, length: number = MAX_LEFT_OUT_TOPIC): string => start.padEnd(length, "x");

describe("whether a topic can join the list", () => {
  it("takes a topic as it would be kept, and says why one can't be", () => {
    expect(addProblem([], "health")).toBeUndefined();
    expect(addProblem([], "  My   Health ")).toBeUndefined();
    expect(addProblem([], "")).toBe("topic_empty");
    expect(addProblem([], " \n ")).toBe("topic_empty");
    expect(addProblem([], long("a"))).toBeUndefined();
    expect(addProblem([], long("a", MAX_LEFT_OUT_TOPIC + 1))).toBe("topic_too_long");
    expect(addProblem([], "Dr. Patel")).toBe("topic_characters");
    expect(addProblem(["health"], "Health")).toBe("topic_twice");
    expect(addProblem(["my sister's"], "my sister’s")).toBe("topic_twice");
  });

  it("refuses a topic for a list that holds as many as it may, or has no room for one this long", () => {
    const many = Array.from({ length: MAX_LEFT_OUT }, (_, i) => `t${i}`);
    expect(addProblem(many, "one")).toBe("too_many");
    expect(addProblem(many.slice(1), "one")).toBeUndefined();
    const rooms = MAX_LEFT_OUT_BYTES / MAX_LEFT_OUT_TOPIC;
    const most = Array.from({ length: rooms - 1 }, (_, i) => long(`${i}`));
    // room for one more as long as a topic may be, and for nothing after it
    expect(addProblem(most, long("z"))).toBeUndefined();
    expect(addProblem([...most, long("z")], "a")).toBe("too_long_together");
    // a letter of several bytes fills it sooner than its count of characters says
    expect(addProblem(most, long("é"))).toBe("too_long_together");
  });
});

describe("whether the list is full", () => {
  it("is not while the shortest topic would still fit", () => {
    expect(isFull([])).toBe(false);
    expect(isFull(Array.from({ length: MAX_LEFT_OUT - 1 }, (_, i) => `t${i}`))).toBe(false);
    // one byte of room left is room
    const rooms = MAX_LEFT_OUT_BYTES / MAX_LEFT_OUT_TOPIC;
    const most = Array.from({ length: rooms - 1 }, (_, i) => long(`${i}`));
    expect(isFull([...most, long("z", MAX_LEFT_OUT_TOPIC - 1)])).toBe(false);
  });

  it("is when it holds as many topics as it may, and when its topics are as long as they may be together, whatever their count", () => {
    expect(isFull(Array.from({ length: MAX_LEFT_OUT }, (_, i) => `t${i}`))).toBe(true);
    const rooms = MAX_LEFT_OUT_BYTES / MAX_LEFT_OUT_TOPIC;
    const full = Array.from({ length: rooms }, (_, i) => long(`${i}`));
    expect(full.length).toBeLessThan(MAX_LEFT_OUT);
    expect(isFull(full)).toBe(true);
  });

  it("is asked with a topic the list doesn't hold, so a list of single letters isn't taken for a full one", () => {
    const letters = Array.from("abcdefg").slice(0, MAX_LEFT_OUT - 1);
    expect(isFull(letters)).toBe(false);
    expect(isFull(letters.map((letter) => letter.toUpperCase()))).toBe(false);
    // and a full list that holds the first letter asked with is still full
    const rooms = MAX_LEFT_OUT_BYTES / MAX_LEFT_OUT_TOPIC;
    const packed = [...Array.from({ length: rooms - 1 }, (_, i) => long(`${i}`)), long("z", MAX_LEFT_OUT_TOPIC - 1), "a"];
    expect(packed.length).toBeLessThan(MAX_LEFT_OUT);
    expect(isFull(packed)).toBe(true);
    // there are more letters to ask with than the list can hold topics
    expect("abcdefghijklmnopqrstuvwxyz".length).toBeGreaterThan(MAX_LEFT_OUT);
  });
});

describe("what a change makes of a setting", () => {
  it("is the whole setting, with the one thing changed", () => {
    expect(settingAfter(HEALTH, { kind: "remember", on: false })).toEqual({ setting: { remember: false, say: true, leaveOut: ["health"] } });
    expect(settingAfter(HEALTH, { kind: "say", on: false })).toEqual({ setting: { remember: true, say: false, leaveOut: ["health"] } });
    expect(settingAfter(HEALTH, { kind: "leave", topic: " work   gossip " })).toEqual({
      setting: { remember: true, say: true, leaveOut: ["health", "work gossip"] },
    });
    expect(settingAfter(HEALTH, { kind: "allow", topic: "health" })).toEqual({ setting: { remember: true, say: true, leaveOut: [] } });
  });

  it("is nothing where nothing would change, and a problem where the topic can't be kept", () => {
    expect(settingAfter(HEALTH, { kind: "remember", on: true })).toBeUndefined();
    expect(settingAfter(HEALTH, { kind: "say", on: true })).toBeUndefined();
    expect(settingAfter(HEALTH, { kind: "allow", topic: "money" })).toBeUndefined();
    // a topic is taken off as it is kept, to the letter: another case names no topic of the list
    expect(settingAfter(HEALTH, { kind: "allow", topic: "Health" })).toBeUndefined();
    expect(settingAfter(HEALTH, { kind: "leave", topic: "HEALTH" })).toEqual({ problem: "topic_twice" });
    expect(settingAfter(HEALTH, { kind: "leave", topic: "" })).toEqual({ problem: "topic_empty" });
  });

  it("set again is the setting as it is, also when that is the one nothing was ever set over", () => {
    expect(settingAfter(HEALTH, { kind: "again" })).toEqual({ setting: HEALTH });
    expect(settingAfter(DEFAULT_KEEPING, { kind: "again" })).toEqual({ setting: DEFAULT_KEEPING });
  });

  it("never changes the setting it was handed", () => {
    const before: KeepingSetting = Object.freeze({ remember: true, say: true, leaveOut: Object.freeze(["health"]) as readonly string[] });
    settingAfter(before, { kind: "leave", topic: "money" });
    settingAfter(before, { kind: "allow", topic: "health" });
    expect(before).toEqual(HEALTH);
  });
});

describe("whether a setting already reads as a change asks", () => {
  it("goes by the one thing asked, whatever else the setting holds", () => {
    const now: KeepingSetting = { remember: false, say: true, leaveOut: ["health", "My ex"] };
    expect(isAlreadySo(now, { kind: "remember", on: false })).toBe(true);
    expect(isAlreadySo(now, { kind: "remember", on: true })).toBe(false);
    expect(isAlreadySo(now, { kind: "say", on: true })).toBe(true);
    expect(isAlreadySo(now, { kind: "say", on: false })).toBe(false);
    // a topic as it would be kept, and as it is kept: another spelling of it is another topic's doing
    expect(isAlreadySo(now, { kind: "leave", topic: "  My  ex " })).toBe(true);
    expect(isAlreadySo(now, { kind: "leave", topic: "my ex" })).toBe(false);
    expect(isAlreadySo(now, { kind: "leave", topic: "money" })).toBe(false);
    expect(isAlreadySo(now, { kind: "allow", topic: "money" })).toBe(true);
    expect(isAlreadySo(now, { kind: "allow", topic: "health" })).toBe(false);
    // set again: there is a setting to read
    expect(isAlreadySo(now, { kind: "again" })).toBe(true);
  });
});
