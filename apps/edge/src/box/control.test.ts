// The record of who holds each browser (control.ts): what every answer, or the lack of one, makes of it, and which tasks it hands back.
import type { BrowserAnswer } from "@sylo/cli/context";
import { describe, expect, it } from "vitest";
import { Control, type ControlCall, holderOf, holdersOf } from "./control.ts";

const named = (holder: string | null): BrowserAnswer => ({ outcome: "done", text: JSON.stringify({ view: "x", holder }) });
const silent: BrowserAnswer = { outcome: "done", text: '{"view":"x"}' };
const lost: BrowserAnswer = { outcome: "lost" };
const gone: BrowserAnswer = { outcome: "refused", code: "not_found" };
const budget: BrowserAnswer = { outcome: "refused", code: "budget" };

function learned(control: Control, call: ControlCall, view: string, answer: BrowserAnswer, more: { older?: boolean } = {}): void {
  control.learn({ browser: "box", call, view, answer, older: more.older ?? false });
}

describe("what the browser says of who holds control", () => {
  it("reads a view, nobody, or nothing at all", () => {
    expect(holderOf('{"holder":"a"}')).toBe("a");
    expect(holderOf('{"holder":null}')).toBeNull();
    expect(holderOf('{"view":"a"}')).toBeUndefined();
    expect(holderOf('{"holder":3}')).toBeUndefined();
    expect(holderOf("not json")).toBeUndefined();
  });
});

describe("the record of a browser", () => {
  it("takes the holder the browser names, whoever the call named", () => {
    const control = new Control();
    learned(control, "sylo", "b", named("a"));
    expect(control.owner("box")).toEqual({ kind: "view", id: "a" });
    learned(control, "sylo", "a", named(null));
    expect(control.owner("box")).toEqual({ kind: "free" });
  });

  it("is the view that was given control when the browser says nothing, whatever held it before", () => {
    const control = new Control();
    learned(control, "person", "b", silent);
    expect(control.holder("box")).toBe("b");
  });

  it("keeps another view's hold through a silent take-back, and frees the record when the view that held it was the one named", () => {
    const control = new Control();
    learned(control, "person", "a", silent);
    learned(control, "sylo", "b", silent);
    expect(control.holder("box")).toBe("a");
    learned(control, "close", "b", silent);
    expect(control.holder("box")).toBe("a");
    learned(control, "sylo", "a", silent);
    expect(control.owner("box")).toEqual({ kind: "free" });
  });

  it("reads a silent take-back of a box before the views' line as control back, as it takes it from whoever held it", () => {
    const control = new Control();
    learned(control, "person", "a", silent);
    learned(control, "sylo", "b", silent, { older: true });
    expect(control.owner("box")).toEqual({ kind: "free" });
  });

  it("is unknown after a take-back that was lost or refused for its budget, and the views it may be are the holder and the view named", () => {
    for (const answer of [lost, budget]) {
      const control = new Control();
      learned(control, "person", "a", named("a"));
      learned(control, "sylo", "b", answer);
      expect(control.owner("box")).toEqual({ kind: "unknown", maybe: new Set(["a", "b"]) });
      expect([...control.candidates("box")].sort()).toEqual(["a", "b"]);
    }
  });

  it("leaves the record as it was when a hand-over is refused: nothing happened", () => {
    for (const answer of [gone, budget]) {
      const control = new Control();
      learned(control, "person", "a", named("a"));
      learned(control, "person", "c", answer);
      expect(control.owner("box")).toEqual({ kind: "view", id: "a" });
    }
    const free = new Control();
    learned(free, "person", "c", budget);
    expect(free.owner("box")).toEqual({ kind: "free" });
  });

  it("makes a missing view change nothing for others and free for itself, on a take-back or close", () => {
    const control = new Control();
    learned(control, "person", "a", named("a"));
    learned(control, "sylo", "b", gone);
    expect(control.holder("box")).toBe("a");
    learned(control, "close", "a", gone);
    expect(control.owner("box")).toEqual({ kind: "free" });
  });

  it("narrows an unknown record by a silent answer, and is free when no view can be the holder", () => {
    const control = new Control();
    learned(control, "person", "a", named("a"));
    learned(control, "sylo", "b", lost);
    learned(control, "sylo", "b", silent);
    expect(control.candidates("box")).toEqual(["a"]);
    expect(control.unsure("box")).toBe(true);
    learned(control, "close", "a", silent);
    expect(control.owner("box")).toEqual({ kind: "free" });
  });

  it("an unknown record a view's hand-over was lost on is that view only, and the box naming the holder settles it", () => {
    const control = new Control();
    learned(control, "person", "c", lost);
    expect(control.candidates("box")).toEqual(["c"]);
    learned(control, "sylo", "c", named(null));
    expect(control.owner("box")).toEqual({ kind: "free" });
  });
});

