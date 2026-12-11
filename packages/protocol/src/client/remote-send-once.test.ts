// A Remote send is delivered once (capability `remote_send_once`, change `changes/remote_send_once.md`): `again` says the request was asked before, and only a
// connection that said the capability may carry it, in the codec (a server refuses it) and in a session (a client never puts it on the wire).
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS, CAPS_MINOR } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const wire = (body: object): string =>
  JSON.stringify({ v: 1, type: "remote_send", requestId: "rq-1", hostId: "host-1", run: "r0000000000000001", text: "Look.", ...body });
const speech = (caps: string[]) => ({ role: "client", minor: CAPS_MINOR, caps: new Set(caps) }) as const;

describe("remote_send_once", () => {
  it("is a named capability with words and no minor of its own", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_send_once;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/again/u);
    expect(ADVERTISED_CAPS).toContain("remote_send_once");
  });

  it("is taken from a connection that said it, send or check, and refused from one that did not", () => {
    for (const again of ["send", "check"]) {
      expect(receiveClientFrame("open", wire({ again }), speech(["remote_send_once"])), again).toMatchObject({ ok: true, frame: { again } });
      expect(receiveClientFrame("open", wire({ again }), speech([])), again).toMatchObject({ ok: false, code: "invalid_frame" });
    }
  });

  it("changes nothing for a first ask, and takes no other word for again", () => {
    expect(receiveClientFrame("open", wire({}), speech([]))).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", wire({ again: "twice" }), speech(["remote_send_once"]))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  const open = (caps: readonly string[]): ChatSession => {
    const session = new ChatSession({ afterSeq: 0, newId: () => "id-1", caps: caps as never });
    session.connected();
    session.received(JSON.stringify({ v: 1, type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps }));
    session.received(JSON.stringify({ v: 1, type: "pong" }));
    return session;
  };
  const again = { type: "remote_send", requestId: "rq-1", hostId: "host-1", run: "r0000000000000001", text: "Look.", again: "send" } as const;

  it("is put on the wire by a session that said it, and never by one that did not (it says so at once)", () => {
    const can = open(["remote_send_once"]);
    expect(can.takesRemoteSendOnce).toBe(true);
    expect(can.remote(again).frames).toHaveLength(1);
    const cannot = open([]);
    expect(cannot.takesRemoteSendOnce).toBe(false);
    const step = cannot.remote(again);
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "remote_not_sent", requestId: "rq-1", code: "unsupported" });
    // a first ask is as it always was
    const { again: _again, ...first } = again;
    expect(cannot.remote(first).frames).toHaveLength(1);
  });
});
