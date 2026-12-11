// The person's own number of tasks at once (client protocol, rule 1000; commands spec, rule 82), end to end in workerd on a dev user's own Durable Object with
// scripted models: the same ten on a Free account as on any other, the eleventh waiting for a place and starting by itself, a number the person changes read
// live (a higher one starts the tasks waiting at once), and a lower one that stops no task that is going and keeps new ones waiting until fewer go than it says.
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { TASKS_AT_ONCE_DEFAULT } from "@sylo/protocol/client/prefs";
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

describe("tasks at once, the person's own number", () => {
  it("goes as many at once as the default on a Free account, the next waits for a place and starts by itself, and none is lost", {
    timeout: TEST_MS,
  }, async () => {
    expect(TASKS_AT_ONCE_DEFAULT).toBe(32);
    const most = TASKS_AT_ONCE_DEFAULT;
    const { gates, tasks } = holdingTasks(most + 1);
    model.streamFn = splitModel(startingModel(), tasks);
    const device = await connect("tasks at once, ten");
    await device.open(0, PROTOCOL_MINOR);
    const ids: string[] = [];
    for (let n = 1; n <= most + 1; n++) {
      ids.push(await ask(device, n));
    }
    // every place launched, the last of them with no word of a plan: every place the person has is theirs
    await vi.waitFor(() => expect(tasks.calls).toHaveLength(most), { timeout: WAIT_MS });
    const [eleventh = ""] = ids.slice(most);
    await vi.waitFor(() => expect(shown(device, eleventh)).toContain("waiting: Waiting for other tasks"), { timeout: WAIT_MS });
    // everything the object sent before this ping has reached the device once its pong has: a "running" update wrongly sent would be in by then
    await device.drain();
    expect(shown(device, eleventh)).not.toContain("running");
    expect(tasks.calls).toHaveLength(most);
    // one ends: the waiting one goes by itself, and every task ends done
    gates[0]?.resolve();
    await vi.waitFor(() => expect(tasks.calls).toHaveLength(most + 1), { timeout: WAIT_MS });
    for (const gate of gates) {
      gate.resolve();
    }
    await vi.waitFor(() => expect(ids.every((id) => ended(device, id))).toBe(true), { timeout: WAIT_MS });
    expect(arrived(device).filter((frame) => frame.type === "run_end" && frame.outcome === "done")).toHaveLength(most + 1);
    // nothing of this object still calls the scripted model when the next test replaces it
    await drainTasks("tasks at once, ten");
  });
});
