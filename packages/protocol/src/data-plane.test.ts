// The data plane (client protocol rules 1084 to 1086, capability `data_plane`; device-host rules 120 and 121): the codec round-trips every frame, refuses one without the capability,
// refuses what the schemas bound, and the binary part's header is exact. No data-plane name is an op of the tool plane.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS } from "./client/caps.ts";
import {
  CAP_CLIENT_CHECKS,
  decodeClientFrame,
  decodeHostFrame,
  decodeServerFrame,
  decodeToHostFrame,
  encodeClientFrame,
  encodeHostFrame,
  encodeServerFrame,
  encodeToHostFrame,
  receiveClientFrame,
  receiveDataPart,
} from "./client/codec.ts";
import {
  CAP_LOWERINGS,
  type ClientFrame,
  clientFrameSchema,
  frameLimit,
  type HostFrame,
  hostFrameSchema,
  MAX_FRAME_BYTES,
  PROTOCOL_MINOR,
  type ServerFrame,
  serverFrameSchema,
  type ToHostFrame,
  toHostFrameSchema,
} from "./client/frames.ts";
import {
  type Block,
  blockSchema,
  DATA_CLIENT_TYPES,
  DATA_FLAG_LAST,
  DATA_HEADER_BYTES,
  DATA_SERVER_TYPES,
  dataMediaTypes,
  decodeDataPart,
  encodeDataPart,
  hostChannelKinds,
  lowerDataFrame,
  MAX_DATA_BLOCKS,
  MAX_DATA_FRAME_BYTES,
  MAX_DATA_PART_BYTES,
  type StreamState,
  sessionEntrySchema,
  streamStateSchema,
} from "./data-plane.ts";
import { classify, deviceHostOps } from "./host/ops.ts";

const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const OTHER = "9a8b7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
const block = (n: number, extra: Partial<Block> = {}): Block => ({
  id: `b${n}`,
  order: `o${n}`,
  ts: "2026-11-11T10:00:00.000Z",
  role: "assistant",
  kind: "text",
  text: `t${n}`,
  ...extra,
});
const state: StreamState = {
  state: "working",
  model: "claude-opus-4",
  title: "A session",
  tasks: [{ id: "t1", kind: "agent", state: "running", text: "Looking" }],
};
const wire = (frame: unknown) => JSON.stringify({ v: 1, ...(frame as object) });

const clientFrames: readonly ClientFrame[] = [
  { type: "data_open", chan: 1, kind: "remote_session", hostId: "host-1", session: SESSION, have: { epoch: 2, seq: 40 }, credit: 1_000_000 },
  { type: "data_open", chan: 2, kind: "remote_session", hostId: "host-1", session: SESSION, task: "t1", tail: 40 },
  { type: "data_open", chan: 3, kind: "remote_page", hostId: "host-1", session: SESSION, before: "b9", limit: 600 },
  { type: "data_open", chan: 4, kind: "remote_blob", hostId: "host-1", session: SESSION, ref: "pic:1" },
  { type: "data_open", chan: 5, kind: "remote_list", hostId: "host-1" },
  { type: "data_credit", chan: 1, bytes: 4_194_304 },
  { type: "data_close", chan: 1 },
];
const serverFrames: readonly ServerFrame[] = [
  { type: "data_ok", chan: 1, epoch: 2, seq: 40 },
  { type: "data_ok", chan: 4, bytes: 2_000_000, mediaType: "image/png" },
  { type: "data_refused", chan: 3, code: "busy" },
  {
    type: "data_blocks",
    chan: 1,
    epoch: 2,
    seq: 41,
    reset: true,
    state,
    blocks: [block(1), block(2, { by: "person", key: "key-1", role: "user" })],
    more: true,
  },
  {
    type: "data_sessions",
    chan: 5,
    full: true,
    upserts: [{ session: SESSION, folder: "~/a", title: "One", state: "working", lastActivityAt: 1_700_000_000_000 }],
    removes: [],
  },
  { type: "data_sessions", chan: 5, upserts: [], removes: [OTHER] },
  { type: "data_end", chan: 3 },
];
const hostFrames: readonly HostFrame[] = serverFrames.filter((frame): frame is Extract<ServerFrame, { type: (typeof DATA_SERVER_TYPES)[number] }> =>
  (DATA_SERVER_TYPES as readonly string[]).includes(frame.type),
) as unknown as HostFrame[];
const toHostFrames: readonly ToHostFrame[] = [
  { type: "data_open", chan: 7, kind: "session", session: SESSION, since: { epoch: 2, seq: 40 }, credit: 4_194_304 },
  { type: "data_open", chan: 8, kind: "session", session: SESSION, task: "t1", tail: 200, credit: 0 },
  { type: "data_open", chan: 9, kind: "page", session: SESSION, around: "b5", limit: 100, credit: 4_194_304 },
  { type: "data_open", chan: 10, kind: "blob", session: SESSION, ref: "pic:1", credit: 4_194_304 },
  { type: "data_open", chan: 11, kind: "list", credit: 4_194_304 },
  { type: "data_open", chan: 12, kind: "file", credit: 4_194_304 },
  { type: "data_credit", chan: 7, bytes: 0 },
  { type: "data_close", chan: 7 },
];

