// Capability `drive_locked`: the Locked folder's frames go only to and from a connection that said it, and a statement or a key never travels as plain members.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import {
  lockedPageFrameSchema,
  lockedUploadSchema,
  lockOpenFrameSchema,
  lockPutRequestFrameSchema,
  lockSetupFrameSchema,
  MAX_LOCKED_BATCH,
} from "./drive-locked.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";

const open = (caps: string[]) => ({ role: "client", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;
const ID = "A".repeat(22);
const KEY = "A".repeat(43);
const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const setup = { type: "lock_setup", opId: "s-1", lock: ID, kid: ID, lp: KEY } as const;

describe("drive_locked", () => {
  it("is a named capability with no minor", () => {
    expect(CAPS.drive_locked).not.toHaveProperty("minor");
  });

  it("its frames are unknown_frame without the capability", () => {
    const frames = [
      setup,
      { type: "lock_delete", opId: "d-1" },
      { type: "locked_list", requestId: "r-1" },
      { type: "locked_update", opId: "u-1", id: FILE, sealed: "AAAA" },
      { type: "lock_open", request: "w-1", statement: "AAAA", releases: [{ item: FILE, sealed: "AAAA" }] },
      { type: "lock_open_declined", request: "w-1" },
    ];
    for (const frame of frames) {
      const wire = JSON.stringify({ v: 1, ...frame });
      expect(receiveClientFrame("open", wire, open([]))).toMatchObject({ ok: false, code: "unknown_frame" });
      expect(receiveClientFrame("open", wire, open(["drive_folders"]))).toMatchObject({ ok: false, code: "unknown_frame" });
      expect(receiveClientFrame("open", wire, open(["drive_locked"]))).toMatchObject({ ok: true });
    }
  });

  it("a move into or out of Locked is invalid_frame without the capability", () => {
    const into = JSON.stringify({ v: 1, type: "items_move", opId: "m-1", items: [FILE], locked: true, lockPut: "AAAA" });
    const out = JSON.stringify({
      v: 1,
      type: "items_move",
      opId: "m-2",
      items: [FILE],
      opens: { statement: "AAAA", releases: [{ item: FILE, sealed: "AAAA" }] },
    });
    for (const wire of [into, out]) {
      expect(receiveClientFrame("open", wire, open(["drive_folders"]))).toMatchObject({ ok: false, code: "invalid_frame" });
      expect(receiveClientFrame("open", wire, open(["drive_folders", "drive_locked"]))).toMatchObject({ ok: true });
    }
  });

  it("the key page's vault connection takes Locked's frames and a Locked file part or move only, and only once it said drive_locked (the web relay)", () => {
    const vault = (caps: string[]) => ({ role: "vault", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;
    const said = vault(["web_vault", "drive_folders", "drive_locked"]);
    const wire = (frame: object) => JSON.stringify({ v: 1, ...frame });
    const lockedFrames = [
      { type: "locked_list", requestId: "r-1" },
      { type: "lock_open", request: "w-1", statement: "AAAA", releases: [{ item: FILE, sealed: "AAAA" }] },
      { type: "items_move", opId: "m-1", items: [FILE], locked: true, lockPut: "AAAA" },
      { type: "items_move", opId: "m-2", items: [FILE], opens: { statement: "AAAA", releases: [{ item: FILE, sealed: "AAAA" }] } },
    ];
    for (const frame of lockedFrames) {
      expect(receiveClientFrame("open", wire(frame), said), frame.type).toMatchObject({ ok: true });
      expect(receiveClientFrame("open", wire(frame), vault(["web_vault"])).ok, frame.type).toBe(false);
    }
    // never a set-up or a delete of the lock (no statement: an unlocked page could install a lock it chose or wipe Locked)
    expect(receiveClientFrame("open", wire(setup), said).ok).toBe(false);
    expect(receiveClientFrame("open", wire({ type: "lock_delete", opId: "d-1" }), said).ok).toBe(false);
    // nor a rename inside Locked: it takes no statement, so a script in the app tab could overwrite every record through the page
    expect(receiveClientFrame("open", wire({ type: "locked_update", opId: "u-1", id: FILE, sealed: "AAAA" }), said).ok).toBe(false);
    // never an ordinary move, an ordinary file part, a list, or the password's setting frames
    expect(receiveClientFrame("open", wire({ type: "items_move", opId: "m-3", items: [FILE], to: FILE }), said)).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });
    expect(receiveClientFrame("open", wire({ type: "files_list", requestId: "q-1" }), said).ok).toBe(false);
    expect(receiveClientFrame("open", wire({ type: "items_delete", opId: "x-1", items: [FILE] }), said).ok).toBe(false);
    expect(receiveClientFrame("open", wire({ type: "lock_pw_remove", opId: "p-1", generation: 1, statement: "AAAA" }), said).ok).toBe(false);
    // a later part of a file carries no `locked` and continues the Locked upload this connection opened; a first part with none is still refused
    const later = { type: "file_put", opId: "u-1", part: 2, parts: 2, data: "AAAA" };
    expect(receiveClientFrame("open", wire(later), said)).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", wire(later), vault(["web_vault"])).ok).toBe(false);
    expect(
      receiveClientFrame("open", wire({ type: "file_put", opId: "u-1", part: 1, parts: 1, data: "AAAA", total: 3, sha256: KEY, name: "x" }), said).ok,
    ).toBe(false);
    // and the same frames are still a full device's and a browser's own, unchanged
    expect(receiveClientFrame("open", wire(setup), open(["drive_locked"]))).toMatchObject({ ok: true });
  });

  it("an upload's batch names two to a hundred files and no member beyond it", () => {
    const upload = { id: FILE, wrap: "A".repeat(100), sealed: "AAAA", lockPut: "AAAA" };
    const other = "fBBBBBBBBBBBBBBBBBBBBB";
    expect(lockedUploadSchema.safeParse({ ...upload, batch: [FILE, other] }).success).toBe(true);
    expect(lockedUploadSchema.safeParse({ ...upload, batch: [FILE] }).success).toBe(false);
    expect(
      lockedUploadSchema.safeParse({ ...upload, batch: Array.from({ length: MAX_LOCKED_BATCH + 1 }, (_, i) => `f${String(i).padStart(21, "A")}`) }).success,
    ).toBe(false);
    expect(lockedUploadSchema.safeParse({ ...upload, batch: [FILE, "dBBBBBBBBBBBBBBBBBBBBB"] }).success).toBe(false);
    expect(lockedUploadSchema.safeParse({ ...upload, more: 1 }).success).toBe(false);
  });

  it("keeps the lock's ids and keys to their lengths", () => {
    expect(lockSetupFrameSchema.safeParse({ ...setup, lp: "A".repeat(44) }).success).toBe(false);
    expect(lockSetupFrameSchema.safeParse({ ...setup, lock: "A".repeat(21) }).success).toBe(false);
    expect(lockSetupFrameSchema.safeParse({ ...setup, ls: KEY }).success).toBe(false);
    expect(lockOpenFrameSchema.safeParse({ type: "lock_open", request: "w", statement: "AAAA", releases: [] }).success).toBe(false);
  });

  it("a page carries a code and nothing else, and the server frames are lowered away for a connection without the capability", () => {
    expect(lockedPageFrameSchema.safeParse({ type: "locked_page", requestId: "r", items: [], code: "no_keys", next: FILE }).success).toBe(false);
    const page: ServerFrame = { type: "locked_page", requestId: "r", items: [] };
    expect(() => forCaps(page, new Set())).toThrow();
    expect(forCaps(page, new Set(["drive_locked"]))).toEqual(page);
    expect(CAP_LOWERINGS.some(([cap]) => cap === "drive_locked")).toBe(true);
  });

  it("lock_put_request names what is asked to move in, 1 to 50 items, and goes only to a connection with the capability", () => {
    const card: ServerFrame = { type: "lock_put_request", request: "put:1:turn:t1", items: [{ id: FILE, name: "passport.pdf" }] };
    expect(lockPutRequestFrameSchema.safeParse(card).success).toBe(true);
    expect(lockPutRequestFrameSchema.safeParse({ ...card, items: [] }).success).toBe(false);
    expect(lockPutRequestFrameSchema.safeParse({ ...card, items: Array.from({ length: 51 }, () => ({ id: FILE, name: "a" })) }).success).toBe(false);
    expect(lockPutRequestFrameSchema.safeParse({ ...card, statement: "AAAA" }).success).toBe(false);
    expect(() => forCaps(card, new Set())).toThrow();
    expect(forCaps(card, new Set(["drive_locked"]))).toEqual(card);
  });
});
