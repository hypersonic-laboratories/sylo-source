/** Remote's search finds sessions by name, folder and computer, and messages in the kept threads, and nothing from outside what it is given. */
import { describe, expect, it } from "vitest";
import type { Row } from "./data/rows";
import type { Mark } from "./marks";
import type { Host, Session } from "./model";
import { excerptOf, MESSAGES_MAX, messagesMatching, PER_SESSION, recentSessions, SESSIONS_SCANNED, sessionsMatching } from "./searchModel";

const session = (key: string, over: Partial<Session> = {}): Session => ({
  key,
  hostId: "h1",
  run: undefined,
  session: key,
  folder: "~/work/sylo-app",
  title: `Title of ${key}`,
  state: "waiting",
  at: 1000,
  harness: "claude",
  ...over,
});
const host = (id: string, label: string): Host => ({ id, label, online: true, harnesses: [{ id: "claude" }] });
const hosts = [host("h1", "Bison"), host("h2", "MacBook Pro")];
const NO_MARKS: Record<string, Mark> = {};

describe("sessions", () => {
  const list = [
    session("a", { title: "Fix the sync bug", at: 3000 }),
    session("b", { title: "Add a dark mode toggle", folder: "~/notes", hostId: "h2", at: 2000 }),
    session("c", { title: "Refactor usage windows", at: 1000 }),
  ];

  it("finds a session by its title, its folder or its computer, every word", () => {
    expect(sessionsMatching("sync bug", list, hosts, NO_MARKS).map((h) => h.session.key)).toEqual(["a"]);
    expect(sessionsMatching("notes", list, hosts, NO_MARKS).map((h) => h.session.key)).toEqual(["b"]);
    expect(sessionsMatching("macbook", list, hosts, NO_MARKS).map((h) => h.session.key)).toEqual(["b"]);
    expect(sessionsMatching("sync dark", list, hosts, NO_MARKS)).toEqual([]);
  });

  it("finds a session by the name the person gave it, ahead of the computer's title", () => {
    const marks: Record<string, Mark> = { c: { name: "Billing cleanup" } as Mark };
    const found = sessionsMatching("billing", list, hosts, marks);
    expect(found.map((h) => [h.session.key, h.name])).toEqual([["c", "Billing cleanup"]]);
  });

  it("looks only through the sessions it is given", () => {
    expect(sessionsMatching("sylo", [], hosts, NO_MARKS)).toEqual([]);
  });

  it("offers the newest sessions before anything is typed", () => {
    expect(recentSessions(list, hosts, NO_MARKS, 2).map((h) => h.session.key)).toEqual(["a", "b"]);
  });
});

describe("messages", () => {
  const rows = (...texts: string[]): Row[] => texts.map((text, i) => ({ kind: i % 2 === 0 ? "user" : "assistant", id: `r${i}`, text }) as Row);
  const kept: Record<string, Row[]> = {
    a: rows("please fix the flaky sync test", "I found the flaky test in sync.ts", "thanks"),
    b: rows("nothing here"),
    c: rows("the sync of c"),
  };
  const list = [session("a", { at: 3000 }), session("b", { at: 2000 }), session("c", { at: 1000, readable: false })];
  const rowsOf = (s: Session) => kept[s.key] ?? [];

  it("finds the words in a kept thread, the newest message of a session first, and opens nothing but the session it is in", () => {
    const found = messagesMatching("flaky sync", list, hosts, NO_MARKS, rowsOf);
    expect(found.map((h) => [h.session.key, h.from, h.key])).toEqual([
      ["a", "program", "m:a:r1"],
      ["a", "you", "m:a:r0"],
    ]);
  });

  it("skips a session the computer does not read, and tool rows", () => {
    expect(messagesMatching("sync", list, hosts, NO_MARKS, rowsOf).some((h) => h.session.key === "c")).toBe(false);
    const steps: Row[] = [{ kind: "steps", id: "s", steps: [{ id: "1", name: "Bash", detail: "grep sync" }] }];
    expect(messagesMatching("grep", list, hosts, NO_MARKS, () => steps)).toEqual([]);
  });

  it("bounds what one session and the whole list give", () => {
    const many = rows(...Array.from({ length: 10 }, () => "sync again"));
    expect(messagesMatching("sync", [session("a")], hosts, NO_MARKS, () => many)).toHaveLength(PER_SESSION);
    const sessions = Array.from({ length: MESSAGES_MAX + 20 }, (_, i) => session(`s${i}`));
    expect(messagesMatching("sync", sessions, hosts, NO_MARKS, () => many)).toHaveLength(MESSAGES_MAX);
  });

  it("reads only the newest sessions' threads", () => {
    const sessions = Array.from({ length: SESSIONS_SCANNED + 10 }, (_, i) => session(`s${i}`, { at: 1000 + i }));
    const read: string[] = [];
    messagesMatching("sync", sessions, hosts, NO_MARKS, (s) => {
      read.push(s.key);
      return [];
    });
    expect(read).toHaveLength(SESSIONS_SCANNED);
    expect(read).not.toContain("s0");
  });

  it("cuts a long message to a window that holds the first word found", () => {
    const text = `${"lorem ipsum ".repeat(60)}needle ${"dolor sit ".repeat(60)}`;
    const cut = excerptOf(text, ["needle"]);
    expect(cut).toContain("needle");
    expect(Array.from(cut).length).toBeLessThan(300);
    expect(cut.startsWith("…")).toBe(true);
  });
});