describe("the capability", () => {
  it("is a named capability with its words and no minor, advertised, and checked on the frames it adds", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.data_plane;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/data_open/u);
    expect(ADVERTISED_CAPS).toContain("data_plane");
    expect(CAP_CLIENT_CHECKS.map(([cap]) => cap)).toContain("data_plane");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("data_plane");
  });
});

describe("every frame round-trips through the codec", () => {
  it.each(clientFrames)("a device's $type", (frame) => {
    expect(decodeClientFrame(encodeClientFrame(frame))).toEqual({ ok: true, frame });
  });
  it.each(serverFrames)("the server's $type", (frame) => {
    expect(decodeServerFrame(encodeServerFrame(frame, { minor: PROTOCOL_MINOR, caps: new Set(["data_plane"]) }))).toEqual({ ok: true, frame });
  });
  it.each(hostFrames)("a host's $type", (frame) => {
    expect(decodeHostFrame(encodeHostFrame(frame))).toEqual({ ok: true, frame });
  });
  it.each(toHostFrames)("the server's $type to a host", (frame) => {
    expect(decodeToHostFrame(encodeToHostFrame(frame))).toEqual({ ok: true, frame });
  });
  it("a host_hello carries the plane's advertisement and the channels it still holds", () => {
    const hello = {
      type: "host_hello",
      hostId: "host-1",
      secret: "s".repeat(43),
      platform: "macos",
      label: "Mac",
      app: "sylo-desktop",
      ops: ["code_status"],
      state: "ready",
      data: { v: 1, kinds: ["session", "page", "blob", "list"] },
      streams: [{ chan: 7, session: SESSION, task: "t1", epoch: 2, seq: 41 }],
    } as unknown as HostFrame;
    expect(decodeHostFrame(encodeHostFrame(hello))).toMatchObject({ ok: true, frame: { data: { v: 1 }, streams: [{ chan: 7, seq: 41 }] } });
  });
});

describe("a frame without the capability is refused", () => {
  const take = (role: "client" | "host", caps: readonly string[], frame: unknown) =>
    receiveClientFrame("open", wire(frame), { role, minor: PROTOCOL_MINOR, caps: new Set(caps) });
  it.each(clientFrames)("a device's $type", (frame) => {
    expect(take("client", [], frame)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", ["remote_marks"], frame)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", ["data_plane"], frame)).toMatchObject({ ok: true, frame });
  });
  it.each(hostFrames)("a host's $type", (frame) => {
    expect(take("host", [], frame)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("host", ["data_plane"], frame)).toMatchObject({ ok: true, frame });
  });
  it("a host_hello with data or streams", () => {
    const hello = {
      type: "host_hello",
      hostId: "host-1",
      secret: "s".repeat(43),
      platform: "macos",
      label: "Mac",
      app: "sylo-desktop",
      ops: [],
      state: "ready",
    };
    for (const more of [{ data: { v: 1, kinds: ["session"] } }, { streams: [] }]) {
      expect(receiveClientFrame("host_hello", wire({ ...hello, ...more }), { role: "host", minor: PROTOCOL_MINOR, caps: new Set() })).toMatchObject({
        ok: false,
        code: "invalid_frame",
      });
      expect(
        receiveClientFrame("host_hello", wire({ ...hello, ...more }), { role: "host", minor: PROTOCOL_MINOR, caps: new Set(["data_plane"]) }),
      ).toMatchObject({ ok: true });
    }
    expect(receiveClientFrame("host_hello", wire(hello), { role: "host", minor: PROTOCOL_MINOR, caps: new Set() })).toMatchObject({ ok: true });
  });
  it("the server lowers each of its frames to a type a connection without the capability does not define", () => {
    for (const frame of serverFrames) {
      expect(() => encodeServerFrame(frame, PROTOCOL_MINOR)).toThrow();
      expect(() => encodeServerFrame(frame, { minor: PROTOCOL_MINOR, caps: new Set(["data_plane"]) })).not.toThrow();
    }
  });
});

