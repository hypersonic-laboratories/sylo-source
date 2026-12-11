// A task in the person's Chrome that waits on the person is told to the Chrome in its desired state (`asking`, the windows it holds for the person), when it
// starts to wait and when it stops, and not otherwise. Against a stand-in extension; the edge is the real Durable Object.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { VIEW_WHY_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "../test-device.ts";
import { type Extension, link, nextRun, opened, pause, runsSeen, SHOP, showCalls, WAIT_MS } from "./chrome-window-stand-in.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

/** The task the conversation started, which a person's answer in words is passed on to: their Sylo reads the message and steers it. */
let askedRun = "";
const starting = () =>
  readingModel((_results, call) => {
    switch (call) {
      case 1:
        return {
          text: ["On it."],
          commands: [`sylo task start --browser --in chrome --url ${SHOP} --title "Shop" --brief "Read the orders in their Chrome."`],
        };
      case 2:
        return { text: ["Started."] };
      case 3:
        return { commands: [`sylo task steer --id ${askedRun} --text "Seven thirty suits me."`] };
      default:
        return { text: ["Passed on."] };
    }
  });
/** The task works for a moment, then asks the person; or, for the second kind, only works. */
const asks = () =>
  scriptedModel([{ commands: [`sylo browser open --url ${SHOP}`] }, { commands: ['sylo task ask --question "Which time suits you?"'] }, { stall: true }]);
const works = () => scriptedModel([{ commands: [`sylo browser open --url ${SHOP}`] }, { stall: true }]);

let conversation = starting();
let task = asks();
function setModels(): void {
  model.streamFn = (scripted, context, call) =>
    (context.messages.some((message) => message.role === "user" && textOf(message).includes("Your task:")) ? task : conversation).streamFn(
      scripted,
      context,
      call,
    );
}

const linked: Extension[] = [];
afterEach(({ task: running }) => showCalls(running.result?.state === "fail", linked));

async function signedIn(user: string): Promise<{ readonly extension: Extension; readonly device: Device }> {
  setModels();
  const extension = await link(user);
  linked.push(extension);
  const device = await connect(user, env, "phone");
  await device.open(0, VIEW_WHY_MINOR);
  await device.drain();
  await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
  return { extension, device };
}

async function start(device: Device, extension: Extension, text: string): Promise<string> {
  const before = extension.calls.length;
  const seen = runsSeen(device);
  conversation = starting();
  device.send({ type: "send", clientMessageId: `m-${text.length}`, text });
  const runId = await nextRun(device, seen);
  await opened(extension, before);
  return runId;
}

describe("the Chrome is told which task windows wait on the person", () => {
  it("lists the window of a task that asks, takes it off when the person answers, and drops it with the task", { timeout: WAIT_MS * 3 }, async () => {
    task = asks();
    const { extension, device } = await signedIn("ask-hold-asks");
    const runId = await start(device, extension, "Open the shop in my Chrome and ask me which time suits.");
    askedRun = runId;
    await vi.waitFor(() => expect(extension.desireds.some((each) => (each.asking ?? []).length > 0)).toBe(true), { timeout: WAIT_MS });
    const asked = extension.desireds.findLast((each) => (each.asking ?? []).length > 0);
    // (only a window the same state lists)
    expect(asked?.windows).toEqual(expect.arrayContaining([...(asked?.asking ?? [])]));
    // The person answers in words: the task goes on, and the window is no longer asked of while it is still the task's.
    device.send({ type: "send", clientMessageId: "answer", text: "Seven thirty suits me." });
    await vi.waitFor(() => expect(extension.desireds.at(-1)?.asking).toEqual([]), { timeout: WAIT_MS });
    expect(extension.desireds.at(-1)?.windows).toEqual(asked?.windows);
    device.send({ type: "stop", runId });
    await device.until((frame) => frame.type === "run_end" && frame.runId === runId, WAIT_MS);
    await vi.waitFor(() => expect(extension.desireds.at(-1)?.windows).toEqual([]), { timeout: WAIT_MS });
  });

  it("lists no window of a task that only works, and sends no state for a change that is not one", { timeout: WAIT_MS * 3 }, async () => {
    task = works();
    const { extension, device } = await signedIn("ask-hold-works");
    const runId = await start(device, extension, "Open the shop in my Chrome and wait.");
    await pause(500);
    expect(extension.desireds.every((each) => (each.asking ?? []).length === 0)).toBe(true);
    const told = extension.desireds.length;
    await pause(500);
    expect(extension.desireds.length).toBe(told);
    device.send({ type: "stop", runId });
    await device.until((frame) => frame.type === "run_end" && frame.runId === runId, WAIT_MS);
  });
});
