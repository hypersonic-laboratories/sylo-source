// In an account's Sylo, in workerd: every message goes out through one reply boundary (an internal link or a control token is never shown),
// and a turn whose answer was code's has no sequel. Lab only; the default account's replies are as the model wrote them.

import { env } from "cloudflare:workers";
import { isIntakeCall, type Scripted, scriptedModel } from "@sylo/loop/testing";
import { NO_ANSWER_LINE } from "@sylo/loop/turns";
import { DETAILS_MINOR } from "@sylo/protocol/client/details";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as import("@sylo/loop/agent-run").StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, toolModel: () => undefined, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  wire.model = undefined;
  vi.restoreAllMocks();
});

function planText(items: readonly object[]): readonly string[] {
  return [JSON.stringify({ ack: "", items })];
}

/** The model of a turn: the intake call is answered with `plan`, and every other call from `run`, which counts what it was asked. */
function model(plan: readonly object[], run: readonly Scripted[]) {
  const intake = scriptedModel([{ text: planText(plan) }], undefined, { answersIntake: true });
  const turn = scriptedModel(run);
  wire.model = (m, context, options) => (isIntakeCall(context.messages) ? intake.streamFn(m, context, options) : turn.streamFn(m, context, options));
  return { asked: () => turn.calls.length };
}

async function open(): Promise<Device> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : Promise.resolve(new Response("", { status: 404 }));
  });
  const device = await connect(person.name, modes);
  const frames = await device.open(0, DETAILS_MINOR);
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as ClientFrame);
  await device.drain();
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  return device;
}

const say = (frame: ServerFrame): string => (frame.type === "message" && frame.from === "sylo" ? frame.text : "");

/** Every message of Sylo's the device has been told so far, in order. */
const told = (device: Device): string[] => device.arrivals.map((each) => say(each.frame)).filter((text) => text !== "");

/** Sends a message of the person's and waits for the first message of Sylo's it earns. */
async function ask(device: Device, text: string): Promise<void> {
  device.send({ type: "send", clientMessageId: "m-1", text });
  await device.until((frame) => say(frame) !== "", 15_000);
}

describe("one reply boundary, and no sequel to a code turn", () => {
  it("G12-e: a model reply that is an empty internal link is code's line in lab, and no frame carries the link", async () => {
    const device = await open();
    model([{ words: "What do you make of Lisbon?", route: "answer" }], [{ text: ["[](sylo://noop)"] }]);
    await ask(device, "What do you make of Lisbon?");
    expect(told(device)).toEqual([NO_ANSWER_LINE]);
    expect(JSON.stringify(device.arrivals.map((each) => each.frame))).not.toContain("sylo://");
  }, 60_000);

  it("G12-e: an internal link is its text, a web link is its words, and an address the work never saw is no source", async () => {
    const device = await open();
    model([{ words: "What do you make of Lisbon?", route: "answer" }], [{ text: ["Open [it](sylo://open/1) or see [the site](https://example.com)."] }]);
    await ask(device, "What do you make of Lisbon?");
    // the words keep every word; the page was never read by this turn, so nothing names it under the reply
    expect(told(device)).toEqual(["Open it or see the site."]);
  }, 60_000);

  it("G12-f: a code turn that refused acts is the whole answer: the turn's model is never asked, and nothing more arrives", async () => {
    const device = await open();
    const counted = model(
      [
        { words: "remind me to call Mum in 3 minutes", route: "answer", act: { remind: { text: "call Mum", in: "3m" } } },
        { words: "cancel my 3pm", route: "answer", act: { remove: { kind: "remind", words: "my 3pm" } } },
      ],
      [{ text: ["Done. I'll ping you then."] }],
    );
    await ask(device, "remind me to call Mum in 3 minutes and cancel my 3pm");
    const first = told(device);
    // nothing more of Sylo's comes after code's message, whatever the turn's own checks would say
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(told(device)).toEqual(first);
    expect(first).toHaveLength(1);
    expect(counted.asked()).toBe(0);
  }, 60_000);
});