describe("the schemas refuse", () => {
  const open = clientFrames[0];
  const toHostOpen = toHostFrames[0];
  const list = (schema: { safeParse: (value: unknown) => { success: boolean } }, frame: unknown) => schema.safeParse(frame).success;
  it("a member they do not know, on every frame", () => {
    for (const frame of clientFrames) {
      expect(list(clientFrameSchema, { ...frame, extra: 1 })).toBe(false);
    }
    for (const frame of serverFrames) {
      expect(list(serverFrameSchema, { ...frame, extra: 1 })).toBe(false);
    }
    for (const frame of toHostFrames) {
      expect(list(toHostFrameSchema, { ...frame, extra: 1 })).toBe(false);
    }
    for (const frame of hostFrames) {
      expect(list(hostFrameSchema, { ...frame, extra: 1 })).toBe(false);
    }
  });
  it("a channel of 0 or past 32 bits, a credit past 64 MiB, a kind a device does not ask", () => {
    expect(list(clientFrameSchema, { ...open, chan: 0 })).toBe(false);
    expect(list(clientFrameSchema, { ...open, chan: 4_294_967_296 })).toBe(false);
    expect(list(clientFrameSchema, { ...open, credit: 67_108_865 })).toBe(false);
    expect(list(clientFrameSchema, { ...open, kind: "file" })).toBe(false);
    expect(list(clientFrameSchema, { type: "data_credit", chan: 1, bytes: -1 })).toBe(false);
  });
  it("a kind with the wrong members", () => {
    const page = clientFrames[2];
    expect(list(clientFrameSchema, { ...page, limit: 601 })).toBe(false);
    expect(list(clientFrameSchema, { ...page, after: "b1" })).toBe(false);
    expect(list(clientFrameSchema, { ...page, before: undefined })).toBe(false);
    expect(list(clientFrameSchema, { ...clientFrames[4], session: SESSION })).toBe(false);
    expect(list(clientFrameSchema, { ...clientFrames[3], ref: undefined })).toBe(false);
    expect(list(clientFrameSchema, { ...clientFrames[1], have: { epoch: 1, seq: 1 }, tail: 40 })).toBe(false);
    expect(list(toHostFrameSchema, { ...toHostOpen, tail: 5 })).toBe(false);
    expect(list(toHostFrameSchema, { ...toHostFrames[2], limit: 601 })).toBe(false);
    expect(list(toHostFrameSchema, { ...toHostFrames[4], session: SESSION })).toBe(false);
    expect(list(toHostFrameSchema, { type: "data_open", chan: 1, kind: "session", session: SESSION })).toBe(false);
  });
  it("a page's last frame says whether blocks remain on either side, and a block ref may be file.offset.index.slot", () => {
    const frame = { type: "data_blocks", chan: 3, epoch: 1, seq: 9, blocks: [block(1)], hasMoreBefore: true, hasMoreAfter: false };
    expect(list(serverFrameSchema, frame)).toBe(true);
    expect(list(serverFrameSchema, { ...frame, hasMoreBefore: "yes" })).toBe(false);
    expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType: "image/png", ref: "9f2c.1048576.3.0", bytes: 5 } })).success).toBe(true);
  });
  it("a blob ref that is a block's, or path: and an absolute path without a dot segment", () => {
    const blob = (refValue: string) => ({ ...clientFrames[3], ref: refValue });
    for (const good of ["pic:1", "a.b-c_d:9", "path:/Users/a/b.png", "path:~/notes/a.md"]) {
      expect(list(clientFrameSchema, blob(good)), good).toBe(true);
    }
    for (const bad of [
      "",
      "path:",
      "path:relative/a.png",
      "path:/a/../b",
      "path:/a/./b",
      "path://b",
      "path:/a/b/",
      "has space",
      `path:/a/${"x".repeat(1100)}`,
      "path:/a\nb",
    ]) {
      expect(list(clientFrameSchema, blob(bad)), bad).toBe(false);
    }
    // a block carries a reference, never a path
    expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType: "image/png", ref: "path:/a/b.png", bytes: 1 } })).success).toBe(false);
  });
  it("a reserved kind parses, so a host refuses it unsupported and never closes the socket", () => {
    expect(hostChannelKinds).toEqual(["session", "page", "blob", "list", "file", "picture", "box", "attach_put"]);
    for (const kind of ["file", "picture", "box"]) {
      expect(list(toHostFrameSchema, { type: "data_open", chan: 1, kind, credit: 1 })).toBe(true);
    }
    expect(list(toHostFrameSchema, { type: "data_open", chan: 1, kind: "other", credit: 1 })).toBe(false);
  });
  it("an attach_put open carries its five members and a session, and no other kind carries one of them", () => {
    const put = {
      type: "data_open",
      chan: 7,
      kind: "attach_put",
      session: SESSION,
      folder: "~/x",
      attach: "pic-1",
      what: "image",
      name: "a.png",
      total: 1000,
      credit: 0,
    };
    expect(list(toHostFrameSchema, put)).toBe(true);
    for (const missing of ["session", "folder", "attach", "what", "name", "total"]) {
      const { [missing]: _, ...rest } = put as Record<string, unknown>;
      expect(list(toHostFrameSchema, rest), missing).toBe(false);
    }
    expect(list(toHostFrameSchema, { ...put, total: 0 })).toBe(false);
    expect(list(toHostFrameSchema, { ...put, total: 8_388_609 })).toBe(false);
    expect(list(toHostFrameSchema, { ...put, what: "video" })).toBe(false);
    expect(list(toHostFrameSchema, { ...put, name: "a\nb" })).toBe(false);
    expect(list(toHostFrameSchema, { ...put, attach: "a b" })).toBe(false);
    expect(list(toHostFrameSchema, { ...put, tail: 5 })).toBe(false);
    for (const kind of ["session", "list", "blob", "box"]) {
      expect(list(toHostFrameSchema, { type: "data_open", chan: 1, kind, session: SESSION, ref: "pic:1", folder: "~/x", credit: 1 }), kind).toBe(false);
      expect(list(toHostFrameSchema, { type: "data_open", chan: 1, kind, total: 5, credit: 1 }), kind).toBe(false);
    }
    // a client cannot open one: the device's kinds are the remote_ ones
    expect(list(clientFrameSchema, { type: "data_open", chan: 1, kind: "attach_put", hostId: "h", session: SESSION })).toBe(false);
  });
  it("more than 2,500 blocks in a frame, and a block twice", () => {
    const many = Array.from({ length: MAX_DATA_BLOCKS + 1 }, (_, n) => block(n));
    expect(list(serverFrameSchema, { type: "data_blocks", chan: 1, epoch: 1, seq: 1, blocks: many.slice(0, MAX_DATA_BLOCKS) })).toBe(true);
    expect(list(serverFrameSchema, { type: "data_blocks", chan: 1, epoch: 1, seq: 1, blocks: many })).toBe(false);
    expect(list(serverFrameSchema, { type: "data_blocks", chan: 1, epoch: 1, seq: 1, blocks: [block(1), block(1)] })).toBe(false);
  });
  it("a frame past 960 KiB, and a data frame past 128 KiB that is not blocks or sessions", () => {
    expect(frameLimit("data_blocks")).toBe(MAX_DATA_FRAME_BYTES);
    expect(frameLimit("data_sessions")).toBe(MAX_DATA_FRAME_BYTES);
    expect(MAX_DATA_FRAME_BYTES).toBe(960 * 1024);
    for (const type of ["data_open", "data_ok", "data_refused", "data_end", "data_credit", "data_close"]) {
      expect(frameLimit(type)).toBe(MAX_FRAME_BYTES);
    }
    const text = (n: number) => "x".repeat(n);
    const caps = { minor: PROTOCOL_MINOR, caps: new Set(["data_plane"]) };
    const fits = { type: "data_blocks", chan: 1, epoch: 1, seq: 1, blocks: [block(1, { text: text(900_000) })] } as ServerFrame;
    expect(decodeServerFrame(encodeServerFrame(fits, caps))).toMatchObject({ ok: true });
    const over = wire({ type: "data_blocks", chan: 1, epoch: 1, seq: 1, blocks: [block(1, { text: text(MAX_DATA_FRAME_BYTES) })] });
    expect(decodeServerFrame(over)).toEqual({ ok: false, code: "frame_too_large" });
    // an ordinary data frame past 128 KiB is too large as any other frame is
    const bigOk = wire({ type: "data_ok", chan: 1, junk: text(MAX_FRAME_BYTES) });
    expect(decodeServerFrame(bigOk)).toEqual({ ok: false, code: "frame_too_large" });
    // and a block frame over 128 KiB is taken only where the type may be long: not as a different type
    expect(decodeClientFrame(wire({ type: "data_close", chan: 1, junk: text(MAX_FRAME_BYTES) }))).toEqual({ ok: false, code: "frame_too_large" });
  });
});

