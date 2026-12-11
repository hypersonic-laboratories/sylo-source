// Eight pictures and files to a message (capability `attach_eight`, change `changes/attach_eight.md`): the codec refuses a 7th and an 8th from a connection that did
// not say it, and a 5th to 8th of a Remote message, the schema stops at 8 for everyone, and a connection without it is sent the first 6 of a message that has more.
import { describe, expect, it } from "vitest";
import { ATTACH_LIMITS, attachMax, REMOTE_BEFORE_EIGHT } from "./attachments.ts";
import { ADVERTISED_CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { MAX_REMOTE_ATTACHMENTS, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const ids = (count: number): string[] => Array.from({ length: count }, (_, at) => `a${at + 1}`);
const CAN = { minor: CAPS_MINOR, caps: new Set(["attach_eight", "remote_attach", "remote_session_attach"]) };
const CANNOT = { minor: CAPS_MINOR, caps: new Set(["remote_attach", "remote_session_attach"]) };
const send = (count: number): string =>
  JSON.stringify({ v: 1, type: "send", clientMessageId: "6f1c2b9e-3d4a-4c8e-9b7f-0a1e2d3c4b5a", text: "", attachments: ids(count) });
const remoteSend = (count: number): string =>
  JSON.stringify({ v: 1, type: "remote_send", requestId: "rq-1", hostId: "host-1", run: "r0000000000000001", text: "Look.", attachments: ids(count) });
const remoteStart = (count: number): string =>
  JSON.stringify({ v: 1, type: "remote_start", requestId: "rq-2", hostId: "host-1", folder: "~/Projects/app", text: "Look.", attachments: ids(count) });
const taken = (wire: string, speech: { minor: number; caps: ReadonlySet<string> }) => receiveClientFrame("open", wire, { role: "client", ...speech });

describe("attach_eight", () => {
  it("is a named capability the build says in its hello, and one constant is the limit of the chat and of Remote", () => {
    expect(ADVERTISED_CAPS).toContain("attach_eight");
    expect(ATTACH_LIMITS.perMessage).toBe(8);
    expect(MAX_REMOTE_ATTACHMENTS).toBe(ATTACH_LIMITS.perMessage);
    expect(ATTACH_LIMITS.perMessageBeforeEight).toBe(6);
    expect(REMOTE_BEFORE_EIGHT).toBe(4);
  });

  it("is the limit of a connection by what it said", () => {
    expect([attachMax(CAN), attachMax(CAN, true), attachMax(CANNOT), attachMax(CANNOT, true), attachMax(CAPS_MINOR), attachMax(0, true)]).toEqual([
      8, 8, 6, 4, 6, 4,
    ]);
  });

  it("takes 1 to 6 sends of a connection that did not say it and refuses the 7th and the 8th, as 7 always was", () => {
    for (const count of [1, 5, 6]) {
      expect(taken(send(count), CANNOT).ok, `${count}`).toBe(true);
    }
    for (const count of [7, 8]) {
      expect(taken(send(count), CANNOT), `${count}`).toMatchObject({ ok: false, code: "invalid_frame" });
    }
  });

  it("takes 5 to 8 sends of one that did, and refuses a 9th whatever it said", () => {
    for (const count of [5, 6, 7, 8]) {
      expect(taken(send(count), CAN).ok, `${count}`).toBe(true);
    }
    expect(taken(send(9), CAN)).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("takes 5 to 8 attachments of a remote_send and a remote_start only from a connection that said it", () => {
    for (const wire of [remoteSend, remoteStart]) {
      for (const count of [1, 4]) {
        expect(taken(wire(count), CANNOT).ok, `${wire.name} ${count} without`).toBe(true);
      }
      for (const count of [5, 6, 7, 8]) {
        expect(taken(wire(count), CANNOT), `${wire.name} ${count} without`).toMatchObject({ ok: false, code: "invalid_frame" });
        expect(taken(wire(count), CAN).ok, `${wire.name} ${count} with`).toBe(true);
      }
      expect(taken(wire(9), CAN), `${wire.name} 9 with`).toMatchObject({ ok: false, code: "invalid_frame" });
    }
  });

  const refs = (count: number) => ids(count).map((id) => ({ id, kind: "image" as const, name: `${id}.jpg`, mime: "image/webp", size: 1000, w: 10, h: 10 }));
  const message = (count: number): ServerFrame => ({
    type: "message",
    seq: 3,
    at: 1_794_013_200_000,
    from: "person",
    text: "",
    clientMessageId: "c-1",
    attachments: refs(count),
  });
  const page = (count: number): ServerFrame => ({
    type: "messages_page",
    requestId: "r-1",
    messages: [
      { seq: 3, at: 1_794_013_200_000, from: "person", text: "see", clientMessageId: "c-1", attachments: refs(count) },
      { seq: 4, at: 1_794_013_200_000, from: "sylo", text: "ok", messageId: "m-4" },
    ],
    found: true,
    moreBefore: false,
    moreAfter: false,
  });

  it("sends a message of 8 whole to a connection that said it, and the first 6 to one that did not", () => {
    const whole = decodeServerFrame(encodeServerFrame(message(8), CAN));
    expect(whole).toEqual({ ok: true, frame: message(8) });
    const cut = decodeServerFrame(encodeServerFrame(message(8), CANNOT));
    expect(cut).toEqual({ ok: true, frame: message(6) });
    const pageCut = decodeServerFrame(encodeServerFrame(page(7), CANNOT));
    expect(pageCut).toMatchObject({ ok: true, frame: { type: "messages_page", messages: [{ attachments: refs(6) }, { seq: 4 }] } });
    expect(decodeServerFrame(encodeServerFrame(page(7), CAN))).toEqual({ ok: true, frame: page(7) });
  });

  it("changes nothing for a message of 6 or fewer", () => {
    for (const count of [1, 6]) {
      expect(decodeServerFrame(encodeServerFrame(message(count), CANNOT))).toEqual({ ok: true, frame: message(count) });
    }
  });

  it("refuses a message of 9 on the wire", () => {
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...message(9) }))).toMatchObject({ ok: false, code: "invalid_frame" });
  });
});

