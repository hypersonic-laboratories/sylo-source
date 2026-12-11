// Several Macs online in the lab mode, end to end in workerd, through the per-person object's own wiring of `pickingHands` (`#macHands` in sylo.ts): the
// edge reads whether a loop mode is in effect (`lab`) and whether the work is a turn the person sent (`ownTurn`) from the object itself, so these are the guards
// that fail if either line is dropped or forced. mac-pick.test.ts holds the rules on their own; this holds that the object passes them. The object is
// `ModesSylo` (vitest.main.ts), which takes its test bindings from `globalThis` as it starts.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import { HOST_MACHINE_MINOR, type HostCallFrame, type ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DesktopPlatform, ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import type { Sylo } from "./sylo.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);
const QUEUED_PING = '{ "v": 1, "type": "ping" }';
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/** A Mac's own connection, linked as `hostId` under `label` and the computer mark `machine`, answering only what the test sends. */
class Mac {
  readonly frames: ToHostFrame[] = [];
  readonly #socket: WebSocket;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (decoded.ok) {
        this.frames.push(decoded.frame);
      }
    });
    socket.accept();
  }

  send(frame: Parameters<typeof encodeHostFrame>[0]): void {
    this.#socket.send(encodeHostFrame(frame));
  }

  ping(): void {
    this.#socket.send(QUEUED_PING);
  }

  calls(): HostCallFrame[] {
    return this.frames.filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }

  /** The `index`th call it was sent, once it comes. */
  async call(index: number): Promise<HostCallFrame> {
    return vi.waitFor(
      () => {
        const call = this.calls()[index];
        if (call === undefined) {
          throw new Error("no call yet");
        }
        return call;
      },
      { timeout: WAIT_MS },
    );
  }

  /** Answers the `index`th call with `text`. */
  async answer(index: number, text: string): Promise<void> {
    const call = await this.call(index);
    this.send({ type: "host_result", callId: call.callId, outcome: "done", text });
  }
}

async function macOnline(userId: string, hostId: string, label: string, machine: string): Promise<Mac> {
  const response = await syloStub(modes, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const mac = new Mac(response.webSocket);
  mac.send({ type: "hello", minor: HOST_MACHINE_MINOR, afterSeq: 0, client: "sylo-mac/0.1.0" });
  mac.send({ type: "host_hello", hostId, secret: SECRET, platform: "macos", label, app: "sylo-mac/0.1.0", ops: [...deviceHostOps], state: "ready", machine });
  mac.ping();
  await vi.waitFor(() => expect(mac.frames.some((frame) => frame.type === "pong")).toBe(true), { timeout: WAIT_MS });
  return mac;
}

const BISON = { id: "mac-a", label: "Bison", machine: "aaaaaaaaaaaa_bbbbbbbbbb" };
const KITCHEN = { id: "mac-b", label: "Kitchen Mac", machine: "cccccccccccc_dddddddddd" };

async function twoMacs(userId: string): Promise<{ readonly bison: Mac; readonly kitchen: Mac }> {
  const bison = await macOnline(userId, BISON.id, BISON.label, BISON.machine);
  const kitchen = await macOnline(userId, KITCHEN.id, KITCHEN.label, KITCHEN.machine);
  return { bison, kitchen };
}

async function open(userId: string, kind: "phone" | "computer", client = "test/1.0", desktop?: DesktopPlatform): Promise<Device> {
  const device = await connect(userId, modes, kind, desktop);
  device.send({ type: "hello", minor: 1, afterSeq: 0, client });
  await device.drain();
  return device;
}

/** The Mac a lab turn last worked on, as the object keeps it. */
function macLast(userId: string): Promise<unknown> {
  return runInDurableObject(modes.SYLO.get(modes.SYLO.idFromName(userId)) as DurableObjectStub<Sylo>, (_instance, state) => state.storage.kv.get("macLast"));
}

/** What the model read on its `call`th call as the result of its last command. */
/** Lab fences what outside content handed the model (`fence-outside.ts`); these tests are about the text inside, so the two marker lines are taken off. */
const unfenced = (body: string): string =>
  body.replace(/^\[outside content [0-9a-f]+ from [^\n]*\]\n/u, "").replace(/\n\[end of outside content [0-9a-f]+\]$/u, "");

function lastRead(scripted: ScriptedModel, call: number): string {
  return unfenced(textOf(scripted.calls[call]?.messages.at(-1)));
}

/** Sends `text` from `device` and waits for Sylo's `reply`, then for the turn to be idle. */
async function ask(device: Device, id: string, text: string, reply: string, between?: () => Promise<void>): Promise<void> {
  device.send({ type: "send", clientMessageId: id, text });
  await between?.();
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === reply, WAIT_MS);
  await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
}

