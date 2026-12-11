// The person's own number of tasks at once read live (client protocol, rule 1000; commands spec, rule 82), end to end in workerd on a dev user's own Durable
// Object with scripted models: a higher number starts the tasks waiting at once, and a lower one stops no task that is going and keeps new ones waiting until
// fewer go than it says. Its own file: the scripted model is shared by every object of a file, so a second test's object would meet the first's late calls.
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

/** A conversation whose every message starts one task, "Task n", and says it is on it. */
function startingModel() {
  return readingModel((_results, call) =>
    call % 2 === 1 ? { commands: [`sylo task start --title "Task ${(call + 1) / 2}" --brief "Something that takes a while."`] } : { text: ["On it."] },
  );
}

/** Tasks that each hold until their own gate opens, in the order they launch. */
function holdingTasks(count: number) {
  const gates = Array.from({ length: count }, () => Promise.withResolvers<void>());
  const tasks = scriptedModel(gates.map((gate) => ({ text: ["Done."], hold: gate.promise })));
  return { gates, tasks };
}

const arrived = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);

/** The id of the n-th run to start, once its start has arrived: the person's message is sent, and the turn it starts starts a task. */
async function ask(device: Device, n: number): Promise<string> {
  device.send({ type: "send", clientMessageId: `ask-${n}`, text: `Start task ${n}` });
  return vi.waitFor(
    () => {
      const starts = arrived(device).flatMap((frame) => (frame.type === "run_start" ? [frame.runId] : []));
      const id = starts[n - 1];
      if (id === undefined) {
        throw new Error(`task ${n} has not started`);
      }
      return id;
    },
    { timeout: WAIT_MS },
  );
}

/** The states a run's updates have shown, in order, with the label that went with each. */
function shown(device: Device, runId: string): string[] {
  return arrived(device).flatMap((frame) =>
    frame.type === "run_update" && frame.runId === runId ? [`${frame.state}${frame.label === undefined ? "" : `: ${frame.label}`}`] : [],
  );
}

const ended = (device: Device, runId: string) => arrived(device).some((frame) => frame.type === "run_end" && frame.runId === runId);

async function setTasksAtOnce(device: Device, count: number): Promise<void> {
  device.send({ type: "prefs_set", tasksAtOnce: count });
  await device.until((frame) => frame.type === "prefs" && frame.tasksAtOnce === count, WAIT_MS);
}

describe("tasks at once, the person's own number, read live", () => {
  it("reads the number live: a higher one starts the task that waited at once, a lower one stops none that goes and starts none until fewer go than it says", {
    timeout: TEST_MS,
  }, async () => {
    const { gates, tasks } = holdingTasks(4);
    model.streamFn = splitModel(startingModel(), tasks);
    const device = await connect("tasks at once, live");
    await device.open(0, PROTOCOL_MINOR);
    await setTasksAtOnce(device, 2);
    const first = await ask(device, 1);
    const second = await ask(device, 2);
    const third = await ask(device, 3);
    await vi.waitFor(() => expect(tasks.calls).toHaveLength(2), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(shown(device, third)).toContain("waiting: Waiting for other tasks"), { timeout: WAIT_MS });

    // the person raises it: the waiting task goes with nothing else ended or started
    await setTasksAtOnce(device, 3);
    await vi.waitFor(() => expect(tasks.calls).toHaveLength(3), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(shown(device, third).at(-1)).toBe("running"), { timeout: WAIT_MS });

    // the person lowers it under the three that go: none of them stops, and a fourth waits
    await setTasksAtOnce(device, 1);
    const fourth = await ask(device, 4);
    await vi.waitFor(() => expect(shown(device, fourth)).toContain("waiting: Waiting for other tasks"), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(tasks.calls).toHaveLength(3), { timeout: WAIT_MS });
    // everything the object sent before this ping has reached the device once its pong has: an end wrongly sent would be in by then
    await device.drain();
    expect([first, second, third].some((id) => ended(device, id))).toBe(false);

    // two of the three end: two or one still go, which is not under one, so the fourth still waits
    gates[0]?.resolve();
    await vi.waitFor(() => expect(ended(device, first)).toBe(true), { timeout: WAIT_MS });
    gates[1]?.resolve();
    await vi.waitFor(() => expect(ended(device, second)).toBe(true), { timeout: WAIT_MS });
    expect(tasks.calls).toHaveLength(3);
    await device.drain();
    expect(shown(device, fourth)).not.toContain("running");

    // the last of them ends: none go, and the fourth starts by itself
    gates[2]?.resolve();
    await vi.waitFor(() => expect(tasks.calls).toHaveLength(4), { timeout: WAIT_MS });
    gates[3]?.resolve();
    await vi.waitFor(() => expect(ended(device, fourth)).toBe(true), { timeout: WAIT_MS });
    expect(arrived(device).filter((frame) => frame.type === "run_end" && frame.outcome !== "done")).toEqual([]);
    await drainTasks("tasks at once, live");
  });
});
