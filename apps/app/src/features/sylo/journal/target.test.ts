import { describe, expect, it } from "vitest";
import { hintOf, type Lookups, targetOf } from "./target";
import { JOURNAL_KINDS, type JournalEntry } from "./types";

const T = Date.UTC(2026, 9, 19, 14, 22);
const entry = (kind: JournalEntry["kind"], more: Partial<JournalEntry> = {}): JournalEntry => ({ id: "e1", at: T, day: "2026-10-19", kind, ...more });

const look: Lookups = {
  held: (note) => note === 12 || note === 13 || note === 14,
  pageOfNote: (note) => (note === 7 ? "maya" : undefined),
  near: (at, n, subject) => (at === T && subject !== "Nobody" ? ["12", "13", "14", "15"].slice(0, n) : []),
  pageNamed: (subject) => (subject === "Sam" ? "sam" : undefined),
  messageBefore: (at) => (at === T ? 41 : undefined),
};

describe("where a row leads", () => {
  it("opens the task detail for a task's ending, the to-do's page for a to-do and the sheet for a routine", () => {
    expect(targetOf(entry("task.finished", { ref: { run: "r 1" } }), look)).toEqual({ kind: "href", href: "/task/r%201" });
    expect(targetOf(entry("task.failed", { ref: { run: "r1" } }), look)).toEqual({ kind: "href", href: "/task/r1" });
    expect(targetOf(entry("task.completed", { ref: { todo: "t1" } }), look)).toEqual({ kind: "href", href: "/things/t1" });
    expect(targetOf(entry("task.created", { ref: { todo: "t2" } }), look)).toEqual({ kind: "href", href: "/things/t2" });
    expect(targetOf(entry("routine.fired", { ref: { routine: "weekly" } }), look)).toEqual({ kind: "href", href: "/routine/weekly" });
  });

  it("opens a fact on the page that holds it, else its subject's page, else Mepedia", () => {
    expect(targetOf(entry("memory.added", { ref: { note: 7 } }), look)).toEqual({ kind: "href", href: "/mepedia/maya?open=7" });
    expect(targetOf(entry("memory.deleted", { ref: { note: 9 }, p: { subject: "Sam" } }), look)).toEqual({ kind: "href", href: "/mepedia/sam" });
    expect(targetOf(entry("memory.edited", { ref: { note: 9 } }), look)).toEqual({ kind: "href", href: "/mepedia" });
  });

  it("opens a fact the list holds as its own sheet over the Journal, and never navigates to the page under it", () => {
    expect(targetOf(entry("memory.added", { ref: { note: 12 } }), look)).toEqual({ kind: "fact", note: "12" });
    expect(targetOf(entry("memory.edited", { ref: { note: 12 }, p: { subject: "Sam" } }), look)).toEqual({ kind: "fact", note: "12" });
    // a forgotten fact has no sheet to open
    expect(targetOf(entry("memory.deleted", { ref: { note: 12 }, p: { subject: "Sam" } }), look)).toEqual({ kind: "href", href: "/mepedia/sam" });
  });

  it("opens the subject's page for facts gathered into one row, and Mepedia when they share none", () => {
    // (when none of the facts it says is held to list: forgotten, or older than the list read)
    expect(targetOf(entry("memory.added", { at: T + 1, p: { n: 3, subject: "Sam" } }), look)).toEqual({ kind: "href", href: "/mepedia/sam" });
    expect(targetOf(entry("memory.added", { at: T + 1, p: { n: 3 } }), look)).toEqual({ kind: "href", href: "/mepedia" });
  });

  it("lists the facts of a gathered row that the list still holds, each opening its own sheet, and never drops to a page", () => {
    expect(targetOf(entry("memory.added", { notes: [12, 13, 99, 14], p: { n: 4, subject: "Sam" } }), look)).toEqual({
      kind: "facts",
      notes: ["12", "13", "14"],
    });
    expect(hintOf(entry("memory.added", { notes: [12, 13], p: { n: 2 } }))).toBe("Lists these facts");
    // one held among forgotten ones is that fact's sheet; none held is the page, as before
    expect(targetOf(entry("memory.added", { notes: [12, 98, 99], p: { n: 3, subject: "Sam" } }), look)).toEqual({ kind: "fact", note: "12" });
    expect(targetOf(entry("memory.added", { notes: [98, 99], p: { n: 2, subject: "Sam" } }), look)).toEqual({ kind: "href", href: "/mepedia/sam" });
    // forgotten facts have no sheet to list
    expect(targetOf(entry("memory.deleted", { notes: [12, 13], p: { n: 2, subject: "Sam" } }), look)).toEqual({ kind: "href", href: "/mepedia/sam" });
  });

  it("lists the facts learned then for one entry the edge wrote for facts kept together (it names none of them), and nothing for a count of unhidden ones", () => {
    expect(targetOf(entry("memory.added", { p: { n: 3, subject: "Sam" } }), look)).toEqual({ kind: "facts", notes: ["12", "13", "14"] });
    expect(hintOf(entry("memory.added", { p: { n: 3 } }))).toBe("Lists these facts");
    // none learned near it: the page, as before
    expect(targetOf(entry("memory.added", { p: { n: 3, subject: "Nobody" } }), look)).toEqual({ kind: "href", href: "/mepedia" });
    // an edit's time says nothing of when its facts were learned
    expect(targetOf(entry("memory.edited", { p: { n: 3, reason: "unhid" } }), look)).toEqual({ kind: "href", href: "/mepedia" });
  });

  it("opens the chat at the message that asked for an approval or an action, else the chat", () => {
    for (const kind of ["approval.given", "approval.declined", "approval.expired", "connector.sent", "connector.purchase"] as const) {
      expect(targetOf(entry(kind, { ref: { card: "c1" } }), look), kind).toEqual({ kind: "message", seq: 41 });
    }
    expect(targetOf(entry("approval.given", { ref: { card: "c1" }, at: T + 1 }), look)).toEqual({ kind: "chat" });
  });

  it("opens Connectors for a connection", () => {
    expect(targetOf(entry("connector.connected", { p: { provider: "Gmail" } }), look)).toEqual({ kind: "href", href: "/settings/connectors" });
    expect(targetOf(entry("connector.disconnected"), look)).toEqual({ kind: "href", href: "/settings/connectors" });
  });

  it("leaves no kind that a row can show without somewhere to go, and says where in words", () => {
    for (const kind of JOURNAL_KINDS) {
      if (kind === "memory.recalled" || kind === "memory.missed") {
        expect(targetOf(entry(kind), look), kind).toBeNull();
        continue;
      }
      // as the edge writes it: a routine and a card name theirs
      const e = entry(kind, { ref: { run: "r", routine: "x", card: "c", todo: "t" } });
      expect(targetOf(e, look), kind).not.toBeNull();
      expect(hintOf(e).length, kind).toBeGreaterThan(0);
    }
  });
});
