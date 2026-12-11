// A start past the person's own number of tasks at once waits its turn and is never refused (client protocol, rule 1000; commands spec, rule 82), end to end in
// workerd on a dev user's own Durable Object with scripted models: at a number of one, one task goes and five wait, none refused, and each goes in start order as
// the one before it ends. Its own file: the scripted model is shared by every object of a file, so a second test's object would meet the first's late calls.
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device, drainTasks } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 90_000;

/** A conversation whose every message starts one task, "Task n", and says it is on it; what each start answered is kept, by its number. */
function startingModel(answers: string[]) {
  return readingModel((results, call) => {
    if (call % 2 === 1) {
      return { commands: [`sylo task start --title "Task ${(call + 1) / 2}" --brief "Something that takes a while."`] };
    }
    // the turn reads only its own command's answer: the one start it made
    answers[call / 2 - 1] = results.at(-1) ?? "";
    return { text: ["On it."] };
  });
}

const arrived = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);
const starts = (device: Device): string[] => arrived(device).flatMap((frame) => (frame.type === "run_start" ? [frame.runId] : []));

/** The states a run's updates have shown, in order, with the label that went with each. */
function shown(device: Device, runId: string): string[] {
  return arrived(device).flatMap((frame) =>
    frame.type === "run_update" && frame.runId === runId ? [`${frame.state}${frame.label === undefined ? "" : `: ${frame.label}`}`] : [],
  );
}

describe("tasks at once, the places that wait", () => {
  it("at a number of one: one goes and five wait, none is refused, and each goes in start order as the one before it ends", { timeout: TEST_MS }, async () => {
    const Tasks = 6;
    const gates = Array.from({ length: Tasks }, () => Promise.withResolvers<void>());
    const tasks = scriptedModel(gates.map((gate) => ({ text: ["Done."], hold: gate.promise })));
    const answers: string[] = [];
    model.streamFn = splitModel(startingModel(answers), tasks);
    const device = await connect("tasks at once, waiting");
    await device.open(0, PROTOCOL_MINOR);
    device.send({ type: "prefs_set", tasksAtOnce: 1 });
    await device.until((frame) => frame.type === "prefs" && frame.tasksAtOnce === 1, WAIT_MS);

    const ask = async (n: number): Promise<void> => {
      device.send({ type: "send", clientMessageId: `ask-${n}`, text: `Start task ${n}` });
      await vi.waitFor(() => expect(answers).toHaveLength(n), { timeout: WAIT_MS });
    };
    for (let n = 1; n <= Tasks; n++) {
      await ask(n);
      // the answer is the turn's; the run's start and its waiting update reach the device as frames after it
      await vi.waitFor(() => expect(starts(device)).toHaveLength(n), { timeout: WAIT_MS });
    }
    // none was refused, and only the first launched: the five others hold a place in the line and spent no model call
    expect(answers.filter((answer) => answer.includes("didn't start"))).toEqual([]);
    const ids = starts(device);
    for (const waiting of ids.slice(1)) {
      await vi.waitFor(() => expect(shown(device, waiting)).toContain("waiting: Waiting for other tasks"), { timeout: WAIT_MS });
    }
    await vi.waitFor(() => expect(tasks.calls).toHaveLength(1), { timeout: WAIT_MS });
    await device.drain();
    expect(tasks.calls).toHaveLength(1);

    // each ends and the oldest waiting goes by itself, in the order they were started
    for (let n = 1; n < Tasks; n++) {
      gates[n - 1]?.resolve();
      await vi.waitFor(() => expect(tasks.calls).toHaveLength(n + 1), { timeout: WAIT_MS });
      await vi.waitFor(() => expect(shown(device, ids[n] ?? "").some((state) => state.startsWith("running"))).toBe(true), { timeout: WAIT_MS });
      expect(ids.slice(n + 1).flatMap((later) => shown(device, later).filter((state) => state.startsWith("running")))).toEqual([]);
    }
    gates[Tasks - 1]?.resolve();
    await vi.waitFor(() => expect(arrived(device).filter((frame) => frame.type === "run_end" && frame.outcome === "done")).toHaveLength(Tasks), {
      timeout: WAIT_MS,
    });
    expect(starts(device)).toHaveLength(Tasks);
    expect(tasks.calls).toHaveLength(Tasks);
    await drainTasks("tasks at once, waiting");
  });
});
