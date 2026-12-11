// Words your Sylo sent into a session (capability `remote_by_sylo`): how the marks reach the rows, and that the thread keeps them with their lines.
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";

import { harnessOf } from "./harness";
import { createStamps, itemsOf } from "./items";
import { foldLines, type SyloMark } from "./model";
import { SENDING, TO } from "./row-fixtures";
import { sameWords } from "./sent";
import { landed, type Thread } from "./store";

const from = (more: Partial<WorkSource> = {}): WorkSource => ({ app: "chat", by: "sylo", ...more });

describe("the marks reach the right row", () => {
  const lines = ["says: Ready.", "you said: Run the tests again", "says: Running them.", "you said: Thanks"];
  it("marks the you row of the marked line and no other (guard 2b, model)", () => {
    const marks: SyloMark[] = [{ line: 1, from: from({ seq: 9 }) }];
    const rows = foldLines(lines, { harness: "claude", working: false, bySylo: marks });
    const you = rows.filter((r) => r.kind === "you");
    expect(you.map((r) => (r.kind === "you" ? r.bySylo !== undefined : false))).toEqual([true, false]);
    expect(you[0]?.kind === "you" ? you[0].bySylo : undefined).toEqual({ from: from({ seq: 9 }) });
  });
  it("counts a mark from the thread's top, so lines read in above never move it", () => {
    const rows = foldLines(lines, { harness: "claude", working: false, from: -4, bySylo: [{ line: -3 }] });
    const you = rows.filter((r) => r.kind === "you");
    expect(you.map((r) => r.kind === "you" && r.bySylo !== undefined)).toEqual([true, false]);
    expect(you[0]?.kind === "you" ? you[0].bySylo : undefined).toEqual({});
  });
  it("never marks words sent from this device", () => {
    const rows = foldLines([], {
      harness: "claude",
      working: false,
      bySylo: [{ line: 0 }],
      sent: [{ id: "a", text: "Run it", after: 0, to: TO, state: SENDING }],
    });
    expect(rows.every((r) => r.kind !== "you" || r.bySylo === undefined)).toBe(true);
  });
  it("shows a lab Sylo's words without the [From <name>] they open with, and a person's words as they are", () => {
    const tagged = ["you said: [From Maxi] Run the tests again", "says: ok", "you said: [From Maxi] I typed this myself"];
    const rows = foldLines(tagged, { harness: "claude", working: false, bySylo: [{ line: 0 }] });
    const text = rows.filter((r) => r.kind === "you").map((r) => (r.kind === "you" ? r.text : ""));
    expect(text).toEqual(["Run the tests again", "[From Maxi] I typed this myself"]);
  });
  it("reaches the chat's item as the one optional member", () => {
    const rows = foldLines(lines, { harness: "claude", working: false, bySylo: [{ line: 1, from: from({ seq: 9 }) }] });
    const items = itemsOf(rows, { state: "ended", stamps: createStamps(() => 1, 0, 0) });
    const users = items.filter((it) => it.kind === "user");
    expect(users.map((it) => it.bySylo)).toEqual([{ from: from({ seq: 9 }) }, undefined]);
  });
});

const blank: Thread = {
  lines: [],
  cursor: 0,
  more: false,
  sent: [],
  markers: [],
  loaded: false,
  asking: false,
  final: false,
  baseline: 0,
  top: 0,
  settled: false,
  loadedAt: 0,
  earlier: [],
  earlierDone: true,
  hasEarlier: false,
  paging: false,
  earlierHas: false,
  earlierTop: 0,
  tasks: [],
};
const how = (fromEnd: boolean) => ({ fromEnd, unfollowable: false, parse: harnessOf("claude").parse });
const page = (lines: string[], bySylo?: { at: number }[], more = false) => ({
  lines,
  cursor: lines.length,
  state: "working" as const,
  more,
  ...(bySylo ? { bySylo } : {}),
});

describe("the thread keeps the marks with their lines", () => {
  it("holds a first read's marks, then a read on from the cursor adds its own after the lines held", () => {
    const first = landed(blank, page(["says: a", "you said: x"], [{ at: 1 }]), how(true));
    expect(first.syloSaid).toEqual([{ line: 1 }]);
    const next = landed(first, page(["says: b", "you said: y"], [{ at: 1 }]), how(false));
    expect(next.syloSaid).toEqual([{ line: 1 }, { line: 3 }]);
    // marks follow their lines: the second 'you' row is line 3 of the count
    const rows = foldLines(next.lines, { harness: "claude", working: false, from: next.top, bySylo: next.syloSaid ?? [] });
    expect(rows.filter((r) => r.kind === "you").map((r) => r.kind === "you" && r.bySylo !== undefined)).toEqual([true, true]);
  });
  it("drops the marks of lines a fresh read from the end replaces", () => {
    const held = landed(blank, page(["you said: old"], [{ at: 0 }]), how(true));
    const fresh = landed(held, page(["you said: new"]), how(true));
    expect(fresh.syloSaid).toEqual([]);
  });
  it("leaves the marks alone when a read brings nothing", () => {
    const held = landed(blank, page(["you said: x"], [{ at: 0 }]), how(true));
    expect(landed(held, page([]), how(false)).syloSaid).toEqual([{ line: 0 }]);
  });
});

describe("one function matches the words, for the edge and the app", () => {
  it("is the protocol's", () => {
    expect(sameWords("Run   the tests again", "Run the tests again")).toBe(true);
    expect(sameWords("Run the tests again and then the lints", "Run the tests…")).toBe(true);
    expect(sameWords("a", "b")).toBe(false);
  });
});
