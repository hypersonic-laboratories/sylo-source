// Jobs on the computer (the browser-box spec, rules 195 and 196): the answers the box gives and how strictly they are read.
import { describe, expect, it } from "vitest";
import { MAX_COMPUTER_JOB_TAIL, readBoxComputerJobStarted, readBoxComputerJobs } from "./ops.ts";

describe("a job's start", () => {
  it("is its id, alone", () => {
    expect(readBoxComputerJobStarted('{"job":"j1-0a1b2c"}')).toBe("j1-0a1b2c");
    expect(readBoxComputerJobStarted('{"job":"j123456-ffffff"}')).toBe("j123456-ffffff");
  });

  it("is read from nothing else", () => {
    for (const text of [
      '{"job":"j1"}',
      '{"job":"j0-0a1b2c"}',
      '{"job":"1-0a1b2c"}',
      '{"job":"j1234567-0a1b2c"}',
      '{"job":"j1-0A1B2C"}',
      '{"job":"j1-0a1b2"}',
      '{"job":"../j1-0a1b2c"}',
      '{"job":"j1-0a1b2c","pid":4}',
      '{"jobs":"j1-0a1b2c"}',
      "[]",
      "j1-0a1b2c",
    ]) {
      expect(readBoxComputerJobStarted(text), text).toBeUndefined();
    }
  });
});

describe("a listing of jobs", () => {
  const running = { id: "j1-0a1b2c", state: "running", ms: 1200, tail: "building\n" };
  const ended = { id: "j2-0a1b2c", state: "ended", ms: 40, exit: 3, tail: "" };
  const stopped = { id: "j3-0a1b2c", state: "stopped", ms: 9, tail: "x" };

  it("reads the three states, an exit code only with the one that ended", () => {
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [running, ended, stopped] }))).toEqual([running, ended, stopped]);
    expect(readBoxComputerJobs('{"jobs":[]}')).toEqual([]);
  });

  it("refuses an exit code on a job that did not end, or none on one that did", () => {
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...running, exit: 0 }] }))).toBeUndefined();
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...stopped, exit: 0 }] }))).toBeUndefined();
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ id: "j2-0a1b2c", state: "ended", ms: 40, tail: "" }] }))).toBeUndefined();
  });

  it("refuses an exit code past a byte, a state of no name, an id of no shape, and a time that is not a whole number", () => {
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...ended, exit: 256 }] }))).toBeUndefined();
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...running, state: "paused" }] }))).toBeUndefined();
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...running, id: "job1" }] }))).toBeUndefined();
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...running, ms: 1.5 }] }))).toBeUndefined();
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...running, ms: -1 }] }))).toBeUndefined();
  });

  it("refuses a tail past its most, in code points, and one that is not well formed", () => {
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...running, tail: "é".repeat(MAX_COMPUTER_JOB_TAIL) }] }))).toHaveLength(1);
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...running, tail: "é".repeat(MAX_COMPUTER_JOB_TAIL + 1) }] }))).toBeUndefined();
    expect(readBoxComputerJobs(`{"jobs":[{"id":"j1-0a1b2c","state":"running","ms":1,"tail":"\\ud800"}]}`)).toBeUndefined();
  });

  it("refuses more than eight jobs, a member it does not know, and a listing that is not one", () => {
    expect(readBoxComputerJobs(JSON.stringify({ jobs: Array.from({ length: 9 }, (_, n) => ({ ...running, id: `j${n + 1}` })) }))).toBeUndefined();
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [{ ...running, pid: 4 }] }))).toBeUndefined();
    expect(readBoxComputerJobs(JSON.stringify({ jobs: [], more: 1 }))).toBeUndefined();
    expect(readBoxComputerJobs("{}")).toBeUndefined();
  });
});
