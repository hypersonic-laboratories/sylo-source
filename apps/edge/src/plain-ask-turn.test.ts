// A plain ask is answered, never filed (lab, end to end in workerd with the real loop): a question or a "give me" that holds the nouns "list" or "task" writes no to-do and is answered
// by the turn's own model, whether the intake call planned a plain answer or wrongly carried a to-do act; a to-do really asked for is still written once. The object is `ModesSylo`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const ANSWER = "Here are the hotels again: A, B and C.";

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

async function setUp(): Promise<{ readonly device: Device; readonly name: string }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, 4)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { device, name: person.name };
}

/** The intake call's plan: one answer item for the message, with the act a call might wrongly add. */
const planning = (scripted: ScriptedModel, words: string, act?: { readonly todo: string }): StreamFn => {
  const plan = { ack: "", items: [{ words, route: "answer", wants: "know", looks: false, ...(act === undefined ? {} : { act }) }] };
  const intake = scriptedModel([], { text: [JSON.stringify(plan)] }, { answersIntake: true });
  return (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
};

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const repliesOf = (device: Device): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
const todoCards = async (name: string): Promise<number> =>
  (await runInDurableObject(modes.SYLO.get(modes.SYLO.idFromName(name)) as DurableObjectStub<Sylo>, (instance) => instance.receiptFramesAt(CAPS_MINOR))).filter(
    (card) => card.kind === "todo",
  ).length;

async function send(device: Device, text: string, replies: number): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(repliesOf(device).length).toBeGreaterThanOrEqual(replies), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
}

describe("a plain ask is answered, never filed (lab)", () => {
  const asks = ["Give me the list of those hotel options again", "Why did the first task stop?"];
  for (const text of asks) {
    it(`answers "${text}" with no to-do`, { timeout: 60_000 }, async () => {
      const { device, name } = await setUp();
      const scripted = scriptedModel([{ text: [ANSWER] }]);
      model.streamFn = planning(scripted, text);
      await send(device, text, 1);
      expect(scripted.calls.length, "the turn's model answered").toBeGreaterThanOrEqual(1);
      expect(await todoCards(name)).toBe(0);
      for (const reply of repliesOf(device)) {
        expect(reply).not.toMatch(/^Added to/u);
      }
      expect(repliesOf(device).join("\n")).toContain("hotels again");
    });
  }

  it("adds exactly one to-do when the turn model's own command adds it, with no wording gate", { timeout: 60_000 }, async () => {
    const { device, name } = await setUp();
    const scripted = scriptedModel([{ commands: ["sylo todo add --title 'Buy oat milk'"] }, { text: ["Added."] }]);
    model.streamFn = planning(scripted, "oat milk please");
    await send(device, "oat milk please", 1);
    expect(await todoCards(name)).toBe(1);
  });

  it('adds exactly one to-do when the model\'s own plan adds it, for "Add buy oat milk to my list"', { timeout: 60_000 }, async () => {
    const { device, name } = await setUp();
    const scripted = scriptedModel([{ text: ["Added."] }]);
    model.streamFn = planning(scripted, "Add buy oat milk to my list", { todo: "buy oat milk" });
    await send(device, "Add buy oat milk to my list", 1);
    expect(await todoCards(name)).toBe(1);
  });
});
