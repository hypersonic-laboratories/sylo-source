import { describe, expect, it } from "vitest";

import { rowOfWatched, watchOf } from "./watch";

const row = (key: string, hostId: string, session?: string) => ({ key, hostId, session });

describe("where a session's stream is", () => {
  it("is the session's own id on its computer, whatever else the row carries", () => {
    expect(watchOf(row("a", "h1"))).toEqual({ hostId: "h1", session: "a" });
    expect(watchOf(row("a", "h1", "b"))).toEqual({ hostId: "h1", session: "b" });
  });

  it("finds the row of that session on that computer only", () => {
    const mine = row("a", "h1");
    expect(rowOfWatched([mine, row("a", "h2")], "h1", "a")).toBe(mine);
    expect(rowOfWatched([mine], "h2", "a")).toBeUndefined();
  });
});
