// A picture of a session's transcript, one part at a time (client protocol, rule 1083, capability `remote_transcript_pictures`): the frame's limits, who may send
// it and on what connection, and that a device asks only what the host's own argument check takes.
import { describe, expect, it } from "vitest";
import { checkArgs, MAX_CODE_FILE_PARTS } from "../host/ops.ts";
import { ADVERTISED_CAPS, CAPS, CAPS_MINOR, speaks } from "./caps.ts";
import { CAP_CLIENT_CHECKS, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  clientFrameSchema,
  DEVICE_ONLY_TYPES,
  PROTOCOL_MINOR,
  REMOTE_ANY_CLIENT_TYPES,
  type RemotePictureFrame,
  type ServerFrame,
  typeMinors,
} from "./frames.ts";
import { REMOTE_FILES_MINOR } from "./remote-files.ts";
import { ChatSession } from "./session.ts";

const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";
const AT = Date.UTC(2026, 10, 10, 12, 0, 0);
const ask: RemotePictureFrame = { type: "remote_picture", requestId: "rq-1", hostId: "host-1", session: SESSION, line: 320_678, n: 1, part: 1 };
const accepts = (frame: unknown) => clientFrameSchema.safeParse(frame).success;
const wire = (frame: unknown) => JSON.stringify({ v: 1, ...(frame as object) });
const take = (role: "client" | "companion", caps: readonly string[], frame: unknown = ask) =>
  receiveClientFrame("open", wire(frame), { role, minor: PROTOCOL_MINOR, caps: new Set(caps) });

describe("the capability", () => {
  it("is a named capability with its words and no minor, advertised, and checked on the frame it adds", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_transcript_pictures;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/remote_picture/u);
    expect(ADVERTISED_CAPS).toContain("remote_transcript_pictures");
    expect(CAP_CLIENT_CHECKS.map(([cap]) => cap)).toContain("remote_transcript_pictures");
    expect(CAPS_MINOR).toBe(273);
    expect(speaks({ minor: PROTOCOL_MINOR, caps: new Set(["remote_transcript_pictures"]) }, "remote_transcript_pictures")).toBe(true);
    expect(speaks(PROTOCOL_MINOR, "remote_transcript_pictures")).toBe(false);
  });

  it("refuses the frame from a connection that did not say it, as a type it does not define, and takes it from one that did", () => {
    expect(take("client", [])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", ["remote_follow", "remote_marks"])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", ["remote_transcript_pictures"])).toMatchObject({ ok: true, frame: ask });
  });

  it("lets a companion send it only with the capability, and no other frame a device keeps", () => {
    // a read: a companion takes it on its own capability alone, and with the rest of the Remote requests where its connection also said `remote_any_client`
    expect(DEVICE_ONLY_TYPES.has("remote_picture")).toBe(false);
    expect(REMOTE_ANY_CLIENT_TYPES.has("remote_picture")).toBe(true);
    expect(take("companion", ["remote_any_client", "remote_transcript_pictures"])).toMatchObject({ ok: true, frame: { type: "remote_picture" } });
    // the frame is its own capability's whatever else a connection said: `remote_any_client` alone does not define it
    expect(take("companion", ["remote_any_client"])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("companion", ["remote_transcript_pictures"])).toMatchObject({ ok: true, frame: { type: "remote_picture" } });
    expect(take("companion", [])).toMatchObject({ ok: false, code: "device_required" });
    expect(take("companion", ["remote_companion_files"])).toMatchObject({ ok: false, code: "device_required" });
    const send = { type: "remote_send", requestId: "rq-2", hostId: "host-1", session: SESSION, text: "go" };
    expect(take("companion", ["remote_transcript_pictures"], send)).toMatchObject({ ok: false, code: "device_required" });
    // a companion's file read is a capability of its own: this one does not open it
    const file = { type: "remote_file", requestId: "rq-3", hostId: "host-1", session: SESSION, path: "/a/b.md", part: 1 };
    expect(take("companion", ["remote_transcript_pictures"], file)).toMatchObject({ ok: false, code: "device_required" });
    expect(take("companion", ["remote_companion_files"], { ...ask, requestId: "rq-4" })).toMatchObject({ ok: false, code: "device_required" });
  });

  it("is answered by remote_file_part, a frame no capability changes: its minor is the file's", () => {
    expect(typeMinors.get("remote_file_part")).toBe(REMOTE_FILES_MINOR);
    expect(() => encodeServerFrame({ type: "remote_picture" } as unknown as ServerFrame)).toThrow();
  });
});

describe("the frame", () => {
  it("names a host, a session, a line, a picture of the line and a part, and nothing else", () => {
    expect(accepts(ask)).toBe(true);
    const { session: _, ...none } = ask;
    expect(accepts(none)).toBe(false);
    expect(accepts({ ...none, run: RUN })).toBe(false);
    expect(accepts({ ...ask, run: RUN })).toBe(false);
    expect(accepts({ ...ask, path: "/a/b.png" })).toBe(false);
    expect(accepts({ ...ask, extra: 1 })).toBe(false);
    expect(accepts({ ...ask, session: SESSION.toUpperCase() })).toBe(false);
    for (const missing of ["requestId", "hostId", "line", "n", "part"] as const) {
      const { [missing]: __, ...rest } = ask;
      expect(accepts(rest), missing).toBe(false);
    }
  });

  it("takes a line of 1 to 1000000, a picture of 1 to 12 and a part of 1 to 295, whole numbers only", () => {
    expect(accepts({ ...ask, line: 1, n: 12, part: MAX_CODE_FILE_PARTS })).toBe(true);
    expect(accepts({ ...ask, line: 1_000_000 })).toBe(true);
    for (const [member, bad] of [
      ["line", 0],
      ["line", 1_000_001],
      ["line", 1.5],
      ["line", "7"],
      ["line", -1],
      ["n", 0],
      ["n", 13],
      ["n", 1.5],
      ["part", 0],
      ["part", 296],
      ["part", 1.5],
      ["part", "1"],
    ] as const) {
      expect(accepts({ ...ask, [member]: bad }), `${member} ${bad}`).toBe(false);
    }
  });

  it("asks only what the host takes: every frame the schema accepts is a code_session_picture the host's own check accepts", () => {
    for (const frame of [ask, { ...ask, line: 1, n: 12, part: 295 }, { ...ask, line: 1_000_000 }]) {
      const args = { session: frame.session, line: frame.line, n: frame.n, part: frame.part };
      expect(checkArgs("code_session_picture", args), JSON.stringify(args)).toEqual({ ok: true });
    }
    for (const bad of [{ line: 0 }, { line: 1_000_001 }, { n: 0 }, { n: 13 }, { part: 0 }, { part: 296 }]) {
      const args = { session: SESSION, line: 7, n: 1, part: 1, ...bad };
      expect(checkArgs("code_session_picture", args), JSON.stringify(args)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

function opened(caps: readonly string[]): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: [...caps] },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }));
  }
  return chat;
}

describe("a device's session", () => {
  it("sends the ask at once on a connection that said the capability", () => {
    const step = opened(["remote_transcript_pictures"]).remote(ask);
    expect(step.frames.map((each) => JSON.parse(each))).toEqual([{ v: 1, ...ask }]);
  });

  it("settles the ask in the step, nothing sent and none kept, on a connection that did not say it", () => {
    const step = opened([]).remote(ask);
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "remote_not_sent", requestId: "rq-1" }]);
  });
});
