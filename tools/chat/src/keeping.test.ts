import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { DIAGNOSTICS_MINOR, type ServerFrame, TURN_NAMES_MINOR } from "@sylo/protocol/client/frames";
import { ChatSession, type KeepingView } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { type Known, parseInput } from "./commands.ts";
import { changedKeeping, keepingLines, keepingStep } from "./keeping.ts";
import { keepingResultLines } from "./render.ts";

const USAGE = "/keeping · /keeping remember on|off · /keeping say on|off · /keeping leave <topic> · /keeping allow <topic>";
const known: Known = { isRun: () => false, isCard: () => false };
const plain = (_style: string, text: string): string => text;
const ops = new Map();
const kept: KeepingView = { state: "set", version: 4, setting: { remember: true, say: true, leaveOut: ["health", "my ex-husband"] }, at: 1000, ops };

describe("/keeping, typed", () => {
  it.each([
    ["/keeping", { kind: "keeping" }],
    ["/keeping remember off", { kind: "keeping", change: { remember: false } }],
    ["/keeping remember on", { kind: "keeping", change: { remember: true } }],
    ["/keeping say off", { kind: "keeping", change: { say: false } }],
    ["/keeping leave my  ex-husband", { kind: "keeping", change: { leave: "my  ex-husband" } }],
    ["/keeping allow health", { kind: "keeping", change: { allow: "health" } }],
    ["/keeping remember", { kind: "usage", usage: USAGE }],
    ["/keeping remember maybe", { kind: "usage", usage: USAGE }],
    ["/keeping remember on off", { kind: "usage", usage: USAGE }],
    ["/keeping leave", { kind: "usage", usage: USAGE }],
    ["/keeping forget everything", { kind: "usage", usage: USAGE }],
  ])("%s", (line, expected) => {
    expect(parseInput(line, known)).toEqual(expected);
  });
});

describe("a change of what Sylo keeps, made from the setting shown", () => {
  it("is the whole setting with the one thing changed, from the version shown", () => {
    expect(changedKeeping(kept, { remember: false })).toEqual({ setting: { remember: false, say: true, leaveOut: ["health", "my ex-husband"] }, version: 4 });
    expect(changedKeeping(kept, { say: false })).toEqual({ setting: { remember: true, say: false, leaveOut: ["health", "my ex-husband"] }, version: 4 });
    expect(changedKeeping(kept, { allow: "Health" })).toBe('"Health" isn\'t among the topics left out');
    expect(changedKeeping(kept, { allow: "health" })).toEqual({ setting: { remember: true, say: true, leaveOut: ["my ex-husband"] }, version: 4 });
  });

  it("writes a topic as it is kept: one space between words, plain apostrophes and hyphens", () => {
    const typed = `  my  sister${String.fromCodePoint(0x2019)}s  wedding `;
    expect(changedKeeping(kept, { leave: typed })).toEqual({
      setting: { remember: true, say: true, leaveOut: ["health", "my ex-husband", "my sister's wedding"] },
      version: 4,
    });
  });

  it("is made over the setting that holds until one is set when your Sylo can't read the one it keeps, at the version named", () => {
    expect(changedKeeping({ state: "unavailable", version: 7, ops }, { remember: false })).toEqual({
      setting: { remember: false, say: true, leaveOut: [] },
      version: 7,
    });
  });

  it("is made under the marker of the store the setting was shown under, and under none from a Sylo that marks none", () => {
    const marked: KeepingView = { ...kept, store: "store-a" };
    expect(changedKeeping(marked, { remember: false })).toEqual({
      setting: { remember: false, say: true, leaveOut: ["health", "my ex-husband"] },
      version: 4,
      store: "store-a",
    });
    expect(changedKeeping(marked, { say: false })).toMatchObject({ version: 4, store: "store-a" });
    expect(changedKeeping(marked, { leave: "money" })).toMatchObject({ version: 4, store: "store-a" });
    expect(changedKeeping(marked, { allow: "health" })).toMatchObject({ version: 4, store: "store-a" });
    expect(changedKeeping({ state: "unavailable", version: 7, store: "store-b", ops }, { remember: false })).toMatchObject({ version: 7, store: "store-b" });
    expect(changedKeeping(kept, { remember: false })).not.toHaveProperty("store");
  });

  it("isn't made before the setting came, or on an older Sylo", () => {
    for (const state of ["offline", "waiting", "unsupported"] as const) {
      expect(typeof changedKeeping({ state, ops }, { remember: false })).toBe("string");
    }
  });
});

