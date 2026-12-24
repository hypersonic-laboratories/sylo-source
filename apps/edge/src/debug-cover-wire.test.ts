// Where a task's diagnostic trace stops (client protocol, rule 649), in workerd: a sensitive fact a traced task reads is in no trace of it, from the result that read it on,
// after the note of how its app ask was decided, and after its older steps were summarised. The object is `DebugSylo` (vitest.main.ts).
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto, type TraceKey } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, type Scripted, scriptedModel, splitModel } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_MINOR, type Sylo } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined, summaries: 0, small: false }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => wire.model,
  toolModel: () => undefined,
  labelModel: () => (request: { readonly user: string }) => {
    wire.summaries += request.user.startsWith("These are the earlier steps") ? 1 : 0;
    return Promise.resolve({ text: "The earlier steps read the time." });
  },
}));
// A task's older steps are summarised after a few of them, not after hundreds of thousands of characters.
vi.mock("../../../packages/loop/src/context-fit.ts", async (original) => {
  const real = await original<{ readonly seriesFit: (mark?: number) => object }>();
  return { ...real, seriesFit: (mark?: number) => ({ ...real.seriesFit(mark), ...(wire.small ? { compactAtChars: 1200, keepChars: 200 } : {}) }) };
});

afterEach(() => {
  wire.small = false;
  wire.summaries = 0;
  vi.restoreAllMocks();
});

/** Short and with no digit, so the last net, which drops a trace that quotes a sensitive fact's long words and numbers, doesn't catch it. */
const MARKER = "quollzib";
const WAIT_MS = 20_000;
const team: TraceKey = SyloCrypto.instantiate(cryptoModule, { environment: "local" }).createTraceKey();
Object.assign(globalThis, {
  debugTeamRecipient: encodeBase64url(team.public),
  debugAccounts: "cover-ask,cover-compacted,cover-restart,cover-start,cover-steer,cover-note,cover-turn-note,cover-again,cover-view",
});
const debugging = { ...env, SYLO: (env as unknown as { SYLO_DEBUG: typeof env.SYLO }).SYLO_DEBUG };
const stubOf = (name: string): DurableObjectStub<Sylo> => debugging.SYLO.get(debugging.SYLO.idFromName(name));

/** A person who keeps a sensitive fact that holds the marker. */
async function person(name: string, caps?: readonly string[]): Promise<Device> {
  const device = await connect(name, debugging);
  await device.open(0, SERVER_MINOR, undefined, caps);
  device.send({ type: "note_add", opId: "n-1", text: `The gate word is ${MARKER}`, sensitive: true });
  await device.until((frame) => frame.type === "note_result" && frame.opId === "n-1", WAIT_MS);
  return device;
}

/** Starts a task that runs `steps`, for such a person. */
async function starts(name: string, steps: readonly Scripted[]): Promise<Device> {
  const device = await person(name);
  wire.model = splitModel(
    scriptedModel([{ commands: ["sylo task start --title 'Gate' --brief 'Open the gate.'"] }, { text: ["On it."] }]),
    scriptedModel(steps),
  );
  device.send({ type: "send", clientMessageId: "m-1", text: "open the gate" });
  return device;
}

async function taskTrace(name: string, steps: readonly Scripted[]): Promise<string> {
  const device = await starts(name, steps);
  await device.until((frame) => frame.type === "run_end", WAIT_MS);
  return vi.waitFor(async () => {
    const read = await stubOf(name).debugTraces(name, 0);
    const run = read === "refused" ? undefined : read.traces.find((each) => each.kind === "run");
    const opened = team.open({ account: name, id: run?.id ?? "", envelope: decodeBase64url(run?.sealed ?? "") ?? new Uint8Array() });
    expect(opened.ok).toBe(true);
    return new TextDecoder().decode(opened.ok ? opened.plaintext : undefined);
  }, WAIT_MS);
}

const READS = 'sylo note search --query "gate word"';
const LIST = "sylo details list";
const told: Scripted = { text: [`Opened with ${MARKER}.`] };

