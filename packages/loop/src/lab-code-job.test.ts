// Lab: a job for their coding sessions is a background task that starts the session first, whatever the history marked the item with.
import type { CommandGate } from "@sylo/cli/autonomy";
import { describe, expect, it } from "vitest";
import {
  CODE_JOB_FIRST,
  CODE_JOB_HEAD,
  CODE_JOB_OFFLINE,
  codeJobGate,
  codeJobOpening,
  isCodeJobBrief,
  offlineFirstLine,
  startedSessionIn,
} from "./code-job.ts";
import { compile, type IntakeItem, type IntakePlan, routeOf, withFolderMatches, withoutOfflineSessionWork } from "./intake.ts";

const board = { lanes: new Map(), asks: new Map(), own: new Set(), sessions: new Set() } as unknown as Parameters<typeof compile>[1];
const WORDS = "Look up what disk-reaper does and write a how-to in /tmp/x.md. use sylo code";
const item: IntakeItem = { words: WORDS, route: "new", wants: "done", sessions: true };
const plan = (items: IntakeItem[]): IntakePlan => ({ ack: "Starting that in Code on your Mac.", items });
const FOLDER = "~/Developer/chief/ops/disk-reaper";

describe("a code job is a new task, by code", () => {
  it("routes new for a session item that wants work done, in lab, and answer where the switch is off", () => {
    expect(routeOf(item, true, true)).toBe("new");
    expect(routeOf({ ...item, route: "answer" }, true, true)).toBe("new");
    expect(routeOf(item, true)).toBe("answer");
    expect(routeOf({ ...item, wants: "know" }, true, true)).toBe("answer");
    expect(routeOf({ ...item, route: "steer" }, true, true)).toBe("steer");
    expect(routeOf({ ...item, route: "stop" }, true, true)).toBe("answer");
  });

  it("history replay: a folder seen lately marks the item for their sessions and it is still a code job with the folder", () => {
    const marked = withFolderMatches(plan([{ words: WORDS, route: "new", wants: "done" }]), [FOLDER]);
    expect(marked.items[0]).toMatchObject({ sessions: true, folder: FOLDER });
    const options = { sessionSteers: true as const, codeJobs: true as const };
    const [made] = compile(marked, board, () => true, undefined, undefined, options);
    expect(made?.route).toBe("new");
    expect(made?.code).toBe(true);
    expect(made?.lines[0]?.command).toContain(CODE_JOB_HEAD);
    expect(made?.lines[0]?.command).toContain(FOLDER);
    // without the switch (the default mode) the same plan stays an inline answer, as it was
    const [before] = compile(marked, board, () => true, undefined, undefined, { sessionSteers: true });
    expect(before?.route).toBe("answer");
    expect(before?.code).toBeUndefined();
  });

  it("with no computer online, work marked for their sessions is a plain task on Sylo's own computer, never a session start", () => {
    const own = withoutOfflineSessionWork(plan([{ ...item, route: "answer", folder: FOLDER, title: "Word count", brief: "Count the words and run it." }]));
    expect(own.items[0]).toEqual({ words: WORDS, route: "new", wants: "done", title: "Word count", brief: "Count the words and run it." });
    const options = { sessionSteers: true as const, codeJobs: true as const };
    const [made] = compile(own, board, () => true, undefined, undefined, options);
    expect(made?.route).toBe("new");
    expect(made?.code).toBeUndefined();
    expect(made?.lines[0]?.command ?? "").not.toContain(CODE_JOB_HEAD);
    // a question, a steer and a stop of a session stay as they were read
    const kept = plan([
      { ...item, wants: "know" },
      { ...item, route: "steer" },
      { ...item, route: "stop" },
    ]);
    expect(withoutOfflineSessionWork(kept)).toEqual(kept);
  });

  it("a code job names no folder it cannot name", () => {
    expect(codeJobOpening(undefined)).toContain("sylo remote list");
    expect(isCodeJobBrief(codeJobOpening(FOLDER))).toBe(true);
    expect(isCodeJobBrief("Find flights")).toBe(false);
  });
});

