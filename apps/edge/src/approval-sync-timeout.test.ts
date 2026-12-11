// An approval whose use storage never confirms: the action never goes out, and the card ends interrupted, as a restart there leaves it, rather
// than staying approved with no outcome for good.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { outcomesRead, scriptedModel } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// Storage that never confirms a write, as `synced` reports it once its limit has passed.
vi.mock("./within.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./within.ts")>();
  return { ...real, synced: () => Promise.reject(new real.TimedOut("storage.sync", 10_000)) };
});

afterEach(() => {
  vi.restoreAllMocks();
});

const SEND = "sylo test send --to ana@example.com --text 'Lunch at 1? cx-4d1e'";
const DONE = "Nothing was sent: this test action would have sent";

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

describe("an approval whose use storage never confirms", () => {
  it("carries nothing out and ends the card interrupted", { timeout: 20_000 }, async () => {
    const scripted = scriptedModel([{ commands: ["sylo help test send"] }, { commands: [SEND] }, { text: ["It's waiting for your tap."] }], {
      text: ["Noted."],
    });
    model.streamFn = scripted.streamFn;
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const device = await connect(person.name);
    const activationKey = activationKeyOf(await device.open(0, 3));
    // Approvals signed within two minutes of a storage's start are refused: this Sylo began long ago.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
    });
    const { id: _, ...session } = person.session(activationKey);
    device.send(session);
    await device.drain();

    device.send({ type: "send", clientMessageId: "ask", text: "Text Ana about lunch" });
    const { frame: card } = await device.until((frame) => frame.type === "card" && frame.kind === "approval" && frame.state === "open", 8000);
    if (card.type !== "card" || card.kind !== "approval") {
      throw new Error("not an approval card");
    }
    device.send({ type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
    await device.until(
      (frame) =>
        frame.type === "card" && frame.kind === "approval" && frame.cardId === card.cardId && frame.state === "approved" && frame.outcome === "interrupted",
      8000,
    );
    // The turn waiting on it is told it was interrupted, and nothing was carried out.
    const outcomes = (): string[] => scripted.calls.flatMap((call) => outcomesRead(call.messages));
    await vi.waitFor(() => expect(outcomes().some((text) => text.includes("interrupted"))).toBe(true), { timeout: 8000 });
    expect(outcomes().some((text) => text.includes(DONE))).toBe(false);
  });
});