describe("the tasks to hand back", () => {
  const taken = (): Control => {
    const control = new Control();
    control.hold("run-1", "box");
    control.hold("run-2", "box");
    return control;
  };
  const runs: Record<string, string> = { a: "run-1", b: "run-2" };
  const runOf = (view: string): string | undefined => runs[view];

  it("hands back every held task but the holder's, once", () => {
    const control = taken();
    learned(control, "sylo", "b", named("a"));
    expect(control.settle("box", runOf)).toEqual(["run-2"]);
    expect(control.settle("box", runOf)).toEqual([]);
    learned(control, "sylo", "a", named(null));
    expect(control.settle("box", runOf)).toEqual(["run-1"]);
  });

  it("hands back nothing while the holder isn't known", () => {
    const control = taken();
    learned(control, "sylo", "b", lost);
    expect(control.settle("box", runOf)).toEqual([]);
    learned(control, "sylo", "a", named(null));
    expect(control.settle("box", runOf)).toEqual(["run-1", "run-2"]);
  });

  it("forgets a task that ended or was answered in words, and the tasks of a browser that went", () => {
    const control = taken();
    control.hold("run-3", "chrome");
    control.forget("run-1");
    control.reset("chrome");
    learned(control, "sylo", "a", named(null));
    expect(control.settle("box", runOf)).toEqual(["run-2"]);
    expect(control.isHeld("run-3")).toBe(false);
  });

  it("keeps each browser's record apart", () => {
    const control = new Control();
    control.learn({ browser: "chrome", call: "person", view: "c", answer: named("c"), older: false });
    expect(control.owner("box")).toEqual({ kind: "free" });
    expect(control.holder("chrome")).toBe("c");
  });
});

describe("the records of a box that holds control per window", () => {
  const held = (holders: Record<string, string>): BrowserAnswer => ({ outcome: "done", text: JSON.stringify({ view: "x", holder: null, holders }) });
  const takeOn = (control: Control, window: string, view: string, holders: Record<string, string>): void =>
    control.learn({ browser: `box:${window}`, call: "person", view, answer: held(holders), older: false });
  const runs: Record<string, string> = { a: "run-1", b: "run-1", c: "run-2" };
  const runOf = (view: string): string | undefined => runs[view];

  it("reads the windows held after a call", () => {
    expect(holdersOf('{"holders":{"w1":"a","w2":"b"}}')).toEqual(
      new Map([
        ["w1", "a"],
        ["w2", "b"],
      ]),
    );
    expect(holdersOf('{"holders":{}}')).toEqual(new Map());
    expect(holdersOf('{"holder":"a"}')).toBeUndefined();
    expect(holdersOf('{"holders":{"w1":3}}')).toBeUndefined();
    expect(holdersOf('{"holders":["a"]}')).toBeUndefined();
    expect(holdersOf("not json")).toBeUndefined();
  });

  it("moves one window's holder and no other's", () => {
    const control = new Control();
    takeOn(control, "w1", "a", { w1: "a" });
    takeOn(control, "w2", "c", { w1: "a", w2: "c" });
    takeOn(control, "w1", "b", { w1: "b", w2: "c" });
    expect(control.owner("box:w1")).toEqual({ kind: "view", id: "b" });
    expect(control.owner("box:w2")).toEqual({ kind: "view", id: "c" });
    expect(control.owner("box")).toEqual({ kind: "free" });
  });

  it("frees a window the answer does not name, and learns an unknown window's holder from it", () => {
    const control = new Control();
    takeOn(control, "w1", "a", { w1: "a" });
    control.learn({ browser: "box:w2", call: "person", view: "c", answer: { outcome: "lost" }, older: false });
    expect(control.unsure("box:w2")).toBe(true);
    control.learn({ browser: "box:w1", call: "sylo", view: "a", answer: held({ w2: "c" }), older: false });
    expect(control.owner("box:w1")).toEqual({ kind: "free" });
    expect(control.owner("box:w2")).toEqual({ kind: "view", id: "c" });
  });

  it("hands back a task only when its own window's record is known and names no view of it", () => {
    const control = new Control();
    control.hold("run-1", "box:w1");
    control.hold("run-2", "box:w2");
    takeOn(control, "w1", "a", { w1: "a" });
    takeOn(control, "w2", "c", { w1: "a", w2: "c" });
    // task 2's take settles nothing of task 1
    expect(control.settle("box:w2", runOf)).toEqual([]);
    expect(control.isHeld("run-1")).toBe(true);
    // a lost call on w2 leaves its record unknown: its task is not handed back, task 1 stays held for its holder
    control.learn({ browser: "box:w2", call: "sylo", view: "c", answer: { outcome: "lost" }, older: false });
    // (the answer that was lost is not the truth of w1: the record of w1 stays as it was)
    expect(control.settle("box:w2", runOf)).toEqual([]);
    // the holder of w1 gave it up in an answer that names w2's holder again: task 1 alone goes back
    control.learn({ browser: "box:w1", call: "sylo", view: "a", answer: held({ w2: "c" }), older: false });
    expect(control.settle("box:w1", runOf)).toEqual(["run-1"]);
    expect(control.isHeld("run-2")).toBe(true);
  });

  it("forgets every window with the box", () => {
    const control = new Control();
    control.hold("run-1", "box:w1");
    takeOn(control, "w1", "a", { w1: "a" });
    control.reset("box");
    expect(control.browsers()).toEqual([]);
    expect(control.isHeld("run-1")).toBe(false);
  });
});

