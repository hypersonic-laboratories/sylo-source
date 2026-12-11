// biome-ignore-all lint/security/noSecrets: the words below are made up for the tests.
// A lab task that fails after its findings are in ends with those findings, not with the "got stuck" line: one closing call with no tools writes the answer from what it
// read (`Runs.#closingAnswer`, `run-closing.ts`). A run with nothing read, a stopped run, a call that fails and end as they always did.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { BACKGROUND_RUN_LIMITS, type RunLimits } from "./agent-run.ts";
import { failureMessage } from "./failure-outcome.ts";
import { blockerOf, CLOSING_INSTRUCTION, closingContext, newestWithin, readsOf } from "./run-closing.ts";
import { RUN_NOTICES, type RunFrame, type RunReport, Runs, type RunsHost } from "./runs.ts";
import { type ModelCall, memoryStore, type Scripted, scriptedModel } from "./testing.ts";

const SIGNAL = new AbortController().signal;
const FLIGHTS = { title: "Finding flights to Lisbon", brief: "Direct flights from Oakland to Lisbon next Friday." };
const NOW = Date.UTC(2026, 10, 10, 9, 0);
const READ = 'sylo calc eval --expr "2+2"';
const ANSWER = "The best I found is 4 (as a stand-in for the fare). I could not check the other sites.";

interface Rig {
  readonly runs: Runs<SyloContext>;
  readonly frames: RunFrame[];
  readonly reports: RunReport[];
  readonly calls: readonly ModelCall[];
  said(): string[];
}

function rig(script: readonly Scripted[], more: Partial<RunsHost<SyloContext>> = {}, options: { readonly limits?: RunLimits } = {}): Rig {
  const store = memoryStore();
  const model = scriptedModel(script);
  const frames: RunFrame[] = [];
  const reports: RunReport[] = [];
  let ids = 0;
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    model: () => model.streamFn,
    tool: (access) => ({ commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now: NOW, runs: access }).ctx }),
    send: (frame) => frames.push(frame),
    serialize: (task) => task(),
    changed: () => {},
    requeued: () => {},
    now: () => NOW,
    newId: () => `id${++ids}`,
    driveAt: () => {},
    ended: (report) => reports.push(report),
    failed: () => {},
    ...more,
  };
  const runs = new Runs(host, options);
  return { runs, frames, reports, calls: model.calls, said: () => store.messages.flatMap((message) => (message.from === "sylo" ? [message.text] : [])) };
}

async function run(sylo: Rig): Promise<void> {
  await sylo.runs.conversation({ source: () => LEGACY_SOURCE }).start(FLIGHTS, SIGNAL, undefined);
  await sylo.runs.drive({ endsAt: NOW + 600_000, retryCount: 0 });
}

const STUCK = RUN_NOTICES.lost_thread(FLIGHTS.title);
const outcomes = (frames: readonly RunFrame[]): string[] => frames.flatMap((frame) => (frame.type === "run_end" ? [frame.outcome] : []));

describe("lab's failed task is told by code, two sentences", () => {
  const Long =
    "Every click gets stopped and the passcard list stays opaque. I tried twice and the browser would not load at all. Here is a long story of what each screen showed.";
  const told = failureMessage(FLIGHTS.title, "other");

  test("a run that fails is never told by code's two sentences: the run's own notice stands", async () => {
    const sylo = rig([{ text: [Long], fail: true }, { text: [Long] }]);
    await run(sylo);
    expect(sylo.said()).not.toContain(told);
    expect(sylo.said().join("\n")).toContain("got stuck");
    expect(outcomes(sylo.frames)).toEqual(["failed"]);
  });

  test("a run that read something and then failed ends with its closing call's words, not code's two sentences", async () => {
    const sylo = rig([{ commands: [READ] }, { text: [Long], fail: true }, { text: [ANSWER] }]);
    await run(sylo);
    expect(sylo.said()).not.toContain(told);
    expect(sylo.said()).toContain(ANSWER);
  });

  const user = (text: string) => ({ role: "user" as const, content: text, timestamp: 1 });
  const result = (text: string, isError = false, blocker?: string) => ({
    role: "toolResult" as const,
    toolCallId: "c",
    toolName: "sylo",
    content: [{ type: "text" as const, text }],
    isError,
    ...(blocker === undefined ? {} : { details: { blocker } }),
    timestamp: 1,
  });

  test("the class of the last error result that carries one, read from its field; the words of a result decide nothing", () => {
    expect(blockerOf([user("brief"), result("clicking was refused", true, "mac_in_use"), result("Opened the page.")])).toBe("mac_in_use");
    expect(blockerOf([user("brief"), result("Something happened.", true, "signed_out")])).toBe("signed_out");
    expect(blockerOf([user("brief"), result("Something happened.", true, "unavailable")])).toBe("unavailable");
    // the words say it, the field does not: no class
    expect(blockerOf([user("brief"), result("The site asked me to sign in first.", true)])).toBe("other");
    expect(blockerOf([user("brief"), result("The page is blocked.", true)])).toBe("other");
    expect(blockerOf([user("brief"), result("Opened the page.")])).toBe("other");
    // not an error: a class on an answer is content
    expect(blockerOf([user("brief"), result("You must sign in to see more", false, "signed_out")])).toBe("other");
  });

  test("without the flag a run that found nothing gets no closing call and its own notice", async () => {
    const sylo = rig([{ text: ["Hm"], fail: true }]);
    await run(sylo);
    expect(sylo.calls).toHaveLength(1);
    expect(sylo.said().join("\n")).not.toContain(told);
  });
});

