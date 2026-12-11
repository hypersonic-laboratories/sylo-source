// The Library's stored thumbnails (client protocol, rules 1002 to 1009): the reference a file and a document carry, the four frames and their limits, the
// checks a thumbnail passes, the minor that brought them, and what a connection below it is never sent or taken.
import { describe, expect, it } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { ARTIFACT_ID, type ArtifactRef } from "./artifacts.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame, serverFrameTypes } from "./codec.ts";
import { FILE_ID, type FileRef, MAX_FILES_PAGE, MAX_FILES_PAGE_BYTES } from "./files.ts";
import { type ClientFrame, MAX_FRAME_BYTES, PROTOCOL_MINOR, type ServerFrame, typeMinors } from "./frames.ts";
import {
  LIBRARY_THUMB_CLIENT_TYPES,
  LIBRARY_THUMB_MINOR,
  LIBRARY_THUMB_SERVER_TYPES,
  libraryItemSchema,
  MAX_THUMB_TEXT,
  MAX_THUMBS_GET,
  THUMB_MAX_BYTES,
  THUMB_MAX_SIDE,
  THUMB_RENDERER_NEWEST,
  thumbBytesProblem,
} from "./library-thumbs.ts";

const wire = (frame: Record<string, unknown>): string => JSON.stringify({ v: 1, ...frame });

const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
// biome-ignore lint/security/noSecrets: an example document id, not a secret
const DOC = "k3J9x0Qm1uV2aB7cD4eF5g";
const SHA = "A".repeat(43);
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1);
const WEBP = Uint8Array.of(0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20);
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const enc = new TextEncoder();

const put = (over: Record<string, unknown> = {}) => ({
  type: "library_thumb_put",
  opId: "op-1",
  item: { kind: "file", id: FILE },
  of: SHA,
  r: 1,
  w: 256,
  h: 192,
  mime: "image/jpeg",
  data: encodeBase64url(JPEG),
  ...over,
});

function fileRef(over: Partial<FileRef> = {}): FileRef {
  return {
    id: FILE,
    name: "logo.svg",
    media: "image/svg+xml",
    size: 3,
    sha256: SHA,
    source: { kind: "device" },
    at: "2026-11-03T09:00:00.000Z",
    waiting: false,
    words: false,
    ...over,
  };
}

function docRef(over: Partial<ArtifactRef> = {}): ArtifactRef {
  return {
    id: DOC,
    kind: "document",
    format: "html",
    title: "Weekly report",
    version: 3,
    state: "ready",
    excerpt: "Six things happened.",
    bytes: 20,
    at: "2026-11-03T09:00:00.000Z",
    changedAt: "2026-11-03T09:04:12.000Z",
    kept: false,
    ...over,
  };
}

const THUMB = { of: SHA, r: 2, kind: "image", size: 4096 } as const;
const DOC_THUMB = { of: "3", r: 2, kind: "text", size: 300 } as const;

describe("the minor and the frames", () => {
  it("is 1.162, the minor the apps and your Sylo speak, with the four frames known from it alone", () => {
    expect(LIBRARY_THUMB_MINOR).toBe(162);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(LIBRARY_THUMB_MINOR);
    expect(LIBRARY_THUMB_CLIENT_TYPES).toEqual(["library_thumb_put", "library_thumbs_get"]);
    expect(LIBRARY_THUMB_SERVER_TYPES).toEqual(["library_thumb_result", "library_thumb"]);
    for (const type of [...LIBRARY_THUMB_CLIENT_TYPES, ...LIBRARY_THUMB_SERVER_TYPES]) {
      expect(typeMinors.get(type), type).toBe(LIBRARY_THUMB_MINOR);
    }
    expect(serverFrameTypes).toContain("library_thumb");
    expect(serverFrameTypes).toContain("library_thumb_result");
  });

  it("have the limits the spec names", () => {
    expect([THUMB_MAX_BYTES, THUMB_MAX_SIDE, MAX_THUMB_TEXT, MAX_THUMBS_GET]).toEqual([49_152, 512, 700, 24]);
    // The newest renderer a device may name: a put above it is invalid, so no device can pin a renderer no other can replace (rule 1004).
    expect(THUMB_RENDERER_NEWEST).toBe(16);
  });

  it("name an item by the id shapes a file and a document have", () => {
    expect(libraryItemSchema.safeParse({ kind: "file", id: FILE }).success).toBe(true);
    expect(libraryItemSchema.safeParse({ kind: "document", id: DOC }).success).toBe(true);
    expect(libraryItemSchema.safeParse({ kind: "file", id: DOC }).success).toBe(false);
    expect(libraryItemSchema.safeParse({ kind: "document", id: FILE }).success).toBe(true);
    expect(libraryItemSchema.safeParse({ kind: "picture", id: DOC }).success).toBe(false);
    expect(libraryItemSchema.safeParse({ kind: "file", id: FILE, extra: 1 }).success).toBe(false);
    expect(FILE_ID.test(FILE)).toBe(true);
    expect(ARTIFACT_ID.test(DOC)).toBe(true);
  });
});

