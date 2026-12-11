import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  HEADS_UP_INSTRUCTIONS,
  HEADS_UP_TITLE,
  MONTHLY_BRIEF_INSTRUCTIONS,
  MONTHLY_BRIEF_TITLE,
  MORNING_PLAN_INSTRUCTIONS,
  MORNING_PLAN_TITLE,
  WEEKLY_BRIEF_INSTRUCTIONS,
  WEEKLY_BRIEF_TITLE,
} from "@sylo/loop/routine-defaults";
import { describe, expect, it } from "vitest";

// The app shows a default routine's translated twin by finding the English your Sylo seeds it with: this keeps the app's copy of that English the edge's own.
const app = readFileSync(resolve(import.meta.dirname, "../../apps/app/src/features/routines/default-words.ts"), "utf8");

describe("the app's keys for the default routines", () => {
  it.each([MORNING_PLAN_TITLE, HEADS_UP_TITLE, WEEKLY_BRIEF_TITLE, MONTHLY_BRIEF_TITLE])("keys the title %s", (title) => {
    expect(app).toContain(`title: ${JSON.stringify(title)}`);
  });

  it.each([
    ["Morning plan", MORNING_PLAN_INSTRUCTIONS],
    ["Heads-up", HEADS_UP_INSTRUCTIONS],
    ["Weekly brief", WEEKLY_BRIEF_INSTRUCTIONS],
    ["Monthly brief", MONTHLY_BRIEF_INSTRUCTIONS],
  ])("keys the words of the %s", (_title, words) => {
    // the app's English is in strings, some of them lines the constant joins with a space
    const lines = [...app.matchAll(/"((?:[^"\\\n]|\\.)*)"/gu)].map((each) => each[1] ?? "");
    const whole = lines.join(" ");
    for (const sentence of words.split(/(?<=\.) (?=[A-Z])/u)) {
      expect(whole).toContain(sentence);
    }
  });
});
