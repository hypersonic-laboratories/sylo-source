// The wire of capabilities (rule 10): `hello.caps` and `welcome.caps` at the codec, and the check that refuses a capability's frame from a connection that
// did not declare it. caps.test.ts holds the registry and the encoder's lowering; session.test.ts what the session says; the edge's caps-wire.test.ts the server.
import { describe, expect, test } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR, type Cap, MAX_HELLO_CAPS } from "./caps.ts";
import { decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame, undeclaredCap } from "./codec.ts";
import type { ClientFrame, HostFrame } from "./frames.ts";

const hello = (caps: unknown): string => JSON.stringify({ v: 1, type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps });
const receive = (wire: string) => receiveClientFrame("hello", wire, { role: "client", minor: CAPS_MINOR });

describe("hello.caps", () => {
  test("is taken in a hello of any role, whatever the names, so an unknown one is the server's to ignore", () => {
    for (const role of ["client", "companion", "host"] as const) {
      const wire = JSON.stringify({ v: 1, type: "hello", minor: role === "host" ? 1 : CAPS_MINOR, afterSeq: 0, caps: ["tapped", "no_such_cap"] });
      expect(receiveClientFrame("hello", wire, { role, minor: CAPS_MINOR }), role).toMatchObject({
        ok: true,
        frame: { type: "hello", caps: ["tapped", "no_such_cap"] },
      });
    }
    expect(receive(hello(["a".repeat(32)]))).toMatchObject({ ok: true });
  });

  test("holds 1 to 80 names, each of the right shape and once", () => {
    const eighty = Array.from({ length: MAX_HELLO_CAPS }, (_, index) => `cap_${index}`);
    expect(receive(hello(eighty))).toMatchObject({ ok: true });
    for (const caps of [[...eighty, "one_more"], [], ["Tapped"], ["1tapped"], ["tapped!"], ["tapped", "tapped"], ["a".repeat(33)], [""], "tapped", [1], null]) {
      expect(receive(hello(caps)), JSON.stringify(caps)).toMatchObject({ ok: false, code: "invalid_frame" });
    }
  });

  test("takes every capability this build advertises, with room for ten more, so merged lanes never push a hello over the limit", () => {
    expect(ADVERTISED_CAPS.length + 10).toBeLessThanOrEqual(MAX_HELLO_CAPS);
    expect(() => encodeClientFrame({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: [...ADVERTISED_CAPS] })).not.toThrow();
  });

  test("is refused by the encoder when malformed, so a client can't send one", () => {
    const frame = { type: "hello", minor: CAPS_MINOR, afterSeq: 0 } as const;
    expect(encodeClientFrame({ ...frame, caps: ["tapped"] })).toContain('"caps":["tapped"]');
    expect(() => encodeClientFrame({ ...frame, caps: ["tapped", "tapped"] })).toThrow(FrameError);
    expect(() => encodeClientFrame({ ...frame, caps: ["Nope"] })).toThrow(FrameError);
  });
});

describe("welcome.caps", () => {
  const welcome = (minor: number, caps: string[]) => ({ type: "welcome", minor, latestSeq: 0, serverMinor: minor, caps }) as const;

  test("is written to a connection of CAPS_MINOR or more, however few it names", () => {
    for (const caps of [[], ["tapped"]]) {
      const wire = encodeServerFrame(welcome(CAPS_MINOR, caps), CAPS_MINOR);
      expect(decodeServerFrame(wire)).toEqual({ ok: true, frame: welcome(CAPS_MINOR, caps) });
    }
  });

  test("is refused below CAPS_MINOR, in the encoder and the decoder", () => {
    expect(() => encodeServerFrame(welcome(CAPS_MINOR - 1, []), CAPS_MINOR - 1)).toThrow(FrameError);
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...welcome(CAPS_MINOR - 1, ["tapped"]) }))).toEqual({ ok: false, code: "invalid_frame" });
  });

  test("is refused when malformed", () => {
    const wire = (caps: unknown) => JSON.stringify({ v: 1, type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps });
    expect(decodeServerFrame(wire(["Tapped"]))).toEqual({ ok: false, code: "invalid_frame" });
    expect(decodeServerFrame(wire("tapped"))).toEqual({ ok: false, code: "invalid_frame" });
  });
});

describe("a capability's frames from a connection that did not declare it", () => {
  const frame = { type: "ping" } as ClientFrame;
  const uses: readonly (readonly [Cap, (frame: ClientFrame | HostFrame) => "invalid_frame" | "unknown_frame" | undefined])[] = [
    ["tapped", (each) => (each.type === "ping" ? "unknown_frame" : undefined)],
  ];

  // `tapped` took minor 254, so a connection below it speaks it only by name: the cases are a connection of minor 0.
  test("are refused unless the connection speaks the capability, a missing set being none", () => {
    expect(undeclaredCap(frame, { minor: 0, caps: new Set() }, uses)).toBe("unknown_frame");
    expect(undeclaredCap(frame, { minor: 0, caps: new Set(["activity"]) }, uses)).toBe("unknown_frame");
    expect(undeclaredCap(frame, { minor: 0, caps: new Set(["tapped"]) }, uses)).toBeUndefined();
    expect(undeclaredCap({ type: "typing" } as ClientFrame, { minor: 0, caps: new Set() }, uses)).toBeUndefined();
  });

  test("have no check today, so every frame of a connection without capabilities is read as before", () => {
    expect(receiveClientFrame("open", '{"v":1,"type":"ping"}', { role: "client", minor: CAPS_MINOR })).toMatchObject({ ok: true });
  });
});

