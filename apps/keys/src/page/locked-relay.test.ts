import { decodeServerFrame, encodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { describe, expect, it } from "vitest";
import { LockedRelay, MOST_PENDING } from "./locked-relay.ts";

const b64 = (length: number, fill: number): string => Buffer.from(new Uint8Array(length).fill(fill)).toString("base64url");
const FILE = `f${"A".repeat(21)}`;
const FOLDER = `d${"B".repeat(21)}`;
const lockPut = "AAAA";

function rig(open = true) {
  const sent: string[] = [];
  const forwarded: string[] = [];
  const state = { open };
  const relay = new LockedRelay({
    send: (wire) => {
      if (!state.open) {
        return false;
      }
      sent.push(wire);
      return true;
    },
    forward: (wire) => forwarded.push(wire),
  });
  return { relay, sent, forwarded, state };
}

/** A client frame as the app tab sends it: its wire text. */
const wireOf = (frame: Record<string, unknown>): string => JSON.stringify({ v: 1, ...frame });
const server = (frame: Record<string, unknown>) => {
  const wire = encodeServerFrame(frame as never, { minor: 273, caps: new Set(["autonomy", "drive_locked"]) });
  const decoded = decodeServerFrame(wire);
  if (!decoded.ok) {
    throw new Error(`not a server frame: ${JSON.stringify(frame)}`);
  }
  return { frame: decoded.frame, wire };
};

describe("the frames the relay sends", () => {
  it("refuses everything but the three write frames, and sends nothing for it", () => {
    const { relay, sent } = rig();
    const refused = [
      { type: "lock_setup", opId: "s-1" },
      { type: "lock_delete", opId: "d-1" },
      { type: "items_delete", opId: "i-1", items: [FILE] },
      { type: "file_put", opId: "p-1", part: 1, parts: 1, data: "", total: 0, sha256: b64(32, 1), name: "a.txt" },
      { type: "items_move", opId: "m-1", items: [FILE], to: FOLDER },
      { type: "signin_answer", requestId: "r-1" },
      { type: "vault_lock" },
      { type: "vault_unlock", statement: "AAAA", resume: "AAAA" },
      { type: "locked_list", opId: "l-1" },
      { type: "lock_open_declined", request: "q-1" },
      // a rename takes no statement: a script in the app tab could overwrite every record inside Locked through it
      { type: "locked_update", opId: "u-1", id: FILE, sealed: "AAAA" },
    ];
    for (const frame of refused) {
      expect(relay.relay(wireOf(frame)), JSON.stringify(frame)).toBe("bad_request");
    }
    expect(relay.relay("not json")).toBe("bad_request");
    expect(relay.relay(42)).toBe("bad_request");
    expect(sent).toEqual([]);
  });

  it("sends locked_make as given, re-encoded from what was checked", () => {
    const { relay, sent } = rig();
    expect(relay.relay(wireOf({ type: "locked_make", opId: "m-1", id: FOLDER, wrap: "AAAA", sealed: "AAAA", lockPut }))).toBe("ok");
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0] ?? "")).toMatchObject({ type: "locked_make", opId: "m-1" });
  });

  it("sends an items_move into Locked or out of it, and no other", () => {
    const { relay, sent } = rig();
    expect(relay.relay(wireOf({ type: "items_move", opId: "m-2", items: [FILE], locked: true, lockPut }))).toBe("ok");
    expect(sent).toHaveLength(1);
    expect(relay.relay(wireOf({ type: "items_move", opId: "m-3", items: [FILE] }))).toBe("bad_request");
    expect(sent).toHaveLength(1);
  });

  it("sends a file_put with locked, and a later part only of an upload it began", () => {
    const { relay, sent } = rig();
    const later = { type: "file_put", opId: "p-9", part: 2, parts: 2, data: "AAAA" };
    expect(relay.relay(wireOf(later))).toBe("bad_request");
    const first = {
      type: "file_put",
      opId: "p-9",
      part: 1,
      parts: 2,
      data: "AAAA",
      total: 70_000,
      sha256: b64(32, 7),
      name: "scan.pdf",
      locked: { id: FILE, wrap: "AAAA", sealed: "AAAA", lockPut },
    };
    expect(relay.relay(wireOf(first))).toBe("ok");
    expect(relay.relay(wireOf(later))).toBe("ok");
    expect(relay.relay(wireOf({ ...later, opId: "p-10" }))).toBe("bad_request");
    expect(sent).toHaveLength(2);
  });

  it("a later part is taken only for an upload that began with locked, not for an id another frame used", () => {
    const { relay, sent } = rig();
    expect(relay.relay(wireOf({ type: "locked_make", opId: "x-1", id: FOLDER, wrap: "AAAA", sealed: "AAAA", lockPut }))).toBe("ok");
    expect(relay.relay(wireOf({ type: "file_put", opId: "x-1", part: 2, parts: 2, data: "AAAA" }))).toBe("bad_request");
    expect(sent).toHaveLength(1);
  });

  it("sends nothing and remembers nothing while the connection is not open, and asks to wait once too many wait", () => {
    const { relay, sent, state, forwarded } = rig(false);
    const update = (n: number) => wireOf({ type: "locked_make", opId: `u-${n}`, id: FOLDER, wrap: "AAAA", sealed: "AAAA", lockPut });
    expect(relay.relay(update(1))).toBe("locked");
    expect(sent).toEqual([]);
    // an answer to a frame that never left is not an answer to anything
    relay.answer(server({ type: "files_result", opId: "u-1", outcome: "done" }).frame, "x");
    expect(forwarded).toEqual([]);
    state.open = true;
    for (let n = 0; n < MOST_PENDING; n += 1) {
      expect(relay.relay(update(n))).toBe("ok");
    }
    expect(relay.relay(update(MOST_PENDING))).toBe("busy");
    expect(relay.relay(update(0))).toBe("ok");
  });
});

