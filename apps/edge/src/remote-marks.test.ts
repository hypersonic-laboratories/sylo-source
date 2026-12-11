// The person's marks on Remote's sessions as the edge keeps them (client protocol, rules 1079 and 1080): each member present replaces the one kept and each left out stays,
// the last change wins, the set is bounded to the newest 1000 with a deleted session's mark the last to go, it is sealed in one value of the object's storage, a Sylo
// without keys holds what it is sent until a session brings them, and no log holds a name, a key or a computer.
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { MAX_FRAME_BYTES, type RemoteMarkFrame, type RemoteMarksFrame, remoteMarkBytes } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { LogEvent } from "./log.ts";
import { bounded, type KeptMark, marked, REMOTE_MARKS_KEY, RemoteMarks } from "./remote-marks.ts";
import { CountingSealer } from "./test-sealer.ts";

const HOST = "mac-a";
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const OTHER = "0a1b2c3d-0000-4000-8000-000000000002";
// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";

const mark = (change: Partial<RemoteMarkFrame> & { readonly key: string }): RemoteMarkFrame => ({ type: "remote_mark", hostId: HOST, ...change });

function rig(options: { readonly sealed?: boolean; readonly unlocked?: boolean } = {}) {
  const kv = new Map<string, unknown>();
  const sealer = options.sealed === false ? undefined : new CountingSealer();
  if (options.unlocked === false) {
    sealer?.lock();
  }
  const clock = { now: 1_000 };
  const told: RemoteMarksFrame[] = [];
  const logged: [LogEvent, unknown][] = [];
  const asked = { rekeys: 0 };
  const make = () =>
    new RemoteMarks({
      kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      sealer,
      now: () => clock.now,
      broadcast: (frame) => void told.push(frame),
      rekey: () => {
        asked.rekeys += 1;
      },
      failed: (error) => {
        throw error;
      },
      log: (event, fields) => void logged.push([event, fields]),
    });
  return { marks: make(), make, kv, sealer, clock, told, logged, rekeys: () => asked.rekeys };
}

const last = (told: readonly RemoteMarksFrame[]): readonly KeptMark[] => told.at(-1)?.marks ?? [];

describe("a change to a session's mark", () => {
  it("sets a name, an archive and a delete, each with the time the server took it", () => {
    const first = marked(undefined, mark({ key: SESSION, name: "Billing fix", archived: true }), 5);
    expect(first).toEqual({ hostId: HOST, key: SESSION, name: "Billing fix", archived: 5, at: 5 });
    expect(marked(first, mark({ key: SESSION, deleted: true }), 9)).toEqual({
      hostId: HOST,
      key: SESSION,
      name: "Billing fix",
      archived: 5,
      deleted: 9,
      at: 9,
    });
  });

  it("changes only the members it holds: a name stays when an archive is taken back, and null takes the name away", () => {
    const kept = marked(undefined, mark({ key: SESSION, name: "Billing fix", archived: true }), 5);
    expect(marked(kept, mark({ key: SESSION, archived: false }), 6)).toEqual({ hostId: HOST, key: SESSION, name: "Billing fix", at: 6 });
    expect(marked(kept, mark({ key: SESSION, name: null }), 6)).toEqual({ hostId: HOST, key: SESSION, archived: 5, at: 6 });
    expect(marked(kept, mark({ key: SESSION, name: "Other" }), 6)).toMatchObject({ name: "Other", archived: 5 });
  });

  it("keeps the time an archive was first set when it is set again, and never takes a delete back", () => {
    const archived = marked(undefined, mark({ key: SESSION, archived: true }), 5);
    expect(marked(archived, mark({ key: SESSION, archived: true }), 9).archived).toBe(5);
    const deleted = marked(archived, mark({ key: SESSION, deleted: true }), 7);
    const after = marked(deleted, mark({ key: SESSION, archived: false, name: "x" }), 8);
    expect(after.deleted).toBe(7);
  });

  it("never lets a session's time go back, whatever the clock says", () => {
    const kept = marked(undefined, mark({ key: SESSION, archived: true }), 50);
    expect(marked(kept, mark({ key: SESSION, name: "x" }), 10).at).toBe(51);
  });
});

