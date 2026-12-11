import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";
import { EMPTY_BOOK, type EndedRun, type GoingRun, heard, type RunBook } from "../things/runs";
import { appCardOf, spoken } from "./app-card";
import { startedRows } from "./started";

const going = (over: Partial<GoingRun> & Pick<GoingRun, "runId">): GoingRun => ({
  title: "Habit tracker",
  startedAt: 1000,
  beats: [],
  thread: null,
  state: "running",
  stop: { kind: "none" },
  ...over,
});
const ended = (over: Partial<EndedRun> & Pick<EndedRun, "runId">): EndedRun => ({
  title: "Habit tracker",
  startedAt: 1000,
  beats: [],
  thread: null,
  ending: "done",
  endedAt: 5000,
  stopSent: false,
  ...over,
});
const book = (g: GoingRun[], e: EndedRun[] = []): RunBook => ({ going: g, ended: e });

describe("the app card of a task that is making an app", () => {
  test("a row carries the app its run named, and a task with none stays a chip", () => {
    const rows = startedRows(
      book([going({ runId: "a", app: { id: "a-habits", state: "building" } }), going({ runId: "b", startedAt: 2000, title: "Flights" })], []),
      null,
    );
    expect(rows.map((row) => row.started?.app)).toEqual([{ id: "a-habits", state: "building" }, undefined]);
  });

  test("an ended run keeps its app as it stood at the end", () => {
    const rows = startedRows(book([], [ended({ runId: "a", app: { id: "a-habits", state: "installed" } })]), null);
    expect(rows[0]?.started?.app).toEqual({ id: "a-habits", state: "installed" });
  });

  test("building and failed open the task, installed opens the app", () => {
    expect(appCardOf({ id: "a-habits", state: "building" }, "Habit tracker").open).toBeUndefined();
    expect(appCardOf({ state: "failed", why: "No app was made" }, "Habit tracker").open).toBeUndefined();
    expect(appCardOf({ id: "a-habits", state: "installed" }, "Habit tracker", "Habits")).toEqual({
      name: "Habits",
      state: "installed",
      open: "/apps/a-habits",
    });
  });

  test("the name is the installed app's, else its id as words, else the task's", () => {
    expect(appCardOf({ id: "a-habit-tracker", state: "building" }, "Task title").name).toBe("Habit tracker");
    expect(appCardOf({ id: "a-habit-tracker", state: "installed" }, "Task title", "Habit Tracker").name).toBe("Habit Tracker");
    expect(appCardOf({ state: "building" }, "Making a habit tracker").name).toBe("Making a habit tracker");
    expect(spoken("a-my_app.v2")).toBe("My app v2");
  });

  test("a failure carries the server's reason", () => {
    expect(appCardOf({ id: "a-habits", state: "failed", why: "It was stopped before the app was installed" }, "x").why).toBe(
      "It was stopped before the app was installed",
    );
  });

  test("the run book keeps the app through updates and into the end", () => {
    const run: Run = { runId: "r", title: "Habit tracker", state: "running", startedAt: 1 };
    let held = heard(EMPTY_BOOK, { kind: "run_start", run }, 1);
    expect(held.going[0]?.app).toBeUndefined();
    held = heard(held, { kind: "run_update", run: { ...run, app: { id: "a-habits", state: "building" } } }, 2);
    expect(held.going[0]?.app).toEqual({ id: "a-habits", state: "building" });
    held = heard(held, { kind: "run_update", run: { ...run, app: { id: "a-habits", state: "installed" } } }, 3);
    expect(held.going[0]?.app?.state).toBe("installed");
    held = heard(held, { kind: "run_end", run: { ...run, app: { id: "a-habits", state: "installed" } }, outcome: "done", at: 4 }, 4);
    expect(held.going).toEqual([]);
    expect(held.ended[0]?.app).toEqual({ id: "a-habits", state: "installed" });
  });
});
