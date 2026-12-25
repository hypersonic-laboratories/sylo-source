import { describe, expect, it } from "vitest";
import { ContactAsks, type ContactView } from "./contact-asks.ts";
import { feedReplayMarkOf } from "./feed-access.ts";
import { OutsideMet, OutsideReplies, type OutsideStorage, RESTATED_KEY } from "./outside-met.ts";
import { remoteMarkOf } from "./remote-commands.ts";

interface Made {
  readonly held: Map<string, unknown>;
  readonly outside: OutsideMet;
  readonly tracked: OutsideReplies;
  readonly restated: OutsideReplies;
  readonly asks: ContactAsks;
}

function made(): Made {
  const held = new Map<string, unknown>();
  const kv: OutsideStorage = {
    get: (key) => held.get(key),
    put: (key, value) => void held.set(key, value),
    delete: (key) => held.delete(key),
    list: ({ prefix }) => [...held].filter(([key]) => key.startsWith(prefix)),
  };
  const [outside, tracked, restated] = [new OutsideMet(kv), new OutsideReplies(kv), new OutsideReplies(kv, RESTATED_KEY)];
  return { held, outside, tracked, restated, asks: new ContactAsks(kv, outside, { replies: tracked, restated }) };
}

const view = (parts: Partial<ContactView> = {}): ContactView => ({ notes: false, runs: [], seqs: [], ...parts });
const rests = (parts: object = {}) => ({ outside: false, runs: [], ranges: [], ...parts });

describe("whether a message to a contact waits for a yes", () => {
  it("does for work with any mark, one that can't be read, or no proof of a clean start, and not for clean work", () => {
    const { held, outside, asks } = made();
    expect(asks.asks("work", true)).toBe(false);
    expect(asks.asks("work", false)).toBe(true);
    outside.mark("read");
    outside.mark(feedReplayMarkOf("saw"));
    outside.mark(remoteMarkOf("coded"));
    asks.mark("told");
    asks.mark(feedReplayMarkOf("shown"));
    held.set("memory-search.outside:torn", "torn");
    for (const work of ["read", "saw", "coded", "told", "shown", "torn"]) {
      expect(asks.asks(work, true)).toBe(true);
    }
  });

  it("marks for this ask alone, takes a mark away only where it made it, and forgets it with the work", () => {
    const { outside, asks } = made();
    const undo = asks.mark("task");
    asks.mark("task")();
    expect(asks.asks("task", true)).toBe(true);
    expect([outside.met("task"), outside.clean("task")]).toEqual([false, true]);
    undo();
    expect(asks.asks("task", true)).toBe(false);
    asks.mark("task");
    asks.mark(feedReplayMarkOf("task"));
    asks.drop("task");
    expect(asks.asks("task", true)).toBe(false);
  });

  it("does not for a mark a clean routine's words made, until anything else marks the work; every other reader has the mark all along", () => {
    const { outside, asks } = made();
    outside.excusing("task", () => outside.mark("task"));
    expect([outside.met("task"), asks.asks("task", true), asks.settled("task")]).toEqual([true, false, false]);
    outside.excusing("task", () => outside.readStore("task"));
    expect(asks.asks("task", true)).toBe(false);
    outside.readStore("task");
    expect([outside.met("task"), asks.asks("task", true), asks.settled("task")]).toEqual([true, true, true]);
    // What is excused after a mark that counts takes nothing from it.
    outside.excusing("task", () => outside.mark("task"));
    expect(asks.asks("task", true)).toBe(true);
    // Nor does one that only this ask made.
    outside.excusing("other", () => outside.mark("other"));
    asks.mark("other");
    expect([asks.asks("other", true), asks.settled("other")]).toEqual([true, true]);
  });

  it("counts an excused mark that a sweep dropped", () => {
    const { outside, asks } = made();
    outside.excusing("old", () => outside.mark("old"));
    for (let n = 0; n < 2000; n += 1) {
      outside.mark(`work-${n}`);
    }
    expect([outside.swept("old"), asks.asks("old", true)]).toEqual([true, true]);
  });
});

