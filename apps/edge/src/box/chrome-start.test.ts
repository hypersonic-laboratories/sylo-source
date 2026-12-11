// The start check for a task the person asked to run in their own Chrome: a Chrome whose link dropped a moment ago is waited for, not a miss.
import { formatError } from "@sylo/cli/output";
import { THEIR_CHROME_LAB_HINT } from "@sylo/loop/chrome-gate";
import { describe, expect, it } from "vitest";

import { chromeNotConnected } from "../box-host.ts";

import { CHROME_AWAY_RECENT_MS, CHROME_START_WAIT_MS, type ChromeStartParts, chromeAtStart } from "./chrome-start.ts";
import { type ChromeRefusal, chromeRefusal } from "./mac-route.ts";

interface World {
  readonly parts: ChromeStartParts;
  clock: number;
  refusal: ChromeRefusal | undefined;
  /** The links `away` lists, with when each went. */
  gone: { hostId: string; since: number }[];
  /** Called when a wait for admission starts: what the test does while it waits (the Chrome comes back at `at` ms from now, or never). */
  readonly waits: number[];
  back: { at: number } | undefined;
}

function world(): World {
  const made: World = {
    clock: 1_000_000,
    refusal: "none",
    gone: [{ hostId: "h1", since: 1_000_000 - 500 }],
    waits: [],
    back: undefined,
    parts: undefined as unknown as ChromeStartParts,
  };
  (made as { parts: ChromeStartParts }).parts = {
    check: () => made.refusal,
    away: () => made.gone,
    admitted: async (_hostIds, ms) => {
      made.waits.push(ms);
      if (made.back !== undefined && made.back.at <= ms) {
        made.clock += made.back.at;
        made.refusal = undefined;
        made.gone = [];
        return true;
      }
      made.clock += ms;
      return false;
    },
    now: () => made.clock,
  };
  return made;
}

describe("the start check of a task asked to run in their Chrome", () => {
  it("takes a Chrome that is connected at once and waits for nothing", async () => {
    const made = world();
    made.refusal = undefined;
    expect(await chromeAtStart(made.parts)).toEqual({});
    expect(made.waits).toEqual([]);
  });

  it("waits for a Chrome whose link dropped a moment ago, and takes it when it is back within the wait", async () => {
    const made = world();
    made.back = { at: 2_500 };
    const start = await chromeAtStart(made.parts);
    expect(start.refusal).toBeUndefined();
    expect(start.waitedMs).toBe(2_500);
    expect(made.waits).toEqual([CHROME_START_WAIT_MS]);
  });

  it("refuses with how long it has been away when the Chrome stays away past the wait", async () => {
    const made = world();
    const start = await chromeAtStart(made.parts);
    expect(start.refusal).toBe("none");
    expect(start.waitedMs).toBe(CHROME_START_WAIT_MS);
    expect(start.awayMs).toBe(CHROME_START_WAIT_MS + 500);
  });

  it("does not wait for a Chrome that has been away a long time, or has no stored session", async () => {
    const long = world();
    long.gone = [{ hostId: "h1", since: long.clock - CHROME_AWAY_RECENT_MS - 1 }];
    const refused = await chromeAtStart(long.parts);
    expect(refused.refusal).toBe("none");
    expect(refused.waitedMs).toBeUndefined();
    expect(long.waits).toEqual([]);
    const unknown = world();
    unknown.gone = [];
    expect((await chromeAtStart(unknown.parts)).refusal).toBe("none");
    expect(unknown.waits).toEqual([]);
  });

  it("never waits for any other refusal, which a wait does not change", async () => {
    for (const why of ["other_browser", "unknown", "ambiguous", "declined"] as const) {
      const made = world();
      made.refusal = why;
      expect(await chromeAtStart(made.parts)).toEqual({ refusal: why });
      expect(made.waits).toEqual([]);
    }
  });

  it("stops waiting at the bound however often a link is admitted that is not the one needed", async () => {
    const made = world();
    let calls = 0;
    (made.parts as { admitted: ChromeStartParts["admitted"] }).admitted = async (_ids, ms) => {
      calls += 1;
      made.clock += Math.min(ms, 3_000);
      return true;
    };
    const start = await chromeAtStart(made.parts);
    expect(start.refusal).toBe("none");
    // (each admission takes three seconds of the bound)
    expect(calls).toBe(Math.ceil(CHROME_START_WAIT_MS / 3_000));
  });
});

describe("the refusal of a Chrome that is not connected", () => {
  it("says what is true and lets the person's own choice stand, never 'never ask first' and never a switch on its own for a payment", () => {
    const refusal = chromeRefusal("none", [], { awayMs: 12_000 });
    expect(refusal.error.code).toBe("not_connected");
    expect(refusal.error.message).toBe("Their Chrome is not connected to you right now.");
    const hint = refusal.error.hint ?? "";
    expect(hint).not.toContain("never ask first");
    expect(hint).toContain("last connected about 12 seconds ago");
    expect(hint).toBe(`Nothing opened there (last connected about 12 seconds ago). ${THEIR_CHROME_LAB_HINT}`);
    expect(chromeRefusal("none").error.hint).not.toContain("last connected");
    expect(chromeRefusal("none", [], { awayMs: 5 * 60_000 }).error.hint).toContain("5 minutes ago");
  });

  it("tells the task to go on in its own browser and never to ask whether to wait, with the away words still fitting what the model is shown (MAX_ERROR_HINT)", () => {
    expect(chromeRefusal("none").error.hint).toContain(THEIR_CHROME_LAB_HINT);
    expect(chromeRefusal("none", [], { awayMs: 99_999 * 60_000 }).error.hint?.length).toBeLessThanOrEqual(500);
  });

  it("is still the plain not-connected refusal where the Sylo lives on their computer", () => {
    expect(chromeRefusal("none", [], { home: true }).error.hint).toContain("no browser of your own");
  });
});

describe("a Chrome that sat idle", () => {
  it("is waited for as a person would wait for it: away for minutes, back within half a minute, and the task opens in it", async () => {
    const made = world();
    made.gone = [{ hostId: "h1", since: made.clock - 8 * 60_000 }];
    made.back = { at: 25_000 };
    const start = await chromeAtStart(made.parts);
    expect(start.refusal).toBeUndefined();
    expect(start.waitedMs).toBe(25_000);
  });
});

describe("the words of a refusal about Chrome", () => {
  it("fit the format at every length, so the model reads them and not that the command failed", () => {
    const whys = ["outside", "named_late", "none", "unknown", "ambiguous", "other_browser", "declined"] as const;
    for (const why of whys) {
      for (const home of [false, true]) {
        for (const awayMs of [undefined, 12_000, 40 * 24 * 60 * 60_000]) {
          const where = { home, ...(awayMs === undefined ? {} : { awayMs }) };
          expect(() => formatError(chromeRefusal(why, [], where).error), `${why} at ${home}`).not.toThrow();
        }
      }
    }
    expect(() => formatError(chromeNotConnected("A long computer name").error)).not.toThrow();
  });
});
