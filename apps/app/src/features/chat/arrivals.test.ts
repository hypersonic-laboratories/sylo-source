import { describe, expect, it } from "vitest";
import { arrivedAtEnd, isHistoryLanding, writtenHere } from "./arrivals";
import type { ChatItem } from "./store";

const row = (id: string, kind: "user" | "sylo" = "sylo", more: object = {}) => ({ id, kind, ...more }) as unknown as ChatItem;

describe("what arrived at the end", () => {
  it("is every row before one was seen", () => {
    expect(arrivedAtEnd([row("a"), row("b")], undefined).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("is the rows after the last one seen", () => {
    expect(arrivedAtEnd([row("a"), row("b"), row("c")], "b").map((r) => r.id)).toEqual(["c"]);
  });

  it("is nothing for rows added above the last one seen", () => {
    expect(arrivedAtEnd([row("x"), row("y"), row("a"), row("b")], "b")).toEqual([]);
  });

  it("is nothing when the chat's rows were swapped for another run", () => {
    expect(arrivedAtEnd([row("m"), row("n")], "b")).toEqual([]);
  });
});

describe("what was written here", () => {
  it("is a person's row the live chat marks as sent from this device", () => {
    expect(writtenHere(row("u", "user", { delivery: "sending" }), true)).toBe(true);
    expect(writtenHere(row("u", "user", { pasted: {} }), true)).toBe(true);
  });

  it("is not a row that came already kept, or Sylo's", () => {
    expect(writtenHere(row("u", "user"), true)).toBe(false);
    expect(writtenHere(row("s", "sylo", { delivery: "sending" }), true)).toBe(false);
  });

  it("is every person's row in the sample chat", () => {
    expect(writtenHere(row("u", "user"), false)).toBe(true);
  });
});

describe("isHistoryLanding", () => {
  it("is a chat's history landing in one piece on a list that held nothing", () => {
    expect(isHistoryLanding([row("a"), row("b"), row("c")], undefined)).toBe(true);
  });
  it("is not the first message of an empty chat, nor your message and Sylo's reply", () => {
    expect(isHistoryLanding([row("a")], undefined)).toBe(false);
    expect(isHistoryLanding([row("a"), row("b")], undefined)).toBe(false);
  });
  it("is not rows arriving after one that was seen", () => {
    expect(isHistoryLanding([row("a"), row("b"), row("c")], "z")).toBe(false);
  });
});