describe("a lab task that fails with findings ends with them", () => {
  test("C1: it reads two results and then fails: one closing call with no tools, its text is the result, and no stuck line", async () => {
    const sylo = rig([{ commands: [READ] }, { commands: [READ] }, { text: ["Hm"], fail: true }, { text: [ANSWER] }]);
    await run(sylo);
    expect(sylo.calls).toHaveLength(4);
    const closing = sylo.calls[3];
    expect((closing?.options as { toolChoice?: string } | undefined)?.toolChoice).toBe("none");
    expect(JSON.stringify(closing?.wire)).toContain(CLOSING_INSTRUCTION.slice(0, 40));
    expect(JSON.stringify(closing?.wire)).toContain("result 1");
    expect(sylo.said()).toEqual([ANSWER]);
    expect(sylo.said().join("\n")).not.toContain("got stuck");
    expect(outcomes(sylo.frames)).toEqual(["done"]);
    expect(sylo.reports).toMatchObject([{ outcome: "done" }]);
    expect(JSON.stringify(sylo.reports)).not.toContain("lost_thread");
  });

  describe("the closing call's words", () => {
    const Watched = [
      "The price is 53.74, under your 60.",
      "I'll keep an eye on it and tell you when it moves.",
      "```sylo-ui",
      '{"type":"Buttons","buttons":[{"label":"Watch the price for me"}]}',
      "```",
    ].join("\n");
    const flagged = async (sylo: Rig, watchCard: boolean): Promise<void> => {
      await sylo.runs
        .conversation({ source: () => LEGACY_SOURCE, turn: () => "turn-1" })
        .start({ ...FLIGHTS, ...(watchCard ? { watchCard: true as const } : {}) }, SIGNAL, undefined);
      await sylo.runs.drive({ endsAt: NOW + 600_000, retryCount: 0 });
    };

    test("C7: an unflagged run's closing text is kept as written", async () => {
      const sylo = rig([{ commands: [READ] }, { text: ["Hm"], fail: true }, { text: [Watched] }]);
      await flagged(sylo, false);
      expect(sylo.said().join("\n")).toContain("sylo-ui");
    });
  });

  test("C2: a run that read nothing gets the notice and no closing call", async () => {
    const sylo = rig([{ text: ["Hm"], fail: true }, { text: [ANSWER] }]);
    await run(sylo);
    expect(sylo.calls).toHaveLength(1);
    expect(sylo.said()).toEqual([STUCK]);
    expect(sylo.reports).toMatchObject([{ outcome: "failed", notice: "lost_thread" }]);
  });

  test("C3: a closing call that fails, or says nothing, gives the notice as before", async () => {
    for (const closing of [{ text: ["Hm"], fail: true as const }, { text: [] }]) {
      const sylo = rig([{ commands: [READ] }, { text: ["Hm"], fail: true }, closing]);
      await run(sylo);
      expect(sylo.calls).toHaveLength(3);
      expect(sylo.said()).toEqual([STUCK]);
      expect(sylo.reports).toMatchObject([{ outcome: "failed", notice: "lost_thread" }]);
    }
  });

  test("C5b: a lab task that never repeats a command is ended by the day's paid-work ceiling, not by a count of its own", async () => {
    const limits = BACKGROUND_RUN_LIMITS;
    const reads = Array.from({ length: 130 }, (_, at) => ({ commands: [`sylo calc eval --expr "2+${at}"`] }));
    const sylo = rig([...reads, { text: ["Hm"], fail: true }, { text: [ANSWER] }], { dayLimited: () => true }, { limits });
    await run(sylo);
    expect(sylo.calls).toHaveLength(131);
    expect(sylo.reports).toMatchObject([{ outcome: "failed", notice: "day_limit" }]);
  });

  test("C5: a model problem or a limit keeps its own line and makes no closing call", async () => {
    const sylo = rig([{ commands: [READ] }, { text: [], fail: true, problem: "overloaded" }, { text: [ANSWER] }]);
    await run(sylo);
    expect(sylo.calls).toHaveLength(2);
    expect(sylo.reports).toMatchObject([{ outcome: "failed", notice: "model_overloaded" }]);
    const limited = rig([{ commands: [READ] }, { text: ["Hm"], fail: true }, { text: [ANSWER] }], { dayLimited: () => true });
    await run(limited);
    expect(limited.calls).toHaveLength(2);
    expect(limited.reports).toMatchObject([{ notice: "day_limit" }]);
  });
});

