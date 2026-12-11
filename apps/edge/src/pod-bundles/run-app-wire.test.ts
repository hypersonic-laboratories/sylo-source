// The app a task is making shows in the chat (client protocol, rule 172, capability `run_app`), end to end in workerd on a lab account with scripted models: an ask for an app
// starts a task whose run says `building` once its draft is open and `installed` once the app is among the person's apps, and its end says the same; a task that ends with
// its draft never installed says `failed`, in the server's words. A device that does not say `run_app` reads every frame without it.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, isIntakeCall, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device, drainTasks } from "../test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

const WAIT_MS = 20_000;
const TEST_MS = 90_000;
const ASK = "make me a habit tracker app";

const MANIFEST = JSON.stringify({
  sylo: 1,
  kind: "app",
  id: "habits",
  version: 1,
  title: "Habits",
  subtitle: "Tick off each day",
  description: "A small tracker for the habits you want to keep.",
  by: "Your Sylo",
  can: ["Keep your habits on this screen"],
  cannot: ["Reach anything outside it"],
  app: { view: "view/index.html", glyph: "check-circle", place: "sidebar", capabilities: [] },
});
const VIEW = "<!doctype html><html><head><title>Habits</title></head><body><p>Habits</p></body></html>";
const DRAFT = [
  "sylo bundle draft --kind app --id habits",
  `sylo bundle put --id habits --path sylo.json --text '${MANIFEST}'`,
  `sylo bundle put --id habits --path view/index.html --text '${VIEW}'`,
];

function plan(): readonly string[] {
  const json = JSON.stringify({ ack: "On it.", items: [{ words: ASK, wants: "made", route: "new", title: "Habit tracker", brief: ASK }] });
  const cut = Math.floor(json.length / 3);
  return [json.slice(0, cut), json.slice(cut, cut * 2), json.slice(cut * 2)];
}

async function hello(user: string, caps: readonly string[]): Promise<Device> {
  const device = await connect(user, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: [...caps] } as never);
  await device.drain();
  return device;
}

function script(task: ReturnType<typeof scriptedModel>): void {
  const intake = scriptedModel([{ text: plan() }], undefined, { answersIntake: true });
  const conversation = scriptedModel([{ text: [] }], { text: [] });
  model.streamFn = (modelArg, context, options) => {
    if (isIntakeCall(context.messages)) {
      return intake.streamFn(modelArg, context, options);
    }
    return firstAsked(context.messages).startsWith("Your task:")
      ? task.streamFn(modelArg, context, options)
      : conversation.streamFn(modelArg, context, options);
  };
}

const appsOf = (device: Device): { type: string; app: unknown }[] =>
  device.arrivals.flatMap(({ frame }) =>
    frame.type === "run_update" || frame.type === "run_end" || frame.type === "run_start" ? [{ type: frame.type, app: frame.app }] : [],
  );

describe("the app a task is making, on its run frames (lab, run_app)", () => {
  it("says building once the ask is an app ask, then installed, and the end says installed", { timeout: TEST_MS }, async () => {
    const user = "dev-run-app-ok";
    const held = Promise.withResolvers<void>();
    script(scriptedModel([{ commands: [...DRAFT, "sylo bundle install --draft habits"], hold: held.promise }, { text: ["Your habit tracker is installed."] }]));
    const device = await hello(user, ["pod_bundles", "run_app", "reply_tasks"]);
    const plain = await hello(user, ["pod_bundles", "reply_tasks"]);
    device.send({ type: "send", clientMessageId: "ask-1", text: ASK });
    await device.until((frame) => frame.type === "run_update" && frame.app?.state === "building", WAIT_MS);
    held.resolve();
    const { frame: installed } = await device.until((frame) => frame.type === "run_update" && frame.app?.state === "installed", WAIT_MS);
    expect(installed.type === "run_update" ? installed.app : undefined).toEqual({ id: "a-habits", state: "installed" });
    const { frame: end } = await device.until((frame) => frame.type === "run_end", WAIT_MS);
    expect(end.type === "run_end" ? end.app : undefined).toEqual({ id: "a-habits", state: "installed" });
    // a device that does not say the capability reads the same run with no app anywhere
    await plain.until((frame) => frame.type === "run_end", WAIT_MS);
    expect(appsOf(plain).length).toBeGreaterThan(0);
    expect(appsOf(plain).every((frame) => frame.app === undefined)).toBe(true);
    // a device that syncs after the end is told the run's end with the app
    const later = await hello(user, ["pod_bundles", "run_app", "reply_tasks"]);
    expect(
      appsOf(later)
        .filter((frame) => frame.type === "run_end")
        .map((frame) => frame.app),
    ).toEqual([{ id: "a-habits", state: "installed" }]);
    await drainTasks(user);
  });

  it("says failed, in the server's words, when the task ends with its draft never installed", { timeout: TEST_MS }, async () => {
    const user = "dev-run-app-failed";
    script(scriptedModel([{ commands: DRAFT }, { text: ["It is all done."] }, { text: ["It is all done, really."] }, { text: ["It is all done, truly."] }]));
    const device = await hello(user, ["pod_bundles", "run_app", "reply_tasks"]);
    device.send({ type: "send", clientMessageId: "ask-2", text: ASK });
    const { frame: end } = await device.until((frame) => frame.type === "run_end", WAIT_MS);
    const app = end.type === "run_end" ? end.app : undefined;
    expect(app).toMatchObject({ id: "a-habits", state: "failed" });
    expect(app?.why).toBe("The draft never passed its check, so it was not installed");
    const states = appsOf(device)
      .flatMap((frame) => (frame.app === undefined ? [] : [(frame.app as { state: string }).state]))
      .filter((state, at, all) => all[at - 1] !== state);
    expect(states).toEqual(["building", "failed"]);
    // a device that syncs after the end is told the failure too, never a bare end
    const later = await hello(user, ["pod_bundles", "run_app", "reply_tasks"]);
    expect(
      appsOf(later)
        .filter((frame) => frame.type === "run_end")
        .map((frame) => (frame.app as { state: string } | undefined)?.state),
    ).toEqual(["failed"]);
    await drainTasks(user);
  });
});