describe("a session's sendAttached", () => {
  const open = (caps: readonly string[]): ChatSession => {
    const session = new ChatSession({ afterSeq: 0, newId: () => "id-1", caps: caps as never });
    session.connected();
    session.received(JSON.stringify({ v: 1, type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps }));
    session.received(JSON.stringify({ v: 1, type: "pong" }));
    return session;
  };
  const problemOf = (session: ChatSession, count: number): string | undefined => {
    const step = session.sendAttached("", ids(count));
    const event = step.events.find((each) => each.kind === "not_sent");
    return event?.kind === "not_sent" ? event.problem : undefined;
  };

  it("sends 8 on a connection that said attach_eight, and refuses 7 and 8 on one that did not", () => {
    const can = open(["attach_eight"]);
    for (const count of [6, 7, 8]) {
      expect(problemOf(can, count), `${count} with`).toBeUndefined();
    }
    expect(problemOf(can, 9)).toBe("no_attachments");
    const cannot = open([]);
    expect(problemOf(cannot, 6)).toBeUndefined();
    for (const count of [7, 8]) {
      expect(problemOf(cannot, count), `${count} without`).toBe("no_attachments");
    }
  });

  it("goes under the clientMessageId the client made before its pictures were up, and never twice under it", () => {
    const session = open(["attach_eight"]);
    const frames = session.sendAttached("look", ids(2), { clientMessageId: "made-at-the-tap" }).frames.map((frame) => JSON.parse(String(frame)));
    expect(frames).toEqual([expect.objectContaining({ type: "send", clientMessageId: "made-at-the-tap", text: "look", attachments: ids(2) })]);
    expect(session.sendAttached("look", ids(2), { clientMessageId: "made-at-the-tap" }).frames).toEqual([]);
    expect(session.pending.map((each) => each.frame.clientMessageId)).toEqual(["made-at-the-tap"]);
  });
});

describe("a session's remote() and the count the connection takes", () => {
  const open = (caps: readonly string[]): ChatSession => {
    const session = new ChatSession({ afterSeq: 0, newId: () => "id-1", caps: caps as never });
    session.connected();
    session.received(JSON.stringify({ v: 1, type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps }));
    session.received(JSON.stringify({ v: 1, type: "pong" }));
    return session;
  };
  const Sends = (count: number) =>
    [
      { type: "remote_send", requestId: "rq-1", hostId: "host-1", run: "r0000000000000001", text: "Look.", attachments: ids(count) },
      { type: "remote_start", requestId: "rq-2", hostId: "host-1", folder: "~/Projects/app", text: "Look.", attachments: ids(count) },
    ] as const;

  it("never puts 5 to 8 on the wire on a connection that did not say attach_eight, and says so at once", () => {
    const session = open(["remote_attach", "remote_session_attach"]);
    for (const count of [5, 8]) {
      for (const frame of Sends(count)) {
        const step = session.remote(frame);
        expect(step.frames, `${frame.type} ${count}`).toEqual([]);
        expect(step.events).toContainEqual({ kind: "remote_not_sent", requestId: frame.requestId, code: "attach_count" });
      }
    }
    for (const frame of Sends(4)) {
      const step = session.remote(frame);
      expect(step.frames, `${frame.type} 4`).toHaveLength(1);
      expect(step.events.some((event) => event.kind === "remote_not_sent")).toBe(false);
    }
  });

  it("sends 8 on a connection that said it", () => {
    const session = open(["remote_attach", "remote_session_attach", "attach_eight"]);
    for (const frame of Sends(8)) {
      expect(session.remote(frame).frames, frame.type).toHaveLength(1);
    }
  });
});
