// A browser's Locked writes through the key page's relay (the web path): every frame that carries a passkey's statement leaves on the relay and never on the companion's own
// socket; without a relay it is refused `device_required`; a relayed `files_result` resolves the op as any answer does; ordinary Files frames stay on the socket.
import { describe, expect, it } from "vitest";
import { encodeServerFrame } from "./codec.ts";
import { FILE_PART_BYTES, FILES_MINOR } from "./files.ts";
import { HeldFiles } from "./files-held.ts";
import { ChatSession } from "./session.ts";

const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const FOLDER = "dAAAAAAAAAAAAAAAAAAAAA";
const KEY = "A".repeat(43);
const locked = { id: FILE, wrap: "A".repeat(100), sealed: "AAAA", lockPut: "AAAA" };
const first = { total: 2 * FILE_PART_BYTES, sha256: KEY, name: "Locked", locked };

function held(options: { relay: boolean; companion?: boolean }) {
  const wires: Record<string, unknown>[] = [];
  const relayed: Record<string, unknown>[] = [];
  const told: Record<string, unknown>[] = [];
  const relay = options.relay ? (wire: string) => relayed.push(JSON.parse(wire)) : undefined;
  const files = new HeldFiles({
    open: () => true,
    minor: () => FILES_MINOR,
    companion: () => options.companion !== false,
    folders: () => false,
    driveFolders: () => true,
    driveUpload: () => true,
    send: (wire) => wires.push(JSON.parse(wire)),
    relay: () => relay,
    tell: (event) => told.push(event),
  });
  return { files, wires, relayed, told };
}

describe("a browser's Locked writes on the relay", () => {
  it("every part of a locked upload, a move in and a move out go on the relay and none on the socket", () => {
    const { files, wires, relayed, told } = held({ relay: true });
    files.putFile("u-1", 1, 2, "AAAA", first);
    files.putFile("u-1", 2, 2, "AAAA");
    files.moveItems("m-1", [FILE], undefined, { locked: true, lockPut: "AAAA" });
    files.moveItems("m-2", [FILE], FOLDER, { opens: { statement: "AAAA", releases: [{ item: FILE, sealed: "AAAA" }] } });
    expect(wires).toEqual([]);
    expect(relayed.map((frame) => [frame.type, frame.part ?? null])).toEqual([
      ["file_put", 1],
      ["file_put", 2],
      ["items_move", null],
      ["items_move", null],
    ]);
    expect(told).toEqual([]);
  });

  it("ordinary Files frames stay on the socket, relay or not", () => {
    const { files, wires, relayed } = held({ relay: true });
    files.putFile("u-2", 1, 1, "AAAA", { total: 2, sha256: KEY, name: "hi.txt" });
    files.moveItems("m-3", [FILE], FOLDER);
    files.makeFolder("f-1", "Taxes");
    files.renameItem("r-1", FOLDER, "Papers");
    expect(relayed).toEqual([]);
    expect(wires.map((frame) => frame.type)).toEqual(["file_put", "items_move", "folder_make", "item_rename"]);
  });

  it("with no relay, a locked frame is refused device_required once and nothing is sent (a hand-sent statement would be refused)", () => {
    const { files, wires, relayed, told } = held({ relay: false });
    files.putFile("u-1", 1, 2, "AAAA", first);
    files.putFile("u-1", 2, 2, "AAAA");
    files.moveItems("m-1", [FILE], undefined, { locked: true, lockPut: "AAAA" });
    files.moveItems("m-2", [FILE], undefined, { opens: { statement: "AAAA", releases: [{ item: FILE, sealed: "AAAA" }] } });
    expect(wires).toEqual([]);
    expect(relayed).toEqual([]);
    expect(told).toEqual([
      { kind: "files_result", opId: "u-1", outcome: "refused", code: "device_required" },
      { kind: "files_result", opId: "m-1", outcome: "refused", code: "device_required" },
      { kind: "files_result", opId: "m-2", outcome: "refused", code: "device_required" },
    ]);
  });

  it("a full device sends its own locked frames on its own socket", () => {
    const { files, wires, relayed } = held({ relay: true, companion: false });
    files.moveItems("m-1", [FILE], undefined, { locked: true, lockPut: "AAAA" });
    expect(relayed).toEqual([]);
    expect(wires).toHaveLength(1);
  });

  it("a relayed files_result resolves the op once; a refusal by the relay is told as the answer", () => {
    const { files, told } = held({ relay: true });
    files.putFile("u-1", 1, 1, "AAAA", { ...first, total: 4 });
    files.resultFrame({ type: "files_result", opId: "u-1", outcome: "done", id: FILE });
    files.resultFrame({ type: "files_result", opId: "u-1", outcome: "done", id: FILE });
    files.moveItems("m-1", [FILE], undefined, { locked: true, lockPut: "AAAA" });
    files.relayRefused("m-1", "locked");
    files.relayRefused("m-1", "locked");
    expect(told).toEqual([
      { kind: "files_result", opId: "u-1", outcome: "done", id: FILE },
      { kind: "files_result", opId: "m-1", outcome: "refused", code: "locked" },
    ]);
  });
});

describe("the session's relay", () => {
  it("takes only a files_result back from the key page, and one for an op nobody asked is dropped", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => 0, newId: () => "msg-1", companion: true });
    const events = (wire: string) => chat.relayed(wire).events;
    const result = encodeServerFrame({ type: "files_result", opId: "nobody", outcome: "done" }, FILES_MINOR) as string;
    expect(events(result)).toEqual([]);
    expect(events(encodeServerFrame({ type: "pong" }, FILES_MINOR) as string)).toEqual([]);
    expect(events("{")).toEqual([]);
    expect(chat.takesLockedWrites).toBe(false);
    chat.attachLockedRelay(() => undefined);
    chat.attachLockedRelay(undefined);
  });
});
