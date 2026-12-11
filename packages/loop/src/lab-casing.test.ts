// A lab Sylo writes in sentence case: no line of the lab's prompt, skills or run text teaches lower case as a way to write to the person, and a soul saved while the
// seed said "Lowercase is fine" is read without that sentence.
import { describe, expect, it } from "vitest";
import { freshPersonality } from "./personality.ts";
import {
  BROWSER_TEXT,
  COMMANDS_TEXT,
  CONVERSATION_TEXT,
  CORE_TEXT,
  LAB_GUIDE_TEXT,
  LAB_MAKING_TEXT,
  LAB_SKILL_FILES,
  LAB_SKILL_MANIFESTS,
  SEED_TEXT,
  TASK_TEXT,
  UNCENSORED_TEXT,
} from "./prompt-text.ts";
import { PROSE_RUN_LINES } from "./routine-defaults.ts";

/** Every string in a bundled text (the prompt files as the loop carries them), however deep. */
function strings(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(strings) : [];
}

/** What says "lower case" in a text, with its line. */
const lowerCaseLines = (text: string): string[] => text.split("\n").filter((line) => /lower[- ]?case/iu.test(line));

describe("lab text never teaches lower case", () => {
  // An id or a search word is lower case by form (the bundle guides); that is no way of writing to the person.
  const form = /words joined by hyphens|words or phrases that find it/iu;

  it("no lab prompt, skill or soul line says to write, sound or sign in lower case, and none carries the old seed sentence", () => {
    const found = strings([
      { core: CORE_TEXT, commands: COMMANDS_TEXT, conversation: CONVERSATION_TEXT, task: TASK_TEXT, browser: BROWSER_TEXT, uncensored: UNCENSORED_TEXT },
      LAB_GUIDE_TEXT,
      LAB_MAKING_TEXT,
      LAB_SKILL_FILES,
      LAB_SKILL_MANIFESTS,
      SEED_TEXT,
    ]).flatMap((text) =>
      lowerCaseLines(text)
        .filter((line) => !form.test(line))
        .map((line) => line.slice(0, 120)),
    );
    expect(found).toEqual([]);
  });

  it("the core tells the model a request to turn on location or notifications is the ask card, not a task", () => {
    expect(CORE_TEXT).toContain("answer with its card (sylo ui ask), never a task");
  });

  it("the lab core says every message starts with a capital, the run's lines say sentence case, and the run's lines teach none other", () => {
    expect(CORE_TEXT).toContain("each message starting with a capital letter");
    expect(PROSE_RUN_LINES).toContain("sentence case");
    expect(lowerCaseLines(PROSE_RUN_LINES)).toEqual([]);
  });
});

describe("a soul saved with the retired seed sentence", () => {
  it("is read without it, and a soul in the person's own words is left as written", () => {
    expect(freshPersonality("- Talk like you're texting someone you like: relaxed, kind and brief. Lowercase is fine.\n- Take their side.")).toBe(
      "- Talk like you're texting someone you like: relaxed, kind and brief.\n- Take their side.",
    );
    expect(freshPersonality("Always write in lowercase, it's my thing.")).toBe("Always write in lowercase, it's my thing.");
  });
});
