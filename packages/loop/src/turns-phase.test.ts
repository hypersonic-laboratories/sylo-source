// A turn's setting up is told to the host step by step as each begins (`TurnsHost.phase`, lab's phase log): the last a reset leaves names the step it was in.
// The reports are content-free: the phase, the kind, resumed or not, stalls, and the turn's id, which the edge hashes. A host with no `phase` hears nothing,
// and one whose `phase` throws changes nothing about the turn. Real `Turns`, a scripted model.
import { defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import { Turns } from "./chats.ts";
import { memoryStore, scriptedModel } from "./testing.ts";
import type { TurnPhaseReport, TurnReport, TurnsHost } from "./turns.ts";

const noteRead = defineCommand(
  {
    namespace: "note",
    action: "read",
    summary: "Read a note.",
    gate: "read",
    flags: [{ name: "id", type: "string", description: "The note.", required: true, maxLength: 20 }],
    output: { maxChars: 200 },
    examples: [{ command: "sylo note read --id n1", description: "Read one." }],
  },
  async () => "A note.",
);
const commandLine = CommandLine.build([defineNamespace<object>({ name: "note", summary: "Notes." }, [noteRead])]);

function rig(phase?: (report: TurnPhaseReport) => void) {
  const store = memoryStore();
  const reports: TurnReport[] = [];
  const model = scriptedModel([{ text: ["Hello there."] }]);
  let nextId = 0;
  let scheduled: number | undefined;
  let now = 0;
  const host: TurnsHost<object> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model.streamFn,
    tool: () => ({ commandLine, ctx: {} }),
    send: () => {},
    serialize: (task) => task(),
    turning: () => {},
    now: () => now,
    newId: () => `turn-${++nextId}`,
    driveAt: (at) => {
      scheduled = at;
    },
    routeAt: (at) => {
      scheduled = at;
    },
    starved: () => {},
    ended: (report) => {
      reports.push(report);
    },
    ...(phase === undefined ? {} : { phase }),
  };
  const turns = new Turns(host);
  return {
    reports,
    run: async (text: string) => {
      const stored = await store.transcript.admit({ from: "person", text, clientMessageId: "c-1" }, 0);
      turns.admit(stored.message);
      await expect.poll(() => scheduled).toBeDefined();
      now = Math.max(now, scheduled ?? now);
      await turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
      await expect.poll(() => reports.length).toBeGreaterThanOrEqual(1);
    },
  };
}

describe("a turn's phase log", () => {
  test("every setting-up step is told as it begins, in order, content-free", async () => {
    const heard: TurnPhaseReport[] = [];
    const { run } = rig((report) => heard.push(report));
    await run("what is on today");
    expect(heard.map((each) => each.phase)).toEqual([
      "launch",
      "view",
      "read_first",
      "tool",
      "slots",
      "intake_read",
      "intake_run",
      "handed_on",
      "prompt",
      "recalled",
      "kept_state",
      "agent_run",
      "running",
    ]);
    expect(new Set(heard.map((each) => each.turnId))).toEqual(new Set(["turn-1"]));
    expect(heard.every((each) => each.kind === "message" && !each.resumed && each.stalls === 0)).toBe(true);
    // Nothing of the person's words reaches the report.
    expect(JSON.stringify(heard)).not.toContain("today");
  });

  test("a host that throws as it hears a phase still gets its reply", async () => {
    const { run, reports } = rig(() => {
      throw new Error("log down");
    });
    await run("hello");
    expect(reports[0]?.answered).toBe(true);
  });
});
