import { describe, expect, it } from "vitest";
import { CommandJobs, JOB_MAX_MS } from "./command-jobs.ts";

const SEARCH = { namespace: "web", action: "search" } as const;
const RUN = { namespace: "computer", action: "run" } as const;

describe("the commands a turn went on without", () => {
  it("run from the handler's start to its end, and the object is busy and shows work while one does", () => {
    const jobs = new CommandJobs(() => 0);
    expect(jobs.running).toBe(false);
    const searched = jobs.begin(SEARCH, false);
    const ran = jobs.begin(RUN, false);
    expect([jobs.running, jobs.shown()]).toEqual([true, [SEARCH, RUN]]);
    searched();
    expect(jobs.shown()).toEqual([RUN]);
    ran();
    ran();
    expect([jobs.running, jobs.shown()]).toEqual([false, []]);
  });

  it("keep the object busy but show nothing for a turn kept from the person's sight", () => {
    const jobs = new CommandJobs(() => 0);
    jobs.begin(RUN, true);
    expect([jobs.running, jobs.shown()]).toEqual([true, []]);
  });

  it("stop counting a handler that never ends after the longest time, so it holds nothing awake for good", () => {
    let now = 0;
    const jobs = new CommandJobs(() => now);
    jobs.begin(RUN, false);
    now = JOB_MAX_MS - 1;
    expect(jobs.running).toBe(true);
    now = JOB_MAX_MS;
    expect([jobs.running, jobs.shown()]).toEqual([false, []]);
  });

  it("are all forgotten with the keys, and an end heard later is harmless", () => {
    const jobs = new CommandJobs(() => 0);
    const ended = jobs.begin(RUN, false);
    jobs.forget();
    expect(jobs.running).toBe(false);
    expect(() => ended()).not.toThrow();
  });
});
