// Uncensored mode end to end in an account's Sylo in workerd (rules 1135 to 1142): the click-through's two taps and a side chat fixed to it, then a turn in that chat
// goes to the Uncensored provider alone (its address, its key, no OpenRouter fields) and a turn in the main chat never does; the words of a refused chat wait and go nowhere.
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { UNCENSORED_TERMS_SINCE, type UncensoredFrame } from "@sylo/protocol/client/uncensored";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UNCENSORED_BASE_URL, UNCENSORED_MODEL } from "./model/uncensored.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const KEY = "openuncensored-key-for-the-test";

interface Posted {
  readonly url: string;
  readonly authorization: string | null;
  readonly body: Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
  (globalThis as { uncensoredEnv?: Record<string, string> | undefined }).uncensoredEnv = undefined;
});

/** Every request to a model provider, kept; the Uncensored provider answers `say`, the backend is the test's own, and anything else fails the test. */
function serve(backend: TestBackend, say: (posted: Posted) => string): Posted[] {
  const posted: Posted[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(request);
    }
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const one: Posted = { url: request.url, authorization: request.headers.get("authorization"), body };
    posted.push(one);
    const chunk = (delta: unknown, reason: string | null, usage?: unknown): string =>
      `data: ${JSON.stringify({ id: "gen-1", model: UNCENSORED_MODEL, choices: [{ index: 0, delta, finish_reason: reason }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
    const spent = { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } };
    return Promise.resolve(
      new Response(`${chunk({ role: "assistant", content: say(one) }, null)}${chunk({}, "stop", spent)}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      }),
    );
  });
  return posted;
}

async function open(say: (posted: Posted) => string): Promise<{ device: Device; posted: Posted[] }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const posted = serve(backend, say);
  (globalThis as { uncensoredEnv?: Record<string, string> }).uncensoredEnv = {
    UNCENSORED_MODEL_ID: UNCENSORED_MODEL,
    UNCENSORED_API_KEY: KEY,
    UNCENSORED_DEV_ACCOUNTS: encodeBase64url(person.account),
    OPENROUTER_API_KEY: "turn-model-key-for-the-test",
  };
  const device = await connect(person.name, modes);
  const frames = await device.open(0, CAPS_MINOR, "test/1.0", ["uncensored"]);
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as ClientFrame);
  await device.drain();
  return { device, posted };
}

const uncensoredAfter = (device: Device, ref: string): Promise<UncensoredFrame> =>
  device.until((frame: ServerFrame) => frame.type === "uncensored" && frame.ref === ref).then((arrival) => arrival.frame as UncensoredFrame);

