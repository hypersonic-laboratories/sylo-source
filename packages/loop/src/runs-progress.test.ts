// A task's steps stay in its row (the commands spec, rule 82); what it is doing now is its live status there, never a message of the chat: a task writes no progress
// line however many steps it takes (the task-progress spec), and the lines older builds stored are no model's history and take no place of a window.

import { syloCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import { PROGRESS_ID_PREFIX } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { historyMessages } from "./history.ts";
import { type RunFrame, Runs, type RunsHost, type RunsOptions } from "./runs.ts";
import type { Committed } from "./store.ts";
import { type MemoryStore, memoryStore, type ScriptedModel, scriptedModel } from "./testing.ts";

const SIGNAL = new AbortController().signal;
const NOW = Date.UTC(2026, 9, 7, 9, 0);
const FLIGHTS = { title: "Finding flights to Lisbon", brief: "Direct flights from London to Lisbon on 14 November, mornings." };
const PERSON = { ownersTurn: () => true, answering: () => 1, source: () => LEGACY_SOURCE };

interface Rig {
  readonly runs: Runs<SyloContext>;
  readonly store: MemoryStore;
  readonly frames: RunFrame[];
  readonly failures: unknown[];
  readonly at: (seconds: number) => void;
  /** The timers a host that offers them was given (the check the old writer waited on), run now: the clock is the test's. */
  readonly fire: () => Promise<void>;
  /** Your Sylo's messages that are a task's progress lines (a `progress-` id). */
  readonly lines: () => { readonly at: number; readonly text: string; readonly runId: string | undefined; readonly messageId: string }[];
}

function rig(model: ScriptedModel, options: RunsOptions = {}, extra: Partial<RunsHost<SyloContext>> = {}): Rig {
  const store = memoryStore();
  const frames: RunFrame[] = [];
  const failures: unknown[] = [];
  let now = NOW;
  let ids = 0;
  let timers: (() => void)[] = [];
  // a host that still offers a timer, as it did for the line the old writer waited to write: the guard below is red on a build that writes one
  const offered: object = { setTimer: (run: () => void) => timers.push(run), clearTimer: () => {} };
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    model: () => model.streamFn,
    tool: (access) => ({ commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now, runs: access }).ctx }),
    send: (frame) => frames.push(frame),
    serialize: (task) => task(),
    changed: () => {},
    requeued: () => {},
    now: () => now,
    newId: () => `id${++ids}`,
    driveAt: () => {},
    ended: () => {},
    failed: (error) => failures.push(error),
    ...offered,
    ...extra,
  };
  const runs = new Runs(host, options);
  return {
    runs,
    store,
    frames,
    failures,
    at: (seconds) => {
      now = NOW + seconds * 1000;
    },
    fire: async () => {
      const due = timers;
      timers = [];
      for (const run of due) {
        run();
      }
      await flush();
    },
    lines: () =>
      store.messages.flatMap((message) =>
        message.from === "sylo" && message.messageId.startsWith(PROGRESS_ID_PREFIX)
          ? [{ at: (message.at - NOW) / 1000, text: message.text, runId: message.runId, messageId: message.messageId }]
          : [],
      ),
  };
}