describe("library_thumb_put", () => {
  it("reads an image and a text of either item kind", () => {
    for (const frame of [
      put(),
      put({ mime: "image/webp", data: encodeBase64url(WEBP) }),
      put({ item: { kind: "document", id: DOC }, of: "7", mime: "text/plain", w: 1, h: 1, data: encodeBase64url(enc.encode("A heading\nand a line")) }),
    ]) {
      expect(decodeClientFrame(wire(frame))).toEqual({ ok: true, frame });
    }
  });

  it("refuses a missing member, an extra one, a bad mime, a side out of 1 to 512, a renderer out of 1 to 255 and an of out of 1 to 64 characters", () => {
    const bad: Record<string, unknown>[] = [
      { mime: "image/png" },
      { mime: "image/svg+xml" },
      { w: 0 },
      { h: 513 },
      { r: 0 },
      { r: 256 },
      { of: "" },
      { of: "a".repeat(65) },
      { of: "has space" },
      { opId: "" },
      { data: "not base64url!" },
      { data: "" },
      { extra: true },
    ];
    for (const over of bad) {
      expect(decodeClientFrame(wire(put(over))), JSON.stringify(over)).toMatchObject({ ok: false, code: "invalid_frame" });
    }
    // A fraction is no integer at all: refused before the frame's shape is read.
    expect(decodeClientFrame(wire(put({ w: 1.5 })))).toMatchObject({ ok: false });
    const { data: _data, ...noData } = put();
    expect(decodeClientFrame(wire(noData))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("carries at most 49152 bytes: 65536 characters of base64url, and no more", () => {
    expect(decodeClientFrame(wire(put({ data: "A".repeat(65_536) }))).ok).toBe(true);
    expect(decodeClientFrame(wire(put({ data: "A".repeat(65_537) })))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("is taken from a device of the minor alone, and refused to a browser's companion: a write to the Library is a device's (rule 1007)", () => {
    const text = wire(put());
    expect(receiveClientFrame("open", text, { role: "client", minor: LIBRARY_THUMB_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", text, { role: "companion", minor: LIBRARY_THUMB_MINOR })).toMatchObject({ ok: false, code: "device_required" });
    expect(receiveClientFrame("open", text, { role: "client", minor: LIBRARY_THUMB_MINOR - 1 })).toMatchObject({ ok: false, code: "unknown_frame" });
  });
});

describe("library_thumb_result", () => {
  it("is done, or refused with one of the five codes, and a code exactly with refused", () => {
    expect(decodeServerFrame(wire({ type: "library_thumb_result", opId: "op-1", outcome: "done" })).ok).toBe(true);
    for (const code of ["no_keys", "busy", "not_found", "stale", "invalid"]) {
      expect(decodeServerFrame(wire({ type: "library_thumb_result", opId: "op-1", outcome: "refused", code })).ok, code).toBe(true);
    }
    for (const frame of [{ outcome: "done", code: "busy" }, { outcome: "refused" }, { outcome: "refused", code: "unavailable" }, { outcome: "maybe" }]) {
      expect(decodeServerFrame(wire({ type: "library_thumb_result", opId: "op-1", ...frame })), JSON.stringify(frame)).toMatchObject({
        ok: false,
        code: "invalid_frame",
      });
    }
  });

  it("is never written to a connection below the minor", () => {
    const frame: ServerFrame = { type: "library_thumb_result", opId: "op-1", outcome: "done" };
    expect(() => encodeServerFrame(frame, LIBRARY_THUMB_MINOR - 1)).toThrow(FrameError);
    expect(encodeServerFrame(frame, LIBRARY_THUMB_MINOR)).toContain("library_thumb_result");
  });
});

describe("library_thumbs_get", () => {
  const items = (count: number) => Array.from({ length: count }, (_, at) => ({ kind: "file", id: `f${String(at).padStart(21, "A")}` }));

  it("asks for 1 to 24 items, none twice", () => {
    expect(decodeClientFrame(wire({ type: "library_thumbs_get", requestId: "q-1", items: items(1) })).ok).toBe(true);
    expect(decodeClientFrame(wire({ type: "library_thumbs_get", requestId: "q-1", items: items(24) })).ok).toBe(true);
    expect(decodeClientFrame(wire({ type: "library_thumbs_get", requestId: "q-1", items: [] }))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(decodeClientFrame(wire({ type: "library_thumbs_get", requestId: "q-1", items: items(25) }))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(decodeClientFrame(wire({ type: "library_thumbs_get", requestId: "q-1", items: [items(1)[0], items(1)[0]] }))).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });
  });

  it("is refused to a connection below the minor as an unknown frame", () => {
    const text = wire({ type: "library_thumbs_get", requestId: "q-1", items: items(2) });
    expect(receiveClientFrame("open", text, { role: "client", minor: LIBRARY_THUMB_MINOR - 1 })).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", text, { role: "companion", minor: LIBRARY_THUMB_MINOR })).toMatchObject({ ok: true });
  });

  it("round trips through the client codec", () => {
    const frame: ClientFrame = {
      type: "library_thumbs_get",
      requestId: "q-1",
      items: [
        { kind: "file", id: FILE },
        { kind: "document", id: DOC },
      ],
    };
    expect(decodeClientFrame(encodeClientFrame(frame))).toEqual({ ok: true, frame });
  });
});

describe("library_thumb", () => {
  const item = { kind: "document", id: DOC };

  it("is a whole thumbnail, or a code and nothing else, and an absence is none, not a refusal", () => {
    const whole = { type: "library_thumb", requestId: "q-1", item, of: "3", r: 1, mime: "image/webp", data: encodeBase64url(WEBP) };
    expect(decodeServerFrame(wire(whole))).toEqual({ ok: true, frame: whole });
    for (const code of ["none", "no_keys", "busy"]) {
      expect(decodeServerFrame(wire({ type: "library_thumb", requestId: "q-1", item, code })).ok, code).toBe(true);
    }
    for (const bad of [
      { code: "stale" },
      { code: "none", of: "3" },
      { code: "busy", data: "AAAA" },
      {},
      { of: "3", r: 1, mime: "image/webp" },
      { of: "3", r: 1, data: "AAAA" },
      { of: "3", r: 0, mime: "image/webp", data: "AAAA" },
      { of: "3", r: 1, mime: "image/png", data: "AAAA" },
      { of: "3", r: 1, mime: "image/webp", data: "A".repeat(65_537) },
    ]) {
      expect(decodeServerFrame(wire({ type: "library_thumb", requestId: "q-1", item, ...bad })), JSON.stringify(bad)).toMatchObject({
        ok: false,
        code: "invalid_frame",
      });
    }
  });

  it("is never written to a connection below the minor", () => {
    expect(() =>
      encodeServerFrame({ type: "library_thumb", requestId: "q-1", item: { kind: "file", id: FILE }, code: "none" }, LIBRARY_THUMB_MINOR - 1),
    ).toThrow(FrameError);
  });
});

describe("the thumbnail itself (rule 1004)", () => {
  const ok = (mime: "image/jpeg" | "image/webp" | "text/plain", bytes: Uint8Array, w = 100, h = 100) => thumbBytesProblem({ mime, bytes, w, h });

  it("takes a JPEG and a WebP by their magic bytes, within 512 a side and 49152 bytes", () => {
    expect(ok("image/jpeg", JPEG)).toBeUndefined();
    expect(ok("image/webp", WEBP)).toBeUndefined();
    expect(ok("image/jpeg", JPEG, 512, 512)).toBeUndefined();
    expect(ok("image/jpeg", JPEG, 513, 10)).toBeDefined();
    expect(ok("image/jpeg", JPEG, 10, 0)).toBeDefined();
    const big = new Uint8Array(THUMB_MAX_BYTES + 1);
    big.set(JPEG);
    expect(ok("image/jpeg", big)).toBeDefined();
    big.set(JPEG);
    expect(ok("image/jpeg", big.subarray(0, THUMB_MAX_BYTES))).toBeUndefined();
  });

  it("refuses a PNG, a GIF, an SVG, a page, and a type whose mime and bytes disagree", () => {
    expect(ok("image/jpeg", PNG)).toBeDefined();
    expect(ok("image/webp", PNG)).toBeDefined();
    expect(ok("image/jpeg", enc.encode("GIF89a......"))).toBeDefined();
    expect(ok("image/jpeg", enc.encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeDefined();
    expect(ok("image/webp", enc.encode("<html><p>hello</p></html>"))).toBeDefined();
    expect(ok("image/webp", JPEG)).toBeDefined();
    expect(ok("image/jpeg", WEBP)).toBeDefined();
    expect(ok("text/plain", JPEG)).toBeDefined();
    // a RIFF container that is not WebP
    expect(ok("image/webp", Uint8Array.of(0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0, 0))).toBeDefined();
    expect(ok("image/jpeg", new Uint8Array(0))).toBeDefined();
  });

  it("takes text of well-formed UTF-8 with no control character but the line feed and the tab, at most 700 code points", () => {
    expect(ok("text/plain", enc.encode("A heading\n\twith a tab\nand a line"), 1, 1)).toBeUndefined();
    expect(ok("text/plain", enc.encode("\u{1F994}".repeat(700)), 1, 1)).toBeUndefined();
    expect(ok("text/plain", enc.encode("\u{1F994}".repeat(701)), 1, 1)).toBeDefined();
    expect(ok("text/plain", enc.encode("a\0b"), 1, 1)).toBeDefined();
    expect(ok("text/plain", enc.encode("a\rb"), 1, 1)).toBeDefined();
    expect(ok("text/plain", enc.encode("a\u001bb"), 1, 1)).toBeDefined();
    expect(ok("text/plain", Uint8Array.of(0x61, 0xff, 0x62), 1, 1)).toBeDefined();
    expect(ok("text/plain", new Uint8Array(0), 1, 1)).toBeDefined();
  });
});

describe("the reference on a file and on a document (rule 1002)", () => {
  it("is thumb: of, r, kind and size, on a file frame, a files_page, a document frame, a documents page and a document result", () => {
    const frames: ServerFrame[] = [
      { type: "file", file: fileRef({ thumb: THUMB }) },
      { type: "files_page", requestId: "q-1", files: [fileRef({ thumb: THUMB })] },
      { type: "artifact", artifact: docRef({ thumb: DOC_THUMB }) },
      { type: "artifacts_page", requestId: "q-1", artifacts: [docRef({ thumb: DOC_THUMB })] },
      { type: "artifact_result", opId: "op-1", outcome: "done", artifact: docRef({ thumb: DOC_THUMB }) },
    ];
    for (const frame of frames) {
      expect(decodeServerFrame(encodeServerFrame(frame, LIBRARY_THUMB_MINOR)), frame.type).toEqual({ ok: true, frame });
    }
  });

  it("refuses a reference with a size, a renderer, a kind or a member out of range", () => {
    for (const thumb of [
      { ...THUMB, size: 0 },
      { ...THUMB, size: 49_153 },
      { ...THUMB, r: 0 },
      { ...THUMB, r: 256 },
      { ...THUMB, kind: "video" },
      { ...THUMB, of: "" },
      { ...THUMB, of: "a".repeat(65) },
      { ...THUMB, w: 5 },
    ]) {
      expect(decodeServerFrame(wire({ type: "file", file: { ...fileRef(), thumb } })), JSON.stringify(thumb)).toMatchObject({
        ok: false,
        code: "invalid_frame",
      });
    }
  });

  it("is left out for a connection below the minor, in every frame that carries a reference", () => {
    const frames: ServerFrame[] = [
      { type: "file", file: fileRef({ thumb: THUMB }) },
      { type: "files_page", requestId: "q-1", files: [fileRef({ thumb: THUMB }), fileRef({ id: "fBBBBBBBBBBBBBBBBBBBBB" })] },
      { type: "artifact", artifact: docRef({ thumb: DOC_THUMB }) },
      { type: "artifacts_page", requestId: "q-1", artifacts: [docRef({ thumb: DOC_THUMB })] },
      { type: "artifact_result", opId: "op-1", outcome: "done", artifact: docRef({ thumb: DOC_THUMB }) },
    ];
    for (const frame of frames) {
      const older = encodeServerFrame(frame, LIBRARY_THUMB_MINOR - 1);
      expect(older, frame.type).not.toContain("thumb");
      expect(encodeServerFrame(frame, LIBRARY_THUMB_MINOR), frame.type).toContain('"thumb"');
    }
  });

  it("leaves the rest of the reference as it was for the older connection", () => {
    const older = JSON.parse(encodeServerFrame({ type: "file", file: fileRef({ thumb: THUMB }) }, LIBRARY_THUMB_MINOR - 1));
    expect(older).toEqual({ v: 1, type: "file", file: fileRef() });
  });

  it("keeps a files_page of 50 references that carry it within the page's 120000 bytes and a frame", () => {
    const files = Array.from({ length: MAX_FILES_PAGE }, (_, at) =>
      fileRef({
        id: `f${String(at).padStart(21, "A")}`,
        name: `${"n".repeat(40)} ${at}.png`,
        path: "Pictures/Holidays/2026",
        thumb: { ...THUMB, of: `${at}`.padStart(43, "B") },
      }),
    );
    const text = encodeServerFrame({ type: "files_page", requestId: "q-1", files }, LIBRARY_THUMB_MINOR);
    const bytes = new TextEncoder().encode(text).length;
    expect(bytes).toBeLessThan(MAX_FILES_PAGE_BYTES);
    expect(bytes).toBeLessThan(MAX_FRAME_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(files[0]?.thumb)).length).toBeLessThan(120);
  });
});

describe("a video's length (capability drive_media)", () => {
  const text = wire(put({ ms: 42_000 }));
  const open = { role: "client" as const, minor: LIBRARY_THUMB_MINOR };

  it("is taken on a put only from a connection that said the capability", () => {
    expect(receiveClientFrame("open", text, { ...open, caps: new Set(["drive_media"]) })).toMatchObject({ ok: true, frame: { ms: 42_000 } });
    expect(receiveClientFrame("open", text, { ...open, caps: new Set() })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire(put()), { ...open, caps: new Set() })).toMatchObject({ ok: true });
  });

  it("is 1 to 86,400,000 whole milliseconds", () => {
    for (const ms of [0, -1, 86_400_001, 1.5, "42"]) {
      expect(decodeClientFrame(wire(put({ ms }))), String(ms)).toMatchObject({ ok: false });
    }
    expect(decodeClientFrame(wire(put({ ms: 86_400_000 })))).toMatchObject({ ok: true });
  });

  it("is told in a file's reference to a connection that speaks it, and left out for one that does not", () => {
    const frame: ServerFrame = { type: "file", file: fileRef({ thumb: { of: SHA, r: 4, kind: "image", size: 900, ms: 83_000 } }) };
    const speaks = JSON.parse(encodeServerFrame(frame, { minor: PROTOCOL_MINOR, caps: new Set(["drive_media"]) }));
    expect(speaks.file.thumb.ms).toBe(83_000);
    const older = JSON.parse(encodeServerFrame(frame, PROTOCOL_MINOR));
    expect(older.file.thumb).toEqual({ of: SHA, r: 4, kind: "image", size: 900 });
    const page: ServerFrame = { type: "files_page", requestId: "q-1", files: [frame.file] };
    expect(JSON.parse(encodeServerFrame(page, PROTOCOL_MINOR)).files[0].thumb.ms).toBeUndefined();
  });
});
