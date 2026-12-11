// The place a turn's prompt is told, end to end in workerd with a scripted model: a connection that names its place (the network's guess) puts
// it in the settings part of the next turn's system prompt so "near me" is never asked. The pure gate is
// `nearForPrompt`; a task's and a browser task's prompt read the same settings (`Runs.#promptFor`): the last test drives a task.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, isIntakeCall, scriptedModel, textOf } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nearForPrompt, personSettings } from "./profile.ts";
import { connect, type Device, drainTasks } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

const PLACE = "Oakland, California, United States";
const HEARD = { text: PLACE, by: "network" } as const;
const WAIT_MS = 20_000;

/** One message of the person's, and the system prompt the turn's model read. */
async function systemOf(device: Device): Promise<string> {
  const scripted = scriptedModel([{ text: ["Here."] }]);
  model.streamFn = scripted.streamFn;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "find a good sushi place near me" });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Here.", WAIT_MS);
  return textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"));
}

describe("the place in the person's settings", () => {
  it("G8: the gate gives it in lab only, as the network's guess or the person's own word", () => {
    expect(
      personSettings(
        undefined,
        "America/Los_Angeles",
        nearForPrompt(true, () => HEARD),
      ),
    ).toEqual({ timeZone: "America/Los_Angeles", near: HEARD });
    expect(nearForPrompt(true, () => ({ text: "Lisbon", by: "you" }))).toEqual({ text: "Lisbon", by: "you" });
    expect(nearForPrompt(false, () => HEARD)).toBeUndefined();
    expect(
      personSettings(
        undefined,
        "America/Los_Angeles",
        nearForPrompt(false, () => HEARD),
      ),
    ).toEqual({ timeZone: "America/Los_Angeles" });
    expect(
      personSettings(
        undefined,
        undefined,
        nearForPrompt(false, () => HEARD),
      ),
    ).toBeUndefined();
    expect(nearForPrompt(true, () => undefined)).toBeUndefined();
  });

  it("G8: outside lab the place is never read", () => {
    const read = vi.fn(() => HEARD);
    expect(nearForPrompt(false, read)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(nearForPrompt(true, read)).toEqual(HEARD);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("G8: in lab a turn is told where the connection puts the person, and not to ask", { timeout: 60_000 }, async () => {
    const user = "dev-near-lab";
    const device = await connect(user, modes, undefined, undefined, PLACE);
    await device.open(0);
    const system = await systemOf(device);
    expect(system).toContain(`Their connection puts them near ${PLACE}: a guess from the network, not an address.`);
    expect(system).toContain("don't ask where they are");
  });

  it("G8b: in lab a task's prompt is told it too, from the runs host's settings", { timeout: 60_000 }, async () => {
    const user = "dev-near-task";
    const json = JSON.stringify({
      ack: "On it.",
      items: [{ words: "book a table", wants: "done", route: "new", title: "Table", brief: "Book a table for two near me." }],
    });
    const intake = scriptedModel([{ text: [json] }], undefined, { answersIntake: true });
    const task = scriptedModel([{ text: ["Booked."] }]);
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return intake.streamFn(modelArg, context, options);
      }
      return firstAsked(context.messages).startsWith("Your task:")
        ? task.streamFn(modelArg, context, options)
        : scriptedModel([{ text: ["Ok."] }]).streamFn(modelArg, context, options);
    };
    const device = await connect(user, modes, undefined, undefined, PLACE);
    await device.open(0);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "book a table for two near me" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Booked.", WAIT_MS);
    const system = textOf(task.calls[0]?.messages.find((message) => message.role === "system"));
    expect(system).toContain(`Their connection puts them near ${PLACE}: a guess from the network, not an address.`);
    await drainTasks(user);
  });
});
