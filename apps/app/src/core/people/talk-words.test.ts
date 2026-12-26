// What is said of the account's talk keys (./talk-words.ts): one sentence where the person can do something about it, the lock-out offered for one of
// them alone, and nothing for what mends itself.
import { describe, expect, test } from "vitest";
import type { TalkLook } from "./talk-keys.ts";
import { talkTrouble } from "./talk-words.ts";

const READY: TalkLook = {
  state: "ready",
  number: { rotations: 0, n: 1 },
  card: new Uint8Array(1),
  record: { id: "a", version: 1, envelope: new Uint8Array(1) },
};

describe("what a look at the talk keys says", () => {
  test("a lock-out is offered only for keys someone else listed", () => {
    expect(talkTrouble({ state: "lock_out" })).toMatchObject({ locksOut: true, line: expect.stringContaining("Lock out your other devices") });
    for (const look of [{ state: "clock" }, { state: "update" }, { state: "waiting", why: "quota_exceeded" }] satisfies TalkLook[]) {
      const said = talkTrouble(look);
      expect(said?.locksOut).toBe(false);
      expect(said?.line.length).toBeGreaterThan(0);
    }
  });

  test("nothing is said of what mends itself, of keys that are ready, or to a phone another device locked out", () => {
    const quiet: (TalkLook | undefined)[] = [
      undefined,
      READY,
      { state: "removed" },
      { state: "waiting", why: "network" },
      { state: "waiting", why: "no_line" },
    ];
    for (const look of quiet) {
      expect(talkTrouble(look)).toBeUndefined();
    }
  });
});
