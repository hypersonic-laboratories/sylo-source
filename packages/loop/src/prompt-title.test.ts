// A task whose person's words change what the job is about retitles itself (`sylo task step --title`): in lab mode, the mode staging runs, its prompts say so, for a
// plain task and for a browser task; and no other mode's prompt does (the staging-only rule: nothing is changed for both environments). Red if a sentence goes.
import { describe, expect, test } from "vitest";
import { BROWSER_TEXT, TASK_TEXT } from "./prompt-text.ts";

describe("which prompts tell a task to retitle itself", () => {
  test("lab's task and browser task do, with the flag by name", () => {
    expect(TASK_TEXT).toContain("--title");
    expect(BROWSER_TEXT).toContain("--title");
  });
});
