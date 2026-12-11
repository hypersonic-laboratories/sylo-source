// Signing in from a device (rules 591 to 600), past what the vectors say: the frames at their limits, and where a frame is taken.
import { describe, expect, test } from "vitest";
import { utf8Length } from "../json.ts";
import { decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  CODEC_MINOR,
  DEVICE_ONLY_TYPES,
  forMinor,
  frameMinor,
  HOST_KEY_MINOR,
  MAX_CODE_PARTS,
  MAX_FILL_KEY_TEXT,
  MAX_FILL_SEAL_TEXT,
  MAX_FRAME_BYTES,
  MIN_CODE_PARTS,
  PROTOCOL_MINOR,
  SIGNIN_CODE_MINOR,
  SIGNIN_LINK_MINOR,
  SIGNIN_MINOR,
  type SigninFrame,
  typeMinors,
} from "./frames.ts";

const request: SigninFrame = {
  type: "signin",
  requestId: "req-1",
  state: "open",
  runId: "run-7",
  fill: "AAECAwQFBgcICQoLDA0ODw",
  key: "A".repeat(80),
  origin: "https://login.example.com",
  top: "https://www.example.com",
  field: "password",
  username: true,
  expires: 1_791_300_540_000,
};

describe("sign-in frames", () => {
  test("come with 1.45, a minor the codec and the server speak", () => {
    expect(SIGNIN_MINOR).toBe(45);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(SIGNIN_MINOR);
    for (const type of ["signin", "signin_answer", "signin_decline"]) {
      expect(typeMinors.get(type), type).toBe(SIGNIN_MINOR);
    }
    expect(() => encodeServerFrame(request, SIGNIN_MINOR - 1)).toThrow();
  });

  test("a request reads back as it was written, in each state", () => {
    for (const state of ["open", "filling", "filled", "declined", "taken", "ended", "expired"] as const) {
      const frame: SigninFrame = { ...request, state, ...(state === "filling" || state === "filled" ? { mine: true } : {}) };
      expect(decodeServerFrame(encodeServerFrame(frame, SIGNIN_MINOR)), state).toEqual({ ok: true, frame });
    }
    const failed: SigninFrame = { ...request, state: "failed", code: "changed", mine: true };
    expect(decodeServerFrame(encodeServerFrame(failed, SIGNIN_MINOR))).toEqual({ ok: true, frame: failed });
  });

  test("a code only with failed, mine only once an answer was taken, and a code's page has no username field", () => {
    for (const frame of [
      { ...request, state: "failed" },
      { ...request, state: "filled", code: "changed" },
      { ...request, mine: true },
      { ...request, state: "declined", mine: true },
      { ...request, field: "code", username: true },
      { ...request, origin: "https://login.example.com." },
      { ...request, top: "http://www.example.com" },
      { ...request, fill: "AAECAwQFBgcICQoLDA0OD" },
      { ...request, key: "A".repeat(MAX_FILL_KEY_TEXT + 1) },
    ]) {
      expect(() => encodeServerFrame(frame as SigninFrame, SIGNIN_MINOR), JSON.stringify(frame)).toThrow();
    }
    expect(() => encodeServerFrame({ ...request, field: "code", username: false }, SIGNIN_MINOR)).not.toThrow();
  });

  test("the longest request and answer fit a frame", () => {
    const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    const widest: SigninFrame = {
      ...request,
      requestId: "i".repeat(64),
      runId: "r".repeat(64),
      state: "failed",
      code: "c".repeat(48),
      mine: true,
      key: "A".repeat(MAX_FILL_KEY_TEXT),
      origin: `https://${host}:65535`,
      top: `https://${host}:65535`,
    };
    expect(utf8Length(encodeServerFrame(widest, SIGNIN_MINOR))).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    const answer = encodeClientFrame({ type: "signin_answer", requestId: "i".repeat(64), sealed: "A".repeat(MAX_FILL_SEAL_TEXT) });
    expect(utf8Length(answer)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(() => encodeClientFrame({ type: "signin_answer", requestId: "req-1", sealed: "A".repeat(MAX_FILL_SEAL_TEXT + 1) })).toThrow();
  });

  test("only a full device answers or declines, on a connection of minor 45 or more", () => {
    const answer = `{"v":1,"type":"signin_answer","requestId":"req-1","sealed":"${"A".repeat(400)}"}`;
    const decline = '{"v":1,"type":"signin_decline","requestId":"req-1"}';
    expect(DEVICE_ONLY_TYPES.has("signin_answer") && DEVICE_ONLY_TYPES.has("signin_decline")).toBe(true);
    for (const wire of [answer, decline]) {
      expect(receiveClientFrame("open", wire, { role: "client", minor: SIGNIN_MINOR })).toMatchObject({ ok: true, phase: "open" });
      expect(receiveClientFrame("open", wire, { role: "client", minor: SIGNIN_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
      expect(receiveClientFrame("open", wire, { role: "companion", minor: SIGNIN_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
      expect(receiveClientFrame("open", wire, { role: "host", minor: SIGNIN_MINOR })).toEqual({ ok: false, code: "unknown_frame", close: false });
    }
  });
});

describe("a sign-in from the person's own Chrome", () => {
  const { key, ...plain } = request;
  const chrome: SigninFrame = { ...plain, signed: key as string, grant: "AAECAwQFBgcICQoLDA0ODw" };

  test("carries its signed key in `signed` with its grant from 1.73; an older connection gets it as a `key` it can seal to nothing", () => {
    expect(HOST_KEY_MINOR).toBe(73);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(HOST_KEY_MINOR);
    expect(decodeServerFrame(encodeServerFrame(chrome, HOST_KEY_MINOR))).toEqual({ ok: true, frame: chrome });
    expect(forMinor(chrome, HOST_KEY_MINOR - 1)).toEqual(request);
    expect(forMinor(request, HOST_KEY_MINOR - 1)).toBe(request);
  });

  test("is a `key`, or a `signed` with its `grant`, never both and never one without the other", () => {
    for (const frame of [
      { ...chrome, key },
      { ...request, grant: chrome.grant },
      { ...plain, signed: chrome.signed },
      plain,
      { ...chrome, grant: undefined },
    ]) {
      expect(() => encodeServerFrame(frame as SigninFrame, HOST_KEY_MINOR), JSON.stringify(Object.keys(frame))).toThrow();
    }
  });

  test("a grant and a signed key are base64url and no longer than a key", () => {
    for (const grant of ["", "not base64url!", "A".repeat(2800), 7]) {
      expect(() => encodeServerFrame({ ...chrome, grant } as SigninFrame, HOST_KEY_MINOR), String(grant)).toThrow();
    }
    expect(() => encodeServerFrame({ ...chrome, signed: "A".repeat(2800) }, HOST_KEY_MINOR)).toThrow();
  });
});

describe("one-time codes on a sign-in (rules 736 to 744)", () => {
  const codeRequest: SigninFrame = { ...request, field: "code", username: false, parts: 6, mail: true };

  test("come with 1.64, which the codec reads and writes ahead of the server", () => {
    expect(SIGNIN_CODE_MINOR).toBe(64);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(SIGNIN_CODE_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    expect(typeMinors.get("signin_mail")).toBe(SIGNIN_CODE_MINOR);
    expect([MIN_CODE_PARTS, MAX_CODE_PARTS]).toEqual([2, 8]);
  });

  test("a code's parts and the emailed code reach a connection of 1.64, and an older one gets the request without them", () => {
    expect(decodeServerFrame(encodeServerFrame(codeRequest, SIGNIN_CODE_MINOR))).toEqual({ ok: true, frame: codeRequest });
    const { parts: _, mail: __, ...older } = codeRequest;
    expect(forMinor(codeRequest, SIGNIN_CODE_MINOR - 1)).toEqual(older);
    expect(decodeServerFrame(encodeServerFrame(codeRequest, SIGNIN_CODE_MINOR - 1))).toEqual({ ok: true, frame: older });
    expect(forMinor(request, SIGNIN_CODE_MINOR - 1)).toBe(request);
  });

  test("parts and mail only on a code's request, parts from 2 to 8, mail only true", () => {
    for (const frame of [
      { ...request, parts: 6 },
      { ...request, mail: true },
      { ...codeRequest, parts: MIN_CODE_PARTS - 1 },
      { ...codeRequest, parts: MAX_CODE_PARTS + 1 },
      { ...codeRequest, parts: 6.5 },
      { ...codeRequest, mail: false },
    ]) {
      expect(() => encodeServerFrame(frame as SigninFrame, SIGNIN_CODE_MINOR), JSON.stringify(frame)).toThrow();
    }
  });

  test("the look's state goes only to a connection of 1.64, and only a full device of 1.64 asks for one", () => {
    const look = { type: "signin_mail", requestId: "req-1", state: "looking" } as const;
    expect(decodeServerFrame(encodeServerFrame(look, SIGNIN_CODE_MINOR))).toEqual({ ok: true, frame: look });
    expect(() => encodeServerFrame(look, SIGNIN_CODE_MINOR - 1)).toThrow();
    const ask = '{"v":1,"type":"signin_mail","requestId":"req-1"}';
    expect(DEVICE_ONLY_TYPES.has("signin_mail")).toBe(true);
    expect(receiveClientFrame("open", ask, { role: "client", minor: SIGNIN_CODE_MINOR })).toMatchObject({ ok: true, phase: "open" });
    expect(receiveClientFrame("open", ask, { role: "client", minor: SIGNIN_CODE_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", ask, { role: "companion", minor: SIGNIN_CODE_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
  });
});

describe("an emailed sign-in link (rule 739)", () => {
  const { key: _key, fill: _fill, ...base } = request;
  const link: SigninFrame = { ...base, field: "code", username: false, mail: true, link: true };

  test("comes with 1.190, the minor the codec, the session and the server speak", () => {
    expect(SIGNIN_LINK_MINOR).toBe(190);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(SIGNIN_LINK_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(SIGNIN_LINK_MINOR);
    expect(frameMinor(link)).toBe(SIGNIN_LINK_MINOR);
    expect(frameMinor(request)).toBe(SIGNIN_MINOR);
  });

  test("reads back as it was written in each state, and goes to no connection below 1.190", () => {
    for (const state of ["open", "filling", "filled", "failed", "declined", "taken", "ended", "expired"] as const) {
      const frame: SigninFrame = {
        ...link,
        state,
        ...(state === "failed" ? { code: "failed" } : {}),
        ...(state === "filling" || state === "filled" ? { mine: true } : {}),
      };
      expect(decodeServerFrame(encodeServerFrame(frame, SIGNIN_LINK_MINOR)), state).toEqual({ ok: true, frame });
      expect(() => encodeServerFrame(frame, SIGNIN_LINK_MINOR - 1), state).toThrow();
    }
  });

  test("a link has a code's field and the emailed mail, no key, signed key, grant, fill, parts or username", () => {
    for (const frame of [
      { ...link, field: "password" },
      { ...link, mail: undefined },
      { ...link, username: true },
      { ...link, parts: 6 },
      { ...link, fill: request.fill },
      { ...link, key: request.key },
      { ...link, signed: request.key, grant: request.fill },
      { ...link, link: false },
    ]) {
      expect(() => encodeServerFrame(frame as SigninFrame, SIGNIN_LINK_MINOR), JSON.stringify(Object.keys(frame))).toThrow();
    }
  });

  test("a request that is no link has its fill", () => {
    const { fill: _, ...noFill } = request;
    expect(() => encodeServerFrame(noFill as SigninFrame, SIGNIN_LINK_MINOR)).toThrow();
    expect(() => encodeServerFrame({ ...request, fill: undefined } as unknown as SigninFrame, SIGNIN_LINK_MINOR)).toThrow();
    expect(decodeServerFrame(encodeServerFrame(request, SIGNIN_LINK_MINOR))).toEqual({ ok: true, frame: request });
  });

  test("a full device's `signin_clear` is a frame of 1.190 alone: unknown below it, refused from a companion, and one member", () => {
    const clear = '{"v":1,"type":"signin_clear","requestId":"req-1"}';
    expect(typeMinors.get("signin_clear")).toBe(SIGNIN_LINK_MINOR);
    expect(DEVICE_ONLY_TYPES.has("signin_clear")).toBe(true);
    expect(encodeClientFrame({ type: "signin_clear", requestId: "req-1" })).toBe(clear);
    expect(receiveClientFrame("open", clear, { role: "client", minor: SIGNIN_LINK_MINOR })).toMatchObject({ ok: true, phase: "open" });
    expect(receiveClientFrame("open", clear, { role: "client", minor: SIGNIN_LINK_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", clear, { role: "companion", minor: SIGNIN_LINK_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
    expect(
      receiveClientFrame("open", '{"v":1,"type":"signin_clear","requestId":"req-1","site":"x"}', { role: "client", minor: SIGNIN_LINK_MINOR }),
    ).toMatchObject({ ok: false });
  });
});
