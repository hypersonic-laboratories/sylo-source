// A browser task in the person's own browser, end to end in a dev user's Sylo (the commands spec, rule 140). Their connected Chrome is where browser work goes first,
// and the model's `--in` is the only thing that says otherwise (`--in cloud` for Sylo's own browser, or a browser of theirs by name): the edge reads no word of the person's
// message for it. A scripted model stands in for the real one here, answering each message with the command its `--in` makes, so these tests prove that the parameter
// alone decides the place, whatever language the message is in, and that a message with the word "chrome" in it routes nowhere by its words.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, scriptedModel, textOf } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);

afterEach(() => {
  vi.restoreAllMocks();
});

/** The extension's end of its connection, reading the frames the edge sends it. */
class Extension {
  readonly frames: Record<string, unknown>[] = [];
  readonly #socket: WebSocket;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => void this.frames.push(JSON.parse(String(event.data)) as Record<string, unknown>));
    socket.accept();
  }

  send(frame: unknown): void {
    this.#socket.send(JSON.stringify(frame));
  }

  close(): void {
    this.#socket.close(1000, "test");
  }

  types(): unknown[] {
    return this.frames.map((frame) => frame.type);
  }
}

/** A dev link of a browser: its host id, and a start that is its own. */
async function pair(user: string, hostId = "dev-chrome", start = "AAAAAAAAAAAAAAAAAAAAAA"): Promise<Extension> {
  const response = await syloStub(env, user).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: user, [ROLE_HEADER]: "box" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const extension = new Extension(response.webSocket);
  extension.send({ v: 1, type: "box_admit", hostId, secret: SECRET, start });
  return extension;
}

async function client(user: string): Promise<Device> {
  const device = await connect(user);
  device.send({ type: "hello", minor: 1, afterSeq: 0, client: "test/1.0" });
  await device.drain();
  return device;
}

const said = (device: Device, text: string): Promise<unknown> =>
  device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text, WAIT_MS);

/** The command a message gets from the scripted model: the browser task on a page, with the `--in` it fills (none when `where` is undefined). */
const startOf = (where: string | undefined): string =>
  `sylo task start --browser ${where === undefined ? "" : `--in ${where.includes(" ") ? `"${where}"` : where} `}--url "https://shop.example.com/" --title "Searching blue kettle" --brief "Search for a blue kettle and report what the page shows."`;

/** The model for a turn that starts one task with `command` and then says `after`; the task it starts reads a page on its own. */
function scripted(command: string, after: string) {
  const turn = scriptedModel([{ text: ["On it."], commands: [command] }, { text: [after] }]);
  const task = scriptedModel([{ commands: ["sylo browser open --url https://shop.example.com/"] }, { text: ["Opened."] }]);
  const prompts: string[] = [];
  const streamFn: StreamFn = (scriptedModel_, context, call) => {
    if (firstAsked(context.messages).startsWith("Your task:")) {
      return task.streamFn(scriptedModel_, context, call);
    }
    // The prompt as the model read it: the system prompt, and the state block after the history that holds where their browsers stand.
    const stated = context.messages.filter((message) => message.role === "user" && textOf(message).startsWith("[Where things stand now"));
    prompts.push([context.messages.find((message) => message.role === "system"), ...stated].map(textOf).join("\n"));
    return turn.streamFn(scriptedModel_, context, call);
  };
  return { streamFn, turn, task, prompts };
}

const bound = (user: string) =>
  runInDurableObject(syloStub(env, user), (_instance, state) =>
    Object.fromEntries(
      Object.entries((state.storage.kv.get("browser.bound") ?? {}) as Record<string, string | { readonly where: string }>).map(([run, place]) => [
        run,
        typeof place === "string" ? place : place.where,
      ]),
    ),
  );

/** What the model read as the result of its command. */
const resultOf = (stand: ReturnType<typeof scripted>): string => textOf(stand.turn.calls[1]?.messages.findLast((message) => message.role === "toolResult"));