describe("a block", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  it("takes an inline picture of an allowed media type, and a reference with its size", () => {
    for (const mediaType of dataMediaTypes.filter((type) => type !== "text/plain")) {
      const dataUrl = `data:${mediaType};base64,AAAA`;
      expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType, dataUrl } })).success).toBe(true);
    }
    const text = { mediaType: "text/plain" as const, dataUrl: "data:text/plain;base64,AAAA" };
    expect(blockSchema.safeParse(block(1, { kind: "image", image: text })).success, "a picture is never text").toBe(false);
    expect(blockSchema.safeParse(block(1, { kind: "file", file: { title: "note.txt", ...text } })).success).toBe(true);
    expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType: "image/png", ref: "pic:1", bytes: 2_000_000 } })).success).toBe(true);
    expect(blockSchema.safeParse(block(1, { kind: "file", file: { title: "a.pdf", mediaType: "application/pdf", ref: "f:1", bytes: 9 } })).success).toBe(true);
  });
  it("refuses a data URL outside the allowlist, one that names another type than the media type, and an inline picture past 512 KiB", () => {
    const bad = [
      "data:text/html;base64,PGI+",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:application/javascript;base64,AAAA",
      "data:image/png;charset=utf-8,hello",
      "javascript:alert(1)",
      "https://example.com/a.png",
      "data:image/png;base64,AA AA",
    ];
    for (const dataUrl of bad) {
      expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType: "image/png", dataUrl } })).success, dataUrl).toBe(false);
    }
    expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType: "image/jpeg", dataUrl: png } })).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType: "text/html" as never, dataUrl: png } })).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType: "image/svg+xml" as never, ref: "x", bytes: 1 } })).success).toBe(false);
    const huge = `data:image/png;base64,${"A".repeat(700_000)}`;
    expect(blockSchema.safeParse(block(1, { kind: "image", image: { mediaType: "image/png", dataUrl: huge } })).success).toBe(false);
  });
  it("refuses a dataUrl anywhere a picture is: a result's images, an attachment, a file", () => {
    const svg = { mediaType: "image/png" as const, dataUrl: "data:text/html;base64,PGI+" };
    expect(blockSchema.safeParse(block(1, { kind: "tool_result", result: { toolUseId: "u", images: [svg] } })).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { attachments: [{ title: "a", ...svg }] })).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { kind: "file", file: { title: "a", ...svg } })).success).toBe(false);
  });
  it("has the members of its kind, and the camelCase members of the Mac's stream", () => {
    expect(blockSchema.safeParse(block(1, { kind: "tool_use" })).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { kind: "tool_use", tool: { name: "Bash", id: "u1", input: { cmd: "ls" } } })).success).toBe(true);
    expect(
      blockSchema.safeParse(block(1, { kind: "tool_result", result: { toolUseId: "u1", isError: true, stdout: "x", stderr: "y", diff: "z", summary: "s" } }))
        .success,
    ).toBe(true);
    expect(blockSchema.safeParse({ ...block(1), tool_use: 1 }).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { sidechain: true, agentId: "a1", subtype: "init", by: "sylo", key: "k-1" })).success).toBe(true);
    expect(blockSchema.safeParse(block(1, { by: "robot" as never })).success).toBe(false);
    // a message another session sent carries its sender's name: one line of at most 120 characters
    expect(blockSchema.safeParse(block(1, { role: "user", from: "Lighthouse" })).success).toBe(true);
    expect(blockSchema.safeParse(block(1, { role: "user", from: "n".repeat(120) })).success).toBe(true);
    expect(blockSchema.safeParse(block(1, { role: "user", from: "n".repeat(121) })).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { role: "user", from: "" })).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { role: "user", from: "two\nlines" })).success).toBe(false);
    expect(blockSchema.safeParse(block(1, { ts: "yesterday" })).success).toBe(false);
  });
  it("is exported with the stream's state", () => {
    expect(streamStateSchema.safeParse(state).success).toBe(true);
    expect(streamStateSchema.safeParse({ ...state, state: "asleep" }).success).toBe(false);
    expect(streamStateSchema.safeParse({ ...state, extra: 1 }).success).toBe(false);
  });
});

