// A connection's sync read while a message goes out to the other connections, end to end in workerd. The hello of a second connection is held
// after its replay is read; the first connection then sends a message, which only the first connection hears as it goes out, and once the
// hello's sync is let go the second connection must still get that message, from a second read.

import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { describe, expect, it, vi } from "vitest";
import { ArtifactDesk } from "./artifacts.ts";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// A frame holding the queue for 300 ms lets the next connection's frames go, where it would be 10 s.
vi.mock("./object-limits.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("./object-limits.ts")>()), QUEUE_HOLD_MS: 300 }));

describe("a sync read while a message goes out to the connections", () => {
  it("is read again, so the connection opening gets the message", { timeout: 20_000 }, async () => {
    model.streamFn = scriptedModel([{ text: ["Noted."] }]).streamFn;
    const first = await connect("sync reread");
    await first.open();

    // The replay is read before the message exists and held there, past the queue's hold limit, by the artifacts a replay is hydrated with.
    const released = Promise.withResolvers<void>();
    const real = ArtifactDesk.prototype.hydrate;
    let held = false;
    const hydrate = vi.spyOn(ArtifactDesk.prototype, "hydrate").mockImplementation(async function (this: ArtifactDesk, ...args: Parameters<typeof real>) {
      if (!held) {
        held = true;
        await released.promise;
      }
      return real.apply(this, args);
    });
    const second = await connect("sync reread");
    second.send({ type: "hello", minor: 0, afterSeq: 0, client: "test/1.0" });
    await vi.waitFor(() => expect(hydrate).toHaveBeenCalled(), { timeout: 5000 });

    first.send({ type: "send", clientMessageId: "said", text: "Said while the sync was read" });
    await first.until((frame) => frame.type === "ack" && frame.clientMessageId === "said", 5000);
    released.resolve();

    const synced = await second.drain();
    expect(synced.flatMap((frame) => (frame.type === "message" && frame.from === "person" ? [frame.text] : []))).toEqual(["Said while the sync was read"]);
    // The read it was held in, and the one that followed.
    expect(hydrate.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