describe("what Sylo keeps, shown", () => {
  it("shows the setting your Sylo sent, and never one when none was read", () => {
    expect(keepingLines(kept)).toEqual([
      "· what your Sylo keeps (version 4):",
      "   remember new things: on",
      "   say what it noted: on",
      '   leaves out: "health", "my ex-husband"',
    ]);
    expect(keepingLines({ state: "set", version: 0, setting: { remember: false, say: false, leaveOut: [] }, ops })).toEqual([
      "· what your Sylo keeps (version 0, never set):",
      "   remember new things: off, so your Sylo adds no notes",
      "   say what it noted: off",
      "   leaves out: nothing",
    ]);
    for (const state of ["offline", "waiting", "unsupported", "unavailable"] as const) {
      const lines = keepingLines({ state, ops });
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain("remember new things");
    }
    expect(keepingLines({ state: "unavailable", version: 3, ops })[0]).toContain("adds no notes");
  });

  it("shows the marker of the store the version counts in, where your Sylo says it", () => {
    expect(keepingLines({ ...kept, store: "store-a" })[0]).toBe("· what your Sylo keeps (version 4, store store-a):");
    expect(keepingLines({ state: "set", version: 0, setting: { remember: true, say: true, leaveOut: [] }, store: "store-a", ops })[0]).toBe(
      "· what your Sylo keeps (version 0, never set, store store-a):",
    );
  });

  it("says what became of a change in words that promise no more than is true", () => {
    expect(keepingResultLines({ opId: "op-1", outcome: "done" }, plain)).toEqual(["· done: the setting is as you asked, on every device; /keeping shows it"]);
    expect(keepingResultLines({ opId: "op-1", outcome: "refused", code: "changed" }, plain)[0]).toContain("changed meanwhile");
    expect(keepingResultLines({ opId: "op-1", outcome: "refused", code: "stale" }, plain)).toEqual([
      "! not done: the setting was read again from where your Sylo keeps it apart, so this change no longer names it: /keeping shows it as it is now",
    ]);
    expect(keepingResultLines({ opId: "op-1", outcome: "refused", code: "later_code" }, plain)[0]).toContain("refused it (later_code)");
    expect(keepingResultLines({ opId: "op-1", outcome: "unknown" }, plain)[0]).toContain("may or may not have changed");
    expect(keepingResultLines({ opId: "op-1", outcome: "offline" }, plain)[0]).toContain("not sent");
  });
});

describe("a typed change, sent", () => {
  /** A session on a connection of `minor` whose sync held the setting at version 4, under `store-a` where your Sylo marks it. */
  function session(minor: number): ChatSession {
    const chat = new ChatSession({ afterSeq: 0, newId: () => "id" });
    chat.connected();
    const marked = minor >= TURN_NAMES_MINOR ? { store: "store-a" } : {};
    const frames: ServerFrame[] = [
      // from the minor that says so on, a welcome names the server's highest minor: here the connection's own
      { type: "welcome", minor, latestSeq: 0, ...(minor >= DIAGNOSTICS_MINOR ? { serverMinor: minor } : {}) },
      { type: "keeping", version: 4, remember: true, say: true, leaveOut: ["health"], at: 1000, ...marked },
      { type: "pong" },
    ];
    for (const frame of frames) {
      chat.received(encodeServerFrame(frame, minor));
    }
    return chat;
  }

  const sent = (step: ReturnType<typeof keepingStep>): unknown[] =>
    typeof step === "string"
      ? [step]
      : step.frames.map((wire) => {
          const frame = decodeClientFrame(wire);
          return frame.ok ? frame.frame : frame.code;
        });

  it("names the version shown and the marker it was shown under, and no marker to a Sylo that marks none", () => {
    expect(sent(keepingStep(session(TURN_NAMES_MINOR), { remember: false }))).toEqual([
      { type: "keeping_set", opId: expect.any(String), keeping: { remember: false, say: true, leaveOut: ["health"] }, version: 4, store: "store-a" },
    ]);
    expect(sent(keepingStep(session(TURN_NAMES_MINOR - 1), { say: false }))).toEqual([
      { type: "keeping_set", opId: expect.any(String), keeping: { remember: true, say: false, leaveOut: ["health"] }, version: 4 },
    ]);
  });

  it("says why instead when the change can't be made from what is shown", () => {
    const offline = new ChatSession({ afterSeq: 0, newId: () => "id" });
    expect(keepingStep(offline, { remember: false })).toBe("the setting hasn't come from your Sylo yet: /keeping shows it once it has");
    expect(keepingStep(session(TURN_NAMES_MINOR), { allow: "money" })).toBe('"money" isn\'t among the topics left out');
  });
});
