// A task started by a run that is barred from an act is barred from it too (overhaul-10): the loop hands the bar to the task at `runs.start`, the task's checkpoint keeps it,
// and every launch of the task's run starts with it, so the task's own `sylo` tool refuses the act before the handler, whatever its brief says. A command never names the bar.

import { syloCommandLine } from "@sylo/cli/catalog";
import type { BackgroundRuns, NewRun, SyloContext } from "@sylo/cli/context";
import { fakeContext, memoryNotes } from "@sylo/cli/testing";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, test, vi } from "vitest";
import { encodeAct } from "./act.ts";
import type { RunState } from "./agent-run.ts";
import { decodeRunCheckpoint, encodeRunCheckpoint } from "./checkpoint.ts";
import { type RunFrame, Runs, type RunsHost, runCheckpointKey } from "./runs.ts";
import { type MemoryStore, memoryStore, type ScriptedModel, scriptedModel, usage } from "./testing.ts";

const COMMAND_LINE = syloCommandLine({ testActions: true });
const SIGNAL = new AbortController().signal;
const NOW = Date.UTC(2026, 10, 6, 9, 0);
const ANA = encodeAct({ action: "mail send", target: ["who|email|ana@example.com"], says: "subject=hi" });
const SEND_ANA = 'sylo mail send --to ana@example.com --subject "Hi again" --body "Hi again"';
const SEND_BOB = 'sylo mail send --to bob@example.com --subject "Hi" --body "Hi"';

interface Rig {
  readonly runs: Runs<SyloContext>;
  readonly store: MemoryStore;
  readonly access: Map<string, BackgroundRuns>;
  drive(): Promise<void>;
}

function rig(model: Pick<ScriptedModel, "streamFn">, store: MemoryStore = memoryStore()): Rig {
  const frames: RunFrame[] = [];
  const access = new Map<string, BackgroundRuns>();
  let ids = 0;
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    model: () => model.streamFn,
    tool: (own, work) => {
      access.set(work.runId, own);
      return { commandLine: COMMAND_LINE, ctx: { ...fakeContext({ now: NOW, runs: own }).ctx, store: { notes: memoryNotes() } } };
    },
    send: (frame) => frames.push(frame),
    serialize: (task) => task(),
    changed: () => undefined,
    requeued: () => undefined,
    now: () => NOW,
    newId: () => `id${++ids}`,
    driveAt: () => undefined,
    driveNext: () => undefined,
    startingClean: () => undefined,
    failed: (error) => {
      throw error;
    },
  };
  const runs = new Runs(host, {});
  return { runs, store, access, drive: () => runs.drive({ endsAt: NOW + 600_000, retryCount: 0 }) };
}

/** What a turn says when it is the person's own, with `barred` the acts it is barred from (a follow-up's). */
const turn = (barred?: readonly string[]) => ({
  source: () => LEGACY_SOURCE,
  turn: () => "turn-7",
  opener: () => "ask-7",
  ownersTurn: () => true,
  readOutside: () => false,
  carriesOutside: () => false,
  answering: () => 7,
  said: async () => ["Send Ana the notes"],
  ...(barred === undefined ? {} : { barred: () => barred }),
});

const TASK: NewRun = { title: "Notes to Ana", brief: "Send Ana the notes by email." };

const checkpointOf = async (sylo: Rig, runId: string) => {
  const bytes = await sylo.store.checkpoints.get(runCheckpointKey(runId));
  return bytes === undefined ? undefined : decodeRunCheckpoint(bytes);
};

/** A task model that reads the manual and then sends to Ana and to Bob. */
function sending(): ScriptedModel {
  return scriptedModel([{ commands: ["sylo mail send --help"] }, { commands: [SEND_ANA] }, { commands: [SEND_BOB] }, { text: ["Done."] }]);
}

/** What the task's model was told, after its sends. */
const told = (model: ScriptedModel): string => JSON.stringify(model.calls.at(-1)?.messages ?? []);

