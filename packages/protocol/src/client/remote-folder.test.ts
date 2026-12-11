// A folder of a session's folders, listed on the person's device (client protocol, rule 1101, capability `remote_folder_list`): the asking frame's limits, who may send
// it and on what connection, and the answer's shape.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS, CAPS_MINOR, speaks } from "./caps.ts";
import { CAP_CLIENT_CHECKS, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  CAP_LOWERINGS,
  clientFrameSchema,
  DEVICE_ONLY_TYPES,
  PROTOCOL_MINOR,
  REMOTE_ANY_CLIENT_TYPES,
  type RemoteFolderFrame,
  type RemoteFolderOpenFrame,
  type ServerFrame,
  serverFrameSchema,
  typeMinors,
} from "./frames.ts";
import { ChatSession } from "./session.ts";

const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";
const ask: RemoteFolderOpenFrame = { type: "remote_folder_open", requestId: "rq-1", hostId: "host-1", session: SESSION, path: "~/proj/src" };
const answer: RemoteFolderFrame = {
  type: "remote_folder",
  requestId: "rq-1",
  path: "~/proj/src",
  name: "src",
  entries: [
    { name: "lib", kind: "folder", mtime: 1_700_000_000 },
    { name: "a.ts", kind: "file", size: 120, mtime: 1_700_000_100 },
    { name: "latest", kind: "link" },
    { name: "Documents", kind: "guarded" },
  ],
  more: 0,
  truncated: false,
};
const accepts = (frame: unknown) => clientFrameSchema.safeParse(frame).success;
const heard = (frame: unknown) => serverFrameSchema.safeParse(frame).success;
const wire = (frame: unknown) => JSON.stringify({ v: 1, ...(frame as object) });
const take = (role: "client" | "companion", caps: readonly string[], frame: unknown = ask) =>
  receiveClientFrame("open", wire(frame), { role, minor: PROTOCOL_MINOR, caps: new Set(caps) });

describe("the capability", () => {
  it("is a named capability with its words and no minor, advertised, checked on the ask and lowered for the answer", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_folder_list;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/remote_folder_open/u);
    expect(ADVERTISED_CAPS).toContain("remote_folder_list");
    expect(CAP_CLIENT_CHECKS.map(([cap]) => cap)).toContain("remote_folder_list");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("remote_folder_list");
    expect(CAPS_MINOR).toBe(273);
    expect(speaks({ minor: PROTOCOL_MINOR, caps: new Set(["remote_folder_list"]) }, "remote_folder_list")).toBe(true);
    expect(speaks(PROTOCOL_MINOR, "remote_folder_list")).toBe(false);
  });

  it("refuses the ask from a connection that did not say it, as a type it does not define, and takes it from one that did", () => {
    expect(take("client", [])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", ["remote_transcript_pictures", "remote_marks"])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", ["remote_folder_list"])).toMatchObject({ ok: true, frame: ask });
  });

  it("lets a companion send it only with the capability and remote_any_client, as a read like a file's", () => {
    expect(DEVICE_ONLY_TYPES.has("remote_folder_open")).toBe(false);
    expect(REMOTE_ANY_CLIENT_TYPES.has("remote_folder_open")).toBe(true);
    expect(take("companion", ["remote_any_client", "remote_folder_list"])).toMatchObject({ ok: true, frame: { type: "remote_folder_open" } });
    expect(take("companion", ["remote_any_client"])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("companion", ["remote_folder_list"])).toMatchObject({ ok: false, code: "device_required" });
  });

  it("is its own frame pair: the folders a run may start in keep remote_folders and remote_folder_list", () => {
    expect(typeMinors.get("remote_folder_open")).toBe(CAPS_MINOR);
    expect(typeMinors.get("remote_folder")).toBe(CAPS_MINOR);
    expect(typeMinors.get("remote_folder_list")).toBeLessThan(CAPS_MINOR);
  });

  it("lowers the answer to a refusal for a connection that did not say it, and keeps it for one that did", () => {
    expect(() => encodeServerFrame(answer as ServerFrame, { minor: PROTOCOL_MINOR, caps: new Set() })).toThrow();
    expect(() => encodeServerFrame(answer as ServerFrame, { minor: PROTOCOL_MINOR, caps: new Set(["remote_folder_list"]) })).not.toThrow();
  });
});

