// The clients' session and paying from the card store (client protocol, rules 655 to 664): the requests it holds while open, approved or
// paying, a reconnect's sync naming them again, a full device's approval sent again while its request is open, its answer to the held
// request sent once and never again, and the stop, held until your Sylo says it back; a companion holds no payment and may only stop them.
import { describe, expect, it } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, PAY_MINOR, PAY_WAITING_MINOR, type PayFrame, type PayRequestFrame, type PayWaitingFrame, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 20, 12, 0, 0);

function session(companion = false): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    ...(companion ? { companion: true } : {}),
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

/** A device's connection of `minor`, its sync over, with `synced` frames in the sync: what it sent from the welcome on. */
function connect(chat: ChatSession, minor = SESSION_MINOR, ...synced: ServerFrame[]): Step {
  chat.connected();
  return feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, ...synced, { type: "pong" });
}

function opened(chat = session(), minor = SESSION_MINOR, ...synced: ServerFrame[]): ChatSession {
  connect(chat, minor, ...synced);
  return chat;
}

const request = (requestId: string, state: PayFrame["state"] = "open", more: Partial<PayFrame> = {}): PayFrame => ({
  type: "pay",
  requestId,
  state,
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
const held = (requestId: string): PayRequestFrame => ({
  type: "pay_request",
  requestId,
  method: "POST",
  url: "https://api.pay.example/v1/confirm",
  headers: [["content-type", "application/x-www-form-urlencoded"]],
  body: encodeBase64url(new TextEncoder().encode("card=4242")),
});
const ACTION = "A".repeat(400);
const APPROVAL = "B".repeat(200);

describe("payment requests in the session", () => {
  it("holds a request while it is open, approved or paying, and tells each change", () => {
    const chat = opened();
    expect(chat.takesPays).toBe(true);
    expect(feed(chat, request("pay-1")).events).toEqual([{ kind: "pay", request: request("pay-1") }]);
    feed(chat, request("pay-1", "approved", { mine: true }));
    expect(chat.pays.get("pay-1")).toMatchObject({ state: "approved", mine: true });
    feed(chat, request("pay-1", "paying", { mine: true }));
    expect(chat.pays.get("pay-1")?.state).toBe("paying");
    expect(feed(chat, request("pay-1", "paid", { mine: true })).events).toEqual([{ kind: "pay", request: request("pay-1", "paid", { mine: true }) }]);
    expect(chat.pays.has("pay-1")).toBe(false);
  });

  it("forgets a request a reconnect's sync no longer names: it ended while the device was away", () => {
    const chat = opened();
    feed(chat, request("pay-1"), request("pay-2"));
    chat.disconnected();
    const again = connect(chat, SESSION_MINOR, request("pay-2"));
    expect(again.events).toContainEqual({ kind: "pay_gone", requestId: "pay-1" });
    expect(again.events).not.toContainEqual({ kind: "pay_gone", requestId: "pay-2" });
    expect([...chat.pays.keys()]).toEqual(["pay-2"]);
  });

  it("sends an approval while the request is open, again after each sync that shows it open, and not once it was taken", () => {
    const chat = opened();
    feed(chat, request("pay-1"));
    const approved = chat.approvePay("pay-1", ACTION, APPROVAL);
    expect(sent(approved)).toEqual([{ type: "pay_approve", requestId: "pay-1", action: ACTION, approval: APPROVAL }]);
    expect(approved.events).toEqual([{ kind: "pay_sent", requestId: "pay-1", frame: "approve", outcome: "sent" }]);
    chat.disconnected();
    expect(sent(connect(chat, SESSION_MINOR, request("pay-1")))).toContainEqual({
      type: "pay_approve",
      requestId: "pay-1",
      action: ACTION,
      approval: APPROVAL,
    });
    feed(chat, request("pay-1", "approved", { mine: true }));
    chat.disconnected();
    expect(sent(connect(chat, SESSION_MINOR, request("pay-1", "approved", { mine: true }))).filter((frame) => frame.type === "pay_approve")).toEqual([]);
  });

  it("sends a refused approval no more: the request stays open for the person to approve again", () => {
    const chat = opened();
    feed(chat, request("pay-1"));
    chat.approvePay("pay-1", ACTION, APPROVAL);
    expect(feed(chat, { type: "pay_refused", requestId: "pay-1", code: "expired" }).events).toEqual([
      { kind: "pay_refused", requestId: "pay-1", code: "expired" },
    ]);
    chat.disconnected();
    expect(sent(connect(chat, SESSION_MINOR, request("pay-1"))).filter((frame) => frame.type === "pay_approve")).toEqual([]);
    expect(sent(chat.approvePay("pay-1", ACTION, APPROVAL))).toHaveLength(1);
  });

  it("declines an open request, and approves or declines nothing that isn't open", () => {
    const chat = opened();
    feed(chat, request("pay-1"));
    expect(sent(chat.declinePay("pay-1"))).toEqual([{ type: "pay_decline", requestId: "pay-1" }]);
    feed(chat, request("pay-1", "declined"));
    const late = chat.approvePay("pay-1", ACTION, APPROVAL);
    expect(late.frames).toEqual([]);
    expect(late.events).toEqual([{ kind: "pay_sent", requestId: "pay-1", frame: "approve", outcome: "closed" }]);
  });

  it("answers the held request once, and never again after the sync holds it again", () => {
    const chat = opened();
    feed(chat, request("pay-1", "paying", { mine: true }));
    expect(feed(chat, held("pay-1")).events).toEqual([{ kind: "pay_request", request: held("pay-1") }]);
    expect(chat.payRequests.has("pay-1")).toBe(true);
    const answer = { status: 200, headers: [["content-type", "application/json"]] as [string, string][], body: "e30" };
    expect(sent(chat.answerPay("pay-1", answer))).toEqual([{ type: "pay_answer", requestId: "pay-1", ...answer }]);
    expect(chat.payRequests.has("pay-1")).toBe(false);
    expect(sent(chat.failPay("pay-1", "outcome_unknown", true))).toEqual([]);
    chat.disconnected();
    const again = connect(chat, SESSION_MINOR, request("pay-1", "paying", { mine: true }), held("pay-1"));
    expect(again.events.filter((event) => event.kind === "pay_request")).toEqual([]);
    expect(sent(again).filter((frame) => frame.type === "pay_answer")).toEqual([]);
  });

  it("sends an answer made while no connection was open on the next one, once", () => {
    const chat = opened();
    feed(chat, request("pay-1", "paying", { mine: true }), held("pay-1"));
    chat.disconnected();
    const failed = chat.failPay("pay-1", "outcome_unknown", true);
    expect(failed.frames).toEqual([]);
    expect(failed.events).toEqual([{ kind: "pay_sent", requestId: "pay-1", frame: "failed", outcome: "held" }]);
    expect(sent(connect(chat, SESSION_MINOR, request("pay-1", "paying", { mine: true }), held("pay-1")))).toContainEqual({
      type: "pay_failed",
      requestId: "pay-1",
      code: "outcome_unknown",
      sent: true,
    });
    chat.disconnected();
    expect(sent(connect(chat)).filter((frame) => frame.type === "pay_failed")).toEqual([]);
  });

  it("tells the code of an answer its core refused, and outcome_unknown alone to a connection below minor 65", () => {
    const chat = opened();
    feed(chat, request("pay-1", "paying", { mine: true }), held("pay-1"));
    expect(sent(chat.failPay("pay-1", "answer_holds_card", true))).toEqual([{ type: "pay_failed", requestId: "pay-1", code: "answer_holds_card", sent: true }]);
    const older = opened(session(), PAY_WAITING_MINOR - 1);
    feed(older, request("pay-2", "paying", { mine: true }), held("pay-2"));
    expect(sent(older.failPay("pay-2", "bad_answer", true))).toEqual([{ type: "pay_failed", requestId: "pay-2", code: "outcome_unknown", sent: true }]);
  });

  it("answers no request it was never handed", () => {
    const chat = opened();
    feed(chat, request("pay-1", "paying", { mine: true }));
    const step = chat.failPay("pay-1", "wrong_host", false);
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "pay_sent", requestId: "pay-1", frame: "failed", outcome: "closed" }]);
  });

  it("holds the stop until your Sylo says it back, and sends it again after a sync that doesn't", () => {
    const chat = session();
    chat.connected();
    expect(chat.setPayStop(true).events).toEqual([{ kind: "pay_sent", frame: "stop", outcome: "held" }]);
    expect(chat.payStop).toEqual({ on: undefined, at: undefined, wanted: true });
    const synced = feed(
      chat,
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "pay_stop", on: false, at: 0 },
      { type: "pong" },
    );
    expect(sent(synced)).toContainEqual({ type: "pay_stop_set", on: true });
    expect(feed(chat, { type: "pay_stop", on: true, at: AT }).events).toEqual([{ kind: "pay_stop", on: true, at: AT }]);
    expect(chat.payStop).toEqual({ on: true, at: AT, wanted: undefined });
    chat.disconnected();
    expect(sent(connect(chat, SESSION_MINOR, { type: "pay_stop", on: true, at: AT })).filter((frame) => frame.type === "pay_stop_set")).toEqual([]);
  });

  it("gives a companion no payment, and lets it stop payments but never let them go again", () => {
    const chat = session(true);
    chat.connected();
    const key = "A".repeat(40);
    const challenge = "c".repeat(43);
    feed(chat, { type: "welcome", minor: SESSION_MINOR, serverMinor: SESSION_MINOR, activationKey: key, challenge });
    chat.prove(challenge, { grant: "g".repeat(200), proof: "p".repeat(100) });
    feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, activationKey: key });
    expect(chat.takesPays).toBe(false);
    expect(feed(chat, request("pay-1")).events).toEqual([]);
    expect(chat.pays.size).toBe(0);
    expect(sent(chat.setPayStop(true))).toEqual([{ type: "pay_stop_set", on: true }]);
    const off = chat.setPayStop(false);
    expect(off.frames).toEqual([]);
    expect(off.events).toEqual([{ kind: "pay_sent", frame: "stop", outcome: "unsupported" }]);
    expect(feed(chat, { type: "pay_stop", on: true, at: AT }).events).toEqual([{ kind: "pay_stop", on: true, at: AT }]);
  });

  it("tells a companion what waits on the phone, while it does, and forgets one a reconnect's sync no longer names", () => {
    const chat = session(true);
    chat.connected();
    const key = "A".repeat(40);
    const challenge = "c".repeat(43);
    feed(chat, { type: "welcome", minor: SESSION_MINOR, serverMinor: SESSION_MINOR, activationKey: key, challenge });
    chat.prove(challenge, { grant: "g".repeat(200), proof: "p".repeat(100) });
    feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, activationKey: key }, { type: "pong" });
    const waiting = (requestId: string, state: PayWaitingFrame["state"] = "open"): PayWaitingFrame => ({
      type: "pay_waiting",
      requestId,
      runId: "run-7",
      state,
      expires: AT + 600_000,
    });
    expect(feed(chat, waiting("pay-1")).events).toEqual([{ kind: "pay_waiting", request: waiting("pay-1") }]);
    expect(feed(chat, waiting("pay-2")).events).toEqual([{ kind: "pay_waiting", request: waiting("pay-2") }]);
    expect([...chat.payWaits.keys()]).toEqual(["pay-1", "pay-2"]);
    expect(feed(chat, waiting("pay-1", "approved")).events).toEqual([{ kind: "pay_waiting", request: waiting("pay-1", "approved") }]);
    expect(feed(chat, waiting("pay-1", "paid")).events).toEqual([{ kind: "pay_waiting_gone", requestId: "pay-1" }]);
    expect(chat.pays.size).toBe(0);
    chat.disconnected();
    chat.connected();
    feed(chat, { type: "welcome", minor: SESSION_MINOR, serverMinor: SESSION_MINOR, activationKey: key, challenge });
    chat.prove(challenge, { grant: "g".repeat(200), proof: "p".repeat(100) });
    const again = feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, activationKey: key }, { type: "pong" });
    expect(again.events).toContainEqual({ kind: "pay_waiting_gone", requestId: "pay-2" });
    expect(chat.payWaits.size).toBe(0);
    // A full device holds the request itself, never this.
    const device = opened();
    expect(feed(device, waiting("pay-3")).events).toEqual([]);
    expect(device.payWaits.size).toBe(0);
  });

  it("takes no payment on a connection older than the card store", () => {
    const chat = opened(session(), PAY_MINOR - 1);
    expect(chat.takesPays).toBe(false);
    expect(chat.setPayStop(true).frames).toEqual([]);
  });
});