describe("a task started by a barred run", () => {
  test("is barred from the same acts: its send to the same place is refused before the handler, whatever its brief says, and another place is not", async () => {
    const model = sending();
    const sylo = rig(model);
    const view = await sylo.runs.conversation(turn([ANA])).start(TASK, SIGNAL, undefined);
    expect((await checkpointOf(sylo, view.id))?.barred).toEqual([ANA]);
    await sylo.drive();
    await vi.waitFor(() => expect(sylo.store.stored.get(view.id)).toMatchObject({ status: "done" }));
    const messages = model.calls.map((call) => JSON.stringify(call.messages));
    // After the first send the model reads the refusal; after the second (Bob) it does not read another one.
    expect(messages[2]).toContain("already_made");
    expect(messages[3]?.split("already_made").length).toBe(messages[2]?.split("already_made").length);
  });

  test("holds the bar in every checkpoint written for the task, the launch's too: a restart before its first step is saved still finds it", async () => {
    const gate = Promise.withResolvers<void>();
    const model = scriptedModel([], { text: ["Done."], hold: gate.promise });
    const base = memoryStore();
    const puts: Array<{ readonly key: string; readonly bar: readonly string[] }> = [];
    const store: MemoryStore = {
      ...base,
      checkpoints: {
        ...base.checkpoints,
        put: async (key, bytes) => {
          const kept = decodeRunCheckpoint(bytes);
          puts.push({ key, bar: [...(kept?.barred ?? []), ...(kept?.run?.barred ?? [])] });
          return base.checkpoints.put(key, bytes);
        },
      },
    };
    const sylo = rig(model, store);
    const view = await sylo.runs.conversation(turn([ANA])).start(TASK, SIGNAL, undefined);
    void sylo.drive();
    await vi.waitFor(() => expect(model.calls.length).toBeGreaterThan(0));
    const own = puts.filter((put) => put.key === runCheckpointKey(view.id));
    // The start's write, the launch's write, and the run's first save: none of them without the bar.
    expect(own.length).toBeGreaterThanOrEqual(2);
    expect(own.map((put) => put.bar.includes(ANA))).toEqual(own.map(() => true));
    gate.resolve();
  });

  test("and the same task of a run with no bar is not: the send goes to the handler", async () => {
    const model = sending();
    const sylo = rig(model);
    const view = await sylo.runs.conversation(turn()).start(TASK, SIGNAL, undefined);
    await sylo.drive();
    await vi.waitFor(() => expect(sylo.store.stored.get(view.id)).toMatchObject({ status: "done" }));
    expect(told(model)).not.toContain("already_made");
    expect((await checkpointOf(sylo, view.id))?.barred).toBeUndefined();
  });

  test("is given a bar by the loop alone: a request that names one has it dropped", async () => {
    const sylo = rig(sending());
    const named = { ...TASK, barred: [ANA] } as NewRun;
    const view = await sylo.runs.conversation(turn()).start(named, SIGNAL, undefined);
    expect((await checkpointOf(sylo, view.id))?.barred).toBeUndefined();
    const other = await sylo.runs
      .conversation({ ...turn([ANA]), turn: () => "turn-8", answering: () => 8 })
      .start({ title: "Other", brief: "Send Ana the other notes.", barred: [] } as NewRun, SIGNAL, undefined);
    expect((await checkpointOf(sylo, other.id))?.barred).toEqual([ANA]);
  });

  test("keeps the bar across a restart: it is in the saved checkpoint, and a checkpoint with a bar that cannot be read is refused", async () => {
    const sylo = rig(sending());
    const view = await sylo.runs.conversation(turn([ANA])).start(TASK, SIGNAL, undefined);
    const bytes = await sylo.store.checkpoints.get(runCheckpointKey(view.id));
    const saved = decodeRunCheckpoint(bytes as Uint8Array);
    expect(saved?.barred).toEqual([ANA]);
    const reread = decodeRunCheckpoint(encodeRunCheckpoint(saved as NonNullable<typeof saved>));
    expect(reread?.barred).toEqual([ANA]);
    const broken = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    expect(decodeRunCheckpoint(new TextEncoder().encode(JSON.stringify({ ...broken, barred: "ana" })))).toBeUndefined();
    expect(decodeRunCheckpoint(new TextEncoder().encode(JSON.stringify({ ...broken, barred: ["not an act", ANA] })))?.barred).toEqual([ANA]);
  });
});

/** A turn's run after one step, moved to the background, with the acts it is barred from. */
function _carried(barred: readonly string[]): RunState {
  return {
    messages: [
      { role: "user", content: "Send Ana the notes", timestamp: 1 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "call-1", name: "sylo", arguments: { command: "sylo time now" } }],
        api: "anthropic-messages",
        provider: "anthropic",
        model: "test",
        usage: usage(),
        stopReason: "toolUse",
        timestamp: 2,
      },
      { role: "toolResult", toolCallId: "call-1", toolName: "sylo", content: [{ type: "text", text: "09:00" }], isError: false, timestamp: 3 },
      { role: "system", content: "This job has moved to the background and you carry it on from the last step as it stands.", timestamp: 4 },
    ],
    taken: [],
    phase: "main",
    steps: 1,
    toolCalls: 1,
    usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
    answered: false,
    stopped: false,
    failed: false,
    committed: 0,
    partial: [],
    ledger: {},
    manuals: [],
    barred: [...barred],
  };
}
