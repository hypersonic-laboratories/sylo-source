// The move back to the cloud from the computer that hosts: after the head is posted, the page follows the move in `home_status` until the
// computer's keeper verified it, however many looks that takes, and says it couldn't move only when it really didn't.
import { describe, expect, it } from "vitest";

import type { HomeLeave, HomeStatus, LeaveAnswer, LeaveAsk, TakeInSource } from "../../../core/desktop/home-commands.ts";
import { FOLLOW_MISSES, leaveEnded, leaveFromHere } from "./leave.ts";

const HEAD = new Uint8Array([1, 2, 3]);
const HOME = { place: "home", done: [] } as const;

/** The computer's side: what `home_leave` answers, then each `home_status` in turn (the last one repeats). */
function computer(leaves: LeaveAnswer[], statuses: HomeStatus[]) {
  const asked: LeaveAsk[] = [];
  let looks = 0;
  return {
    asked,
    looks: () => looks,
    home: {
      leave: async (ask: LeaveAsk) => {
        asked.push(ask);
        return leaves.shift() ?? { ok: false, code: "failed" };
      },
      status: async () => {
        looks += 1;
        return statuses.length > 1 ? (statuses.shift() as HomeStatus) : (statuses[0] ?? { ok: false });
      },
    },
  };
}

function source(post: Awaited<ReturnType<TakeInSource["post"]>> = "stored") {
  const posted: Uint8Array[] = [];
  return {
    posted,
    source: {
      who: async () => ({ tag: "tag-1", heads: [new Uint8Array([9])] }),
      post: async (head: Uint8Array) => {
        posted.push(head);
        return post;
      },
    } satisfies TakeInSource,
  };
}

const at = (step: HomeLeave["step"], more: Partial<HomeLeave> = {}): HomeStatus => ({ ok: true, where: HOME, leave: { step, back: false, ...more } });
const wait = async () => {};

describe("the move back from this computer", () => {
  it("posts the head once, then follows the move past many looks at the commit until the keeper verified it", async () => {
    const statuses: HomeStatus[] = [...Array.from({ length: 12 }, () => at("commit")), at("left")];
    const side = computer([{ ok: false, code: "commit", head: HEAD }], statuses);
    const { source: from, posted } = source();
    expect(await leaveFromHere({ home: side.home, source: from, wait })).toEqual({ ok: true });
    // asked once and posted once: no rounds of asking again, which used to run out while the move still went on
    expect(side.asked).toHaveLength(1);
    expect(posted).toEqual([HEAD]);
    expect(side.looks()).toBe(13);
  });

  it("takes a look that finds no record beside the home as a read beside the agent's write, and one that finds the folder gone as the end", async () => {
    const side = computer(
      [{ ok: false, code: "commit", head: HEAD }],
      [{ ok: true, where: HOME }, at("commit"), { ok: true, where: { place: "none", done: [] } }],
    );
    expect(await leaveFromHere({ home: side.home, source: source().source, wait })).toEqual({ ok: true });
    expect(side.looks()).toBe(3);
  });

  it("goes on through a few looks with no answer, and says it can't tell only after a minute of none", async () => {
    const few = computer([{ ok: false, code: "commit", head: HEAD }], [{ ok: false }, { ok: false }, at("left")]);
    expect(await leaveFromHere({ home: few.home, source: source().source, wait })).toEqual({ ok: true });
    const none = computer([{ ok: false, code: "commit", head: HEAD }], [{ ok: false }]);
    expect(await leaveFromHere({ home: none.home, source: source().source, wait })).toEqual({ ok: false, code: "unavailable" });
    expect(none.looks()).toBe(FOLLOW_MISSES);
  });

  it("says why when the computer stopped the move, and nothing moved where the head couldn't be posted", async () => {
    const expired = computer([{ ok: false, code: "commit", head: HEAD }], [at("commit"), at("keys", { code: "expired" })]);
    expect(await leaveFromHere({ home: expired.home, source: source().source, wait })).toEqual({ ok: false, code: "expired" });
    for (const post of ["offline", "failed", "conflict"] as const) {
      const side = computer([{ ok: false, code: "commit", head: HEAD }], [at("left")]);
      expect(await leaveFromHere({ home: side.home, source: source(post).source, wait })).toEqual({ ok: false, code: post });
      expect(side.looks(), post).toBe(0);
    }
  });

  it("takes the sheet's no as the person's own answer, a refusal with its reason, and an ended move as done", async () => {
    const declined = computer([{ ok: false, code: "declined" }], []);
    expect(await leaveFromHere({ home: declined.home, source: source().source, wait })).toEqual({ ok: false, code: "declined" });
    const big = computer([{ ok: false, code: "refused", reason: "too_big" }], []);
    expect(await leaveFromHere({ home: big.home, source: source().source, wait })).toEqual({ ok: false, code: "too_big" });
    const done = computer([{ ok: true }], []);
    expect(await leaveFromHere({ home: done.home, source: source().source, wait })).toEqual({ ok: true });
    expect(await leaveFromHere({ home: done.home, source: undefined, wait })).toEqual({ ok: false, code: "unavailable" });
  });

  it("stops following once the page has gone, saying nothing, and the computer goes on", async () => {
    let gone = false;
    const side = computer([{ ok: false, code: "commit", head: HEAD }], [at("commit")]);
    const left = leaveFromHere({
      home: side.home,
      source: source().source,
      gone: () => gone,
      wait: async () => {
        gone = side.looks() >= 3;
      },
    });
    expect(await left).toBeUndefined();
  });

  it("reads where a move stands from one status", () => {
    expect(leaveEnded(at("left"))).toEqual({ ok: true });
    expect(leaveEnded(at("wipe"))).toEqual({ ok: true });
    for (const step of ["keys", "hold", "package", "commit"] as const) expect(leaveEnded(at(step)), step).toBeUndefined();
    expect(leaveEnded(at("keys", { code: "too_big" }))).toEqual({ ok: false, code: "too_big" });
    expect(leaveEnded({ ok: false })).toBeUndefined();
    expect(leaveEnded({ ok: true, where: HOME })).toBeUndefined();
    expect(leaveEnded({ ok: true, where: { place: "none", done: [] } })).toEqual({ ok: true });
  });
});
