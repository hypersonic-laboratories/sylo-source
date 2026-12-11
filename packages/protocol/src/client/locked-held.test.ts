// The client's side of Locked (capability `drive_locked`): each call is its frame, sent only from a full device where the capability is spoken;
// a read is answered once and a page nobody asked for is dropped; an op's `files_result` is told through HeldFiles.
import { describe, expect, it } from "vitest";
import type { LockedPageFrame } from "./drive-locked.ts";
import { FILES_MINOR } from "./files.ts";
import { HeldFiles } from "./files-held.ts";
import { HeldLocked } from "./locked-held.ts";

const ID = "A".repeat(22);
const KEY = "A".repeat(43);
const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const FOLDER = "dAAAAAAAAAAAAAAAAAAAAA";
const WHEN = "2026-11-12T00:00:00.000Z";

function held(caps: { locked?: boolean; companion?: boolean; relay?: boolean } = { locked: true }) {
  const wires: Record<string, unknown>[] = [];
  const relayed: Record<string, unknown>[] = [];
  const told: unknown[] = [];
  const relay = caps.relay === true ? (wire: string) => relayed.push(JSON.parse(wire)) : undefined;
  const files = new HeldFiles({
    open: () => true,
    minor: () => FILES_MINOR,
    companion: () => caps.companion === true,
    folders: () => false,
    driveFolders: () => true,
    driveUpload: () => true,
    send: (wire) => wires.push(JSON.parse(wire)),
    relay: () => relay,
    tell: (event) => told.push(event),
  });
  const locked = new HeldLocked({
    open: () => true,
    takesFiles: () => files.takes,
    companion: () => caps.companion === true,
    driveLocked: () => caps.locked === true,
    send: (wire) => wires.push(JSON.parse(wire)),
    relay: () => relay,
    tell: (event) => told.push(event),
    expect: (opId) => files.expect(opId),
    abandon: (named) => files.abandon(named),
  });
  return { files, locked, wires, relayed, told };
}

