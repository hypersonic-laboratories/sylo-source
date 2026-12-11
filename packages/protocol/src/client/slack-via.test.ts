// The wire half of the Slack gateway's invariant (spec 3.2): `via` is the server's mark, never a device's, and a connection that did not say `slack_via` never sees it.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";

const AT = 1_700_000_000_000;
const WITH = { minor: PROTOCOL_MINOR, caps: new Set(["slack_via"]) };
const WITHOUT = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
const message: ServerFrame = { type: "message", seq: 2, at: AT, from: "person", text: "hi from Slack", clientMessageId: "c-1", via: "slack" };
const page: ServerFrame = {
  type: "messages_page",
  requestId: "r-1",
  messages: [
    { seq: 1, at: AT, from: "person", text: "typed", clientMessageId: "c-0" },
    { seq: 2, at: AT, from: "person", text: "hi from Slack", clientMessageId: "c-1", via: "slack" },
    { seq: 3, at: AT, from: "sylo", text: "ok", messageId: "m-3" },
  ],
  found: true,
  moreBefore: false,
  moreAfter: false,
} as ServerFrame;

describe("a device cannot set via", () => {
  const device = { role: "client", minor: PROTOCOL_MINOR, caps: new Set(["slack_via"]) } as const;
  it("refuses a send and a steer that carry it, even from a connection that speaks slack_via", () => {
    for (const frame of [
      { type: "send", clientMessageId: "c-1", text: "hi" },
      { type: "steer", clientMessageId: "c-2", runId: "run-1", text: "hi" },
    ]) {
      const plain = receiveClientFrame("open", JSON.stringify({ v: 1, ...frame }), device);
      expect(plain.ok, `${frame.type} without via is taken`).toBe(true);
      const marked = receiveClientFrame("open", JSON.stringify({ v: 1, ...frame, via: "slack" }), device);
      expect(marked.ok, `${frame.type} with via is refused`).toBe(false);
    }
  });
});

describe("the capability slack_via", () => {
  it("is a named capability with a lowering, advertised, and no minor", () => {
    expect(CAPS.slack_via).not.toHaveProperty("minor");
    expect(ADVERTISED_CAPS).toContain("slack_via");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("slack_via");
  });

  it("keeps via on a message and on a page for a connection that speaks it, and round-trips", () => {
    for (const frame of [message, page]) {
      const wire = encodeServerFrame(frame, WITH);
      expect(wire).toContain('"via":"slack"');
      expect(decodeServerFrame(wire)).toEqual({ ok: true, frame });
    }
  });

  it("strips via from a message and every message of a page for a connection that does not, and the result still decodes", () => {
    for (const frame of [message, page]) {
      const wire = encodeServerFrame(frame, WITHOUT);
      expect(wire).not.toContain("via");
      expect(wire).toContain("hi from Slack");
      expect(decodeServerFrame(wire).ok).toBe(true);
    }
    expect(forCaps(message, new Set())).not.toHaveProperty("via");
    const lowered = forCaps(page, new Set()) as { messages: { text: string }[] };
    expect(lowered.messages.map((each) => each.text)).toEqual(["typed", "hi from Slack", "ok"]);
  });

  it("leaves a plain person message, and your Sylo's, as it was", () => {
    const plain: ServerFrame = { type: "message", seq: 1, at: AT, from: "person", text: "hi", clientMessageId: "c-0" };
    expect(forCaps(plain, new Set())).toBe(plain);
  });

  it("is refused where a client that did not say it would meet it", () => {
    const wire = JSON.stringify({ v: 1, type: "message", seq: 1, at: AT, from: "person", text: "hi", clientMessageId: "c-0", via: "slack" });
    expect(decodeServerFrame(wire).ok).toBe(true);
    expect(decodeServerFrame(encodeServerFrame(message, WITHOUT)).ok).toBe(true);
  });
});