describe("a stopped run", () => {
  test("C8: gets neither a closing call nor a line", async () => {
    const sylo = rig([{ commands: [READ] }, { text: [], stall: true }, { text: [ANSWER] }]);
    const view = await sylo.runs.conversation({ source: () => LEGACY_SOURCE }).start(FLIGHTS, SIGNAL, undefined);
    const driving = sylo.runs.drive({ endsAt: NOW + 600_000, retryCount: 0 });
    await expect.poll(() => sylo.calls.length, { timeout: 3_000 }).toBe(2);
    await sylo.runs.conversation({ source: () => LEGACY_SOURCE }).cancel(view.id, SIGNAL);
    await driving;
    expect(sylo.calls).toHaveLength(2);
    expect(sylo.said().join("\n")).not.toContain(ANSWER);
    expect(outcomes(sylo.frames)).toEqual(["stopped"]);
  });
});

describe("what the closing call reads", () => {
  const user = (text: string) => ({ role: "user" as const, content: text, timestamp: 1 });
  const result = (text: string, isError = false, blocker?: string) => ({
    role: "toolResult" as const,
    toolCallId: "c",
    toolName: "sylo",
    content: [{ type: "text" as const, text }],
    isError,
    ...(blocker === undefined ? {} : { details: { blocker } }),
    timestamp: 1,
  });

  test("C6: only results that came back whole count, and the newest fit the budget in the order they were read", () => {
    const messages = [user("brief"), result("first"), result("boom", true), result("  "), result("second"), result("third")];
    expect(readsOf(messages)).toEqual(["first", "second", "third"]);
    expect(newestWithin(["a".repeat(400), "b".repeat(400), "c".repeat(400)], 250)).toEqual(["b".repeat(400), "c".repeat(400)]);
    expect(newestWithin(["a"], 0)).toEqual([]);
  });

  test("C7: the context holds the brief and the steers in order, the results oldest first, and no tools; none when nothing was read", () => {
    const messages = [user("Find flights from SFO."), result("kayak: $420"), user("Search from Oakland instead"), result("cheapflights: $390")];
    const context = closingContext(messages, 1);
    const text = JSON.stringify(context);
    expect(text).toContain("1. Find flights from SFO.");
    expect(text.indexOf("Find flights from SFO.")).toBeLessThan(text.indexOf("Search from Oakland instead"));
    expect(text.indexOf("kayak: $420")).toBeLessThan(text.indexOf("cheapflights: $390"));
    expect(context).not.toHaveProperty("tools");
    expect(closingContext([user("brief")], 1)).toBeUndefined();
    // A first message longer than the room is cut, not dropped: the brief still reaches the call.
    const long = closingContext([user(`BRIEF ${"x".repeat(9_000)}`), result("kayak: $420")], 1);
    expect(JSON.stringify(long)).toContain("BRIEF");
  });
});
