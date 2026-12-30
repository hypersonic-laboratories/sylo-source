// What a person's own object decides about their chats with nothing at hand but what it was told (./own-rules.ts): which pass is due, against the spec's own vectors
// (docs/specs/chats/v1.vectors.json), what is unread, and the number a pause goes by.
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile } from "@sylo/vectors/vectors";
import { describe, expect, it, test } from "vitest";
import chats from "../../../../docs/specs/chats/v1.vectors.json?raw";
import { againAt, passKind, pauseAt, type Span, unreadOf } from "./own-rules.ts";

const file = parseVectorFile(chats, "chats", 1);
const cases = file.cases.filter(({ operation }) => operation === "pass_kind");

describe("pass_kind, the chats spec's vectors", () => {
  test.for(cases)("$id", (vector) => {
    const { inputs } = vector;
    const fact = (name: string): boolean => {
      const value = inputs.get(name);
      if (typeof value !== "boolean") {
        throw new Error(`${name} is no fact`);
      }
      return value;
    };
    // Where the person's Sylo lives is still an input, handed over as it is, and counts for nothing from 1.6 (rule 7); so does `full` from 1.7, which stands for
    // a full device or a listed web device, as every asker is once rule 6's steps 3 and 4 passed.
    const facts = {
      full: fact("full"),
      contact: fact("contact"),
      restricted: fact("restricted"),
      terms: fact("terms"),
      home: fact("home"),
      listed: fact("listed"),
    };
    // No case holds a device that is neither: it failed rule 6's step 3, and never asks for a pass.
    expect(facts.full).toBe(true);
    const kind = passKind(facts);
    expect(kind).toBe("expected" in vector ? vector.expected.get("can") : vector.error);
  });

  it("runs every case this runner claims", () => {
    expect(cases.map(({ id }) => id)).toEqual(claimedCases(coverage, "own object of chats (apps/edge)", file));
  });
});

describe("what is unread (rules 25 and 29)", () => {
  const span = (from: number, to: number): Span => ({ from: { seq: from, count: from }, to: { seq: to, count: to } });

  it("is what the other person wrote after the read mark, without what came while the two weren't linked", () => {
    expect(unreadOf(10, 4, [])).toBe(6);
    expect(unreadOf(10, 4, [span(5, 8)])).toBe(3);
    // Read up to the middle of a span, past it, and before two.
    expect(unreadOf(10, 6, [span(5, 8)])).toBe(2);
    expect(unreadOf(10, 9, [span(5, 8)])).toBe(1);
    expect(unreadOf(20, 0, [span(2, 5), span(8, 18)])).toBe(7);
    // A mark that names more than was heard of: the bell is still to come.
    expect(unreadOf(3, 7, [])).toBe(0);
  });
});

describe("the number of a pause (rule 17)", () => {
  it("is the head's own, and only the first head that says otherwise is news", () => {
    const first = pauseAt(undefined, false, 3);
    expect(first).toEqual({ paused: false, changed: 3, head: 3 });
    expect(pauseAt(first, false, 3)).toBe(first);
    expect(pauseAt(first, false, 4)).toEqual({ paused: false, changed: 3, head: 4 });
    expect(pauseAt(first, true, 5)).toEqual({ paused: true, changed: 5, head: 5 });
  });

  it("is always above the one before where it changes, though the chain gave way to one with fewer heads", () => {
    const paused = pauseAt(pauseAt(undefined, false, 3), true, 9);
    expect(pauseAt(paused, false, 4)).toEqual({ paused: false, changed: 10, head: 10 });
    expect(pauseAt(paused, true, 4)).toBe(paused);
  });
});

describe("what is told again", () => {
  it("waits longer each time, an hour at the most", () => {
    expect([0, 1, 2, 11, 12, 400].map((tries) => againAt(0, tries))).toEqual([1000, 2000, 4000, 2_048_000, 3_600_000, 3_600_000]);
  });
});
