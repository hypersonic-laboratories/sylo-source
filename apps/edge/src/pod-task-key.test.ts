// A long browser task's own key names `logins` when the pod keeps a copy of an "On its own" login, in lab (client protocol rule 1093; key release spec, rules 70 and 71), end to end in
// workerd: the device that speaks `vault_pod` is asked for it and its intent is taken; one that does not is asked without it and its intent is taken too. In the default mode the ask is
// as it was. (Who a release serves is `SyloKeys.liveFor`'s, in `sylo-keys.test.ts`.) The model is scripted; the backend and the Worker are the test ones.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame, TaskKeyFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, type TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { podCopy, podPerson } from "./test-pod.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const WAIT_MS = 15_000;
const FLOW_MS = 90_000;
const BROWSER = "sylo task start --long --browser --title 'Sign in' --brief 'Sign in at the shop and report.'";
const PLAIN = "sylo task start --long --title 'Other pages' --brief 'Look at the other pages.'";

afterEach(() => {
  vi.restoreAllMocks();
});

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
}

async function setUp(caps: readonly string[]): Promise<World> {
  const person = podPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const opened = await device.open(0, CAPS_MINOR, "test/1.0", caps.length === 0 ? undefined : caps);
  const key = opened.find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome")?.activationKey ?? "";
  const { id: _, ...session } = person.session(key);
  device.send(session);
  await device.drain();
  return { person, backend, device };
}

const taskKeys = (device: Device): TaskKeyFrame[] => device.arrivals.flatMap(({ frame }) => (frame.type === "task_key" ? [frame] : []));

async function asked(world: World, conversation: ScriptedModel, text: string): Promise<TaskKeyFrame> {
  world.device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text });
  const open = await world.device.until(
    (each) =>
      each.type === "task_key" &&
      each.state === "open" &&
      !taskKeys(world.device)
        .slice(0, -1)
        .some((seen) => seen.requestId === each.requestId),
  );
  expect(conversation.calls.length).toBeGreaterThan(0);
  return open.frame as TaskKeyFrame;
}

function answer(world: World, request: TaskKeyFrame) {
  const intent = world.person.taskIntent({
    ...(request.task === undefined ? {} : { task: request.task }),
    ...(request.scopes === undefined ? {} : { scopes: request.scopes }),
  });
  world.backend.putDeposit(world.person, intent);
  world.device.send({ type: "task_intent", requestId: request.requestId ?? "", intent: intent.intent });
}

describe("a long browser task in lab", { timeout: FLOW_MS }, () => {
  it("asks for logins of a browser task when the pod keeps a copy, takes the intent that names it, and asks a task that is no browser's without", async () => {
    const world = await setUp(["vault_pod"]);
    world.device.send(podCopy(world.person).put);
    await world.device.drain();
    const conversation = scriptedModel([{ commands: [BROWSER] }, { text: ["On it."] }, { commands: [PLAIN] }, { text: ["Started."] }]);
    use(conversation);
    const browser = await asked(world, conversation, "Sign in at the shop and keep going");
    expect(browser.scopes).toEqual(expect.arrayContaining(["logins", "profile", "core", "conversation"]));
    answer(world, browser);
    await world.device.until((each) => each.type === "task_key" && each.state === "held" && each.task === browser.task, WAIT_MS);
    // The intent naming `logins` is taken like any other (key release spec, rule 70), and the task that does not work in a browser is asked without it.
    const other = await asked(world, conversation, "And look at the other pages too");
    expect(other.scopes).not.toContain("logins");
  });

  it("takes the intent of a device that does not speak vault_pod, asked without logins", async () => {
    const world = await setUp([]);
    // The copy is put by another device that speaks the capability.
    const putter = await connect(world.person.name, modes);
    putter.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["vault_pod"] });
    await putter.drain();
    putter.send(podCopy(world.person).put);
    await putter.drain();
    const conversation = scriptedModel([{ commands: [BROWSER] }, { text: ["On it."] }]);
    use(conversation);
    const request = await asked(world, conversation, "Sign in at the shop and keep going");
    expect(request.scopes).not.toContain("logins");
    answer(world, request);
    await world.device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
  });
});

function use(conversation: ScriptedModel): void {
  model.streamFn = splitModel(conversation, scriptedModel([{ stall: true }, { stall: true }, { stall: true }, { stall: true }]));
}
