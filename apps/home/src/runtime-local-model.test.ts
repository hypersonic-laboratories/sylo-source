// A person's model on the computer their Sylo lives on, end to end in the workerd a home ships (client protocol rules 1070 to 1073, home spec rule 74): a phone
// chooses Ollama's model, the turn's call reaches the keeper's `/model` with the app's header and Ollama's own request, the room asked for in it, and the reply the
// stand-in app streams lands in the thread, with no call to the gateway. The keeper's refusals fall back to Sylo's model as any connection's trouble does.
// The relay, the keeper and the model app are the test's.

import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Frame, type Home, Phone, StandInModel, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

const CONTEXT = 32_768;

describe("your Sylo at home, thinking on a model of the person's own computer", () => {
  const root = testRoot();
  const app = new StandInModel();
  let built: ReturnType<typeof buildOnce>;
  let home: Home;

  beforeAll(async () => {
    built = buildOnce(root);
    home = await startHome(root, built);
    await app.listen();
  }, 60_000);

  afterAll(async () => {
    app.close();
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  /** A phone that has said hello, and the choice as the Sylo told it in the sync. */
  async function connected(): Promise<{ phone: Phone; settings: Frame }> {
    const phone = await Phone.open(home.world, home.relay);
    await phone.connect();
    const settings = await phone.next("model_settings");
    return { phone, settings };
  }

  const modelCalls = () => home.keeper.calls.filter((call) => call.method === "POST" && call.path === "/model");
  const turnsAtGateway = () => home.relay.gateway.filter((call) => call.request.role === "turn").length;

  it("offers a local model to a Sylo at home, and keeps the choice with the app and the room and no address", async () => {
    const { phone, settings } = await connected();
    expect(settings.offered).toContain("local");
    phone.say({
      type: "model_set",
      opId: "op-1",
      version: Number(settings.version),
      use: "key",
      provider: "local",
      model: "qwen3:30b",
      local: { app: "ollama", context: CONTEXT },
    });
    expect(await phone.next("model_result")).toMatchObject({ opId: "op-1", outcome: "done" });
    await until(() => phone.inner.some((frame) => frame.type === "model_settings" && frame.provider === "local"), 10_000, "the told choice");
    const told = phone.inner.filter((frame) => frame.type === "model_settings").at(-1);
    expect(told).toMatchObject({ use: "key", provider: "local", model: "qwen3:30b", local: { app: "ollama", context: CONTEXT } });
    expect(told).not.toHaveProperty("tail");
    // Ollama's port as a token of its own: a millisecond timestamp or a base64 key can hold those digits.
    expect(JSON.stringify(phone.inner)).not.toMatch(/127\.0\.0\.1|localhost|(?<![\w-])11434(?![\w-])/);
    // Choosing it asks no app and no provider: the first call proves it.
    expect(app.calls).toEqual([]);
    phone.close();
  }, 60_000);

  it("answers a turn through the keeper with Ollama's own request, and the reply lands in the thread", async () => {
    home.keeper.localModel = { app: "ollama", port: app.port };
    app.reply = "Your dentist is on Thursday";
    const { phone } = await connected();
    const turns = turnsAtGateway();
    phone.say({ type: "send", clientMessageId: "m-local-1", text: "When is my dentist?" });
    expect(await phone.next("ack")).toMatchObject({ clientMessageId: "m-local-1" });
    // The first words are planned by a call of their own (no tools) before the turn's; the turn's is the one that carries the tools.
    const isTurn = (body: Record<string, unknown>) => JSON.stringify(body).includes("When is my dentist?") && Array.isArray(body.tools);
    await until(() => app.calls.some((call) => isTurn(call.body)), 30_000, "the turn's call on the app");
    const forwarded = modelCalls().find((each) => each.body.includes("When is my dentist?") && each.body.includes('"tools"'));
    expect(forwarded?.headers["x-local-app"]).toBe("ollama");
    expect(forwarded?.headers["content-type"]).toContain("application/json");
    const sent = app.calls.find((each) => isTurn(each.body));
    expect(sent?.path).toBe("/api/chat");
    // Ollama's native request, not the OpenAI shape: the room asked for, tools as functions, and nothing of OpenRouter's.
    expect(sent?.body).toMatchObject({ model: "qwen3:30b", stream: true, options: { num_ctx: CONTEXT } });
    expect(sent?.body).not.toHaveProperty("provider");
    expect(sent?.body).not.toHaveProperty("max_tokens");
    expect(Array.isArray(sent?.body.tools)).toBe(true);
    expect(JSON.stringify(sent?.body.messages)).toContain("When is my dentist?");
    await until(
      () => phone.inner.some((frame) => frame.type === "message" && JSON.stringify(frame).includes("Your dentist is on Thursday")),
      30_000,
      "the reply",
    );
    // Sylo's own model was not asked for the turn: the person's words went to their own computer and nowhere else.
    expect(turnsAtGateway()).toBe(turns);
    phone.close();
  }, 90_000);

  it("falls back to Sylo's model when the computer has no model set, and says so in the chat", async () => {
    home.keeper.localModel = undefined;
    const { phone } = await connected();
    const turns = turnsAtGateway();
    const asked = modelCalls().length;
    phone.say({ type: "send", clientMessageId: "m-local-2", text: "And my meeting?" });
    await until(() => turnsAtGateway() > turns, 30_000, "Sylo's model taking over");
    expect(modelCalls().length).toBeGreaterThan(asked);
    await until(() => phone.inner.some((frame) => frame.type === "message" && JSON.stringify(frame).includes("Hello from home")), 30_000, "Sylo's reply");
    await until(() => phone.inner.some((frame) => JSON.stringify(frame).includes("Having trouble reaching your local model")), 10_000, "the chat line");
    const told = phone.inner.filter((frame) => frame.type === "model_settings").at(-1);
    expect(told?.problem).toMatchObject({ kind: "down", fellBack: true });
    phone.close();
  }, 90_000);

  it("falls back when the app is not running, and goes back to the model once it answers", async () => {
    const closed = new StandInModel();
    const port = await closed.listen();
    closed.close();
    home.keeper.localModel = { app: "ollama", port };
    const { phone } = await connected();
    const turns = turnsAtGateway();
    phone.say({ type: "send", clientMessageId: "m-local-3", text: "Is it raining?" });
    await until(() => turnsAtGateway() > turns, 30_000, "Sylo's model taking over");
    home.keeper.localModel = { app: "ollama", port: app.port };
    app.reply = "No rain today";
    const calls = app.calls.length;
    phone.say({ type: "send", clientMessageId: "m-local-4", text: "And tomorrow?" });
    await until(() => app.calls.length > calls, 30_000, "the app answering again");
    await until(() => phone.inner.some((frame) => frame.type === "message" && JSON.stringify(frame).includes("No rain today")), 30_000, "the reply");
    await until(() => phone.inner.some((frame) => JSON.stringify(frame).includes("Your local model is answering again.")), 10_000, "the quiet line");
    phone.close();
  }, 120_000);

  it("sends LM Studio the request as it is built, and reads its stream as it is", async () => {
    const { phone, settings } = await connected();
    phone.say({
      type: "model_set",
      opId: "op-2",
      version: Number(settings.version),
      use: "key",
      provider: "local",
      model: "gemma4:12b",
      local: { app: "lmstudio", context: 65_536 },
    });
    expect(await phone.next("model_result")).toMatchObject({ opId: "op-2", outcome: "done" });
    home.keeper.localModel = { app: "lmstudio", port: app.port };
    app.reply = "From LM Studio";
    const calls = app.calls.length;
    phone.say({ type: "send", clientMessageId: "m-local-5", text: "Which app is this?" });
    await until(() => app.calls.slice(calls).some((call) => JSON.stringify(call.body).includes("Which app is this?")), 30_000, "the turn's call on the app");
    const sent = app.calls.slice(calls).find((call) => JSON.stringify(call.body).includes("Which app is this?"));
    expect(sent?.path).toBe("/v1/chat/completions");
    expect(sent?.body).toMatchObject({ model: "gemma4:12b", stream: true });
    expect(sent?.body).not.toHaveProperty("options");
    await until(() => phone.inner.some((frame) => frame.type === "message" && JSON.stringify(frame).includes("From LM Studio")), 30_000, "the reply");
    phone.close();
  }, 90_000);

  it("is refused by the keeper when the computer's choice is another app, and the turn falls back", async () => {
    home.keeper.localModel = { app: "ollama", port: app.port };
    const { phone } = await connected();
    const turns = turnsAtGateway();
    const calls = app.calls.length;
    phone.say({ type: "send", clientMessageId: "m-local-6", text: "Still there?" });
    await until(() => turnsAtGateway() > turns, 30_000, "Sylo's model taking over");
    expect(app.calls.length).toBe(calls);
    phone.close();
  }, 90_000);
});
