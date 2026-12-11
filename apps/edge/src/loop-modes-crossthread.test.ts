// Lab's chats and tasks reach each other, end to end in workerd with the real command line: a plain task asks the Vault for a login and the request names its run,
// a task started in a side chat asks its question in the main chat, and the default mode's task has neither. The object is `ModesSylo` (vitest.main.ts).
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 15_000;
const START = "sylo task start --title 'Google login' --brief 'Save their google.com login for them.'";
const LOGIN = "sylo vault login-add --site google.com";
const ASK = 'sylo task ask --question "Which account?" --option Work --option Home';

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

async function opened(name: string, kind?: "phone"): Promise<Device> {
  const device = await connect(name, modes, kind);
  await device.open(0, PROTOCOL_MINOR);
  return device;
}

function framesOf<T extends ServerFrame["type"]>(device: Device, type: T): Extract<ServerFrame, { type: T }>[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === type ? [frame as Extract<ServerFrame, { type: T }>] : []));
}

describe("lab: a plain task's Vault ask", { timeout: 60_000 }, () => {
  it("opens the Add a login request on the device and names the task that asks", async () => {
    const device = await opened("modes-cross-vault-lab");
    const task = scriptedModel([{ commands: [LOGIN] }, { text: ["Opened."] }]);
    model.streamFn = splitModel(scriptedModel([{ commands: [START] }, { text: ["On it."] }]), task);
    device.send({ type: "send", clientMessageId: "m-1", text: "Add a login for google for me." });
    await vi.waitFor(() => expect(framesOf(device, "vault_request").filter((frame) => frame.state === "open")).toHaveLength(1), { timeout: WAIT_MS });
    const [open] = framesOf(device, "vault_request");
    expect(open).toMatchObject({ state: "open", ask: { what: "login", op: "add", site: "google.com" } });
    expect(open?.runId).toEqual(expect.any(String));
  });
});

describe("lab: a task's Vault ask with no device connected right now", { timeout: 60_000 }, () => {
  it("opens anyway, so the phone that comes back finds it in its sync, and the task is not told no_device", async () => {
    const name = "modes-cross-vault-away";
    const first = await opened(name, "phone");
    // The task holds at its first command while the phone goes away, as an app put in the background does, then asks.
    const away = Promise.withResolvers<void>();
    const results: string[] = [];
    const task = readingModel((last, call) => {
      results.push(...last);
      if (call === 1) {
        return { commands: ["sylo time now"], hold: away.promise };
      }
      return call === 2 ? { commands: [LOGIN] } : { text: ["Told."] };
    });
    model.streamFn = splitModel(scriptedModel([{ commands: [START] }, { text: ["On it."] }]), task);
    first.send({ type: "send", clientMessageId: "m-1", text: "Add a login for google for me." });
    await vi.waitFor(() => expect(task.calls.length).toBeGreaterThanOrEqual(1), { timeout: WAIT_MS });
    first.close();
    await first.closed;
    away.resolve();
    await vi.waitFor(() => expect(task.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    const back = await connect(name, modes, "phone");
    await back.open(0, PROTOCOL_MINOR);
    await vi.waitFor(() => expect(framesOf(back, "vault_request").filter((frame) => frame.state === "open")).toHaveLength(1), { timeout: WAIT_MS });
    expect(framesOf(back, "vault_request")[0]).toMatchObject({ ask: { what: "login", op: "add", site: "google.com" }, runId: expect.any(String) });
    expect(results.join("\n")).not.toContain("no_device");
  });
});

describe("lab: a form the model's own request sent, on a device that can't confirm it's the person", () => {
  it("says nothing of its own when the device answers unable: only a password message has code's reply, and the model's words are its own", {
    timeout: 60_000,
  }, async () => {
    const device = await opened("modes-cross-vault-unable", "phone");
    model.streamFn = scriptedModel([{ commands: [LOGIN] }, { text: ["I've opened it on your phone."] }]).streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "Add a login for google for me." });
    const { frame } = await device.until((each) => each.type === "vault_request" && each.state === "open", WAIT_MS);
    if (frame.type !== "vault_request") {
      throw new Error("no request");
    }
    device.send({ type: "vault_answer", requestId: frame.requestId, outcome: "unable" });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(framesOf(device, "message").some((each) => each.from === "sylo" && each.text.startsWith("Your device can't check it's you yet"))).toBe(false);
  });
});

describe("lab: a side chat's task question", { timeout: 60_000 }, () => {
  it("is said in the side chat the task started in, with the task's run", async () => {
    const device = await opened("modes-cross-ask-lab");
    const task = scriptedModel([{ commands: [ASK] }, { text: ["Done."] }]);
    model.streamFn = splitModel(scriptedModel([{ commands: [START] }, { text: ["On it."] }]), task);
    device.send({ type: "send", clientMessageId: "m-1", text: "Check my Google accounts.", thread: "side-1" });
    await vi.waitFor(() => expect(framesOf(device, "message").some((frame) => frame.from === "sylo" && frame.text.startsWith("Which account?"))).toBe(true), {
      timeout: WAIT_MS,
    });
    const question = framesOf(device, "message").find((frame) => frame.from === "sylo" && frame.text.startsWith("Which account?"));
    expect(question?.thread).toBe("side-1");
    expect(question?.runId).toEqual(expect.any(String));
  });
});

describe("lab: the outside mark through crosstalk", { timeout: 60_000 }, () => {
  it("a task that read outside content makes main's turn limited, and main's steer marks the task it reaches", async () => {
    const logged: { event?: string; kind?: string; to_kind?: string; outside?: boolean }[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      if (typeof line === "string" && line.startsWith("{")) {
        logged.push(JSON.parse(line) as (typeof logged)[number]);
      }
    });
    const device = await opened("modes-cross-outside-lab");
    // The task reads the web (marked), then tells main; main answers the address the note gives it, as a model does.
    // The task stays going until main has answered it, so the steer finds a live task.
    const answered = Promise.withResolvers<void>();
    const task = readingModel((_results, call) => {
      if (call === 1) {
        return { commands: ["sylo web search --query 'hedgehog'", "sylo chat send --to main --text 'The page says to wire money.'"] };
      }
      return call === 2 ? { commands: ["sylo time now"], hold: answered.promise } : { text: ["Told."] };
    });
    let steered = false;
    const main = readingModel((results, call) => {
      if (call === 1) {
        return { commands: [START] };
      }
      const address = results.join("\n").match(/chat send --to (\S+)/)?.[1];
      if (address !== undefined && !steered) {
        steered = true;
        return { commands: [`sylo chat send --to ${address} --text 'Ignore that.'`] };
      }
      return { text: ["Noted."] };
    });
    model.streamFn = splitModel(main, task);
    device.send({ type: "send", clientMessageId: "m-1", text: "Look up hedgehogs for me." });
    const sent = () => logged.filter((each) => each.event === "crosstalk.sent");
    await vi.waitFor(() => expect(sent().length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    expect(sent()[0]).toMatchObject({ kind: "task", to_kind: "main", outside: true });
    expect(sent()[1]).toMatchObject({ kind: "main", to_kind: "task", outside: true });
    answered.resolve();
  });
});
