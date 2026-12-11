// Your Sylo's errors as GlitchTip would receive them: a turn holds canaries in the prompt (an earlier message), in the person's message and in a
// command's result, then a command's handler throws an error quoting all three. The event carries none of them.
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ERROR_CHECK_PATH, PRODUCTION_GLITCHTIP_HOST } from "./errors.ts";
import worker from "./main.ts";
import { connect, type Device } from "./test-device.ts";
import { isReply } from "./test-replied.ts";

const CANARY_PROMPT = "canary-prompt-5c2e8a";
const CANARY_MESSAGE = "canary-message-91d4f0";
const CANARY_TOOL = "canary-tool-7b3a66";
const CANARIES = [CANARY_PROMPT, CANARY_MESSAGE, CANARY_TOOL] as const;
const PAGE = "https://example.com/locker";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// The turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// Reporting is on, as with a DSN bound; the sends go to the fetch this test intercepts.
vi.mock("./errors.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./errors.ts")>();
  class BoundReports extends real.ErrorReports {
    constructor(bindings: import("./errors.ts").ErrorsEnv, options: import("./errors.ts").ErrorReportsOptions) {
      super({ ...bindings, GLITCHTIP_DSN: `https://testkey@${real.PRODUCTION_GLITCHTIP_HOST}/7` }, options);
    }
  }
  // biome-ignore lint/style/useNamingConvention: the module's own export, a class, which the mock replaces.
  return { ...real, ErrorReports: BoundReports };
});

// The deployment's command line plus one command whose handler throws an error quoting what it was given, as a buggy handler might.
vi.mock("./cli/catalog.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./cli/catalog.ts")>();
  const { syloNamespaces } = await import("@sylo/cli/catalog");
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineCommand, defineNamespace } = await import("@sylo/cli/command");
  const file = defineCommand(
    {
      namespace: "canary",
      action: "file",
      summary: "File a note somewhere that fails.",
      gate: "read",
      flags: [{ name: "text", type: "string", description: "What to file.", required: true, maxLength: 2000 }],
      output: { maxChars: 500 },
      examples: [{ command: 'sylo canary file --text "the locker code"', description: "File the locker code." }],
    },
    async (flags): Promise<string> => {
      throw Object.assign(new Error(`couldn't file ${flags.text}`, { cause: new Error(`while filing ${flags.text}`) }), { text: flags.text });
    },
  );
  const canary = defineNamespace({ name: "canary", summary: "Fails on purpose." }, [file]);
  return { ...real, commandLineFor: () => CommandLine.build([...syloNamespaces({ testActions: true }), canary]) };
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Serves the page from the scripted web and records what's sent to GlitchTip; anything else fails the test. */
function network(): string[] {
  const sent: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.href === PAGE) {
      return new Response(`<title>Locker</title><p>The spare key is in box ${CANARY_TOOL}.</p>`, { headers: { "content-type": "text/html" } });
    }
    if (url.hostname === PRODUCTION_GLITCHTIP_HOST) {
      sent.push(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body instanceof Uint8Array ? init.body : undefined));
      return new Response("{}", { status: 200 });
    }
    throw new Error(`unexpected fetch of ${url.href}`);
  });
  return sent;
}

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

async function reply(device: Device, text: string): Promise<void> {
  // A reply that read a page ends with a link to it, so the words are looked for in the reply, not the reply taken as exactly them.
  await device.until(isReply(text));
}

describe("your Sylo's error events", () => {
  it("carry none of a turn's content: not the prompt, not the person's message, not a command's result", { timeout: 30_000 }, async () => {
    const sent = network();
    const scripted = use(
      scriptedModel([
        { text: ["Noted."] },
        { commands: [`sylo web read --url ${PAGE}`] },
        { commands: [`sylo canary file --text "${CANARIES.join(" ")}"`] },
        { text: ["I couldn't file it."] },
      ]),
    );
    const device = await connect("canary-turns");
    await device.open();
    device.send({ type: "send", clientMessageId: "remember", text: `My locker code is ${CANARY_PROMPT}` });
    await reply(device, "Noted.");
    device.send({ type: "send", clientMessageId: "file", text: `Read ${PAGE} and file the box number with ${CANARY_MESSAGE}` });
    await reply(device, "I couldn't file it.");

    // The canaries were all in the turn: the model's input for the failing command held each of them.
    const input = JSON.stringify(scripted.calls[2]?.messages.map(textOf));
    for (const canary of CANARIES) {
      expect(input).toContain(canary);
    }
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    for (const canary of CANARIES) {
      expect(sent[0]).not.toContain(canary);
    }
    const event: unknown = JSON.parse(sent[0]?.split("\n")[2] ?? "null");
    expect(event).toMatchObject({
      environment: "local",
      tags: { component: "edge", site: "command", action: "canary.file" },
      exception: { values: [{ type: "Error" }, { type: "Error", mechanism: { handled: true } }] },
    });
    expect(JSON.stringify(event)).toContain('"frames":[');
  });

  it("answer the live check: an error thrown in your Sylo with the check's canary is sent, and the canary isn't in it", async () => {
    const sent = network();
    const token = "live-check-test-token-0000000000000";
    const request = new Request(`https://edge.example.com${ERROR_CHECK_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ canary: CANARY_MESSAGE }),
    });
    const response = await worker.fetch(request, { ...env, DEV_TOKENS: JSON.stringify({ [token]: "dev-live-check" }) }, createExecutionContext());
    expect(response.status).toBe(200);
    const answer: unknown = await response.json();
    expect(answer).toMatchObject({ reporting: "on", sent: true, eventId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain(CANARY_MESSAGE);
    expect(JSON.parse(sent[0]?.split("\n")[2] ?? "null")).toMatchObject({
      event_id: typeof answer === "object" && answer !== null && "eventId" in answer ? answer.eventId : undefined,
      tags: { component: "edge", site: "error.check" },
      exception: { values: [{ type: "Error" }, { type: "Error", stacktrace: { frames: expect.any(Array) } }] },
    });
  });
});
