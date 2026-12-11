// A lab task's question, end to end in workerd with the real command line: the task asks with options and waits, and its question is one message in its own
// thread with the answers as a row of buttons; the conversation never reads it and no choice card is made. The default account's task asks the person
// itself, as ever.
// The object is `ModesSylo` (vitest.main.ts).
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { chipsText } from "@sylo/loop/chips";
import { scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 15_000;
const ASK = 'sylo task ask --question "Which shops do you buy from?" --option Worten --option Fnac --multiple';
const START = "sylo task start --title 'TV prices' --brief 'Find the Samsung S90F 65 inch at the shops they use and give the price.'";

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

async function opened(name: string): Promise<Device> {
  const device = await connect(name, modes);
  await device.open(0, PROTOCOL_MINOR);
  return device;
}

function framesOf<T extends ServerFrame["type"]>(device: Device, type: T): Extract<ServerFrame, { type: T }>[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === type ? [frame as Extract<ServerFrame, { type: T }>] : []));
}

const saidByTask = (device: Device): string[] =>
  framesOf(device, "message").flatMap((frame) => (frame.from === "sylo" && frame.runId !== undefined ? [frame.text] : []));

describe("a lab task's question", { timeout: 60_000 }, () => {
  it("is one row of buttons in the task's own chat: no conversation turn reads it, no card is made, and the task waits on a tap", async () => {
    const device = await opened("modes-questions-lab");
    const task = scriptedModel([{ commands: [ASK] }, { text: ["Worten has it at 1,139 euros."] }]);
    const asking = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    model.streamFn = splitModel(asking, task);
    device.send({ type: "send", clientMessageId: "m-1", text: "Find me the best price on a Samsung S90F 65 inch TV at my usual shops." });

    await vi.waitFor(
      () =>
        expect(saidByTask(device)).toEqual([
          `Which shops do you buy from?\n\n${chipsText([
            { kind: "reply", label: "Worten" },
            { kind: "reply", label: "Fnac" },
          ])}`,
        ]),
      { timeout: WAIT_MS },
    );
    // Nothing of it went to the conversation: no card, and its turn ended with its start.
    expect(framesOf(device, "card").filter((frame) => frame.kind === "choice")).toEqual([]);
    expect(asking.calls).toHaveLength(2);
    expect(task.calls).toHaveLength(1);
  });
});
