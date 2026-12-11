// The unread dot: kept per session, latest wins, and a session never opened on this device is unread once a reply lands after the first list it saw.
import { beforeEach, describe, expect, it } from "vitest";

import { readUpTo, unread } from "./model";
import { boundedRead, isKeptRead, KEEP_READ, readAtOf, useReadState } from "./readState";

beforeEach(() => useReadState.getState().clear());

const waiting = (at: number, run?: string) => ({ key: "s1", state: "waiting" as const, at, readable: undefined, run });

describe("what the person has read", () => {
  it("says nothing before this device has seen a list, and counts what is quieter than the first one as read", () => {
    expect(readAtOf(useReadState.getState(), "s1")).toBeUndefined();
    useReadState.getState().begin(1_000_000);
    useReadState.getState().begin(9_000_000);
    expect(readAtOf(useReadState.getState(), "s1")).toBe(1_000_000);
    expect(unread(waiting(900_000), readUpTo(waiting(900_000), readAtOf(useReadState.getState(), "s1")), false)).toBe(false);
  });

  it("calls a session never opened here unread when a reply lands after the first list", () => {
    useReadState.getState().begin(1_000_000);
    const s = waiting(1_000_000 + 5 * 60_000);
    expect(unread(s, readUpTo(s, readAtOf(useReadState.getState(), "s1")), false)).toBe(true);
  });

  it("keeps the latest stamp and is read again only by a later one", () => {
    useReadState.getState().begin(1);
    useReadState.getState().markRead("s1", 5_000);
    useReadState.getState().markRead("s1", 3_000);
    expect(readAtOf(useReadState.getState(), "s1")).toBe(5_000);
    expect(unread(waiting(4_000, "r1"), readUpTo({ run: "r1" }, readAtOf(useReadState.getState(), "s1")), false)).toBe(false);
    expect(unread(waiting(6_000, "r1"), readUpTo({ run: "r1" }, readAtOf(useReadState.getState(), "s1")), false)).toBe(true);
  });

  it("keeps the newest stamps only, and reads back only its own shape", () => {
    const many = Object.fromEntries(Array.from({ length: KEEP_READ + 10 }, (_, i) => [`s${i}`, i]));
    const kept = boundedRead(many);
    expect(Object.keys(kept)).toHaveLength(KEEP_READ);
    expect(kept.s0).toBeUndefined();
    expect(isKeptRead({ v: 1, baseline: 1, read: { a: 2 } })).toBe(true);
    expect(isKeptRead({ v: 1, baseline: 1, read: { a: "2" } })).toBe(false);
    expect(isKeptRead({ v: 2, baseline: 1, read: {} })).toBe(false);
  });
});
