// The bell on a title (owner test, header 3: a task titled "Checking LinkedIn notifications 🔔" sat in the tasks sheet). Whatever surface a model's title
// reaches, it comes out as the words alone: a task's row, page, helper, status and receipt, a side chat's name, a routine's row and its day on Today.
// The surfaces that draw a title in a component are held to `titleWords` by title-surfaces.guard.test.ts; here the title travels the real models.
import { describe, expect, test } from "vitest";

import { titleWords } from "../../fx/plain-title";
import { helpersFor } from "../background/model";
import { statusLabel, taskFromDetail, taskIn } from "../background/task";
import { liveRoutinesView } from "../routines/model";
import { shownThread } from "../sidechats/kept";
import { liveDay } from "../today/live-day";
import { spokenThing } from "./derive";
import { liveThings } from "./live-model";
import { thingTitle } from "./run-title";
import { EMPTY_BOOK, heard, restored } from "./runs";
import type { Thing } from "./types";

const BELL = "Checking LinkedIn notifications 🔔";
const CLEAN = "Checking LinkedIn notifications";
const NOW = 1_700_000_000_000;
const run = (over: Record<string, unknown> = {}) => ({
  runId: "r1",
  title: BELL,
  state: "running" as const,
  startedAt: NOW,
  kind: "browser" as const,
  ...over,
});
const NONE = new Map();

describe("the bell on a task's title comes out clean on every surface", () => {
  test("a run the chat hears: its row in the tasks sheet and tab, its page, its helper and its status", () => {
    const going = heard(EMPTY_BOOK, { kind: "run_start", run: run() }, NOW);
    const [row] = liveThings(going, new Map(), "Sylo");
    expect(row?.title).toBe(CLEAN);
    expect(thingTitle(row as Thing)).toBe(CLEAN);
    expect(spokenThing(row as Thing, "In progress", "")).toContain(CLEAN);
    expect(spokenThing(row as Thing, "In progress", "")).not.toMatch(/🔔/u);
    const task = taskIn(going, NONE, "r1", new Map());
    expect(task?.title).toBe(CLEAN);
    expect(task && statusLabel(task)).toBe(`${CLEAN}, ${"running"}`);
    expect(helpersFor(going, NONE, null).working[0]?.title).toBe(CLEAN);
    // a run that ended, and a bell on a run's title as the hearing changes
    const ended = heard(going, { kind: "run_end", run: run(), outcome: "done", at: NOW + 1000 }, NOW + 1000);
    expect(liveThings(ended, new Map(), "Sylo")[0]?.title).toBe(CLEAN);
    expect(helpersFor(ended, NONE, null).finished[0]?.title).toBe(CLEAN);
  });

  test("a run read back from your Sylo's record, and its detail page", () => {
    const book = restored(EMPTY_BOOK, [{ runId: "p1", title: BELL, startedAt: NOW, outcome: "done", endedAt: NOW + 5 }]);
    expect(liveThings(book, new Map(), "Sylo")[0]?.title).toBe(CLEAN);
    expect(taskFromDetail({ runId: "p1", title: BELL, steps: [], startedAt: NOW, endedAt: NOW + 5, outcome: "done" })?.title).toBe(CLEAN);
  });

  test("a side chat named by the model", () => {
    const keeping = { kept: new Map([["s1", { title: "🔔 Checking LinkedIn notifications **now**", pinned: false, archived: false }]]), changes: new Map() };
    expect(shownThread(keeping as never, "s1").title).toBe("Checking LinkedIn notifications now");
  });

  test("a routine named by the model: its row, and its place on Today", () => {
    const routine = {
      id: "rt1",
      title: "🔔 Check LinkedIn **notifications**",
      words: { days: "Weekdays at 7:00 AM", brief: "Weekdays at 7:00 AM", zoneName: "UTC", isDeviceZone: true, when: "", tells: "" },
      schedule: {},
      root: "x",
      canEdit: true,
      state: "running",
      isRemoving: false,
      next: NOW + 3_600_000,
    };
    const view = liveRoutinesView({ isListed: true, routines: [routine], pausedSince: undefined } as never, { isAvailable: true, name: "Sylo", now: NOW });
    expect(view.groups.flatMap((g) => g.rows).map((r) => r.title)).toEqual(["Check LinkedIn notifications"]);
    const day = liveDay({ now: NOW, running: [], ended: [], turn: null, routines: [routine], routinesHeld: false, replies: [], stickers: [] } as never);
    const titles = [...day.earlier, ...day.now, ...day.later].map((r) => (r.kind === "moment" ? r.title : ""));
    expect(titles.join("|")).not.toMatch(/🔔|\*/u);
  });

  test("the display function says the same words the producers keep", () => {
    expect(titleWords(BELL)).toBe(CLEAN);
    expect(titleWords("**🔔** — _Weekly_ [plan](x) ✨")).toBe("Weekly plan");
  });
});
