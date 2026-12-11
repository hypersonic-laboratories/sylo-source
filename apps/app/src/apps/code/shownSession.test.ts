// Which session Remote opens on when its address names none: never one the person deleted, an archived one only when named.
import { describe, expect, it, vi } from "vitest";

import type { Mark } from "./marks";
import type { Session } from "./model";
import { sessionToShow } from "./shownSession";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const session = (key: string, at: number): Session =>
  ({ key, hostId: "h1", run: key, session: undefined, folder: "/p", title: `title ${key}`, state: "waiting", at, harness: "claude" }) as Session;

const sessions = [session("old", 1), session("mid", 2), session("new", 3)];
const base = { named: undefined, left: undefined, sessions, loaded: true, marks: {} as Record<string, Mark> };

describe("the session Remote shows", () => {
  it("is the newest one when nothing is named or left open", () => {
    expect(sessionToShow(base)).toBe("new");
  });

  it("is never a deleted one when no name is given", () => {
    expect(sessionToShow({ ...base, marks: { new: { deleted: 5, at: 5 } } })).toBe("mid");
  });

  it("forgets a deleted session that was left open", () => {
    expect(sessionToShow({ ...base, left: "mid", marks: { mid: { deleted: 5, at: 5 } } })).toBe("new");
  });

  it("goes back to the one left open when it is still there", () => {
    expect(sessionToShow({ ...base, left: "old" })).toBe("old");
  });

  it("does not bring back an archived session that was the last one open", () => {
    expect(sessionToShow({ ...base, left: "mid", marks: { mid: { archived: 5, at: 5 } } })).toBe("new");
    expect(sessionToShow({ ...base, left: "mid", named: "mid", marks: { mid: { archived: 5, at: 5 } } })).toBe("mid");
  });

  it("drops a put-away or deleted session that was left open even before the host's list has come", () => {
    const early = { ...base, sessions: [], loaded: false };
    expect(sessionToShow({ ...early, left: "mid" })).toBe("mid");
    expect(sessionToShow({ ...early, left: "mid", marks: { mid: { archived: 5, at: 5 } } })).toBeUndefined();
    expect(sessionToShow({ ...early, left: "mid", marks: { mid: { deleted: 5, at: 5 } } })).toBeUndefined();
  });

  it("skips an archived one when none is named, and opens it when it is", () => {
    const marks = { new: { archived: 5, at: 5 } };
    expect(sessionToShow({ ...base, marks })).toBe("mid");
    expect(sessionToShow({ ...base, named: "new", marks })).toBe("new");
  });

  it("keeps the session on show when a newer one arrives and none was picked", () => {
    const more = [...sessions, session("newer", 4)];
    expect(sessionToShow({ ...base, shown: "new", sessions: more })).toBe("new");
    expect(sessionToShow({ ...base, shown: "old", sessions: more })).toBe("old");
  });

  it("follows the newest when nothing is on show, or the one on show is put away, deleted or gone", () => {
    const more = [...sessions, session("newer", 4)];
    expect(sessionToShow({ ...base, shown: undefined, sessions: more })).toBe("newer");
    expect(sessionToShow({ ...base, shown: "new", sessions: more, marks: { new: { archived: 5, at: 5 } } })).toBe("newer");
    expect(sessionToShow({ ...base, shown: "new", sessions: more, marks: { new: { deleted: 5, at: 5 } } })).toBe("newer");
    expect(sessionToShow({ ...base, shown: "gone", sessions: more })).toBe("newer");
  });

  it("still lets a name win over the session on show", () => {
    expect(sessionToShow({ ...base, shown: "new", named: "old" })).toBe("old");
  });
});
