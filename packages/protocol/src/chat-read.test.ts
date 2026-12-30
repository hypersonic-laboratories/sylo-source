import { expect, test } from "vitest";
import { chatFreshAskSchema, chatSetAskSchema } from "./chat.ts";
import {
  chatAnyListRead,
  chatAnyRowSetRead,
  chatKeysRead,
  chatListRead,
  chatLogRead,
  chatNotesRead,
  chatPageRead,
  chatPassRead,
  chatRefusedRead,
  chatRemovalsRead,
  chatTakenRead,
  readChatAnyListFrame,
  readChatFrame,
  readChatListFrame,
  readGroupFrame,
} from "./chat-read.ts";

const now = {
  newest: { seq: 2, run: "cnVu" },
  log: { n: 3, id: "aWQ" },
  epoch: 1,
  state: null,
  gone: false,
  closed: false,
  removals: { n: 1, id: "aWQ" },
};
const row = {
  ...{ seq: 2, at: 5, run: "cnVu", id: "aWQ", from: "ZnJvbQ", card: { rotations: 0, n: 1 }, count: 1, epoch: 1, log: 2, size: 9, hash: "aGFzaA" },
  envelope: "d29yZHM",
};
const listed = {
  ...{ chat: "d.x", with: "d2l0aA", newest: { seq: 2, at: 5, mine: false }, read: 1, unread: 1, muted: false, hidden: false, gone: false },
  ...{ spans: [[1, 2]], rev: 7 },
};
const frame = (value: unknown): unknown => readChatFrame(JSON.stringify(value));

test("leaves out members a later version adds, at every depth", () => {
  const later = { ...now, mood: "new", newest: { ...now.newest, more: 1 } };
  expect(chatPageRead.parse({ messages: [{ ...row, stars: 5 }], now: later, extra: true })).toEqual({ messages: [row], now });
  expect(chatListRead.parse({ chats: [{ ...listed, pinned: true }], next: "abc" })).toEqual({ chats: [listed], next: "abc" });
  expect(frame({ type: "gone", why: "purged" })).toEqual({ type: "gone" });
});

test("reads the object's clock where the object gives it, and none from an object before it did (rule 10)", () => {
  expect(chatPageRead.parse({ messages: [], now: { ...now, at: 1_700_000_000_000 } }).now.at).toBe(1_700_000_000_000);
  expect(chatPageRead.parse({ messages: [], now }).now.at).toBeUndefined();
  expect(() => chatPageRead.parse({ messages: [], now: { ...now, at: -1 } })).toThrow();
});

test("tells a state of a later version from the ones it knows, and from none", () => {
  const states = [null, "card_needed", "paused", "waiting", "resting"].map((state) => frame({ type: "state", state }));
  expect(states).toEqual([null, "card_needed", "paused", "waiting", "unknown"].map((state) => ({ type: "state", state })));
  expect(chatPageRead.parse({ messages: [], now: { ...now, state: "resting" } }).now.state).toBe("unknown");
});

test("reads each frame, skips a type it doesn't know, and takes nothing of another form for one", () => {
  const frames = [
    { type: "now", ...now },
    { type: "message", ...row },
    { type: "entries", n: 3, entries: ["ZQ"] },
    { type: "set", epoch: 1, set: "c2V0", unopened: false },
    { type: "unopened", epoch: 1 },
    { type: "removal", n: 1, seq: 2, id: "aWQ", removal: "cg" },
    { type: "state", state: "paused" },
    { type: "gone" },
    { type: "closed" },
  ];
  expect(frames.map(frame)).toEqual(frames);
  expect(readChatListFrame(JSON.stringify({ type: "row", ...listed }))).toEqual({ type: "row", ...listed });
  expect([frame({ type: "typing" }), frame({ type: "toString" }), readChatListFrame('{"type":"now"}')]).toEqual(["skip", "skip", "skip"]);
  const bad = ["pong", "", "null", "[]", '{"type":7}', '{"type":"removal","seq":2,"id":"aWQ","removal":"cg"}', '{"type":"message","seq":0}'];
  expect(bad.map(readChatFrame)).toEqual(bad.map(() => undefined));
});