describe("the set is bounded", () => {
  const many = (count: number, deleted: (index: number) => boolean): KeptMark[] =>
    Array.from({ length: count }, (_, index) => ({
      hostId: HOST,
      key: `r${index.toString(16).padStart(16, "0")}`,
      ...(deleted(index) ? { deleted: index } : {}),
      at: index,
    }));

  it("drops the oldest change first past 1000", () => {
    const cut = bounded(many(1003, () => false));
    expect(cut).toHaveLength(1000);
    expect(cut[0]?.at).toBe(3);
  });

  it("drops a deleted session's mark only after every other, however old it is", () => {
    const cut = bounded(many(1010, (index) => index < 5));
    expect(cut).toHaveLength(1000);
    expect(cut.filter((each) => each.deleted !== undefined)).toHaveLength(5);
    expect(cut.some((each) => each.at >= 5 && each.at < 15)).toBe(false);
    expect(cut.some((each) => each.at === 15)).toBe(true);
  });

  it("goes on dropping deleted ones, oldest first, once nothing else is left", () => {
    const cut = bounded(many(1002, () => true));
    expect(cut).toHaveLength(1000);
    expect(cut[0]?.at).toBe(2);
  });

  it("never drops the mark just changed, even when it is the only one that is not deleted: a deleted one makes the room", () => {
    const all = many(1001, () => true);
    const newest: KeptMark = { hostId: HOST, key: SESSION, name: "Just now", at: 5_000 };
    const cut = bounded([...all, newest], newest);
    expect(cut).toHaveLength(1000);
    expect(cut).toContain(newest);
    expect(cut.filter((each) => each.deleted !== undefined)).toHaveLength(999);
    expect(cut.some((each) => each.at === 0 || each.at === 1)).toBe(false);
  });

  it("tells a change as kept only when it is in the set that was told", () => {
    const { marks, kv, told } = rig({ sealed: false });
    kv.set(REMOTE_MARKS_KEY, JSON.stringify({ type: "remote_marks", marks: many(1000, () => true).map((each) => ({ ...each, deleted: each.at + 1 })) }));
    expect(marks.set(mark({ key: SESSION, name: "Newest" }))).toBe("kept");
    expect(last(told)).toHaveLength(1000);
    expect(last(told).some((each) => each.key === SESSION && each.name === "Newest")).toBe(true);
  });

  // the set goes in one frame (rule 1080): the largest legal one must be a legal frame
  const worst = (index: number): KeptMark => ({
    hostId: "h".repeat(64),
    key: `${index.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`,
    name: "\u{1F600}".repeat(80),
    archived: Number.MAX_SAFE_INTEGER,
    deleted: Number.MAX_SAFE_INTEGER,
    at: index + 1,
  });

  it("cuts a set of marks at their longest to a size that fits a frame", () => {
    const cut = bounded(Array.from({ length: 1000 }, (_, index) => worst(index)));
    expect(cut.length).toBeGreaterThan(200);
    expect(cut.length).toBeLessThan(1000);
    const wire = encodeServerFrame({ type: "remote_marks", marks: cut }, { minor: CAPS_MINOR, caps: new Set(["remote_marks"]) });
    expect(new TextEncoder().encode(wire).byteLength).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(cut.reduce((total, each) => total + remoteMarkBytes(each), 0)).toBeLessThanOrEqual(120_000);
  });

  it("keeps a thousand ordinary marks, and tells them in one frame", () => {
    const ordinary = Array.from({ length: 1000 }, (_, index) => ({
      hostId: "mac-studio-a1b2c3",
      key: worst(index).key,
      name: "Fix the billing export".padEnd(39, "x"),
      archived: 1_794_013_200_000,
      at: 1_794_013_200_000 + index,
    }));
    const cut = bounded(ordinary);
    expect(cut.length).toBeGreaterThanOrEqual(700);
    const wire = encodeServerFrame({ type: "remote_marks", marks: cut }, { minor: CAPS_MINOR, caps: new Set(["remote_marks"]) });
    expect(new TextEncoder().encode(wire).byteLength).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  });
});