describe("the binary part", () => {
  const bytes = Uint8Array.from([1, 2, 3, 4, 5]);
  it("is a 12-byte header and the bytes: version 1, flags, two zero bytes, the channel and the part, big-endian", () => {
    const message = encodeDataPart({ chan: 0x01020304, part: 7, last: true, bytes });
    expect([...message.subarray(0, DATA_HEADER_BYTES)]).toEqual([1, 1, 0, 0, 1, 2, 3, 4, 0, 0, 0, 7]);
    expect([...message.subarray(DATA_HEADER_BYTES)]).toEqual([1, 2, 3, 4, 5]);
    expect(encodeDataPart({ chan: 9, part: 1, last: false, bytes })[1]).toBe(0);
    expect(DATA_FLAG_LAST).toBe(1);
  });
  it("round-trips, from an ArrayBuffer and from a view, and the bytes are a view on the message", () => {
    const message = encodeDataPart({ chan: 4_294_967_295, part: 4_294_967_295, last: false, bytes });
    for (const input of [message, message.buffer as ArrayBuffer, new DataView(message.buffer)]) {
      const decoded = decodeDataPart(input);
      expect(decoded).toMatchObject({ ok: true, part: { chan: 4_294_967_295, part: 4_294_967_295, last: false } });
      expect(decoded.ok && [...decoded.part.bytes]).toEqual([...bytes]);
    }
    const empty = decodeDataPart(encodeDataPart({ chan: 1, part: 1, last: true, bytes: new Uint8Array(0) }));
    expect(empty).toMatchObject({ ok: true, part: { last: true } });
  });
  it("takes 900 KiB and refuses more", () => {
    expect(MAX_DATA_PART_BYTES).toBe(900 * 1024);
    const full = encodeDataPart({ chan: 1, part: 1, last: false, bytes: new Uint8Array(MAX_DATA_PART_BYTES) });
    expect(decodeDataPart(full)).toMatchObject({ ok: true });
    expect(() => encodeDataPart({ chan: 1, part: 1, last: false, bytes: new Uint8Array(MAX_DATA_PART_BYTES + 1) })).toThrow(RangeError);
    expect(decodeDataPart(new Uint8Array(DATA_HEADER_BYTES + MAX_DATA_PART_BYTES + 1))).toEqual({ ok: false, code: "frame_too_large" });
  });
  it("refuses what is not a part, in the order the spec reports: short, long, version, then the header's fields", () => {
    const good = encodeDataPart({ chan: 1, part: 1, last: false, bytes });
    const with_ = (index: number, value: number) => Uint8Array.from(good, (byte, at) => (at === index ? value : byte));
    expect(decodeDataPart(good.subarray(0, 11))).toEqual({ ok: false, code: "malformed" });
    expect(decodeDataPart(with_(0, 2))).toEqual({ ok: false, code: "unsupported_version" });
    expect(decodeDataPart(with_(0, 0))).toEqual({ ok: false, code: "unsupported_version" });
    expect(decodeDataPart(with_(1, 2))).toEqual({ ok: false, code: "malformed" });
    expect(decodeDataPart(with_(1, 0x80))).toEqual({ ok: false, code: "malformed" });
    expect(decodeDataPart(with_(2, 1))).toEqual({ ok: false, code: "malformed" });
    expect(decodeDataPart(with_(3, 1))).toEqual({ ok: false, code: "malformed" });
    expect(decodeDataPart(Uint8Array.from(good, (byte, at) => (at >= 4 && at < 8 ? 0 : byte)))).toEqual({ ok: false, code: "malformed" });
    expect(decodeDataPart(Uint8Array.from(good, (byte, at) => (at >= 8 && at < 12 ? 0 : byte)))).toEqual({ ok: false, code: "malformed" });
    expect(() => encodeDataPart({ chan: 0, part: 1, last: false, bytes })).toThrow(RangeError);
    expect(() => encodeDataPart({ chan: 1, part: 0, last: false, bytes })).toThrow(RangeError);
    expect(() => encodeDataPart({ chan: 4_294_967_296, part: 1, last: false, bytes })).toThrow(RangeError);
  });
  it("is a part only on an open connection that said the capability; anywhere else a binary message is malformed, as it was", () => {
    const message = encodeDataPart({ chan: 1, part: 1, last: true, bytes });
    const said = { role: "client" as const, minor: PROTOCOL_MINOR, caps: new Set(["data_plane"]) };
    expect(receiveDataPart("open", message, said)).toMatchObject({ ok: true, part: { chan: 1, last: true } });
    expect(receiveDataPart("open", message, { ...said, caps: new Set() })).toMatchObject({ ok: false, code: "malformed", close: false });
    expect(receiveDataPart("hello", message, said)).toMatchObject({ ok: false, code: "malformed", close: true });
    expect(receiveDataPart("open", "text", said)).toMatchObject({ ok: false, code: "malformed" });
    expect(receiveDataPart("open", new Uint8Array(3), said)).toMatchObject({ ok: false, code: "malformed", close: false });
    expect(receiveClientFrame("open", message, said)).toMatchObject({ ok: false, code: "malformed" });
  });
});

