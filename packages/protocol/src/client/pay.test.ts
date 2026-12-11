// Paying from the card store (rules 655 to 664), past what the vectors say: the frames at their limits, and where a frame is taken.
import { describe, expect, test } from "vitest";
import { utf8Length } from "../json.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  CODEC_MINOR,
  DEVICE_ONLY_TYPES,
  frameMinor,
  MAX_FRAME_BYTES,
  MAX_PAY_ACTION_TEXT,
  MAX_PAY_APPROVAL_TEXT,
  MAX_PAY_BODY_TEXT,
  MAX_PAY_HEADER_VALUE,
  MAX_PAY_HEADERS,
  PAY_MINOR,
  PAY_WAITING_MINOR,
  type PayAnswerFrame,
  type PayFrame,
  type PayRequestFrame,
  PROTOCOL_MINOR,
  payStates,
  type ServerFrame,
  TOKEN_PAY_MINOR,
  typeMinors,
} from "./frames.ts";

const request: PayFrame = {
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
  expires: 1_791_300_600_000,
};
const held: PayRequestFrame = {
  type: "pay_request",
  requestId: "pay-1",
  method: "POST",
  url: "https://api.pay.example/v1/intents/pi_1/confirm",
  headers: [
    ["content-type", "application/x-www-form-urlencoded"],
    ["origin", "https://js.pay.example"],
  ],
  body: "Ym9keQ",
};
const answer: PayAnswerFrame = { type: "pay_answer", requestId: "pay-1", status: 200, headers: [["content-type", "application/json"]], body: "e30" };
const REASONS: ReadonlyMap<string, string> = new Map([
  ["handed", "no_request"],
  ["failed", "outcome_unknown"],
]);
const PAY_TYPES = ["pay", "pay_request", "pay_refused", "pay_stop", "pay_approve", "pay_decline", "pay_answer", "pay_failed", "pay_stop_set"];

