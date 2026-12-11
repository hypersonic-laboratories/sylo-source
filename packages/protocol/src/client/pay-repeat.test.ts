// A payment that repeats one that ended earlier (client protocol, rule 1001): an optional `repeat` on `pay` and on a purchase's approval card, from minor 177, the time the
// earlier purchase ended. A connection below it is sent neither the request nor the card, so it never shows a second payment as an ordinary one.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame, FrameError } from "./codec.ts";
import {
  approvalCardFrameSchema,
  forMinor,
  frameMinor,
  PAY_ASKED_MINOR,
  PAY_REPEAT_MINOR,
  type PayFrame,
  PROTOCOL_MINOR,
  payFrameSchema,
  type ServerFrame,
} from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";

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
const card = (more: object = {}) =>
  ({ type: "card", cardId: "card-1", kind: "approval", state: "open", action: "AQID", expires: AT + 600_000, ...more }) as const;

describe("a payment that repeats an earlier purchase", () => {
  it("is minor 177, above the minor of a request asked again, and the minor the apps and the codec speak", () => {
    expect(PAY_REPEAT_MINOR).toBe(177);
    expect(PAY_REPEAT_MINOR).toBeGreaterThan(PAY_ASKED_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(PAY_REPEAT_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(PAY_REPEAT_MINOR);
  });

  it("reads repeat as a time on a payment request and on an approval card, and refuses one that is not", () => {
    expect(payFrameSchema.safeParse(request({ repeat: AT })).success).toBe(true);
    expect(payFrameSchema.safeParse(request({ repeat: AT, asked: 2, link: "away" })).success).toBe(true);
    expect(payFrameSchema.safeParse({ ...request(), repeat: -1 }).success).toBe(false);
    expect(payFrameSchema.safeParse({ ...request(), repeat: "yesterday" }).success).toBe(false);
    expect(approvalCardFrameSchema.safeParse(card({ repeat: AT })).success).toBe(true);
    expect(approvalCardFrameSchema.safeParse(card()).success).toBe(true);
    expect(approvalCardFrameSchema.safeParse(card({ repeat: 1.5 })).success).toBe(false);
  });

  it("is encoded whole for a connection at 177, and refused for one below: it is never sent a second payment it would show as an ordinary one", () => {
    const pay = request({ repeat: AT, asked: 3 });
    expect(forMinor(pay, PAY_REPEAT_MINOR)).toEqual(pay);
    const approval = card({ repeat: AT }) as unknown as ServerFrame;
    expect(forMinor(approval, PAY_REPEAT_MINOR)).toEqual(approval);
    expect(encodeServerFrame(pay, PAY_REPEAT_MINOR)).toContain(`"repeat":${AT}`);
    expect(encodeServerFrame(approval, PAY_REPEAT_MINOR)).toContain(`"repeat":${AT}`);
    expect(decodeServerFrame(encodeServerFrame(pay, PAY_REPEAT_MINOR)).ok).toBe(true);
    expect(() => encodeServerFrame(pay, PAY_REPEAT_MINOR - 1)).toThrow(FrameError);
    expect(() => encodeServerFrame(approval, PAY_REPEAT_MINOR - 1)).toThrow(FrameError);
    // a first payment is sent to a connection below as it always was
    const plain = request();
    expect(JSON.parse(encodeServerFrame(plain, 170))).not.toHaveProperty("repeat");
  });

  // review-1820: an older build would show the second payment as an ordinary one, so it is sent neither the request nor the card.
  it("is told to no connection below 177: the request and the card that carry it, and only those", () => {
    const pay = request({ repeat: AT });
    expect(frameMinor(pay)).toBe(PAY_REPEAT_MINOR);
    expect(frameMinor(request())).toBeLessThan(PAY_REPEAT_MINOR);
    const approval = card({ repeat: AT }) as unknown as ServerFrame;
    expect(frameMinor(approval)).toBe(PAY_REPEAT_MINOR);
    expect(frameMinor(card() as unknown as ServerFrame)).toBeLessThan(PAY_REPEAT_MINOR);
  });
});