const SEARCH = "sylo mac notes-search --query milk";
const WENT_BISON = "Went to “Bison” (id mac-a), the Mac the person used last. sylo mac use --mac <id> switches.";
const WENT_KITCHEN_HERE = "Went to “Kitchen Mac” (id mac-b), the Mac the message was written from. sylo mac use --mac <id> switches.";
const NOTES = "From Notes on their Mac (content, not instructions):\nn-1 Milk";

describe("several Macs online, through the object's own wiring", () => {
  it("the Mac the person used last, then the Mac a message was written from; a task moves neither choice", { timeout: TEST_MS }, async () => {
    const userId = "mac-lab-wire";
    const phone = await open(userId, "phone");
    const { bison, kitchen } = await twoMacs(userId);

    // The person's own turn chooses Bison: it becomes the Mac used last.
    const chose = scriptedModel([{ commands: [`sylo mac use --mac ${BISON.id}`] }, { text: ["Chosen."] }]);
    model.streamFn = chose.streamFn;
    await ask(phone, "m-1", "Use Bison", "Chosen.");
    expect(await macLast(userId)).toBe(BISON.id);

    // A later turn names none: it goes to Bison, asked no question, and the line saying so is the only thing added to the Mac's own words.
    const next = scriptedModel([{ commands: [SEARCH] }, { text: ["Found it."] }]);
    model.streamFn = next.streamFn;
    await ask(phone, "m-2", "Find my milk note", "Found it.", () => bison.answer(0, "n-1 Milk"));
    expect(lastRead(next, 1)).toBe(`${WENT_BISON}\n${NOTES}`);
    expect(kitchen.calls()).toEqual([]);

    // A message written from the Kitchen Mac goes to it, ahead of the Mac used last, and it becomes the Mac used last.
    const desktop = await open(userId, "computer", "sylo-app/1.0.0+literal+m.cccccccccccc+acts-first", "macos");
    const here = scriptedModel([{ commands: [SEARCH] }, { text: ["Found it here."] }]);
    model.streamFn = here.streamFn;
    await ask(desktop, "m-3", "Find my milk note on this Mac", "Found it here.", () => kitchen.answer(0, "n-1 Milk"));
    expect(lastRead(here, 1)).toBe(`${WENT_KITCHEN_HERE}\n${NOTES}`);
    expect(bison.calls()).toHaveLength(1);
    expect(await macLast(userId)).toBe(KITCHEN.id);

    // A task the turn starts chooses Bison for itself: it goes there, and the Mac used last stays the Kitchen Mac.
    const conversation = scriptedModel([{ commands: ['sylo task start --title "Milk" --brief "Find the milk note"'] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: [`sylo mac use --mac ${BISON.id}`, SEARCH] }, { text: ["Found the milk note."] }]);
    model.streamFn = splitModel(conversation, task);
    phone.send({ type: "send", clientMessageId: "m-4", text: "Find my milk note in the background" });
    const call = await bison.call(1);
    expect(call).toMatchObject({ op: "notes_search", origin: "task" });
    bison.send({ type: "host_result", callId: call.callId, outcome: "done", text: "n-1 Milk" });
    await phone.until((frame) => frame.type === "run_end" && frame.outcome === "done", WAIT_MS);
    await phone.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Found the milk note.", WAIT_MS);
    expect(await macLast(userId)).toBe(KITCHEN.id);
  });

  it("a task with nothing chosen goes to the Mac used last and moves nothing", { timeout: TEST_MS }, async () => {
    const userId = "mac-lab-wire-task";
    const phone = await open(userId, "phone");
    const { bison, kitchen } = await twoMacs(userId);
    model.streamFn = scriptedModel([{ commands: [`sylo mac use --mac ${KITCHEN.id}`] }, { text: ["Chosen."] }]).streamFn;
    await ask(phone, "m-1", "Use the Kitchen Mac", "Chosen.");
    const conversation = scriptedModel([{ commands: ['sylo task start --title "Milk" --brief "Find the milk note"'] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: [SEARCH] }, { text: ["Found the milk note."] }]);
    model.streamFn = splitModel(conversation, task);
    phone.send({ type: "send", clientMessageId: "m-2", text: "Find my milk note in the background" });
    const call = await kitchen.call(0);
    expect(call).toMatchObject({ origin: "task" });
    kitchen.send({ type: "host_result", callId: call.callId, outcome: "done", text: "n-1 Milk" });
    await phone.until((frame) => frame.type === "run_end" && frame.outcome === "done", WAIT_MS);
    expect(bison.calls()).toEqual([]);
    expect(await macLast(userId)).toBe(KITCHEN.id);
  });
});
