// The `chats_get`s a person's Sylo takes (client protocol, rule 1106): 120 a minute from each connection, counted apart; past that the connection's one
// waits for its minute and any other meanwhile is dropped, a drop logged at most once a minute; a device that asks one at a time reads every page; the
// newest 16 held for keys, in the order they came; and a connection's waiting and held ones let go of when it closes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHATS_GETS_A_MINUTE, ChatsGets, MAX_HELD_CHATS_GETS } from "./chats-gets.ts";

/** A connection: only its identity is read. */
const socket = (): WebSocket => ({}) as WebSocket;

const never = (): void => {
  throw new Error("nothing should wait");
};

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the chats_gets a Sylo takes", () => {
  it("answers 120 from one connection in a minute, each connection counted apart, and as many again a minute later", () => {
    const gets = new ChatsGets();
    const one = socket();
    const other = socket();
    for (let n = 0; n < CHATS_GETS_A_MINUTE; n++) {
      expect(gets.take(one, 1000 + n, never)).toEqual({ kind: "answer" });
    }
    expect(gets.take(other, 2000, never)).toEqual({ kind: "answer" });
    expect(gets.take(one, 1000 + 60_000, never)).toEqual({ kind: "answer" });
  });

  it("gives a device that asks the next page only once the last came every page, past 121 of them on one connection", () => {
    const gets = new ChatsGets();
    const device = socket();
    const pages = 300;
    const got: number[] = [];
    const ask = (page: number): void => {
      const taken = gets.take(device, Date.now(), () => ask(page));
      if (taken.kind === "answer") {
        got.push(page);
        if (page < pages) {
          ask(page + 1);
        }
      } else {
        expect(taken.kind).toBe("waiting");
      }
    };
    ask(1);
    expect(got).toHaveLength(CHATS_GETS_A_MINUTE);
    expect(gets.waiting).toBe(1);
    for (let minute = 0; minute < 5 && got.length < pages; minute++) {
      vi.advanceTimersByTime(60_000);
    }
    expect(got).toEqual(Array.from({ length: pages }, (_, n) => n + 1));
    expect(gets.waiting).toBe(0);
  });

  it("lets the waiting one through just as the oldest of its minute leaves it", () => {
    const gets = new ChatsGets();
    const device = socket();
    const start = Date.now();
    for (let n = 0; n < CHATS_GETS_A_MINUTE; n++) {
      vi.setSystemTime(start + n * 400);
      expect(gets.take(device, Date.now(), never).kind).toBe("answer");
    }
    const again = vi.fn();
    vi.setSystemTime(start + 50_000);
    expect(gets.take(device, Date.now(), again)).toEqual({ kind: "waiting" });
    vi.advanceTimersByTime(9_999);
    expect(again).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(again).toHaveBeenCalledOnce();
    expect(gets.take(device, Date.now(), never)).toEqual({ kind: "answer" });
  });

  it("drops one more past the minute while the connection's one waits, logging a drop at most once a minute for each connection", () => {
    const gets = new ChatsGets();
    const one = socket();
    const other = socket();
    for (const device of [one, other]) {
      for (let n = 0; n < CHATS_GETS_A_MINUTE; n++) {
        gets.take(device, Date.now(), never);
      }
    }
    const again = vi.fn();
    expect(gets.take(one, Date.now(), again)).toEqual({ kind: "waiting" });
    expect(gets.take(one, Date.now(), never)).toEqual({ kind: "dropped", logged: true });
    expect(gets.take(one, Date.now(), never)).toEqual({ kind: "dropped", logged: false });
    expect(gets.take(other, Date.now(), vi.fn())).toEqual({ kind: "waiting" });
    expect(gets.take(other, Date.now(), never)).toEqual({ kind: "dropped", logged: true });
    vi.advanceTimersByTime(30_000);
    expect(gets.take(one, Date.now(), never)).toEqual({ kind: "dropped", logged: false });
    vi.advanceTimersByTime(30_000);
    // the one waiting was let through, once
    expect(again).toHaveBeenCalledOnce();
    for (let n = 0; n < CHATS_GETS_A_MINUTE; n++) {
      gets.take(one, Date.now(), never);
    }
    expect(gets.take(one, Date.now(), vi.fn())).toEqual({ kind: "waiting" });
    expect(gets.take(one, Date.now(), never)).toEqual({ kind: "dropped", logged: true });
  });

  it("never lets through the one a connection had waiting once it closes", () => {
    const gets = new ChatsGets();
    const gone = socket();
    for (let n = 0; n < CHATS_GETS_A_MINUTE; n++) {
      gets.take(gone, Date.now(), never);
    }
    const again = vi.fn();
    expect(gets.take(gone, Date.now(), again)).toEqual({ kind: "waiting" });
    gets.closed(gone);
    expect(gets.waiting).toBe(0);
    vi.advanceTimersByTime(5 * 60_000);
    expect(again).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds the newest 16, in the order they came, and lets go of a connection's when it closes", () => {
    const gets = new ChatsGets();
    const gone = socket();
    const open = socket();
    for (let n = 1; n <= MAX_HELD_CHATS_GETS + 2; n++) {
      gets.hold(n % 2 === 0 ? gone : open, { type: "chats_get", limit: n });
    }
    expect(gets.holding).toBe(MAX_HELD_CHATS_GETS);
    gets.closed(gone);
    const held = gets.takeHeld();
    expect(held.every((get) => get.socket === open)).toBe(true);
    expect(held.map((get) => get.frame.limit)).toEqual([3, 5, 7, 9, 11, 13, 15, 17]);
    expect(gets.holding).toBe(0);
    expect(gets.takeHeld()).toEqual([]);
  });
});