describe("the tool plane is not the data plane", () => {
  it("has no data-plane frame name and no channel kind in the op table", () => {
    const names = [
      ...DATA_CLIENT_TYPES,
      ...DATA_SERVER_TYPES,
      ...hostChannelKinds,
      "code_stream",
      "code_stream_open",
      "code_stream_close",
      "code_blocks",
      "code_blob",
    ];
    for (const name of names) {
      expect(deviceHostOps, name).not.toContain(name);
      expect(classify(name), name).toBeUndefined();
    }
    expect(deviceHostOps.some((op) => op.startsWith("data_") || op.includes("stream") || op.includes("blob"))).toBe(false);
  });
});

// The Mac's own frames: `host-core`'s emitter over its test corpus, checked in (regenerate it with the Rust test `the_corpus_goes_out_as_the_frames_the_edge_takes`).
// Each goes through the edge's real receive path for a host that said `data_plane`, so a block the Mac writes that the strict schema refuses fails here, not silently on a phone.
describe("the frames the Mac emits are taken by the edge", () => {
  const fixture = new URL("../../../apps/desktop/src-tauri/host-core/tests/fixtures/stream/claude-corpus.frames.json", import.meta.url);
  const frames = JSON.parse(readFileSync(fixture, "utf8")) as { type: string; blocks: unknown[] }[];
  it("holds frames, with a tool result carrying a diff and a block that ends a turn", () => {
    expect(frames.length).toBeGreaterThan(10);
    const text = JSON.stringify(frames);
    expect(text).toContain('"diff":"');
    expect(text).toContain('"kind":"tool_result"');
  });
  it.each(frames.map((frame, index) => [index, frame] as const))("frame %i is taken", (_index, frame) => {
    const taken = receiveClientFrame("open", wire(frame), { role: "host", minor: PROTOCOL_MINOR, caps: new Set(["data_plane"]) });
    expect(taken, JSON.stringify(taken)).toMatchObject({ ok: true });
  });
});

