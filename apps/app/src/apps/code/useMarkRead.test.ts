// What is read is stamped from the list's own times while the thread is on screen, and nothing while it is not or when it is left.
import { createElement } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

import { useReadState } from "./readState";
import { useMarkRead } from "./useMarkRead";

function Probe({ k, at }: { k: string; at: number | undefined }) {
  useMarkRead(k, at);
  return null;
}

beforeEach(() => useReadState.getState().clear());

describe("marking a session read", () => {
  it("stamps the session's own time while on screen, follows it, and stamps no clock of this device's when it is left", () => {
    const root = hookRoot();
    root.render(createElement(Probe, { k: "s1", at: 1_000 }));
    root.render(createElement(Probe, { k: "s1", at: 2_000 }));
    expect(useReadState.getState().read.s1).toBe(2_000);
    root.unmount();
    expect(useReadState.getState().read.s1).toBe(2_000);
  });

  it("stamps nothing for a thread that is mounted and never on screen, mounted or left", () => {
    const root = hookRoot();
    root.render(createElement(Probe, { k: "s2", at: undefined }));
    root.unmount();
    expect(useReadState.getState().read.s2).toBeUndefined();
  });
});

describe("the time a session is read up to", () => {
  it("is the later of the plane's time and the list's, so a list that runs ahead of the plane is read too", async () => {
    const { readTime } = await import("./useMarkRead");
    expect(readTime(1_000, 400_000)).toBe(400_000);
    expect(readTime(undefined, 5)).toBe(5);
    expect(readTime(undefined, undefined)).toBeUndefined();
  });
  it("clears the dot when the list's time is ahead of the plane's by more than the list's rounding", async () => {
    const { readTime } = await import("./useMarkRead");
    const { readUpTo, unread } = await import("./model");
    const s = { key: "s1", state: "waiting" as const, at: 10 * 60_000, readable: undefined, run: "r1" };
    useReadState.getState().begin(1);
    useReadState.getState().markRead("s1", 4 * 60_000);
    expect(unread(s, readUpTo(s, useReadState.getState().read.s1), false)).toBe(true);
    useReadState.getState().markRead("s1", readTime(4 * 60_000, s.at) as number);
    expect(unread(s, readUpTo(s, useReadState.getState().read.s1), false)).toBe(false);
  });
});
