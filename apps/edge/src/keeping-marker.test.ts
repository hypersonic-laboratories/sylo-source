// The setting's marker (client protocol, rules 176 and 177), in workerd on a dev user's own Durable Object: `keeping` carries the marker
// `notes` carries, a set names the one it was drawn under, and one under another is refused before the setting is read. The sealed
// Sylo's side, where a lost storage reads the setting back and the marker is what keeps an old set from landing on it, is in
// keeping-sealed.test.ts. What a connection of the minor before is sent and takes is here too: exactly what it did.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type ClientFrame, KEEPING_MINOR, type KeepingFrame, type KeepingSetFrame, type ServerFrame, TURN_NAMES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEEPING_SETS_A_MINUTE } from "./keeping.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const TEST_MS = 40_000;
const OLDER = TURN_NAMES_MINOR - 1;
const OFF = { remember: false, say: true, leaveOut: ["health"] };

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

function keepingOf(frames: readonly ServerFrame[]): KeepingFrame[] {
  return frames.flatMap((frame) => (frame.type === "keeping" ? [frame] : []));
}

/** The answer to the set `opId` among `frames`, never the last frame before the pong: a sync or another device's change may come between. */
function resultOf(frames: readonly ServerFrame[], opId: string): ServerFrame | undefined {
  return frames.find((frame) => frame.type === "keeping_result" && frame.opId === opId);
}

function set(device: Device, opId: string, keeping: typeof OFF, version: number, store?: string): Promise<ServerFrame[]> {
  const frame: KeepingSetFrame = { type: "keeping_set", opId, keeping: { ...keeping, leaveOut: [...keeping.leaveOut] }, version };
  return ask(device, store === undefined ? frame : { ...frame, store });
}

/** A device on a connection of `minor`, with the markers its sync named: the setting's, and the notes'. */
async function open(
  userId: string,
  minor = TURN_NAMES_MINOR,
): Promise<{ readonly device: Device; readonly store: string | undefined; readonly notes: string }> {
  const device = await connect(userId);
  const sync = await device.open(0, minor);
  const notes = sync.find((frame) => frame.type === "notes");
  return { device, store: keepingOf(sync)[0]?.store, notes: notes?.type === "notes" ? notes.store : "" };
}

describe("the setting's marker", () => {
  it("is the notes' own, in the sync's keeping and in every keeping told, and no connection of the minor before reads one", async () => {
    const userId = "keeping marker told";
    const { device, store, notes } = await open(userId);
    expect(store).toEqual(expect.stringMatching(/^[A-Za-z0-9_-]{22}$/));
    expect(store).toBe(notes);
    const older = await open(userId, OLDER);
    expect(older.store).toBeUndefined();
    expect(older.notes).toBe(notes);
    const answered = await set(device, "op-1", OFF, 0, store);
    expect(answered).toEqual([
      { type: "keeping", version: 1, ...OFF, at: expect.any(Number), store },
      { type: "keeping_result", opId: "op-1", outcome: "done" },
    ]);
    // the older connection is told the same change, in the frame it always read
    expect(await older.device.drain()).toEqual([{ type: "keeping", version: 1, ...OFF, at: expect.any(Number) }]);
    expect((await open(userId)).store).toBe(store);
  });

  it("refuses a set under another marker as stale, before the setting is read: nothing changes and no one is told", async () => {
    const userId = "keeping marker stale";
    const { device, store } = await open(userId);
    const other = await open(userId);
    expect(resultOf(await set(device, "op-1", OFF, 0, store), "op-1")).toMatchObject({ outcome: "done" });
    await other.device.drain();
    // from the version kept, and all but the marker as your Sylo would take it
    const stale = await set(device, "op-2", { ...OFF, remember: true }, 1, "another-store");
    expect(stale).toEqual([{ type: "keeping_result", opId: "op-2", outcome: "refused", code: "stale" }]);
    expect(await other.device.drain()).toEqual([]);
    // also when it asks for exactly the setting kept, which under this storage's marker is done whatever version it names
    expect(await set(device, "op-3", OFF, 0, "another-store")).toEqual([{ type: "keeping_result", opId: "op-3", outcome: "refused", code: "stale" }]);
    expect(resultOf(await set(device, "op-4", OFF, 0, store), "op-4")).toMatchObject({ outcome: "done" });
    expect(keepingOf((await open(userId)).device.arrivals.map(({ frame }) => frame))[0]).toMatchObject({ version: 1, remember: false });
  });

  it("shows the setting as it is after changed, under the marker, and never after stale", async () => {
    const userId = "keeping marker changed";
    const { device, store } = await open(userId);
    await set(device, "op-1", OFF, 0, store);
    const changed = await set(device, "op-2", { ...OFF, say: false }, 0, store);
    expect(changed).toEqual([
      { type: "keeping", version: 1, ...OFF, at: expect.any(Number), store },
      { type: "keeping_result", opId: "op-2", outcome: "refused", code: "changed" },
    ]);
  });

  it("takes no set without its marker on a connection of this minor, and none with one on a connection of the minor before", async () => {
    const userId = "keeping marker members";
    const { device, store } = await open(userId);
    const refused = { type: "error", code: "invalid_frame", version: SERVER_VERSION };
    expect(await set(device, "op-1", OFF, 0)).toEqual([refused]);
    const older = await open(userId, OLDER);
    expect(await set(older.device, "op-2", OFF, 0, store)).toEqual([refused]);
    // neither changed anything, and the older connection's own set is taken as it always was, by its version alone
    expect(keepingOf(await (await connect(userId)).open(0, KEEPING_MINOR))[0]).toMatchObject({ version: 0 });
    expect(resultOf(await set(older.device, "op-3", OFF, 0), "op-3")).toMatchObject({ outcome: "done" });
    expect(await device.drain()).toEqual([{ type: "keeping", version: 1, ...OFF, at: expect.any(Number), store }]);
  });

  it("names a new marker after a fresh start, and refuses a set kept from before it", async () => {
    const userId = "keeping-marker-reset";
    const { device, store } = await open(userId);
    expect(resultOf(await set(device, "op-1", OFF, 0, store), "op-1")).toMatchObject({ outcome: "done" });
    expect(await runInDurableObject(syloStub(env, userId), (instance) => instance.clearForDev(userId))).toBe("cleared");
    await runInDurableObject(syloStub(env, userId), (instance) => instance.restartForDev(userId)).catch(() => undefined);
    const again = await open(userId);
    expect(again.store).toEqual(expect.any(String));
    expect(again.store).not.toBe(store);
    // version 0 names the setting never set here, not the one the old storage held at 0: the old marker says which was meant
    expect(await set(again.device, "op-2", OFF, 0, store)).toEqual([{ type: "keeping_result", opId: "op-2", outcome: "refused", code: "stale" }]);
    expect(resultOf(await set(again.device, "op-3", OFF, 0, again.store), "op-3")).toMatchObject({ outcome: "done" });
  });

  // thirty sets, each told to the connection: slower than the default five seconds allows on a busy runner
  it("answers busy before stale, so the minute's limit says nothing of the marker", { timeout: TEST_MS }, async () => {
    const userId = "keeping marker busy";
    const { device, store } = await open(userId);
    for (let made = 0; made < KEEPING_SETS_A_MINUTE; made++) {
      expect(resultOf(await set(device, `op-${made}`, { ...OFF, remember: made % 2 === 1 }, made, store), `op-${made}`)).toMatchObject({ outcome: "done" });
    }
    expect(resultOf(await set(device, "op-late", OFF, 0, "another-store"), "op-late")).toMatchObject({ outcome: "refused", code: "busy" });
  });
});
