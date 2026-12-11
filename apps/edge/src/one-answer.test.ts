// One typed message sent twice with one id, on an old and a new socket (an ask a network drop held and then delivered, and the client's replay on the new connection), is
// stored once and answered by one turn: the reconnect path is not where an ask gets two answers. End to end in workerd with a scripted model, for a Sylo with no keys held
// (a sealed one, as an account's is) and for one with them. The two answers a person saw in the main chat after a drop came from the first line and the turn both answering a quick
// question, which no reconnect is needed for; the first line now only names work (packages/loop/src/intake.ts), so a question has one writer, the turn.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const ASK = "What is 13 times 17?";
const REPLY = "13 times 17 is 221.";

afterEach(() => {
  model.streamFn = undefined;
  vi.restoreAllMocks();
});

/** How many messages of the person's the object holds, and the words of your Sylo's. */
async function said(name: string): Promise<{ readonly people: number; readonly sylo: string[] }> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const rows = await new PlainStore(state.storage, "local").transcript.latest(0, 50);
    return { people: rows.filter((row) => row.from === "person").length, sylo: rows.flatMap((row) => (row.from === "sylo" ? [row.text] : [])) };
  });
}

/** The words of an account's sealed Sylo, read with its keys: the object answers a `sync` from the beginning with everything it holds. */
async function heard(device: Device): Promise<{ readonly person: string[]; readonly sylo: string[] }> {
  const frames = (await device.drain()).concat(device.arrivals.map((arrival) => arrival.frame));
  const messages = new Map<number, { readonly from: string; readonly text: string }>();
  for (const frame of frames) {
    if (frame.type === "message") {
      messages.set(frame.seq, { from: frame.from, text: frame.text });
    }
  }
  const all = [...messages.values()];
  return {
    person: all.filter((each) => each.from === "person").map((each) => each.text),
    sylo: all.filter((each) => each.from === "sylo").map((each) => each.text),
  };
}

describe.each([{ place: "the main chat" }, { place: "a side chat", thread: "side-1" }])("an ask sent twice with one id, in $place", ({ thread }) => {
  const where = thread === undefined ? {} : { thread };

  it("is stored once and answered by one turn when the repeat comes after the reply", { timeout: 30_000 }, async () => {
    const scripted = scriptedModel([{ text: [REPLY] }, { text: ["221."] }]);
    model.streamFn = scripted.streamFn;
    const name = `one answer late ${thread ?? "main"}`;
    const old = await connect(name);
    await old.open();
    old.send({ type: "send", clientMessageId: "ask-1", text: ASK, ...where });
    // The old socket is given up before it reads the ack.
    old.close();
    const next = await connect(name);
    await next.open();
    await next.until((frame) => frame.type === "message" && frame.from === "sylo", 10_000);
    next.send({ type: "send", clientMessageId: "ask-1", text: ASK, ...where });
    expect((await next.until((frame) => frame.type === "ack")).frame).toMatchObject({ type: "ack", clientMessageId: "ask-1" });
    await next.drain();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await said(name)).toEqual({ people: 1, sylo: [REPLY] });
    expect(scripted.calls).toHaveLength(1);
  });

  it("is stored once and answered by one turn when the repeat comes while the turn is writing", { timeout: 30_000 }, async () => {
    const holding = Promise.withResolvers<void>();
    const scripted = scriptedModel([{ text: [REPLY], hold: holding.promise }, { text: ["221."] }]);
    model.streamFn = scripted.streamFn;
    const name = `one answer mid ${thread ?? "main"}`;
    const old = await connect(name);
    await old.open();
    old.send({ type: "send", clientMessageId: "ask-1", text: ASK, ...where });
    await old.until((frame) => frame.type === "ack");
    old.close();
    const next = await connect(name);
    await next.open();
    next.send({ type: "send", clientMessageId: "ask-1", text: ASK, ...where });
    await next.until((frame) => frame.type === "ack");
    holding.resolve();
    await next.until((frame) => frame.type === "message" && frame.from === "sylo", 10_000);
    await next.drain();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await said(name)).toEqual({ people: 1, sylo: [REPLY] });
    expect(scripted.calls).toHaveLength(1);
  });
});

describe("an ask sent twice with one id to a sealed Sylo", () => {
  function serve(backend: TestBackend): void {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
  }

  /** A device that has said hello and, when `keys`, given the Sylo its session. */
  async function open(person: TestPerson, keys: boolean): Promise<Device> {
    const device = await connect(person.name);
    const first = await device.open();
    if (keys) {
      await give(person, device, first);
    }
    return device;
  }

  async function give(person: TestPerson, device: Device, first: readonly { readonly type: string }[]): Promise<void> {
    const welcome = first.find((frame) => frame.type === "welcome" || frame.type === "rekey") as { readonly activationKey?: string } | undefined;
    if (welcome?.activationKey === undefined) {
      throw new Error("the Sylo sent no activation key");
    }
    const { type, intent, sealedKeys } = person.session(welcome.activationKey);
    device.send({ type, intent, sealedKeys });
    await device.drain();
  }

  it("answers once whether the old socket's ask came with the keys held or before them", { timeout: 60_000 }, async () => {
    for (const keysOnOld of [true, false]) {
      const person = new TestPerson();
      serve(new TestBackend(person));
      const scripted = scriptedModel([{ text: [REPLY] }, { text: ["221."] }]);
      model.streamFn = scripted.streamFn;
      const old = await open(person, keysOnOld);
      old.send({ type: "send", clientMessageId: "ask-1", text: ASK });
      await old.until((frame) => frame.type === "ack");
      old.close();
      // The new connection sends the ask again before it has given the Sylo its keys, as a client replays on opening.
      const next = await connect(person.name);
      const first = await next.open();
      next.send({ type: "send", clientMessageId: "ask-1", text: ASK });
      await next.until((frame) => frame.type === "ack");
      if (!keysOnOld) {
        await give(person, next, first);
      }
      await next.until((frame) => frame.type === "message" && frame.from === "sylo", 15_000);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await heard(next)).toEqual({ person: [ASK], sylo: [REPLY] });
      expect(scripted.calls).toHaveLength(1);
      vi.restoreAllMocks();
    }
  });
});
