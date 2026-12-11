import { describe, expect, it } from "vitest";

import { diffCounts, type Step } from "../data/rows";
import { fileName, stepKind, stepLine, summarize } from "./stepGroup";

let n = 0;
const step = (name: string, detail = "", more: Partial<Step> = {}): Step => ({ id: `s${(n += 1)}`, name, detail, ...more });

describe("the summary line of a run of calls", () => {
  it("counts commands and names the one file created, in the order each kind first came", () => {
    const steps = [step("Bash", "pnpm i"), step("Bash", "ls"), step("Write", "sylonav/RailFoot.web.tsx"), step("Bash", "git status")];
    expect(summarize(steps)).toEqual({ words: "Ran 3 commands, created RailFoot.web.tsx", failed: 0, running: false });
  });

  it("counts files once each, and names a single file by its own name", () => {
    expect(summarize([step("Read", "a/x.ts"), step("Read", "a/y.ts"), step("Read", "a/x.ts"), step("Edit", "nav/Rail.web.tsx")]).words).toBe(
      "Read 2 files, edited Rail.web.tsx",
    );
    expect(summarize([step("Edit", "a/x.ts"), step("MultiEdit", "b/y.ts")]).words).toBe("Edited 2 files");
  });

  it("says searches as times, one command as a command, and the plan once", () => {
    expect(summarize([step("Grep", "foo"), step("Glob", "*.ts"), step("Bash", "ls")]).words).toBe("Searched 2 times, ran a command");
    expect(summarize([step("Grep", "foo")]).words).toBe("Searched once");
    expect(summarize([step("TodoWrite"), step("TodoWrite")]).words).toBe("Updated the plan");
  });

  it("tells other tools apart by name, an MCP tool by its own last part", () => {
    expect(summarize([step("mcp__terminal__run_in_terminal"), step("mcp__terminal__run_in_terminal"), step("wrap_up")]).words).toBe(
      "Used run_in_terminal 2 times, used wrap_up",
    );
  });

  it("says the newest running call last, in the present", () => {
    const s = summarize([step("Read", "a/x.ts"), step("Bash", "pnpm test", { running: true })]);
    expect(s).toEqual({ words: "Read x.ts, running a command", failed: 0, running: true });
    expect(summarize([step("Bash", "sleep", { running: true })]).words).toBe("Running a command");
  });

  it("counts the calls that failed", () => {
    expect(summarize([step("Bash", "a", { error: true }), step("Bash", "b")]).failed).toBe(1);
  });
});

describe("a row of the card", () => {
  it("is a quiet verb and what the call was on", () => {
    expect(stepLine(step("Bash", "pnpm typecheck"))).toEqual({ verb: "Ran", detail: "pnpm typecheck" });
    expect(stepLine(step("Bash", "pnpm typecheck", { running: true })).verb).toBe("Running");
    expect(stepLine(step("Write", "sylonav/RailFoot.web.tsx"))).toEqual({ verb: "Created", detail: "RailFoot.web.tsx" });
    expect(stepLine(step("TodoWrite"))).toEqual({ verb: "Updated the plan", detail: "" });
    expect(stepLine(step("mcp__x__do_it", "now"))).toEqual({ verb: "Used", detail: "do_it  now" });
  });

  it("knows the kinds by the program's tool names", () => {
    expect(stepKind("KillShell")).toBe("command");
    expect(stepKind("NotebookEdit")).toBe("edit");
    expect(stepKind("WebSearch")).toBe("web");
    expect(stepKind("Task")).toBe("agent");
    expect(stepKind("Something")).toBe("other");
    expect(fileName("a/b/c.ts")).toBe("c.ts");
  });
});

describe("a change's lines", () => {
  it("counts what a diff adds and takes away, leaving its headers out", () => {
    expect(diffCounts("--- a/x\n+++ b/x\n@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d")).toEqual({ added: 2, removed: 1 });
    expect(diffCounts(undefined)).toBeUndefined();
    expect(diffCounts("@@ @@\n same")).toBeUndefined();
  });
});
