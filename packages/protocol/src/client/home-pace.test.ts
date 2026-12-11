import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PaceClock, type PaceLimits, SendPace } from "./home.ts";

const START = 1_790_000_000_000;
const LIMITS: PaceLimits = { messagesPerSecond: 150, messagesAtOnce: 30, channelBytesPerSecond: 900 * 1024 };
const CLOCK: PaceClock = {
  now: () => Date.now(),
  after: (ms, go) => {
    const timer = setTimeout(go, ms);
    return () => clearTimeout(timer);
  },
};
/** The relay's own limits (the home spec, rule 33). */
const RELAY_MESSAGES = 200;
const RELAY_SHARE = 1024 * 1024;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: START });
});

afterEach(() => {
  vi.useRealTimers();
});

/** The most messages the relay would count in one of its seconds, wherever those seconds begin against this run. */
function mostEachSecond(times: readonly number[]): number {
  let most = 0;
  for (let phase = 0; phase < 1000; phase += 50) {
    const counts = new Map<number, number>();
    for (const at of times) {
      const second = Math.floor((at + phase) / 1000);
      counts.set(second, (counts.get(second) ?? 0) + 1);
    }
    most = Math.max(most, ...counts.values());
  }
  return most;
}

describe("what one side sends towards the relay", () => {
  it("goes at once while it's under the limits, so normal traffic waits for nothing", () => {
    const pace = new SendPace(CLOCK, LIMITS);
    const sent: number[] = [];
    for (let at = 0; at < LIMITS.messagesAtOnce; at++) {
      pace.send(at % 2 === 0 ? 1 : "rest", 100, () => sent.push(at));
    }
    expect(sent).toHaveLength(LIMITS.messagesAtOnce);
  });

  it("takes a burst past the relay's limit to it whole and in order, never past that limit in any of its seconds", () => {
    const pace = new SendPace(CLOCK, LIMITS);
    const times: number[] = [];
    const order: number[] = [];
    for (let at = 0; at < 1000; at++) {
      pace.send(1, 200, () => {
        times.push(Date.now());
        order.push(at);
      });
    }
    vi.advanceTimersByTime(10_000);
    expect(order).toEqual(Array.from({ length: 1000 }, (_, at) => at));
    expect(mostEachSecond(times)).toBeLessThan(RELAY_MESSAGES);
  });

  it("keeps a channel to its share of bytes, as the relay's own bucket would count them, so a large frame doesn't close the channel", () => {
    const pace = new SendPace(CLOCK, LIMITS);
    const message = 65_535;
    let level = RELAY_SHARE;
    let at = Date.now();
    let sent = 0;
    for (let count = 0; count < 96; count++) {
      pace.send(1, message, () => {
        level = Math.min(RELAY_SHARE, level + ((Date.now() - at) * RELAY_SHARE) / 1000);
        at = Date.now();
        expect(level).toBeGreaterThanOrEqual(message);
        level -= message;
        sent += 1;
      });
    }
    expect(sent).toBeLessThan(96);
    vi.advanceTimersByTime(10_000);
    expect(sent).toBe(96);
  });

  it("holds back no other channel, and no model call, behind one large sync", () => {
    const pace = new SendPace(CLOCK, LIMITS);
    const heard: string[] = [];
    for (let count = 0; count < 20; count++) {
      pace.send(1, 65_535, () => heard.push("large"));
    }
    expect(heard.length).toBeLessThan(20);
    pace.send(2, 100, () => heard.push("other device"));
    pace.send("rest", 8_388_608, () => heard.push("model call"));
    expect(heard).toContain("other device");
    expect(heard).toContain("model call");
  });

  it("gives each lane its turn when messages run short, so none waits on another's whole line", () => {
    const pace = new SendPace(CLOCK, LIMITS);
    const heard: string[] = [];
    for (let count = 0; count < 200; count++) {
      pace.send(1, 10, () => heard.push("one"));
    }
    for (let count = 0; count < 5; count++) {
      pace.send(2, 10, () => heard.push("two"));
    }
    vi.advanceTimersByTime(200);
    expect(heard.filter((each) => each === "two")).toHaveLength(5);
    vi.advanceTimersByTime(5000);
    expect(heard).toHaveLength(205);
  });

  it("sends a message larger than a channel's whole share in the end, rather than never", () => {
    const pace = new SendPace(CLOCK, LIMITS);
    let sent = false;
    pace.send(1, LIMITS.channelBytesPerSecond * 2, () => {
      sent = true;
    });
    vi.advanceTimersByTime(3000);
    expect(sent).toBe(true);
  });

  it("drops what waits when the way out goes, and nothing fires after", () => {
    const pace = new SendPace(CLOCK, LIMITS);
    let sent = 0;
    for (let count = 0; count < 100; count++) {
      pace.send("rest", 10, () => {
        sent += 1;
      });
    }
    const before = sent;
    pace.clear();
    vi.advanceTimersByTime(10_000);
    expect(sent).toBe(before);
    pace.send("rest", 10, () => {
      sent += 1;
    });
    expect(sent).toBe(before + 1);
  });

  it("sends all that waits at once when the side is closing, in each line's order", () => {
    const pace = new SendPace(CLOCK, LIMITS);
    const order: number[] = [];
    for (let at = 0; at < 100; at++) {
      pace.send(1, 10, () => order.push(at));
    }
    pace.flush();
    expect(order).toEqual(Array.from({ length: 100 }, (_, at) => at));
    vi.advanceTimersByTime(10_000);
    expect(order).toHaveLength(100);
  });
});
