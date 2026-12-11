// "Check with Code": in lab the turn's prompt sends a question about their projects' code to their coding sessions (`sylo remote`), starts one in the project's folder when
// none fits and goes on, and never to a shell on their computer (a grep over a repository ran into the program's time limit, and the answer was lost). The default mode's
// words are as they were.
import { syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, it } from "vitest";
import { systemPrompt } from "./prompt.ts";
import { CONVERSATION_TEXT } from "./prompt-text.ts";

const WITH_REMOTE = syloCommandLine({ testActions: true, hands: true, apps: ["remote"], sandbox: true, ledger: true });
const WITHOUT_REMOTE = syloCommandLine({ testActions: true, hands: true, sandbox: true, ledger: true });

function labTurn(index: string): string {
  return systemPrompt({
    index,
    now: Date.UTC(2026, 10, 19, 22, 53),
    syloName: "Maxi",
    settings: { name: "Ana", timeZone: "America/Los_Angeles" },
    tasks: [],
    place: "conversation",
    autonomy: { level: "proactive" },
  });
}

describe("lab's Code line", () => {
  const prompt = labTurn(WITH_REMOTE.index());

  it("names Code and sends a question about their code to a session, not to a shell", () => {
    expect(prompt).toContain("work for Code");
    expect(prompt).toMatch(/never sylo mac code-exec, a grep/u);
  });

  it("finds, reads, starts in a folder, steers and wakes without blocking", () => {
    for (const piece of ["sylo remote search --query", "sylo remote read", "sylo remote start --folder", "sylo task steer --id", "wakes you"]) {
      expect(prompt, piece).toContain(piece);
    }
  });

  it("is there only where the person has Remote", () => {
    expect(labTurn(WITHOUT_REMOTE.index())).not.toContain("work for Code");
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
