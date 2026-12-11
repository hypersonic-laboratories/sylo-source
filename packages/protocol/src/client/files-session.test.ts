// The clients' session and the person's Files (client protocol, rules 767 to 780): nothing is sent below the minor that added them,
// a page, a file's parts, the storage and a delete are each answered once, and parts that don't fit make a refusal, never a short file.

import { describe, expect, it } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { decodeClientFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { FILE_PART_BYTES, FILES_MINOR, type FileRef } from "./files.ts";
import { HeldFiles, MAX_OPEN_FETCHES } from "./files-held.ts";
import { type ClientFrame, DEVICE_ONLY_TYPES, type ServerFrame } from "./frames.ts";
import { HOME_MINOR } from "./home.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 22, 12, 0, 0);
const Id = "fAAAAAAAAAAAAAAAAAAAAA";
const Other = "fBBBBBBBBBBBBBBBBBBBBB";

const file = (id: string, name = "Receipt.pdf"): FileRef => ({
  id,
  name,
  media: "application/pdf",
  size: 3,
  sha256: "A".repeat(43),
  path: "Downloads",
  source: { kind: "download", origin: "https://example.com" },
  at: "2026-10-22T10:00:00.000Z",
  waiting: false,
  words: false,
});

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame, SESSION_MINOR)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

function opened(minor: number): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return chat;
}

/** A browser's companion connection, proven and synced, at `minor`. */
function openedCompanion(minor: number, caps?: string[]): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1", companion: true });
  chat.connected();
  feed(chat, { type: "welcome", minor, serverMinor: minor, activationKey: "A".repeat(40), challenge: "c".repeat(43) });
  chat.prove("c".repeat(43), { grant: "g".repeat(200), proof: "p".repeat(100) });
  feed(
    chat,
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor, activationKey: "A".repeat(40), ...(caps === undefined ? {} : { caps }) },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  );
  return chat;
}

/** A frame as the wire carries it, then changed so the codec refuses it: `change` edits the object that was decoded from a good one. */
const spoiled = (frame: ServerFrame, change: (wire: Record<string, unknown>) => void): string => {
  const wire = JSON.parse(encodeServerFrame(frame, FILES_MINOR) as string) as Record<string, unknown>;
  change(wire);
  return JSON.stringify(wire);
};

const part = (requestId: string, n: number, parts: number, bytes: Uint8Array): ServerFrame => ({
  type: "file_body",
  requestId,
  id: Id,
  part: n,
  parts,
  data: encodeBase64url(bytes),
});

