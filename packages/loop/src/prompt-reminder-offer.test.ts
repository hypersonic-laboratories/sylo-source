import { syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, test } from "vitest";
import { promptParts, systemPrompt } from "./prompt.ts";
import { COMMANDS_TEXT } from "./prompt-text.ts";

// The offer's first words and its last, as commands.md has them: the line is in a prompt exactly when both are.
const OFFER_FIRST = "Offer a reminder or list item in one way only";
const OFFER_LAST = "otherwise they get one only by asking.";

const WITH_REMIND = syloCommandLine({ testActions: false }).index();
const WITHOUT_REMIND = WITH_REMIND.split("\n")
  .filter((line) => !line.startsWith("  remind: "))
  .join("\n");
const now = Date.UTC(2026, 11, 1);

const commandsOf = (input: Parameters<typeof promptParts>[0]): string => promptParts(input).find((part) => part.name === "commands")?.text ?? "";

describe("the line that offers a reminder or a list item", () => {
  test("is written in commands.md once, inside its place marker", () => {
    expect(WITH_REMIND).toContain("\n  remind: ");
    expect(WITHOUT_REMIND).not.toContain("\n  remind: ");
    expect(COMMANDS_TEXT.split("{{remind:")).toHaveLength(2);
    expect(COMMANDS_TEXT).toContain(`{{remind: ${OFFER_FIRST}`);
    expect(COMMANDS_TEXT).toContain(`${OFFER_LAST}}}`);
  });

  test("is in a conversation turn's prompt, with the whole of it, where the command line has the reminder command", () => {
    for (const place of [undefined, "conversation"] as const) {
      const commands = commandsOf({ index: WITH_REMIND, now, ...(place === undefined ? {} : { place }) });
      expect(commands, String(place)).toContain(OFFER_FIRST);
      expect(commands, String(place)).toContain(OFFER_LAST);
      expect(commands, String(place)).toContain('Want a reminder for "water the plants" on Saturday 14 November at 11 am?');
      expect(commands, String(place)).not.toContain("{{");
    }
    // a turn a reaction started is the conversation's too
    expect(commandsOf({ index: WITH_REMIND, now, reaction: true })).toContain(OFFER_FIRST);
  });

  test("is in no background task's or browser task's prompt, which keep the rule about promises before it", () => {
    for (const place of ["task", "browser"] as const) {
      const prompt = systemPrompt({ index: WITH_REMIND, now, place });
      expect(prompt, place).not.toContain(OFFER_FIRST);
      expect(prompt, place).not.toContain("Want a reminder");
      expect(prompt, place).not.toContain("{{");
      expect(prompt, place).toContain("a promise there is done now with commands, or said plainly to be left undone.");
    }
  });

  test("is in no prompt whose command line lacks the reminder command, and the rest of the conversation's commands stay", () => {
    for (const place of [undefined, "conversation", "task", "browser"] as const) {
      const prompt = systemPrompt({ index: WITHOUT_REMIND, now, ...(place === undefined ? {} : { place }) });
      expect(prompt, String(place)).not.toContain(OFFER_FIRST);
      expect(prompt, String(place)).not.toContain("{{");
      expect(prompt, String(place)).toContain("a promise there is done now with commands, or said plainly to be left undone.");
    }
    const withLine = commandsOf({ index: WITH_REMIND, now });
    const without = commandsOf({ index: WITHOUT_REMIND, now });
    expect(withLine.replace(/ Offer a reminder[\s\S]*?asking\./u, "").replace(WITH_REMIND, "")).toBe(without.replace(WITHOUT_REMIND, ""));
  });
});
