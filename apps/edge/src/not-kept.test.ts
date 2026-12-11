// A person's message your Sylo took and failed to keep before its ack (client protocol, rule 17), end to end in workerd: the first failure for an id closes the
// connection with 1011, so the client's resend on its next connection is kept and acknowledged; a second failure for the same id closes nothing and answers
// `not_kept` with the id, on a connection that speaks `send_not_kept`; and another message's own first failure is still a close, whatever an earlier id counted.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { closeCodes, PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOT_KEPT_IDS, NotKept } from "./not-kept.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 10_000;
const CAPS = ["send_not_kept"];

afterEach(() => {
  model.streamFn = undefined;
  vi.restoreAllMocks();
});

/** The next writes that would store each person's message named in `fails` throw instead, that many times each, inside their transaction, so nothing of it is kept. */
async function failKeeping(name: string, fails: Record<string, number>): Promise<void> {
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const real = state.storage.transactionSync.bind(state.storage);
    const stored = (id: string): boolean => Number(state.storage.sql.exec("SELECT COUNT(*) AS n FROM transcript WHERE client_message_id = ?", id).one().n) > 0;
    const left = new Map(Object.entries(fails));
    vi.spyOn(state.storage, "transactionSync").mockImplementation(((step: () => unknown) =>
      real(() => {
        const before = [...left.keys()].filter((id) => !stored(id));
        const out = step();
        const failing = before.find((id) => (left.get(id) ?? 0) > 0 && stored(id));
        if (failing !== undefined) {
          left.set(failing, (left.get(failing) ?? 0) - 1);
          throw new Error("storage threw");
        }
        return out;
      })) as typeof state.storage.transactionSync);
  });
}

async function opened(name: string): Promise<Device> {
  const device = await connect(name);
  await device.open(0, PROTOCOL_MINOR, "test/1.0", CAPS);
  return device;
}

const acked = (device: Device, id: string) => device.until((frame) => frame.type === "ack" && frame.clientMessageId === id, WAIT_MS);

describe("a person's message your Sylo took and failed to keep", () => {
  it("closes the connection with 1011 the first time, and keeps and acknowledges the resend on the next one", { timeout: 30_000 }, async () => {
    model.streamFn = scriptedModel([{ text: ["Hello."] }, { text: ["Hello again."] }]).streamFn;
    const name = "not kept once";
    const first = await opened(name);
    await failKeeping(name, { "msg-1": 1 });
    first.send({ type: "send", clientMessageId: "msg-1", text: "Are you there?" });
    expect((await first.closed).code).toBe(closeCodes.internal);
    expect(first.arrivals.some(({ frame }) => frame.type === "ack" || frame.type === "error")).toBe(false);

    const second = await opened(name);
    second.send({ type: "send", clientMessageId: "msg-1", text: "Are you there?" });
    expect((await acked(second, "msg-1")).frame).toMatchObject({ type: "ack", clientMessageId: "msg-1", seq: 1 });
  });

  it("answers not_kept the second time for one id and closes nothing, and another message on that connection is kept", { timeout: 30_000 }, async () => {
    model.streamFn = scriptedModel([{ text: ["Hello."] }, { text: ["Hello again."] }]).streamFn;
    const name = "not kept twice";
    const first = await opened(name);
    await failKeeping(name, { "msg-1": 2 });
    first.send({ type: "send", clientMessageId: "msg-1", text: "Are you there?" });
    expect((await first.closed).code).toBe(closeCodes.internal);

    const second = await opened(name);
    second.send({ type: "send", clientMessageId: "msg-1", text: "Are you there?" });
    const answered = await second.drain();
    expect(answered.filter((frame) => frame.type === "error" || frame.type === "ack")).toEqual([
      { type: "error", code: "not_kept", version: expect.any(String), clientMessageId: "msg-1" },
    ]);

    // The connection is still open: a different message on it is kept and acknowledged as any is.
    second.send({ type: "send", clientMessageId: "msg-2", text: "Still there?" });
    expect((await acked(second, "msg-2")).frame).toMatchObject({ type: "ack", clientMessageId: "msg-2" });
  });

  it("counts by id: a different message's first failure after an id that failed is a close again, not not_kept", { timeout: 30_000 }, async () => {
    model.streamFn = scriptedModel([{ text: ["Hello."] }]).streamFn;
    const name = "not kept by id";
    const first = await opened(name);
    await failKeeping(name, { "msg-1": 1, "msg-2": 1 });
    first.send({ type: "send", clientMessageId: "msg-1", text: "Are you there?" });
    expect((await first.closed).code).toBe(closeCodes.internal);

    const second = await opened(name);
    second.send({ type: "send", clientMessageId: "msg-2", text: "Still there?" });
    expect((await second.closed).code).toBe(closeCodes.internal);
    expect(second.arrivals.some(({ frame }) => frame.type === "error")).toBe(false);
  });
});

describe("the count of failures by id", () => {
  it("counts each id on its own and holds only the latest ids", () => {
    const counts = new NotKept();
    expect(counts.failed("a")).toBe(1);
    expect(counts.failed("b")).toBe(1);
    expect(counts.failed("a")).toBe(2);
    for (let index = 0; index < NOT_KEPT_IDS; index += 1) {
      counts.failed(`other-${index}`);
    }
    // "a" and "b" were pushed out by the newer ids: each starts again from one.
    expect(counts.failed("a")).toBe(1);
    expect(counts.failed(`other-${NOT_KEPT_IDS - 1}`)).toBe(2);
  });
});