describe("the ask", () => {
  it("names a host, a run or a session and a path, and nothing else", () => {
    expect(accepts(ask)).toBe(true);
    const { session: _, ...none } = ask;
    expect(accepts({ ...none, run: RUN })).toBe(true);
    expect(accepts(none)).toBe(false);
    expect(accepts({ ...ask, run: RUN })).toBe(false);
    expect(accepts({ ...ask, part: 1 })).toBe(false);
    expect(accepts({ ...ask, limit: 10 })).toBe(false);
  });

  it("takes the path as a file's is taken: absolute or ~/, whole segments, no control character, at most 1024 bytes", () => {
    for (const good of ["~/proj", "/Users/ana/proj/src", "/tmp/a b/ünï"]) {
      expect(accepts({ ...ask, path: good }), good).toBe(true);
    }
    for (const bad of ["", "~", "proj", "~/../x", "/a//b", "/a/./b", "/a/", "~/a\u0007b", "/a/\n", `/${"a".repeat(1024)}`]) {
      expect(accepts({ ...ask, path: bad }), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("the answer", () => {
  it("holds a name, up to 200 entries of four kinds, what is left out and whether the folder was read whole", () => {
    expect(heard(answer)).toBe(true);
    expect(heard({ ...answer, entries: [] })).toBe(true);
    expect(heard({ ...answer, entries: Array.from({ length: 200 }, (_, n) => ({ name: `f${n}`, kind: "file" })) })).toBe(true);
    expect(heard({ ...answer, entries: Array.from({ length: 201 }, (_, n) => ({ name: `f${n}`, kind: "file" })) })).toBe(false);
    expect(heard({ ...answer, more: -1 })).toBe(false);
    expect(heard({ ...answer, extra: 1 })).toBe(false);
  });

  it("refuses a name that is a path or holds a control character, a kind it does not know, and a size on a link", () => {
    for (const name of ["", "a/b", "a\nb", "a\u0000b", "x".repeat(256)]) {
      expect(heard({ ...answer, entries: [{ name, kind: "file" }] }), JSON.stringify(name)).toBe(false);
      expect(heard({ ...answer, name }), JSON.stringify(name)).toBe(false);
    }
    expect(heard({ ...answer, entries: [{ name: "a", kind: "socket" }] })).toBe(false);
    expect(heard({ ...answer, entries: [{ name: "a", kind: "link", size: 1 }] })).toBe(false);
    expect(heard({ ...answer, entries: [{ name: "a", kind: "file", size: -1 }] })).toBe(false);
    expect(heard({ ...answer, entries: [{ name: "a", kind: "file", size: 1.5 }] })).toBe(false);
  });
});

const AT = Date.UTC(2026, 10, 14, 12, 0, 0);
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
  it("sends the ask at once on a connection that said the capability, and tells the answer as a Remote event", () => {
    const chat = opened(["remote_folder_list"]);
    expect(chat.remote(ask).frames.map((each) => JSON.parse(each))).toEqual([{ v: 1, ...ask }]);
    const step = chat.received(encodeServerFrame(answer as ServerFrame, { minor: CAPS_MINOR, caps: new Set(["remote_folder_list"]) }));
    expect(step.events).toEqual([{ kind: "remote", frame: answer }]);
  });

  it("settles the ask in the step, nothing sent and none kept, on a connection that did not say it", () => {
    const step = opened([]).remote(ask);
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "remote_not_sent", requestId: "rq-1" }]);
  });
});
