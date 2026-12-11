// What one run is to every desk and every paid layer (`run-work.ts`): its key, the Hub app that started it, and the guards it books under, all from the one source it
// is read from. The app is read once, so the Drive's bar, the app's caps and the Sparks the app shows cannot disagree about whose work a run is.
import { driveAppIdSchema } from "@sylo/protocol/client/drive";
import type { SparksCategory } from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import type { Booker, PersonBooker } from "./account-spend.ts";
import type { BoxHolder } from "./box/life.ts";
import { hubAppOf } from "./hub-apps/caps.ts";
import type { PersonCategory, PersonGuard, RunGuard } from "./model/spend.ts";
import { type BoxBooks, bookBox, runWork } from "./run-work.ts";
import { testPersonGuard, testRunGuard } from "./test-guards.ts";

/** A ledger that says, for each guard it hands out, what it was handed to book and for which app. */
function ledger(): { readonly booked: { app: string | undefined; category: string; usd: number }[]; readonly booker: (app: string | undefined) => Booker } {
  const booked: { app: string | undefined; category: string; usd: number }[] = [];
  return {
    booked,
    booker: (app) => (category) => testRunGuard((usd) => void booked.push({ app, category, usd })),
  };
}

const host = (booker: (app: string | undefined) => Booker) => ({
  thread: () => undefined,
  owners: () => true,
  outside: () => false,
  books: (app: string | undefined) => booker(app),
});
const byApp = (app: string): WorkSource => ({ app: `a-${app}`, by: "app", action: "plan" });

describe("the work of a run", () => {
  it("carries the Hub app that started it, and the guards it books under name that app, for every category", () => {
    const spend = ledger();
    const work = runWork("r1", byApp("recipes"), host(spend.booker));
    expect(work.app).toBe("recipes");
    for (const category of ["tasks", "images", "video", "connectors", "browser"] as const) {
      work.books(category).record(0.5);
    }
    expect(spend.booked.map(({ app }) => app)).toEqual(Array(5).fill("recipes"));
    expect(spend.booked.map(({ category }) => category)).toEqual(["tasks", "images", "video", "connectors", "browser"]);
  });

  it("is the person's when no app started it: the guards name none, and the work names none", () => {
    const spend = ledger();
    for (const source of [undefined, { app: "chat", by: "person" } satisfies WorkSource, { app: "remote", by: "app" } satisfies WorkSource]) {
      const work = runWork("r2", source, host(spend.booker));
      expect(work.app).toBeUndefined();
      work.books("tasks").record(1);
    }
    expect(spend.booked.map(({ app }) => app)).toEqual([undefined, undefined, undefined]);
  });

  it("reads the app once, with one resolver: an id the Hub never gives an app names no app anywhere, and one it does names it for the caps, the Sparks and the Drive alike", () => {
    const spend = ledger();
    for (const id of ["recipes", "a", "price-watch", "x".repeat(24), "x".repeat(25), "Jack's Notes", "", "-bad", "two--dashes", "UPPER", "a b"]) {
      const source = byApp(id);
      const work = runWork("r3", source, host(spend.booker));
      // One answer: what the caps and the Sparks read (`hubAppOf`) is what the Drive's lines carry, and what the work names.
      expect(work.app, id).toBe(hubAppOf(source));
      if (work.app !== undefined) {
        expect(driveAppIdSchema.safeParse(work.app).success, `${id} is an app of the Hub that the Drive's lines cannot carry`).toBe(true);
      }
    }
    expect(hubAppOf(byApp("x".repeat(25)))).toBeUndefined();
    expect(hubAppOf(byApp("Jack's Notes"))).toBeUndefined();
    expect(hubAppOf(byApp("recipes"))).toBe("recipes");
  });
});

describe("the cloud box's seconds", () => {
  /** Who each share was booked through: an app, a task or the person's own. */
  function books(booked: [string, number][]): BoxBooks {
    return {
      app: (app) => testRunGuard((usd) => void booked.push([`app:${app}`, usd])),
      task: (runId) => testRunGuard((usd) => void booked.push([`task:${runId}`, usd])),
      own: testPersonGuard((usd) => void booked.push(["person", usd])),
    };
  }
  const holder = (kind: BoxHolder["kind"], app?: string, tasks?: readonly string[]): BoxHolder => ({
    kind,
    id: `${kind}-${app ?? "person"}`,
    ...(app === undefined ? {} : { app }),
    ...(tasks === undefined ? {} : { tasks }),
  });

  it("are shared evenly among every holder the box's record had, each through the guard of its own work, whatever kind of holder it is", () => {
    const booked: [string, number][] = [];
    bookBox(0.4, [holder("browser", undefined, ["r1"]), holder("job", "notes"), holder("read", "recipes"), holder("computer", "notes")], books(booked));
    expect(booked).toEqual([
      ["task:r1", 0.1],
      ["app:notes", 0.1],
      ["app:recipes", 0.1],
      ["app:notes", 0.1],
    ]);
  });

  it("split the browser group's share evenly among the tasks the record names, each on its own task and none other", () => {
    const booked: [string, number][] = [];
    bookBox(0.6, [holder("browser", undefined, ["a", "b"]), holder("job", "notes")], books(booked));
    expect(booked).toEqual([
      ["task:a", 0.15],
      ["task:b", 0.15],
      ["app:notes", 0.3],
    ]);
    expect(booked.reduce((sum, [, usd]) => sum + usd, 0)).toBeCloseTo(0.6, 9);
  });

  it("are the person's when the browser hold names no task (a start ahead of one that never came), and an app's alone when only its holders held the box", () => {
    const booked: [string, number][] = [];
    bookBox(0.4, [holder("browser")], books(booked));
    bookBox(0.4, [holder("tail", "notes")], books(booked));
    expect(booked).toEqual([
      ["person", 0.4],
      ["app:notes", 0.4],
    ]);
  });

  it("are the person's when nothing holds the box: a view of it, or a box the developer route started", () => {
    const booked: [string, number][] = [];
    bookBox(0.4, [], books(booked));
    expect(booked).toEqual([["person", 0.4]]);
  });
});

describe("the person's guard and a run's", () => {
  // `tsc` holds these: each `@ts-expect-error` is an error if the line below it compiles, so a guard that is no longer one kind or the other fails the typecheck.
  it("are different types: a layer a task reaches takes a run's, and the person's own is refused where one is taken", () => {
    const person = testPersonGuard();
    const run = testRunGuard();
    // @ts-expect-error the person's own guard is not a run's
    const asRun: RunGuard = person;
    // @ts-expect-error a run's guard is not the person's own
    const asPerson: PersonGuard = run;
    // @ts-expect-error a booker of the person's own guards is not a run's: what a task's paid layer takes is made from the run's work
    const books: Booker = (_category: SparksCategory) => person;
    // @ts-expect-error the box's task holders book through a run's guard, never the person's own
    const task: BoxBooks = { app: () => run, task: () => person, own: person };
    // @ts-expect-error and what books for the person is the person's own guard
    const own: BoxBooks = { app: () => run, task: () => run, own: run };
    const ownBooker: PersonBooker = (_category: PersonCategory) => person;
    // @ts-expect-error the person's own booker (`AccountSpend.own`) is not a run's: the connected apps' client and the box's holders take a `Booker`
    const ownAsRun: Booker = ownBooker;
    expect([asRun, asPerson, books, task, own, ownAsRun]).toHaveLength(6);
  });
});
