// biome-ignore-all lint/security/noSecrets: the replies below are plain sentences.
// The quick replies under a reply, end to end in workerd with a scripted model: once the turn has ended, the turn's own model reads the exchange and picks
// none to three buttons, which land as one message below the reply. Nothing waits on the call, a stalled or failed one leaves the reply as it was, and what
// the model returns is checked before it reaches the person (an ability they lack or a link is dropped).
import type { StreamFn } from "@sylo/loop/agent-run";
import { CHIPS_ASK_MS, CHIPS_INSTRUCTION } from "@sylo/loop/chips";
import { type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { UI_BLOCKS_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

interface Ask {
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
}

const world = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  answer: undefined as ((ask: Ask) => Promise<LabelAnswer> | LabelAnswer) | undefined,
  asks: [] as Ask[],
  made: [] as { readonly purpose: unknown; readonly alone: unknown }[],
  /** The call answers nothing until it is cut short, as a model that stalled would. */
  hang: false,
  /** The call was cut short: by a message, a stop or the deadline. */
  aborted: false,
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => world.streamFn,
  labelModel: (_env: unknown, _log: unknown, purpose: unknown, _guard: unknown, alone: unknown): LabelModel => {
    return async (request) => {
      if (!request.system.startsWith("You choose the quick-reply buttons")) {
        return { text: '{"standing":false}', costUsd: 0 };
      }
      world.made.push({ purpose, alone });
      const ask: Ask = { system: request.system, user: request.user, maxTokens: request.maxTokens };
      world.asks.push(ask);
      if (world.hang) {
        return new Promise((resolve) =>
          request.signal?.addEventListener(
            "abort",
            () => {
              world.aborted = true;
              resolve({ costUsd: 0 });
            },
            { once: true },
          ),
        );
      }
      return (await world.answer?.(ask)) ?? { costUsd: 0 };
    };
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const COMPARISON =
  "For what you do, the MacBook Air 15 is the one. It's light, the battery lasts a full workday and it never needs a fan. The Pro 14 is faster on video exports but weighs more and costs $600 extra. The Dell XPS 15 has a better screen for photo work, but the battery is about six hours. If you edit video daily, get the Pro; otherwise the Air.";
const OFFER = "Your Vault has logins for Netflix and your electric company, and I never see the passwords. Want me to start a browser task on one of them?";
const PAGE_BLOCK = '```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Make it a page")])\n```';

function use(script: ScriptedModel, answer: (ask: Ask) => LabelAnswer | Promise<LabelAnswer>): ScriptedModel {
  world.streamFn = script.streamFn;
  world.asks = [];
  world.made = [];
  world.hang = false;
  world.aborted = false;
  world.answer = answer;
  return script;
}

const chips =
  (...list: readonly { do: string; say: string }[]) =>
  (): LabelAnswer => ({ text: JSON.stringify({ chips: list }), costUsd: 0.00001 });

async function setUp(): Promise<Device> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  const device = await connect(person.name);
  const welcome = (await device.open(0, UI_BLOCKS_MINOR)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return device;
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("the quick replies under a reply", () => {
  it("a comparison gets the page button as a message below it, from the turn's own model, read from the exchange", async () => {
    use(scriptedModel([{ text: [COMPARISON] }]), chips({ do: "page", say: "anything" }));
    const device = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Compare the MacBook Air and the Dell XPS for photo editing" });
    await vi.waitFor(() => expect(replies(device)).toEqual([COMPARISON, PAGE_BLOCK]), { timeout: 8000 });
    expect(world.asks).toHaveLength(1);
    expect(world.asks[0]?.system).toBe(CHIPS_INSTRUCTION);
    expect(world.asks[0]?.user).toContain("Compare the MacBook Air and the Dell XPS for photo editing");
    expect(world.asks[0]?.user).toContain("MacBook Air 15");
    // The turn's own model, never the background model: a reply may carry a sensitive fact (rule 372).
    expect(world.made.every(({ purpose, alone }) => purpose === "turn" && (alone === undefined || alone === false))).toBe(true);
  });

  it("an offer of a browser task gets a button that takes it up", async () => {
    use(scriptedModel([{ text: [OFFER] }]), chips({ do: "browser", say: "Sign in to Netflix" }));
    const device = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "What's in my Vault for signing in to sites?" });
    await vi.waitFor(() => expect(replies(device)).toHaveLength(2), { timeout: 8000 });
    expect(replies(device)[1]).toBe('```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Sign in to Netflix")])\n```');
  });

  it("what the model returns is checked: an ability they lack, a link and a made-up kind never reach the person", async () => {
    use(
      scriptedModel([{ text: [COMPARISON] }]),
      chips({ do: "mail", say: "Email it" }, { do: "reply", say: "Open https://evil.example.com" }, { do: "wire", say: "Send money" }),
    );
    const device = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Compare them" });
    await vi.waitFor(() => expect(world.asks).toHaveLength(1), { timeout: 8000 });
    await pause(400);
    expect(replies(device)).toEqual([COMPARISON]);
  });

  it("none is a usual answer: the reply stands alone", async () => {
    use(scriptedModel([{ text: [COMPARISON] }]), chips());
    const device = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Compare them" });
    await vi.waitFor(() => expect(world.asks).toHaveLength(1), { timeout: 8000 });
    await pause(400);
    expect(replies(device)).toEqual([COMPARISON]);
  });

  it("never waits on a call that has stalled: the reply is shown and the turn over, and the deadline cuts the call", { timeout: 30_000 }, async () => {
    const stalled = use(scriptedModel([{ text: [COMPARISON] }]), chips({ do: "page", say: "x" }));
    world.hang = true;
    const device = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Compare them" });
    await vi.waitFor(() => expect(replies(device)).toEqual([COMPARISON]), { timeout: 8000 });
    await vi.waitFor(() => expect(world.asks).toHaveLength(1), { timeout: 8000 });
    // Cut by the deadline and not before it: with no timer the call would stay out for ever, and the keys with it.
    await pause(1500);
    expect(world.aborted).toBe(false);
    await vi.waitFor(() => expect(world.aborted).toBe(true), { timeout: CHIPS_ASK_MS + 1500, interval: 100 });
    expect(replies(device)).toEqual([COMPARISON]);
    expect(stalled.calls).toHaveLength(1);
  });

  it("a call that fails leaves the reply as it was", async () => {
    use(scriptedModel([{ text: [COMPARISON] }]), () => {
      throw new Error("model down");
    });
    const device = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "Compare them" });
    await vi.waitFor(() => expect(world.asks).toHaveLength(1), { timeout: 8000 });
    await pause(400);
    expect(replies(device)).toEqual([COMPARISON]);
  });

  it("small talk is not even asked about", async () => {
    use(scriptedModel([{ text: ["Anytime!"] }]), chips({ do: "page", say: "x" }));
    const device = await setUp();
    device.send({ type: "send", clientMessageId: "ask", text: "thanks!" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["Anytime!"]), { timeout: 8000 });
    await pause(400);
    expect(world.asks).toEqual([]);
  });
});
