// The steps for each app: every app that can be picked has them (or says why not), the words are the screen's own, and the apps whose export is read
// are the ones that have a way to choose the file.
import { describe, expect, it } from "vitest";

import { IMPORT_PICK, MUSE_ZIP_PROMPT } from "../assistants";
import { APP_OF_SERVICE, deepSteps, ORIGIN_OF_SERVICE, readsExport } from "./steps";

describe("the deep import's steps", () => {
  it("has each app that can be picked, in the order the quick way shows them, and not Meta AI", () => {
    expect(IMPORT_PICK).toEqual(["ChatGPT", "Claude", "Gemini", "Muse", "Hermes", "Another app"]);
    for (const from of IMPORT_PICK) expect(deepSteps(from), from).toBeDefined();
  });

  it("gives every app that Sylo reads a few steps that end with what arrives and how long it takes", () => {
    for (const from of IMPORT_PICK.filter(readsExport)) {
      const { steps } = deepSteps(from);
      expect(steps.length, from).toBeGreaterThanOrEqual(2);
      expect(steps.length, from).toBeLessThanOrEqual(3);
    }
    expect(deepSteps("ChatGPT").steps.join(" ")).toMatch(/up to 7 days/);
    expect(deepSteps("ChatGPT").steps.join(" ")).toMatch(/Settings → Data controls/);
    expect(deepSteps("Claude").steps.join(" ")).toMatch(/Settings → Privacy/);
    expect(deepSteps("Gemini").steps.join(" ")).toMatch(/takeout\.google\.com/);
    expect(deepSteps("Hermes").steps.join(" ")).toMatch(/hermes sessions export/);
  });

  it("reads the exports it can, says plainly when it can't, and keeps each service's origin and logo", () => {
    expect(IMPORT_PICK.filter(readsExport)).toEqual(["ChatGPT", "Claude", "Gemini", "Muse", "Hermes"]);
    expect(readsExport("Another app")).toBe(false);
    expect(ORIGIN_OF_SERVICE).toEqual({ chatgpt: "chatgpt", claude: "claude", gemini: "gemini", hermes: "unknown", muse: "muse" });
    expect(APP_OF_SERVICE.hermes).toBe("Hermes");
    expect(APP_OF_SERVICE.muse).toBe("Muse");
  });

  it("gives Muse the message to copy first, and that message is the one the Muse adapter reads", () => {
    expect(deepSteps("Muse").prompt).toBe(MUSE_ZIP_PROMPT);
    expect(deepSteps("Muse").steps[0]).toMatch(/^Copy the message/);
    expect(MUSE_ZIP_PROMPT).toContain('"format": "muse-to-sylo"');
    // a person's words and a tool's are never an agent, an assistant or a bot, and no sentence takes a dash for a breath
    expect(MUSE_ZIP_PROMPT).not.toMatch(/\b(agent|assistant|bot)s?\b|\u2014|\u2013/iu);
  });

  it("never calls Sylo or the app an agent, assistant or bot", () => {
    const all = IMPORT_PICK.flatMap((from) => [...deepSteps(from).steps, deepSteps(from).note ?? ""]).join(" ");
    expect(all).not.toMatch(/\b(agent|assistant|bot)s?\b/iu);
  });
});
