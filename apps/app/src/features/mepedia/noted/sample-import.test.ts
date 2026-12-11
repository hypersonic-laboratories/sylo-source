// The sample-data build's Import, through the interface the designed screen draws: lines onto the sample page, the ones a left-out topic
// holds back counted, nothing sent anywhere.
import { describe, expect, test } from "vitest";

import { readImport } from "./import-lines";
import { importRunView } from "./import-view";
import { SampleBrings } from "./sample-import";
import type { ImportReading, NotedFrom } from "./source";

function reading(text: string): ImportReading {
  const read = readImport(text);
  if (read.kind !== "lines") throw new Error("nothing to bring in");
  return read;
}

function sample(leftOut: (line: string) => boolean = () => false) {
  const kept: { lines: readonly string[]; from: NotedFrom }[] = [];
  const brings = new SampleBrings({ leftOut, keep: (lines, from) => kept.push({ lines, from }) });
  let drawn = 0;
  brings.subscribe(() => drawn++);
  return { brings, kept, drawn: () => drawn };
}

describe("the sample pages' import", () => {
  test("puts every line on the sample page at once, under the source picked, and says how many", () => {
    const t = sample();
    expect(t.brings.getState()).toEqual({ status: "ready", lines: [], more: false });
    t.brings.does.bringIn(reading("- Takes coffee black\n- Has a dog named Pepper"), "claude");
    expect(t.kept).toEqual([{ lines: ["Takes coffee black", "Has a dog named Pepper"], from: "claude" }]);
    expect(t.brings.getState().importing).toMatchObject({ kind: "done", from: "claude", lines: 2, answered: 2, came: 2, same: 0, leftOut: 0, rest: 0 });
    expect(t.drawn()).toBe(1);
  });

  test("holds back a line under a topic the sample choices leave out, and counts it as your Sylo would", () => {
    const t = sample((line) => /health/i.test(line));
    t.brings.does.bringIn(reading("- Has a health check-up every May\n- Lives in Toronto"), "chatgpt");
    expect(t.kept).toEqual([{ lines: ["Lives in Toronto"], from: "chatgpt" }]);
    expect(t.brings.getState().importing).toMatchObject({ came: 1, leftOut: 1 });
    const view = importRunView(t.brings.getState().importing as never, t.brings.getState(), "Sylo", { removes: t.brings.does.removes, pages: true });
    expect(view.body.some((line) => line.includes("held back"))).toBe(true);
    expect(view).not.toHaveProperty("remove");
  });

  test("keeps nothing when every line is held back, and says nothing new came in", () => {
    const t = sample((line) => /health/i.test(line));
    t.brings.does.bringIn(reading("- Health check in May"), "chatgpt");
    expect(t.kept).toEqual([]);
    expect(t.brings.getState().importing).toMatchObject({ came: 0, leftOut: 1 });
  });

  test("carries what the reading left out, and lets go of the outcome when asked", () => {
    const t = sample();
    t.brings.does.bringIn({ ...reading("- A line"), skipped: 2, split: 1, over: 3 }, "file");
    expect(t.brings.getState().importing?.read).toEqual({ skipped: 2, split: 1, over: 3 });
    t.brings.does.settleImport();
    expect(t.brings.getState()).toEqual({ status: "ready", lines: [], more: false });
    // there is no part on its way to send again or stop, and no taking an import out again
    t.brings.does.resumeImport();
    t.brings.does.stopImport();
    expect(t.brings.does.removes).toBe(false);
    expect(t.kept).toHaveLength(1);
  });
});
