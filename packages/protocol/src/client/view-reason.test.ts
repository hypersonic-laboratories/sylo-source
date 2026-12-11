// Why a browser was refused a view of the person's own Chrome (client protocol 1.265, rule 338): `reason` on a `view_refused`, written to a connection of the
// minor and left off below it, and told by the session as the refusal's own member.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { PROTOCOL_MINOR, type ServerFrame, VIEW_REASON_MINOR, viewRefusedReasons } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 1, 12, 0, 0);
const refused = (extra: Record<string, unknown>): ServerFrame =>
  ({ type: "view_refused", requestId: "req-1", code: "device_required", ...extra }) as ServerFrame;

function opened(minor: number): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame));
  }
  return chat;
}

describe("why a view was refused (rule 338)", () => {
  it("is the two states a browser can be turned down for, from the minor that added them", () => {
    expect(VIEW_REASON_MINOR).toBe(265);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(VIEW_REASON_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(VIEW_REASON_MINOR);
    expect([...viewRefusedReasons]).toEqual(["fill", "no_view"]);
  });

  it("is written whole to a connection of the minor", () => {
    for (const reason of viewRefusedReasons) {
      expect(decodeServerFrame(encodeServerFrame(refused({ reason }), VIEW_REASON_MINOR))).toEqual({ ok: true, frame: refused({ reason }) });
    }
  });

  it("is left off for a connection below it, which would refuse a member it does not know, and the refusal still reads", () => {
    for (const minor of [VIEW_REASON_MINOR - 1, 254, 152, 36]) {
      expect(decodeServerFrame(encodeServerFrame(refused({ reason: "fill" }), minor)), String(minor)).toEqual({ ok: true, frame: refused({}) });
    }
  });

  it("belongs to the code device_required alone, and is no other word than a state", () => {
    expect(() => encodeServerFrame(refused({ code: "unavailable", reason: "fill" }), VIEW_REASON_MINOR)).toThrow();
    expect(() => encodeServerFrame(refused({ reason: "https://example.com/sign-in" }), VIEW_REASON_MINOR)).toThrow();
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...refused({ reason: "old_client" }) })).ok).toBe(false);
  });

  it("is told by the session with the refusal, and a refusal without one tells none", () => {
    const chat = opened(VIEW_REASON_MINOR);
    chat.openView("req-1", "run-1");
    const withReason = chat.received(encodeServerFrame(refused({ reason: "no_view" })));
    expect(withReason.events).toEqual([{ kind: "view", requestId: "req-1", outcome: "refused", code: "device_required", reason: "no_view" }]);
    chat.openView("req-2", "run-1");
    const bare = chat.received(encodeServerFrame({ type: "view_refused", requestId: "req-2", code: "device_required" }));
    expect(bare.events).toEqual([{ kind: "view", requestId: "req-2", outcome: "refused", code: "device_required" }]);
  });
});
