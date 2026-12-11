import { describe, expect, it } from "vitest";
import { blocksOf, permissionRows, plain } from "./how";
import { seedFile as readSeedFile } from "./seed.testing";

const seedFile = readSeedFile("staging");

describe("a body as readable blocks", () => {
  it("takes the marks off and keeps every line", () => {
    const blocks = blocksOf(
      "# Remind me\n\nSet a **reminder** with `sylo remind add`.\nIt runs [nothing](https://example.com).\n\n## Set it\n\n1. Take what.\n2. Take when.\n- A bullet\n\n```\nsylo time now\n```\nEnd.",
    );
    expect(blocks).toEqual([
      { kind: "heading", level: 1, text: "Remind me" },
      { kind: "paragraph", text: "Set a reminder with sylo remind add. It runs nothing." },
      { kind: "heading", level: 2, text: "Set it" },
      { kind: "step", mark: "1.", text: "Take what." },
      { kind: "step", mark: "2.", text: "Take when." },
      { kind: "step", mark: "•", text: "A bullet" },
      { kind: "code", text: "sylo time now" },
      { kind: "paragraph", text: "End." },
    ]);
  });

  it("closes a code block that is never closed, and reads nothing as a heading in code", () => {
    expect(blocksOf("```\n# not a heading")).toEqual([{ kind: "code", text: "# not a heading" }]);
  });

  it("leaves a lone star or underscore in a word alone", () => {
    expect(plain("snake_case and 2 * 3 and *soft* words")).toBe("snake_case and 2 * 3 and soft words");
  });
});

describe("what a skill can use, in words", () => {
  it("gives one row for commands that say the same, in the order first listed", () => {
    expect(permissionRows(["web search", "browser click", "browser type", "remind add", "remind list"]).map((row) => row.text)).toEqual([
      "Search the web",
      "Click, scroll and type on pages",
      "Set, show and cancel reminders",
    ]);
  });

  it("marks paying and filling forms, and the audit skill's own commands are plain", () => {
    expect(permissionRows(["browser pay", "browser fill"]).every((row) => row.care === true)).toBe(true);
    const audit = permissionRows(["skill inspect", "chat ask"]);
    expect(audit.map((row) => row.text)).toEqual(["Read another Hub item to check it", "Ask you a question with choices to tap"]);
    expect(audit.some((row) => row.care === true)).toBe(false);
  });

  it("shows a command it has no words for by its own name, never leaves it out", () => {
    expect(permissionRows(["mail send"])).toEqual([{ text: "mail send" }]);
  });

  it("has words for every command a signed entry lists, so a page never shows a raw command name", () => {
    const entries = (JSON.parse(seedFile.index.text) as { entries: { uses?: string[] }[] }).entries;
    const commands = new Set(entries.flatMap((entry) => entry.uses ?? []));
    expect(commands.size).toBeGreaterThan(10);
    for (const command of commands) expect(permissionRows([command])[0]?.text, command).not.toBe(command);
  });
});
