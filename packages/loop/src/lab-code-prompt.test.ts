// The coding-sessions line: the turn steers and reads the coding session they name or ask about, starts one when they ask for a session, and other work in a project is a task.
// The line is there only where the person has Remote.
import { syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, it } from "vitest";
import { systemPrompt } from "./prompt.ts";
import { CONVERSATION_TEXT } from "./prompt-text.ts";

const WITH_REMOTE = syloCommandLine({ testActions: true, hands: true, apps: ["remote"], sandbox: true, ledger: true });
// The cloud box's own code host gives Remote to a person with no computer linked: no `sylo mac`.
const REMOTE_NO_COMPUTER = syloCommandLine({ testActions: true, apps: ["remote"], sandbox: true, ledger: true });
const WITHOUT_REMOTE = syloCommandLine({ testActions: true, hands: true, sandbox: true, ledger: true });

function labTurn(index: string, place: "conversation" | "task" | "browser" = "conversation"): string {
  return systemPrompt({
    index,
    now: Date.UTC(2026, 10, 19, 22, 53),
    syloName: "Maxi",
    settings: { name: "Ana", timeZone: "America/Los_Angeles" },
    tasks: [],
    place,
    autonomy: { level: "proactive" },
  });
}

describe("lab's Code line", () => {
  const prompt = labTurn(WITH_REMOTE.index());

  it("makes other work in a project, and code questions, a task", () => {
    expect(prompt).toContain("Other work in a project, and code questions, are a task as above");
    expect(prompt).not.toContain("work for Code are theirs");
  });

  it("steers and reads a named session, starts one when asked, and wakes without blocking", () => {
    for (const piece of [
      "sylo remote search --query",
      "sylo remote read",
      "sylo remote start --folder",
      "sylo task steer --id",
      "wakes you",
      "a question about one is sylo remote read",
      "When they ask for a session, Code or Claude Code, start it",
    ]) {
      expect(prompt, piece).toContain(piece);
    }
  });

  it("tells a task where their projects are, only where the person has Remote and a computer linked", () => {
    const line = "A project of theirs is a folder on their computer (sylo remote list). sylo mac works there, without git over ssh or gh";
    for (const place of ["task", "browser"] as const) {
      expect(labTurn(WITH_REMOTE.index(), place), place).toContain(line);
      expect(labTurn(WITHOUT_REMOTE.index(), place), place).not.toContain(line);
      expect(labTurn(REMOTE_NO_COMPUTER.index(), place), place).not.toContain("sylo mac works there");
      expect(labTurn(REMOTE_NO_COMPUTER.index(), place), place).not.toContain("{{");
    }
    expect(prompt).not.toContain(line);
  });

  it("is there only where the person has Remote", () => {
    expect(labTurn(WITHOUT_REMOTE.index())).not.toContain("Their coding sessions are tasks too");
  });

  it("names the remote commands it relies on, with the namespace listed in the index", () => {
    const named = new Set([...CONVERSATION_TEXT.matchAll(/sylo remote ([a-z-]+)/gu)].map((match) => match[1]));
    const index = WITH_REMOTE.index();
    const remoteLine = index.split("\n").find((line) => line.startsWith("  remote: ")) ?? "";
    expect(remoteLine).not.toBe("");
    for (const action of ["search", "read", "start", "list"]) {
      expect(named.has(action), action).toBe(true);
    }
  });
});
