import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, test } from "vitest";
import { compactHome, HOME_FILES, type HomeFileSpec, homeSection, homeSeed } from "./home.ts";

function spec(maxTokens: number): HomeFileSpec {
  return { key: "user", name: "USER.md", maxTokens };
}

describe("compactHome", () => {
  test("drops comments, italic guidance, empty fields and the headings left with nothing under them", () => {
    const file = [
      "# USER.md",
      "",
      "_What you know about the person._",
      "<!-- kept for whoever edits this -->",
      "",
      "- **Name:** Ana",
      "- **Vibe:**",
      "- **Emoji:** _(your signature, if you want one)_",
      "",
      "## Context",
      "_What they care about._",
      "",
      "## Plans",
      "### Later",
      "",
      "## Work",
      "Nurse, night shifts.",
    ].join("\n");
    expect(compactHome(file)).toBe(["# USER.md", "", "- **Name:** Ana", "", "## Work", "Nurse, night shifts."].join("\n"));
  });

  test("leaves nothing of a template with no entries", () => {
    expect(compactHome(homeSeed("user"))).toBe("");
    expect(compactHome(homeSeed("memory"))).toBe("");
    expect(compactHome("# AGENTS.md\n\n<!-- a comment\nover lines -->\n")).toBe("");
  });

  test("collapses runs of blank lines, keeps text that only uses underscores inside a line, and reads CRLF files", () => {
    expect(compactHome("one\r\n\r\n\r\n\r\ntwo _not a note_ here\r\n\r\n")).toBe("one\n\ntwo _not a note_ here");
  });
});

describe("homeSection", () => {
  test("every seed fits its budget whole", () => {
    for (const file of HOME_FILES) {
      const seed = compactHome(homeSeed(file.key));
      expect(estimateTokens(seed), file.name).toBeLessThanOrEqual(file.maxTokens);
      expect(homeSection(file, homeSeed(file.key)) ?? "", file.name).toBe(seed);
    }
  });

  test("is undefined for a file with nothing left once compacted", () => {
    expect(homeSection(spec(100), homeSeed("user"))).toBeUndefined();
  });

  test("cuts a file past its budget at a line end, says so, and stays within the budget", () => {
    const lines = Array.from({ length: 200 }, (_, at) => `- something worth knowing, line ${at}`);
    const section = homeSection(spec(120), ["# USER.md", ...lines].join("\n")) ?? "";
    expect(estimateTokens(section)).toBeLessThanOrEqual(120);
    expect(section.startsWith("# USER.md\n- something worth knowing, line 0\n")).toBe(true);
    expect(section.endsWith("\n(The rest of USER.md didn't fit here.)")).toBe(true);
    expect(section.split("\n").at(-2)).toMatch(/^- something worth knowing, line \d+$/);
  });
});
