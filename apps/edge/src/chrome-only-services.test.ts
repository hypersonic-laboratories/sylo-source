// Where a place has no browser of Sylo's own (`Services.ownBrowser`, none on the person's computer), their Chrome is the only browser (the commands spec, rule 214):
// the prompt's browsers line says so and the runs place every browser task there. Here a dev user's Sylo, on a deployment that is no home, is given services
// without that browser and nothing else changed, so these tests prove the line and the routing follow the field and not the deployment.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, scriptedModel, textOf } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { notHere } from "./services/services.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./services/choose.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./services/choose.ts")>();
  return { servicesFor: (given: Parameters<typeof real.servicesFor>[0]) => ({ ...real.servicesFor(given), ownBrowser: notHere("home") }) };
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);

afterEach(() => {
  vi.restoreAllMocks();
});

/** The extension's end of its connection, reading the frames the edge sends it. */
class Extension {
  readonly frames: Record<string, unknown>[] = [];

  constructor(socket: WebSocket) {
    socket.addEventListener("message", (event) => void this.frames.push(JSON.parse(String(event.data)) as Record<string, unknown>));
    socket.accept();
    socket.send(JSON.stringify({ v: 1, type: "box_admit", hostId: "dev-chrome", secret: SECRET, start: "AAAAAAAAAAAAAAAAAAAAAA" }));
  }
}

async function pair(user: string): Promise<Extension> {
  const response = await syloStub(env, user).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: user, [ROLE_HEADER]: "box" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  return new Extension(response.webSocket);
}

async function client(user: string): Promise<Device> {
  const device = await connect(user);
  device.send({ type: "hello", minor: 1, afterSeq: 0, client: "test/1.0" });
  await device.drain();
  return device;
}

const said = (device: Device, text: string): Promise<unknown> =>
  device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text, WAIT_MS);

const startOf = (where: string | undefined): string =>
  `sylo task start --browser ${where === undefined ? "" : `--in ${where} `}--url "https://shop.example.com/" --title "Searching blue kettle" --brief "Search for a blue kettle and report what the page shows."`;

/** The model for a turn that starts one task with `command` and then says `after`, keeping each prompt it was given. */
function scripted(command: string, after: string) {
  const turn = scriptedModel([{ text: ["On it."], commands: [command] }, { text: [after] }]);
  const task = scriptedModel([{ commands: ["sylo browser open --url https://shop.example.com/"] }, { text: ["Opened."] }]);
  const prompts: string[] = [];
  const streamFn: StreamFn = (scriptedModel_, context, call) => {
    if (firstAsked(context.messages).startsWith("Your task:")) {
      return task.streamFn(scriptedModel_, context, call);
    }
    const stated = context.messages.filter((message) => message.role === "user" && textOf(message).startsWith("[Where things stand now"));
    prompts.push([context.messages.find((message) => message.role === "system"), ...stated].map(textOf).join("\n"));
    return turn.streamFn(scriptedModel_, context, call);
  };
  return { streamFn, turn, task, prompts };
}

const bound = (user: string) =>
  runInDurableObject(syloStub(env, user), (_instance, state) =>
    Object.values((state.storage.kv.get("browser.bound") ?? {}) as Record<string, string | { readonly where: string }>).map((place) =>
      typeof place === "string" ? place : place.where,
    ),
  );

const resultOf = (stand: ReturnType<typeof scripted>): string => textOf(stand.turn.calls[1]?.messages.findLast((message) => message.role === "toolResult"));

describe("a place whose services have no browser of Sylo's own", () => {
  it("says their Chrome is the only browser, and starts even a task --in cloud there", { timeout: TEST_MS }, async () => {
    const stand = scripted(startOf("cloud"), "Opened it in your Chrome.");
    model.streamFn = stand.streamFn;
    await pair("only-chrome");
    const device = await client("only-chrome");
    await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
    device.send({ type: "send", clientMessageId: "one", text: "Open https://shop.example.com/ and search for a blue kettle." });
    await said(device, "Opened it in your Chrome.");

    expect(stand.prompts.join("\n")).toContain('Their browsers: "Chrome". You live on their computer, so their Chrome is your only browser');
    expect(resultOf(stand)).toMatch(/^Started in their Chrome\. /);
    await vi.waitFor(async () => expect(await bound("only-chrome")).toEqual(["chrome"]), { timeout: WAIT_MS });
  });

  it("starts nothing when their Chrome isn't connected, with the words for a computer that has no browser of yours", { timeout: TEST_MS }, async () => {
    const stand = scripted(startOf(undefined), "Your Chrome isn't connected.");
    model.streamFn = stand.streamFn;
    const device = await client("only-chrome-none");
    device.send({ type: "send", clientMessageId: "one", text: "Open https://shop.example.com/ and search for a blue kettle." });
    await said(device, "Your Chrome isn't connected.");

    expect(resultOf(stand)).toMatch(
      /^error not_connected: Their Chrome is not connected to you right now\.\nhint: .*there is no browser of your own to use instead\./su,
    );
    expect(stand.task.calls).toHaveLength(0);
    expect(await bound("only-chrome-none")).toEqual([]);
  });
});