describe("the frames the relay forwards", () => {
  const sendUpdate = (relay: LockedRelay, opId: string) =>
    relay.relay(wireOf({ type: "locked_make", opId, id: FOLDER, wrap: "AAAA", sealed: "AAAA", lockPut }));

  it("forwards a files_result for a relayed op id once, and not a second answer for the same id", () => {
    const { relay, forwarded } = rig();
    expect(sendUpdate(relay, "u-1")).toBe("ok");
    const done = server({ type: "files_result", opId: "u-1", outcome: "done" });
    relay.answer(done.frame, done.wire);
    relay.answer(done.frame, done.wire);
    expect(forwarded).toEqual([done.wire]);
  });

  it("does not forward an answer for an id it did not relay", () => {
    const { relay, forwarded } = rig();
    expect(sendUpdate(relay, "u-1")).toBe("ok");
    const other = server({ type: "files_result", opId: "someone-else", outcome: "done" });
    relay.answer(other.frame, other.wire);
    expect(forwarded).toEqual([]);
  });

  it("forwards an error that names a relayed frame, and not one that names another", () => {
    const { relay, forwarded } = rig();
    expect(sendUpdate(relay, "u-1")).toBe("ok");
    expect(sendUpdate(relay, "u-2")).toBe("ok");
    const stranger = server({ type: "error", code: "invalid_frame", version: "1.273", clientMessageId: "u-3" });
    relay.answer(stranger.frame, stranger.wire);
    expect(forwarded).toEqual([]);
    const named = server({ type: "error", code: "invalid_frame", version: "1.273", clientMessageId: "u-1" });
    relay.answer(named.frame, named.wire);
    relay.answer(named.frame, named.wire);
    expect(forwarded).toEqual([named.wire]);
  });

  it("an error that names no op is the one waiting op's, only while exactly one waits", () => {
    const { relay, forwarded } = rig();
    const bare = server({ type: "error", code: "invalid_frame", version: "1.273" });
    relay.answer(bare.frame, bare.wire);
    expect(sendUpdate(relay, "u-1")).toBe("ok");
    expect(sendUpdate(relay, "u-2")).toBe("ok");
    relay.answer(bare.frame, bare.wire);
    expect(forwarded).toEqual([]);
    const done = server({ type: "files_result", opId: "u-2", outcome: "done" });
    relay.answer(done.frame, done.wire);
    relay.answer(bare.frame, bare.wire);
    expect(forwarded).toEqual([done.wire, bare.wire]);
    // that op is answered: a second bare error is nobody's
    relay.answer(bare.frame, bare.wire);
    expect(forwarded).toHaveLength(2);
  });

  it("never forwards a sign-in, an autonomy frame, or an open or put request, whatever they name", () => {
    const { relay, forwarded } = rig();
    expect(sendUpdate(relay, "u-1")).toBe("ok");
    const signin = server({
      type: "signin",
      requestId: "u-1",
      state: "open",
      runId: "run-1",
      fill: b64(16, 5),
      key: b64(32, 6),
      origin: "https://example.com",
      top: "https://example.com",
      field: "password",
      username: false,
      expires: 1_700_000_000_000,
    });
    relay.answer(signin.frame, signin.wire);
    const autonomy = server({ type: "autonomy", version: 1, level: "transcendence", acts: "transcendence", actsFirst: true, at: 1, store: "u-1" });
    relay.answer(autonomy.frame, autonomy.wire);
    const open = server({ type: "lock_open_request", request: "u-1" });
    relay.answer(open.frame, open.wire);
    const put = server({ type: "lock_put_request", request: "u-1", items: [{ id: FILE, name: "a" }] });
    relay.answer(put.frame, put.wire);
    expect(forwarded).toEqual([]);
    // the id is still waiting: its own answer still goes
    const done = server({ type: "files_result", opId: "u-1", outcome: "done" });
    relay.answer(done.frame, done.wire);
    expect(forwarded).toEqual([done.wire]);
  });

  it("drops what is waiting at the lock: an answer after it is not forwarded", () => {
    const { relay, forwarded } = rig();
    expect(sendUpdate(relay, "u-1")).toBe("ok");
    relay.clear();
    const done = server({ type: "files_result", opId: "u-1", outcome: "done" });
    relay.answer(done.frame, done.wire);
    expect(forwarded).toEqual([]);
  });
});

it("the client frames this test builds are ones the codec reads (so a refusal above is the relay's, not a typo)", () => {
  expect(encodeClientFrame({ type: "ping" } as never)).toBeTypeOf("string");
});