// The same request in four languages, each ending in the page to search; the stand-in model answers every one with the same `--in`.
const REQUESTS = [
  ["English", "Use my browser to open https://shop.example.com/ and search for a blue kettle."],
  ["Korean", "내 브라우저로 https://shop.example.com/ 에서 파란 주전자를 검색해 줘."],
  ["Spanish", "Usa mi navegador para abrir https://shop.example.com/ y buscar una tetera azul."],
  // biome-ignore lint/security/noSecrets: a sentence in Japanese, not a secret
  ["Japanese", "私のブラウザで https://shop.example.com/ を開いて検索して。"],
] as const;

describe("a browser task asked for in the person's own browser", () => {
  it.each(REQUESTS)(
    "goes to the paired browser that is online when the model leaves --in out, for a request in %s",
    { timeout: TEST_MS },
    async (language, message) => {
      const user = `ask-${language.toLowerCase()}`;
      const stand = scripted(startOf(undefined), "Opened it in your browser.");
      model.streamFn = stand.streamFn;
      const extension = await pair(user);
      const device = await client(user);
      await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
      device.send({ type: "send", clientMessageId: "one", text: message });
      await said(device, "Opened it in your browser.");

      // The settings line names the browser, and says browser work goes in it first.
      const prompt = stand.prompts.join("\n");
      expect(prompt).toContain('Their browsers: "Chrome". Browser work with no --in goes in their Chrome while it is connected, else in yours.');
      // The task works in the person's browser: bound there, said so to the model, and its first page asked of the extension, not of a box of Sylo's.
      expect(resultOf(stand)).toMatch(/^Started in their Chrome\. /);
      await vi.waitFor(async () => expect(Object.values(await bound(user))).toEqual(["chrome"]), { timeout: WAIT_MS });
      await vi.waitFor(() => expect(extension.types().length).toBeGreaterThan(0), { timeout: WAIT_MS });
    },
  );

  // Messages that hold the word "chrome" as another thing, and one that asks for the person's Chrome in words the model did not act on.
  const plainAsks = [
    "Find a chrome faucet for my kitchen on https://shop.example.com/.",
    "Is monochrome film in stock at https://shop.example.com/?",
    "Does https://shop.example.com/ have a Chrome OS laptop under 300?",
    "Use my Chrome to open https://shop.example.com/ and search for a blue kettle.",
  ].map((message, index) => ({ message, index }));
  it.each(plainAsks)(
    "is routed by the model's --in and not by the message: the same words with --in cloud start in Sylo's own browser, and none of them is read ($index)",
    { timeout: TEST_MS },
    async ({ message, index }) => {
      const user = `ask-plain-${index}`;
      // The task starts in Sylo's own browser, and its own end tells them once.
      const stand = scripted(startOf("cloud"), "Started it.");
      model.streamFn = stand.streamFn;
      const extension = await pair(user);
      const device = await client(user);
      await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
      device.send({ type: "send", clientMessageId: "one", text: message });
      await said(device, "Started it.");
      // The result says where the task started, and it is not the person's browser; nothing was asked of the extension.
      expect(resultOf(stand)).toMatch(/^Started in your own browser\. /);
      expect(Object.values(await bound(user))).not.toContain("chrome");
      expect(extension.types().filter((type) => type !== "box_open")).toEqual([]);
      // Its own end tells them: the task has no box to open the page in here and waits 15 s for its profile's keys, then ends; no turn of the conversation follows.
      await device.until((frame) => frame.type === "run_end", WAIT_MS * 2);
    },
  );

  it("refuses the start when no browser is paired, starts nothing in Sylo's own browser, and the model tells them and asks", { timeout: TEST_MS }, async () => {
    const stand = scripted(startOf("chrome"), "Your Chrome isn't connected. Shall I wait for it or use Sylo's own browser?");
    model.streamFn = stand.streamFn;
    const device = await client("ask-none");
    device.send({ type: "send", clientMessageId: "one", text: REQUESTS[1][1] });
    await said(device, "Your Chrome isn't connected. Shall I wait for it or use Sylo's own browser?");
    // The sentence is in every conversation, so the model asks for the browser even with none paired; the settings line about browsers is not.
    const prompt = stand.prompts.join("\n");
    expect(prompt).toContain("is --in chrome, or its name from the settings line");
    expect(prompt).not.toContain("Their browser ");
    // The start was refused in the fixed words: no task runs in Sylo's own browser.
    expect(resultOf(stand)).toMatch(/^error not_connected: Their Chrome is not connected to you right now\.\nhint: Nothing opened there\./);
    expect(stand.task.calls).toHaveLength(0);
    expect(Object.values(await bound("ask-none"))).not.toContain("chrome");
  });

  it("tells the model a paired browser is offline once its connection drops, and refuses the start the same way", {
    timeout: TEST_MS,
  }, async () => {
    const stand = scripted(startOf("chrome"), "Your browser is offline. Shall I wait for it or use Sylo's own browser?");
    model.streamFn = stand.streamFn;
    const extension = await pair("ask-offline");
    const device = await client("ask-offline");
    await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
    extension.close();
    await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "offline", WAIT_MS);
    device.send({ type: "send", clientMessageId: "one", text: REQUESTS[0][1] });
    await said(device, "Your browser is offline. Shall I wait for it or use Sylo's own browser?");
    expect(stand.prompts.join("\n")).toContain(
      'Their browsers: "Chrome" (offline). Browser work with no --in goes in their Chrome while it is connected, else in yours.',
    );
    expect(resultOf(stand)).toMatch(/^error not_connected: /);
    expect(stand.task.calls).toHaveLength(0);
    expect(Object.values(await bound("ask-offline"))).not.toContain("chrome");
  });
});

