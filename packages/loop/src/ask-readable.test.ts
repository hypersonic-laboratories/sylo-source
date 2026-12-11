import { describe, expect, it } from "vitest";
import { type Answered, askReadable } from "./ask-readable.ts";

interface Reply extends Answered {
  readonly note?: string;
}

const text = (value: string): Reply => ({ text: value, costUsd: 0.01 });
const read = (reply: Reply): string | undefined => (reply.text === "good" ? "read" : undefined);

describe("askReadable", () => {
  it("makes one call when the first answer reads", async () => {
    let calls = 0;
    const run = await askReadable({
      call: async () => {
        calls += 1;
        return text("good");
      },
      read,
    });
    expect(run).toMatchObject({ value: "read", calls: 1, refused: false });
    expect(calls).toBe(1);
  });

  it("asks once more when the answer does not read, and no more however it goes", async () => {
    const tries: string[] = [];
    const run = await askReadable({
      call: async (attempt) => {
        tries.push(attempt);
        return text("bad");
      },
      read,
    });
    expect(tries).toEqual(["first", "again"]);
    expect(run).toMatchObject({ value: undefined, calls: 2, refused: true });
  });

  it("reads the second answer when the first was refused", async () => {
    const run = await askReadable({ call: async (attempt) => text(attempt === "first" ? "bad" : "good"), read });
    expect(run).toMatchObject({ value: "read", calls: 2, refused: true });
  });

  it("asks again after a reply cut off at its limit, but not after a call that gave nothing", async () => {
    const cut = await askReadable({ call: async (attempt) => (attempt === "first" ? { answered: true, costUsd: 0.01 } : text("good")), read });
    expect(cut).toMatchObject({ value: "read", calls: 2 });
    let calls = 0;
    const failed = await askReadable({
      call: async () => {
        calls += 1;
        return undefined;
      },
      read,
    });
    expect(failed).toMatchObject({ value: undefined, calls: 1, refused: false });
    expect(calls).toBe(1);
  });

  it("asks again after a call that gave nothing when the caller says a lost answer is worth it", async () => {
    const run = await askReadable({ call: async (attempt) => (attempt === "first" ? { costUsd: 0 } : text("good")), read, again: "failed" });
    expect(run).toMatchObject({ value: "read", calls: 2 });
  });

  it("keeps the first answer when the second try gives nothing, and takes the second when it gave something", async () => {
    const lost = await askReadable({ call: async (attempt) => (attempt === "first" ? text("bad") : undefined), read });
    expect(lost).toMatchObject({ value: undefined, calls: 2, answer: { text: "bad" } });
    const empty = await askReadable({ call: async (attempt) => (attempt === "first" ? text("bad") : { costUsd: 0 }), read, again: "failed" });
    expect(empty.answer).toMatchObject({ text: "bad" });
    const other = await askReadable({ call: async (attempt) => text(attempt === "first" ? "bad" : "worse"), read });
    expect(other.answer).toMatchObject({ text: "worse" });
    const none = await askReadable({ call: async () => undefined, read, again: "failed" });
    expect(none.answer).toBeUndefined();
  });

  it("books every answer, and asks the second try's permission only once the first is refused", async () => {
    const booked: string[] = [];
    let asked = 0;
    const good = await askReadable({
      call: async () => text("good"),
      read,
      booked: (_answer, attempt) => void booked.push(attempt),
      may: () => {
        asked += 1;
        return true;
      },
    });
    expect(good.calls).toBe(1);
    expect(asked).toBe(0);
    const bad = await askReadable({
      call: async () => text("bad"),
      read,
      booked: (_answer, attempt) => void booked.push(attempt),
      may: () => false,
    });
    expect(bad).toMatchObject({ value: undefined, calls: 1, refused: true });
    expect(booked).toEqual(["first", "first"]);
  });
});
