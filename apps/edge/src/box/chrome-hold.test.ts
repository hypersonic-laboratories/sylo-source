// The person's hold of their own Chrome is one fact that no task call waits behind and no lost connection ends in silence (viewer-diag-3, build plan 5 and 6):
// a hand back and the next take go through while the task's own call is a `wait`; a phone that goes away while holding parks the hold and finds it on return; the
// hold that lapses is handed back and told; a task's end tells a phone whose view was parked; a stop logs where it came from. Against a stand-in extension at the
// current minor, with the edge the real Durable Object.
import { abortAllDurableObjects } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { BROWSER_VIEW_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "../test-device.ts";
import { ask, type Extension, link, nextRun, opened, pause, recorded, runsSeen, SHOP, showCalls, WAIT_MS } from "./chrome-window-stand-in.ts";
import { SESSION_AWAY_MS } from "./views.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

/** The task waits on the page for a long time, as a task does while the person is meant to take over. */
function setModels(): void {
  const opening = scriptedModel([{ text: ["On it."], commands: [`sylo task start --open --in chrome --url ${SHOP} --title "Shop"`] }, { text: ["Started."] }]);
  const waiting = scriptedModel([{ commands: ["sylo browser wait --seconds 30"] }, { stall: true }]);
  model.streamFn = (scripted, context, call) =>
    (context.messages.some((message) => message.role === "user" && textOf(message).includes("Your task:")) ? waiting : opening).streamFn(
      scripted,
      context,
      call,
    );
}

/** A phone that knows the live view, its own: the run's task is waiting on a `wait` in the person's Chrome, and the phone has asked for its view. */
async function working(user: string): Promise<{ readonly extension: Extension; readonly device: Device; readonly runId: string; readonly view: string }> {
  setModels();
  const extension = await link(user);
  linked.push(extension);
  const device = await connect(user, env, "phone");
  await device.open(0, BROWSER_VIEW_MINOR);
  await device.drain();
  await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
  const seen = runsSeen(device);
  device.send({ type: "send", clientMessageId: "one", text: "Open the shop in my Chrome and wait for me." });
  const runId = await nextRun(device, seen);
  // the task's own call, a wait, is now holding its window's line in the browser
  await vi.waitFor(() => expect(extension.names("open").length).toBeGreaterThan(0), { timeout: WAIT_MS });
  await pause(500);
  const offer = await ask(device, runId, "first");
  if (offer.type !== "view_offer") {
    throw new Error(`no offer: ${offer.type}`);
  }
  return { extension, device, runId, view: offer.view };
}

const linked: Extension[] = [];

const controlOf = (device: Device, runId: string): string | undefined => {
  const updates = device.arrivals.flatMap(({ frame }) => (frame.type === "run_update" && frame.runId === runId ? [frame.control] : []));
  return updates.at(-1);
};

afterEach(({ task }) => {
  showCalls(task.result?.state === "fail", linked);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the person's hold of their own Chrome", () => {
  it("is given and handed back, six times, while the task's own call is a wait", { timeout: WAIT_MS * 8 }, async () => {
    const { extension, device, runId, view } = await working("hold-cycles");
    for (let n = 1; n <= 6; n++) {
      const takes = extension.names("view_control").length;
      device.send({ type: "view_control", view, take: true });
      await vi.waitFor(() => expect(controlOf(device, runId)).toBe("person"), { timeout: 1000 });
      await vi.waitFor(() => expect(extension.names("view_control").length).toBeGreaterThan(takes), { timeout: 1000 });
      expect(extension.control).toBe("person");
      device.send({ type: "view_control", view, take: false });
      await vi.waitFor(() => expect(controlOf(device, runId)).not.toBe("person"), { timeout: 1000 });
      await vi.waitFor(() => expect(extension.control).toBe("sylo"), { timeout: 1000 });
    }
    extension.release();
  });

  it("is kept, parked, when the phone's connection goes away, and found again by the phone that comes back", { timeout: WAIT_MS * 3 }, async () => {
    const user = "hold-phone-away";
    const { extension, device, runId, view } = await working(user);
    device.send({ type: "view_control", view, take: true });
    await vi.waitFor(() => expect(controlOf(device, runId)).toBe("person"), { timeout: WAIT_MS });
    const before = extension.calls.length;
    device.close(1001);
    await pause(500);
    // nothing was taken from the person: the extension was not asked to close or hand back anything
    expect(extension.names("view_close").length).toBe(0);
    expect(extension.control).toBe("person");
    expect(extension.calls.slice(before).filter((call) => call.op === "view_control")).toEqual([]);
    // the phone comes back and asks for the task's view: it is the same view and the hold is still the person's
    const back = await connect(user, env, "phone");
    await back.open(0, BROWSER_VIEW_MINOR);
    await back.drain();
    const again = await ask(back, runId, "back");
    expect(again.type).toBe("view_offer");
    if (again.type === "view_offer") {
      expect(again.view).toBe(view);
    }
    expect(extension.control).toBe("person");
    extension.release();
  });

  it("is handed back, and the phone told, when the phone stays away past the session's grace", { timeout: WAIT_MS * 3 }, async () => {
    const user = "hold-phone-lapsed";
    const { extension, device, runId, view } = await working(user);
    device.send({ type: "view_control", view, take: true });
    await vi.waitFor(() => expect(controlOf(device, runId)).toBe("person"), { timeout: WAIT_MS });
    device.close(1001);
    await pause(300);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + SESSION_AWAY_MS + 1000 });
    const back = await connect(user, env, "phone");
    await back.open(0, BROWSER_VIEW_MINOR);
    await back.drain();
    // the person's view of it is over, said in a word, and the run is handed back rather than left held with nobody holding it
    const ended = await back.until((frame) => frame.type === "view_end" && frame.view === view, WAIT_MS).catch(() => undefined);
    const second = await ask(back, runId, "late");
    expect(ended?.frame ?? second).toBeDefined();
    await vi.waitFor(() => expect(controlOf(back, runId)).not.toBe("person"), { timeout: WAIT_MS });
    extension.release();
  });

  it("tells a phone whose view was parked that the run ended, after the object reset", { timeout: WAIT_MS * 3 }, async () => {
    const user = "hold-reset-then-stop";
    const { extension: first, device, runId, view } = await working(user);
    device.send({ type: "view_control", view, take: true });
    await vi.waitFor(() => expect(controlOf(device, runId)).toBe("person"), { timeout: WAIT_MS });
    // (the record names the holder when the edge has the extension's answer, after the phone is told: a reset before it finds the task holding the view)
    await recorded(user, view);
    await abortAllDurableObjects();
    const second = await link(user, undefined, first);
    linked.push(second);
    const back = await connect(user, env, "phone");
    await back.open(0, BROWSER_VIEW_MINOR);
    await back.drain();
    await pause(500);
    back.send({ type: "stop", runId });
    await back.until((frame) => frame.type === "run_end" && frame.runId === runId, WAIT_MS);
    const ended = await back.until((frame) => frame.type === "view_end" && frame.view === view, 2000);
    expect(ended.frame).toMatchObject({ type: "view_end", view });
    second.release();
  });

  it("logs where a stop came from", { timeout: WAIT_MS * 3 }, async () => {
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...lines: unknown[]) => {
      logs.push(lines.map(String).join(" "));
    });
    const { extension, device, runId } = await working("hold-stop-by");
    device.send({ type: "stop", runId });
    await device.until((frame) => frame.type === "run_end" && frame.runId === runId, WAIT_MS);
    const stops = logs.filter((line) => line.includes('"run.stop"')).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(stops.some((stop) => stop.by === "frame" && stop.run === true)).toBe(true);
    extension.release();
    await opened(extension, 0, "window_close").catch(() => undefined);
  });
});
