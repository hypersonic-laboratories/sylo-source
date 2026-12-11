// What the person marked on their sessions: a name of their own, put away with a way back for a few seconds, brought back, deleted for good. Kept on this device,
// the newest 1000, and the old archive's slot is read into it once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, readCached, WRITE_AFTER_MS, writeCached } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

import {
  ARCHIVE_SLOT,
  archivedWords,
  bounded,
  cleanName,
  fromArchive,
  isKeptArchive,
  isKeptMarks,
  KEEP_MARKS,
  MARKS_SLOT,
  type Mark,
  NAME_MAX,
  nameOf,
  partition,
  useMarks,
} from "./marks";
import { keepMarks } from "./marksKept";
import type { Session } from "./model";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const session = (key: string, state: Session["state"] = "waiting", title = `title ${key}`, at = 1): Session =>
  ({ key, hostId: "h1", run: key, session: undefined, folder: "/p", title, state, at, harness: "claude" }) as Session;

beforeEach(() => {
  useMarks.getState().clear();
});

describe("archiving", () => {
  it("puts a session away and offers to take it back", () => {
    useMarks.getState().archive({ key: "r1", title: "Fix the sync bug" });
    expect(useMarks.getState().marks.r1?.archived).toBeTypeOf("number");
    expect(useMarks.getState().last).toMatchObject({ key: "r1", words: "Archived “Fix the sync bug”" });
    useMarks.getState().undo();
    expect(useMarks.getState().marks.r1).toBeUndefined();
    expect(useMarks.getState().last).toBeUndefined();
  });

  it("takes back only the session put away last", () => {
    useMarks.getState().archive({ key: "r1", title: "one" });
    useMarks.getState().archive({ key: "r2", title: "two" });
    useMarks.getState().undo();
    expect(Object.keys(useMarks.getState().marks)).toEqual(["r1"]);
  });

  it("lets the offer run out and the session stay away", () => {
    useMarks.getState().archive({ key: "r1", title: "x" });
    useMarks.getState().settle();
    expect(useMarks.getState().last).toBeUndefined();
    expect(useMarks.getState().marks.r1?.archived).toBeDefined();
    useMarks.getState().undo();
    expect(useMarks.getState().marks.r1?.archived).toBeDefined();
  });

  it("gives each session put away an offer of its own", () => {
    useMarks.getState().archive({ key: "r1", title: "x" });
    const first = useMarks.getState().last?.id;
    useMarks.getState().archive({ key: "r1", title: "x" });
    expect(useMarks.getState().last?.id).not.toBe(first);
  });

  it("brings a session back without another offer", () => {
    useMarks.getState().archive({ key: "r1", title: "x" });
    useMarks.getState().settle();
    useMarks.getState().unarchive("r1");
    expect(useMarks.getState().marks).toEqual({});
    expect(useMarks.getState().last).toBeUndefined();
  });

  it("keeps the same record when a session that was never put away is brought back", () => {
    const before = useMarks.getState().marks;
    useMarks.getState().unarchive("nope");
    expect(useMarks.getState().marks).toBe(before);
  });

  it("puts away nothing for a session with no key", () => {
    useMarks.getState().archive({ key: "", title: "x" });
    expect(useMarks.getState().marks).toEqual({});
    expect(useMarks.getState().last).toBeUndefined();
  });

  it("forgets everything when Coding sessions are turned off, the open fold included", () => {
    useMarks.getState().archive({ key: "r1", title: "x" });
    useMarks.getState().rename("r2", "Mine");
    useMarks.getState().setShowing(true);
    useMarks.getState().clear();
    expect(useMarks.getState()).toMatchObject({ marks: {}, showing: false, last: undefined });
  });

  it("keeps a name through being put away and brought back", () => {
    useMarks.getState().rename("r1", "Sync work");
    useMarks.getState().archive({ key: "r1", title: "x" });
    useMarks.getState().unarchive("r1");
    expect(useMarks.getState().marks.r1).toMatchObject({ name: "Sync work" });
  });

  it("says the person's own name in the Undo", () => {
    useMarks.getState().rename("r1", "Sync work");
    useMarks.getState().archive({ key: "r1", title: "the computer's title" });
    expect(useMarks.getState().last?.words).toBe("Archived “Sync work”");
  });
});

describe("names", () => {
  it("shows the person's name when they gave one, else the computer's title", () => {
    const s = session("r1", "waiting", "Computer title");
    expect(nameOf(s)).toBe("Computer title");
    useMarks.getState().rename("r1", "  My   name ");
    expect(nameOf(s)).toBe("My name");
    expect(nameOf(s, useMarks.getState().marks)).toBe("My name");
  });

  it("clears the name on an empty one, and leaves no mark behind", () => {
    useMarks.getState().rename("r1", "Mine");
    useMarks.getState().rename("r1", "   ");
    expect(useMarks.getState().marks).toEqual({});
    useMarks.getState().rename("r1", "Mine");
    useMarks.getState().rename("r1", undefined);
    expect(useMarks.getState().marks).toEqual({});
  });

  it("keeps one line, no longer than NAME_MAX", () => {
    expect(cleanName("a\n b")).toBe("a b");
    expect(cleanName("x".repeat(NAME_MAX + 20))).toHaveLength(NAME_MAX);
    expect(cleanName("")).toBeUndefined();
  });

  it("writes nothing when the name is what it was", () => {
    useMarks.getState().rename("r1", "Mine");
    const before = useMarks.getState().marks;
    useMarks.getState().rename("r1", "Mine");
    expect(useMarks.getState().marks).toBe(before);
  });
});