describe("the records of the person's own Chrome", () => {
  const held = (holders: Record<string, string>): BrowserAnswer => ({ outcome: "done", text: JSON.stringify({ view: "x", holder: null, holders }) });
  const runs: Record<string, string> = { a: "run-1", c: "run-2" };
  const runOf = (view: string): string | undefined => runs[view];

  it("is one record per window once an answer carries holders, and one record for the Chrome until then", () => {
    const control = new Control();
    control.learn({ browser: "chrome:w1", call: "person", view: "a", answer: named("a"), older: false });
    // without holders every window is the one record
    expect(control.holder("chrome:w2")).toBe("a");
    expect(control.holder("chrome")).toBe("a");
    control.learn({ browser: "chrome:w2", call: "person", view: "c", answer: held({ w1: "a", w2: "c" }), older: false });
    expect(control.holder("chrome:w1")).toBe("a");
    expect(control.holder("chrome:w2")).toBe("c");
    expect([...control.browsers()].sort()).toEqual(["chrome:w1", "chrome:w2"]);
  });

  it("settles no task of another window, and hands a window's task back when its own record is free", () => {
    const control = new Control();
    control.hold("run-1", "chrome:w1");
    control.hold("run-2", "chrome:w2");
    control.learn({ browser: "chrome:w1", call: "person", view: "a", answer: held({ w1: "a" }), older: false });
    control.learn({ browser: "chrome:w2", call: "person", view: "c", answer: held({ w1: "a", w2: "c" }), older: false });
    expect(control.settle("chrome:w2", runOf)).toEqual([]);
    control.learn({ browser: "chrome:w1", call: "sylo", view: "a", answer: held({ w2: "c" }), older: false });
    expect(control.settle("chrome:w1", runOf)).toEqual(["run-1"]);
    expect(control.isHeld("run-2")).toBe(true);
  });

  it("keeps the record of the view on no window (the first window) when another window's answer names its holders, and settles none of its task", () => {
    const control = new Control();
    control.hold("run-1", "chrome");
    control.learn({
      browser: "chrome",
      call: "person",
      view: "a",
      answer: { outcome: "done", text: JSON.stringify({ view: "a", holder: "a", holders: {} }) },
      older: false,
    });
    control.hold("run-2", "chrome:w2");
    // (the extension's holders name windows only: the view held on no window is left out of them)
    control.learn({ browser: "chrome:w2", call: "person", view: "c", answer: held({ w2: "c" }), older: false });
    expect(control.holder("chrome")).toBe("a");
    expect(control.holder("chrome:w2")).toBe("c");
    expect(control.settle("chrome:w2", runOf)).toEqual([]);
    expect(control.isHeld("run-1")).toBe(true);
    control.learn({
      browser: "chrome",
      call: "sylo",
      view: "a",
      answer: { outcome: "done", text: JSON.stringify({ view: "a", holder: null, holders: { w2: "c" } }) },
      older: false,
    });
    expect(control.settle("chrome", runOf)).toEqual(["run-1"]);
    expect(control.isHeld("run-2")).toBe(true);
  });

  it("settles the Chrome's tasks apart from the box's", () => {
    const control = new Control();
    control.hold("run-1", "chrome:w1");
    control.hold("run-2", "box:w1");
    expect(control.settle("box:w1", runOf)).toEqual(["run-2"]);
    expect(control.isHeld("run-1")).toBe(true);
  });
});
