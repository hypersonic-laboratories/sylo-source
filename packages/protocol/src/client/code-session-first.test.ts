// A session is started and written by its own id (capabilities `code_session_first`, `data_receipts`, `data_list_whole` and `remote_peer_allow`; changes of the same names):
// the codec takes each new member only from a connection that said the capability, a session never puts one on the wire without it, and the data frames are lowered for one
// that did not.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS, CAPS_MINOR } from "./caps.ts";
import { encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 19, 12, 0, 0);
const ID = "6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7";
const start = (body: object = {}): string =>
  JSON.stringify({ v: 1, type: "remote_start", requestId: "rq-1", hostId: "host-1", folder: "~/Developer/app", text: "Hello.", ...body });
const allow = (body: object = {}): string =>
  JSON.stringify({ v: 1, type: "remote_peer_allow", requestId: "rq-2", hostId: "host-1", confirm: "passkey", ...body });
const speech = (caps: string[]) => ({ role: "client", minor: CAPS_MINOR, caps: new Set(caps) }) as const;

describe("the capabilities are named, with words and no minor", () => {
  it.each(["code_session_first", "data_receipts", "data_list_whole", "remote_peer_allow"] as const)("%s", (name) => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS[name];
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toBeTruthy();
    expect(ADVERTISED_CAPS).toContain(name);
  });
});

describe("remote_start names its session (code_session_first)", () => {
  it("takes the id from a connection that said the capability, and only a lowercase UUID", () => {
    expect(receiveClientFrame("open", start({ session: ID }), speech(["code_session_first"]))).toMatchObject({ ok: true, frame: { session: ID } });
    expect(receiveClientFrame("open", start({ session: ID.toUpperCase() }), speech(["code_session_first"]))).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });
    expect(receiveClientFrame("open", start({ session: "not-a-uuid" }), speech(["code_session_first"]))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("refuses the id from a connection that did not say it, and changes nothing for a start with none", () => {
    expect(receiveClientFrame("open", start({ session: ID }), speech([]))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", start(), speech([]))).toMatchObject({ ok: true });
  });

  const open = (caps: readonly string[]): ChatSession => {
    const session = new ChatSession({ afterSeq: 0, newId: () => "id-1", caps: caps as never });
    session.connected();
    session.received(JSON.stringify({ v: 1, type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps }));
    session.received(JSON.stringify({ v: 1, type: "pong" }));
    return session;
  };
  const named = { type: "remote_start", requestId: "rq-1", hostId: "host-1", folder: "~/Developer/app", text: "Hello.", session: ID } as const;

  it("is put on the wire by a session that said it, and never by one that did not (it says so at once)", () => {
    expect(open(["code_session_first"]).remote(named).frames).toHaveLength(1);
    const step = open([]).remote(named);
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "remote_not_sent", requestId: "rq-1", code: "unsupported" });
  });

  it("tells a device which computers speak it, and leaves it out for a connection that does not", () => {
    const hosts = { type: "hosts", hosts: [{ hostId: "host-1", platform: "macos", state: "ready", since: AT, linkedAt: AT, first: true }] } as const;
    expect(encodeServerFrame(hosts as never, { minor: CAPS_MINOR, caps: new Set(["code_session_first"]) })).toContain('"first":true');
    expect(encodeServerFrame(hosts as never, { minor: CAPS_MINOR, caps: new Set() })).not.toContain("first");
  });
});

describe("remote_peer_allow carries a passkey confirmation (remote_peer_allow)", () => {
  it("takes the literal passkey only, and never a tap or no confirmation", () => {
    const can = speech(["remote_peer_allow"]);
    expect(receiveClientFrame("open", allow(), can)).toMatchObject({ ok: true, frame: { confirm: "passkey" } });
    expect(receiveClientFrame("open", allow({ confirm: "tap" }), can)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", allow({ confirm: undefined }), can)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", allow({ confirm: true }), can)).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("is a frame a connection that did not say the capability does not define", () => {
    expect(receiveClientFrame("open", allow(), speech([]))).toMatchObject({ ok: false, code: "unknown_frame" });
  });
});
