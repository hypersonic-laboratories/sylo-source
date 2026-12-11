// A task in the person's Chrome has one window, decided in one place (viewer-diag-3, build plan 1 and 2): the task's own calls and the phone's view use the same one,
// a view never makes, takes or forgets a window, and the task's end closes the one it has. Against a stand-in extension that speaks the current minor and, as the
// real driver does, answers `not_found` for a window it does not have; the edge is the real Durable Object.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { chunkWire, readChunkWire } from "@sylo/protocol/box/view";
import { VIEW_WHY_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "../test-device.ts";
import { ask, BASELINE, type Extension, join, link, nextRun, opened, pause, runsSeen, SHOP, showCalls, WAIT_MS } from "./chrome-window-stand-in.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

/** The model of a person's own words ("open the shop in my Chrome and wait"): it starts the task with its page, and the task itself waits on the person. */
function opening(): ReturnType<typeof scriptedModel> {
  return scriptedModel([{ text: ["On it."], commands: [`sylo task start --open --in chrome --url ${SHOP} --title "Shop"`] }, { text: ["Started."] }]);
}

let current = opening();
function setModels(): void {
  const waiting = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
  model.streamFn = (scripted, context, call) =>
    (context.messages.some((message) => message.role === "user" && textOf(message).includes("Your task:")) ? waiting : current).streamFn(
      scripted,
      context,
      call,
    );
}

async function signedIn(user: string): Promise<{ readonly extension: Extension; readonly device: Device }> {
  setModels();
  const extension = await link(user);
  linked.push(extension);
  const device = await connect(user, env, "phone");
  // (the minor that lets a viewer say its shape on `view_open`, which the first test asks in)
  await device.open(0, VIEW_WHY_MINOR);
  await device.drain();
  await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
  return { extension, device };
}

let sent = 0;
/** The person asks; the run starts; returns its id once the task's first page has been opened in the Chrome. */
async function start(device: Device, extension: Extension): Promise<string> {
  const before = extension.calls.length;
  const seen = runsSeen(device);
  current = opening();
  device.send({ type: "send", clientMessageId: `m${++sent}`, text: "Open the shop in my Chrome and wait for me." });
  const runId = await nextRun(device, seen);
  await opened(extension, before);
  return runId;
}

const windowsMade = (extension: Extension): number => extension.names("window_new").length;

const linked: Extension[] = [];
afterEach(({ task }) => showCalls(task.result?.state === "fail", linked));

describe("one window per task in their Chrome", () => {
  it("shows the phone the window the task's page is in, and makes no window of its own for the view", { timeout: WAIT_MS * 3 }, async () => {
    const user = "window-one-view";
    const { extension, device } = await signedIn(user);
    const runId = await start(device, extension);
    await pause(300);
    const offer = await ask(device, runId, "v1", { width: 390, height: 700 });
    expect(offer.type).toBe("view_offer");
    if (offer.type !== "view_offer") {
      return;
    }
    // one window was in use, the task's: the view is of the one the open ran in, and nothing made another
    expect(windowsMade(extension)).toBe(0);
    await vi.waitFor(() => expect(extension.names("view_open")).toHaveLength(1), { timeout: WAIT_MS });
    expect(extension.touched().size).toBe(1);
    // the phone's shape, given with its first ask, reaches the extension in that open
    expect(extension.names("view_open").at(-1)?.args.shape).toBe("390x700");
    // and its first picture is the page
    const viewer = await join(user, offer.session);
    viewer.socket.send(chunkWire(new Uint8Array([1, 2, 3]), false));
    await vi.waitFor(() => expect(viewer.got).toHaveLength(1), { timeout: WAIT_MS });
    expect(new TextDecoder().decode(readChunkWire(viewer.got[0] as Uint8Array)?.data)).toBe(SHOP);
  });

  it("works in one window when the phone's view comes between the task's claim and its first page being opened", { timeout: WAIT_MS * 3 }, async () => {
    const user = "window-one-between";
    const { extension, device } = await signedIn(user);
    extension.holdOpen();
    const seen = runsSeen(device);
    current = opening();
    device.send({ type: "send", clientMessageId: "between", text: "Open the shop in my Chrome and wait for me." });
    const runId = await nextRun(device, seen);
    // the task's open is out and held at the browser; the phone asks for the view now
    await vi.waitFor(() => expect(extension.opensHeld).toBe(1), { timeout: WAIT_MS });
    device.send({ type: "view_open", requestId: "early", runId });
    await pause(500);
    extension.letOpen();
    await opened(extension, 0);
    const answer = await device.until((frame) => (frame.type === "view_offer" || frame.type === "view_refused") && frame.requestId === "early", WAIT_MS);
    expect(answer.frame.type).toBe("view_offer");
    expect(windowsMade(extension)).toBe(0);
    expect(extension.touched().size).toBe(1);
    expect(extension.names("view_open").at(-1)?.args.window).toBe(extension.names("open").at(-1)?.args.window);
  });

  it("closes every window the task had at its end, five tasks in a row: none of Sylo's is left in their Chrome", { timeout: WAIT_MS * 8 }, async () => {
    const user = "window-one-stop";
    const { extension, device } = await signedIn(user);
    for (let n = 1; n <= 5; n++) {
      const runId = await start(device, extension);
      await pause(300);
      expect((await ask(device, runId, `v${n}`)).type).toBe("view_offer");
      device.send({ type: "stop", runId });
      await device.until((frame) => frame.type === "run_end" && frame.runId === runId, WAIT_MS);
      await vi.waitFor(() => expect([...extension.windows.keys()]).toEqual([]), { timeout: WAIT_MS });
      expect(extension.touched().size).toBe(1);
      extension.calls.length = 0;
      expect(n).toBeGreaterThan(0);
    }
  });

  it("opens the task's page again, once, in a window of its own when the Chrome says the window it was in is gone, and the view shows it", {
    timeout: WAIT_MS * 3,
  }, async () => {
    const user = "window-one-gone";
    const { extension, device } = await signedIn(user);
    const runId = await start(device, extension);
    // the person closes the task's window under it
    extension.closeUnderTask(BASELINE);
    const answer = await ask(device, runId, "gone-1");
    expect(answer.type).toBe("view_offer");
    // the page the edge recorded for the run is open again in the window the run was given, and the view is of that window
    expect(windowsMade(extension)).toBe(1);
    const window = extension.names("open").at(-1)?.args.window;
    expect(window).toBe("w2");
    expect(extension.names("open").at(-1)?.args.url).toBe(SHOP);
    expect(extension.names("view_open").at(-1)?.args.window).toBe(window);
    // and again: the window stands, so the view is offered on it and no window is made
    const again = await ask(device, runId, "gone-2");
    expect(again.type).toBe("view_offer");
    expect(windowsMade(extension)).toBe(1);
    expect(extension.windows.size).toBe(1);
  });
  it("gives a second task its own window while the first waits, from a side chat: stopping one leaves the other", { timeout: WAIT_MS * 4 }, async () => {
    const user = "window-one-two";
    const { extension, device } = await signedIn(user);
    const first = await start(device, extension);
    const before = extension.calls.length;
    const seen = runsSeen(device);
    current = opening();
    device.send({ type: "send", clientMessageId: "side-1", thread: "side-chat", text: "In my Chrome, open the shop orders too and wait for me." });
    const second = await nextRun(device, seen);
    await opened(extension, before);
    expect(second).not.toBe(first);
    // the second task worked in a window of its own, not the first task's
    expect(windowsMade(extension)).toBe(1);
    expect(extension.names("open").at(-1)?.args.window).toBe("w2");
    await pause(300);
    const offer = await ask(device, second, "side-v", { width: 390, height: 700 });
    expect(offer.type).toBe("view_offer");
    expect(extension.names("view_open").at(-1)?.args.window).toBe("w2");
    // stopping the first leaves the second's window open
    device.send({ type: "stop", runId: first });
    await device.until((frame) => frame.type === "run_end" && frame.runId === first, WAIT_MS);
    await pause(1500);
    expect(extension.windows.has("w2")).toBe(true);
    expect(extension.names("window_close").map((call) => call.args.window)).not.toContain("w2");
    // the second task still has its window and its view
    expect(extension.views.get(extension.names("view_open").at(-1)?.args.view as string)).toBe("w2");
    device.send({ type: "stop", runId: second });
    await device.until((frame) => frame.type === "run_end" && frame.runId === second, WAIT_MS);
    await vi.waitFor(() => expect([...extension.windows.keys()]).toEqual([]), { timeout: WAIT_MS });
  });
});
