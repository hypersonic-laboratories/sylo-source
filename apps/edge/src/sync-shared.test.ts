// Hellos that ask for the same sync while one is read, end to end in workerd: they share that one read rather than each read their own (a
// reconnect burst after a restart was five full reads at once), and each still gets the whole sync; a hello that asks for another sync, or
// comes once the read is done, reads its own.

import { describe, expect, it, vi } from "vitest";
import { ArtifactDesk } from "./artifacts.ts";
import { connect } from "./test-device.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));
// A hello holding the queue for 300 ms lets the next connection's hello go, where it would be 10 s (1 s for a hello).
vi.mock("./object-limits.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./object-limits.ts")>()),
  QUEUE_HOLD_MS: 300,
  HELLO_AHEAD_MS: 300,
}));

describe("hellos that ask for the same sync while it is read", () => {
  it("share one read, and each connection gets the whole sync", { timeout: 20_000 }, async () => {
    const name = "sync shared";
    const writer = await connect(name);
    await writer.open();
    writer.send({ type: "send", clientMessageId: "before", text: "Said before the reconnects" });
    await writer.until((frame) => frame.type === "ack" && frame.clientMessageId === "before", 5000);
    await writer.drain();

    // The first read is held, by the artifacts a replay is hydrated with, until every hello has arrived.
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
    const devices = await Promise.all([connect(name), connect(name), connect(name), connect(name)]);
    for (const device of devices) {
      device.send({ type: "hello", minor: 0, afterSeq: 0, client: "test/1.0" });
    }
    await vi.waitFor(() => expect(hydrate).toHaveBeenCalledTimes(1), { timeout: 5000 });
    // Past the queue's hold, so every hello has started and found the read going.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    released.resolve();

    for (const device of devices) {
      const synced = await device.drain();
      expect(synced[0]).toMatchObject({ type: "welcome" });
      expect(synced.flatMap((frame) => (frame.type === "message" && frame.from === "person" ? [frame.text] : []))).toEqual(["Said before the reconnects"]);
    }
    expect(hydrate).toHaveBeenCalledTimes(1);

    // Once it is done, a hello reads afresh; so does one that holds more than the others did.
    const later = await connect(name);
    await later.open();
    expect(hydrate).toHaveBeenCalledTimes(2);
    hydrate.mockRestore();
  });
});
