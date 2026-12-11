// The client's side of the Drive (capability `drive_folders`): the ops it sends and only where they are spoken, the folder events, the
// answer's id and name, and the Drive's view kept with the preferences.
import { describe, expect, it } from "vitest";
import { encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { FILES_MINOR } from "./files.ts";
import { HeldFiles } from "./files-held.ts";
import { PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { mergePrefs, prefsShown } from "./prefs.ts";
import { ChatSession } from "./session.ts";

const FOLDER = "dAAAAAAAAAAAAAAAAAAAAA";
const FOLDER2 = "dBBBBBBBBBBBBBBBBBBBBB";
const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const AT = Date.UTC(2026, 10, 10, 12, 0, 0);

function held(caps: { folders?: boolean; upload?: boolean; companion?: boolean } = { folders: true, upload: true }) {
  const wires: Record<string, unknown>[] = [];
  const told: unknown[] = [];
  const files = new HeldFiles({
    open: () => true,
    minor: () => FILES_MINOR,
    companion: () => caps.companion === true,
    folders: () => false,
    driveFolders: () => caps.folders === true,
    driveUpload: () => caps.upload === true,
    send: (wire) => wires.push(JSON.parse(wire)),
    tell: (event) => told.push(event),
  });
  return { files, wires, told };
}

describe("the held side of the Drive", () => {
  it("sends each folder op as its frame and tells the answer with the id and name made", () => {
    const { files, wires, told } = held();
    files.makeFolder("m-1", "Taxes", FOLDER);
    files.moveItems("v-1", [FILE, FOLDER2], FOLDER);
    files.moveItems("v-2", [FILE]);
    files.renameItem("r-1", FILE, "New.pdf");
    files.deleteItems("x-1", [FOLDER2]);
    expect(wires).toMatchObject([
      { type: "folder_make", opId: "m-1", name: "Taxes", parent: FOLDER },
      { type: "items_move", opId: "v-1", items: [FILE, FOLDER2], to: FOLDER },
      { type: "items_move", opId: "v-2", items: [FILE] },
      { type: "item_rename", opId: "r-1", id: FILE, name: "New.pdf" },
      { type: "items_delete", opId: "x-1", items: [FOLDER2] },
    ]);
    expect(wires[2]).not.toHaveProperty("to");
    files.resultFrame({ type: "files_result", opId: "m-1", outcome: "done", id: FOLDER2, name: "Taxes (2)" });
    files.resultFrame({ type: "files_result", opId: "v-1", outcome: "refused", code: "invalid" });
    files.resultFrame({ type: "files_result", opId: "nobody", outcome: "done" });
    expect(told).toEqual([
      { kind: "files_result", opId: "m-1", outcome: "done", id: FOLDER2, name: "Taxes (2)" },
      { kind: "files_result", opId: "v-1", outcome: "refused", code: "invalid" },
    ]);
  });

  it("tells unsupported, and sends nothing, where the capability is not spoken", () => {
    const { files, wires, told } = held({});
    files.makeFolder("m-1", "Taxes");
    files.putFile("p-1", 1, 1, "aGk", { total: 2, sha256: "A".repeat(43), name: "hi.txt" });
    files.list("l-1", undefined, "root");
    expect(wires).toEqual([]);
    expect(told).toEqual([
      { kind: "files_result", opId: "m-1", outcome: "unsupported" },
      { kind: "files_result", opId: "p-1", outcome: "unsupported" },
      { kind: "files_page", requestId: "l-1", outcome: "unsupported" },
    ]);
    expect(files.takesDriveFolders).toBe(false);
    expect(files.takesDriveUpload).toBe(false);
    expect(held().files.takesDriveFolders).toBe(true);
    expect(held({ folders: true }).files.takesDriveUpload).toBe(false);
  });

  it("sends an upload in parts that name the file only in the first, and a delete never from a companion", () => {
    const { files, wires, told } = held({ folders: true, upload: true, companion: true });
    files.putFile("p-1", 1, 2, "aGk", { total: 70000, sha256: "A".repeat(43), name: "big.bin", folder: FOLDER, kind: "file" });
    files.putFile("p-1", 2, 2, "aGk");
    expect(wires.map((w) => [w.type, w.part, w.name])).toEqual([
      ["file_put", 1, "big.bin"],
      ["file_put", 2, undefined],
    ]);
    files.deleteItems("x-1", [FOLDER]);
    files.renameItem("r-1", FOLDER, "Renamed");
    expect(wires).toHaveLength(3);
    expect(told).toEqual([{ kind: "files_result", opId: "x-1", outcome: "refused", code: "device_required" }]);
  });

  it("names a folder in a list, and passes the page's folders and the folder frames through", () => {
    const { files, wires, told } = held();
    files.list("l-1", undefined, "root");
    expect(wires[0]).toMatchObject({ type: "files_list", folder: "root" });
    files.pageFrame({ type: "files_page", requestId: "l-1", files: [], folders: [{ id: FOLDER, name: "Trips" }] });
    files.folderFrame({ type: "folder", id: FOLDER, name: "Trips", at: "2026-11-10T12:00:00.000Z", changed: "2026-11-10T12:00:00.000Z", count: 1 });
    files.folderGoneFrame({ type: "folder_gone", id: FOLDER });
    expect(told).toEqual([
      { kind: "files_page", requestId: "l-1", outcome: "answered", files: [], folders: [{ id: FOLDER, name: "Trips" }] },
      { kind: "folder", folder: expect.objectContaining({ id: FOLDER, count: 1 }) },
      { kind: "folder_gone", id: FOLDER },
    ]);
  });

  it("keeps the folder nodes of a page the codec refused for one bad file", () => {
    const { files, told } = held();
    files.list("l-1");
    files.unreadable(
      JSON.stringify({ v: 1, type: "files_page", requestId: "l-1", files: [{ bad: true }], folders: [{ id: FOLDER, name: "Trips" }, { id: "nope" }] }),
    );
    expect(told).toEqual([{ kind: "files_page", requestId: "l-1", outcome: "answered", files: [], folders: [{ id: FOLDER, name: "Trips" }] }]);
  });
});

describe("the session's Drive", () => {
  function opened(caps: string[]) {
    const speech = { minor: PROTOCOL_MINOR, caps: new Set(caps) };
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    const feed = (...frames: ServerFrame[]) => {
      const steps = frames.map((frame) => chat.received(encodeServerFrame(frame, speech)));
      return { frames: steps.flatMap((s) => s.frames), events: steps.flatMap((s) => s.events) };
    };
    feed(
      { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 0, serverMinor: PROTOCOL_MINOR, caps } as ServerFrame,
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    return { chat, feed };
  }

  it("tells the folder frames and the result's id and name as events, and takes the ops only with the capability", () => {
    const { chat, feed } = opened(["drive_folders"]);
    expect(chat.takesDriveFolders).toBe(true);
    expect(chat.takesDriveUpload).toBe(true);
    const step = chat.makeFolder("m-1", "Taxes");
    expect(JSON.parse(step.frames[0] ?? "{}")).toMatchObject({ type: "folder_make", opId: "m-1", name: "Taxes" });
    const heard = feed(
      { type: "files_result", opId: "m-1", outcome: "done", id: FOLDER, name: "Taxes" },
      { type: "folder", id: FOLDER, name: "Taxes", at: "2026-11-10T12:00:00.000Z", changed: "2026-11-10T12:00:00.000Z", count: 0 },
      { type: "folder_gone", id: FOLDER },
    );
    expect(heard.events.map((e) => e.kind)).toEqual(["files_result", "folder", "folder_gone"]);
    expect(heard.events[0]).toMatchObject({ opId: "m-1", id: FOLDER, name: "Taxes" });
    const bare = opened([]);
    expect(bare.chat.takesDriveFolders).toBe(false);
    expect(bare.chat.makeFolder("m-1", "Taxes")).toMatchObject({ frames: [], events: [{ kind: "files_result", opId: "m-1", outcome: "unsupported" }] });
  });

  it("sends the Drive's view in a prefs_set only to a connection that speaks drive_folders", () => {
    const withCap = opened(["drive_folders"]).chat.setPrefs({ driveView: "list" });
    expect(withCap.frames.map((w) => JSON.parse(w))).toMatchObject([{ type: "prefs_set", driveView: "list" }]);
    expect(opened([]).chat.setPrefs({ driveView: "list" }).frames).toEqual([]);
  });

  it("tells the view when the record changes", () => {
    const { feed } = opened(["drive_folders"]);
    const heard = feed({ type: "prefs", driveView: "list", at: AT } as ServerFrame);
    expect(heard.events).toMatchObject([{ kind: "prefs", prefs: { driveView: "list" } }]);
  });
});

describe("the Drive's view as a preference", () => {
  it("merges, and is shown only when the record holds it", () => {
    expect(mergePrefs({ driveView: "grid" }, { driveView: "list" })).toEqual({ driveView: "list" });
    expect(mergePrefs({ driveView: "list" }, { mepediaGraph: "facts" })).toEqual({ mepediaGraph: "facts", driveView: "list" });
    expect(prefsShown({ driveView: "list" }, { driveView: "grid" })).toBe(false);
    expect(prefsShown({ driveView: "list" }, undefined)).toBe(false);
    expect(prefsShown({ driveView: "list" }, { driveView: "list" })).toBe(true);
  });

  it("is refused from a connection that did not say drive_folders, and a server lowers it away", () => {
    const wire = JSON.stringify({ v: 1, type: "prefs_set", driveView: "list" });
    const speech = (caps: string[]) => ({ role: "client", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;
    expect(receiveClientFrame("open", wire, speech([]))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire, speech(["drive_folders"]))).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", JSON.stringify({ v: 1, type: "prefs_set", driveView: "tiles" }), speech(["drive_folders"]))).toMatchObject({ ok: false });
    expect(JSON.parse(encodeServerFrame({ type: "prefs", driveView: "list", mepediaGraph: "facts", at: 5 } as ServerFrame, PROTOCOL_MINOR))).toEqual({
      v: 1,
      type: "prefs",
      mepediaGraph: "facts",
      at: 5,
    });
    expect(
      JSON.parse(encodeServerFrame({ type: "prefs", driveView: "list", at: 5 } as ServerFrame, { minor: PROTOCOL_MINOR, caps: new Set(["drive_folders"]) })),
    ).toMatchObject({
      driveView: "list",
    });
  });
});
