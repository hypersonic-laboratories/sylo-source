import { describe, expect, it } from "vitest";

import type { Hit } from "../chat/search/model";
import { answerOf } from "./answer";

const hit = (seq: number): Hit => ({ seq, at: seq, from: "person", excerpt: "x", marks: [[0, 1]] });

describe("answerOf", () => {
  it("is loading until the answer comes", () => {
    expect(answerOf({ kind: "idle" })).toEqual({ status: "loading" });
    expect(answerOf({ kind: "loading", query: "a" })).toEqual({ status: "loading" });
  });
  it("is the hits, and says when your Sylo could look further back", () => {
    const answer = answerOf({ kind: "results", query: "a", hits: [hit(2), hit(1)], next: 1, more: "idle" });
    expect(answer).toMatchObject({ status: "ready", more: true, next: 1, paging: "idle" });
    expect(answerOf({ kind: "results", query: "a", hits: [hit(2)], more: "idle" })).not.toHaveProperty("more");
  });
  it("is ready with no rows for a search that found nothing, and still offers older ones", () => {
    expect(answerOf({ kind: "empty", query: "a" })).toMatchObject({ status: "ready", rows: [] });
    expect(answerOf({ kind: "empty", query: "a", next: 5 })).toMatchObject({ status: "ready", rows: [], more: true });
  });
  it("is a failure for a search that could not be made", () => {
    expect(answerOf({ kind: "offline", query: "a" })).toEqual({ status: "failed", why: "offline" });
    expect(answerOf({ kind: "later", query: "a" })).toEqual({ status: "failed", why: "later" });
    expect(answerOf({ kind: "unsupported", query: "a" })).toEqual({ status: "failed", why: "unsupported" });
  });
});