describe("the set kept by the person's Sylo", () => {
  it("tells the whole set after each change, the changed session last, and a sync gets the same", () => {
    const { marks, told, clock } = rig();
    expect(marks.syncFrame()).toEqual({ type: "remote_marks", marks: [] });
    expect(marks.set(mark({ key: SESSION, name: "Billing fix" }))).toBe("kept");
    clock.now = 2_000;
    marks.set(mark({ key: RUN, archived: true }));
    clock.now = 3_000;
    marks.set(mark({ key: SESSION, deleted: true }));
    expect(told).toHaveLength(3);
    expect(last(told)).toEqual([
      { hostId: HOST, key: RUN, archived: 2_000, at: 2_000 },
      { hostId: HOST, key: SESSION, name: "Billing fix", deleted: 3_000, at: 3_000 },
    ]);
    expect(marks.syncFrame()).toEqual({ type: "remote_marks", marks: last(told) });
  });

  it("tells a change that changed nothing too, so the device that sent it hears back", () => {
    const { marks, told } = rig();
    marks.set(mark({ key: SESSION, archived: true }));
    marks.set(mark({ key: SESSION, archived: true }));
    expect(told).toHaveLength(2);
    expect(told[1]?.marks.map((each) => each.archived)).toEqual(told[0]?.marks.map((each) => each.archived));
  });

  it("keeps a session of one computer apart from the same key on another", () => {
    const { marks, told } = rig();
    marks.set(mark({ key: SESSION, name: "Here" }));
    marks.set({ ...mark({ key: SESSION, name: "There" }), hostId: "mac-b" });
    expect(last(told).map((each) => [each.hostId, each.name])).toEqual([
      [HOST, "Here"],
      ["mac-b", "There"],
    ]);
  });

  it("survives a restart: a new instance over the same storage reads the same set", () => {
    const { marks, make } = rig();
    marks.set(mark({ key: SESSION, name: "Billing fix", archived: true }));
    expect(make().syncFrame()).toEqual(marks.syncFrame());
  });

  it("keeps the set sealed, in one value of the object's storage", () => {
    const { marks, kv } = rig();
    marks.set(mark({ key: SESSION, name: "Billing fix" }));
    expect([...kv.keys()]).toEqual([REMOTE_MARKS_KEY]);
    expect(kv.get(REMOTE_MARKS_KEY)).toBeInstanceOf(Uint8Array);
  });

  it("keeps the set in the clear only for a Sylo with no keys to seal with", () => {
    const { marks, kv, told } = rig({ sealed: false });
    marks.set(mark({ key: SESSION, name: "Billing fix" }));
    expect(typeof kv.get(REMOTE_MARKS_KEY)).toBe("string");
    expect(last(told)).toHaveLength(1);
  });

  it("holds what it is sent while it has no keys, asks for a session, and keeps it in order once keys come", () => {
    const { marks, sealer, told, rekeys, kv } = rig({ unlocked: false });
    expect(marks.set(mark({ key: SESSION, name: "First" }))).toBe("held");
    expect(marks.set(mark({ key: SESSION, name: "Second", archived: true }))).toBe("held");
    expect(marks.set(mark({ key: RUN, deleted: true }))).toBe("held");
    expect(rekeys()).toBe(3);
    expect(told).toEqual([]);
    expect(kv.size).toBe(0);
    expect(marks.syncFrame()).toEqual({ type: "remote_marks", marks: [] });
    sealer?.unlock();
    marks.unlocked();
    expect(last(told).map((each) => [each.key, each.name, each.archived !== undefined, each.deleted !== undefined])).toEqual([
      [SESSION, "Second", true, false],
      [RUN, undefined, false, true],
    ]);
  });

  it("holds at most 32 changes for keys, the oldest dropped", () => {
    const { marks, sealer, told } = rig({ unlocked: false });
    for (let index = 0; index < 40; index += 1) {
      marks.set(mark({ key: `r${index.toString(16).padStart(16, "0")}`, archived: true }));
    }
    sealer?.unlock();
    marks.unlocked();
    expect(last(told)).toHaveLength(32);
    expect(last(told)[0]?.key).toBe(`r${(8).toString(16).padStart(16, "0")}`);
  });

  it("forgets what it held when the keys go for good", () => {
    const { marks, sealer, told } = rig({ unlocked: false });
    marks.set(mark({ key: SESSION, name: "Gone" }));
    marks.forget();
    sealer?.unlock();
    marks.unlocked();
    expect(told).toEqual([]);
    expect(marks.syncFrame()).toEqual({ type: "remote_marks", marks: [] });
  });

  it("does not build on a set it cannot open: a change waits, and the set is not written over", () => {
    const { marks, sealer, told, kv } = rig();
    marks.set(mark({ key: SESSION, name: "Kept" }));
    const before = kv.get(REMOTE_MARKS_KEY);
    sealer?.lock();
    expect(marks.set(mark({ key: RUN, archived: true }))).toBe("held");
    expect(kv.get(REMOTE_MARKS_KEY)).toBe(before);
    sealer?.unlock();
    marks.unlocked();
    expect(last(told).map((each) => each.key)).toEqual([SESSION, RUN]);
  });

  it("refuses a change to a set that is kept and will not open, leaves it as it is and says so without a word of it", () => {
    const { marks, kv, logged, told, rekeys } = rig();
    marks.set(mark({ key: SESSION, name: "Kept" }));
    kv.set(REMOTE_MARKS_KEY, "not a sealed value");
    const before = kv.get(REMOTE_MARKS_KEY);
    told.length = 0;
    expect(marks.set(mark({ key: RUN, archived: true }))).toBe("refused");
    expect(kv.get(REMOTE_MARKS_KEY)).toBe(before);
    expect(told).toEqual([]);
    expect(rekeys()).toBe(0);
    expect(marks.syncFrame()).toBeUndefined();
    expect(marks.lookup().deleted(HOST, SESSION)).toBe(false);
    expect(logged.some(([event]) => event === "marks.unreadable")).toBe(true);
    expect(logged.some(([event, fields]) => event === "marks.set" && JSON.stringify(fields).includes("refused"))).toBe(true);
    expect(JSON.stringify(logged)).not.toContain("Kept");
  });

  it("starts again from a value that is no set, and says so without a word of it", () => {
    const { marks, kv, logged, told } = rig({ sealed: false });
    kv.set(REMOTE_MARKS_KEY, JSON.stringify({ type: "remote_marks", marks: [{ hostId: HOST, key: "ct-bad name", at: 1 }] }));
    expect(marks.syncFrame()).toEqual({ type: "remote_marks", marks: [] });
    marks.set(mark({ key: SESSION, archived: true }));
    expect(last(told)).toHaveLength(1);
    expect(logged.some(([event]) => event === "marks.unread")).toBe(true);
    expect(JSON.stringify(logged)).not.toContain("ct-bad");
  });

  it("is one person's: another's storage has none of it", () => {
    const one = rig();
    const another = rig();
    one.marks.set(mark({ key: SESSION, name: "Mine" }));
    expect(another.marks.syncFrame()).toEqual({ type: "remote_marks", marks: [] });
    expect(another.marks.lookup().deleted(HOST, SESSION)).toBe(false);
    expect(another.marks.lookup().nameOf(HOST, SESSION)).toBeUndefined();
  });

  it("logs counts and outcomes only: no name, key or computer", () => {
    const { marks, logged, sealer } = rig();
    marks.set(mark({ key: SESSION, name: "ct-77aa secret title", archived: true }));
    sealer?.lock();
    marks.set(mark({ key: OTHER, deleted: true }));
    const text = JSON.stringify(logged);
    expect(text).not.toContain("ct-77aa");
    expect(text).not.toContain(SESSION);
    expect(text).not.toContain(OTHER);
    expect(text).not.toContain(HOST);
    expect(logged).toEqual([
      ["marks.set", { outcome: "kept", members: 2 }],
      ["marks.set", { outcome: "held", members: 1 }],
    ]);
  });
});

