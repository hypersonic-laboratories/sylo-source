// How long a person's message waited for its turn, end to end in workerd: the turn's report carries it from the message's arrival to the
// turn's start, and past `TURN_WAITED_MS` the object logs it (`turn.waited`). The bar is lowered here so an ordinary turn's wait shows.
import { env, runInDurableObject } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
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

describe("a turn's wait", () => {
  it("is measured from the message's arrival to the turn's start", { timeout: 20_000 }, async () => {
    model.streamFn = scriptedModel([{ text: ["Done."] }]).streamFn;
    const name = "turn waited";
    const device = await connect(name);
    await device.open();
    const sentAt = Date.now();
    device.send({ type: "send", clientMessageId: "msg-1", text: "Try it here" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 8000);
    const answeredIn = Date.now() - sentAt;
    const waited = await vi.waitFor(async () => {
      const rows = await runInDurableObject(syloStub(env, name), async (_instance, state) =>
        state.storage.sql
          .exec<{ fields: string }>("SELECT fields FROM diagnostics WHERE event = 'turn.waited'")
          .toArray()
          .map((row) => JSON.parse(row.fields) as { ms: number; taken: number }),
      );
      expect(rows).toHaveLength(1);
      return rows[0];
    });
    // At least the batch's close, at most the time to the answer.
    expect(waited?.taken).toBe(1);
    expect(waited?.ms).toBeGreaterThanOrEqual(300);
    expect(waited?.ms).toBeLessThanOrEqual(answeredIn);
  });
});