describe("a browser task asked for in a browser of theirs by name", () => {
  it("goes to the browser the model names, and lists the names when none goes by it", { timeout: TEST_MS }, async () => {
    const found = scripted(startOf("Chrome"), "Opened it.");
    model.streamFn = found.streamFn;
    const extension = await pair("ask-named");
    const device = await client("ask-named");
    await device.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
    device.send({ type: "send", clientMessageId: "one", text: "Open https://shop.example.com/ in Chrome on my laptop." });
    await said(device, "Opened it.");
    expect(resultOf(found)).toMatch(/^Started in their Chrome\. /);
    await vi.waitFor(async () => expect(Object.values(await bound("ask-named"))).toEqual(["chrome"]), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(extension.types().length).toBeGreaterThan(0), { timeout: WAIT_MS });

    // A name that is none of theirs fails in fixed words that list the ones there are, and starts nothing.
    const missing = scripted(startOf("Work laptop"), "That one isn't paired.");
    model.streamFn = missing.streamFn;
    const second = await client("ask-named-2");
    await pair("ask-named-2");
    await second.until((frame) => frame.type === "hosts" && frame.hosts[0]?.state === "ready", WAIT_MS);
    second.send({ type: "send", clientMessageId: "one", text: "Use Chrome on my work laptop for https://shop.example.com/." });
    await said(second, "That one isn't paired.");
    expect(resultOf(missing)).toBe(
      'error not_found: None of their browsers goes by that name.\nhint: Their browsers are "Chrome". Use one of those names, or --in chrome for their own browser.',
    );
    expect(await bound("ask-named-2")).toEqual({});
  });

  it("E8: lists every paired browser, and with several connected and the model naming none, starts in the recent one and asks nothing", {
    timeout: TEST_MS,
  }, async () => {
    const generic = scripted(startOf(undefined), "Opened it.");
    model.streamFn = generic.streamFn;
    await pair("ask-several", "dev-chrome-1", "AAAAAAAAAAAAAAAAAAAAAA");
    await pair("ask-several", "dev-chrome-2", "BBBBBBBBBBBBBBBBBBBBBB");
    const device = await client("ask-several");
    await device.until((frame) => frame.type === "hosts" && frame.hosts.length === 2 && frame.hosts.every((host) => host.state === "ready"), WAIT_MS);
    device.send({ type: "send", clientMessageId: "one", text: REQUESTS[0][1] });
    await said(device, "Opened it.");
    expect(generic.prompts.join("\n")).toContain(
      'Their browsers: "Chrome", "Chrome". Browser work with no --in goes in their Chrome while it is connected, else in yours.',
    );
    expect(generic.prompts.join("\n")).not.toMatch(/ask them/iu);
    expect(resultOf(generic)).toMatch(/^Started in their Chrome\. /);
    expect(Object.values(await bound("ask-several"))).toEqual(["chrome"]);
  });
});