describe("payment frames", () => {
  test("come with their own minor, which the codec reads and writes", () => {
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PAY_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    for (const type of PAY_TYPES) {
      expect(typeMinors.get(type), type).toBe(PAY_MINOR);
    }
    expect(() => encodeServerFrame(request, PAY_MINOR - 1)).toThrow();
    expect(decodeServerFrame(encodeServerFrame(request, PAY_MINOR))).toEqual({ ok: true, frame: request });
  });

  test("a request reads back as it was written, in each state, with a reason exactly where one is said and mine once an approval was taken", () => {
    for (const state of payStates) {
      const reason = REASONS.get(state);
      const mine = ["approved", "paying", "paid", "submitted", "refused", "handed", "failed"].includes(state) ? { mine: true as const } : {};
      const frame: PayFrame = { ...request, state, ...(reason === undefined ? {} : { reason }), ...mine };
      expect(decodeServerFrame(encodeServerFrame(frame, state === "submitted" ? TOKEN_PAY_MINOR : PAY_MINOR)), state).toEqual({ ok: true, frame });
    }
    const shipped: PayFrame = { ...request, ship: "1 Main St\nSpringfield" };
    expect(decodeServerFrame(encodeServerFrame(shipped, PAY_MINOR))).toEqual({ ok: true, frame: shipped });
    for (const frame of [
      { ...request, state: "handed" },
      { ...request, state: "paid", reason: "no_request" },
      { ...request, mine: true },
      { ...request, state: "declined", mine: true },
      { ...request, top: "https://shop.example.com/" },
      { ...request, host: "api.pay.example." },
      { ...request, host: "api.pay.example:443" },
      { ...request, host: "https://api.pay.example" },
      { ...request, amount: 0 },
      { ...request, currency: "usd" },
      { ...request, merchant: "Shop.example.com" },
      { ...request, ship: "1 Main St\tSpringfield" },
      { ...request, ship: "" },
    ]) {
      expect(() => encodeServerFrame(frame as PayFrame, PAY_MINOR), JSON.stringify(frame)).toThrow();
    }
  });

  test("a held request and an answer carry headers and a body within their limits, the body absent when empty", () => {
    const { body: _body, ...empty } = held;
    for (const frame of [held, { ...empty, headers: [] }]) {
      expect(decodeServerFrame(encodeServerFrame(frame, PAY_MINOR))).toEqual({ ok: true, frame });
    }
    expect(decodeClientFrame(encodeClientFrame(answer))).toEqual({ ok: true, frame: answer });
    for (const frame of [
      { ...held, headers: [["Content-Type", "text/plain"]] },
      { ...held, headers: [["x-note", "line\nbreak"]] },
      { ...held, headers: [["x-long", "v".repeat(MAX_PAY_HEADER_VALUE + 1)]] },
      { ...held, headers: Array.from({ length: MAX_PAY_HEADERS + 1 }, (_, n) => [`x-${n}`, "v"]) },
      { ...held, body: "" },
      { ...held, body: "A".repeat(MAX_PAY_BODY_TEXT + 1) },
      { ...held, method: "post" },
    ]) {
      expect(() => encodeServerFrame(frame as PayRequestFrame, PAY_MINOR), JSON.stringify(frame).slice(0, 80)).toThrow();
    }
    expect(() => encodeClientFrame({ ...answer, status: 99 })).toThrow();
  });

  test("the longest held request and answer fit a frame", () => {
    const headers = Array.from({ length: MAX_PAY_HEADERS }, (_, n): [string, string] => [
      `x-${"h".repeat(60)}${n}`.slice(0, 64),
      '"'.repeat(MAX_PAY_HEADER_VALUE),
    ]);
    const widest: PayRequestFrame = {
      ...held,
      requestId: "i".repeat(64),
      method: "M".repeat(16),
      url: `https://api.pay.example/${"p".repeat(2048 - 24)}`,
      headers,
      body: "A".repeat(MAX_PAY_BODY_TEXT),
    };
    expect(utf8Length(encodeServerFrame(widest, PAY_MINOR))).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    const longest: PayAnswerFrame = { ...answer, requestId: "i".repeat(64), headers, body: "A".repeat(MAX_PAY_BODY_TEXT) };
    expect(utf8Length(encodeClientFrame(longest))).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    const approve = encodeClientFrame({
      type: "pay_approve",
      requestId: "i".repeat(64),
      action: "A".repeat(MAX_PAY_ACTION_TEXT),
      approval: "A".repeat(MAX_PAY_APPROVAL_TEXT),
    });
    expect(utf8Length(approve)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  });

  test("a failure says it may have gone with outcome_unknown always, and with the code of an answer the core refused", () => {
    for (const [code, sent] of [
      ["wrong_host", false],
      ["no_code", false],
      ["outcome_unknown", true],
      ["bad_answer", true],
      ["answer_holds_card", true],
      ["bad_answer", false],
    ] as const) {
      expect(decodeClientFrame(encodeClientFrame({ type: "pay_failed", requestId: "pay-1", code, sent })), `${code} ${sent}`).toMatchObject({ ok: true });
    }
    expect(() => encodeClientFrame({ type: "pay_failed", requestId: "pay-1", code: "wrong_host", sent: true })).toThrow();
    expect(() => encodeClientFrame({ type: "pay_failed", requestId: "pay-1", code: "no_code", sent: true })).toThrow();
    expect(() => encodeClientFrame({ type: "pay_failed", requestId: "pay-1", code: "outcome_unknown", sent: false })).toThrow();
  });

  test("a companion is told what waits on the phone, content-free, from minor 65 alone", () => {
    const waiting = { type: "pay_waiting", requestId: "pay-1", runId: "run-7", state: "open", expires: 1_790_000_000_000 } as const;
    expect(frameMinor(waiting)).toBe(PAY_WAITING_MINOR);
    expect(decodeServerFrame(encodeServerFrame(waiting, PAY_WAITING_MINOR))).toEqual({ ok: true, frame: waiting });
    expect(() => encodeServerFrame(waiting, PAY_WAITING_MINOR - 1)).toThrow();
    expect(() => encodeServerFrame({ ...waiting, merchant: "example.com" } as ServerFrame, PAY_WAITING_MINOR)).toThrow();
    expect(() => encodeServerFrame({ ...waiting, state: "waiting" } as unknown as ServerFrame, PAY_WAITING_MINOR)).toThrow();
  });

  test("only a full device approves, declines and answers; a companion stops payments but doesn't let them start again", () => {
    const frames = [
      `{"v":1,"type":"pay_approve","requestId":"pay-1","action":"YWN0aW9u","approval":"YXBwcm92YWw"}`,
      '{"v":1,"type":"pay_decline","requestId":"pay-1"}',
      '{"v":1,"type":"pay_answer","requestId":"pay-1","status":200,"headers":[]}',
      '{"v":1,"type":"pay_failed","requestId":"pay-1","code":"wrong_amount","sent":false}',
    ];
    for (const type of ["pay_approve", "pay_decline", "pay_answer", "pay_failed"]) {
      expect(DEVICE_ONLY_TYPES.has(type), type).toBe(true);
    }
    expect(DEVICE_ONLY_TYPES.has("pay_stop_set")).toBe(false);
    for (const wire of frames) {
      expect(receiveClientFrame("open", wire, { role: "client", minor: PAY_MINOR })).toMatchObject({ ok: true, phase: "open" });
      expect(receiveClientFrame("open", wire, { role: "client", minor: PAY_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
      expect(receiveClientFrame("open", wire, { role: "companion", minor: PAY_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
    }
    const stop = '{"v":1,"type":"pay_stop_set","on":true}';
    const resume = '{"v":1,"type":"pay_stop_set","on":false}';
    expect(receiveClientFrame("open", stop, { role: "companion", minor: PAY_MINOR })).toMatchObject({ ok: true, phase: "open" });
    expect(receiveClientFrame("open", resume, { role: "companion", minor: PAY_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
    expect(receiveClientFrame("open", resume, { role: "client", minor: PAY_MINOR })).toMatchObject({ ok: true, phase: "open" });
    expect(receiveClientFrame("open", stop, { role: "host", minor: PAY_MINOR })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });
});