describe("data frames lowered to what a connection speaks (data_receipts, data_list_whole, code_session_first)", () => {
  const Id = "6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7";
  const own = { id: "b1", order: "0001", ts: "2026-11-19T00:00:00Z", role: "user", kind: "text", text: "Hi", by: "person", key: "k1", receipt: "delivered" };
  const row = {
    session: Id,
    run: "r0000000000000001",
    resumes: Id,
    program: "claude",
    writer: "peer",
    startedMs: 1,
    folder: "~/a",
    title: "t",
    state: "starting",
    lastActivityAt: 2,
  };
  const blocksText = JSON.stringify({ v: 1, type: "data_blocks", chan: 1, epoch: 1, seq: 1, state: { state: "starting", title: "t" }, blocks: [own] });
  const sessionsText = JSON.stringify({ v: 1, type: "data_sessions", chan: 2, full: true, upserts: [row], removes: [] });
  const all = { receipts: true, whole: true, first: true };

  it("accepts a receipt on a user block alone, and the new row members", () => {
    expect(blockSchema.safeParse(own).success).toBe(true);
    expect(blockSchema.safeParse({ ...own, role: "assistant" }).success).toBe(false);
    expect(blockSchema.safeParse({ ...own, receipt: "seen" }).success).toBe(false);
    const { run: _run, resumes: _resumes, ...whole } = row;
    expect(sessionEntrySchema.safeParse(whole).success).toBe(true);
    expect(sessionEntrySchema.safeParse({ ...whole, writer: "everyone" }).success).toBe(false);
  });

  it("strips the receipt from a block for a connection without data_receipts, and keeps it for one with", () => {
    expect(lowerDataFrame(blocksText, { ...all, receipts: false })).not.toContain("receipt");
    expect(lowerDataFrame(blocksText, all)).toContain('"receipt":"delivered"');
  });

  it("never names a run on a list for a connection with data_list_whole, and never says program or writer to one without", () => {
    const whole = JSON.parse(lowerDataFrame(sessionsText, all)) as { upserts: Record<string, unknown>[] };
    expect(whole.upserts[0]).not.toHaveProperty("run");
    expect(whole.upserts[0]).not.toHaveProperty("resumes");
    expect(whole.upserts[0]).toMatchObject({ program: "claude", writer: "peer", startedMs: 1 });
    const old = JSON.parse(lowerDataFrame(sessionsText, { ...all, whole: false })) as { upserts: Record<string, unknown>[] };
    expect(old.upserts[0]).toMatchObject({ run: "r0000000000000001", resumes: Id });
    for (const member of ["program", "writer", "startedMs"]) {
      expect(old.upserts[0]).not.toHaveProperty(member);
    }
  });

  it("reads a text file chip as a notice naming the file for a connection without data_text_files, and keeps it for one with", () => {
    const chip = {
      id: "f1",
      order: "0002",
      ts: "2026-11-19T00:00:00Z",
      role: "user",
      kind: "file",
      file: { title: "note.txt", mediaType: "text/plain", ref: "claude.1.0.file", bytes: 51 },
    };
    const text = JSON.stringify({ v: 1, type: "data_blocks", chan: 1, epoch: 1, seq: 1, blocks: [chip] });
    expect(blockSchema.safeParse(chip).success).toBe(true);
    expect(lowerDataFrame(text, { ...all, text: true })).toBe(text);
    expect(lowerDataFrame(text, all)).toBe(text);
    const lowered = JSON.parse(lowerDataFrame(text, { ...all, text: false })) as { blocks: Record<string, unknown>[] };
    expect(lowered.blocks[0]).toMatchObject({ kind: "notice", text: "note.txt, a text file" });
    expect(lowered.blocks[0]).not.toHaveProperty("file");
    expect(blockSchema.safeParse(lowered.blocks[0]).success).toBe(true);
  });

  it("reads starting as working for a connection without code_session_first, in a stream's state and a row's", () => {
    expect(lowerDataFrame(blocksText, { ...all, first: false })).toContain('"state":{"state":"working"');
    expect(lowerDataFrame(sessionsText, { ...all, first: false })).not.toContain("starting");
    expect(lowerDataFrame(blocksText, all)).toContain("starting");
  });

  it("leaves every other frame, and a frame that needs nothing, as the text it was", () => {
    const ok = JSON.stringify({ v: 1, type: "data_ok", chan: 1 });
    expect(lowerDataFrame(ok, { receipts: false, whole: false, first: false })).toBe(ok);
    const plain = JSON.stringify({ v: 1, type: "data_blocks", chan: 1, epoch: 1, seq: 0, blocks: [] });
    expect(lowerDataFrame(plain, { receipts: false, whole: false, first: false })).toBe(plain);
  });
});
