// Setup keeps the page it is on, so the quit and reopen macOS forces after Screen Recording or Full Disk Access comes back to the same page.
import { describe, expect, it } from "vitest";

import { closing, inProgress, parseProgress, progressFor, SETUP_STEPS, type SetupNeeds, startAt, stepsFor } from "./setup-progress";

describe("the page setup keeps", () => {
  it("is every page after the first, and nothing for the first, which starts over", () => {
    expect(SETUP_STEPS.map((_, at) => progressFor(at))).toEqual([undefined, "permissions", "folders", "done"]);
    expect(progressFor(-3)).toBeUndefined();
    expect(progressFor(99)).toBe("done");
  });

  it("opens on the page that was kept, and on the first when nothing was or it was finished", () => {
    expect(startAt("permissions")).toBe(1);
    expect(startAt("folders")).toBe(2);
    expect(startAt("done")).toBe(3);
    expect(startAt(undefined)).toBe(0);
    expect(startAt("finished")).toBe(0);
  });

  it("round-trips: leaving on a page and coming back lands on the same page", () => {
    for (let at = 1; at < SETUP_STEPS.length; at += 1) expect(startAt(progressFor(at))).toBe(at);
  });

  it("is part-way unless there is nothing or it was finished", () => {
    expect(["permissions", "folders", "done"].map((one) => inProgress(parseProgress(one)))).toEqual([true, true, true]);
    expect(inProgress(undefined)).toBe(false);
    expect(inProgress("finished")).toBe(false);
  });

  it("reads back only a value it wrote", () => {
    expect(["permissions", "folders", "done", "finished"].map(parseProgress)).toEqual(["permissions", "folders", "done", "finished"]);
    // the third page was the apps page: a value kept by an earlier build opens the folders page
    expect(parseProgress("apps")).toBe("folders");
    for (const other of ["intro", "", "later", 2, null, undefined, {}]) expect(parseProgress(other), String(other)).toBeUndefined();
  });
});

describe("closing setup", () => {
  it("finishes only on the last page; anywhere else it is later, and not forced open again at launch", () => {
    expect(SETUP_STEPS.map(closing)).toEqual(["later", "later", "later", "finished"]);
  });
});

describe("the pages setup shows", () => {
  const NOTHING: SetupNeeds = { linked: false, permissionsOk: false };

  it("is three on a Mac with nothing done", () => {
    expect(stepsFor(NOTHING)).toEqual(["intro", "permissions", "done"]);
  });

  it("leaves out what is done: a Mac that lost only its link, with the permission granted, is two pages", () => {
    expect(stepsFor({ linked: false, permissionsOk: true })).toEqual(["intro", "done"]);
    expect(stepsFor({ ...NOTHING, permissionsOk: true })).toEqual(["intro", "done"]);
  });

  it("has no first page for a Mac already linked, and always has the last", () => {
    expect(stepsFor({ ...NOTHING, linked: true })).toEqual(["permissions", "done"]);
    expect(stepsFor({ linked: true, permissionsOk: true })).toEqual(["done"]);
  });

  it("keeps and finds a page among the pages that are shown, never by the number it has in the full four", () => {
    const steps = stepsFor({ ...NOTHING, permissionsOk: true });
    expect(progressFor(1, steps)).toBe("done");
    expect(startAt("folders", steps)).toBe(1);
    // a page kept that isn't needed any more (the permission was granted meanwhile) opens on the next one that is
    expect(startAt("permissions", steps)).toBe(1);
    expect(startAt("permissions", ["intro", "done"])).toBe(1);
    // the first page of what is shown starts over, whatever it is
    expect(progressFor(0, ["permissions", "done"])).toBeUndefined();
    expect(startAt("finished", steps)).toBe(0);
    for (let at = 1; at < steps.length; at += 1) expect(startAt(progressFor(at, steps), steps)).toBe(at);
  });
});