describe("the set past 1000 sessions", () => {
  it("keeps the newest 1000 and every deleted one before any other is kept for room", () => {
    const { marks, told, clock } = rig({ sealed: false });
    const key = (index: number) => `r${index.toString(16).padStart(16, "0")}`;
    marks.set(mark({ key: key(0), deleted: true }));
    marks.set(mark({ key: key(1), deleted: true }));
    for (let index = 2; index < 1003; index += 1) {
      clock.now += 1;
      marks.set(mark({ key: key(index), name: `n${index}` }));
    }
    const set = last(told);
    expect(set).toHaveLength(1000);
    expect(set.filter((each) => each.deleted !== undefined).map((each) => each.key)).toEqual([key(0), key(1)]);
    // 1001 are past the room of the 998 others; the three oldest of them (2, 3 and 4) went
    expect(set.some((each) => each.key === key(2) || each.key === key(4))).toBe(false);
    expect(set.some((each) => each.key === key(5))).toBe(true);
    expect(set.at(-1)?.key).toBe(key(1002));
    expect(marks.syncFrame()?.marks).toEqual(set);
  });

  it("forgets a deleted session at last, the oldest first, only when nothing else is left to forget", () => {
    const { marks, told, clock } = rig({ sealed: false });
    const key = (index: number) => `r${index.toString(16).padStart(16, "0")}`;
    for (let index = 0; index < 1002; index += 1) {
      clock.now += 1;
      marks.set(mark({ key: key(index), deleted: true }));
    }
    const set = last(told);
    expect(set).toHaveLength(1000);
    expect(set[0]?.key).toBe(key(2));
  });
});