describe("signin_hold (a device's word on a sign-in request)", () => {
  const wire = (extra: object) => JSON.stringify({ v: 1, type: "signin_hold", requestId: "AAAAAAAAAAAAAAAAAAAAAA", ...extra });

  test("is taken with a state and, for needs_you alone, one reason of the fixed set; nothing else may ride on it", () => {
    for (const body of [{ state: "answering" }, { state: "needs_you", why: "no_password" }]) {
      expect(receiveClientFrame("open", wire(body), { role: "client", minor: CAPS_MINOR, caps: new Set(["signin_hold"]) }), JSON.stringify(body)).toMatchObject(
        { ok: true },
      );
    }
    for (const body of [
      { state: "needs_you" },
      { state: "answering", why: "caps" },
      { state: "needs_you", why: "evernote.com" },
      { state: "answering", site: "evernote.com" },
    ]) {
      expect(receiveClientFrame("open", wire(body), { role: "client", minor: CAPS_MINOR, caps: new Set(["signin_hold"]) }), JSON.stringify(body)).toMatchObject(
        {
          ok: false,
          code: "invalid_frame",
        },
      );
    }
  });

  test("takes the word vault_unreadable only from a connection that said signin_vault_unreadable too, and never_fill from one that did not (capability signin_vault_unreadable)", () => {
    const body = { state: "needs_you", why: "vault_unreadable" };
    const both = { role: "client", minor: CAPS_MINOR, caps: new Set(["signin_hold", "signin_vault_unreadable"]) } as const;
    const holdOnly = { role: "client", minor: CAPS_MINOR, caps: new Set(["signin_hold"]) } as const;
    expect(receiveClientFrame("open", wire(body), both)).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", wire(body), holdOnly)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire({ state: "needs_you", why: "never_fill" }), holdOnly)).toMatchObject({ ok: true });
  });

  test("is refused from a connection that did not say the capability", () => {
    const frame = { type: "signin_hold", requestId: "AAAAAAAAAAAAAAAAAAAAAA", state: "answering" } as ClientFrame;
    expect(undeclaredCap(frame, { minor: CAPS_MINOR, caps: new Set() })).toBe("unknown_frame");
    expect(undeclaredCap(frame, { minor: CAPS_MINOR, caps: new Set(["signin_hold"]) })).toBeUndefined();
  });
});

// A picture with no words (capability remote_attach_alone): the frame schema is the boundary for an empty text, the capability for who may send one.
describe("a remote_send with no words (capability remote_attach_alone)", () => {
  const Session = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
  const base = { v: 1, requestId: "rq-1", hostId: "host-1", session: Session };
  const send = (body: object): string => JSON.stringify({ ...base, type: "remote_send", ...body });
  const start = (body: object): string => JSON.stringify({ ...base, session: undefined, type: "remote_start", folder: "~/Projects/app", ...body });
  const open = (caps: string[]) => ({ role: "client", minor: CAPS_MINOR, caps: new Set(caps) }) as const;
  const said = ["remote_attach", "remote_session_attach", "remote_attach_alone"];

  test("is taken with attachments from a connection that said it, and refused from one that did not", () => {
    const wire = send({ text: "", attachments: ["pic-1"] });
    expect(receiveClientFrame("open", wire, open(said))).toMatchObject({ ok: true, frame: { type: "remote_send", text: "", attachments: ["pic-1"] } });
    expect(receiveClientFrame("open", wire, open(["remote_attach", "remote_session_attach"]))).toMatchObject({ ok: false, code: "invalid_frame" });
    // to a run too
    const run = send({ session: undefined, run: "r0000000000000001", text: "", attachments: ["pic-1"] });
    expect(receiveClientFrame("open", run, open(["remote_attach"]))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", run, open(["remote_attach", "remote_attach_alone"]))).toMatchObject({ ok: true });
  });

  test("is refused with no attachments, whatever the connection said", () => {
    expect(receiveClientFrame("open", send({ text: "" }), open(said))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", send({ text: "", attachments: [] }), open(said))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  test("changes nothing for words: still needs words alone, and takes words with or without attachments as before", () => {
    expect(receiveClientFrame("open", send({ text: "Go on." }), open([]))).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", send({ text: "Look.", attachments: ["pic-1"] }), open(said))).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", send({ text: "\u0007" }), open(said))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  test("never lets a start through with no words", () => {
    expect(receiveClientFrame("open", start({ text: "", attachments: ["pic-1"] }), open(said))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", start({ text: "" }), open(said))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", start({ text: "Fix it.", attachments: ["pic-1"] }), open(said))).toMatchObject({ ok: true });
  });

  test("is checked in CAP_CLIENT_CHECKS and nothing else of a frame", () => {
    const empty = { type: "remote_send", requestId: "rq-1", hostId: "host-1", session: Session, text: "", attachments: ["pic-1"] } as ClientFrame;
    expect(undeclaredCap(empty, { minor: CAPS_MINOR, caps: new Set(["remote_attach", "remote_session_attach"]) })).toBe("invalid_frame");
    expect(undeclaredCap(empty, { minor: CAPS_MINOR, caps: new Set(said) })).toBeUndefined();
  });
});
