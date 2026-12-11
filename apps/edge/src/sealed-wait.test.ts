// A message to a sealed Sylo, end to end in workerd with the tests' backend: it waits for a device's session, and the object asks for one
// again when the last ask went out too recently to send another (a device let it go, as one not yet open does), rather than leave the message
// waiting for a device to connect afresh. The turn that runs once keys come logs what it waited on (`turn.waited`, bar lowered here).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./object-limits.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./object-limits.ts")>()),
  TURN_WAITED_MS: 0,
}));

afterEach(() => {
  model.streamFn = undefined;
  vi.restoreAllMocks();
});

/** The least time between two asks for a session (`REKEY_EVERY_MS`). */
const REKEY_EVERY_MS = 5000;

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome");
  const key = found?.type === "welcome" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

describe("a message to a sealed Sylo", () => {
  it("asks for a session again when the last ask went out too recently, and its turn says it waited for keys", { timeout: 30_000 }, async () => {
    model.streamFn = scriptedModel([{ text: ["Done."] }]).streamFn;
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    const activationKey = activationKeyOf(await device.open(0, 10));
    const rekeys = (): number[] => device.arrivals.filter((arrival) => arrival.frame.type === "rekey").map((arrival) => arrival.at);
    // The first message asks for a session; the device lets that ask go.
    device.send({ type: "send", clientMessageId: "msg-1", text: "First" });
    await vi.waitFor(() => expect(rekeys()).toHaveLength(1), { timeout: 5000, interval: 20 });
    // The second comes within the least time, so no ask goes out with it: one goes as that time ends.
    device.send({ type: "send", clientMessageId: "msg-2", text: "Try here" });
    await vi.waitFor(() => expect(rekeys().length).toBeGreaterThanOrEqual(2), { timeout: REKEY_EVERY_MS + 3000, interval: 50 });
    const [first, second] = rekeys();
    // Not before the least time: a device that can't sign is never asked over and over.
    expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(REKEY_EVERY_MS - 500);
    // The device answers this one: the turn runs, and says what its messages waited on.
    const { id: _, ...session } = person.session(activationKey);
    device.send(session);
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 15_000);
    const waited = await vi.waitFor(async () => {
      const rows = await runInDurableObject(syloStub(env, person.name), async (_instance, state) =>
        state.storage.sql
          .exec<{ fields: string }>("SELECT fields FROM diagnostics WHERE event = 'turn.waited'")
          .toArray()
          .map((row) => JSON.parse(row.fields) as { ms: number; taken: number; on: string }),
      );
      expect(rows).toHaveLength(1);
      return rows[0];
    });
    expect(waited?.on).toBe("keys");
    expect(waited?.ms).toBeGreaterThanOrEqual(REKEY_EVERY_MS);
  });
});