describe("the loop's view of the set", () => {
  it("knows a deleted session and a name, and nothing of one that has neither", () => {
    const { marks } = rig();
    marks.set(mark({ key: SESSION, name: "Billing fix", archived: true }));
    marks.set(mark({ key: RUN, deleted: true }));
    const view = marks.lookup();
    expect(view.deleted(HOST, RUN)).toBe(true);
    expect(view.deleted(HOST, SESSION)).toBe(false);
    expect(view.nameOf(HOST, SESSION)).toBe("Billing fix");
    expect(view.nameOf(HOST, RUN)).toBeUndefined();
    expect(view.deleted("mac-b", RUN)).toBe(false);
    expect(view.deleted(HOST, OTHER)).toBe(false);
  });

  it("knows nothing while the keys that open the set are not held", () => {
    const { marks, sealer } = rig();
    marks.set(mark({ key: RUN, deleted: true }));
    sealer?.lock();
    expect(marks.lookup().deleted(HOST, RUN)).toBe(false);
  });
});

describe("what the person has read (capability remote_read)", () => {
  it("keeps a read time that only goes up, beside a name, and tells it", () => {
    const { marks, told, clock } = rig();
    marks.set(mark({ key: SESSION, name: "Billing fix" }));
    clock.now = 2_000;
    marks.set(mark({ key: SESSION, read: 500 }));
    marks.set(mark({ key: SESSION, read: 300 }));
    expect(last(told)).toEqual([expect.objectContaining({ key: SESSION, name: "Billing fix", read: 500 })]);
    marks.set(mark({ key: SESSION, read: 900 }));
    expect(last(told)[0]?.read).toBe(900);
  });

  it("is a mark on its own, and a connection that does not speak remote_read is told the set without it", () => {
    const { marks, told } = rig();
    marks.set(mark({ key: SESSION, read: 500 }));
    marks.set(mark({ key: OTHER, name: "B", read: 700 }));
    const speaks = { minor: CAPS_MINOR, caps: new Set(["remote_marks", "remote_read"]) };
    const not = { minor: CAPS_MINOR, caps: new Set(["remote_marks"]) };
    const frame = told.at(-1) as RemoteMarksFrame;
    expect(JSON.parse(encodeServerFrame(frame, speaks)).marks).toHaveLength(2);
    expect(JSON.parse(encodeServerFrame(frame, not)).marks).toEqual([expect.objectContaining({ key: OTHER, name: "B" })]);
    expect(JSON.parse(encodeServerFrame(frame, not)).marks[0]).not.toHaveProperty("read");
  });
});

describe("bounding with read-only marks", () => {
  it("drops marks that hold only read before a named or archived one, even a newer one", () => {
    const named = (n: number): KeptMark => ({ hostId: HOST, key: `n${n}`, name: "x", at: n });
    const readOnly = (n: number): KeptMark => ({ hostId: HOST, key: `r${n}`, read: 1, at: 100_000 + n });
    const marks: KeptMark[] = [...Array.from({ length: 1000 }, (_, i) => named(i + 1)), readOnly(1)];
    const kept = bounded(marks);
    expect(kept).toHaveLength(1000);
    expect(kept.some((m) => m.key === "r1")).toBe(false);
    expect(kept.some((m) => m.key === "n1")).toBe(true);
  });
});
