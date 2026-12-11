// A turn whose start throws before its run exists, such as a read that fails while it is set up: its messages are no turn's, so the alarm's
// retry, in the same live object, starts a turn for them rather than waiting on one that never ran.
import { expect, test } from "vitest";
import { Turns } from "./chats.ts";
import { memoryStore, scriptedModel } from "./testing.ts";
import type { TurnsHost } from "./turns.ts";

test("a turn whose start threw is started by the alarm's retry", async () => {
  const store = memoryStore();
  const model = scriptedModel([{ text: ["Hi!"] }]);
  let failures = 0;
  const transcript = Object.create(store.transcript) as typeof store.transcript;
  const failing = (): void => {
    if (failures > 0) {
      failures -= 1;
      throw new Error("transient read failure");
    }
  };
  transcript.latest = async (...args: Parameters<typeof store.transcript.latest>) => {
    failing();
    return store.transcript.latest(...args);
  };
  transcript.heads = async (...args: Parameters<typeof store.transcript.heads>) => {
    failing();
    return store.transcript.heads(...args);
  };
  let now = 0;
  let ids = 0;
  const host: TurnsHost<unknown> = {
    transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model.streamFn,
    tool: () => undefined,
    send: () => {},
    serialize: (task) => task(),
    turning: () => {},
    now: () => now,
    newId: () => `m${++ids}`,
    driveAt: () => {},
    routeAt: () => {},
  };
  const turns = new Turns(host);
  const stored = await store.transcript.admit({ from: "person", text: "hello", clientMessageId: "c1" }, now);
  turns.admit(stored.message);
  now = 10_000;
  failures = 1;
  await expect(turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 })).rejects.toThrow("transient");
  expect(model.calls).toHaveLength(0);

  await turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 1 });
  expect(model.calls).toHaveLength(1);
  expect(store.pending()).toEqual([]);
  expect(store.messages.filter((message) => message.from === "sylo").map((message) => message.text)).toEqual(["Hi!"]);
});