describe("the held side of Locked", () => {
  it("sends each call as its frame and tells an op's files_result once", () => {
    const { files, locked, wires, told } = held();
    locked.setUp("s-1", ID, ID, KEY);
    locked.update("u-1", FILE, "AAAA");
    locked.deleteAll("d-1");
    locked.makeFolder("m-1", { id: FOLDER, wrap: "AAAA", sealed: "AAAA", lockPut: "AAAA" });
    locked.open("w-1", "AAAA", [{ item: FILE, sealed: "AAAA" }]);
    locked.decline("w-2");
    expect(wires).toMatchObject([
      { type: "lock_setup", opId: "s-1", lock: ID, kid: ID, lp: KEY },
      { type: "locked_update", opId: "u-1", id: FILE, sealed: "AAAA" },
      { type: "lock_delete", opId: "d-1" },
      { type: "locked_make", opId: "m-1", id: FOLDER },
      { type: "lock_open", request: "w-1", releases: [{ item: FILE, sealed: "AAAA" }] },
      { type: "lock_open_declined", request: "w-2" },
    ]);
    files.resultFrame({ type: "files_result", opId: "s-1", outcome: "done" });
    files.resultFrame({ type: "files_result", opId: "s-1", outcome: "done" });
    files.resultFrame({ type: "files_result", opId: "nobody", outcome: "done" });
    expect(told).toEqual([{ kind: "files_result", opId: "s-1", outcome: "done" }]);
  });

  it("takes into and out of Locked on items_move, and a locked upload on file_put, as members of the same frames", () => {
    const { files, wires } = held();
    files.moveItems("v-1", [FILE], undefined, { locked: true, lockPut: "AAAA" });
    files.moveItems("v-2", [FILE], FOLDER, { opens: { statement: "AAAA", releases: [{ item: FILE, sealed: "AAAA" }] } });
    files.putFile("p-1", 1, 1, "AAAA", { total: 3, sha256: KEY, name: "x", locked: { id: FILE, wrap: "AAAA", sealed: "AAAA", lockPut: "AAAA" } });
    expect(wires[0]).toMatchObject({ type: "items_move", locked: true, lockPut: "AAAA" });
    expect(wires[1]).toMatchObject({ type: "items_move", to: FOLDER, opens: { statement: "AAAA" } });
    expect(wires[2]).toMatchObject({ type: "file_put", locked: { id: FILE, lockPut: "AAAA" } });
  });

  it("answers a read once, by its request id, and drops a page nobody asked for", () => {
    const { locked, told } = held();
    const page: LockedPageFrame = { type: "locked_page", requestId: "r-1", info: { lock: ID, kid: ID, lp: KEY, made: WHEN }, items: [] };
    locked.pageFrame(page);
    expect(told).toEqual([]);
    locked.list("r-1");
    locked.pageFrame(page);
    locked.pageFrame(page);
    expect(told).toEqual([{ kind: "locked_page", requestId: "r-1", outcome: "answered", page }]);
    locked.passwordState("p-1");
    locked.pwResultFrame({ type: "lock_pw_result", requestId: "p-1", outcome: "state", set: true, seq: 1, off: false });
    expect(told[1]).toMatchObject({ kind: "lock_pw_result", requestId: "p-1", outcome: "answered", result: { outcome: "state" } });
    locked.list("r-2");
    locked.abandon("r-2");
    locked.pageFrame({ ...page, requestId: "r-2" });
    expect(told).toHaveLength(2);
  });

  it("refuses a duplicate op or read still pending without overwriting it", () => {
    const { files, locked, wires, told } = held();
    locked.update("u-1", FILE, "AAAA");
    locked.update("u-1", FILE, "BBBB");
    expect(wires).toHaveLength(1);
    expect(told).toEqual([{ kind: "files_result", opId: "u-1", outcome: "refused", code: "duplicate" }]);
    files.resultFrame({ type: "files_result", opId: "u-1", outcome: "done" });
    expect(told[1]).toEqual({ kind: "files_result", opId: "u-1", outcome: "done" });
    locked.list("r-1");
    locked.list("r-1");
    expect(wires).toHaveLength(2);
    expect(told[2]).toEqual({ kind: "locked_page", requestId: "r-1", outcome: "refused", code: "duplicate" });
    const page: LockedPageFrame = { type: "locked_page", requestId: "r-1", items: [] };
    locked.pageFrame(page);
    expect(told[3]).toMatchObject({ kind: "locked_page", requestId: "r-1", outcome: "answered" });
    locked.passwordState("p-1");
    locked.passwordState("p-1");
    expect(told[4]).toEqual({ kind: "lock_pw_result", requestId: "p-1", outcome: "refused", code: "duplicate" });
  });

  it("abandoning an id drops a later files_result of an op under it", () => {
    const { files, locked, told } = held();
    locked.update("u-9", FILE, "AAAA");
    locked.abandon("u-9");
    files.resultFrame({ type: "files_result", opId: "u-9", outcome: "done" });
    expect(told).toEqual([]);
    locked.update("u-9", FILE, "AAAA");
    files.resultFrame({ type: "files_result", opId: "u-9", outcome: "done" });
    expect(told).toEqual([{ kind: "files_result", opId: "u-9", outcome: "done" }]);
  });

  it("tells unsupported and sends nothing where the capability is not spoken, and refuses a browser's companion", () => {
    const none = held({});
    none.locked.setUp("s-1", ID, ID, KEY);
    none.locked.list("r-1");
    none.locked.open("w-1", "AAAA", [{ item: FILE, sealed: "AAAA" }]);
    expect(none.wires).toEqual([]);
    expect(none.told).toEqual([
      { kind: "files_result", opId: "s-1", outcome: "unsupported" },
      { kind: "locked_page", requestId: "r-1", outcome: "unsupported" },
    ]);
    const browser = held({ locked: true, companion: true });
    browser.locked.setUp("s-1", ID, ID, KEY);
    browser.locked.deleteAll("d-1");
    browser.locked.passwordSet("p-2", 1, "AAAA", "A".repeat(160));
    browser.locked.passwordRemove("k-1", 1, "AAAA");
    browser.locked.update("u-1", FILE, "AAAA");
    expect(browser.wires).toEqual([]);
    expect(browser.told).toEqual([
      { kind: "files_result", opId: "s-1", outcome: "refused", code: "device_required" },
      { kind: "files_result", opId: "d-1", outcome: "refused", code: "device_required" },
      { kind: "lock_pw_result", requestId: "p-2", outcome: "refused", code: "device_required" },
      { kind: "files_result", opId: "k-1", outcome: "refused", code: "device_required" },
      { kind: "files_result", opId: "u-1", outcome: "refused", code: "device_required" },
    ]);
  });

  it("a browser's companion reads on its own socket; its make goes through the key page's relay when one is attached, and a rename and everything else does not", () => {
    const browser = held({ locked: true, companion: true, relay: true });
    expect(browser.locked.takes).toBe(true);
    expect(browser.locked.takesWrites).toBe(true);
    browser.locked.list("r-1");
    browser.locked.passwordOpen("p-1", 1, "A".repeat(160));
    browser.locked.passwordState("p-3");
    browser.locked.update("u-1", FILE, "AAAA");
    browser.locked.makeFolder("m-1", { id: FOLDER, wrap: "AAAA", sealed: "AAAA", lockPut: "AAAA" });
    browser.locked.setUp("s-1", ID, ID, KEY);
    browser.locked.deleteAll("d-1");
    browser.locked.passwordKeep("k-2", { generation: 1, salt: "A".repeat(22), wrap: "A".repeat(86) });
    browser.locked.open("w-1", "AAAA", [{ item: FILE, sealed: "AAAA" }]);
    expect(browser.wires.map((wire) => wire.type)).toEqual(["locked_list", "lock_pw_open", "lock_pw_state"]);
    expect(browser.relayed.map((wire) => wire.type)).toEqual(["locked_make"]);
    expect(browser.told).toEqual([
      { kind: "files_result", opId: "u-1", outcome: "refused", code: "device_required" },
      { kind: "files_result", opId: "s-1", outcome: "refused", code: "device_required" },
      { kind: "files_result", opId: "d-1", outcome: "refused", code: "device_required" },
      { kind: "files_result", opId: "k-2", outcome: "refused", code: "device_required" },
    ]);
    // without a relay the make is refused and nothing is sent anywhere
    const bare = held({ locked: true, companion: true });
    expect(bare.locked.takesWrites).toBe(false);
    bare.locked.makeFolder("m-1", { id: FOLDER, wrap: "AAAA", sealed: "AAAA", lockPut: "AAAA" });
    expect(bare.wires).toEqual([]);
    expect(bare.relayed).toEqual([]);
    expect(bare.told).toEqual([{ kind: "files_result", opId: "m-1", outcome: "refused", code: "device_required" }]);
  });

  it("the password's frames need drive_locked", () => {
    const { locked, wires, told } = held({ locked: false });
    expect(locked.takes).toBe(false);
    expect(locked.takesPassword).toBe(false);
    locked.passwordOpen("p-1", 1, "A".repeat(160));
    locked.passwordKeep("k-1", { generation: 1, salt: "A".repeat(22), wrap: "A".repeat(86) });
    expect(wires).toEqual([]);
    expect(told).toEqual([
      { kind: "lock_pw_result", requestId: "p-1", outcome: "unsupported" },
      { kind: "files_result", opId: "k-1", outcome: "unsupported" },
    ]);
  });

  it("shows no card for a request this connection could not answer (a companion, or no capability)", () => {
    for (const caps of [{ locked: true, companion: true }, {}]) {
      const { locked, told } = held(caps);
      locked.openRequestFrame({ type: "lock_open_request", request: "w-1" });
      locked.putRequestFrame({ type: "lock_put_request", request: "w-2", items: [{ id: FILE, name: "passport.pdf" }] });
      expect(told).toEqual([]);
    }
  });

  it("tells the app a request to open or to move in, and an unanswered read offline when the connection closes", () => {
    const { locked, told } = held();
    locked.openRequestFrame({ type: "lock_open_request", request: "w-1", said: "show me my passport" });
    locked.putRequestFrame({ type: "lock_put_request", request: "w-2", items: [{ id: FILE, name: "passport.pdf" }] });
    locked.list("r-1");
    locked.disconnected();
    expect(told).toEqual([
      { kind: "lock_open_request", request: "w-1", said: "show me my passport" },
      { kind: "lock_put_request", request: "w-2", items: [{ id: FILE, name: "passport.pdf" }] },
      { kind: "locked_page", requestId: "r-1", outcome: "offline" },
    ]);
  });
});
