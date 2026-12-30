/** A group's rows: who wrote each run, what stands in a message's place, "Sent" under the newest own message alone, what waits, and rows kept as they were. */
import { describe, expect, it } from "vitest";

import type { GroupLine, OpenGroupView } from "@/core/chats/face";
import { createGroupRows, type GroupRow, groupRows, layGroupRow, newestSeenSeq } from "./group-rows";

const KIM = "kim-account";
const JO = "jo-account";
const ME = "me-account";
const at = (minute: number) => new Date(2026, 11, 23, 9, minute).getTime();
const NOW = at(59);
let seq = 0;
const line = (from: string, shown: GroupLine["shown"], more: Partial<GroupLine> = {}): GroupLine => {
  seq += 1;
  return { seq, key: `k${seq}`, from, mine: from === ME, at: at(seq), log: 1, shown, ...more };
};
const words = (from: string, said: string, more: Partial<GroupLine> = {}) => line(from, { as: "words", words: said, mentions: [] }, more);
const viewOf = (lines: GroupLine[], more: Partial<OpenGroupView> = {}) => ({ lines, waiting: [], isOffline: false, ...more });
const read = (rows: readonly GroupRow[]) =>
  rows.map((row) => (row.is === "words" ? `${row.from}: ${row.words}${row.state ? ` (${row.state})` : ""}` : `${row.is} ${row.from}`));

describe("a group's rows", () => {
  it("are its messages oldest first, with Sent under the newest own one alone", () => {
    seq = 0;
    const rows = groupRows(viewOf([words(KIM, "Who has the key?"), words(ME, "I do"), words(ME, "Noon"), words(JO, "Great")]));
    expect(read(rows)).toEqual([`${KIM}: Who has the key?`, `${ME}: I do`, `${ME}: Noon (sent)`, `${JO}: Great`]);
  });

  it("says nothing is sent while something of the person's own waits, and what waits is said by how it stands", () => {
    seq = 0;
    const lines = [words(ME, "First")];
    const waiting = [
      { key: "w1", words: "Second", at: at(20), mentions: [] },
      { key: "w2", words: "Third", at: at(21), mentions: [], failed: "closed" },
    ];
    expect(read(groupRows(viewOf(lines, { waiting })))).toEqual([`${ME}: First`, ": Second (sending)", ": Third (failed)"]);
    expect(read(groupRows(viewOf(lines, { waiting, isOffline: true })))).toEqual([`${ME}: First`, ": Second (waiting)", ": Third (failed)"]);
    expect(read(groupRows(viewOf(lines, { waiting, sendsNot: "note" })))[1]).toBe(": Second (waiting)");
  });

  it("folds a message from someone blocked, whatever it held, and never one of the person's own", () => {
    seq = 0;
    const rows = groupRows(viewOf([words(KIM, "Secret", { blocked: true }), line(KIM, { as: "removed" }, { blocked: true }), words(ME, "Mine")]));
    expect(rows.map((row) => row.is)).toEqual(["blocked", "blocked", "words"]);
    expect(JSON.stringify(rows)).not.toContain("Secret");
  });

  it("puts each place where a message's words can't be, and says a member is gone once", () => {
    seq = 0;
    const rows = groupRows(
      viewOf([
        line(KIM, { as: "unopened" }),
        line(KIM, { as: "unchecked" }),
        line(KIM, { as: "later" }),
        line(KIM, { as: "unknown" }),
        line(JO, { as: "gone" }),
        line(JO, { as: "gone" }),
        line(ME, { as: "removed" }),
      ]),
    );
    expect(read(rows)).toEqual([`unopened ${KIM}`, `unchecked ${KIM}`, `later ${KIM}`, `update ${KIM}`, `gone ${JO}`, `removed ${ME}`]);
  });

  it("finds the message an answer is to, and shows no words of one taken back or folded", () => {
    seq = 0;
    const asked = words(KIM, "I can bring the cooler");
    const key = (text: string) => new Uint8Array([...text].map((c) => c.charCodeAt(0)));
    // a line's key is its id in base64url: the answer names the same id
    const id = key("0123456789abcdef");
    const answered = {
      ...asked,
      key: btoa(String.fromCharCode(...id))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, ""),
    };
    const answer = line(JO, { as: "words", words: "Great", mentions: [], reply: id });
    const [, row] = groupRows(viewOf([answered, answer]));
    expect(row?.is === "words" ? row.answers : undefined).toEqual({ key: answered.key, from: KIM, mine: false, words: "I can bring the cooler" });
    const folded = { ...answered, blocked: true as const };
    const [, again] = groupRows(viewOf([folded, answer]));
    expect(again?.is === "words" ? again.answers : undefined).toEqual({ key: answered.key, from: KIM, mine: false });
  });
});