describe("the code job's first-command gate", () => {
  const call = (namespace: string, action: string): Parameters<CommandGate>[0] =>
    ({ namespace, action, gate: "read", flags: {} }) as Parameters<CommandGate>[0];
  const signal = new AbortController().signal;
  const open: CommandGate = async () => undefined;

  it("refuses everything but help, list, status and start until a start reached the desk", async () => {
    const held = codeJobGate();
    const gate = held.wrap(open);
    expect(await gate(call("mac", "code-exec"), signal)).toEqual(CODE_JOB_FIRST);
    expect(await gate(call("note", "search"), signal)).toEqual(CODE_JOB_FIRST);
    expect(await gate(call("remote", "send"), signal)).toEqual(CODE_JOB_FIRST);
    expect(await gate(call("help", "show"), signal)).toBeUndefined();
    expect(await gate(call("remote", "list"), signal)).toBeUndefined();
    expect(await gate(call("remote", "start"), signal)).toBeUndefined();
    // a start the parser refused leaves it shut
    held.reported({ action: "remote start", outcome: "error", code: "invalid_flag_value" });
    expect(await gate(call("mac", "code-exec"), signal)).toEqual(CODE_JOB_FIRST);
    // a start refused by the computer's own answer (not found, not allowed) reached the desk and opens it
    held.reported({ action: "remote start", outcome: "error", code: "not_allowed" });
    expect(await gate(call("mac", "code-exec"), signal)).toBeUndefined();
  });

  it("lets a task look through sessions that already ran (search, read) before it starts one", async () => {
    const gate = codeJobGate().wrap(open);
    expect(await gate(call("remote", "search"), signal)).toBeUndefined();
    expect(await gate(call("remote", "read"), signal)).toBeUndefined();
  });

  it("while their computers are offline it lets the task wait for one and nothing else, and does not loop on start", async () => {
    const held = codeJobGate();
    const gate = held.wrap(open);
    held.reported({ action: "remote start", outcome: "error", code: "unavailable" });
    expect(await gate(call("mac", "code-exec"), signal)).toEqual(CODE_JOB_OFFLINE);
    expect(await gate(call("journal", "list"), signal)).toEqual(CODE_JOB_OFFLINE);
    expect(await gate(call("remote", "start"), signal)).toEqual(CODE_JOB_OFFLINE);
    expect(await gate(call("mac", "wait"), signal)).toBeUndefined();
    // once the wait ended, one more start is let through
    held.reported({ action: "mac wait", outcome: "ran" });
    expect(await gate(call("remote", "start"), signal)).toBeUndefined();
    held.reported({ action: "remote start", outcome: "ran" });
    expect(await gate(call("journal", "list"), signal)).toBeUndefined();
  });

  it("says in a first line, by code, that every computer is offline and what happens", () => {
    expect(offlineFirstLine("Mac")).toBe("None of your Macs is online right now. I'll start this in your coding session as soon as one comes back.");
    expect(offlineFirstLine("PC")).toContain("None of your PCs is online");
  });

  it("opens on a start that ran", async () => {
    const held = codeJobGate();
    held.reported({ action: "remote start", outcome: "ran" });
    expect(await held.wrap(open)(call("remote", "read"), signal)).toBeUndefined();
  });
});

describe("a turn that started a session is never moved on (a second session of the same ask)", () => {
  const call = (id: string, command: string) => ({ role: "assistant", content: [{ type: "toolCall", id, name: "sylo", arguments: { command } }] }) as never;
  const result = (id: string, touched: boolean) =>
    ({ role: "toolResult", toolCallId: id, toolName: "sylo", content: [], isError: false, details: { touched }, timestamp: 0 }) as never;

  it("is true after a start that may have acted, false after a plain refusal, a list or no start", () => {
    expect(startedSessionIn([call("a", "sylo remote start --folder ~/x --their-words"), result("a", true)])).toBe(true);
    expect(startedSessionIn([call("a", "remote start --folder ~/x"), result("a", true)])).toBe(true);
    expect(startedSessionIn([call("a", "sylo remote start --folder ~/x"), result("a", false)])).toBe(false);
    expect(startedSessionIn([call("a", "sylo remote list"), result("a", true)])).toBe(false);
    expect(startedSessionIn([])).toBe(false);
  });
});
