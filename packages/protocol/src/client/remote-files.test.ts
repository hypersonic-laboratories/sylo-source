// A file of a coding session's folders, one part at a time (client protocol, rule 1045): each limit of the two frames, the pairing of a part with its size, who
// may ask, what an older connection is told, and that a device does what the host's own argument check does.
import { describe, expect, it } from "vitest";
import { fitsArg, MAX_CODE_FILE_BYTES, MAX_CODE_FILE_PARTS } from "../host/ops.ts";
import { APPS_MINOR } from "./apps.ts";
import { decodeClientFrame, decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { clientFrameSchema, DEVICE_ONLY_TYPES, PROTOCOL_MINOR, REMOTE_ANY_CLIENT_TYPES, type ServerFrame, serverFrameSchema, typeMinors } from "./frames.ts";
import {
  isRemoteFilePath,
  MAX_REMOTE_FILE_BYTES,
  MAX_REMOTE_FILE_DATA,
  MAX_REMOTE_FILE_PARTS,
  REMOTE_FILE_PART_BYTES,
  REMOTE_FILES_MINOR,
  remoteFilePartBytes,
} from "./remote-files.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";
// biome-ignore lint/security/noSecrets: a run id in the wrong case.
const UPPER_RUN = "r0123456789ABCDEF";
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const AT = Date.UTC(2026, 10, 5, 12, 0, 0);
const ask = { type: "remote_file", requestId: "rq-1", hostId: "host-1", session: SESSION, path: "/Users/me/app/notes.md", part: 1 } as const;
const accepts = (frame: unknown) => clientFrameSchema.safeParse(frame).success;
const part = (over: Record<string, unknown> = {}) => ({
  type: "remote_file_part",
  requestId: "rq-1",
  name: "notes.md",
  size: 10,
  part: 1,
  parts: 1,
  data: "A".repeat(14),
  ...over,
});
const told = (frame: unknown) => serverFrameSchema.safeParse(frame).success;

describe("what a device asks for", () => {
  it("names a run or a session, never both and never neither", () => {
    expect(accepts(ask)).toBe(true);
    const { session: _, ...none } = ask;
    expect(accepts({ ...none, run: RUN })).toBe(true);
    expect(accepts(none)).toBe(false);
    expect(accepts({ ...ask, run: RUN })).toBe(false);
    expect(accepts({ ...ask, session: SESSION.toUpperCase() })).toBe(false);
    expect(accepts({ ...none, run: UPPER_RUN })).toBe(false);
  });

  it("takes a part from 1 to the most a file has, and nothing else", () => {
    expect(MAX_REMOTE_FILE_PARTS).toBe(295);
    expect(accepts({ ...ask, part: 295 })).toBe(true);
    for (const bad of [0, 296, -1, 1.5, "1"]) {
      expect(accepts({ ...ask, part: bad }), String(bad)).toBe(false);
    }
    expect(accepts({ ...ask, extra: 1 })).toBe(false);
  });

  it("takes a path of at most 1024 bytes that is absolute or in the home folder, with no empty, . or .. segment and no control character", () => {
    for (const good of ["/a", "/Users/me/app/notes.md", "~/notes.md", "/a b/é.md", "/a/..b", "/a/.hidden/x"]) {
      expect(accepts({ ...ask, path: good }), good).toBe(true);
    }
    for (const bad of ["", "~", "/", "notes.md", "./notes.md", "/a/../b", "/a/./b", "/a//b", "/a/", "~/", "~x/a", "/a\nb", "/a\u0000b", "/a\ud800"]) {
      expect(accepts({ ...ask, path: bad }), JSON.stringify(bad)).toBe(false);
    }
    expect(accepts({ ...ask, path: `/${"a".repeat(1023)}` })).toBe(true);
    expect(accepts({ ...ask, path: `/${"a".repeat(1024)}` })).toBe(false);
    // 341 characters of three bytes are 1023 bytes: the limit counts bytes, not characters
    expect(accepts({ ...ask, path: `/${"é".repeat(511)}` })).toBe(true);
    expect(accepts({ ...ask, path: `/${"é".repeat(512)}` })).toBe(false);
  });

  it("asks only what the host takes: every path the frame accepts is one the host's own check accepts too, and the parts and size agree", () => {
    expect(MAX_REMOTE_FILE_BYTES).toBe(MAX_CODE_FILE_BYTES);
    expect(MAX_REMOTE_FILE_PARTS).toBe(MAX_CODE_FILE_PARTS);
    for (const path of ["/a", "/Users/me/app/notes.md", "~/notes.md", "/a b/é.md", "/a/..b", `/${"é".repeat(511)}`]) {
      expect(isRemoteFilePath(path), path).toBe(true);
      expect(fitsArg("code_file_read", "path", path), path).toBe(true);
    }
    for (const path of ["/a/../b", "/a//b", "x", "/a\nb"]) {
      expect(isRemoteFilePath(path), path).toBe(false);
      expect(fitsArg("code_file_read", "path", path), path).toBe(false);
    }
  });

  it("is a companion's where its connection said remote_any_client, and minor 224 and no earlier", () => {
    expect(DEVICE_ONLY_TYPES.has("remote_file")).toBe(false);
    expect(REMOTE_ANY_CLIENT_TYPES.has("remote_file")).toBe(true);
    expect(REMOTE_FILES_MINOR).toBe(224);
    expect(typeMinors.get("remote_file")).toBe(REMOTE_FILES_MINOR);
    expect(typeMinors.get("remote_file_part")).toBe(REMOTE_FILES_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_FILES_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REMOTE_FILES_MINOR);
  });

  it("is refused below minor 224 as unknown, and from a companion as device_required, whatever its minor", () => {
    const wire = JSON.stringify({ v: 1, ...ask });
    const take = (role: "client" | "companion", minor: number) => receiveClientFrame("open", wire, { role, minor });
    expect(take("client", REMOTE_FILES_MINOR - 1)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", REMOTE_FILES_MINOR)).toMatchObject({ ok: true });
    expect(take("companion", REMOTE_FILES_MINOR)).toMatchObject({ ok: false, code: "device_required" });
    expect(take("companion", REMOTE_FILES_MINOR - 1)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(decodeClientFrame(wire)).toMatchObject({ ok: true });
  });

  // Capability remote_any_client: a browser reads a file as a full device does. The earlier remote_companion_files opens nothing now.
  it("is taken from a companion that said remote_any_client, and refused from one that did not, or that said only remote_companion_files", () => {
    const wire = JSON.stringify({ v: 1, ...ask });
    const take = (caps: string[]) => receiveClientFrame("open", wire, { role: "companion", minor: REMOTE_FILES_MINOR, caps: new Set(caps) });
    expect(take(["remote_any_client"])).toMatchObject({ ok: true, frame: { type: "remote_file" } });
    expect(take([])).toMatchObject({ ok: false, code: "device_required" });
    expect(take(["remote_companion_files"])).toMatchObject({ ok: false, code: "device_required" });
    expect(take(["remote_attach", "remote_session_attach"])).toMatchObject({ ok: false, code: "device_required" });
  });

  it("is taken with the rest of a companion's acting asks on the one capability: words, start, interrupt, models and setup", () => {
    const caps = new Set(["remote_any_client"]);
    const others = [
      { type: "remote_send", requestId: "rq-2", hostId: "host-1", session: ask.session, text: "go" },
      { type: "remote_start", requestId: "rq-3", hostId: "host-1", folder: "~/a", text: "go" },
      { type: "remote_interrupt", requestId: "rq-4", hostId: "host-1", run: "r0000000000000001" },
      { type: "remote_models", requestId: "rq-5", hostId: "host-1" },
      { type: "remote_setup", requestId: "rq-6", hostId: "host-1", do: "enable" },
    ];
    for (const frame of others) {
      const wire = JSON.stringify({ v: 1, ...frame });
      expect(receiveClientFrame("open", wire, { role: "companion", minor: PROTOCOL_MINOR, caps }), frame.type).toMatchObject({ ok: true });
      expect(receiveClientFrame("open", wire, { role: "companion", minor: PROTOCOL_MINOR }), frame.type).toMatchObject({ ok: false, code: "device_required" });
    }
  });

  it("is unknown below minor 224 even with the capability", () => {
    const wire = JSON.stringify({ v: 1, ...ask });
    expect(receiveClientFrame("open", wire, { role: "companion", minor: REMOTE_FILES_MINOR - 1, caps: new Set(["remote_any_client"]) })).toMatchObject({
      ok: false,
      code: "unknown_frame",
    });
  });
});

describe("what the server gives", () => {
  it("is a part with its place, the file's size and the part's bytes in base64url", () => {
    expect(told(part())).toBe(true);
    expect(told(part({ extra: 1 }))).toBe(false);
    expect(told(part({ requestId: "" }))).toBe(false);
  });

  it("holds a part's bytes to the size: a whole part is 14250 bytes in 19000 characters, and the last is what is left", () => {
    expect(REMOTE_FILE_PART_BYTES).toBe(14_250);
    expect(MAX_REMOTE_FILE_DATA).toBe(19_000);
    expect(told(part({ size: 14_250, data: "A".repeat(19_000) }))).toBe(true);
    expect(told(part({ size: 14_250, data: "A".repeat(18_999) }))).toBe(false);
    expect(told(part({ size: 14_251, parts: 2, data: "A".repeat(19_000) }))).toBe(true);
    expect(told(part({ size: 14_251, parts: 2, part: 2, data: "A".repeat(2) }))).toBe(true);
    expect(told(part({ size: 14_251, parts: 2, part: 2, data: "A".repeat(3) }))).toBe(false);
    expect(told(part({ size: 10, data: "A".repeat(19_001) }))).toBe(false);
    expect(told(part({ size: 10, data: "" }))).toBe(false);
    expect(told(part({ data: "AAA=" }))).toBe(false);
    expect(told(part({ data: "AA+/AAAAAAAAAA" }))).toBe(false);
    expect(told(part({ data: "AA-_AAAAAAAAAA" }))).toBe(true);
  });

  it("holds the size to the most a file has, and the parts to the size", () => {
    expect(told(part({ size: 0, data: "A" }))).toBe(false);
    expect(told(part({ size: MAX_REMOTE_FILE_BYTES + 1, parts: 296, part: 296, data: "A".repeat(2) }))).toBe(false);
    const last = MAX_REMOTE_FILE_BYTES - 294 * 14_250;
    expect(told(part({ size: MAX_REMOTE_FILE_BYTES, parts: 295, part: 295, data: "A".repeat(Math.ceil((last * 4) / 3)) }))).toBe(true);
    expect(told(part({ size: 10, parts: 2 }))).toBe(false);
    expect(told(part({ size: 10, part: 2 }))).toBe(false);
    expect(told(part({ size: 10, part: 0 }))).toBe(false);
    expect(remoteFilePartBytes(10, 1)).toBe(10);
    expect(remoteFilePartBytes(10, 2)).toBeUndefined();
    expect(remoteFilePartBytes(0, 1)).toBeUndefined();
  });

  it("names the file by its last segment: 1 to 255 bytes, no slash and no control character", () => {
    expect(told(part({ name: "a".repeat(255) }))).toBe(true);
    expect(told(part({ name: "a".repeat(256) }))).toBe(false);
    expect(told(part({ name: "é".repeat(127) }))).toBe(true);
    expect(told(part({ name: "é".repeat(128) }))).toBe(false);
    for (const bad of ["", "a/b", "a\nb", "a\ud800"]) {
      expect(told(part({ name: bad })), JSON.stringify(bad)).toBe(false);
    }
  });

  it("is sent at minor 224 and not below, and is read by a client of it", () => {
    const frame = part() as ServerFrame;
    expect(() => encodeServerFrame(frame, REMOTE_FILES_MINOR - 1)).toThrow();
    const wire = encodeServerFrame(frame, REMOTE_FILES_MINOR);
    expect(decodeServerFrame(wire)).toEqual({ ok: true, frame });
  });
});

function sent(step: Step) {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(minor: number): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, APPS_MINOR));
  }
  return chat;
}

describe("a device's session", () => {
  it("sends the ask at once on an open connection of minor 224, and tells the part as a remote event", () => {
    const chat = opened(REMOTE_FILES_MINOR);
    expect(sent(chat.remote(ask))).toEqual([ask]);
    const frame = part() as ServerFrame;
    expect(chat.received(encodeServerFrame(frame, REMOTE_FILES_MINOR)).events).toEqual([{ kind: "remote", frame }]);
  });

  it("does not send it on a connection below 218, and never keeps it to send later", () => {
    const old = opened(APPS_MINOR);
    expect(old.takesRemote).toBe(true);
    const step = old.remote(ask);
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "remote_not_sent", requestId: "rq-1" }]);
  });
});
