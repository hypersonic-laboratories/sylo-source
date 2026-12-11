import { describe, expect, it } from "vitest";
import { FollowedMarks } from "./marks.ts";

function kv(): ConstructorParameters<typeof FollowedMarks>[0] & { readonly data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return { data, get: (key) => data.get(key), put: (key, value) => void data.set(key, value), delete: (key) => data.delete(key) };
}

const HASH = "a".repeat(64);

describe("the skill a turn or run read", () => {
  it("is kept by the work that read it and ends with it", () => {
    const marks = new FollowedMarks(kv());
    expect(marks.get("turn-1")).toBeUndefined();
    marks.put("turn-1", { id: "book-a-flight", hash: HASH });
    expect(marks.get("turn-1")).toEqual({ id: "book-a-flight", hash: HASH });
    expect(marks.get("turn-2")).toBeUndefined();
    marks.end("turn-1");
    expect(marks.get("turn-1")).toBeUndefined();
  });

  it("keeps a run held when what is kept is no skill: it stands for a skill that can't be found, never for none", () => {
    const store = kv();
    const marks = new FollowedMarks(store);
    for (const kept of [null, 3, "x", {}, { id: "Bad Id", hash: HASH }, { id: "book-a-flight", hash: "short" }, { id: 4, hash: HASH }]) {
      store.data.set("skills.followed:turn-1", kept);
      expect(marks.get("turn-1")).toMatchObject({ id: "unknown-skill" });
    }
    store.data.delete("skills.followed:turn-1");
    expect(marks.get("turn-1")).toBeUndefined();
  });
});
