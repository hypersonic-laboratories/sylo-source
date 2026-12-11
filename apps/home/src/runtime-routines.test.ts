// A routine at home across its computer's sleep, end to end in the workerd a home ships: the phone signs the routine on its card, the computer goes to sleep
// while the occurrence is due, and the runtime asks its keeper for no release until it wakes; then it serves the occurrence at once, once, its turn paid
// under the keeper's receipt. A release the keeper answers after the computer went back to sleep is let go of unopened and asked for again on the wake.
//
// The real clock runs here, and a schedule names whole minutes, so each occurrence is the first whole minute at least half a minute ahead: it is served
// from its minute and not before, so each test waits for the minute to come, asleep or awake. Windows of hours, and an occurrence past its end, are in
// apps/edge's `slept-through.test.ts`, on the desk's own clock.

import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Frame, type GatewayAnswer, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

const MINUTE = 60_000;
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const USAGE = { prompt_tokens: 12, completion_tokens: 1, cost: 0.001 };
/** What each routine's run is told to do, and what the model answers it. */
const REPLIES: Readonly<Record<string, string>> = { "Say the weather.": "Sunny all day.", "Say the tides.": "High tide at noon." };

function events(list: readonly unknown[]): Uint8Array {
  return ENCODER.encode(`${list.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
}

function textStream(text: string): Uint8Array {
  return events([
    { choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: USAGE },
  ]);
}

function commandStream(command: string): Uint8Array {
  const call = { index: 0, id: "call-1", type: "function", function: { name: "sylo", arguments: JSON.stringify({ command }) } };
  return events([
    { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: USAGE },
  ]);
}

/** The first whole minute at least `ahead` from now, and its time of day on the clock of UTC. */
function minuteAhead(ahead: number): { readonly at: number; readonly clock: string } {
  const at = Math.ceil((Date.now() + ahead) / MINUTE) * MINUTE;
  return { at, clock: new Date(at).toISOString().slice(11, 16) };
}

function later(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("a routine at home while its computer sleeps", () => {
  const root = testRoot();
  let home: Home;
  /** The line the chat's model runs next, for the person's ask, and how many asks were sent. */
  let command = "";
  let asks = 0;

  /** The model as the gateway's provider: a chat turn runs `command` and then says it's done, a routine's run answers its instructions. */
  const answer = (request: Frame, body: Uint8Array): GatewayAnswer => {
    if (request.role === "embedding") {
      return { status: 200, body: ENCODER.encode(JSON.stringify({ vectors: [] })) };
    }
    if (request.role !== "turn") {
      return { status: 200, body: textStream("ok") };
    }
    // Only a routine's run pays under a receipt (the home spec, rule 26).
    if ("receipt" in (request.authority as object)) {
      const text = DECODER.decode(body);
      return { status: 200, body: textStream(Object.entries(REPLIES).find(([words]) => text.includes(words))?.[1] ?? "Nothing.") };
    }
    const { messages } = JSON.parse(DECODER.decode(body)) as { messages: { role: string; content?: unknown }[] };
    const lastUser = messages.map((each) => each.role).lastIndexOf("user");
    const answered = messages.some((each, at) => at > lastUser && each.role === "tool");
    return { status: 200, body: answered ? textStream("Done.") : commandStream(command) };
  };

  /** The gateway's turns paid under a routine's receipt, which a routine's run alone makes (the home spec, rule 26). */
  const receiptTurns = () => home.relay.gateway.filter((call) => call.request.role === "turn" && "receipt" in (call.request.authority as object));
  const redeems = () => home.keeper.paths().filter((path) => path.startsWith("/release/v1/redeem/")).length;
  const released = () => home.logs().filter((line) => line.event === "routine.released").length;
  const ran = () => home.logs().filter((line) => line.event === "routine.ran" && line.ended === "done").length;

  /**
   * The person asks for a routine at `clock` and their phone signs it on its card, until your Sylo lists it as kept: the phone, whose channel stays open.
   */
  async function signed(clock: string, instructions: string): Promise<Phone> {
    const { relay, world } = home;
    const phone = await Phone.open(world, relay);
    await phone.connect();
    command = `sylo schedule create --title Daily --instructions '${instructions}' --at ${clock} --tz UTC --new`;
    asks += 1;
    phone.say({ type: "send", clientMessageId: `ask-${asks}`, text: "Set that up for me" });
    // Sylo's own routines offer their cards too: this one is the card of the time asked for.
    const at = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
    const card = () =>
      phone.inner.find(
        (frame) => frame.type === "card" && frame.kind === "routine" && frame.state === "open" && (frame.schedule as { at: number[] }).at[0] === at,
      );
    await until(() => card() !== undefined, 20_000, "the routine's card");
    const open = card() as Frame & { readonly cardId: string; readonly schedule: Record<string, unknown>; readonly scopes: string[] };
    phone.say({ type: "routine_intent", intent: world.routineIntent({ schedule: open.schedule as never, scopes: open.scopes }), cardId: open.cardId });
    const kept = () =>
      phone.inner
        .filter((frame) => frame.type === "routines")
        .flatMap((frame) => frame.routines as { readonly state: string; readonly schedule: { readonly at: readonly number[] } }[])
        .find((each) => each.state === "active" && each.schedule.at[0] === at);
    // A turn after this one, such as the one more a claim earns, sets up nothing more.
    command = "sylo time now";
    await until(() => kept() !== undefined, 10_000, "the routine kept");
    return phone;
  }

  async function sleep(): Promise<void> {
    const closes = home.relay.closed.length;
    expect((await home.notice("sleep")).status).toBe(200);
    await until(() => home.relay.closed.length > closes, 5000, "the tunnel's close");
  }

  async function wake(): Promise<void> {
    const opens = home.relay.of("home_hello").length;
    expect((await home.notice("wake")).status).toBe(200);
    await until(() => home.relay.of("home_hello").length > opens, 5000, "the tunnel open again");
  }

  beforeAll(async () => {
    home = await startHome(root, buildOnce(root));
    home.relay.answer = answer;
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("asks the keeper for nothing while the computer sleeps, then serves the occurrence as it wakes, at once and once, under its receipt", async () => {
    const { keeper, world } = home;
    const occurrence = minuteAhead(30_000);
    const phone = await signed(occurrence.clock, "Say the weather.");
    phone.close();
    await sleep();
    const asked = redeems();
    // The minute comes while the computer sleeps.
    await later(occurrence.at - Date.now() + 1500);
    expect(redeems(), "no release asked while the computer sleeps").toBe(asked);
    expect(released(), "no release opened while the computer sleeps").toBe(0);
    expect(receiptTurns()).toEqual([]);

    await wake();
    await until(() => receiptTurns().length > 0, 15_000, "the routine's turn");
    // Served as the computer woke, and not before the occurrence's minute.
    expect(Date.now()).toBeGreaterThanOrEqual(occurrence.at);
    expect(released()).toBe(1);
    const served = keeper.releases.flatMap((each) => ("receipt" in each ? [each.receipt] : []));
    expect(new Set(served).size).toBe(1);
    const receipt = world.crypto.decodeObject("home-receipt", Buffer.from(served[0] ?? "", "base64url"));
    expect(receipt.ok && receipt.object.due).toBe(occurrence.at);
    for (const turn of receiptTurns()) {
      expect((turn.request.authority as { readonly receipt: string }).receipt).toBe(served[0]);
    }
    expect(DECODER.decode(receiptTurns()[0]?.body)).toContain("Say the weather.");

    await until(() => ran() === 1, 15_000, "the run's end");
    // A second sleep and wake serve nothing more for it: the occurrence ran.
    const turns = receiptTurns().length;
    const after = redeems();
    await sleep();
    await wake();
    await later(2000);
    expect(redeems()).toBe(after);
    expect(receiptTurns().length).toBe(turns);
    const again = await Phone.open(world, home.relay);
    await again.connect();
    await until(() => again.inner.some((frame) => frame.type === "message" && frame.text === "Sunny all day."), 10_000, "the run's message");
    again.close();
  }, 150_000);

  it("lets go of a release the keeper answers once the computer went to sleep, unopened, and serves the occurrence when it wakes", async () => {
    const { keeper } = home;
    const occurrence = minuteAhead(30_000);
    let open: () => void = () => {};
    keeper.holdRedeem = new Promise<void>((resolve) => {
      open = resolve;
    });
    const before = { redeems: redeems(), released: released(), turns: receiptTurns().length, answers: keeper.releases.length };
    await signed(occurrence.clock, "Say the tides.");
    // The minute comes while the computer is still up, and its alarm redeems the occurrence; the keeper holds its answer.
    await until(() => redeems() > before.redeems, 100_000, "the release asked for");
    await sleep();
    keeper.holdRedeem = undefined;
    open();
    await until(() => keeper.releases.length > before.answers, 10_000, "the keeper's answer");
    await later(1500);
    expect(released(), "no release opened while the computer sleeps").toBe(before.released);
    expect(receiptTurns().length).toBe(before.turns);

    await wake();
    await until(() => receiptTurns().length > before.turns, 15_000, "the routine's turn");
    expect(Date.now()).toBeGreaterThanOrEqual(occurrence.at);
    expect(released()).toBe(before.released + 1);
    // Asked for again by the same activation, the keeper answered with the receipt it kept: one release for the occurrence (key release spec, rule 33).
    const answers = keeper.releases.slice(-2);
    expect(answers.map((each) => ("retry" in each ? each.retry : each.error))).toEqual([false, true]);
    const [first] = answers;
    const turn = receiptTurns().at(-1);
    expect(turn?.request.authority).toEqual(expect.objectContaining({ receipt: first !== undefined && "receipt" in first ? first.receipt : "" }));
    expect(DECODER.decode(turn?.body)).toContain("Say the tides.");
  }, 150_000);
});
