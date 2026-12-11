/** A session's background tasks for its header: the read that names them, the pace, and where the circle stands (the header's end, in the session on screen). */
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import type { Session } from "./model";
import type { CodeSource, CodeTask, ReadResult } from "./source";
import { type AppStateLike, nextTasksReadMs, readTasks, sameTaskList, startTasksPoll, TASKS_FAST_MS, TASKS_SLOW_MS } from "./tasks";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");

const task = (id: string, state: CodeTask["state"] = "running"): CodeTask => ({ id, kind: "agent", state, text: `Task ${id}` });
const session = { key: "s1", hostId: "h1" } as unknown as Session;
const result = (over: Partial<ReadResult>): ReadResult => ({ lines: [], cursor: 7, state: "waiting", more: false, ...over });

describe("a session's tasks, read for its header", () => {
  it("reads the newest page first and only what came past the cursor after it", async () => {
    const readTail = vi.fn(async () => result({ cursor: 40, tasks: [task("a")] }));
    const next = vi.fn(async () => result({ cursor: 41, tasks: [task("a", "finished")] }));
    const source = { readTail, read: next } as unknown as CodeSource;
    expect(await readTasks(source, session, undefined)).toEqual({ cursor: 40, tasks: [task("a")] });
    expect(readTail).toHaveBeenCalledWith(session, { last: true });
    expect(await readTasks(source, session, 40)).toEqual({ cursor: 41, tasks: [task("a", "finished")] });
    expect(next).toHaveBeenCalledWith(session, 40);
  });

  it("reads from the start where the connection has no tail read, and says nothing for a refusal", async () => {
    const read0 = vi.fn(async () => result({ cursor: 3 }));
    expect(await readTasks({ read: read0 } as unknown as CodeSource, session, undefined)).toEqual({ cursor: 3, tasks: undefined });
    expect(read0).toHaveBeenCalledWith(session, 0);
    const refused = { read: async () => ({ ok: false, code: "no_answer" }) } as unknown as CodeSource;
    expect(await readTasks(refused, session, 5)).toBeUndefined();
  });

  it("holds the list while nothing in it changed, and reads quickly only while one runs or the sheet is open", () => {
    expect(sameTaskList([task("a")], [task("a")])).toBe(true);
    expect(sameTaskList([task("a")], [task("a", "finished")])).toBe(false);
    expect(sameTaskList([task("a")], [task("a"), task("b")])).toBe(false);
    expect(nextTasksReadMs([task("a")], false)).toBe(TASKS_FAST_MS);
    expect(nextTasksReadMs([task("a", "finished")], true)).toBe(TASKS_FAST_MS);
    expect(nextTasksReadMs([task("a", "finished")], false)).toBe(TASKS_SLOW_MS);
    expect(nextTasksReadMs([], false)).toBe(TASKS_SLOW_MS);
  });

  it("stands the Background tasks circle at the header's end in the session on screen, always, and not as a row of the menu", () => {
    const header = read("./CodeHeader.tsx");
    const view = read("./thread/ThreadView.tsx");
    expect(header).toMatch(/<View pointerEvents="box-none" style=\{\[styles\.slot, styles\.end, slotWidth\]\}>\s*\{tasks\}/);
    expect(view).toContain("useSessionTasks(");
    expect(view).toContain("tasks={tasksControl}");
    expect(view).toMatch(/<SessionTasks sessionKey=\{sessionKey\} tasks=\{tasks\}/);
    expect(view).not.toMatch(/\bonTasks\b/);
  });
});

describe("the poll reads only while the thread is on screen and the app is in front", () => {
  const rig = () => {
    let state = "active";
    let listener: ((s: string) => void) | undefined;
    const appState: AppStateLike = {
      get currentState() {
        return state;
      },
      addEventListener: (_t, l) => {
        listener = l;
        return { remove: () => (listener = undefined) };
      },
    };
    const read = vi.fn(async () => result({ cursor: 1, tasks: [task("a", "finished")] }));
    const source = { readTail: read, read } as unknown as CodeSource;
    return { appState, source, read, set: (s: string) => ((state = s), listener?.(s)), listening: () => listener !== undefined };
  };

  it("reads every 20 s while nothing runs, 4 s while the sheet is open, and nothing in the background (about 3 frames a minute, 15 with the sheet open)", async () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      let open = false;
      const stop = startTasksPoll({ source: r.source, session, open: () => open, onTasks: () => {}, appState: r.appState });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(r.read).toHaveBeenCalledTimes(4); // at once, then 20, 40, 60 s
      r.read.mockClear();
      open = true;
      await vi.advanceTimersByTimeAsync(20_000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(r.read.mock.calls.length).toBeGreaterThanOrEqual(15);
      r.read.mockClear();
      r.set("background");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(r.read).not.toHaveBeenCalled();
      r.set("active");
      await vi.advanceTimersByTimeAsync(1);
      expect(r.read).toHaveBeenCalledTimes(1);
      stop();
      r.read.mockClear();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(r.read).not.toHaveBeenCalled();
      expect(r.listening()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts only for a thread that is live and in front, and the screen passes whether it is", () => {
    const hook = read("./useSessionTasks.ts");
    expect(hook).toContain("startTasksPoll(");
    expect(hook).toMatch(/if \(!live \|\| !focused \|\| streamed \|\|/);
    expect(read("./thread/ThreadView.tsx")).toMatch(/tasksOpen \|\| tasksPaneOpen \|\| railOpen \|\| railCard,\s*live,\s*focused,/);
    expect(read("./CodeScreen.tsx")).toMatch(/useIsFocused\(\)[\s\S]*focused=\{focused\}/);
  });
});

describe("the sheet with no task says what RS's says", () => {
  it("a headline and one line under it, centred", () => {
    const sheet = read("./TasksSheet.tsx");
    expect(sheet).toMatch(/<Text variant="headline" align="center">\s*\{t`No background tasks yet`\}\s*<\/Text>/);
    expect(sheet).toContain("When this session hands work to a subagent, you can follow it here.");
    expect(sheet).not.toContain("show up here, with what they are doing");
  });
});
