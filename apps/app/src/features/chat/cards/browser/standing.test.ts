import { describe, expect, it } from "vitest";

import { isOpenedOffer, requestCards, standingOf } from "./standing";

const open = { control: null, closedAt: undefined };

describe("how a browser task stands", () => {
  it("is live while your Sylo works and nothing waits on the person", () => {
    expect(standingOf({ browser: { ...open, runState: "running" } })).toBe("working");
    expect(standingOf({ browser: open })).toBe("working");
  });

  it("needs you while the task waits, or an ask on it is unanswered", () => {
    expect(standingOf({ browser: { ...open, runState: "waiting" } })).toBe("needs");
    const ask = { request: { kind: "handoff", id: "h", reason: "x" }, at: 1 } as never;
    expect(standingOf({ requests: [ask], browser: open })).toBe("needs");
    expect(standingOf({ requests: [{ ...(ask as object), answer: { outcome: "done", at: 2 } } as never], browser: open })).toBe("working");
  });

  it("is not needs you once the person said Not now to the ask, though the run still waits for the stop", () => {
    const declined = { request: { kind: "handoff" as const, id: "h", reason: "r" }, at: 1, answer: { outcome: "declined" as const, at: 2 } };
    expect(standingOf({ requests: [declined], browser: { ...open, runState: "waiting" } })).toBe("working");
    const done = { ...declined, answer: { outcome: "done" as const, at: 2 } };
    expect(standingOf({ requests: [done], browser: { ...open, runState: "waiting" } })).toBe("needs");
  });

  it("is live, not needs you, while the task only waits in line for a browser", () => {
    expect(standingOf({ browser: { ...open, runState: "waiting", queued: true } })).toBe("working");
    const ask = { request: { kind: "handoff", id: "h", reason: "x" }, at: 1 } as never;
    expect(standingOf({ requests: [ask], browser: { ...open, runState: "waiting", queued: true } })).toBe("needs");
  });

  it("is in the person's control while they hold it, whatever else waits", () => {
    expect(standingOf({ browser: { control: { since: 1 }, closedAt: undefined, runState: "waiting" } })).toBe("yours");
  });

  it("has no standing once it closed", () => {
    expect(standingOf({ browser: { control: null, closedAt: 5, runState: "waiting" } })).toBeNull();
    expect(standingOf({})).toBeNull();
  });
});

describe("a browser opened for the person is an offer, not a card", () => {
  const opened = { kind: "handoff", id: "h1", reason: "Your browser is open.", opened: true } as const;
  const plain = { kind: "handoff", id: "h2", reason: "x wants to check you're a person." } as const;
  const browser = { control: null, closedAt: undefined };

  it("is only the hand-over of an opened browser", () => {
    expect(isOpenedOffer(opened)).toBe(true);
    expect(isOpenedOffer(plain)).toBe(false);
    expect(isOpenedOffer({ kind: "otp", id: "o" } as never)).toBe(false);
  });

  it("is no card of the chat, answered or not: the request cards of a row are the ones that are not it", () => {
    const rows = [
      { request: opened, at: 1 },
      { request: plain, at: 2 },
    ];
    expect(requestCards(rows).map((each) => each.request.id)).toEqual(["h2"]);
    const answered = [{ request: opened, at: 1, answer: { outcome: "done", at: 3 } }];
    expect(requestCards(answered)).toEqual([]);
    expect(requestCards(undefined)).toEqual([]);
  });

  it("asks nothing of the person: its task never stands as needing them, while a hand-over of a step only they can take does", () => {
    expect(standingOf({ browser, requests: [{ request: opened, at: 1 }] })).toBe("working");
    expect(standingOf({ browser, requests: [{ request: plain, at: 1 }] })).toBe("needs");
  });
});