describe("deleting and the list", () => {
  it("never shows a deleted session, listed or archived", () => {
    const sessions = [session("a"), session("b"), session("c")];
    useMarks.getState().remove("a");
    useMarks.getState().archive(sessions[2] as Session);
    useMarks.getState().remove("c");
    const { listed, archived } = partition(sessions);
    expect(listed.map((s) => s.key)).toEqual(["b"]);
    expect(archived).toEqual([]);
  });

  it("splits the put-away sessions from the listed ones, newest first, and keeps one that waits on you in the list", () => {
    const sessions = [session("a", "waiting", "a", 5), session("b", "waiting", "b", 9), session("c", "asking", "c", 7), session("d")];
    for (const key of ["a", "b", "c"]) useMarks.getState().archive({ key, title: key });
    const { listed, archived } = partition(sessions);
    expect(listed.map((s) => s.key)).toEqual(["c", "d"]);
    expect(archived.map((s) => s.key)).toEqual(["b", "a"]);
  });

  it("takes a deleted session's Undo offer away with it", () => {
    useMarks.getState().archive({ key: "a", title: "a" });
    useMarks.getState().remove("a");
    expect(useMarks.getState().last).toBeUndefined();
    expect(useMarks.getState().marks.a?.deleted).toBeTypeOf("number");
  });
});

describe("what is said of it", () => {
  it("cuts a long title and answers a blank one", () => {
    expect(archivedWords("   ")).toBe("Archived a session");
    expect(archivedWords("a".repeat(80))).toBe(`Archived “${"a".repeat(23)}…”`);
    expect(archivedWords("two\n  lines")).toBe("Archived “two lines”");
  });
});

describe("what is kept", () => {
  it("reads only a record of the shape it wrote", () => {
    expect(isKeptMarks({ v: 1, marks: { r1: { at: 5, name: "x", archived: 4 } } })).toBe(true);
    for (const bad of [
      null,
      [],
      { v: 2, marks: {} },
      { v: 1 },
      { v: 1, marks: [] },
      { v: 1, marks: { r1: { name: "x" } } },
      { v: 1, marks: { r1: { at: 1, name: 3 } } },
    ]) {
      expect(isKeptMarks(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isKeptArchive({ v: 1, at: { r1: 5 } })).toBe(true);
    expect(isKeptArchive({ v: 1, at: { r1: "x" } })).toBe(false);
  });

  it("bounds the marks to the newest KEEP_MARKS", () => {
    const many: Record<string, Mark> = Object.fromEntries(Array.from({ length: KEEP_MARKS + 20 }, (_, i) => [`k${i}`, { archived: 1, at: 100_000 - i }]));
    const kept = Object.keys(bounded(many));
    expect(kept).toHaveLength(KEEP_MARKS);
    expect(kept).toContain("k0");
    expect(kept).not.toContain(`k${KEEP_MARKS + 19}`);
  });

  it("is bounded as sessions are marked", () => {
    for (let i = 0; i < KEEP_MARKS + 5; i++) useMarks.getState().rename(`k${i}`, "n");
    expect(Object.keys(useMarks.getState().marks)).toHaveLength(KEEP_MARKS);
  });
});

describe("the old archive", () => {
  it("becomes put-away marks, under any mark made since", () => {
    const out = fromArchive({ v: 1, at: { a: 10, b: 20, c: 30 } }, { b: { name: "Mine", at: 99 }, c: { deleted: 50, at: 50 } });
    expect(out.a).toEqual({ archived: 10, at: 10 });
    expect(out.b).toEqual({ name: "Mine", archived: 20, at: 99 });
    expect(out.c).toEqual({ deleted: 50, at: 50 });
  });
});

function shelf(): CacheShelf {
  const entries = new Map<string, Uint8Array | string>();
  return {
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}
const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (_slot, plain) => plain.map((byte) => byte ^ 0x5a),
  open: (_slot, envelope) => envelope.map((byte) => byte ^ 0x5a),
};

describe("kept in the cache", () => {
  let stop: () => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    stop();
    closeCache({ wipe: true });
    vi.useRealTimers();
  });

  it("reads the old archive's slot into the marks once, writes the new slot, and drops the old one", () => {
    const given = shelf();
    openCache(sealer, given);
    writeCached(ARCHIVE_SLOT, { v: 1, at: { r1: 111, r2: 222 } });
    stop = keepMarks();
    expect(useMarks.getState().marks.r1).toMatchObject({ archived: 111 });
    expect(useMarks.getState().marks.r2).toMatchObject({ archived: 222 });
    expect(readCached(ARCHIVE_SLOT, isKeptArchive)).toBeUndefined();
    expect(readCached(MARKS_SLOT, isKeptMarks)?.marks.r1).toMatchObject({ archived: 111 });
  });

  it("brings the marks back after a restart, and changes are written a moment after", () => {
    const given = shelf();
    openCache(sealer, given);
    stop = keepMarks();
    useMarks.getState().rename("r1", "Sync work");
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    stop();
    closeCache({ wipe: false });
    useMarks.getState().clear();
    openCache(sealer, given);
    stop = keepMarks();
    expect(useMarks.getState().marks.r1).toMatchObject({ name: "Sync work" });
  });
});