describe("member events", () => {
  it("stand before the messages signed after them, and after the rest, quiet and in no run", () => {
    seq = 0;
    const lines = [words(KIM, "a", { log: 3 }), words(KIM, "b", { log: 5 })];
    const events = [
      { n: 4, kind: "join" as const, by: JO, of: JO, at: at(30) },
      { n: 6, kind: "rename" as const, by: KIM, of: KIM, at: at(31) },
      { n: 2, kind: "admin" as const, by: KIM, of: JO, at: at(29) },
    ];
    const rows = groupRows({ ...viewOf(lines), events });
    expect(rows.map((row) => (row.is === "event" ? `${row.event.kind}` : row.is === "words" ? row.words : row.is))).toEqual([
      "admin",
      "a",
      "join",
      "b",
      "rename",
    ]);
    const items = createGroupRows().items(rows);
    expect(layGroupRow(items, 1, NOW).who).toBe(true);
    expect(layGroupRow(items, 3, NOW).who).toBe(true);
    expect(layGroupRow(items, 2, NOW).who).toBe(false);
  });
});

describe("laid out", () => {
  it("names the sender over each run of someone else's, and over nobody's own", () => {
    seq = 0;
    const cache = createGroupRows();
    const items = cache.items(groupRows(viewOf([words(KIM, "a"), words(KIM, "b"), words(JO, "c"), words(ME, "d"), words(KIM, "e")])));
    const laid = cache.lay(items, NOW);
    expect(laid.map((each) => each.who)).toEqual([true, false, true, false, true]);
    expect(laid.map((each) => each.tail)).toEqual([false, true, true, true, true]);
  });

  it("draws again only the row that came and the one it follows", () => {
    seq = 0;
    const cache = createGroupRows();
    const lines = [words(KIM, "a"), words(KIM, "b")];
    const first = cache.lay(cache.items(groupRows(viewOf(lines))), NOW);
    const next = cache.lay(cache.items(groupRows(viewOf([...lines, words(KIM, "c")]))), NOW);
    expect(next[0]).toBe(first[0]);
    expect(next[1]).not.toBe(first[1]);
  });

  it("names nobody over a folded message", () => {
    seq = 0;
    const items = createGroupRows().items(groupRows(viewOf([words(KIM, "a", { blocked: true })])));
    expect(layGroupRow(items, 0, NOW).who).toBe(false);
  });

  it("starts a new run after a quiet line", () => {
    seq = 0;
    const items = createGroupRows().items(groupRows(viewOf([words(KIM, "a"), line(JO, { as: "gone" }), words(KIM, "b")])));
    expect(layGroupRow(items, 2, NOW).who).toBe(true);
    expect(layGroupRow(items, 1, NOW).who).toBe(false);
  });
});

describe("the read mark", () => {
  it("moves to the newest message on the screen, and never back", () => {
    seq = 0;
    const rows = groupRows(viewOf([words(KIM, "a"), words(JO, "b"), words(KIM, "c")]));
    expect(newestSeenSeq(rows, ["k1", "k2"], undefined)).toBe(2);
    expect(newestSeenSeq(rows, ["k1"], 2)).toBeUndefined();
    expect(newestSeenSeq(rows, ["k3"], 2)).toBe(3);
  });
});
