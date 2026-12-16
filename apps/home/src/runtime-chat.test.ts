// Your Sylo at home, end to end in the workerd a home ships, its bundle built from this commit: the runtime opens its tunnel with the keeper's
// ticket and proof, a phone opens a channel through the relay and chats, the turn's model call goes through the gateway by role with nothing
// the gateway chooses itself, the keys go once the phone has left and the idle tail has passed, and a stop from the phone cancels the call in
// flight. The relay, the keeper and the model are the test's.

import { rmSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Home, modelStream, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

describe("your Sylo at home, through its tunnel", () => {
  const root = testRoot();
  let built: ReturnType<typeof buildOnce>;
  let home: Home;

  beforeAll(async () => {
    built = buildOnce(root);
    home = await startHome(root, built);
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("says hello with the keeper's ticket and a proof for this tunnel, the edge's time taken first", async () => {
    const { relay, keeper, world } = home;
    expect(relay.opened).toEqual([`/home/${world.accountText}`]);
    const hello = await relay.next("home_hello");
    expect(hello).toMatchObject({ minor: 29, state: "ready", storage: expect.any(Number), runtime: expect.stringMatching(/^[0-9a-z.-]+$/) });
    const order = keeper.paths().filter((path) => ["/ticket", "/clock", "/tunnel-proof"].includes(path));
    expect(order.slice(0, 3)).toEqual(["/clock", "/ticket", "/tunnel-proof"]);
    // Every pong's time goes to the keeper too (the home spec, rule 42).
    relay.send({ type: "pong", at: Date.now() });
    await until(() => keeper.paths().filter((path) => path === "/clock").length >= 2, 5000, "the pong's clock");
  });

  it("opens a phone's channel, answers its hello with the ticket's activation, and chats through the gateway", async () => {
    const { relay, world } = home;
    const phone = await Phone.open(world, relay);
    const activationKey = await phone.connect();
    const ticketed = world.chain.verifyHomeTicket({ ticket: relay.ticket ?? new Uint8Array(), now: Date.now(), last: null });
    expect(ticketed.ok && Buffer.from(ticketed.activation).toString("base64url")).toBe(activationKey);
    phone.say({ type: "send", clientMessageId: "m-1", text: "Hi from my phone" });
    expect(await phone.next("ack")).toMatchObject({ clientMessageId: "m-1" });
    await until(() => relay.gateway.some((call) => call.request.role === "turn"), 20_000, "the turn's model call");
    const turn = relay.gateway.find((each) => each.request.role === "turn");
    expect(turn?.request).toMatchObject({ role: "turn", category: "chat", authority: { channel: phone.number }, params: {} });
    const body = JSON.parse(new TextDecoder().decode(turn?.body)) as Record<string, unknown>;
    // The runtime names what it wants and nothing the gateway sets itself (the home spec, rule 27).
    expect(
      Object.keys(body).every((name) =>
        ["messages", "tools", "tool_choice", "max_tokens", "temperature", "stop", "response_format", "reasoning"].includes(name),
      ),
    ).toBe(true);
    expect(JSON.stringify(body)).toContain("Hi from my phone");
    await until(() => phone.inner.some((frame) => frame.type === "message" && JSON.stringify(frame).includes("Hello from home")), 20_000, "the reply");
    phone.close();
  }, 60_000);

  it("drops the keys once the phone has left and the idle tail has passed", async () => {
    const { relay, world } = home;
    const phone = await Phone.open(world, relay);
    await phone.connect();
    await until(() => home.logs().filter((line) => line.event === "session.opened" && line.kind === "session").length > 0, 10_000, "the session");
    phone.close();
    await until(() => home.logs().some((line) => line.event === "keys.dropped" && line.reason === "idle"), 20_000, "the idle tail");
  }, 40_000);

  it("stops a turn the phone stops: the gateway's call in flight is cancelled", async () => {
    const { relay, world } = home;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    relay.answer = (request) =>
      request.role === "turn" ? { status: 200, body: modelStream("too late"), hold: held } : { status: 200, body: modelStream("ok") };
    const phone = await Phone.open(world, relay);
    await phone.connect();
    const turns = relay.gateway.filter((call) => call.request.role === "turn").length;
    phone.say({ type: "send", clientMessageId: "m-2", text: "Write me something long" });
    await until(() => relay.gateway.filter((call) => call.request.role === "turn").length > turns, 20_000, "the turn's call");
    const inFlight = relay.gateway.filter((call) => call.request.role === "turn").at(-1)?.request.id;
    phone.say({ type: "stop" });
    await until(() => relay.of("gateway_cancel").some((cancel) => cancel.id === inFlight), 10_000, "the held call's cancel");
    release();
    phone.close();
  }, 60_000);

  it("holds what is written while the agent says the drive is low, and writes it as soon as the agent says there's room (the home spec, rule 36)", async () => {
    const { relay, world, keeper, workerd } = home;
    const disk = (space: string) =>
      fetch(`http://127.0.0.1:${workerd.port}/notice`, {
        method: "POST",
        headers: { "Sylo-Agent": encodeBase64url(keeper.agent) },
        body: JSON.stringify({ account: world.accountText, notice: "disk", space }),
      });
    expect((await disk("full")).status).toBe(400);
    expect((await disk("low")).status).toBe(200);
    relay.answer = () => ({ status: 200, body: modelStream("Noted.") });
    const phone = await Phone.open(world, relay);
    await phone.connect();
    phone.say({ type: "send", clientMessageId: "m-low", text: "Sent while the drive is full" });
    // The thread never blocks: the message is taken and acknowledged, and waits in the outbox.
    expect(await phone.next("ack")).toMatchObject({ clientMessageId: "m-low" });
    await until(() => home.logs().some((line) => line.event === "outbox.held" && line.code === "disk_full"), 20_000, "the outbox held");
    const sent = home.logs().filter((line) => line.event === "outbox.sent").length;
    expect((await disk("room")).status).toBe(200);
    await until(() => home.logs().filter((line) => line.event === "outbox.sent").length > sent, 10_000, "the outbox written");
    phone.close();
  }, 60_000);
});
