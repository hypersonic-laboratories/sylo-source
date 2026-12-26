// What a chat asks of the pin keeper outlives the keeper, which is of one connection's chat with the person's Sylo (./pin-follows.ts).
import { describe, expect, it, vi } from "vitest";
import { PinFollows } from "./pin-follows.ts";
import type { FollowAnswer, LineReach } from "./pin-keeper.ts";

const REACH: LineReach = { rotations: 1, n: 4 };

/** A keeper that notes what it is asked. */
function keeper() {
  const asks: { readonly account: string; readonly reach: LineReach; readonly says: (answer: FollowAnswer) => void; isOver: boolean }[] = [];
  const follow = (account: string, reach: LineReach, says: (answer: FollowAnswer) => void): (() => void) => {
    const ask = { account, reach, says, isOver: false };
    asks.push(ask);
    return () => {
      ask.isOver = true;
    };
  };
  return { asks, follow, waits: () => asks.filter(({ isOver }) => !isOver).map(({ account }) => account) };
}

describe("a pin a chat waits for", () => {
  it("is asked of the keeper there is, and of the next one when that ended", () => {
    const [follows, one, two] = [new PinFollows(), keeper(), keeper()];
    const says = vi.fn();
    follows.follow("sam", REACH, says);
    expect(says).not.toHaveBeenCalled();
    const end = follows.over(one);
    expect(one.asks).toMatchObject([{ account: "sam", reach: REACH }]);
    one.asks[0]?.says("mismatch");
    end();
    follows.follow("kim", REACH, says);
    expect(one.asks).toHaveLength(1);
    follows.over(two);
    expect([one.waits(), two.waits()]).toEqual([[], ["sam", "kim"]]);
    two.asks[0]?.says("waiting");
    expect(says.mock.calls).toEqual([["mismatch"], ["waiting"]]);
  });

  it("isn't asked again once it is there, or once the chat took it back", () => {
    const [follows, one, two] = [new PinFollows(), keeper(), keeper()];
    const says = vi.fn();
    follows.over(one);
    follows.follow("sam", REACH, says);
    const stop = follows.follow("kim", REACH, says);
    one.asks[0]?.says("kept");
    stop();
    expect(one.waits()).toEqual(["sam"]);
    follows.over(two);
    expect([two.asks, says.mock.calls]).toEqual([[], [["kept"]]]);
  });

  it("stays with a new keeper when the one before it ends late", () => {
    const [follows, one, two] = [new PinFollows(), keeper(), keeper()];
    const end = follows.over(one);
    follows.over(two);
    end();
    follows.follow("sam", REACH, () => undefined);
    expect([one.asks.length, two.waits()]).toEqual([0, ["sam"]]);
  });
});