describe("Uncensored mode on the wire", () => {
  it("offers itself to a listed dev account, takes the click-through and the switch, fixes a side chat, and answers it from the Uncensored provider alone", async () => {
    const { device, posted } = await open(() => "Said by the Uncensored model.");
    device.send({ type: "uncensored_get" });
    const first = await device
      .until((frame) => frame.type === "uncensored")
      .catch((error: unknown) => {
        throw new Error(`${String(error)} ${JSON.stringify(device.arrivals.filter((a) => a.frame.type === "error").map((a) => a.frame))}`);
      });
    expect(first.frame).toMatchObject({ type: "uncensored", offered: true, on: false, unconfirmed: true });

    device.send({ type: "uncensored_chat", opId: "o1", thread: "side-u" });
    expect(await uncensoredAfter(device, "o1")).toMatchObject({ refused: "not_accepted" });
    device.send({ type: "uncensored_accept", opId: "o2", termsVersion: UNCENSORED_TERMS_SINCE });
    expect(await uncensoredAfter(device, "o2")).toMatchObject({ accepted: { termsVersion: UNCENSORED_TERMS_SINCE }, current: true });
    device.send({ type: "uncensored_chat", opId: "o3", thread: "side-u" });
    expect(await uncensoredAfter(device, "o3")).toMatchObject({ refused: "off" });
    device.send({ type: "uncensored_set", opId: "o4", on: true });
    expect(await uncensoredAfter(device, "o4")).toMatchObject({ on: true });
    device.send({ type: "uncensored_chat", opId: "o5", thread: "side-u" });
    expect(await uncensoredAfter(device, "o5")).toMatchObject({ chats: ["side-u"] });

    device.send({ type: "send", clientMessageId: "m-1", text: "hello there", thread: "side-u" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Said by the Uncensored model."), 15_000);
    const calls = posted.filter((one) => one.url.startsWith(UNCENSORED_BASE_URL));
    expect(calls.length).toBeGreaterThan(0);
    // Every model call of the chat went to the Uncensored provider with its own key, and none to another provider.
    // The chat's own turn is the one that offers tools: it went to the Uncensored provider alone. The judges and the intake plan are Sylo's own background calls.
    const tooled = posted.filter((one) => Array.isArray(one.body.tools) && one.body.tools.length > 0);
    expect(tooled.length).toBeGreaterThan(0);
    expect(tooled.every((one) => one.url.startsWith(UNCENSORED_BASE_URL))).toBe(true);
    // The rest of what the person's words reached is Sylo's own background work, as the spec allows (naming the chat, the quick-reply buttons), never a turn.
    const others = posted.filter((one) => !one.url.startsWith(UNCENSORED_BASE_URL) && JSON.stringify(one.body).includes("hello there"));
    expect(others.map((one) => (JSON.stringify(one.body).match(/You (name a chat|choose the quick-reply buttons)/u) ?? ["other"])[0]).sort()).toEqual([
      "You choose the quick-reply buttons",
      "You name a chat",
    ]);
    expect(calls.every((one) => one.authorization === `Bearer ${KEY}`)).toBe(true);
    expect(calls[0]?.body.model).toBe(UNCENSORED_MODEL);
    expect(JSON.stringify(calls[0]?.body)).not.toMatch(/data_collection|"zdr"|"provider"/u);
    // The chat holds no task command: the model is not told of one.
    expect(JSON.stringify(calls[0]?.body)).not.toMatch(/sylo task start/u);
  }, 30_000);

  it("a main chat message never reaches the Uncensored provider, with the same account and switch", async () => {
    const { device, posted } = await open(() => "Said by the turn model.");
    device.send({ type: "uncensored_accept", opId: "o1", termsVersion: UNCENSORED_TERMS_SINCE });
    await uncensoredAfter(device, "o1");
    device.send({ type: "uncensored_set", opId: "o2", on: true });
    await uncensoredAfter(device, "o2");
    device.send({ type: "send", clientMessageId: "m-1", text: "hello there" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 15_000);
    expect(posted.some((one) => one.url.startsWith(UNCENSORED_BASE_URL))).toBe(false);
  }, 30_000);

  it("a side chat the boundary refuses ends its turn and never holds the main chat's front", async () => {
    const { device, posted } = await open(() => "Said by the turn model.");
    device.send({ type: "uncensored_accept", opId: "o1", termsVersion: UNCENSORED_TERMS_SINCE });
    await uncensoredAfter(device, "o1");
    device.send({ type: "uncensored_set", opId: "o2", on: true });
    await uncensoredAfter(device, "o2");
    device.send({ type: "uncensored_chat", opId: "o3", thread: "side-u" });
    await uncensoredAfter(device, "o3");
    device.send({ type: "uncensored_set", opId: "o4", on: false });
    await uncensoredAfter(device, "o4");
    device.send({ type: "send", clientMessageId: "m-1", text: "hello there", thread: "side-u" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.thread === "side-u", 15_000);
    device.send({ type: "send", clientMessageId: "m-2", text: "and now the main chat" });
    await device.until(
      (frame) => frame.type === "message" && frame.from === "sylo" && frame.thread === undefined && frame.text.includes("Said by the turn model."),
      15_000,
    );
    expect(posted.some((one) => one.url.startsWith(UNCENSORED_BASE_URL))).toBe(false);
  }, 40_000);

  it("a connection that does not speak the capability is never told the mode exists", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend, () => "x");
    const device = await connect(person.name, modes);
    const frames = await device.open(0, CAPS_MINOR);
    expect(frames.some((frame) => frame.type === "uncensored")).toBe(false);
  });
});
