// The card under a reply for a to-do a task saved (client protocol, rule 1011), end to end in workerd: a task the person's own message started, in the lab, adds items
// to their list, and each one leaves the card a turn's own add leaves, under the reply of the turn that started the task, kept so a device that joins later is told it
// again. The object is `ModesSylo` (vitest.main.ts), whose mode the listing names.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, splitModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ReceiptFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 30_000;

afterEach(() => {
  vi.restoreAllMocks();
});

async function open(): Promise<{ device: Device; person: TestPerson }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0" });
  const frames = await device.drain();
  const found = frames.find((frame: ServerFrame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as Parameters<Device["send"]>[0]);
  await device.drain();
  return { device, person };
}

const cards = (frames: readonly ServerFrame[]): ReceiptFrame[] => frames.flatMap((frame) => (frame.type === "receipt" && frame.kind === "todo" ? [frame] : []));

describe("the card under the reply of a to-do a task saved", () => {
  it("is told for each item a task adds, under the reply of the turn that started it, and again to a device that joins later", {
    timeout: WAIT_MS * 2,
  }, async () => {
    const { device, person } = await open();
    const conversation = scriptedModel([{ commands: ['sylo task start --title "Stamps" --brief "Add stamps to my to-do list."'] }], { text: ["On it."] });
    const task = scriptedModel([{ commands: ['sylo todo add --title "Stamps"', 'sylo todo add --title "Batteries"'] }, { text: ["Added."] }]);
    wire.model = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: `m-${crypto.randomUUID()}`, text: "add stamps and batteries to my to-do list" });
    await device.until((frame: ServerFrame) => frame.type === "run_end", WAIT_MS);
    const frames = device.arrivals.map(({ frame }) => frame);
    const told = cards(frames);
    expect(told.map((card) => `${card.change}:${card.shown?.title}`).sort()).toEqual(["added:Batteries", "added:Stamps"]);
    // the cards are those of the turn that started the task: the name its own messages carry, and the person's message it answered
    const turn = frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" && frame.turn !== undefined ? [frame.turn] : []))[0];
    const asked = frames.flatMap((frame) => (frame.type === "message" && frame.from === "person" ? [frame.seq] : []))[0];
    expect(turn).toBeTruthy();
    for (const card of told) {
      expect(card).toMatchObject({ kind: "todo", standing: "current", turn, seq: asked });
      expect(typeof card.shown?.count).toBe("number");
    }
    // the second card counts the first
    expect(Math.max(...told.map((card) => Number(card.shown?.count)))).toBe(Math.min(...told.map((card) => Number(card.shown?.count))) + 1);
    // a device that joins after is told the same cards again, with the reply they stand under
    const second = await connect(person.name, modes);
    second.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0" });
    const synced = cards(await second.drain());
    expect(synced.map((card) => `${card.change}:${card.shown?.title}`).sort()).toEqual(["added:Batteries", "added:Stamps"]);
    expect(synced.every((card) => card.turn === turn && card.seq === asked)).toBe(true);
  });
});