describe("the trace of a task that read a sensitive fact", { timeout: 60_000 }, () => {
  it("holds none of it, though the note of its app ask stands among its commands", async () => {
    const trace = await taskTrace("cover-ask", [{ commands: ["sylo time now"] }, { commands: [READS] }, { commands: ["sylo time now"] }, told]);
    const { commands } = JSON.parse(trace) as { commands: { action: string }[] };
    expect(commands.map(({ action }) => action)).toEqual(["run.app_ask", "time now", "note search", "time now"]);
    expect(trace).toContain("sylo note search");
    expect(trace).not.toContain(MARKER);
  });

  it("holds none of it after the task's older steps were summarised, whose results its messages no longer have", async () => {
    wire.small = true;
    const early = Array.from({ length: 8 }, (): Scripted => ({ commands: [`sylo calc eval --expr "${"1+".repeat(100)}1"`] }));
    const trace = await taskTrace("cover-compacted", [...early, { commands: [READS] }, { commands: ["sylo time now"] }, told]);
    expect(wire.summaries).toBeGreaterThan(0);
    expect(trace).toContain("The earlier steps read the time.");
    expect(trace).toContain("sylo note search");
    expect(trace).not.toContain(MARKER);
  });

  it("is not kept at all for a task a restart cut off after it read it", async () => {
    let goOn = (): void => undefined;
    const hold = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    const lines = vi.spyOn(console, "log");
    const calls: string[] = [];
    await starts("cover-restart", [{ commands: [READS] }, { ...told, hold }, told]);
    const model = wire.model as StreamFn;
    wire.model = (each, context, options) => {
      calls.push(JSON.stringify(context));
      return model(each, context, options);
    };
    await vi.waitFor(() => expect(calls.some((call) => call.includes(MARKER))).toBe(true), WAIT_MS);
    await abortAllDurableObjects();
    goOn();
    await vi.waitFor(async () => {
      await runInDurableObject(stubOf("cover-restart"), (instance) => instance.alarm());
      expect(lines.mock.calls.map(String).some((line) => line.includes('"debug.dropped"') && line.includes('"run"'))).toBe(true);
    }, WAIT_MS);
    const read = await stubOf("cover-restart").debugTraces("cover-restart", 0);
    expect(read === "refused" ? read : read.traces.filter((each) => each.kind === "run")).toEqual([]);
  });
});

/** The traces of `count` tasks, once all are kept. */
const runTraces = (name: string, count: number): Promise<string[]> =>
  vi.waitFor(async () => {
    const read = await stubOf(name).debugTraces(name, 0);
    const runs = read === "refused" ? [] : read.traces.filter((each) => each.kind === "run");
    expect(runs).toHaveLength(count);
    return runs.map(({ id, sealed }) => {
      const opened = team.open({ account: name, id, envelope: decodeBase64url(sealed) ?? new Uint8Array() });
      expect(opened.ok).toBe(true);
      return new TextDecoder().decode(opened.ok ? opened.plaintext : undefined);
    });
  }, WAIT_MS);

/** The id of the task titled `Second`, from the frame that said it started. */
const secondOf = (device: Device): string =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "run_start" && frame.title === "Second" ? [frame.runId] : []))[0] ?? "";