/** The person's message (seq 1) at the start and your Sylo's first answer 3 seconds in, as the conversation leaves them. */
async function conversation(sylo: Rig): Promise<void> {
  await sylo.store.transcript.admit({ from: "person", text: "Find me flights to Lisbon.", clientMessageId: "client-1" }, NOW, undefined);
  await sylo.store.transcript.commit({ from: "sylo", messageId: "ack", text: "On it." }, NOW + 3000);
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * Runs a task that takes one step at each of `steps` (seconds after the start, label) and then finishes: the model is held before each step until the
 * clock is set to that second, so the step is taken then.
 */
async function work(
  sylo: Rig,
  model: ScriptedModel,
  gates: readonly PromiseWithResolvers<void>[],
  steps: readonly (readonly [number, string])[],
): Promise<void> {
  const driving = sylo.runs.drive({ endsAt: NOW + 3_600_000, retryCount: 0 });
  for (const [index, [seconds]] of steps.entries()) {
    await expect.poll(() => model.calls.length, { timeout: 8000 }).toBe(index + 1);
    await flush();
    sylo.at(seconds);
    await sylo.fire();
    gates[index]?.resolve();
  }
  await driving;
  await flush();
}

/** A model that takes each step when its gate opens; `last` holds its closing words, so the task stays going until it is opened. */
function script(
  steps: readonly (readonly [number, string])[],
  extra: readonly { commands: string[] }[] = [],
): { model: ScriptedModel; gates: PromiseWithResolvers<void>[]; last: PromiseWithResolvers<void> } {
  const gates = steps.map(() => Promise.withResolvers<void>());
  const last = Promise.withResolvers<void>();
  const model = scriptedModel([
    ...steps.map(([, label], index) => ({ commands: [`sylo web search --query "${label}"`], hold: (gates[index] ?? Promise.withResolvers<void>()).promise })),
    ...extra,
    { text: ["Done."], hold: last.promise },
  ]);
  return { model, gates, last };
}

const everyEight = Array.from({ length: 12 }, (_, i) => [8 * (i + 1), `hotels in Lisbon ${i + 1}`] as const);

describe("a task that reports to the conversation writes no progress line", () => {
  test("working 96 seconds with a step every 8 and the chat quiet throughout, it writes none, in its report or its reply, and its steps still reach the devices", async () => {
    const { model, gates, last } = script(everyEight);
    last.resolve();
    const sylo = rig(model);
    await conversation(sylo);
    await sylo.runs.conversation(PERSON).start(FLIGHTS, SIGNAL, undefined);
    await work(sylo, model, gates, everyEight);
    expect(sylo.failures).toEqual([]);
    expect(sylo.lines()).toEqual([]);
    expect(JSON.stringify(sylo.store.messages)).not.toContain("so far");
    // the steps are the task row's: each reached the devices as a step frame
    expect(sylo.frames.filter((frame) => frame.type === "run_step").length).toBeGreaterThanOrEqual(everyEight.length);
  });

  test("progress lines take no place of the window a task reads of its chat", async () => {
    const model = scriptedModel([{ text: ["Done."] }]);
    const sylo = rig(model);
    const own: string[] = [];
    for (let n = 1; n <= 100; n++) {
      if (n % 2 === 1) {
        await sylo.store.transcript.admit({ from: "person", text: `Earlier ${n}`, clientMessageId: `c${n}` }, NOW, undefined);
      } else {
        await sylo.store.transcript.commit({ from: "sylo", messageId: `m${n}`, text: `Earlier ${n}` }, NOW);
      }
      own.push(`Earlier ${n}`);
      // a line after each message of the newest stretch (several tasks going at once)
      if (n > 50) {
        await sylo.store.transcript.commit({ from: "sylo", messageId: `${PROGRESS_ID_PREFIX}${n}`, text: `So far ${n}`, runId: "run-other" }, NOW);
      }
    }
    await sylo.runs.conversation({ ...PERSON, answering: () => 101 }).start(FLIGHTS, SIGNAL, undefined);
    await sylo.runs.drive({ endsAt: NOW + 3_600_000, retryCount: 0 });
    const read = JSON.stringify(model.calls[0]?.messages ?? []);
    expect(read).not.toContain("So far");
    for (const text of own.slice(-40)) {
      expect(read).toContain(text);
    }
  });

  test("a stored progress line is no model's history: not in the conversation's, nor a task's", async () => {
    const sylo = rig(scriptedModel([]));
    await conversation(sylo);
    await sylo.store.transcript.commit({ from: "sylo", messageId: `${PROGRESS_ID_PREFIX}old`, text: "Checking the prices", runId: "run-old" }, NOW + 20_000);
    const all: Committed[] = [...sylo.store.messages];
    const text = (messages: readonly unknown[]): string => JSON.stringify(messages);
    expect(text(historyMessages(all))).not.toContain("Checking the prices");
    // the rest of the chat is still read
    expect(text(historyMessages(all))).toContain("Find me flights to Lisbon.");
  });
});