test("takes no answer that lacks a member or has one of another kind", () => {
  const { removals: _, ...older } = now;
  expect(chatPageRead.safeParse({ messages: [], now: older }).success).toBe(false);
  expect(chatPageRead.safeParse({ messages: [], now: { ...older, removals: 1 } }).success).toBe(false);
  expect(chatPageRead.safeParse({ messages: [], now: { ...older, removals: { n: 0 } } }).success).toBe(true);
  expect(chatPageRead.safeParse({ messages: [{ ...row, seq: "2" }], now }).success).toBe(false);
  expect(chatPassRead.safeParse({ chat: "d.x", pass: "cA", can: "write", until: 5 }).success).toBe(false);
  expect(chatListRead.safeParse({ chats: [{ ...listed, rev: 1.5 }] }).success).toBe(false);
  expect(chatLogRead.safeParse({ entries: ["ZQ"] }).success).toBe(false);
  expect(chatKeysRead.safeParse({ sets: [{ epoch: 0, set: "cw", unopened: false }] }).success).toBe(false);
  expect(chatRemovalsRead.safeParse({ removals: [{ seq: 1, id: "aQ", removal: "cg" }] }).success).toBe(false);
  expect(chatRefusedRead.parse({ error: "behind", seq: 4, run: "cg", more: 1 })).toEqual({ error: "behind", seq: 4, run: "cg" });
  expect(chatRefusedRead.safeParse({ error: "out_of_step", count: -1 }).success).toBe(false);
  expect(chatTakenRead.safeParse({ seq: 0, at: 5, run: "cg" }).success).toBe(false);
  expect(chatTakenRead.parse({ seq: 3, at: 5, run: "cg", more: 1 })).toEqual({ seq: 3, at: 5, run: "cg" });
});

const group = {
  ...{ chat: "g.AAAAAAAAAAAAAAAAAAAAAA", kind: "group", newest: null, read: 0, unread: 0, hidden: false, state: "invited", by: "Ynk", alerts: "all", rev: 3 },
};

test("a group's row is read beside a direct chat's, by its kind, and a standing or a setting only a later version knows is no harm", () => {
  const read = chatAnyListRead.parse({ chats: [listed, group] });
  expect(read.chats.map((each) => ("kind" in each ? each.kind : "direct"))).toEqual(["direct", "group"]);
  expect(chatAnyListRead.parse({ chats: [{ ...group, state: "paused", alerts: "loud" }] }).chats[0]).toMatchObject({ state: "unknown", alerts: "all" });
  expect(chatAnyListRead.safeParse({ chats: [{ ...group, chat: "d.x" }] }).success).toBe(false);
  expect(chatAnyRowSetRead.parse({ row: group }).row).toMatchObject({ kind: "group", by: "Ynk" });
  // an older build's list never meets one
  expect(chatListRead.safeParse({ chats: [group] }).success).toBe(false);
  expect(readChatAnyListFrame(JSON.stringify({ type: "row", ...group }))).toMatchObject({ kind: "group" });
});

test("a group's marks, notes and socket frames, and the object's clock in a refusal", () => {
  expect(chatPageRead.parse({ messages: [], now: { ...now, marks: [{ account: "YQ", epoch: 2 }] } }).now.marks).toEqual([{ account: "YQ", epoch: 2 }]);
  expect(readGroupFrame(JSON.stringify({ type: "note", account: "YQ" }))).toEqual({ type: "note", account: "YQ" });
  expect(readGroupFrame(JSON.stringify({ type: "gone", account: "YQ", epoch: 2 }))).toEqual({ type: "gone", account: "YQ", epoch: 2 });
  // a direct chat's socket skips a note, as a frame of a type it doesn't know
  expect(readChatFrame(JSON.stringify({ type: "note", account: "YQ" }))).toBe("skip");
  expect(chatNotesRead.parse({ notes: [{ account: "YQ", statements: ["cw"] }] }).notes).toHaveLength(1);
  expect(chatRefusedRead.parse({ error: "bad_entry", detail: "wrong_time", at: 9 })).toMatchObject({ at: 9 });
});

test("a nudge to the own object is `fresh`, `true`, alone, and no change of a row (chats spec, rules 25 and 37)", () => {
  expect(chatFreshAskSchema.parse({ fresh: true })).toEqual({ fresh: true });
  for (const body of [{ fresh: false }, { fresh: "true" }, { fresh: true, chat: `d.${"A".repeat(43)}` }, {}]) {
    expect(chatFreshAskSchema.safeParse(body).success).toBe(false);
  }
  expect(chatSetAskSchema.safeParse({ fresh: true }).success).toBe(false);
});
