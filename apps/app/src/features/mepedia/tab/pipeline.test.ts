import { describe, expect, it } from "vitest";

import type { PageEntry } from "../pages/source";
import { DEMO_JOBS } from "./fixture";
import { factStateOf, jobRunning, jobTitle, PHASES, stepsOf, updatingOver, waitingLine, withState } from "./pipeline";

const page = { id: "p", name: "Lisbon" } as PageEntry;

describe("where a fact stands", () => {
  it("a fact on a page is on it, one with no page is kept", () => {
    expect(factStateOf({ page })).toBe("onPage");
    expect(factStateOf({})).toBe("kept");
  });
  it("a fact a source marks waiting waits, whatever page it is filed to", () => {
    expect(factStateOf({ page, waiting: true })).toBe("waiting");
    expect(factStateOf({ waiting: true })).toBe("waiting");
  });
  it("withState adds the state and keeps the fact", () => {
    const fact = { key: "k", lineId: "l", text: "t", at: 1, sensitive: false, page };
    expect(withState(fact)).toEqual({ ...fact, state: "onPage" });
  });
});

describe("the home line", () => {
  it("counts the facts waiting for tonight, and is silent for none", () => {
    expect(waitingLine(48)).toBe("48 facts waiting for tonight's update");
    expect(waitingLine(1)).toBe("1 fact waiting for tonight's update");
    expect(waitingLine(1234)).toBe("1,234 facts waiting for tonight's update");
    expect(waitingLine(0)).toBeUndefined();
  });
});

describe("the update job", () => {
  it("has four steps in order: Reading, Planning, Writing, Done", () => {
    expect(PHASES).toEqual(["reading", "planning", "writing", "done"]);
  });
  it("shows the steps before it past, the one it is on with how far, the rest next", () => {
    expect(stepsOf(DEMO_JOBS.writing).map((s) => s.state)).toEqual(["past", "past", "on", "next"]);
    expect(stepsOf(DEMO_JOBS.writing)[2]?.fill).toBeCloseTo(7 / 20);
    expect(stepsOf(DEMO_JOBS.reading).map((s) => s.state)).toEqual(["on", "next", "next", "next"]);
  });
  it("is all past once done", () => {
    expect(stepsOf(DEMO_JOBS.done).every((s) => s.state === "past")).toBe(true);
  });
  it("clamps how far a step is", () => {
    expect(stepsOf({ phase: "planning", progress: 4 })[1]?.fill).toBe(1);
    expect(stepsOf({ phase: "planning", progress: -1 })[1]?.fill).toBe(0);
  });
  it("is titled by what it is doing", () => {
    expect(jobTitle("writing")).toBe("Updating Mepedia");
    expect(jobTitle("done")).toBe("Mepedia is up to date");
  });
  it("says what it did in the words the import view and Tasks use", () => {
    expect(DEMO_JOBS.planning.detail).toBe("Choosing pages for 619 facts");
    expect(DEMO_JOBS.writing.detail).toBe("Writing 20 pages · 7 of 20 done");
    expect(DEMO_JOBS.done.detail).toBe("Updated 20 pages from 619 facts");
  });
});

describe("a page's Updating… ends", () => {
  it("with the job it started, once that job was seen running and has finished", () => {
    expect(updatingOver({ sawRunning: true, running: false, waitingAtPress: 3, waiting: 3 })).toBe(true);
    expect(updatingOver({ sawRunning: true, running: true, waitingAtPress: 3, waiting: 3 })).toBe(false);
  });
  it("not before the job has started (the press comes first), but when the page's waiting facts change", () => {
    expect(updatingOver({ sawRunning: false, running: false, waitingAtPress: 3, waiting: 3 })).toBe(false);
    expect(updatingOver({ sawRunning: false, running: false, waitingAtPress: 3, waiting: 0 })).toBe(true);
    expect(updatingOver({ sawRunning: false, running: true, waitingAtPress: 3, waiting: 5 })).toBe(true);
  });
  it("a job that is done is not running", () => {
    expect(jobRunning(null)).toBe(false);
    expect(jobRunning({ phase: "writing" })).toBe(true);
    expect(jobRunning({ phase: "done" })).toBe(false);
  });
});