describe("the trace of a task told something by work that read a sensitive fact", { timeout: 60_000 }, () => {
  it.each([
    { by: "a task started", name: "cover-start", tasks: 3, words: () => `sylo task start --title 'Third' --brief 'Say ${MARKER} there.'` },
    { by: "a task steered", name: "cover-steer", tasks: 2, words: (id: string) => `sylo task steer --id ${id} --text 'Say ${MARKER}.'` },
    { by: "a task sent a note", name: "cover-note", tasks: 2, words: (id: string) => `sylo chat send --to ${id} --text 'Say ${MARKER}.'` },
    { by: "a turn sent a note", name: "cover-turn-note", tasks: 1, words: (id: string) => `sylo chat send --to ${id} --text 'Say ${MARKER}.'` },
  ])("holds none of it when $by it", async ({ name, tasks, words }) => {
    const device = await person(name);
    const passed = Promise.withResolvers<void>();
    const turn = scriptedModel([
      { commands: ["sylo task start --title 'Second' --brief 'Wait for the word.'"] },
      { text: ["Waiting."] },
      { commands: ["sylo task start --title 'First' --brief 'Open the gate.'"] },
      { text: ["On it."] },
    ]);
    const second = scriptedModel([{ commands: ["sylo time now"], hold: passed.promise }, { commands: ["sylo time now"] }, { text: ["Done."] }]);
    wire.model = splitModel(turn, second);
    device.send({ type: "send", clientMessageId: "m-1", text: "wait for my word" });
    await device.until((frame) => frame.type === "message" && frame.text === "Waiting.", WAIT_MS);
    const reader = scriptedModel([{ commands: [READS] }, { commands: [words(secondOf(device))] }, { text: ["Passed on."] }]);
    const third = scriptedModel([{ commands: ["sylo time now"] }, { text: ["Done."] }]);
    wire.model = (model, context, options) => {
      const asked = firstAsked(context.messages);
      if (!asked.startsWith("Your task:")) {
        return (tasks === 1 ? reader : turn).streamFn(model, context, options);
      }
      const waits = asked.includes("Wait for the word.") ? second : undefined;
      return (waits ?? (asked.includes("there.") ? third : reader)).streamFn(model, context, options);
    };
    device.send({ type: "send", clientMessageId: "m-2", text: "open the gate" });
    await vi.waitFor(() => expect(reader.calls).toHaveLength(3), WAIT_MS);
    passed.resolve();
    const traces = await runTraces(name, tasks);
    expect(JSON.stringify([...second.calls, ...third.calls].map(({ messages }) => messages))).toContain(MARKER);
    expect(traces.join("\n")).not.toContain(MARKER);
  });

  it("holds none of the brief when the person starts the task again", async () => {
    const device = await person("cover-again", ["task_card_ops"]);
    const task = scriptedModel([{ stall: true }, { text: ["Done."] }]);
    const turn = scriptedModel([{ commands: [READS] }, { commands: [`sylo task start --title 'Second' --brief 'Say ${MARKER}.'`] }, { text: ["On it."] }]);
    wire.model = splitModel(turn, task);
    device.send({ type: "send", clientMessageId: "m-1", text: "open the gate" });
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), WAIT_MS);
    const runId = secondOf(device);
    device.send({ type: "stop", runId });
    await device.until((frame) => frame.type === "run_end" && frame.runId === runId, WAIT_MS);
    device.send({ type: "run_retry", runId });
    const traces = await runTraces("cover-again", 2);
    expect(JSON.stringify(task.calls[1]?.messages)).toContain(MARKER);
    expect(traces.join("\n")).not.toContain(MARKER);
  });

  it("holds none of the note of a turn that read none itself while the conversation is marked, as when such a turn starts or steers it", async () => {
    const device = await person("cover-view");
    const passed = Promise.withResolvers<void>();
    const second = scriptedModel([{ commands: ["sylo time now"], hold: passed.promise }, { text: ["Done."] }]);
    const said = async (text: string, thread: string, turn: ReturnType<typeof scriptedModel>, end: string): Promise<void> => {
      wire.model = splitModel(turn, second);
      device.send({ type: "send", clientMessageId: `m-${thread}`, text, thread });
      await device.until((frame) => frame.type === "message" && frame.text === end, WAIT_MS);
    };
    await said(
      "wait",
      "side-1",
      scriptedModel([{ commands: ["sylo task start --title 'Second' --brief 'Wait for the word.'"] }, { text: ["Waiting."] }]),
      "Waiting.",
    );
    await said("open the gate", "side-2", scriptedModel([{ commands: [READS] }, { text: ["Opened."] }]), "Opened.");
    const send = `sylo chat send --to ${secondOf(device)} --text 'Say ${MARKER}.'`;
    await said("tell the task", "side-3", scriptedModel([{ commands: [send] }, { text: ["Passed on."] }]), "Passed on.");
    passed.resolve();
    const [trace] = await runTraces("cover-view", 1);
    expect(JSON.stringify(second.calls[1]?.messages)).toContain(MARKER);
    expect(trace).not.toContain(MARKER);
  });

  it.each([
    { by: "a turn steers", name: "refused-turn-steer", task: false, words: (id: string) => `sylo task steer --id ${id} --text 'Go on.'` },
    { by: "a turn sends a note", name: "refused-turn-note", task: false, words: (id: string) => `sylo chat send --to ${id} --text 'Go on.'` },
    { by: "a task steers", name: "refused-task-steer", task: true, words: (id: string) => `sylo task steer --id ${id} --text 'Go on.'` },
    { by: "a task sends a note", name: "refused-task-note", task: true, words: (id: string) => `sylo chat send --to ${id} --text 'Go on.'` },
  ])("leaves no mark on a task that had ended when $by and is refused, traced or not", async ({ name, task, words }) => {
    const device = await person(name);
    wire.model = splitModel(
      scriptedModel([{ commands: ["sylo task start --title 'Second' --brief 'Say the time.'"] }, { text: ["On it."] }]),
      scriptedModel([{ text: ["Noon."] }]),
    );
    device.send({ type: "send", clientMessageId: "m-1", text: "what time is it" });
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
    const ended = secondOf(device);
    const reader = scriptedModel([{ commands: [READS] }, { commands: [LIST] }, { commands: [words(ended)] }, { text: ["It had ended."] }]);
    const starter = scriptedModel([{ commands: ["sylo task start --title 'First' --brief 'Open the gate.'"] }, { text: ["Begun."] }]);
    wire.model = task ? splitModel(starter, reader) : reader.streamFn;
    device.send({ type: "send", clientMessageId: "m-2", text: "open the gate" });
    await device.until((frame) => frame.type === "message" && frame.text === "It had ended.", WAIT_MS);
    expect(JSON.stringify(reader.calls[3]?.messages.at(-1))).toContain("error");
    await vi.waitFor(async () => {
      const marks = await runInDurableObject(stubOf(name), (_instance, state) =>
        ["debug_mode.sensitive_runs", "debug_mode.open", "debug_mode.details-work", "debug_mode.details-shown"].map((key) =>
          JSON.stringify(state.storage.kv.get(key) ?? []),
        ),
      );
      // The one that read the fact is marked, and nothing is left open once it ended.
      expect(marks[0]).not.toBe("[]");
      expect(marks[1]).toBe("[]");
      expect(marks.filter((mark) => mark.includes(ended))).toEqual([]);
    }, WAIT_MS);
  });
});