describe("the words in view", () => {
  it("count from a run not known to be clean: one that ended marked, one marked work started, one still going, one never heard of", () => {
    const { outside, asks } = made();
    outside.mark("read");
    asks.mark("told");
    asks.ended("clean", true);
    asks.ended("read", true);
    asks.ended("told", true);
    asks.ended("child", false);
    expect(asks.inView(view({ runs: ["clean"] }), false)).toBe(false);
    for (const run of ["read", "told", "child", "going"]) {
      expect(asks.inView(view({ runs: ["clean", run] }), false)).toBe(true);
    }
  });

  it("count from an email's heads-up and from replayed work, as that work says for this ask", () => {
    const { asks } = made();
    expect(asks.inView(view({ notes: true }), false)).toBe(true);
    expect(asks.inView(view({ work: true }), false)).toBe(true);
    expect(asks.inView(view({ work: true, asks: false }), false)).toBe(false);
    expect(asks.inView(view({ work: false, asks: true }), false)).toBe(true);
  });

  it("count from a reply of a turn that was handed them, and from one that only saw them for a task alone", () => {
    const { tracked, outside, asks } = made();
    asks.mark("handed");
    asks.replied("handed", 1);
    asks.mark(feedReplayMarkOf("saw"));
    asks.replied("saw", 2);
    asks.replied("clean", 3);
    outside.mark("read");
    tracked.note(4);
    asks.replied("read", 4);
    asks.wrote(5);
    const counted = (seq: number) => [false, true].map((task) => asks.inView(view({ seqs: [seq] }), task));
    expect([1, 2, 3, 4, 5].map(counted)).toEqual([
      [true, true],
      [false, true],
      [false, false],
      [true, true],
      [true, true],
    ]);
  });

  it("do not count from a reply the outside records hold only for a clean routine's words", () => {
    const { tracked, restated, outside, asks } = made();
    outside.excusing("turn", () => outside.readStore("turn"));
    tracked.note(1);
    asks.replied("turn", 1);
    expect(asks.inView(view({ seqs: [1] }), true)).toBe(false);
    outside.excusing(feedReplayMarkOf("saw"), () => outside.mark(feedReplayMarkOf("saw")));
    restated.note(2);
    asks.replied("saw", 2);
    expect(asks.inView(view({ seqs: [2] }), true)).toBe(false);
  });

  it("count from a reply the outside records hold from before this one was kept", () => {
    const { tracked, restated, asks } = made();
    tracked.note(1);
    restated.note(2);
    const counted = (seq: number) => [false, true].map((task) => asks.inView(view({ seqs: [seq] }), task));
    expect([1, 2].map(counted)).toEqual([
      [true, true],
      [false, true],
    ]);
    expect([false, true].map((task) => asks.restsOn(rests({ ranges: [{ lo: 2, hi: 2 }] }), task))).toEqual([false, true]);
  });

  it("may count from a note this ask's own list let go for its room, which a search asks after", () => {
    const { asks } = made();
    const at = (seq: number, thread: string) => [{ lo: seq, hi: seq, thread }];
    for (let chat = 1; chat <= 200; chat += 1) {
      asks.wrote(chat, `side-${chat}`);
    }
    expect(asks.inView(view({ seqs: [1] }), false)).toBe(false);
    expect(asks.forgot(at(1, "side-1"), false)).toBe(true);
    expect(asks.inView(view({ seqs: [200] }), false)).toBe(true);
    expect(asks.forgot(at(200, "side-200"), false)).toBe(false);
    expect(asks.forgot([], true)).toBe(false);
  });

  it("count in the Journal's lines as they do in the chat", () => {
    const { tracked, asks } = made();
    asks.ended("clean", true);
    tracked.note(4);
    asks.wrote(5);
    expect(asks.restsOn(rests({ runs: ["clean"], ranges: [{ lo: 1, hi: 3 }] }), true)).toBe(false);
    expect(asks.restsOn(rests({ outside: true }), false)).toBe(true);
    expect(asks.restsOn(rests({ runs: ["child"] }), false)).toBe(true);
    expect(asks.restsOn(rests({ ranges: [{ lo: 4, hi: 4 }] }), false)).toBe(true);
    expect(asks.restsOn(rests({ ranges: [{ lo: 5, hi: 9 }] }), false)).toBe(true);
  });
});
