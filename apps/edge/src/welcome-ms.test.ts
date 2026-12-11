// The edge's own part of the way back to a live view, as a number in its log: how long a hello took to be answered with its welcome and sync. No words of the
// person, the device or the chat go with it.
import { describe, expect, it, vi } from "vitest";
import { connect } from "./test-device.ts";

describe("a hello answered", () => {
  it("logs how long the welcome took, as a number alone", async () => {
    const logged = vi.spyOn(console, "log");
    const device = await connect("welcome ms");
    device.send({ type: "hello", minor: 0, afterSeq: 0 });
    await device.take(1);
    const mine = logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"client.welcome_ms"'));
    logged.mockRestore();
    expect(mine).toHaveLength(1);
    const logLine = JSON.parse(mine[0] ?? "{}") as Record<string, unknown>;
    expect(Object.keys(logLine).sort()).toEqual(["event", "ms"]);
    expect(typeof logLine.ms).toBe("number");
  });
});
