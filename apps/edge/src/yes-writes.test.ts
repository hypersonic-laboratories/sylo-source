// What the edge keeps of Sylo's last reply in a thread: the seqs it wrote and whether each was clean.
import { describe, expect, it } from "vitest";
import { YesWrites } from "./yes-writes.ts";

const kv = (): { get(key: string): unknown; put(key: string, value: unknown): void } => {
  const map = new Map<string, unknown>();
  return { get: (key) => map.get(key), put: (key, value) => void map.set(key, value) };
};

describe("YesWrites", () => {
  it("joins a later message of the same turn to the reply, clean only while every message is, and a new turn starts a new reply", () => {
    const held = new YesWrites(kv());
    held.landed("main", "t1", 10, true);
    held.landed("main", "t1", 11, false);
    expect(held.last("main")).toEqual({ thread: "main", turn: "t1", seqs: [10, 11], clean: false });
    held.landed("main", "t2", 12, true);
    expect(held.last("main")).toEqual({ thread: "main", turn: "t2", seqs: [12], clean: true });
    expect(held.last("other")).toBeUndefined();
  });
});
