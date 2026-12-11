// The journal's words: first person, a title per kind under about 48 characters with the verb kept whole, the line that follows, what counts as a thing.
import { describe, expect, it } from "vitest";

import { GLYPHS } from "./glyphs.ts";
import { JOURNAL_KINDS } from "./types.ts";
import { entryWords, fit, inSentence, isNotable, liveWords, TITLE_MAX, thingsLine } from "./words.ts";

describe("a title per kind", () => {
  it("reads in the first person from the entry's params", () => {
    expect(entryWords({ kind: "task.finished", p: { title: "Lisbon flights", outcome: "Booked TAP 1331, $620" } })).toEqual({
      title: "Finished Lisbon flights",
      line: "Booked TAP 1331, $620",
    });
    expect(entryWords({ kind: "routine.fired", p: { title: "Morning brief", outcome: "Sent", when: "Weekdays at 07:00" } })).toEqual({
      title: "Ran Morning brief",
      line: "Sent · Weekdays at 07:00",
    });
    expect(entryWords({ kind: "connector.purchase", p: { merchant: "TAP", amount: "$620", what: "Lisbon flights" } })).toEqual({
      title: "Paid TAP $620",
      line: "Lisbon flights",
    });
    expect(entryWords({ kind: "connector.shared", p: { what: "the itinerary", who: "Maya" } }).title).toBe("Shared the itinerary with Maya");
    expect(entryWords({ kind: "task.completed", p: { title: "Renew passport" } })).toEqual({
      title: "Marked Renew passport complete",
      line: "You ticked it off",
    });
  });

  it("says what an approval came to: yes and done, yes and it failed, no, and no answer", () => {
    expect(entryWords({ kind: "approval.given", p: { act: "paying TAP $620", outcome: "done" } })).toEqual({
      title: "Asked before paying TAP $620, and you said yes",
      line: "Done",
    });
    expect(entryWords({ kind: "approval.given", p: { act: "paying TAP $620", outcome: "failed" } }).line).toBe("It didn’t go through");
    expect(entryWords({ kind: "approval.declined", p: { act: "deleting the thread" } })).toEqual({
      title: "Asked before deleting the thread; you said no",
      line: "So I didn’t",
    });
    expect(entryWords({ kind: "approval.expired", p: { act: "sending your email" } })).toEqual({
      title: "Asked before sending your email; no answer came",
      line: "So I didn’t. Ask me again if you still want it",
    });
  });

  it("keeps the verb and the tail whole and cuts the param, so a long title stays within the limit", () => {
    const long = "a very long name for a trip that goes on and on and on";
    const title = entryWords({ kind: "task.finished", p: { title: long } }).title;
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(title.startsWith("Finished a very")).toBe(true);
    expect(title.endsWith("…")).toBe(true);
    const done = entryWords({ kind: "task.completed", p: { title: long } }).title;
    expect(done.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(done.endsWith(" complete")).toBe(true);
    expect(fit("Ran ", "Morning brief")).toBe("Ran Morning brief");
  });

  it("still says something when a param is missing, and has a title for every kind", () => {
    for (const kind of JOURNAL_KINDS) expect(entryWords({ kind }).title.length, kind).toBeGreaterThan(0);
    expect(entryWords({ kind: "memory.recalled" }).title).toBe("Looked through my facts");
    expect(entryWords({ kind: "task.completed" }).title).toBe("Marked a to-do complete");
    expect(entryWords({ kind: "routine.skipped" }).title).toBe("Skipped a routine");
  });

  it("says what the edge writes: the wire's words for an approval, a routine's skip and a connection, and the notes it kept at once", () => {
    // approval.given carries the words of how the action came out, as the edge writes them
    expect(entryWords({ kind: "approval.given", p: { act: "paying TAP $620", outcome: "Done" } }).line).toBe("Done");
    expect(entryWords({ kind: "approval.given", p: { act: "paying TAP $620", outcome: "It didn't go through" } }).line).toBe("It didn’t go through");
    expect(entryWords({ kind: "approval.given", p: { act: "paying TAP $620", outcome: "I couldn't tell if it went through" } }).line).toBe(
      "I couldn’t tell if it went through",
    );
    expect(entryWords({ kind: "approval.given", p: { act: "paying TAP $620" } }).line).toBeUndefined();
    // a skip's reason and a connection's level come in the middle of a sentence
    expect(entryWords({ kind: "routine.skipped", p: { title: "Weekly expenses", reason: "none of your devices was used for three days" } }).line).toBe(
      "None of your devices was used for three days",
    );
    expect(entryWords({ kind: "connector.connected", p: { provider: "Gmail", what: "read it and write drafts" } }).line).toBe("Read it and write drafts");
    expect(entryWords({ kind: "task.failed", p: { title: "Headphones", reason: "I got stuck" } }).line).toBe("I got stuck");
    // the connector entries hold what the card showed, as `what`
    expect(entryWords({ kind: "connector.sent", p: { to: "dr@example.com", what: "Cleaning next week" } })).toEqual({
      title: "Sent your email to dr@example.com",
      line: "Cleaning next week",
    });
    expect(entryWords({ kind: "connector.event", p: { what: "Dinner at Bar Alto", when: "Oct 16, 7:30 PM" } })).toEqual({
      title: "Added Dinner at Bar Alto to your calendar",
      line: "Oct 16, 7:30 PM",
    });
    // notes kept at once say how many
    expect(entryWords({ kind: "memory.added", p: { subject: "Maya", topic: "People", n: 3 } })).toEqual({
      title: "Kept 3 facts about Maya",
      line: "In People",
    });
    expect(entryWords({ kind: "memory.added", p: { topic: "People" } }).title).toBe("Kept a fact");
    expect(entryWords({ kind: "memory.deleted", p: { n: 2 } }).title).toBe("Forgot 2 facts");
    // the line says who took a fact out, and none when it is not known
    expect(entryWords({ kind: "memory.deleted", p: { subject: "Maya", reason: "asked" } }).line).toBe("You asked me to forget it");
    expect(entryWords({ kind: "memory.deleted", p: { subject: "Maya", reason: "outdated" } }).line).toBe("It wasn’t true anymore");
    expect(entryWords({ kind: "memory.deleted", p: { subject: "Maya", reason: "task" } }).line).toBe("I took it out while working on a task");
    expect(entryWords({ kind: "memory.deleted", p: { subject: "Maya", reason: "import" } }).line).toBe("I took it out while reading what you brought in");
    expect(entryWords({ kind: "memory.deleted", p: { subject: "Maya" } }).line).toBeUndefined();
    expect(entryWords({ kind: "memory.edited", p: { subject: "your address" } }).title).toBe("Updated a fact about your address");
    // the check of old hidden facts: a row for each fact, then a count for the rest; both say it is my judgement
    expect(entryWords({ kind: "memory.edited", p: { n: 4, reason: "unhid" } })).toEqual({
      title: "Un-hid 4 more facts",
      line: "I judged they weren’t sensitive",
    });
    expect(entryWords({ kind: "memory.edited", p: { subject: "Christian Dior", reason: "unhid" } })).toEqual({
      title: "Un-hid a fact about Christian Dior",
      line: "I judged it wasn’t sensitive",
    });
    expect(entryWords({ kind: "memory.edited", p: { reason: "unhid" } }).title).toBe("Un-hid a fact");
    expect(entryWords({ kind: "memory.edited", p: { n: 1, reason: "unhid" } })).toEqual({ title: "Un-hid 1 more fact", line: "I judged it wasn’t sensitive" });
  });
});

describe("a task that is going", () => {
  it("is its own title, with what it is doing under it, or that it waits for you", () => {
    expect(liveWords({ title: "Researching carry-on suitcases", state: "running", label: "Reading the airline’s page" })).toEqual({
      title: "Researching carry-on suitcases",
      line: "Reading the airline’s page",
    });
    expect(liveWords({ title: "Researching carry-on suitcases", state: "running" }).line).toBe("Working on it");
    expect(liveWords({ title: "Finding flights", state: "waiting", question: "Which airport?" })).toEqual({ title: "Finding flights", line: "Which airport?" });
    expect(liveWords({ title: "Finding flights", state: "waiting" }).line).toBe("Waiting for you");
  });

  it("keeps a long title within the limit", () => {
    const words = liveWords({ title: "Comparing a very long list of things that goes on and on and on", state: "running" });
    expect(words.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(words.title.endsWith("…")).toBe(true);
  });
});

describe("a task's title after its verb", () => {
  it("reads in the middle of a sentence: a title led by a verb is lower case there", () => {
    expect(entryWords({ kind: "task.finished", p: { title: "Comparing espresso machines" } }).title).toBe("Finished comparing espresso machines");
    // a browser opened with no title of its own is never called "your browser"
    expect(entryWords({ kind: "task.finished", p: { title: "Your browser" } }).title).toBe("Finished browsing the web");
    expect(entryWords({ kind: "task.failed", p: { title: "Booking flights" } }).title).toBe("Couldn’t finish booking flights");
    expect(entryWords({ kind: "task.stopped", p: { title: "Researching quiet keyboards" } }).title).toBe("Stopped researching quiet keyboards");
    expect(inSentence("Beijing flights")).toBe("Beijing flights");
    expect(inSentence("Lisbon flights")).toBe("Lisbon flights");
    expect(inSentence("Ring")).toBe("Ring");
    expect(inSentence(undefined)).toBeUndefined();
  });
});

describe("what counts", () => {
  it("is everything but the searches", () => {
    expect(JOURNAL_KINDS.filter((k) => !isNotable(k))).toEqual(["memory.recalled", "memory.missed"]);
    expect(thingsLine(14)).toBe("14 things");
    expect(thingsLine(1)).toBe("1 thing");
  });
});

describe("glyphs", () => {
  it("has one for every kind, for every platform", () => {
    for (const kind of JOURNAL_KINDS) {
      const g = GLYPHS[kind] as { ios: string; android: string; web: string };
      expect(g.ios && g.android && g.web, kind).toBeTruthy();
    }
    expect(Object.keys(GLYPHS)).toHaveLength(JOURNAL_KINDS.length);
  });
});

describe("a long param", () => {
  it("is cut after a whole word, never inside one, and the words around it stay", () => {
    const t = fit("Asked before ", "deleting the old receipts from the archive", "; you said no");
    expect(t).toBe("Asked before deleting the old…; you said no");
    // and never on a word that needs the next one
    expect(fit("Asked before ", "sending it to the whole team", "; you said no")).toBe("Asked before sending it…; you said no");
    expect(t.length).toBeLessThanOrEqual(TITLE_MAX);
  });

  it("cuts one long word (a domain) where it stands", () => {
    const t = fit("Checked ", "a-very-long-domain-name-that-never-ends.example.com");
    expect(t.startsWith("Checked a-very-long")).toBe(true);
    expect(t.endsWith("…")).toBe(true);
    expect(t.length).toBeLessThanOrEqual(TITLE_MAX);
  });
});
