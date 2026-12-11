// A payment request asked again, and the Chrome link it depends on (client protocol, rules 655 and 1001): two optional members of `pay`, from minor 160. A
// connection below it is sent the frame without them and reads the request as it always did.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { forMinor, PAY_ASKED_MINOR, PAY_MINOR, type PayFrame, payFrameSchema, TOKEN_PAY_MINOR } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 3, 12, 0, 0);
const request = (more: Partial<PayFrame> = {}): PayFrame => ({
  type: "pay",
  requestId: "pay-1",
  state: "open",
  runId: "run-7",
  top: "https://shop.example.com",
  merchant: "shop.example.com",
  amount: 4599,
  currency: "USD",
  recogniser: "pay-example",
  host: "api.pay.example",
  expires: AT + 600_000,
  ...more,
});

describe("a payment request asked again, and its link", () => {
  it("is minor 160, above the minors a pay frame and a token processor's came with", () => {
    expect(PAY_ASKED_MINOR).toBe(160);
    expect(PAY_ASKED_MINOR).toBeGreaterThan(TOKEN_PAY_MINOR);
    expect(PAY_ASKED_MINOR).toBeGreaterThan(PAY_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(PAY_ASKED_MINOR);
  });

  it("reads asked from 2 up, and link only as away; a first ask and a link that is up carry no member", () => {
    expect(payFrameSchema.safeParse(request({ asked: 2 })).success).toBe(true);
    expect(payFrameSchema.safeParse(request({ link: "away" })).success).toBe(true);
    expect(payFrameSchema.safeParse(request({ asked: 3, link: "away" })).success).toBe(true);
    expect(payFrameSchema.safeParse({ ...request(), asked: 1 }).success).toBe(false);
    expect(payFrameSchema.safeParse({ ...request(), asked: 2.5 }).success).toBe(false);
    expect(payFrameSchema.safeParse({ ...request(), asked: 10_000_000 }).success).toBe(false);
    expect(payFrameSchema.safeParse({ ...request(), link: "up" }).success).toBe(false);
  });

  it("goes to a connection below 160 without them, and whole to one at 160", () => {
    const frame = request({ asked: 4, link: "away" });
    expect(forMinor(frame, PAY_ASKED_MINOR)).toEqual(frame);
    const older = forMinor(frame, PAY_ASKED_MINOR - 1) as PayFrame;
    expect(older).not.toHaveProperty("asked");
    expect(older).not.toHaveProperty("link");
    expect(older).toMatchObject({ requestId: "pay-1", state: "open" });
    const plain = request();
    expect(forMinor(plain, PAY_ASKED_MINOR - 1)).toBe(plain);
    const wire = encodeServerFrame(frame, 158);
    const decoded = decodeServerFrame(wire);
    expect(decoded.ok).toBe(true);
    expect(wire).not.toContain("asked");
    expect(encodeServerFrame(frame, PAY_ASKED_MINOR)).toContain('"asked":4');
  });

  it("is handed to the app as the frame says it, and a request asked again is the one request, told again", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "id" });
    chat.connected();
    const feed = (
      frame:
        | PayFrame
        | { type: "welcome"; minor: number; latestSeq: number; serverMinor: number }
        | { type: "presence"; state: "idle"; since: number }
        | { type: "pong" },
    ) => chat.received(encodeServerFrame(frame as never));
    feed({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR });
    feed({ type: "presence", state: "idle", since: AT });
    feed({ type: "pong" });
    expect(feed(request()).events).toEqual([{ kind: "pay", request: request() }]);
    expect(feed(request({ asked: 2 })).events).toEqual([{ kind: "pay", request: request({ asked: 2 }) }]);
    expect(feed(request({ asked: 2, link: "away" })).events).toEqual([{ kind: "pay", request: request({ asked: 2, link: "away" }) }]);
  });
});