describe("the person's Files in the session", () => {
  it("says the minor that added them in its hello", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(FILES_MINOR);
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    expect(sent(chat.connected())[0]).toMatchObject({ type: "hello", minor: SESSION_MINOR });
  });

  it("sends nothing below the minor, and tells so", () => {
    const chat = opened(FILES_MINOR - 1);
    expect(chat.takesFiles).toBe(false);
    for (const step of [chat.listFiles("l-1"), chat.askUsage("u-1"), chat.readFile("g-1", Id), chat.deleteFile("d-1", Id)]) {
      expect(step.frames).toEqual([]);
    }
    expect(chat.listFiles("l-2").events).toEqual([{ kind: "files_page", requestId: "l-2", outcome: "unsupported" }]);
    expect(chat.deleteFile("d-2", Id).events).toEqual([{ kind: "files_result", opId: "d-2", outcome: "unsupported" }]);
    expect(feed(chat, { type: "file", file: file(Id) }).events).toEqual([]);
  });

  it("reads the Files on a companion's connection and sends no delete there (rule 779)", () => {
    const wires: string[] = [];
    const told: unknown[] = [];
    const held = new HeldFiles({
      open: () => true,
      minor: () => FILES_MINOR,
      companion: () => true,
      folders: () => true,
      driveFolders: () => true,
      driveUpload: () => true,
      send: (wire) => wires.push(wire),
      tell: (event) => told.push(event),
    });
    held.get("g-1", Id);
    held.list("l-1");
    held.usage("u-1");
    expect(wires.map((wire) => JSON.parse(wire).type)).toEqual(["file_get", "files_list", "usage_get"]);
    expect(told).toEqual([]);
    // deleting is a full device's alone: told at once, never sent
    held.delete("d-1", Id);
    expect(wires).toHaveLength(3);
    expect(told).toEqual([{ kind: "files_result", opId: "d-1", outcome: "refused", code: "device_required" }]);
  });

  it("lets a companion's open connection send the three Files reads, and refuses its delete device_required (rules 253 and 779)", () => {
    for (const type of ["files_list", "file_get", "usage_get"]) {
      expect(DEVICE_ONLY_TYPES.has(type), type).toBe(false);
    }
    expect(DEVICE_ONLY_TYPES.has("file_delete")).toBe(true);
    const reads: ClientFrame[] = [
      { type: "files_list", requestId: "l-1" },
      { type: "file_get", requestId: "g-1", id: Id },
      { type: "usage_get", requestId: "u-1" },
    ];
    for (const frame of reads) {
      expect(receiveClientFrame("open", encodeClientFrame(frame), { role: "companion", minor: FILES_MINOR }).ok, frame.type).toBe(true);
    }
    const refused = receiveClientFrame("open", encodeClientFrame({ type: "file_delete", opId: "d-1", id: Id }), { role: "companion", minor: FILES_MINOR });
    expect(!refused.ok && refused.code).toBe("device_required");
  });

  it("is offline before a connection opens", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    expect(chat.askUsage("u-1").events).toEqual([{ kind: "usage", requestId: "u-1", outcome: "offline" }]);
  });

  it("lists a page at a time and tells each answer once", () => {
    const chat = opened(FILES_MINOR);
    expect(chat.takesFiles).toBe(true);
    expect(sent(chat.listFiles("l-1"))).toEqual([{ type: "files_list", requestId: "l-1" }]);
    const first = feed(chat, { type: "files_page", requestId: "l-1", files: [file(Id)], next: "abc.def" });
    expect(first.events).toEqual([{ kind: "files_page", requestId: "l-1", outcome: "answered", files: [file(Id)], next: "abc.def" }]);
    expect(sent(chat.listFiles("l-2", "abc.def"))).toEqual([{ type: "files_list", requestId: "l-2", cursor: "abc.def" }]);
    expect(feed(chat, { type: "files_page", requestId: "l-2", files: [file(Other)] }).events).toHaveLength(1);
    // already answered, and never asked
    expect(feed(chat, { type: "files_page", requestId: "l-2", files: [] }, { type: "files_page", requestId: "nope", files: [] }).events).toEqual([]);
    sent(chat.listFiles("l-3"));
    expect(feed(chat, { type: "files_page", requestId: "l-3", files: [], code: "no_keys" }).events).toEqual([
      { kind: "files_page", requestId: "l-3", outcome: "refused", code: "no_keys" },
    ]);
  });

  it("tells the storage", () => {
    const chat = opened(FILES_MINOR);
    expect(sent(chat.askUsage("u-1"))).toEqual([{ type: "usage_get", requestId: "u-1" }]);
    expect(feed(chat, { type: "usage", requestId: "u-1", used: 1_200_000_000, limit: 5_000_000_000 }).events).toEqual([
      { kind: "usage", requestId: "u-1", outcome: "answered", used: 1_200_000_000, limit: 5_000_000_000 },
    ]);
    sent(chat.askUsage("u-2"));
    expect(feed(chat, { type: "usage", requestId: "u-2", code: "busy" }).events).toEqual([
      { kind: "usage", requestId: "u-2", outcome: "refused", code: "busy" },
    ]);
  });

  it("tells the storage kept past the plan, to a connection that speaks storage_overage (rule 780)", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.askUsage("u-1"));
    const overage = { bytes: 15_000_000, monthly: 112_500, balance: 40_000_000, held: false };
    const frame = { type: "usage", requestId: "u-1", used: 5_015_000_000, limit: 5_000_000_000, overage } as const;
    const speaking = chat.received(encodeServerFrame(frame, { minor: FILES_MINOR, caps: new Set(["storage_overage"]) }));
    expect(speaking.events).toEqual([{ kind: "usage", requestId: "u-1", outcome: "answered", used: 5_015_000_000, limit: 5_000_000_000, overage }]);
    // a connection that does not speak it is sent the two numbers alone
    sent(chat.askUsage("u-2"));
    expect(feed(chat, { ...frame, requestId: "u-2" }).events).toEqual([
      { kind: "usage", requestId: "u-2", outcome: "answered", used: 5_015_000_000, limit: 5_000_000_000 },
    ]);
  });

  it("tells that the documents are held in the Drive, to a connection that speaks docs_in_drive (rule 430)", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.askUsage("u-1"));
    const frame = { type: "usage", requestId: "u-1", used: 6, limit: 7, docsInDrive: true } as const;
    const speaking = chat.received(encodeServerFrame(frame, { minor: FILES_MINOR, caps: new Set(["docs_in_drive"]) }));
    expect(speaking.events).toEqual([{ kind: "usage", requestId: "u-1", outcome: "answered", used: 6, limit: 7, docsInDrive: true }]);
    // a connection that does not speak it is sent the two numbers alone
    sent(chat.askUsage("u-2"));
    expect(feed(chat, { ...frame, requestId: "u-2" }).events).toEqual([{ kind: "usage", requestId: "u-2", outcome: "answered", used: 6, limit: 7 }]);
  });

  it("tells a computer's own bytes beside the storage (rule 956)", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.askUsage("u-1"));
    const wire = encodeServerFrame({ type: "usage", requestId: "u-1", used: 40_000_000, limit: 5_000_000_000, local: 9_000_000_000 }, HOME_MINOR);
    expect(chat.received(wire).events).toEqual([
      { kind: "usage", requestId: "u-1", outcome: "answered", used: 40_000_000, limit: 5_000_000_000, local: 9_000_000_000 },
    ]);
    // a connection below the home's minor is sent no `local` (rule 962)
    const older = encodeServerFrame({ type: "usage", requestId: "u-1", used: 40_000_000, limit: 5_000_000_000, local: 9_000_000_000 }, FILES_MINOR);
    expect(JSON.parse(older as string)).not.toHaveProperty("local");
  });

  it("passes on a file kept and one gone, from any device", () => {
    const chat = opened(FILES_MINOR);
    expect(feed(chat, { type: "file", file: file(Id) }, { type: "file_gone", id: Id }).events).toEqual([
      { kind: "file", file: file(Id) },
      { kind: "file_gone", id: Id },
    ]);
  });

  it("deletes once and tells what became of it", () => {
    const chat = opened(FILES_MINOR);
    expect(sent(chat.deleteFile("d-1", Id))).toEqual([{ type: "file_delete", opId: "d-1", id: Id }]);
    expect(feed(chat, { type: "files_result", opId: "d-1", outcome: "done" }).events).toEqual([{ kind: "files_result", opId: "d-1", outcome: "done" }]);
    expect(feed(chat, { type: "files_result", opId: "d-1", outcome: "done" }).events).toEqual([]);
    sent(chat.deleteFile("d-2", Id));
    expect(feed(chat, { type: "files_result", opId: "d-2", outcome: "refused", code: "busy" }).events).toEqual([
      { kind: "files_result", opId: "d-2", outcome: "refused", code: "busy" },
    ]);
  });

  it("puts a file's parts together in order", () => {
    const chat = opened(FILES_MINOR);
    expect(sent(chat.readFile("g-1", Id))).toEqual([{ type: "file_get", requestId: "g-1", id: Id }]);
    const a = new Uint8Array(FILE_PART_BYTES).fill(7);
    const b = Uint8Array.of(1, 2, 3);
    expect(feed(chat, part("g-1", 1, 2, a)).events).toEqual([]);
    const done = feed(chat, part("g-1", 2, 2, b)).events;
    expect(done).toHaveLength(1);
    const body = done[0];
    expect(body).toMatchObject({ kind: "file_body", requestId: "g-1", id: Id, outcome: "answered" });
    const bytes = (body as { bytes: Uint8Array }).bytes;
    expect(bytes.length).toBe(FILE_PART_BYTES + 3);
    expect([...bytes.slice(-3)]).toEqual([1, 2, 3]);
    expect(bytes[0]).toBe(7);
  });

  it("refuses parts with a gap, and does not hand over a short file", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.readFile("g-1", Id));
    expect(feed(chat, part("g-1", 2, 3, Uint8Array.of(1))).events).toEqual([{ kind: "file_body", requestId: "g-1", id: Id, outcome: "refused", code: "gap" }]);
    // the read is over: a late part of it is dropped
    expect(feed(chat, part("g-1", 3, 3, Uint8Array.of(1))).events).toEqual([]);
    sent(chat.readFile("g-2", Id));
    feed(chat, part("g-2", 1, 3, Uint8Array.of(1)));
    expect(feed(chat, part("g-2", 3, 3, Uint8Array.of(1))).events).toEqual([{ kind: "file_body", requestId: "g-2", id: Id, outcome: "refused", code: "gap" }]);
    sent(chat.readFile("g-3", Id));
    feed(chat, part("g-3", 1, 3, Uint8Array.of(1)));
    expect(feed(chat, part("g-3", 2, 4, Uint8Array.of(1))).events).toMatchObject([{ outcome: "refused", code: "gap" }]);
  });

  it("tells a code from the server for a fetch", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.readFile("g-1", Id));
    expect(feed(chat, { type: "file_body", requestId: "g-1", id: Id, code: "not_found" }).events).toEqual([
      { kind: "file_body", requestId: "g-1", id: Id, outcome: "refused", code: "not_found" },
    ]);
  });

  it("tells what was in flight offline when the connection closes, and sends none of it again", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.listFiles("l-1"));
    sent(chat.readFile("g-1", Id));
    sent(chat.deleteFile("d-1", Id));
    const events = chat.disconnected().events;
    expect(events).toEqual(
      expect.arrayContaining([
        { kind: "files_page", requestId: "l-1", outcome: "offline" },
        { kind: "file_body", requestId: "g-1", outcome: "offline" },
        { kind: "files_result", opId: "d-1", outcome: "offline" },
      ]),
    );
    expect(sent(chat.connected())[0]).toMatchObject({ type: "hello" });
    expect(
      sent(feed(chat, { type: "welcome", minor: FILES_MINOR, latestSeq: 0, serverMinor: FILES_MINOR })).filter((frame) => frame.type.startsWith("file")),
    ).toEqual([]);
  });

  it("refuses a malformed id without sending", () => {
    const chat = opened(FILES_MINOR);
    expect(chat.readFile("g-1", "nope").events).toEqual([{ kind: "file_body", requestId: "g-1", outcome: "refused", code: "malformed" }]);
    expect(chat.listFiles("a b").frames).toEqual([]);
  });

  it("takes the Files on a companion's connection, and hears each file and each file gone there (rules 771 and 779)", () => {
    const told: unknown[] = [];
    const held = new HeldFiles({
      open: () => true,
      minor: () => FILES_MINOR,
      companion: () => true,
      folders: () => true,
      driveFolders: () => true,
      driveUpload: () => true,
      send: () => undefined,
      tell: (event) => told.push(event),
    });
    expect(held.takes).toBe(true);
    held.fileFrame({ type: "file", file: file(Id) });
    held.goneFrame({ type: "file_gone", id: Id });
    expect(told).toEqual([
      { kind: "file", file: file(Id) },
      { kind: "file_gone", id: Id },
    ]);
    const closed = new HeldFiles({
      open: () => false,
      minor: () => FILES_MINOR,
      companion: () => true,
      folders: () => true,
      driveFolders: () => true,
      driveUpload: () => true,
      send: () => undefined,
      tell: () => undefined,
    });
    expect(closed.takes).toBe(false);
    const old = new HeldFiles({
      open: () => true,
      minor: () => FILES_MINOR - 1,
      companion: () => true,
      folders: () => true,
      driveFolders: () => true,
      driveUpload: () => true,
      send: () => undefined,
      tell: () => undefined,
    });
    expect(old.takes).toBe(false);
  });

  it("takes the Files on a companion's session once open at the Files minor, and none below it", () => {
    const chat = openedCompanion(FILES_MINOR);
    expect(chat.takesFiles).toBe(true);
    expect(sent(chat.listFiles("l-1"))).toEqual([{ type: "files_list", requestId: "l-1" }]);
    expect(sent(chat.readFile("g-1", Id))).toEqual([{ type: "file_get", requestId: "g-1", id: Id }]);
    expect(sent(chat.askUsage("u-1"))).toEqual([{ type: "usage_get", requestId: "u-1" }]);
    expect(chat.deleteFile("d-1", Id)).toMatchObject({
      frames: [],
      events: [{ kind: "files_result", opId: "d-1", outcome: "refused", code: "device_required" }],
    });
    expect(openedCompanion(FILES_MINOR - 1).takesFiles).toBe(false);
  });

  it("an older server refuses a companion's Files read with device_required, one bare refusal for each read in the order asked, and the connection asks no more", () => {
    const chat = openedCompanion(FILES_MINOR);
    sent(chat.listFiles("l-1"));
    sent(chat.askUsage("u-1"));
    sent(chat.readFile("g-1", Id));
    const bare = { type: "error", code: "device_required", version: "1.0" } as const;
    expect(feed(chat, bare).events).toEqual([{ kind: "files_page", requestId: "l-1", outcome: "refused", code: "device_required" }]);
    // and the connection asks no more: a later ask is told so with no frame sent
    const later = chat.listFiles("l-2");
    expect(later.frames).toEqual([]);
    expect(later.events).toEqual([{ kind: "files_page", requestId: "l-2", outcome: "unsupported" }]);
    // the reads already open are refused as their own refusals come, not left to time out
    expect(feed(chat, bare).events).toEqual([{ kind: "usage", requestId: "u-1", outcome: "refused", code: "device_required" }]);
    expect(feed(chat, bare).events).toEqual([{ kind: "file_body", requestId: "g-1", outcome: "refused", code: "device_required" }]);
  });

  it("a server that says drive_folders serves a companion's reads: a bare device_required before the first list is answered is another frame's and bars nothing", () => {
    const chat = openedCompanion(SESSION_MINOR, ["drive_folders"]);
    sent(chat.listFiles("l-1"));
    expect(feed(chat, { type: "error", code: "device_required", version: "1.0" }).events).toEqual([{ kind: "refused", code: "device_required" }]);
    expect(chat.takesFiles).toBe(true);
    expect(chat.takesDriveFolders).toBe(true);
    expect(feed(chat, { type: "files_page", requestId: "l-1", files: [] }).events).toMatchObject([
      { kind: "files_page", requestId: "l-1", outcome: "answered" },
    ]);
  });

  it("a bare device_required with no Files read open turns nothing off on a companion", () => {
    const chat = openedCompanion(FILES_MINOR);
    // the error is told as the plain refusal it is, and no Files read is named in it
    expect(feed(chat, { type: "error", code: "device_required", version: "1.0" }).events).toEqual([{ kind: "refused", code: "device_required" }]);
    expect(chat.takesFiles).toBe(true);
  });

  it("a server that has answered a Files frame on a companion knows companions read: a bare device_required is another frame's, and refuses no read", () => {
    const chat = openedCompanion(FILES_MINOR);
    sent(chat.listFiles("l-1"));
    feed(chat, { type: "files_page", requestId: "l-1", files: [] });
    sent(chat.readFile("g-1", Id));
    expect(feed(chat, { type: "error", code: "device_required", version: "1.0" }).events).toEqual([{ kind: "refused", code: "device_required" }]);
    expect(chat.takesFiles).toBe(true);
  });

  it("a full device's session is not barred by a device_required it was told of another frame", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.listFiles("l-1"));
    const answered = feed(chat, { type: "error", code: "device_required", version: "1.0" });
    expect(answered.events.filter((event) => event.kind === "files_page")).toEqual([]);
    expect(chat.takesFiles).toBe(true);
  });

  it("lets go of the parts of a fetch its asker gave up on, and drops what comes after", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.readFile("g-1", Id));
    feed(chat, part("g-1", 1, 3, new Uint8Array(10)));
    chat.abandonFiles("g-1");
    expect(feed(chat, part("g-1", 2, 3, new Uint8Array(10)), part("g-1", 3, 3, new Uint8Array(10))).events).toEqual([]);
    // the slot it held is free again
    sent(chat.readFile("g-2", Id));
    sent(chat.readFile("g-3", Id));
    expect(chat.readFile("g-4", Id).events).toEqual([{ kind: "file_body", requestId: "g-4", outcome: "refused", code: "busy" }]);
  });

  it("holds at most two fetches open, and the next goes once one is answered", () => {
    const chat = opened(FILES_MINOR);
    expect(MAX_OPEN_FETCHES).toBe(2);
    sent(chat.readFile("g-1", Id));
    sent(chat.readFile("g-2", Id));
    const third = chat.readFile("g-3", Id);
    expect(third.frames).toEqual([]);
    expect(third.events).toEqual([{ kind: "file_body", requestId: "g-3", outcome: "refused", code: "busy" }]);
    feed(chat, part("g-1", 1, 1, Uint8Array.of(1)));
    expect(sent(chat.readFile("g-4", Id))).toEqual([{ type: "file_get", requestId: "g-4", id: Id }]);
  });

  it("tells a page without the files that do not parse, and the rest of the list stands", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.listFiles("l-1"));
    const bad = { ...file(Other), name: "a/b.pdf" };
    const events = chat.received(
      spoiled({ type: "files_page", requestId: "l-1", files: [file(Id)], next: "abc.def" }, (wire) => {
        (wire.files as unknown[]).push(bad);
      }),
    ).events;
    expect(events).toEqual([{ kind: "files_page", requestId: "l-1", outcome: "answered", files: [file(Id)], next: "abc.def" }]);
  });

  it("answers a read at once as malformed when its answer cannot be read, rather than waiting it out", () => {
    const chat = opened(FILES_MINOR);
    sent(chat.askUsage("u-1"));
    expect(chat.received(spoiled({ type: "usage", requestId: "u-1", used: 1, limit: 5 }, (wire) => (wire.used = -1))).events).toEqual([
      { kind: "usage", requestId: "u-1", outcome: "refused", code: "malformed" },
    ]);
    sent(chat.readFile("g-1", Id));
    expect(chat.received(spoiled(part("g-1", 1, 1, Uint8Array.of(1)), (wire) => (wire.data = "not base64!"))).events).toEqual([
      { kind: "file_body", requestId: "g-1", outcome: "refused", code: "malformed" },
    ]);
    // a stranger's unreadable frame is still only unreadable
    expect(chat.received(spoiled({ type: "usage", requestId: "nobody", used: 1, limit: 5 }, (wire) => (wire.used = -1))).events).toMatchObject([
      { kind: "unreadable" },
    ]);
  });
});
