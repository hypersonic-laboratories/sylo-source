// A session's background tasks: what the badge counts, what the sheet's two sections hold, what a command's lines read as, and how the store keeps them over the scripted host.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixture } from "./fixture";
import type { CodeTask } from "./source";
import { resetCode, useCode } from "./store";
import {
  agoWords,
  BRIEF_LINES,
  briefCut,
  compactCount,
  elapsedWords,
  factsLine,
  groupsOf,
  isRunning,
  NO_STEADY,
  outputOf,
  pillOf,
  ranFor,
  STEADY_MS,
  shortStep,
  stateWords,
  steadyOf,
  tallyOf,
  timesOf,
} from "./tasks";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  vi.useRealTimers();
});

const task = (id: string, kind: CodeTask["kind"], state: CodeTask["state"], text = id): CodeTask => ({ id, kind, state, text });

describe("a session's background tasks", () => {
  it("counts the running ones on the badge, and the ended ones apart", () => {
    const tasks = [
      task("a", "agent", "running"),
      task("b", "shell", "running"),
      task("c", "agent", "finished"),
      task("d", "shell", "failed"),
      task("e", "agent", "stopped"),
    ];
    expect(tallyOf(tasks)).toEqual({ working: 2, asking: 0, finished: 3 });
    expect(tallyOf([])).toEqual({ working: 0, asking: 0, finished: 0 });
    expect(tasks.filter(isRunning).map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("puts the running ones in the sheet's first section and every other in its second, each in the order the host gave", () => {
    const tasks = [task("a", "agent", "finished"), task("b", "shell", "running"), task("c", "agent", "stopped"), task("d", "agent", "running")];
    const groups = groupsOf(tasks);
    expect(groups.running.map((t) => t.id)).toEqual(["b", "d"]);
    expect(groups.finished.map((t) => t.id)).toEqual(["a", "c"]);
  });

  it("says a state in a word", () => {
    expect([stateWords("running"), stateWords("finished"), stateWords("failed"), stateWords("stopped")]).toEqual(["Running", "Done", "Failed", "Stopped"]);
  });

  it("names a task's model as the picker does, and shows an id nobody names as it came", () => {
    const line = (model: string) => factsLine({ ...task("a", "agent", "running"), facts: { model, startedMs: 0, tokens: 0, uses: 0 } }, 0);
    expect(line("claude-sonnet-5-5")).toContain("Sonnet 5.5");
    expect(line("claude-opus-5-5[1m]")).toContain("Opus 5.5 (1M context)");
    expect(line("claude-haiku-4")).toContain("Haiku 4");
    expect(line("gpt-5-codex")).toContain("gpt-5-codex");
  });

  it("says how long and how much as the Mac's own panel does", () => {
    expect([elapsedWords(0), elapsedWords(45_000), elapsedWords(64_000), elapsedWords(857_000), elapsedWords(7_500_000)]).toEqual([
      "0s",
      "45s",
      "1m 4s",
      "14m 17s",
      "2h 5m",
    ]);
    expect([compactCount(19), compactCount(999), compactCount(1000), compactCount(115_000), compactCount(477_600), compactCount(1_460_000)]).toEqual([
      "19",
      "999",
      "1k",
      "115k",
      "477.6k",
      "1.5m",
    ]);
  });

  it("gives a row model, duration, tokens and tool uses, with the duration of a running task counted to now and a finished one's to its end", () => {
    const now = 1_794_013_200_000 + 857_000;
    const going: CodeTask = {
      ...task("a", "agent", "running"),
      facts: { model: "claude-sonnet-5-5", startedMs: 1_794_013_200_000, tokens: 477_600, uses: 192 },
    };
    expect(factsLine(going, now)).toBe("Sonnet 5.5 · 14m 17s · 477.6k tokens · 192 tool uses");
    expect(factsLine(going, now + 3000)).toBe("Sonnet 5.5 · 14m 20s · 477.6k tokens · 192 tool uses");
    const done: CodeTask = {
      ...task("b", "agent", "finished"),
      facts: { model: "claude-opus-5-5", startedMs: 1_794_013_200_000, endedMs: 1_794_013_361_000, tokens: 41_200, uses: 1 },
    };
    // an ended task says when it ended and how long it ran, as the desktop app's panel does
    expect(factsLine(done, 1_794_013_361_000 + 600_000)).toBe("Opus 5.5 · Completed 10m ago · ran 2m 41s · 41.2k tokens · 1 tool use");
    expect(factsLine({ ...done, state: "failed" }, 1_794_013_361_000 + 120_000)).toBe("Opus 5.5 · Failed 2m ago · ran 2m 41s · 41.2k tokens · 1 tool use");
    expect(ranFor(done, now)).toBe("2m 41s");
    // what the records leave out is left out, and an older Mac that names no figure says what kind it is
    expect(factsLine({ ...task("c", "agent", "running"), facts: { startedMs: 1_794_013_200_000, tokens: 0, uses: 0 } }, now)).toBe("14m 17s");
    expect(factsLine(task("d", "agent", "running"), now)).toBe("Task");
    expect(factsLine(task("e", "shell", "running"), now)).toBe("Command");
    expect(
      factsLine(
        { ...task("f", "shell", "finished"), facts: { startedMs: 1_794_013_200_000, endedMs: 1_794_013_203_000, tokens: 0, uses: 0 } },
        1_794_013_203_000 + 12_000,
      ),
    ).toBe("Command · Completed 12s ago · ran 3s");
  });

  it("says how long ago in the panel's words", () => {
    expect([agoWords(2000), agoWords(45_000), agoWords(600_000), agoWords(3 * 3_600_000), agoWords(2 * 86_400_000)]).toEqual([
      "just now",
      "45s ago",
      "10m ago",
      "3h ago",
      "2d ago",
    ]);
  });

  it("gives a task's status line when it started and, once it has ended, when it finished", () => {
    const clock = /^(Started|Finished) [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}:\d{2}\s(AM|PM) \S+$/;
    const going: CodeTask = { ...task("a", "agent", "running"), facts: { startedMs: 1_794_013_200_000, tokens: 1, uses: 1 } };
    const done: CodeTask = { ...going, state: "finished", facts: { startedMs: 1_794_013_200_000, endedMs: 1_794_013_204_000, tokens: 1, uses: 1 } };
    expect(timesOf(going).map((line) => line.split(" ")[0])).toEqual(["Started"]);
    expect(timesOf(done).map((line) => line.split(" ")[0])).toEqual(["Started", "Finished"]);
    for (const line of timesOf(done)) expect(line).toMatch(clock);
    // the finish is four seconds after the start, on the same clock
    expect(timesOf(done)[0]?.replace("Started ", "").slice(0, -2)).not.toBe(timesOf(done)[1]?.replace("Finished ", "").slice(0, -2));
    expect(timesOf(task("b", "agent", "running"))).toEqual([]);
    // a running task has no end even where a stale record names one
    expect(timesOf({ ...going, facts: { startedMs: 1_794_013_200_000, endedMs: 1_794_013_204_000, tokens: 1, uses: 1 } }).length).toBe(1);
  });

  it("puts the running count in the pill, and no pill while none runs", () => {
    const tasks = [
      task("a", "agent", "running"),
      task("b", "shell", "running"),
      task("c", "agent", "finished"),
      task("d", "agent", "failed"),
      task("e", "agent", "stopped"),
    ];
    expect(pillOf(tasks)).toBe(2);
    expect(pillOf(tasks.filter((t) => !isRunning(t)))).toBeUndefined();
    expect(pillOf([])).toBeUndefined();
  });

  it("cuts a brief at about eight lines as they are drawn, whatever its newlines", () => {
    expect(briefCut("Audit the spec.")).toBeUndefined();
    // eight short lines are eight lines; a ninth is cut
    const eight = Array.from({ length: BRIEF_LINES }, (_, i) => `line ${i + 1}`).join("\n");
    expect(briefCut(eight)).toBeUndefined();
    expect(briefCut(`${eight}\nline 9`)).toBe(`${eight}…`);
    // one paragraph of 400 characters, no newline in it, is about 14 lines drawn: it is cut, to the lines that fit, at a word
    const paragraph = Array.from({ length: 67 }, (_, i) => `w${String(i).padStart(3, "0")}`).join(" ");
    expect(paragraph.length).toBeGreaterThan(330);
    const cut = briefCut(paragraph);
    expect(cut).toBeDefined();
    expect(cut?.endsWith("…")).toBe(true);
    expect((cut?.length ?? 0) <= 8 * 30 + 1).toBe(true);
    expect(cut).not.toContain("\n");
    expect(paragraph.startsWith((cut ?? "").slice(0, -1))).toBe(true);
    expect((cut ?? "").slice(0, -1).endsWith(" ")).toBe(false);
    // five paragraphs are cut at the same place
    expect(briefCut(Array.from({ length: 5 }, () => paragraph).join("\n\n"))?.endsWith("…")).toBe(true);
  });

  it("names a step by its short name", () => {
    expect(shortStep("Read /private/tmp/remote-bench/tasks/notes2/part1.txt")).toBe("Read part1.txt");
    expect(shortStep("Grep fn describe in apps/desktop/src-tauri/host-core")).toBe("Grep fn describe in host-core");
    expect(shortStep("Bash pnpm dev --port 4310")).toBe("Bash pnpm dev --port 4310");
    expect(shortStep("Read ~/notes/")).toBe("Read notes");
  });

  it("reads a command's lines as what it printed", () => {
    expect(outputOf(["output: > vite", "output:   ready in 612 ms"])).toEqual(["> vite", "  ready in 612 ms"]);
    expect(outputOf(["no prefix"])).toEqual(["no prefix"]);
  });
});

describe("a session's background tasks in the store", () => {
  it("keeps the tasks the host names when the session is opened, two going and one finished", async () => {
    const host = createFixture("background", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    await vi.advanceTimersByTimeAsync(50);
    const thread = useCode.getState().threads[host.focus ?? ""];
    expect(thread?.tasks.map((t) => [t.kind, t.state])).toEqual([
      ["agent", "running"],
      ["shell", "running"],
      ["agent", "finished"],
    ]);
    expect(tallyOf(thread?.tasks ?? []).working).toBe(2);
  });

  it("has no tasks for a session the host names none of", async () => {
    const host = createFixture("finished", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    await vi.advanceTimersByTimeAsync(50);
    expect(useCode.getState().threads[host.focus ?? ""]?.tasks).toEqual([]);
  });

  it("reads one task's own lines by its id: a sub-agent's transcript, and what a command printed", async () => {
    const host = createFixture("background", { hold: true });
    useCode.getState().attach(host);
    const session = useCode.getState().snapshot.sessions.find((s) => s.key === host.focus);
    if (!session || !host.readTask) throw new Error("no session or no task reads");
    const agent = await host.readTask(session, "a7f3c91e2b", { last: true });
    expect(agent?.lines[0]).toMatch(/^you said: Audit/);
    expect(agent?.tasks).toBeUndefined();
    const shell = await host.readTask(session, "bn62g2bmx", { last: true });
    expect(shell?.lines.every((l) => l.startsWith("output: "))).toBe(true);
    // a task the host does not name reads nothing
    expect(await host.readTask(session, "nope", { last: true })).toBeUndefined();
  });

  it("names the tasks on a read after the cursor too, as the poll reads", async () => {
    const host = createFixture("background", { hold: true });
    useCode.getState().attach(host);
    const session = useCode.getState().snapshot.sessions.find((s) => s.key === host.focus);
    if (!session) throw new Error("no session");
    const before = await host.read(session, 0);
    expect((before as { tasks?: readonly CodeTask[] }).tasks?.filter(isRunning)).toHaveLength(2);
  });
});

describe("the steady tally (the header circle does not flicker when the host flips a task each turn)", () => {
  const T0 = 1_000_000;
  const run = (state: CodeTask["state"]) => [task("team", "agent", state), task("old", "agent", "finished")];

  it("holds the running count across reads that alternate running and finished within 8 seconds, and drops it after", () => {
    let at = T0;
    let steady = NO_STEADY;
    const read = (tasks: readonly CodeTask[], gap: number) => {
      at += gap;
      const got = steadyOf(steady, tasks, at);
      steady = got.next;
      return got;
    };
    expect(read(run("running"), 0).tally).toEqual({ working: 1, asking: 0, finished: 1 });
    for (const [state, gap] of [
      ["finished", 2000],
      ["running", 2000],
      ["finished", 2000],
      ["finished", 2000],
    ] as const) {
      expect(read(run(state), gap).tally.working).toBe(1);
    }
    // the last read that said running was 4 s ago; the last 8 s window ends 8 s after it
    const held = read(run("finished"), 3999);
    expect(held.tally.working).toBe(1);
    expect(held.expiresAt).toBe(T0 + 4000 + STEADY_MS);
    expect(read(run("finished"), 2).tally).toEqual({ working: 0, asking: 0, finished: 2 });
  });

  it("holds the circle through a read that names no task, then lets it go", () => {
    const first = steadyOf(NO_STEADY, run("running"), T0);
    const none = steadyOf(first.next, [], T0 + 2000);
    expect(none.any).toBe(true);
    expect(none.tally.working).toBe(1);
    const later = steadyOf(none.next, [], T0 + STEADY_MS + 1);
    expect(later).toMatchObject({ any: false, tally: { working: 0 } });
    expect(later.expiresAt).toBeUndefined();
  });

  it("ends a failed or stopped task at once and counts tasks that never ran as finished", () => {
    const first = steadyOf(NO_STEADY, [task("a", "agent", "running"), task("b", "shell", "running")], T0);
    const next = steadyOf(first.next, [task("a", "agent", "failed"), task("b", "shell", "stopped")], T0 + 1000);
    expect(next.tally).toEqual({ working: 0, asking: 0, finished: 2 });
    expect(steadyOf(NO_STEADY, run("finished"), T0).tally).toEqual({ working: 0, asking: 0, finished: 2 });
  });
});
