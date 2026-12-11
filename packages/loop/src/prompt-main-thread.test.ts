import { syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, test } from "vitest";
import { systemPrompt } from "./prompt.ts";
import { COMMANDS_TEXT, CONVERSATION_TEXT, TASK_TEXT } from "./prompt-text.ts";

// The lines that serve only the main thread: what your Sylo starts on its own there. Each is named by its first words and its last, as conversation.md has it.
const MAIN_THREAD_LINES = [
  { name: "the Heads-ups line", first: "Your Heads-ups come too often for them", last: "that they can ask for more or for them back." },
] as const;

const index = syloCommandLine({ testActions: false }).index();
const now = Date.UTC(2026, 11, 1);

describe("the lines only the main thread needs", () => {
  test("are written in conversation.md once each, inside the main-thread place marker, and nowhere else", () => {
    expect(CONVERSATION_TEXT.split("{{main:")).toHaveLength(MAIN_THREAD_LINES.length + 1);
    for (const line of MAIN_THREAD_LINES) {
      expect(CONVERSATION_TEXT, line.name).toContain(`{{main:- ${line.first}`);
      expect(CONVERSATION_TEXT, line.name).toContain(`${line.last}\n}}`);
      expect(TASK_TEXT + COMMANDS_TEXT, line.name).not.toContain(line.first);
    }
  });

  test("are in the main conversation's prompt, whole, however the turn started", () => {
    for (const reaction of [false, true]) {
      for (const place of [undefined, "conversation"] as const) {
        const prompt = systemPrompt({ index, now, reaction, ...(place === undefined ? {} : { place }) });
        expect(prompt).not.toContain("{{");
        for (const line of MAIN_THREAD_LINES) {
          expect(prompt, `${line.name} ${String(place)} ${reaction}`).toContain(line.first);
          expect(prompt, `${line.name} ${String(place)} ${reaction}`).toContain(line.last);
        }
      }
    }
  });

  test("are in no prompt built for an Uncensored side chat, and the rest of the conversation's prompt is as the main chat's", () => {
    for (const reaction of [false, true]) {
      const main = systemPrompt({ index, now, reaction });
      const side = systemPrompt({ index, now, reaction, uncensored: true });
      expect(side).not.toContain("{{");
      for (const line of MAIN_THREAD_LINES) {
        expect(side, line.name).not.toContain(line.first);
        expect(side, line.name).not.toContain(line.last);
      }
      // Only the marked lines (and the one swapped sentence of the core) differ.
      let rest = main;
      for (const line of MAIN_THREAD_LINES) {
        rest = rest.replace(new RegExp(`- ${line.first}[^\\n]*\\n`, "u"), "");
      }
      expect(side.length).toBeLessThan(main.length);
      expect(rest.split("\n").length - side.split("\n").length).toBe(0);
    }
  });
});
