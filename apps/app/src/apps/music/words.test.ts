import { MUSIC_TAKES_PER_DAY, musicLimits } from "@sylo/protocol/client/music";
import { describe, expect, it } from "vitest";

import { limitWords, loadWords, refusalWords, retries, takeRefusal } from "./words";

describe("what Music says of a refused limit", () => {
  it("has its own sentence for every limit, and only the day's takes names the takes", () => {
    const words = musicLimits.map((limit) => limitWords(limit));
    expect(words.every((line) => line.length > 0)).toBe(true);
    expect(new Set(words).size).toBe(musicLimits.length);
    for (const limit of musicLimits) {
      expect(limitWords(limit).includes(`${MUSIC_TAKES_PER_DAY} takes`), limit).toBe(limit === "takes_day");
    }
  });

  it("is chosen by the limit the desk named, whatever the person was doing", () => {
    for (const doing of ["make", "add", "edit"] as const) {
      expect(refusalWords({ code: "limit_reached", limit: "sparks_week" }, doing)).toBe(limitWords("sparks_week"));
    }
    expect(refusalWords({ code: "limit_reached", limit: "sparks_week" }, "make")).not.toContain("takes");
  });

  it("is a neutral sentence, never the takes one, from a server that did not say which", () => {
    const neutral = refusalWords({ code: "limit_reached" }, "make");
    expect(neutral).toBe(refusalWords({ code: "limit_reached" }, "add"));
    for (const limit of musicLimits) expect(neutral).not.toBe(limitWords(limit));
    expect(neutral).not.toContain(String(MUSIC_TAKES_PER_DAY));
  });

  it("reads a failed take's limit, and says nothing of a limit for a take that failed otherwise", () => {
    expect(takeRefusal({ code: "limit_reached", limit: "account_day" })).toEqual({ code: "limit_reached", limit: "account_day" });
    expect(takeRefusal({ code: "lost" })).toEqual({ code: "unavailable" });
    expect(takeRefusal(undefined)).toEqual({ code: "unavailable" });
  });
});

describe("what the library says when it did not load", () => {
  it("tells a browser Music is not open, a locked device to unlock, and a lost read to try again, and offers a retry only for the last", () => {
    const words = [loadWords("no_keys", true), loadWords("no_keys", false), loadWords(undefined, false)];
    expect(new Set(words).size).toBe(3);
    expect(loadWords("unavailable", true)).toBe(loadWords(undefined, false));
    expect(retries("no_keys")).toBe(false);
    expect(retries(undefined)).toBe(true);
    expect(retries("unavailable")).toBe(true);
  });
});
