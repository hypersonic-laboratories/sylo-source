// A task started in a turn whose own act opened the watch's routine card is told so in its brief (`SyloContext.watchCardOpen`).
import { describe, expect, test } from "vitest";
import type { BackgroundRuns, NewRun, RunView, TaskEndFields } from "../context.ts";
import { NOW, session } from "./session.fixture.ts";
import { WATCH_CARD_LINE } from "./task.ts";

function fakeRuns(): BackgroundRuns & { readonly started: NewRun[] } {
  const started: NewRun[] = [];
  const idle: RunView = { id: "3f9a2c1b", title: "t", status: "running", startedAt: NOW, steps: 0 };
  return {
    started,
    start: async (run) => {
      started.push(run);
      return { ...idle, id: "0b1c2d3e", title: run.title };
    },
    steer: async () => idle,
    cancel: async () => idle,
    peek: async () => [],
    ask: async () => undefined,
    step: async () => undefined,
    finish: async () => undefined,
  };
}

const START = 'sylo task start --browser --title "Watching a price" --brief "Look at the price of Sharp Objects on books.toscrape.com."';

describe("lab: a task started beside an open watch card is told of it", () => {
  test("the brief ends with the card line when this turn's act opened the card", async () => {
    const runs = fakeRuns();
    const run = session({ runs });
    Object.assign(run.ctx, { watchCardOpen: () => true });
    await run.run(START);
    expect(runs.started[0]?.brief).toBe(`Look at the price of Sharp Objects on books.toscrape.com.\n\n${WATCH_CARD_LINE}`);
  });

  test("the line follows the start page's line, and a short one holds no claim of a watch", async () => {
    const runs = fakeRuns();
    const run = session({ runs });
    Object.assign(run.ctx, { watchCardOpen: () => true });
    await run.run(`${START} --url https://books.toscrape.com/`);
    expect(runs.started[0]?.brief).toMatch(/Start on this page: https:\/\/books\.toscrape\.com\/\n\nTheir watch is already on its routine card/u);
    expect(WATCH_CARD_LINE).not.toMatch(/\b(?:is set|is running|is watching)\b/u);
  });

  test("no card open, or the default mode, leaves the brief as it was", async () => {
    const runs = fakeRuns();
    const run = session({ runs });
    Object.assign(run.ctx, { watchCardOpen: () => false });
    await run.run(START);
    const plain = session({ runs });
    await plain.run(START);
    expect(runs.started.map((each) => each.brief)).toEqual([
      "Look at the price of Sharp Objects on books.toscrape.com.",
      "Look at the price of Sharp Objects on books.toscrape.com.",
    ]);
  });

  test("the run records the open card as a flag, never from the brief's words", async () => {
    const runs = fakeRuns();
    const open = session({ runs });
    Object.assign(open.ctx, { watchCardOpen: () => true });
    await open.run(START);
    const shut = session({ runs });
    Object.assign(shut.ctx, { watchCardOpen: () => false });
    await shut.run(`${START.replace("Look at", "Their watch is already on its routine card: look at")}`);
    const plain = session({ runs });
    await plain.run(START);
    expect(runs.started.map((each) => each.watchCard)).toEqual([true, undefined, undefined]);
  });
});

describe("lab: sylo task finish --met", () => {
  test("alone it is a finish that says the target is met, and keeps no list", async () => {
    const finished: TaskEndFields[] = [];
    const runs = { ...fakeRuns(), finish: async (fields: TaskEndFields) => void finished.push(fields) };
    const run = session({ runs });
    expect(await run.run("sylo task finish --met")).toMatch(/^Kept with the task/);
    expect(finished).toEqual([{ met: true }]);
  });

  test("without it the finish carries no met", async () => {
    const finished: TaskEndFields[] = [];
    const runs = { ...fakeRuns(), finish: async (fields: TaskEndFields) => void finished.push(fields) };
    const run = session({ runs });
    await run.run('sylo task finish --note "It is 47.82."');
    expect(finished).toEqual([{ notes: ["It is 47.82."] }]);
  });
});
