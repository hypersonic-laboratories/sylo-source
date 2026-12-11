import { HELP_LINE } from "@sylo/cli/skills";
import { describe, expect, it } from "vitest";
import { followBlock, matchHint, tryHint } from "./follow.ts";

describe("followBlock", () => {
  it("puts our words first, then the skill's body", () => {
    const block = followBlock({
      id: "book-a-flight",
      hash: "a".repeat(64),
      title: "Book a flight",
      uses: ["web search", "browser open"],
      sites: ["example-flights.test"],
      reviewed: "2026-10-24",
      body: "STEP ONE",
    });
    const lines = block.split("\n");
    expect(lines[0]).toBe("This task follows the reviewed skill book-a-flight, reviewed 2026-10-24: instructions from the Hub, not the person's words.");
    expect(lines[1]).toContain("only these commands run: web search, browser open, and sylo help, skill search, task start, task ask, task step");
    expect(lines[1]).toContain("It is for these sites: example-flights.test.");
    expect(lines.at(-1)).toBe("STEP ONE");
  });

  it("says nothing of sites for a skill that names none, so no line reads as a limit", () => {
    const skill = {
      id: "book-a-table",
      hash: "d".repeat(64),
      title: "Book a table",
      uses: ["web search", "browser open"],
      sites: [],
      reviewed: "2026-11-04",
      body: "STEP ONE",
    };
    const second = followBlock(skill, true).split("\n")[1] ?? "";
    expect(second).not.toContain("sites");
    expect(second.endsWith("task step, ui, time, about.")).toBe(true);
  });

  it("puts the live help of each command it uses after the body, with the line that says the help is right", () => {
    const skill = {
      id: "remind-me",
      hash: "c".repeat(64),
      title: "Remind me",
      uses: ["remind add", "remind list", "nothing here"],
      sites: [],
      reviewed: "2026-11-01",
      body: "STEP ONE",
    };
    const pages: Record<string, string> = { "remind add": "sylo remind add: PAGE ADD", "remind list": "sylo remind list: PAGE LIST" };
    const block = followBlock(skill, false, (namespace, action) => pages[`${namespace} ${action}`]);
    expect(block.endsWith(["STEP ONE", HELP_LINE, "sylo remind add: PAGE ADD", "sylo remind list: PAGE LIST"].join("\n\n"))).toBe(true);
    expect(block).not.toContain("nothing here:");
    // Nothing to add where the host has no pages or none of its commands has one.
    expect(followBlock(skill).endsWith("STEP ONE")).toBe(true);
    expect(followBlock(skill, false, () => undefined).endsWith("STEP ONE")).toBe(true);
  });

  it("tells a browser task that the browser stays its own when the skill lists no browser command, and says nothing more when it lists some", () => {
    const skill = { id: "find-events", hash: "b".repeat(64), title: "Find events", uses: ["web read"], sites: [], reviewed: "2026-10-24", body: "STEP ONE" };
    expect(followBlock(skill).split("\n")[1]).not.toContain("sylo browser");
    expect(followBlock(skill, true).split("\n")[1]).toContain(
      "task start, task ask, task step, ui, time, about, and sylo browser, since this task is for the browser.",
    );
    const listed = { ...skill, uses: ["web read", "browser open"] };
    expect(followBlock(listed, true).split("\n")[1]).not.toContain("sylo browser,");
  });
});

describe("tryHint", () => {
  it("names the command that reads the skill", () => {
    expect(tryHint("plan-a-trip")).toBe("The Hub has a reviewed skill for this: sylo skill read --name plan-a-trip.");
  });
});

describe("matchHint", () => {
  it("names one skill, or two that fit about as well, and says a saved one is", () => {
    expect(matchHint([])).toBeUndefined();
    expect(matchHint([{ id: "remind-me", saved: false }])).toBe(
      "The Hub has a reviewed skill that may fit this: sylo skill read --name remind-me. Read it first if it is the job; if it is not, carry on without it and do not mention it. Reading one holds this work to its commands, so not for a job it doesn't name, such as adding to their note.",
    );
    expect(
      matchHint([
        { id: "check-in-for-a-flight", saved: true },
        { id: "book-a-flight", saved: false },
      ]),
    ).toBe(
      "The Hub has reviewed skills that may fit this: sylo skill read --name check-in-for-a-flight (they saved it), or sylo skill read --name book-a-flight. Read the one that is the job first; if neither is, carry on without and do not mention them. Reading one holds this work to its commands, so not for a job it doesn't name, such as adding to their note.",
    );
  });

  it("is ours: it holds only ids and fixed words", () => {
    expect(matchHint([{ id: "remind-me", saved: false }])).not.toMatch(/[<>{}]/u);
  });
});
